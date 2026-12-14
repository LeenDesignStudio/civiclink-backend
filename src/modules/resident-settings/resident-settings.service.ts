import { z } from 'zod';
import type { ServiceContext } from '../../graphql/context.js';
import { fromZod, NotFoundError } from '../../lib/errors.js';
import {
  ALERT_TOPIC_CHANNELS,
  ALERT_TOPICS,
  fillAlertTopicPreferences,
  type AlertTopicPreference,
  type CardSharingSettings,
} from './resident-settings.dto.js';
import type { ResidentSettingsStore } from './resident-settings.repo.js';

const saveAlertTopicsSchema = z
  .object({
    preferences: z
      .array(
        z
          .object({
            topic: z.enum(ALERT_TOPICS),
            channel: z.enum(ALERT_TOPIC_CHANNELS),
            enabled: z.boolean(),
          })
          .strict(),
      )
      .min(1)
      .max(ALERT_TOPICS.length * ALERT_TOPIC_CHANNELS.length),
  })
  .strict();

const cardSharingSchema = z
  .object({
    showName: z.boolean().optional(),
    showPlace: z.boolean().optional(),
    showDistricts: z.boolean().optional(),
  })
  .strict();

function parse<T>(schema: z.ZodType<T>, input: unknown): T {
  const result = schema.safeParse(input);
  if (!result.success) throw fromZod(result.error);
  return result.data;
}

export class ResidentSettingsService {
  constructor(private readonly deps: { store: ResidentSettingsStore }) {}

  /** Every topic and channel (9 x 4), with the resident's choice or the default. */
  async communityAlertPreferences(ctx: ServiceContext): Promise<AlertTopicPreference[]> {
    ctx.authz.require('self.notifications:manage');
    const userId = ctx.authz.requireResident({ active: true });
    return fillAlertTopicPreferences(await this.deps.store.alertTopicPreferences(userId));
  }

  /** Saves the listed topic and channel choices together; the rest are left as they were. */
  async updateCommunityAlertPreferences(ctx: ServiceContext, input: unknown): Promise<AlertTopicPreference[]> {
    ctx.authz.require('self.notifications:manage');
    const userId = ctx.authz.requireResident({ active: true });
    const parsed = parse(saveAlertTopicsSchema, input);
    // The last entry for a topic and channel wins, so a repeated pair is not an error.
    const byKey = new Map(parsed.preferences.map((row) => [`${row.topic}:${row.channel}`, row]));
    await this.deps.store.saveAlertTopicPreferences(userId, [...byKey.values()]);
    return fillAlertTopicPreferences(await this.deps.store.alertTopicPreferences(userId));
  }

  async cardSharing(ctx: ServiceContext): Promise<CardSharingSettings> {
    ctx.authz.require('self.profile:read');
    const userId = ctx.authz.requireResident();
    const settings = await this.deps.store.cardSharing(userId);
    if (!settings) throw new NotFoundError();
    return settings;
  }

  async updateCardSharing(ctx: ServiceContext, input: unknown): Promise<CardSharingSettings> {
    ctx.authz.require('self.profile:update');
    const userId = ctx.authz.requireResident({ active: true });
    const parsed = parse(cardSharingSchema, input);
    const patch: Partial<CardSharingSettings> = {};
    if (parsed.showName !== undefined) patch.showName = parsed.showName;
    if (parsed.showPlace !== undefined) patch.showPlace = parsed.showPlace;
    if (parsed.showDistricts !== undefined) patch.showDistricts = parsed.showDistricts;
    return this.deps.store.saveCardSharing(userId, patch);
  }
}
