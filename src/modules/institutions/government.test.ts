import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { OfficeRecord } from '../civic/civic.dto.js';
import { districtLabel, seatHolders } from '../civic/civic.service.js';
import { deriveConstituency, officeTitle, partyAffiliation } from '../civic/office-classification.js';
import { isSuccessor } from '../civic/seat-transition.js';
import { isFixtureName } from '../lookup/fixtures.js';
import { districtSeatTarget } from '../pipeline/arcgis.js';
import { genericInstitution, linkMatches, parseGovernmentFile, type LinkableOffice } from './government-catalog.js';

const NOW = new Date('2026-12-24T12:00:00.000Z');
const day = (iso: string) => new Date(`${iso}T00:00:00.000Z`);

type Held = NonNullable<OfficeRecord['currentTerm']>;
function held(id: string, termStart: string | null, termEnd: string | null, status: Held['status'] = 'ELECTED'): Held {
  return {
    status,
    termStart: termStart ? day(termStart) : null,
    termEnd: termEnd ? day(termEnd) : null,
    electedYear: null,
    official: {
      id,
      slug: id,
      fullName: id,
      displayName: null,
      party: null,
      photoUrl: null,
      status: 'ACTIVE',
      bio: null,
      education: null,
      birthState: null,
      phone: null,
      email: null,
      positions: null,
    },
  };
}

function office(name: string, type: string, extra: Partial<LinkableOffice['jurisdiction']> = {}): LinkableOffice {
  return {
    id: 'o1',
    slug: 'o1',
    name,
    jurisdiction: { id: 'abcdef12-0000-4000-8000-000000000000', type, geoid: null, state: 'MD', name: 'Somewhere', level: 'STATE', ...extra },
  };
}

describe('constituency and party', () => {
  it('derives the constituency from selection, jurisdiction and title', () => {
    expect(deriveConstituency({ name: 'President', selectionMethod: 'ELECTED', jurisdiction: { type: 'NATION' } })).toBe('NATIONWIDE');
    expect(deriveConstituency({ name: 'Governor', selectionMethod: 'ELECTED', jurisdiction: { type: 'STATE' } })).toBe('STATEWIDE');
    expect(deriveConstituency({ name: 'State Delegate', selectionMethod: 'ELECTED', jurisdiction: { type: 'STATE_HOUSE_DISTRICT' } })).toBe('DISTRICT');
    expect(deriveConstituency({ name: 'Board of Education Member, District 3', selectionMethod: 'ELECTED', jurisdiction: { type: 'SCHOOL_DISTRICT' } })).toBe('DISTRICT');
    expect(deriveConstituency({ name: 'Councilmember, At-Large', selectionMethod: 'ELECTED', jurisdiction: { type: 'COUNTY' } })).toBe('AT_LARGE');
    expect(deriveConstituency({ name: 'State Treasurer', selectionMethod: 'APPOINTED', jurisdiction: { type: 'STATE' } })).toBe('APPOINTED');
  });

  it('separates Independent, Nonpartisan, No Party Affiliation and Unknown', () => {
    expect(partyAffiliation('Democratic', true)).toBe('DEMOCRATIC');
    expect(partyAffiliation('Democrat', null)).toBe('DEMOCRATIC');
    expect(partyAffiliation('Republican', null)).toBe('REPUBLICAN');
    expect(partyAffiliation('Independent', null)).toBe('INDEPENDENT');
    expect(partyAffiliation('Independence Party', null)).toBe('OTHER');
    expect(partyAffiliation('Nonpartisan', null)).toBe('NONPARTISAN');
    expect(partyAffiliation('Unaffiliated', null)).toBe('NO_PARTY_AFFILIATION');
    expect(partyAffiliation('No Party Affiliation', null)).toBe('NO_PARTY_AFFILIATION');
    expect(partyAffiliation(null, false)).toBe('NONPARTISAN');
    expect(partyAffiliation(null, null)).toBe('UNKNOWN');
    expect(partyAffiliation('  ', true)).toBe('UNKNOWN');
  });
});

describe('election transitions', () => {
  it('keeps the incumbent until the official-elect term begins', () => {
    const incumbent = held('elrich', '2018-12-03', '2026-12-07');
    const elect = held('jawando', '2026-12-07', null);
    const before = seatHolders({ currentTerm: incumbent, incomingTerm: elect }, new Date('2026-12-01T00:00:00.000Z'));
    expect(before.holder?.official.id).toBe('elrich');
    expect(before.elect?.official.id).toBe('jawando');
    const after = seatHolders({ currentTerm: incumbent, incomingTerm: elect }, NOW);
    expect(after).toMatchObject({ holder: { official: { id: 'jawando' } }, elect: null });
  });

  it('ignores past or unrelated non-current terms', () => {
    const incumbent = held('harrison', '2019-01-09', null);
    const other = held('coley', '2026-01-13', null);
    expect(seatHolders({ currentTerm: incumbent, incomingTerm: other }, NOW)).toMatchObject({
      holder: { official: { id: 'harrison' } },
      elect: null,
    });
    expect(isSuccessor({ termStart: day('2019-01-09'), termEnd: null }, { termStart: day('2026-01-13') })).toBe(false);
    expect(isSuccessor({ termStart: day('2019-01-09'), termEnd: day('2026-01-13') }, { termStart: day('2026-01-13') })).toBe(true);
    expect(isSuccessor({ termStart: day('2026-01-13'), termEnd: day('2026-01-13') }, { termStart: day('2026-01-13') })).toBe(false);
  });

  it('labels district seats with the body and district only', () => {
    const base = {
      seatLabel: null,
      jurisdiction: { id: 'j', name: 'State House District 17', level: 'STATE', type: 'STATE_HOUSE_DISTRICT', districtCode: '17', state: 'MD', website: null },
      institution: { id: 'i', slug: 'md-house-of-delegates', name: 'Maryland House of Delegates', shortName: 'House of Delegates', partisan: true },
    } as unknown as Pick<OfficeRecord, 'name' | 'seatLabel' | 'jurisdiction' | 'institution'>;
    expect(districtLabel({ ...base, name: 'State Delegate' }, 'DISTRICT')).toBe('House of Delegates — District 17');
    expect(districtLabel({ ...base, name: 'State Delegate' }, 'AT_LARGE')).toBeNull();
  });
});

describe('district seats', () => {
  it('moves county district seats onto the council and board districts', () => {
    expect(districtSeatTarget({ type: 'COUNTY', geoid: '24031' }, 'Councilmember, District 3')).toEqual({
      type: 'COUNTY_COUNCIL_DISTRICT',
      geoid: '24031-CC3',
    });
    expect(districtSeatTarget({ type: 'SCHOOL_DISTRICT', geoid: '2400480' }, 'Board of Education Member, District 2', '24031')).toEqual({
      type: 'SCHOOL_BOARD_DISTRICT',
      geoid: '24031-SB2',
    });
    expect(districtSeatTarget({ type: 'COUNTY', geoid: '24031' }, 'Councilmember, At-Large')).toBeNull();
    expect(districtSeatTarget({ type: 'SCHOOL_DISTRICT', geoid: '2400480' }, 'Board of Education Member, District 2')).toBeNull();
  });
});

describe('government catalog', () => {
  const folder = path.join(process.cwd(), 'data', 'government');
  const files = readdirSync(folder)
    .filter((name) => name.endsWith('.json'))
    .map((name) => parseGovernmentFile(JSON.parse(readFileSync(path.join(folder, name), 'utf8')), name));

  it('parses every curated file with unique slugs and https sources', () => {
    const slugs = files.flatMap((file) => file.institutions.map((institution) => institution.slug));
    expect(new Set(slugs).size).toBe(slugs.length);
    for (const slug of ['us-senate', 'us-house', 'md-house-of-delegates', 'md-supreme-court', 'md-montgomery-county-council', 'md-rockville-city-council', 'md-mcps-board-of-education', 'wmata']) {
      expect(slugs).toContain(slug);
    }
    for (const file of files) {
      for (const entry of file.offices) {
        expect(slugs).toContain(entry.institution);
        expect(entry.sourceUrl).toMatch(/^https:\/\//);
        // "(Seat N)" only keeps same-titled seats apart in storage; the displayed title drops it.
        expect(officeTitle(entry.name)).not.toMatch(/Seat \d+/);
      }
    }
  });

  it('rejects a malformed file', () => {
    expect(() => parseGovernmentFile({ verifiedAt: 'yesterday', institutions: [] }, 'bad.json')).toThrow(/bad\.json/);
  });

  it('links council seats by jurisdiction and title', () => {
    const council = files.flatMap((file) => file.institutions).find((entry) => entry.slug === 'md-montgomery-county-council');
    const seat = office('Councilmember, District 3', 'COUNTY_COUNCIL_DISTRICT', { geoid: '24031-CC3' });
    const executive = office('County Executive', 'COUNTY', { geoid: '24031' });
    expect(council?.links.some((link) => linkMatches(link, seat))).toBe(true);
    expect(council?.links.some((link) => linkMatches(link, executive))).toBe(false);
  });

  it('names generic institutions by their official chamber names', () => {
    expect(genericInstitution(office('State Delegate', 'STATE_HOUSE_DISTRICT'))).toMatchObject({ slug: 'md-house', name: 'Maryland House of Delegates' });
    expect(genericInstitution(office('State Assembly Member', 'STATE_HOUSE_DISTRICT', { state: 'CA' }))).toMatchObject({ name: 'California State Assembly' });
    expect(genericInstitution(office('State Senator', 'STATE_SENATE_DISTRICT', { state: 'NE' }))).toMatchObject({ name: 'Nebraska Legislature', partisan: false });
    const fallback = genericInstitution(office('Clerk of the Circuit Court', 'COUNTY', { name: 'Frederick County', level: 'COUNTY' }));
    expect(fallback.slug).toMatch(/^body-clerk-of-the-circuit-court-abcdef12$/);
    expect(fallback.name).toBe('Clerk of the Circuit Court, Frederick County');
  });
});

describe('fixture jurisdictions', () => {
  it('drops test and fixture names but keeps real places', () => {
    for (const name of ['Test', 'Test City', 'test-1', 'Fixture County', 'Dummy', 'Placeholder Town']) expect(isFixtureName(name)).toBe(true);
    for (const name of ['Sample City', 'Testerville', 'Rockville', 'Dummyville Township']) expect(isFixtureName(name)).toBe(false);
  });
});
