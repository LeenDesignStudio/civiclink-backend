import { dbCall, type Db } from '../../db/prisma.js';
import type { LocatedAddress, OfficeGeocodingStore, PendingAddress } from './office-geocoding.ports.js';

const ADDRESS = { street: true, city: true, state: true, zip: true } as const;

export class OfficeGeocodingRepo implements OfficeGeocodingStore {
  constructor(private readonly db: Db) {}

  pending(limit: number): Promise<PendingAddress[]> {
    return dbCall(() =>
      this.db.officeAddress.findMany({
        where: { geocodedAt: null },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        take: limit,
        select: { id: true, ...ADDRESS },
      }),
    );
  }

  async locatedInZips(zips: string[]): Promise<LocatedAddress[]> {
    if (zips.length === 0) return [];
    const rows = await dbCall(() =>
      this.db.officeAddress.findMany({
        where: {
          geocodedAt: { not: null },
          lat: { not: null },
          lng: { not: null },
          OR: zips.map((zip) => ({ zip: { startsWith: zip } })),
        },
        select: { ...ADDRESS, lat: true, lng: true },
      }),
    );
    return rows.flatMap((row) => (row.lat !== null && row.lng !== null ? [{ ...row, lat: row.lat, lng: row.lng }] : []));
  }

  async record(rows: PendingAddress[], point: { lat: number; lng: number } | null, at: Date): Promise<number> {
    let written = 0;
    for (const row of rows) {
      const result = await dbCall(() =>
        this.db.officeAddress.updateMany({
          where: { id: row.id, geocodedAt: null, street: row.street, city: row.city, state: row.state, zip: row.zip },
          data: { lat: point?.lat ?? null, lng: point?.lng ?? null, geocodedAt: at },
        }),
      );
      written += result.count;
    }
    return written;
  }
}
