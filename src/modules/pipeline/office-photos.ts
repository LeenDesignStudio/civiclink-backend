import { createHash } from 'node:crypto';
import type { HttpFetcher } from './types.js';

/**
 * Official portraits for office holders, from Wikidata and Wikimedia Commons.
 *
 * A photo is used only when Wikidata says the person currently holds the office (no end date, or an
 * end date still ahead) AND that person's name matches the roster name. A name match alone is never
 * enough, so "Chris Wright" the Secretary of Energy cannot pick up another Chris Wright's picture.
 */

const SPARQL_URL = 'https://query.wikidata.org/sparql';
// Wikimedia serves standard thumbnail widths only (such as 330 or 500); others return 400 Bad Request.
const THUMB_WIDTH = 500;
const BATCH = 15;

export interface OfficeHolder {
  /** Roster key the photo is returned under. */
  key: string;
  fullName: string;
  /** Wikidata labels of the position, such as "United States Secretary of State" or "Governor of Maryland". */
  positionLabels: string[];
}

export interface HolderRow {
  /** Wikidata item, so two people with the same name are told apart. */
  person: string;
  position: string;
  name: string;
  image: string | null;
  /** A party the person belongs to now (no end date on the statement), as Wikidata labels it. */
  party?: string | null;
  /** That party statement is Wikidata's preferred one, such as a state affiliate over the national party. */
  partyPreferred?: boolean;
}

export interface OfficeLookups {
  photos: Map<string, string>;
  parties: Map<string, string>;
}

export async function officePhotos(
  fetch: HttpFetcher,
  holders: OfficeHolder[],
  userAgent: string,
  now: Date = new Date(),
): Promise<Map<string, string>> {
  return (await officeLookups(fetch, holders, userAgent, now)).photos;
}

/** Photos and current parties of office holders, from the same Wikidata queries. */
export async function officeLookups(
  fetch: HttpFetcher,
  holders: OfficeHolder[],
  userAgent: string,
  now: Date = new Date(),
): Promise<OfficeLookups> {
  const labels = [...new Set(holders.flatMap((holder) => holder.positionLabels))];
  const rows: HolderRow[] = [];
  // Small batches keep each GET short enough for the query service and well inside its time limit.
  for (let at = 0; at < labels.length; at += BATCH) {
    rows.push(...(await currentHolders(fetch, labels.slice(at, at + BATCH), userAgent, now)));
  }
  return { photos: matchPhotos(holders, rows), parties: matchParties(holders, rows) };
}

/** The Wikidata rows of the one person who holds the holder's office under the holder's name. */
function holderRows(holder: OfficeHolder, rows: HolderRow[]): HolderRow[] {
  const wanted = new Set(holder.positionLabels.map((label) => label.toLowerCase()));
  const matches = rows.filter(
    (row) => wanted.has(row.position.toLowerCase()) && sameName(row.name, holder.fullName),
  );
  // Two different people fit (a namesake who also served): no way to tell which.
  return new Set(matches.map((row) => row.person)).size === 1 ? matches : [];
}

/** Pure matching step, exported for tests. */
export function matchPhotos(holders: OfficeHolder[], rows: HolderRow[]): Map<string, string> {
  const photos = new Map<string, string>();
  for (const holder of holders) {
    const matches = holderRows(holder, rows);
    if (matches.length === 0) continue;
    const images = matches.flatMap((row) => (row.image ? [row.image] : []));
    const best = images.find((image) => /official|portrait/i.test(image)) ?? images[0];
    const url = best ? commonsThumb(best) : null;
    if (url) photos.set(holder.key, url);
  }
  return photos;
}

/**
 * Pure matching step, exported for tests. A party is given only when the person's current party
 * statements all name the same party once state affiliates are folded in ("Alaska Democratic Party"
 * is Democratic); a preferred statement wins over normal ones.
 */
export function matchParties(holders: OfficeHolder[], rows: HolderRow[]): Map<string, string> {
  const parties = new Map<string, string>();
  for (const holder of holders) {
    const stated = holderRows(holder, rows).filter((row) => row.party);
    const preferred = stated.filter((row) => row.partyPreferred);
    const names = new Set((preferred.length > 0 ? preferred : stated).map((row) => partyName(row.party ?? '')));
    const [only] = names;
    if (names.size === 1 && only) parties.set(holder.key, only);
  }
  return parties;
}

/** Wikidata party label to the short form the rest of the data uses ("Republican", "Democratic"). */
export function partyName(label: string): string {
  const text = label.trim();
  if (/democratic[\s–-]+farmer[\s–-]+labor/i.test(text)) return 'Democratic';
  if (/\bdemocratic\b/i.test(text) && !/republican/i.test(text)) return 'Democratic';
  if (/\brepublican\b/i.test(text) && !/democratic/i.test(text)) return 'Republican';
  if (/^independent( politician)?$/i.test(text)) return 'Independent';
  return text.replace(/\s+party$/i, '');
}

async function currentHolders(
  fetch: HttpFetcher,
  labels: string[],
  userAgent: string,
  now: Date,
): Promise<HolderRow[]> {
  const values = labels.map((label) => `"${label.replace(/["\\]/g, '')}"@en`).join(' ');
  const today = now.toISOString().slice(0, 10);
  const query = `SELECT ?person ?posName ?personLabel ?image ?partyLabel ?partyRank WHERE {
  VALUES ?posName { ${values} }
  ?pos rdfs:label ?posName .
  ?person p:P39 ?held . ?held ps:P39 ?pos .
  OPTIONAL { ?held pq:P582 ?end }
  FILTER (!BOUND(?end) || ?end > "${today}"^^xsd:dateTime)
  ?person wdt:P31 wd:Q5 .
  OPTIONAL { ?person wdt:P18 ?image }
  OPTIONAL {
    ?person p:P102 ?member . ?member ps:P102 ?party ; wikibase:rank ?partyRank .
    FILTER (?partyRank != wikibase:DeprecatedRank)
    FILTER NOT EXISTS { ?member pq:P582 ?left }
  }
  SERVICE wikibase:label { bd:serviceParam wikibase:language "en". }
}`;
  const response = await fetch.get(`${SPARQL_URL}?query=${encodeURIComponent(query)}`, {
    maxBytes: 5_000_000,
    timeoutMs: 30_000,
    headers: { 'user-agent': userAgent, accept: 'application/sparql-results+json' },
  });
  if (response.status !== 200) return [];
  const parsed = JSON.parse(new TextDecoder().decode(response.body)) as {
    results?: { bindings?: Record<string, { value?: string } | undefined>[] };
  };
  return (parsed.results?.bindings ?? []).flatMap((row) => {
    const person = row.person?.value;
    const position = row.posName?.value;
    const name = row.personLabel?.value;
    if (!person || !position || !name) return [];
    const party = row.partyLabel?.value ?? null;
    return [
      {
        person,
        position,
        name,
        image: row.image?.value ?? null,
        // An unlabelled item comes back as its Q-id; that is no party name.
        party: party && !/^Q\d+$/.test(party) ? party : null,
        partyPreferred: row.partyRank?.value?.endsWith('PreferredRank') ?? false,
      },
    ];
  });
}

/** First name and surname agree; middle names, initials, and Jr./Sr./III do not matter. */
export function sameName(left: string, right: string): boolean {
  const a = nameParts(left);
  const b = nameParts(right);
  if (!a || !b) return false;
  return (
    a.last === b.last &&
    (a.first === b.first || a.first.startsWith(b.first) || b.first.startsWith(a.first))
  );
}

function nameParts(value: string): { first: string; last: string } | null {
  const words = value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/,?\s+(jr|sr|ii|iii|iv)\.?$/i, '')
    .replace(/[^a-z\s-]/g, ' ')
    .split(/\s+/)
    .filter((word) => word.length > 0);
  const first = words[0];
  const last = words[words.length - 1];
  if (!first || !last || words.length < 2) return null;
  return { first, last };
}

/**
 * "http://commons.wikimedia.org/wiki/Special:FilePath/Official%20roberts%20CJ.jpg" to a 500px
 * thumbnail on upload.wikimedia.org, whose path is fixed by the MD5 of the file name.
 */
export function commonsThumb(filePathUrl: string): string | null {
  const marker = 'Special:FilePath/';
  const at = filePathUrl.indexOf(marker);
  if (at < 0) return null;
  let file: string;
  try {
    file = decodeURIComponent(filePathUrl.slice(at + marker.length)).replace(/ /g, '_');
  } catch {
    return null;
  }
  if (!file || file.includes('/')) return null;
  const md5 = createHash('md5').update(file).digest('hex');
  const encoded = encodeURIComponent(file);
  const base = `https://upload.wikimedia.org/wikipedia/commons/thumb/${md5[0]}/${md5.slice(0, 2)}/${encoded}`;
  const thumb = /\.svg$/i.test(file)
    ? `${THUMB_WIDTH}px-${encoded}.png`
    : `${THUMB_WIDTH}px-${encoded}`;
  return `${base}/${thumb}`;
}
