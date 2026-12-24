import 'dotenv/config';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { Prisma } from '../src/generated/prisma/client.js';
import { prisma } from '../src/db/prisma.js';
import { env } from '../src/config/env.js';
import {
  parseBoundarySourceFile,
  parsePageSourceFile,
  sourceCatalog,
  type SourceSeed,
} from '../src/modules/pipeline/source-catalog.js';

async function main(): Promise<void> {
  const seeds = [
    ...sourceCatalog(env.TIGER_YEAR),
    ...(await fileSeeds('page-sources', parsePageSourceFile)),
    ...(await fileSeeds('boundary-sources', parseBoundarySourceFile)),
  ];
  const names = new Set<string>();
  const collectorCounts = new Map<string, number>();
  for (const seed of seeds) {
    collectorCounts.set(seed.collectorKey, (collectorCounts.get(seed.collectorKey) ?? 0) + 1);
  }
  for (const seed of seeds) {
    if (names.has(seed.name)) throw new Error(`Duplicate source name: ${seed.name}`);
    names.add(seed.name);
    await upsertSeed(seed, collectorCounts.get(seed.collectorKey) === 1);
    process.stdout.write(`upserted ${seed.name}\n`);
  }
}

async function fileSeeds(
  folder: string,
  parse: (text: string, filename: string) => SourceSeed,
): Promise<SourceSeed[]> {
  const dir = path.join(process.cwd(), 'data', folder);
  let names: string[];
  try {
    names = await readdir(dir);
  } catch {
    return [];
  }
  const seeds: SourceSeed[] = [];
  for (const name of names.filter((item) => item.endsWith('.json')).sort()) {
    const text = await readFile(path.join(dir, name), 'utf8');
    seeds.push(parse(text, name));
  }
  return seeds;
}

async function upsertSeed(seed: SourceSeed, renameByCollectorKey: boolean): Promise<void> {
  const data = {
    publisher: seed.publisher,
    url: seed.url,
    termsUrl: seed.termsUrl,
    method: seed.method,
    schedule: seed.schedule,
    freshnessDays: seed.freshnessDays,
    levels: seed.levels,
    collectorKey: seed.collectorKey,
    config: seed.config as Prisma.InputJsonValue,
    active: true,
  };
  // page.directory and arcgis.boundaries are shared by several sources, so those
  // rows must be matched by name. A unique collector key can still rename a source.
  const byName = await prisma.source.findUnique({ where: { name: seed.name }, select: { id: true } });
  if (byName) {
    await prisma.source.update({
      where: { id: byName.id },
      data,
    });
    return;
  }
  if (renameByCollectorKey) {
    const byKey = await prisma.source.findFirst({
      where: { collectorKey: seed.collectorKey },
      select: { id: true },
    });
    if (byKey) {
      await prisma.source.update({
        where: { id: byKey.id },
        data: { name: seed.name, ...data },
      });
      return;
    }
  }
  await prisma.source.create({
    data: { name: seed.name, ...data },
  });
}

main()
  .then(async () => {
    await prisma.$disconnect();
  })
  .catch(async (error: unknown) => {
    process.stderr.write('seed sources failed\n');
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    await prisma.$disconnect();
    process.exit(1);
  });
