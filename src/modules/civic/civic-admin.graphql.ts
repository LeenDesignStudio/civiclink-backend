import { builder, rememberScope } from '../../graphql/builder.js';
import type { Connection } from '../../lib/pagination.js';
import { PageInfoRef } from '../audit/audit.graphql.js';
import { withoutNulls } from '../follows/relay.graphql.js';
import { CivicService } from './civic.service.js';
import { classifyOffice } from './office-classification.js';
import type { AdminJurisdictionNode, AdminOfficeRecord, AdminOfficialRecord, AdminOfficialTerm, AdminServiceLink, AdminServiceRecord, JurisdictionRecord, OfficeAddressDto, OfficeTermPayload, OfficeTermRecord, ServiceCategoryRecord } from './civic.dto.js';
import {
  FreshnessEnum,
  FreshnessOverrideEnum,
  JurisdictionTypeEnum,
  OfficeBranchEnum,
  OfficeRepresentationEnum,
  officialBioFields,
  SelectionMethodEnum,
  TermStatusEnum,
} from './civic.graphql.js';
import { GovLevelEnum } from '../follows/relay.graphql.js';

const readScope = { permission: 'admin.civic:read' as const };
const writeScope = { permission: 'admin.civic:write' as const };
const retireScope = { permission: 'admin.civic:retire' as const };

function civic(ctx: { services: unknown }): CivicService {
  return (ctx.services as { civic: CivicService }).civic;
}

const IdStatus = builder.objectRef<{ id: string; status: string }>('RecordStatusPayload');
IdStatus.implement({
  fields: (t) => ({
    id: t.exposeID('id'),
    status: t.exposeString('status'),
  }),
});

const RecordStatusEnum = builder.enumType('RecordStatus', { values: ['ACTIVE', 'RETIRED'] as const });
const ServiceStatusEnum = builder.enumType('ServiceStatus', { values: ['ACTIVE', 'INACTIVE'] as const });
const OfficeTypeEnum = builder.enumType('OfficeType', { values: ['ELECTED', 'APPOINTED', 'DEPARTMENT', 'COMMISSION'] as const });
const BoundaryStatusEnum = builder.enumType('BoundaryStatus', { values: ['OK', 'MISSING'] as const });

type AdminJurisdictionView = JurisdictionRecord & {
  hasBoundary?: boolean;
  displayId?: string | null;
  aliases?: string[];
  description?: string | null;
  isPilot?: boolean;
  parentRetired?: boolean;
  childCount?: number;
  officeCount?: number;
  officialCount?: number;
  freshness?: 'CURRENT' | 'MAY_BE_OUTDATED';
  boundaryStatus?: 'OK' | 'MISSING';
};

const JurisdictionAdmin = builder.objectRef<AdminJurisdictionView>('AdminJurisdiction');
JurisdictionAdmin.implement({
  fields: (t) => ({
    id: t.exposeID('id'),
    name: t.exposeString('name'),
    displayId: t.exposeString('displayId', { nullable: true }),
    aliases: t.stringList({ resolve: (row) => row.aliases ?? [] }),
    description: t.exposeString('description', { nullable: true }),
    isPilot: t.boolean({ resolve: (row) => row.isPilot ?? false }),
    boundaryStatus: t.field({ type: BoundaryStatusEnum, resolve: (row) => row.boundaryStatus ?? (row.hasBoundary ? 'OK' : 'MISSING') }),
    childCount: t.int({ resolve: (row) => row.childCount ?? 0 }),
    officeCount: t.int({ resolve: (row) => row.officeCount ?? 0 }),
    officialCount: t.int({ resolve: (row) => row.officialCount ?? 0 }),
    freshness: t.field({ type: FreshnessEnum, nullable: true, resolve: (row) => row.freshness ?? null }),
    level: t.field({ type: GovLevelEnum, resolve: (row) => row.level }),
    type: t.field({
      type: JurisdictionTypeEnum,
      resolve: (row) => row.type,
    }),
    status: t.field({ type: RecordStatusEnum, resolve: (row) => row.status }),
    subtype: t.exposeString('subtype', { nullable: true }),
    districtCode: t.exposeString('districtCode', { nullable: true }),
    geoid: t.exposeString('geoid', { nullable: true }),
    state: t.exposeString('state', { nullable: true }),
    boundaryVintage: t.exposeString('boundaryVintage', { nullable: true }),
    hasBoundary: t.boolean({ resolve: (row) => row.hasBoundary ?? false }),
    website: t.exposeString('website', { nullable: true }),
    sourceId: t.exposeID('sourceId'),
    sourceRecordUrl: t.exposeString('sourceRecordUrl', { nullable: true }),
    lastUpdatedAt: t.field({ type: 'DateTime', resolve: (row) => row.lastUpdatedAt }),
    freshnessOverride: t.field({ type: FreshnessOverrideEnum, resolve: (row) => row.freshnessOverride }),
    freshnessNote: t.exposeString('freshnessNote', { nullable: true }),
  }),
});

const AdminAddress = builder.objectRef<OfficeAddressDto>('AdminOfficeAddress').implement({
  fields: (t) => ({
    id: t.exposeID('id'),
    label: t.exposeString('label'),
    street: t.exposeString('street'),
    city: t.exposeString('city'),
    state: t.exposeString('state'),
    zip: t.exposeString('zip'),
    phone: t.exposeString('phone', { nullable: true }),
    hours: t.exposeString('hours', { nullable: true }),
    lat: t.exposeFloat('lat', { nullable: true, description: 'Read only. Set by geocoding after the address is saved.' }),
    lng: t.exposeFloat('lng', { nullable: true, description: 'Read only. Null whenever lat is null.' }),
  }),
});

const AdminOfficePlace = builder
  .objectRef<{ id: string; name: string; level: 'FEDERAL' | 'STATE' | 'COUNTY' | 'MUNICIPAL' | 'EDUCATION' | 'SPECIAL' }>('AdminOfficePlace')
  .implement({
    fields: (t) => ({
      id: t.exposeID('id'),
      name: t.exposeString('name'),
      level: t.field({ type: GovLevelEnum, resolve: (row) => row.level }),
    }),
  });

const AdminCurrentOfficial = builder
  .objectRef<{ id: string; fullName: string }>('AdminCurrentOfficial')
  .implement({
    fields: (t) => ({
      id: t.exposeID('id'),
      fullName: t.exposeString('fullName'),
    }),
  });

const OfficeAdmin = builder.objectRef<AdminOfficeRecord>('AdminOffice').implement({
  fields: (t) => ({
    id: t.exposeID('id'),
    slug: t.exposeString('slug'),
    displayId: t.exposeString('displayId', { nullable: true }),
    jurisdictionId: t.exposeID('jurisdictionId'),
    jurisdiction: t.field({
      type: AdminOfficePlace,
      nullable: true,
      resolve: (row) => row.jurisdiction ?? null,
    }),
    currentOfficial: t.field({
      type: AdminCurrentOfficial,
      nullable: true,
      resolve: (row) => row.currentOfficial ?? null,
    }),
    name: t.exposeString('name'),
    officeType: t.field({ type: OfficeTypeEnum, nullable: true, resolve: (row) => row.officeType ?? null }),
    freshness: t.field({ type: FreshnessEnum, nullable: true, resolve: (row) => row.freshness ?? null }),
    seatLabel: t.exposeString('seatLabel', { nullable: true }),
    selectionMethod: t.field({ type: SelectionMethodEnum, resolve: (row) => row.selectionMethod }),
    displayOrder: t.exposeInt('displayOrder'),
    whyTemplate: t.exposeString('whyTemplate', { nullable: true }),
    phone: t.exposeString('phone', { nullable: true }),
    email: t.exposeString('email', { nullable: true }),
    website: t.exposeString('website', { nullable: true }),
    contactUrl: t.exposeString('contactUrl', { nullable: true }),
    holderUnknown: t.exposeBoolean('holderUnknown'),
    sourceId: t.exposeID('sourceId'),
    sourceRecordUrl: t.exposeString('sourceRecordUrl', { nullable: true }),
    lastUpdatedAt: t.field({ type: 'DateTime', resolve: (row) => row.lastUpdatedAt }),
    freshnessOverride: t.field({ type: FreshnessOverrideEnum, resolve: (row) => row.freshnessOverride }),
    freshnessNote: t.exposeString('freshnessNote', { nullable: true }),
    status: t.field({ type: RecordStatusEnum, resolve: (row) => row.status }),
    followerCount: t.exposeInt('followerCount'),
    addresses: t.field({ type: [AdminAddress], resolve: (row) => row.addresses }),
    branch: t.field({
      type: OfficeBranchEnum,
      nullable: true,
      description: 'Effective branch: the stored value, else the derived one. See branchSet.',
      resolve: (row) => effectiveClassification(row)?.branch ?? null,
    }),
    representation: t.field({
      type: OfficeRepresentationEnum,
      nullable: true,
      description: 'Effective representation: the stored value, else the derived one. See representationSet.',
      resolve: (row) => effectiveClassification(row)?.representation ?? null,
    }),
    branchSet: t.boolean({
      description: 'True when staff stored the branch; false when it is derived.',
      resolve: (row) => Boolean(row.branch),
    }),
    representationSet: t.boolean({
      description: 'True when staff stored the representation; false when it is derived.',
      resolve: (row) => Boolean(row.representation),
    }),
    nextElection: t.field({ type: 'DateTime', nullable: true, resolve: (row) => row.nextElection ?? null }),
    lastVerifiedAt: t.field({ type: 'DateTime', nullable: true, resolve: (row) => row.lastVerifiedAt ?? null }),
  }),
});

function effectiveClassification(row: AdminOfficeRecord) {
  const jurisdiction = row.jurisdiction;
  if (!jurisdiction?.type) {
    return row.branch && row.representation ? { branch: row.branch, representation: row.representation } : null;
  }
  return classifyOffice({
    name: row.name,
    officeType: row.officeType ?? null,
    jurisdiction: { type: jurisdiction.type, level: jurisdiction.level },
    branch: row.branch ?? null,
    representation: row.representation ?? null,
  });
}

const AdminTermOffice = builder.objectRef<AdminOfficialTerm['office']>('AdminOfficialTermOffice').implement({
  fields: (t) => ({
    id: t.exposeID('id'),
    slug: t.exposeString('slug'),
    name: t.exposeString('name'),
    status: t.field({ type: RecordStatusEnum, resolve: (row) => row.status }),
    seatLabel: t.exposeString('seatLabel', { nullable: true }),
    officeType: t.field({ type: OfficeTypeEnum, nullable: true, resolve: (row) => row.officeType ?? null }),
    email: t.exposeString('email', { nullable: true }),
    phone: t.exposeString('phone', { nullable: true }),
    jurisdiction: t.field({
      type: AdminOfficePlace,
      nullable: true,
      resolve: (row) => row.jurisdiction ?? null,
    }),
  }),
});

const AdminTerm = builder.objectRef<AdminOfficialTerm>('AdminOfficialTerm').implement({
  fields: (t) => ({
    id: t.exposeID('id'),
    officeId: t.exposeID('officeId'),
    status: t.field({ type: TermStatusEnum, resolve: (row) => row.status }),
    termStart: t.field({ type: 'DateTime', nullable: true, resolve: (row) => row.termStart }),
    termEnd: t.field({ type: 'DateTime', nullable: true, resolve: (row) => row.termEnd }),
    electedYear: t.int({ nullable: true, resolve: (row) => row.electedYear }),
    isCurrent: t.exposeBoolean('isCurrent'),
    office: t.field({ type: AdminTermOffice, resolve: (row) => row.office }),
  }),
});

const AdminServiceLinkRef = builder.objectRef<AdminServiceLink>('AdminServiceLink').implement({
  fields: (t) => ({
    id: t.exposeID('id'),
    jurisdictionId: t.exposeID('jurisdictionId', { nullable: true }),
    officeId: t.exposeID('officeId', { nullable: true }),
  }),
});

const OfficialAdmin = builder.objectRef<AdminOfficialRecord>('AdminOfficial').implement({
  fields: (t) => ({
    id: t.exposeID('id'),
    slug: t.exposeString('slug'),
    displayId: t.exposeString('displayId', { nullable: true }),
    fullName: t.exposeString('fullName'),
    useOfficeAddress: t.boolean({ resolve: (row) => row.useOfficeAddress ?? false }),
    freshness: t.field({ type: FreshnessEnum, nullable: true, resolve: (row) => row.freshness ?? null }),
    displayName: t.exposeString('displayName', { nullable: true }),
    party: t.exposeString('party', { nullable: true }),
    photoUrl: t.exposeString('photoUrl', { nullable: true }),
    firstElectedYear: t.int({ nullable: true, resolve: (row) => row.firstElectedYear }),
    website: t.exposeString('website', { nullable: true }),
    sourceId: t.exposeID('sourceId'),
    sourceRecordUrl: t.exposeString('sourceRecordUrl', { nullable: true }),
    lastUpdatedAt: t.field({ type: 'DateTime', resolve: (row) => row.lastUpdatedAt }),
    freshnessOverride: t.field({ type: FreshnessOverrideEnum, resolve: (row) => row.freshnessOverride }),
    freshnessNote: t.exposeString('freshnessNote', { nullable: true }),
    status: t.field({ type: RecordStatusEnum, resolve: (row) => row.status }),
    terms: t.field({ type: [AdminTerm], resolve: (row) => row.terms }),
    termStart: t.field({
      type: 'DateTime',
      nullable: true,
      description: 'Start date of the current term.',
      resolve: (row) => row.terms.find((term) => term.isCurrent)?.termStart ?? null,
    }),
    ...officialBioFields(t),
  }),
});

const OfficialPositionInput = builder.inputType('OfficialPositionInput', {
  fields: (i) => ({
    title: i.string({ required: true }),
    startYear: i.int({ required: false }),
    endYear: i.int({ required: false, description: 'Leave null for a current position.' }),
  }),
});

const OFFICIAL_PROFILE_KEYS = ['bio', 'education', 'birthState', 'termStart', 'positions', 'phone', 'email'] as const;

/** withoutNulls drops nulls; profile fields keep them, because null means "clear" there and omitted means "keep". */
function officialUpsertArgs(input: Record<string, unknown>): unknown {
  const out = withoutNulls(input) as Record<string, unknown>;
  for (const key of OFFICIAL_PROFILE_KEYS) {
    if (input[key] === null) out[key] = null;
  }
  return out;
}

const ServiceAdmin = builder.objectRef<AdminServiceRecord>('AdminService').implement({
  fields: (t) => ({
    id: t.exposeID('id'),
    displayId: t.exposeString('displayId', { nullable: true }),
    title: t.exposeString('title'),
    categoryId: t.exposeID('categoryId'),
    description: t.exposeString('description'),
    url: t.exposeString('url', { nullable: true }),
    phoneContact: t.exposeString('phoneContact', { nullable: true }),
    email: t.exposeString('email', { nullable: true }),
    lastValidatedAt: t.field({ type: 'DateTime', resolve: (row) => row.lastValidatedAt }),
    sourceId: t.exposeID('sourceId'),
    status: t.field({ type: ServiceStatusEnum, resolve: (row) => row.status }),
    links: t.field({ type: [AdminServiceLinkRef], resolve: (row) => row.links }),
    jurisdictionIds: t.field({ type: ['ID'], resolve: (row) => row.jurisdictionIds }),
    officeIds: t.field({ type: ['ID'], resolve: (row) => row.officeIds }),
  }),
});

const CategoryAdmin = builder.objectRef<ServiceCategoryRecord>('AdminServiceCategory').implement({
  fields: (t) => ({
    id: t.exposeID('id'),
    name: t.exposeString('name'),
    sortOrder: t.exposeInt('sortOrder'),
    active: t.exposeBoolean('active'),
  }),
});

builder.queryField('adminJurisdiction', (t) =>
  t.field({
    type: JurisdictionAdmin,
    authScopes: readScope,
    args: { id: t.arg.id({ required: true }) },
    resolve: async (_root, args, ctx) => civic(ctx).adminJurisdiction(ctx, args.id),
  }),
);
rememberScope('Query', 'adminJurisdiction', readScope);

builder.mutationField('upsertJurisdiction', (t) =>
  t.field({
    type: JurisdictionAdmin,
    authScopes: writeScope,
    args: {
      input: t.arg({
        type: builder.inputType('UpsertJurisdictionInput', {
          fields: (i) => ({
            id: i.id({ required: false }),
            correctionId: i.id({ required: false }),
            name: i.string({ required: true }),
            aliases: i.stringList({ required: false }),
            description: i.string({ required: false }),
            isPilot: i.boolean({ required: false }),
            level: i.field({ type: GovLevelEnum, required: true }),
            type: i.field({ type: JurisdictionTypeEnum, required: true }),
            subtype: i.string({ required: false }),
            districtCode: i.string({ required: false }),
            geoid: i.string({ required: false }),
            state: i.string({ required: false }),
            website: i.string({ required: false }),
            sourceId: i.id({ required: true }),
            sourceRecordUrl: i.string({ required: false }),
            lastUpdatedAt: i.field({ type: 'DateTime', required: true }),
            freshnessOverride: i.field({ type: FreshnessOverrideEnum, required: false }),
            freshnessNote: i.string({ required: false }),
          }),
        }),
        required: true,
      }),
    },
    resolve: (_root, args, ctx) => civic(ctx).upsertJurisdiction(ctx, withoutNulls(args.input)),
  }),
);
rememberScope('Mutation', 'upsertJurisdiction', writeScope);

function idMutation(name: 'retireJurisdiction' | 'restoreJurisdiction' | 'retireOffice' | 'restoreOffice' | 'retireOfficial' | 'restoreOfficial' | 'retireService' | 'restoreService', scope: typeof retireScope) {
  builder.mutationField(name, (t) =>
    t.field({
      type: IdStatus,
      authScopes: scope,
      args: { id: t.arg.id({ required: true }), retireActiveOffices: t.arg.boolean({ required: false }) },
      resolve: async (_root, args, ctx) => {
        const service = civic(ctx);
        const input = withoutNulls(args);
        switch (name) {
          case 'retireJurisdiction':
            return service.retireJurisdiction(ctx, input);
          case 'restoreJurisdiction':
            return service.restoreJurisdiction(ctx, input);
          case 'retireOffice':
            return service.retireOffice(ctx, input);
          case 'restoreOffice':
            return service.restoreOffice(ctx, input);
          case 'retireOfficial':
            return service.retireOfficial(ctx, input);
          case 'restoreOfficial':
            return service.restoreOfficial(ctx, input);
          case 'retireService':
            return service.retireService(ctx, input);
          case 'restoreService':
            return service.restoreService(ctx, input);
          default:
            return service.retireOffice(ctx, input);
        }
      },
    }),
  );
  rememberScope('Mutation', name, scope);
}

idMutation('retireJurisdiction', retireScope);
idMutation('restoreJurisdiction', retireScope);
idMutation('retireOffice', retireScope);
idMutation('restoreOffice', retireScope);
idMutation('retireOfficial', retireScope);
idMutation('restoreOfficial', retireScope);
idMutation('retireService', retireScope);
idMutation('restoreService', retireScope);

const OfficeAddressInput = builder.inputType('OfficeAddressInput', {
  fields: (i) => ({
    label: i.string({ required: true }),
    street: i.string({ required: true }),
    city: i.string({ required: true }),
    state: i.string({ required: true }),
    zip: i.string({ required: true }),
    phone: i.string({ required: false }),
    hours: i.string({ required: false }),
  }),
});

builder.mutationField('upsertOffice', (t) =>
  t.field({
    type: OfficeAdmin,
    authScopes: writeScope,
    args: {
      input: t.arg({
        type: builder.inputType('UpsertOfficeInput', {
          fields: (i) => ({
            id: i.id({ required: false }),
            correctionId: i.id({ required: false }),
            jurisdictionId: i.id({ required: true }),
            name: i.string({ required: true }),
            seatLabel: i.string({ required: false }),
            selectionMethod: i.field({ type: SelectionMethodEnum, required: true }),
            officeType: i.field({ type: OfficeTypeEnum, required: false }),
            displayOrder: i.int({ required: false }),
            whyTemplate: i.string({ required: false }),
            phone: i.string({ required: false }),
            email: i.string({ required: false }),
            website: i.string({ required: false }),
            contactUrl: i.string({ required: false }),
            addresses: i.field({ type: [OfficeAddressInput], required: false }),
            holderUnknown: i.boolean({ required: false }),
            sourceId: i.id({ required: true }),
            sourceRecordUrl: i.string({ required: false }),
            lastUpdatedAt: i.field({ type: 'DateTime', required: true }),
            freshnessOverride: i.field({ type: FreshnessOverrideEnum, required: false }),
            freshnessNote: i.string({ required: false }),
            notifyFollowers: i.boolean({ required: false }),
            branch: i.field({
              type: OfficeBranchEnum,
              required: false,
              description: 'Omit to keep the stored value (or the derived one when none is stored).',
            }),
            representation: i.field({
              type: OfficeRepresentationEnum,
              required: false,
              description: 'Omit to keep the stored value (or the derived one when none is stored).',
            }),
            nextElection: i.field({ type: 'DateTime', required: false, description: 'Omit to keep the stored value.' }),
            lastVerifiedAt: i.field({ type: 'DateTime', required: false, description: 'Omit to keep the stored value.' }),
          }),
        }),
        required: true,
      }),
    },
    resolve: (_root, args, ctx) => civic(ctx).upsertOffice(ctx, withoutNulls(args.input)),
  }),
);
rememberScope('Mutation', 'upsertOffice', writeScope);

builder.mutationField('upsertOfficial', (t) =>
  t.field({
    type: OfficialAdmin,
    authScopes: writeScope,
    args: {
      input: t.arg({
        type: builder.inputType('UpsertOfficialInput', {
          fields: (i) => ({
            id: i.id({ required: false }),
            correctionId: i.id({ required: false }),
            fullName: i.string({ required: true }),
            displayName: i.string({ required: false }),
            party: i.string({ required: false }),
            photoUrl: i.string({ required: false }),
            website: i.string({ required: false }),
            useOfficeAddress: i.boolean({ required: false }),
            bio: i.string({
              required: false,
              description: 'Plain text, no HTML. Separate paragraphs with a blank line. Omit to keep, null to clear.',
            }),
            education: i.stringList({ required: false, description: 'Replaces the list. Omit to keep, [] or null to clear.' }),
            birthState: i.string({ required: false, description: 'Full state name. Omit to keep, null to clear.' }),
            termStart: i.field({
              type: 'DateTime',
              required: false,
              description: "Start date of the official's current term. Omit to keep, null to clear.",
            }),
            positions: i.field({
              type: [OfficialPositionInput],
              required: false,
              description: 'Replaces the whole career history. Omit to keep, [] or null to clear.',
            }),
            phone: i.string({ required: false, description: "Official's own phone. Omit to keep, null to clear." }),
            email: i.string({ required: false, description: "Official's own email. Omit to keep, null to clear." }),
            sourceId: i.id({ required: true }),
            sourceRecordUrl: i.string({ required: false }),
            lastUpdatedAt: i.field({ type: 'DateTime', required: true }),
            freshnessOverride: i.field({ type: FreshnessOverrideEnum, required: false }),
            freshnessNote: i.string({ required: false }),
            notifyFollowers: i.boolean({ required: false }),
          }),
        }),
        required: true,
      }),
    },
    resolve: (_root, args, ctx) => civic(ctx).upsertOfficial(ctx, officialUpsertArgs(args.input)),
  }),
);
rememberScope('Mutation', 'upsertOfficial', writeScope);

const OfficeTermRef = builder.objectRef<OfficeTermRecord>('OfficeTerm').implement({
  fields: (t) => ({
    id: t.exposeID('id'),
    officeId: t.exposeID('officeId'),
    officialId: t.exposeID('officialId'),
    status: t.field({ type: TermStatusEnum, resolve: (row) => row.status }),
    termStart: t.field({ type: 'DateTime', nullable: true, resolve: (row) => row.termStart }),
    termEnd: t.field({ type: 'DateTime', nullable: true, resolve: (row) => row.termEnd }),
    isCurrent: t.exposeBoolean('isCurrent'),
  }),
});

const TermPayload = builder.objectRef<OfficeTermPayload>('OfficeTermPayload').implement({
  fields: (t) => ({
    term: t.field({ type: OfficeTermRef, resolve: (row) => row.term }),
    office: t.field({ type: OfficeAdmin, resolve: (row) => row.office }),
  }),
});

builder.mutationField('setOfficeTerm', (t) =>
  t.field({
    type: TermPayload,
    authScopes: writeScope,
    args: {
      input: t.arg({
        type: builder.inputType('SetOfficeTermInput', {
          fields: (i) => ({
            officeId: i.id({ required: true }),
            officialId: i.id({ required: true }),
            status: i.field({ type: TermStatusEnum, required: true }),
            termStart: i.field({ type: 'DateTime', required: false }),
            termEnd: i.field({ type: 'DateTime', required: false }),
            makeCurrent: i.boolean({ required: true }),
            notifyFollowers: i.boolean({ required: false }),
          }),
        }),
        required: true,
      }),
    },
    resolve: (_root, args, ctx) => civic(ctx).setOfficeTerm(ctx, withoutNulls(args.input)),
  }),
);
rememberScope('Mutation', 'setOfficeTerm', writeScope);

builder.mutationField('endOfficeTerm', (t) =>
  t.field({
    type: TermPayload,
    authScopes: writeScope,
    args: {
      input: t.arg({
        type: builder.inputType('EndOfficeTermInput', {
          fields: (i) => ({
            termId: i.id({ required: true }),
            termEnd: i.field({ type: 'DateTime', required: false }),
          }),
        }),
        required: true,
      }),
    },
    resolve: (_root, args, ctx) => civic(ctx).endOfficeTerm(ctx, withoutNulls(args.input)),
  }),
);
rememberScope('Mutation', 'endOfficeTerm', writeScope);

builder.mutationField('upsertService', (t) =>
  t.field({
    type: ServiceAdmin,
    authScopes: writeScope,
    args: {
      input: t.arg({
        type: builder.inputType('UpsertServiceInput', {
          fields: (i) => ({
            id: i.id({ required: false }),
            correctionId: i.id({ required: false }),
            title: i.string({ required: true }),
            categoryId: i.id({ required: true }),
            description: i.string({ required: true }),
            url: i.string({ required: false }),
            phoneContact: i.string({ required: false }),
            email: i.string({ required: false }),
            jurisdictionIds: i.stringList({ required: false }),
            officeIds: i.stringList({ required: false }),
            lastValidatedAt: i.field({ type: 'DateTime', required: true }),
            sourceId: i.id({ required: true }),
          }),
        }),
        required: true,
      }),
    },
    resolve: (_root, args, ctx) => civic(ctx).upsertService(ctx, withoutNulls(args.input)),
  }),
);
rememberScope('Mutation', 'upsertService', writeScope);

builder.mutationField('upsertServiceCategory', (t) =>
  t.field({
    type: CategoryAdmin,
    authScopes: writeScope,
    args: {
      input: t.arg({
        type: builder.inputType('UpsertServiceCategoryInput', {
          fields: (i) => ({
            id: i.id({ required: false }),
            name: i.string({ required: true }),
            sortOrder: i.int({ required: false }),
            active: i.boolean({ required: false }),
          }),
        }),
        required: true,
      }),
    },
    resolve: (_root, args, ctx) => civic(ctx).upsertServiceCategory(ctx, withoutNulls(args.input)),
  }),
);
rememberScope('Mutation', 'upsertServiceCategory', writeScope);

builder.queryField('adminOffice', (t) =>
  t.field({
    type: OfficeAdmin,
    authScopes: readScope,
    args: { id: t.arg.id({ required: true }) },
    resolve: (_root, args, ctx) => civic(ctx).adminOffice(ctx, args.id),
  }),
);
rememberScope('Query', 'adminOffice', readScope);

builder.queryField('adminOfficial', (t) =>
  t.field({
    type: OfficialAdmin,
    authScopes: readScope,
    args: { id: t.arg.id({ required: true }) },
    resolve: (_root, args, ctx) => civic(ctx).adminOfficial(ctx, args.id),
  }),
);
rememberScope('Query', 'adminOfficial', readScope);

builder.queryField('adminService', (t) =>
  t.field({
    type: ServiceAdmin,
    authScopes: readScope,
    args: { id: t.arg.id({ required: true }) },
    resolve: (_root, args, ctx) => civic(ctx).adminService(ctx, args.id),
  }),
);
rememberScope('Query', 'adminService', readScope);

function connectionType<T extends { id: string }>(name: string, nodeType: unknown) {
  const edge = builder.objectRef<{ cursor: string; node: T }>(`${name}Edge`).implement({
    fields: (t) => ({
      cursor: t.exposeString('cursor'),
      node: t.field({ type: nodeType as never, resolve: (row) => row.node as never }),
    }),
  });
  return builder.objectRef<Connection<T>>(`${name}Connection`).implement({
    fields: (t) => ({
      edges: t.field({ type: [edge], resolve: (page) => page.edges }),
      pageInfo: t.field({ type: PageInfoRef, resolve: (page) => page.pageInfo }),
      totalCount: t.int({ resolve: (page) => page.totalCount ?? 0 }),
    }),
  });
}

const AdminCivicSort = builder.enumType('AdminCivicSort', { values: ['NEWEST', 'NAME'] as const });

const JurisdictionFilter = builder.inputType('AdminJurisdictionFilter', {
  fields: (t) => ({
    level: t.field({ type: GovLevelEnum, required: false }),
    type: t.field({ type: JurisdictionTypeEnum, required: false }),
    state: t.string({ required: false }),
    status: t.field({ type: RecordStatusEnum, required: false }),
    isPilot: t.boolean({ required: false }),
    boundary: t.field({ type: BoundaryStatusEnum, required: false }),
    freshness: t.field({ type: FreshnessEnum, required: false }),
    q: t.string({ required: false }),
  }),
});

const OfficeFilter = builder.inputType('AdminOfficeFilter', {
  fields: (t) => ({
    level: t.field({ type: GovLevelEnum, required: false }),
    jurisdictionId: t.id({ required: false }),
    officeType: t.field({ type: OfficeTypeEnum, required: false }),
    hasOfficial: t.boolean({ required: false }),
    missingContact: t.boolean({ required: false }),
    vacantOnly: t.boolean({ required: false }),
    staleOnly: t.boolean({ required: false }),
    status: t.field({ type: RecordStatusEnum, required: false }),
    q: t.string({ required: false }),
  }),
});

const OfficialFilter = builder.inputType('AdminOfficialFilter', {
  fields: (t) => ({
    status: t.field({ type: RecordStatusEnum, required: false }),
    level: t.field({ type: GovLevelEnum, required: false }),
    jurisdictionId: t.id({ required: false }),
    officeType: t.field({ type: OfficeTypeEnum, required: false }),
    freshness: t.field({ type: FreshnessEnum, required: false }),
    officeId: t.id({ required: false }),
    noCurrentOffice: t.boolean({ required: false }),
    termEndingBefore: t.field({ type: 'DateTime', required: false }),
    electedYear: t.int({ required: false }),
    q: t.string({ required: false }),
  }),
});

const ServiceFilter = builder.inputType('AdminServiceFilter', {
  fields: (t) => ({
    categoryId: t.id({ required: false }),
    status: t.field({ type: ServiceStatusEnum, required: false }),
    needsValidation: t.boolean({ required: false }),
    linkBroken: t.boolean({ required: false }),
    q: t.string({ required: false }),
  }),
});

const JurisdictionConnection = connectionType<AdminJurisdictionNode>('AdminJurisdiction', JurisdictionAdmin);
const OfficeConnection = connectionType<AdminOfficeRecord & { createdAt: Date }>('AdminOffice', OfficeAdmin);
const OfficialConnection = connectionType<AdminOfficialRecord & { createdAt: Date }>('AdminOfficial', OfficialAdmin);
const ServiceConnection = connectionType<AdminServiceRecord & { createdAt: Date }>('AdminService', ServiceAdmin);

builder.queryField('adminJurisdictions', (t) =>
  t.field({
    type: JurisdictionConnection,
    authScopes: readScope,
    args: {
      filter: t.arg({ type: JurisdictionFilter, required: false }),
      sort: t.arg({ type: AdminCivicSort, required: false }),
      first: t.arg.int({ required: false }),
      after: t.arg.string({ required: false }),
    },
    resolve: (_root, args, ctx) => civic(ctx).adminJurisdictions(ctx, withoutNulls(args)),
  }),
);
rememberScope('Query', 'adminJurisdictions', readScope);

builder.queryField('adminOffices', (t) =>
  t.field({
    type: OfficeConnection,
    authScopes: readScope,
    args: {
      filter: t.arg({ type: OfficeFilter, required: false }),
      sort: t.arg({ type: AdminCivicSort, required: false }),
      first: t.arg.int({ required: false }),
      after: t.arg.string({ required: false }),
    },
    resolve: (_root, args, ctx) => civic(ctx).adminOffices(ctx, withoutNulls(args)),
  }),
);
rememberScope('Query', 'adminOffices', readScope);

builder.queryField('adminOfficials', (t) =>
  t.field({
    type: OfficialConnection,
    authScopes: readScope,
    args: {
      filter: t.arg({ type: OfficialFilter, required: false }),
      sort: t.arg({ type: AdminCivicSort, required: false }),
      first: t.arg.int({ required: false }),
      after: t.arg.string({ required: false }),
    },
    resolve: (_root, args, ctx) => civic(ctx).adminOfficials(ctx, withoutNulls(args)),
  }),
);
rememberScope('Query', 'adminOfficials', readScope);

builder.queryField('adminServices', (t) =>
  t.field({
    type: ServiceConnection,
    authScopes: readScope,
    args: {
      filter: t.arg({ type: ServiceFilter, required: false }),
      sort: t.arg({ type: AdminCivicSort, required: false }),
      first: t.arg.int({ required: false }),
      after: t.arg.string({ required: false }),
    },
    resolve: (_root, args, ctx) => civic(ctx).adminServices(ctx, withoutNulls(args)),
  }),
);
rememberScope('Query', 'adminServices', readScope);

const OfficeTiles = builder
  .objectRef<{ active: number; vacant: number; outdated: number; missingContact: number }>('AdminOfficeTiles')
  .implement({
    fields: (t) => ({
      active: t.exposeInt('active'),
      vacant: t.exposeInt('vacant'),
      outdated: t.exposeInt('outdated'),
      missingContact: t.exposeInt('missingContact'),
    }),
  });

const OfficialTiles = builder
  .objectRef<{ active: number; termsEndingWithin90d: number; outdated: number; missingContact: number; noCurrentOffice: number }>('AdminOfficialTiles')
  .implement({
    fields: (t) => ({
      active: t.exposeInt('active'),
      termsEndingWithin90d: t.exposeInt('termsEndingWithin90d'),
      outdated: t.exposeInt('outdated'),
      missingContact: t.exposeInt('missingContact'),
      noCurrentOffice: t.exposeInt('noCurrentOffice'),
    }),
  });

builder.queryField('adminOfficeTiles', (t) =>
  t.field({
    type: OfficeTiles,
    authScopes: readScope,
    resolve: (_root, _args, ctx) => civic(ctx).adminOfficeTiles(ctx),
  }),
);
rememberScope('Query', 'adminOfficeTiles', readScope);

builder.queryField('adminOfficialTiles', (t) =>
  t.field({
    type: OfficialTiles,
    authScopes: readScope,
    resolve: (_root, _args, ctx) => civic(ctx).adminOfficialTiles(ctx),
  }),
);
rememberScope('Query', 'adminOfficialTiles', readScope);

const JurisdictionTiles = builder
  .objectRef<{ active: number; missingBoundary: number; noOffices: number; outdated: number }>('AdminJurisdictionTiles')
  .implement({
    fields: (t) => ({
      active: t.exposeInt('active'),
      missingBoundary: t.exposeInt('missingBoundary'),
      noOffices: t.exposeInt('noOffices'),
      outdated: t.exposeInt('outdated'),
    }),
  });

const ServiceTiles = builder
  .objectRef<{ total: number; active: number; inactive: number; needsValidation: number }>('AdminServiceTiles')
  .implement({
    fields: (t) => ({
      total: t.exposeInt('total'),
      active: t.exposeInt('active'),
      inactive: t.exposeInt('inactive'),
      needsValidation: t.exposeInt('needsValidation'),
    }),
  });

builder.queryField('adminJurisdictionTiles', (t) =>
  t.field({
    type: JurisdictionTiles,
    authScopes: readScope,
    resolve: (_root, _args, ctx) => civic(ctx).adminJurisdictionTiles(ctx),
  }),
);
rememberScope('Query', 'adminJurisdictionTiles', readScope);

builder.queryField('adminServiceTiles', (t) =>
  t.field({
    type: ServiceTiles,
    authScopes: readScope,
    resolve: (_root, _args, ctx) => civic(ctx).adminServiceTiles(ctx),
  }),
);
rememberScope('Query', 'adminServiceTiles', readScope);

const ValidatedService = builder.objectRef<{ id: string }>('ValidatedService').implement({
  fields: (t) => ({ id: t.exposeID('id') }),
});

builder.mutationField('markServiceValidated', (t) =>
  t.field({
    type: ValidatedService,
    authScopes: writeScope,
    args: { id: t.arg.id({ required: true }) },
    resolve: (_root, args, ctx) => civic(ctx).markServiceValidated(ctx, { id: args.id }),
  }),
);
rememberScope('Mutation', 'markServiceValidated', writeScope);
