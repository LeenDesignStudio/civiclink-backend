import { z } from 'zod';
import { hasAsciiControls } from '../../lib/text.js';

const noControls = (value: string) => !hasAsciiControls(value);

export const displayNameSchema = z
  .string()
  .trim()
  .min(1)
  .max(60)
  .refine(noControls, 'Remove unsupported characters.');

const emailSchema = z.string().trim().toLowerCase().max(254).pipe(z.email());

function optionalText(max: number) {
  return z.string().trim().min(1).max(max).refine(noControls, 'Remove unsupported characters.').optional();
}

/** Postal codes: 3-10 letters, digits, spaces or hyphens (e.g. 20500, 20500-0003, SW1A 1AA). */
const zipCodeSchema = z
  .string()
  .trim()
  .regex(/^[A-Za-z0-9][A-Za-z0-9 -]{1,8}[A-Za-z0-9]$/, 'Enter a valid ZIP or postal code.')
  .optional();

export const passwordSignupSchema = z
  .object({
    displayName: displayNameSchema,
    email: emailSchema,
    password: z.string().min(1).max(10_000),
    // Mailing address. Every part is optional; when given, it is also saved as the Home location.
    address: optionalText(200),
    city: optionalText(100),
    state: optionalText(100),
    country: optionalText(60),
    zipCode: zipCodeSchema,
  })
  .strict();

export const passwordLoginSchema = z
  .object({
    email: emailSchema,
    password: z.string().min(1).max(10_000),
  })
  .strict();

export const acceptTermsSchema = z
  .object({
    termsVersion: z.string().trim().min(1).max(20),
    privacyVersion: z.string().trim().min(1).max(20),
    displayName: displayNameSchema,
    marketingOptIn: z.boolean(),
  })
  .strict();

export const updateProfileSchema = z
  .object({
    displayName: displayNameSchema.optional(),
    marketingOptIn: z.boolean().optional(),
  })
  .strict();

export const signOutSchema = z
  .object({
    everywhere: z.boolean().optional(),
  })
  .strict();

export const requestDeletionSchema = z
  .object({
    reason: z.enum(['NOT_USEFUL', 'PRIVACY', 'TOO_MANY_NOTIFICATIONS', 'OTHER']).optional(),
    reasonText: z.string().trim().max(500).refine(noControls, 'Remove unsupported characters.').optional(),
    confirm: z.literal('DELETE'),
  })
  .strict();

export type AcceptTermsInput = z.infer<typeof acceptTermsSchema>;
export type UpdateProfileInput = z.infer<typeof updateProfileSchema>;
export type SignOutInput = z.infer<typeof signOutSchema>;
export type RequestDeletionInput = z.infer<typeof requestDeletionSchema>;
