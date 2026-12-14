import { describe, expect, it } from 'vitest';
import { matchPagePhotos, samePerson } from './page-photos.js';

describe('page photos', () => {
  it('matches names with initials and nicknames', () => {
    expect(samePerson('D. Barry Jackson', 'Barry Jackson')).toBe(true);
    expect(samePerson('Izola T. (Zola) Shaw', 'Izola (Zola) Shaw')).toBe(true);
    expect(samePerson('Kate M. Fulton', 'Kate Fulton')).toBe(true);
    expect(samePerson('Kate Fulton', 'Kate Stewart')).toBe(false);
    expect(samePerson('Adam Van Grack', 'Bob Van Grack')).toBe(false);
  });

  it('takes the photo whose caption names the person, ignoring the role', () => {
    const photos = matchPagePhotos(
      ['Monique M. Ashton', 'Kate M. Fulton', 'Nobody Here'],
      [
        { caption: 'Mayor Monique Ashton', photoUrl: 'https://city.gov/ashton.jpg' },
        { caption: 'Councilmember Kate Fulton', photoUrl: 'https://city.gov/fulton.jpg' },
      ],
    );
    expect(Object.fromEntries(photos)).toEqual({
      'Monique M. Ashton': 'https://city.gov/ashton.jpg',
      'Kate M. Fulton': 'https://city.gov/fulton.jpg',
    });
  });

  it('gives no photo when two different captions fit the name', () => {
    const photos = matchPagePhotos(
      ['Kate Fulton'],
      [
        { caption: 'Kate Fulton', photoUrl: 'https://city.gov/a.jpg' },
        { caption: 'Councilmember Kate Fulton', photoUrl: 'https://city.gov/b.jpg' },
      ],
    );
    expect(photos.size).toBe(0);
  });
});
