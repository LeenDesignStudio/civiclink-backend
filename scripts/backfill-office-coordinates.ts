import 'dotenv/config';
import { Authz, systemPrincipal } from '../src/authz/authz.js';
import { env } from '../src/config/env.js';
import { prisma } from '../src/db/prisma.js';
import type { ServiceContext } from '../src/graphql/context.js';
import { systemClock } from '../src/lib/clock.js';
import { createGoogleGeocoder } from '../src/modules/lookup/clients/geocoder.js';
import { OfficeGeocodingRepo } from '../src/modules/office-geocoding/office-geocoding.repo.js';
import { OfficeGeocodingService, type GeocodeRunResult } from '../src/modules/office-geocoding/office-geocoding.service.js';
import { createRequestPacer } from '../src/modules/pipeline/pace.js';

/**
 * One-time fill of map points for office addresses that have none. Safe to re-run: only addresses
 * never geocoded are sent, a building shared by several offices is geocoded once, and calls are
 * paced (default 200 ms apart; override with --interval-ms=N). Prints counts, never addresses.
 */
async function main(): Promise<void> {
  const flag = process.argv.find((arg) => arg.startsWith('--interval-ms='));
  const intervalMs = flag ? Math.max(20, Number(flag.split('=')[1]) || 200) : 200;
  const principal = systemPrincipal('backfill.office-coordinates');
  const ctx: ServiceContext = { requestId: 'backfill-office-coordinates', principal, authz: new Authz(principal), ipHash: 'system' };
  const pacer = createRequestPacer(intervalMs);
  const service = new OfficeGeocodingService({
    store: new OfficeGeocodingRepo(prisma),
    geocoder: createGoogleGeocoder(env.GOOGLE_MAPS_API_KEY),
    clock: systemClock,
    pace: () => pacer.wait(),
  });
  const total: GeocodeRunResult = { checked: 0, located: 0, reused: 0, unmatched: 0, deferred: 0, requests: 0 };
  for (;;) {
    const run = await service.geocodePending(ctx, { limit: 500 });
    for (const key of Object.keys(total) as (keyof GeocodeRunResult)[]) total[key] += run[key];
    console.log(
      `batch: ${run.checked} checked, ${run.located} located, ${run.reused} reused, ${run.unmatched} unmatched, ${run.deferred} deferred (${run.requests} requests)`,
    );
    if (run.deferred > 0) {
      console.error('The geocoder is unavailable (outage, quota or key). Stopped; re-run later to continue.');
      process.exitCode = 1;
      break;
    }
    if (run.checked === 0) break;
  }
  console.log(
    `done: ${total.located} located, ${total.reused} reused from the same building, ${total.unmatched} unmatched, ${total.requests} geocoder requests.`,
  );
}

main()
  .catch((err: unknown) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
