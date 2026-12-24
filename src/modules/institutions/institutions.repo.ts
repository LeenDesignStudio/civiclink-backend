import { dbCall, type Db } from '../../db/prisma.js';
import { jurisdictionRefSelect, mapJurisdictionRef } from '../civic/civic.repo.js';
import type { InstitutionBranch, InstitutionRecord } from './institutions.dto.js';

const institutionSelect = {
  id: true,
  slug: true,
  name: true,
  shortName: true,
  level: true,
  kind: true,
  branch: true,
  description: true,
  representation: true,
  participation: true,
  partisan: true,
  website: true,
  phone: true,
  email: true,
  contactUrl: true,
  meetingsUrl: true,
  legislationUrl: true,
  publicCommentUrl: true,
  sourceUrl: true,
  displayOrder: true,
  lastVerifiedAt: true,
  jurisdiction: { select: jurisdictionRefSelect },
} as const;

type InstitutionRow = Omit<InstitutionRecord, 'jurisdiction' | 'branch'> & {
  branch: InstitutionBranch;
  jurisdiction: Parameters<typeof mapJurisdictionRef>[0];
};

function toRecord(row: InstitutionRow): InstitutionRecord {
  return { ...row, jurisdiction: mapJurisdictionRef(row.jurisdiction) };
}

/** Reads institutions for cards and pages. Only ACTIVE institutions on ACTIVE jurisdictions. */
export class InstitutionsRepo {
  constructor(private readonly db: Db) {}

  /** The institutions named, plus those of the jurisdictions given (a court with no seat on the card). */
  async forCard(institutionIds: string[], jurisdictionIds: string[]): Promise<InstitutionRecord[]> {
    if (institutionIds.length === 0 && jurisdictionIds.length === 0) return [];
    const rows = await dbCall(() =>
      this.db.governmentInstitution.findMany({
        where: {
          status: 'ACTIVE',
          jurisdiction: { status: 'ACTIVE' },
          OR: [{ id: { in: institutionIds } }, { jurisdictionId: { in: jurisdictionIds } }],
        },
        orderBy: [{ displayOrder: 'asc' }, { name: 'asc' }],
        select: institutionSelect,
      }),
    );
    return rows.map(toRecord);
  }

  async bySlug(slug: string): Promise<{ record: InstitutionRecord; officeIds: string[] } | null> {
    const row = await dbCall(() =>
      this.db.governmentInstitution.findFirst({
        where: { slug, status: 'ACTIVE', jurisdiction: { status: 'ACTIVE' } },
        select: {
          ...institutionSelect,
          offices: {
            where: { status: 'ACTIVE' },
            orderBy: [{ displayOrder: 'asc' }, { name: 'asc' }],
            select: { id: true },
          },
        },
      }),
    );
    if (!row) return null;
    const { offices, ...rest } = row;
    return { record: toRecord(rest), officeIds: offices.map((office) => office.id) };
  }

  async followedBy(userId: string, institutionIds: string[]): Promise<Set<string>> {
    if (institutionIds.length === 0) return new Set();
    const rows = await dbCall(() =>
      this.db.institutionFollow.findMany({
        where: { userId, institutionId: { in: institutionIds } },
        select: { institutionId: true },
      }),
    );
    return new Set(rows.map((row) => row.institutionId));
  }
}
