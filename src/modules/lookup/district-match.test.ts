import { describe, expect, it } from 'vitest';
import { emptyKindStatus, kindStatus, placeMatchStatus, districtKindOf } from './district-match.js';
import type { LevelSnapshot } from './lookup.dto.js';

const A = { id: 'a', name: 'District A', type: 'CONGRESSIONAL_DISTRICT' as const };
const B = { id: 'b', name: 'District B', type: 'CONGRESSIONAL_DISTRICT' as const };

function level(members: LevelSnapshot['members'], confidence: LevelSnapshot['confidence'] = 'EXACT'): LevelSnapshot {
  return { level: 'FEDERAL', confidence, members };
}

describe('placeMatchStatus', () => {
  it('confirms a precise point that is not near the edge', () => {
    expect(placeMatchStatus(A, level([A]), { method: 'ADDRESS', precise: true })).toBe('CONFIRMED');
    expect(placeMatchStatus(A, level([A]), { method: 'DEVICE', precise: true })).toBe('CONFIRMED');
  });

  it('only estimates an imprecise point or one near the edge', () => {
    expect(placeMatchStatus(A, level([A]), { method: 'ADDRESS', precise: false })).toBe('ESTIMATED');
    const near = { ...A, near: true };
    expect(placeMatchStatus(near, level([near]), { method: 'ADDRESS', precise: true })).toBe('ESTIMATED');
  });

  it('never confirms from a ZIP code or a mailing city alone', () => {
    expect(placeMatchStatus(A, level([A]), { method: 'ZIP', precise: null })).toBe('ESTIMATED');
    expect(placeMatchStatus(A, level([A]), { method: 'CITY_STATE', precise: null })).toBe('ESTIMATED');
    expect(placeMatchStatus(A, level([A]), { method: 'ZIP', precise: true })).toBe('ESTIMATED');
  });

  it('asks for confirmation when two places of the same type match', () => {
    expect(placeMatchStatus(A, level([A, B], 'MULTIPLE'), { method: 'ZIP', precise: null })).toBe('NEEDS_CONFIRMATION');
    expect(placeMatchStatus(A, level([A, B]), { method: 'ADDRESS', precise: true })).toBe('NEEDS_CONFIRMATION');
  });

  it('falls back to the level confidence for lookups saved before precision was recorded', () => {
    expect(placeMatchStatus(A, level([A], 'EXACT'), { method: 'ADDRESS', precise: null })).toBe('CONFIRMED');
    expect(placeMatchStatus(A, level([A], 'LIKELY'), { method: 'ADDRESS', precise: null })).toBe('ESTIMATED');
  });

  it('always confirms the nation', () => {
    const nation = { id: 'us', name: 'United States', type: 'NATION' as const };
    expect(placeMatchStatus(nation, level([nation]), { method: 'ZIP', precise: null })).toBe('CONFIRMED');
  });
});

describe('emptyKindStatus', () => {
  it('is NOT_APPLICABLE where the district does not exist', () => {
    expect(emptyKindStatus('STATE_HOUSE', 'NE', null)).toBe('NOT_APPLICABLE');
    expect(emptyKindStatus('STATE_SENATE', 'DC', null)).toBe('NOT_APPLICABLE');
  });

  it('is NOT_APPLICABLE outside every district CivicLink holds for the state', () => {
    expect(emptyKindStatus('MUNICIPALITY', 'MD', new Set(['MUNICIPALITY', 'COUNTY']))).toBe('NOT_APPLICABLE');
  });

  it('is DATA_UNAVAILABLE when CivicLink holds none of the kind, or does not know the state', () => {
    expect(emptyKindStatus('COUNTY_COUNCIL', 'MD', new Set(['MUNICIPALITY', 'COUNTY']))).toBe('DATA_UNAVAILABLE');
    expect(emptyKindStatus('COUNTY_COUNCIL', 'MD', null)).toBe('DATA_UNAVAILABLE');
    expect(emptyKindStatus('CONGRESSIONAL', null, new Set(['CONGRESSIONAL_DISTRICT']))).toBe('DATA_UNAVAILABLE');
  });
});

describe('kindStatus', () => {
  it('uses the one place, flags two of the same type, and leaves none to the caller', () => {
    const cd = 'CONGRESSIONAL_DISTRICT' as const;
    expect(kindStatus([{ type: cd, matchStatus: 'ESTIMATED' }])).toBe('ESTIMATED');
    expect(kindStatus([{ type: cd, matchStatus: 'CONFIRMED' }, { type: cd, matchStatus: 'CONFIRMED' }])).toBe(
      'NEEDS_CONFIRMATION',
    );
    expect(kindStatus([])).toBeNull();
  });

  it('does not ask to confirm a city and its ward; it takes the less certain of the two', () => {
    expect(
      kindStatus([
        { type: 'MUNICIPALITY', matchStatus: 'CONFIRMED' },
        { type: 'WARD', matchStatus: 'CONFIRMED' },
      ]),
    ).toBe('CONFIRMED');
    expect(
      kindStatus([
        { type: 'SCHOOL_DISTRICT', matchStatus: 'CONFIRMED' },
        { type: 'SCHOOL_BOARD_DISTRICT', matchStatus: 'ESTIMATED' },
      ]),
    ).toBe('ESTIMATED');
  });

  it('groups wards with municipalities and every school district type under SCHOOL', () => {
    expect(districtKindOf('WARD')).toBe('MUNICIPALITY');
    expect(districtKindOf('COMMUNITY_COLLEGE_DISTRICT')).toBe('SCHOOL');
    expect(districtKindOf('COUNTY')).toBeNull();
  });

  it('asks to confirm a city that covers only part of a ZIP code', () => {
    const member = { id: 'r', name: 'Rockville', type: 'MUNICIPALITY' as const, partial: true };
    const level = { level: 'MUNICIPAL' as const, confidence: 'EXACT' as const, members: [member] };
    expect(placeMatchStatus(member, level, { method: 'ZIP', precise: null })).toBe('NEEDS_CONFIRMATION');
    const whole = { ...member, partial: undefined };
    expect(placeMatchStatus(whole, { ...level, members: [whole] }, { method: 'ZIP', precise: null })).toBe('ESTIMATED');
  });
});
