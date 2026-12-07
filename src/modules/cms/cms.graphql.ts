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
