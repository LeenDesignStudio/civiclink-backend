import type { ServiceContext } from '../../graphql/context.js';
import type { Clock } from '../../lib/clock.js';
import { LookupNotFoundError } from '../../lib/errors.js';
import type { OfficeProfile, OfficeRecord } from '../civic/civic.dto.js';
import { toPublicOffice, type LookupReader } from '../civic/civic.service.js';
import type { HelpStore } from './help.repo.js';
import { HELP_TOPICS, type HelpTopic } from './help.rules.js';

export interface HelpTopicMatch {
  topic: HelpTopic;
  /** Matching office ids, in display order. Empty when no office is mapped for the topic here. */
  officeIds: string[];
  offices: OfficeProfile[];
}

export interface HelpServiceDeps {
  store: HelpStore;
  lookups: LookupReader;
  offices: { officesForJurisdictions(ids: string[]): Promise<OfficeRecord[]> };
  /** The nationwide jurisdiction, which older lookups do not list. */
  nationId?: () => Promise<string | null>;
  clock: Clock;
}

export class HelpService {
  constructor(private readonly deps: HelpServiceDeps) {}

  /** For each topic (or the one asked for), the offices of the lookup's places that handle it. */
  async whoCanHelp(ctx: ServiceContext, input: { lookupToken: string; topic?: HelpTopic | null }): Promise<HelpTopicMatch[]> {
    ctx.authz.require('public.civic:read');
    const now = this.deps.clock.now();
    const token = input.lookupToken.trim();
    if (token.length === 0 || token.length > 32) throw new LookupNotFoundError();
    const lookup = await this.deps.lookups.findActive(token, now);
    if (!lookup) throw new LookupNotFoundError();
    const nation = this.deps.nationId ? await this.deps.nationId() : null;
    const jurisdictionIds = [...new Set([...lookup.jurisdictionIds, ...(nation ? [nation] : [])])];
    const topic = input.topic ?? null;
    const [rows, records] = await Promise.all([
      this.deps.store.officesFor(jurisdictionIds, topic),
      this.deps.offices.officesForJurisdictions(jurisdictionIds),
    ]);
    const byId = new Map(records.map((record) => [record.id, record]));
    const topics = topic ? [topic] : [...HELP_TOPICS];
    return topics.map((name) => {
      const ids = rows.filter((row) => row.topic === name && byId.has(row.officeId)).map((row) => row.officeId);
      const unique = [...new Set(ids)];
      return {
        topic: name,
        officeIds: unique,
        offices: unique.map((id) => toPublicOffice(byId.get(id) as OfficeRecord, now, lookup)),
      };
    });
  }
}
