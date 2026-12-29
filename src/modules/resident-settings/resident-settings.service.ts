import { z } from 'zod';
import type { ServiceContext } from '../../graphql/context.js';
import { fromZod, NotFoundError } from '../../lib/errors.js';
import {
  ALERT_TOPIC_CHANNELS,
  ALERT_TOPICS,
  CARD_SHARING_FLAGS,
  DISTRICT_FLAGS,
  fillAlertTopicPreferences,
  PLACE_FLAGS,
  withDerivedSharing,
  type AlertTopicPreference,
  type CardSharingFlag,
  type CardSharingFlags,
  type CardSharingSettings,
  type PrivacySettings,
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
    ...(Object.fromEntries(CARD_SHARING_FLAGS.map((flag) => [flag, z.boolean().optional()])) as Record<
      CardSharingFlag,
      z.ZodOptional<z.ZodBoolean>
    >),
    showPlace: z.boolean().optional(),
    showDistricts: z.boolean().optional(),
  })
  .strict();

const privacySchema = z
  .object({
    showAddressOnCard: z.boolean().optional(),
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
    const flags = await this.deps.store.cardSharing(userId);
    if (!flags) throw new NotFoundError();
    return withDerivedSharing(flags);
  }

  /**
   * Fields left out keep their value. The older showPlace and showDistricts set all of their parts
   * (state, county and municipality; the four district kinds); a granular field given in the same
   * call wins over them.
   */
  async updateCardSharing(ctx: ServiceContext, input: unknown): Promise<CardSharingSettings> {
    ctx.authz.require('self.profile:update');
    const userId = ctx.authz.requireResident({ active: true });
    const parsed = parse(cardSharingSchema, input);
    const patch: Partial<CardSharingFlags> = {};
    if (parsed.showPlace !== undefined) for (const flag of PLACE_FLAGS) patch[flag] = parsed.showPlace;
    if (parsed.showDistricts !== undefined)
      for (const flag of DISTRICT_FLAGS) patch[flag] = parsed.showDistricts;
    for (const flag of CARD_SHARING_FLAGS) {
      const value = (parsed as Partial<Record<CardSharingFlag, boolean>>)[flag];
      if (value !== undefined) patch[flag] = value;
    }
    return withDerivedSharing(await this.deps.store.saveCardSharing(userId, patch));
  }

  async privacySettings(ctx: ServiceContext): Promise<PrivacySettings> {
    ctx.authz.require('self.profile:read');
    const userId = ctx.authz.requireResident();
    const settings = await this.deps.store.privacySettings(userId);
    if (!settings) throw new NotFoundError();
    return settings;
  }

  /** Fields left out keep their value. */
  async updatePrivacySettings(ctx: ServiceContext, input: unknown): Promise<PrivacySettings> {
    ctx.authz.require('self.profile:update');
    const userId = ctx.authz.requireResident({ active: true });
    const parsed = parse(privacySchema, input);
    const patch: Partial<PrivacySettings> = {};
    if (parsed.showAddressOnCard !== undefined) patch.showAddressOnCard = parsed.showAddressOnCard;
    return this.deps.store.savePrivacySettings(userId, patch);
  }

}
