import { builder, rememberScope } from '../../graphql/builder.js';
import { withoutNulls } from '../follows/relay.graphql.js';
import {
  ALERT_TOPIC_CHANNELS,
  ALERT_TOPICS,
  type AlertTopicPreference,
  type CardSharingSettings,
} from './resident-settings.dto.js';
import type { ResidentSettingsService } from './resident-settings.service.js';

const residentScope = { residentActive: true };
const readScope = { resident: true, permission: 'self.profile:read' as const };

const AlertTopicEnum = builder.enumType('CommunityAlertTopic', { values: ALERT_TOPICS });
const AlertChannelEnum = builder.enumType('CommunityAlertChannel', {
  description: 'SMS is saved as a choice; CivicLink does not send text messages yet.',
  values: ALERT_TOPIC_CHANNELS,
});

const AlertPreferenceRef = builder.objectRef<AlertTopicPreference>('CommunityAlertPreference').implement({
  fields: (t) => ({
    topic: t.field({ type: AlertTopicEnum, resolve: (row) => row.topic }),
    channel: t.field({ type: AlertChannelEnum, resolve: (row) => row.channel }),
    enabled: t.exposeBoolean('enabled'),
  }),
});

const AlertPreferenceInput = builder.inputType('CommunityAlertPreferenceInput', {
  fields: (t) => ({
    topic: t.field({ type: AlertTopicEnum, required: true }),
    channel: t.field({ type: AlertChannelEnum, required: true }),
    enabled: t.boolean({ required: true }),
  }),
});

const UpdateAlertPreferencesInput = builder.inputType('UpdateCommunityAlertPreferencesInput', {
  fields: (t) => ({
    preferences: t.field({
      type: [AlertPreferenceInput],
      required: true,
      description: 'The choices to save (1 to 36). Topics and channels left out keep their current value.',
    }),
  }),
});

const UpdateAlertPreferencesPayload = builder
  .objectRef<{ preferences: AlertTopicPreference[] }>('UpdateCommunityAlertPreferencesPayload')
  .implement({
    fields: (t) => ({
      preferences: t.field({
        type: [AlertPreferenceRef],
        description: 'Every topic and channel after the save.',
        resolve: (payload) => payload.preferences,
      }),
    }),
  });

const CardSharingRef = builder.objectRef<CardSharingSettings>('CardSharingSettings').implement({
  description:
    'What a shared Civic Card (/card/{token} opened by anyone but its owner) shows. Street address, email and phone are never shown, whatever these say.',
  fields: (t) => ({
    showName: t.exposeBoolean('showName', { description: "The owner's display name. Default off." }),
    showPlace: t.exposeBoolean('showPlace', { description: 'City, county and state. Default on.' }),
    showDistricts: t.exposeBoolean('showDistricts', {
      description: 'District list and district offices (congressional, legislative, council, ward, school board). Default on.',
    }),
  }),
});

const UpdateCardSharingInput = builder.inputType('UpdateCardSharingSettingsInput', {
  fields: (t) => ({
    showName: t.boolean({ required: false }),
    showPlace: t.boolean({ required: false }),
    showDistricts: t.boolean({ required: false }),
  }),
});

const UpdateCardSharingPayload = builder
  .objectRef<{ settings: CardSharingSettings }>('UpdateCardSharingSettingsPayload')
  .implement({
    fields: (t) => ({
      settings: t.field({ type: CardSharingRef, resolve: (payload) => payload.settings }),
    }),
  });

function service(ctx: { services: unknown }): ResidentSettingsService {
  return (ctx.services as { residentSettings: ResidentSettingsService }).residentSettings;
}

builder.queryField('communityAlertPreferences', (t) =>
  t.field({
    type: [AlertPreferenceRef],
    authScopes: residentScope,
    description:
      'Community Alerts choices: every topic with every channel (9 x 4 rows, topic by topic). Unset rows show the defaults: in-app on for every topic, email and push on for EMERGENCY only, SMS off.',
    resolve: (_root, _args, ctx) => service(ctx).communityAlertPreferences(ctx),
  }),
);
rememberScope('Query', 'communityAlertPreferences', residentScope);

builder.mutationField('updateCommunityAlertPreferences', (t) =>
  t.field({
    type: UpdateAlertPreferencesPayload,
    authScopes: residentScope,
    args: { input: t.arg({ type: UpdateAlertPreferencesInput, required: true }) },
    resolve: async (_root, args, ctx) => ({
      preferences: await service(ctx).updateCommunityAlertPreferences(ctx, args.input),
    }),
  }),
);
rememberScope('Mutation', 'updateCommunityAlertPreferences', residentScope);

builder.queryField('cardSharingSettings', (t) =>
  t.field({
    type: CardSharingRef,
    authScopes: readScope,
    resolve: (_root, _args, ctx) => service(ctx).cardSharing(ctx),
  }),
);
rememberScope('Query', 'cardSharingSettings', readScope);

builder.mutationField('updateCardSharingSettings', (t) =>
  t.field({
    type: UpdateCardSharingPayload,
    authScopes: residentScope,
    description: 'Changes what a shared Civic Card shows. Fields left out keep their value.',
    args: { input: t.arg({ type: UpdateCardSharingInput, required: true }) },
    resolve: async (_root, args, ctx) => ({
      settings: await service(ctx).updateCardSharing(ctx, withoutNulls(args.input)),
    }),
  }),
);
rememberScope('Mutation', 'updateCardSharingSettings', residentScope);
