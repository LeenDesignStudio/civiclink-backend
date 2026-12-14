import type { FieldRef } from '@pothos/core';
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
} from './civic.dto.js';
import { CivicService } from './civic.service.js';

const publicScope = { public: true };

export { GovLevelEnum };
export const FreshnessEnum = builder.enumType('Freshness', { values: FRESHNESS_VALUES });
export const FreshnessOverrideEnum = builder.enumType('FreshnessOverride', { values: FRESHNESS_OVERRIDES });
export const JurisdictionTypeEnum = builder.enumType('JurisdictionType', { values: JURISDICTION_TYPES });
export const SelectionMethodEnum = builder.enumType('SelectionMethod', { values: SELECTION_METHODS });
export const TermStatusEnum = builder.enumType('TermStatus', { values: TERM_STATUSES });
export const CoverageEnum = builder.enumType('Coverage', { values: COVERAGE_VALUES });

const SourceRefType = builder.objectRef<SourceRef>('CivicSource').implement({
  fields: (t) => ({
    name: t.exposeString('name'),
    url: t.field({ type: 'URL', resolve: (source) => source.url }),
  }),
});

const JurisdictionRefType = builder.objectRef<JurisdictionRef>('JurisdictionRef').implement({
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
  }),
});

export const OfficeRef = builder.objectRef<OfficeProfile>('Office').implement({
  fields: (t) => ({
    id: t.exposeID('id'),
    slug: t.exposeString('slug'),
    name: t.exposeString('name'),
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
  }),
});

const OfficialRef = builder.objectRef<OfficialProfile>('Official').implement({
  fields: (t) => ({
    id: t.exposeID('id'),
    slug: t.exposeString('slug'),
    fullName: t.exposeString('fullName'),
    displayName: t.exposeString('displayName', { nullable: true }),
    party: t.exposeString('party', { nullable: true }),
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

const ServiceRef = builder.objectRef<ServiceDto>('Service').implement({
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

const CongressChamberEnum = builder.enumType('CongressChamber', { values: ['HOUSE', 'SENATE'] as const });

const GovernmentCountsRef = builder.objectRef<GovernmentCounts>('GovernmentCounts').implement({
  description: 'Counts of active records CivicLink holds. They grow as coverage grows; they are not official Census totals.',
  fields: (t) => ({
    states: t.exposeInt('states', { description: 'States, not counting the District of Columbia.' }),
    governors: t.exposeInt('governors', { description: 'State Governor offices on record.' }),
    senateSeats: t.exposeInt('senateSeats'),
    houseSeats: t.exposeInt('houseSeats', { description: 'Voting House seats: one per congressional district, vacant seats included.' }),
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
