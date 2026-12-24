import { z } from 'zod';
import { POSTAL_NAMES } from '../../lib/states.js';
import { officeTitle } from '../civic/office-classification.js';
import { INSTITUTION_BRANCHES } from './institutions.dto.js';

/**
 * Curated institutions and offices (data/government/*.json). Every value comes from the official
 * source named on the record; a field without a verified value is left out and stored as null.
 */

const GOV_LEVELS = ['FEDERAL', 'STATE', 'COUNTY', 'MUNICIPAL', 'EDUCATION', 'SPECIAL'] as const;
const httpsUrl = z.url({ protocol: /^https$/ }).max(2048);
const jurisdictionKey = z.object({ type: z.string().min(2).max(40), geoid: z.string().min(1).max(40) }).strict();

const linkSchema = z
  .object({
    jurisdictionType: z.string().min(2).max(40),
    geoid: z.string().max(40).optional(),
    geoidPrefix: z.string().max(40).optional(),
    state: z.string().length(2).optional(),
    officeName: z.string().max(200).optional(),
    exclude: z.string().max(200).optional(),
  })
  .strict();

const institutionSchema = z
  .object({
    slug: z.string().regex(/^[a-z0-9][a-z0-9-]{0,119}$/),
    name: z.string().min(2).max(150),
    shortName: z.string().max(60).optional(),
    level: z.enum(GOV_LEVELS),
    jurisdiction: jurisdictionKey,
    kind: z.enum(['Legislative Body', 'Executive Office', 'Court', 'Agency', 'Board', 'Public Authority']),
    branch: z.enum(INSTITUTION_BRANCHES),
    description: z.string().max(400).optional(),
    representation: z.string().max(60).optional(),
    participation: z.string().max(80).optional(),
    partisan: z.boolean().optional(),
    website: httpsUrl.optional(),
    phone: z.string().max(20).optional(),
    email: z.email().max(254).optional(),
    contactUrl: httpsUrl.optional(),
    meetingsUrl: httpsUrl.optional(),
    legislationUrl: httpsUrl.optional(),
    publicCommentUrl: httpsUrl.optional(),
    sourceUrl: httpsUrl.optional(),
    displayOrder: z.number().int().min(0).max(999).default(100),
    links: z.array(linkSchema).default([]),
  })
  .strict();

const holderSchema = z
  .object({
    fullName: z.string().min(2).max(120),
    party: z.string().max(60).optional(),
    termStatus: z.enum(['ELECTED', 'APPOINTED', 'ACTING']),
    termStart: z.iso.date().optional(),
    termEnd: z.iso.date().optional(),
    photoUrl: httpsUrl.optional(),
  })
  .strict();

const officeSchema = z
  .object({
    institution: z.string(),
    jurisdiction: jurisdictionKey,
    name: z.string().min(2).max(150),
    seatLabel: z.string().max(60).optional(),
    selectionMethod: z.enum(['ELECTED', 'APPOINTED']),
    officeType: z.enum(['ELECTED', 'APPOINTED', 'DEPARTMENT', 'COMMISSION']),
    constituencyType: z.enum(['NATIONWIDE', 'STATEWIDE', 'AT_LARGE', 'DISTRICT', 'APPOINTED']),
    branch: z.enum(['EXECUTIVE', 'LEGISLATIVE', 'JUDICIAL', 'OTHER']).optional(),
    representation: z.enum(['DIRECT', 'STATEWIDE', 'NATIONAL_LEADERSHIP', 'JUDICIAL']).optional(),
    displayOrder: z.number().int().min(1).max(999),
    sourceUrl: httpsUrl,
    holder: holderSchema.optional(),
  })
  .strict();

const sourceSchema = z
  .object({ name: z.string().min(2).max(150), publisher: z.string().min(2).max(150), url: httpsUrl })
  .strict();

const jurisdictionSchema = z
  .object({
    type: z.literal('SPECIAL_DISTRICT'),
    geoid: z.string().min(2).max(40),
    name: z.string().min(2).max(150),
    state: z.string().length(2),
    /** The boundary is the union of these jurisdictions' boundaries. Absent: no boundary, never matched. */
    boundaryFrom: z.array(jurisdictionKey).optional(),
    boundaryVintage: z.string().max(20).optional(),
    boundarySourceUrl: httpsUrl.optional(),
    /** Shown as the place's kind: "Public Authority Service Area" keeps an authority's area apart from special districts. */
    kindLabel: z.string().min(2).max(60).optional(),
  })
  .strict();

export const governmentFileSchema = z
  .object({
    verifiedAt: z.iso.date(),
    source: sourceSchema.optional(),
    /** Per-institution sources for its offices, overriding `source`. */
    sources: z.record(z.string(), sourceSchema).optional(),
    jurisdictions: z.array(jurisdictionSchema).default([]),
    institutions: z.array(institutionSchema),
    offices: z.array(officeSchema).default([]),
  })
  .strict();

export type GovernmentFile = z.infer<typeof governmentFileSchema>;
export type CatalogInstitution = z.infer<typeof institutionSchema>;
export type CatalogOffice = z.infer<typeof officeSchema>;
export type CatalogLink = z.infer<typeof linkSchema>;

export function parseGovernmentFile(raw: unknown, file: string): GovernmentFile {
  const parsed = governmentFileSchema.safeParse(raw);
  if (!parsed.success) {
    throw new Error(`${file}: ${parsed.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`).join('; ')}`);
  }
  for (const office of parsed.data.offices) {
    if (!parsed.data.institutions.some((institution) => institution.slug === office.institution)) {
      throw new Error(`${file}: office "${office.name}" names unknown institution "${office.institution}"`);
    }
  }
  return parsed.data;
}

/** An office as the linker sees it. */
export interface LinkableOffice {
  id: string;
  slug: string;
  name: string;
  jurisdiction: { id: string; type: string; geoid: string | null; state: string | null; name: string; level: string };
}

export function linkMatches(link: CatalogLink, office: LinkableOffice): boolean {
  const jurisdiction = office.jurisdiction;
  if (jurisdiction.type !== link.jurisdictionType) return false;
  if (link.geoid !== undefined && jurisdiction.geoid !== link.geoid) return false;
  if (link.geoidPrefix !== undefined && !(jurisdiction.geoid ?? '').startsWith(link.geoidPrefix)) return false;
  if (link.state !== undefined && jurisdiction.state !== link.state) return false;
  if (link.officeName !== undefined && !new RegExp(link.officeName, 'i').test(office.name)) return false;
  if (link.exclude !== undefined && new RegExp(link.exclude, 'i').test(office.name)) return false;
  return true;
}

/** An institution the linker creates when no curated one covers an office. */
export interface GenericInstitution {
  slug: string;
  name: string;
  shortName: string | null;
  level: (typeof GOV_LEVELS)[number];
  /** Where it sits: the state for a legislature or governor, else the office's own jurisdiction. */
  jurisdiction: { kind: 'state'; state: string } | { kind: 'office' };
  kind: CatalogInstitution['kind'];
  branch: CatalogInstitution['branch'];
  description: string | null;
  representation: string | null;
  partisan: boolean | null;
}

/** Official names of lower chambers that are not a "House of Representatives". */
const LOWER_CHAMBERS: Readonly<Record<string, string>> = {
  CA: 'California State Assembly',
  NY: 'New York State Assembly',
  WI: 'Wisconsin State Assembly',
  NV: 'Nevada Assembly',
  NJ: 'New Jersey General Assembly',
  MD: 'Maryland House of Delegates',
  VA: 'Virginia House of Delegates',
  WV: 'West Virginia House of Delegates',
};

function slugPart(text: string): string {
  return (
    text
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 100) || 'office'
  );
}

function chamberShortName(name: string, state: string): string {
  const stateName = POSTAL_NAMES[state] ?? state;
  return name.startsWith(`${stateName} `) ? name.slice(stateName.length + 1) : name;
}

/**
 * The institution for an office no curated record covers: the state's legislative chamber, the
 * state's governor's office, or else an institution of the office alone ("Sheriff, Montgomery").
 */
export function genericInstitution(office: LinkableOffice): GenericInstitution {
  const { type, state } = office.jurisdiction;
  const stateName = state ? (POSTAL_NAMES[state] ?? null) : null;
  if (state && stateName && type === 'STATE_SENATE_DISTRICT') {
    if (state === 'NE') {
      return {
        slug: 'ne-legislature',
        name: 'Nebraska Legislature',
        shortName: 'Legislature',
        level: 'STATE',
        jurisdiction: { kind: 'state', state },
        kind: 'Legislative Body',
        branch: 'LEGISLATIVE',
        description: "Nebraska's one-house legislature. Senators elected by district write and vote on state laws and the budget.",
        representation: 'District',
        partisan: false,
      };
    }
    const name = `${stateName} Senate`;
    return {
      slug: `${state.toLowerCase()}-senate`,
      name,
      shortName: 'State Senate',
      level: 'STATE',
      jurisdiction: { kind: 'state', state },
      kind: 'Legislative Body',
      branch: 'LEGISLATIVE',
      description: `The upper chamber of the ${stateName} legislature. Senators elected by district write and vote on state laws and the budget.`,
      representation: 'District',
      partisan: true,
    };
  }
  if (state && stateName && type === 'STATE_HOUSE_DISTRICT') {
    const name = LOWER_CHAMBERS[state] ?? `${stateName} House of Representatives`;
    return {
      slug: `${state.toLowerCase()}-house`,
      name,
      shortName: chamberShortName(name, state),
      level: 'STATE',
      jurisdiction: { kind: 'state', state },
      kind: 'Legislative Body',
      branch: 'LEGISLATIVE',
      description: `The lower chamber of the ${stateName} legislature. Members elected by district write and vote on state laws and the budget.`,
      representation: 'District',
      partisan: true,
    };
  }
  if (state && stateName && type === 'STATE' && /^Governor$/i.test(office.name)) {
    return {
      slug: `${state.toLowerCase()}-governor`,
      name: 'Office of the Governor',
      shortName: 'Governor',
      level: 'STATE',
      jurisdiction: { kind: 'state', state },
      kind: 'Executive Office',
      branch: 'EXECUTIVE',
      description: `${stateName}'s chief executive. The governor carries out state law, proposes the state budget, and signs or vetoes bills.`,
      representation: 'Statewide',
      partisan: true,
    };
  }
  const title = officeTitle(office.name);
  const judicial = /\b(judge|justice|court)\b/i.test(title);
  const legislative = /\b(council|senator|representative|delegate|assembly|board|commission)\b/i.test(title);
  return {
    // Seats that share a title ("Councilmember (Seat 1)", "(Seat 2)") share the institution.
    slug: `body-${slugPart(title)}-${office.jurisdiction.id.slice(0, 8)}`,
    name: `${title}, ${office.jurisdiction.name}`.slice(0, 150),
    shortName: title.slice(0, 60),
    level: office.jurisdiction.level as GenericInstitution['level'],
    jurisdiction: { kind: 'office' },
    kind: judicial ? 'Court' : legislative ? 'Board' : 'Executive Office',
    branch: judicial ? 'JUDICIAL' : legislative ? 'OTHER' : 'EXECUTIVE',
    description: null,
    representation: null,
    partisan: null,
  };
}
