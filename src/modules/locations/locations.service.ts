import { z } from 'zod';
import type { ServiceContext } from '../../graphql/context.js';
import type { Clock } from '../../lib/clock.js';
import { fromZod, LocationLabelTakenError, LookupNotFoundError, NotFoundError, SavedLocationLimitError, ValidationError } from '../../lib/errors.js';
import type { Entitlements } from '../billing/entitlements.service.js';
import type { SavedLocationDto } from './locations.dto.js';
import {
  confirmResidentAddressSchema,
  savedLocationIdSchema,
  saveLocationSchema,
  updateSavedLocationSchema,
} from './locations.inputs.js';
import type { LocationsRepo, LookupReader, LookupRecord, SavedLocationGeometry, TxRunner } from './locations.ports.js';
import type { CivicCard, LocationCandidateDto, ResolveLocationResult } from '../lookup/lookup.dto.js';
import { classifyLocation } from '../lookup/classify.js';

const ID_PATHS = new Set(['id', 'officeId', 'officialId', 'entityId', 'planId', 'assigneeId']);

export function parseInput<T>(schema: z.ZodType<T>, input: unknown): T {
  const result = schema.safeParse(input);
  if (result.success) return result.data;
  const onlyIds = result.error.issues.every((issue) =>
    issue.path.some((part) => ID_PATHS.has(String(part))),
  );
  if (onlyIds) throw new NotFoundError();
  throw fromZod(result.error);
}

/** Resolves an address for the signed-in resident and builds its card. Wired to LookupService. */
export interface AddressResolver {
  resolve(ctx: ServiceContext, query: string): Promise<ResolveLocationResult>;
  confirmCandidate(ctx: ServiceContext, candidateToken: string): Promise<ResolveLocationResult>;
  card(ctx: ServiceContext, token: string): Promise<CivicCard>;
}

/** The address fields on the resident's profile (Me.address, city, state, zipCode, country). */
export interface ResidentAddressWriter {
  save(userId: string, address: ParsedAddress): Promise<void>;
}

export interface ParsedAddress {
  address: string;
  city: string;
  state: string;
  zipCode: string | null;
  country: string;
}

export interface ConfirmResidentAddressResult {
  status: 'RESOLVED' | 'NEEDS_CONFIRMATION';
  candidates: LocationCandidateDto[];
  savedLocation: SavedLocationDto | null;
  civicCard: CivicCard | null;
}

export interface LocationsDeps {
  repo: LocationsRepo;
  lookups: LookupReader;
  geometry: SavedLocationGeometry;
  entitlements: Entitlements;
  withTx: TxRunner;
  clock: Clock;
  /** Absent in tests that do not confirm addresses. */
  resolver?: AddressResolver;
  residentAddress?: ResidentAddressWriter;
}

/**
 * Limit checks and default-location updates run inside `withTx(..., { isolation: 'Serializable' })`.
 * The real `withTx` in `src/db/prisma.ts` opens a Serializable transaction, so two overlapping saves
 * cannot both observe the same count. Tests pass a fake that holds one shared lock and runs those
 * callbacks one at a time.
 */
export class LocationsService {
  constructor(private readonly deps: LocationsDeps) {}

  async savedLocations(ctx: ServiceContext): Promise<SavedLocationDto[]> {
    ctx.authz.require('self.locations:manage');
    const userId = ctx.authz.requireResident({ active: true });
    const rows = await this.deps.repo.listOwned(userId);
    return rows.sort((a, b) => {
      if (a.isDefault !== b.isDefault) return a.isDefault ? -1 : 1;
      const time = b.createdAt.getTime() - a.createdAt.getTime();
      if (time !== 0) return time;
      return a.id < b.id ? -1 : 1;
    });
  }

  async saveLocation(ctx: ServiceContext, input: unknown): Promise<{ savedLocation: SavedLocationDto }> {
    ctx.authz.require('self.locations:manage');
    const userId = ctx.authz.requireResident({ active: true });
    const parsed = parseInput(saveLocationSchema, input);
    const lookup = await this.deps.lookups.findByToken(parsed.lookupToken);
    if (!this.usable(lookup, this.deps.clock.now())) throw new LookupNotFoundError();
    const limits = await this.deps.entitlements.limits(userId);
    const customName = parsed.label === 'OTHER' ? (parsed.customName ?? null) : (parsed.customName ?? null);
    if (parsed.label === 'OTHER' && !customName) {
      throw new ValidationError('A name is required for Other locations.', [
        { path: 'customName', code: 'custom', message: 'A name is required for Other locations.' },
      ]);
    }
    const savedLocation = await this.deps.withTx(
      async (tx) => {
        if (parsed.label === 'HOME' || parsed.label === 'WORK') {
          const taken = await this.deps.repo.findLabel(userId, parsed.label, tx);
          if (taken) throw new LocationLabelTakenError(parsed.label);
        }
        const count = await this.deps.repo.countOwned(userId, tx);
        if (count >= limits.maxSavedLocations) throw new SavedLocationLimitError(limits.maxSavedLocations);
        const isDefault = count === 0 || parsed.makeDefault === true;
        return this.insertFromLookup(userId, lookup, parsed.label, customName, isDefault, count, tx);
      },
      { isolation: 'Serializable' },
    );
    return { savedLocation };
  }

  /**
   * Saves the address a resident gave at email signup as their Home location. It runs before the
   * resident accepts the terms, so it is not exposed through GraphQL: only the signup route calls
   * it, for the account it has just created. Returns null, without failing, when the lookup cannot
   * be used, the resident already has a Home, or no saved-location slot is left.
   */
  async saveSignupHome(userId: string, lookupToken: string): Promise<SavedLocationDto | null> {
    const lookup = await this.deps.lookups.findByToken(lookupToken);
    if (!this.usable(lookup, this.deps.clock.now())) return null;
    const limits = await this.deps.entitlements.limits(userId);
    return this.deps.withTx(
      async (tx) => {
        if (await this.deps.repo.findLabel(userId, 'HOME', tx)) return null;
        const count = await this.deps.repo.countOwned(userId, tx);
        if (count >= limits.maxSavedLocations) return null;
        return this.insertFromLookup(userId, lookup, 'HOME', null, true, count, tx);
      },
      { isolation: 'Serializable' },
    );
  }

  private async insertFromLookup(
    userId: string,
    lookup: LookupRecord,
    label: 'HOME' | 'WORK' | 'OTHER',
    customName: string | null,
    isDefault: boolean,
    count: number,
    tx: Parameters<Parameters<LocationsDeps['withTx']>[0]>[0],
  ): Promise<SavedLocationDto> {
    if (isDefault && count > 0) await this.deps.repo.clearDefault(userId, tx);
    const row = await this.deps.repo.insert(
      {
        userId,
        label,
        customName,
        displayAddress: lookup.displayLabel,
        normalizedAddress: lookup.displayLabel,
        geocodePrecision: lookup.geocodePrecision,
        isDefault,
        jurisdictionIds: [...lookup.jurisdictionIds],
        confidence: lookup.confidence,
        resolvedAt: lookup.createdAt,
      },
      tx,
    );
    if (lookup.hasPoint) await this.deps.geometry.copyPoint(row.id, lookup.token, tx);
    return row;
  }

  /**
   * The signed-in resident confirms or changes their home address. The address is resolved again
   * (a fresh geocode, so a rooftop match gives an EXACT card), the default saved location takes the
   * new address and point (a first location is saved as the default Home), and the profile address
   * follows when the geocoder returned a street address. Returns the new card; its token replaces
   * any card token the app kept.
   */
  async confirmResidentAddress(ctx: ServiceContext, input: unknown): Promise<ConfirmResidentAddressResult> {
    ctx.authz.require('self.locations:manage');
    const userId = ctx.authz.requireResident({ active: true });
    const resolver = this.deps.resolver;
    if (!resolver) throw new LookupNotFoundError();
    const parsed = parseInput(confirmResidentAddressSchema, input);
    let result: ResolveLocationResult;
    if (parsed.lookupToken !== undefined) {
      const existing = await this.deps.lookups.findByToken(parsed.lookupToken);
      if (!this.usable(existing, this.deps.clock.now())) throw new LookupNotFoundError();
      if (existing.method !== 'ADDRESS' && existing.method !== 'DEVICE') {
        throw new ValidationError('Enter your street address, not only a ZIP code or city.', [
          { path: 'lookupToken', code: 'custom', message: 'Enter your street address, not only a ZIP code or city.' },
        ]);
      }
      if (existing.confidence !== 'EXACT') {
        throw new ValidationError('Enter your street address, not only a ZIP code or city.', [
          { path: 'lookupToken', code: 'custom', message: 'Enter your street address, not only a ZIP code or city.' },
        ]);
      }
      result = { status: 'RESOLVED', token: existing.token, confidence: existing.confidence, candidates: [] };
    } else if (parsed.query !== undefined) {
      if (classifyLocation({ query: parsed.query }) !== 'ADDRESS' || !/^\d+\s+\S+/.test(parsed.query)) {
        throw new ValidationError('Enter your street address, not only a ZIP code or city.', [
          { path: 'query', code: 'custom', message: 'Enter your street address, not only a ZIP code or city.' },
        ]);
      }
      result = await resolver.resolve(ctx, parsed.query);
    } else {
      result = await resolver.confirmCandidate(ctx, parsed.candidateToken ?? '');
    }
    if (result.status === 'NEEDS_CONFIRMATION' || !result.token) {
      return { status: 'NEEDS_CONFIRMATION', candidates: result.candidates, savedLocation: null, civicCard: null };
    }
    const lookup = await this.deps.lookups.findByToken(result.token);
    if (!this.usable(lookup, this.deps.clock.now())) throw new LookupNotFoundError();
    if (lookup.method !== 'ADDRESS' && lookup.method !== 'DEVICE') {
      throw new ValidationError('Enter your street address, not only a ZIP code or city.', [
        { path: 'candidateToken', code: 'custom', message: 'Enter your street address, not only a ZIP code or city.' },
      ]);
    }
    const limits = await this.deps.entitlements.limits(userId);
    const savedLocation = await this.deps.withTx(
      async (tx) => {
        const current = await this.deps.repo.findDefault(userId, tx);
        if (!current) {
          const count = await this.deps.repo.countOwned(userId, tx);
          if (count >= limits.maxSavedLocations) throw new SavedLocationLimitError(limits.maxSavedLocations);
          const homeTaken = await this.deps.repo.findLabel(userId, 'HOME', tx);
          return this.insertFromLookup(userId, lookup, homeTaken ? 'OTHER' : 'HOME', homeTaken ? 'Home address' : null, true, count, tx);
        }
        const updated = await this.deps.repo.replaceAddress(
          userId,
          current.id,
          {
            displayAddress: lookup.displayLabel,
            normalizedAddress: lookup.displayLabel,
            geocodePrecision: lookup.geocodePrecision,
            jurisdictionIds: [...lookup.jurisdictionIds],
            confidence: lookup.confidence,
            resolvedAt: lookup.createdAt,
          },
          tx,
        );
        if (!updated) throw new NotFoundError();
        if (lookup.hasPoint) await this.deps.geometry.copyPoint(updated.id, lookup.token, tx);
        return updated;
      },
      { isolation: 'Serializable' },
    );
    const address = parseUsAddress(lookup.displayLabel, lookup.geocodePrecision);
    if (address && this.deps.residentAddress) await this.deps.residentAddress.save(userId, address);
    const civicCard = await resolver.card(ctx, result.token);
    return { status: 'RESOLVED', candidates: [], savedLocation, civicCard };
  }

  async updateSavedLocation(ctx: ServiceContext, input: unknown): Promise<{ savedLocation: SavedLocationDto }> {
    ctx.authz.require('self.locations:manage');
    const userId = ctx.authz.requireResident({ active: true });
    const parsed = parseInput(updateSavedLocationSchema, input);
    const savedLocation = await this.deps.withTx(
      async (tx) => {
        const current = await this.deps.repo.findOwned(userId, parsed.id, tx);
        if (!current) throw new NotFoundError();
        const label = parsed.label ?? current.label;
        const customName = parsed.customName !== undefined ? parsed.customName : current.customName;
        if (label === 'OTHER' && !customName) {
          throw new ValidationError('A name is required for Other locations.', [
            { path: 'customName', code: 'custom', message: 'A name is required for Other locations.' },
          ]);
        }
        if (label === 'HOME' || label === 'WORK') {
          const taken = await this.deps.repo.findLabel(userId, label, tx);
          if (taken && taken.id !== current.id) throw new LocationLabelTakenError(label);
        }
        const updated = await this.deps.repo.updateOwned(
          userId,
          current.id,
          { label, customName: label === 'OTHER' ? customName : (parsed.customName ?? null) },
          tx,
        );
        if (!updated) throw new NotFoundError();
        return updated;
      },
      { isolation: 'Serializable' },
    );
    return { savedLocation };
  }

  async setDefaultLocation(ctx: ServiceContext, input: unknown): Promise<{ savedLocation: SavedLocationDto }> {
    ctx.authz.require('self.locations:manage');
    const userId = ctx.authz.requireResident({ active: true });
    const parsed = parseInput(savedLocationIdSchema, input);
    const savedLocation = await this.deps.withTx(
      async (tx) => {
        const current = await this.deps.repo.findOwned(userId, parsed.id, tx);
        if (!current) throw new NotFoundError();
        await this.deps.repo.clearDefault(userId, tx);
        const updated = await this.deps.repo.markDefault(userId, current.id, tx);
        if (!updated) throw new NotFoundError();
        return updated;
      },
      { isolation: 'Serializable' },
    );
    return { savedLocation };
  }

  async deleteSavedLocation(ctx: ServiceContext, input: unknown): Promise<{ id: string }> {
    ctx.authz.require('self.locations:manage');
    const userId = ctx.authz.requireResident({ active: true });
    const parsed = parseInput(savedLocationIdSchema, input);
    await this.deps.withTx(
      async (tx) => {
        const current = await this.deps.repo.findOwned(userId, parsed.id, tx);
        if (!current) throw new NotFoundError();
        const removed = await this.deps.repo.deleteOwned(userId, current.id, tx);
        if (!removed) throw new NotFoundError();
        if (current.isDefault) await this.deps.repo.promoteNewest(userId, tx);
      },
      { isolation: 'Serializable' },
    );
    return { id: parsed.id };
  }

  private usable(lookup: LookupRecord | null, now: Date): lookup is LookupRecord {
    if (!lookup) return false;
    if (lookup.expiresAt && lookup.expiresAt.getTime() <= now.getTime()) return false;
    if (lookup.confidence === 'UNRESOLVED') return false;
    if ((lookup.method === 'ADDRESS' || lookup.method === 'DEVICE') && !lookup.hasPoint) return false;
    if ((lookup.method === 'ZIP' || lookup.method === 'CITY_STATE') && !lookup.hasArea) return false;
    return true;
  }
}

/**
 * Splits a geocoder label for a street address ("656 Ivy League Ln, Rockville, MD 20850, USA") into
 * profile fields. Only rooftop or street-range matches carry a street line worth saving; anything
 * else, or a label of another shape, leaves the profile as it was.
 */
export function parseUsAddress(label: string, precision: string | null): ParsedAddress | null {
  if (precision !== 'ROOFTOP' && precision !== 'RANGE_INTERPOLATED') return null;
  const parts = label.split(',').map((part) => part.trim()).filter(Boolean);
  if (parts.length < 4 || !/^(USA|United States)$/i.test(parts[parts.length - 1] ?? '')) return null;
  const stateZip = /^([A-Z]{2})(?:\s+(\d{5})(?:-\d{4})?)?$/.exec(parts[parts.length - 2] ?? '');
  const city = parts[parts.length - 3];
  const street = parts.slice(0, -3).join(', ');
  if (!stateZip?.[1] || !city || !street) return null;
  return {
    address: street.slice(0, 200),
    city: city.slice(0, 100),
    state: stateZip[1],
    zipCode: stateZip[2] ?? null,
    country: 'US',
  };
}
