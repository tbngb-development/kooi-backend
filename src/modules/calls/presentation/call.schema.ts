// modules/calls/presentation/call.schema.ts

import { z } from "zod";

export const dynamicFiltersSchema = z
  .string()
  .optional()
  .transform((val) => {
    if (!val) return undefined;
    try {
      const parsed = JSON.parse(val);
      if (
        typeof parsed !== "object" ||
        parsed === null ||
        Array.isArray(parsed)
      ) {
        return undefined;
      }
      return parsed as Record<string, string>;
    } catch {
      return undefined;
    }
  });

const durationConditionSchema = z.enum(["gt", "lt"]);

const optionalDurationSecondsSchema = z.preprocess(
  (val) => {
    if (val === undefined || val === null || val === "") return undefined;
    return Number(val);
  },
  z.number().int().positive().optional(),
);

const listCallsQueryFields = z.object({
  provider: z.enum(["BOLNA", "SARVAM"]).optional(),
  campaignId: z.string().uuid("Invalid campaign ID").optional(),
  batchId: z.string().uuid("Invalid batch ID").optional(),
  agentId: z.string().uuid("Invalid agent ID").optional(),
  leadId: z.string().uuid("Invalid lead ID").optional(),
  status: z.string().optional(),
  type: z.enum(["OUTBOUND", "INBOUND"]).optional(),
  source: z.enum(["CAMPAIGN", "INBOUND", "QUICK_DIAL"]).optional(),
  agentNumber: z.string().optional(),
  search: z.string().optional(),
  dateFrom: z.iso.datetime({ message: "Invalid dateFrom format" }).optional(),
  dateTo: z.string().datetime({ message: "Invalid dateTo format" }).optional(),
  sortBy: z.enum(["startedAt", "duration", "cost", "createdAt"]).optional(),
  sortOrder: z.enum(["asc", "desc"]).optional(),
  page: z
    .preprocess((val) => Number(val), z.number().int().positive())
    .optional(),
  limit: z
    .preprocess((val) => Number(val), z.number().int().positive())
    .optional(),
  durationCondition: durationConditionSchema.optional(),
  durationSeconds: optionalDurationSecondsSchema,
  dynamicFilters: dynamicFiltersSchema,
  isDeleted: z
    .preprocess((val) => val === "true" || val === true, z.boolean())
    .optional()
    .default(false),
  goalId: z
    .preprocess(
      (val) => (val === "" ? undefined : val),
      z.string().uuid("Invalid goal ID").optional(),
    ),
  goalPassed: z
    .preprocess(
      (val) => (val === "" ? undefined : val),
      z.enum(["true", "false"]).optional(),
    ),
  reviewStatus: z
    .preprocess((val) => (val === "" ? undefined : val), z.string().optional()),
  assignedToId: z
    .preprocess((val) => (val === "" ? undefined : val), z.string().optional()),
  reviewOutcome: z
    .preprocess((val) => (val === "" ? undefined : val), z.string().optional()),
  includeUnassignedReReview: z
    .preprocess((val) => val === "true" || val === true, z.boolean())
    .optional(),
});

export const listCallsQuerySchema = listCallsQueryFields.superRefine(
  (data, ctx) => {
    if (data.goalId && data.goalPassed === "false") {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Cannot filter by specific goalId when goalPassed is false",
        path: ["goalPassed"],
      });
    }
    if (data.durationCondition && data.durationSeconds === undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "durationSeconds is required with durationCondition",
        path: ["durationSeconds"],
      });
    }
    if (data.durationSeconds !== undefined && !data.durationCondition) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "durationCondition is required with durationSeconds",
        path: ["durationCondition"],
      });
    }
  },
);

/** Same filters as the listing, without pagination, plus the browser's IANA
 *  timezone used to render the Date & Time column. */
export const exportCallsQuerySchema = listCallsQueryFields
  .omit({ page: true, limit: true })
  .extend({ timezone: z.string().optional() })
  .superRefine((data, ctx) => {
    if (data.goalId && data.goalPassed === "false") {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Cannot filter by specific goalId when goalPassed is false",
        path: ["goalPassed"],
      });
    }
    if (data.durationCondition && data.durationSeconds === undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "durationSeconds is required with durationCondition",
        path: ["durationSeconds"],
      });
    }
    if (data.durationSeconds !== undefined && !data.durationCondition) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "durationCondition is required with durationSeconds",
        path: ["durationCondition"],
      });
    }
  });

export const getCallStatsQuerySchema = z.object({
  provider: z.enum(["BOLNA", "SARVAM"]).optional(),
  campaignId: z.string().uuid("Invalid campaign ID").optional(),
  batchId: z.string().uuid("Invalid batch ID").optional(),
  leadId: z.string().uuid("Invalid lead ID").optional(),
});

export const adminListCallsQuerySchema = listCallsQuerySchema.extend({
  tenantId: z.string().uuid("Invalid tenant ID"),
});

export const adminGetCallStatsQuerySchema = getCallStatsQuerySchema.extend({
  tenantId: z.string().uuid("Invalid tenant ID"),
});

export const availableFiltersQuerySchema = z.object({
  campaignId: z.string().uuid("Campaign ID is required"),
});

export const quickDialSchema = z.object({
  assistantId: z.string().uuid("Invalid assistant ID"),
  phone: z.string().min(10, "Phone number must be at least 10 digits"),
  name: z.string().trim().optional(),
  fromPhoneNumber: z.string().trim().optional(),
});

export const stopCallParamSchema = z.object({
  id: z.string().min(1, "Call ID is required"),
});

export const syncBolnaExecutionSchema = z
  .object({
    callId: z.string().uuid("Invalid call ID").optional(),
    bolnaExecutionId: z.string().min(1, "Bolna Execution ID cannot be empty").optional(),
    tenantId: z.string().uuid("Invalid tenant ID").optional(),
  })
  .refine((data) => Boolean(data.callId || data.bolnaExecutionId), {
    message: "Either callId or bolnaExecutionId must be provided",
    path: ["bolnaExecutionId"],
  });

export const reviewStatusEnum = z.enum([
  "PENDING",
  "ASSIGNED",
  "REVIEWED",
  "RE_REVIEW",
]);

export const reviewOutcomeEnum = z.enum([
  "GOOD_CALL",
  "QUALIFIED_LEAD",
  "FOLLOW_UP_REQUIRED",
  "INVALID_LEAD",
  "AGENT_ISSUE",
  "COMPLIANCE_ISSUE",
]);

const expectedReviewStateSchema = z.object({
  status: reviewStatusEnum,
  assignedToId: z.string().uuid("Invalid expectedAssignedToId").nullable(),
});

const uniqueCallIdsSchema = z
  .array(z.string().uuid("Invalid call ID"))
  .min(1, "At least one call ID is required")
  .max(100, "At most 100 calls can be updated per request")
  .refine((ids) => new Set(ids).size === ids.length, {
    message: "Duplicate call IDs are not allowed",
  });

export const assignCallReviewSchema = z.object({
  assignedToId: z.string().uuid("Invalid assignee ID").nullable(),
  expectedStatus: reviewStatusEnum,
  expectedAssignedToId: z.string().uuid("Invalid expectedAssignedToId").nullable(),
});

export const submitCallReviewSchema = z.object({
  outcomes: z
    .array(reviewOutcomeEnum)
    .min(1, "At least one review outcome is required"),
  notes: z
    .string()
    .max(2000, "Review notes cannot exceed 2000 characters")
    .nullable()
    .optional(),
  expectedStatus: reviewStatusEnum,
  expectedAssignedToId: z.string().uuid("Invalid expectedAssignedToId").nullable(),
});

export const requestReReviewSchema = z.object({
  notes: z
    .string()
    .max(2000, "Notes cannot exceed 2000 characters")
    .nullable()
    .optional(),
  expectedStatus: reviewStatusEnum,
  expectedAssignedToId: z.string().uuid("Invalid expectedAssignedToId").nullable(),
});

export const bulkAssignCallReviewsSchema = z
  .object({
    callIds: uniqueCallIdsSchema,
    assignedToId: z.string().uuid("Invalid assignee ID").nullable(),
    expectedStates: z.record(z.string().uuid("Invalid call ID"), expectedReviewStateSchema),
  })
  .superRefine((data, ctx) => {
    for (const callId of data.callIds) {
      if (!Object.prototype.hasOwnProperty.call(data.expectedStates, callId)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `Missing expectedStates entry for callId ${callId}`,
          path: ["expectedStates", callId],
        });
      }
    }
  });

export const bulkReviewCallsSchema = z
  .object({
    callIds: uniqueCallIdsSchema,
    outcomes: z
      .array(reviewOutcomeEnum)
      .min(1, "At least one review outcome is required"),
    notes: z
      .string()
      .max(2000, "Review notes cannot exceed 2000 characters")
      .nullable()
      .optional(),
    expectedStates: z.record(z.string().uuid("Invalid call ID"), expectedReviewStateSchema),
  })
  .superRefine((data, ctx) => {
    for (const callId of data.callIds) {
      if (!Object.prototype.hasOwnProperty.call(data.expectedStates, callId)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `Missing expectedStates entry for callId ${callId}`,
          path: ["expectedStates", callId],
        });
      }
    }
  });

export const bulkAddToReviewSchema = z.object({
  callIds: uniqueCallIdsSchema,
});

export const campaignReviewCountsQuerySchema = z.object({
  batchId: z
    .preprocess(
      (val) => (val === "" ? undefined : val),
      z.string().uuid("Invalid batch ID").optional(),
    ),
});

export type AdminListCallsQuery = z.infer<typeof adminListCallsQuerySchema>;
export type AdminGetCallStatsQuery = z.infer<
  typeof adminGetCallStatsQuerySchema
>;
export type ListCallsQuery = z.infer<typeof listCallsQuerySchema>;
export type ExportCallsQuery = z.infer<typeof exportCallsQuerySchema>;
export type GetCallStatsQuery = z.infer<typeof getCallStatsQuerySchema>;
export type AvailableFiltersQuery = z.infer<typeof availableFiltersQuerySchema>;
export type SyncBolnaExecutionInput = z.infer<typeof syncBolnaExecutionSchema>;
export type QuickDialInput = z.infer<typeof quickDialSchema>;
export type StopCallParam = z.infer<typeof stopCallParamSchema>;
export type AssignCallReviewBody = z.infer<typeof assignCallReviewSchema>;
export type SubmitCallReviewBody = z.infer<typeof submitCallReviewSchema>;
export type RequestReReviewBody = z.infer<typeof requestReReviewSchema>;
export type BulkAssignCallReviewsBody = z.infer<typeof bulkAssignCallReviewsSchema>;
export type BulkReviewCallsBody = z.infer<typeof bulkReviewCallsSchema>;
export type BulkAddToReviewBody = z.infer<typeof bulkAddToReviewSchema>;
export type CampaignReviewCountsQuery = z.infer<
  typeof campaignReviewCountsQuerySchema
>;
