import { Prisma } from '../../generated/prisma/client.js';
import type { Db } from '../../db/prisma.js';
import type { JurisdictionType } from '../../generated/prisma/enums.js';
import { districtSeatTarget } from '../pipeline/arcgis.js';
import { promoteDueTerms, seatOfficial } from '../civic/seat-transition.js';
import {
  genericInstitution,
  linkMatches,
  type CatalogInstitution,
  type CatalogLink,
  type GenericInstitution,
  type GovernmentFile,
  type LinkableOffice,
} from './government-catalog.js';

export interface GovernmentSeedReport {
  sources: number;
  jurisdictions: number;
  institutions: number;
  offices: number;
  holders: number;
  movedDistrictSeats: number;
  linked: number;
  genericInstitutions: number;
  unlinked: number;
  promotedTerms: number;
}

type JurisdictionKey = { type: string; geoid: string };

function slugFor(text: string): string {
  const slug = text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 160);
  return slug.length > 0 ? slug : 'record';
}

function day(value: string | undefined): Date | null {
  return value ? new Date(`${value}T00:00:00.000Z`) : null;
}

/**
 * Loads the curated government catalog and keeps every office linked to exactly one institution.
 * Idempotent: run after migrations and after pipeline runs (`pnpm db:seed:government`).
 */
export class GovernmentStore {
  private readonly jurisdictionIds = new Map<string, string | null>();

  constructor(private readonly db: Db) {}

  async seed(files: GovernmentFile[], now: Date): Promise<GovernmentSeedReport> {
    const report: GovernmentSeedReport = {
      sources: 0,
      jurisdictions: 0,
      institutions: 0,
      offices: 0,
      holders: 0,
      movedDistrictSeats: 0,
      linked: 0,
      genericInstitutions: 0,
      unlinked: 0,
      promotedTerms: 0,
    };
    const institutionIds = new Map<string, string>();
    const links: Array<{ link: CatalogLink; institutionId: string }> = [];
    const curatedOffices = new Set<string>();
    for (const file of files) {
      const verifiedAt = day(file.verifiedAt) ?? now;
      const fileSourceId = file.source ? await this.ensureSource(file.source, now) : null;
      if (file.source) report.sources += 1;
      for (const jurisdiction of file.jurisdictions) {
        await this.ensureSpecialJurisdiction(jurisdiction, fileSourceId ?? (await this.catalogSource(now)), now);
        report.jurisdictions += 1;
      }
      for (const institution of file.institutions) {
        const id = await this.upsertInstitution(institution, verifiedAt);
        if (!id) continue;
        institutionIds.set(institution.slug, id);
        for (const link of institution.links) links.push({ link, institutionId: id });
        report.institutions += 1;
      }
      for (const office of file.offices) {
        const override = file.sources?.[office.institution];
        const sourceId = override ? await this.ensureSource(override, now) : fileSourceId;
        if (!sourceId) throw new Error(`Office "${office.name}" has no source.`);
        const institutionId = institutionIds.get(office.institution);
        const jurisdictionId = await this.jurisdictionId(office.jurisdiction);
        if (!institutionId || !jurisdictionId) continue;
        const officeId = await this.upsertOffice(office, jurisdictionId, institutionId, sourceId, verifiedAt, now);
        curatedOffices.add(officeId);
        report.offices += 1;
        if (office.holder) {
          const state = await this.stateOf(jurisdictionId);
          const officialId = await this.ensurePerson(office.holder, state, sourceId, office.sourceUrl, now);
          await this.inTransaction((tx) =>
            seatOfficial(
              tx,
              {
                officeId,
                officialId,
                status: office.holder?.termStatus ?? 'APPOINTED',
                termStart: day(office.holder?.termStart),
                termEnd: day(office.holder?.termEnd),
              },
              now,
            ),
          );
          report.holders += 1;
        }
      }
    }
    report.movedDistrictSeats = await this.placeDistrictSeats(now);
    const linked = await this.linkOffices(links, curatedOffices, now);
    report.linked = linked.linked;
    report.genericInstitutions = linked.generic;
    report.unlinked = linked.unlinked;
    report.promotedTerms = await this.inTransaction((tx) => promoteDueTerms(tx, now));
    return report;
  }

  /** After a pipeline run: district seats, institution links for new offices, due terms. */
  async afterPipelineRun(now: Date): Promise<void> {
    await this.recordTermBoundaries();
    await this.promoteBoundaryVersions(now);
    await this.placeDistrictSeats(now);
    await this.linkNewOffices(now);
    await this.inTransaction((tx) => promoteDueTerms(tx, now));
  }

  /**
   * Notes on each current term the boundary edition its holder was elected on, before any new
   * district plan takes over. The holder keeps the seat (and the office its jurisdiction) until the
   * term ends; only the map changes on the plan's effective date.
   */
  async recordTermBoundaries(): Promise<number> {
    return this.db.$executeRaw`
      UPDATE office_terms t
      SET boundary_version = j.boundary_vintage
      FROM offices o JOIN jurisdictions j ON j.id = o.jurisdiction_id
      WHERE t.office_id = o.id AND t.boundary_version IS NULL AND t.is_current
        AND j.boundary_vintage IS NOT NULL AND j.type IN (
          'CONGRESSIONAL_DISTRICT', 'STATE_SENATE_DISTRICT', 'STATE_HOUSE_DISTRICT',
          'COUNTY_COUNCIL_DISTRICT', 'SCHOOL_BOARD_DISTRICT', 'WARD')`;
  }

  /** Moves adopted district plans whose effective date has come onto their jurisdictions. */
  async promoteBoundaryVersions(now: Date): Promise<number> {
    const day = now.toISOString().slice(0, 10);
    const rows = await this.db.$queryRaw<Array<{ promoted: number }>>`SELECT promote_boundary_versions(${day}::date) AS promoted`;
    return rows[0]?.promoted ?? 0;
  }

  /** Links offices that have no institution yet (after a pipeline run) with the generic rules. */
  async linkNewOffices(now: Date): Promise<{ linked: number; generic: number; unlinked: number }> {
    const links = await this.storedLinks();
    return this.linkOffices(links, new Set(), now, true);
  }

  /**
   * District seats that are still on their county ("Councilmember, District 3") move to the district
   * jurisdiction once its boundary is loaded (24031-CC3).
   */
  async placeDistrictSeats(now: Date): Promise<number> {
    const offices = await this.db.office.findMany({
      where: {
        status: 'ACTIVE',
        jurisdiction: { type: { in: ['COUNTY', 'SCHOOL_DISTRICT'] }, status: 'ACTIVE' },
        name: { contains: 'District', mode: 'insensitive' },
      },
      select: { id: true, name: true, jurisdiction: { select: { id: true, type: true, geoid: true } } },
    });
    let moved = 0;
    const counties = new Map<string, string | null>();
    for (const office of offices) {
      const county =
        office.jurisdiction.type === 'SCHOOL_DISTRICT'
          ? await this.countyOf(office.jurisdiction.id, counties)
          : office.jurisdiction.geoid;
      const target = districtSeatTarget(office.jurisdiction, office.name, county);
      if (!target) continue;
      const district = await this.db.jurisdiction.findFirst({
        where: { type: target.type, geoid: target.geoid, status: 'ACTIVE' },
        select: { id: true },
      });
      if (!district) continue;
      const clash = await this.db.office.findFirst({
        where: { jurisdictionId: district.id, name: office.name },
        select: { id: true },
      });
      if (clash) continue;
      await this.db.office.update({
        where: { id: office.id },
        data: { jurisdictionId: district.id, lastUpdatedAt: now },
      });
      moved += 1;
    }
    return moved;
  }

  /**
   * The county a school district serves: the county that contains most of it. Maryland's school
   * systems are county-wide, so this is exact there.
   */
  private async countyOf(jurisdictionId: string, cache: Map<string, string | null>): Promise<string | null> {
    if (cache.has(jurisdictionId)) return cache.get(jurisdictionId) ?? null;
    const rows = await this.db.$queryRaw<Array<{ geoid: string }>>`
      SELECT c.geoid FROM jurisdictions s
      JOIN jurisdictions c ON c.type = 'COUNTY'::"JurisdictionType" AND c.status = 'ACTIVE'::"RecordStatus"
        AND c.state = s.state AND c.boundary IS NOT NULL AND ST_Contains(c.boundary, ST_PointOnSurface(s.boundary))
      WHERE s.id = ${jurisdictionId}::uuid AND s.boundary IS NOT NULL
      LIMIT 1`;
    const geoid = rows[0]?.geoid ?? null;
    cache.set(jurisdictionId, geoid);
    return geoid;
  }

  private async linkOffices(
    links: Array<{ link: CatalogLink; institutionId: string }>,
    curated: Set<string>,
    now: Date,
    onlyUnlinked = false,
  ): Promise<{ linked: number; generic: number; unlinked: number }> {
    const offices = await this.db.office.findMany({
      where: { status: 'ACTIVE', ...(onlyUnlinked ? { institutionId: null } : {}) },
      select: {
        id: true,
        slug: true,
        name: true,
        institutionId: true,
        jurisdiction: { select: { id: true, type: true, geoid: true, state: true, name: true, level: true } },
      },
    });
    const generic = new Map<string, string>();
    let linked = 0;
    let createdGeneric = 0;
    let unlinked = 0;
    for (const office of offices) {
      if (curated.has(office.id)) continue;
      const linkable: LinkableOffice = office;
      let institutionId = links.find((entry) => linkMatches(entry.link, linkable))?.institutionId ?? null;
      if (!institutionId) {
        const spec = genericInstitution(linkable);
        institutionId = generic.get(spec.slug) ?? null;
        if (!institutionId) {
          const made = await this.ensureGeneric(spec, linkable, now);
          if (made.created) createdGeneric += 1;
          institutionId = made.id;
          if (institutionId) generic.set(spec.slug, institutionId);
        }
      }
      if (!institutionId) {
        unlinked += 1;
        continue;
      }
      if (office.institutionId !== institutionId) {
        await this.db.office.update({ where: { id: office.id }, data: { institutionId } });
        linked += 1;
      }
    }
    return { linked, generic: createdGeneric, unlinked };
  }

  /** Links of the curated institutions already stored, for linking after a pipeline run. */
  private async storedLinks(): Promise<Array<{ link: CatalogLink; institutionId: string }>> {
    // Offices of a curated institution share a jurisdiction and a title pattern with offices already
    // linked to it; reuse those links: same jurisdiction and same title means the same institution.
    const rows = await this.db.office.findMany({
      where: { status: 'ACTIVE', institutionId: { not: null } },
      select: { name: true, institutionId: true, jurisdiction: { select: { type: true, geoid: true } } },
    });
    const seen = new Set<string>();
    const links: Array<{ link: CatalogLink; institutionId: string }> = [];
    for (const row of rows) {
      if (!row.institutionId || !row.jurisdiction.geoid) continue;
      const title = row.name.replace(/\s*\(Seat \d+\)$/i, '').replace(/,\s*(District|Seat)\s+\S+$/i, '');
      const key = `${row.jurisdiction.type}|${row.jurisdiction.geoid}|${title}`;
      if (seen.has(key)) continue;
      seen.add(key);
      links.push({
        link: {
          jurisdictionType: row.jurisdiction.type,
          geoid: row.jurisdiction.geoid,
          officeName: `^${title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`,
        },
        institutionId: row.institutionId,
      });
    }
    return links;
  }

  private async ensureGeneric(
    spec: GenericInstitution,
    office: LinkableOffice,
    now: Date,
  ): Promise<{ id: string | null; created: boolean }> {
    const existing = await this.db.governmentInstitution.findUnique({ where: { slug: spec.slug }, select: { id: true } });
    if (existing) return { id: existing.id, created: false };
    const jurisdictionId =
      spec.jurisdiction.kind === 'office'
        ? office.jurisdiction.id
        : ((await this.db.jurisdiction.findFirst({
            where: { type: 'STATE', state: spec.jurisdiction.state, status: 'ACTIVE' },
            select: { id: true },
          }))?.id ?? null);
    if (!jurisdictionId) return { id: null, created: false };
    const named = await this.db.governmentInstitution.findFirst({
      where: { jurisdictionId, name: spec.name },
      select: { id: true },
    });
    if (named) return { id: named.id, created: false };
    const created = await this.db.governmentInstitution.create({
      data: {
        slug: spec.slug,
        name: spec.name,
        shortName: spec.shortName,
        level: spec.level,
        jurisdictionId,
        kind: spec.kind,
        branch: spec.branch,
        description: spec.description,
        representation: spec.representation,
        partisan: spec.partisan,
        displayOrder: 100,
        lastVerifiedAt: null,
        createdAt: now,
      },
      select: { id: true },
    });
    return { id: created.id, created: true };
  }

  private async upsertInstitution(input: CatalogInstitution, verifiedAt: Date): Promise<string | null> {
    const jurisdictionId = await this.jurisdictionId(input.jurisdiction);
    if (!jurisdictionId) {
      process.stderr.write(`skip institution ${input.slug}: jurisdiction ${input.jurisdiction.type} ${input.jurisdiction.geoid} is not loaded\n`);
      return null;
    }
    const data = {
      name: input.name,
      shortName: input.shortName ?? null,
      level: input.level,
      jurisdictionId,
      kind: input.kind,
      branch: input.branch,
      description: input.description ?? null,
      representation: input.representation ?? null,
      participation: input.participation ?? null,
      partisan: input.partisan ?? null,
      website: input.website ?? null,
      phone: input.phone ?? null,
      email: input.email ?? null,
      contactUrl: input.contactUrl ?? null,
      meetingsUrl: input.meetingsUrl ?? null,
      legislationUrl: input.legislationUrl ?? null,
      publicCommentUrl: input.publicCommentUrl ?? null,
      sourceUrl: input.sourceUrl ?? null,
      displayOrder: input.displayOrder,
      lastVerifiedAt: input.sourceUrl ? verifiedAt : null,
      status: 'ACTIVE' as const,
    };
    const row = await this.db.governmentInstitution.upsert({
      where: { slug: input.slug },
      create: { slug: input.slug, ...data },
      update: data,
      select: { id: true },
    });
    return row.id;
  }

  private async upsertOffice(
    office: GovernmentFile['offices'][number],
    jurisdictionId: string,
    institutionId: string,
    sourceId: string,
    verifiedAt: Date,
    now: Date,
  ): Promise<string> {
    const data = {
      seatLabel: office.seatLabel ?? null,
      selectionMethod: office.selectionMethod,
      officeType: office.officeType,
      constituencyType: office.constituencyType,
      branch: office.branch ?? null,
      representation: office.representation ?? null,
      displayOrder: office.displayOrder,
      institutionId,
      sourceId,
      sourceRecordUrl: office.sourceUrl,
      holderUnknown: !office.holder,
      lastVerifiedAt: verifiedAt,
      lastUpdatedAt: now,
      status: 'ACTIVE' as const,
    };
    const existing = await this.db.office.findFirst({
      where: { jurisdictionId, name: office.name },
      select: { id: true, overrideActive: true },
    });
    if (existing) {
      // An admin override wins over the catalog, except for the institution link.
      await this.db.office.update({
        where: { id: existing.id },
        data: existing.overrideActive ? { institutionId, constituencyType: office.constituencyType } : data,
      });
      return existing.id;
    }
    const created = await this.db.office.create({
      data: { ...data, name: office.name, jurisdictionId, slug: await this.freeOfficeSlug(slugFor(`gov:${office.name}:${jurisdictionId.slice(0, 8)}`)) },
      select: { id: true },
    });
    return created.id;
  }

  /**
   * One person, one record: an official with this exact name who holds or held a seat in the same
   * state is the same person (unless two share the name). Otherwise a new record.
   */
  private async ensurePerson(
    holder: NonNullable<GovernmentFile['offices'][number]['holder']>,
    state: string | null,
    sourceId: string,
    sourceUrl: string,
    now: Date,
  ): Promise<string> {
    const key = `gov:${state ?? 'us'}:${holder.fullName.toLowerCase()}`;
    const byKey = await this.db.official.findFirst({ where: { sourceRecordUrl: key }, select: { id: true } });
    if (byKey) {
      if (holder.party || holder.photoUrl) {
        await this.db.official.update({
          where: { id: byKey.id },
          data: {
            ...(holder.party ? { party: holder.party } : {}),
            ...(holder.photoUrl ? { photoUrl: holder.photoUrl } : {}),
          },
        });
      }
      return byKey.id;
    }
    if (state) {
      const named = await this.db.official.findMany({
        where: {
          status: 'ACTIVE',
          fullName: { equals: holder.fullName, mode: 'insensitive' },
          terms: { some: { office: { jurisdiction: { state } } } },
        },
        select: { id: true, party: true },
        take: 2,
      });
      const only = named.length === 1 ? named[0] : undefined;
      if (only) {
        if ((holder.party && !only.party) || holder.photoUrl) {
          await this.db.official.update({
            where: { id: only.id },
            data: {
              ...(holder.party && !only.party ? { party: holder.party } : {}),
              ...(holder.photoUrl ? { photoUrl: holder.photoUrl } : {}),
            },
          });
        }
        return only.id;
      }
    }
    const created = await this.db.official.create({
      data: {
        fullName: holder.fullName,
        party: holder.party ?? null,
        photoUrl: holder.photoUrl ?? null,
        slug: await this.freeOfficialSlug(slugFor(holder.fullName)),
        sourceId,
        sourceRecordUrl: key,
        externalIds: { matchKey: key, page: sourceUrl },
        lastUpdatedAt: now,
      },
      select: { id: true },
    });
    return created.id;
  }

  private async ensureSource(source: { name: string; publisher: string; url: string }, now: Date): Promise<string> {
    const row = await this.db.source.upsert({
      where: { name: source.name },
      create: {
        name: source.name,
        publisher: source.publisher,
        url: source.url,
        termsUrl: source.url,
        method: 'MANUAL',
        kind: 'MANUAL',
        schedule: 'QUARTERLY',
        freshnessDays: 120,
        notes: 'Curated records in data/government (pnpm db:seed:government).',
        levels: [],
        lastSuccessAt: now,
      },
      update: { lastSuccessAt: now },
      select: { id: true },
    });
    return row.id;
  }

  private async catalogSource(now: Date): Promise<string> {
    return this.ensureSource(
      { name: 'CivicLink government catalog', publisher: 'CivicLink', url: 'https://www.wmata.com/about/board/' },
      now,
    );
  }

  /**
   * A special district or public-authority area. Its boundary is the union of the jurisdictions the
   * catalog names (the WMATA Compact's transit zone is Montgomery and Prince George's counties in
   * Maryland); without one it never matches a location, so the card keeps SPECIAL as unavailable.
   */
  private async ensureSpecialJurisdiction(
    input: GovernmentFile['jurisdictions'][number],
    sourceId: string,
    now: Date,
  ): Promise<void> {
    let row = await this.db.jurisdiction.findFirst({
      where: { type: 'SPECIAL_DISTRICT', geoid: input.geoid },
      select: { id: true },
    });
    if (row) {
      await this.db.jurisdiction.update({
        where: { id: row.id },
        data: { name: input.name, state: input.state, level: 'SPECIAL', status: 'ACTIVE', lastUpdatedAt: now, sourceRecordUrl: input.boundarySourceUrl ?? null },
      });
    } else {
      row = await this.db.jurisdiction.create({
        data: {
          name: input.name,
          level: 'SPECIAL',
          type: 'SPECIAL_DISTRICT',
          geoid: input.geoid,
          state: input.state,
          sourceId,
          sourceRecordUrl: input.boundarySourceUrl ?? null,
          lastUpdatedAt: now,
        },
        select: { id: true },
      });
    }
    this.jurisdictionIds.set(`SPECIAL_DISTRICT|${input.geoid}`, row.id);
    if (!input.boundaryFrom || input.boundaryFrom.length === 0) return;
    const parts = Prisma.join(
      input.boundaryFrom.map((part) => Prisma.sql`(type = ${part.type}::"JurisdictionType" AND geoid = ${part.geoid})`),
      ' OR ',
    );
    const id = row.id;
    await this.db.$executeRaw`
      UPDATE jurisdictions
      SET boundary = (
            SELECT ST_Multi(ST_CollectionExtract(ST_MakeValid(ST_Union(boundary)), 3))
            FROM jurisdictions WHERE status = 'ACTIVE'::"RecordStatus" AND boundary IS NOT NULL AND (${parts})
          ),
          boundary_vintage = ${input.boundaryVintage ?? null},
          boundary_source_url = ${input.boundarySourceUrl ?? null},
          kind_label = ${input.kindLabel ?? null},
          boundary_verified_at = ${now},
          updated_at = ${now}
      WHERE id = ${id}::uuid`;
  }

  private async jurisdictionId(key: JurisdictionKey): Promise<string | null> {
    const cacheKey = `${key.type}|${key.geoid}`;
    if (this.jurisdictionIds.has(cacheKey)) return this.jurisdictionIds.get(cacheKey) ?? null;
    const row = await this.db.jurisdiction.findFirst({
      where: { type: key.type as JurisdictionType, geoid: key.geoid, status: 'ACTIVE' },
      select: { id: true },
    });
    this.jurisdictionIds.set(cacheKey, row?.id ?? null);
    return row?.id ?? null;
  }

  private async stateOf(jurisdictionId: string): Promise<string | null> {
    const row = await this.db.jurisdiction.findUnique({ where: { id: jurisdictionId }, select: { state: true } });
    return row?.state ?? null;
  }

  private async freeOfficialSlug(base: string): Promise<string> {
    for (let attempt = 1; attempt < 50; attempt += 1) {
      const slug = attempt === 1 ? base : `${base.slice(0, 150)}-${attempt}`;
      if (!(await this.db.official.findFirst({ where: { slug }, select: { id: true } }))) return slug;
    }
    return `${base.slice(0, 140)}-${Date.now().toString(36)}`;
  }

  private async freeOfficeSlug(base: string): Promise<string> {
    for (let attempt = 1; attempt < 50; attempt += 1) {
      const slug = attempt === 1 ? base : `${base.slice(0, 150)}-${attempt}`;
      if (!(await this.db.office.findFirst({ where: { slug }, select: { id: true } }))) return slug;
    }
    return `${base.slice(0, 140)}-${Date.now().toString(36)}`;
  }

  private async inTransaction<T>(fn: (tx: Db) => Promise<T>): Promise<T> {
    if ('$transaction' in this.db && typeof this.db.$transaction === 'function') {
      return (this.db as { $transaction: <R>(run: (tx: Prisma.TransactionClient) => Promise<R>) => Promise<R> }).$transaction(
        (tx) => fn(tx),
      );
    }
    return fn(this.db);
  }
}
