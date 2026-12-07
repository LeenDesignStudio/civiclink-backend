import type { Prisma } from '../../generated/prisma/client.js';
import { dbCall, type Db } from '../../db/prisma.js';
import type { Tx } from '../../auth/tx.js';
import type { CmsStore } from './cms.service.js';

export class CmsRepo implements CmsStore {
  constructor(private readonly db: Db) {}

  private use(tx: Tx): Db {
    if (tx && typeof tx === 'object' && 'cmsPage' in tx) return tx as Db;
    return this.db;
  }

  async find(key: string): Promise<{ document: unknown } | null> {
    const row = await dbCall(() =>
      this.db.cmsPage.findUnique({ where: { key }, select: { document: true } }),
    );
    return row ? { document: row.document } : null;
  }

  async save(
    tx: Tx,
    input: { id: string; key: string; document: Prisma.InputJsonValue; updatedBy: string },
  ): Promise<void> {
    await dbCall(() =>
      this.use(tx).cmsPage.upsert({
        where: { key: input.key },
        create: {
          id: input.id,
          key: input.key,
          document: input.document,
          updatedBy: input.updatedBy,
        },
        update: { document: input.document, updatedBy: input.updatedBy },
        select: { id: true },
      }),
    );
  }
}
