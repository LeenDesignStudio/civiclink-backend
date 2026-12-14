import 'dotenv/config';
import { prisma } from '../src/db/prisma.js';

/**
 * Explains the "USA at a Glance" coverage counts: which of the 50 states lack a state record,
 * a Governor office, two U.S. Senator offices, or the House districts the 2020 apportionment gives
 * them. Read-only. Run with `pnpm glance:check` against the database whose numbers look wrong.
 */

/** House seats per state from the 2020 apportionment (in force for the 2022–2030 elections). */
const APPORTIONMENT: Readonly<Record<string, number>> = {
  AL: 7, AK: 1, AZ: 9, AR: 4, CA: 52, CO: 8, CT: 5, DE: 1, FL: 28, GA: 14, HI: 2, ID: 2, IL: 17,
  IN: 9, IA: 4, KS: 4, KY: 6, LA: 6, ME: 2, MD: 8, MA: 9, MI: 13, MN: 8, MS: 4, MO: 8, MT: 2,
  NE: 3, NV: 4, NH: 2, NJ: 12, NM: 3, NY: 26, NC: 14, ND: 1, OH: 15, OK: 5, OR: 6, PA: 17, RI: 2,
  SC: 7, SD: 1, TN: 9, TX: 38, UT: 4, VT: 1, VA: 11, WA: 10, WV: 2, WI: 8, WY: 1,
};

interface StateRow {
  state: string;
  status: string;
}

async function main(): Promise<void> {
  const states = await prisma.$queryRaw<StateRow[]>`
    SELECT state, status::text AS status FROM jurisdictions WHERE type = 'STATE' AND state IS NOT NULL
  `;
  const governors = await prisma.$queryRaw<Array<{ state: string; office_status: string; jur_status: string }>>`
    SELECT jr.state, o.status::text AS office_status, jr.status::text AS jur_status
    FROM offices o JOIN jurisdictions jr ON jr.id = o.jurisdiction_id
    WHERE jr.type = 'STATE' AND lower(o.name) = 'governor'
  `;
  const senators = await prisma.$queryRaw<Array<{ state: string; active: number; total: number }>>`
    SELECT jr.state,
           count(*) FILTER (WHERE o.status = 'ACTIVE' AND jr.status = 'ACTIVE')::int AS active,
           count(*)::int AS total
    FROM offices o JOIN jurisdictions jr ON jr.id = o.jurisdiction_id
    WHERE jr.type = 'STATE' AND o.name ILIKE 'United States Senator%'
    GROUP BY jr.state
  `;
  const districts = await prisma.$queryRaw<Array<{ state: string; active: number; placeholders: number; no_geoid: number }>>`
    SELECT state,
           count(*) FILTER (WHERE status = 'ACTIVE' AND COALESCE(geoid, '') NOT LIKE '%ZZ')::int AS active,
           count(*) FILTER (WHERE geoid LIKE '%ZZ')::int AS placeholders,
           count(*) FILTER (WHERE geoid IS NULL)::int AS no_geoid
    FROM jurisdictions WHERE type = 'CONGRESSIONAL_DISTRICT' AND state IS NOT NULL
    GROUP BY state
  `;

  const problems: string[] = [];
  for (const code of Object.keys(APPORTIONMENT).sort()) {
    const state = states.filter((row) => row.state === code);
    if (state.length === 0) problems.push(`${code}: no STATE jurisdiction`);
    else if (!state.some((row) => row.status === 'ACTIVE')) problems.push(`${code}: STATE jurisdiction is ${state[0]?.status}`);

    const governor = governors.filter((row) => row.state === code);
    if (governor.length === 0) problems.push(`${code}: no Governor office`);
    else if (!governor.some((row) => row.office_status === 'ACTIVE' && row.jur_status === 'ACTIVE')) {
      problems.push(`${code}: Governor office is not active (office ${governor[0]?.office_status}, state ${governor[0]?.jur_status})`);
    }

    const senate = senators.find((row) => row.state === code);
    if ((senate?.active ?? 0) !== 2) {
      problems.push(`${code}: ${senate?.active ?? 0} active U.S. Senator offices (${senate?.total ?? 0} in total), expected 2`);
    }

    const house = districts.find((row) => row.state === code);
    const expected = APPORTIONMENT[code] ?? 0;
    if ((house?.active ?? 0) !== expected) {
      problems.push(
        `${code}: ${house?.active ?? 0} active congressional districts, expected ${expected}` +
          (house?.placeholders ? ` (${house.placeholders} Census ZZ placeholder rows are not counted)` : ''),
      );
    }
  }

  const totalExpected = Object.values(APPORTIONMENT).reduce((sum, seats) => sum + seats, 0);
  console.log(`Expected: 50 states, 50 governors, 100 Senate seats, ${totalExpected} House seats.`);
  if (problems.length === 0) {
    console.log('Every state is complete.');
  } else {
    console.log(`${problems.length} gap(s):`);
    for (const problem of problems) console.log(`  - ${problem}`);
  }
}

main()
  .catch((err: unknown) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
