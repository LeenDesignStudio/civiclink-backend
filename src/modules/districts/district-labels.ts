import type { GovLevel, JurisdictionType } from '../civic/civic.dto.js';
import { POSTAL_NAMES } from '../../lib/states.js';

/**
 * Names and codes for a district as residents read them: "MD-08", "Maryland's 8th Congressional
 * District", "Federal Legislative District". A value stored on the jurisdiction (official_name,
 * display_code, kind_label) wins; otherwise it is derived from the type, state and number.
 */
export interface PlaceIdentity {
  type: JurisdictionType;
  name: string;
  state: string | null;
  geoid: string | null;
  districtCode: string | null;
  /** The county or other parent's name, for "Montgomery County Council District 3". */
  parentName?: string | null;
  officialName?: string | null;
  displayCode?: string | null;
  kindLabel?: string | null;
}

/**
 * States whose house districts share the senate district's number (sometimes split into
 * subdistricts such as Maryland's 1A and 1B), so one "Legislative District 17" elects both.
 */
export const COMBINED_LEGISLATIVE_STATES: ReadonlySet<string> = new Set(['MD', 'AZ', 'ID', 'NJ', 'WA', 'ND', 'SD']);

const LOWER_CHAMBER_DISTRICT: Readonly<Record<string, string>> = {
  CA: 'State Assembly District',
  NY: 'State Assembly District',
  WI: 'State Assembly District',
  NV: 'Assembly District',
  VA: 'House of Delegates District',
  WV: 'House of Delegates District',
};

const LEVEL_LABELS: Readonly<Record<GovLevel, string>> = {
  FEDERAL: 'Federal',
  STATE: 'State',
  COUNTY: 'County',
  MUNICIPAL: 'Municipal',
  EDUCATION: 'School',
  SPECIAL: 'Special District',
};

const TYPE_LEVEL: Partial<Record<JurisdictionType, GovLevel>> = {
  NATION: 'FEDERAL',
  CONGRESSIONAL_DISTRICT: 'FEDERAL',
  STATE: 'STATE',
  STATE_SENATE_DISTRICT: 'STATE',
  STATE_HOUSE_DISTRICT: 'STATE',
  COUNTY: 'COUNTY',
  COUNTY_COUNCIL_DISTRICT: 'COUNTY',
  MUNICIPALITY: 'MUNICIPAL',
  WARD: 'MUNICIPAL',
  SCHOOL_DISTRICT: 'EDUCATION',
  SCHOOL_BOARD_DISTRICT: 'EDUCATION',
  COMMUNITY_COLLEGE_DISTRICT: 'EDUCATION',
  SPECIAL_DISTRICT: 'SPECIAL',
};

const KIND_LABELS: Partial<Record<JurisdictionType, string>> = {
  NATION: 'Nation',
  CONGRESSIONAL_DISTRICT: 'Federal Legislative District',
  STATE: 'State',
  STATE_SENATE_DISTRICT: 'State Senate District',
  STATE_HOUSE_DISTRICT: 'State House District',
  COUNTY: 'County',
  COUNTY_COUNCIL_DISTRICT: 'County Council District',
  MUNICIPALITY: 'Incorporated Municipality',
  WARD: 'Municipal Ward',
  SCHOOL_DISTRICT: 'School District',
  SCHOOL_BOARD_DISTRICT: 'School Board District',
  COMMUNITY_COLLEGE_DISTRICT: 'Community College District',
  SPECIAL_DISTRICT: 'Special District',
  ZCTA: 'ZIP Code Area',
};

/**
 * A county's name as people say it. Census county names are bare ("Montgomery"), so " County" is
 * added unless the name already says what it is ("Baltimore city", "Orleans Parish").
 */
export function countyName(name: string): string {
  if (/\b(county|city|parish|borough|census area|municipality|municipio|island|district)$/i.test(name.trim())) return name;
  return `${name} County`;
}

export function levelLabel(type: JurisdictionType): string | null {
  const level = TYPE_LEVEL[type];
  return level ? LEVEL_LABELS[level] : null;
}

export function kindLabel(place: Pick<PlaceIdentity, 'type' | 'state' | 'kindLabel'>): string | null {
  if (place.kindLabel) return place.kindLabel;
  if (
    (place.type === 'STATE_SENATE_DISTRICT' || place.type === 'STATE_HOUSE_DISTRICT') &&
    place.state &&
    COMBINED_LEGISLATIVE_STATES.has(place.state)
  ) {
    return 'State Legislative District';
  }
  return KIND_LABELS[place.type] ?? null;
}

/** "17", "1A", "8": the district's number from its code or the end of its name. */
export function districtNumber(place: Pick<PlaceIdentity, 'districtCode' | 'name'>): string | null {
  const code = place.districtCode?.trim();
  if (code && /^[0-9]{1,3}[A-Z]?$/i.test(code)) return code.replace(/^0+(?=\d)/, '').toUpperCase();
  const match = /(?:District|Ward|Subdistrict)\s+([0-9]{1,3}[A-Z]?)\s*$/i.exec(place.name);
  return match?.[1] ? match[1].replace(/^0+(?=\d)/, '').toUpperCase() : null;
}

function isAtLarge(place: Pick<PlaceIdentity, 'districtCode' | 'name'>): boolean {
  return /at[- ]large/i.test(place.name) || place.districtCode === '00' || place.districtCode === '98';
}

export function ordinal(value: number): string {
  const mod100 = value % 100;
  if (mod100 >= 11 && mod100 <= 13) return `${value}th`;
  const suffix = ['th', 'st', 'nd', 'rd'][value % 10] ?? 'th';
  return `${value}${value % 10 > 3 ? 'th' : suffix}`;
}

function stateName(state: string | null): string | null {
  return state ? (POSTAL_NAMES[state] ?? null) : null;
}

/** The shared Senate/House district: "Legislative District 17" for Maryland's 17, 1A and 1B. */
export function legislativeDistrict(
  place: Pick<PlaceIdentity, 'type' | 'state' | 'districtCode' | 'name'>,
): { number: string; name: string } | null {
  if (place.type !== 'STATE_SENATE_DISTRICT' && place.type !== 'STATE_HOUSE_DISTRICT') return null;
  if (!place.state || !COMBINED_LEGISLATIVE_STATES.has(place.state)) return null;
  const number = districtNumber(place)?.replace(/[A-Z]$/, '');
  return number ? { number, name: `Legislative District ${number}` } : null;
}

export function displayCode(place: PlaceIdentity): string {
  if (place.displayCode) return place.displayCode;
  const st = place.state ?? '';
  const number = districtNumber(place);
  switch (place.type) {
    case 'NATION':
      return 'US';
    case 'STATE':
      return st || place.name;
    case 'CONGRESSIONAL_DISTRICT':
      if (isAtLarge(place)) return `${st}-AL`;
      return number ? `${st}-${number.padStart(2, '0')}` : place.name;
    case 'STATE_SENATE_DISTRICT':
    case 'STATE_HOUSE_DISTRICT': {
      if (!number) return place.name;
      if (COMBINED_LEGISLATIVE_STATES.has(st)) return `${st} LD-${number}`;
      return `${st} ${place.type === 'STATE_SENATE_DISTRICT' ? 'SD' : 'HD'}-${number}`;
    }
    case 'COUNTY_COUNCIL_DISTRICT':
      return number ? `Council District ${number}` : place.name;
    case 'SCHOOL_BOARD_DISTRICT':
      return number ? `School Board District ${number}` : place.name;
    case 'WARD':
      return number ? `Ward ${number}` : place.name;
    case 'COUNTY':
      return countyName(place.name);
    default:
      return place.name;
  }
}

export function officialName(place: PlaceIdentity): string {
  if (place.officialName) return place.officialName;
  const name = stateName(place.state);
  const number = districtNumber(place);
  const parent = place.parentName?.trim() ? countyName(place.parentName.trim()) : null;
  switch (place.type) {
    case 'NATION':
      return 'United States of America';
    case 'STATE':
      return name ? `State of ${name}` : place.name;
    case 'CONGRESSIONAL_DISTRICT':
      if (!name) return place.name;
      if (isAtLarge(place)) return `${name}'s At-Large Congressional District`;
      return number && /^\d+$/.test(number) ? `${name}'s ${ordinal(Number(number))} Congressional District` : place.name;
    case 'STATE_SENATE_DISTRICT':
      if (!name || !number) return place.name;
      if (place.state && COMBINED_LEGISLATIVE_STATES.has(place.state)) return `${name} Legislative District ${number}`;
      return place.state === 'NE' ? `Nebraska Legislative District ${number}` : `${name} State Senate District ${number}`;
    case 'STATE_HOUSE_DISTRICT':
      if (!name || !number) return place.name;
      if (place.state && COMBINED_LEGISLATIVE_STATES.has(place.state)) return `${name} Legislative District ${number}`;
      return `${name} ${(place.state && LOWER_CHAMBER_DISTRICT[place.state]) ?? 'State House District'} ${number}`;
    case 'COUNTY':
      return name ? `${countyName(place.name)}, ${name}` : countyName(place.name);
    case 'COUNTY_COUNCIL_DISTRICT':
      return parent && number ? `${parent} Council District ${number}` : place.name;
    case 'SCHOOL_BOARD_DISTRICT':
      return parent && number ? `${parent} Board of Education District ${number}` : place.name;
    case 'MUNICIPALITY':
      return name ? `${place.name}, ${name}` : place.name;
    default:
      return place.name;
  }
}
