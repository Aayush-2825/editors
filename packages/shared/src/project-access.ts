import { z } from "zod";
import { pageQuerySchema } from "./pagination.js";

/** An editor's request to be assigned to a project (B2c). */
export const PROJECT_ACCESS_REQUEST_STATUSES = ["pending", "approved", "declined"] as const;
export type ProjectAccessRequestStatus = (typeof PROJECT_ACCESS_REQUEST_STATUSES)[number];

export const PROJECT_ACCESS_MESSAGE_MAX = 500;
/** Beyond this, further requests are answered the same way and nothing is stored. */
export const MAX_PENDING_PROJECT_ACCESS_REQUESTS = 10;

export const createProjectAccessRequestSchema = z.object({
  message: z.string().trim().max(PROJECT_ACCESS_MESSAGE_MAX).optional(),
});

export const listProjectAccessRequestsSchema = pageQuerySchema.extend({
  status: z.enum(PROJECT_ACCESS_REQUEST_STATUSES).default("pending"),
});

export const decideProjectAccessRequestSchema = z.object({
  decision: z.enum(["approve", "decline"]),
  expectedRowVersion: z.number().int().min(0),
});

export interface ProjectAccessRequestView {
  id: string;
  project: { id: string; name: string };
  /** `role` is null once the person has left the workspace. */
  user: { name: string; role: string | null };
  message: string | null;
  status: ProjectAccessRequestStatus;
  rowVersion: number;
  createdAt: string;
}
