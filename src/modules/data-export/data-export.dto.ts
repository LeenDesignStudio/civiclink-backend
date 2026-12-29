/** Returned by requestMyDataExport. downloadUrl is a path on this API. */
export interface DataExportLink {
  downloadUrl: string;
  fileName: string;
  expiresAt: Date;
}

/**
 * Everything CivicLink keeps about one resident, as one JSON document. Sign-in secrets (password
 * hash, session and push tokens, OAuth subjects) and Stripe identifiers are left out on purpose.
 */
export interface ResidentDataExport {
  format: 'civiclink.resident-export';
  version: 1;
  generatedAt: string;
  profile: Record<string, unknown>;
  privacy: { showAddressOnCard: boolean };
  cardSharing: Record<string, boolean>;
  savedLocations: Record<string, unknown>[];
  follows: {
    offices: Record<string, unknown>[];
    institutions: Record<string, unknown>[];
    districts: Record<string, unknown>[];
  };
  savedServices: Record<string, unknown>[];
  notifications: Record<string, unknown>[];
  notificationPreferences: Record<string, unknown>[];
  communityAlertPreferences: Record<string, unknown>[];
  corrections: Record<string, unknown>[];
  subscriptions: Record<string, unknown>[];
  deletionRequests: Record<string, unknown>[];
}

export type ResidentExportData = Omit<ResidentDataExport, 'format' | 'version' | 'generatedAt'>;
