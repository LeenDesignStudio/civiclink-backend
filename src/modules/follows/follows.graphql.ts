import { builder, rememberScope } from '../../graphql/builder.js';
import type { Connection } from '../../lib/pagination.js';
import type { FollowDto, FollowedInstitution, FollowHolder, FollowOffice } from './follows.dto.js';
import { FollowsService } from './follows.service.js';
import type { FollowedDistrict } from '../districts/districts.dto.js';
import { JurisdictionTypeEnum } from '../civic/civic.graphql.js';
import { GovLevelEnum, PageInfoType, withoutNulls } from './relay.graphql.js';

const residentScope = { residentActive: true };

const FollowOfficeType = builder.objectRef<FollowOffice>('FollowOffice').implement({
  fields: (t) => ({
    id: t.exposeID('id'),
    name: t.exposeString('name'),
    level: t.expose('level', { type: GovLevelEnum }),
    lastUpdatedAt: t.field({ type: 'DateTime', resolve: (row) => row.lastUpdatedAt }),
  }),
});

const FollowHolderType = builder.objectRef<FollowHolder>('FollowHolder').implement({
  fields: (t) => ({
    id: t.exposeID('id'),
    fullName: t.exposeString('fullName'),
    displayName: t.exposeString('displayName', { nullable: true }),
    photoUrl: t.field({
      type: 'URL',
      nullable: true,
      description: "The current holder's portrait from the public source, or null.",
      resolve: (holder) => holder.photoUrl,
    }),
  }),
});

const FollowType = builder.objectRef<FollowDto>('Follow').implement({
  fields: (t) => ({
    id: t.exposeID('id'),
    officeId: t.exposeID('officeId'),
    officialId: t.exposeID('officialId', { nullable: true }),
    createdAt: t.field({ type: 'DateTime', resolve: (row) => row.createdAt }),
    office: t.expose('office', { type: FollowOfficeType }),
    holder: t.expose('holder', { type: FollowHolderType, nullable: true }),
  }),
});

const FollowedInstitutionRefType = builder
  .objectRef<FollowedInstitution['institution']>('FollowedInstitutionRef')
  .implement({
    fields: (t) => ({
      id: t.exposeID('id'),
      slug: t.exposeString('slug'),
      name: t.exposeString('name'),
      shortName: t.exposeString('shortName', { nullable: true }),
      level: t.expose('level', { type: GovLevelEnum }),
      kind: t.exposeString('kind'),
    }),
  });

const InstitutionFollowType = builder.objectRef<FollowedInstitution>('InstitutionFollow').implement({
  description: 'A government institution the resident follows.',
  fields: (t) => ({
    id: t.exposeID('id'),
    institutionId: t.exposeID('institutionId'),
    createdAt: t.field({ type: 'DateTime', resolve: (row) => row.createdAt }),
    institution: t.expose('institution', { type: FollowedInstitutionRefType }),
  }),
});

const FollowedDistrictPlaceType = builder
  .objectRef<FollowedDistrict['place']>('FollowedDistrictPlace')
  .implement({
    fields: (t) => ({
      id: t.exposeID('id', { description: 'The CivicCardPlace id.' }),
      name: t.exposeString('name'),
      type: t.field({ type: JurisdictionTypeEnum, resolve: (row) => row.type }),
      state: t.exposeString('state', { nullable: true }),
      displayCode: t.exposeString('displayCode'),
      officialName: t.exposeString('officialName'),
    }),
  });

const DistrictFollowType = builder.objectRef<FollowedDistrict>('DistrictFollow').implement({
  description: 'A district (any Civic Card place) the resident follows.',
  fields: (t) => ({
    id: t.exposeID('id'),
    placeId: t.exposeID('placeId'),
    createdAt: t.field({ type: 'DateTime', resolve: (row) => row.createdAt }),
    place: t.expose('place', { type: FollowedDistrictPlaceType }),
  }),
});

const FollowEdgeType = builder.objectRef<{ cursor: string; node: FollowDto }>('FollowEdge').implement({
  fields: (t) => ({
    cursor: t.exposeString('cursor'),
    node: t.expose('node', { type: FollowType }),
  }),
});

const FollowConnectionType = builder.objectRef<Connection<FollowDto>>('FollowConnection').implement({
  fields: (t) => ({
    edges: t.field({ type: [FollowEdgeType], resolve: (row) => row.edges }),
    pageInfo: t.expose('pageInfo', { type: PageInfoType }),
    institutions: t.field({
      type: [InstitutionFollowType],
      description:
        'Followed institutions, newest first. Not paged (the follow limit bounds it); the same on every page. Office and institution follows share the follow limit.',
      resolve: (_row, _args, ctx) => follows(ctx).followedInstitutions(ctx),
    }),
    districts: t.field({
      type: [DistrictFollowType],
      description:
        'Followed districts, newest first. Not paged; the same on every page. District follows share the follow limit with office and institution follows.',
      resolve: (_row, _args, ctx) => follows(ctx).followedDistricts(ctx),
    }),
  }),
});

const FollowInput = builder.inputType('FollowInput', {
  fields: (t) => ({
    officeId: t.field({ type: 'UUID', required: true }),
    officialId: t.field({ type: 'UUID', required: false }),
  }),
});

const UnfollowInput = builder.inputType('UnfollowInput', {
  fields: (t) => ({
    officeId: t.field({ type: 'UUID', required: true }),
  }),
});

const InstitutionFollowInput = builder.inputType('InstitutionFollowInput', {
  fields: (t) => ({
    institutionId: t.field({ type: 'UUID', required: true }),
  }),
});

const InstitutionFollowPayload = builder
  .objectRef<{ follow: FollowedInstitution }>('InstitutionFollowPayload')
  .implement({
    fields: (t) => ({
      follow: t.expose('follow', { type: InstitutionFollowType }),
    }),
  });

const InstitutionUnfollowPayload = builder
  .objectRef<{ institutionId: string }>('InstitutionUnfollowPayload')
  .implement({
    fields: (t) => ({
      institutionId: t.exposeID('institutionId'),
    }),
  });

const DistrictFollowInput = builder.inputType('DistrictFollowInput', {
  fields: (t) => ({
    placeId: t.field({ type: 'UUID', required: true }),
  }),
});

const DistrictFollowPayload = builder.objectRef<{ follow: FollowedDistrict }>('DistrictFollowPayload').implement({
  fields: (t) => ({
    follow: t.expose('follow', { type: DistrictFollowType }),
  }),
});

const DistrictUnfollowPayload = builder.objectRef<{ placeId: string }>('DistrictUnfollowPayload').implement({
  fields: (t) => ({
    placeId: t.exposeID('placeId'),
  }),
});

/** followDistrict(placeId: ...) and followDistrict(input: { placeId }) both work. */
function districtArgs(args: { placeId?: string | null | undefined; input?: { placeId: string } | null | undefined }): unknown {
  if (args.input && args.placeId && args.input.placeId !== args.placeId) {
    return { placeId: args.placeId, conflicting: true };
  }
  return { placeId: args.placeId ?? args.input?.placeId };
}

const FollowPayload = builder.objectRef<{ follow: FollowDto }>('FollowPayload').implement({
  fields: (t) => ({
    follow: t.expose('follow', { type: FollowType }),
  }),
});

const UnfollowPayload = builder.objectRef<{ officeId: string }>('UnfollowPayload').implement({
  fields: (t) => ({
    officeId: t.exposeID('officeId'),
  }),
});

/** followInstitution(institutionId: ...) and followInstitution(input: { institutionId }) both work. */
function institutionArgs(args: {
  institutionId?: string | null | undefined;
  input?: { institutionId: string } | null | undefined;
}): unknown {
  if (args.input && args.institutionId && args.input.institutionId !== args.institutionId) {
    return { institutionId: args.institutionId, conflicting: true };
  }
  return { institutionId: args.institutionId ?? args.input?.institutionId };
}

function follows(ctx: { services: unknown }): FollowsService {
  return (ctx.services as { follows: FollowsService }).follows;
}

builder.queryField('follows', (t) =>
  t.field({
    type: FollowConnectionType,
    authScopes: residentScope,
    args: {
      first: t.arg.int({ required: false }),
      after: t.arg.string({ required: false }),
    },
    resolve: (_root, args, ctx) => follows(ctx).follows(ctx, withoutNulls(args)),
  }),
);
rememberScope('Query', 'follows', residentScope);

builder.mutationField('follow', (t) =>
  t.field({
    type: FollowPayload,
    authScopes: residentScope,
    args: { input: t.arg({ type: FollowInput, required: true }) },
    resolve: (_root, args, ctx) => follows(ctx).follow(ctx, withoutNulls(args.input)),
  }),
);
rememberScope('Mutation', 'follow', residentScope);

builder.mutationField('unfollow', (t) =>
  t.field({
    type: UnfollowPayload,
    authScopes: residentScope,
    args: { input: t.arg({ type: UnfollowInput, required: true }) },
    resolve: (_root, args, ctx) => follows(ctx).unfollow(ctx, withoutNulls(args.input)),
  }),
);
rememberScope('Mutation', 'unfollow', residentScope);

builder.mutationField('followInstitution', (t) =>
  t.field({
    type: InstitutionFollowPayload,
    authScopes: residentScope,
    description: 'Follow a government institution. Idempotent; counts toward the follow limit.',
    args: {
      institutionId: t.arg({ type: 'UUID', required: false, description: 'Give this or input.' }),
      input: t.arg({ type: InstitutionFollowInput, required: false }),
    },
    resolve: (_root, args, ctx) => follows(ctx).followInstitution(ctx, institutionArgs(args)),
  }),
);
rememberScope('Mutation', 'followInstitution', residentScope);

builder.mutationField('unfollowInstitution', (t) =>
  t.field({
    type: InstitutionUnfollowPayload,
    authScopes: residentScope,
    description: 'Stop following a government institution. Idempotent.',
    args: {
      institutionId: t.arg({ type: 'UUID', required: false, description: 'Give this or input.' }),
      input: t.arg({ type: InstitutionFollowInput, required: false }),
    },
    resolve: (_root, args, ctx) => follows(ctx).unfollowInstitution(ctx, institutionArgs(args)),
  }),
);
rememberScope('Mutation', 'unfollowInstitution', residentScope);

builder.mutationField('followDistrict', (t) =>
  t.field({
    type: DistrictFollowPayload,
    authScopes: residentScope,
    description:
      'Follow a district or other Civic Card place (not a ZIP area). Idempotent; counts toward the same follow limit as offices and institutions.',
    args: {
      placeId: t.arg({ type: 'UUID', required: false, description: 'Give this or input.' }),
      input: t.arg({ type: DistrictFollowInput, required: false }),
    },
    resolve: (_root, args, ctx) => follows(ctx).followDistrict(ctx, districtArgs(args)),
  }),
);
rememberScope('Mutation', 'followDistrict', residentScope);

builder.mutationField('unfollowDistrict', (t) =>
  t.field({
    type: DistrictUnfollowPayload,
    authScopes: residentScope,
    description: 'Stop following a district. Idempotent.',
    args: {
      placeId: t.arg({ type: 'UUID', required: false, description: 'Give this or input.' }),
      input: t.arg({ type: DistrictFollowInput, required: false }),
    },
    resolve: (_root, args, ctx) => follows(ctx).unfollowDistrict(ctx, districtArgs(args)),
  }),
);
rememberScope('Mutation', 'unfollowDistrict', residentScope);
