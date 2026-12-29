import { isAppError, UpstreamError, ValidationError } from '../../lib/errors.js';
import { extractElements, extractField, extractSpans, textContent } from './html.js';
import { robotsDisallows } from './robots.js';
import {
  DEFAULT_TIGER_YEAR,
  keepTigerFeature,
  stateFips,
  TIGER_FETCH_TIMEOUT_MS,
  tigerLayerPlan,
  tigerManifest,
  tigerRecordsFromFeatures,
  tigerShapefileName,
  type TigerFeature,
  type TigerLayerId,
} from './tiger.js';
import { arcgisBoundaryCollector } from './arcgis.js';
import { firstHttps, reviewEmail } from './contacts.js';
import {
  sha256Bytes,
  snapshotFrom,
  USER_AGENT,
  type Collector,
  type CollectorContext,
  type HttpResult,
  type NormalisedRecord,
  type RawSnapshot,
  type Selector,
  type SourceConfig,
} from './types.js';
import { congressPhotoUrl } from './photos.js';
import {
  encodePeopleEnvelope,
  parsePersonYaml,
  personById,
  readPeopleEnvelope,
  rolesForSeat,
  type PersonFile,
  type PersonRole,
} from './openstates-yaml.js';
import { executivesCollector } from './executives.js';
import { legislatorPhotos } from './legislature-photos.js';
import { mdManualAddress, mdManualMembers } from './md-manual.js';
import { matchPagePhotos, type CaptionedPhoto } from './page-photos.js';
import { chamberKind, seatFields, splitSharedSeats } from './seats.js';
import { historyJson, type HistoryTerm } from './term-years.js';

const snapshotConfigs = new WeakMap<RawSnapshot, SourceConfig>();
const tigerPrepared = new WeakMap<RawSnapshot, NormalisedRecord[]>();
const decoder = new TextDecoder();

async function load(ctx: CollectorContext, url: string, timeoutMs = 60_000): Promise<HttpResult> {
  let response: HttpResult;
  try {
    response = await ctx.fetch.get(url, {
      maxBytes: ctx.maxBytes,
      timeoutMs,
      headers: {
        'user-agent': ctx.userAgent ?? USER_AGENT,
        accept: 'application/json,text/csv,text/html,application/zip,application/octet-stream',
      },
    });
  } catch (err) {
    if (isAppError(err)) throw err;
    throw new UpstreamError(undefined, { cause: err });
  }
  if (response.status >= 500) throw new UpstreamError();
  return response;
}

export const tigerCollector: Collector = {
  key: 'tiger.boundaries',
  async fetch(ctx) {
    const state = ctx.source.config.state;
    if (!state || !ctx.convertZip) {
      const url = ctx.source.config.urls?.[0] ?? ctx.source.url;
      const response = await load(ctx, url);
      return snapshotFrom(response.body, response.contentType || 'application/geo+json');
    }
    const year = ctx.source.config.tigerYear ?? DEFAULT_TIGER_YEAR;
    const postal = state.toUpperCase();
    const fips = stateFips(postal);
    const files: { id: string; sha256: string; bytes: number }[] = [];
    const features: TigerFeature[] = [];
    const notes: string[] = [];
    let stateClip: Uint8Array | undefined;
    for (const layer of tigerLayerPlan(year, postal)) {
      if (layer.remoteClip) {
        if (!stateClip) throw new ValidationError('State boundary is required before ZCTA.');
        const geojson = await ctx.convertZip({
          zip: new Uint8Array(),
          layer: layer.id,
          shapefile: tigerShapefileName(layer.url),
          remoteUrl: layer.url,
          clipGeoJson: stateClip,
        });
        absorbTigerGeoJson(features, geojson, layer.id, postal, fips);
        files.push({ id: layer.id, sha256: sha256Bytes(geojson), bytes: geojson.byteLength });
        continue;
      }
      let response: HttpResult;
      try {
        response = await load(ctx, layer.url, TIGER_FETCH_TIMEOUT_MS);
      } catch (err) {
        if (isAppError(err) && !(err instanceof UpstreamError)) throw err;
        const timedOut = err instanceof UpstreamError && err.message === 'Download timed out.';
        throw new UpstreamError(
          timedOut
            ? `Boundary download timed out for ${layer.id}.`
            : `Boundary download failed for ${layer.id}.`,
        );
      }
      if (response.status === 404 && layer.missingOk) {
        notes.push(`${layer.id} skipped: Census has no file for this state.`);
        continue;
      }
      if (response.status !== 200)
        throw new UpstreamError(
          `Boundary download failed for ${layer.id} (HTTP ${response.status}).`,
        );
      const size = response.contentLength ?? response.body.byteLength;
      if (size > ctx.maxBytes) {
        if (layer.skipOverCap) {
          notes.push(`${layer.id} skipped: file is over the 50 MB cap.`);
          continue;
        }
        throw new ValidationError(`Download exceeded the size cap for ${layer.id}.`);
      }
      // An optional layer that comes back as a web page (the Census firewall's "Request Rejected")
      // is skipped like a missing one; a required layer still fails the run.
      if (layer.missingOk && !isZipType(response.contentType)) {
        notes.push(`${layer.id} skipped: Census did not return the file.`);
        continue;
      }
      assertZip(response.contentType);
      if (layer.clip && !stateClip)
        throw new ValidationError('State boundary is required before ZCTA.');
      const geojson = await ctx.convertZip({
        zip: response.body,
        layer: layer.id,
        shapefile: tigerShapefileName(layer.url),
        ...(layer.where ? { where: layer.where } : {}),
        ...(layer.clip && stateClip ? { clipGeoJson: stateClip } : {}),
      });
      if (layer.id === 'STATE') stateClip = geojson;
      let parsed: unknown;
      try {
        parsed = JSON.parse(decoder.decode(geojson)) as unknown;
      } catch {
        throw new ValidationError('Boundary file could not be parsed.');
      }
      for (const feature of featuresOf(parsed)) {
        const props = objectOf(feature.properties);
        if (!keepTigerFeature(props, layer.id, postal, fips)) continue;
        features.push({
          geometry: feature.geometry,
          properties: { ...props, tigerLayer: layer.id },
        });
      }
      files.push({
        id: layer.id,
        sha256: sha256Bytes(response.body),
        bytes: response.body.byteLength,
      });
    }
    const snap = snapshotFrom(tigerManifest(files), 'application/json');
    if (notes.length > 0) snap.notice = notes.join(' ');
    tigerPrepared.set(snap, tigerRecordsFromFeatures(features, year, postal));
    return snap;
  },
  normalise(raw) {
    const prepared = tigerPrepared.get(raw);
    if (prepared) return prepared;
    const parsed: unknown = JSON.parse(decoder.decode(raw.body));
    const records: NormalisedRecord[] = [];
    for (const feature of featuresOf(parsed)) {
      const props = objectOf(feature.properties);
      const geoid = stringOf(props.GEOID) ?? stringOf(props.geoid);
      if (!geoid) continue;
      records.push({
        matchKey: `tiger:${geoid}`,
        entityType: 'JURISDICTION',
        fields: {
          name: stringOf(props.NAME) ?? stringOf(props.name) ?? geoid,
          geoid,
          state: stringOf(props.STATE) ?? stringOf(props.state),
          type: stringOf(props.type) ?? 'COUNTY',
          level: stringOf(props.level) ?? 'COUNTY',
        },
      });
    }
    return records;
  },
};

export const congressCollector: Collector = {
  key: 'congress.legislators',
  async fetch(ctx) {
    const response = await load(ctx, ctx.source.config.urls?.[0] ?? ctx.source.url);
    const snap = snapshotFrom(response.body, 'application/json');
    snapshotConfigs.set(snap, ctx.source.config);
    return snap;
  },
  normalise(raw) {
    const text = decoder.decode(raw.body);
    const parsed: unknown =
      text.trim().startsWith('[') || text.trim().startsWith('{')
        ? JSON.parse(text)
        : parseSimpleYaml(text);
    const rows = Array.isArray(parsed) ? parsed : [];
    const want = snapshotConfigs.get(raw)?.state?.toUpperCase();
    const records: NormalisedRecord[] = [];
    for (const row of rows) {
      const item = objectOf(row);
      const id = objectOf(item.id);
      const bioguide = stringOf(id.bioguide);
      const name = objectOf(item.name);
      const fullName = stringOf(name.official_full) ?? stringOf(item.fullName) ?? joinName(name);
      if (!bioguide || !fullName) continue;
      const terms = Array.isArray(item.terms) ? item.terms : [];
      const latest = objectOf(terms[terms.length - 1]);
      const state = stringOf(latest.state);
      if (want && state?.toUpperCase() !== want) continue;
      const history: HistoryTerm[] = [];
      for (const term of terms) {
        const itemTerm = objectOf(term);
        const seated = seatFields({
          state: stringOf(itemTerm.state),
          kind: chamberKind(stringOf(itemTerm.type)),
          district: stringOf(itemTerm.district),
          senateClass: stringOf(itemTerm.class),
          stateRank: stringOf(itemTerm.state_rank),
          personKey: bioguide,
          start: stringOf(itemTerm.start),
          end: stringOf(itemTerm.end),
          email: null,
          photoUrl: null,
          website: null,
        });
        if (!seated.officeKey || !seated.jurisdictionType || !seated.jurisdictionGeoid) continue;
        history.push({
          officeKey: seated.officeKey,
          officeName: seated.officeName ?? 'Office',
          jurisdictionType: seated.jurisdictionType,
          jurisdictionGeoid: seated.jurisdictionGeoid,
          seatLabel: seated.seatLabel ?? null,
          start: seated.termStart ?? null,
          end: seated.termEnd ?? null,
        });
      }
      const seat = seatFields({
        state,
        kind: chamberKind(stringOf(latest.type)),
        district: stringOf(latest.district),
        senateClass: stringOf(latest.class),
        stateRank: stringOf(latest.state_rank),
        personKey: bioguide,
        start: stringOf(latest.start),
        end: stringOf(latest.end),
        email: null,
        photoUrl: congressPhotoUrl(bioguide),
        website: stringOf(latest.url),
        phone: stringOf(latest.phone),
        address: stringOf(latest.address),
        contactForm: stringOf(latest.contact_form),
      });
      const past = historyJson(history);
      records.push({
        matchKey: `bioguide:${bioguide}`,
        entityType: 'OFFICIAL',
        fields: {
          fullName,
          party: stringOf(latest.party),
          state,
          ...seat,
          ...(past ? { termsJson: past } : {}),
          // Always set, so a member who loses a title has it cleared on the next run.
          leadershipRoles: JSON.stringify(currentLeadershipRoles(item.leadership_roles)),
        },
      });
    }
    return records;
  },
};

/** Titles with no end date are held now. The source lists each role once per Congress. */
export function currentLeadershipRoles(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const titles: string[] = [];
  for (const entry of value) {
    const role = objectOf(entry);
    const title = stringOf(role.title)?.trim();
    if (!title || stringOf(role.end)) continue;
    if (!titles.includes(title)) titles.push(title.slice(0, 120));
  }
  return titles;
}

const OPENSTATES_YAML_CAP = 500;
const OPENSTATES_YAML_BYTES = 200_000;

export const openStatesCollector: Collector = {
  key: 'openstates.people',
  async fetch(ctx) {
    const response = await load(ctx, openStatesUrl(ctx.source.config, ctx.source.url));
    const people = await loadOpenStatesYaml(ctx);
    const body =
      people.length > 0
        ? encodePeopleEnvelope(decoder.decode(response.body), people)
        : response.body;
    const snap = snapshotFrom(body, people.length > 0 ? 'application/json' : 'text/csv');
    snapshotConfigs.set(snap, ctx.source.config);
    const state = ctx.source.config.state?.trim().toUpperCase();
    if (state) {
      const photos = await legislatorPhotos(
        ctx.fetch,
        state,
        openStatesRecords(snap),
        ctx.userAgent ?? USER_AGENT,
      );
      extraPhotos.set(snap, photos);
      // A newly found photo changes the result, so it must change the checksum too.
      snap.sha256 = sha256Bytes(
        new TextEncoder().encode(`${snap.sha256}:${JSON.stringify([...photos])}`),
      );
    }
    return snap;
  },
  normalise(raw) {
    const records = openStatesRecords(raw);
    const photos = extraPhotos.get(raw);
    if (photos) {
      for (const record of records) {
        const url = photos.get(record.matchKey);
        if (url && !record.fields.photoUrl) record.fields.photoUrl = url;
      }
    }
    return records;
  },
};

const extraPhotos = new WeakMap<RawSnapshot, Map<string, string>>();

function openStatesRecords(raw: RawSnapshot): NormalisedRecord[] {
  const want = snapshotConfigs.get(raw)?.state?.toUpperCase();
  const envelope = readPeopleEnvelope(raw.body);
  const people = personById(envelope.people);
  const records: NormalisedRecord[] = [];
  for (const row of parseCsv(envelope.csv)) {
    const id = row.id ?? row.openstates_id;
    const fullName = row.name ?? row.full_name;
    if (!id || !fullName) continue;
    const stateColumn = row.state;
    if (want && stateColumn && stateColumn.toUpperCase() !== want) continue;
    const state = stateColumn ?? want ?? null;
    const reviewed = reviewEmail(row.email ?? null, fullName);
    const chamber = chamberKind(row.current_chamber ?? row.chamber ?? null);
    const district = row.current_district ?? row.district ?? null;
    const dated = rolesForSeat(people.get(id), chamber, district);
    const seat = seatFields({
      state,
      kind: chamber,
      district,
      senateClass: null,
      stateRank: null,
      personKey: id,
      start: dated.current?.start ?? null,
      end: dated.current?.end ?? null,
      email: reviewed.publish,
      photoUrl: row.image ?? null,
      website: firstHttps(row.links ?? null),
      phone: row.capitol_voice ?? row.district_voice ?? row.voice ?? null,
      capitolAddress: row.capitol_address ?? null,
      districtAddress: row.district_address ?? null,
    });
    const past = historyJson(
      openStatesHistory(
        state,
        id,
        chamber,
        dated.current ? [...dated.earlier, dated.current] : dated.earlier,
      ),
    );
    records.push({
      matchKey: `openstates:${id}`,
      entityType: 'OFFICIAL',
      fields: {
        fullName,
        party: row.party ?? row.current_party ?? null,
        state,
        ...seat,
        ...(past ? { termsJson: past } : {}),
        ...(reviewed.review ? { emailReview: reviewed.review } : {}),
      },
    });
  }
  return splitSharedSeats(records);
}

function openStatesHistory(
  state: string | null,
  personKey: string,
  chamber: ReturnType<typeof chamberKind>,
  roles: PersonRole[],
): HistoryTerm[] {
  if (!state || !chamber) return [];
  const terms: HistoryTerm[] = [];
  for (const role of roles) {
    const seated = seatFields({
      state,
      kind: chamber,
      district: role.district,
      senateClass: null,
      stateRank: null,
      personKey,
      start: role.start,
      end: role.end,
      email: null,
      photoUrl: null,
      website: null,
    });
    if (!seated.officeKey || !seated.jurisdictionType || !seated.jurisdictionGeoid) continue;
    terms.push({
      officeKey: seated.officeKey,
      officeName: seated.officeName ?? 'Office',
      jurisdictionType: seated.jurisdictionType,
      jurisdictionGeoid: seated.jurisdictionGeoid,
      seatLabel: seated.seatLabel ?? null,
      start: seated.termStart ?? null,
      end: seated.termEnd ?? null,
    });
  }
  return terms;
}

async function loadOpenStatesYaml(ctx: CollectorContext): Promise<PersonFile[]> {
  const state = ctx.source.config.state?.trim().toLowerCase();
  if (!state || !/^[a-z]{2}$/.test(state)) return [];
  const listUrl = `https://api.github.com/repos/openstates/people/contents/data/${state}/legislature?ref=main`;
  let listing: HttpResult;
  try {
    listing = await load(ctx, listUrl, 30_000);
  } catch {
    return [];
  }
  if (listing.status !== 200) return [];
  const files = yamlDownloadUrls(listing.body).slice(0, OPENSTATES_YAML_CAP);
  const people: PersonFile[] = [];
  for (const url of files) {
    if (ctx.pace) await ctx.pace.wait();
    let file: HttpResult;
    try {
      file = await ctx.fetch.get(url, {
        maxBytes: OPENSTATES_YAML_BYTES,
        timeoutMs: 30_000,
        headers: { 'user-agent': ctx.userAgent ?? USER_AGENT, accept: 'text/yaml' },
      });
    } catch {
      continue;
    }
    if (file.status !== 200 || file.body.byteLength > OPENSTATES_YAML_BYTES) continue;
    const parsed = parsePersonYaml(decoder.decode(file.body));
    if (parsed) people.push(parsed);
  }
  return people;
}

function yamlDownloadUrls(body: Uint8Array): string[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(decoder.decode(body));
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const urls: string[] = [];
  for (const item of parsed) {
    if (!item || typeof item !== 'object') continue;
    const row = item as { type?: unknown; name?: unknown; download_url?: unknown };
    if (row.type !== 'file' || typeof row.name !== 'string' || !row.name.endsWith('.yml')) continue;
    if (typeof row.download_url !== 'string' || !row.download_url.startsWith('https://')) continue;
    urls.push(row.download_url);
  }
  return urls;
}

const DEFAULT_ITEM: Selector = { tag: 'article', className: 'directory-item' };
const DEFAULT_FIELDS: Record<string, Selector> = {
  fullName: { tag: 'h2' },
  phone: { tag: 'span', className: 'phone' },
  email: { tag: 'a', className: 'email', attr: 'href' },
};

export const pageCollector: Collector = {
  key: 'page.directory',
  async fetch(ctx) {
    const rawUrl = ctx.source.config.pageUrl ?? ctx.source.config.urls?.[0] ?? ctx.source.url;
    let pageUrl: URL;
    try {
      pageUrl = new URL(rawUrl);
    } catch {
      throw new ValidationError('Page URL is invalid.');
    }
    if (pageUrl.protocol !== 'https:') throw new ValidationError('Page URL must use https.');
    const allowed = ctx.source.config.allowedHosts;
    if (allowed && allowed.length > 0 && !allowed.includes(pageUrl.host)) {
      throw new ValidationError('Page host is not allowed for this source.');
    }
    await ctx.pace?.wait();
    const robotsUrl = new URL('/robots.txt', pageUrl.origin).toString();
    const robots = await load(ctx, robotsUrl);
    if (robots.status === 200 && robotsDisallows(decoder.decode(robots.body), pageUrl.pathname)) {
      return snapshotFrom(new Uint8Array(), 'text/html', 'robots');
    }
    await ctx.pace?.wait();
    const response = await load(ctx, pageUrl.toString());
    if (response.body.byteLength <= ctx.maxBytes) assertPage(response.contentType);
    const snap = snapshotFrom(response.body, response.contentType || 'text/html');
    const photos = await captionedPhotos(ctx, allowed);
    // The checksum covers the page, the source settings, and any photo page, so a new selector or a
    // new portrait re-reads an unchanged page once instead of being skipped.
    snap.sha256 = sha256Bytes(
      new TextEncoder().encode(
        `${snap.sha256}:${PAGE_READER_VERSION}:${JSON.stringify(ctx.source.config)}:${JSON.stringify(photos)}`,
      ),
    );
    snapshotConfigs.set(snap, ctx.source.config);
    if (photos.length > 0) photoPages.set(snap, photos);
    return snap;
  },
  normalise(raw) {
    if (raw.skipped === 'robots') return [];
    const config = snapshotConfigs.get(raw);
    const html = decoder.decode(raw.body);
    if (config?.format === 'mdManualCouncil') {
      return mdManualRecords(html, config, photoPages.get(raw) ?? []);
    }
    const item = config?.item ?? (config?.selectors ? { tag: 'article' } : DEFAULT_ITEM);
    const fields = pageFields(config);
    const blocks =
      config?.itemSpan === 'untilNext' ? extractSpans(html, item) : extractElements(html, item);
    const records: NormalisedRecord[] = [];
    const officeId = config?.officeId && isUuid(config.officeId) ? config.officeId : undefined;
    const people = blocks.flatMap((block) => {
      const fullName = personName(
        cleanValue(
          extractField(block, fields.fullName ?? DEFAULT_FIELDS.fullName ?? { tag: 'h2' }),
          'text',
        ),
      );
      if (!fullName) return [];
      const title = fields.title ? pageTitle(block, fields.title, config?.titleMatch) : undefined;
      return [{ block, fullName, title, officeName: pageOfficeName(config, title) }];
    });
    const seats = new SeatNamer(people.map((person) => person.officeName));
    for (const { block, fullName, title, officeName } of people) {
      const phone = fields.phone
        ? cleanValue(extractField(block, fields.phone), 'phone')
        : undefined;
      // The first link in a card is often a profile or map link, so take the first one that is an email address.
      const email = fields.email
        ? (extractElements(block, fields.email)
            .map((value) => cleanValue(value, 'email'))
            .find((value) => value !== null) ?? null)
        : undefined;
      const address = fields.address
        ? cleanValue(extractField(block, fields.address), 'text')
        : undefined;
      const photoUrl = fields.photo
        ? pagePhotoUrl(extractField(block, fields.photo), config?.pageUrl)
        : undefined;
      const matchKey = config?.jurisdictionGeoid
        ? `page:${config.jurisdictionGeoid}:${fullName.toLowerCase()}`
        : `page:${fullName.toLowerCase()}`;
      const directory = JSON.stringify({
        officeId: officeId ?? null,
        officeName: seats.next(officeName).slice(0, 150),
        jurisdictionGeoid: config?.jurisdictionGeoid ?? null,
        fullName,
        title: title ?? null,
        phone: phone ?? null,
        email: email ?? null,
        address: address ?? null,
        ...(photoUrl ? { photoUrl } : {}),
      });
      records.push({
        matchKey,
        entityType: 'OFFICE',
        ...(officeId ? { entityId: officeId } : {}),
        fields: { directory },
      });
    }
    const configured = Boolean(config?.selectors || config?.item || config?.fields);
    if (records.length === 0 && !configured) {
      const loose = textContent(html);
      if (loose.length > 0) {
        const fullName = loose.slice(0, 120);
        records.push({
          matchKey: `page:${fullName.slice(0, 40).toLowerCase()}`,
          entityType: 'OFFICE',
          fields: {
            directory: JSON.stringify({
              officeId: null,
              officeName: 'Office',
              jurisdictionGeoid: null,
              fullName,
              title: null,
              phone: null,
              email: null,
              address: null,
            }),
          },
        });
      }
    }
    return records;
  },
};

export function collectorFor(key: string): Collector | undefined {
  return [
    tigerCollector,
    congressCollector,
    openStatesCollector,
    executivesCollector,
    pageCollector,
    arcgisBoundaryCollector,
  ].find((item) => item.key === key);
}

export function isKnownCollector(key: string): boolean {
  return collectorFor(key) !== undefined;
}

export function openStatesUrl(config: SourceConfig, sourceUrl: string): string {
  const base = config.urls?.[0] ?? sourceUrl;
  const state = config.state?.toLowerCase();
  if (state && (base.endsWith('/') || base.endsWith('/current'))) {
    const root = base.endsWith('/') ? base : `${base}/`;
    return `${root}${state}.csv`;
  }
  return base;
}

function pageFields(config: SourceConfig | undefined): Record<string, Selector> {
  const fields: Record<string, Selector> = { ...DEFAULT_FIELDS, ...config?.fields };
  const selectors = config?.selectors;
  if (selectors?.name) fields.fullName = selectors.name;
  if (selectors?.title) fields.title = selectors.title;
  if (selectors?.phone) fields.phone = selectors.phone;
  if (selectors?.email) fields.email = selectors.email;
  if (selectors?.address) fields.address = selectors.address;
  if (selectors?.photo) fields.photo = selectors.photo;
  return fields;
}

function isZipType(contentType: string): boolean {
  const type = contentType.toLowerCase();
  return !(type.includes('html') || type.includes('json') || type.startsWith('text/'));
}

function assertZip(contentType: string): void {
  if (!isZipType(contentType)) throw new ValidationError('Download was not a boundary file.');
}

function assertPage(contentType: string): void {
  const type = contentType.toLowerCase();
  if (!type || type.includes('html') || type.includes('text/plain') || type.includes('xml')) return;
  throw new ValidationError('Download was not an HTML page.');
}

function cleanValue(value: string | undefined, kind: 'text' | 'email' | 'phone'): string | null {
  if (!value) return null;
  const text = textContent(value).trim();
  if (!text) return null;
  if (kind === 'email') {
    const email =
      text
        .replace(/^mailto:/i, '')
        .split('?')[0]
        ?.trim() ?? '';
    return email.includes('@') ? email : null;
  }
  if (kind === 'phone') {
    const phone = text.replace(/^tel:/i, '').trim();
    return phone.length > 0 ? phone : null;
  }
  return text;
}

const LEADERSHIP_SUFFIX =
  /,\s*(?:council\s+)?(?:vice[\s-]+)?(?:president|chair(?:man|woman|person)?|mayor|pro\s+tem(?:pore)?)\b.*$/i;

/** "Marilyn Balcombe, President" is Marilyn Balcombe. The name stays the same when the leadership changes. */
function personName(value: string | null): string | null {
  if (!value) return null;
  const name = tidyHyphens(value.replace(LEADERSHIP_SUFFIX, '').trim());
  return name && name.length > 0 ? name : null;
}

/** "At - Large" and "Fani- González" are typing slips for "At-Large" and "Fani-González". */
function tidyHyphens(value: string | null): string | null {
  return value ? value.replace(/(\p{L})\s*-\s*(?=\p{L})/gu, '$1-') : value;
}

function pageTitle(block: string, selector: Selector, pattern: string | undefined): string | null {
  if (!pattern) return tidyHyphens(cleanValue(extractField(block, selector), 'text'));
  let match: RegExp;
  try {
    match = new RegExp(pattern, 'i');
  } catch {
    return null;
  }
  for (const value of extractElements(block, selector)) {
    const text = tidyHyphens(cleanValue(value, 'text'));
    const found = text ? match.exec(text) : null;
    // A capture group picks the seat out of a longer line ("PresidentAt-Large" to "At-Large").
    if (found) return found[1]?.trim() || text;
  }
  return null;
}

/**
 * An <img src> as an absolute https URL. Next.js sites serve "/_next/image?url=<original>", so the
 * original file is used instead of the resizing proxy.
 */
function pagePhotoUrl(src: string | undefined, pageUrl: string | undefined): string | null {
  const raw = src?.replace(/&amp;/g, '&').trim();
  if (!raw || raw.startsWith('data:')) return null;
  let url: URL;
  try {
    url = new URL(raw, pageUrl);
  } catch {
    return null;
  }
  if (url.pathname === '/_next/image') {
    const original = url.searchParams.get('url');
    if (original) {
      try {
        url = new URL(original, url);
      } catch {
        return null;
      }
    }
  }
  return url.protocol === 'https:' && url.href.length <= 2048 ? url.href : null;
}

function pageOfficeName(
  config: SourceConfig | undefined,
  title: string | null | undefined,
): string {
  if (config?.officeName) return config.officeName;
  if (config?.officePrefix) return title ? `${config.officePrefix}, ${title}` : config.officePrefix;
  return title ?? 'Office';
}

/**
 * An office is one seat. When a page lists several people for the same seat name, such as four
 * "At-Large" councilmembers, they get "(Seat 1)", "(Seat 2)" ... in page order, so none replaces another.
 */
const photoPages = new WeakMap<RawSnapshot, CaptionedPhoto[]>();

/**
 * Raise this when page reading changes what a page yields (a new field, a new order), so every page
 * source is read again once on its next run instead of being skipped as unchanged.
 */
const PAGE_READER_VERSION = 3; // 3: Maryland Manual pages give the body's office address.

/**
 * The portraits on the source's photo page. Best effort: a photo page that is not allowed, blocked
 * by robots.txt, or not answering leaves the roster without photos instead of failing the run.
 */
async function captionedPhotos(
  ctx: CollectorContext,
  allowed: string[] | undefined,
): Promise<CaptionedPhoto[]> {
  const photoPage = ctx.source.config.photoPage;
  if (!photoPage) return [];
  try {
    const url = new URL(photoPage.url);
    if (url.protocol !== 'https:') return [];
    if (allowed && allowed.length > 0 && !allowed.includes(url.host)) return [];
    await ctx.pace?.wait();
    const robots = await load(ctx, new URL('/robots.txt', url.origin).toString());
    if (robots.status === 200 && robotsDisallows(decoder.decode(robots.body), url.pathname)) return [];
    await ctx.pace?.wait();
    const response = await load(ctx, url.toString());
    if (response.status !== 200) return [];
    const html = decoder.decode(response.body);
    return extractElements(html, photoPage.item).flatMap((block) => {
      const caption = cleanValue(extractField(block, photoPage.caption), 'text');
      const photoUrl = pagePhotoUrl(extractField(block, photoPage.photo), url.toString());
      return caption && photoUrl ? [{ caption, photoUrl }] : [];
    });
  } catch (err) {
    if (isAppError(err)) return [];
    throw err;
  }
}

/** A Maryland Manual municipal page as page records, reviewed like any other page source. */
function mdManualRecords(
  html: string,
  config: SourceConfig,
  photos: CaptionedPhoto[],
): NormalisedRecord[] {
  const members = mdManualMembers(html);
  // The body meets and keeps its office at one address (City Hall); every member's seat gets it.
  const address = mdManualAddress(html);
  const portraits = matchPagePhotos(
    members.map((member) => member.fullName),
    photos,
  );
  const seats = new SeatNamer(members.map((member) => member.officeName));
  return members.map((member) => ({
    matchKey: `page:${config.jurisdictionGeoid ?? ''}:${member.fullName.toLowerCase()}`,
    entityType: 'OFFICE',
    fields: {
      directory: JSON.stringify({
        officeId: null,
        officeName: seats.next(member.officeName).slice(0, 150),
        jurisdictionGeoid: config.jurisdictionGeoid ?? null,
        fullName: member.fullName,
        title: member.officeName,
        phone: null,
        email: null,
        address,
        ...(portraits.get(member.fullName) ? { photoUrl: portraits.get(member.fullName) } : {}),
        // The head of the body (Mayor, President) above the members, who keep their seat order.
        displayOrder: member.member ? 10 : 1,
      }),
    },
  }));
}

class SeatNamer {
  private readonly totals = new Map<string, number>();
  private readonly seen = new Map<string, number>();

  constructor(names: string[] = []) {
    for (const name of names) this.totals.set(name, (this.totals.get(name) ?? 0) + 1);
  }

  next(name: string): string {
    const count = (this.seen.get(name) ?? 0) + 1;
    this.seen.set(name, count);
    return count > 1 || (this.totals.get(name) ?? 0) > 1 ? `${name} (Seat ${count})` : name;
  }
}

function isUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
}

function absorbTigerGeoJson(
  features: TigerFeature[],
  geojson: Uint8Array,
  layerId: TigerLayerId,
  postal: string,
  fips: string,
): void {
  let parsed: unknown;
  try {
    parsed = JSON.parse(decoder.decode(geojson)) as unknown;
  } catch {
    throw new ValidationError('Boundary file could not be parsed.');
  }
  for (const feature of featuresOf(parsed)) {
    const props = objectOf(feature.properties);
    if (!keepTigerFeature(props, layerId, postal, fips)) continue;
    features.push({ geometry: feature.geometry, properties: { ...props, tigerLayer: layerId } });
  }
}

function featuresOf(value: unknown): TigerFeature[] {
  if (
    !value ||
    typeof value !== 'object' ||
    !('features' in value) ||
    !Array.isArray(value.features)
  )
    return [];
  return value.features.filter(
    (item): item is TigerFeature => Boolean(item) && typeof item === 'object',
  );
}

function objectOf(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  return value as Record<string, unknown>;
}

function stringOf(value: unknown): string | null {
  if (typeof value === 'string' && value.trim().length > 0) return value.trim();
  if (typeof value === 'number') return String(value);
  return null;
}

function parseCsv(text: string): Record<string, string>[] {
  const lines = splitCsv(text).filter((line) => line.some((cell) => cell.length > 0));
  const header = lines[0];
  if (!header) return [];
  return lines.slice(1).map((cells) => {
    const row: Record<string, string> = {};
    header.forEach((key, index) => {
      const value = cells[index];
      if (value !== undefined) row[key.trim()] = value.trim();
    });
    return row;
  });
}

function splitCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    if (quoted) {
      if (char === '"' && text[i + 1] === '"') {
        cell += '"';
        i += 1;
      } else if (char === '"') quoted = false;
      else cell += char ?? '';
      continue;
    }
    if (char === '"') quoted = true;
    else if (char === ',') {
      row.push(cell);
      cell = '';
    } else if (char === '\n') {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else if (char !== '\r') cell += char ?? '';
  }
  row.push(cell);
  rows.push(row);
  return rows;
}

/**
 * Minimal YAML for legislators-current.yaml: a top-level list of maps, nested maps,
 * a list of scalars (id.fec), and a list of maps (terms) at indent 2 or 4.
 */
export function parseSimpleYaml(text: string): unknown[] {
  const rows: Record<string, unknown>[] = [];
  let current: Record<string, unknown> | undefined;
  const frames: { indent: number; record: Record<string, unknown> }[] = [];
  let pending: { indent: number; owner: Record<string, unknown>; key: string } | undefined;
  let seq: { indent: number; record: Record<string, unknown> } | undefined;

  const parentAt = (indent: number): Record<string, unknown> | undefined => {
    if (seq && indent > seq.indent) return seq.record;
    if (seq && indent <= seq.indent) seq = undefined;
    while (frames.length > 1 && (frames[frames.length - 1]?.indent ?? 0) >= indent) frames.pop();
    return frames[frames.length - 1]?.record;
  };

  const openMap = (
    owner: Record<string, unknown>,
    opened: { key: string; child: Record<string, unknown> },
    keyIndent: number,
  ) => {
    frames.push({ indent: keyIndent, record: opened.child });
    pending = { indent: keyIndent, owner, key: opened.key };
  };

  for (const raw of text.split(/\r?\n/)) {
    if (!raw.trim() || raw.trimStart().startsWith('#')) continue;
    const indent = raw.length - raw.trimStart().length;
    const line = raw.trim();
    if (line === '---' || line === '...') continue;

    if (indent === 0 && line.startsWith('- ')) {
      current = {};
      rows.push(current);
      frames.length = 0;
      frames.push({ indent: 0, record: current });
      pending = undefined;
      seq = undefined;
      const opened = assignKey(current, line.slice(2));
      if (opened) openMap(current, opened, 2);
      continue;
    }
    if (!current) continue;
    if (pending && !line.startsWith('- ') && indent <= pending.indent) pending = undefined;

    if (line.startsWith('- ')) {
      if (!pending || indent < pending.indent) continue;
      const items = Array.isArray(pending.owner[pending.key])
        ? (pending.owner[pending.key] as unknown[])
        : [];
      pending.owner[pending.key] = items;
      const body = line.slice(2).trim();
      if (body.includes(':')) {
        const item: Record<string, unknown> = {};
        items.push(item);
        seq = { indent, record: item };
        const opened = assignKey(item, body);
        if (opened) openMap(item, opened, indent + 2);
      } else {
        items.push(scalar(body));
        seq = undefined;
      }
      continue;
    }

    const owner = parentAt(indent);
    if (!owner) continue;
    const opened = assignKey(owner, line);
    if (opened) openMap(owner, opened, indent);
  }
  return rows;
}

function joinName(name: Record<string, unknown>): string | null {
  const first = stringOf(name.first);
  const last = stringOf(name.last);
  const full = [first, last].filter((part) => part !== null).join(' ');
  return full.length > 0 ? full : null;
}

function assignKey(
  target: Record<string, unknown>,
  body: string,
): { key: string; child: Record<string, unknown> } | undefined {
  const split = body.indexOf(':');
  if (split <= 0) return undefined;
  const key = body.slice(0, split).trim();
  const rawValue = body.slice(split + 1).trim();
  if (!key) return undefined;
  if (rawValue.length === 0) {
    const child: Record<string, unknown> = {};
    target[key] = child;
    return { key, child };
  }
  target[key] = scalar(rawValue);
  return undefined;
}

function scalar(value: string): string | null {
  const trimmed = value.trim().replace(/^['"]|['"]$/g, '');
  return trimmed.length > 0 ? trimmed : null;
}
