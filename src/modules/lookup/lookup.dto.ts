import type { PlaceDetails } from '../districts/districts.dto.js';
import { z } from 'zod';
import type { GovernmentInstitutionDto } from '../institutions/institutions.dto.js';
import {
  GOV_LEVELS,
  JURISDICTION_TYPES,
  type CardOffice,
  type Coverage,
  type GovLevel,
  type JurisdictionType,
  type ServicePreview,
} from '../civic/civic.dto.js';
import type { DistrictKind, MatchStatus } from './district-match.js';
import { PRECISIONS, type Precision } from './clients/geocoder.js';

export const CONFIDENCE_VALUES = ['EXACT', 'LIKELY', 'MULTIPLE', 'UNRESOLVED'] as const;
export type Confidence = (typeof CONFIDENCE_VALUES)[number];

export const LOOKUP_METHODS = ['ADDRESS', 'ZIP', 'CITY_STATE', 'DEVICE'] as const;
export type LookupMethod = (typeof LOOKUP_METHODS)[number];

export interface LevelMember {
  id: string;
  name: string;
  type: JurisdictionType;
  /** Point lookups only: the point lies within a few meters of this place's boundary. */
  near?: boolean | undefined;
  /**
   * ZIP and city lookups only: a city or ward that covers only part of the area, so the resident
   * may live outside it (a Rockville mailing address in unincorporated North Bethesda).
   */
  partial?: boolean | undefined;
}

export interface LevelSnapshot {
  level: GovLevel;
  confidence: Confidence;
  members: LevelMember[];
}

export interface LevelDetail {
  levels: LevelSnapshot[];
  /** Point lookups only: the geocoder was rooftop or street-range precise. Absent on older rows. */
  precise?: boolean | undefined;
  /** Point lookups only: the geocoder's precision (ROOFTOP, RANGE_INTERPOLATED, ...). Absent on older rows. */
  precision?: Precision | undefined;
}

export const levelDetailSchema = z
  .object({
    levels: z.array(
      z
        .object({
          level: z.enum(GOV_LEVELS),
          confidence: z.enum(CONFIDENCE_VALUES),
          members: z.array(
            z
              .object({
                id: z.string().min(1),
                name: z.string().min(1),
                type: z.enum(JURISDICTION_TYPES),
                near: z.boolean().optional(),
                partial: z.boolean().optional(),
              })
              .strict(),
          ),
        })
        .strict(),
    ),
    precise: z.boolean().optional(),
    precision: z.enum(PRECISIONS).optional(),
  })
  .strict();

export function parseLevelDetail(value: unknown): LevelDetail | null {
  const parsed = levelDetailSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

export interface LookupContext {
  token: string;
  method: LookupMethod;
  displayLabel: string;
  zip: string | null;
  confidence: Confidence;
  jurisdictionIds: string[];
  partialLevels: GovLevel[];
  levels: LevelSnapshot[];
  expiresAt: Date | null;
}

export interface SavedLookup {
  id: string;
  token: string;
  userId: string | null;
  method: LookupMethod;
  displayLabel: string;
  zip: string | null;
  jurisdictionIds: string[];
  confidence: Confidence;
  partialLevels: GovLevel[];
  levelDetail: unknown;
  latencyMs: number;
  expiresAt: Date | null;
  /** Absent in tests that do not need it. */
  createdAt?: Date;
}

export interface LocationCandidateDto {
  displayLabel: string;
  candidateToken: string;
}

export interface ResolveLocationResult {
  status: 'RESOLVED' | 'NEEDS_CONFIRMATION';
  token: string | null;
  confidence: Confidence | null;
  candidates: LocationCandidateDto[];
}

export interface ReverseGeocodeResult {
  displayLabel: string;
  candidateToken: string;
}

export interface CivicCardPlace {
  id: string;
  name: string;
  type: JurisdictionType;
  state: string | null;
  matchStatus: MatchStatus;
  /** A short sentence on why the place has this status. */
  matchReason?: string | null | undefined;
  /** District card details (codes, boundary version, source, elections, stats). */
  details?: PlaceDetails | null | undefined;
}

/** How precisely the card's location was found. */
export interface LocationMatch {
  status: MatchStatus;
  method: LookupMethod;
  /** About how far the point may be from the true location. Null for ZIP and city lookups. */
  accuracyMeters: number | null;
}

/** One district question on the card, always present, matched or not. */
export interface CivicCardDistrict {
  kind: DistrictKind;
  matchStatus: MatchStatus;
  places: CivicCardPlace[];
  matchReason?: string | null | undefined;
  /** Maryland-style shared Senate/House district, when both chambers match one number. */
  legislativeDistrict?: { number: string; name: string } | null | undefined;
}

/** How a card is being shown: to its owner, or through a shared link. */
export interface CivicCardSharing {
  /** True when the viewer is not the resident who owns the card. */
  shared: boolean;
  /** The owner's display name, only when they chose to show it. */
  ownerName: string | null;
  /** The owner's profile photo, only when shared and they chose to show it. */
  ownerPhotoUrl: string | null;
  /** Any of state, county or municipality is shown. */
  showsPlace: boolean;
  /** Any of the four district kinds is shown. */
  showsDistricts: boolean;
  showsPhoto: boolean;
  showsState: boolean;
  showsCounty: boolean;
  showsMunicipality: boolean;
  showsCongressionalDistrict: boolean;
  showsStateLegislativeDistrict: boolean;
  showsCountyCouncilDistrict: boolean;
  showsSchoolDistrict: boolean;
  showsRepresentatives: boolean;
}

/** An approximate point for the card's map: a ZIP code or city centre, or a point rounded to ~1 km. */
export interface CommunityPoint {
  lat: number;
  lng: number;
}

export interface CivicCardLevel {
  level: GovLevel;
  confidence: Confidence;
  coverage: Coverage;
  notice: string | null;
  /** Matched place at this level, such as "Montgomery County, Maryland". Null for Federal. */
  placeLabel: string | null;
  places: CivicCardPlace[];
  offices: CardOffice[];
  /** The institutions serving this place at this level, with their seats on the card as officeIds. */
  institutions: GovernmentInstitutionDto[];
}

export interface CivicCard {
  token: string;
  displayLabel: string;
  method: LookupMethod;
  confidence: Confidence;
  levels: CivicCardLevel[];
  servicesPreview: ServicePreview[];
  /** One entry per DistrictKind, in DISTRICT_KINDS order. Empty only when the owner hides districts. */
  districts: CivicCardDistrict[];
  sharing: CivicCardSharing;
  /** Never the geocoded address point. Null when CivicLink has no area to centre on, or the owner hides it. */
  communityPoint: CommunityPoint | null;
  locationMatch?: LocationMatch | null | undefined;
}

export interface AnalyticsEventProps {
  method?: string;
  confidence?: string;
  latencyMs?: number;
  zip?: string;
  countyId?: string;
}

export interface Analytics {
  track(name: string, props: AnalyticsEventProps): void;
}
