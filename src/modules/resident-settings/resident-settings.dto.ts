export const ALERT_TOPICS = [
  'EMERGENCY',
  'GOVERNMENT',
  'WEATHER',
  'TRANSPORTATION',
  'SCHOOLS',
  'PUBLIC_WORKS',
  'PUBLIC_HEALTH',
  'ELECTIONS',
  'COMMUNITY',
] as const;
export type AlertTopic = (typeof ALERT_TOPICS)[number];

export const ALERT_TOPIC_CHANNELS = ['IN_APP', 'EMAIL', 'PUSH', 'SMS'] as const;
export type AlertTopicChannel = (typeof ALERT_TOPIC_CHANNELS)[number];

export interface AlertTopicPreference {
  topic: AlertTopic;
  channel: AlertTopicChannel;
  enabled: boolean;
}

/** The stored choices: what a shared Civic Card shows. */
export const CARD_SHARING_FLAGS = [
  'showName',
  'showPhoto',
  'showState',
  'showCounty',
  'showMunicipality',
  'showCongressionalDistrict',
  'showStateLegislativeDistrict',
  'showCountyCouncilDistrict',
  'showSchoolDistrict',
  'showRepresentatives',
] as const;
export type CardSharingFlag = (typeof CARD_SHARING_FLAGS)[number];
export type CardSharingFlags = Record<CardSharingFlag, boolean>;

/**
 * What a shared Civic Card shows. Street address, date of birth, email, phone, payment details and
 * credentials are never on it. showPlace and showDistricts are the older, coarse choices, derived
 * from the granular ones: true when any of their parts is shown.
 */
export interface CardSharingSettings extends CardSharingFlags {
  showPlace: boolean;
  showDistricts: boolean;
}

export const PLACE_FLAGS = ['showState', 'showCounty', 'showMunicipality'] as const satisfies readonly CardSharingFlag[];
export const DISTRICT_FLAGS = [
  'showCongressionalDistrict',
  'showStateLegislativeDistrict',
  'showCountyCouncilDistrict',
  'showSchoolDistrict',
] as const satisfies readonly CardSharingFlag[];

export const DEFAULT_CARD_SHARING_FLAGS: CardSharingFlags = {
  showName: false,
  showPhoto: false,
  showState: true,
  showCounty: true,
  showMunicipality: true,
  showCongressionalDistrict: true,
  showStateLegislativeDistrict: true,
  showCountyCouncilDistrict: true,
  showSchoolDistrict: true,
  showRepresentatives: false,
};

export function withDerivedSharing(flags: CardSharingFlags): CardSharingSettings {
  return {
    ...flags,
    showPlace: PLACE_FLAGS.some((flag) => flags[flag]),
    showDistricts: DISTRICT_FLAGS.some((flag) => flags[flag]),
  };
}

/** Owner-only privacy choices for the resident's own pages. */
export interface PrivacySettings {
  /** Whether the owner's own Civic Card shows their street address. A shared card never does. */
  showAddressOnCard: boolean;
}

export const DEFAULT_PRIVACY_SETTINGS: PrivacySettings = { showAddressOnCard: true };

export const DEFAULT_CARD_SHARING: CardSharingSettings = withDerivedSharing(DEFAULT_CARD_SHARING_FLAGS);

/**
 * Defaults for a topic and channel the resident has not set. Everything shows in the app.
 * Emergencies also go by email and push. SMS stays off until the resident turns it on.
 */
export function defaultAlertTopicEnabled(topic: AlertTopic, channel: AlertTopicChannel): boolean {
  if (channel === 'IN_APP') return true;
  if (channel === 'SMS') return false;
  return topic === 'EMERGENCY';
}

/** Every topic and channel, topic by topic, with the stored choice or the default. */
export function fillAlertTopicPreferences(rows: readonly AlertTopicPreference[]): AlertTopicPreference[] {
  const stored = new Map(rows.map((row) => [`${row.topic}:${row.channel}`, row.enabled]));
  return ALERT_TOPICS.flatMap((topic) =>
    ALERT_TOPIC_CHANNELS.map((channel) => ({
      topic,
      channel,
      enabled: stored.get(`${topic}:${channel}`) ?? defaultAlertTopicEnabled(topic, channel),
    })),
  );
}
