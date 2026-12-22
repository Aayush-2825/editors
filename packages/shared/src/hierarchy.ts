/** Tree A: client → containers → Production Project (FOLDERS-V2-AND-HIERARCHY-PLAN §5). */
import { z } from "zod";
import { pageQuerySchema } from "./pagination.js";
import { expectedRowVersionSchema } from "./statuses.js";

/** In place of a client id: the staff-only "No client" root. */
export const NO_CLIENT_ROOT = "none";

/** Postgres stores no NUL. */
const text = (max: number) => z.string().trim().min(1).max(max).refine((value) => !value.includes("\0"));
const id = text(200);

export const hierarchyClientsQuerySchema = pageQuerySchema.extend({ search: text(120).optional() });

export const hierarchyNodesQuerySchema = pageQuerySchema
  .extend({
    /** A client id, or `none`. */
    clientId: id.optional(),
    /** A container; left out, what is directly under the client. */
    parentId: id.optional(),
    /** Of the projects. Containers are always by name. */
    sort: z.enum(["updated_desc", "name_asc"]).default("updated_desc"),
  })
  .refine((query) => query.clientId !== undefined || query.parentId !== undefined, {
    message: "Give clientId or parentId.",
    path: ["clientId"],
  });

/** FOLDERS-V2-AND-HIERARCHY-PLAN §2.4. */
export const CONTAINER_LIMITS = { depth: 5, perParent: 200, perClient: 500 } as const;

const containerName = text(140);

export const createContainerSchema = z
  .object({
    /** A client id, or `none`; may be left out when `parentId` says it. */
    clientId: id.optional(),
    parentId: id.nullable().optional(),
    name: containerName,
  })
  .refine((body) => body.clientId !== undefined || (body.parentId ?? null) !== null, {
    message: "Give clientId or parentId.",
    path: ["clientId"],
  });

export const renameContainerSchema = z.object({ name: containerName, expectedRowVersion: expectedRowVersionSchema });

/** `parentId` null is directly under the client. */
export const moveContainerSchema = z.object({ parentId: id.nullable(), expectedRowVersion: expectedRowVersionSchema });

export const deleteContainerQuerySchema = z.object({ expectedRowVersion: z.coerce.number().pipe(expectedRowVersionSchema) });

/** `expectedContainerId` is where the caller last saw the project. */
export const placeProjectSchema = z.object({ containerId: id.nullable(), expectedContainerId: id.nullable() });

/** A step of the way down to a node. The client of the "No client" root has the id `none`. */
export interface HierarchyCrumb {
  nodeType: "client" | "container" | "production";
  id: string;
  name: string;
}

export type ProjectSection = "edited" | "raw" | "script";
export type ProjectTab = "normal" | "canvas";
