import { builder, rememberScope } from '../../graphql/builder.js';
import type { GraphQLContext } from '../../graphql/context.js';
import { DistrictBoundaryRef, SourceRefType } from '../civic/civic.graphql.js';
import { CivicCardDistrictRef, CivicCardPlaceRef, CivicCardRef, LookupMethodEnum, MatchStatusEnum } from '../lookup/lookup.graphql.js';
import type { LocationMatch } from '../lookup/lookup.dto.js';
import type {
  BoundaryVersionDto,
  ElectionAuthorityDto,
  NextElectionDto,
  PlaceDetails,
  PlaceStatsDto,
} from './districts.dto.js';
import type { DistrictsService } from './districts.service.js';

const publicScope = { public: true };

function districts(ctx: { services: unknown }): DistrictsService {
  return (ctx.services as { districts: DistrictsService }).districts;
}

/**
 * Collects the place ids asked for in one tick and reads their details in one query, so a list of
 * boundaries or places costs one round trip, not one per place.
 */
interface Batch {
  ids: Set<string>;
  result: Promise<Map<string, PlaceDetails>>;
}
const batches = new WeakMap<object, Batch>();

function placeDetails(ctx: GraphQLContext, id: string): Promise<PlaceDetails | null> {
  let batch = batches.get(ctx);
  if (!batch) {
    const ids = new Set<string>();
    const result = new Promise<Map<string, PlaceDetails>>((resolve, reject) => {
      // Runs after every resolver in this tick has added its id.
      setImmediate(() => {
        batches.delete(ctx);
        districts(ctx).details(ctx, [...ids]).then(resolve, reject);
      });
    });
    batch = { ids, result };
    batches.set(ctx, batch);
  }
  batch.ids.add(id);
  return batch.result.then((map) => map.get(id) ?? null);
}

function detailsOf(ctx: GraphQLContext, holder: { details?: PlaceDetails | null | undefined }, id: string): Promise<PlaceDetails | null> {
  if (holder.details !== undefined) return Promise.resolve(holder.details);
  return placeDetails(ctx, id);
}

const LegislativeDistrictRef = builder.objectRef<{ number: string; name: string }>('LegislativeDistrict').implement({
  description: 'A legislative district that elects both state senators and delegates (Maryland\'s "Legislative District 17").',
  fields: (t) => ({
    number: t.exposeString('number', { description: 'Without subdistrict letter: "17", "1".' }),
    name: t.exposeString('name', { description: '"Legislative District 17".' }),
  }),
});

const BoundaryVersionRef = builder.objectRef<BoundaryVersionDto>('BoundaryVersion').implement({
  description: 'An adopted boundary that takes effect later (redistricting).',
  fields: (t) => ({
    version: t.exposeString('version'),
    planName: t.exposeString('planName', { nullable: true }),
    effectiveStart: t.field({ type: 'DateTime', resolve: (row) => row.effectiveStart }),
    electionsFrom: t.field({
      type: 'DateTime',
      nullable: true,
      description: 'First election held on the new boundary. Officials elected on the old one serve out their terms.',
      resolve: (row) => row.electionsFrom,
    }),
    adoptedOn: t.field({ type: 'DateTime', nullable: true, resolve: (row) => row.adoptedOn }),
    sourceUrl: t.field({ type: 'URL', nullable: true, resolve: (row) => row.sourceUrl }),
  }),
});

const ElectionAuthorityRef = builder.objectRef<ElectionAuthorityDto>('ElectionAuthority').implement({
  description: 'The office that runs elections for this place. Contact details are from its official page.',
  fields: (t) => ({
    name: t.exposeString('name'),
    url: t.field({ type: 'URL', nullable: true, resolve: (row) => row.url }),
    phone: t.exposeString('phone', { nullable: true }),
    sourceUrl: t.field({ type: 'URL', resolve: (row) => row.sourceUrl }),
  }),
});

const NextElectionRef = builder.objectRef<NextElectionDto>('NextElection').implement({
  description: 'The next scheduled election for an office of this place. Says nothing about who may vote in it.',
  fields: (t) => ({
    date: t.field({ type: 'DateTime', resolve: (row) => row.date }),
    type: t.exposeString('type', { description: 'GENERAL, PRIMARY or SPECIAL.' }),
    sourceUrl: t.field({ type: 'URL', nullable: true, resolve: (row) => row.sourceUrl }),
  }),
});

const PlaceStatsRef = builder.objectRef<PlaceStatsDto>('PlaceStats').implement({
  description: 'Census figures for the place. A figure is null when CivicLink has not loaded it from Census.',
  fields: (t) => ({
    population: t.exposeInt('population', { nullable: true }),
    areaSqMi: t.exposeFloat('areaSqMi', { nullable: true, description: 'Land area in square miles.' }),
    sourceName: t.exposeString('sourceName', { nullable: true, description: 'Source of population, else of area.' }),
    sourceUrl: t.field({ type: 'URL', nullable: true, resolve: (row) => row.sourceUrl }),
    year: t.exposeInt('year', { nullable: true }),
    areaSourceName: t.exposeString('areaSourceName', { nullable: true }),
    areaSourceUrl: t.field({ type: 'URL', nullable: true, resolve: (row) => row.areaSourceUrl }),
    areaYear: t.exposeInt('areaYear', { nullable: true }),
  }),
});

const PlaceSourceRef = builder.objectRef<{ name: string; url: string }>('PlaceSource').implement({
  description: 'Where a boundary comes from: the exact Census file or GIS layer.',
  fields: (t) => ({
    name: t.exposeString('name'),
    url: t.field({ type: 'URL', resolve: (row) => row.url }),
  }),
});

type Types = typeof builder extends PothosSchemaTypes.SchemaBuilder<infer T> ? T : never;
type Holder = { details?: PlaceDetails | null | undefined };

/** The same district card fields on CivicCardPlace and DistrictBoundary. */
function detailFields<T extends Holder>(t: PothosSchemaTypes.ObjectFieldBuilder<Types, T>, idOf: (parent: T) => string) {
  const get = (parent: T, ctx: GraphQLContext): Promise<PlaceDetails | null> => detailsOf(ctx, parent, idOf(parent));
  const pick =
    <K extends keyof PlaceDetails>(key: K) =>
    async (parent: T, _args: object, ctx: GraphQLContext): Promise<PlaceDetails[K] | null> =>
      (await get(parent, ctx))?.[key] ?? null;
  return {
    geoid: t.string({
      nullable: true,
      description: 'Census GEOID ("2408" for Maryland\'s 8th district) or CivicLink\'s code for local layers ("24031-CC3").',
      resolve: pick('geoid'),
    }),
    displayCode: t.string({
      nullable: true,
      description: 'Short code: "MD-08", "MD LD-17", "Council District 3".',
      resolve: pick('displayCode'),
    }),
    officialName: t.string({
      nullable: true,
      description: '"Maryland\'s 8th Congressional District", "Maryland Legislative District 17", "Rockville, Maryland".',
      resolve: pick('officialName'),
    }),
    levelLabel: t.string({
      nullable: true,
      description: 'Federal, State, County, Municipal, School or Special District.',
      resolve: pick('levelLabel'),
    }),
    kindLabel: t.string({
      nullable: true,
      description: '"Federal Legislative District", "State Legislative District", "Incorporated Municipality", "Public Authority Service Area".',
      resolve: pick('kindLabel'),
    }),
    boundaryAvailable: t.boolean({
      description: 'True when CivicLink holds a boundary for the place (districtBoundary returns it).',
      resolve: async (parent, _args, ctx) => (await get(parent, ctx))?.boundaryAvailable ?? false,
    }),
    boundaryVersion: t.string({
      nullable: true,
      description: 'Edition of the boundary in effect today: "TIGER2025", "MDP-2021-11-18" (Maryland Department of Planning, last annexation), "2022" (redistricting plan).',
      resolve: pick('boundaryVersion'),
    }),
    effectiveStart: t.field({
      type: 'DateTime',
      nullable: true,
      description: 'First day the boundary in effect today applied (midnight UTC), when known. Null when the source does not say.',
      resolve: pick('effectiveStart'),
    }),
    effectiveEnd: t.field({
      type: 'DateTime',
      nullable: true,
      description: 'Last day of the current boundary when a new one has been adopted (see futureVersion); otherwise null.',
      resolve: pick('effectiveEnd'),
    }),
    futureVersion: t.field({
      type: BoundaryVersionRef,
      nullable: true,
      description: 'An adopted boundary that takes effect later. Null when none is adopted.',
      resolve: pick('futureVersion'),
    }),
    lastVerifiedAt: t.field({
      type: 'DateTime',
      nullable: true,
      description: 'When CivicLink last loaded or checked this place against its source.',
      resolve: pick('lastVerifiedAt'),
    }),
    boundarySource: t.field({
      type: PlaceSourceRef,
      nullable: true,
      description: 'The exact Census file or GIS layer the boundary comes from. Null with no boundary.',
      resolve: pick('source'),
    }),
    officialUrl: t.field({
      type: 'URL',
      nullable: true,
      description: 'The place\'s own official website, when CivicLink holds one.',
      resolve: pick('officialUrl'),
    }),
    legislativeDistrict: t.field({
      type: LegislativeDistrictRef,
      nullable: true,
      description: 'For a state senate or house district where both chambers share one number (MD, AZ, ID, NJ, WA, ND, SD).',
      resolve: pick('legislativeDistrict'),
    }),
    electionAuthority: t.field({
      type: ElectionAuthorityRef,
      nullable: true,
      description: 'The office that runs elections for this place, from its official page. Null when none is loaded.',
      resolve: pick('electionAuthority'),
    }),
    nextElection: t.field({
      type: NextElectionRef,
      nullable: true,
      description: 'The next scheduled election for an elected office of this place, from an official source.',
      resolve: pick('nextElection'),
    }),
    pollingPlaceLookupUrl: t.field({
      type: 'URL',
      nullable: true,
      description: 'The election authority\'s official polling place search.',
      resolve: pick('pollingPlaceLookupUrl'),
    }),
    stats: t.field({
      type: PlaceStatsRef,
      nullable: true,
      description: 'Census population and land area. Null when not loaded from Census.',
      resolve: pick('stats'),
    }),
    isFollowed: t.boolean({
      nullable: true,
      description: 'Whether the signed-in resident follows this district (followDistrict). Null when signed out.',
      resolve: pick('isFollowed'),
    }),
  };
}

builder.objectFields(CivicCardPlaceRef, (t) => detailFields(t, (place) => place.id));
builder.objectFields(DistrictBoundaryRef, (t) => detailFields(t, (boundary) => boundary.placeId));

builder.objectField(CivicCardPlaceRef, 'matchReason', (t) =>
  t.string({
    nullable: true,
    description: 'Why the place has its matchStatus, in one short sentence ("Based on ZIP code 20850; enter a street address to confirm.").',
    resolve: (place) => place.matchReason ?? null,
  }),
);

builder.objectField(CivicCardPlaceRef, 'source', (t) =>
  t.field({
    type: SourceRefType,
    nullable: true,
    description: 'Where the boundary comes from (same as boundarySource), as { name, url }.',
    resolve: async (place, _args, ctx) => (await detailsOf(ctx, place, place.id))?.source ?? null,
  }),
);

builder.objectFields(CivicCardDistrictRef, (t) => ({
  matchReason: t.string({
    nullable: true,
    description: 'Why this district kind has its matchStatus, in one short sentence.',
    resolve: (district) => district.matchReason ?? null,
  }),
  legislativeDistrict: t.field({
    type: LegislativeDistrictRef,
    nullable: true,
    description: 'On STATE_SENATE and STATE_HOUSE: the shared district when both chambers matched one number.',
    resolve: (district) => district.legislativeDistrict ?? null,
  }),
}));

const LocationMatchRef = builder.objectRef<LocationMatch>('LocationMatch').implement({
  description: 'How precisely the card\'s location was found.',
  fields: (t) => ({
    status: t.field({ type: MatchStatusEnum, resolve: (row) => row.status }),
    method: t.field({ type: LookupMethodEnum, resolve: (row) => row.method }),
    accuracyMeters: t.exposeInt('accuracyMeters', {
      nullable: true,
      description: 'Typical distance between the found point and the true address for the geocoder\'s precision. Null for ZIP and city lookups.',
    }),
  }),
});

builder.objectField(CivicCardRef, 'locationMatch', (t) =>
  t.field({
    type: LocationMatchRef,
    nullable: true,
    resolve: (card) => card.locationMatch ?? null,
  }),
);

builder.queryField('districtsAtPoint', (t) =>
  t.field({
    type: [CivicCardPlaceRef],
    authScopes: publicScope,
    description:
      'Every boundary that contains a map point (lat, lng in WGS 84), for picking a district on the map. Read only: it never changes the saved location or card, and the point is not stored. ZIP areas and the nation are left out. Rate limited.',
    args: {
      lat: t.arg.float({ required: true }),
      lng: t.arg.float({ required: true }),
    },
    resolve: (_root, args, ctx) => districts(ctx).atPoint(ctx, { lat: args.lat, lng: args.lng }),
  }),
);
rememberScope('Query', 'districtsAtPoint', publicScope);
