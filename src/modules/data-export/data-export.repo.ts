import { dbCall, type Db } from '../../db/prisma.js';
import { SHARING_SELECT, sharingFromRow } from '../resident-settings/resident-settings.repo.js';
import type { ResidentExportData } from './data-export.dto.js';

export interface DataExportStore {
  /** Null when the user does not exist. */
  collect(userId: string): Promise<ResidentExportData | null>;
}

const byNewest = [{ createdAt: 'desc' as const }, { id: 'desc' as const }];

/** Reads only rows the resident owns (every query is filtered by userId). */
export class DataExportRepo implements DataExportStore {
  constructor(private readonly db: Db) {}

  async collect(userId: string): Promise<ResidentExportData | null> {
    const user = await dbCall(() =>
      this.db.user.findUnique({
        where: { id: userId },
        select: {
          id: true,
          email: true,
          displayName: true,
          status: true,
          termsVersion: true,
          privacyVersion: true,
          acceptedAt: true,
          marketingOptIn: true,
          address: true,
          city: true,
          state: true,
          country: true,
          zipCode: true,
          lastLoginAt: true,
          createdAt: true,
          updatedAt: true,
          privacyShowAddressOnCard: true,
          ...SHARING_SELECT,
          identities: { select: { provider: true, email: true, createdAt: true } },
          photo: { select: { contentType: true, createdAt: true } },
        },
      }),
    );
    if (!user) return null;
    const where = { userId };
    const [
      savedLocations,
      follows,
      institutions,
      districts,
      savedServices,
      notifications,
      notificationPreferences,
      communityAlertPreferences,
      corrections,
      subscriptions,
      deletionRequests,
    ] = await dbCall(() =>
      Promise.all([
        this.db.savedLocation.findMany({
          where,
          orderBy: byNewest,
          select: {
            id: true,
            label: true,
            customName: true,
            displayAddress: true,
            isDefault: true,
            confidence: true,
            resolvedAt: true,
            createdAt: true,
          },
        }),
        this.db.follow.findMany({
          where,
          orderBy: byNewest,
          select: {
            officeId: true,
            officialId: true,
            createdAt: true,
            office: { select: { name: true } },
            official: { select: { fullName: true } },
          },
        }),
        this.db.institutionFollow.findMany({
          where,
          orderBy: byNewest,
          select: { institutionId: true, createdAt: true, institution: { select: { name: true } } },
        }),
        this.db.districtFollow.findMany({
          where,
          orderBy: byNewest,
          select: {
            jurisdictionId: true,
            createdAt: true,
            jurisdiction: { select: { name: true, type: true } },
          },
        }),
        this.db.savedService.findMany({
          where,
          orderBy: byNewest,
          select: {
            serviceId: true,
            createdAt: true,
            service: { select: { title: true, url: true } },
          },
        }),
        this.db.notification.findMany({
          where: { userId, deletedAt: null },
          orderBy: byNewest,
          select: {
            id: true,
            type: true,
            topic: true,
            priority: true,
            title: true,
            body: true,
            link: true,
            sourceUrl: true,
            jurisdictionId: true,
            readAt: true,
            createdAt: true,
          },
        }),
        this.db.notificationPreference.findMany({
          where,
          select: { category: true, channel: true, enabled: true, updatedAt: true },
        }),
        this.db.alertTopicPreference.findMany({
          where,
          select: { topic: true, channel: true, enabled: true, updatedAt: true },
        }),
        this.db.correction.findMany({
          where,
          orderBy: byNewest,
          select: {
            displayId: true,
            entityType: true,
            entityId: true,
            field: true,
            proposedValue: true,
            details: true,
            evidenceUrl: true,
            status: true,
            resolvedAt: true,
            createdAt: true,
          },
        }),
        this.db.subscription.findMany({
          where,
          orderBy: byNewest,
          select: {
            status: true,
            currentPeriodEnd: true,
            cancelAtPeriodEnd: true,
            createdAt: true,
            plan: { select: { name: true } },
          },
        }),
        this.db.deletionRequest.findMany({
          where,
          orderBy: [{ requestedAt: 'desc' }, { id: 'desc' }],
          select: {
            reason: true,
            reasonText: true,
            requestedAt: true,
            purgeAfter: true,
            restoredAt: true,
          },
        }),
      ]),
    );
    return {
      profile: {
        id: user.id,
        email: user.email,
        displayName: user.displayName,
        status: user.status,
        signInMethods: user.identities.map((identity) => ({
          provider: identity.provider,
          email: identity.email,
          linkedAt: identity.createdAt,
        })),
        termsVersion: user.termsVersion,
        privacyVersion: user.privacyVersion,
        acceptedAt: user.acceptedAt,
        marketingOptIn: user.marketingOptIn,
        address: user.address,
        city: user.city,
        state: user.state,
        country: user.country,
        zipCode: user.zipCode,
        profilePhoto: user.photo
          ? { contentType: user.photo.contentType, uploadedAt: user.photo.createdAt }
          : null,
        lastLoginAt: user.lastLoginAt,
        createdAt: user.createdAt,
        updatedAt: user.updatedAt,
      },
      privacy: { showAddressOnCard: user.privacyShowAddressOnCard },
      cardSharing: sharingFromRow(user),
      savedLocations,
      follows: {
        offices: follows.map((row) => ({
          officeId: row.officeId,
          officeName: row.office.name,
          officialId: row.officialId,
          officialName: row.official?.fullName ?? null,
          followedAt: row.createdAt,
        })),
        institutions: institutions.map((row) => ({
          institutionId: row.institutionId,
          name: row.institution.name,
          followedAt: row.createdAt,
        })),
        districts: districts.map((row) => ({
          jurisdictionId: row.jurisdictionId,
          name: row.jurisdiction.name,
          type: row.jurisdiction.type,
          followedAt: row.createdAt,
        })),
      },
      savedServices: savedServices.map((row) => ({
        serviceId: row.serviceId,
        title: row.service.title,
        url: row.service.url,
        savedAt: row.createdAt,
      })),
      notifications,
      notificationPreferences,
      communityAlertPreferences,
      corrections,
      subscriptions: subscriptions.map((row) => ({
        plan: row.plan?.name ?? null,
        status: row.status,
        currentPeriodEnd: row.currentPeriodEnd,
        cancelAtPeriodEnd: row.cancelAtPeriodEnd,
        createdAt: row.createdAt,
      })),
      deletionRequests,
    };
  }
}
