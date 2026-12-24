import type { GovLevel, JurisdictionType, TermStatus } from './civic.dto.js';

export const OFFICE_BRANCHES = ['EXECUTIVE', 'LEGISLATIVE', 'JUDICIAL', 'OTHER'] as const;
export type OfficeBranch = (typeof OFFICE_BRANCHES)[number];

export const OFFICE_REPRESENTATIONS = ['DIRECT', 'STATEWIDE', 'NATIONAL_LEADERSHIP', 'JUDICIAL'] as const;
export type OfficeRepresentation = (typeof OFFICE_REPRESENTATIONS)[number];

export const OFFICE_SEAT_STATUSES = ['ACTIVE', 'VACANT', 'ACTING', 'ELECT'] as const;
export type OfficeSeatStatus = (typeof OFFICE_SEAT_STATUSES)[number];

export interface ClassifiableOffice {
  name: string;
  officeType?: 'ELECTED' | 'APPOINTED' | 'DEPARTMENT' | 'COMMISSION' | null | undefined;
  jurisdiction: { type: JurisdictionType; level: GovLevel };
}

const JUDICIAL_NAME = /\b(judge|justice|court|magistrate)\b/i;
const LEGISLATIVE_NAME =
  /\b(senator|representative|delegate|assembly(?:member|man|woman)?|legislat\w*|council\w*|alder\w*|selectm[ae]n|supervisor|freeholder|speaker|whip|pro tempore)\b/i;
/** County and city commissioners sit on the governing board; "Commissioner of Revenue" runs an office. */
const BOARD_COMMISSIONER = /\bcommissioners?\b(?!\s+of\b)/i;
const BOARD_TYPES: ReadonlySet<JurisdictionType> = new Set(['COUNTY', 'MUNICIPALITY']);
const EXECUTIVE_NAME =
  /\b(president|governor|mayor|executive|secretary|attorney general|comptroller|treasurer|auditor|sheriff|administrator|manager|director|commissioner of|clerk|assessor|surveyor|coroner|register|recorder|superintendent)\b/i;
/** "United States Trade Representative" heads an executive office; it is not a legislator. */
const EXECUTIVE_EXCEPTION = /\btrade representative\b/i;

const LEGISLATIVE_TYPES: ReadonlySet<JurisdictionType> = new Set([
  'CONGRESSIONAL_DISTRICT',
  'STATE_SENATE_DISTRICT',
  'STATE_HOUSE_DISTRICT',
  'COUNTY_COUNCIL_DISTRICT',
  'WARD',
]);

/**
 * The branch an office belongs to, when no admin has set one. Courts are judicial; seats elected
 * by district and named councils and chambers are legislative; named executives and appointed
 * department heads are executive. School boards and special-district boards are OTHER.
 */
export function deriveBranch(office: ClassifiableOffice): OfficeBranch {
  const name = office.name;
  if (JUDICIAL_NAME.test(name) && !/\battorney general\b/i.test(name)) {
    // "Clerk of the Circuit Court" serves the court.
    return 'JUDICIAL';
  }
  if (EXECUTIVE_EXCEPTION.test(name)) return 'EXECUTIVE';
  if (office.jurisdiction.level === 'EDUCATION' || office.jurisdiction.level === 'SPECIAL') return 'OTHER';
  if (LEGISLATIVE_TYPES.has(office.jurisdiction.type)) return 'LEGISLATIVE';
  if (LEGISLATIVE_NAME.test(name)) return 'LEGISLATIVE';
  if (BOARD_COMMISSIONER.test(name) && BOARD_TYPES.has(office.jurisdiction.type)) return 'LEGISLATIVE';
  if (EXECUTIVE_NAME.test(name)) return 'EXECUTIVE';
  if (office.officeType === 'DEPARTMENT' || office.officeType === 'APPOINTED') return 'EXECUTIVE';
  return 'OTHER';
}

/**
 * Whom the office answers to, seen from a resident. National offices other than members of Congress
 * are national leadership (President, Vice President, Cabinet). State-level offices, U.S. Senators
 * included, are statewide. Everything elected or run for the resident's own district, county, city,
 * school district or special district is DIRECT. Courts are JUDICIAL at every level.
 */
export function deriveRepresentation(office: ClassifiableOffice, branch: OfficeBranch): OfficeRepresentation {
  if (branch === 'JUDICIAL') return 'JUDICIAL';
  if (office.jurisdiction.type === 'NATION') return 'NATIONAL_LEADERSHIP';
  if (office.jurisdiction.type === 'STATE') return 'STATEWIDE';
  return 'DIRECT';
}

export function classifyOffice(
  office: ClassifiableOffice & { branch?: OfficeBranch | null; representation?: OfficeRepresentation | null },
): { branch: OfficeBranch; representation: OfficeRepresentation } {
  const branch = office.branch ?? deriveBranch(office);
  const representation = office.representation ?? deriveRepresentation(office, branch);
  return { branch, representation };
}

/**
 * Seat status for the card. VACANT: nobody holds it. ACTING: an acting holder. ELECT: the holder on
 * record has won or been named but the term has not started. Otherwise ACTIVE, which includes a seat
 * whose holder CivicLink does not know (see holderUnknown).
 */
export function seatStatus(input: {
  vacant: boolean;
  termStatus: TermStatus | null;
  termStart: Date | null;
  now: Date;
}): OfficeSeatStatus {
  if (input.vacant) return 'VACANT';
  if (input.termStatus === 'ACTING') return 'ACTING';
  if (input.termStart && input.termStart.getTime() > input.now.getTime()) return 'ELECT';
  return 'ACTIVE';
}

/**
 * The title residents should see. Importers number seats that share a title so each office name is
 * unique ("Councilmember, At-Large (Seat 2)", "State Delegate (Seat 3)", "Associate Justice of the
 * Supreme Court, Seat 4"). Those numbers are not official, so the title leaves them out. Real
 * designations stay: "Councilmember, District 3", "United States Senator, Class 1".
 */
export function officeTitle(name: string): string {
  return name.replace(/\s*\(Seat \d+\)$/i, '').replace(/,\s*Seat \d+$/i, '').trim() || name;
}

export const CONSTITUENCY_TYPES = ['NATIONWIDE', 'STATEWIDE', 'AT_LARGE', 'DISTRICT', 'APPOINTED'] as const;
export type ConstituencyType = (typeof CONSTITUENCY_TYPES)[number];

const DISTRICT_TYPES: ReadonlySet<JurisdictionType> = new Set([
  'CONGRESSIONAL_DISTRICT',
  'STATE_SENATE_DISTRICT',
  'STATE_HOUSE_DISTRICT',
  'COUNTY_COUNCIL_DISTRICT',
  'SCHOOL_BOARD_DISTRICT',
  'WARD',
]);

/** "Councilmember, District 3" and "Board of Education Member, District 2": a seat for one district. */
const DISTRICT_SEAT = /\bDistrict\s+([0-9]{1,3}[A-Z]?)\b/;

/**
 * Who chooses the holder, seen from a resident. Appointed offices (the Maryland Treasurer, chosen
 * by the General Assembly, and judges, appointed and then retained by voters) are APPOINTED. Elected
 * offices are NATIONWIDE, STATEWIDE, DISTRICT (a district of the place) or AT_LARGE (the whole county,
 * city, school system or special district votes).
 */
export function deriveConstituency(office: {
  name: string;
  selectionMethod: 'ELECTED' | 'APPOINTED';
  jurisdiction: { type: JurisdictionType };
}): ConstituencyType {
  if (office.selectionMethod === 'APPOINTED') return 'APPOINTED';
  const type = office.jurisdiction.type;
  if (type === 'NATION') return 'NATIONWIDE';
  if (type === 'STATE') return 'STATEWIDE';
  if (DISTRICT_TYPES.has(type)) return 'DISTRICT';
  if (DISTRICT_SEAT.test(office.name)) return 'DISTRICT';
  return 'AT_LARGE';
}

/** The district number in a seat name ("Councilmember, District 3" is "3"). */
export function districtSeat(name: string): string | null {
  return DISTRICT_SEAT.exec(name)?.[1] ?? null;
}

export const PARTY_AFFILIATIONS = [
  'DEMOCRATIC',
  'REPUBLICAN',
  'INDEPENDENT',
  'NONPARTISAN',
  'NO_PARTY_AFFILIATION',
  'OTHER',
  'UNKNOWN',
] as const;
export type PartyAffiliation = (typeof PARTY_AFFILIATIONS)[number];

/**
 * The holder's party as one value, keeping apart what a free-text party blurs:
 * INDEPENDENT (runs as an independent), NONPARTISAN (the seat is filled without party labels),
 * NO_PARTY_AFFILIATION (registered without a party: "unaffiliated", "unenrolled", "no party"), and
 * UNKNOWN (CivicLink has no party on record for a partisan or unrecorded seat). Fusion tickets
 * ("Democratic/Working Families", "Democratic-Farmer-Labor") count as the major party first named.
 */
export function partyAffiliation(party: string | null, partisanSeat: boolean | null): PartyAffiliation {
  const text = party?.trim().toLowerCase() ?? '';
  if (!text) return partisanSeat === false ? 'NONPARTISAN' : 'UNKNOWN';
  if (/^democrat/.test(text)) return 'DEMOCRATIC';
  if (/^republican/.test(text)) return 'REPUBLICAN';
  if (/^non-?partisan/.test(text)) return 'NONPARTISAN';
  if (/^(no party|unaffiliated|unenrolled|declined?|none\b)/.test(text)) return 'NO_PARTY_AFFILIATION';
  if (/^independent\b/.test(text) && !/independence/.test(text)) return 'INDEPENDENT';
  if (text === 'unknown') return 'UNKNOWN';
  return 'OTHER';
}
