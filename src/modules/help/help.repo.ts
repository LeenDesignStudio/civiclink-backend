import { dbCall, type Db } from '../../db/prisma.js';
import type { HelpTopic } from './help.rules.js';

export interface HelpTopicRow {
  topic: HelpTopic;
  officeId: string;
  sortOrder: number;
}

export interface HelpStore {
  /** Mapped offices of these jurisdictions that are still active, for one topic or all. */
  officesFor(jurisdictionIds: string[], topic: HelpTopic | null): Promise<HelpTopicRow[]>;
}

export class HelpRepo implements HelpStore {
  constructor(private readonly db: Db) {}

  officesFor(jurisdictionIds: string[], topic: HelpTopic | null): Promise<HelpTopicRow[]> {
    if (jurisdictionIds.length === 0) return Promise.resolve([]);
    return dbCall(() =>
      this.db.helpTopicOffice.findMany({
        where: {
          jurisdictionId: { in: jurisdictionIds },
          ...(topic ? { topic } : {}),
          office: { status: 'ACTIVE' },
        },
        orderBy: [{ topic: 'asc' }, { sortOrder: 'asc' }, { officeId: 'asc' }],
        select: { topic: true, officeId: true, sortOrder: true },
      }),
    );
  }
}
