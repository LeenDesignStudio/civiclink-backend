import { z } from 'zod';
import type { SourceConfig } from './types.js';
import { DEFAULT_TIGER_YEAR } from './tiger.js';

const LEVELS = ['FEDERAL', 'STATE', 'COUNTY', 'MUNICIPAL', 'EDUCATION', 'SPECIAL'] as const;

export interface SourceSeed {
  name: string;
  publisher: string;
  url: string;
  termsUrl: string;
  method: 'BULK' | 'PAGE_COLLECTION';
  schedule: 'DAILY' | 'WEEKLY' | 'MONTHLY' | 'QUARTERLY' | 'ON_DEMAND';
  freshnessDays: number;
  levels: (typeof LEVELS)[number][];
  collectorKey: string;
  config: SourceConfig;
}

const https = z.url().refine((value) => value.startsWith('https://'), 'Use an https URL.');
const selectorSchema = z
  .object({
    tag: z.string().trim().min(1).max(40),
    className: z.string().trim().min(1).max(80).optional(),
    attr: z.string().trim().min(1).max(40).optional(),
  })
  .strict();

const pageFileSchema = z
  .object({
    name: z.string().trim().min(2).max(150),
    publisher: z.string().trim().min(2).max(150),
    url: https,
    termsUrl: https,
    method: z.literal('PAGE_COLLECTION'),
    schedule: z.enum(['DAILY', 'WEEKLY', 'MONTHLY', 'QUARTERLY', 'ON_DEMAND']),
    freshnessDays: z.number().int().min(1).max(3650),
    levels: z.array(z.enum(LEVELS)).min(1).max(6),
    collectorKey: z.literal('page.directory'),
    config: z
      .object({
        state: z.string().trim().length(2),
        county: z.string().trim().min(1).max(80),
        pageUrl: https,
        jurisdictionGeoid: z.string().trim().min(1).max(40),
        officeId: z.uuid().optional(),
        item: selectorSchema.optional(),
        itemSpan: z.literal('untilNext').optional(),
        officePrefix: z.string().trim().min(1).max(80).optional(),
        titleMatch: z
          .string()
          .trim()
          .min(1)
          .max(200)
          .refine((value) => validPattern(value), 'Invalid titleMatch pattern')
          .optional(),
        selectors: z
          .object({
            name: selectorSchema,
            title: selectorSchema.optional(),
            phone: selectorSchema.optional(),
            email: selectorSchema.optional(),
            address: selectorSchema.optional(),
            photo: selectorSchema.optional(),
          })
          .strict()
          .optional(),
        format: z.literal('mdManualCouncil').optional(),
        photoPage: z
          .object({ url: https, item: selectorSchema, caption: selectorSchema, photo: selectorSchema })
          .strict()
          .optional(),
        allowedHosts: z.array(z.string().trim().min(1).max(253)).max(20).optional(),
      })
      .strict()
      .refine((config) => config.format || config.selectors, 'Give selectors, or a format that needs none.'),
  })
  .strict();

export function sourceCatalog(tigerYear = DEFAULT_TIGER_YEAR): SourceSeed[] {
  return [
    {
      name: 'Census TIGER/Line',
      publisher: 'U.S. Census Bureau',
      url: `https://www2.census.gov/geo/tiger/TIGER${tigerYear}/`,
      termsUrl: 'https://www.census.gov/programs-surveys/geography/guidance/tiger-data-products-guide.html',
      method: 'BULK',
      schedule: 'QUARTERLY',
      freshnessDays: 90,
      levels: ['FEDERAL', 'STATE', 'COUNTY', 'MUNICIPAL', 'EDUCATION', 'SPECIAL'],
      collectorKey: 'tiger.boundaries',
      config: { tigerYear },
    },
    {
      name: 'unitedstates/congress-legislators',
      publisher: 'unitedstates',
      url: 'https://unitedstates.github.io/congress-legislators/legislators-current.yaml',
      termsUrl: 'https://github.com/unitedstates/congress-legislators/blob/main/LICENSE',
      method: 'BULK',
      schedule: 'WEEKLY',
      freshnessDays: 90,
      levels: ['FEDERAL'],
      collectorKey: 'congress.legislators',
      config: {},
    },
    {
      name: 'Open States people',
      publisher: 'Open States',
      url: 'https://data.openstates.org/people/current/',
      termsUrl: 'https://openstates.org/about/',
      method: 'BULK',
      schedule: 'WEEKLY',
      freshnessDays: 90,
      levels: ['STATE'],
      collectorKey: 'openstates.people',
      config: {},
    },
    {
      name: 'The White House and National Governors Association',
      publisher: 'The White House and the National Governors Association',
      url: 'https://www.nga.org/governors/',
      termsUrl: 'https://www.nga.org/governors/',
      method: 'BULK',
      schedule: 'WEEKLY',
      freshnessDays: 14,
      levels: ['FEDERAL', 'STATE'],
      collectorKey: 'civic.executives',
      config: {
        urls: ['https://www.nga.org/governors/', 'https://www.whitehouse.gov/administration/cabinet/'],
      },
    },
  ];
}

const boundaryFileSchema = z
  .object({
    name: z.string().trim().min(2).max(150),
    publisher: z.string().trim().min(2).max(150),
    url: https,
    termsUrl: https,
    method: z.literal('BULK'),
    schedule: z.enum(['DAILY', 'WEEKLY', 'MONTHLY', 'QUARTERLY', 'ON_DEMAND']),
    freshnessDays: z.number().int().min(1).max(3650),
    levels: z.array(z.enum(LEVELS)).min(1).max(6),
    collectorKey: z.literal('arcgis.boundaries'),
    config: z
      .object({
        layerUrl: https,
        state: z.string().trim().length(2),
        county: z.string().trim().min(1).max(80),
        jurisdictionGeoid: z.string().trim().regex(/^\d{5}$/),
        jurisdictionType: z.enum(['COUNTY_COUNCIL_DISTRICT', 'SCHOOL_BOARD_DISTRICT', 'SPECIAL_DISTRICT']),
        districtField: z.string().trim().regex(/^[A-Za-z_][A-Za-z0-9_]{0,63}$/),
        namePrefix: z.string().trim().min(2).max(80),
        boundaryVintage: z.string().trim().min(2).max(20),
        allowedHosts: z.array(z.string().trim().min(1).max(253)).min(1).max(5),
      })
      .strict(),
  })
  .strict();

/** A district boundary layer file in data/boundary-sources (collector arcgis.boundaries). */
export function parseBoundarySourceFile(text: string, filename: string): SourceSeed {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text) as unknown;
  } catch {
    throw new Error(`Invalid boundary source file: ${filename}`);
  }
  const result = boundaryFileSchema.safeParse(parsed);
  if (!result.success) throw new Error(`Invalid boundary source file: ${filename}`);
  const row = result.data;
  return {
    name: row.name,
    publisher: row.publisher,
    url: row.url,
    termsUrl: row.termsUrl,
    method: row.method,
    schedule: row.schedule,
    freshnessDays: row.freshnessDays,
    levels: row.levels,
    collectorKey: row.collectorKey,
    config: {
      urls: [row.config.layerUrl],
      state: row.config.state.toUpperCase(),
      county: row.config.county,
      jurisdictionGeoid: row.config.jurisdictionGeoid,
      jurisdictionType: row.config.jurisdictionType,
      districtField: row.config.districtField,
      namePrefix: row.config.namePrefix,
      boundaryVintage: row.config.boundaryVintage,
      allowedHosts: row.config.allowedHosts,
    },
  };
}

export function parsePageSourceFile(text: string, filename: string): SourceSeed {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text) as unknown;
  } catch {
    throw new Error(`Invalid page source file: ${filename}`);
  }
  const result = pageFileSchema.safeParse(parsed);
  if (!result.success) throw new Error(`Invalid page source file: ${filename}`);
  const row = result.data;
  const config: SourceConfig = {
    state: row.config.state.toUpperCase(),
    county: row.config.county,
    pageUrl: row.config.pageUrl,
    jurisdictionGeoid: row.config.jurisdictionGeoid,
  };
  const selectors = row.config.selectors;
  if (selectors) {
    config.selectors = {
      name: selectorFrom(selectors.name),
      ...(selectors.title ? { title: selectorFrom(selectors.title) } : {}),
      ...(selectors.phone ? { phone: selectorFrom(selectors.phone) } : {}),
      ...(selectors.email ? { email: selectorFrom(selectors.email) } : {}),
      ...(selectors.address ? { address: selectorFrom(selectors.address) } : {}),
      ...(selectors.photo ? { photo: selectorFrom(selectors.photo) } : {}),
    };
  }
  if (row.config.format) config.format = row.config.format;
  const photoPage = row.config.photoPage;
  if (photoPage) {
    config.photoPage = {
      url: photoPage.url,
      item: selectorFrom(photoPage.item),
      caption: selectorFrom(photoPage.caption),
      photo: selectorFrom(photoPage.photo),
    };
  }
  if (row.config.officeId) config.officeId = row.config.officeId;
  if (row.config.item) config.item = selectorFrom(row.config.item);
  if (row.config.itemSpan) config.itemSpan = row.config.itemSpan;
  if (row.config.officePrefix) config.officePrefix = row.config.officePrefix;
  if (row.config.titleMatch) config.titleMatch = row.config.titleMatch;
  if (row.config.allowedHosts) config.allowedHosts = row.config.allowedHosts;
  return {
    name: row.name,
    publisher: row.publisher,
    url: row.url,
    termsUrl: row.termsUrl,
    method: row.method,
    schedule: row.schedule,
    freshnessDays: row.freshnessDays,
    levels: row.levels,
    collectorKey: row.collectorKey,
    config,
  };
}

function validPattern(value: string): boolean {
  try {
    new RegExp(value, 'i');
    return true;
  } catch {
    return false;
  }
}

function selectorFrom(value: { tag: string; className?: string | undefined; attr?: string | undefined }): {
  tag: string;
  className?: string;
  attr?: string;
} {
  const selector: { tag: string; className?: string; attr?: string } = { tag: value.tag };
  if (value.className) selector.className = value.className;
  if (value.attr) selector.attr = value.attr;
  return selector;
}
