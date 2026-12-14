import { dbCall, withTx, type Db } from '../../db/prisma.js';
import type { PrismaClient } from '../../generated/prisma/client.js';
import type { AlertTopicPreference, CardSharingSettings } from './resident-settings.dto.js';

export interface ResidentSettingsStore {
  alertTopicPreferences(userId: string): Promise<AlertTopicPreference[]>;
  /** Saves every row in one transaction. Topics and channels not listed keep their value. */
  saveAlertTopicPreferences(userId: string, rows: AlertTopicPreference[]): Promise<void>;
  cardSharing(userId: string): Promise<CardSharingSettings | null>;
  saveCardSharing(userId: string, patch: Partial<CardSharingSettings>): Promise<CardSharingSettings>;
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

  async cardSharing(userId: string): Promise<CardSharingSettings | null> {
    const row = await dbCall(() =>
      this.db.user.findUnique({
        where: { id: userId },
        select: { shareShowName: true, shareShowPlace: true, shareShowDistricts: true },
      }),
    );
    return row ? toSettings(row) : null;
  }

  async saveCardSharing(userId: string, patch: Partial<CardSharingSettings>): Promise<CardSharingSettings> {
    const row = await dbCall(() =>
      this.db.user.update({
        where: { id: userId },
        data: {
          ...(patch.showName !== undefined ? { shareShowName: patch.showName } : {}),
          ...(patch.showPlace !== undefined ? { shareShowPlace: patch.showPlace } : {}),
          ...(patch.showDistricts !== undefined ? { shareShowDistricts: patch.showDistricts } : {}),
        },
        select: { shareShowName: true, shareShowPlace: true, shareShowDistricts: true },
      }),
    );
    return toSettings(row);
  }
}

function toSettings(row: { shareShowName: boolean; shareShowPlace: boolean; shareShowDistricts: boolean }): CardSharingSettings {
  return { showName: row.shareShowName, showPlace: row.shareShowPlace, showDistricts: row.shareShowDistricts };
}
