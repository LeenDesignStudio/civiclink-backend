import { Prisma, PrismaClient } from '../../generated/prisma/client.js';
import { dbCall, prisma, withTx, type Db } from '../../db/prisma.js';
import { NotFoundError, PreconditionError, RecordRetiredError, ValidationError } from '../../lib/errors.js';
import { boundaryStatus, freshnessLabel } from './record-rules.js';
import { electedYearByTerm, firstElectedYear } from '../pipeline/term-years.js';
import { tigerFileUrl } from '../districts/districts.repo.js';
import type { ConstituencyType, OfficeBranch, OfficeRepresentation } from './office-classification.js';
import type {
  AdminJurisdictionNode,
  GovLevel,
  AdminOfficeRecord,
  AdminOfficialRecord,
  OfficeTermRecord,
  AdminOfficialTerm,
  AdminServiceLink,
  AdminServiceRecord,
  JurisdictionBrief,
  JurisdictionRecord,
  JurisdictionRef,
  OfficialBioDto,
  OfficeAddressDto,
  OfficeInstitutionRef,
  OfficeRecord,
  OfficialRecord,
  PlanDto,
  LegalVersionDto,
  RecordStatus,
  ServiceCategoryRecord,
  ServiceRecord,
  TermStatus,
  CongressLeaderRecord,
  GovernmentCounts,
  DistrictBoundaryRecord,
  BoundaryDetail,
  JurisdictionType,
} from './civic.dto.js';
import type {
  OfficeAddressInput,
  OfficialPositionInput,
  UpsertJurisdictionInput,
  UpsertOfficeInput,
  UpsertOfficialInput,
  UpsertServiceCategoryInput,
  UpsertServiceInput,
} from './civic.inputs.js';
import { addressKey } from '../office-geocoding/address-key.js';
import type { MunicipalityRow } from './municipality-names.js';

export type AdminSort = 'NEWEST' | 'NAME';

export type AdminCursor =
  | { kind: 'newest'; createdAt: Date; id: string }
  | { kind: 'name'; name: string; id: string };

export interface AdminPageQuery {
  first: number;
  sort: AdminSort;
  after?: AdminCursor;
  q?: string;
  status?: RecordStatus;
}

export interface JurisdictionAdminQuery extends AdminPageQuery {
  level?: JurisdictionRecord['level'];
  type?: JurisdictionRecord['type'];
  state?: string;
  parentId?: string;
  isPilot?: boolean;
  boundary?: 'OK' | 'MISSING';
  freshness?: 'CURRENT' | 'MAY_BE_OUTDATED';
  freshnessCutoff: Date;
  asOf: Date;
}

export interface OfficeAdminQuery extends AdminPageQuery {
  level?: JurisdictionRecord['level'];
  jurisdictionId?: string;
  officeType?: 'ELECTED' | 'APPOINTED' | 'DEPARTMENT' | 'COMMISSION';
  hasOfficial?: boolean;
  missingContact?: boolean;
  vacantOnly?: boolean;
  staleOnly?: boolean;
  freshnessCutoff: Date;
  asOf: Date;
}

export interface OfficialAdminQuery extends AdminPageQuery {
  officeId?: string;
  noCurrentOffice?: boolean;
  termEndingBefore?: Date;
  electedYear?: number;
  level?: JurisdictionRecord['level'];
  jurisdictionId?: string;
  officeType?: 'ELECTED' | 'APPOINTED' | 'DEPARTMENT' | 'COMMISSION';
  freshness?: 'CURRENT' | 'MAY_BE_OUTDATED';
  freshnessCutoff?: Date;
  asOf?: Date;
}

export interface ServiceAdminQuery extends Omit<AdminPageQuery, 'status'> {
  status?: 'ACTIVE' | 'INACTIVE';
  categoryId?: string;
  linkBroken?: boolean;
  needsValidation?: boolean;
  validatedBefore?: Date;
}

export interface ListServicesArgs {
  jurisdictionIds: string[];
  officeIds: string[];
  categoryId?: string;
  first: number;
  after?: { createdAt: Date; id: string };
  /** When false, return at most `first` rows. Otherwise return `first + 1` for pagination. */
  paginate?: boolean;
}

export interface CreateTermInput {
  officeId: string;
  officialId: string;
  status: TermStatus;
  termStart: Date | null;
  termEnd: Date | null;
  isCurrent: boolean;
}

export interface CivicStore {
  transaction<T>(
    fn: (store: CivicStore, tx: unknown) => Promise<T>,
    isolation: 'Serializable' | 'ReadCommitted',
  ): Promise<T>;
  findOfficeBySlug(slug: string): Promise<OfficeRecord | null>;
  findOfficialBySlug(slug: string): Promise<OfficialRecord | null>;
  listServices(args: ListServicesArgs): Promise<ServiceRecord[]>;
  listActiveCategories(): Promise<ServiceCategoryRecord[]>;
  listActivePlans(): Promise<PlanDto[]>;
  listCurrentLegal(): Promise<LegalVersionDto[]>;
  jurisdictionBriefs(ids: string[]): Promise<JurisdictionBrief[]>;
  officesForJurisdictions(ids: string[]): Promise<OfficeRecord[]>;
  governorOffices(): Promise<OfficeRecord[]>;
  /** Elected offices of the nation itself: President and Vice President. */
  nationalElectedOffices(): Promise<OfficeRecord[]>;
  /** Current seats of officials holding a congressional leadership title, with their titles. */
  congressLeaderOffices(): Promise<CongressLeaderRecord[]>;
  governmentCounts(): Promise<GovernmentCounts>;
  /** The boundary in force on asOf (default: the current one). Null when there is none. */
  districtBoundary(placeId: string, asOf: Date | null, detail?: BoundaryDetail): Promise<DistrictBoundaryRecord | null>;
  stateDelegationOffices(state: string): Promise<OfficeRecord[]>;
  /** Active MUNICIPALITY jurisdictions of one state, whether or not they have offices. */
  municipalities(state: string): Promise<MunicipalityRow[]>;
  servicesForLinks(jurisdictionIds: string[], officeIds: string[], limit: number): Promise<ServiceRecord[]>;
  findJurisdiction(id: string): Promise<JurisdictionRecord | null>;
  listAdminJurisdictions(query: JurisdictionAdminQuery): Promise<{ rows: AdminJurisdictionNode[]; totalCount: number }>;
  listAdminOffices(query: OfficeAdminQuery): Promise<{ rows: Array<AdminOfficeRecord & { createdAt: Date }>; totalCount: number }>;
  listAdminOfficials(query: OfficialAdminQuery): Promise<{ rows: Array<AdminOfficialRecord & { createdAt: Date }>; totalCount: number }>;
  listAdminServices(query: ServiceAdminQuery): Promise<{ rows: Array<AdminServiceRecord & { createdAt: Date }>; totalCount: number }>;
  findAdminOffice(id: string): Promise<AdminOfficeRecord | null>;
  findAdminOfficial(id: string): Promise<AdminOfficialRecord | null>;
  findAdminService(id: string): Promise<AdminServiceRecord | null>;
  findCategoryById(id: string): Promise<ServiceCategoryRecord | null>;
  findCategoryByName(name: string): Promise<ServiceCategoryRecord | null>;
  sourceExists(id: string): Promise<boolean>;
  countActiveOffices(jurisdictionId: string): Promise<number>;
  retireActiveOffices(jurisdictionId: string): Promise<string[]>;
  jurisdictionNameTaken(state: string | null, type: JurisdictionRecord['type'], name: string, excludeId?: string): Promise<boolean>;
  officeNameTaken(jurisdictionId: string, name: string, excludeId?: string): Promise<boolean>;
  currentOfficialId(officeId: string): Promise<string | null>;
  flagParentRetired(jurisdictionId: string, retired: boolean): Promise<void>;
  markServiceValidated(id: string, at: Date): Promise<void>;
  listJurisdictionNodes(): Promise<
    Array<{
      id: string;
      parentId: string | null;
      name: string;
      displayId: string;
      level: GovLevel;
      status: RecordStatus;
      parentRetired: boolean;
    }>
  >;
  slugTaken(kind: 'office' | 'official', slug: string, excludeId?: string): Promise<boolean>;
  createJurisdiction(input: UpsertJurisdictionInput): Promise<JurisdictionRecord>;
  updateJurisdiction(id: string, input: UpsertJurisdictionInput): Promise<JurisdictionRecord>;
  setJurisdictionStatus(id: string, status: RecordStatus): Promise<void>;
  createOffice(input: UpsertOfficeInput & { slug: string }): Promise<AdminOfficeRecord>;
  updateOffice(id: string, input: UpsertOfficeInput & { slug: string }): Promise<AdminOfficeRecord>;
  setOfficeStatus(id: string, status: RecordStatus): Promise<void>;
  createOfficial(input: UpsertOfficialInput & { slug: string }): Promise<AdminOfficialRecord>;
  updateOfficial(id: string, input: UpsertOfficialInput & { slug: string }): Promise<AdminOfficialRecord>;
  setOfficialStatus(id: string, status: RecordStatus): Promise<void>;
  endCurrentTerm(officeId: string, termEnd: Date): Promise<{ id: string } | null>;
  setHolderUnknown(officeId: string, holderUnknown: boolean): Promise<void>;
  createTerm(input: CreateTermInput): Promise<OfficeTermRecord>;
  findTerm(id: string): Promise<OfficeTermRecord | null>;
  endTerm(id: string, termEnd: Date): Promise<void>;
  officialHasCurrentTerm(officialId: string): Promise<boolean>;
  createService(input: UpsertServiceInput): Promise<AdminServiceRecord>;
  updateService(id: string, input: UpsertServiceInput): Promise<AdminServiceRecord>;
  setServiceStatus(id: string, status: 'ACTIVE' | 'INACTIVE'): Promise<void>;
  officeTiles(now: Date): Promise<{ active: number; vacant: number; outdated: number; missingContact: number }>;
  officialTiles(now: Date): Promise<{ active: number; termsEndingWithin90d: number; outdated: number; missingContact: number; noCurrentOffice: number }>;
  jurisdictionTiles(): Promise<{ active: number; missingBoundary: number; noOffices: number; outdated: number }>;
  serviceTiles(now: Date): Promise<{ total: number; active: number; inactive: number; needsValidation: number }>;
  createCategory(input: UpsertServiceCategoryInput): Promise<ServiceCategoryRecord>;
  updateCategory(id: string, input: UpsertServiceCategoryInput): Promise<ServiceCategoryRecord>;
  completeCorrection(input: {
    correctionId: string;
    entityType: 'JURISDICTION' | 'OFFICE' | 'OFFICIAL' | 'SERVICE';
    entityId: string;
    adminId: string;
    now: Date;
  }): Promise<void>;
}

function createdBefore(after: { createdAt: Date; id: string } | undefined): { OR: [{ createdAt: { lt: Date } }, { createdAt: Date; id: { lt: string } }] } | undefined {
  if (!after) return undefined;
  return {
    OR: [{ createdAt: { lt: after.createdAt } }, { createdAt: after.createdAt, id: { lt: after.id } }],
  };
}

function newestClause(query: { sort: AdminSort; after?: AdminCursor }): ReturnType<typeof createdBefore> {
  if (query.sort !== 'NEWEST' || query.after?.kind !== 'newest') return undefined;
  return createdBefore(query.after);
}

function nameClause(field: 'name' | 'fullName' | 'title', query: { sort: AdminSort; after?: AdminCursor }): { OR: object[] } | undefined {
  if (query.sort !== 'NAME' || query.after?.kind !== 'name') return undefined;
  const name = query.after.name;
  const id = query.after.id;
  if (field === 'fullName') return { OR: [{ fullName: { gt: name } }, { fullName: name, id: { gt: id } }] };
  if (field === 'title') return { OR: [{ title: { gt: name } }, { title: name, id: { gt: id } }] };
  return { OR: [{ name: { gt: name } }, { name, id: { gt: id } }] };
}

function stringList(value: Prisma.JsonValue): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === 'string');
}

function legalKind(kind: string): 'TERMS' | 'PRIVACY' | null {
  if (kind === 'TERMS' || kind === 'PRIVACY') return kind;
  return null;
}

export const jurisdictionRefSelect = {
  id: true,
  name: true,
  level: true,
  type: true,
  districtCode: true,
  state: true,
  website: true,
} as const;

/** Only absolute https URLs are published; anything else reads as unknown. */
function httpsOnly(value: string | null): string | null {
  if (!value) return null;
  try {
    return new URL(value).protocol === 'https:' ? value : null;
  } catch {
    return null;
  }
}

export function mapJurisdictionRef(row: Omit<JurisdictionRef, 'website'> & { website: string | null }): JurisdictionRef {
  return {
    id: row.id,
    name: row.name,
    level: row.level,
    type: row.type,
    districtCode: row.districtCode,
    state: row.state,
    website: httpsOnly(row.website),
  };
}

/**
 * Selected inside the existing office and official queries, so Prisma loads every
 * official's positions in one batched query per request, not one per office.
 */
const officialBioSelect = {
  bio: true,
  education: true,
  birthState: true,
  phone: true,
  email: true,
  positions: { select: { id: true, title: true, startYear: true, endYear: true, sortOrder: true } },
} as const;

interface OfficialBioRow {
  bio: string | null;
  education: string[];
  birthState: string | null;
  phone: string | null;
  email: string | null;
  positions: Array<{ id: string; title: string; startYear: number | null; endYear: number | null; sortOrder: number }>;
}

function blankToNull(value: string | null): string | null {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
}

/** District number from a congressional district code such as "4807" (TX-7) or "0200" (at-large, 0). */
function districtNumber(code: string | null): number {
  if (!code || !/^\d{3,4}$/.test(code)) return Number.MAX_SAFE_INTEGER;
  return Number(code.slice(-2));
}

/** Senators first (by class, from the office name), then representatives by district number. */
export function sortDelegation(offices: OfficeRecord[]): OfficeRecord[] {
  const senate = (office: OfficeRecord) => (office.jurisdiction.type === 'CONGRESSIONAL_DISTRICT' ? 1 : 0);
  return [...offices].sort(
    (a, b) =>
      senate(a) - senate(b) ||
      districtNumber(a.jurisdiction.districtCode) - districtNumber(b.jurisdiction.districtCode) ||
      a.name.localeCompare(b.name) ||
      a.id.localeCompare(b.id),
  );
}

/** Current positions first, then newest start year; unknown years last. */
export function sortPositions<T extends { startYear: number | null; endYear: number | null; sortOrder: number }>(
  rows: T[],
): T[] {
  return [...rows].sort((a, b) => {
    const current = Number(b.endYear === null) - Number(a.endYear === null);
    if (current !== 0) return current;
    const start = (b.startYear ?? -Infinity) - (a.startYear ?? -Infinity);
    if (start !== 0 && !Number.isNaN(start)) return start;
    const end = (b.endYear ?? -Infinity) - (a.endYear ?? -Infinity);
    if (end !== 0 && !Number.isNaN(end)) return end;
    return a.sortOrder - b.sortOrder;
  });
}

function mapBio(row: OfficialBioRow): OfficialBioDto {
  const education = row.education.map((entry) => entry.trim()).filter(Boolean);
  return {
    bio: blankToNull(row.bio),
    education: education.length > 0 ? education : null,
    birthState: blankToNull(row.birthState),
    phone: blankToNull(row.phone),
    email: blankToNull(row.email),
    positions:
      row.positions.length > 0
        ? sortPositions(row.positions).map((position) => ({
            id: position.id,
            title: position.title,
            startYear: position.startYear,
            endYear: position.endYear,
          }))
        : null,
  };
}

/** Inhabited U.S. territories. They are stored as STATE rows but are not states. */
const TERRITORY_CODES = ['PR', 'GU', 'VI', 'AS', 'MP'];
/** STATE rows that are not one of the 50 states. */
const NON_STATE_CODES = ['DC', ...TERRITORY_CODES];

/** How long after its start a term the pipeline has not yet made current still replaces the holder on record. */
const INCOMING_GRACE_MS = 120 * 24 * 60 * 60 * 1000;

/**
 * Up to two terms: the current one, and the latest term that is not current yet (an official-elect,
 * or a successor whose term began before the pipeline promoted it). Built per query because what
 * counts as recent depends on the clock.
 */
function officeSelect(now: Date = new Date()) {
  return {
    ...officeBaseSelect,
    terms: {
      where: {
        OR: [
          { isCurrent: true },
          {
            isCurrent: false,
            termStart: { gt: new Date(now.getTime() - INCOMING_GRACE_MS) },
            OR: [{ termEnd: null }, { termEnd: { gt: now } }],
          },
        ],
      },
      orderBy: [{ isCurrent: 'desc' as const }, { termStart: { sort: 'desc' as const, nulls: 'last' as const } }],
      take: 2,
      select: officeTermSelect,
    },
  };
}

const institutionRefSelect = {
  select: { id: true, slug: true, name: true, shortName: true, partisan: true, status: true },
} as const;

const officeBaseSelect = {
  id: true,
  slug: true,
  name: true,
  seatLabel: true,
  selectionMethod: true,
  displayOrder: true,
  whyTemplate: true,
  phone: true,
  email: true,
  website: true,
  contactUrl: true,
  holderUnknown: true,
  status: true,
  lastUpdatedAt: true,
  freshnessOverride: true,
  officeType: true,
  branch: true,
  representation: true,
  nextElection: true,
  lastVerifiedAt: true,
  sourceRecordUrl: true,
  constituencyType: true,
  institution: institutionRefSelect,
  source: { select: { name: true, url: true, freshnessDays: true } },
  jurisdiction: { select: jurisdictionRefSelect },
  addresses: {
    orderBy: { sortOrder: 'asc' as const },
    select: {
      id: true,
      label: true,
      street: true,
      city: true,
      state: true,
      zip: true,
      phone: true,
      hours: true,
      lat: true,
      lng: true,
    },
  },
};

const officeTermSelect = {
  isCurrent: true,
  status: true,
  termStart: true,
  termEnd: true,
  electedYear: true,
  official: {
    select: {
      id: true,
      slug: true,
      fullName: true,
      displayName: true,
      party: true,
      photoUrl: true,
      status: true,
      ...officialBioSelect,
    },
  },
};

function mapAddress(row: {
  id: string;
  label: string;
  street: string;
  city: string;
  state: string;
  zip: string;
  phone: string | null;
  hours: string | null;
  lat: number | null;
  lng: number | null;
}): OfficeAddressDto {
  return {
    id: row.id,
    label: row.label,
    street: row.street,
    city: row.city,
    state: row.state,
    zip: row.zip,
    phone: row.phone,
    hours: row.hours,
    lat: row.lat,
    lng: row.lng,
  };
}

function mapOffice(row: {
  id: string;
  slug: string;
  name: string;
  seatLabel: string | null;
  selectionMethod: 'ELECTED' | 'APPOINTED';
  displayOrder: number;
  whyTemplate: string | null;
  phone: string | null;
  email: string | null;
  website: string | null;
  contactUrl: string | null;
  holderUnknown: boolean;
  status: 'ACTIVE' | 'RETIRED';
  lastUpdatedAt: Date;
  freshnessOverride: 'NONE' | 'FORCE_CURRENT' | 'FORCE_OUTDATED';
  officeType: 'ELECTED' | 'APPOINTED' | 'DEPARTMENT' | 'COMMISSION';
  branch: OfficeBranch | null;
  representation: OfficeRepresentation | null;
  nextElection: Date | null;
  lastVerifiedAt: Date | null;
  sourceRecordUrl: string | null;
  constituencyType: ConstituencyType | null;
  institution: (OfficeInstitutionRef & { status: 'ACTIVE' | 'RETIRED' }) | null;
  source: { name: string; url: string; freshnessDays: number };
  jurisdiction: Omit<JurisdictionRef, 'website'> & { website: string | null };
  addresses: OfficeAddressDto[];
  terms: Array<{
    isCurrent: boolean;
    status: TermStatus;
    termStart: Date | null;
    termEnd: Date | null;
    electedYear: number | null;
    official: OfficialBioRow & {
      id: string;
      slug: string;
      fullName: string;
      displayName: string | null;
      party: string | null;
      photoUrl: string | null;
      status: 'ACTIVE' | 'RETIRED';
    };
  }>;
}): OfficeRecord {
  const term = row.terms.find((entry) => entry.isCurrent);
  const incoming = row.terms.find((entry) => !entry.isCurrent);
  const institution = row.institution?.status === 'ACTIVE' ? row.institution : null;
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    seatLabel: row.seatLabel,
    selectionMethod: row.selectionMethod,
    displayOrder: row.displayOrder,
    whyTemplate: row.whyTemplate,
    phone: row.phone,
    email: row.email,
    website: row.website,
    contactUrl: row.contactUrl,
    holderUnknown: row.holderUnknown,
    status: row.status,
    lastUpdatedAt: row.lastUpdatedAt,
    freshnessOverride: row.freshnessOverride,
    officeType: row.officeType,
    branch: row.branch,
    representation: row.representation,
    nextElection: row.nextElection,
    lastVerifiedAt: row.lastVerifiedAt,
    sourceRecordUrl: row.sourceRecordUrl,
    source: {
      name: row.source.name,
      url: row.source.url,
      freshnessDays: row.source.freshnessDays,
    },
    jurisdiction: mapJurisdictionRef(row.jurisdiction),
    addresses: row.addresses.map(mapAddress),
    constituencyType: row.constituencyType,
    institution: institution
      ? {
          id: institution.id,
          slug: institution.slug,
          name: institution.name,
          shortName: institution.shortName,
          partisan: institution.partisan,
        }
      : null,
    currentTerm: term ? mapTerm(term) : null,
    incomingTerm: incoming ? mapTerm(incoming) : null,
  };
}

function mapTerm(term: {
  status: TermStatus;
  termStart: Date | null;
  termEnd: Date | null;
  electedYear: number | null;
  official: OfficialBioRow & {
    id: string;
    slug: string;
    fullName: string;
    displayName: string | null;
    party: string | null;
    photoUrl: string | null;
    status: 'ACTIVE' | 'RETIRED';
  };
}): NonNullable<OfficeRecord['currentTerm']> {
  return {
    status: term.status,
    termStart: term.termStart,
    termEnd: term.termEnd,
    electedYear: term.electedYear,
    official: {
      id: term.official.id,
      slug: term.official.slug,
      fullName: term.official.fullName,
      displayName: term.official.displayName,
      party: term.official.party,
      photoUrl: term.official.photoUrl,
      status: term.official.status,
      ...mapBio(term.official),
    },
  };
}

/** Largest municipality outline districtBoundary returns, in bytes of GeoJSON. */
export const MUNICIPAL_GEOJSON_MAX = 50_000;

const BOUNDARY_SHAPE: Record<BoundaryDetail, { divisor: number; decimals: number }> = {
  LOW: { divisor: 400, decimals: 4 },
  MEDIUM: { divisor: 2000, decimals: 5 },
  HIGH: { divisor: 10000, decimals: 6 },
};

export class CivicRepo implements CivicStore {
  constructor(
    private readonly db: Db,
    private readonly client: PrismaClient = prisma,
    private readonly mapErrors = true,
  ) {}

  transaction<T>(
    fn: (store: CivicStore, tx: unknown) => Promise<T>,
    isolation: 'Serializable' | 'ReadCommitted',
  ): Promise<T> {
    return withTx((tx) => fn(new CivicRepo(tx, this.client, false), tx), {
      isolation:
        isolation === 'Serializable'
          ? Prisma.TransactionIsolationLevel.Serializable
          : Prisma.TransactionIsolationLevel.ReadCommitted,
      client: this.client,
    });
  }

  async completeCorrection(input: {
    correctionId: string;
    entityType: 'JURISDICTION' | 'OFFICE' | 'OFFICIAL' | 'SERVICE';
    entityId: string;
    adminId: string;
    now: Date;
  }): Promise<void> {
    const row = await this.run(() =>
      this.db.correction.findUnique({
        where: { id: input.correctionId },
        select: { id: true, entityType: true, entityId: true, status: true },
      }),
    );
    if (!row) throw new NotFoundError();
    if (row.entityType !== input.entityType || row.entityId !== input.entityId) {
      throw new ValidationError('That correction is for a different record.', [
        { path: 'correctionId', code: 'custom', message: 'That correction is for a different record.' },
      ]);
    }
    if (row.status !== 'SUBMITTED' && row.status !== 'IN_REVIEW') throw new PreconditionError();
    if (await this.recordRetired(input.entityType, input.entityId)) throw new RecordRetiredError();
    await this.run(() =>
      this.db.correction.update({
        where: { id: row.id },
        data: { status: 'APPLIED', resolvedAt: input.now, resolvedBy: input.adminId },
      }),
    );
    await this.stampOverride(input.entityType, input.entityId, input.adminId, input.now);
  }

  private async recordRetired(
    entityType: 'JURISDICTION' | 'OFFICE' | 'OFFICIAL' | 'SERVICE',
    entityId: string,
  ): Promise<boolean> {
    if (entityType === 'JURISDICTION') {
      const row = await this.run(() => this.db.jurisdiction.findUnique({ where: { id: entityId }, select: { status: true } }));
      return !row || row.status === 'RETIRED';
    }
    if (entityType === 'OFFICE') {
      const row = await this.run(() => this.db.office.findUnique({ where: { id: entityId }, select: { status: true } }));
      return !row || row.status === 'RETIRED';
    }
    if (entityType === 'OFFICIAL') {
      const row = await this.run(() => this.db.official.findUnique({ where: { id: entityId }, select: { status: true } }));
      return !row || row.status === 'RETIRED';
    }
    const row = await this.run(() => this.db.service.findUnique({ where: { id: entityId }, select: { status: true } }));
    return !row || row.status === 'INACTIVE';
  }

  private async stampOverride(
    entityType: 'JURISDICTION' | 'OFFICE' | 'OFFICIAL' | 'SERVICE',
    entityId: string,
    adminId: string,
    now: Date,
  ): Promise<void> {
    const data = {
      overrideActive: true,
      overrideReason: 'Applied from a resident correction',
      overriddenBy: adminId,
      overriddenAt: now,
    };
    if (entityType === 'JURISDICTION') {
      await this.run(() => this.db.jurisdiction.update({ where: { id: entityId }, data }));
      return;
    }
    if (entityType === 'OFFICE') {
      await this.run(() => this.db.office.update({ where: { id: entityId }, data }));
      return;
    }
    if (entityType === 'OFFICIAL') {
      await this.run(() => this.db.official.update({ where: { id: entityId }, data }));
      return;
    }
    await this.run(() => this.db.service.update({ where: { id: entityId }, data }));
  }

  private run<T>(fn: () => Promise<T>): Promise<T> {
    if (!this.mapErrors) return fn();
    return dbCall(fn);
  }

  findOfficeBySlug(slug: string): Promise<OfficeRecord | null> {
    return this.run(async () => {
      const row = await this.db.office.findFirst({ where: { slug }, select: officeSelect() });
      return row ? mapOffice(row) : null;
    });
  }

  /**
   * A state's congressional delegation in one batched query: its U.S. Senator offices,
   * then one U.S. Representative office per congressional district, by district number.
   */
  stateDelegationOffices(state: string): Promise<OfficeRecord[]> {
    return this.run(async () => {
      const rows = await this.db.office.findMany({
        where: {
          status: 'ACTIVE',
          OR: [
            {
              name: { startsWith: 'United States Senator', mode: 'insensitive' },
              jurisdiction: { type: 'STATE', state, status: 'ACTIVE' },
            },
            { jurisdiction: { type: 'CONGRESSIONAL_DISTRICT', state, status: 'ACTIVE' } },
          ],
        },
        orderBy: [{ name: 'asc' }, { id: 'asc' }],
        select: officeSelect(),
      });
      return sortDelegation(rows.map(mapOffice));
    });
  }

  /** The Governor office of every active state, in one batched query. */
  governorOffices(): Promise<OfficeRecord[]> {
    return this.run(async () => {
      const rows = await this.db.office.findMany({
        where: {
          status: 'ACTIVE',
          name: { equals: 'Governor', mode: 'insensitive' },
          jurisdiction: { type: 'STATE', status: 'ACTIVE' },
        },
        orderBy: [{ jurisdiction: { state: 'asc' } }, { id: 'asc' }],
        select: officeSelect(),
      });
      return rows.map(mapOffice);
    });
  }

  nationalElectedOffices(): Promise<OfficeRecord[]> {
    return this.run(async () => {
      const rows = await this.db.office.findMany({
        where: {
          status: 'ACTIVE',
          selectionMethod: 'ELECTED',
          jurisdiction: { type: 'NATION', status: 'ACTIVE' },
        },
        orderBy: [{ displayOrder: 'asc' }, { name: 'asc' }, { id: 'asc' }],
        select: officeSelect(),
      });
      return rows.map(mapOffice);
    });
  }

  congressLeaderOffices(): Promise<CongressLeaderRecord[]> {
    return this.run(async () => {
      const leaders = await this.db.official.findMany({
        where: { status: 'ACTIVE', NOT: { leadershipRoles: { isEmpty: true } } },
        select: {
          leadershipRoles: true,
          terms: { where: { isCurrent: true }, select: { officeId: true } },
        },
        take: 100,
      });
      const rolesByOffice = new Map<string, string[]>();
      for (const leader of leaders) {
        for (const term of leader.terms) rolesByOffice.set(term.officeId, leader.leadershipRoles);
      }
      if (rolesByOffice.size === 0) return [];
      const rows = await this.db.office.findMany({
        where: { status: 'ACTIVE', id: { in: [...rolesByOffice.keys()] } },
        select: officeSelect(),
      });
      return rows.map((row) => ({ roles: rolesByOffice.get(row.id) ?? [], office: mapOffice(row) }));
    });
  }

  governmentCounts(): Promise<GovernmentCounts> {
    return this.run(async () => {
      const inStates = Prisma.sql`COALESCE(state, '') NOT IN (${Prisma.join(TERRITORY_CODES)})`;
      const [row] = await this.db.$queryRaw<
        Array<{
          states: number;
          territories: number;
          federal_district: number;
          tribal_nations: number;
          state_senate_districts: number;
          state_house_districts: number;
          counties: number;
          municipalities: number;
          school_districts: number;
          governors: number;
          senate_seats: number;
          house_seats: number;
          offices: number;
          elected_offices: number;
          officials: number;
        }>
      >`
        WITH j AS (
          SELECT
            -- STATE rows also hold DC and the territories; each gets its own count.
            count(*) FILTER (WHERE type = 'STATE' AND COALESCE(state, '') NOT IN (${Prisma.join(NON_STATE_CODES)}))::int AS states,
            count(*) FILTER (WHERE type = 'STATE' AND state IN (${Prisma.join(TERRITORY_CODES)}))::int AS territories,
            count(*) FILTER (WHERE type = 'STATE' AND state = 'DC')::int AS federal_district,
            count(*) FILTER (WHERE type = 'TRIBAL_NATION')::int AS tribal_nations,
            -- The rest count the 50 states and DC, so loading territories does not change them.
            count(*) FILTER (WHERE type = 'STATE_SENATE_DISTRICT' AND ${inStates})::int AS state_senate_districts,
            count(*) FILTER (WHERE type = 'STATE_HOUSE_DISTRICT' AND ${inStates})::int AS state_house_districts,
            count(*) FILTER (WHERE type = 'COUNTY' AND ${inStates})::int AS counties,
            count(*) FILTER (WHERE type = 'MUNICIPALITY' AND ${inStates})::int AS municipalities,
            count(*) FILTER (WHERE type = 'SCHOOL_DISTRICT' AND ${inStates})::int AS school_districts,
            -- A seat counts while vacant. Census "ZZ" placeholders are not seats, and DC and the
            -- territories send non-voting delegates. A district with no GEOID still counts.
            count(*) FILTER (
              WHERE type = 'CONGRESSIONAL_DISTRICT'
                AND COALESCE(state, '') NOT IN (${Prisma.join(NON_STATE_CODES)})
                AND COALESCE(geoid, '') NOT LIKE '%ZZ'
            )::int AS house_seats
          FROM jurisdictions
          WHERE status = 'ACTIVE'
        ), o AS (
          SELECT
            count(*) FILTER (
              WHERE jr.type = 'STATE' AND COALESCE(jr.state, '') NOT IN (${Prisma.join(NON_STATE_CODES)}) AND lower(o.name) = 'governor'
            )::int AS governors,
            count(*) FILTER (WHERE jr.type = 'STATE' AND o.name ILIKE 'United States Senator%')::int AS senate_seats,
            count(*)::int AS offices,
            count(*) FILTER (WHERE o.selection_method = 'ELECTED')::int AS elected_offices
          FROM offices o
          JOIN jurisdictions jr ON jr.id = o.jurisdiction_id AND jr.status = 'ACTIVE'
          WHERE o.status = 'ACTIVE'
        ), p AS (
          SELECT count(*)::int AS officials FROM officials WHERE status = 'ACTIVE'
        )
        SELECT * FROM j, o, p
      `;
      return {
        states: row?.states ?? 0,
        territories: row?.territories ?? 0,
        federalDistrict: row?.federal_district ?? 0,
        tribalNations: row?.tribal_nations ?? 0,
        governors: row?.governors ?? 0,
        senateSeats: row?.senate_seats ?? 0,
        houseSeats: row?.house_seats ?? 0,
        stateSenateDistricts: row?.state_senate_districts ?? 0,
        stateHouseDistricts: row?.state_house_districts ?? 0,
        counties: row?.counties ?? 0,
        municipalities: row?.municipalities ?? 0,
        schoolDistricts: row?.school_districts ?? 0,
        offices: row?.offices ?? 0,
        electedOffices: row?.elected_offices ?? 0,
        officials: row?.officials ?? 0,
      };
    });
  }

  municipalities(state: string): Promise<MunicipalityRow[]> {
    return this.run(async () => {
      const rows = await this.db.$queryRaw<Array<{ id: string; name: string; has_boundary: boolean }>>`
        SELECT id::text AS id, name, (boundary IS NOT NULL) AS has_boundary
        FROM jurisdictions
        WHERE type = 'MUNICIPALITY' AND status = 'ACTIVE' AND state = ${state}
      `;
      return rows.map((row) => ({ id: row.id, name: row.name, hasBoundary: row.has_boundary }));
    });
  }

  districtBoundary(placeId: string, asOf: Date | null, detail: BoundaryDetail = 'MEDIUM'): Promise<DistrictBoundaryRecord | null> {
    // Simplification tolerance as a share of the place's width, and coordinate decimals.
    const shape = BOUNDARY_SHAPE[detail];
    return this.run(async () => {
      let record = await this.readBoundary(placeId, asOf, shape.divisor, shape.decimals);
      // A city outline is drawn in a picker and on small maps: keep it under MUNICIPAL_GEOJSON_MAX
      // bytes. A ragged coastline (Charleston, SC) is simplified more coarsely until it fits.
      // Topology-preserving simplification never drops a ring, so a city of many islands (Charleston:
      // 77 parts, 596 rings) only fits once small islets may vanish: the last steps allow that.
      const steps = [
        { divisor: shape.divisor / 4, keepRings: true },
        { divisor: shape.divisor / 16, keepRings: true },
        { divisor: shape.divisor / 16, keepRings: false },
        { divisor: 50, keepRings: false },
      ];
      for (const step of steps) {
        if (!record || record.type !== 'MUNICIPALITY') break;
        if (JSON.stringify(record.geojson).length <= MUNICIPAL_GEOJSON_MAX) break;
        if (step.divisor < 50 || step.divisor > shape.divisor) continue;
        const next = await this.readBoundary(placeId, asOf, step.divisor, Math.min(shape.decimals, 5), step.keepRings);
        // Plain simplification can collapse a shape entirely; keep the last outline then.
        if (!next?.geojson) break;
        record = next;
      }
      return record;
    });
  }

  private async readBoundary(
    placeId: string,
    asOf: Date | null,
    divisor: number,
    decimals: number,
    keepRings = true,
  ): Promise<DistrictBoundaryRecord | null> {
    // The current boundary lives on the jurisdiction; earlier ones in the history table. A date
    // before the current boundary took effect reads the latest earlier boundary instead.
    const rows = await this.db.$queryRaw<
      Array<{
        type: JurisdictionType;
        geojson: unknown;
        xmin: number;
        ymin: number;
        xmax: number;
        ymax: number;
        source_name: string;
        source_url: string;
        vintage: string | null;
        effective_date: Date | null;
        state: string | null;
        own_source: boolean;
      }>
    >`
      WITH candidates AS (
        SELECT j.type, j.state, j.boundary AS geom, COALESCE(j.boundary_source_id, j.source_id) AS source_id,
               j.boundary_source_url AS layer_url, (j.boundary_source_id IS NULL) AS own_source,
               j.boundary_vintage AS vintage,
               COALESCE(j.boundary_effective_start, boundary_effective_date(j.boundary_vintage)) AS effective_date, 0 AS rank
        FROM jurisdictions j
        WHERE j.id = ${placeId}::uuid AND j.status = 'ACTIVE' AND j.boundary IS NOT NULL
          AND (${asOf}::date IS NULL OR boundary_effective_date(j.boundary_vintage) IS NULL
               OR boundary_effective_date(j.boundary_vintage) <= ${asOf}::date)
        UNION ALL
        SELECT j.type, j.state, h.geom, h.source_id, NULL::text AS layer_url, false AS own_source,
               h.vintage, h.effective_date, 1 AS rank
        FROM jurisdiction_boundary_history h
        JOIN jurisdictions j ON j.id = h.jurisdiction_id AND j.status = 'ACTIVE'
        WHERE h.jurisdiction_id = ${placeId}::uuid AND ${asOf}::date IS NOT NULL
          AND h.effective_date <= ${asOf}::date
      ), picked AS (
        SELECT * FROM candidates ORDER BY rank, effective_date DESC NULLS LAST LIMIT 1
      )
      SELECT p.type::text AS type,
             ST_AsGeoJSON(
               CASE WHEN ${keepRings}::boolean
                 THEN ST_SimplifyPreserveTopology(
                   p.geom,
                   GREATEST(ST_XMax(p.geom) - ST_XMin(p.geom), ST_YMax(p.geom) - ST_YMin(p.geom)) / ${divisor}::float8
                 )
                 -- Drops rings smaller than the tolerance; the outline is for display only.
                 ELSE ST_Simplify(
                   p.geom,
                   GREATEST(ST_XMax(p.geom) - ST_XMin(p.geom), ST_YMax(p.geom) - ST_YMin(p.geom)) / ${divisor}::float8
                 )
               END,
               ${decimals}::int
             )::json AS geojson,
             ST_XMin(p.geom)::float8 AS xmin, ST_YMin(p.geom)::float8 AS ymin,
             ST_XMax(p.geom)::float8 AS xmax, ST_YMax(p.geom)::float8 AS ymax,
             s.name AS source_name, COALESCE(p.layer_url, s.url) AS source_url, p.vintage, p.effective_date,
             p.state, p.own_source
      FROM picked p JOIN sources s ON s.id = p.source_id
    `;
    const row = rows[0];
    if (!row) return null;
    return {
      placeId,
      type: row.type,
      geojson: row.geojson,
      bbox: [row.xmin, row.ymin, row.xmax, row.ymax],
      // A TIGER boundary links to its exact Census file rather than the TIGER home page.
      source: {
        name: row.source_name,
        url: (row.own_source ? tigerFileUrl(row.type, row.state, row.vintage) : null) ?? row.source_url,
      },
      vintage: row.vintage,
      effectiveDate: row.effective_date,
    };
  }

  officesForJurisdictions(ids: string[]): Promise<OfficeRecord[]> {
    if (ids.length === 0) return Promise.resolve([]);
    return this.run(async () => {
      const rows = await this.db.office.findMany({
        where: { status: 'ACTIVE', jurisdictionId: { in: ids } },
        orderBy: [{ displayOrder: 'asc' }, { name: 'asc' }, { id: 'asc' }],
        select: officeSelect(),
      });
      return rows.map(mapOffice);
    });
  }

  findOfficialBySlug(slug: string): Promise<OfficialRecord | null> {
    return this.run(() => this.loadOfficial(slug));
  }

  private async loadOfficial(slug: string): Promise<OfficialRecord | null> {
    const row = await this.db.official.findFirst({
      where: { slug },
      select: {
        id: true,
        slug: true,
        fullName: true,
        displayName: true,
        party: true,
        photoUrl: true,
        website: true,
        status: true,
        lastUpdatedAt: true,
        freshnessOverride: true,
        ...officialBioSelect,
        source: { select: { name: true, url: true, freshnessDays: true } },
        terms: {
          orderBy: [{ isCurrent: 'desc' }, { termEnd: 'desc' }],
          select: {
            isCurrent: true,
            termStart: true,
            termEnd: true,
            electedYear: true,
            office: {
              select: {
                id: true,
                slug: true,
                name: true,
                status: true,
                whyTemplate: true,
                jurisdiction: { select: jurisdictionRefSelect },
              },
            },
          },
        },
      },
    });
    if (!row) return null;
    return {
      id: row.id,
      slug: row.slug,
      fullName: row.fullName,
      displayName: row.displayName,
      party: row.party,
      photoUrl: row.photoUrl,
      website: row.website,
      status: row.status,
      lastUpdatedAt: row.lastUpdatedAt,
      freshnessOverride: row.freshnessOverride,
      ...mapBio(row),
      source: {
        name: row.source.name,
        url: row.source.url,
        freshnessDays: row.source.freshnessDays,
      },
      terms: row.terms.map((term) => ({
        isCurrent: term.isCurrent,
        termStart: term.termStart,
        termEnd: term.termEnd,
        electedYear: term.electedYear,
        office: {
          id: term.office.id,
          slug: term.office.slug,
          name: term.office.name,
          status: term.office.status,
          whyTemplate: term.office.whyTemplate,
          jurisdiction: mapJurisdictionRef(term.office.jurisdiction),
        },
      })),
    };
  }

  listServices(args: ListServicesArgs): Promise<ServiceRecord[]> {
    return this.run(() => this.queryServices(args));
  }

  servicesForLinks(jurisdictionIds: string[], officeIds: string[], limit: number): Promise<ServiceRecord[]> {
    return this.run(() =>
      this.queryServices({
        jurisdictionIds,
        officeIds,
        first: limit,
        paginate: false,
      }),
    );
  }

  private async queryServices(args: ListServicesArgs): Promise<ServiceRecord[]> {
    const linkOr: Array<{ jurisdictionId: { in: string[] } } | { officeId: { in: string[] } }> = [];
    if (args.jurisdictionIds.length > 0) linkOr.push({ jurisdictionId: { in: args.jurisdictionIds } });
    if (args.officeIds.length > 0) linkOr.push({ officeId: { in: args.officeIds } });
    if (linkOr.length === 0) return [];
    const rows = await this.db.service.findMany({
      where: {
        status: 'ACTIVE',
        ...(args.categoryId ? { categoryId: args.categoryId } : {}),
        links: { some: { OR: linkOr } },
        ...(args.after
          ? {
              OR: [
                { createdAt: { lt: args.after.createdAt } },
                { createdAt: args.after.createdAt, id: { lt: args.after.id } },
              ],
            }
          : {}),
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: args.paginate === false ? args.first : args.first + 1,
      select: {
        id: true,
        title: true,
        description: true,
        url: true,
        phoneContact: true,
        createdAt: true,
        status: true,
        category: { select: { id: true, name: true, sortOrder: true } },
      },
    });
    return rows.map((row) => ({
      id: row.id,
      title: row.title,
      description: row.description,
      url: row.url,
      phoneContact: row.phoneContact,
      createdAt: row.createdAt,
      status: row.status,
      category: row.category,
    }));
  }

  listActiveCategories(): Promise<ServiceCategoryRecord[]> {
    return this.run(async () => {
      const rows = await this.db.serviceCategory.findMany({
        where: { active: true },
        orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
        select: { id: true, name: true, sortOrder: true, active: true },
      });
      return rows;
    });
  }

  listActivePlans(): Promise<PlanDto[]> {
    return this.run(async () => {
      const rows = await this.db.plan.findMany({
        where: { active: true },
        orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
        select: { id: true, name: true, amountCents: true, currency: true, interval: true, features: true },
      });
      return rows.map((row) => ({
        id: row.id,
        name: row.name,
        amountCents: row.amountCents,
        currency: row.currency,
        interval: row.interval,
        features: stringList(row.features),
      }));
    });
  }

  listCurrentLegal(): Promise<LegalVersionDto[]> {
    return this.run(async () => {
      const rows = await this.db.legalDocument.findMany({
        where: { current: true, kind: { in: ['TERMS', 'PRIVACY'] } },
        select: { kind: true, version: true, effectiveAt: true },
      });
      const versions: LegalVersionDto[] = [];
      for (const row of rows) {
        const kind = legalKind(row.kind);
        if (kind) versions.push({ kind, version: row.version, effectiveAt: row.effectiveAt });
      }
      return versions;
    });
  }

  jurisdictionBriefs(ids: string[]): Promise<JurisdictionBrief[]> {
    if (ids.length === 0) return Promise.resolve([]);
    return this.run(async () =>
      this.db.jurisdiction.findMany({
        where: { id: { in: ids }, status: 'ACTIVE' },
        select: { id: true, name: true, level: true, type: true, state: true },
      }),
    );
  }

  findJurisdiction(id: string): Promise<JurisdictionRecord | null> {
    return this.run(async () => {
      const row = await this.db.jurisdiction.findUnique({
        where: { id },
        select: {
          id: true,
          name: true,
          level: true,
          type: true,
          subtype: true,
          parentId: true,
          districtCode: true,
          geoid: true,
          state: true,
          boundaryVintage: true,
          website: true,
          sourceId: true,
          sourceRecordUrl: true,
          lastUpdatedAt: true,
          freshnessOverride: true,
          freshnessNote: true,
          status: true,
        },
      });
      return row;
    });
  }

  listAdminJurisdictions(query: JurisdictionAdminQuery): Promise<{ rows: AdminJurisdictionNode[]; totalCount: number }> {
    return this.run(async () => {
      const where: Prisma.JurisdictionWhereInput = {};
      if (query.level) where.level = query.level;
      if (query.type) where.type = query.type;
      if (query.state) where.state = query.state;
      if (query.status) where.status = query.status;
      if (query.parentId) where.parentId = query.parentId;
      if (query.isPilot !== undefined) where.isPilot = query.isPilot;
      if (query.boundary === 'OK') {
        const matched = await this.db.$queryRaw<Array<{ id: string }>>`
          SELECT id::text AS id FROM jurisdictions WHERE boundary IS NOT NULL
        `;
        where.id = { in: matched.map((row) => row.id) };
      } else if (query.boundary === 'MISSING') {
        const matched = await this.db.$queryRaw<Array<{ id: string }>>`
          SELECT id::text AS id FROM jurisdictions WHERE boundary IS NULL
        `;
        where.id = { in: matched.map((row) => row.id) };
      }
      if (query.q) {
        where.OR = [
          { name: { contains: query.q, mode: 'insensitive' } },
          { displayId: { contains: query.q, mode: 'insensitive' } },
          { aliases: { has: query.q } },
        ];
      }
      const and: Prisma.JurisdictionWhereInput[] = [];
      if (query.freshness === 'CURRENT') {
        and.push({
          OR: [
            { freshnessOverride: 'FORCE_CURRENT' },
            { freshnessOverride: 'NONE', lastUpdatedAt: { gte: query.freshnessCutoff } },
          ],
        });
      } else if (query.freshness === 'MAY_BE_OUTDATED') {
        and.push({
          OR: [
            { freshnessOverride: 'FORCE_OUTDATED' },
            { freshnessOverride: 'NONE', lastUpdatedAt: { lt: query.freshnessCutoff } },
          ],
        });
      }
      if (and.length > 0) where.AND = and;
      const totalCount = await this.db.jurisdiction.count({ where });
      const cursor = newestClause(query) ?? nameClause('name', query);
      if (cursor) and.push(cursor);
      if (and.length > 0) where.AND = and;
      const rows = await this.db.jurisdiction.findMany({
        where,
        orderBy: query.sort === 'NAME' ? [{ name: 'asc' }, { id: 'asc' }] : [{ createdAt: 'desc' }, { id: 'desc' }],
        take: query.first + 1,
        select: {
          id: true,
          name: true,
          level: true,
          type: true,
          subtype: true,
          parentId: true,
          districtCode: true,
          geoid: true,
          state: true,
          boundaryVintage: true,
          website: true,
          sourceId: true,
          sourceRecordUrl: true,
          lastUpdatedAt: true,
          freshnessOverride: true,
          freshnessNote: true,
          status: true,
          createdAt: true,
          displayId: true,
          aliases: true,
          description: true,
          isPilot: true,
          parentRetired: true,
          source: { select: { freshnessDays: true } },
        },
      });
      const flags = await this.boundaryFlags(rows.map((row) => row.id));
      const counts = await this.jurisdictionCounts(rows.map((row) => row.id));
      return {
        totalCount,
        rows: rows.map((row) => {
          const { source, ...rest } = row;
          const hasBoundary = flags.get(row.id) ?? false;
          const tally = counts.get(row.id);
          return {
            ...rest,
            hasBoundary,
            boundaryStatus: boundaryStatus(hasBoundary),
            childCount: tally?.children ?? 0,
            officeCount: tally?.offices ?? 0,
            officialCount: tally?.officials ?? 0,
            freshness: freshnessLabel({
              lastUpdatedAt: row.lastUpdatedAt,
              outdatedAfterDays: source.freshnessDays,
              now: query.asOf,
              override: row.freshnessOverride,
            }),
          };
        }),
      };
    });
  }

  listAdminOffices(query: OfficeAdminQuery): Promise<{ rows: Array<AdminOfficeRecord & { createdAt: Date }>; totalCount: number }> {
    return this.run(async () => {
      const where: Prisma.OfficeWhereInput = {};
      if (query.jurisdictionId) where.jurisdictionId = query.jurisdictionId;
      if (query.status) where.status = query.status;
      if (query.level) where.jurisdiction = { level: query.level };
      if (query.officeType) where.officeType = query.officeType;
      if (query.q) {
        where.OR = [
          { name: { contains: query.q, mode: 'insensitive' } },
          { displayId: { contains: query.q, mode: 'insensitive' } },
        ];
      }
      if (query.hasOfficial === true) where.terms = { some: { isCurrent: true } };
      else if (query.hasOfficial === false || query.vacantOnly) where.terms = { none: { isCurrent: true } };
      const and: Prisma.OfficeWhereInput[] = [];
      if (query.missingContact) {
        and.push({ phone: null, email: null, website: null, contactUrl: null });
      }
      if (query.staleOnly) {
        and.push({
          OR: [
            { freshnessOverride: 'FORCE_OUTDATED' },
            { freshnessOverride: 'NONE', lastUpdatedAt: { lt: query.freshnessCutoff } },
          ],
        });
      }
      if (and.length > 0) where.AND = and;
      const totalCount = await this.db.office.count({ where });
      const cursor = newestClause(query) ?? nameClause('name', query);
      if (cursor) and.push(cursor);
      if (and.length > 0) where.AND = and;
      const rows = await this.db.office.findMany({
        where,
        orderBy: query.sort === 'NAME' ? [{ name: 'asc' }, { id: 'asc' }] : [{ createdAt: 'desc' }, { id: 'desc' }],
        take: query.first + 1,
        select: {
          id: true,
          slug: true,
          jurisdictionId: true,
          name: true,
          seatLabel: true,
          selectionMethod: true,
          displayOrder: true,
          whyTemplate: true,
          phone: true,
          email: true,
          website: true,
          contactUrl: true,
          holderUnknown: true,
          sourceId: true,
          sourceRecordUrl: true,
          lastUpdatedAt: true,
          freshnessOverride: true,
          freshnessNote: true,
          status: true,
          createdAt: true,
          displayId: true,
          officeType: true,
          parentRetired: true,
          source: { select: { freshnessDays: true } },
          addresses: {
            orderBy: { sortOrder: 'asc' },
            select: { id: true, label: true, street: true, city: true, state: true, zip: true, phone: true, hours: true, lat: true, lng: true },
          },
          _count: { select: { follows: true } },
          branch: true,
          representation: true,
          nextElection: true,
          lastVerifiedAt: true,
          jurisdiction: { select: { id: true, name: true, level: true, type: true } },
          terms: {
            where: { isCurrent: true },
            take: 1,
            select: { official: { select: { id: true, fullName: true } } },
          },
        },
      });
      return {
        totalCount,
        rows: rows.map((row) => ({
          id: row.id,
          displayId: row.displayId,
          slug: row.slug,
          jurisdictionId: row.jurisdictionId,
          name: row.name,
          officeType: row.officeType,
          parentRetired: row.parentRetired,
          freshness: freshnessLabel({
            lastUpdatedAt: row.lastUpdatedAt,
            outdatedAfterDays: row.source.freshnessDays,
            now: query.asOf,
            override: row.freshnessOverride,
          }),
          seatLabel: row.seatLabel,
          selectionMethod: row.selectionMethod,
          displayOrder: row.displayOrder,
          whyTemplate: row.whyTemplate,
          phone: row.phone,
          email: row.email,
          website: row.website,
          contactUrl: row.contactUrl,
          holderUnknown: row.holderUnknown,
          sourceId: row.sourceId,
          sourceRecordUrl: row.sourceRecordUrl,
          lastUpdatedAt: row.lastUpdatedAt,
          freshnessOverride: row.freshnessOverride,
          freshnessNote: row.freshnessNote,
          status: row.status,
          followerCount: row._count.follows,
          branch: row.branch,
          representation: row.representation,
          nextElection: row.nextElection,
          lastVerifiedAt: row.lastVerifiedAt,
          addresses: row.addresses.map(mapAddress),
          jurisdiction: row.jurisdiction,
          currentOfficial: row.terms[0]?.official ?? null,
          createdAt: row.createdAt,
        })),
      };
    });
  }

  listAdminOfficials(query: OfficialAdminQuery): Promise<{ rows: Array<AdminOfficialRecord & { createdAt: Date }>; totalCount: number }> {
    return this.run(async () => {
      const where: Prisma.OfficialWhereInput = {};
      if (query.status) where.status = query.status;
      if (query.q) {
        where.OR = [
          { fullName: { contains: query.q, mode: 'insensitive' } },
          { displayName: { contains: query.q, mode: 'insensitive' } },
          { displayId: { contains: query.q, mode: 'insensitive' } },
        ];
      }
      const office: Prisma.OfficeWhereInput = {};
      if (query.officeType) office.officeType = query.officeType;
      if (query.jurisdictionId) office.jurisdictionId = query.jurisdictionId;
      if (query.level) office.jurisdiction = { level: query.level };
      const currentTerm: Prisma.OfficeTermWhereInput = { isCurrent: true };
      if (query.termEndingBefore) currentTerm.termEnd = { lte: query.termEndingBefore };
      if (query.electedYear !== undefined) currentTerm.electedYear = query.electedYear;
      const termFilter =
        query.termEndingBefore !== undefined ||
        query.electedYear !== undefined ||
        query.officeId ||
        query.officeType ||
        query.jurisdictionId ||
        query.level;
      if (query.noCurrentOffice) {
        where.terms = { none: { isCurrent: true } };
      } else if (termFilter) {
        where.terms = {
          some: {
            ...currentTerm,
            ...(query.officeId ? { officeId: query.officeId } : {}),
            ...(Object.keys(office).length > 0 ? { office } : {}),
          },
        };
      }
      if (query.freshness === 'CURRENT' && query.freshnessCutoff) {
        const cutoff = query.freshnessCutoff;
        where.AND = [
          {
            OR: [
              { freshnessOverride: 'FORCE_CURRENT' },
              { freshnessOverride: 'NONE', lastUpdatedAt: { gte: cutoff } },
            ],
          },
        ];
      } else if (query.freshness === 'MAY_BE_OUTDATED' && query.freshnessCutoff) {
        const cutoff = query.freshnessCutoff;
        where.AND = [
          {
            OR: [
              { freshnessOverride: 'FORCE_OUTDATED' },
              { freshnessOverride: 'NONE', lastUpdatedAt: { lt: cutoff } },
            ],
          },
        ];
      }
      const totalCount = await this.db.official.count({ where });
      const cursor = newestClause(query) ?? nameClause('fullName', query);
      if (cursor) {
        const existing = Array.isArray(where.AND) ? where.AND : [];
        where.AND = [...existing, cursor];
      }
      const rows = await this.db.official.findMany({
        where,
        orderBy: query.sort === 'NAME' ? [{ fullName: 'asc' }, { id: 'asc' }] : [{ createdAt: 'desc' }, { id: 'desc' }],
        take: query.first + 1,
        select: {
          id: true,
          slug: true,
          fullName: true,
          displayName: true,
          party: true,
          photoUrl: true,
          firstElectedYear: true,
          website: true,
          sourceId: true,
          sourceRecordUrl: true,
          lastUpdatedAt: true,
          freshnessOverride: true,
          freshnessNote: true,
          status: true,
          createdAt: true,
          displayId: true,
          useOfficeAddress: true,
          ...officialBioSelect,
          source: { select: { freshnessDays: true } },
          terms: adminTermSelect,
        },
      });
      return {
        totalCount,
        rows: rows.map((row) => ({
          ...mapAdminOfficial(row),
          displayId: row.displayId,
          useOfficeAddress: row.useOfficeAddress,
          freshness: freshnessLabel({
            lastUpdatedAt: row.lastUpdatedAt,
            outdatedAfterDays: row.source.freshnessDays,
            now: query.asOf ?? new Date(),
            override: row.freshnessOverride,
          }),
          createdAt: row.createdAt,
        })),
      };
    });
  }

  listAdminServices(query: ServiceAdminQuery): Promise<{ rows: Array<AdminServiceRecord & { createdAt: Date }>; totalCount: number }> {
    return this.run(async () => {
      const where: Prisma.ServiceWhereInput = {};
      if (query.categoryId) where.categoryId = query.categoryId;
      if (query.status) where.status = query.status;
      if (query.linkBroken !== undefined) where.linkBroken = query.linkBroken;
      if (query.needsValidation && query.validatedBefore) where.lastValidatedAt = { lt: query.validatedBefore };
      if (query.q) {
        where.OR = [
          { title: { contains: query.q, mode: 'insensitive' } },
          { displayId: { contains: query.q, mode: 'insensitive' } },
        ];
      }
      const totalCount = await this.db.service.count({ where });
      const cursor = newestClause(query) ?? nameClause('title', query);
      if (cursor) where.AND = [cursor];
      const rows = await this.db.service.findMany({
        where,
        orderBy: query.sort === 'NAME' ? [{ title: 'asc' }, { id: 'asc' }] : [{ createdAt: 'desc' }, { id: 'desc' }],
        take: query.first + 1,
        select: {
          id: true,
          title: true,
          categoryId: true,
          description: true,
          url: true,
          phoneContact: true,
          email: true,
          displayId: true,
          lastValidatedAt: true,
          sourceId: true,
          status: true,
          createdAt: true,
          links: { select: { id: true, jurisdictionId: true, officeId: true } },
        },
      });
      return { totalCount, rows: rows.map((row) => ({ ...mapAdminService(row), createdAt: row.createdAt })) };
    });
  }

  findAdminOffice(id: string): Promise<AdminOfficeRecord | null> {
    return this.run(() => this.loadAdminOffice(id));
  }

  private async loadAdminOffice(id: string): Promise<AdminOfficeRecord | null> {
    const row = await this.db.office.findUnique({
      where: { id },
      select: {
        id: true,
        slug: true,
        jurisdictionId: true,
        name: true,
        officeType: true,
        seatLabel: true,
        selectionMethod: true,
        displayOrder: true,
        whyTemplate: true,
        phone: true,
        email: true,
        website: true,
        contactUrl: true,
        holderUnknown: true,
        sourceId: true,
        sourceRecordUrl: true,
        lastUpdatedAt: true,
        freshnessOverride: true,
        freshnessNote: true,
        status: true,
        addresses: {
          orderBy: { sortOrder: 'asc' },
          select: {
            id: true,
            label: true,
            street: true,
            city: true,
            state: true,
            zip: true,
            phone: true,
            hours: true,
            lat: true,
            lng: true,
          },
        },
        _count: { select: { follows: true } },
        branch: true,
        representation: true,
        nextElection: true,
        lastVerifiedAt: true,
        jurisdiction: { select: { id: true, name: true, level: true, type: true } },
        terms: {
          where: { isCurrent: true },
          take: 1,
          select: { official: { select: { id: true, fullName: true } } },
        },
      },
    });
    if (!row) return null;
    return {
      id: row.id,
      slug: row.slug,
      jurisdictionId: row.jurisdictionId,
      name: row.name,
      officeType: row.officeType,
      seatLabel: row.seatLabel,
      selectionMethod: row.selectionMethod,
      displayOrder: row.displayOrder,
      whyTemplate: row.whyTemplate,
      phone: row.phone,
      email: row.email,
      website: row.website,
      contactUrl: row.contactUrl,
      holderUnknown: row.holderUnknown,
      sourceId: row.sourceId,
      sourceRecordUrl: row.sourceRecordUrl,
      lastUpdatedAt: row.lastUpdatedAt,
      freshnessOverride: row.freshnessOverride,
      freshnessNote: row.freshnessNote,
      status: row.status,
      followerCount: row._count.follows,
      branch: row.branch,
      representation: row.representation,
      nextElection: row.nextElection,
      lastVerifiedAt: row.lastVerifiedAt,
      addresses: row.addresses.map(mapAddress),
      jurisdiction: row.jurisdiction,
      currentOfficial: row.terms[0]?.official ?? null,
    };
  }

  findAdminOfficial(id: string): Promise<AdminOfficialRecord | null> {
    return this.run(() => this.loadAdminOfficial(id));
  }

  findAdminService(id: string): Promise<AdminServiceRecord | null> {
    return this.run(() => this.loadAdminService(id));
  }

  findCategoryById(id: string): Promise<ServiceCategoryRecord | null> {
    return this.run(() =>
      this.db.serviceCategory.findUnique({
        where: { id },
        select: { id: true, name: true, sortOrder: true, active: true },
      }),
    );
  }

  findCategoryByName(name: string): Promise<ServiceCategoryRecord | null> {
    return this.run(() =>
      this.db.serviceCategory.findUnique({
        where: { name },
        select: { id: true, name: true, sortOrder: true, active: true },
      }),
    );
  }

  sourceExists(id: string): Promise<boolean> {
    return this.run(async () => (await this.db.source.findUnique({ where: { id }, select: { id: true } })) !== null);
  }

  countActiveOffices(jurisdictionId: string): Promise<number> {
    return this.run(() => this.db.office.count({ where: { jurisdictionId, status: 'ACTIVE' } }));
  }

  jurisdictionNameTaken(state: string | null, type: JurisdictionRecord['type'], name: string, excludeId?: string): Promise<boolean> {
    return this.run(async () => {
      const row = await this.db.jurisdiction.findFirst({
        where: {
          state,
          type,
          name,
          ...(excludeId ? { NOT: { id: excludeId } } : {}),
        },
        select: { id: true },
      });
      return row !== null;
    });
  }

  officeNameTaken(jurisdictionId: string, name: string, excludeId?: string): Promise<boolean> {
    return this.run(async () => {
      const row = await this.db.office.findFirst({
        where: { jurisdictionId, name, ...(excludeId ? { NOT: { id: excludeId } } : {}) },
        select: { id: true },
      });
      return row !== null;
    });
  }

  currentOfficialId(officeId: string): Promise<string | null> {
    return this.run(async () => {
      const term = await this.db.officeTerm.findFirst({
        where: { officeId, isCurrent: true, official: { status: 'ACTIVE' } },
        select: { officialId: true },
      });
      return term?.officialId ?? null;
    });
  }

  flagParentRetired(jurisdictionId: string, retired: boolean): Promise<void> {
    return this.run(async () => {
      await this.db.jurisdiction.updateMany({ where: { parentId: jurisdictionId }, data: { parentRetired: retired } });
      await this.db.office.updateMany({ where: { jurisdictionId }, data: { parentRetired: retired } });
    });
  }

  markServiceValidated(id: string, at: Date): Promise<void> {
    return this.run(async () => {
      await this.db.service.update({ where: { id }, data: { lastValidatedAt: at } });
    });
  }

  listJurisdictionNodes() {
    return this.run(() =>
      this.db.jurisdiction.findMany({
        orderBy: [{ name: 'asc' }],
        take: 500,
        select: {
          id: true,
          parentId: true,
          name: true,
          displayId: true,
          level: true,
          status: true,
          parentRetired: true,
        },
      }),
    );
  }

  retireActiveOffices(jurisdictionId: string): Promise<string[]> {
    return this.run(async () => {
      const rows = await this.db.office.findMany({
        where: { jurisdictionId, status: 'ACTIVE' },
        select: { id: true },
      });
      if (rows.length === 0) return [];
      await this.db.office.updateMany({
        where: { id: { in: rows.map((row) => row.id) } },
        data: { status: 'RETIRED' },
      });
      return rows.map((row) => row.id);
    });
  }

  slugTaken(kind: 'office' | 'official', slug: string, excludeId?: string): Promise<boolean> {
    return this.run(async () => {
      const row =
        kind === 'office'
          ? await this.db.office.findUnique({ where: { slug }, select: { id: true } })
          : await this.db.official.findUnique({ where: { slug }, select: { id: true } });
      return row !== null && row.id !== excludeId;
    });
  }

  createJurisdiction(input: UpsertJurisdictionInput): Promise<JurisdictionRecord> {
    return this.run(async () => {
      const row = await this.db.jurisdiction.create({
        data: jurisdictionData(input),
        select: { id: true },
      });
      const loaded = await this.loadJurisdiction(row.id);
      if (!loaded) throw new NotFoundError();
      return loaded;
    });
  }

  updateJurisdiction(id: string, input: UpsertJurisdictionInput): Promise<JurisdictionRecord> {
    return this.run(async () => {
      await this.db.jurisdiction.update({ where: { id }, data: jurisdictionData(input) });
      const loaded = await this.loadJurisdiction(id);
      if (!loaded) throw new NotFoundError();
      return loaded;
    });
  }

  setJurisdictionStatus(id: string, status: RecordStatus): Promise<void> {
    return this.run(async () => {
      await this.db.jurisdiction.update({ where: { id }, data: { status } });
    });
  }

  createOffice(input: UpsertOfficeInput & { slug: string }): Promise<AdminOfficeRecord> {
    return this.run(async () => {
      const row = await this.db.office.create({
        data: { ...officeData(input), slug: input.slug },
        select: { id: true },
      });
      await this.writeAddresses(row.id, input.addresses);
      const loaded = await this.loadAdminOffice(row.id);
      if (!loaded) throw new NotFoundError();
      return loaded;
    });
  }

  updateOffice(id: string, input: UpsertOfficeInput & { slug: string }): Promise<AdminOfficeRecord> {
    return this.run(async () => {
      await this.db.office.update({ where: { id }, data: { ...officeData(input), slug: input.slug } });
      await this.writeAddresses(id, input.addresses);
      const loaded = await this.loadAdminOffice(id);
      if (!loaded) throw new NotFoundError();
      return loaded;
    });
  }

  setOfficeStatus(id: string, status: RecordStatus): Promise<void> {
    return this.run(async () => {
      await this.db.office.update({ where: { id }, data: { status } });
    });
  }

  createOfficial(input: UpsertOfficialInput & { slug: string }): Promise<AdminOfficialRecord> {
    return this.run(async () => {
      const row = await this.db.official.create({
        data: { ...officialData(input), slug: input.slug },
        select: { id: true },
      });
      await this.writePositions(row.id, input.positions);
      await this.writeTermStart(row.id, input.termStart);
      const loaded = await this.loadAdminOfficial(row.id);
      if (!loaded) throw new NotFoundError();
      return loaded;
    });
  }

  updateOfficial(id: string, input: UpsertOfficialInput & { slug: string }): Promise<AdminOfficialRecord> {
    return this.run(async () => {
      await this.db.official.update({ where: { id }, data: { ...officialData(input), slug: input.slug } });
      await this.writePositions(id, input.positions);
      await this.writeTermStart(id, input.termStart);
      const loaded = await this.loadAdminOfficial(id);
      if (!loaded) throw new NotFoundError();
      return loaded;
    });
  }

  /** Sets the start date of the official's current term(s). Undefined leaves it untouched. */
  private async writeTermStart(officialId: string, termStart: Date | null | undefined): Promise<void> {
    if (termStart === undefined) return;
    const current = await this.db.officeTerm.findMany({ where: { officialId, isCurrent: true }, select: { id: true } });
    if (current.length === 0) {
      if (termStart === null) return;
      throw new ValidationError('Assign this official to an office before setting a term start.', [
        { path: 'termStart', code: 'custom', message: 'Assign this official to an office before setting a term start.' },
      ]);
    }
    await this.db.officeTerm.updateMany({ where: { officialId, isCurrent: true }, data: { termStart } });
    await this.recomputeElectedYears(officialId);
  }

  /** Replaces the whole career history. Undefined leaves it untouched. */
  private async writePositions(officialId: string, positions: OfficialPositionInput[] | undefined): Promise<void> {
    if (positions === undefined) return;
    await this.db.officialPosition.deleteMany({ where: { officialId } });
    if (positions.length === 0) return;
    await this.db.officialPosition.createMany({
      data: positions.map((position, index) => ({
        officialId,
        title: position.title,
        startYear: position.startYear,
        endYear: position.endYear,
        sortOrder: index,
      })),
    });
  }

  setOfficialStatus(id: string, status: RecordStatus): Promise<void> {
    return this.run(async () => {
      await this.db.official.update({ where: { id }, data: { status } });
    });
  }

  endCurrentTerm(officeId: string, termEnd: Date): Promise<{ id: string } | null> {
    return this.run(async () => {
      const current = await this.db.officeTerm.findFirst({
        where: { officeId, isCurrent: true },
        select: { id: true },
      });
      if (!current) return null;
      await this.db.officeTerm.update({
        where: { id: current.id },
        data: { isCurrent: false, termEnd },
      });
      return current;
    });
  }

  setHolderUnknown(officeId: string, holderUnknown: boolean): Promise<void> {
    return this.run(async () => {
      await this.db.office.update({ where: { id: officeId }, data: { holderUnknown } });
    });
  }

  createTerm(input: CreateTermInput): Promise<OfficeTermRecord> {
    return this.run(async () => {
      const created = await this.db.officeTerm.create({
        data: {
          officeId: input.officeId,
          officialId: input.officialId,
          status: input.status,
          termStart: input.termStart,
          termEnd: input.termEnd,
          isCurrent: input.isCurrent,
        },
        select: { id: true },
      });
      await this.recomputeElectedYears(input.officialId);
      const row = await this.db.officeTerm.findUnique({ where: { id: created.id }, select: termSelect });
      if (!row) throw new NotFoundError();
      return row;
    });
  }

  private async recomputeElectedYears(officialId: string): Promise<void> {
    const terms = await this.db.officeTerm.findMany({
      where: { officialId },
      select: { id: true, officeId: true, termStart: true, termEnd: true, electedYear: true },
    });
    const dated = terms.map((term) => ({
      key: term.id,
      officeKey: term.officeId,
      start: term.termStart ? term.termStart.toISOString().slice(0, 10) : null,
      end: term.termEnd ? term.termEnd.toISOString().slice(0, 10) : null,
    }));
    const years = electedYearByTerm(dated);
    for (const term of terms) {
      const year = years.get(term.id) ?? null;
      if (term.electedYear !== year) {
        await this.db.officeTerm.update({ where: { id: term.id }, data: { electedYear: year } });
      }
    }
    await this.db.official.update({
      where: { id: officialId },
      data: { firstElectedYear: firstElectedYear(dated.map((term) => term.start)) },
    });
  }

  findTerm(id: string): Promise<OfficeTermRecord | null> {
    return this.run(() =>
      this.db.officeTerm.findUnique({
        where: { id },
        select: termSelect,
      }),
    );
  }

  endTerm(id: string, termEnd: Date): Promise<void> {
    return this.run(async () => {
      await this.db.officeTerm.update({
        where: { id },
        data: { isCurrent: false, termEnd },
      });
    });
  }

  officialHasCurrentTerm(officialId: string): Promise<boolean> {
    return this.run(async () => (await this.db.officeTerm.count({ where: { officialId, isCurrent: true } })) > 0);
  }

  createService(input: UpsertServiceInput): Promise<AdminServiceRecord> {
    return this.run(async () => {
      const row = await this.db.service.create({ data: serviceData(input), select: { id: true } });
      await this.writeLinks(row.id, input.jurisdictionIds, input.officeIds);
      const loaded = await this.loadAdminService(row.id);
      if (!loaded) throw new NotFoundError();
      return loaded;
    });
  }

  updateService(id: string, input: UpsertServiceInput): Promise<AdminServiceRecord> {
    return this.run(async () => {
      await this.db.service.update({ where: { id }, data: serviceData(input) });
      await this.writeLinks(id, input.jurisdictionIds, input.officeIds);
      const loaded = await this.loadAdminService(id);
      if (!loaded) throw new NotFoundError();
      return loaded;
    });
  }

  setServiceStatus(id: string, status: 'ACTIVE' | 'INACTIVE'): Promise<void> {
    return this.run(async () => {
      await this.db.service.update({ where: { id }, data: { status } });
    });
  }

  officeTiles(now: Date) {
    const outdatedBefore = new Date(now.getTime() - 90 * 24 * 60 * 60 * 1000);
    const missing = { phone: null, email: null, website: null, contactUrl: null, status: 'ACTIVE' as const };
    return this.run(async () => {
      const [active, vacant, outdated, missingContact] = await Promise.all([
        this.db.office.count({ where: { status: 'ACTIVE' } }),
        this.db.office.count({ where: { status: 'ACTIVE', terms: { none: { isCurrent: true } } } }),
        this.db.office.count({
          where: {
            status: 'ACTIVE',
            OR: [
              { freshnessOverride: 'FORCE_OUTDATED' },
              { freshnessOverride: 'NONE', lastUpdatedAt: { lt: outdatedBefore } },
            ],
          },
        }),
        this.db.office.count({ where: missing }),
      ]);
      return { active, vacant, outdated, missingContact };
    });
  }

  officialTiles(now: Date) {
    const outdatedBefore = new Date(now.getTime() - 90 * 24 * 60 * 60 * 1000);
    const endingBy = new Date(now.getTime() + 90 * 24 * 60 * 60 * 1000);
    return this.run(async () => {
      const [active, termsEndingWithin90d, outdated, missingContact, noCurrentOffice] = await Promise.all([
        this.db.official.count({ where: { status: 'ACTIVE' } }),
        this.db.officeTerm.count({
          where: {
            isCurrent: true,
            termEnd: { gte: now, lte: endingBy, not: null },
            official: { status: 'ACTIVE' },
          },
        }),
        this.db.official.count({
          where: {
            status: 'ACTIVE',
            OR: [
              { freshnessOverride: 'FORCE_OUTDATED' },
              { freshnessOverride: 'NONE', lastUpdatedAt: { lt: outdatedBefore } },
            ],
          },
        }),
        this.db.official.count({ where: { status: 'ACTIVE', website: null } }),
        this.db.official.count({ where: { status: 'ACTIVE', terms: { none: { isCurrent: true } } } }),
      ]);
      return { active, termsEndingWithin90d, outdated, missingContact, noCurrentOffice };
    });
  }

  jurisdictionTiles() {
    return this.run(async () => {
      const rows = await this.db.$queryRaw<
        Array<{ active: number; missing_boundary: number; no_offices: number; outdated: number }>
      >`
        SELECT
          count(*) FILTER (WHERE j.status = 'ACTIVE')::int AS active,
          count(*) FILTER (WHERE j.status = 'ACTIVE' AND j.boundary IS NULL)::int AS missing_boundary,
          count(*) FILTER (
            WHERE j.status = 'ACTIVE' AND NOT EXISTS (
              SELECT 1 FROM offices o WHERE o.jurisdiction_id = j.id AND o.status = 'ACTIVE'
            )
          )::int AS no_offices,
          count(*) FILTER (
            WHERE j.status = 'ACTIVE' AND (
              j.freshness_override = 'FORCE_OUTDATED'
              OR (
                j.freshness_override = 'NONE'
                AND j.last_updated_at < CURRENT_TIMESTAMP - (s.freshness_days * INTERVAL '1 day')
              )
            )
          )::int AS outdated
        FROM jurisdictions j
        JOIN sources s ON s.id = j.source_id
      `;
      const row = rows[0];
      return {
        active: row?.active ?? 0,
        missingBoundary: row?.missing_boundary ?? 0,
        noOffices: row?.no_offices ?? 0,
        outdated: row?.outdated ?? 0,
      };
    });
  }

  serviceTiles(now: Date) {
    const validatedBefore = new Date(now.getTime() - 180 * 24 * 60 * 60 * 1000);
    return this.run(async () => {
      const [total, active, inactive, needsValidation] = await Promise.all([
        this.db.service.count(),
        this.db.service.count({ where: { status: 'ACTIVE' } }),
        this.db.service.count({ where: { status: 'INACTIVE' } }),
        this.db.service.count({ where: { status: 'ACTIVE', lastValidatedAt: { lt: validatedBefore } } }),
      ]);
      return { total, active, inactive, needsValidation };
    });
  }

  createCategory(input: UpsertServiceCategoryInput): Promise<ServiceCategoryRecord> {
    return this.run(() =>
      this.db.serviceCategory.create({
        data: { name: input.name, sortOrder: input.sortOrder, active: input.active },
        select: { id: true, name: true, sortOrder: true, active: true },
      }),
    );
  }

  updateCategory(id: string, input: UpsertServiceCategoryInput): Promise<ServiceCategoryRecord> {
    return this.run(() =>
      this.db.serviceCategory.update({
        where: { id },
        data: { name: input.name, sortOrder: input.sortOrder, active: input.active },
        select: { id: true, name: true, sortOrder: true, active: true },
      }),
    );
  }

  private async jurisdictionCounts(ids: string[]): Promise<Map<string, { children: number; offices: number; officials: number }>> {
    const map = new Map<string, { children: number; offices: number; officials: number }>();
    if (ids.length === 0) return map;
    for (const id of ids) map.set(id, { children: 0, offices: 0, officials: 0 });
    const [children, offices, officials] = await Promise.all([
      this.db.jurisdiction.groupBy({
        by: ['parentId'],
        where: { parentId: { in: ids } },
        _count: { _all: true },
      }),
      this.db.office.groupBy({
        by: ['jurisdictionId'],
        where: { jurisdictionId: { in: ids }, status: 'ACTIVE' },
        _count: { _all: true },
      }),
      this.db.$queryRaw<Array<{ jurisdiction_id: string; n: number }>>`
        SELECT o.jurisdiction_id::text AS jurisdiction_id, COUNT(DISTINCT t.official_id)::int AS n
        FROM office_terms t
        JOIN offices o ON o.id = t.office_id
        WHERE t.is_current
          AND o.status = 'ACTIVE'
          AND o.jurisdiction_id IN (${Prisma.join(ids.map((id) => Prisma.sql`${id}::uuid`))})
        GROUP BY o.jurisdiction_id
      `,
    ]);
    for (const row of children) {
      if (!row.parentId) continue;
      const tally = map.get(row.parentId);
      if (tally) tally.children = row._count._all;
    }
    for (const row of offices) {
      const tally = map.get(row.jurisdictionId);
      if (tally) tally.offices = row._count._all;
    }
    for (const row of officials) {
      const tally = map.get(row.jurisdiction_id);
      if (tally) tally.officials = row.n;
    }
    return map;
  }

  private async boundaryFlags(ids: string[]): Promise<Map<string, boolean>> {
    if (ids.length === 0) return new Map();
    const rows = await this.db.$queryRaw<Array<{ id: string; has_boundary: boolean }>>`
      SELECT id::text AS id, (boundary IS NOT NULL) AS has_boundary
      FROM jurisdictions
      WHERE id::text IN (${Prisma.join(ids)})
    `;
    return new Map(rows.map((row) => [row.id, row.has_boundary]));
  }

  private async loadJurisdiction(id: string): Promise<JurisdictionRecord | null> {
    return this.db.jurisdiction.findUnique({
      where: { id },
      select: {
        id: true,
        name: true,
        level: true,
        type: true,
        subtype: true,
        parentId: true,
        districtCode: true,
        geoid: true,
        state: true,
        boundaryVintage: true,
        website: true,
        sourceId: true,
        sourceRecordUrl: true,
        lastUpdatedAt: true,
        freshnessOverride: true,
        freshnessNote: true,
        status: true,
      },
    });
  }

  private async loadAdminOfficial(id: string): Promise<AdminOfficialRecord | null> {
    const row = await this.db.official.findUnique({
      where: { id },
      select: {
        id: true,
        slug: true,
        fullName: true,
        displayName: true,
        party: true,
        photoUrl: true,
        website: true,
        firstElectedYear: true,
        sourceId: true,
        sourceRecordUrl: true,
        lastUpdatedAt: true,
        freshnessOverride: true,
        freshnessNote: true,
        status: true,
        ...officialBioSelect,
        terms: adminTermSelect,
      },
    });
    return row ? mapAdminOfficial(row) : null;
  }

  private async loadAdminService(id: string): Promise<AdminServiceRecord | null> {
    const row = await this.db.service.findUnique({
      where: { id },
      select: {
        id: true,
        title: true,
        categoryId: true,
        description: true,
        url: true,
        phoneContact: true,
        email: true,
        displayId: true,
        lastValidatedAt: true,
        sourceId: true,
        status: true,
        links: { select: { id: true, jurisdictionId: true, officeId: true } },
      },
    });
    return row ? mapAdminService(row) : null;
  }

  private async writeAddresses(officeId: string, addresses: OfficeAddressInput[]): Promise<void> {
    // The list is replaced as a whole. An address whose street, city, state and zip are unchanged
    // keeps its map point, so saving an office does not send every address back to geocoding.
    const previous = await this.db.officeAddress.findMany({
      where: { officeId, geocodedAt: { not: null } },
      select: { street: true, city: true, state: true, zip: true, lat: true, lng: true, geocodedAt: true },
    });
    const located = new Map(previous.map((row) => [addressKey(row), row]));
    await this.db.officeAddress.deleteMany({ where: { officeId } });
    if (addresses.length === 0) return;
    await this.db.officeAddress.createMany({
      data: addresses.map((address, index) => {
        const kept = located.get(addressKey(address));
        return {
          officeId,
          label: address.label,
          street: address.street,
          city: address.city,
          state: address.state,
          zip: address.zip,
          sortOrder: index,
          phone: address.phone,
          hours: address.hours,
          ...(kept ? { lat: kept.lat, lng: kept.lng, geocodedAt: kept.geocodedAt } : {}),
        };
      }),
    });
  }

  private async writeLinks(serviceId: string, jurisdictionIds: string[], officeIds: string[]): Promise<void> {
    await this.db.serviceLink.deleteMany({ where: { serviceId } });
    const data = [
      ...jurisdictionIds.map((jurisdictionId) => ({ serviceId, jurisdictionId })),
      ...officeIds.map((officeId) => ({ serviceId, officeId })),
    ];
    if (data.length === 0) return;
    await this.db.serviceLink.createMany({ data });
  }
}

const termSelect = {
  id: true,
  officeId: true,
  officialId: true,
  status: true,
  termStart: true,
  termEnd: true,
  electedYear: true,
  isCurrent: true,
} as const;

const adminTermSelect = {
  orderBy: [{ isCurrent: 'desc' as const }, { createdAt: 'desc' as const }],
  select: {
    id: true,
    officeId: true,
    status: true,
    termStart: true,
    termEnd: true,
    electedYear: true,
    isCurrent: true,
    office: {
      select: {
        id: true,
        slug: true,
        name: true,
        status: true,
        seatLabel: true,
        officeType: true,
        email: true,
        phone: true,
        jurisdiction: { select: { id: true, name: true, level: true } },
      },
    },
  },
};

function mapAdminOfficial(row: OfficialBioRow & {
  id: string;
  slug: string;
  fullName: string;
  displayName: string | null;
  party: string | null;
  photoUrl: string | null;
  firstElectedYear: number | null;
  website: string | null;
  sourceId: string;
  sourceRecordUrl: string | null;
  lastUpdatedAt: Date;
  freshnessOverride: AdminOfficialRecord['freshnessOverride'];
  freshnessNote: string | null;
  status: RecordStatus;
  terms: AdminOfficialTerm[];
}): AdminOfficialRecord {
  return {
    id: row.id,
    slug: row.slug,
    fullName: row.fullName,
    displayName: row.displayName,
    party: row.party,
    photoUrl: row.photoUrl,
    firstElectedYear: row.firstElectedYear,
    website: row.website,
    sourceId: row.sourceId,
    sourceRecordUrl: row.sourceRecordUrl,
    lastUpdatedAt: row.lastUpdatedAt,
    freshnessOverride: row.freshnessOverride,
    freshnessNote: row.freshnessNote,
    status: row.status,
    terms: row.terms,
    ...mapBio(row),
  };
}

function mapAdminService(row: {
  id: string;
  title: string;
  categoryId: string;
  description: string;
  url: string | null;
  phoneContact: string | null;
  email: string | null;
  displayId?: string;
  lastValidatedAt: Date;
  sourceId: string;
  status: 'ACTIVE' | 'INACTIVE';
  links: AdminServiceLink[];
}): AdminServiceRecord {
  return {
    id: row.id,
    ...(row.displayId ? { displayId: row.displayId } : {}),
    title: row.title,
    categoryId: row.categoryId,
    description: row.description,
    url: row.url,
    phoneContact: row.phoneContact,
    email: row.email,
    lastValidatedAt: row.lastValidatedAt,
    sourceId: row.sourceId,
    status: row.status,
    links: row.links,
    jurisdictionIds: row.links.flatMap((link) => (link.jurisdictionId ? [link.jurisdictionId] : [])),
    officeIds: row.links.flatMap((link) => (link.officeId ? [link.officeId] : [])),
  };
}

function jurisdictionData(input: UpsertJurisdictionInput) {
  return {
    name: input.name,
    aliases: input.aliases,
    description: input.description,
    isPilot: input.isPilot,
    level: input.level,
    type: input.type,
    subtype: input.subtype,
    districtCode: input.districtCode,
    geoid: input.geoid,
    state: input.state,
    website: input.website,
    sourceId: input.sourceId,
    sourceRecordUrl: input.sourceRecordUrl,
    lastUpdatedAt: input.lastUpdatedAt,
    freshnessOverride: input.freshnessOverride,
    freshnessNote: input.freshnessNote,
  };
}

function officeData(input: UpsertOfficeInput) {
  return {
    jurisdictionId: input.jurisdictionId,
    name: input.name,
    seatLabel: input.seatLabel,
    selectionMethod: input.selectionMethod,
    officeType: input.officeType,
    displayOrder: input.displayOrder,
    whyTemplate: input.whyTemplate,
    phone: input.phone,
    email: input.email,
    website: input.website,
    contactUrl: input.contactUrl,
    holderUnknown: input.holderUnknown,
    sourceId: input.sourceId,
    sourceRecordUrl: input.sourceRecordUrl,
    lastUpdatedAt: input.lastUpdatedAt,
    freshnessOverride: input.freshnessOverride,
    freshnessNote: input.freshnessNote,
    // Omitted classification fields keep their stored value.
    ...(input.branch !== undefined ? { branch: input.branch } : {}),
    ...(input.representation !== undefined ? { representation: input.representation } : {}),
    ...(input.nextElection !== undefined ? { nextElection: input.nextElection } : {}),
    ...(input.lastVerifiedAt !== undefined ? { lastVerifiedAt: input.lastVerifiedAt } : {}),
  };
}

/** Only the profile fields the caller sent; omitted ones keep their stored value. */
function officialProfileData(input: UpsertOfficialInput): {
  bio?: string | null;
  education?: string[];
  birthState?: string | null;
  phone?: string | null;
  email?: string | null;
} {
  const data: ReturnType<typeof officialProfileData> = {};
  if (input.bio !== undefined) data.bio = input.bio;
  if (input.education !== undefined) data.education = input.education;
  if (input.birthState !== undefined) data.birthState = input.birthState;
  if (input.phone !== undefined) data.phone = input.phone;
  if (input.email !== undefined) data.email = input.email;
  return data;
}

function officialData(input: UpsertOfficialInput) {
  return {
    fullName: input.fullName,
    displayName: input.displayName,
    party: input.party,
    photoUrl: input.photoUrl,
    website: input.website,
    useOfficeAddress: input.useOfficeAddress,
    ...officialProfileData(input),
    sourceId: input.sourceId,
    sourceRecordUrl: input.sourceRecordUrl,
    lastUpdatedAt: input.lastUpdatedAt,
    freshnessOverride: input.freshnessOverride,
    freshnessNote: input.freshnessNote,
  };
}

function serviceData(input: UpsertServiceInput) {
  return {
    title: input.title,
    categoryId: input.categoryId,
    description: input.description,
    url: input.url,
    phoneContact: input.phoneContact,
    email: input.email,
    lastValidatedAt: input.lastValidatedAt,
    sourceId: input.sourceId,
  };
}
