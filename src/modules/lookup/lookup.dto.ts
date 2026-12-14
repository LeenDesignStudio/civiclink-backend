import { z } from 'zod';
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
}

/** One district question on the card, always present, matched or not. */
export interface CivicCardDistrict {
  kind: DistrictKind;
  matchStatus: MatchStatus;
  places: CivicCardPlace[];
}

/** How a card is being shown: to its owner, or through a shared link. */
export interface CivicCardSharing {
  /** True when the viewer is not the resident who owns the card. */
  shared: boolean;
  /** The owner's display name, only when they chose to show it. */
  ownerName: string | null;
  showsPlace: boolean;
  showsDistricts: boolean;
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
