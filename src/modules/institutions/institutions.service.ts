import type { ServiceContext } from '../../graphql/context.js';
import { NotFoundError, ValidationError } from '../../lib/errors.js';
import type { GovernmentInstitutionDto, InstitutionRecord } from './institutions.dto.js';

export interface InstitutionStore {
  bySlug(slug: string): Promise<{ record: InstitutionRecord; officeIds: string[] } | null>;
  followedBy(userId: string, institutionIds: string[]): Promise<Set<string>>;
}

const SLUG = /^[a-z0-9][a-z0-9-]{0,119}$/;

export class InstitutionsService {
  constructor(private readonly deps: { store: InstitutionStore }) {}

  /** Public: an institution with every member office. */
  async bySlug(ctx: ServiceContext, slug: string): Promise<GovernmentInstitutionDto> {
    if (!SLUG.test(slug)) {
      throw new ValidationError('Invalid institution.', [{ path: 'slug', code: 'custom', message: 'Invalid institution.' }]);
    }
    const found = await this.deps.store.bySlug(slug);
    if (!found) throw new NotFoundError();
    let isFollowed: boolean | null = null;
    if (ctx.principal.kind === 'resident') {
      isFollowed = (await this.deps.store.followedBy(ctx.principal.userId, [found.record.id])).has(found.record.id);
    }
    return { ...found.record, officeIds: found.officeIds, isFollowed };
  }
}
