import { z } from "zod";

export const listContactsQuerySchema = z.object({
  campaignId: z.string().uuid("Invalid campaign ID").optional(),
  source: z.string().optional(),
  status: z.string().optional(),
  search: z.string().optional(),
  dateFrom: z
    .string()
    .datetime({ message: "Invalid dateFrom ISO format" })
    .optional(),
  dateTo: z
    .string()
    .datetime({ message: "Invalid dateTo ISO format" })
    .optional(),
  sortBy: z.enum(["updatedAt", "createdAt", "name", "leadsCount"]).optional(),
  sortOrder: z.enum(["asc", "desc"]).optional(),
  page: z
    .preprocess(
      (val) => (val === undefined || val === "" ? undefined : Number(val)),
      z.number().int().positive(),
    )
    .optional(),
  limit: z
    .preprocess(
      (val) => (val === undefined || val === "" ? undefined : Number(val)),
      z.number().int().positive().max(100),
    )
    .optional(),
});

export const getContactTimelineQuerySchema = z.object({
  includeArchived: z
    .preprocess((val) => val === "true" || val === true, z.boolean())
    .optional()
    .default(false),
  source: z.string().optional(),
  sortOrder: z.enum(["asc", "desc"]).optional(),
  page: z
    .preprocess(
      (val) => (val === undefined || val === "" ? undefined : Number(val)),
      z.number().int().positive(),
    )
    .optional(),
  limit: z
    .preprocess(
      (val) => (val === undefined || val === "" ? undefined : Number(val)),
      z.number().int().positive().max(50),
    )
    .optional(),
});

export const getContactsStatsQuerySchema = z.object({
  campaignId: z.string().uuid("Invalid campaign ID").optional(),
});

export const createContactSchema = z.object({
  phone: z.string().trim().min(7, "Phone number is required"),
  name: z.string().trim().max(120).optional().nullable(),
  doNotCall: z.boolean().optional().default(false),
});

export const adminCreateContactSchema = createContactSchema.extend({
  tenantId: z.string().uuid("Invalid tenant ID"),
});

export const toggleContactDncSchema = z.object({
  doNotCall: z.boolean(),
  reason: z.string().trim().max(250).optional(),
});

export const updateContactNameSchema = z.object({
  name: z.string().trim().max(120).nullable(),
});

export const adminListContactsQuerySchema = listContactsQuerySchema.extend({
  tenantId: z.string().uuid("Invalid tenant ID"),
});

export const adminGetContactsStatsQuerySchema = getContactsStatsQuerySchema.extend({
  tenantId: z.string().uuid("Invalid tenant ID"),
});

export type ListContactsQuery = z.infer<typeof listContactsQuerySchema>;
export type GetContactTimelineQuery = z.infer<typeof getContactTimelineQuerySchema>;
export type GetContactsStatsQuery = z.infer<typeof getContactsStatsQuerySchema>;
export type CreateContactBody = z.infer<typeof createContactSchema>;
export type AdminCreateContactBody = z.infer<typeof adminCreateContactSchema>;
export type ToggleContactDncBody = z.infer<typeof toggleContactDncSchema>;
export type UpdateContactNameBody = z.infer<typeof updateContactNameSchema>;
export type AdminListContactsQuery = z.infer<typeof adminListContactsQuerySchema>;
export type AdminGetContactsStatsQuery = z.infer<
  typeof adminGetContactsStatsQuerySchema
>;
