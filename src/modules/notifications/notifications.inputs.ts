import { z } from 'zod';

export const notificationFilterSchema = z.enum(['ALL', 'UNREAD', 'ALERTS', 'UPDATES']);

const uuid = z.uuid();

export const NOTIFICATION_TOPICS = [
  'GOVERNMENT',
  'TRANSPORTATION',
  'EDUCATION',
  'SAFETY',
  'DATA_QUALITY',
  'COMMUNITY',
] as const;
export const NOTIFICATION_PRIORITIES = ['INFO', 'ADVISORY', 'ACTION'] as const;

/** An official source link: https only. */
export const sourceUrlSchema = z
  .url()
  .max(2048)
  .refine((value) => value.startsWith('https://'), 'Use an https link.');

export const notificationsQuerySchema = z
  .object({
    filter: notificationFilterSchema.optional(),
    first: z.number().int().min(1).max(50).optional(),
    after: z.string().min(1).max(500).optional(),
  })
  .strict();

export const markReadSchema = z
  .object({
    ids: z.array(uuid).min(1).max(100).optional(),
    all: z.literal(true).optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    const hasIds = value.ids !== undefined;
    const hasAll = value.all === true;
    if (hasIds === hasAll) {
      ctx.addIssue({
        code: 'custom',
        message: 'Provide either ids or all.',
        path: ['ids'],
      });
    }
  });

export const deleteNotificationSchema = z
  .object({
    id: uuid,
  })
  .strict();

export const updatePreferenceSchema = z
  .object({
    category: z.enum(['ALERTS', 'UPDATES']),
    channel: z.enum(['IN_APP', 'EMAIL', 'PUSH']),
    enabled: z.boolean(),
  })
  .strict();

export const pushTokenSchema = z
  .object({
    token: z.string().trim().min(1).max(2048),
    userAgent: z.string().trim().min(1).max(400).optional(),
  })
  .strict();

export const removePushSchema = z
  .object({
    token: z.string().trim().min(1).max(2048),
  })
  .strict();

export const fanoutSchema = z
  .object({
    type: z.enum(['ALERT', 'RECORD_UPDATE', 'SYSTEM']),
    title: z.string().trim().min(1).max(120),
    body: z.string().trim().min(1).max(1000),
    link: z.string().trim().min(1).max(2048).optional(),
    sourceRef: z.string().trim().min(1).max(80),
    topic: z.enum(NOTIFICATION_TOPICS).optional(),
    priority: z.enum(NOTIFICATION_PRIORITIES).optional(),
    sourceUrl: sourceUrlSchema.optional(),
    jurisdictionId: uuid.optional(),
    officeId: uuid.optional(),
    officialId: uuid.optional(),
    userIds: z.array(uuid).max(5000).optional(),
    channels: z.array(z.enum(['IN_APP', 'EMAIL', 'PUSH'])).min(1).max(3),
  })
  .strict();

/**
 * What the civic and corrections modules queue when an admin ticks "notify followers". The
 * notifications service looks the record up and writes the notice (see recordUpdate).
 */
export const recordUpdateSchema = z
  .object({
    type: z.literal('RECORD_UPDATE').optional(),
    entityType: z.enum(['JURISDICTION', 'OFFICE', 'OFFICIAL', 'SERVICE']),
    entityId: uuid,
    officeId: uuid.optional(),
    officialId: uuid.optional(),
    /** Overrides the default body, e.g. "Ada Lovelace is now Mayor". */
    message: z.string().trim().min(1).max(1000).optional(),
    origin: z.enum(['EDIT', 'CORRECTION']).default('EDIT'),
    /** Stable per change, so a retried job does not notify twice. */
    ref: z.string().regex(/^[a-z0-9]{1,32}$/),
  })
  .strict();

export type RecordUpdateInput = z.infer<typeof recordUpdateSchema>;

export const deliveryJobSchema = z
  .object({
    deliveryId: uuid,
  })
  .strict();

export const finalizeAlertSchema = z
  .object({
    alertId: uuid,
    recipientCount: z.number().int().nonnegative(),
  })
  .strict();

export type FanoutInput = z.infer<typeof fanoutSchema>;
