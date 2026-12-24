import type { JurisdictionType } from '../civic/civic.dto.js';

export interface SourceLink {
  name: string;
  url: string;
}

/** An adopted boundary that takes effect later. */
export interface BoundaryVersionDto {
  version: string;
  planName: string | null;
  /** First day the new boundary applies to representation. */
  effectiveStart: Date;
  /** First election held on the new boundary, when it differs. */
  electionsFrom: Date | null;
  adoptedOn: Date | null;
  sourceUrl: string | null;
}

export interface ElectionAuthorityDto {
  name: string;
  url: string | null;
  phone: string | null;
  sourceUrl: string;
}

export interface NextElectionDto {
  date: Date;
  /** GENERAL, PRIMARY or SPECIAL. */
  type: string;
  sourceUrl: string | null;
}

export interface PlaceStatsDto {
  population: number | null;
  areaSqMi: number | null;
  /** Source of the population figure, else of the area. */
  sourceName: string | null;
  sourceUrl: string | null;
  year: number | null;
  areaSourceName: string | null;
  areaSourceUrl: string | null;
  areaYear: number | null;
}

/** Everything the District Information Card shows about one place, beyond the card's match. */
export interface PlaceDetails {
  id: string;
  type: JurisdictionType;
  geoid: string | null;
  displayCode: string;
  officialName: string;
  levelLabel: string | null;
  kindLabel: string | null;
  boundaryAvailable: boolean;
  boundaryVersion: string | null;
  effectiveStart: Date | null;
  effectiveEnd: Date | null;
  lastVerifiedAt: Date | null;
  /** Where the boundary comes from: the exact file or layer. */
  source: SourceLink | null;
  /** The place's own official web page, when CivicLink holds one. */
  officialUrl: string | null;
  legislativeDistrict: { number: string; name: string } | null;
  futureVersion: BoundaryVersionDto | null;
  electionAuthority: ElectionAuthorityDto | null;
  nextElection: NextElectionDto | null;
  pollingPlaceLookupUrl: string | null;
  stats: PlaceStatsDto | null;
  /** Whether the signed-in resident follows this place. Null when signed out. */
  isFollowed: boolean | null;
}

export interface FollowedDistrict {
  id: string;
  placeId: string;
  createdAt: Date;
  place: { id: string; name: string; type: JurisdictionType; state: string | null; displayCode: string; officialName: string };
}
