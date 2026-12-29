import type { FieldRef } from '@pothos/core';
import type { MunicipalityOption } from './municipality-names.js';
import { builder, rememberScope } from '../../graphql/builder.js';
import type { Connection } from '../../lib/pagination.js';
import { GovLevelEnum, PageInfoType, withoutNulls } from '../follows/relay.graphql.js';
import {
  COVERAGE_VALUES,
  FRESHNESS_OVERRIDES,
  FRESHNESS_VALUES,
  JURISDICTION_TYPES,
  SELECTION_METHODS,
  TERM_STATUSES,
  type JurisdictionRef,
  type LegalVersionDto,
  type OfficeAddressDto,
  type OfficeProfile,
  type OfficialBioDto,
  type OfficialPositionDto,
  type OfficialProfile,
  type PlanDto,
  type ServiceCategoryDto,
  type ServiceDto,
  type SourceRef,
  type CongressLeader,
  type GovernmentCounts,
  type UsaAtAGlance,
  type DistrictBoundary,
  MAP_LAYERS,
  BOUNDARY_DETAILS,
} from './civic.dto.js';
import { CivicService } from './civic.service.js';
import {
  CONSTITUENCY_TYPES,
  OFFICE_BRANCHES,
  OFFICE_REPRESENTATIONS,
  OFFICE_SEAT_STATUSES,
  PARTY_AFFILIATIONS,
  partyAffiliation,
} from './office-classification.js';

const publicScope = { public: true };

export { GovLevelEnum };
export const FreshnessEnum = builder.enumType('Freshness', { values: FRESHNESS_VALUES });
export const FreshnessOverrideEnum = builder.enumType('FreshnessOverride', { values: FRESHNESS_OVERRIDES });
export const JurisdictionTypeEnum = builder.enumType('JurisdictionType', { values: JURISDICTION_TYPES });
export const SelectionMethodEnum = builder.enumType('SelectionMethod', { values: SELECTION_METHODS });
export const TermStatusEnum = builder.enumType('TermStatus', { values: TERM_STATUSES });
export const CoverageEnum = builder.enumType('Coverage', { values: COVERAGE_VALUES });
export const OfficeBranchEnum = builder.enumType('OfficeBranch', {
  description: 'Branch of government. OTHER covers school boards and special-district boards.',
  values: OFFICE_BRANCHES,
});
export const OfficeRepresentationEnum = builder.enumType('OfficeRepresentation', {
  description:
    "DIRECT: represents or serves the resident's own district or area (U.S. Representative, state legislators, county, city, school and special districts). STATEWIDE: answers to the whole state (Governor, U.S. Senators, statewide officers). NATIONAL_LEADERSHIP: President, Vice President and Cabinet. JUDICIAL: courts at any level.",
  values: OFFICE_REPRESENTATIONS,
});
export const ConstituencyTypeEnum = builder.enumType('ConstituencyType', {
  description:
    'Who chooses the holder. NATIONWIDE, STATEWIDE: the whole country or state votes. AT_LARGE: the whole county, city, school system or district votes. DISTRICT: one district of it votes. APPOINTED: appointed or chosen by another body (the Maryland Treasurer is elected by the General Assembly; judges are appointed, then retained by voters).',
  values: CONSTITUENCY_TYPES,
});
export const PartyAffiliationEnum = builder.enumType('PartyAffiliation', {
  description:
    'The holder\'s party as one value. INDEPENDENT: ran as an independent. NONPARTISAN: the seat is filled without party labels. NO_PARTY_AFFILIATION: registered without a party (unaffiliated, unenrolled). UNKNOWN: no party on record. Fusion tickets count as the major party named first.',
  values: PARTY_AFFILIATIONS,
});
export const HolderTenureEnum = builder.enumType('HolderTenure', {
  description:
    'CURRENT: holds the seat. OUTGOING: holds it until a successor\'s term begins. ELECT: won or was named, term not begun. ACTING: serves temporarily.',
  values: ['CURRENT', 'OUTGOING', 'ELECT', 'ACTING'] as const,
});
export const OfficeSeatStatusEnum = builder.enumType('OfficeSeatStatus', {
  description:
    'ACTIVE: held (or held by someone CivicLink does not know yet, see holderUnknown). VACANT: nobody holds it. ACTING: an acting holder. ELECT: the holder on record has not started the term yet.',
  values: OFFICE_SEAT_STATUSES,
});

export const SourceRefType = builder.objectRef<SourceRef>('CivicSource').implement({
  fields: (t) => ({
    name: t.exposeString('name'),
    url: t.field({ type: 'URL', resolve: (source) => source.url }),
  }),
});

export const JurisdictionRefType = builder.objectRef<JurisdictionRef>('JurisdictionRef').implement({
  fields: (t) => ({
    id: t.exposeID('id'),
    name: t.exposeString('name'),
    level: t.field({ type: GovLevelEnum, resolve: (jurisdiction) => jurisdiction.level }),
    type: t.field({ type: JurisdictionTypeEnum, resolve: (jurisdiction) => jurisdiction.type }),
    districtCode: t.exposeString('districtCode', { nullable: true }),
    state: t.exposeString('state', { nullable: true }),
    website: t.field({
      type: 'URL',
      nullable: true,
      description: 'Official website of the jurisdiction (absolute https URL).',
      resolve: (jurisdiction) => jurisdiction.website,
    }),
  }),
});

export const OfficialPositionType = builder.objectRef<OfficialPositionDto>('OfficialPosition').implement({
  description: 'One entry in an official\'s career history.',
  fields: (t) => ({
    id: t.exposeID('id'),
    title: t.exposeString('title'),
    startYear: t.int({ nullable: true, resolve: (position) => position.startYear }),
    endYear: t.int({
      nullable: true,
      description: 'Null means the position is current.',
      resolve: (position) => position.endYear,
    }),
  }),
});

type BuilderTypes = typeof builder extends PothosSchemaTypes.SchemaBuilder<infer Types> ? Types : never;
type BioFieldBuilder<T extends OfficialBioDto> = PothosSchemaTypes.ObjectFieldBuilder<BuilderTypes, T>;

/** Profile fields shared by OfficeHolder, Official and AdminOfficial. Unknown values are null. */
export function officialBioFields<T extends OfficialBioDto>(
  t: BioFieldBuilder<T>,
): Record<keyof OfficialBioDto, FieldRef<BuilderTypes, unknown, 'Object'>> {
  return {
    bio: t.string({
      nullable: true,
      description: 'Plain-text biography. Paragraphs are separated by a blank line.',
      resolve: (row) => row.bio,
    }),
    education: t.stringList({
      nullable: true,
      description: 'Schools and degrees, in display order.',
      resolve: (row) => row.education,
    }),
    birthState: t.string({ nullable: true, description: 'Full state name.', resolve: (row) => row.birthState }),
    positions: t.field({
      type: [OfficialPositionType],
      nullable: true,
      description: 'Career history, newest first: current positions, then by start year descending.',
      resolve: (row) => row.positions,
    }),
    phone: t.string({
      nullable: true,
      description: "The official's own phone, when it differs from the office phone.",
      resolve: (row) => row.phone,
    }),
    email: t.string({
      nullable: true,
      description: "The official's own email, when it differs from the office email.",
      resolve: (row) => row.email,
    }),
  };
}

const AddressType = builder.objectRef<OfficeAddressDto>('OfficeAddress').implement({
  fields: (t) => ({
    id: t.exposeID('id'),
    label: t.exposeString('label'),
    street: t.exposeString('street'),
    city: t.exposeString('city'),
    state: t.exposeString('state'),
    zip: t.exposeString('zip'),
    phone: t.exposeString('phone', { nullable: true }),
    hours: t.exposeString('hours', { nullable: true }),
    lat: t.exposeFloat('lat', {
      nullable: true,
      description: 'Latitude of the address for a map pin. Null until geocoded, or when the address could not be placed.',
    }),
    lng: t.exposeFloat('lng', {
      nullable: true,
      description: 'Longitude of the address for a map pin. Null whenever lat is null.',
    }),
  }),
});

const HolderType = builder.objectRef<NonNullable<OfficeProfile['currentHolder']>>('OfficeHolder').implement({
  fields: (t) => ({
    id: t.exposeID('id'),
    slug: t.exposeString('slug'),
    fullName: t.exposeString('fullName'),
    displayName: t.exposeString('displayName', { nullable: true }),
    party: t.exposeString('party', { nullable: true }),
    photoUrl: t.field({ type: 'URL', nullable: true, resolve: (holder) => holder.photoUrl }),
    termStart: t.field({
      type: 'DateTime',
      nullable: true,
      description: 'Start date of the current term.',
      resolve: (holder) => holder.termStart,
    }),
    termEnd: t.field({ type: 'DateTime', nullable: true, resolve: (holder) => holder.termEnd }),
    ...officialBioFields(t),
    electedYear: t.int({ nullable: true, resolve: (holder) => holder.electedYear }),
    partyAffiliation: t.field({
      type: PartyAffiliationEnum,
      description: 'Party as one value; party keeps the source\'s wording.',
      resolve: (holder) => holder.partyAffiliation ?? 'UNKNOWN',
    }),
    tenure: t.field({
      type: HolderTenureEnum,
      description: 'Where this person stands in the seat\'s transition.',
      resolve: (holder) => holder.tenure ?? 'CURRENT',
    }),
  }),
});

export const OfficeRef = builder.objectRef<OfficeProfile>('Office').implement({
  fields: (t) => ({
    id: t.exposeID('id'),
    slug: t.exposeString('slug'),
    name: t.exposeString('name', {
      description: 'Unique office name. May carry a seat number CivicLink added ("(Seat 2)"); show title instead.',
    }),
    title: t.exposeString('title', {
      description:
        'Official title for display, without seat numbers CivicLink adds to keep names unique: "Councilmember, At-Large", "State Delegate". Real designations such as "District 3" stay.',
    }),
    seatLabel: t.exposeString('seatLabel', { nullable: true }),
    selectionMethod: t.field({ type: SelectionMethodEnum, resolve: (office) => office.selectionMethod }),
    displayOrder: t.exposeInt('displayOrder'),
    phone: t.exposeString('phone', { nullable: true }),
    email: t.exposeString('email', { nullable: true }),
    website: t.field({ type: 'URL', nullable: true, resolve: (office) => office.website }),
    contactUrl: t.field({ type: 'URL', nullable: true, resolve: (office) => office.contactUrl }),
    holderUnknown: t.exposeBoolean('holderUnknown'),
    vacant: t.exposeBoolean('vacant'),
    currentHolder: t.field({ type: HolderType, nullable: true, resolve: (office) => office.currentHolder }),
    termStatus: t.field({ type: TermStatusEnum, nullable: true, resolve: (office) => office.termStatus }),
    addresses: t.field({ type: [AddressType], resolve: (office) => office.addresses }),
    jurisdiction: t.field({ type: JurisdictionRefType, resolve: (office) => office.jurisdiction }),
    source: t.field({ type: SourceRefType, resolve: (office) => office.source }),
    lastUpdatedAt: t.field({ type: 'DateTime', resolve: (office) => office.lastUpdatedAt }),
    freshness: t.field({ type: FreshnessEnum, resolve: (office) => office.freshness }),
    whyItApplies: t.exposeString('whyItApplies', { nullable: true }),
    isFollowed: t.exposeBoolean('isFollowed', { nullable: true }),
    branch: t.field({
      type: OfficeBranchEnum,
      description: 'Set by CivicLink staff, or derived from the office and its jurisdiction when they have not set it. Never null.',
      resolve: (office) => office.branch,
    }),
    representation: t.field({
      type: OfficeRepresentationEnum,
      description: 'Use DIRECT to pick "your representatives". Never null.',
      resolve: (office) => office.representation,
    }),
    status: t.field({
      type: OfficeSeatStatusEnum,
      description: 'Seat status. Replaces reading vacant, holderUnknown and termStatus together.',
      resolve: (office) => office.seatStatus,
    }),
    termStart: t.field({
      type: 'DateTime',
      nullable: true,
      description: "Start of the current holder's term. Null when vacant, unknown or not on record.",
      resolve: (office) => office.termStart,
    }),
    termEnd: t.field({
      type: 'DateTime',
      nullable: true,
      description: "End of the current holder's term. Null when vacant, unknown, open-ended or not on record.",
      resolve: (office) => office.termEnd,
    }),
    nextElection: t.field({
      type: 'DateTime',
      nullable: true,
      description: 'Day of the next general election for this seat (midnight UTC), when on record.',
      resolve: (office) => office.nextElection,
    }),
    sourceUrl: t.field({
      type: 'URL',
      description: "The record's page at its source, or the source's home page.",
      resolve: (office) => office.sourceUrl,
    }),
    lastVerifiedAt: t.field({
      type: 'DateTime',
      description: 'When the record was last confirmed against its source.',
      resolve: (office) => office.lastVerifiedAt,
    }),
    institutionId: t.id({
      nullable: true,
      description: 'The GovernmentInstitution this seat belongs to (a council, a court, an executive office).',
      resolve: (office) => office.institutionId ?? null,
    }),
    constituencyType: t.field({
      type: ConstituencyTypeEnum,
      resolve: (office) => office.constituencyType ?? 'AT_LARGE',
    }),
    districtLabel: t.string({
      nullable: true,
      description: 'For a seat that represents one district: "House of Delegates — District 17", "County Council — District 3".',
      resolve: (office) => office.districtLabel ?? null,
    }),
    officialElect: t.field({
      type: HolderType,
      nullable: true,
      description:
        'Someone who won or was named to the seat and whose term has not begun. currentHolder keeps the incumbent (tenure OUTGOING) until then.',
      resolve: (office) => office.officialElect ?? null,
    }),
  }),
});

const OfficialRef = builder.objectRef<OfficialProfile>('Official').implement({
  fields: (t) => ({
    id: t.exposeID('id'),
    slug: t.exposeString('slug'),
    fullName: t.exposeString('fullName'),
    displayName: t.exposeString('displayName', { nullable: true }),
    party: t.exposeString('party', { nullable: true }),
    partyAffiliation: t.field({
      type: PartyAffiliationEnum,
      description: 'Party as one value. NONPARTISAN appears on an office holder, where the seat is known; here a missing party is UNKNOWN.',
      resolve: (official) => partyAffiliation(official.party, null),
    }),
    photoUrl: t.field({ type: 'URL', nullable: true, resolve: (official) => official.photoUrl }),
    website: t.field({ type: 'URL', nullable: true, resolve: (official) => official.website }),
    source: t.field({ type: SourceRefType, resolve: (official) => official.source }),
    lastUpdatedAt: t.field({ type: 'DateTime', resolve: (official) => official.lastUpdatedAt }),
    freshness: t.field({ type: FreshnessEnum, resolve: (official) => official.freshness }),
    redirectOfficeSlug: t.exposeString('redirectOfficeSlug', { nullable: true }),
    whyItApplies: t.exposeString('whyItApplies', { nullable: true }),
    termStart: t.field({
      type: 'DateTime',
      nullable: true,
      description: 'Start date of the current term.',
      resolve: (official) => official.termStart,
    }),
    termEnd: t.field({ type: 'DateTime', nullable: true, resolve: (official) => official.termEnd }),
    ...officialBioFields(t),
    electedYear: t.int({ nullable: true, resolve: (official) => official.electedYear }),
  }),
});

export const ServiceCategoryRef = builder.objectRef<ServiceCategoryDto>('ServiceCategory').implement({
  fields: (t) => ({
    id: t.exposeID('id'),
    name: t.exposeString('name'),
    sortOrder: t.exposeInt('sortOrder'),
  }),
});

export const ServiceRef = builder.objectRef<ServiceDto>('Service').implement({
  fields: (t) => ({
    id: t.exposeID('id'),
    title: t.exposeString('title'),
    description: t.exposeString('description'),
    url: t.field({ type: 'URL', nullable: true, resolve: (service) => service.url }),
    phoneContact: t.exposeString('phoneContact', { nullable: true }),
    category: t.field({ type: ServiceCategoryRef, resolve: (service) => service.category }),
  }),
});

const ServiceEdgeRef = builder.objectRef<Connection<ServiceDto>['edges'][number]>('ServiceEdge').implement({
  fields: (t) => ({
    cursor: t.exposeString('cursor'),
    node: t.field({ type: ServiceRef, resolve: (edge) => edge.node }),
  }),
});

const ServiceConnectionRef = builder.objectRef<Connection<ServiceDto>>('ServiceConnection').implement({
  fields: (t) => ({
    edges: t.field({ type: [ServiceEdgeRef], resolve: (connection) => connection.edges }),
    pageInfo: t.expose('pageInfo', { type: PageInfoType }),
  }),
});

const PlanRef = builder.objectRef<PlanDto>('Plan').implement({
  fields: (t) => ({
    id: t.exposeID('id'),
    name: t.exposeString('name'),
    amountCents: t.exposeInt('amountCents'),
    currency: t.exposeString('currency'),
    interval: t.exposeString('interval'),
    features: t.exposeStringList('features'),
  }),
});

const LegalVersionRef = builder.objectRef<LegalVersionDto>('LegalVersion').implement({
  fields: (t) => ({
    kind: t.exposeString('kind'),
    version: t.exposeString('version'),
    effectiveAt: t.field({ type: 'DateTime', resolve: (doc) => doc.effectiveAt }),
  }),
});

function civic(ctx: { services: unknown }): CivicService {
  return (ctx.services as { civic: CivicService }).civic;
}

builder.queryField('governors', (t) =>
  t.field({
    type: [OfficeRef],
    authScopes: publicScope,
    description:
      "The Governor office of every state, one per state, sorted by state code. Use jurisdiction.state to key a map. currentHolder is null when the seat is vacant or unknown; states with no record are omitted.",
    resolve: (_root, _args, ctx) => civic(ctx).listGovernors(ctx),
  }),
);
rememberScope('Query', 'governors', publicScope);

builder.queryField('stateDelegation', (t) =>
  t.field({
    type: [OfficeRef],
    nullable: { list: false, items: false },
    authScopes: publicScope,
    description:
      "A state's congressional delegation: its two U.S. Senator offices, then one U.S. Representative office per congressional district, sorted by district number (at-large seats are district 0). currentHolder is null when the seat is vacant or unknown. Returns an empty list for an unknown state.",
    args: {
      state: t.arg.string({ required: true, description: 'Two-letter state code or state name, e.g. "TX" or "Texas".' }),
    },
    resolve: (_root, args, ctx) => civic(ctx).stateDelegation(ctx, { state: args.state }),
  }),
);
rememberScope('Query', 'stateDelegation', publicScope);

const MunicipalityOptionRef = builder.objectRef<MunicipalityOption>('MunicipalityOption').implement({
  description: 'An incorporated city or town, for a city picker.',
  fields: (t) => ({
    placeId: t.exposeID('placeId', { description: 'The jurisdiction id; districtBoundary(placeId) draws its outline.' }),
    name: t.exposeString('name', {
      description: 'Name as residents know it, without the Census legal type ("Somerset", not "Somerset town").',
    }),
    boundaryAvailable: t.exposeBoolean('boundaryAvailable', {
      description: 'True when districtBoundary returns an outline for this place; false when none is loaded yet.',
    }),
  }),
});

builder.queryField('municipalities', (t) =>
  t.field({
    type: [MunicipalityOptionRef],
    nullable: { list: false, items: false },
    authScopes: publicScope,
    description:
      'Every incorporated city and town in a state, with or without offices, sorted by name, for the District Map city picker. Returns an empty list for an unknown state.',
    args: {
      state: t.arg.string({ required: true, description: 'Two-letter state code, e.g. "MD" (a state name also works).' }),
    },
    resolve: (_root, args, ctx) => civic(ctx).municipalities(ctx, { state: args.state }),
  }),
);
rememberScope('Query', 'municipalities', publicScope);

const CongressChamberEnum = builder.enumType('CongressChamber', { values: ['HOUSE', 'SENATE'] as const });

const GovernmentCountsRef = builder.objectRef<GovernmentCounts>('GovernmentCounts').implement({
  description:
    'CivicLink coverage: counts of active records CivicLink holds. They grow as coverage grows; they are not official totals. Show official totals next to them, not in place of them.',
  fields: (t) => ({
    states: t.exposeInt('states', { description: 'States on record, not counting DC or the territories. Official total: 50.' }),
    territories: t.exposeInt('territories', {
      description: 'Inhabited U.S. territories on record (PR, GU, VI, AS, MP). Official total: 5.',
    }),
    federalDistrict: t.exposeInt('federalDistrict', {
      description: 'The District of Columbia on record: 0 or 1. Official total: 1.',
    }),
    tribalNations: t.exposeInt('tribalNations', {
      description: 'Federally recognized tribal nations on record. Official total: 574. CivicLink does not load them yet, so this is 0.',
    }),
    governors: t.exposeInt('governors', { description: 'Governor offices of the 50 states on record (territorial governors excluded).' }),
    senateSeats: t.exposeInt('senateSeats'),
    houseSeats: t.exposeInt('houseSeats', {
      description:
        'Voting House seats on record: one per congressional district of the 50 states, vacant seats included. DC and territorial delegates are not counted.',
    }),
    stateSenateDistricts: t.exposeInt('stateSenateDistricts'),
    stateHouseDistricts: t.exposeInt('stateHouseDistricts'),
    counties: t.exposeInt('counties'),
    municipalities: t.exposeInt('municipalities'),
    schoolDistricts: t.exposeInt('schoolDistricts'),
    offices: t.exposeInt('offices', { description: 'Every active office, elected or appointed.' }),
    electedOffices: t.exposeInt('electedOffices'),
    officials: t.exposeInt('officials'),
  }),
});

const CongressLeaderRef = builder.objectRef<CongressLeader>('CongressLeader').implement({
  fields: (t) => ({
    role: t.exposeString('role', { description: 'Leadership title, e.g. "Speaker of the House".' }),
    chamber: t.field({ type: CongressChamberEnum, resolve: (leader) => leader.chamber }),
    office: t.field({
      type: OfficeRef,
      description: "The leader's own seat; currentHolder is the leader.",
      resolve: (leader) => leader.office,
    }),
  }),
});

const UsaAtAGlanceRef = builder.objectRef<UsaAtAGlance>('UsaAtAGlance').implement({
  fields: (t) => ({
    executive: t.field({
      type: [OfficeRef],
      description: 'Elected national offices: President, then Vice President.',
      resolve: (glance) => glance.executive,
    }),
    congressLeaders: t.field({
      type: [CongressLeaderRef],
      description:
        'Congressional leaders in a fixed order (Speaker, floor leaders, President pro tempore, whips). Titles nobody holds on record are left out. Leaders are chosen by members, not by voters.',
      resolve: (glance) => glance.congressLeaders,
    }),
    counts: t.field({ type: GovernmentCountsRef, resolve: (glance) => glance.counts }),
    generatedAt: t.field({ type: 'DateTime', resolve: (glance) => glance.generatedAt }),
  }),
});

builder.queryField('usaAtAGlance', (t) =>
  t.field({
    type: UsaAtAGlanceRef,
    authScopes: publicScope,
    description: 'National overview for the "USA at a Glance" page: federal executive, congressional leadership and coverage counts.',
    resolve: (_root, _args, ctx) => civic(ctx).usaAtAGlance(ctx),
  }),
);
rememberScope('Query', 'usaAtAGlance', publicScope);

builder.queryField('office', (t) =>
  t.field({
    type: OfficeRef,
    authScopes: publicScope,
    args: {
      slug: t.arg.string({ required: true }),
      lookupToken: t.arg.string({ required: false }),
    },
    resolve: (_root, args, ctx) => civic(ctx).getOffice(ctx, withoutNulls(args)),
  }),
);
rememberScope('Query', 'office', publicScope);

builder.queryField('official', (t) =>
  t.field({
    type: OfficialRef,
    authScopes: publicScope,
    args: {
      slug: t.arg.string({ required: true }),
      lookupToken: t.arg.string({ required: false }),
    },
    resolve: (_root, args, ctx) => civic(ctx).getOfficial(ctx, withoutNulls(args)),
  }),
);
rememberScope('Query', 'official', publicScope);

builder.queryField('services', (t) =>
  t.field({
    type: ServiceConnectionRef,
    authScopes: publicScope,
    args: {
      lookupToken: t.arg.string({ required: false }),
      jurisdictionId: t.arg.id({ required: false }),
      officeId: t.arg.id({ required: false }),
      categoryId: t.arg.id({ required: false }),
      first: t.arg.int({ required: false }),
      after: t.arg.string({ required: false }),
    },
    resolve: (_root, args, ctx) => civic(ctx).listServices(ctx, withoutNulls(args)),
  }),
);
rememberScope('Query', 'services', publicScope);

builder.queryField('serviceCategories', (t) =>
  t.field({
    type: [ServiceCategoryRef],
    authScopes: publicScope,
    resolve: (_root, _args, ctx) => civic(ctx).listServiceCategories(ctx),
  }),
);
rememberScope('Query', 'serviceCategories', publicScope);

builder.queryField('plans', (t) =>
  t.field({
    type: [PlanRef],
    authScopes: publicScope,
    resolve: (_root, _args, ctx) => civic(ctx).listPlans(ctx),
  }),
);
rememberScope('Query', 'plans', publicScope);

builder.queryField('legalVersions', (t) =>
  t.field({
    type: [LegalVersionRef],
    authScopes: publicScope,
    resolve: (_root, _args, ctx) => civic(ctx).listLegalVersions(ctx),
  }),
);
rememberScope('Query', 'legalVersions', publicScope);

export const MapLayerEnum = builder.enumType('MapLayer', {
  description: '"My Districts" layer toggles. STATE_LEGISLATIVE covers both state senate and state house districts.',
  values: MAP_LAYERS,
});

export const BoundaryDetailEnum = builder.enumType('BoundaryDetail', {
  description:
    'Shape detail for districtBoundary. LOW: simplified to about 1/400 of the place\'s width, 4 decimals. MEDIUM: about 1/2000, 5 decimals. HIGH: about 1/10000, 6 decimals.',
  values: BOUNDARY_DETAILS,
});

export const DistrictBoundaryRef = builder.objectRef<DistrictBoundary>('DistrictBoundary').implement({
  fields: (t) => ({
    placeId: t.exposeID('placeId', { description: 'The CivicCardPlace id the boundary belongs to.' }),
    type: t.field({ type: JurisdictionTypeEnum, resolve: (boundary) => boundary.type }),
    layer: t.field({
      type: MapLayerEnum,
      nullable: true,
      description: 'The map layer that shows this place. Null for ZIP areas and other places with no layer.',
      resolve: (boundary) => boundary.layer,
    }),
    geojson: t.field({
      type: 'Json',
      description:
        'GeoJSON MultiPolygon in WGS 84 (lng, lat), simplified for display (tolerance about 1/2000 of the place\'s width) and rounded to 5 decimals. Not for point-in-polygon checks.',
      resolve: (boundary) => boundary.geojson,
    }),
    bbox: t.floatList({
      description: '[minLng, minLat, maxLng, maxLat] of the full boundary, for fitting the map.',
      resolve: (boundary) => boundary.bbox,
    }),
    source: t.field({ type: SourceRefType, resolve: (boundary) => boundary.source }),
    vintage: t.exposeString('vintage', { nullable: true, description: 'Source edition, e.g. "TIGER2025".' }),
    effectiveDate: t.field({
      type: 'DateTime',
      nullable: true,
      description: 'First day this boundary applied (midnight UTC). TIGER/Line vintages apply from January 1.',
      resolve: (boundary) => boundary.effectiveDate,
    }),
  }),
});

builder.queryField('districtBoundary', (t) =>
  t.field({
    type: DistrictBoundaryRef,
    nullable: true,
    authScopes: publicScope,
    description:
      'Boundary of a Civic Card place for the "My Districts" map, from Census TIGER/Line in PostGIS. Null when CivicLink holds no boundary for the place. asOf (default today) picks the boundary in force on that day.',
    args: {
      placeId: t.arg.id({ required: true }),
      asOf: t.arg({ type: 'DateTime', required: false }),
      detail: t.arg({
        type: BoundaryDetailEnum,
        required: false,
        description: 'LOW for overview maps, MEDIUM (default, the shape this query always returned) for a district view, HIGH for close zoom.',
      }),
    },
    resolve: (_root, args, ctx) =>
      civic(ctx).districtBoundary(ctx, { placeId: args.placeId, asOf: args.asOf ?? null, detail: args.detail ?? null }),
  }),
);

builder.queryField('districtBoundaries', (t) =>
  t.field({
    type: [DistrictBoundaryRef],
    nullable: { list: false, items: true },
    authScopes: publicScope,
    description:
      'Several boundaries in one request (at most 20), in the order of placeIds. An item is null when CivicLink holds no boundary for that place.',
    args: {
      placeIds: t.arg.idList({ required: true }),
      asOf: t.arg({ type: 'DateTime', required: false }),
      detail: t.arg({ type: BoundaryDetailEnum, required: false }),
    },
    resolve: (_root, args, ctx) =>
      civic(ctx).districtBoundaries(ctx, {
        placeIds: args.placeIds.map(String),
        asOf: args.asOf ?? null,
        detail: args.detail ?? null,
      }),
  }),
);
rememberScope('Query', 'districtBoundaries', publicScope);
rememberScope('Query', 'districtBoundary', publicScope);
