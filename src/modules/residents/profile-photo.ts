import type { ServiceContext } from '../../graphql/context.js';
import { ValidationError } from '../../lib/errors.js';
import type { RandomSource } from '../../lib/random.js';
import { parseImage } from '../cms/cms.publish.js';

/** Where a profile photo is served. The key is random and changes on every upload. */
export const PROFILE_PHOTO_PATH = '/media/profile-photos';

export function profilePhotoUrl(key: string): string {
  return `${PROFILE_PHOTO_PATH}/${key}`;
}

const CONTENT_TYPES: Record<string, string> = {
  jpg: 'image/jpeg',
  png: 'image/png',
  gif: 'image/gif',
  webp: 'image/webp',
};

const KEY_PATTERN = /^[A-Za-z0-9_-]{16,40}$/;

export interface StoredPhoto {
  contentType: string;
  bytes: Uint8Array;
}

export interface ProfilePhotoStore {
  keyFor(userId: string): Promise<string | null>;
  save(userId: string, photo: StoredPhoto & { key: string }): Promise<void>;
  remove(userId: string): Promise<void>;
  findByKey(key: string): Promise<StoredPhoto | null>;
}

/**
 * A resident's profile photo. Uploads take the same data URL the CMS image upload takes and pass the
 * same checks (JPEG, PNG, GIF or WebP; the file's bytes must match its type; 1.5 MB at most). The
 * bytes live in Postgres rather than the web app's public folder, which only serves files present
 * when the site was built.
 */
export class ProfilePhotoService {
  constructor(private readonly deps: { store: ProfilePhotoStore; random: RandomSource }) {}

  async upload(ctx: ServiceContext, dataUrl: unknown): Promise<{ photoUrl: string }> {
    ctx.authz.require('self.profile:update');
    const userId = ctx.authz.requireResident({ active: true });
    if (typeof dataUrl !== 'string') throw new ValidationError('Upload an image.');
    const image = parseImage(dataUrl);
    const contentType = CONTENT_TYPES[image.ext];
    if (!contentType) throw new ValidationError('Upload a JPEG, PNG, GIF, or WebP image.');
    const key = this.deps.random.token(24).replace(/[^A-Za-z0-9_-]/g, '').slice(0, 32);
    await this.deps.store.save(userId, { key, contentType, bytes: image.bytes });
    return { photoUrl: profilePhotoUrl(key) };
  }

  async remove(ctx: ServiceContext): Promise<{ photoUrl: null }> {
    ctx.authz.require('self.profile:update');
    const userId = ctx.authz.requireResident({ active: true });
    await this.deps.store.remove(userId);
    return { photoUrl: null };
  }

  async urlFor(userId: string): Promise<string | null> {
    const key = await this.deps.store.keyFor(userId);
    return key ? profilePhotoUrl(key) : null;
  }

  /** Public: the key is the secret. Unknown or malformed keys read as missing. */
  async read(key: string): Promise<StoredPhoto | null> {
    if (!KEY_PATTERN.test(key)) return null;
    return this.deps.store.findByKey(key);
  }
}
