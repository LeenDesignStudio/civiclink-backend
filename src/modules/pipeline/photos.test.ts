import { describe, expect, it } from 'vitest';
import { checkPhoto, congressPhotoUrl, httpsPhotoUrl } from './photos.js';
import type { HttpFetcher } from './types.js';

function headFetcher(status: number): HttpFetcher {
  return {
    get: () => Promise.reject(new Error('unused')),
    head: () => Promise.resolve({ status }),
  };
}

describe('official photos', () => {
  it('builds the public-domain congress portrait and rejects a bioguide with a path', () => {
    expect(congressPhotoUrl('S000001')).toBe(
      'https://unitedstates.github.io/images/congress/225x275/S000001.jpg',
    );
    expect(congressPhotoUrl('../etc')).toBeNull();
  });

  it('keeps only https URLs', () => {
    expect(httpsPhotoUrl('https://example.gov/ada.jpg')).toBe('https://example.gov/ada.jpg');
    expect(httpsPhotoUrl('http://example.gov/ada.jpg')).toBeNull();
    expect(httpsPhotoUrl('not a url')).toBeNull();
  });

  it('clears a photo when HEAD says it is missing and keeps one that answers', async () => {
    await expect(checkPhoto(headFetcher(200), 'https://example.gov/ada.jpg')).resolves.toEqual({
      photoUrl: 'https://example.gov/ada.jpg',
      photoStatus: 'OK',
    });
    await expect(checkPhoto(headFetcher(404), 'https://example.gov/missing.jpg')).resolves.toEqual({
      photoUrl: null,
      photoStatus: 'BROKEN',
    });
    await expect(checkPhoto(headFetcher(405), 'https://example.gov/ada.jpg')).resolves.toEqual({
      photoUrl: 'https://example.gov/ada.jpg',
      photoStatus: 'OK',
    });
  });

  it('keeps a photo when the host refuses or fails instead of saying it is missing', async () => {
    for (const status of [403, 500, 503]) {
      await expect(checkPhoto(headFetcher(status), 'https://example.gov/ada.jpg')).resolves.toEqual({
        photoUrl: 'https://example.gov/ada.jpg',
        photoStatus: 'NONE',
      });
    }
    await expect(checkPhoto(headFetcher(410), 'https://example.gov/gone.jpg')).resolves.toEqual({
      photoUrl: null,
      photoStatus: 'BROKEN',
    });
  });

  it('leaves an unchecked https URL in place when the run cannot HEAD', async () => {
    const fetch: HttpFetcher = { get: () => Promise.reject(new Error('unused')) };
    await expect(checkPhoto(fetch, 'https://example.gov/ada.jpg')).resolves.toEqual({
      photoUrl: 'https://example.gov/ada.jpg',
      photoStatus: 'NONE',
    });
    await expect(checkPhoto(fetch, null)).resolves.toEqual({ photoUrl: null, photoStatus: 'NONE' });
  });
  it('keeps a throttled photo unverified instead of calling it broken', async () => {
    const calls: number[] = [];
    const throttled = {
      get: () => Promise.reject(new Error('unused')),
      head: () => {
        calls.push(1);
        return Promise.resolve({ status: 429 });
      },
    };
    await expect(checkPhoto(throttled, 'https://upload.wikimedia.org/a.jpg', 0)).resolves.toEqual({
      photoUrl: 'https://upload.wikimedia.org/a.jpg',
      photoStatus: 'NONE',
    });
    expect(calls).toHaveLength(2);
  });
  it('keeps a photo whose host does not answer, marked unchecked rather than broken', async () => {
    const silent = {
      get: () => Promise.reject(new Error('unused')),
      head: () => Promise.reject(new Error('connect timeout')),
    };
    await expect(checkPhoto(silent, 'https://nebraskalegislature.gov/a.jpg', 0)).resolves.toEqual({
      photoUrl: 'https://nebraskalegislature.gov/a.jpg',
      photoStatus: 'NONE',
      unreachable: true,
    });
  });
});
