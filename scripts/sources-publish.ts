import 'dotenv/config';
import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

/**
 * Publish a county's page sources (its council, its school board) in one step, as on a fresh server:
 *
 *   pnpm sources:publish --state MD --county Montgomery --admin you@example.com
 *
 * 1. Registers every source in data/page-sources (pnpm db:seed:sources).
 * 2. Reads the county's pages (pnpm pipeline:run page.directory --state MD --county Montgomery).
 * 3. Accepts what was read for each of the county's sources (pnpm sources:decide ... --accept),
 *    recorded in the audit log under the named admin.
 */

function flag(argv: string[], name: string): string | undefined {
  const at = argv.indexOf(name);
  return at >= 0 ? argv[at + 1] : undefined;
}

/** Runs a step, trying again after a pause when it fails: county sites sometimes do not answer. */
function run(label: string, script: string, args: string[], attempts = 1): void {
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    process.stdout.write(`\n== ${label}${attempt > 1 ? ` (attempt ${attempt} of ${attempts})` : ''}\n`);
    const result = spawnSync('npx', ['tsx', script, ...args], { stdio: 'inherit' });
    if (result.status === 0) return;
    if (attempt < attempts) spawnSync('sleep', ['30']);
  }
  throw new Error(`${label} failed. Nothing after it was run.`);
}

/** Source names in data/page-sources whose config is for this state and county. */
export function countySources(dir: string, state: string, county: string): string[] {
  return readdirSync(dir)
    .filter((name) => name.endsWith('.json'))
    .sort()
    .flatMap((name) => {
      const file = JSON.parse(readFileSync(path.join(dir, name), 'utf8')) as {
        name?: string;
        config?: { state?: string; county?: string };
      };
      const sameState = file.config?.state?.toUpperCase() === state.toUpperCase();
      const sameCounty = file.config?.county?.toLowerCase() === county.toLowerCase();
      return file.name && sameState && sameCounty ? [file.name] : [];
    });
}

function main(argv: string[]): void {
  const state = flag(argv, '--state');
  const county = flag(argv, '--county');
  const admin = flag(argv, '--admin');
  if (!state || !county || !admin) {
    throw new Error('Usage: pnpm sources:publish --state MD --county Montgomery --admin <admin email>');
  }
  const names = countySources(path.join(process.cwd(), 'data', 'page-sources'), state, county);
  if (names.length === 0) throw new Error(`No page sources in data/page-sources for ${county}, ${state}.`);

  run('Register page sources', 'scripts/seed-sources.ts', []);
  run(`Read ${county}, ${state} pages`, 'scripts/pipeline-run.ts', ['page.directory', '--state', state, '--county', county], 3);
  for (const name of names) {
    run(`Accept ${name}`, 'scripts/sources-decide.ts', [name, '--admin', admin, '--accept']);
  }
  process.stdout.write(`\nPublished: ${names.join(', ')}\n`);
}

try {
  main(process.argv.slice(2));
} catch (err: unknown) {
  process.stderr.write(`${err instanceof Error ? err.message : 'sources:publish failed'}\n`);
  process.exitCode = 1;
}
