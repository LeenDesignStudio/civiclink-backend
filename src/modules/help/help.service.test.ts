import { describe, expect, it } from 'vitest';
import { Authz, anonymousPrincipal } from '../../authz/authz.js';
import type { ServiceContext } from '../../graphql/context.js';
import { FakeClock } from '../../lib/clock.js';
import { LookupNotFoundError } from '../../lib/errors.js';
import type { OfficeRecord } from '../civic/civic.dto.js';
import type { LookupContext } from '../lookup/lookup.dto.js';
import { defaultHelpTopics } from './help.rules.js';
import { HelpService } from './help.service.js';
import type { HelpStore, HelpTopicRow } from './help.repo.js';

const NOW = new Date('2026-12-15T00:00:00Z');
const ctx: ServiceContext = { requestId: 'r', principal: anonymousPrincipal, authz: new Authz(anonymousPrincipal), ipHash: 'h' };

function office(id: string, name: string, jurisdictionId: string): OfficeRecord {
  return {
    id,
    slug: id,
    name,
    seatLabel: null,
    selectionMethod: 'ELECTED',
    displayOrder: 1,
    whyTemplate: null,
    phone: null,
    email: null,
    website: null,
    contactUrl: null,
    holderUnknown: true,
    status: 'ACTIVE',
    lastUpdatedAt: NOW,
    freshnessOverride: 'NONE',
    source: { name: 'Source', url: 'https://example.test', freshnessDays: 90 },
    jurisdiction: { id: jurisdictionId, name: 'Place', level: 'MUNICIPAL', type: 'MUNICIPALITY', districtCode: null, state: 'MD', website: null },
    addresses: [],
    currentTerm: null,
  };
}

const lookup: LookupContext = {
  token: 'tok-123456',
  method: 'ADDRESS',
  displayLabel: '1 Main St',
  zip: null,
  confidence: 'EXACT',
  jurisdictionIds: ['city'],
  partialLevels: [],
  levels: [],
  expiresAt: null,
};

function service(rows: HelpTopicRow[]) {
  const store: HelpStore = { officesFor: (ids) => Promise.resolve(ids.includes('city') ? rows : []) };
  return new HelpService({
    store,
    lookups: { findActive: (token) => Promise.resolve(token === lookup.token ? lookup : null) },
    offices: {
      officesForJurisdictions: (ids) =>
        Promise.resolve([office('mayor', 'Mayor', 'city'), office('hud', 'Secretary of HUD', 'us')].filter((row) => ids.includes(row.jurisdiction.id))),
    },
    nationId: () => Promise.resolve('us'),
    clock: new FakeClock(NOW),
  });
}

describe('HelpService.whoCanHelp', () => {
  it('lists every topic with the mapped office ids in order, empty when nothing is mapped', async () => {
    const result = await service([
      { topic: 'HOUSING', officeId: 'mayor', sortOrder: 10 },
      { topic: 'HOUSING', officeId: 'hud', sortOrder: 50 },
    ]).whoCanHelp(ctx, { lookupToken: lookup.token });
    expect(result.map((row) => row.topic)).toHaveLength(9);
    const housing = result.find((row) => row.topic === 'HOUSING');
    expect(housing?.officeIds).toEqual(['mayor', 'hud']);
    expect(housing?.offices.map((row) => row.name)).toEqual(['Mayor', 'Secretary of HUD']);
    expect(result.find((row) => row.topic === 'IMMIGRATION')?.officeIds).toEqual([]);
  });

  it('answers one topic and rejects an unknown token', async () => {
    const svc = service([{ topic: 'ROADS', officeId: 'mayor', sortOrder: 10 }]);
    await expect(svc.whoCanHelp(ctx, { lookupToken: lookup.token, topic: 'ROADS' })).resolves.toMatchObject([
      { topic: 'ROADS', officeIds: ['mayor'] },
    ]);
    await expect(svc.whoCanHelp(ctx, { lookupToken: 'missing-token' })).rejects.toBeInstanceOf(LookupNotFoundError);
  });
});

describe('defaultHelpTopics', () => {
  it('maps offices to the topics they handle', () => {
    expect(defaultHelpTopics({ name: 'United States Representative', jurisdiction: { type: 'CONGRESSIONAL_DISTRICT' } }).map((row) => row.topic)).toEqual([
      'IMMIGRATION',
      'TAXES',
      'COMMUNITY_ASSISTANCE',
    ]);
    expect(defaultHelpTopics({ name: 'Secretary of Education', jurisdiction: { type: 'NATION' } })).toEqual([
      { topic: 'EDUCATION', sortOrder: 40 },
    ]);
    expect(defaultHelpTopics({ name: 'Chief Justice of the United States', jurisdiction: { type: 'NATION' } })).toEqual([]);
  });
});
