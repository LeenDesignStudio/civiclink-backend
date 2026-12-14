import type { ServiceContext } from '../../graphql/context.js';
import type { Clock } from '../../lib/clock.js';
import { signLink, verifyLink } from '../../lib/crypto.js';
import {
  CandidateExpiredError,
  GeocoderUnavailableError,
  LOCATION_NOT_COVERED_MESSAGE,
  LocationNotFoundError,
  LocationOutsideUsError,
  LookupNotFoundError,
  ValidationError,
} from '../../lib/errors.js';
import type { RandomSource } from '../../lib/random.js';
import { hasAsciiControls } from '../../lib/text.js';
import {
  GOV_LEVELS,
  type GovLevel,
  type JurisdictionBrief,
  type JurisdictionType,
} from '../civic/civic.dto.js';
import { toPublicOffice, toServicePreview, type CivicReadPort } from '../civic/civic.service.js';
import type { CardOffice, Coverage } from '../civic/civic.dto.js';
import { classifyLocation } from './classify.js';
import type { AddressSuggester, AddressSuggestion } from './clients/places.js';
import { PRECISIONS, type Candidate, type Geocoder, type Precision } from './clients/geocoder.js';
import type {
  Analytics,
  AnalyticsEventProps,
  CivicCard,
  CivicCardDistrict,
  CivicCardLevel,
  CivicCardPlace,
  CivicCardSharing,
  Confidence,
  LevelDetail,
  LevelMember,
  LevelSnapshot,
  LookupContext,
  LookupMethod,
  ResolveLocationResult,
  ReverseGeocodeResult,
  SavedLookup,
} from './lookup.dto.js';
import { parseLevelDetail } from './lookup.dto.js';
import {
  parseCivicCardToken,
  parseConfirmCandidate,
  parseResolveLocation,
  parseReverseGeocode,
  type ResolveLocationInput,
} from './lookup.inputs.js';
import type { CreateLookupInput, LookupStore } from './lookup.repo.js';
import { LOOKUP_METHODS } from './lookup.dto.js';
import { POSTAL_NAMES } from '../../lib/states.js';
import {
  DISTRICT_KIND_TYPES,
  DISTRICT_KINDS,
  emptyKindStatus,
  kindStatus,
  placeMatchStatus,
  type MatchInput,
} from './district-match.js';

const MS_PER_DAY = 24 * 60 * 60 * 1000;
const CANDIDATE_TTL_MS = 10 * 60 * 1000;
const CONFIDENCE_RANK: Record<Confidence, number> = {
  UNRESOLVED: 0,
  MULTIPLE: 1,
  LIKELY: 2,
  EXACT: 3,
};

export interface ContainingJurisdiction {
  id: string;
  level: GovLevel;
  type: JurisdictionType;
  name: string;
}

export interface IntersectingJurisdiction {
  id: string;
  level: GovLevel;
  type: JurisdictionType;
  state: string | null;
  share: number;
}

export interface PlaceMatch {
  id: string;
  name: string;
  state: string;
  subtype: string | null;
}

/** Structural match for SpatialRepo in src/db/spatial.repo.ts. */
export interface SpatialPort {
  jurisdictionsContainingPoint(lng: number, lat: number): Promise<ContainingJurisdiction[]>;
  jurisdictionsIntersectingArea(
    areaJurisdictionId: string,
    minShare?: number,
  ): Promise<IntersectingJurisdiction[]>;
  nearBoundary(jurisdictionId: string, lng: number, lat: number, meters?: number): Promise<boolean>;
  zctaByZip(zip: string): Promise<string | undefined>;
  placesByNameState(name: string, state: string): Promise<PlaceMatch[]>;
  setLookupGeom(id: string, geojson: string): Promise<number>;
  /** Present when the spatial store can see the United States jurisdiction. */
  nation?(): Promise<ContainingJurisdiction | null>;
  /** Jurisdiction types CivicLink holds active records of in a state. Absent in tests that do not need it. */
  typesInState?(state: string): Promise<JurisdictionType[]>;
}

/** What a shared Civic Card may show about the resident who owns it. */
export interface CardOwner {
  displayName: string;
  showName: boolean;
  showPlace: boolean;
  showDistricts: boolean;
}

export type CardOwnerLookup = (userId: string) => Promise<CardOwner | null>;

/** Who is looking at a card: its owner, someone with the link, or an admin. */
type CardView = 'owner' | 'shared' | 'admin';

const DISTRICT_PLACE_TYPES: ReadonlySet<JurisdictionType> = new Set(
  DISTRICT_KINDS.flatMap((kind) => DISTRICT_KIND_TYPES[kind]),
);
/**
 * Offices of a district (congressional, legislative, council, ward, school, special). Hidden from a
 * shared card when the owner hides districts. City offices follow the place setting instead.
 */
const DISTRICT_OFFICE_TYPES: ReadonlySet<JurisdictionType> = new Set(
  [...DISTRICT_PLACE_TYPES].filter((type) => type !== 'MUNICIPALITY'),
);
/** Places that locate the resident. (ZIP code areas are never on a card; see cardLevel.) */
const PLACE_TYPES: ReadonlySet<JurisdictionType> = new Set(['STATE', 'COUNTY', 'MUNICIPALITY', 'WARD']);
const TYPES_TTL_MS = 10 * 60 * 1000;

export type FollowsChecker = (userId: string, officeId: string) => Promise<boolean> | boolean;

export interface LookupServiceDeps {
  repo: LookupStore;
  spatial: SpatialPort;
  geocoder: Geocoder;
  /** Type-ahead for the search box. Absent in tests that do not need it. */
  suggester?: AddressSuggester;
  civic: CivicReadPort;
  follows: FollowsChecker;
  analytics: Analytics;
  clock: Clock;
  random: RandomSource;
  signingSecret: string;
  anonTtlDays: number;
  /** Sharing settings of a card's owner. Absent: a shared card shows the defaults and no name. */
  cardOwners?: CardOwnerLookup;
}

interface Located {
  id: string;
  level: GovLevel;
  type: JurisdictionType;
  name: string;
  near: boolean;
  /** Area lookups: the share of the area inside this place, 0 to 1. */
  share?: number;
}

/**
 * Places a postal area can spill out of into unincorporated land. Below this share of the ZIP code
 * or city area, the card asks the resident to confirm with a street address.
 */
const PARTIAL_PLACE_TYPES: ReadonlySet<JurisdictionType> = new Set(['MUNICIPALITY', 'WARD']);
const FULL_SHARE = 0.95;

interface ResolvedMatch {
  levelDetail: LevelDetail;
  jurisdictionIds: string[];
  confidence: Confidence;
  partialLevels: GovLevel[];
  countyId: string | null;
  zip: string | null;
}

export class LookupService {
  private readonly typesCache = new Map<string, { at: number; types: ReadonlySet<JurisdictionType> }>();

  constructor(private readonly deps: LookupServiceDeps) {}

  async resolveLocation(ctx: ServiceContext, input: unknown): Promise<ResolveLocationResult> {
    ctx.authz.require('public.lookup:create');
    const parsed = parseResolveLocation(input);
    const method = classifyLocation(parsed);
    if (parsed.method && parsed.method !== method) {
      throw new ValidationError('That method does not match the search.', [
        { path: 'input.method', code: 'custom', message: 'That method does not match the search.' },
      ]);
    }
    const started = this.deps.clock.now().getTime();
    this.track('lookup_started', { method });
    try {
      let usable = this.usable(await this.geocodeCandidates(method, parsed));
      // A map point is already exact. Google lists everything at it, most specific first (building,
      // street, city, county): take the first for the address label and keep the caller's point.
      const point = usable[0];
      if (method === 'DEVICE' && point && parsed.lat !== undefined && parsed.lng !== undefined) {
        usable = [{ ...point, lat: parsed.lat, lng: parsed.lng }];
      }
      if (method === 'CITY_STATE' && usable.length === 1) {
        const choice = await this.cityChoice(usable[0]);
        if (choice.kind === 'confirm') {
          this.track('lookup_completed', { method, latencyMs: this.latency(started) });
          return {
            status: 'NEEDS_CONFIRMATION',
            token: null,
            confidence: null,
            candidates: choice.candidates,
          };
        }
        if (choice.kind === 'one') usable[0] = choice.candidate;
      }
      if (usable.length > 1) {
        this.track('lookup_completed', { method, latencyMs: this.latency(started) });
        return {
          status: 'NEEDS_CONFIRMATION',
          token: null,
          confidence: null,
          candidates: usable.slice(0, 5).map((candidate) => ({
            displayLabel: candidate.displayLabel.slice(0, 200),
            candidateToken: this.signCandidate(candidate, method),
          })),
        };
      }
      const candidate = usable[0];
      if (!candidate) throw new LocationNotFoundError();
      const saved = await this.resolveCandidate(ctx, method, candidate, started);
      return {
        status: 'RESOLVED',
        token: saved.token,
        confidence: saved.confidence,
        candidates: [],
      };
    } catch (err) {
      this.track('lookup_failed', { method, latencyMs: this.latency(started) });
      throw err;
    }
  }

  async confirmLocationCandidate(
    ctx: ServiceContext,
    input: unknown,
  ): Promise<ResolveLocationResult> {
    ctx.authz.require('public.lookup:create');
    const { candidateToken } = parseConfirmCandidate(input);
    const chosen = this.readCandidate(candidateToken);
    const started = this.deps.clock.now().getTime();
    this.track('lookup_started', { method: chosen.method });
    try {
      if (chosen.candidate.country.toUpperCase() !== 'US') throw new LocationOutsideUsError();
      const saved = await this.resolveCandidate(ctx, chosen.method, chosen.candidate, started);
      return {
        status: 'RESOLVED',
        token: saved.token,
        confidence: saved.confidence,
        candidates: [],
      };
    } catch (err) {
      this.track('lookup_failed', { method: chosen.method, latencyMs: this.latency(started) });
      throw err;
    }
  }

  /**
   * Suggestions while the user types. Best effort: if the provider fails, the box simply shows
   * none and a typed search still works.
   */
  async addressSuggestions(ctx: ServiceContext, input: unknown): Promise<AddressSuggestion[]> {
    ctx.authz.require('public.lookup:create');
    const query = typeof input === 'string' ? input.trim() : '';
    if (query.length < 3 || query.length > 200 || hasAsciiControls(query)) return [];
    if (!this.deps.suggester) return [];
    try {
      return (await this.deps.suggester.suggest(query)).slice(0, 5);
    } catch {
      return [];
    }
  }

  async reverseGeocode(ctx: ServiceContext, input: unknown): Promise<ReverseGeocodeResult> {
    ctx.authz.require('public.lookup:create');
    const point = parseReverseGeocode(input);
    const started = this.deps.clock.now().getTime();
    this.track('lookup_started', { method: 'DEVICE' });
    try {
      const usable = this.usable(await this.geocodeCandidates('DEVICE', point));
      const candidate = usable[0];
      if (!candidate) throw new LocationNotFoundError();
      this.track('lookup_completed', { method: 'DEVICE', latencyMs: this.latency(started) });
      return {
        displayLabel: candidate.displayLabel.slice(0, 200),
        candidateToken: this.signCandidate(candidate, 'DEVICE'),
      };
    } catch (err) {
      this.track('lookup_failed', { method: 'DEVICE', latencyMs: this.latency(started) });
      throw err;
    }
  }

  async civicCard(ctx: ServiceContext, input: unknown): Promise<CivicCard> {
    ctx.authz.require('public.civic:read');
    const token =
      typeof input === 'string'
        ? parseCivicCardToken({ token: input })
        : parseCivicCardToken(input);
    const row = await this.deps.repo.findByToken(token);
    const now = this.deps.clock.now();
    if (!row || (row.expiresAt && row.expiresAt.getTime() <= now.getTime()))
      throw new LookupNotFoundError();
    const owner =
      row.userId !== null && ctx.principal.kind === 'resident' && ctx.principal.userId === row.userId;
    return this.assembleCard(row, ctx, now, owner ? 'owner' : 'shared');
  }

  /** The same card a resident sees, without the stored place label or the lookup token. */
  async residentCivicCard(ctx: ServiceContext, lookupId: string): Promise<CivicCard> {
    ctx.authz.require('admin.resident:read');
    if (
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(lookupId)
    ) {
      throw new LookupNotFoundError();
    }
    const row = await this.deps.repo.findById(lookupId);
    if (!row?.userId) throw new LookupNotFoundError();
    const card = await this.assembleCard(row, ctx, this.deps.clock.now(), 'admin');
    return { ...card, token: '', displayLabel: '' };
  }

  private async resolveCandidate(
    ctx: ServiceContext,
    method: LookupMethod,
    candidate: Candidate,
    started: number,
  ): Promise<{ token: string; confidence: Confidence }> {
    const match = await this.match(method, candidate);
    const userId = ctx.principal.kind === 'resident' ? ctx.principal.userId : null;
    const expiresAt = userId
      ? null
      : new Date(this.deps.clock.now().getTime() + this.deps.anonTtlDays * MS_PER_DAY);
    const zip = fiveDigitZip(candidate.zip);
    const createdInput: CreateLookupInput = {
      token: this.lookupToken(),
      userId,
      method,
      displayLabel: candidate.displayLabel.slice(0, 200),
      zip,
      jurisdictionIds: match.jurisdictionIds,
      confidence: match.confidence,
      partialLevels: match.partialLevels,
      levelDetail: match.levelDetail,
      latencyMs: this.latency(started),
      expiresAt,
    };
    const saved = await this.deps.repo.create(createdInput);
    if (method === 'ADDRESS' || method === 'DEVICE') {
      await this.deps.spatial.setLookupGeom(
        saved.id,
        JSON.stringify({ type: 'Point', coordinates: [candidate.lng, candidate.lat] }),
      );
    }
    const completed: AnalyticsEventProps = {
      method,
      confidence: saved.confidence,
      latencyMs: this.latency(started),
    };
    if (zip) completed.zip = zip;
    if (match.countyId) completed.countyId = match.countyId;
    this.track('lookup_completed', completed);
    return { token: saved.token, confidence: saved.confidence };
  }

  /**
   * When nothing matches, say why: inside an area we hold data for, the place itself was not found;
   * outside every such area, the place is real but not covered yet (not a spelling problem).
   */
  private async match(method: LookupMethod, candidate: Candidate): Promise<ResolvedMatch> {
    try {
      return await this.matchOnce(method, candidate);
    } catch (err) {
      if (!(err instanceof LocationNotFoundError) || err.message === LOCATION_NOT_COVERED_MESSAGE)
        throw err;
      const around = await this.deps.spatial.jurisdictionsContainingPoint(
        candidate.lng,
        candidate.lat,
      );
      if (around.some(isLocal)) throw err;
      throw new LocationNotFoundError(LOCATION_NOT_COVERED_MESSAGE);
    }
  }

  private async matchOnce(method: LookupMethod, candidate: Candidate): Promise<ResolvedMatch> {
    if (method === 'ADDRESS' || method === 'DEVICE') return this.matchPoint(candidate);
    if (method === 'ZIP') {
      const zip = fiveDigitZip(candidate.zip);
      if (!zip) throw new LocationNotFoundError();
      const areaId = await this.deps.spatial.zctaByZip(zip);
      if (!areaId) throw new LocationNotFoundError();
      return this.matchArea(areaId, zip, postalCode(candidate.state));
    }
    if (!candidate.city || !candidate.state) throw new LocationNotFoundError();
    let areaId = candidate.placeId;
    if (!areaId) {
      const places = await this.deps.spatial.placesByNameState(candidate.city, candidate.state);
      // Census spells some names differently ("St. Clairsville" for "Saint Clairsville", "Mt." for
      // "Mount"), and some towns are not Census places. The geocoder's point for the city still
      // falls inside it, so use that.
      if (places.length !== 1 || !places[0]) return this.matchPoint(candidate);
      areaId = places[0].id;
    }
    return this.matchArea(areaId, fiveDigitZip(candidate.zip), postalCode(candidate.state));
  }

  private async cityChoice(
    candidate: Candidate | undefined,
  ): Promise<
    | { kind: 'confirm'; candidates: ResolveLocationResult['candidates'] }
    | { kind: 'one'; candidate: Candidate }
    | { kind: 'skip' }
  > {
    if (!candidate?.city || !candidate.state) return { kind: 'skip' };
    const places = await this.deps.spatial.placesByNameState(candidate.city, candidate.state);
    const place = places[0];
    if (!place) return { kind: 'skip' };
    if (places.length === 1)
      return { kind: 'one', candidate: candidateForPlace(candidate, place, places) };
    return {
      kind: 'confirm',
      candidates: places.map((item) => ({
        displayLabel: cityChoiceLabel(item, places),
        candidateToken: this.signCandidate(
          candidateForPlace(candidate, item, places),
          'CITY_STATE',
        ),
      })),
    };
  }

  private async matchPoint(candidate: Candidate): Promise<ResolvedMatch> {
    const contained = await this.deps.spatial.jurisdictionsContainingPoint(
      candidate.lng,
      candidate.lat,
    );
    if (!contained.some(isLocal)) throw new LocationNotFoundError(LOCATION_NOT_COVERED_MESSAGE);
    const precise =
      candidate.precision === 'ROOFTOP' || candidate.precision === 'RANGE_INTERPOLATED';
    const located: Located[] = [];
    for (const jurisdiction of contained) {
      const near = precise
        ? await this.deps.spatial.nearBoundary(jurisdiction.id, candidate.lng, candidate.lat)
        : false;
      located.push({ ...jurisdiction, near });
    }
    return this.summarize(
      located,
      (members) => pointConfidence(members, precise),
      fiveDigitZip(candidate.zip),
      precise,
    );
  }

  private async matchArea(
    areaId: string,
    zip: string | null,
    homeState: string | null,
  ): Promise<ResolvedMatch> {
    const hits = (await this.deps.spatial.jurisdictionsIntersectingArea(areaId)).filter((hit) =>
      inHomeState(hit.state, homeState),
    );
    const [area] = await this.deps.civic.jurisdictionBriefs([areaId]);
    if (area && !hits.some((hit) => hit.id === area.id)) {
      hits.push({ id: area.id, level: area.level, type: area.type, state: area.state, share: 1 });
    }
    if (!hits.some(isLocal)) throw new LocationNotFoundError(LOCATION_NOT_COVERED_MESSAGE);
    const located: Located[] = hits.map((hit) => ({
      id: hit.id,
      level: hit.level,
      type: hit.type,
      name: '',
      near: false,
      share: hit.id === areaId ? 1 : hit.share,
    }));
    return this.summarize(located, areaConfidence, zip, null);
  }

  private async summarize(
    located: Located[],
    confidenceFor: (members: Located[]) => Confidence,
    zip: string | null,
    /** Point lookups: whether the geocoder was precise. Null for area lookups. */
    precise: boolean | null,
  ): Promise<ResolvedMatch> {
    const nation = this.deps.spatial.nation ? await this.deps.spatial.nation() : null;
    if (nation && !located.some((item) => item.id === nation.id)) {
      located.unshift({
        id: nation.id,
        level: nation.level,
        type: nation.type,
        name: nation.name,
        near: false,
      });
    }
    const briefs = await this.deps.civic.jurisdictionBriefs(located.map((item) => item.id));
    const names = new Map(briefs.map((brief) => [brief.id, brief.name]));
    const grouped = new Map<GovLevel, Located[]>();
    for (const item of located) {
      const named: Located = {
        ...item,
        name: names.get(item.id) ?? (item.name || 'Unnamed jurisdiction'),
      };
      const list = grouped.get(named.level) ?? [];
      list.push(named);
      grouped.set(named.level, list);
    }
    const levels: LevelSnapshot[] = GOV_LEVELS.map((level) => {
      const members = grouped.get(level) ?? [];
      return {
        level,
        confidence: members.length === 0 ? 'UNRESOLVED' : confidenceFor(members),
        members: members.map((member) => {
          const base = { id: member.id, name: member.name, type: member.type };
          if (precise !== null) return { ...base, near: member.near };
          const partial =
            PARTIAL_PLACE_TYPES.has(member.type) && member.share !== undefined && member.share < FULL_SHARE;
          return partial ? { ...base, partial: true } : base;
        }),
      };
    });
    const jurisdictionIds = located.map((item) => item.id);
    const offices = await this.deps.civic.officesForJurisdictions(jurisdictionIds);
    const levelsWithOffice = new Set(offices.map((office) => officeGovLevel(office)));
    const partialLevels = GOV_LEVELS.filter((level) => {
      const members = grouped.get(level) ?? [];
      if (members.length === 0) return true;
      return !levelsWithOffice.has(level);
    });
    const matched = levels
      .filter((level) => level.members.length > 0)
      .map((level) => level.confidence);
    const confidence = worst(matched);
    if (confidence === 'UNRESOLVED') throw new LocationNotFoundError();
    const county = located.find((item) => item.type === 'COUNTY');
    return {
      levelDetail: precise === null ? { levels } : { levels, precise },
      jurisdictionIds,
      confidence,
      partialLevels,
      countyId: county?.id ?? null,
      zip,
    };
  }

  private async assembleCard(
    row: SavedLookup,
    ctx: ServiceContext,
    now: Date,
    view: CardView,
  ): Promise<CivicCard> {
    const detail = parseLevelDetail(row.levelDetail);
    if (!detail) throw new LookupNotFoundError();
    const memberIds = [
      ...new Set(detail.levels.flatMap((level) => level.members.map((member) => member.id))),
    ];
    const briefs = new Map(
      (await this.deps.civic.jurisdictionBriefs(memberIds)).map((brief) => [brief.id, brief]),
    );
    // A saved lookup keeps the places it matched. Drop any that have since been retired.
    const liveLevels = detail.levels.map((level) => ({
      ...level,
      members: level.members.filter((member) => briefs.has(member.id)),
    }));
    const context: LookupContext = {
      token: row.token,
      method: row.method,
      displayLabel: row.displayLabel,
      zip: row.zip,
      confidence: row.confidence,
      jurisdictionIds: row.jurisdictionIds,
      partialLevels: row.partialLevels,
      levels: liveLevels,
      expiresAt: row.expiresAt,
    };
    // Lookups saved before the nation jurisdiction existed do not list it, so add it here.
    const nation = this.deps.spatial.nation ? await this.deps.spatial.nation() : null;
    const jurisdictionIds = nation
      ? [...new Set([...row.jurisdictionIds, nation.id])]
      : row.jurisdictionIds;
    const offices = (await this.deps.civic.officesForJurisdictions(jurisdictionIds))
      .slice()
      .sort(compareOffices);
    const officeIds = offices.map((office) => office.id);
    const preview = (await this.deps.civic.servicesForLinks(jurisdictionIds, officeIds, 5))
      .slice(0, 5)
      .map(toServicePreview);
    const match: MatchInput = { method: row.method, precise: detail.precise ?? null };
    const levels: CivicCardLevel[] = [];
    for (const level of GOV_LEVELS) {
      levels.push(await this.cardLevel(level, context, offices, briefs, ctx, now, match));
    }
    const districts = await this.districts(levels, briefs);
    const card: CivicCard = {
      token: row.token,
      displayLabel: row.displayLabel,
      method: row.method,
      confidence: row.confidence,
      levels,
      servicesPreview: preview,
      districts,
      sharing: { shared: view === 'shared', ownerName: null, showsPlace: true, showsDistricts: true },
    };
    if (view !== 'shared') return card;
    const owner = row.userId && this.deps.cardOwners ? await this.deps.cardOwners(row.userId) : null;
    return shareView(card, owner, briefs);
  }

  /** One entry per district kind, so a kind with no match says why instead of disappearing. */
  private async districts(
    levels: CivicCardLevel[],
    briefs: Map<string, JurisdictionBrief>,
  ): Promise<CivicCardDistrict[]> {
    const places = levels.flatMap((level) => level.places);
    const statePlace = places.find((place) => place.type === 'STATE');
    const state = postalCode(statePlace ? (briefs.get(statePlace.id)?.state ?? statePlace.state) : null);
    const types = state ? await this.typesInState(state) : null;
    return DISTRICT_KINDS.map((kind) => {
      const kindPlaces = places.filter((place) => DISTRICT_KIND_TYPES[kind].includes(place.type));
      return {
        kind,
        matchStatus: kindStatus(kindPlaces) ?? emptyKindStatus(kind, state, types),
        places: kindPlaces,
      };
    });
  }

  private async typesInState(state: string): Promise<ReadonlySet<JurisdictionType> | null> {
    if (!this.deps.spatial.typesInState) return null;
    const now = this.deps.clock.now().getTime();
    const cached = this.typesCache.get(state);
    if (cached && now - cached.at < TYPES_TTL_MS) return cached.types;
    const types = new Set(await this.deps.spatial.typesInState(state));
    this.typesCache.set(state, { at: now, types });
    return types;
  }

  private async cardLevel(
    level: GovLevel,
    context: LookupContext,
    offices: Awaited<ReturnType<CivicReadPort['officesForJurisdictions']>>,
    briefs: Map<string, JurisdictionBrief>,
    ctx: ServiceContext,
    now: Date,
    match: MatchInput,
  ): Promise<CivicCardLevel> {
    const snapshot = context.levels.find((entry) => entry.level === level);
    // A ZIP code area (ZCTA) is stored at the SPECIAL level, but it is not a government, so the card
    // does not list it as a place. A level left with no place reads as unresolved.
    const members = (snapshot?.members ?? []).filter((member) => member.type !== 'ZCTA');
    const confidence = members.length > 0 ? (snapshot?.confidence ?? 'UNRESOLVED') : 'UNRESOLVED';
    const levelOffices = offices.filter((office) => officeGovLevel(office) === level);
    const coverage: Coverage =
      levelOffices.length > 0 ? 'COVERED' : members.length === 0 ? 'NONE' : 'PARTIAL';
    const cards: CardOffice[] = [];
    for (const office of levelOffices) {
      const profile = toPublicOffice(office, now, context);
      let isFollowed: boolean | null = null;
      if (ctx.principal.kind === 'resident') {
        isFollowed = await this.deps.follows(ctx.principal.userId, office.id);
      }
      cards.push({ ...profile, isFollowed });
    }
    // Stable: offices of equal rank keep their stored display order.
    cards.sort((a, b) => cardRank(a) - cardRank(b));
    return {
      level,
      confidence,
      coverage,
      notice: levelNotice(coverage, confidence, members),
      placeLabel: levelPlaceLabel(level, members, briefs),
      places: members.map((member) => ({
        id: member.id,
        name: memberPlaceName(member),
        type: member.type,
        state: briefs.get(member.id)?.state ?? null,
        matchStatus: snapshot ? placeMatchStatus(member, snapshot, match) : 'DATA_UNAVAILABLE',
      })),
      offices: cards,
    };
  }

  private async geocodeCandidates(
    method: LookupMethod,
    input: ResolveLocationInput,
  ): Promise<Candidate[]> {
    try {
      if (method === 'DEVICE') {
        if (input.lat === undefined || input.lng === undefined) {
          throw new ValidationError('Latitude and longitude are both required.', [
            {
              path: 'input.lat',
              code: 'custom',
              message: 'Latitude and longitude are both required.',
            },
          ]);
        }
        return await this.deps.geocoder.reverse(input.lat, input.lng);
      }
      if (!input.query) {
        throw new ValidationError('Enter a place to search.', [
          { path: 'input.query', code: 'custom', message: 'Enter a place to search.' },
        ]);
      }
      return await this.deps.geocoder.geocode(input.query);
    } catch (err) {
      if (
        err instanceof GeocoderUnavailableError ||
        err instanceof ValidationError ||
        err instanceof LocationNotFoundError ||
        err instanceof LocationOutsideUsError
      ) {
        throw err;
      }
      throw new GeocoderUnavailableError({ cause: err });
    }
  }

  private usable(candidates: Candidate[]): Candidate[] {
    if (candidates.length === 0) throw new LocationNotFoundError();
    const domestic = candidates.filter(
      (candidate) =>
        candidate.country.toUpperCase() === 'US' &&
        candidate.lat >= -90 &&
        candidate.lat <= 90 &&
        candidate.lng >= -180 &&
        candidate.lng <= 180,
    );
    if (domestic.length === 0) throw new LocationOutsideUsError();
    return domestic;
  }

  private signCandidate(candidate: Candidate, method: LookupMethod): string {
    const payload: Record<string, string> = {
      v: '1',
      method,
      displayLabel: candidate.displayLabel.slice(0, 200),
      lat: String(candidate.lat),
      lng: String(candidate.lng),
      country: candidate.country,
      precision: candidate.precision,
    };
    if (candidate.zip) payload.zip = candidate.zip;
    if (candidate.city) payload.city = candidate.city;
    if (candidate.state) payload.state = candidate.state;
    if (candidate.placeId) payload.placeId = candidate.placeId;
    return signLink(
      this.deps.signingSecret,
      payload,
      new Date(this.deps.clock.now().getTime() + CANDIDATE_TTL_MS),
    );
  }

  private readCandidate(token: string): { method: LookupMethod; candidate: Candidate } {
    const payload = verifyLink(this.deps.signingSecret, token, this.deps.clock.now());
    if (!payload || payload.v !== '1' || !isLookupMethod(payload.method))
      throw new CandidateExpiredError();
    if (
      typeof payload.displayLabel !== 'string' ||
      typeof payload.lat !== 'string' ||
      typeof payload.lng !== 'string'
    ) {
      throw new CandidateExpiredError();
    }
    const lat = Number(payload.lat);
    const lng = Number(payload.lng);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) throw new CandidateExpiredError();
    const precision: Precision = isPrecision(payload.precision) ? payload.precision : 'APPROXIMATE';
    const country = typeof payload.country === 'string' ? payload.country : '';
    const candidate: Candidate = {
      displayLabel: payload.displayLabel,
      lat,
      lng,
      country,
      precision,
    };
    if (typeof payload.zip === 'string' && payload.zip.length > 0) candidate.zip = payload.zip;
    if (typeof payload.city === 'string' && payload.city.length > 0) candidate.city = payload.city;
    if (typeof payload.state === 'string' && payload.state.length > 0)
      candidate.state = payload.state;
    if (typeof payload.placeId === 'string' && payload.placeId.length > 0)
      candidate.placeId = payload.placeId;
    return { method: payload.method, candidate };
  }

  private lookupToken(): string {
    return this.deps.random.token(16).padEnd(22, '0').slice(0, 22);
  }

  private latency(started: number): number {
    return Math.max(0, this.deps.clock.now().getTime() - started);
  }

  private track(name: string, props: AnalyticsEventProps): void {
    this.deps.analytics.track(name, props);
  }
}

/**
 * A card seen through a shared link. The street address never leaves: the label becomes the city,
 * county and state, and only when the owner shows the place. The owner's name shows only when they
 * chose it. Email and phone are not on a card at all.
 */
function shareView(
  card: CivicCard,
  owner: CardOwner | null,
  briefs: Map<string, JurisdictionBrief>,
): CivicCard {
  const showPlace = owner?.showPlace ?? true;
  const showDistricts = owner?.showDistricts ?? true;
  const sharing: CivicCardSharing = {
    shared: true,
    ownerName: owner?.showName ? owner.displayName : null,
    showsPlace: showPlace,
    showsDistricts: showDistricts,
  };
  const keepPlace = (place: CivicCardPlace): boolean =>
    (showPlace || !PLACE_TYPES.has(place.type)) && (showDistricts || !DISTRICT_PLACE_TYPES.has(place.type));
  const levels = card.levels.map((level) => {
    const places = level.places.filter(keepPlace);
    // A notice ("Your ZIP code overlaps District A and District B") names the places it is about,
    // so it goes when any of them is hidden.
    const notice = places.length === level.places.length ? level.notice : null;
    return {
      ...level,
      notice,
      placeLabel: showPlace ? level.placeLabel : null,
      places,
      offices: showDistricts
        ? level.offices
        : level.offices.filter((office) => !DISTRICT_OFFICE_TYPES.has(office.jurisdiction.type)),
    };
  });
  return {
    ...card,
    displayLabel: showPlace ? sharedPlaceLabel(card.levels, briefs) : '',
    levels,
    districts: showDistricts ? card.districts : [],
    sharing,
  };
}

/** "Rockville, Montgomery County, Maryland": the parts of the address that are not the street. */
function sharedPlaceLabel(levels: CivicCardLevel[], briefs: Map<string, JurisdictionBrief>): string {
  const places = levels.flatMap((level) => level.places);
  const city = places.find((place) => place.type === 'MUNICIPALITY');
  const county = places.find((place) => place.type === 'COUNTY');
  const state = places.find((place) => place.type === 'STATE');
  const stateName = state
    ? (POSTAL_NAMES[postalCode(briefs.get(state.id)?.state ?? state.state) ?? ''] ?? state.name)
    : null;
  return [city?.name, county?.name, stateName].filter((part): part is string => Boolean(part)).join(', ');
}

const REPRESENTATION_RANK: Record<string, number> = {
  NATIONAL_LEADERSHIP: 0,
  STATEWIDE: 1,
  DIRECT: 2,
  JUDICIAL: 3,
};
const BRANCH_RANK: Record<string, number> = { EXECUTIVE: 0, LEGISLATIVE: 1, JUDICIAL: 2, OTHER: 3 };

/**
 * Order on a card level: elected offices before appointed ones (the Cabinet, then the courts), then
 * national leaders, statewide, and the resident's own district; executives before legislators; and
 * the state senator before the delegates. President, Vice President, both U.S. Senators, then the
 * U.S. Representative. Governor, then State Senator, then State Delegates.
 */
export function cardRank(office: {
  selectionMethod: string;
  representation: string;
  branch: string;
  jurisdiction: { type: string };
}): number {
  const elected = office.selectionMethod === 'ELECTED' ? 0 : 1;
  const reach = REPRESENTATION_RANK[office.representation] ?? 4;
  const branch = BRANCH_RANK[office.branch] ?? 4;
  const chamber = office.jurisdiction.type === 'STATE_HOUSE_DISTRICT' ? 1 : 0;
  return elected * 1000 + reach * 100 + branch * 10 + chamber;
}

/** The nationwide jurisdiction matches every point, so it alone does not mean the place was found. */
function isLocal(jurisdiction: { type: string }): boolean {
  return jurisdiction.type !== 'NATION';
}

function isLookupMethod(value: unknown): value is LookupMethod {
  return typeof value === 'string' && (LOOKUP_METHODS as readonly string[]).includes(value);
}

function isPrecision(value: unknown): value is Precision {
  return typeof value === 'string' && (PRECISIONS as readonly string[]).includes(value);
}

function postalCode(state: string | null | undefined): string | null {
  if (!state) return null;
  const code = state.trim().toUpperCase();
  return /^[A-Z]{2}$/.test(code) ? code : null;
}

function inHomeState(state: string | null, homeState: string | null): boolean {
  if (!homeState || !state) return true;
  return state.toUpperCase() === homeState;
}

function candidateForPlace(base: Candidate, place: PlaceMatch, places: PlaceMatch[]): Candidate {
  return {
    ...base,
    displayLabel: cityChoiceLabel(place, places),
    city: place.name,
    state: place.state,
    placeId: place.id,
  };
}

function cityChoiceLabel(place: PlaceMatch, places: PlaceMatch[]): string {
  const sameName =
    places.filter((item) => item.name.toLowerCase() === place.name.toLowerCase()).length > 1;
  const title = sameName && place.subtype ? `${place.name} (${place.subtype})` : place.name;
  return `${title}, ${place.state}`.slice(0, 200);
}

function officeGovLevel(office: { name: string; jurisdiction: { level: GovLevel } }): GovLevel {
  if (/^United States Senator\b/i.test(office.name)) return 'FEDERAL';
  return office.jurisdiction.level;
}

function memberPlaceName(member: LevelMember): string {
  if (member.type === 'COUNTY' && !/county/i.test(member.name)) return `${member.name} County`;
  return member.name;
}

function levelPlaceLabel(
  level: GovLevel,
  members: LevelMember[],
  briefs: Map<string, JurisdictionBrief>,
): string | null {
  if (level === 'FEDERAL' || members.length === 0) return null;
  const member = pickMember(level, members);
  if (!member) return null;
  if (level === 'STATE') return member.name;
  const postal = postalCode(briefs.get(member.id)?.state);
  const stateName = postal ? (POSTAL_NAMES[postal] ?? postal) : null;
  const titled =
    level === 'COUNTY' && !/county/i.test(member.name) ? `${member.name} County` : member.name;
  if (!stateName || titled.toLowerCase().includes(stateName.toLowerCase())) return titled;
  return `${titled}, ${stateName}`;
}

function pickMember(level: GovLevel, members: LevelMember[]): LevelMember | undefined {
  const preferred: Partial<Record<GovLevel, JurisdictionType>> = {
    STATE: 'STATE',
    COUNTY: 'COUNTY',
    MUNICIPAL: 'MUNICIPALITY',
  };
  const type = preferred[level];
  if (type) return members.find((member) => member.type === type) ?? members[0];
  if (level === 'SPECIAL') return members.find((member) => member.type !== 'ZCTA');
  return members[0];
}

function fiveDigitZip(zip: string | null | undefined): string | null {
  if (!zip) return null;
  const digits = zip.slice(0, 5);
  return /^\d{5}$/.test(digits) ? digits : null;
}

function hasMultipleType(members: Array<{ type: string }>): boolean {
  const counts = new Map<string, number>();
  for (const member of members) counts.set(member.type, (counts.get(member.type) ?? 0) + 1);
  return [...counts.values()].some((count) => count > 1);
}

function pointConfidence(members: Located[], precise: boolean): Confidence {
  if (hasMultipleType(members)) return 'MULTIPLE';
  if (!precise || members.some((member) => member.near)) return 'LIKELY';
  return 'EXACT';
}

function areaConfidence(members: Located[]): Confidence {
  return hasMultipleType(members) ? 'MULTIPLE' : 'EXACT';
}

function worst(values: Confidence[]): Confidence {
  if (values.length === 0) return 'UNRESOLVED';
  return values.reduce((min, value) =>
    CONFIDENCE_RANK[value] < CONFIDENCE_RANK[min] ? value : min,
  );
}

function compareOffices(
  left: { displayOrder: number; name: string; id: string },
  right: { displayOrder: number; name: string; id: string },
): number {
  return (
    left.displayOrder - right.displayOrder ||
    left.name.localeCompare(right.name) ||
    left.id.localeCompare(right.id)
  );
}

function levelNotice(
  coverage: Coverage,
  confidence: Confidence,
  members: LevelMember[],
): string | null {
  if (confidence === 'MULTIPLE') {
    const groups = new Map<string, string[]>();
    for (const member of members) {
      const list = groups.get(member.type) ?? [];
      list.push(member.name);
      groups.set(member.type, list);
    }
    const names = [...groups.values()].filter((list) => list.length > 1).flat();
    if (names.length > 1) return `Your ZIP code overlaps ${formatOverlap(names)}.`;
  }
  const partial = members.filter((member) => member.partial === true).map((member) => member.name);
  if (partial.length > 0) {
    return `Part of this area is outside ${formatOverlap(partial)}. Enter your street address to confirm.`;
  }
  if (coverage === 'NONE') return 'We do not have records for this level yet.';
  if (coverage === 'PARTIAL') return 'Coverage at this level is incomplete.';
  return null;
}

function formatOverlap(names: string[]): string {
  if (names.length <= 1) return names[0] ?? '';
  if (names.length === 2) return `${names[0] ?? ''} and ${names[1] ?? ''}`;
  return `${names.slice(0, -1).join(', ')}, and ${names[names.length - 1] ?? ''}`;
}
