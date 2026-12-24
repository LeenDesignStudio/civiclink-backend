import { dbCall, type Db } from '../../db/prisma.js';
import type { ProfilePhotoStore, StoredPhoto } from './profile-photo.js';

export class ProfilePhotoRepo implements ProfilePhotoStore {
  constructor(private readonly db: Db) {}

  async keyFor(userId: string): Promise<string | null> {
    const row = await dbCall(() =>
      this.db.userPhoto.findUnique({ where: { userId }, select: { key: true } }),
    );
    return row?.key ?? null;
  }

  async save(userId: string, photo: StoredPhoto & { key: string }): Promise<void> {
    const data = {
      key: photo.key,
      contentType: photo.contentType,
      bytes: Buffer.from(photo.bytes),
      createdAt: new Date(),
    };
    await dbCall(() =>
      this.db.userPhoto.upsert({ where: { userId }, create: { userId, ...data }, update: data }),
    );
  }

  async remove(userId: string): Promise<void> {
    await dbCall(() => this.db.userPhoto.deleteMany({ where: { userId } }));
  }

  async findByKey(key: string): Promise<StoredPhoto | null> {
    const row = await dbCall(() =>
      this.db.userPhoto.findUnique({
        where: { key },
        select: { contentType: true, bytes: true, user: { select: { status: true } } },
      }),
    );
    // A resident on their way out is no longer pictured anywhere.
    if (!row || row.user.status !== 'ACTIVE') return null;
    return { contentType: row.contentType, bytes: row.bytes };
  }
}
