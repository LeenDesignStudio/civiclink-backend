import type { AddressParts } from './address-key.js';

export interface PendingAddress extends AddressParts {
  id: string;
}

export interface LocatedAddress extends AddressParts {
  lat: number;
  lng: number;
}

export interface OfficeGeocodingStore {
  /** Addresses never geocoded since they were created or last moved, oldest first. */
  pending(limit: number): Promise<PendingAddress[]>;
  /** Already-placed addresses with one of these zips, to reuse a building's point. */
  locatedInZips(zips: string[]): Promise<LocatedAddress[]>;
  /**
   * Store the outcome for these rows (point, or null for no match) and mark them geocoded. Only
   * rows still pending with exactly this address are written: an edit made meanwhile wins.
   */
  record(rows: PendingAddress[], point: { lat: number; lng: number } | null, at: Date): Promise<number>;
}
