import { z } from 'zod';

/** One type-ahead suggestion: a US place or address the geocoder can resolve when it is chosen. */
export interface AddressSuggestion {
  placeId: string;
  text: string;
}

export interface AddressSuggester {
  suggest(query: string): Promise<AddressSuggestion[]>;
}

export type PlacesFetch = (
  url: string,
  init: { method: 'POST'; headers: Record<string, string>; body: string; signal: AbortSignal },
) => Promise<{ ok: boolean; status: number; json: () => Promise<unknown> }>;

export interface GooglePlacesDeps {
  apiKey: string | (() => string);
  fetch: PlacesFetch;
  timeoutMs?: number;
}

const AUTOCOMPLETE_URL = 'https://places.googleapis.com/v1/places:autocomplete';

const responseSchema = z.object({
  suggestions: z
    .array(
      z.object({
        placePrediction: z
          .object({
            placeId: z.string().min(1),
            text: z.object({ text: z.string().min(1) }),
          })
          .optional(),
      }),
    )
    .optional(),
});

export class SuggestionsUnavailableError extends Error {
  constructor(readonly status: number) {
    super(`Address suggestions failed with HTTP ${status}.`);
  }
}

/** Google Places Autocomplete (New), limited to the United States. Covers every US address and place. */
export class GooglePlacesSuggester implements AddressSuggester {
  constructor(private readonly deps: GooglePlacesDeps) {}

  async suggest(query: string): Promise<AddressSuggestion[]> {
    const apiKey = typeof this.deps.apiKey === 'function' ? this.deps.apiKey() : this.deps.apiKey;
    const response = await this.deps.fetch(AUTOCOMPLETE_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-goog-api-key': apiKey },
      body: JSON.stringify({ input: query, includedRegionCodes: ['us'], languageCode: 'en' }),
      signal: AbortSignal.timeout(this.deps.timeoutMs ?? 5_000),
    });
    if (!response.ok) throw new SuggestionsUnavailableError(response.status);
    const parsed = responseSchema.safeParse(await response.json());
    if (!parsed.success) throw new SuggestionsUnavailableError(response.status);
    const seen = new Set<string>();
    const suggestions: AddressSuggestion[] = [];
    for (const row of parsed.data.suggestions ?? []) {
      const prediction = row.placePrediction;
      if (!prediction) continue;
      // Google ends US results with ", USA"; the search is US-only, so it adds nothing.
      const text = prediction.text.text.replace(/,\s*USA$/, '').slice(0, 200);
      if (seen.has(text)) continue;
      seen.add(text);
      suggestions.push({ placeId: prediction.placeId.slice(0, 300), text });
    }
    return suggestions;
  }
}
