import type { PrismaClient } from '../../generated/prisma/client.js';
import { defaultHelpTopics } from './help.rules.js';

/**
 * Writes the default "Who can help me?" mapping for every active office. Rows staff already have
 * (same topic and office) are left alone, so curated sort orders survive a re-run. Returns the
 * number of rows added.
 */
export async function seedDefaultHelpTopics(db: PrismaClient): Promise<number> {
  const offices = await db.office.findMany({
    where: { status: 'ACTIVE', jurisdiction: { status: 'ACTIVE' } },
    select: { id: true, name: true, jurisdictionId: true, jurisdiction: { select: { type: true } } },
  });
  const rows = offices.flatMap((office) =>
    defaultHelpTopics(office).map(({ topic, sortOrder }) => ({
      topic,
      sortOrder,
      officeId: office.id,
      jurisdictionId: office.jurisdictionId,
    })),
  );
  let added = 0;
  for (let start = 0; start < rows.length; start += 1000) {
    const result = await db.helpTopicOffice.createMany({ data: rows.slice(start, start + 1000), skipDuplicates: true });
    added += result.count;
  }
  return added;
}
