import { builder, rememberScope } from '../../graphql/builder.js';
import { OfficeRef } from '../civic/civic.graphql.js';
import { HELP_TOPICS } from './help.rules.js';
import type { HelpService, HelpTopicMatch } from './help.service.js';

const publicScope = { public: true };

const HelpTopicEnum = builder.enumType('HelpTopic', { values: HELP_TOPICS });

const HelpTopicMatchRef = builder.objectRef<HelpTopicMatch>('HelpTopicMatch').implement({
  fields: (t) => ({
    topic: t.field({ type: HelpTopicEnum, resolve: (match) => match.topic }),
    officeIds: t.idList({
      description: 'Offices that handle the topic for this place, in display order. Empty when none is mapped yet.',
      resolve: (match) => match.officeIds,
    }),
    offices: t.field({
      type: [OfficeRef],
      description: 'The same offices, in the same order, with contact details.',
      resolve: (match) => match.offices,
    }),
  }),
});

function help(ctx: { services: unknown }): HelpService {
  return (ctx.services as { help: HelpService }).help;
}

builder.queryField('whoCanHelp', (t) =>
  t.field({
    type: [HelpTopicMatchRef],
    authScopes: publicScope,
    description:
      '"Who can help me?": for each topic (or only `topic`), the offices of the lookup\'s places that handle it, from the per-jurisdiction topic mapping. Every requested topic is listed, with empty officeIds when nothing is mapped.',
    args: {
      lookupToken: t.arg.string({ required: true }),
      topic: t.arg({ type: HelpTopicEnum, required: false }),
    },
    resolve: (_root, args, ctx) => help(ctx).whoCanHelp(ctx, { lookupToken: args.lookupToken, topic: args.topic ?? null }),
  }),
);
rememberScope('Query', 'whoCanHelp', publicScope);
