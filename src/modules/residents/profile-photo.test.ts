import { describe, expect, it } from 'vitest';
import { Authz, anonymousPrincipal, type Principal } from '../../authz/authz.js';
import type { ServiceContext } from '../../graphql/context.js';
import { UnauthenticatedError, ValidationError } from '../../lib/errors.js';
import { FakeRandom } from '../../lib/random.js';
import { ProfilePhotoService, type ProfilePhotoStore, type StoredPhoto } from './profile-photo.js';

class MemoryPhotos implements ProfilePhotoStore {
  readonly rows = new Map<string, StoredPhoto & { key: string }>();
  keyFor(userId: string) {
    return Promise.resolve(this.rows.get(userId)?.key ?? null);
  }
  save(userId: string, photo: StoredPhoto & { key: string }) {
    this.rows.set(userId, photo);
    return Promise.resolve();
  }
  remove(userId: string) {
    this.rows.delete(userId);
    return Promise.resolve();
  }
  findByKey(key: string) {
    return Promise.resolve([...this.rows.values()].find((row) => row.key === key) ?? null);
  }
}

function resident(): ServiceContext {
  const principal: Principal = { kind: 'resident', userId: 'user-1', status: 'ACTIVE', termsAccepted: true, sessionId: 's' };
  return { requestId: 'r', principal, authz: new Authz(principal), ipHash: 'h' };
}

// A 1x1 PNG.
const PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4/58BAAT/Af9jgNErAAAAAElFTkSuQmCC';

describe('ProfilePhotoService', () => {
  it('stores an image under a random key and serves it by that key', async () => {
    const store = new MemoryPhotos();
    const service = new ProfilePhotoService({ store, random: new FakeRandom() });
    const { photoUrl } = await service.upload(resident(), PNG);
    expect(photoUrl).toMatch(/^\/media\/profile-photos\/[A-Za-z0-9_-]{16,40}$/);
    await expect(service.urlFor('user-1')).resolves.toBe(photoUrl);
    const key = photoUrl.split('/').pop() ?? '';
    await expect(service.read(key)).resolves.toMatchObject({ contentType: 'image/png' });
    await expect(service.read('../../etc/passwd')).resolves.toBeNull();
    await expect(service.remove(resident())).resolves.toEqual({ photoUrl: null });
    await expect(service.urlFor('user-1')).resolves.toBeNull();
  });

  it('refuses files that are not images, and anonymous callers', async () => {
    const service = new ProfilePhotoService({ store: new MemoryPhotos(), random: new FakeRandom() });
    const fake = `data:image/png;base64,${Buffer.from('<svg onload=alert(1)>').toString('base64')}`;
    await expect(service.upload(resident(), fake)).rejects.toBeInstanceOf(ValidationError);
    await expect(service.upload(resident(), 'data:image/svg+xml;base64,PHN2Zz4=')).rejects.toBeInstanceOf(ValidationError);
    const anonymous: ServiceContext = { requestId: 'r', principal: anonymousPrincipal, authz: new Authz(anonymousPrincipal), ipHash: 'h' };
    await expect(service.upload(anonymous, PNG)).rejects.toBeInstanceOf(UnauthenticatedError);
  });
});
