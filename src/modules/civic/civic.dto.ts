export const GOV_LEVELS = ['FEDERAL', 'STATE', 'COUNTY', 'MUNICIPAL', 'EDUCATION', 'SPECIAL'] as const;
export type GovLevel = (typeof GOV_LEVELS)[number];

export const JURISDICTION_TYPES = [
  'NATION',
  'STATE',
  'CONGRESSIONAL_DISTRICT',
  'STATE_SENATE_DISTRICT',
  'STATE_HOUSE_DISTRICT',
  'COUNTY',
  'COUNTY_COUNCIL_DISTRICT',
  'MUNICIPALITY',
  'WARD',
  'SCHOOL_DISTRICT',
  'SCHOOL_BOARD_DISTRICT',
  'COMMUNITY_COLLEGE_DISTRICT',
  'SPECIAL_DISTRICT',
  'ZCTA',
  'TRIBAL_NATION',
] as const;
export type JurisdictionType = (typeof JURISDICTION_TYPES)[number];

export const RECORD_STATUSES = ['ACTIVE', 'RETIRED'] as const;
export type RecordStatus = (typeof RECORD_STATUSES)[number];

export const FRESHNESS_OVERRIDES = ['NONE', 'FORCE_CURRENT', 'FORCE_OUTDATED'] as const;
export type FreshnessOverride = (typeof FRESHNESS_OVERRIDES)[number];

export const FRESHNESS_VALUES = ['CURRENT', 'MAY_BE_OUTDATED'] as const;
export type Freshness = (typeof FRESHNESS_VALUES)[number];

export const SELECTION_METHODS = ['ELECTED', 'APPOINTED'] as const;
export type SelectionMethod = (typeof SELECTION_METHODS)[number];

export const TERM_STATUSES = ['ELECTED', 'APPOINTED', 'ACTING'] as const;
export type TermStatus = (typeof TERM_STATUSES)[number];

export const COVERAGE_VALUES = ['COVERED', 'PARTIAL', 'NONE'] as const;
export type Coverage = (typeof COVERAGE_VALUES)[number];

import type {
  ConstituencyType,
  OfficeBranch,
  OfficeRepresentation,
  OfficeSeatStatus,
  PartyAffiliation,
} from './office-classification.js';

export interface SourceRef {
  name: string;
  url: string;
}

export interface OfficeAddressDto {
  id: string;
  label: string;
  street: string;
  city: string;
  state: string;
  zip: string;
  phone: string | null;
  hours: string | null;
  /** Map point for the address; null until geocoded or when geocoding found no match. */
  lat: number | null;
  lng: number | null;
}

export interface OfficialPositionDto {
  id: string;
  title: string;
  startYear: number | null;
  /** Null means the position is current. */
  endYear: number | null;
}

/** Profile details for the "Official details" page. Unknown values are null, never ''. */
export interface OfficialBioDto {
  bio: string | null;
  education: string[] | null;
  birthState: string | null;
  phone: string | null;
  email: string | null;
  /** Newest first: current positions, then by start year descending. */
  positions: OfficialPositionDto[] | null;
}

export interface CurrentHolderDto extends OfficialBioDto {
  id: string;
  slug: string;
  fullName: string;
  displayName: string | null;
  party: string | null;
  photoUrl: string | null;
  termStart: Date | null;
  termEnd: Date | null;
  electedYear: number | null;
  /** The party as one value: see partyAffiliation in office-classification. */
  partyAffiliation?: PartyAffiliation;
  /** Where this person stands in the seat's transition. */
  tenure?: HolderTenure;
}

/**
 * CURRENT: holds the seat. OUTGOING: holds it until a successor's term begins. ELECT: won or was
 * named, term not begun. ACTING: serves temporarily.
 */
export type HolderTenure = 'CURRENT' | 'OUTGOING' | 'ELECT' | 'ACTING';

/** The body or office an office's seat belongs to, as offices carry it. */
export interface OfficeInstitutionRef {
  id: string;
  slug: string;
  name: string;
  shortName: string | null;
  partisan: boolean | null;
}

export interface JurisdictionRef {
  id: string;
  name: string;
  level: GovLevel;
  type: JurisdictionType;
  districtCode: string | null;
  state: string | null;
  /** Absolute https URL, or null. */
  website: string | null;
}

export interface OfficeProfile {
  id: string;
  slug: string;
  name: string;
  seatLabel: string | null;
  selectionMethod: SelectionMethod;
  displayOrder: number;
  phone: string | null;
  email: string | null;
  website: string | null;
  contactUrl: string | null;
  holderUnknown: boolean;
  vacant: boolean;
  currentHolder: CurrentHolderDto | null;
  termStatus: TermStatus | null;
  addresses: OfficeAddressDto[];
  jurisdiction: JurisdictionRef;
  source: SourceRef;
  lastUpdatedAt: Date;
  freshness: Freshness;
  whyItApplies: string | null;
  isFollowed: boolean | null;
  branch: OfficeBranch;
  representation: OfficeRepresentation;
  seatStatus: OfficeSeatStatus;
  /** The official title, without the seat numbers CivicLink adds to keep names unique. */
  title: string;
  /** Current term of the holder on record. Null when vacant or unknown. */
  termStart: Date | null;
  termEnd: Date | null;
  nextElection: Date | null;
  /** The record's own page at the source, else the source's home page. */
  sourceUrl: string;
  lastVerifiedAt: Date;
  /** The institution the seat belongs to; null until linked. */
  institutionId?: string | null;
  constituencyType?: ConstituencyType;
  /** "House of Delegates — District 17" for a seat that represents one district; else null. */
  districtLabel?: string | null;
  /** Someone who won or was named to the seat and whose term has not begun. */
  officialElect?: CurrentHolderDto | null;
}

export interface OfficialProfile extends OfficialBioDto {
  id: string;
  slug: string;
  fullName: string;
  displayName: string | null;
  party: string | null;
  photoUrl: string | null;
  website: string | null;
  source: SourceRef;
  lastUpdatedAt: Date;
  freshness: Freshness;
  redirectOfficeSlug: string | null;
  whyItApplies: string | null;
  termStart: Date | null;
  termEnd: Date | null;
  electedYear: number | null;
}

export interface ServiceCategoryDto {
  id: string;
  name: string;
  sortOrder: number;
}

export interface ServiceDto {
  id: string;
  title: string;
  description: string;
  url: string | null;
  phoneContact: string | null;
  category: ServiceCategoryDto;
  createdAt: Date;
}

export interface ServicePreview {
  id: string;
  title: string;
  description: string;
  url: string | null;
  phoneContact: string | null;
  category: { id: string; name: string };
}

export interface PlanDto {
  id: string;
  name: string;
  amountCents: number;
  currency: string;
  interval: string;
  features: string[];
}

export interface LegalVersionDto {
  kind: 'TERMS' | 'PRIVACY';
  version: string;
  effectiveAt: Date;
}

export interface JurisdictionBrief {
  id: string;
  name: string;
  level: GovLevel;
  type: JurisdictionType;
  state: string | null;
}

export interface OfficeRecord {
  id: string;
  slug: string;
  name: string;
  seatLabel: string | null;
  selectionMethod: SelectionMethod;
  displayOrder: number;
  whyTemplate: string | null;
  phone: string | null;
  email: string | null;
  website: string | null;
  contactUrl: string | null;
  holderUnknown: boolean;
  status: RecordStatus;
  lastUpdatedAt: Date;
  freshnessOverride: FreshnessOverride;
  source: SourceRef & { freshnessDays: number };
  jurisdiction: JurisdictionRef;
  addresses: OfficeAddressDto[];
  officeType?: 'ELECTED' | 'APPOINTED' | 'DEPARTMENT' | 'COMMISSION';
  /** Set by an admin; null means derive it. */
  branch?: OfficeBranch | null;
  representation?: OfficeRepresentation | null;
  nextElection?: Date | null;
  lastVerifiedAt?: Date | null;
  sourceRecordUrl?: string | null;
  institution?: OfficeInstitutionRef | null;
  /** Set by an admin or a curated seed; null means derive it. */
  constituencyType?: ConstituencyType | null;
  /** A term not yet current: an official-elect, or a successor whose term began before the pipeline moved it. */
  incomingTerm?: OfficeRecord['currentTerm'];
  currentTerm: {
    status: TermStatus;
    termStart: Date | null;
    termEnd: Date | null;
    electedYear: number | null;
    official: Omit<CurrentHolderDto, 'termStart' | 'termEnd' | 'electedYear'> & { status: RecordStatus };
  } | null;
}

export interface OfficialTermLink {
  isCurrent: boolean;
  termStart: Date | null;
  termEnd: Date | null;
  electedYear: number | null;
  office: {
    id: string;
    slug: string;
    name: string;
    status: RecordStatus;
    whyTemplate: string | null;
    jurisdiction: JurisdictionRef;
  };
}

export interface OfficialRecord extends OfficialBioDto {
  id: string;
  slug: string;
  fullName: string;
  displayName: string | null;
  party: string | null;
  photoUrl: string | null;
  website: string | null;
  status: RecordStatus;
  lastUpdatedAt: Date;
  freshnessOverride: FreshnessOverride;
  source: SourceRef & { freshnessDays: number };
  terms: OfficialTermLink[];
}

export interface ServiceRecord {
  id: string;
  title: string;
  description: string;
  url: string | null;
  phoneContact: string | null;
  category: ServiceCategoryDto;
  createdAt: Date;
  status: 'ACTIVE' | 'INACTIVE';
}

export interface JurisdictionRecord {
  id: string;
  name: string;
  level: GovLevel;
  type: JurisdictionType;
  subtype: string | null;
  parentId: string | null;
  districtCode: string | null;
  geoid: string | null;
  state: string | null;
  boundaryVintage: string | null;
  website: string | null;
  sourceId: string;
  sourceRecordUrl: string | null;
  lastUpdatedAt: Date;
  freshnessOverride: FreshnessOverride;
  freshnessNote: string | null;
  status: RecordStatus;
}

export interface AdminJurisdictionNode extends JurisdictionRecord {
  createdAt: Date;
  hasBoundary: boolean;
  displayId?: string;
  aliases?: string[];
  description?: string | null;
  isPilot?: boolean;
  parentRetired?: boolean;
  boundaryStatus?: 'OK' | 'MISSING';
  childCount?: number;
  officeCount?: number;
  officialCount?: number;
  freshness?: Freshness;
}

export interface AdminOfficeRecord {
  id: string;
  displayId?: string;
  slug: string;
  jurisdictionId: string;
  name: string;
  officeType?: 'ELECTED' | 'APPOINTED' | 'DEPARTMENT' | 'COMMISSION';
  parentRetired?: boolean;
  freshness?: Freshness;
  seatLabel: string | null;
  selectionMethod: SelectionMethod;
  displayOrder: number;
  whyTemplate: string | null;
  phone: string | null;
  email: string | null;
  website: string | null;
  contactUrl: string | null;
  holderUnknown: boolean;
  sourceId: string;
  sourceRecordUrl: string | null;
  lastUpdatedAt: Date;
  freshnessOverride: FreshnessOverride;
  freshnessNote: string | null;
  status: RecordStatus;
  followerCount: number;
  addresses: OfficeAddressDto[];
  /** Stored by an admin; null means the API derives it. */
  branch?: OfficeBranch | null;
  representation?: OfficeRepresentation | null;
  nextElection?: Date | null;
  lastVerifiedAt?: Date | null;
  jurisdiction?: { id: string; name: string; level: GovLevel; type?: JurisdictionType } | null;
  currentOfficial?: { id: string; fullName: string } | null;
}

export interface OfficeTermRecord {
  id: string;
  officeId: string;
  officialId: string;
  status: TermStatus;
  termStart: Date | null;
  termEnd: Date | null;
  isCurrent: boolean;
}

export interface OfficeTermPayload {
  term: OfficeTermRecord;
  office: AdminOfficeRecord;
}

export interface AdminOfficialTerm {
  id: string;
  officeId: string;
  status: TermStatus;
  termStart: Date | null;
  termEnd: Date | null;
  electedYear: number | null;
  isCurrent: boolean;
  office: {
    id: string;
    slug: string;
    name: string;
    status: RecordStatus;
    seatLabel?: string | null;
    officeType?: 'ELECTED' | 'APPOINTED' | 'DEPARTMENT' | 'COMMISSION' | null;
    email?: string | null;
    phone?: string | null;
    jurisdiction?: { id: string; name: string; level: GovLevel } | null;
  };
}

export interface AdminOfficialRecord extends OfficialBioDto {
  id: string;
  displayId?: string;
  slug: string;
  fullName: string;
  useOfficeAddress?: boolean;
  freshness?: Freshness;
  displayName: string | null;
  party: string | null;
  photoUrl: string | null;
  firstElectedYear: number | null;
  website: string | null;
  sourceId: string;
  sourceRecordUrl: string | null;
  lastUpdatedAt: Date;
  freshnessOverride: FreshnessOverride;
  freshnessNote: string | null;
  status: RecordStatus;
  terms: AdminOfficialTerm[];
}

export interface AdminServiceLink {
  id: string;
  jurisdictionId: string | null;
  officeId: string | null;
}

export interface AdminServiceRecord {
  id: string;
  displayId?: string;
  title: string;
  categoryId: string;
  description: string;
  url: string | null;
  phoneContact: string | null;
  email: string | null;
  lastValidatedAt: Date;
  sourceId: string;
  status: 'ACTIVE' | 'INACTIVE';
  links: AdminServiceLink[];
  jurisdictionIds: string[];
  officeIds: string[];
}

export interface ServiceCategoryRecord {
  id: string;
  name: string;
  sortOrder: number;
  active: boolean;
}

export interface CardOffice extends OfficeProfile {
  isFollowed: boolean | null;
}

/** Live structure counts behind the national overview. Every number is a count of ACTIVE records CivicLink holds. */
export interface GovernmentCounts {
  states: number;
  /** Inhabited U.S. territories on record (PR, GU, VI, AS, MP). */
  territories: number;
  /** District of Columbia on record: 0 or 1. */
  federalDistrict: number;
  tribalNations: number;
  governors: number;
  senateSeats: number;
  houseSeats: number;
  stateSenateDistricts: number;
  stateHouseDistricts: number;
  counties: number;
  municipalities: number;
  schoolDistricts: number;
  offices: number;
  electedOffices: number;
  officials: number;
}

export type CongressChamber = 'HOUSE' | 'SENATE';

/** "My Districts" map layers. */
export const MAP_LAYERS = [
  'STATE',
  'COUNTY',
  'CONGRESSIONAL',
  'STATE_LEGISLATIVE',
  'COUNTY_COUNCIL',
  'MUNICIPAL',
  'SCHOOL',
  'SPECIAL',
] as const;
export type MapLayer = (typeof MAP_LAYERS)[number];

export const MAP_LAYER_BY_TYPE: Readonly<Partial<Record<JurisdictionType, MapLayer>>> = {
  STATE: 'STATE',
  COUNTY: 'COUNTY',
  CONGRESSIONAL_DISTRICT: 'CONGRESSIONAL',
  STATE_SENATE_DISTRICT: 'STATE_LEGISLATIVE',
  STATE_HOUSE_DISTRICT: 'STATE_LEGISLATIVE',
  COUNTY_COUNCIL_DISTRICT: 'COUNTY_COUNCIL',
  MUNICIPALITY: 'MUNICIPAL',
  WARD: 'MUNICIPAL',
  SCHOOL_DISTRICT: 'SCHOOL',
  SCHOOL_BOARD_DISTRICT: 'SCHOOL',
  COMMUNITY_COLLEGE_DISTRICT: 'SCHOOL',
  SPECIAL_DISTRICT: 'SPECIAL',
};

export interface DistrictBoundaryRecord {
  placeId: string;
  type: JurisdictionType;
  /** Simplified GeoJSON MultiPolygon, coordinates rounded to 5 decimals (about 1 m). */
  geojson: unknown;
  /** [minLng, minLat, maxLng, maxLat] of the full-resolution boundary. */
  bbox: [number, number, number, number];
  source: SourceRef;
  vintage: string | null;
  /** First day this boundary applied. Null when the vintage does not say. */
  effectiveDate: Date | null;
}

/** LOW for overview maps, MEDIUM (the default) for a district view, HIGH for close zoom. */
export const BOUNDARY_DETAILS = ['LOW', 'MEDIUM', 'HIGH'] as const;
export type BoundaryDetail = (typeof BOUNDARY_DETAILS)[number];

export interface DistrictBoundary extends DistrictBoundaryRecord {
  layer: MapLayer | null;
  detail?: BoundaryDetail;
  /** District card details, attached by the GraphQL layer. */
  details?: import('../districts/districts.dto.js').PlaceDetails | null;
}

export interface CongressLeaderRecord {
  roles: string[];
  office: OfficeRecord;
}

export interface CongressLeader {
  role: string;
  chamber: CongressChamber;
  office: OfficeProfile;
}

export interface UsaAtAGlance {
  executive: OfficeProfile[];
  congressLeaders: CongressLeader[];
  counts: GovernmentCounts;
  generatedAt: Date;
}
