import 'dotenv/config';
import { Authz } from '../src/authz/authz.js';
import { env } from '../src/config/env.js';
import { createPrisma, withTx } from '../src/db/prisma.js';
import type { ServiceContext } from '../src/graphql/context.js';
import { AuditRepo } from '../src/modules/audit/audit.repo.js';
import { AuditService } from '../src/modules/audit/audit.service.js';
import { PipelineRepo } from '../src/modules/pipeline/pipeline.repo.js';
import { SourcesService } from '../src/modules/sources/sources.service.js';
import { systemClock } from '../src/lib/clock.js';
import { DashboardRepo } from '../src/modules/sources/dashboard.repo.js';
import { DashboardService } from '../src/modules/sources/dashboard.js';

/**
 * Review a page source's pending changes from the terminal, for when no review screen is available.
 *
 *   pnpm sources:decide "Montgomery County Council" --admin you@example.com            list them
 *   pnpm sources:decide "Montgomery County Council" --admin you@example.com --accept   accept them all
 *
 * Decisions are recorded in the audit log under the named admin, as if made in the dashboard.
 */
const db = createPrisma(env.DATABASE_URL, 60_000);

async function main(argv: string[]): Promise<void> {
  const accept = argv.includes('--accept');
  const reject = argv.includes('--reject');
  const adminAt = argv.indexOf('--admin');
  const email = adminAt >= 0 ? argv[adminAt + 1] : undefined;
  const name = argv.find((arg, index) => !arg.startsWith('--') && index !== adminAt + 1);
  if (!name || !email || (accept && reject)) {
    throw new Error('Usage: pnpm sources:decide "<source name>" --admin <admin email> [--accept | --reject]');
  }
  const admin = await db.adminUser.findUnique({ where: { email }, select: { id: true, role: true, status: true } });
  if (!admin || admin.status === 'DEACTIVATED') throw new Error(`No usable admin account for ${email}.`);
  const source = await db.source.findUnique({ where: { name }, select: { id: true } });
  if (!source) throw new Error(`No source named "${name}".`);

  const ctx: ServiceContext = {
    requestId: 'sources.decide.cli',
    principal: { kind: 'admin', adminId: admin.id, role: admin.role, sessionId: 'cli' },
    authz: new Authz({ kind: 'admin', adminId: admin.id, role: admin.role, sessionId: 'cli' }),
    ipHash: 'cli',
  };
  const service = new SourcesService({
    store: new PipelineRepo(db),
    audit: new AuditService(new AuditRepo(db)),
    enqueue: { enqueue: () => Promise.resolve() },
    dashboard: new DashboardService(new DashboardRepo(db), systemClock),
    withTx: (fn) => withTx((tx) => fn(tx), { client: db }),
  });
  const pending = await service.pendingSourceChanges(ctx, { sourceId: source.id, decision: 'PENDING', first: 100 });
  for (const change of pending) process.stdout.write(`${change.id}  ${summary(change.newValue)}\n`);
  if (!accept && !reject) {
    process.stdout.write(`${pending.length} pending. Add --accept or --reject to decide them all.\n`);
    return;
  }
  const decision = accept ? 'ACCEPTED' : 'REJECTED';
  for (const change of pending) await service.decideSourceChange(ctx, { id: change.id, decision });
  process.stdout.write(`${decision.toLowerCase()} ${pending.length}\n`);
}

function summary(raw: string | null): string {
  try {
    const value = JSON.parse(raw ?? '') as { officeName?: string; fullName?: string };
    return `${value.officeName ?? '?'} | ${value.fullName ?? '?'}`;
  } catch {
    return raw ?? '';
  }
}

main(process.argv.slice(2))
  .catch((err: unknown) => {
    process.stderr.write(`${err instanceof Error ? err.message : 'sources:decide failed'}\n`);
    process.exitCode = 1;
  })
  .finally(() => {
    void db.$disconnect();
  });
