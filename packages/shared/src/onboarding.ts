import { z } from "zod";

/**
 * Public onboarding requests captured from the marketing site.
 * Platform admins review these manually (Gate 1) before provisioning a workspace.
 */
export const ACCESS_REQUEST_STATUSES = [
  "pending",
  "approved",
  "rejected",
  "archived",
] as const;
export type AccessRequestStatus = (typeof ACCESS_REQUEST_STATUSES)[number];
export const accessRequestStatusSchema = z.enum(ACCESS_REQUEST_STATUSES);

export const ACCESS_REQUEST_BUYING_ROUTES = [
  "pilot",
  "agency",
  "enterprise",
] as const;
export type AccessRequestBuyingRoute =
  (typeof ACCESS_REQUEST_BUYING_ROUTES)[number];
export const accessRequestBuyingRouteSchema = z.enum(
  ACCESS_REQUEST_BUYING_ROUTES,
);

export const ACCESS_REQUEST_TEAM_SIZES = ["1", "2-10", "11-50", "51+"] as const;
export type AccessRequestTeamSize = (typeof ACCESS_REQUEST_TEAM_SIZES)[number];
export const accessRequestTeamSizeSchema = z.enum(ACCESS_REQUEST_TEAM_SIZES);

export const accessRequestSourceSchema = z.enum(["marketing", "request-page"]);
export type AccessRequestSource = z.infer<typeof accessRequestSourceSchema>;

export const createAccessRequestSchema = z.object({
  name: z.string().trim().min(2).max(120),
  email: z.string().trim().toLowerCase().email().max(254),
  agencyName: z.string().trim().min(2).max(160),
  teamSize: accessRequestTeamSizeSchema.default("2-10"),
  buyingRoute: accessRequestBuyingRouteSchema.default("agency"),
  message: z.string().trim().max(2000).optional(),
  source: accessRequestSourceSchema.default("marketing"),
  /** Hidden honeypot field. Real users leave this empty; bots usually fill it. */
  website: z.string().max(200).optional(),
});
export type CreateAccessRequestInput = z.infer<
  typeof createAccessRequestSchema
>;

export const updateAccessRequestSchema = z.object({
  status: accessRequestStatusSchema,
  reviewNote: z.string().trim().max(2000).nullable().optional(),
});
export type UpdateAccessRequestInput = z.infer<
  typeof updateAccessRequestSchema
>;
