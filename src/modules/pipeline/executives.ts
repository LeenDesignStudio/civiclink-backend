import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { isAppError, UpstreamError, ValidationError } from '../../lib/errors.js';
import { officeLookups, sameName, type OfficeHolder, type OfficeLookups } from './office-photos.js';
import { stateFips } from './tiger.js';
import {
  snapshotFrom,
  USER_AGENT,
  type Collector,
  type CollectorContext,
  type NormalisedRecord,
  type RawSnapshot,
} from './types.js';

const GOVERNOR_URL = 'https://www.nga.org/governors/';
const CABINET_URL = 'https://www.whitehouse.gov/administration/cabinet/';

/** Fifty states. Territories on the governors page have no Census state row here. */
const STATE_POSTAL: Record<string, string> = {
  alabama: 'AL',
  alaska: 'AK',
  arizona: 'AZ',
  arkansas: 'AR',
  california: 'CA',
  colorado: 'CO',
  connecticut: 'CT',
  delaware: 'DE',
  florida: 'FL',
  georgia: 'GA',
  hawaii: 'HI',
  idaho: 'ID',
  illinois: 'IL',
  indiana: 'IN',
  iowa: 'IA',
  kansas: 'KS',
  kentucky: 'KY',
  louisiana: 'LA',
  maine: 'ME',
  maryland: 'MD',
  massachusetts: 'MA',
  michigan: 'MI',
  minnesota: 'MN',
  mississippi: 'MS',
  missouri: 'MO',
  montana: 'MT',
  nebraska: 'NE',
  nevada: 'NV',
  'new hampshire': 'NH',
  'new jersey': 'NJ',
  'new mexico': 'NM',
  'new york': 'NY',
  'north carolina': 'NC',
  'north dakota': 'ND',
  ohio: 'OH',
  oklahoma: 'OK',
  oregon: 'OR',
  pennsylvania: 'PA',
  'rhode island': 'RI',
  'south carolina': 'SC',
  'south dakota': 'SD',
  tennessee: 'TN',
  texas: 'TX',
  utah: 'UT',
  vermont: 'VT',
  virginia: 'VA',
  washington: 'WA',
  'west virginia': 'WV',
  wisconsin: 'WI',
  wyoming: 'WY',
};

interface NamedOffice {
  key: string;
  officeName: string;
  fullName: string;
  party: string | null;
  appointed: boolean;
  termStart: string | null;
  termEnd: string | null;
  displayOrder: number;
  seatLabel?: string;
}

/**
 * Offices that are not in the Congress or Open States files.
 * President and Vice President: elected January 20, 2025.
 * Justices: https://www.supremecourt.gov/about/biographies.aspx — appointed, in seniority order.
 */
const NATIONAL: NamedOffice[] = [
  {
    key: 'president',
    officeName: 'President of the United States',
    fullName: 'Donald J. Trump',
    party: 'Republican',
    appointed: false,
    termStart: '2025-01-20',
    termEnd: '2029-01-20',
    displayOrder: 1,
  },
  {
    key: 'vice-president',
    officeName: 'Vice President of the United States',
    fullName: 'JD Vance',
    party: 'Republican',
    appointed: false,
    termStart: '2025-01-20',
    termEnd: '2029-01-20',
    displayOrder: 2,
  },
  {
    key: 'scotus-chief',
    officeName: 'Chief Justice of the United States',
    fullName: 'John G. Roberts, Jr.',
    party: null,
    appointed: true,
    termStart: '2005-09-29',
    termEnd: null,
    displayOrder: 40,
  },
  {
    key: 'scotus-2',
    officeName: 'Associate Justice of the Supreme Court, Seat 2',
    fullName: 'Clarence Thomas',
    party: null,
    appointed: true,
    termStart: '1991-10-23',
    termEnd: null,
    displayOrder: 41,
    seatLabel: 'Seat 2',
  },
  {
    key: 'scotus-3',
    officeName: 'Associate Justice of the Supreme Court, Seat 3',
    fullName: 'Samuel A. Alito, Jr.',
    party: null,
    appointed: true,
    termStart: '2006-01-31',
    termEnd: null,
    displayOrder: 42,
    seatLabel: 'Seat 3',
  },
  {
    key: 'scotus-4',
    officeName: 'Associate Justice of the Supreme Court, Seat 4',
    fullName: 'Sonia Sotomayor',
    party: null,
    appointed: true,
    termStart: '2009-08-08',
    termEnd: null,
    displayOrder: 43,
    seatLabel: 'Seat 4',
  },
  {
    key: 'scotus-5',
    officeName: 'Associate Justice of the Supreme Court, Seat 5',
    fullName: 'Elena Kagan',
    party: null,
    appointed: true,
    termStart: '2010-08-07',
    termEnd: null,
    displayOrder: 44,
    seatLabel: 'Seat 5',
  },
  {
    key: 'scotus-6',
    officeName: 'Associate Justice of the Supreme Court, Seat 6',
    fullName: 'Neil M. Gorsuch',
    party: null,
    appointed: true,
    termStart: '2017-04-10',
    termEnd: null,
    displayOrder: 45,
    seatLabel: 'Seat 6',
  },
  {
    key: 'scotus-7',
    officeName: 'Associate Justice of the Supreme Court, Seat 7',
    fullName: 'Brett M. Kavanaugh',
    party: null,
    appointed: true,
    termStart: '2018-10-06',
    termEnd: null,
    displayOrder: 46,
    seatLabel: 'Seat 7',
  },
  {
    key: 'scotus-8',
    officeName: 'Associate Justice of the Supreme Court, Seat 8',
    fullName: 'Amy Coney Barrett',
    party: null,
    appointed: true,
    termStart: '2020-10-27',
    termEnd: null,
    displayOrder: 47,
    seatLabel: 'Seat 8',
  },
  {
    key: 'scotus-9',
    officeName: 'Associate Justice of the Supreme Court, Seat 9',
    fullName: 'Ketanji Brown Jackson',
    party: null,
    appointed: true,
    termStart: '2022-06-30',
    termEnd: null,
    displayOrder: 48,
    seatLabel: 'Seat 9',
  },
];

/**
 * Elected county executives, checked by hand against each county's own website. The county council
 * page imports cannot reach these offices: their keys differ, and a council import only updates
 * offices it created itself.
 */
export interface CountyExecutive {
  state: string;
  /** Census county GEOID: state FIPS + county FIPS. */
  countyGeoid: string;
  fullName: string;
  party: string | null;
  termStart: string | null;
  termEnd: string | null;
  phone: string | null;
  website: string;
}

export const COUNTY_EXECUTIVES: CountyExecutive[] = [
  {
    // Took office December 7, 2026, per https://www.montgomerycountymd.gov/exec/ (checked
    // December 15, 2026). Marc Elrich, the previous County Executive, now sits on the County
    // Council at large.
    state: 'MD',
    countyGeoid: '24031',
    fullName: 'Will Jawando',
    party: 'Democratic',
    termStart: '2026-12-07',
    termEnd: null,
    phone: '240-777-2550',
    website: 'https://www.montgomerycountymd.gov/exec/',
  },
];

export function parseGovernors(text: string): { state: string; name: string }[] {
  const found = new Map<string, string>();
  const pattern =
    /([A-Z][A-Za-z]+(?:[ \t]+[A-Z][A-Za-z]+){0,3})[ \t]+Gov\.(?!-elect)[ \t]+([A-Za-z][A-Za-z.'’-]{1,40}(?:[ \t]+[A-Za-z][A-Za-z.'’-]{1,40}){0,4})/g;
  for (const match of text.matchAll(pattern)) {
    const stateName = match[1]?.replace(/\s+/g, ' ').trim() ?? '';
    const postal = STATE_POSTAL[stateName.toLowerCase()];
    const name = match[2]?.replace(/\s+/g, ' ').trim() ?? '';
    if (!postal || name.length < 3 || found.has(postal)) continue;
    found.set(postal, name);
  }
  return [...found.entries()].map(([state, name]) => ({ state, name }));
}

export function parseCabinet(text: string): { name: string; office: string }[] {
  const rows: { name: string; office: string }[] = [];
  const seen = new Set<string>();
  const patterns = [
    /<h2[^>]*>\s*([^<]+?)\s*<\/h2>\s*<h3[^>]*>\s*([^<]+?)\s*<\/h3>/gi,
    /^##[ \t]+(.+)[ \t]*\r?\n+[ \t]*###[ \t]+(.+)[ \t]*$/gm,
  ];
  for (const pattern of patterns) {
    for (const match of text.matchAll(pattern)) {
      const name = clean(match[1] ?? '');
      const office = clean(match[2] ?? '');
      const key = office.toLowerCase();
      if (!name || !office || seen.has(key)) continue;
      if (/cabinet|administration/i.test(office)) continue;
      seen.add(key);
      rows.push({ name, office });
    }
    if (rows.length > 0) return rows;
  }
  return rows;
}

interface GovernorRow {
  state: string;
  name: string;
  /** Checked by hand in the saved roster; holds only while the name still matches. */
  party?: string | null;
  termStart?: string | null;
  termEnd?: string | null;
  nextTermStart?: string | null;
  nextTermEnd?: string | null;
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

function isoDate(value: unknown): string | null {
  return typeof value === 'string' && ISO_DATE.test(value) ? value : null;
}

export function executiveRecords(input: {
  governors: GovernorRow[];
  cabinet: { name: string; office: string }[];
}): NormalisedRecord[] {
  if (input.governors.length < 50) {
    throw new ValidationError('The governors roster did not include all 50 states.');
  }
  if (input.cabinet.length < 15) {
    throw new ValidationError('The Cabinet page did not include the department heads.');
  }
  const records: NormalisedRecord[] = [
    {
      matchKey: 'US',
      entityType: 'JURISDICTION',
      fields: {
        name: 'United States',
        geoid: 'US',
        type: 'NATION',
        level: 'FEDERAL',
        state: null,
        subtype: null,
        boundaryVintage: null,
      },
    },
  ];
  for (const office of NATIONAL) records.push(nationalRecord(office));
  input.cabinet.forEach((member, index) => {
    const key = officeSlug(member.office);
    records.push(
      personRecord({
        matchKey: `executive:cabinet:${key}`,
        fullName: member.name,
        officeName: member.office,
        officeKey: `seat:cabinet:${key}`,
        jurisdictionType: 'NATION',
        jurisdictionGeoid: 'US',
        appointed: true,
        displayOrder: 10 + index,
        party: null,
        termStart: null,
        termEnd: null,
        state: null,
        website: 'https://www.whitehouse.gov/administration/cabinet/',
      }),
    );
  });
  for (const governor of input.governors) {
    let fips: string;
    try {
      fips = stateFips(governor.state);
    } catch {
      continue;
    }
    records.push(
      personRecord({
        matchKey: `executive:governor:${governor.state}`,
        fullName: governor.name,
        officeName: 'Governor',
        officeKey: `seat:governor:${fips}`,
        jurisdictionType: 'STATE',
        jurisdictionGeoid: fips,
        appointed: false,
        displayOrder: 1,
        party: governor.party ?? null,
        termStart: governor.termStart ?? null,
        termEnd: governor.termEnd ?? null,
        state: governor.state,
        website: 'https://www.nga.org/governors/',
      }),
    );
  }
  for (const governor of input.governors) {
    if (!governor.nextTermStart) continue;
    let fips: string;
    try {
      fips = stateFips(governor.state);
    } catch {
      continue;
    }
    records.push(
      personRecord({
        matchKey: `executive:governor:${governor.state}`,
        fullName: governor.name,
        officeName: 'Governor',
        officeKey: `seat:governor:${fips}`,
        jurisdictionType: 'STATE',
        jurisdictionGeoid: fips,
        appointed: false,
        displayOrder: 1,
        party: governor.party ?? null,
        termStart: governor.nextTermStart,
        termEnd: governor.nextTermEnd ?? null,
        state: governor.state,
        website: 'https://www.nga.org/governors/',
      }),
    );
  }
  for (const executive of COUNTY_EXECUTIVES) {
    const record = personRecord({
      matchKey: `executive:county:${executive.countyGeoid}`,
      fullName: executive.fullName,
      officeName: 'County Executive',
      officeKey: `seat:county-executive:${executive.countyGeoid}`,
      jurisdictionType: 'COUNTY',
      jurisdictionGeoid: executive.countyGeoid,
      appointed: false,
      // Ahead of the council (100) on the county level.
      displayOrder: 1,
      party: executive.party,
      termStart: executive.termStart,
      termEnd: executive.termEnd,
      state: executive.state,
      website: executive.website,
    });
    if (executive.phone) record.fields.phone = executive.phone;
    records.push(record);
  }
  return records;
}

const SAVED_ROSTER = fileURLToPath(new URL('../../../data/executives.json', import.meta.url));
const SAVED_NOTICE = 'The governors and Cabinet pages could not be read. Used the saved roster.';

const lookupsBySnapshot = new WeakMap<RawSnapshot, OfficeLookups>();
const PHOTO_NOTICE = 'Official portraits and parties could not be read from Wikidata.';

export const executivesCollector: Collector = {
  key: 'civic.executives',
  async fetch(ctx) {
    const snap = await rosterSnapshot(ctx);
    try {
      const holders = officeHolders(recordsOf(snap));
      const lookups = await officeLookups(ctx.fetch, holders, ctx.userAgent ?? USER_AGENT);
      lookupsBySnapshot.set(snap, lookups);
    } catch (err) {
      if (!isAppError(err) && !(err instanceof SyntaxError)) throw err;
      snap.notice = [snap.notice, PHOTO_NOTICE].filter(Boolean).join(' ');
    }
    return snap;
  },
  normalise(raw) {
    const records = recordsOf(raw);
    const lookups = lookupsBySnapshot.get(raw);
    if (lookups) {
      for (const record of records) {
        const photo = lookups.photos.get(record.matchKey);
        if (photo) record.fields.photoUrl = photo;
        // Only governors: their checked party wins, and Wikidata fills in a governor not yet checked.
        if (record.matchKey.startsWith('executive:governor:') && !record.fields.party) {
          const party = lookups.parties.get(record.matchKey);
          if (party) record.fields.party = party;
        }
      }
    }
    return records;
  },
};

async function rosterSnapshot(ctx: CollectorContext): Promise<RawSnapshot> {
  const governorsUrl = ctx.source.config.urls?.[0] ?? (ctx.source.url !== '' ? ctx.source.url : GOVERNOR_URL);
  const cabinetUrl = ctx.source.config.urls?.[1] ?? CABINET_URL;
  try {
    const governors = withSavedRoster(parseGovernors(await readPage(ctx, governorsUrl)), await savedGovernors());
    const cabinet = parseCabinet(await readPage(ctx, cabinetUrl));
    if (governors.length >= 50 && cabinet.length >= 15) {
      return snapshotFrom(
        new TextEncoder().encode(JSON.stringify({ governors, cabinet })),
        'application/json',
      );
    }
  } catch (err) {
    if (!isAppError(err) && !(err instanceof UpstreamError)) throw err;
  }
  const saved = await readFile(SAVED_ROSTER);
  const snap = snapshotFrom(saved, 'application/json');
  snap.notice = SAVED_NOTICE;
  return snap;
}

async function savedGovernors(): Promise<GovernorRow[]> {
  try {
    const parsed = JSON.parse(await readFile(SAVED_ROSTER, 'utf8')) as { governors?: unknown };
    return asGovernors(parsed.governors);
  } catch {
    return [];
  }
}

/** The governors page names no party or term: take the saved values when the same person is still in office. */
export function withSavedParties(live: GovernorRow[], saved: GovernorRow[]): GovernorRow[] {
  return withSavedRoster(live, saved);
}

export function withSavedRoster(live: GovernorRow[], saved: GovernorRow[]): GovernorRow[] {
  return live.map((governor) => {
    const known = saved.find((row) => row.state === governor.state && sameName(row.name, governor.name));
    if (!known) return governor;
    return {
      ...governor,
      ...(known.party ? { party: known.party } : {}),
      ...(known.termStart ? { termStart: known.termStart } : {}),
      ...(known.termEnd ? { termEnd: known.termEnd } : {}),
      ...(known.nextTermStart ? { nextTermStart: known.nextTermStart } : {}),
      ...(known.nextTermEnd ? { nextTermEnd: known.nextTermEnd } : {}),
    };
  });
}

function recordsOf(raw: RawSnapshot): NormalisedRecord[] {
  const parsed = JSON.parse(new TextDecoder().decode(raw.body)) as {
    governors?: unknown;
    cabinet?: unknown;
  };
  return executiveRecords({
    governors: asGovernors(parsed.governors),
    cabinet: asCabinet(parsed.cabinet),
  });
}

/** The Wikidata position labels each roster office may go by. */
export function officeHolders(records: NormalisedRecord[]): OfficeHolder[] {
  return records.flatMap((record) => {
    const fullName = record.fields.fullName;
    const office = record.fields.officeName;
    if (record.entityType !== 'OFFICIAL' || !fullName || !office) return [];
    return [
      {
        key: record.matchKey,
        fullName,
        positionLabels: positionLabels(office, record.fields.state ?? null),
      },
    ];
  });
}

/** "MD" to "Maryland". */
export function stateName(postal: string): string | undefined {
  return STATE_NAMES.get(postal.toUpperCase());
}

const STATE_NAMES = new Map(
  Object.entries(STATE_POSTAL).map(([name, postal]) => [
    postal,
    name.replace(/\b[a-z]/g, (letter) => letter.toUpperCase()),
  ]),
);

function positionLabels(office: string, state: string | null): string[] {
  if (office === 'Governor') {
    const name = state ? STATE_NAMES.get(state) : undefined;
    return name ? [`Governor of ${name}`] : [];
  }
  if (office.startsWith('Associate Justice of the Supreme Court')) {
    return ['Associate Justice of the Supreme Court of the United States'];
  }
  const labels = [office, `United States ${office}`, `${office} of the United States`];
  // The Department of Defense's secondary name; Wikidata keeps the office under Defense.
  if (office === 'Secretary of War') labels.push('United States Secretary of Defense');
  return labels;
}

async function readPage(ctx: CollectorContext, url: string): Promise<string> {
  const response = await ctx.fetch.get(url, {
    maxBytes: ctx.maxBytes,
    timeoutMs: 30_000,
    headers: { 'user-agent': ctx.userAgent ?? USER_AGENT, accept: 'text/html' },
  });
  if (response.status !== 200) throw new ValidationError('The executive roster could not be read.');
  return new TextDecoder().decode(response.body);
}

function nationalRecord(office: NamedOffice): NormalisedRecord {
  return personRecord({
    matchKey: `executive:${office.key}`,
    fullName: office.fullName,
    officeName: office.officeName,
    officeKey: `seat:${office.key}`,
    jurisdictionType: 'NATION',
    jurisdictionGeoid: 'US',
    appointed: office.appointed,
    displayOrder: office.displayOrder,
    party: office.party,
    termStart: office.termStart,
    termEnd: office.termEnd,
    state: null,
    website: office.appointed
      ? 'https://www.supremecourt.gov/about/biographies.aspx'
      : 'https://www.whitehouse.gov/',
    ...(office.seatLabel ? { seatLabel: office.seatLabel } : {}),
  });
}

function personRecord(input: {
  matchKey: string;
  fullName: string;
  officeName: string;
  officeKey: string;
  jurisdictionType: string;
  jurisdictionGeoid: string;
  appointed: boolean;
  displayOrder: number;
  party: string | null;
  termStart: string | null;
  termEnd: string | null;
  state: string | null;
  website: string;
  seatLabel?: string;
}): NormalisedRecord {
  return {
    matchKey: input.matchKey,
    entityType: 'OFFICIAL',
    fields: {
      fullName: input.fullName,
      title: input.officeName,
      officeName: input.officeName,
      officeKey: input.officeKey,
      jurisdictionType: input.jurisdictionType,
      jurisdictionGeoid: input.jurisdictionGeoid,
      selectionMethod: input.appointed ? 'APPOINTED' : 'ELECTED',
      displayOrder: String(input.displayOrder),
      party: input.party,
      termStart: input.termStart,
      termEnd: input.termEnd,
      state: input.state,
      website: input.website,
      seatLabel: input.seatLabel ?? null,
    },
  };
}

function asGovernors(value: unknown): GovernorRow[] {
  if (typeof value === 'string') return parseGovernors(value);
  if (!Array.isArray(value)) return [];
  return value.flatMap((row) => {
    if (!row || typeof row !== 'object') return [];
    const record = row as Record<string, unknown>;
    if (typeof record.state !== 'string' || typeof record.name !== 'string') return [];
    const party = typeof record.party === 'string' && record.party.trim() ? record.party.trim() : null;
    const termStart = isoDate(record.termStart);
    const termEnd = isoDate(record.termEnd);
    const nextTermStart = isoDate(record.nextTermStart);
    const nextTermEnd = isoDate(record.nextTermEnd);
    return [
      {
        state: record.state,
        name: record.name,
        ...(party ? { party } : {}),
        ...(termStart ? { termStart } : {}),
        ...(termEnd ? { termEnd } : {}),
        ...(nextTermStart ? { nextTermStart } : {}),
        ...(nextTermEnd ? { nextTermEnd } : {}),
      },
    ];
  });
}

function asCabinet(value: unknown): { name: string; office: string }[] {
  if (typeof value === 'string') return parseCabinet(value);
  if (!Array.isArray(value)) return [];
  return value.flatMap((row) => {
    if (!row || typeof row !== 'object') return [];
    const record = row as Record<string, unknown>;
    if (typeof record.name !== 'string' || typeof record.office !== 'string') return [];
    return [{ name: record.name, office: record.office }];
  });
}

function clean(value: string): string {
  return value
    .replace(/<[^>]+>/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function officeSlug(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 60);
}
