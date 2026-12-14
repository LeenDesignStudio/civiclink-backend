/**
 * Portraits for a roster read from one page (such as the Maryland Manual) taken from another page
 * that shows them (such as the city's own Mayor and Council page). A photo is used only when its
 * caption names the same person: same surname, and a given name that agrees.
 */

const ROLE_WORDS =
  /^(?:(?:the\s+)?(?:mayor|councilmember|council\s+member|councilman|councilwoman|commissioner|president|vice\s+president|alderman|alderwoman|council\s+president)\s+)+/i;

export interface CaptionedPhoto {
  caption: string;
  photoUrl: string;
}

/** Photo URL for each roster name that exactly one caption matches. */
export function matchPagePhotos(names: string[], photos: CaptionedPhoto[]): Map<string, string> {
  const found = new Map<string, string>();
  for (const name of names) {
    const matches = photos.filter((photo) => samePerson(name, photo.caption.replace(ROLE_WORDS, '')));
    const urls = new Set(matches.map((photo) => photo.photoUrl));
    const [only] = urls;
    if (urls.size === 1 && only) found.set(name, only);
  }
  return found;
}

/**
 * "D. Barry Jackson" and "Barry Jackson", "Izola T. (Zola) Shaw" and "Izola (Zola) Shaw": the
 * surname must agree, and some given name or nickname of one must be a given name of the other.
 */
export function samePerson(left: string, right: string): boolean {
  const a = words(left);
  const b = words(right);
  if (a.length < 2 || b.length < 2) return false;
  if (a[a.length - 1] !== b[b.length - 1]) return false;
  const given = (all: string[]): string[] =>
    all.slice(0, -1).filter((word) => word.length > 1 && !SURNAME_PARTICLES.has(word));
  const givenB = new Set(given(b));
  return given(a).some((word) => givenB.has(word));
}

/** Parts of a surname ("Van Grack", "De La Cruz"), never a given name. */
const SURNAME_PARTICLES = new Set(['van', 'von', 'de', 'der', 'den', 'del', 'della', 'la', 'le', 'du', 'da', 'di', 'st', 'mc', 'mac']);

function words(value: string): string[] {
  return value
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/,?\s+(jr|sr|ii|iii|iv)\.?$/i, '')
    .replace(/[^a-z\s-]/g, ' ')
    .split(/\s+/)
    .filter(Boolean);
}
