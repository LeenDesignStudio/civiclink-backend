import { z } from 'zod';
import type { Db } from '../../db/prisma.js';
import type { JurisdictionType } from '../../generated/prisma/enums.js';

/**
 * Curated election facts from official sources (data/elections/*.json): the office that runs
 * elections for a state or county, the next scheduled election for each seat, and term dates or
 * party labels that a source publishes. Applied by `pnpm db:seed:government`.
 */
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const https = z.url({ protocol: /^https?$/ }).max(2048);

const seatSchema = z
  .object({
    jurisdictionType: z.string().regex(/^[A-Z_]+$/),
    geoid: z.string().max(40).optional(),
    geoidPrefix: z.string().max(40).optional(),
    state: z.string().regex(/^[A-Z]{2}$/).optional(),
    officeName: z.string().min(1).max(200),
    /** Only the seat whose current holder has this name (regex). */
    holderName: z.string().min(1).max(200).optional(),
  })
  .strict();
export type SeatSelector = z.infer<typeof seatSchema>;

export const electionFileSchema = z
  .object({
    verifiedAt: date,
    authorities: z
      .array(
        z
          .object({
            slug: z.string().regex(/^[a-z0-9-]{3,120}$/),
            name: z.string().min(3).max(160),
            jurisdiction: z.object({ type: z.string().regex(/^[A-Z_]+$/), geoid: z.string().max(40) }).strict(),
            url: https.optional(),
            phone: z.string().regex(/^\d{3}-\d{3}-\d{4}( x\d{1,5})?$/).optional(),
            pollingPlaceLookupUrl: https.optional(),
            sourceUrl: https,
          })
          .strict(),
      )
      .default([]),
    elections: z
      .array(
        z
          .object({
            date,
            type: z.enum(['GENERAL', 'PRIMARY', 'SPECIAL']),
            name: z.string().min(3).max(160),
            sourceUrl: https,
            note: z.string().max(300).optional(),
            seats: z.array(seatSchema).min(1),
          })
          .strict(),
      )
      .default([]),
    terms: z
      .array(
        z
          .object({
            sourceUrl: https,
            note: z.string().max(300).optional(),
            termEnd: date.optional(),
            termEndYear: z.number().int().min(2000).max(2100).optional(),
            party: z.string().min(3).max(60).optional(),
            seats: z.array(seatSchema).min(1),
          })
          .strict(),
      )
      .default([]),
  })
  .strict();
export type ElectionFile = z.infer<typeof electionFileSchema>;

export function parseElectionFile(raw: unknown, file: string): ElectionFile {
  const parsed = electionFileSchema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new Error(`${file}: ${issue?.path.join('.') ?? ''} ${issue?.message ?? 'is not valid'}`);
  }
  return parsed.data;
}

export interface SeatRow {
  id: string;
  name: string;
  jurisdiction: { type: string; geoid: string | null; state: string | null };
  holder: string | null;
}

export function seatMatches(selector: SeatSelector, seat: SeatRow): boolean {
  const j = seat.jurisdiction;
  if (j.type !== selector.jurisdictionType) return false;
  if (selector.geoid !== undefined && j.geoid !== selector.geoid) return false;
  if (selector.geoidPrefix !== undefined && !(j.geoid ?? '').startsWith(selector.geoidPrefix)) return false;
  if (selector.state !== undefined && j.state !== selector.state) return false;
  if (!new RegExp(selector.officeName).test(seat.name)) return false;
  if (selector.holderName !== undefined && !(seat.holder && new RegExp(selector.holderName).test(seat.holder))) return false;
  return true;
}

export interface ElectionSeedReport {
  authorities: number;
  electionSeats: number;
  termSeats: number;
  unmatchedSelectors: string[];
}

const day = (value: string): Date => new Date(`${value}T00:00:00.000Z`);

export class ElectionStore {
  constructor(private readonly db: Db) {}

  async seed(files: ElectionFile[], now: Date): Promise<ElectionSeedReport> {
    const report: ElectionSeedReport = { authorities: 0, electionSeats: 0, termSeats: 0, unmatchedSelectors: [] };
    const seats = await this.seats();
    for (const file of files) {
      const verifiedAt = day(file.verifiedAt);
      for (const authority of file.authorities) {
        const jurisdiction = await this.db.jurisdiction.findFirst({
          where: { type: authority.jurisdiction.type as JurisdictionType, geoid: authority.jurisdiction.geoid, status: 'ACTIVE' },
          select: { id: true },
        });
        if (!jurisdiction) {
          report.unmatchedSelectors.push(`authority ${authority.slug}`);
          continue;
        }
        const data = {
          name: authority.name,
          jurisdictionId: jurisdiction.id,
          url: authority.url ?? null,
          phone: authority.phone ?? null,
          pollingPlaceLookupUrl: authority.pollingPlaceLookupUrl ?? null,
          sourceUrl: authority.sourceUrl,
          lastVerifiedAt: verifiedAt,
          status: 'ACTIVE' as const,
        };
        await this.db.electionAuthority.upsert({ where: { slug: authority.slug }, create: { slug: authority.slug, ...data }, update: data });
        report.authorities += 1;
      }
      for (const election of file.elections) {
        for (const selector of election.seats) {
          const matched = seats.filter((seat) => seatMatches(selector, seat));
          if (matched.length === 0) report.unmatchedSelectors.push(`${election.name}: ${selector.officeName}`);
          for (const seat of matched) {
            await this.db.office.update({
              where: { id: seat.id },
              data: { nextElection: day(election.date), nextElectionType: election.type, nextElectionSourceUrl: election.sourceUrl },
            });
            report.electionSeats += 1;
          }
        }
      }
      for (const term of file.terms) {
        for (const selector of term.seats) {
          const matched = seats.filter((seat) => seatMatches(selector, seat));
          if (matched.length === 0) report.unmatchedSelectors.push(`terms: ${selector.officeName}`);
          for (const seat of matched) {
            await this.applyTerm(seat.id, term, now);
            report.termSeats += 1;
          }
        }
      }
    }
    return report;
  }

  /** Sets what the source publishes on the seat's current term; never clears a stored date. */
  private async applyTerm(officeId: string, term: ElectionFile['terms'][number], now: Date): Promise<void> {
    const current = await this.db.officeTerm.findFirst({
      where: { officeId, isCurrent: true },
      select: { id: true, termEnd: true, officialId: true, official: { select: { party: true } } },
    });
    if (!current) return;
    const data: { termEnd?: Date; termEndYear?: number } = {};
    if (term.termEnd && !current.termEnd) data.termEnd = day(term.termEnd);
    if (term.termEndYear) data.termEndYear = term.termEndYear;
    if (Object.keys(data).length > 0) await this.db.officeTerm.update({ where: { id: current.id }, data });
    if (term.party && !current.official.party?.trim()) {
      await this.db.official.update({ where: { id: current.officialId }, data: { party: term.party, lastUpdatedAt: now } });
    }
  }

  private async seats(): Promise<SeatRow[]> {
    const rows = await this.db.office.findMany({
      where: { status: 'ACTIVE', jurisdiction: { status: 'ACTIVE' } },
      select: {
        id: true,
        name: true,
        jurisdiction: { select: { type: true, geoid: true, state: true } },
        terms: { where: { isCurrent: true }, take: 1, select: { official: { select: { fullName: true } } } },
      },
    });
    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      jurisdiction: row.jurisdiction,
      holder: row.terms[0]?.official.fullName ?? null,
    }));
  }
}
