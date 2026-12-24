import { z } from 'zod';
import type { ServiceContext } from '../../graphql/context.js';
import type { Clock } from '../../lib/clock.js';
import { systemClock } from '../../lib/clock.js';
import { parseInput } from '../locations/locations.service.js';
import type { CivicCardPlace } from '../lookup/lookup.dto.js';
import type { JurisdictionType } from '../civic/civic.dto.js';
import type { PlaceDetails } from './districts.dto.js';
import { countyName } from './district-labels.js';

export interface DistrictStore {
  details(ids: string[], today: Date, userId: string | null): Promise<Map<string, PlaceDetails>>;
  placesAtPoint(lng: number, lat: number): Promise<Array<{ id: string; name: string; type: JurisdictionType; state: string | null }>>;
}

const pointSchema = z
  .object({
    lat: z.number().min(-90).max(90),
    lng: z.number().min(-180).max(180),
  })
  .strict();

export class DistrictsService {
  private readonly clock: Clock;

  constructor(private readonly deps: { store: DistrictStore; clock?: Clock }) {
    this.clock = deps.clock ?? systemClock;
  }

  /** District card details for places, keyed by id. The viewer's follows only when signed in. */
  async details(ctx: ServiceContext, ids: string[]): Promise<Map<string, PlaceDetails>> {
    const userId = ctx.principal.kind === 'resident' ? ctx.principal.userId : null;
    return this.deps.store.details([...new Set(ids)], this.clock.now(), userId);
  }

  /**
   * Every boundary that contains a clicked map point. Read only: it saves nothing and leaves the
   * resident's saved location and card as they are. The point itself is not stored or logged.
   */
  async atPoint(ctx: ServiceContext, input: unknown): Promise<CivicCardPlace[]> {
    ctx.authz.require('public.civic:read');
    const point = parseInput(pointSchema, input);
    // Six decimals is about 10 cm, finer than any boundary.
    const lat = Math.round(point.lat * 1e6) / 1e6;
    const lng = Math.round(point.lng * 1e6) / 1e6;
    const places = await this.deps.store.placesAtPoint(lng, lat);
    const details = await this.details(ctx, places.map((place) => place.id));
    return places.map((place) => ({
      id: place.id,
      // The card's naming: Census county names are bare ("Montgomery").
      name: place.type === 'COUNTY' ? countyName(place.name) : place.name,
      type: place.type,
      state: place.state,
      matchStatus: 'CONFIRMED' as const,
      matchReason: 'This point is inside the boundary.',
      details: details.get(place.id) ?? null,
    }));
  }
}
