import { describe, expect, it } from 'vitest';
import { Authz, anonymousPrincipal, type Principal } from '../../authz/authz.js';
import type { ServiceContext } from '../../graphql/context.js';
import { UnauthenticatedError, ValidationError } from '../../lib/errors.js';
import {
  DEFAULT_CARD_SHARING,
  DEFAULT_CARD_SHARING_FLAGS,
  type AlertTopicPreference,
  type CardSharingFlags,
} from './resident-settings.dto.js';
import type { ResidentSettingsStore } from './resident-settings.repo.js';
import { ResidentSettingsService } from './resident-settings.service.js';

class MemoryStore implements ResidentSettingsStore {
  readonly alerts = new Map<string, AlertTopicPreference[]>();
  readonly sharing = new Map<string, CardSharingFlags>([['user-1', { ...DEFAULT_CARD_SHARING_FLAGS }]]);

  alertTopicPreferences(userId: string) {
    return Promise.resolve([...(this.alerts.get(userId) ?? [])]);
  }

  saveAlertTopicPreferences(userId: string, rows: AlertTopicPreference[]) {
    const current = this.alerts.get(userId) ?? [];
    for (const row of rows) {
      const index = current.findIndex((item) => item.topic === row.topic && item.channel === row.channel);
      if (index >= 0) current[index] = row;
      else current.push(row);
    }
    this.alerts.set(userId, current);
    return Promise.resolve();
  }

  cardSharing(userId: string) {
    return Promise.resolve(this.sharing.get(userId) ?? null);
  }

  saveCardSharing(userId: string, patch: Partial<CardSharingFlags>) {
    const next = { ...(this.sharing.get(userId) ?? DEFAULT_CARD_SHARING_FLAGS), ...patch };
    this.sharing.set(userId, next);
    return Promise.resolve(next);
  }
}

function resident(userId = 'user-1'): ServiceContext {
  const principal: Principal = { kind: 'resident', userId, status: 'ACTIVE', termsAccepted: true, sessionId: 's' };
  return { requestId: 'r', principal, authz: new Authz(principal), ipHash: 'h' };
}

describe('ResidentSettingsService', () => {
  it('lists every topic and channel with defaults: in-app on, emergencies by email and push, SMS off', async () => {
    const service = new ResidentSettingsService({ store: new MemoryStore() });
    const rows = await service.communityAlertPreferences(resident());
    expect(rows).toHaveLength(36);
    const get = (topic: string, channel: string) => rows.find((row) => row.topic === topic && row.channel === channel)?.enabled;
    expect(get('WEATHER', 'IN_APP')).toBe(true);
    expect(get('WEATHER', 'EMAIL')).toBe(false);
    expect(get('EMERGENCY', 'EMAIL')).toBe(true);
    expect(get('EMERGENCY', 'PUSH')).toBe(true);
    expect(get('EMERGENCY', 'SMS')).toBe(false);
  });

  it('saves several choices at once, the last one for a pair winning, and keeps the rest', async () => {
    const store = new MemoryStore();
    const service = new ResidentSettingsService({ store });
    const rows = await service.updateCommunityAlertPreferences(resident(), {
      preferences: [
        { topic: 'SCHOOLS', channel: 'SMS', enabled: true },
        { topic: 'WEATHER', channel: 'PUSH', enabled: false },
        { topic: 'WEATHER', channel: 'PUSH', enabled: true },
      ],
    });
    expect(store.alerts.get('user-1')).toHaveLength(2);
    expect(rows.find((row) => row.topic === 'SCHOOLS' && row.channel === 'SMS')?.enabled).toBe(true);
    expect(rows.find((row) => row.topic === 'WEATHER' && row.channel === 'PUSH')?.enabled).toBe(true);
    expect(rows.find((row) => row.topic === 'ELECTIONS' && row.channel === 'IN_APP')?.enabled).toBe(true);
  });

  it('rejects unknown topics, an empty list, and anonymous callers', async () => {
    const service = new ResidentSettingsService({ store: new MemoryStore() });
    await expect(
      service.updateCommunityAlertPreferences(resident(), { preferences: [{ topic: 'SPORTS', channel: 'SMS', enabled: true }] }),
    ).rejects.toBeInstanceOf(ValidationError);
    await expect(service.updateCommunityAlertPreferences(resident(), { preferences: [] })).rejects.toBeInstanceOf(ValidationError);
    const anonymous: ServiceContext = { requestId: 'r', principal: anonymousPrincipal, authz: new Authz(anonymousPrincipal), ipHash: 'h' };
    await expect(service.communityAlertPreferences(anonymous)).rejects.toBeInstanceOf(UnauthenticatedError);
  });

  it('reads and partly updates what a shared card shows', async () => {
    const service = new ResidentSettingsService({ store: new MemoryStore() });
    await expect(service.cardSharing(resident())).resolves.toEqual(DEFAULT_CARD_SHARING);
    expect(DEFAULT_CARD_SHARING).toMatchObject({ showPhoto: false, showRepresentatives: false, showPlace: true, showDistricts: true });
    await expect(service.updateCardSharing(resident(), { showName: true, showCounty: false })).resolves.toMatchObject({
      showName: true,
      showCounty: false,
      showState: true,
      showPlace: true,
    });
    await expect(service.updateCardSharing(resident(), { showAddress: true })).rejects.toBeInstanceOf(ValidationError);
  });

  it('keeps the older place and district choices working: they set all of their parts', async () => {
    const service = new ResidentSettingsService({ store: new MemoryStore() });
    const off = await service.updateCardSharing(resident(), { showPlace: false, showDistricts: false });
    expect(off).toMatchObject({
      showState: false,
      showCounty: false,
      showMunicipality: false,
      showCongressionalDistrict: false,
      showStateLegislativeDistrict: false,
      showCountyCouncilDistrict: false,
      showSchoolDistrict: false,
      showPlace: false,
      showDistricts: false,
    });
    // A granular field in the same call wins over the coarse one.
    const mixed = await service.updateCardSharing(resident(), { showPlace: true, showCounty: false });
    expect(mixed).toMatchObject({ showState: true, showCounty: false, showMunicipality: true, showPlace: true });
  });
});
