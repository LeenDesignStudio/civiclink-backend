import type { ServiceContext } from '../../graphql/context.js';
import type { Clock } from '../../lib/clock.js';
import { GeocoderUnavailableError } from '../../lib/errors.js';
import type { Candidate, Geocoder } from '../lookup/clients/geocoder.js';
import { addressKey, addressQuery } from './address-key.js';
import type { OfficeGeocodingStore, PendingAddress } from './office-geocoding.ports.js';

/** Addresses handled per job run. The 10-minute schedule and the backfill script call again for more. */
export const GEOCODE_BATCH = 200;

export interface GeocodeRunResult {
  /** Pending addresses looked at. */
  checked: number;
  /** Addresses given a point from a geocoder call. */
  located: number;
  /** Addresses given the point of an already-placed address in the same building. */
  reused: number;
  /** Addresses the geocoder could not place; they stay without a point until they change. */
  unmatched: number;
  /** Addresses left pending because the geocoder was unavailable; the next run retries them. */
  deferred: number;
  /** Geocoder calls made. */
  requests: number;
}

export interface OfficeGeocodingDeps {
  store: OfficeGeocodingStore;
  geocoder: Pick<Geocoder, 'geocode'>;
  clock: Clock;
  /** Waits between geocoder calls (throttle). */
  pace: () => Promise<void>;
}

/** A pin on the map needs at least a building or block: city or zip centroids are not used. */
function usable(candidate: Candidate | undefined, state: string): candidate is Candidate {
  if (!candidate) return false;
  if (candidate.country !== 'US') return false;
  if (candidate.precision === 'APPROXIMATE') return false;
  if (candidate.state && candidate.state.toUpperCase() !== state.trim().toUpperCase()) return false;
  return Number.isFinite(candidate.lat) && Number.isFinite(candidate.lng);
}

export class OfficeGeocodingService {
  constructor(private readonly deps: OfficeGeocodingDeps) {}

  /**
   * Geocodes office addresses that have no point yet. Addresses in one building are geocoded once,
   * and a building already placed for another office is reused without a call. A failed or empty
   * lookup never fails anything: the address keeps a null point.
   */
  async geocodePending(ctx: ServiceContext, options: { limit?: number } = {}): Promise<GeocodeRunResult> {
    ctx.authz.require('system.pipeline:run');
    const result: GeocodeRunResult = { checked: 0, located: 0, reused: 0, unmatched: 0, deferred: 0, requests: 0 };
    const pending = await this.deps.store.pending(options.limit ?? GEOCODE_BATCH);
    result.checked = pending.length;
    if (pending.length === 0) return result;

    const groups = new Map<string, PendingAddress[]>();
    for (const row of pending) {
      const key = addressKey(row);
      groups.set(key, [...(groups.get(key) ?? []), row]);
    }
    const zips = [...new Set(pending.map((row) => row.zip.trim().slice(0, 5)).filter((zip) => zip.length === 5))];
    const known = new Map((await this.deps.store.locatedInZips(zips)).map((row) => [addressKey(row), row]));

    let unavailable = false;
    for (const [key, rows] of groups) {
      const first = rows[0];
      if (!first) continue;
      const reuse = known.get(key);
      if (reuse) {
        result.reused += await this.deps.store.record(rows, { lat: reuse.lat, lng: reuse.lng }, this.deps.clock.now());
        continue;
      }
      if (unavailable) {
        result.deferred += rows.length;
        continue;
      }
      await this.deps.pace();
      let candidates: Candidate[];
      try {
        result.requests += 1;
        candidates = await this.deps.geocoder.geocode(addressQuery(first));
      } catch (error) {
        // Outage, quota or a rejected key: leave the rest for the next run rather than marking
        // good addresses as unmatched.
        if (!(error instanceof GeocoderUnavailableError)) throw error;
        unavailable = true;
        result.deferred += rows.length;
        continue;
      }
      const best = candidates[0];
      if (usable(best, first.state)) {
        const point = { lat: best.lat, lng: best.lng };
        known.set(key, { ...first, ...point });
        result.located += await this.deps.store.record(rows, point, this.deps.clock.now());
      } else {
        result.unmatched += await this.deps.store.record(rows, null, this.deps.clock.now());
      }
    }
    return result;
  }
}
