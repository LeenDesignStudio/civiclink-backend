import { dbCall, withTx, type Db } from '../../db/prisma.js';
import type { PrismaClient } from '../../generated/prisma/client.js';
import {
  CARD_SHARING_FLAGS,
  type AlertTopicPreference,
  type CardSharingFlag,
  type CardSharingFlags,
  type PrivacySettings,
} from './resident-settings.dto.js';

export interface ResidentSettingsStore {
  alertTopicPreferences(userId: string): Promise<AlertTopicPreference[]>;
  /** Saves every row in one transaction. Topics and channels not listed keep their value. */
  saveAlertTopicPreferences(userId: string, rows: AlertTopicPreference[]): Promise<void>;
  cardSharing(userId: string): Promise<CardSharingFlags | null>;
  saveCardSharing(userId: string, patch: Partial<CardSharingFlags>): Promise<CardSharingFlags>;
  privacySettings(userId: string): Promise<PrivacySettings | null>;
  savePrivacySettings(userId: string, patch: Partial<PrivacySettings>): Promise<PrivacySettings>;
}

export class ResidentSettingsRepo implements ResidentSettingsStore {
  constructor(private readonly db: Db) {}

  alertTopicPreferences(userId: string): Promise<AlertTopicPreference[]> {
    return dbCall(() =>
      this.db.alertTopicPreference.findMany({
        where: { userId },
        select: { topic: true, channel: true, enabled: true },
      }),
    );
  }

  async saveAlertTopicPreferences(userId: string, rows: AlertTopicPreference[]): Promise<void> {
    const write = async (tx: Db): Promise<void> => {
      for (const row of rows) {
        await tx.alertTopicPreference.upsert({
          where: { userId_topic_channel: { userId, topic: row.topic, channel: row.channel } },
          create: { userId, topic: row.topic, channel: row.channel, enabled: row.enabled },
          update: { enabled: row.enabled },
        });
      }
    };
    if ('$transaction' in this.db) {
      await withTx(write, { client: this.db as PrismaClient });
      return;
    }
    await dbCall(() => write(this.db));
  }

  async cardSharing(userId: string): Promise<CardSharingFlags | null> {
    const row = await dbCall(() =>
      this.db.user.findUnique({ where: { id: userId }, select: SHARING_SELECT }),
    );
    return row ? sharingFromRow(row) : null;
  }

  async saveCardSharing(userId: string, patch: Partial<CardSharingFlags>): Promise<CardSharingFlags> {
    const data: Partial<Record<SharingColumn, boolean>> = {};
    for (const flag of CARD_SHARING_FLAGS) {
      const value = patch[flag];
      if (value !== undefined) data[SHARING_COLUMNS[flag]] = value;
    }
    const row = await dbCall(() =>
      this.db.user.update({ where: { id: userId }, data, select: SHARING_SELECT }),
    );
    return sharingFromRow(row);
  }

  async privacySettings(userId: string): Promise<PrivacySettings | null> {
    const row = await dbCall(() =>
      this.db.user.findUnique({ where: { id: userId }, select: { privacyShowAddressOnCard: true } }),
    );
    return row ? { showAddressOnCard: row.privacyShowAddressOnCard } : null;
  }

  async savePrivacySettings(userId: string, patch: Partial<PrivacySettings>): Promise<PrivacySettings> {
    const row = await dbCall(() =>
      this.db.user.update({
        where: { id: userId },
        data: {
          ...(patch.showAddressOnCard !== undefined ? { privacyShowAddressOnCard: patch.showAddressOnCard } : {}),
        },
        select: { privacyShowAddressOnCard: true },
      }),
    );
    return { showAddressOnCard: row.privacyShowAddressOnCard };
  }
}

/** Card sharing choice to its users column (Prisma field). */
export const SHARING_COLUMNS = {
  showName: 'shareShowName',
  showPhoto: 'shareShowPhoto',
  showState: 'shareShowState',
  showCounty: 'shareShowCounty',
  showMunicipality: 'shareShowMunicipality',
  showCongressionalDistrict: 'shareShowCongressionalDistrict',
  showStateLegislativeDistrict: 'shareShowStateLegislativeDistrict',
  showCountyCouncilDistrict: 'shareShowCountyCouncilDistrict',
  showSchoolDistrict: 'shareShowSchoolDistrict',
  showRepresentatives: 'shareShowRepresentatives',
} as const satisfies Record<CardSharingFlag, string>;
type SharingColumn = (typeof SHARING_COLUMNS)[CardSharingFlag];

export const SHARING_SELECT = Object.fromEntries(
  Object.values(SHARING_COLUMNS).map((column) => [column, true]),
) as Record<SharingColumn, true>;

export function sharingFromRow(row: Record<SharingColumn, boolean>): CardSharingFlags {
  return Object.fromEntries(
    CARD_SHARING_FLAGS.map((flag) => [flag, row[SHARING_COLUMNS[flag]]]),
  ) as CardSharingFlags;
}
