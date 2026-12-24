import type { JurisdictionType } from '../civic/civic.dto.js';
import type { Confidence, LevelMember, LevelSnapshot, LookupMethod } from './lookup.dto.js';

export const MATCH_STATUSES = [
  'CONFIRMED',
  'ESTIMATED',
  'NEEDS_CONFIRMATION',
  'DATA_UNAVAILABLE',
  'NOT_APPLICABLE',
] as const;
export type MatchStatus = (typeof MATCH_STATUSES)[number];

export const DISTRICT_KINDS = [
  'CONGRESSIONAL',
  'STATE_SENATE',
  'STATE_HOUSE',
  'COUNTY_COUNCIL',
  'MUNICIPALITY',
  'SCHOOL',
  'SPECIAL',
] as const;
export type DistrictKind = (typeof DISTRICT_KINDS)[number];

/** Which jurisdiction types answer each district question on the card. */
export const DISTRICT_KIND_TYPES: Readonly<Record<DistrictKind, readonly JurisdictionType[]>> = {
  CONGRESSIONAL: ['CONGRESSIONAL_DISTRICT'],
  STATE_SENATE: ['STATE_SENATE_DISTRICT'],
  STATE_HOUSE: ['STATE_HOUSE_DISTRICT'],
  COUNTY_COUNCIL: ['COUNTY_COUNCIL_DISTRICT'],
  MUNICIPALITY: ['MUNICIPALITY', 'WARD'],
  SCHOOL: ['SCHOOL_DISTRICT', 'SCHOOL_BOARD_DISTRICT', 'COMMUNITY_COLLEGE_DISTRICT'],
  SPECIAL: ['SPECIAL_DISTRICT'],
};

/**
 * Districts that do not exist in a state at all. Nebraska's legislature has one chamber, and the
 * District of Columbia has no state legislature.
 */
const NOT_APPLICABLE_IN_STATE: Readonly<Record<string, readonly DistrictKind[]>> = {
  NE: ['STATE_HOUSE'],
  DC: ['STATE_SENATE', 'STATE_HOUSE'],
};

export interface MatchInput {
  method: LookupMethod;
  /**
   * True when the geocoder placed an address on the rooftop or on the street range. Null for
   * lookups saved before this was recorded; their level confidence is used instead.
   */
  precise: boolean | null;
}

function isArea(method: LookupMethod): boolean {
  return method === 'ZIP' || method === 'CITY_STATE';
}

function sameTypeCount(members: readonly LevelMember[], type: JurisdictionType): number {
  return members.filter((member) => member.type === type).length;
}

/**
 * Status of one matched place. A ZIP code or a mailing city only estimates a place: ZIP codes and
 * postal city names cross district lines, so they never confirm one. Two places of the same type at
 * one level (a ZIP code spanning two districts, or overlapping data) need the resident to pick.
 * A point confirms a place only when the geocoder was precise and the point is not near its edge.
 */
export function placeMatchStatus(member: LevelMember, level: LevelSnapshot, input: MatchInput): MatchStatus {
  if (member.type === 'NATION') return 'CONFIRMED';
  if (sameTypeCount(level.members, member.type) > 1) return 'NEEDS_CONFIRMATION';
  // A ZIP code that is only partly inside a city: the resident may live outside it.
  if (member.partial === true) return 'NEEDS_CONFIRMATION';
  if (isArea(input.method)) return 'ESTIMATED';
  if (input.precise === null) return fromLevelConfidence(level.confidence);
  if (!input.precise || member.near === true) return 'ESTIMATED';
  return 'CONFIRMED';
}

function fromLevelConfidence(confidence: Confidence): MatchStatus {
  if (confidence === 'EXACT') return 'CONFIRMED';
  if (confidence === 'MULTIPLE') return 'NEEDS_CONFIRMATION';
  if (confidence === 'LIKELY') return 'ESTIMATED';
  return 'DATA_UNAVAILABLE';
}

/**
 * Status when the lookup matched no place of a kind. NOT_APPLICABLE when the kind does not exist in
 * the state, or when CivicLink holds that kind for the state and the place lies outside all of them
 * (an unincorporated area has no municipality). DATA_UNAVAILABLE when CivicLink holds none of that
 * kind for the state, so it cannot tell.
 */
export function emptyKindStatus(
  kind: DistrictKind,
  state: string | null,
  typesInState: ReadonlySet<JurisdictionType> | null,
): MatchStatus {
  if (!state) return 'DATA_UNAVAILABLE';
  if (NOT_APPLICABLE_IN_STATE[state]?.includes(kind)) return 'NOT_APPLICABLE';
  // Special districts and public authorities are loaded one at a time (WMATA's transit zone, not
  // yet WSSC Water), so holding some never shows that a location is outside all of them.
  if (kind === 'SPECIAL') return 'DATA_UNAVAILABLE';
  if (!typesInState) return 'DATA_UNAVAILABLE';
  return DISTRICT_KIND_TYPES[kind].some((type) => typesInState.has(type)) ? 'NOT_APPLICABLE' : 'DATA_UNAVAILABLE';
}

const CERTAINTY: Record<MatchStatus, number> = {
  CONFIRMED: 4,
  ESTIMATED: 3,
  NEEDS_CONFIRMATION: 2,
  DATA_UNAVAILABLE: 1,
  NOT_APPLICABLE: 0,
};

/**
 * The status of a district entry. Two places of the same type (two congressional districts) need
 * confirming. Places of different types in one kind (a city and its ward, a school district and its
 * board district) do not conflict, so the least certain of them is the entry's status.
 */
export function kindStatus(
  places: ReadonlyArray<{ type: JurisdictionType; matchStatus: MatchStatus }>,
): MatchStatus | null {
  if (places.length === 0) return null;
  const types = new Set(places.map((place) => place.type));
  if (types.size < places.length) return 'NEEDS_CONFIRMATION';
  return places.reduce<MatchStatus>(
    (least, place) => (CERTAINTY[place.matchStatus] < CERTAINTY[least] ? place.matchStatus : least),
    'CONFIRMED',
  );
}

export function districtKindOf(type: JurisdictionType): DistrictKind | null {
  for (const kind of DISTRICT_KINDS) {
    if (DISTRICT_KIND_TYPES[kind].includes(type)) return kind;
  }
  return null;
}
