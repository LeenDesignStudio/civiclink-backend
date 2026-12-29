import { describe, expect, it } from 'vitest';
import { Authz } from '../../authz/authz.js';
import type { ServiceContext } from '../../graphql/context.js';
import {
  AlertAlreadySentError,
  ForbiddenError,
  NoRecipientsError,
  RecipientsChangedError,
  ValidationError,
} from '../../lib/errors.js';
import { directTx } from '../../auth/tx.js';
import { FakeClock } from '../../lib/clock.js';
import type { AlertDto, ChannelStats } from './alerts.dto.js';
import type { AlertListQuery, AlertPatch, AlertsRepo, NewAlert } from './alerts.ports.js';
import { AlertsService } from './alerts.service.js';
import { emptyStats } from './alerts.dto.js';
import { FakeEmail } from '../../../test/fakes/email.js';

const ADMIN = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const OFFICE = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

class MemoryAlerts implements AlertsRepo {
  rows: AlertDto[] = [];
  followers = 0;
  offices = new Set<string>([OFFICE]);
  emails = new Map<string, string>([[ADMIN, 'comms@qubalink.com']]);
  private n = 0;

  list(query: AlertListQuery): Promise<{ rows: AlertDto[]; total: number }> {
    const rows = this.rows.filter((row) => (query.status ? row.status === query.status : true));
    return Promise.resolve({ rows: rows.slice(0, query.limit), total: rows.length });
  }

  find(id: string): Promise<AlertDto | null> {
    return Promise.resolve(this.rows.find((row) => row.id === id) ?? null);
  }

  insert(row: NewAlert): Promise<AlertDto> {
    this.n += 1;
    const alert: AlertDto = {
      id: `00000000-0000-4000-8000-${this.n.toString(16).padStart(12, '0')}`,
      targetOfficeId: row.targetOfficeId,
      targetOfficialId: row.targetOfficialId,
      title: row.title,
      body: row.body,
      link: row.link,
      sourceUrl: row.sourceUrl,
      topic: row.topic,
      priority: row.priority,
      channels: row.channels,
      status: 'DRAFT',
      createdBy: row.createdBy,
      sentBy: null,
      sentAt: null,
      recipientCount: null,
      createdAt: row.createdAt,
    };
    this.rows.push(alert);
    return Promise.resolve(alert);
  }

  updateDraft(id: string, patch: AlertPatch): Promise<AlertDto | null> {
    const row = this.rows.find((item) => item.id === id);
    if (!row || row.status !== 'DRAFT') return Promise.resolve(null);
    Object.assign(row, patch);
    return Promise.resolve(row);
  }

  deleteDraft(id: string): Promise<'deleted' | 'missing' | 'sent'> {
    const row = this.rows.find((item) => item.id === id);
    if (!row) return Promise.resolve('missing');
    if (row.status !== 'DRAFT') return Promise.resolve('sent');
    this.rows = this.rows.filter((item) => item.id !== id);
    return Promise.resolve('deleted');
  }

  followerCount(): Promise<number> {
    return Promise.resolve(this.followers);
  }

  previewCounts(): Promise<{ inApp: number; email: number; push: number; followers: number }> {
    return Promise.resolve({
      inApp: this.followers,
      email: this.followers,
      push: this.followers,
      followers: this.followers,
    });
  }

  claimDraft(id: string, senderId: string): Promise<boolean> {
    const row = this.rows.find((item) => item.id === id && item.status === 'DRAFT');
    if (!row) return Promise.resolve(false);
    row.status = 'SENDING';
    row.sentBy = senderId;
    return Promise.resolve(true);
  }

  markSent(id: string, recipientCount: number, sentAt: Date): Promise<{ status: 'SENT'; failed: number }> {
    const row = this.rows.find((item) => item.id === id);
    if (row) {
      row.status = 'SENT';
      row.recipientCount = recipientCount;
      row.sentAt = sentAt;
    }
    return Promise.resolve({ status: 'SENT', failed: 0 });
  }

  channelStats(): Promise<ChannelStats[]> {
    return Promise.resolve(emptyStats());
  }

  failureReasons(): Promise<{ reason: string; count: number }[]> {
    return Promise.resolve([]);
  }

  alertTiles(now: Date) {
    const since = now.getTime() - 7 * 86_400_000;
    return Promise.resolve({
      total: this.rows.length,
      sent7d: this.rows.filter((row) => row.status === 'SENT' && (row.sentAt?.getTime() ?? 0) >= since).length,
      drafts: this.rows.filter((row) => row.status === 'DRAFT').length,
      failedOrPartly: this.rows.filter((row) => row.status === 'FAILED' || row.status === 'PARTLY_FAILED').length,
    });
  }

  adminEmail(adminId: string): Promise<string | null> {
    return Promise.resolve(this.emails.get(adminId) ?? null);
  }

  targetExists(alert: Pick<AlertDto, 'targetOfficeId' | 'targetOfficialId'>): Promise<boolean> {
    if (alert.targetOfficeId) return Promise.resolve(this.offices.has(alert.targetOfficeId));
    return Promise.resolve(alert.targetOfficialId !== null);
  }
}

function admin(role: 'ADMIN_STAFF' | 'SUPER_ADMIN'): ServiceContext {
  const principal = { kind: 'admin' as const, adminId: ADMIN, role, sessionId: 'session' };
  return { requestId: 'req', principal, authz: new Authz(principal), ipHash: 'ip' };
}

function service(repo: MemoryAlerts, jobs: Record<string, unknown>[] = []) {
  return new AlertsService({
    repo,
    email: new FakeEmail(),
    enqueue: {
      enqueue: (_name: string, data: Record<string, unknown>) => {
        jobs.push(data);
        return Promise.resolve();
      },
    },
    audit: { record: () => Promise.resolve() },
    clock: new FakeClock(new Date('2026-01-01T00:00:00Z')),
    withTx: directTx,
    webUrl: 'https://civiclink.example',
  });
}

const draftInput = {
  targetOfficeId: OFFICE,
  title: 'Water notice',
  body: 'Boil water until further notice from the city.',
  channels: ['EMAIL'],
};

describe('AlertsService', () => {
  it('rejects send when the draft was already sent', async () => {
    const repo = new MemoryAlerts();
    repo.followers = 10;
    const alerts = service(repo);
    const { alert } = await alerts.saveAlertDraft(admin('ADMIN_STAFF'), draftInput);
    await alerts.sendAlert(admin('ADMIN_STAFF'), { id: alert.id, confirmRecipientCount: 10 });
    await expect(
      alerts.sendAlert(admin('ADMIN_STAFF'), { id: alert.id, confirmRecipientCount: 10 }),
    ).rejects.toBeInstanceOf(AlertAlreadySentError);
    await expect(alerts.saveAlertDraft(admin('ADMIN_STAFF'), { ...draftInput, id: alert.id })).rejects.toBeInstanceOf(
      AlertAlreadySentError,
    );
  });

  it('rejects send when the confirmed count drifted more than 5 percent', async () => {
    const repo = new MemoryAlerts();
    repo.followers = 10;
    const alerts = service(repo);
    const { alert } = await alerts.saveAlertDraft(admin('ADMIN_STAFF'), draftInput);
    await expect(
      alerts.sendAlert(admin('ADMIN_STAFF'), { id: alert.id, confirmRecipientCount: 20 }),
    ).rejects.toBeInstanceOf(RecipientsChangedError);
    expect(repo.rows[0]?.status).toBe('DRAFT');
  });

  it('rejects send when nobody follows the target', async () => {
    const repo = new MemoryAlerts();
    repo.followers = 0;
    const alerts = service(repo);
    const { alert } = await alerts.saveAlertDraft(admin('ADMIN_STAFF'), draftInput);
    await expect(
      alerts.sendAlert(admin('ADMIN_STAFF'), { id: alert.id, confirmRecipientCount: 0 }),
    ).rejects.toBeInstanceOf(NoRecipientsError);
  });

  it('denies sendAlert for a resident', async () => {
    const repo = new MemoryAlerts();
    repo.followers = 4;
    const alerts = service(repo);
    const { alert } = await alerts.saveAlertDraft(admin('ADMIN_STAFF'), draftInput);
    const resident = {
      kind: 'resident' as const,
      userId: 'user-1',
      status: 'ACTIVE' as const,
      termsAccepted: true,
      sessionId: 'session',
    };
    const ctx: ServiceContext = { requestId: 'req', principal: resident, authz: new Authz(resident), ipHash: 'ip' };
    await expect(alerts.sendAlert(ctx, { id: alert.id, confirmRecipientCount: 4 })).rejects.toBeInstanceOf(ForbiddenError);
  });

  it('copies an alert into a new draft and rejects a missing channel or a long message', async () => {
    const repo = new MemoryAlerts();
    const alerts = service(repo);
    const { alert } = await alerts.saveAlertDraft(admin('ADMIN_STAFF'), draftInput);
    const copy = await alerts.duplicateAlertAsDraft(admin('ADMIN_STAFF'), { id: alert.id });
    expect(copy.alert.id).not.toBe(alert.id);
    expect(copy.alert.status).toBe('DRAFT');
    expect(copy.alert.channels).toEqual(['EMAIL']);
    expect(copy.alert.link).toBe(`https://civiclink.example/offices/${OFFICE}`);
    await expect(
      alerts.saveAlertDraft(admin('ADMIN_STAFF'), { ...draftInput, channels: [] }),
    ).rejects.toBeInstanceOf(ValidationError);
    await expect(
      alerts.saveAlertDraft(admin('ADMIN_STAFF'), { ...draftInput, body: 'x'.repeat(501) }),
    ).rejects.toBeInstanceOf(ValidationError);
    const tiles = await alerts.adminAlertTiles(admin('ADMIN_STAFF'));
    expect(tiles.total).toBe(2);
    expect(tiles.drafts).toBe(2);
  });

  it('carries topic, priority and source link from the draft to the fan-out job and the copy', async () => {
    const repo = new MemoryAlerts();
    repo.followers = 3;
    const jobs: Record<string, unknown>[] = [];
    const alerts = service(repo, jobs);
    const plain = await alerts.saveAlertDraft(admin('ADMIN_STAFF'), draftInput);
    expect(plain.alert).toMatchObject({ topic: null, priority: 'ADVISORY', sourceUrl: null });
    const { alert } = await alerts.saveAlertDraft(admin('ADMIN_STAFF'), {
      ...draftInput,
      topic: 'SAFETY',
      priority: 'ACTION',
      sourceUrl: 'https://city.example.gov/water',
    });
    await alerts.sendAlert(admin('ADMIN_STAFF'), { id: alert.id, confirmRecipientCount: 3 });
    expect(jobs[0]).toMatchObject({ topic: 'SAFETY', priority: 'ACTION', sourceUrl: 'https://city.example.gov/water' });
    const copy = await alerts.duplicateAlertAsDraft(admin('ADMIN_STAFF'), { id: alert.id });
    expect(copy.alert).toMatchObject({ topic: 'SAFETY', priority: 'ACTION', sourceUrl: 'https://city.example.gov/water' });
    await expect(
      alerts.saveAlertDraft(admin('ADMIN_STAFF'), { ...draftInput, sourceUrl: 'http://city.example.gov' }),
    ).rejects.toBeInstanceOf(ValidationError);
    await expect(
      alerts.saveAlertDraft(admin('ADMIN_STAFF'), { ...draftInput, priority: 'URGENT' }),
    ).rejects.toBeInstanceOf(ValidationError);
  });
});
