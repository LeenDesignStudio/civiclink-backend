import { builder, rememberScope } from '../../graphql/builder.js';
import type { DataExportLink } from './data-export.dto.js';
import type { DataExportService } from './data-export.service.js';

const exportScope = { resident: true, permission: 'self.profile:read' as const };

const DataExportPayload = builder
  .objectRef<DataExportLink>('RequestMyDataExportPayload')
  .implement({
    fields: (t) => ({
      downloadUrl: t.exposeString('downloadUrl', {
        description:
          'A path on this API (/me/data-export?token=...). Open it with the resident cookies, for example as a plain link. Works for 10 minutes and only for the same resident.',
      }),
      fileName: t.exposeString('fileName', { description: 'civiclink-data-YYYY-MM-DD.json' }),
      expiresAt: t.field({ type: 'DateTime', resolve: (row) => row.expiresAt }),
    }),
  });

function service(ctx: { services: unknown }): DataExportService {
  return (ctx.services as { dataExport: DataExportService }).dataExport;
}

builder.mutationField('requestMyDataExport', (t) =>
  t.field({
    type: DataExportPayload,
    authScopes: exportScope,
    description:
      'A download link for everything CivicLink keeps about the resident, as JSON: profile, privacy and sharing choices, saved places, follows, saved services, notifications, preferences, corrections, subscriptions and deletion requests.',
    resolve: (_root, _args, ctx) => service(ctx).requestMyDataExport(ctx),
  }),
);
rememberScope('Mutation', 'requestMyDataExport', exportScope);
