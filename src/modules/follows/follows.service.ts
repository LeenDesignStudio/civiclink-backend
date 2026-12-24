import type { ServiceContext } from '../../graphql/context.js';
import { FollowLimitError, NotFoundError, ValidationError } from '../../lib/errors.js';
import { buildConnection, clampFirst, decodeCursor, type Connection } from '../../lib/pagination.js';
import type { Entitlements } from '../billing/entitlements.service.js';
import { parseInput } from '../locations/locations.service.js';
import type { FollowDto, FollowedInstitution } from './follows.dto.js';
import { districtFollowSchema, followSchema, followsQuerySchema, institutionFollowSchema, unfollowSchema } from './follows.inputs.js';
import type { FollowsRepo, TxRunner } from './follows.ports.js';
import type { FollowedDistrict } from '../districts/districts.dto.js';

/** District (place) follows. They count against the same follow limit as offices and institutions. */
export interface DistrictFollowPort {
  findActivePlace(placeId: string): Promise<{ id: string } | null>;
  findFollow(userId: string, placeId: string, tx?: unknown): Promise<FollowedDistrict | null>;
  insertFollow(userId: string, placeId: string, tx?: unknown): Promise<FollowedDistrict>;
  deleteFollow(userId: string, placeId: string): Promise<boolean>;
  listFollows(userId: string): Promise<FollowedDistrict[]>;
}

export interface FollowsDeps {
  repo: FollowsRepo;
  entitlements: Entitlements;
  withTx: TxRunner;
  districts?: DistrictFollowPort;
}

export class FollowsService {
  constructor(private readonly deps: FollowsDeps) {}

  async follows(ctx: ServiceContext, input: unknown): Promise<Connection<FollowDto>> {
    ctx.authz.require('self.follows:manage');
    const userId = ctx.authz.requireResident({ active: true });
    const parsed = parseInput(followsQuerySchema, input);
    const first = clampFirst(parsed.first, 100, 20);
    const decoded = parsed.after ? decodeCursor(parsed.after) : undefined;
    if (parsed.after && !decoded) {
      throw new ValidationError('Invalid cursor.', [
        { path: 'after', code: 'custom', message: 'Invalid cursor.' },
      ]);
    }
    const rows = await this.deps.repo.listOwned(userId, {
      limit: first + 1,
      ...(decoded ? { after: decoded } : {}),
    });
    return buildConnection(rows, first);
  }

  async follow(ctx: ServiceContext, input: unknown): Promise<{ follow: FollowDto }> {
    ctx.authz.require('self.follows:manage');
    const userId = ctx.authz.requireResident({ active: true });
    const parsed = parseInput(followSchema, input);
    const office = await this.deps.repo.findActiveOffice(parsed.officeId);
    if (!office) throw new NotFoundError();
    if (parsed.officialId) {
      const holds = await this.deps.repo.officialHasTerm(parsed.officialId, parsed.officeId);
      if (!holds) throw new NotFoundError();
    }
    const existing = await this.deps.repo.findByUserOffice(userId, parsed.officeId);
    if (existing) return { follow: existing };
    const limits = await this.deps.entitlements.limits(userId);
    const follow = await this.deps.withTx(
      async (tx) => {
        const again = await this.deps.repo.findByUserOffice(userId, parsed.officeId, tx);
        if (again) return again;
        const count = await this.deps.repo.countOwned(userId, tx);
        if (count >= limits.maxFollows) throw new FollowLimitError(limits.maxFollows);
        return this.deps.repo.insert(
          { userId, officeId: parsed.officeId, officialId: parsed.officialId ?? null },
          tx,
        );
      },
      { isolation: 'Serializable' },
    );
    return { follow };
  }

  async unfollow(ctx: ServiceContext, input: unknown): Promise<{ officeId: string }> {
    ctx.authz.require('self.follows:manage');
    const userId = ctx.authz.requireResident({ active: true });
    const parsed = parseInput(unfollowSchema, input);
    await this.deps.repo.deleteByUserOffice(userId, parsed.officeId);
    return { officeId: parsed.officeId };
  }

  /** Same rules as office follows: an active resident, the shared follow limit, idempotent. */
  async followInstitution(ctx: ServiceContext, input: unknown): Promise<{ follow: FollowedInstitution }> {
    ctx.authz.require('self.follows:manage');
    const userId = ctx.authz.requireResident({ active: true });
    const parsed = parseInput(institutionFollowSchema, input);
    const repo = this.institutionStore();
    const institution = await repo.findActiveInstitution(parsed.institutionId);
    if (!institution) throw new NotFoundError();
    const existing = await repo.findByUserInstitution(userId, parsed.institutionId);
    if (existing) return { follow: existing };
    const limits = await this.deps.entitlements.limits(userId);
    const follow = await this.deps.withTx(
      async (tx) => {
        const again = await repo.findByUserInstitution(userId, parsed.institutionId, tx);
        if (again) return again;
        const count = await this.deps.repo.countOwned(userId, tx);
        if (count >= limits.maxFollows) throw new FollowLimitError(limits.maxFollows);
        return repo.insertInstitution(userId, parsed.institutionId, tx);
      },
      { isolation: 'Serializable' },
    );
    return { follow };
  }

  async unfollowInstitution(ctx: ServiceContext, input: unknown): Promise<{ institutionId: string }> {
    ctx.authz.require('self.follows:manage');
    const userId = ctx.authz.requireResident({ active: true });
    const parsed = parseInput(institutionFollowSchema, input);
    await this.institutionStore().deleteByUserInstitution(userId, parsed.institutionId);
    return { institutionId: parsed.institutionId };
  }

  async followedInstitutions(ctx: ServiceContext): Promise<FollowedInstitution[]> {
    ctx.authz.require('self.follows:manage');
    const userId = ctx.authz.requireResident({ active: true });
    return this.institutionStore().listInstitutions(userId);
  }

  /** Same rules as office follows: an active resident, the shared follow limit, idempotent. */
  async followDistrict(ctx: ServiceContext, input: unknown): Promise<{ follow: FollowedDistrict }> {
    ctx.authz.require('self.follows:manage');
    const userId = ctx.authz.requireResident({ active: true });
    const parsed = parseInput(districtFollowSchema, input);
    const districts = this.districtStore();
    if (!(await districts.findActivePlace(parsed.placeId))) throw new NotFoundError();
    const existing = await districts.findFollow(userId, parsed.placeId);
    if (existing) return { follow: existing };
    const limits = await this.deps.entitlements.limits(userId);
    const follow = await this.deps.withTx(
      async (tx) => {
        const again = await districts.findFollow(userId, parsed.placeId, tx);
        if (again) return again;
        const count = await this.deps.repo.countOwned(userId, tx);
        if (count >= limits.maxFollows) throw new FollowLimitError(limits.maxFollows);
        return districts.insertFollow(userId, parsed.placeId, tx);
      },
      { isolation: 'Serializable' },
    );
    return { follow };
  }

  async unfollowDistrict(ctx: ServiceContext, input: unknown): Promise<{ placeId: string }> {
    ctx.authz.require('self.follows:manage');
    const userId = ctx.authz.requireResident({ active: true });
    const parsed = parseInput(districtFollowSchema, input);
    await this.districtStore().deleteFollow(userId, parsed.placeId);
    return { placeId: parsed.placeId };
  }

  async followedDistricts(ctx: ServiceContext): Promise<FollowedDistrict[]> {
    ctx.authz.require('self.follows:manage');
    const userId = ctx.authz.requireResident({ active: true });
    return this.districtStore().listFollows(userId);
  }

  private districtStore(): DistrictFollowPort {
    if (!this.deps.districts) throw new Error('District follows are not configured.');
    return this.deps.districts;
  }

  private institutionStore(): Required<
    Pick<
      FollowsRepo,
      'findActiveInstitution' | 'findByUserInstitution' | 'insertInstitution' | 'deleteByUserInstitution' | 'listInstitutions'
    >
  > {
    const repo = this.deps.repo;
    if (
      !repo.findActiveInstitution ||
      !repo.findByUserInstitution ||
      !repo.insertInstitution ||
      !repo.deleteByUserInstitution ||
      !repo.listInstitutions
    ) {
      throw new Error('Institution follows are not configured.');
    }
    return {
      findActiveInstitution: repo.findActiveInstitution.bind(repo),
      findByUserInstitution: repo.findByUserInstitution.bind(repo),
      insertInstitution: repo.insertInstitution.bind(repo),
      deleteByUserInstitution: repo.deleteByUserInstitution.bind(repo),
      listInstitutions: repo.listInstitutions.bind(repo),
    };
  }
}
