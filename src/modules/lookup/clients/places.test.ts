import { describe, expect, it } from 'vitest';
import { GooglePlacesSuggester, SuggestionsUnavailableError, type PlacesFetch } from './places.js';

function fetchReturning(
  status: number,
  body: unknown,
  seen: { url?: string; body?: string; key?: string | undefined } = {},
): PlacesFetch {
  return (url, init) => {
    seen.url = url;
    seen.body = init.body;
    seen.key = init.headers['x-goog-api-key'];
    return Promise.resolve({
      ok: status >= 200 && status < 300,
      status,
      json: () => Promise.resolve(body),
    });
  };
}

describe('GooglePlacesSuggester', () => {
  it('asks for US places only and returns place predictions without the ", USA" suffix', async () => {
    const seen: { url?: string; body?: string; key?: string | undefined } = {};
    const suggester = new GooglePlacesSuggester({
      apiKey: 'k',
      fetch: fetchReturning(
        200,
        {
          suggestions: [
            { placePrediction: { placeId: 'p1', text: { text: 'New York, NY, USA' } } },
            { queryPrediction: { text: { text: 'new york pizza' } } },
            { placePrediction: { placeId: 'p2', text: { text: 'New York, NY, USA' } } },
            { placePrediction: { placeId: 'p3', text: { text: 'Smith Center, KS 66967, USA' } } },
          ],
        },
        seen,
      ),
    });
    await expect(suggester.suggest('new york')).resolves.toEqual([
      { placeId: 'p1', text: 'New York, NY' },
      { placeId: 'p3', text: 'Smith Center, KS 66967' },
    ]);
    expect(seen.url).toBe('https://places.googleapis.com/v1/places:autocomplete');
    expect(seen.key).toBe('k');
    expect(JSON.parse(seen.body ?? '{}')).toMatchObject({
      input: 'new york',
      includedRegionCodes: ['us'],
    });
  });

  it('throws when Google refuses, so the caller can fall back to no suggestions', async () => {
    const suggester = new GooglePlacesSuggester({
      apiKey: 'k',
      fetch: fetchReturning(403, { error: {} }),
    });
    await expect(suggester.suggest('new york')).rejects.toBeInstanceOf(SuggestionsUnavailableError);
  });
});
