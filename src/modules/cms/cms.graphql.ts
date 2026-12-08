import { valueFromASTUntyped } from 'graphql';
import { builder, rememberScope } from '../../graphql/builder.js';

const publicScope = { public: true };
const cmsScope = { permission: 'admin.cms:write' as const };

builder.scalarType('Json', {
  serialize: (value) => value,
  parseValue: (value) => value,
  parseLiteral: (ast) => valueFromASTUntyped(ast),
});

builder.queryField('landingPage', (t) =>
  t.field({
    type: 'Json',
    authScopes: publicScope,
    resolve: (_root, _args, ctx) => ctx.services.cms.published(),
  }),
);
rememberScope('Query', 'landingPage', publicScope);

builder.mutationField('saveLandingPage', (t) =>
  t.field({
    type: 'Json',
    authScopes: cmsScope,
    args: { document: t.arg({ type: 'Json', required: true }) },
    resolve: (_root, args, ctx) => ctx.services.cms.save(ctx, args.document),
  }),
);
rememberScope('Mutation', 'saveLandingPage', cmsScope);

const SiteDeploy = builder.objectRef<{ status: string; message: string | null }>('SiteDeploy').implement({
  fields: (t) => ({
    status: t.exposeString('status'),
    message: t.string({ nullable: true, resolve: (row) => row.message }),
  }),
});

builder.queryField('siteDeploy', (t) =>
  t.field({
    type: SiteDeploy,
    authScopes: cmsScope,
    resolve: (_root, _args, ctx) => ctx.services.cms.deployStatus(ctx),
  }),
);
rememberScope('Query', 'siteDeploy', cmsScope);

builder.mutationField('deploySite', (t) =>
  t.field({
    type: SiteDeploy,
    authScopes: cmsScope,
    resolve: (_root, _args, ctx) => ctx.services.cms.deploy(ctx),
  }),
);
rememberScope('Mutation', 'deploySite', cmsScope);
