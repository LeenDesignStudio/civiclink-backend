import { stateName } from './executives.js';
import { officePhotos, sameName, type OfficeHolder } from './office-photos.js';
import { USER_AGENT, type HttpFetcher, type NormalisedRecord } from './types.js';

/**
 * Photos for state legislators that Open States has no image for, in every state:
 * 1. The legislature's own roster page, where a parser exists (Maryland). A photo is used only when
 *    the chamber and district match and the name agrees, and only when exactly one member fits.
 * 2. Otherwise Wikidata: a current member of that state's chamber with the same name, and only when
 *    exactly one Wikidata person fits.
 */

type Chamber = 'upper' | 'lower';

export interface RosterPhoto {
  chamber: Chamber;
  district: string;
  name: string;
  photoUrl: string;
}

interface Roster {
  pages: { chamber: Chamber; url: string }[];
  parse(html: string, pageUrl: string, chamber: Chamber): RosterPhoto[];
}

const ROSTERS: Record<string, Roster> = {
  MD: {
    pages: [
      { chamber: 'upper', url: 'https://mgaleg.maryland.gov/mgawebsite/Members/Index/senate' },
      { chamber: 'lower', url: 'https://mgaleg.maryland.gov/mgawebsite/Members/Index/house' },
    ],
    // <img class="rounded" src="/2027RS/images/kagan01.jpg" alt="Kagan, Cheryl C." ...> Kagan, Cheryl C. District 17
    parse(html, pageUrl, chamber) {
      const pattern =
        /<img class="rounded" src="([^"]+)" alt="([^"]+)"[^>]*\/?>\s*[^<]*?District\s+([0-9]{1,2}[A-C]?)\b/g;
      return [...html.matchAll(pattern)].flatMap((match) => {
        const photoUrl = absoluteHttps(match[1] ?? '', pageUrl);
        const name = lastFirst(match[2] ?? '');
        const district = match[3] ?? '';
        return photoUrl && name && district ? [{ chamber, district, name, photoUrl }] : [];
      });
    },
  },
};

export function hasLegislatureRoster(state: string | null | undefined): boolean {
  return Boolean(state && ROSTERS[state.toUpperCase()]);
}

export async function legislaturePhotos(
  fetch: HttpFetcher,
  state: string,
  userAgent: string = USER_AGENT,
): Promise<RosterPhoto[]> {
  const roster = ROSTERS[state.toUpperCase()];
  if (!roster) return [];
  const photos: RosterPhoto[] = [];
  for (const page of roster.pages) {
    let response;
    try {
      response = await fetch.get(page.url, {
        maxBytes: 5_000_000,
        timeoutMs: 30_000,
        headers: { 'user-agent': userAgent, accept: 'text/html' },
      });
    } catch {
      continue;
    }
    if (response.status !== 200) continue;
    photos.push(...roster.parse(new TextDecoder().decode(response.body), page.url, page.chamber));
  }
  return photos;
}

/** Sets photoUrl on records that have none. Returns how many were filled. */
export function fillLegislaturePhotos(records: NormalisedRecord[], photos: RosterPhoto[]): number {
  let filled = 0;
  for (const record of records) {
    if (record.fields.photoUrl) continue;
    const chamber = chamberOf(record.fields.officeKey ?? null);
    const district = normalise(record.fields.seatLabel ?? null);
    const fullName = record.fields.fullName;
    if (!chamber || !district || !fullName) continue;
    const found = photos.filter(
      (photo) =>
        photo.chamber === chamber &&
        normalise(photo.district) === district &&
        sameName(photo.name, fullName),
    );
    const only = found.length === 1 ? found[0] : undefined;
    if (!only) continue;
    record.fields.photoUrl = only.photoUrl;
    filled += 1;
  }
  return filled;
}

function chamberOf(officeKey: string | null): Chamber | null {
  if (officeKey?.startsWith('seat:sldu:')) return 'upper';
  if (officeKey?.startsWith('seat:sldl:')) return 'lower';
  return null;
}

function normalise(district: string | null): string | null {
  const text = district
    ?.trim()
    .toUpperCase()
    .replace(/^0+(?=\d)/, '');
  return text || null;
}

function lastFirst(value: string): string {
  const [last, first] = value.split(',', 2).map((part) => part.trim());
  return first && last ? `${first} ${last}` : value.trim();
}

function absoluteHttps(src: string, pageUrl: string): string | null {
  try {
    const url = new URL(src.replace(/&amp;/g, '&'), pageUrl);
    return url.protocol === 'https:' ? url.href : null;
  } catch {
    return null;
  }
}

/** Wikidata names for a state's chambers. Labels that do not exist simply match nothing. */
export function chamberLabels(state: string, chamber: Chamber): string[] {
  const name = stateName(state);
  if (!name) return [];
  if (chamber === 'upper') {
    // Nebraska's one chamber is "the Legislature"; its districts are upper-house districts.
    return [
      `member of the ${name} Senate`,
      `member of the ${name} State Senate`,
      `member of the ${name} Legislature`,
    ];
  }
  return [
    `member of the ${name} House of Representatives`,
    `member of the ${name} House of Delegates`,
    `member of the ${name} State Assembly`,
    `member of the ${name} Assembly`,
    `member of the ${name} General Assembly`,
    `member of the ${name} Legislature`,
  ];
}

/**
 * Photo URLs by record matchKey for the legislators in `records` that have none. Never throws:
 * a source that cannot be read leaves those legislators as they were.
 */
export async function legislatorPhotos(
  fetch: HttpFetcher,
  state: string,
  records: NormalisedRecord[],
  userAgent: string = USER_AGENT,
): Promise<Map<string, string>> {
  const found = new Map<string, string>();
  const missing = records.filter(
    (record) => !record.fields.photoUrl && chamberOf(record.fields.officeKey ?? null),
  );
  if (missing.length === 0) return found;
  if (hasLegislatureRoster(state)) {
    const copies = missing.map((record) => ({ ...record, fields: { ...record.fields } }));
    fillLegislaturePhotos(copies, await legislaturePhotos(fetch, state, userAgent));
    for (const copy of copies)
      if (copy.fields.photoUrl) found.set(copy.matchKey, copy.fields.photoUrl);
  }
  const holders: OfficeHolder[] = missing.flatMap((record) => {
    const chamber = chamberOf(record.fields.officeKey ?? null);
    const fullName = record.fields.fullName;
    if (found.has(record.matchKey) || !chamber || !fullName) return [];
    return [{ key: record.matchKey, fullName, positionLabels: chamberLabels(state, chamber) }];
  });
  if (holders.length === 0) return found;
  try {
    for (const [key, url] of await officePhotos(fetch, holders, userAgent)) found.set(key, url);
  } catch {
    // Wikidata unavailable or returned something unreadable: keep what the roster gave.
  }
  return found;
}
