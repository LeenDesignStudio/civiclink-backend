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

/** What a shared Civic Card shows. Street address, email and phone are never on it. */
export interface CardSharingSettings {
  showName: boolean;
  showPlace: boolean;
  showDistricts: boolean;
}

export const DEFAULT_CARD_SHARING: CardSharingSettings = {
  showName: false,
  showPlace: true,
  showDistricts: true,
};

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
