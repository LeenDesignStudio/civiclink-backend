export type GovLevel = 'FEDERAL' | 'STATE' | 'COUNTY' | 'MUNICIPAL' | 'EDUCATION' | 'SPECIAL';

export interface FollowOffice {
  id: string;
  name: string;
  level: GovLevel;
  lastUpdatedAt: Date;
}

export interface FollowHolder {
  id: string;
  fullName: string;
  displayName: string | null;
  /** The official's portrait from the public source, or null. */
  photoUrl: string | null;
}

export interface FollowDto {
  id: string;
  officeId: string;
  officialId: string | null;
  createdAt: Date;
  office: FollowOffice;
  holder: FollowHolder | null;
}

/** A followed government institution (a council, a court, a public authority). */
export interface FollowedInstitution {
  id: string;
  institutionId: string;
  createdAt: Date;
  institution: {
    id: string;
    slug: string;
    name: string;
    shortName: string | null;
    level: GovLevel;
    kind: string;
  };
}
