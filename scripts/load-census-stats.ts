import 'dotenv/config';
import { prisma } from '../src/db/prisma.js';
import {
  ACS_LAYERS,
  ACS_YEAR,
  CensusStatsStore,
  GAZETTEER_LAYERS,
  GAZETTEER_YEAR,
  acsUrl,
  gazetteerUrl,
  parseAcs,
  parseGazetteer,
  unzipSingle,
} from '../src/modules/districts/census-stats.js';
import { stateFips } from '../src/modules/pipeline/tiger.js';

/**
 * Loads Census land area (Gazetteer files) for congressional and state legislative districts,
 * counties, municipalities and school districts, and their population (ACS 5-year) when
 * CENSUS_API_KEY is set. Safe to repeat.
 */
const USER_AGENT = 'CivicLink boundary loader';

async function download(url: string): Promise<Response> {
  const response = await fetch(url, { headers: { 'user-agent': USER_AGENT }, signal: AbortSignal.timeout(180_000), redirect: 'manual' });
  if (response.status !== 200) throw new Error(`Census returned HTTP ${response.status} for ${new URL(url).pathname}.`);
  return response;
}

async function main(): Promise<void> {
  const store = new CensusStatsStore(prisma);
  const now = new Date();
  const report: Record<string, number | string> = {};
  for (const layer of GAZETTEER_LAYERS) {
    const url = gazetteerUrl(layer);
    const zip = Buffer.from(await (await download(url)).arrayBuffer());
    const areas = parseGazetteer(unzipSingle(zip).toString('utf8'));
    report[`area:${layer.types.join(',')}`] = await store.writeAreas(layer.types, areas, url, GAZETTEER_YEAR, now);
  }

  const key = process.env.CENSUS_API_KEY?.trim();
  if (!key) {
    report.population = 'skipped: set CENSUS_API_KEY (free from https://api.census.gov/data/key_signup.html)';
  } else {
    // The stored link is the public table page, never the API URL (it would carry the key).
    const tableUrl = `https://data.census.gov/table/ACSDT5Y${ACS_YEAR}.B01003`;
    for (const layer of ACS_LAYERS) {
      let matched = 0;
      for (const state of await store.statesWithPlaces()) {
        let fips: string;
        try {
          fips = stateFips(state);
        } catch {
          continue;
        }
        const response = await fetch(acsUrl(layer, fips, key), { headers: { 'user-agent': USER_AGENT }, signal: AbortSignal.timeout(60_000), redirect: 'manual' });
        // 204: Census has no such geography in the state (DC has no legislative districts).
        if (response.status === 204) continue;
        if (response.status !== 200) throw new Error(`Census API returned HTTP ${response.status}; check CENSUS_API_KEY.`);
        matched += await store.writePopulation(layer.types, parseAcs(await response.json(), layer), tableUrl, now);
      }
      report[`population:${layer.types.join(',')}`] = matched;
    }
  }
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
}

main()
  .catch((error: unknown) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
