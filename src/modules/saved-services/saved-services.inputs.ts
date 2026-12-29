import { z } from 'zod';

export const savedServiceSchema = z
  .object({
    serviceId: z.uuid(),
  })
  .strict();

export type SavedServiceInput = z.infer<typeof savedServiceSchema>;
