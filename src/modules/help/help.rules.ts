import type { JurisdictionType } from '../civic/civic.dto.js';

export const HELP_TOPICS = [
  'IMMIGRATION',
  'HOUSING',
  'EDUCATION',
  'HEALTH',
  'BUSINESS',
  'ROADS',
  'SAFETY',
  'TAXES',
  'COMMUNITY_ASSISTANCE',
] as const;
export type HelpTopic = (typeof HELP_TOPICS)[number];

interface Rule {
  /** Matches the office name. */
  name: RegExp;
  /** Limits the rule to offices of these jurisdiction types. Omitted: any type. */
  types?: readonly JurisdictionType[];
}

const US_REP: Rule = { name: /^United States Representative\b/i, types: ['CONGRESSIONAL_DISTRICT'] };
const US_SENATOR: Rule = { name: /^United States Senator\b/i, types: ['STATE'] };
const STATE_LEGISLATOR: Rule = {
  name: /^State (Senator|Representative|Delegate)\b/i,
  types: ['STATE_SENATE_DISTRICT', 'STATE_HOUSE_DISTRICT'],
};
const GOVERNOR: Rule = { name: /^Governor$/i, types: ['STATE'] };
const MAYOR: Rule = { name: /^Mayor\b/i, types: ['MUNICIPALITY'] };
const LOCAL_COUNCIL: Rule = {
  name: /\b(council\w*|alder\w*|commissioner|supervisor|selectm[ae]n)\b/i,
  types: ['COUNTY', 'COUNTY_COUNCIL_DISTRICT', 'MUNICIPALITY', 'WARD'],
};
const COUNTY_EXECUTIVE: Rule = { name: /^County Executive\b/i, types: ['COUNTY'] };
const SCHOOL_BOARD: Rule = {
  name: /\b(board of education|school board|superintendent)\b/i,
  types: ['SCHOOL_DISTRICT', 'SCHOOL_BOARD_DISTRICT'],
};
const SHERIFF: Rule = { name: /^Sheriff\b/i, types: ['COUNTY'] };
const federal = (pattern: RegExp): Rule => ({ name: pattern, types: ['NATION'] });

/**
 * Default "Who can help me?" mapping, in the order offices are listed. Elected officials who take
 * casework come first, then the agency that runs the program. The backfill script writes these
 * into help_topic_offices; staff can edit the table per jurisdiction after that.
 */
export const DEFAULT_HELP_RULES: Readonly<Record<HelpTopic, readonly Rule[]>> = {
  IMMIGRATION: [US_REP, US_SENATOR, federal(/^Secretary of Homeland Security$/i)],
  HOUSING: [MAYOR, COUNTY_EXECUTIVE, LOCAL_COUNCIL, STATE_LEGISLATOR, federal(/^Secretary of Housing and Urban Development$/i)],
  EDUCATION: [SCHOOL_BOARD, STATE_LEGISLATOR, GOVERNOR, federal(/^Secretary of Education$/i)],
  HEALTH: [COUNTY_EXECUTIVE, LOCAL_COUNCIL, GOVERNOR, federal(/^Secretary of Health and Human Services$/i)],
  BUSINESS: [
    MAYOR,
    COUNTY_EXECUTIVE,
    LOCAL_COUNCIL,
    federal(/^Administrator of the Small Business Administration$/i),
    federal(/^Secretary of Commerce$/i),
  ],
  ROADS: [MAYOR, COUNTY_EXECUTIVE, LOCAL_COUNCIL, STATE_LEGISLATOR, federal(/^Secretary of Transportation$/i)],
  SAFETY: [SHERIFF, MAYOR, COUNTY_EXECUTIVE, LOCAL_COUNCIL, GOVERNOR],
  TAXES: [STATE_LEGISLATOR, LOCAL_COUNCIL, US_REP, US_SENATOR, federal(/^Secretary of the Treasury$/i)],
  COMMUNITY_ASSISTANCE: [LOCAL_COUNCIL, MAYOR, COUNTY_EXECUTIVE, STATE_LEGISLATOR, US_REP],
};

/** Topics an office handles by default, each with its position (lower shows first). */
export function defaultHelpTopics(office: {
  name: string;
  jurisdiction: { type: JurisdictionType };
}): Array<{ topic: HelpTopic; sortOrder: number }> {
  const out: Array<{ topic: HelpTopic; sortOrder: number }> = [];
  for (const topic of HELP_TOPICS) {
    const index = DEFAULT_HELP_RULES[topic].findIndex(
      (rule) => rule.name.test(office.name) && (!rule.types || rule.types.includes(office.jurisdiction.type)),
    );
    if (index >= 0) out.push({ topic, sortOrder: (index + 1) * 10 });
  }
  return out;
}
