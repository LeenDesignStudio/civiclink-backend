import { describe, expect, it } from 'vitest';
import { ValidationError } from '../../lib/errors.js';
import { parseUpsertJurisdiction, parseUpsertOfficial } from './civic.inputs.js';
import type { OfficeRecord } from './civic.dto.js';
import { sortDelegation, sortPositions } from './civic.repo.js';

const BASE = {
  fullName: 'Ada Lovelace',
  sourceId: '11111111-1111-4111-8111-111111111111',
  lastUpdatedAt: '2026-01-15T00:00:00.000Z',
};

describe('sortPositions', () => {
  it('puts current positions first, then newest start year, unknown years last', () => {
    const rows = [
      { title: 'Old', startYear: 2001, endYear: 2004, sortOrder: 0 },
      { title: 'Unknown', startYear: null, endYear: 2010, sortOrder: 1 },
      { title: 'Current A', startYear: 2019, endYear: null, sortOrder: 2 },
      { title: 'Recent', startYear: 2015, endYear: 2018, sortOrder: 3 },
      { title: 'Current B', startYear: 2023, endYear: null, sortOrder: 4 },
    ];
    expect(sortPositions(rows).map((row) => row.title)).toEqual(['Current B', 'Current A', 'Recent', 'Old', 'Unknown']);
  });
});

describe('parseUpsertOfficial profile fields', () => {
  it('leaves omitted profile fields undefined so stored values are kept', () => {
    const parsed = parseUpsertOfficial(BASE);
    for (const key of ['bio', 'education', 'birthState', 'termStart', 'phone', 'email', 'positions'] as const) {
      expect(parsed[key]).toBeUndefined();
    }
  });

  it('treats null and empty values as a clear', () => {
    const parsed = parseUpsertOfficial({ ...BASE, bio: '', birthState: null, education: null, positions: null, termStart: null });
    expect(parsed).toMatchObject({ bio: null, birthState: null, education: [], positions: [], termStart: null });
  });

  it('normalizes paragraphs and rejects HTML in the bio', () => {
    expect(parseUpsertOfficial({ ...BASE, bio: ' One.\r\n\r\n\r\nTwo. ' }).bio).toBe('One.\n\nTwo.');
    expect(() => parseUpsertOfficial({ ...BASE, bio: 'Hi <b>there</b>' })).toThrow(ValidationError);
  });

  it('rejects a position that ends before it starts', () => {
    expect(() =>
      parseUpsertOfficial({ ...BASE, positions: [{ title: 'Mayor', startYear: 2020, endYear: 2010 }] }),
    ).toThrow(ValidationError);
  });
});

describe('parseUpsertJurisdiction website', () => {
  const jurisdiction = { name: 'Maryland', level: 'STATE', type: 'STATE', sourceId: BASE.sourceId, lastUpdatedAt: BASE.lastUpdatedAt };

  it('accepts only absolute https URLs', () => {
    expect(parseUpsertJurisdiction({ ...jurisdiction, website: 'https://www.maryland.gov' }).website).toBe(
      'https://www.maryland.gov',
    );
    expect(() => parseUpsertJurisdiction({ ...jurisdiction, website: 'http://www.maryland.gov' })).toThrow(ValidationError);
    expect(() => parseUpsertJurisdiction({ ...jurisdiction, website: 'www.maryland.gov' })).toThrow(ValidationError);
  });
});

describe('sortDelegation', () => {
  const office = (id: string, name: string, type: 'STATE' | 'CONGRESSIONAL_DISTRICT', districtCode: string | null) =>
    ({ id, name, jurisdiction: { type, districtCode } }) as unknown as OfficeRecord;

  it('lists senators by class, then representatives by district number', () => {
    const sorted = sortDelegation([
      office('r10', 'United States Representative', 'CONGRESSIONAL_DISTRICT', '4810'),
      office('s2', 'United States Senator, Class 2', 'STATE', null),
      office('r2', 'United States Representative', 'CONGRESSIONAL_DISTRICT', '4802'),
      office('s1', 'United States Senator, Class 1', 'STATE', null),
      office('r9', 'United States Representative', 'CONGRESSIONAL_DISTRICT', '4809'),
    ]);
    expect(sorted.map((row) => row.id)).toEqual(['s1', 's2', 'r2', 'r9', 'r10']);
  });

  it('puts an at-large seat (district 00) after the senators', () => {
    const sorted = sortDelegation([
      office('at-large', 'United States Representative', 'CONGRESSIONAL_DISTRICT', '0200'),
      office('s3', 'United States Senator, Class 3', 'STATE', null),
    ]);
    expect(sorted.map((row) => row.id)).toEqual(['s3', 'at-large']);
  });
});
