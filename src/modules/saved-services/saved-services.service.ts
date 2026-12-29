import type { ServiceContext } from '../../graphql/context.js';
import { NotFoundError, SavedServiceLimitError } from '../../lib/errors.js';
import type { ServiceDto } from '../civic/civic.dto.js';
import { parseInput } from '../locations/locations.service.js';
import { savedServiceSchema } from './saved-services.inputs.js';
import type { SavedServicesStore, TxRunner } from './saved-services.ports.js';

/** How many services one resident can save. Not plan-dependent. */
export const MAX_SAVED_SERVICES = 100;

export interface SavedServicesDeps {
  repo: SavedServicesStore;
  withTx: TxRunner;
}

export class SavedServicesService {
  constructor(private readonly deps: SavedServicesDeps) {}

  /** Idempotent: saving a service twice returns it once. Only an ACTIVE service can be saved. */
  async saveService(ctx: ServiceContext, input: unknown): Promise<{ service: ServiceDto }> {
    ctx.authz.require('self.follows:manage');
    const userId = ctx.authz.requireResident({ active: true });
    const { serviceId } = parseInput(savedServiceSchema, input);
    const service = await this.deps.repo.findActiveService(serviceId);
    if (!service) throw new NotFoundError();
    if (await this.deps.repo.isSaved(userId, serviceId)) return { service };
    await this.deps.withTx(
      async (tx) => {
        if (await this.deps.repo.isSaved(userId, serviceId, tx)) return;
        const count = await this.deps.repo.countOwned(userId, tx);
        if (count >= MAX_SAVED_SERVICES) throw new SavedServiceLimitError(MAX_SAVED_SERVICES);
        await this.deps.repo.insert(userId, serviceId, tx);
      },
      { isolation: 'Serializable' },
    );
    return { service };
  }

  /** Idempotent: removing a service that is not saved succeeds. */
  async unsaveService(ctx: ServiceContext, input: unknown): Promise<{ serviceId: string }> {
    ctx.authz.require('self.follows:manage');
    const userId = ctx.authz.requireResident({ active: true });
    const { serviceId } = parseInput(savedServiceSchema, input);
    await this.deps.repo.delete(userId, serviceId);
    return { serviceId };
  }

  /** Newest save first. Services retired since they were saved are left out. */
  async mySavedServices(ctx: ServiceContext): Promise<ServiceDto[]> {
    ctx.authz.require('self.follows:manage');
    const userId = ctx.authz.requireResident({ active: true });
    return this.deps.repo.listOwned(userId, MAX_SAVED_SERVICES);
  }
}
