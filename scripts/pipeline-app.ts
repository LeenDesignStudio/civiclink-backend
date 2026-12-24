import { readFileSync } from 'node:fs';
import { GovernmentStore } from '../src/modules/institutions/government-store.js';
import { createPrisma, postgresMessage, prisma, withTx } from '../src/db/prisma.js';
import { env } from '../src/config/env.js';
import { isAppError } from '../src/lib/errors.js';
import { AuditRepo } from '../src/modules/audit/audit.repo.js';
import { AuditService } from '../src/modules/audit/audit.service.js';
import {
  executePlan,
  formatCounts,
  parsePilotArgs,
  parseRunArgs,
  pipelineContext,
  planForCollector,
  planPilotRuns,
  runInput,
  type PilotScope,
} from '../src/modules/pipeline/cli.js';
import { parsePilotList, pilotListFromStateCounty } from '../src/modules/pipeline/pilot-list.js';
import { httpGet, httpHead } from '../src/modules/pipeline/http.js';
import { convertTigerZip } from '../src/modules/pipeline/ogr.js';
import { createRequestPacer } from '../src/modules/pipeline/pace.js';
import { PipelineRepo } from '../src/modules/pipeline/pipeline.repo.js';
import { PipelineService } from '../src/modules/pipeline/pipeline.service.js';
import type { SourceRow } from '../src/modules/pipeline/records.js';
import { civicLinkUserAgent } from '../src/modules/pipeline/types.js';

const db = createPrisma(env.DATABASE_URL, 120_000);

export async function runCollectorCli(argv: string[]): Promise<void> {
  const args = parseRunArgs(argv);
  const scope: PilotScope = { tigerYear: env.TIGER_YEAR };
  if (args.state) scope.state = args.state;
  if (args.county) scope.county = args.county;
  const store = new PipelineRepo(db);
  const sources = await store.listActiveSources();
  const plan = planForCollector(sources, args);
  await printPlan(plan, scope, args.dryRun);
}

export async function runPilotCli(argv: string[]): Promise<void> {
  const args = parsePilotArgs(argv);
  const list = args.listPath ? parsePilotList(readFileSync(args.listPath, 'utf8')) : pilotListFromStateCounty(args.state ?? '', args.county ?? '');
  const store = new PipelineRepo(db);
  const sources = await store.listActiveSources();
  const runs = planPilotRuns(sources, list).map((run) => ({ ...run, scope: { ...run.scope, tigerYear: env.TIGER_YEAR } }));
  const service = pipelineService();
  const ctx = pipelineContext();
  for (const run of runs) {
    const counts = args.dryRun
      ? await service.previewSource(ctx, runInput(run.source.id, run.scope))
      : await service.runSource(ctx, runInput(run.source.id, run.scope));
    const label = `${run.source.collectorKey ?? run.source.name} ${run.scope.state ?? ''}${run.scope.county ? ` ${run.scope.county}` : ''}`;
    process.stdout.write(`${formatCounts(label.trim(), counts, args.dryRun)}\n`);
  }
  if (!args.dryRun) {
    const marked = await store.markPilot(list);
    process.stdout.write(`pilot jurisdictions marked=${marked}\n`);
  }
}

function pipelineService(): PipelineService {
  return new PipelineService({
    store: new PipelineRepo(db),
    fetch: { get: httpGet, head: httpHead },
    audit: new AuditService(new AuditRepo(db)),
    userAgent: civicLinkUserAgent(env.CONTACT_INBOX),
    pace: createRequestPacer(1000),
    convertZip: convertTigerZip,
    withTx: (fn) => withTx((tx) => fn(tx), { client: db }),
    afterRun: () => new GovernmentStore(db).afterPipelineRun(new Date()),
  });
}

async function printPlan(plan: SourceRow[], scope: PilotScope, dryRun: boolean): Promise<void> {
  const service = pipelineService();
  const ctx = pipelineContext();
  const lines = await executePlan({
    plan,
    scope,
    dryRun,
    run: (sourceId, next) => service.runSource(ctx, runInput(sourceId, next)),
    preview: (sourceId, next) => service.previewSource(ctx, runInput(sourceId, next)),
  });
  for (const line of lines) process.stdout.write(`${line}\n`);
}

export async function closePipelineCli(): Promise<void> {
  await db.$disconnect();
  await prisma.$disconnect();
}

export function reportCliError(err: unknown): void {
  if (isAppError(err)) {
    const detail = err.code === 'INTERNAL' ? postgresMessage(err) : undefined;
    process.stderr.write(detail ? `${err.message} ${detail}\n` : `${err.message}\n`);
    return;
  }
  if (err instanceof Error && !/postgres|password|secret|token/i.test(err.message)) {
    process.stderr.write(`${err.message}\n`);
    return;
  }
  process.stderr.write('Pipeline run failed.\n');
}
