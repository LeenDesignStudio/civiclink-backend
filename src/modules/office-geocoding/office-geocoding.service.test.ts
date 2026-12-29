import { describe, expect, it } from 'vitest';
import { anonymousPrincipal, Authz, systemPrincipal } from '../../authz/authz.js';
import type { ServiceContext } from '../../graphql/context.js';
import { GeocoderUnavailableError } from '../../lib/errors.js';
import type { Candidate } from '../lookup/clients/geocoder.js';
import { addressKey, addressQuery } from './address-key.js';
import type { LocatedAddress, OfficeGeocodingStore, PendingAddress } from './office-geocoding.ports.js';
import { OfficeGeocodingService } from './office-geocoding.service.js';

const NOW = new Date('2026-12-30T12:00:00.000Z');

function ctx(principal = systemPrincipal('offices.geocode')): ServiceContext {
  return { requestId: 'req', principal, authz: new Authz(principal), ipHash: 'h' };
}

function address(id: string, street: string, zip = '20850'): PendingAddress {
  return { id, street, city: 'Rockville', state: 'MD', zip };
}

function candidate(overrides: Partial<Candidate> = {}): Candidate {
  return { displayLabel: 'x', lat: 39.084, lng: -77.153, country: 'US', precision: 'ROOFTOP', state: 'MD', ...overrides };
}

class FakeStore implements OfficeGeocodingStore {
  rows: PendingAddress[] = [];
  located: LocatedAddress[] = [];
  written = new Map<string, { lat: number; lng: number } | null>();
  pending(limit: number): Promise<PendingAddress[]> {
    return Promise.resolve(this.rows.filter((row) => !this.written.has(row.id)).slice(0, limit));
  }
  locatedInZips(zips: string[]): Promise<LocatedAddress[]> {
    return Promise.resolve(this.located.filter((row) => zips.includes(row.zip.slice(0, 5))));
  }
  record(rows: PendingAddress[], point: { lat: number; lng: number } | null, at: Date): Promise<number> {
    expect(at).toEqual(NOW);
    for (const row of rows) this.written.set(row.id, point);
    return Promise.resolve(rows.length);
  }
}

function setup(answer: (query: string) => Promise<Candidate[]>) {
  const store = new FakeStore();
  const queries: string[] = [];
  let paced = 0;
  const service = new OfficeGeocodingService({
    store,
    geocoder: {
      geocode: (query) => {
        queries.push(query);
        return answer(query);
      },
    },
    clock: { now: () => NOW },
    pace: () => {
      paced += 1;
      return Promise.resolve();
    },
  });
  return { store, queries, service, paced: () => paced };
}

describe('addressKey', () => {
  it('treats case, spacing and ZIP+4 as the same building', () => {
    expect(addressKey({ street: ' 101  Monroe St ', city: 'ROCKVILLE', state: 'md', zip: '20850-2540' })).toBe(
      addressKey({ street: '101 Monroe St', city: 'Rockville', state: 'MD', zip: '20850' }),
    );
    expect(addressKey(address('a', '101 Monroe St, Suite 2'))).not.toBe(addressKey(address('b', '101 Monroe St')));
    expect(addressQuery(address('a', '101 Monroe St'))).toBe('101 Monroe St, Rockville, MD 20850');
  });
});

describe('OfficeGeocodingService.geocodePending', () => {
  it('refuses a caller without the system pipeline permission', async () => {
    const { service } = setup(() => Promise.resolve([]));
    await expect(service.geocodePending(ctx(anonymousPrincipal))).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
  });

  it('stores the point, geocodes a shared building once and paces each call', async () => {
    const { store, queries, service, paced } = setup(() => Promise.resolve([candidate()]));
    store.rows = [address('a', '101 Monroe St'), address('b', '101  monroe st'), address('c', '100 Maryland Ave')];
    const result = await service.geocodePending(ctx());
    expect(queries).toEqual(['101 Monroe St, Rockville, MD 20850', '100 Maryland Ave, Rockville, MD 20850']);
    expect(paced()).toBe(2);
    expect(store.written.get('a')).toEqual({ lat: 39.084, lng: -77.153 });
    expect(store.written.get('b')).toEqual({ lat: 39.084, lng: -77.153 });
    expect(result).toEqual({ checked: 3, located: 3, reused: 0, unmatched: 0, deferred: 0, requests: 2 });
  });

  it('reuses a building another office already has a point for, without a call', async () => {
    const { store, queries, service } = setup(() => Promise.resolve([candidate()]));
    store.located = [{ ...address('x', '101 Monroe St'), lat: 39.1, lng: -77.2 }];
    store.rows = [address('a', '101 MONROE ST')];
    const result = await service.geocodePending(ctx());
    expect(queries).toEqual([]);
    expect(store.written.get('a')).toEqual({ lat: 39.1, lng: -77.2 });
    expect(result.reused).toBe(1);
  });

  it('marks no match, a city-level guess or a result in another state as unmatched, not failed', async () => {
    const answers: Record<string, Candidate[]> = {
      '1 Nowhere Rd, Rockville, MD 20850': [],
      '2 Vague Rd, Rockville, MD 20850': [candidate({ precision: 'APPROXIMATE' })],
      '3 Wrong Rd, Rockville, MD 20850': [candidate({ state: 'VA' })],
    };
    const { store, service } = setup((query) => Promise.resolve(answers[query] ?? []));
    store.rows = [address('a', '1 Nowhere Rd'), address('b', '2 Vague Rd'), address('c', '3 Wrong Rd')];
    const result = await service.geocodePending(ctx());
    expect([...store.written.values()]).toEqual([null, null, null]);
    expect(result).toMatchObject({ checked: 3, located: 0, unmatched: 3 });
  });

  it('leaves addresses pending when the geocoder is unavailable, and stops calling it', async () => {
    const { store, queries, service } = setup(() => Promise.reject(new GeocoderUnavailableError()));
    store.rows = [address('a', '101 Monroe St'), address('b', '100 Maryland Ave')];
    const result = await service.geocodePending(ctx());
    expect(queries).toHaveLength(1);
    expect(store.written.size).toBe(0);
    expect(result).toMatchObject({ checked: 2, deferred: 2, located: 0, unmatched: 0 });
  });

  it('does nothing when no address is waiting', async () => {
    const { queries, service } = setup(() => Promise.resolve([candidate()]));
    expect(await service.geocodePending(ctx())).toMatchObject({ checked: 0, requests: 0 });
    expect(queries).toEqual([]);
  });
});
