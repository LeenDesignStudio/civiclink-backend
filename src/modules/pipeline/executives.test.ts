import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { UpstreamError } from '../../lib/errors.js';
import { executivesCollector, executiveRecords, parseCabinet, parseGovernors, withSavedParties } from './executives.js';
import type { SourceRow } from './records.js';

const STATES = [
  'AL', 'AK', 'AZ', 'AR', 'CA', 'CO', 'CT', 'DE', 'FL', 'GA', 'HI', 'ID', 'IL', 'IN', 'IA', 'KS', 'KY', 'LA', 'ME',
  'MD', 'MA', 'MI', 'MN', 'MS', 'MO', 'MT', 'NE', 'NV', 'NH', 'NJ', 'NM', 'NY', 'NC', 'ND', 'OH', 'OK', 'OR', 'PA',
  'RI', 'SC', 'SD', 'TN', 'TX', 'UT', 'VT', 'VA', 'WA', 'WV', 'WI', 'WY',
];

describe('executive roster', () => {
  it('reads sitting governors and skips a governor-elect and territories', () => {
    const rows = parseGovernors(`
      Alabama Gov. Kay Ivey
      Alaska Gov.-elect Someone Else
      Alaska Gov. Jonathan Kreiss-Tomkins
      American Samoa Gov. Pula Nikolao Pula
      New Jersey Gov. Mikie Sherrill
    `);
    expect(rows).toEqual([
      { state: 'AL', name: 'Kay Ivey' },
      { state: 'AK', name: 'Jonathan Kreiss-Tomkins' },
      { state: 'NJ', name: 'Mikie Sherrill' },
    ]);
  });

  it('reads Cabinet names and offices from the White House headings', () => {
    const rows = parseCabinet(`
      <h2>Marco Rubio</h2>
      <h3>Secretary of State</h3>
      <h2>Scott Bessent</h2>
      <h3>Secretary of the Treasury</h3>
    `);
    expect(rows).toEqual([
      { name: 'Marco Rubio', office: 'Secretary of State' },
      { name: 'Scott Bessent', office: 'Secretary of the Treasury' },
    ]);
  });

  it('builds the United States, the President, the Cabinet, and one governor office per state', () => {
    const cabinet = Array.from({ length: 15 }, (_, index) => ({
      name: `Member ${index + 1}`,
      office: `Secretary ${index + 1}`,
    }));
    const records = executiveRecords({
      governors: STATES.map((state) => ({ state, name: `Governor ${state}` })),
      cabinet,
    });
    expect(records[0]).toMatchObject({ entityType: 'JURISDICTION', fields: { geoid: 'US', type: 'NATION' } });
    const president = records.find((row) => row.fields.officeKey === 'seat:president');
    expect(president?.fields.fullName).toBe('Donald J. Trump');
    expect(president?.fields.selectionMethod).toBe('ELECTED');
    const justice = records.find((row) => row.fields.officeKey === 'seat:scotus-chief');
    expect(justice?.fields.selectionMethod).toBe('APPOINTED');
    const governor = records.find((row) => row.fields.officeKey === 'seat:governor:34');
    expect(governor?.fields).toMatchObject({ fullName: 'Governor NJ', jurisdictionType: 'STATE', jurisdictionGeoid: '34' });
    expect(records.filter((row) => row.fields.officeName === 'Governor')).toHaveLength(50);
  });

  it('adds the Montgomery County Executive as an elected county office with its own key', () => {
    const records = executiveRecords({
      governors: STATES.map((state) => ({ state, name: `Governor ${state}` })),
      cabinet: Array.from({ length: 15 }, (_, index) => ({ name: `M ${index}`, office: `S ${index}` })),
    });
    const executive = records.find((row) => row.fields.officeKey === 'seat:county-executive:24031');
    expect(executive?.fields).toMatchObject({
      fullName: 'Will Jawando',
      officeName: 'County Executive',
      jurisdictionType: 'COUNTY',
      jurisdictionGeoid: '24031',
      selectionMethod: 'ELECTED',
      termStart: '2026-12-07',
      phone: '240-777-2550',
    });
    // The council page import keys its offices "page:24031:<name>", so it never matches this one.
    expect(executive?.fields.officeKey?.startsWith('page:')).toBe(false);
    expect(records.filter((row) => row.fields.fullName === 'Marc Elrich')).toHaveLength(0);
  });

  it('uses the saved roster when the governors and Cabinet pages cannot be reached', async () => {
    const snap = await executivesCollector.fetch({
      source: source(),
      maxBytes: 1_000_000,
      fetch: { get: () => Promise.reject(new UpstreamError()) },
    });
    expect(snap.notice).toContain('saved roster');
    const records = executivesCollector.normalise(snap);
    expect(records.find((row) => row.fields.officeKey === 'seat:governor:34')?.fields.fullName).toBe('Mikie Sherrill');
    expect(records.find((row) => row.fields.fullName === 'Marco Rubio')?.fields.officeName).toBe('Secretary of State');
  });

  it('accepts the saved roster file', () => {
    const saved = JSON.parse(readFileSync(new URL('../../../data/executives.json', import.meta.url), 'utf8')) as {
      governors: { state: string; name: string }[];
      cabinet: { name: string; office: string }[];
    };
    const records = executiveRecords(saved);
    expect(
      new Set(records.filter((row) => row.fields.officeName === 'Governor').map((row) => row.fields.officeKey)).size,
    ).toBe(50);
    expect(records.some((row) => row.fields.fullName === 'Donald J. Trump')).toBe(true);
    const maryland = records.filter((row) => row.fields.officeKey === 'seat:governor:24');
    expect(maryland[0]?.fields).toMatchObject({
      fullName: 'Wes Moore',
      termStart: '2023-01-18',
      termEnd: '2027-01-20',
    });
    expect(maryland[1]?.fields).toMatchObject({
      fullName: 'Wes Moore',
      termStart: '2027-01-20',
      termEnd: '2031-01-15',
    });
  });

  it('gives every saved governor a party', () => {
    const saved = JSON.parse(readFileSync(new URL('../../../data/executives.json', import.meta.url), 'utf8')) as {
      governors: { state: string; name: string }[];
      cabinet: { name: string; office: string }[];
    };
    const governors = executiveRecords(saved).filter((row) => row.fields.officeName === 'Governor');
    expect(governors.every((row) => row.fields.party === 'Republican' || row.fields.party === 'Democratic')).toBe(true);
    expect(governors.find((row) => row.fields.state === 'AL')?.fields.party).toBe('Republican');
    expect(governors.find((row) => row.fields.state === 'NJ')?.fields.party).toBe('Democratic');
    const current = [];
    const seen = new Set();
    for (const row of governors) {
      const key = row.fields.officeKey ?? '';
      if (seen.has(key)) continue;
      seen.add(key);
      current.push(row);
    }
    expect(current.every((row) => row.fields.termStart && row.fields.termEnd)).toBe(true);
  });

  it('keeps a saved party only while the same person is governor', () => {
    const saved = [
      { state: 'VA', name: 'Abigail Spanberger', party: 'Democratic' },
      { state: 'OH', name: 'Mike DeWine', party: 'Republican' },
    ];
    expect(
      withSavedParties(
        [
          { state: 'VA', name: 'Abigail D. Spanberger' },
          { state: 'OH', name: 'Somebody Else' },
        ],
        saved,
      ),
    ).toEqual([
      { state: 'VA', name: 'Abigail D. Spanberger', party: 'Democratic' },
      { state: 'OH', name: 'Somebody Else' },
    ]);
  });
});

function source(): SourceRow {
  return {
    id: '11111111-1111-4111-8111-111111111111',
    name: 'Executives',
    publisher: 'Fixture',
    url: 'https://www.nga.org/governors/',
    termsUrl: 'https://www.nga.org/governors/',
    method: 'BULK',
    schedule: 'WEEKLY',
    freshnessDays: 14,
    levels: ['FEDERAL', 'STATE'],
    collectorKey: 'civic.executives',
    active: true,
    lastRunAt: null,
    config: {},
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
  };
}
