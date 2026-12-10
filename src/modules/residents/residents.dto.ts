import type { AuthProvider, DeletionReason, UserStatus } from '../../generated/prisma/enums.js';

export interface SubscriptionSummary {
  status: string;
  planName: string | null;
  currentPeriodEnd: Date | null;
  cancelAtPeriodEnd: boolean;
}

export interface ResidentRecord {
  id: string;
  email: string;
  displayName: string;
  status: UserStatus;
  termsVersion: string | null;
  privacyVersion: string | null;
  acceptedAt: Date | null;
  marketingOptIn: boolean;
  provider: AuthProvider;
  lastLoginAt: Date | null;
  createdAt: Date;
  address: string | null;
  city: string | null;
  state: string | null;
  country: string | null;
  zipCode: string | null;
}

export interface ResidentAddress {
  address?: string | undefined;
  city?: string | undefined;
  state?: string | undefined;
  country?: string | undefined;
  zipCode?: string | undefined;
}

export interface MeDto {
  id: string;
  displayName: string;
  email: string;
  provider: AuthProvider;
  status: UserStatus;
  termsAccepted: boolean;
  currentTermsVersion: string;
  currentPrivacyVersion: string;
  marketingOptIn: boolean;
  address: string | null;
  city: string | null;
  state: string | null;
  country: string | null;
  zipCode: string | null;
  subscription: SubscriptionSummary | null;
  unreadCount: number;
  activeSessionCount: number;
}

export interface DeletionResult {
  status: 'PENDING_DELETION';
  purgeAfter: Date;
}

export interface ProviderAssertion {
  provider: AuthProvider;
  providerSubject: string;
  email: string;
  emailVerified: boolean;
  displayName?: string;
}

export interface LegalVersions {
  termsVersion: string;
  privacyVersion: string;
}

export interface DeletionDraft {
  userId: string;
  reason: DeletionReason | null;
  reasonText: string | null;
  purgeAfter: Date;
  requestedAt: Date;
}
