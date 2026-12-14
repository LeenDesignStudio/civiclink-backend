import { describe, expect, it } from 'vitest';
import { lowerChamberTitle, seatFields, splitSharedSeats } from './seats.js';
import type { NormalisedRecord } from './types.js';

function member(id: string, officeKey: string, termStart: string | null): NormalisedRecord {
  return {
    matchKey: `openstates:${id}`,
    entityType: 'OFFICIAL',
    fields: { officeKey, termStart, officeName: officeKey.startsWith('seat:sldu') ? 'State Senator' : 'State Representative' },
  };
}

describe('splitSharedSeats', () => {
  it('gives each member of a multi-member district a seat, longest serving first', () => {
    const records = splitSharedSeats([
      member('c', 'seat:sldl:24004', '2023-01-11'),
      member('a', 'seat:sldl:24004', '2019-01-09'),
      member('b', 'seat:sldl:24004', '2023-01-11'),
      member('d', 'seat:sldu:24004', '2023-01-11'),
    ]);
    const keys = Object.fromEntries(records.map((row) => [row.matchKey, row.fields.officeKey]));
    expect(keys).toEqual({
      'openstates:a': 'seat:sldl:24004',
      'openstates:b': 'seat:sldl:24004:2',
      'openstates:c': 'seat:sldl:24004:3',
      'openstates:d': 'seat:sldu:24004',
    });
    const names = Object.fromEntries(records.map((row) => [row.matchKey, row.fields.officeName]));
    expect(names).toEqual({
      'openstates:a': 'State Representative (Seat 1)',
      'openstates:b': 'State Representative (Seat 2)',
      'openstates:c': 'State Representative (Seat 3)',
      'openstates:d': 'State Senator',
    });
  });

  it('leaves single-member districts and other offices alone', () => {
    const records = splitSharedSeats([
      member('a', 'seat:sldl:24001', null),
      member('b', 'seat:cd:2404', null),
      member('c', 'seat:cd:2404', null),
    ]);
    expect(records.map((row) => row.fields.officeKey)).toEqual([
      'seat:sldl:24001',
      'seat:cd:2404',
      'seat:cd:2404',
    ]);
  });
});

describe('lower chamber titles', () => {
  it('calls Maryland, Virginia and West Virginia members State Delegate', () => {
    expect(lowerChamberTitle('MD')).toBe('State Delegate');
    expect(lowerChamberTitle('va')).toBe('State Delegate');
    expect(lowerChamberTitle('WV')).toBe('State Delegate');
    expect(lowerChamberTitle('PA')).toBe('State Representative');
    const seat = seatFields({
      state: 'MD', kind: 'lower', district: '17', senateClass: null, stateRank: null, personKey: 'p',
      start: null, end: null, email: null, photoUrl: null, website: null,
    });
    expect(seat).toMatchObject({ officeName: 'State Delegate', title: 'State Delegate', officeKey: 'seat:sldl:24017' });
  });
});
