import type { AddCanvasEdgeInput, AddCanvasItemsInput, CanvasEdgeWire, CanvasItemWire, UpdateCanvasItemsInput } from "@repo/shared";
import { apiRequest } from "./api-client";
import type { CanvasBoardData, CanvasNote, CanvasUpdateResult, OutsideCanvas, PortalCanvas } from "./canvas-wire";

const WS = "/api/v1/workspace";
const enc = encodeURIComponent;
const canvas = (projectId: string, rest = "") => `${WS}/projects/${enc(projectId)}/canvas${rest}`;
const send = <T>(path: string, method: string, body?: unknown, key?: string) =>
  apiRequest<T>(path, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }), ...(key ? { headers: { "Idempotency-Key": key } } : {}) });
const page = ({ cursor, limit }: { cursor?: string; limit?: number }) => {
  const query = new URLSearchParams({ ...(cursor ? { cursor } : {}), ...(limit ? { limit: String(limit) } : {}) }).toString();
  return query ? `?${query}` : "";
};
type Page = { cursor?: string; limit?: number };

export const canvasApi = {
  get: (projectId: string) => apiRequest<CanvasBoardData>(canvas(projectId)),
  addItems: (projectId: string, items: AddCanvasItemsInput["items"], key: string) => send<{ items: CanvasItemWire[] }>(canvas(projectId, "/items"), "POST", { items }, key),
  updateItems: (projectId: string, items: UpdateCanvasItemsInput["items"]) => send<{ items: CanvasUpdateResult[] }>(canvas(projectId, "/items"), "PATCH", { items }),
  removeItems: (projectId: string, ids: string[]) => send<{ removed: string[] }>(canvas(projectId, "/items"), "DELETE", { ids }),
  addEdge: (projectId: string, input: AddCanvasEdgeInput) => send<{ edge: CanvasEdgeWire }>(canvas(projectId, "/edges"), "POST", input),
  removeEdge: (projectId: string, edgeId: string, expectedRowVersion: number) =>
    send(canvas(projectId, `/edges/${enc(edgeId)}?expectedRowVersion=${expectedRowVersion}`), "DELETE"),

  preview: (projectId: string) => apiRequest<OutsideCanvas & { hidden: number }>(canvas(projectId, "/publications/preview")),
  publish: (projectId: string, tellClient: boolean, key: string) =>
    send<{ publication: { id: string; number: number } }>(canvas(projectId, "/publications"), "POST", { tellClient }, key),
  withdraw: (projectId: string, publicationId: string) => send(canvas(projectId, `/publications/${enc(publicationId)}/withdraw`), "POST", {}),

  notes: (projectId: string, at: Page = {}) => apiRequest<{ comments: CanvasNote[]; nextCursor: string | null }>(canvas(projectId, `/comments${page(at)}`)),
  addNote: (projectId: string, input: { body: string; itemId?: string | null; parentId?: string }) => send(canvas(projectId, "/comments"), "POST", input),

  portal: (projectId: string) => apiRequest<PortalCanvas & { id: string; _perm: { actions: string[] } }>(`${WS}/portal/projects/${enc(projectId)}/canvas`),
  publicationNotes: (publicationId: string, at: Page = {}) =>
    apiRequest<{ comments: CanvasNote[]; nextCursor: string | null }>(`${WS}/canvas-publications/${enc(publicationId)}/comments${page(at)}`),
  addPublicationNote: (publicationId: string, input: { body: string; ordinal?: number | null; cardToken?: string; parentId?: string }) =>
    send(`${WS}/canvas-publications/${enc(publicationId)}/comments`, "POST", input),

  createShareLink: (projectId: string) =>
    send<{ token: string }>(`${WS}/share-links`, "POST", { scope: "canvas", projectId, mode: "review", canApprove: false }),
};
