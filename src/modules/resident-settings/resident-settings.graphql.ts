import { builder, rememberScope } from '../../graphql/builder.js';
import { withoutNulls } from '../follows/relay.graphql.js';
import {
  ALERT_TOPIC_CHANNELS,
  ALERT_TOPICS,
  CARD_SHARING_FLAGS,
  type AlertTopicPreference,
  type CardSharingFlag,
  type CardSharingSettings,
  type PrivacySettings,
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

const SHARING_DESCRIPTIONS: Record<CardSharingFlag, string> = {
  showName: "The owner's display name. Default off.",
  showPhoto: "The owner's profile photo. Default off.",
  showState: 'The state. Default on.',
  showCounty: 'The county. Default on.',
  showMunicipality: 'The city or town (and ward). Default on.',
  showCongressionalDistrict: 'The U.S. House district. Default on.',
  showStateLegislativeDistrict: 'State senate and state house (delegate) districts. Default on.',
  showCountyCouncilDistrict: 'The county council district. Default on.',
  showSchoolDistrict: 'School district, school board district and community college district. Default on.',
  showRepresentatives:
    'Elected officials and offices. Default off. Each office also needs the choice for its place (a delegate needs showStateLegislativeDistrict, the governor needs showState).',
};

const CardSharingRef = builder.objectRef<CardSharingSettings>('CardSharingSettings').implement({
  description:
    'What a shared Civic Card (/card/{token} opened by anyone but its owner) shows. Street address, date of birth, email, phone, payment details and credentials are never shown, whatever these say.',
  fields: (t) => ({
    ...(Object.fromEntries(
      CARD_SHARING_FLAGS.map((flag) => [flag, t.exposeBoolean(flag, { description: SHARING_DESCRIPTIONS[flag] })]),
    ) as Record<CardSharingFlag, ReturnType<typeof t.exposeBoolean>>),
    showPlace: t.exposeBoolean('showPlace', {
      description: 'Derived: true when any of showState, showCounty or showMunicipality is on.',
    }),
    showDistricts: t.exposeBoolean('showDistricts', {
      description: 'Derived: true when any of the four district choices is on.',
    }),
  }),
});

const UpdateCardSharingInput = builder.inputType('UpdateCardSharingSettingsInput', {
  fields: (t) => ({
    ...(Object.fromEntries(CARD_SHARING_FLAGS.map((flag) => [flag, t.boolean({ required: false })])) as Record<
      CardSharingFlag,
      ReturnType<typeof t.boolean>
    >),
    showPlace: t.boolean({
      required: false,
      description: 'Older choice: sets showState, showCounty and showMunicipality together.',
    }),
    showDistricts: t.boolean({
      required: false,
      description: 'Older choice: sets the four district choices together.',
    }),
  }),
});

const UpdateCardSharingPayload = builder
  .objectRef<{ settings: CardSharingSettings }>('UpdateCardSharingSettingsPayload')
  .implement({
    fields: (t) => ({
      settings: t.field({ type: CardSharingRef, resolve: (payload) => payload.settings }),
    }),
  });

export const PrivacySettingsRef = builder.objectRef<PrivacySettings>('PrivacySettings').implement({
  description: "Privacy choices for the resident's own pages.",
  fields: (t) => ({
    showAddressOnCard: t.exposeBoolean('showAddressOnCard', {
      description:
        "Whether the owner's own Civic Card shows their street address. Default on. A shared card never shows the street address, whatever this says.",
    }),
  }),
});

const UpdatePrivacySettingsInput = builder.inputType('UpdatePrivacySettingsInput', {
  fields: (t) => ({
    showAddressOnCard: t.boolean({ required: false }),
  }),
});

const UpdatePrivacySettingsPayload = builder
  .objectRef<{ privacy: PrivacySettings }>('UpdatePrivacySettingsPayload')
  .implement({
    fields: (t) => ({
      privacy: t.field({ type: PrivacySettingsRef, resolve: (payload) => payload.privacy }),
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

builder.queryField('privacySettings', (t) =>
  t.field({
    type: PrivacySettingsRef,
    authScopes: readScope,
    description: 'The same as me.privacy.',
    resolve: (_root, _args, ctx) => service(ctx).privacySettings(ctx),
  }),
);
rememberScope('Query', 'privacySettings', readScope);

builder.mutationField('updatePrivacySettings', (t) =>
  t.field({
    type: UpdatePrivacySettingsPayload,
    authScopes: residentScope,
    description: 'Changes privacy choices. Fields left out keep their value.',
    args: { input: t.arg({ type: UpdatePrivacySettingsInput, required: true }) },
    resolve: async (_root, args, ctx) => ({
      privacy: await service(ctx).updatePrivacySettings(ctx, withoutNulls(args.input)),
    }),
  }),
);
rememberScope('Mutation', 'updatePrivacySettings', residentScope);
