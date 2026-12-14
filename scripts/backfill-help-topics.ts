import 'dotenv/config';
import { prisma } from '../src/db/prisma.js';
import { seedDefaultHelpTopics } from '../src/modules/help/help.seed.js';

/** Fills "Who can help me?" topics for offices loaded since the last run. Safe to re-run. */
seedDefaultHelpTopics(prisma)
  .then((added) => console.log(`Added ${added} help topic row(s).`))
  .catch((err: unknown) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
