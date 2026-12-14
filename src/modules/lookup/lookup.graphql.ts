import { builder, rememberScope } from '../../graphql/builder.js';
import { withoutNulls } from '../follows/relay.graphql.js';
import { ConfidenceEnum } from '../locations/locations.graphql.js';
import type { ServicePreview } from '../civic/civic.dto.js';
import {
  CoverageEnum,
  GovLevelEnum,
  JurisdictionTypeEnum,
  OfficeRef,
} from '../civic/civic.graphql.js';
import {
  LOOKUP_METHODS,
  type CivicCard,
  type CivicCardLevel,
  type CivicCardPlace,
  type ResolveLocationResult,
} from './lookup.dto.js';
import { LookupService } from './lookup.service.js';
import { DISTRICT_KINDS, MATCH_STATUSES } from './district-match.js';
import type { CivicCardDistrict, CivicCardSharing } from './lookup.dto.js';

export const MatchStatusEnum = builder.enumType('MatchStatus', {
  description:
    'How sure CivicLink is that the resident is in a place. CONFIRMED: a precise address or device point inside it, not near its edge. ESTIMATED: from a ZIP code, a mailing city, an imprecise point or a point near the edge; a ZIP code or city alone is never CONFIRMED. NEEDS_CONFIRMATION: more than one place of the kind matched; ask for the street address. DATA_UNAVAILABLE: CivicLink holds no records of this kind for the state. NOT_APPLICABLE: the kind does not exist here (Nebraska has no state house; an unincorporated area has no municipality).',
  values: MATCH_STATUSES,
});

export const DistrictKindEnum = builder.enumType('DistrictKind', {
  description:
    'District questions on the Civic Card. MUNICIPALITY includes wards; SCHOOL includes school, school board and community college districts.',
  values: DISTRICT_KINDS,
});

const publicScope = { public: true };

const LookupMethodEnum = builder.enumType('LookupMethod', { values: LOOKUP_METHODS });
const ResolveStatusEnum = builder.enumType('ResolveLocationStatus', {
  values: ['RESOLVED', 'NEEDS_CONFIRMATION'] as const,
});

const ResolveLocationInput = builder.inputType('ResolveLocationInput', {
  fields: (t) => ({
    query: t.string({ required: false }),
    lat: t.float({ required: false }),
    lng: t.float({ required: false }),
    method: t.field({ type: LookupMethodEnum, required: false }),
  }),
});

const LocationCandidateRef = builder
  .objectRef<ResolveLocationResult['candidates'][number]>('LocationCandidate')
  .implement({
    fields: (t) => ({
      displayLabel: t.exposeString('displayLabel'),
      candidateToken: t.exposeString('candidateToken'),
    }),
  });

const ResolveLocationRef = builder
  .objectRef<ResolveLocationResult>('ResolveLocationResult')
  .implement({
    fields: (t) => ({
      status: t.field({ type: ResolveStatusEnum, resolve: (result) => result.status }),
      token: t.exposeString('token', { nullable: true }),
      confidence: t.field({
        type: ConfidenceEnum,
        nullable: true,
        resolve: (result) => result.confidence,
      }),
      candidates: t.field({ type: [LocationCandidateRef], resolve: (result) => result.candidates }),
    }),
  });

const ReverseGeocodeRef = builder
  .objectRef<{ displayLabel: string; candidateToken: string }>('ReverseGeocodeResult')
  .implement({
    fields: (t) => ({
      displayLabel: t.exposeString('displayLabel'),
      candidateToken: t.exposeString('candidateToken'),
    }),
  });

const CivicCardPlaceRef = builder.objectRef<CivicCardPlace>('CivicCardPlace').implement({
  fields: (t) => ({
    id: t.exposeID('id'),
    name: t.exposeString('name'),
    type: t.field({ type: JurisdictionTypeEnum, resolve: (place) => place.type }),
    state: t.exposeString('state', { nullable: true }),
    matchStatus: t.field({
      type: MatchStatusEnum,
      description: 'How sure CivicLink is that the resident is in this place.',
      resolve: (place) => place.matchStatus,
    }),
  }),
});

const CivicCardDistrictRef = builder.objectRef<CivicCardDistrict>('CivicCardDistrict').implement({
  description: 'One district question on the card. Every kind is listed, matched or not.',
  fields: (t) => ({
    kind: t.field({ type: DistrictKindEnum, resolve: (district) => district.kind }),
    matchStatus: t.field({
      type: MatchStatusEnum,
      description:
        'Status of this district for the resident. With no place matched it is DATA_UNAVAILABLE or NOT_APPLICABLE, never missing.',
      resolve: (district) => district.matchStatus,
    }),
    places: t.field({
      type: [CivicCardPlaceRef],
      description: 'Matched places of this kind. More than one means NEEDS_CONFIRMATION.',
      resolve: (district) => district.places,
    }),
  }),
});

const CivicCardSharingRef = builder.objectRef<CivicCardSharing>('CivicCardSharing').implement({
  description: 'How the card is shown: to its owner, or through a shared link with the owner\'s privacy choices applied.',
  fields: (t) => ({
    shared: t.exposeBoolean('shared', {
      description: 'True when the viewer is not the signed-in resident who owns the card (or the card has no owner).',
    }),
    ownerName: t.exposeString('ownerName', {
      nullable: true,
      description: "The owner's display name, only when shared and the owner chose to show it.",
    }),
    showsPlace: t.exposeBoolean('showsPlace', {
      description: 'False when the owner hid city, county and state: displayLabel is empty and place labels are null.',
    }),
    showsDistricts: t.exposeBoolean('showsDistricts', {
      description: 'False when the owner hid districts: districts is empty and district offices are left out.',
    }),
  }),
});

const CivicCardLevelRef = builder.objectRef<CivicCardLevel>('CivicCardLevel').implement({
  fields: (t) => ({
    level: t.field({ type: GovLevelEnum, resolve: (level) => level.level }),
    confidence: t.field({ type: ConfidenceEnum, resolve: (level) => level.confidence }),
    coverage: t.field({ type: CoverageEnum, resolve: (level) => level.coverage }),
    notice: t.exposeString('notice', { nullable: true }),
    placeLabel: t.exposeString('placeLabel', { nullable: true }),
    places: t.field({ type: [CivicCardPlaceRef], resolve: (level) => level.places }),
    offices: t.field({ type: [OfficeRef], resolve: (level) => level.offices }),
  }),
});

const PreviewCategoryRef = builder
  .objectRef<ServicePreview['category']>('ServicePreviewCategory')
  .implement({
    fields: (t) => ({
      id: t.exposeID('id'),
      name: t.exposeString('name'),
    }),
  });

const ServicePreviewRef = builder.objectRef<ServicePreview>('ServicePreview').implement({
  fields: (t) => ({
    id: t.exposeID('id'),
    title: t.exposeString('title'),
    description: t.exposeString('description'),
    url: t.field({ type: 'URL', nullable: true, resolve: (service) => service.url }),
    phoneContact: t.exposeString('phoneContact', { nullable: true }),
    category: t.expose('category', { type: PreviewCategoryRef }),
  }),
});

const CivicCardRef = builder.objectRef<CivicCard>('CivicCard').implement({
  fields: (t) => ({
    token: t.exposeString('token'),
    displayLabel: t.exposeString('displayLabel', {
      description:
        "The searched place. Only the signed-in owner sees a street address; through a shared link (and for cards with no owner) it is the city, county and state, or empty when the owner hides the place.",
    }),
    method: t.field({ type: LookupMethodEnum, resolve: (card) => card.method }),
    confidence: t.field({ type: ConfidenceEnum, resolve: (card) => card.confidence }),
    levels: t.field({ type: [CivicCardLevelRef], resolve: (card) => card.levels }),
    servicesPreview: t.field({
      type: [ServicePreviewRef],
      resolve: (card) => card.servicesPreview,
    }),
    districts: t.field({
      type: [CivicCardDistrictRef],
      description:
        'One entry per DistrictKind (CONGRESSIONAL, STATE_SENATE, STATE_HOUSE, COUNTY_COUNCIL, MUNICIPALITY, SCHOOL, SPECIAL), each with its own matchStatus. Empty only on a shared card whose owner hides districts.',
      resolve: (card) => card.districts,
    }),
    sharing: t.field({ type: CivicCardSharingRef, resolve: (card) => card.sharing }),
  }),
});

function lookup(ctx: { services: unknown }): LookupService {
  return (ctx.services as { lookup: LookupService }).lookup;
}

builder.queryField('resolveLocation', (t) =>
  t.field({
    type: ResolveLocationRef,
    authScopes: publicScope,
    args: {
      input: t.arg({ type: ResolveLocationInput, required: true }),
    },
    resolve: (_root, args, ctx) => lookup(ctx).resolveLocation(ctx, withoutNulls(args.input)),
  }),
);
rememberScope('Query', 'resolveLocation', publicScope);

builder.queryField('confirmLocationCandidate', (t) =>
  t.field({
    type: ResolveLocationRef,
    authScopes: publicScope,
    args: {
      candidateToken: t.arg.string({ required: true }),
    },
    resolve: (_root, args, ctx) =>
      lookup(ctx).confirmLocationCandidate(ctx, { candidateToken: args.candidateToken }),
  }),
);
rememberScope('Query', 'confirmLocationCandidate', publicScope);

const AddressSuggestionRef = builder
  .objectRef<{ placeId: string; text: string }>('AddressSuggestion')
  .implement({
    fields: (t) => ({
      placeId: t.exposeString('placeId'),
      text: t.exposeString('text'),
    }),
  });

builder.queryField('addressSuggestions', (t) =>
  t.field({
    type: [AddressSuggestionRef],
    description:
      'Up to five US places or addresses matching what the user has typed (3 characters or more).',
    authScopes: publicScope,
    args: {
      query: t.arg.string({ required: true }),
    },
    resolve: (_root, args, ctx) => lookup(ctx).addressSuggestions(ctx, args.query),
  }),
);
rememberScope('Query', 'addressSuggestions', publicScope);

builder.queryField('reverseGeocode', (t) =>
  t.field({
    type: ReverseGeocodeRef,
    authScopes: publicScope,
    args: {
      lat: t.arg.float({ required: true }),
      lng: t.arg.float({ required: true }),
    },
    resolve: (_root, args, ctx) =>
      lookup(ctx).reverseGeocode(ctx, { lat: args.lat, lng: args.lng }),
  }),
);
rememberScope('Query', 'reverseGeocode', publicScope);

builder.queryField('civicCard', (t) =>
  t.field({
    type: CivicCardRef,
    authScopes: publicScope,
    args: {
      token: t.arg.string({ required: true }),
    },
    resolve: (_root, args, ctx) => lookup(ctx).civicCard(ctx, { token: args.token }),
  }),
);
rememberScope('Query', 'civicCard', publicScope);

const residentCardScope = { permission: 'admin.resident:read' as const };

builder.queryField('adminResidentCivicCard', (t) =>
  t.field({
    type: CivicCardRef,
    authScopes: residentCardScope,
    args: { lookupId: t.arg.id({ required: true }) },
    resolve: (_root, args, ctx) => lookup(ctx).residentCivicCard(ctx, args.lookupId),
  }),
);
rememberScope('Query', 'adminResidentCivicCard', residentCardScope);
