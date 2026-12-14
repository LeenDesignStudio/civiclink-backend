import { describe, expect, it } from 'vitest';
import { parseLevelDetail, type LevelDetail } from './lookup.dto.js';
import { toJson } from './lookup.repo.js';

describe('saved level detail', () => {
  it('keeps near, partial and precise, which the match status reads back', () => {
    const detail: LevelDetail = {
      precise: true,
      levels: [
        {
          level: 'FEDERAL',
          confidence: 'LIKELY',
          members: [{ id: 'cd', name: 'Congressional District 8', type: 'CONGRESSIONAL_DISTRICT', near: true }],
        },
        {
          level: 'MUNICIPAL',
          confidence: 'EXACT',
          members: [{ id: 'city', name: 'Rockville', type: 'MUNICIPALITY', partial: true }],
        },
      ],
    };
    expect(parseLevelDetail(JSON.parse(JSON.stringify(toJson(detail))))).toEqual(detail);
  });

  it('writes nothing extra for lookups without the flags', () => {
    const detail: LevelDetail = {
      levels: [{ level: 'COUNTY', confidence: 'EXACT', members: [{ id: 'c', name: 'Montgomery', type: 'COUNTY' }] }],
    };
    expect(toJson(detail)).toEqual(detail);
  });
});
