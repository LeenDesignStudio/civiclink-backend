import { describe, expect, it } from 'vitest';
import { executiveRecords, parseCabinet, parseGovernors } from './executives.js';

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
});
