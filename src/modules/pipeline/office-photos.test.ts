import { describe, expect, it } from 'vitest';
import { commonsThumb, matchParties, matchPhotos, partyName, sameName } from './office-photos.js';

describe('office photos', () => {
  it('matches names on first name and surname, ignoring initials and suffixes', () => {
    expect(sameName('Donald Trump', 'Donald J. Trump')).toBe(true);
    expect(sameName('John Roberts', 'John G. Roberts, Jr.')).toBe(true);
    expect(sameName('Robert F. Kennedy Jr.', 'Robert F. Kennedy, Jr.')).toBe(true);
    expect(sameName('James Butcher', 'Wes Moore')).toBe(false);
    expect(sameName('Chris Wright', 'Christopher Wright')).toBe(true);
    expect(sameName('Chris Wright', 'Chris Right')).toBe(false);
  });

  it('uses a photo only when the current holder of that office has the roster name', () => {
    const photos = matchPhotos(
      [
        { key: 'gov:MD', fullName: 'Wes Moore', positionLabels: ['Governor of Maryland'] },
        {
          key: 'energy',
          fullName: 'Chris Wright',
          positionLabels: ['United States Secretary of Energy'],
        },
      ],
      [
        {
          person: 'Q1',
          position: 'Governor of Maryland',
          name: 'James Butcher',
          image: 'http://commons.wikimedia.org/wiki/Special:FilePath/Wrong.jpg',
        },
        {
          person: 'Q2',
          position: 'Governor of Maryland',
          name: 'Wes Moore',
          image: 'http://commons.wikimedia.org/wiki/Special:FilePath/Moore%20candid.jpg',
        },
        {
          person: 'Q2',
          position: 'Governor of Maryland',
          name: 'Wes Moore',
          image:
            'http://commons.wikimedia.org/wiki/Special:FilePath/Wes%20Moore%20Official%20Portrait.jpg',
        },
        {
          person: 'Q3',
          position: 'Mayor of Somewhere',
          name: 'Chris Wright',
          image: 'http://commons.wikimedia.org/wiki/Special:FilePath/Other.jpg',
        },
      ],
    );
    expect(decodeURIComponent(photos.get('gov:MD') ?? '')).toContain(
      'Wes_Moore_Official_Portrait.jpg',
    );
    expect(photos.has('energy')).toBe(false);
  });

  it('gives no photo when two different people with the name held the office', () => {
    const photos = matchPhotos(
      [{ key: 'sen', fullName: 'John Smith', positionLabels: ['member of the Ohio Senate'] }],
      [
        {
          person: 'Q10',
          position: 'member of the Ohio Senate',
          name: 'John Smith',
          image: 'http://commons.wikimedia.org/wiki/Special:FilePath/A.jpg',
        },
        {
          person: 'Q11',
          position: 'member of the Ohio Senate',
          name: 'John A. Smith',
          image: 'http://commons.wikimedia.org/wiki/Special:FilePath/B.jpg',
        },
      ],
    );
    expect(photos.size).toBe(0);
  });

  it('turns a Commons file path into an upload.wikimedia.org thumbnail', () => {
    expect(
      commonsThumb(
        'http://commons.wikimedia.org/wiki/Special:FilePath/Official%20roberts%20CJ.jpg',
      ),
    ).toBe(
      'https://upload.wikimedia.org/wikipedia/commons/thumb/4/43/Official_roberts_CJ.jpg/500px-Official_roberts_CJ.jpg',
    );
    expect(commonsThumb('https://example.org/x.jpg')).toBeNull();
  });

  it('folds Wikidata party labels into the short names', () => {
    expect(partyName('Republican Party')).toBe('Republican');
    expect(partyName('Democratic Party')).toBe('Democratic');
    expect(partyName('Alaska Democratic Party')).toBe('Democratic');
    expect(partyName('Minnesota Democratic–Farmer–Labor Party')).toBe('Democratic');
    expect(partyName('Democratic-Republican Party')).toBe('Democratic-Republican');
    expect(partyName('independent politician')).toBe('Independent');
  });

  it('gives the current party of the matched holder, preferring the preferred statement', () => {
    const row = (person: string, name: string, party: string | null, partyPreferred = false) => ({
      person,
      position: 'Governor of Alaska',
      name,
      image: null,
      party,
      partyPreferred,
    });
    const holders = [{ key: 'gov:AK', fullName: 'Jonathan Kreiss-Tomkins', positionLabels: ['Governor of Alaska'] }];
    expect(
      matchParties(holders, [
        row('Q1', 'John Green Brady', 'Republican Party'),
        row('Q2', 'Jonathan Kreiss-Tomkins', 'Alaska Democratic Party', true),
        row('Q2', 'Jonathan Kreiss-Tomkins', 'Democratic Party'),
      ]).get('gov:AK'),
    ).toBe('Democratic');
    // Two different current parties and none preferred: no way to tell, so none.
    expect(
      matchParties(holders, [
        row('Q2', 'Jonathan Kreiss-Tomkins', 'Republican Party'),
        row('Q2', 'Jonathan Kreiss-Tomkins', 'Democratic Party'),
      ]).has('gov:AK'),
    ).toBe(false);
  });
});
