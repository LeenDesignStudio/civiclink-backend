import { describe, expect, it } from 'vitest';
import { cardRank } from './lookup.service.js';

const office = (name: string, selectionMethod: string, representation: string, branch: string, type: string) => ({
  name,
  selectionMethod,
  representation,
  branch,
  jurisdiction: { type },
});

describe('card office order', () => {
  it('lists the resident’s elected officials before the Cabinet and the courts', () => {
    const federal = [
      office('Secretary of State', 'APPOINTED', 'NATIONAL_LEADERSHIP', 'EXECUTIVE', 'NATION'),
      office('Chief Justice', 'APPOINTED', 'JUDICIAL', 'JUDICIAL', 'NATION'),
      office('United States Representative', 'ELECTED', 'DIRECT', 'LEGISLATIVE', 'CONGRESSIONAL_DISTRICT'),
      office('United States Senator', 'ELECTED', 'STATEWIDE', 'LEGISLATIVE', 'STATE'),
      office('President', 'ELECTED', 'NATIONAL_LEADERSHIP', 'EXECUTIVE', 'NATION'),
    ];
    expect([...federal].sort((a, b) => cardRank(a) - cardRank(b)).map((o) => o.name)).toEqual([
      'President',
      'United States Senator',
      'United States Representative',
      'Secretary of State',
      'Chief Justice',
    ]);
  });

  it('puts the Governor, then the State Senator, then the Delegates', () => {
    const state = [
      office('State Delegate', 'ELECTED', 'DIRECT', 'LEGISLATIVE', 'STATE_HOUSE_DISTRICT'),
      office('State Senator', 'ELECTED', 'DIRECT', 'LEGISLATIVE', 'STATE_SENATE_DISTRICT'),
      office('Governor', 'ELECTED', 'STATEWIDE', 'EXECUTIVE', 'STATE'),
    ];
    expect([...state].sort((a, b) => cardRank(a) - cardRank(b)).map((o) => o.name)).toEqual([
      'Governor',
      'State Senator',
      'State Delegate',
    ]);
  });
});
