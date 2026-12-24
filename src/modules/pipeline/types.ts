import { createHash } from 'node:crypto';
import type { CivicEntityType } from '../../generated/prisma/enums.js';
import type { SourceRow } from './records.js';

export type { SourceRow, RunRow } from './records.js';

export interface SourceConfig {
  urls?: string[];
  states?: string[];
  layers?: string[];
  item?: Selector;
  /** "untilNext": an item runs from one match of `item` to the next, for pages that do not wrap each person. */
  itemSpan?: 'untilNext';
  fields?: Record<string, Selector>;
  allowedHosts?: string[];
  state?: string;
  county?: string;
  tigerYear?: number;
  pageUrl?: string;
  officeId?: string;
  officeName?: string;
  /** Put before each scraped title: "Councilmember" + "District 2" gives "Councilmember, District 2". */
  officePrefix?: string;
  /** Use the first title element whose text matches this pattern (case-insensitive), such as "^District \\d+$". */
  titleMatch?: string;
  jurisdictionGeoid?: string;
  selectors?: PageSelectors;
  /** "mdManualCouncil": the page is a Maryland Manual On-Line municipal page; read its council list. */
  format?: 'mdManualCouncil';
  /**
   * Another page that shows the same people's portraits, such as the city's own council page. Each
   * `item` holds one `photo` and a `caption` naming the person ("Councilmember Kate Fulton").
   */
  photoPage?: { url: string; item: Selector; caption: Selector; photo: Selector };
  /** arcgis.boundaries: the district type the layer holds (COUNTY_COUNCIL_DISTRICT, ...). */
  jurisdictionType?: string;
  /** arcgis.boundaries: the attribute holding the district number. */
  districtField?: string;
  /** arcgis.boundaries: "Council District" gives "Council District 4". */
  namePrefix?: string;
  /** arcgis.boundaries: stored as the boundary vintage, such as "2022". */
  boundaryVintage?: string;
}

export interface PageSelectors {
  name?: Selector;
  title?: Selector;
  phone?: Selector;
  email?: Selector;
  address?: Selector;
  /** An <img> with attr "src". Relative paths are resolved against the page URL. */
  photo?: Selector;
}

export interface Selector {
  tag: string;
  className?: string;
  attr?: string;
}

export interface RawSnapshot {
  body: Uint8Array;
  contentType: string;
  sha256: string;
  skipped?: 'robots';
  notice?: string;
}

export interface NormalisedRecord {
  matchKey: string;
  entityType: CivicEntityType;
  entityId?: string;
  fields: Record<string, string | null>;
}

export interface RunCounts {
  skipped: boolean;
  added: number;
  changed: number;
  retired: number;
  pending: number;
  sha: string | null;
  note?: string;
}

export interface ZipConvertRequest {
  zip: Uint8Array;
  layer: string;
  shapefile?: string;
  where?: string;
  clipGeoJson?: Uint8Array;
  /** Read the zip with GDAL range requests and clip it, instead of downloading the national file. */
  remoteUrl?: string;
}

export interface HttpResult {
  status: number;
  body: Uint8Array;
  contentType: string;
  contentLength?: number;
}

export interface HttpFetcher {
  get(
    url: string,
    init: { maxBytes: number; timeoutMs: number; headers?: Record<string, string> },
  ): Promise<HttpResult>;
  /** Weekly image check. Absent in tests that only parse a file. */
  head?(
    url: string,
    init: { timeoutMs: number; headers?: Record<string, string> },
  ): Promise<{ status: number }>;
}

export interface CollectorContext {
  source: SourceRow;
  fetch: HttpFetcher;
  maxBytes: number;
  userAgent?: string;
  pace?: { wait(): Promise<void> };
  convertZip?: (request: ZipConvertRequest) => Promise<Uint8Array>;
}

export interface Collector {
  key: string;
  fetch(ctx: CollectorContext): Promise<RawSnapshot>;
  normalise(raw: RawSnapshot): NormalisedRecord[];
}

export function sha256Bytes(body: Uint8Array): string {
  return createHash('sha256').update(body).digest('hex');
}

export function snapshotFrom(body: Uint8Array, contentType: string, skipped?: 'robots'): RawSnapshot {
  const snap: RawSnapshot = { body, contentType, sha256: sha256Bytes(body) };
  if (skipped) snap.skipped = skipped;
  return snap;
}

export const USER_AGENT = 'CivicLinkBot/1.0 (+https://civiclink.example/bot)';
export const BULK_CAP = 50 * 1024 * 1024;
export const PAGE_CAP = 5 * 1024 * 1024;

export function civicLinkUserAgent(contactEmail: string): string {
  return `CivicLinkBot/1.0 (+${contactEmail})`;
}

const NOT_PENDING = new Set([
  'geometry',
  'parentGeoid',
  'parentType',
  'boundaryVintage',
  'subtype',
  'districtCode',
  'officeId',
  'jurisdictionGeoid',
]);

const ATTRIBUTES = [
  'name',
  'geoid',
  'state',
  'type',
  'level',
  'subtype',
  'boundaryVintage',
  'fullName',
  'party',
  'website',
  'phone',
  'email',
  'title',
  'address',
] as const;

export function isPendingField(field: string): boolean {
  return !NOT_PENDING.has(field);
}

export function sameAttributes(left: Record<string, string | null>, right: Record<string, string | null>): boolean {
  for (const key of ATTRIBUTES) {
    if ((left[key] ?? null) !== (right[key] ?? null)) return false;
  }
  return true;
}
