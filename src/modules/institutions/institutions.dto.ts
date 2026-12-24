import type { GovLevel, JurisdictionRef } from '../civic/civic.dto.js';

export const INSTITUTION_BRANCHES = ['EXECUTIVE', 'LEGISLATIVE', 'JUDICIAL', 'ADMINISTRATIVE', 'OTHER'] as const;
export type InstitutionBranch = (typeof INSTITUTION_BRANCHES)[number];

/** What an institution is, in the words the card shows. */
export const INSTITUTION_KINDS = [
  'Legislative Body',
  'Executive Office',
  'Court',
  'Agency',
  'Board',
  'Public Authority',
] as const;
export type InstitutionKind = (typeof INSTITUTION_KINDS)[number];

/** An institution as stored, before it is placed on a card. */
export interface InstitutionRecord {
  id: string;
  slug: string;
  name: string;
  shortName: string | null;
  level: GovLevel;
  jurisdiction: JurisdictionRef;
  kind: string;
  branch: InstitutionBranch;
  description: string | null;
  representation: string | null;
  participation: string | null;
  partisan: boolean | null;
  website: string | null;
  phone: string | null;
  email: string | null;
  contactUrl: string | null;
  meetingsUrl: string | null;
  legislationUrl: string | null;
  publicCommentUrl: string | null;
  sourceUrl: string | null;
  displayOrder: number;
  lastVerifiedAt: Date | null;
}

export interface GovernmentInstitutionDto extends InstitutionRecord {
  /** Member offices. On a card: the members that serve this place; on its own: every member. */
  officeIds: string[];
  /** Whether the signed-in resident follows it. Null when nobody is signed in. */
  isFollowed: boolean | null;
}

export interface FollowedInstitutionDto {
  id: string;
  institutionId: string;
  createdAt: Date;
  institution: { id: string; slug: string; name: string; shortName: string | null; level: GovLevel; kind: string };
}
