import 'dotenv/config';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { prisma } from '../src/db/prisma.js';
import { parseGovernmentFile } from '../src/modules/institutions/government-catalog.js';
import { GovernmentStore } from '../src/modules/institutions/government-store.js';
import { ElectionStore, parseElectionFile } from '../src/modules/districts/election-catalog.js';

/**
 * Loads data/government/*.json (institutions, curated offices and holders, special-district areas),
 * moves district seats onto loaded districts, links every office to one institution, and promotes
 * terms whose start has passed. Safe to run repeatedly.
 */
async function main(): Promise<void> {
  const folder = path.join(process.cwd(), 'data', 'government');
  const names = (await readdir(folder)).filter((name) => name.endsWith('.json')).sort();
  // Federal and state first: later files link to jurisdictions and people they create.
  const order = (name: string): number => (name.startsWith('federal') ? 0 : name.endsWith('-state.json') ? 1 : 2);
  names.sort((a, b) => order(a) - order(b) || a.localeCompare(b));
  const files = [];
  for (const name of names) {
    const raw = JSON.parse(await readFile(path.join(folder, name), 'utf8')) as unknown;
    files.push(parseGovernmentFile(raw, name));
  }
  const store = new GovernmentStore(prisma);
  const report = await store.seed(files, new Date());
  // Boundary editions: note what each sitting holder was elected on, then apply any plan now due.
  const termBoundaries = await store.recordTermBoundaries();
  const promotedVersions = await store.promoteBoundaryVersions(new Date());
  process.stdout.write(`${JSON.stringify({ ...report, termBoundaries, promotedVersions }, null, 2)}\n`);
  if (report.unlinked > 0) process.exitCode = 1;

  // Election authorities, next elections, published term dates and party labels.
  const electionFolder = path.join(process.cwd(), 'data', 'elections');
  const electionFiles = [];
  for (const name of (await readdir(electionFolder)).filter((file) => file.endsWith('.json')).sort()) {
    electionFiles.push(parseElectionFile(JSON.parse(await readFile(path.join(electionFolder, name), 'utf8')) as unknown, name));
  }
  const elections = await new ElectionStore(prisma).seed(electionFiles, new Date());
  process.stdout.write(`${JSON.stringify(elections, null, 2)}\n`);
  if (elections.unmatchedSelectors.length > 0) process.exitCode = 1;
}

main()
  .catch((err: unknown) => {
    process.stderr.write(`${err instanceof Error ? (err.stack ?? err.message) : String(err)}\n`);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
