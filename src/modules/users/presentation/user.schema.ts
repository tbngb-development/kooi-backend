import { z } from "zod";

export const updateUserSchema = z.object({
  name: z.string().max(100).optional(),
  role: z.enum(["OWNER", "ADMIN", "USER"]).optional(),
});

export const listUsersQuerySchema = z.object({
  activeOnly: z
    .preprocess((val) => val === "true" || val === true, z.boolean())
    .optional(),
});

export type UpdateUserBody = z.infer<typeof updateUserSchema>;
export type ListUsersQuery = z.infer<typeof listUsersQuerySchema>;
