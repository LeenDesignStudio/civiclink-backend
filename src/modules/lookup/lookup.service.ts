import type { ServiceContext } from '../../graphql/context.js';
import type { GovernmentInstitutionDto, InstitutionRecord } from '../institutions/institutions.dto.js';
import { isFixtureName } from './fixtures.js';
import { districtMatchReason, locationMatch, placeMatchReason, sharedLegislativeDistrict, withoutZip } from './match-reasons.js';
import type { PlaceDetails } from '../districts/districts.dto.js';
import { countyName } from '../districts/district-labels.js';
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
  CivicCardSharing,
  CommunityPoint,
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
  DEFAULT_CARD_SHARING_FLAGS,
  DISTRICT_FLAGS,
  PLACE_FLAGS,
  type CardSharingFlags,
} from '../resident-settings/resident-settings.dto.js';
import {
  DISTRICT_KIND_TYPES,
  DISTRICT_KINDS,
  type DistrictKind,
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
  /** A point inside the ZIP code area (ZCTA). Absent in tests that do not need it. */
  zipPoint?(zip: string): Promise<CommunityPoint | null>;
  /** A point inside a jurisdiction's boundary. */
  jurisdictionPoint?(id: string): Promise<CommunityPoint | null>;
  /** The point (or a point inside the area) saved with a lookup. Exact: round before showing. */
  lookupPoint?(lookupId: string): Promise<CommunityPoint | null>;
}

/** What a shared Civic Card may show about the resident who owns it. */
export interface CardOwner extends CardSharingFlags {
  displayName: string;
  /** Public URL of the profile photo, or null. Shown only with showPhoto. */
  photoUrl: string | null;
}

/**
 * A card with no owner (an anonymous lookup) has no one's choices to apply: it shows every place,
 * district and office, as it always has. The street address still never leaves.
 */
const UNOWNED_CARD_FLAGS: CardSharingFlags = {
  ...DEFAULT_CARD_SHARING_FLAGS,
  showRepresentatives: true,
};

export type CardOwnerLookup = (userId: string) => Promise<CardOwner | null>;

/** Who is looking at a card: its owner, someone with the link, or an admin. */
type CardView = 'owner' | 'shared' | 'admin';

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
  /** Government institutions for card levels. Absent: levels list none. */
  institutions?: InstitutionCardPort;
  /** District card details for the places on a card (codes, boundary, elections, stats). */
  places?: PlaceDetailsPort;
}

export interface PlaceDetailsPort {
  details(ctx: ServiceContext, ids: string[]): Promise<Map<string, PlaceDetails>>;
}

export interface InstitutionCardPort {
  forCard(institutionIds: string[], jurisdictionIds: string[]): Promise<InstitutionRecord[]>;
  followedBy(userId: string, institutionIds: string[]): Promise<Set<string>>;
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
    const match = await this.summarize(
      located,
      (members) => pointConfidence(members, precise),
      fiveDigitZip(candidate.zip),
      precise,
    );
    return { ...match, levelDetail: { ...match.levelDetail, precision: candidate.precision } };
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
    found: Located[],
    confidenceFor: (members: Located[]) => Confidence,
    zip: string | null,
    /** Point lookups: whether the geocoder was precise. Null for area lookups. */
    precise: boolean | null,
  ): Promise<ResolvedMatch> {
    let located = found;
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
    // Test and fixture jurisdictions never count as places (see fixtures.ts).
    located = located.filter((item) => !isFixtureName(names.get(item.id) ?? item.name));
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
      members: level.members.filter((member) => {
        const brief = briefs.get(member.id);
        return brief !== undefined && !isFixtureName(brief.name);
      }),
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
    const fixtures = new Set([...briefs.values()].filter((brief) => isFixtureName(brief.name)).map((brief) => brief.id));
    const savedIds = row.jurisdictionIds.filter((id) => !fixtures.has(id));
    const jurisdictionIds = nation ? [...new Set([...savedIds, nation.id])] : savedIds;
    const offices = (await this.deps.civic.officesForJurisdictions(jurisdictionIds))
      .slice()
      .sort(compareOffices);
    // A shared card applies the owner's choices before anything is read for it, so services linked
    // only to a hidden place or office are not listed either.
    const shared = view === 'shared';
    const owner =
      shared && row.userId && this.deps.cardOwners ? await this.deps.cardOwners(row.userId) : null;
    const flags: CardSharingFlags = !shared ? ALL_SHOWN : row.userId ? (owner ?? DEFAULT_CARD_SHARING_FLAGS) : UNOWNED_CARD_FLAGS;
    const typeOf = (id: string): JurisdictionType | undefined =>
      briefs.get(id)?.type ?? (nation && id === nation.id ? 'NATION' : undefined);
    const previewJurisdictions = jurisdictionIds.filter((id) => {
      const type = typeOf(id);
      return type !== undefined && placeShown(type, flags);
    });
    const previewOffices = offices.filter((office) => officeShown(office.jurisdiction.type, flags)).map((office) => office.id);
    const preview = (await this.deps.civic.servicesForLinks(previewJurisdictions, previewOffices, 5))
      .slice(0, 5)
      .map(toServicePreview);
    const match: MatchInput = { method: row.method, precise: detail.precise ?? null };
    const institutions = await this.cardInstitutions(offices, liveLevels, nation?.id ?? null, ctx);
    const state = await this.cardState(liveLevels, briefs);
    const levels: CivicCardLevel[] = [];
    const labels = new Map<GovLevel, PlaceLabel>();
    for (const level of GOV_LEVELS) {
      const built = await this.cardLevel(level, context, offices, briefs, ctx, now, match, institutions, state);
      levels.push(built.level);
      if (built.label) labels.set(level, built.label);
    }
    const districts = await this.districts(levels, briefs, match, row.zip);
    await this.attachPlaceDetails(levels, ctx);
    const card: CivicCard = {
      token: row.token,
      displayLabel: row.displayLabel,
      method: row.method,
      confidence: row.confidence,
      levels,
      servicesPreview: preview,
      districts,
      sharing: sharingSummary(false, null, null, ALL_SHOWN),
      communityPoint: await this.communityPoint(row, liveLevels),
      locationMatch: locationMatch(row, detail),
    };
    if (!shared) return card;
    return shareView(card, owner, flags, labels, briefs);
  }

  /**
   * An approximate point for the card's map, never the geocoded address: the ZIP code area's
   * centre, else the city's (or county's), else the saved point rounded to two decimals (~1 km).
   */
  private async communityPoint(row: SavedLookup, levels: LevelSnapshot[]): Promise<CommunityPoint | null> {
    const spatial = this.deps.spatial;
    try {
      if (row.zip && spatial.zipPoint) {
        const point = await spatial.zipPoint(row.zip);
        if (point) return roundPoint(point, 3);
      }
      const members = levels.flatMap((level) => level.members);
      const area =
        members.find((member) => member.type === 'MUNICIPALITY' && member.partial !== true) ??
        members.find((member) => member.type === 'COUNTY');
      if (area && spatial.jurisdictionPoint) {
        const point = await spatial.jurisdictionPoint(area.id);
        if (point) return roundPoint(point, 3);
      }
      if ((row.method === 'ADDRESS' || row.method === 'DEVICE') && spatial.lookupPoint) {
        const point = await spatial.lookupPoint(row.id);
        if (point) return roundPoint(point, 2);
      }
    } catch {
      // The map point is decoration: a failed read leaves it out rather than failing the card.
    }
    return null;
  }

  /** One entry per district kind, so a kind with no match says why instead of disappearing. */
  private async districts(
    levels: CivicCardLevel[],
    briefs: Map<string, JurisdictionBrief>,
    match: MatchInput,
    zip: string | null,
  ): Promise<CivicCardDistrict[]> {
    const places = levels.flatMap((level) => level.places);
    const statePlace = places.find((place) => place.type === 'STATE');
    const state = postalCode(statePlace ? (briefs.get(statePlace.id)?.state ?? statePlace.state) : null);
    const types = state ? await this.typesInState(state) : null;
    const legislative = sharedLegislativeDistrict(places);
    return DISTRICT_KINDS.map((kind) => {
      const kindPlaces = places.filter((place) => DISTRICT_KIND_TYPES[kind].includes(place.type));
      const matchStatus = kindStatus(kindPlaces) ?? emptyKindStatus(kind, state, types);
      return {
        kind,
        matchStatus,
        places: kindPlaces,
        matchReason: districtMatchReason(kind, matchStatus, kindPlaces, state, match, zip),
        legislativeDistrict: kind === 'STATE_SENATE' || kind === 'STATE_HOUSE' ? legislative : null,
      };
    });
  }

  /** Adds district card details to every place on the card. A failed read leaves them out. */
  private async attachPlaceDetails(levels: CivicCardLevel[], ctx: ServiceContext): Promise<void> {
    const port = this.deps.places;
    if (!port) return;
    const places = levels.flatMap((level) => level.places);
    try {
      const details = await port.details(ctx, places.map((place) => place.id));
      for (const place of places) place.details = details.get(place.id) ?? null;
    } catch {
      // Details add context to a card; the card still answers without them.
    }
  }

  /**
   * Institutions for the card: those whose seats are on it, and those of the matched places (a court
   * or agency with no seat listed). Read once for every level.
   */
  private async cardInstitutions(
    offices: Awaited<ReturnType<CivicReadPort['officesForJurisdictions']>>,
    levels: LevelSnapshot[],
    nationId: string | null,
    ctx: ServiceContext,
  ): Promise<CardInstitutions> {
    const port = this.deps.institutions;
    if (!port) return { records: [], followed: null };
    const institutionIds = [
      ...new Set(offices.flatMap((office) => (office.institution ? [office.institution.id] : []))),
    ];
    const placeIds = [
      ...new Set([
        ...levels.flatMap((level) => level.members.filter((member) => member.partial !== true).map((member) => member.id)),
        ...(nationId ? [nationId] : []),
      ]),
    ];
    try {
      const records = await port.forCard(institutionIds, placeIds);
      const followed =
        ctx.principal.kind === 'resident'
          ? await port.followedBy(ctx.principal.userId, records.map((record) => record.id))
          : null;
      return { records, followed };
    } catch {
      // Institutions add context to a card; a failed read leaves them out rather than failing it.
      return { records: [], followed: null };
    }
  }

  /** Whether the card found a county, and what kinds of places CivicLink holds in its state. */
  private async cardState(levels: LevelSnapshot[], briefs: Map<string, JurisdictionBrief>): Promise<CardState> {
    const members = levels.flatMap((level) => level.members);
    const county = members.find((member) => member.type === 'COUNTY');
    const statePlace = members.find((member) => member.type === 'STATE');
    const state = postalCode(statePlace ? (briefs.get(statePlace.id)?.state ?? null) : county ? (briefs.get(county.id)?.state ?? null) : null);
    return { hasCounty: county !== undefined, types: state ? await this.typesInState(state) : null };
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
    institutions: CardInstitutions,
    state: CardState,
  ): Promise<{ level: CivicCardLevel; label: PlaceLabel | null }> {
    const snapshot = context.levels.find((entry) => entry.level === level);
    // A ZIP code area (ZCTA) is stored at the SPECIAL level, but it is not a government, so the card
    // does not list it as a place. A level left with no place reads as unresolved.
    const members = (snapshot?.members ?? []).filter((member) => member.type !== 'ZCTA');
    const confidence = members.length > 0 ? (snapshot?.confidence ?? 'UNRESOLVED') : 'UNRESOLVED';
    // A city's officials serve only inside its incorporated boundary. An area (ZIP code) lookup that
    // is only partly inside a city lists the city as a place but not its officials, since the
    // resident may live outside it; a street address settles it.
    const partialIds = new Set(members.filter((member) => member.partial === true).map((member) => member.id));
    const levelOffices = offices.filter(
      (office) => officeGovLevel(office) === level && !partialIds.has(office.jurisdiction.id),
    );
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
    const label = levelPlaceLabel(level, members, briefs);
    const unincorporated =
      level === 'MUNICIPAL' &&
      members.length === 0 &&
      state.hasCounty &&
      (state.types === null || state.types.has('MUNICIPALITY'));
    return {
      level: {
        level,
        confidence,
        coverage,
        notice: unincorporated
          ? match.method === 'ZIP'
            ? 'This ZIP code is outside any incorporated city or town.'
            : 'This location is in an unincorporated area, so it has no city or town government.'
          : levelNotice(coverage, confidence, members, level),
        institutions: levelInstitutions(level, cards, members, institutions),
        placeLabel: label?.full ?? null,
        places: members.map((member) => ({
          id: member.id,
          name: memberPlaceName(member),
          type: member.type,
          state: briefs.get(member.id)?.state ?? null,
          matchStatus: snapshot ? placeMatchStatus(member, snapshot, match) : 'DATA_UNAVAILABLE',
          matchReason: placeMatchReason(
            snapshot ? placeMatchStatus(member, snapshot, match) : 'DATA_UNAVAILABLE',
            member,
            match,
            context.zip,
          ),
        })),
        offices: cards,
      },
      label,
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

const ALL_SHOWN: CardSharingFlags = {
  showName: true,
  showPhoto: true,
  showState: true,
  showCounty: true,
  showMunicipality: true,
  showCongressionalDistrict: true,
  showStateLegislativeDistrict: true,
  showCountyCouncilDistrict: true,
  showSchoolDistrict: true,
  showRepresentatives: true,
};

/** Whether a shared card may show a place of this type. ZIP code areas are never on a card. */
export function placeShown(type: JurisdictionType, flags: CardSharingFlags): boolean {
  switch (type) {
    case 'NATION':
      return true;
    case 'STATE':
      return flags.showState;
    case 'COUNTY':
    case 'TRIBAL_NATION':
      return flags.showCounty;
    case 'MUNICIPALITY':
    case 'WARD':
      return flags.showMunicipality;
    case 'CONGRESSIONAL_DISTRICT':
      return flags.showCongressionalDistrict;
    case 'STATE_SENATE_DISTRICT':
    case 'STATE_HOUSE_DISTRICT':
      return flags.showStateLegislativeDistrict;
    case 'COUNTY_COUNCIL_DISTRICT':
      return flags.showCountyCouncilDistrict;
    case 'SCHOOL_DISTRICT':
    case 'SCHOOL_BOARD_DISTRICT':
    case 'COMMUNITY_COLLEGE_DISTRICT':
      return flags.showSchoolDistrict;
    // No choice of their own: shown only when every district kind is.
    case 'SPECIAL_DISTRICT':
      return DISTRICT_FLAGS.every((flag) => flags[flag]);
    case 'ZCTA':
      return false;
  }
}

/** An office names its place (a delegate names the district), so it needs that place's choice too. */
export function officeShown(type: JurisdictionType, flags: CardSharingFlags): boolean {
  return flags.showRepresentatives && placeShown(type, flags);
}

const KIND_SHOWN: Record<DistrictKind, (flags: CardSharingFlags) => boolean> = {
  CONGRESSIONAL: (flags) => flags.showCongressionalDistrict,
  STATE_SENATE: (flags) => flags.showStateLegislativeDistrict,
  STATE_HOUSE: (flags) => flags.showStateLegislativeDistrict,
  COUNTY_COUNCIL: (flags) => flags.showCountyCouncilDistrict,
  MUNICIPALITY: (flags) => flags.showMunicipality,
  SCHOOL: (flags) => flags.showSchoolDistrict,
  SPECIAL: (flags) => DISTRICT_FLAGS.every((flag) => flags[flag]),
};

function sharingSummary(
  shared: boolean,
  ownerName: string | null,
  ownerPhotoUrl: string | null,
  flags: CardSharingFlags,
): CivicCardSharing {
  return {
    shared,
    ownerName,
    ownerPhotoUrl,
    showsPlace: PLACE_FLAGS.some((flag) => flags[flag]),
    showsDistricts: DISTRICT_FLAGS.some((flag) => flags[flag]),
    showsPhoto: flags.showPhoto,
    showsState: flags.showState,
    showsCounty: flags.showCounty,
    showsMunicipality: flags.showMunicipality,
    showsCongressionalDistrict: flags.showCongressionalDistrict,
    showsStateLegislativeDistrict: flags.showStateLegislativeDistrict,
    showsCountyCouncilDistrict: flags.showCountyCouncilDistrict,
    showsSchoolDistrict: flags.showSchoolDistrict,
    showsRepresentatives: flags.showRepresentatives,
  };
}

/**
 * A card seen through a shared link. Only what the owner chose to show is returned: each place,
 * district and office follows its own choice. The street address never leaves (the label is rebuilt
 * from the shown city, county and state). Date of birth, email, phone, payment details and
 * credentials are not on a card at all.
 */
function shareView(
  card: CivicCard,
  owner: CardOwner | null,
  flags: CardSharingFlags,
  labels: Map<GovLevel, PlaceLabel>,
  briefs: Map<string, JurisdictionBrief>,
): CivicCard {
  const ownerName = owner && flags.showName && owner.displayName ? owner.displayName : null;
  const ownerPhotoUrl = owner && flags.showPhoto ? owner.photoUrl : null;
  const levels = card.levels.map((level) => {
    const places = level.places
      .filter((place) => placeShown(place.type, flags))
      .map((place) => ({ ...place, matchReason: withoutZip(place.matchReason) }));
    // A notice ("Your ZIP code overlaps District A and District B") names the places it is about,
    // so it goes when any of them is hidden.
    const notice = places.length === level.places.length ? level.notice : null;
    const label = labels.get(level.level);
    const placeLabel =
      label && placeShown(label.type, flags) ? (flags.showState ? label.full : label.short) : null;
    const offices = level.offices.filter((office) => officeShown(office.jurisdiction.type, flags));
    const shownOffices = new Set(offices.map((office) => office.id));
    // An institution's name says where it serves ("Rockville City Council"), so it follows the
    // choice for that place; its seats follow the choice for officials.
    const institutions = level.institutions
      .filter((institution) => placeShown(institution.jurisdiction.type, flags))
      .map((institution) => ({
        ...institution,
        officeIds: institution.officeIds.filter((id) => shownOffices.has(id)),
      }));
    return {
      ...level,
      notice,
      placeLabel,
      places,
      offices,
      institutions,
    };
  });
  const everyPlace = PLACE_FLAGS.every((flag) => flags[flag]);
  return {
    ...card,
    displayLabel: sharedPlaceLabel(card.levels, briefs, flags),
    levels,
    // Reasons never repeat the ZIP code on a shared card.
    districts: card.districts
      .filter((district) => KIND_SHOWN[district.kind](flags))
      .map((district) => ({
        ...district,
        matchReason: withoutZip(district.matchReason),
        places: district.places.map((place) => ({ ...place, matchReason: withoutZip(place.matchReason) })),
      })),
    sharing: sharingSummary(true, ownerName, ownerPhotoUrl, flags),
    // The map point locates the resident to a ZIP code or city, so it needs every place choice.
    communityPoint: everyPlace ? card.communityPoint : null,
  };
}

/** "Rockville, Montgomery County, Maryland": the shown parts of the address that are not the street. */
function sharedPlaceLabel(
  levels: CivicCardLevel[],
  briefs: Map<string, JurisdictionBrief>,
  flags: CardSharingFlags,
): string {
  const places = levels.flatMap((level) => level.places);
  const city = flags.showMunicipality ? places.find((place) => place.type === 'MUNICIPALITY') : undefined;
  const county = flags.showCounty ? places.find((place) => place.type === 'COUNTY') : undefined;
  const state = flags.showState ? places.find((place) => place.type === 'STATE') : undefined;
  const stateName = state
    ? (POSTAL_NAMES[postalCode(briefs.get(state.id)?.state ?? state.state) ?? ''] ?? state.name)
    : null;
  return [city?.name, county?.name, stateName].filter((part): part is string => Boolean(part)).join(', ');
}

function roundPoint(point: CommunityPoint, decimals: number): CommunityPoint {
  const factor = 10 ** decimals;
  return { lat: Math.round(point.lat * factor) / factor, lng: Math.round(point.lng * factor) / factor };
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
  return member.type === 'COUNTY' ? countyName(member.name) : member.name;
}

/** A level's place label: in full ("Rockville, Maryland") and without the state ("Rockville"). */
interface PlaceLabel {
  full: string;
  short: string;
  type: JurisdictionType;
}

function levelPlaceLabel(
  level: GovLevel,
  members: LevelMember[],
  briefs: Map<string, JurisdictionBrief>,
): PlaceLabel | null {
  if (level === 'FEDERAL' || members.length === 0) return null;
  const member = pickMember(level, members);
  if (!member) return null;
  if (level === 'STATE') return { full: member.name, short: member.name, type: member.type };
  const postal = postalCode(briefs.get(member.id)?.state);
  const stateName = postal ? (POSTAL_NAMES[postal] ?? postal) : null;
  const titled =
    level === 'COUNTY' && !/county/i.test(member.name) ? `${member.name} County` : member.name;
  if (!stateName || titled.toLowerCase().includes(stateName.toLowerCase()))
    return { full: titled, short: titled, type: member.type };
  return { full: `${titled}, ${stateName}`, short: titled, type: member.type };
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

interface CardInstitutions {
  records: InstitutionRecord[];
  /** Institutions the signed-in resident follows; null when nobody is signed in. */
  followed: Set<string> | null;
}

interface CardState {
  hasCounty: boolean;
  types: ReadonlySet<JurisdictionType> | null;
}

/**
 * A level's institutions: each institution with a seat on the level, with those seats as officeIds,
 * then institutions of the level's own places that have no seat listed (a court, an agency).
 */
function levelInstitutions(
  level: GovLevel,
  cards: CardOffice[],
  members: LevelMember[],
  institutions: CardInstitutions,
): GovernmentInstitutionDto[] {
  const seats = new Map<string, string[]>();
  for (const card of cards) {
    if (!card.institutionId) continue;
    const list = seats.get(card.institutionId) ?? [];
    list.push(card.id);
    seats.set(card.institutionId, list);
  }
  const placeIds = new Set(members.filter((member) => member.partial !== true).map((member) => member.id));
  const out: GovernmentInstitutionDto[] = [];
  for (const record of institutions.records) {
    const officeIds = seats.get(record.id);
    const ownPlace = record.level === level && placeIds.has(record.jurisdiction.id);
    if (!officeIds && !ownPlace) continue;
    out.push({
      ...record,
      officeIds: officeIds ?? [],
      isFollowed: institutions.followed ? institutions.followed.has(record.id) : null,
    });
  }
  return out;
}

function levelNotice(
  coverage: Coverage,
  confidence: Confidence,
  members: LevelMember[],
  level?: GovLevel,
): string | null {
  if (confidence === 'MULTIPLE') {
    const groups = new Map<string, string[]>();
    // The nation is one place for every lookup; it never "overlaps" anything.
    for (const member of members.filter((entry) => entry.type !== 'NATION')) {
      const list = groups.get(member.type) ?? [];
      list.push(member.name);
      groups.set(member.type, list);
    }
    const names = [...groups.values()]
      .filter((list) => list.length > 1)
      .flatMap((list) => list.slice().sort((a, b) => a.localeCompare(b, 'en', { numeric: true })));
    if (names.length > 1) return `Your ZIP code overlaps ${formatOverlap(names)}.`;
  }
  const partial = members.filter((member) => member.partial === true).map((member) => member.name);
  if (partial.length > 0) {
    return level === 'MUNICIPAL'
      ? `Only part of this area is in ${formatOverlap(partial)}. Enter your street address to see city officials.`
      : `Part of this area is outside ${formatOverlap(partial)}. Enter your street address to confirm.`;
  }
  if (coverage === 'NONE') return level === 'SPECIAL' ? null : 'We do not have records for this level yet.';
  if (coverage === 'PARTIAL') return 'Some offices at this level are not listed yet.';
  return null;
}

function formatOverlap(names: string[]): string {
  if (names.length <= 1) return names[0] ?? '';
  if (names.length === 2) return `${names[0] ?? ''} and ${names[1] ?? ''}`;
  return `${names.slice(0, -1).join(', ')}, and ${names[names.length - 1] ?? ''}`;
}
