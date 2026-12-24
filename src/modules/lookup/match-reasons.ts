import { POSTAL_NAMES } from '../../lib/states.js';
import { legislativeDistrict } from '../districts/district-labels.js';
import type { DistrictKind, MatchInput, MatchStatus } from './district-match.js';
import { parseLevelDetail, type CivicCardPlace, type LevelMember, type LocationMatch, type SavedLookup } from './lookup.dto.js';

/**
 * Short plain sentences that say why a place or district has its match status
 * ("Based on ZIP code 20850; enter a street address to confirm.").
 */
export function placeMatchReason(
  status: MatchStatus,
  member: Pick<LevelMember, 'near' | 'partial' | 'name' | 'type'>,
  match: MatchInput,
  zip: string | null,
): string {
  if (member.type === 'NATION') return 'Every U.S. address is in the United States.';
  switch (status) {
    case 'CONFIRMED':
      return match.method === 'DEVICE'
        ? 'Your device location is inside this boundary.'
        : 'Your street address is inside this boundary.';
    case 'ESTIMATED':
      if (match.method === 'ZIP') return `Based on ${zipLabel(zip)}; enter a street address to confirm.`;
      if (match.method === 'CITY_STATE') return 'Based on the city name; enter a street address to confirm.';
      if (member.near === true) return 'Your address is close to this boundary; check the official map to confirm.';
      return 'Your address could only be placed approximately; enter the full street address to confirm.';
    case 'NEEDS_CONFIRMATION':
      if (member.partial === true) {
        return match.method === 'ZIP'
          ? `Only part of ${zipLabel(zip)} is in ${member.name}; enter a street address to confirm.`
          : `Only part of this area is in ${member.name}; enter a street address to confirm.`;
      }
      return match.method === 'ZIP'
        ? `${capitalise(zipLabel(zip))} crosses more than one district; enter a street address to choose.`
        : 'More than one district matched; enter a street address to choose.';
    case 'DATA_UNAVAILABLE':
      return 'CivicLink does not have this boundary yet.';
    case 'NOT_APPLICABLE':
      return 'This place does not apply to this location.';
  }
}

export function districtMatchReason(
  kind: DistrictKind,
  status: MatchStatus,
  places: readonly CivicCardPlace[],
  state: string | null,
  match: MatchInput,
  zip: string | null,
): string {
  if (places.length > 0) {
    if (status === 'NEEDS_CONFIRMATION' && new Set(places.map((place) => place.type)).size < places.length) {
      return match.method === 'ZIP'
        ? `${capitalise(zipLabel(zip))} crosses more than one district; enter a street address to choose.`
        : 'More than one district matched; enter a street address to choose.';
    }
    const least = places.find((place) => place.matchStatus === status) ?? places[0];
    return least?.matchReason ?? placeMatchReason(status, { name: least?.name ?? '', type: least?.type ?? 'STATE' }, match, zip);
  }
  const stateName = state ? (POSTAL_NAMES[state] ?? state) : null;
  if (status === 'NOT_APPLICABLE') {
    if (kind === 'MUNICIPALITY') return 'This location is outside every incorporated city or town.';
    if (kind === 'STATE_HOUSE' && state === 'NE') return 'Nebraska has a one-house legislature.';
    if (state === 'DC' && (kind === 'STATE_SENATE' || kind === 'STATE_HOUSE')) return 'The District of Columbia has no state legislature.';
    return stateName ? `${stateName} has no district of this kind here.` : 'There is no district of this kind here.';
  }
  if (kind === 'SPECIAL') return 'CivicLink has no verified special district boundary for this location.';
  return stateName ? `CivicLink does not have this boundary layer for ${stateName} yet.` : 'CivicLink does not have this boundary layer yet.';
}

/** The shared Senate/House district when both chambers matched the same number (Maryland's 17). */
export function sharedLegislativeDistrict(places: readonly CivicCardPlace[]): { number: string; name: string } | null {
  const senate = places.filter((place) => place.type === 'STATE_SENATE_DISTRICT');
  const house = places.filter((place) => place.type === 'STATE_HOUSE_DISTRICT');
  const [onlySenate] = senate;
  const [onlyHouse] = house;
  if (senate.length !== 1 || house.length !== 1 || !onlySenate || !onlyHouse) return null;
  const upper = legislativeDistrict({ ...onlySenate, districtCode: null });
  const lower = legislativeDistrict({ ...onlyHouse, districtCode: null });
  return upper && lower && upper.number === lower.number ? upper : null;
}

/**
 * Typical distance between the geocoded point and the true address for each geocoder precision.
 * Indicative, for the "Location Match" line; not a guarantee.
 */
const PRECISION_METERS: Readonly<Record<string, number>> = {
  ROOFTOP: 10,
  RANGE_INTERPOLATED: 50,
  GEOMETRIC_CENTER: 250,
  APPROXIMATE: 1000,
};

export function locationMatch(row: Pick<SavedLookup, 'method' | 'confidence' | 'levelDetail'>, detail: { precise?: boolean | undefined } = {}): LocationMatch {
  const stored = parseLevelDetail(row.levelDetail);
  const precise = detail.precise ?? stored?.precise;
  const area = row.method === 'ZIP' || row.method === 'CITY_STATE';
  const status: MatchStatus =
    row.confidence === 'MULTIPLE'
      ? 'NEEDS_CONFIRMATION'
      : area
        ? 'ESTIMATED'
        : precise === true
          ? row.confidence === 'EXACT'
            ? 'CONFIRMED'
            : 'ESTIMATED'
          : precise === false
            ? 'ESTIMATED'
            : row.confidence === 'EXACT'
              ? 'CONFIRMED'
              : row.confidence === 'UNRESOLVED'
                ? 'DATA_UNAVAILABLE'
                : 'ESTIMATED';
  const precision = stored?.precision;
  return {
    status,
    method: row.method,
    accuracyMeters: area || !precision ? null : (PRECISION_METERS[precision] ?? null),
  };
}

function zipLabel(zip: string | null): string {
  return zip ? `ZIP code ${zip}` : 'your ZIP code';
}

function capitalise(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** On a shared card the ZIP code is not repeated in reasons. */
export function withoutZip(reason: string | null | undefined): string | null {
  if (!reason) return reason ?? null;
  return reason.replace(/ZIP code \d{5}/g, 'the ZIP code').replace(/^the ZIP code/, 'The ZIP code');
}
