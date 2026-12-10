import { z } from "zod";

export const scheduleBatchSchema = z.object({
  scheduledAt: z
    .string()
    .min(1, "scheduledAt is required (ISO 8601 with timezone)"),
});

export const updateBatchNameBodySchema = z.object({
  name: z
    .string()
    .trim()
    .min(1, "Batch name is required")
    .max(100, "Batch name cannot exceed 100 characters"),
});

export const listBatchesQuerySchema = z.object({
  isDeleted: z
    .preprocess((val) => val === "true" || val === true, z.boolean())
    .optional()
    .default(false),
});

export type ListBatchesQuery = z.infer<typeof listBatchesQuerySchema>;

export const createBatchBodySchema = z.object({
  name: z.string().trim().min(1).max(100).optional(),
  termsAccepted: z
    .string()
    .transform((val) => val === "true")
    .pipe(
      z.literal(true, {
        message: "You must accept the Terms & Conditions to upload leads.",
      }),
    ),
  termsVersion: z.string().min(1).max(20),
  scheduledAt: z.string().optional(),
  runImmediately: z.string().optional(),
  retryConfig: z.string().optional(),
});

export const retryConfigSchema = z.object({
  enabled: z.boolean(),
  max_retries: z.number().int().min(0).max(5),
  retry_on_statuses: z
    .array(z.enum(["no-answer", "busy", "failed"]))
    .optional(),
  retry_on_voicemail: z.boolean().optional(),
  retry_intervals_minutes: z.array(z.number().int().positive()).optional(),
});

const sarvamBaseRetryConditionSchema = z.object({
  enabled: z.boolean(),
});

const sarvamShortDurationRetryConditionSchema = z.object({
  enabled: z.boolean(),
  threshold_seconds: z.number().int().positive().optional(),
});

const sarvamErrorRetryConditionSchema = z.object({
  enabled: z.boolean(),
  max_retries: z.number().int().min(1).max(20).optional(),
  retry_interval_minutes: z.number().int().min(5).optional(),
});

export const sarvamRetryConfigSchema = z.object({
  enabled: z.boolean(),
  max_retries: z.number().int().min(0).max(20),
  retry_interval_minutes: z
    .union([z.number().int().positive(), z.array(z.number().int().positive())])
    .nullable()
    .optional(),
  retry_on: z
    .object({
      busy: sarvamBaseRetryConditionSchema.nullable().optional(),
      failed: sarvamBaseRetryConditionSchema.nullable().optional(),
      no_answer: sarvamBaseRetryConditionSchema.nullable().optional(),
      short_duration: sarvamShortDurationRetryConditionSchema
        .nullable()
        .optional(),
      provider_error: sarvamErrorRetryConditionSchema.nullable().optional(),
      internal_error: sarvamErrorRetryConditionSchema.nullable().optional(),
    })
    .nullable()
    .optional(),
});

// ── Manual Batch Entry ─────────────────────────────────────────────────────

export const manualLeadSchema = z.object({
  contact_number: z
    .string()
    .min(1, "contact_number is required")
    .max(20, "contact_number is too long"),
  customer_name: z.string().min(1).max(100).optional(),
});

export const createManualBatchBodySchema = z.object({
  name: z.string().trim().min(1).max(100).optional(),
  termsAccepted: z.literal(true, {
    message: "You must accept the Terms & Conditions to submit leads.",
  }),
  termsVersion: z.string().min(1).max(20),
  scheduledAt: z.string().optional(),
  runImmediately: z.boolean().optional(),
  retryConfig: z.union([retryConfigSchema, sarvamRetryConfigSchema]).optional(),
  leads: z
    .array(manualLeadSchema)
    .min(1, "At least one lead is required")
    .max(1000, "Maximum 1000 leads per manual submission"),
});

export type CreateManualBatchBody = z.infer<typeof createManualBatchBodySchema>;

export type CreateBatchBody = z.infer<typeof createBatchBodySchema>;

export type RetryConfigBody = z.infer<typeof retryConfigSchema>;

export type UpdateBatchNameBody = z.infer<typeof updateBatchNameBodySchema>;
