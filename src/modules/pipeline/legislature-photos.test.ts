import { describe, expect, it } from 'vitest';
import { fillLegislaturePhotos, legislaturePhotos } from './legislature-photos.js';
import type { HttpFetcher, NormalisedRecord } from './types.js';

const senate = `
  <a href="/mgawebsite/Members/Details/kagan01"><img class="rounded" src="/2027RS/images/kagan01.jpg" alt="Kagan, Cheryl C." height="150" width="125"  />
    Kagan, Cheryl C. District 17 Montgomery County Democrat</a>
  <a href="/mgawebsite/Members/Details/kramer"><img class="rounded" src="/2027RS/images/kramer.jpg" alt="Kramer, Benjamin F." />
    Kramer, Benjamin F. District 19 Montgomery County Democrat</a>`;

const fetcher: HttpFetcher = {
  get: (url) =>
    Promise.resolve({
      status: 200,
      contentType: 'text/html',
      body: new TextEncoder().encode(url.endsWith('/senate') ? senate : ''),
    }),
};

function legislator(
  fullName: string,
  officeKey: string,
  seatLabel: string,
  photoUrl: string | null = null,
): NormalisedRecord {
  return {
    matchKey: `openstates:${fullName}`,
    entityType: 'OFFICIAL',
    fields: { fullName, officeKey, seatLabel, photoUrl },
  };
}

describe('legislature photos', () => {
  it('fills a missing photo only on chamber, district, and name together', async () => {
    const photos = await legislaturePhotos(fetcher, 'MD');
    expect(photos.map((photo) => [photo.name, photo.district, photo.photoUrl])).toEqual([
      ['Cheryl C. Kagan', '17', 'https://mgaleg.maryland.gov/2027RS/images/kagan01.jpg'],
      ['Benjamin F. Kramer', '19', 'https://mgaleg.maryland.gov/2027RS/images/kramer.jpg'],
    ]);
    const records = [
      legislator('Cheryl Kagan', 'seat:sldu:24017', '17'),
      // Same district, wrong chamber.
      legislator('Cheryl Kagan', 'seat:sldl:24017', '17'),
      // Right chamber, wrong district.
      legislator('Cheryl Kagan', 'seat:sldu:24018', '18'),
      // Goes by Ben; the roster says Benjamin. A short form of the first name still matches.
      legislator('Ben Kramer', 'seat:sldu:24019', '19'),
      // Already has a photo from Open States.
      legislator('Cheryl Kagan', 'seat:sldu:24017', '17', 'https://example.org/k.jpg'),
    ];
    expect(fillLegislaturePhotos(records, photos)).toBe(2);
    expect(records.map((record) => record.fields.photoUrl)).toEqual([
      'https://mgaleg.maryland.gov/2027RS/images/kagan01.jpg',
      null,
      null,
      'https://mgaleg.maryland.gov/2027RS/images/kramer.jpg',
      'https://example.org/k.jpg',
    ]);
  });

  it('returns nothing for a state without a roster', async () => {
    await expect(legislaturePhotos(fetcher, 'ZZ')).resolves.toEqual([]);
  });
});
