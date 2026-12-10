import 'dotenv/config';
import { prisma } from '../src/db/prisma.js';
import { electedYearByTerm, firstElectedYear } from '../src/modules/pipeline/term-years.js';

/**
 * Backfills "Official details" profile data for officials the pipeline does not
 * collect a biography for. Safe to re-run: every field is overwritten and the
 * career history is replaced as a whole.
 */
interface ProfileSeed {
  /** The office whose current holder receives the profile. */
  office: { state: string; jurisdictionType: 'STATE'; name: string };
  /** Expected holder, so a changed officeholder is never given the wrong biography. */
  holderName: string;
  jurisdictionWebsite: string;
  termStart: string;
  bio: string;
  education: string[];
  birthState: string;
  positions: Array<{ title: string; startYear: number | null; endYear: number | null }>;
}

const PROFILES: ProfileSeed[] = [
  {
    office: { state: 'MD', jurisdictionType: 'STATE', name: 'Governor' },
    holderName: 'Wes Moore',
    jurisdictionWebsite: 'https://www.maryland.gov',
    termStart: '2023-01-18',
    bio: [
      "Wes Moore is the 63rd Governor of Maryland. He took office on January 18, 2023, and is the first Black governor in the state's history.",
      'Moore was born in Maryland and raised by his mother in Takoma Park and in the Bronx, New York, after his father died when he was three. He graduated from Valley Forge Military College and Johns Hopkins University, and studied at the University of Oxford as a Rhodes Scholar.',
      'He served as a captain in the U.S. Army, including a deployment to Afghanistan with the 82nd Airborne Division, and later as a White House Fellow. Before taking office he founded the education company BridgeEdU, led the Robin Hood Foundation, one of the largest anti-poverty organizations in the United States, and wrote the bestselling book The Other Wes Moore.',
    ].join('\n\n'),
    education: ['Valley Forge Military College', 'Johns Hopkins University', 'University of Oxford'],
    birthState: 'Maryland',
    positions: [
      { title: 'Governor of Maryland', startYear: 2023, endYear: null },
      { title: 'Chief executive officer, Robin Hood Foundation', startYear: 2017, endYear: 2021 },
      { title: 'Founder and chief executive officer, BridgeEdU', startYear: 2014, endYear: 2017 },
      { title: 'White House Fellow', startYear: 2006, endYear: 2007 },
      { title: 'Captain, U.S. Army, 82nd Airborne Division (Afghanistan)', startYear: 2005, endYear: 2006 },
    ],
  },
];

async function backfill(seed: ProfileSeed): Promise<string> {
  const office = await prisma.office.findFirst({
    where: {
      name: seed.office.name,
      status: 'ACTIVE',
      jurisdiction: { state: seed.office.state, type: seed.office.jurisdictionType, status: 'ACTIVE' },
    },
    select: {
      jurisdictionId: true,
      terms: { where: { isCurrent: true }, take: 1, select: { id: true, official: { select: { id: true, fullName: true } } } },
    },
  });
  const label = `${seed.office.state} ${seed.office.name}`;
  const term = office?.terms[0];
  if (!office || !term) return `${label}: skipped, no office with a current holder (run the pipeline first).`;
  if (term.official.fullName !== seed.holderName) {
    return `${label}: skipped, the current holder is ${term.official.fullName}, not ${seed.holderName}.`;
  }
  const officialId = term.official.id;

  await prisma.$transaction(async (tx) => {
    await tx.jurisdiction.update({ where: { id: office.jurisdictionId }, data: { website: seed.jurisdictionWebsite } });
    await tx.official.update({
      where: { id: officialId },
      data: { bio: seed.bio, education: seed.education, birthState: seed.birthState },
    });
    await tx.officialPosition.deleteMany({ where: { officialId } });
    await tx.officialPosition.createMany({
      data: seed.positions.map((position, index) => ({ officialId, ...position, sortOrder: index })),
    });
    await tx.officeTerm.update({ where: { id: term.id }, data: { termStart: new Date(`${seed.termStart}T00:00:00Z`) } });

    // Keep electedYear and firstElectedYear consistent with the new start date.
    const terms = await tx.officeTerm.findMany({
      where: { officialId },
      select: { id: true, officeId: true, termStart: true, termEnd: true, electedYear: true },
    });
    const dated = terms.map((row) => ({
      key: row.id,
      officeKey: row.officeId,
      start: row.termStart ? row.termStart.toISOString().slice(0, 10) : null,
      end: row.termEnd ? row.termEnd.toISOString().slice(0, 10) : null,
    }));
    const years = electedYearByTerm(dated);
    for (const row of terms) {
      const year = years.get(row.id) ?? null;
      if (row.electedYear !== year) await tx.officeTerm.update({ where: { id: row.id }, data: { electedYear: year } });
    }
    await tx.official.update({
      where: { id: officialId },
      data: { firstElectedYear: firstElectedYear(dated.map((row) => row.start)) },
    });
  });
  return `${label}: ${seed.holderName} updated (${seed.positions.length} positions).`;
}

async function main(): Promise<void> {
  try {
    for (const seed of PROFILES) process.stdout.write(`${await backfill(seed)}\n`);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error: unknown) => {
  process.stderr.write(`Could not backfill official profiles: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
});
