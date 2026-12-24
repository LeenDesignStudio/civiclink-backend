import 'dotenv/config';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { prisma } from '../src/db/prisma.js';
import {
  BoundaryLayerStore,
  boundaryLayerSchema,
  groupMunicipalities,
  readLayer,
} from '../src/modules/districts/boundary-layers.js';

/**
 * Refreshes place boundaries from the layers in data/boundary-layers/ (the Maryland Department of
 * Planning municipal layer). Run after the TIGER load; safe to repeat.
 */
async function get(url: string): Promise<unknown> {
  const response = await fetch(url, {
    headers: { 'user-agent': 'CivicLink boundary loader', accept: 'application/geo+json,application/json' },
    signal: AbortSignal.timeout(120_000),
  });
  if (!response.ok) throw new Error(`Layer returned HTTP ${response.status}.`);
  return response.json();
}

async function main(): Promise<void> {
  const folder = path.join(process.cwd(), 'data', 'boundary-layers');
  const store = new BoundaryLayerStore(prisma);
  let failed = false;
  for (const file of (await readdir(folder)).filter((name) => name.endsWith('.json')).sort()) {
    const layer = boundaryLayerSchema.parse(JSON.parse(await readFile(path.join(folder, file), 'utf8')));
    const shapes = groupMunicipalities(await readLayer(layer, get), layer.undatedOnOrBefore);
    const report = await store.applyMunicipalities(layer, shapes, new Date());
    process.stdout.write(`${file}: ${JSON.stringify(report, null, 2)}\n`);
    if (report.unmatched.length > 0) failed = true;
  }
  if (failed) process.exitCode = 1;
}

main()
  .catch((err: unknown) => {
    process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
