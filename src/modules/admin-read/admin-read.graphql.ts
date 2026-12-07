import { builder, rememberScope } from '../../graphql/builder.js';
import { PageInfoRef } from '../audit/audit.graphql.js';
import { CoverageEnum, FreshnessEnum } from '../civic/civic.graphql.js';
import { GovLevelEnum } from '../follows/relay.graphql.js';
import { ACTIVITY_KINDS } from './activity.js';
import type { AnalyticsView } from './admin-read.analytics.js';
import type { CivicCardDetail, CivicCardOffice, CivicCardRow, CivicCardTiles } from './admin-read.cards.js';
import type { CivicCardResident } from './admin-read.residents.js';
import type { AdminReadService, AttentionItem, DashboardView, PilotCoverageRow, RecentEdit, SearchView } from './admin-read.service.js';
import type { ActivityRow, DashboardLevelCounts, SearchGroup } from './admin-read.store.js';

const readScope = { permission: 'admin.dashboard:read' as const };
const civicScope = { permission: 'admin.civic:read' as const };
const residentScope = { permission: 'admin.resident:read' as const };

const CardStatus = builder.enumType('AdminCivicCardStatus', {
  values: ['OPEN', 'EXPIRED'] as const,
});

const AttentionKind = builder.enumType('AdminAttentionKind', {
  values: ['CORRECTION', 'RECORD', 'SOURCE', 'ALERT'] as const,
});
const BoundaryStatus = builder.enumType('AdminBoundaryStatus', {
  values: ['OK', 'MISSING'] as const,
});
const ActivityKind = builder.enumType('AdminActivityKind', {
  values: ACTIVITY_KINDS,
});

function readService(ctx: { services: { adminRead: AdminReadService } }): AdminReadService {
  return ctx.services.adminRead;
}

const AttentionRef = builder.objectRef<AttentionItem>('AdminAttentionItem').implement({
  fields: (t) => ({
    kind: t.field({ type: AttentionKind, resolve: (row) => row.kind }),
    id: t.exposeID('id'),
    entityType: t.exposeString('entityType'),
    label: t.exposeString('label'),
    reason: t.exposeString('reason'),
    ageDays: t.exposeInt('ageDays'),
  }),
});

const RecentRef = builder.objectRef<RecentEdit>('AdminRecentEdit').implement({
  fields: (t) => ({
    id: t.exposeID('id'),
    entityType: t.exposeString('entityType'),
    entityId: t.exposeID('entityId'),
    label: t.exposeString('label'),
    typeLabel: t.exposeString('typeLabel'),
    actionLabel: t.exposeString('actionLabel'),
    actorName: t.exposeString('actorName', { nullable: true }),
    createdAt: t.field({ type: 'DateTime', resolve: (row) => row.createdAt }),
  }),
});

const PilotRowRef = builder.objectRef<PilotCoverageRow>('AdminPilotRow').implement({
  fields: (t) => ({
    id: t.exposeID('id'),
    name: t.exposeString('name'),
    displayId: t.exposeString('displayId'),
    boundary: t.field({ type: BoundaryStatus, resolve: (row) => row.boundary }),
    officeCount: t.exposeInt('officeCount'),
    freshness: t.field({ type: FreshnessEnum, resolve: (row) => row.freshness }),
  }),
});

const PilotRef = builder.objectRef<DashboardView['pilotCoverage']>('AdminPilotCoverage').implement({
  fields: (t) => ({
    summary: t.exposeString('summary'),
    covered: t.exposeInt('covered'),
    total: t.exposeInt('total'),
    rows: t.field({ type: [PilotRowRef], resolve: (row) => row.rows }),
  }),
});

const DashboardRef = builder.objectRef<DashboardView>('AdminDashboard').implement({
  fields: (t) => ({
    pendingCorrections: t.exposeInt('pendingCorrections'),
    oldestPendingDays: t.exposeInt('oldestPendingDays', { nullable: true }),
    outdatedRecords: t.exposeInt('outdatedRecords'),
    sourceIssues: t.exposeInt('sourceIssues'),
    alertsNeedingAttention: t.exposeInt('alertsNeedingAttention'),
    officials: t.exposeInt('officials'),
    offices: t.exposeInt('offices'),
    jurisdictions: t.exposeInt('jurisdictions'),
    services: t.exposeInt('services'),
    needsAttention: t.field({ type: [AttentionRef], resolve: (row) => row.needsAttention }),
    recentlyEdited: t.field({ type: [RecentRef], resolve: (row) => row.recentlyEdited }),
    pilotCoverage: t.field({ type: PilotRef, resolve: (row) => row.pilotCoverage }),
  }),
});

const GrowthRef = builder.objectRef<AnalyticsView['growth'][number]>('AdminGrowthPoint').implement({
  fields: (t) => ({
    label: t.exposeString('label'),
    users: t.exposeInt('users'),
    returningUsers: t.exposeInt('returningUsers'),
    sessions: t.exposeInt('sessions'),
    returningSessions: t.exposeInt('returningSessions'),
    engagement: t.exposeInt('engagement'),
    returningEngagement: t.exposeInt('returningEngagement'),
  }),
});

const ActivitySnapshotRef = builder.objectRef<AnalyticsView['activity']>('AdminActivitySnapshot').implement({
  fields: (t) => ({
    sessions: t.exposeInt('sessions'),
    activeUsers: t.exposeInt('activeUsers'),
    cardViews: t.exposeInt('cardViews'),
    actions: t.exposeInt('actions'),
    changePercent: t.float({ nullable: true, resolve: (row) => row.changePercent }),
  }),
});

const AdoptionRef = builder.objectRef<AnalyticsView['adoption'][number]>('AdminAdoptionPoint').implement({
  fields: (t) => ({
    label: t.exposeString('label'),
    created: t.exposeInt('created'),
    activated: t.exposeInt('activated'),
  }),
});

const PipelineRef = builder.objectRef<AnalyticsView['corrections']>('AdminCorrectionPipeline').implement({
  fields: (t) => ({
    open: t.exposeInt('open'),
    progress: t.exposeInt('progress'),
    risk: t.exposeInt('risk'),
    over: t.exposeInt('over'),
    avgDays: t.float({ nullable: true, resolve: (row) => row.avgDays }),
    deltaDays: t.float({ nullable: true, resolve: (row) => row.deltaDays }),
  }),
});

const MapMetricsRef = builder.objectRef<AnalyticsView['map']>('AdminMapMetrics').implement({
  fields: (t) => ({
    coverage: t.exposeInt('coverage'),
    health: t.exposeInt('health'),
    usage: t.exposeInt('usage'),
    scale: t.exposeInt('scale'),
    adoption: t.exposeInt('adoption'),
  }),
});

const AnalyticsRef = builder.objectRef<AnalyticsView>('AdminDashboardAnalytics').implement({
  fields: (t) => ({
    growth: t.field({ type: [GrowthRef], resolve: (row) => row.growth }),
    activity: t.field({ type: ActivitySnapshotRef, resolve: (row) => row.activity }),
    adoption: t.field({ type: [AdoptionRef], resolve: (row) => row.adoption }),
    corrections: t.field({ type: PipelineRef, resolve: (row) => row.corrections }),
    map: t.field({ type: MapMetricsRef, resolve: (row) => row.map }),
  }),
});

const CardOfficeRef = builder.objectRef<CivicCardOffice>('AdminCivicCardOffice').implement({
  fields: (t) => ({
    id: t.exposeID('id'),
    name: t.exposeString('name'),
    holder: t.exposeString('holder', { nullable: true }),
    level: t.field({ type: GovLevelEnum, resolve: (row) => row.level }),
    jurisdiction: t.exposeString('jurisdiction', { nullable: true }),
    officialId: t.exposeID('officialId', { nullable: true }),
    party: t.exposeString('party', { nullable: true }),
    photoUrl: t.exposeString('photoUrl', { nullable: true }),
    website: t.exposeString('website', { nullable: true }),
    phone: t.exposeString('phone', { nullable: true }),
    email: t.exposeString('email', { nullable: true }),
    address: t.exposeString('address', { nullable: true }),
  }),
});

const CardRef = builder.objectRef<CivicCardRow>('AdminCivicCard').implement({
  fields: (t) => ({
    id: t.exposeID('id'),
    place: t.exposeString('place'),
    state: t.exposeString('state', { nullable: true }),
    level: t.field({ type: GovLevelEnum, nullable: true, resolve: (row) => row.level }),
    officeCount: t.exposeInt('officeCount'),
    vacantOffices: t.exposeInt('vacantOffices'),
    services: t.exposeInt('services'),
    openedAt: t.field({ type: 'DateTime', resolve: (row) => row.createdAt }),
    freshness: t.field({ type: FreshnessEnum, resolve: (row) => row.freshness }),
    coverage: t.field({ type: CoverageEnum, resolve: (row) => row.coverage }),
    status: t.field({ type: CardStatus, resolve: (row) => row.status }),
  }),
});

const CardDetailRef = builder.objectRef<CivicCardDetail>('AdminCivicCardDetail').implement({
  fields: (t) => ({
    id: t.exposeID('id'),
    place: t.exposeString('place'),
    state: t.exposeString('state', { nullable: true }),
    level: t.field({ type: GovLevelEnum, nullable: true, resolve: (row) => row.level }),
    officeCount: t.exposeInt('officeCount'),
    vacantOffices: t.exposeInt('vacantOffices'),
    services: t.exposeInt('services'),
    openedAt: t.field({ type: 'DateTime', resolve: (row) => row.createdAt }),
    freshness: t.field({ type: FreshnessEnum, resolve: (row) => row.freshness }),
    coverage: t.field({ type: CoverageEnum, resolve: (row) => row.coverage }),
    status: t.field({ type: CardStatus, resolve: (row) => row.status }),
    offices: t.field({ type: [CardOfficeRef], resolve: (row) => row.offices }),
  }),
});

const CardEdgeRef = builder.objectRef<{ cursor: string; node: CivicCardRow }>('AdminCivicCardEdge').implement({
  fields: (t) => ({
    cursor: t.exposeString('cursor'),
    node: t.field({ type: CardRef, resolve: (edge) => edge.node }),
  }),
});

const CardConnectionRef = builder
  .objectRef<{ edges: { cursor: string; node: CivicCardRow }[]; pageInfo: { hasNextPage: boolean; endCursor: string | null }; totalCount: number }>('AdminCivicCardConnection')
  .implement({
    fields: (t) => ({
      edges: t.field({ type: [CardEdgeRef], resolve: (page) => page.edges }),
      pageInfo: t.field({ type: PageInfoRef, resolve: (page) => page.pageInfo }),
      totalCount: t.exposeInt('totalCount'),
    }),
  });

const ResidentStatus = builder.enumType('ResidentAccountStatus', {
  values: ['ACTIVE', 'PENDING_DELETION'] as const,
});

const CardResidentRef = builder.objectRef<CivicCardResident>('AdminCivicCardResident').implement({
  fields: (t) => ({
    id: t.exposeID('id'),
    lookupId: t.exposeID('lookupId'),
    displayName: t.exposeString('displayName'),
    email: t.exposeString('email'),
    status: t.field({ type: ResidentStatus, resolve: (row) => row.status }),
    registeredAt: t.field({ type: 'DateTime', resolve: (row) => row.registeredAt }),
    level: t.field({ type: GovLevelEnum, nullable: true, resolve: (row) => row.level }),
  }),
});

const CardTilesRef = builder.objectRef<CivicCardTiles>('AdminCivicCardTiles').implement({
  fields: (t) => ({
    total: t.exposeInt('total'),
    covered: t.exposeInt('covered'),
    partial: t.exposeInt('partial'),
    outdated: t.exposeInt('outdated'),
  }),
});

const CardFilter = builder.inputType('AdminCivicCardFilter', {
  fields: (t) => ({
    q: t.string({ required: false }),
    level: t.field({ type: GovLevelEnum, required: false }),
    status: t.field({ type: CardStatus, required: false }),
    coverage: t.field({ type: CoverageEnum, required: false }),
  }),
});

const SearchHitRef = builder.objectRef<SearchGroup['items'][number]>('AdminSearchHit').implement({
  fields: (t) => ({
    id: t.exposeID('id'),
    label: t.exposeString('label'),
    displayId: t.exposeString('displayId', { nullable: true }),
  }),
});

const SearchGroupRef = builder.objectRef<SearchGroup>('AdminSearchGroup').implement({
  fields: (t) => ({
    total: t.exposeInt('total'),
    items: t.field({ type: [SearchHitRef], resolve: (row) => row.items }),
  }),
});

const SearchRef = builder.objectRef<SearchView>('AdminSearch').implement({
  fields: (t) => ({
    offices: t.field({ type: SearchGroupRef, resolve: (row) => row.offices }),
    officials: t.field({ type: SearchGroupRef, resolve: (row) => row.officials }),
    jurisdictions: t.field({ type: SearchGroupRef, resolve: (row) => row.jurisdictions }),
    services: t.field({ type: SearchGroupRef, resolve: (row) => row.services }),
    sources: t.field({ type: SearchGroupRef, resolve: (row) => row.sources }),
    corrections: t.field({ type: SearchGroupRef, resolve: (row) => row.corrections }),
  }),
});

const ActivityRef = builder.objectRef<ActivityRow>('AdminActivity').implement({
  fields: (t) => ({
    id: t.exposeID('id'),
    kind: t.field({ type: ActivityKind, resolve: (row) => row.kind }),
    title: t.exposeString('title'),
    preview: t.exposeString('preview'),
    entityType: t.exposeString('entityType'),
    entityId: t.exposeID('entityId'),
    unread: t.exposeBoolean('unread'),
    createdAt: t.field({ type: 'DateTime', resolve: (row) => row.createdAt }),
  }),
});

const ActivityEdgeRef = builder.objectRef<{ cursor: string; node: ActivityRow }>('AdminActivityEdge').implement({
  fields: (t) => ({
    cursor: t.exposeString('cursor'),
    node: t.field({ type: ActivityRef, resolve: (edge) => edge.node }),
  }),
});

const ActivityConnectionRef = builder
  .objectRef<{ edges: { cursor: string; node: ActivityRow }[]; pageInfo: { hasNextPage: boolean; endCursor: string | null }; totalCount: number }>('AdminActivityConnection')
  .implement({
    fields: (t) => ({
      edges: t.field({ type: [ActivityEdgeRef], resolve: (page) => page.edges }),
      pageInfo: t.field({ type: PageInfoRef, resolve: (page) => page.pageInfo }),
      totalCount: t.exposeInt('totalCount'),
    }),
  });

const MarkInput = builder.inputType('MarkAdminActivityReadInput', {
  fields: (t) => ({
    ids: t.field({ type: ['UUID'], required: false }),
    all: t.boolean({ required: false }),
  }),
});

const MarkPayload = builder.objectRef<{ updated: number }>('MarkAdminActivityReadPayload').implement({
  fields: (t) => ({
    updated: t.exposeInt('updated'),
  }),
});

builder.queryField('adminDashboard', (t) =>
  t.field({
    type: DashboardRef,
    authScopes: readScope,
    resolve: (_root, _args, ctx) => readService(ctx).dashboard(ctx),
  }),
);
rememberScope('Query', 'adminDashboard', readScope);

builder.queryField('adminDashboardAnalytics', (t) =>
  t.field({
    type: AnalyticsRef,
    authScopes: readScope,
    args: { days: t.arg.int({ required: false }) },
    resolve: (_root, args, ctx) =>
      readService(ctx).analytics(ctx, args.days != null ? { days: args.days } : {}),
  }),
);
rememberScope('Query', 'adminDashboardAnalytics', readScope);

const LevelCountRef = builder.objectRef<DashboardLevelCounts['jurisdictions'][number]>('AdminLevelCount').implement({
  fields: (t) => ({
    level: t.field({ type: GovLevelEnum, resolve: (row) => row.level }),
    count: t.exposeInt('count'),
  }),
});

const LevelCountsRef = builder.objectRef<DashboardLevelCounts>('AdminDashboardLevelCounts').implement({
  fields: (t) => ({
    jurisdictions: t.field({ type: [LevelCountRef], resolve: (row) => row.jurisdictions }),
    offices: t.field({ type: [LevelCountRef], resolve: (row) => row.offices }),
    officials: t.field({ type: [LevelCountRef], resolve: (row) => row.officials }),
  }),
});

builder.queryField('adminDashboardLevelCounts', (t) =>
  t.field({
    type: LevelCountsRef,
    authScopes: readScope,
    resolve: (_root, _args, ctx) => readService(ctx).levelCounts(ctx),
  }),
);
rememberScope('Query', 'adminDashboardLevelCounts', readScope);

builder.queryField('adminCivicCards', (t) =>
  t.field({
    type: CardConnectionRef,
    authScopes: civicScope,
    args: {
      first: t.arg.int({ required: false }),
      after: t.arg.string({ required: false }),
      filter: t.arg({ type: CardFilter, required: false }),
    },
    resolve: (_root, args, ctx) =>
      readService(ctx).civicCards(ctx, {
        first: args.first,
        after: args.after,
        ...(args.filter
          ? {
              filter: {
                ...(args.filter.q != null ? { q: args.filter.q } : {}),
                ...(args.filter.level != null ? { level: args.filter.level } : {}),
                ...(args.filter.status != null ? { status: args.filter.status } : {}),
                ...(args.filter.coverage != null ? { coverage: args.filter.coverage } : {}),
              },
            }
          : {}),
      }),
  }),
);
rememberScope('Query', 'adminCivicCards', civicScope);

builder.queryField('adminCivicCard', (t) =>
  t.field({
    type: CardDetailRef,
    authScopes: civicScope,
    args: { id: t.arg.id({ required: true }) },
    resolve: (_root, args, ctx) => readService(ctx).civicCard(ctx, args.id),
  }),
);
rememberScope('Query', 'adminCivicCard', civicScope);

builder.queryField('adminCivicCardTiles', (t) =>
  t.field({
    type: CardTilesRef,
    authScopes: civicScope,
    resolve: (_root, _args, ctx) => readService(ctx).civicCardTiles(ctx),
  }),
);
rememberScope('Query', 'adminCivicCardTiles', civicScope);

builder.queryField('adminCivicCardResidents', (t) =>
  t.field({
    type: [CardResidentRef],
    authScopes: residentScope,
    args: { id: t.arg.id({ required: true }) },
    resolve: (_root, args, ctx) => readService(ctx).civicCardResidents(ctx, args.id),
  }),
);
rememberScope('Query', 'adminCivicCardResidents', residentScope);

builder.queryField('adminSearch', (t) =>
  t.field({
    type: SearchRef,
    authScopes: readScope,
    args: { q: t.arg.string({ required: true }) },
    resolve: (_root, args, ctx) => readService(ctx).search(ctx, { q: args.q }),
  }),
);
rememberScope('Query', 'adminSearch', readScope);

builder.queryField('adminActivity', (t) =>
  t.field({
    type: ActivityConnectionRef,
    authScopes: readScope,
    args: {
      first: t.arg.int({ required: false }),
      after: t.arg.string({ required: false }),
    },
    resolve: (_root, args, ctx) => readService(ctx).activity(ctx, { first: args.first, after: args.after }),
  }),
);
rememberScope('Query', 'adminActivity', readScope);

builder.queryField('adminUnreadActivityCount', (t) =>
  t.int({
    authScopes: readScope,
    resolve: (_root, _args, ctx) => readService(ctx).unreadCount(ctx),
  }),
);
rememberScope('Query', 'adminUnreadActivityCount', readScope);

builder.mutationField('markAdminActivityRead', (t) =>
  t.field({
    type: MarkPayload,
    authScopes: readScope,
    args: { input: t.arg({ type: MarkInput, required: true }) },
    resolve: (_root, args, ctx) =>
      readService(ctx).markRead(ctx, {
        ...(args.input.ids != null ? { ids: args.input.ids } : {}),
        ...(args.input.all != null ? { all: args.input.all } : {}),
      }),
  }),
);
rememberScope('Mutation', 'markAdminActivityRead', readScope);
