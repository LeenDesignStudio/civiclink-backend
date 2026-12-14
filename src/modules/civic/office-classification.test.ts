import { describe, expect, it } from 'vitest';
import type { GovLevel, JurisdictionType } from './civic.dto.js';
import { classifyOffice, officeTitle, seatStatus } from './office-classification.js';

function classify(name: string, type: JurisdictionType, level: GovLevel, officeType: 'ELECTED' | 'APPOINTED' = 'ELECTED') {
  return classifyOffice({ name, officeType, jurisdiction: { type, level } });
}

describe('classifyOffice', () => {
  it.each([
    ['President of the United States', 'NATION', 'FEDERAL', 'EXECUTIVE', 'NATIONAL_LEADERSHIP'],
    ['Secretary of Homeland Security', 'NATION', 'FEDERAL', 'EXECUTIVE', 'NATIONAL_LEADERSHIP'],
    ['United States Trade Representative', 'NATION', 'FEDERAL', 'EXECUTIVE', 'NATIONAL_LEADERSHIP'],
    ['Chief Justice of the United States', 'NATION', 'FEDERAL', 'JUDICIAL', 'JUDICIAL'],
    ['Associate Justice of the Supreme Court, Seat 3', 'NATION', 'FEDERAL', 'JUDICIAL', 'JUDICIAL'],
    ['Attorney General', 'NATION', 'FEDERAL', 'EXECUTIVE', 'NATIONAL_LEADERSHIP'],
    ['United States Senator, Class 1', 'STATE', 'STATE', 'LEGISLATIVE', 'STATEWIDE'],
    ['Governor', 'STATE', 'STATE', 'EXECUTIVE', 'STATEWIDE'],
    ['United States Representative', 'CONGRESSIONAL_DISTRICT', 'FEDERAL', 'LEGISLATIVE', 'DIRECT'],
    ['State Senator', 'STATE_SENATE_DISTRICT', 'STATE', 'LEGISLATIVE', 'DIRECT'],
    ['State Representative (Seat 2)', 'STATE_HOUSE_DISTRICT', 'STATE', 'LEGISLATIVE', 'DIRECT'],
    ['Councilmember, District 3', 'COUNTY', 'COUNTY', 'LEGISLATIVE', 'DIRECT'],
    ['Mayor', 'MUNICIPALITY', 'MUNICIPAL', 'EXECUTIVE', 'DIRECT'],
    ['Board of Education Member, District 2', 'SCHOOL_DISTRICT', 'EDUCATION', 'OTHER', 'DIRECT'],
    ['Clerk of the Circuit Court', 'COUNTY', 'COUNTY', 'JUDICIAL', 'JUDICIAL'],
    ['County Commissioner, District 2', 'COUNTY', 'COUNTY', 'LEGISLATIVE', 'DIRECT'],
    ['Commissioner of the Revenue', 'COUNTY', 'COUNTY', 'EXECUTIVE', 'DIRECT'],
  ] as const)('%s on %s is %s / %s', (name, type, level, branch, representation) => {
    expect(classify(name, type, level)).toEqual({ branch, representation });
  });

  it('keeps what staff stored', () => {
    expect(
      classifyOffice({
        name: 'Mayor',
        jurisdiction: { type: 'MUNICIPALITY', level: 'MUNICIPAL' },
        branch: 'OTHER',
        representation: 'STATEWIDE',
      }),
    ).toEqual({ branch: 'OTHER', representation: 'STATEWIDE' });
  });

  it('treats an unnamed appointed office as executive and an unknown elected one as other', () => {
    expect(classify('Port Warden', 'MUNICIPALITY', 'MUNICIPAL', 'APPOINTED').branch).toBe('EXECUTIVE');
    expect(classify('Port Warden', 'MUNICIPALITY', 'MUNICIPAL').branch).toBe('OTHER');
  });
});

describe('seatStatus', () => {
  const now = new Date('2026-12-15T00:00:00Z');
  it('reports vacant, acting, elect and active seats', () => {
    expect(seatStatus({ vacant: true, termStatus: null, termStart: null, now })).toBe('VACANT');
    expect(seatStatus({ vacant: false, termStatus: 'ACTING', termStart: null, now })).toBe('ACTING');
    expect(seatStatus({ vacant: false, termStatus: 'ELECTED', termStart: new Date('2027-01-03T00:00:00Z'), now })).toBe('ELECT');
    expect(seatStatus({ vacant: false, termStatus: 'ELECTED', termStart: new Date('2025-01-03T00:00:00Z'), now })).toBe('ACTIVE');
    expect(seatStatus({ vacant: false, termStatus: null, termStart: null, now })).toBe('ACTIVE');
  });
});

describe('officeTitle', () => {
  it('drops the seat numbers CivicLink adds and keeps real designations', () => {
    expect(officeTitle('Councilmember, At-Large (Seat 2)')).toBe('Councilmember, At-Large');
    expect(officeTitle('State Delegate (Seat 3)')).toBe('State Delegate');
    expect(officeTitle('Associate Justice of the Supreme Court, Seat 4')).toBe('Associate Justice of the Supreme Court');
    expect(officeTitle('Councilmember, District 3')).toBe('Councilmember, District 3');
    expect(officeTitle('United States Senator, Class 1')).toBe('United States Senator, Class 1');
    expect(officeTitle('Mayor')).toBe('Mayor');
  });
});
