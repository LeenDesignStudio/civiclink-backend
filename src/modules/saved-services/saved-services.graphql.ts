import { builder, rememberScope } from '../../graphql/builder.js';
import type { ServiceDto } from '../civic/civic.dto.js';
import { ServiceRef } from '../civic/civic.graphql.js';
import type { SavedServicesService } from './saved-services.service.js';

const residentScope = { residentActive: true };

const SavedServiceInput = builder.inputType('SavedServiceInput', {
  fields: (t) => ({
    serviceId: t.field({ type: 'UUID', required: true }),
  }),
});

const SaveServicePayload = builder
  .objectRef<{ service: ServiceDto }>('SaveServicePayload')
  .implement({
    fields: (t) => ({
      service: t.field({ type: ServiceRef, resolve: (payload) => payload.service }),
    }),
  });

const UnsaveServicePayload = builder
  .objectRef<{ serviceId: string }>('UnsaveServicePayload')
  .implement({
    fields: (t) => ({
      serviceId: t.exposeID('serviceId'),
    }),
  });

/** saveService(serviceId: ...) and saveService(input: { serviceId }) both work, like followInstitution. */
function serviceArgs(args: {
  serviceId?: string | null | undefined;
  input?: { serviceId: string } | null | undefined;
}): unknown {
  if (args.input && args.serviceId && args.input.serviceId !== args.serviceId) {
    return { serviceId: args.serviceId, conflicting: true };
  }
  return { serviceId: args.serviceId ?? args.input?.serviceId };
}

function service(ctx: { services: unknown }): SavedServicesService {
  return (ctx.services as { savedServices: SavedServicesService }).savedServices;
}

builder.queryField('mySavedServices', (t) =>
  t.field({
    type: [ServiceRef],
    authScopes: residentScope,
    description:
      'Services the resident saved, newest first (at most 100). Retired services are left out.',
    resolve: (_root, _args, ctx) => service(ctx).mySavedServices(ctx),
  }),
);
rememberScope('Query', 'mySavedServices', residentScope);

builder.mutationField('saveService', (t) =>
  t.field({
    type: SaveServicePayload,
    authScopes: residentScope,
    description: 'Save a service to the account. Idempotent; at most 100 saved services.',
    args: {
      serviceId: t.arg({ type: 'UUID', required: false, description: 'Give this or input.' }),
      input: t.arg({ type: SavedServiceInput, required: false }),
    },
    resolve: (_root, args, ctx) => service(ctx).saveService(ctx, serviceArgs(args)),
  }),
);
rememberScope('Mutation', 'saveService', residentScope);

builder.mutationField('unsaveService', (t) =>
  t.field({
    type: UnsaveServicePayload,
    authScopes: residentScope,
    description: 'Remove a saved service. Idempotent.',
    args: {
      serviceId: t.arg({ type: 'UUID', required: false, description: 'Give this or input.' }),
      input: t.arg({ type: SavedServiceInput, required: false }),
    },
    resolve: (_root, args, ctx) => service(ctx).unsaveService(ctx, serviceArgs(args)),
  }),
);
rememberScope('Mutation', 'unsaveService', residentScope);
