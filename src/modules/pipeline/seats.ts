import { stateFips } from './tiger.js';
import type { NormalisedRecord } from './types.js';

export interface SeatInput {
  state: string | null;
  kind: 'sen' | 'rep' | 'upper' | 'lower' | null;
  district: string | null;
  senateClass: string | null;
  stateRank: string | null;
  personKey: string;
  start: string | null;
  end: string | null;
  email: string | null;
  photoUrl: string | null;
  website: string | null;
  phone?: string | null;
  address?: string | null;
  contactForm?: string | null;
  capitolAddress?: string | null;
  districtAddress?: string | null;
}

/** Fields carried on an official record so the loader can create the office and the term. */
export function seatFields(input: SeatInput): Record<string, string | null> {
  if (!input.state || !input.kind) return {};
  let fips: string;
  try {
    fips = stateFips(input.state);
  } catch {
    return {};
  }
  const termStart = isoDate(input.start);
  const termEnd = isoDate(input.end);
  const contactEmail = emailOrNull(input.email);
  const photoUrl = httpsOrNull(input.photoUrl);
  const website = httpsOrNull(input.website);
  const extras: Record<string, string | null> = {};
  if (termStart) extras.termStart = termStart;
  if (termEnd) extras.termEnd = termEnd;
  if (contactEmail) extras.contactEmail = contactEmail;
  if (photoUrl) extras.photoUrl = photoUrl;
  if (website) extras.website = website;
  const phone = input.phone?.trim();
  if (phone) extras.phone = phone;
  const address = input.address?.trim();
  if (address) extras.address = address;
  const contactForm = httpsOrNull(input.contactForm ?? null);
  if (contactForm) extras.contactUrl = contactForm;
  const capitol = input.capitolAddress?.trim();
  if (capitol) extras.capitolAddress = capitol;
  const districtOffice = input.districtAddress?.trim();
  if (districtOffice) extras.districtAddress = districtOffice;

  if (input.kind === 'sen') {
    const seat = senateSeat(input.senateClass, input.stateRank, input.personKey);
    return {
      title: 'U.S. Senator',
      officeName: `United States Senator, ${seat.label}`,
      seatLabel: seat.label,
      officeKey: `seat:senate:${fips}:${seat.key}`,
      jurisdictionType: 'STATE',
      jurisdictionGeoid: fips,
      ...extras,
    };
  }

  const district = normalizeDistrict(input.district);
  if (!district) return {};
  if (input.kind === 'rep') {
    const geoid = `${fips}${padDistrict(district, 2)}`;
    return {
      title: 'U.S. Representative',
      officeName: 'United States Representative',
      seatLabel: district,
      officeKey: `seat:cd:${geoid}`,
      jurisdictionType: 'CONGRESSIONAL_DISTRICT',
      jurisdictionGeoid: geoid,
      ...extras,
    };
  }
  const geoid = `${fips}${padDistrict(district, 3)}`;
  const upper = input.kind === 'upper';
  const title = upper ? 'State Senator' : lowerChamberTitle(input.state);
  return {
    title,
    officeName: title,
    seatLabel: district,
    officeKey: `seat:${upper ? 'sldu' : 'sldl'}:${geoid}`,
    jurisdictionType: upper ? 'STATE_SENATE_DISTRICT' : 'STATE_HOUSE_DISTRICT',
    jurisdictionGeoid: geoid,
    ...extras,
  };
}

/** States whose lower chamber is a House of Delegates, so its members are delegates. */
const DELEGATE_STATES = new Set(['MD', 'VA', 'WV']);

/** The official title of a lower-chamber member: "State Delegate" in Maryland, Virginia and West Virginia. */
export function lowerChamberTitle(state: string): string {
  return DELEGATE_STATES.has(state.toUpperCase()) ? 'State Delegate' : 'State Representative';
}

/**
 * Many state legislative districts elect more than one member (Maryland House District 4 elects
 * three delegates). The loader keeps one current holder per office, so members sharing a district
 * key would replace one another and only the last would remain. Give each member of a shared
 * district its own seat: the longest serving keeps the district's key, so the office already on
 * record stays with them, and the others get ":2", ":3", and so on. Changes the records in place.
 */
export function splitSharedSeats(records: NormalisedRecord[]): NormalisedRecord[] {
  const byKey = new Map<string, NormalisedRecord[]>();
  for (const record of records) {
    const key = record.fields.officeKey;
    if (record.entityType !== 'OFFICIAL' || !key || !/^seat:sld[ul]:/.test(key)) continue;
    const group = byKey.get(key);
    if (group) group.push(record);
    else byKey.set(key, [record]);
  }
  for (const [key, group] of byKey) {
    if (group.length < 2) continue;
    group.sort(
      (a, b) =>
        (a.fields.termStart ?? '9999').localeCompare(b.fields.termStart ?? '9999') ||
        a.matchKey.localeCompare(b.matchKey),
    );
    group.forEach((record, index) => {
      if (index > 0) record.fields.officeKey = `${key}:${index + 1}`;
      // Office names are unique within a district, as with "Councilmember, At-Large (Seat 1)".
      const name = record.fields.officeName;
      if (name) record.fields.officeName = `${name} (Seat ${index + 1})`;
    });
  }
  return records;
}

/** The nationwide jurisdiction that holds the President and Vice President. It has no boundary: every lookup includes it. */
export const NATION_GEOID = 'US';

export function chamberKind(value: string | null): SeatInput['kind'] {
  const text = value?.trim().toLowerCase() ?? '';
  if (text === 'sen' || text === 'senate') return 'sen';
  if (text === 'rep' || text === 'house') return 'rep';
  // Nebraska's one chamber is "legislature" in Open States; Census files its districts as SLDU.
  if (text === 'upper' || text === 'legislature') return 'upper';
  if (text === 'lower') return 'lower';
  return null;
}

function senateSeat(senateClass: string | null, stateRank: string | null, personKey: string): { label: string; key: string } {
  const klass = senateClass?.replace(/\D/g, '') ?? '';
  if (klass === '1' || klass === '2' || klass === '3') return { label: `Class ${klass}`, key: `class-${klass}` };
  const rank = stateRank?.trim().toLowerCase() ?? '';
  if (rank === 'senior' || rank === 'junior') {
    const label = rank === 'senior' ? 'Senior' : 'Junior';
    return { label, key: rank };
  }
  return { label: personKey, key: personKey };
}

/** Names a Census district may use for a seat label such as "10th Bristol". */
export function districtNameCandidates(label: string): string[] {
  const text = label.trim();
  if (!text) return [];
  const base = text.replace(/\s+district$/i, '').trim();
  return [...new Set([text, `${base} District`, `State House District ${base}`, `State Senate District ${base}`])];
}

function normalizeDistrict(value: string | null): string | null {
  const text = value?.trim() ?? '';
  if (!text) return null;
  if (/^at-?large$/i.test(text)) return '0';
  return text.toUpperCase();
}

/** Census GEOID district part: 2 digits for Congress, 3 for a state legislative district. A letter suffix keeps its place. */
export function padDistrict(district: string, width: number): string {
  const match = /^(\d+)([A-Z]*)$/.exec(district.toUpperCase());
  if (!match) return district.toUpperCase().slice(0, width);
  const digits = match[1] ?? '';
  const suffix = match[2] ?? '';
  const pad = Math.max(width - suffix.length, 1);
  return `${digits.padStart(pad, '0')}${suffix}`.slice(0, width);
}

function isoDate(value: string | null): string | null {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  return value;
}

function emailOrNull(value: string | null): string | null {
  const text = value?.trim() ?? '';
  if (!text.includes('@') || text.length > 254) return null;
  return text;
}

function httpsOrNull(value: string | null): string | null {
  const text = value?.trim() ?? '';
  if (!text.startsWith('https://') || text.length > 2048) return null;
  return text;
}
