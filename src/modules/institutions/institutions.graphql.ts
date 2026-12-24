import { builder, rememberScope } from '../../graphql/builder.js';
import { GovLevelEnum, JurisdictionRefType } from '../civic/civic.graphql.js';
import { INSTITUTION_BRANCHES, type GovernmentInstitutionDto } from './institutions.dto.js';
import type { InstitutionsService } from './institutions.service.js';

export const InstitutionBranchEnum = builder.enumType('InstitutionBranch', {
  description: 'ADMINISTRATIVE: agencies and public authorities. OTHER: school boards and offices outside the three branches.',
  values: INSTITUTION_BRANCHES,
});

export const GovernmentInstitutionType = builder
  .objectRef<GovernmentInstitutionDto>('GovernmentInstitution')
  .implement({
    description:
      'A legislature, executive office, court, agency, board or public authority. Its seats are offices (officeIds). Fields without a verified value are null.',
    fields: (t) => ({
      id: t.exposeID('id'),
      slug: t.exposeString('slug'),
      name: t.exposeString('name', { description: 'Official name: "Montgomery County Council".' }),
      shortName: t.exposeString('shortName', { nullable: true, description: '"County Council".' }),
      level: t.field({ type: GovLevelEnum, resolve: (row) => row.level }),
      jurisdiction: t.field({ type: JurisdictionRefType, resolve: (row) => row.jurisdiction }),
      kind: t.exposeString('kind', {
        description: '"Legislative Body", "Executive Office", "Court", "Agency", "Board" or "Public Authority".',
      }),
      branch: t.field({ type: InstitutionBranchEnum, resolve: (row) => row.branch }),
      description: t.exposeString('description', { nullable: true, description: 'What it does, in one or two sentences.' }),
      representation: t.exposeString('representation', {
        nullable: true,
        description: 'How members are chosen: "At-large & District", "Statewide", "Appointed".',
      }),
      participation: t.exposeString('participation', {
        nullable: true,
        description: 'How residents take part: "Meetings & Hearings".',
      }),
      website: t.field({ type: 'URL', nullable: true, resolve: (row) => row.website }),
      phone: t.exposeString('phone', { nullable: true }),
      email: t.exposeString('email', { nullable: true }),
      contactUrl: t.field({ type: 'URL', nullable: true, resolve: (row) => row.contactUrl }),
      meetingsUrl: t.field({ type: 'URL', nullable: true, resolve: (row) => row.meetingsUrl }),
      legislationUrl: t.field({ type: 'URL', nullable: true, resolve: (row) => row.legislationUrl }),
      publicCommentUrl: t.field({ type: 'URL', nullable: true, resolve: (row) => row.publicCommentUrl }),
      officeIds: t.field({
        type: ['ID'],
        description: 'Member offices. On a card: the members that serve this place. From governmentInstitution: every member.',
        resolve: (row) => row.officeIds,
      }),
      isFollowed: t.exposeBoolean('isFollowed', { nullable: true, description: 'Null when nobody is signed in.' }),
      sourceUrl: t.field({ type: 'URL', nullable: true, resolve: (row) => row.sourceUrl }),
      lastVerifiedAt: t.field({ type: 'DateTime', nullable: true, resolve: (row) => row.lastVerifiedAt }),
    }),
  });

const publicScope = { public: true };

builder.queryField('governmentInstitution', (t) =>
  t.field({
    type: GovernmentInstitutionType,
    authScopes: publicScope,
    description: 'One institution and all of its member offices.',
    args: { slug: t.arg.string({ required: true }) },
    resolve: (_root, args, ctx) =>
      (ctx.services as { institutions: InstitutionsService }).institutions.bySlug(ctx, args.slug),
  }),
);
rememberScope('Query', 'governmentInstitution', publicScope);
