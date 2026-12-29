import { dbCall, type Db } from '../../db/prisma.js';
import type { ServiceDto } from '../civic/civic.dto.js';
import type { SavedServicesStore } from './saved-services.ports.js';

function bind(db: Db, tx: unknown): Db {
  if (typeof tx === 'object' && tx !== null && '$queryRaw' in tx) return tx as Db;
  return db;
}

const serviceSelect = {
  id: true,
  title: true,
  description: true,
  url: true,
  phoneContact: true,
  createdAt: true,
  category: { select: { id: true, name: true, sortOrder: true } },
} as const;

export class SavedServicesRepo implements SavedServicesStore {
  constructor(private readonly db: Db) {}

  findActiveService(serviceId: string): Promise<ServiceDto | null> {
    return dbCall(() =>
      this.db.service.findFirst({
        where: { id: serviceId, status: 'ACTIVE' },
        select: serviceSelect,
      }),
    );
  }

  async isSaved(userId: string, serviceId: string, tx?: unknown): Promise<boolean> {
    const row = await dbCall(() =>
      bind(this.db, tx).savedService.findUnique({
        where: { userId_serviceId: { userId, serviceId } },
        select: { id: true },
      }),
    );
    return row !== null;
  }

  countOwned(userId: string, tx?: unknown): Promise<number> {
    return dbCall(() => bind(this.db, tx).savedService.count({ where: { userId } }));
  }

  async insert(userId: string, serviceId: string, tx?: unknown): Promise<void> {
    await dbCall(() =>
      bind(this.db, tx).savedService.create({ data: { userId, serviceId }, select: { id: true } }),
    );
  }

  async delete(userId: string, serviceId: string): Promise<boolean> {
    const result = await dbCall(() =>
      this.db.savedService.deleteMany({ where: { userId, serviceId } }),
    );
    return result.count > 0;
  }

  async listOwned(userId: string, limit: number): Promise<ServiceDto[]> {
    const rows = await dbCall(() =>
      this.db.savedService.findMany({
        where: { userId, service: { status: 'ACTIVE' } },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: limit,
        select: { service: { select: serviceSelect } },
      }),
    );
    return rows.map((row) => row.service);
  }
}
