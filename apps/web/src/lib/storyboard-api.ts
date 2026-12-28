import type { CreateFrameInput, CreateStoryboardInput, FrameLinksInput, ReorderFrameInput, UpdateFrameInput, UpdateStoryboardInput } from "@repo/shared";
import { apiRequest, getApiBaseUrl } from "./api-client";
import type {
  BoardExport,
  BoardNote,
  BoardRow,
  Board,
  BoardVersionDetail,
  BoardVersionRow,
  Frame,
  FrameImage,
  OutsideBoardComment,
  OutsideBoardVersion,
  PortalBoardRow,
  VersionFrame,
} from "./storyboard-wire";

const WS = "/api/v1/workspace";
const enc = encodeURIComponent;
const board = (id: string, rest = "") => `${WS}/storyboards/${enc(id)}${rest}`;
const version = (id: string, rest = "") => `${WS}/storyboard-versions/${enc(id)}${rest}`;
const share = (token: string, rest: string) => `/api/v1/share/${enc(token)}${rest}`;
const send = <T>(path: string, method: string, body?: unknown, headers?: Record<string, string>) =>
  apiRequest<T>(path, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }), ...(headers ? { headers } : {}) });
const page = ({ cursor, limit }: { cursor?: string; limit?: number }) => {
  const query = new URLSearchParams({ ...(cursor ? { cursor } : {}), ...(limit ? { limit: String(limit) } : {}) }).toString();
  return query ? `?${query}` : "";
};
type Page = { cursor?: string; limit?: number };

export const boardApi = {
  list: (projectId: string, archived: boolean, at: Page = {}) =>
    apiRequest<{ storyboards: Board[]; nextCursor: string | null; _perm: { actions: string[] } }>(
      `${WS}/projects/${enc(projectId)}/storyboards?${new URLSearchParams({ archived: String(archived), ...(at.cursor ? { cursor: at.cursor } : {}), ...(at.limit ? { limit: String(at.limit) } : {}) })}`,
    ),
  create: (projectId: string, input: CreateStoryboardInput) => send<{ storyboard: BoardRow }>(`${WS}/projects/${enc(projectId)}/storyboards`, "POST", input),
  get: (id: string) => apiRequest<{ storyboard: Board }>(board(id)),
  update: (id: string, input: UpdateStoryboardInput) => send<{ storyboard: BoardRow }>(board(id), "PATCH", input),
  remove: (id: string, expectedRowVersion: number) => send(board(id, `?expectedRowVersion=${expectedRowVersion}`), "DELETE"),
  setArchived: (id: string, archived: boolean, expectedRowVersion: number) => send(board(id, archived ? "/archive" : "/unarchive"), "POST", { expectedRowVersion }),

  frames: (id: string) => apiRequest<{ frames: Frame[] }>(board(id, "/frames")),
  addFrame: (id: string, input: CreateFrameInput) => send<{ frame: Frame }>(board(id, "/frames"), "POST", input),
  updateFrame: (id: string, frameId: string, input: UpdateFrameInput) => send<{ frame: Frame }>(board(id, `/frames/${enc(frameId)}`), "PATCH", input),
  removeFrame: (id: string, frameId: string, expectedRowVersion: number) => send(board(id, `/frames/${enc(frameId)}?expectedRowVersion=${expectedRowVersion}`), "DELETE"),
  moveFrame: (id: string, frameId: string, input: ReorderFrameInput) => send<{ frame: Frame }>(board(id, `/frames/${enc(frameId)}/reorder`), "POST", input),
  setLinks: (id: string, frameId: string, input: FrameLinksInput) => send<{ frame: Frame }>(board(id, `/frames/${enc(frameId)}/links`), "PUT", input),
  taskFromFrame: (id: string, frameId: string, expectedRowVersion: number) =>
    send<{ frame: Frame; taskId: string }>(board(id, `/frames/${enc(frameId)}/task`), "POST", { expectedRowVersion }),

  startImage: (id: string, input: { contentType: string; size: number }) => send<{ image: FrameImage & { id: string }; uploadUrl: string }>(board(id, "/images"), "POST", input),
  completeImage: (id: string, imageId: string) => send<{ image: FrameImage }>(board(id, `/images/${enc(imageId)}/complete`), "POST", {}),

  publish: (id: string, label: string) => send<{ version: BoardVersionRow }>(board(id, "/versions"), "POST", { label }),
  versions: (id: string, at: Page = {}) => apiRequest<{ versions: BoardVersionRow[]; nextCursor: string | null }>(board(id, `/versions${page(at)}`)),
  getVersion: (id: string) => apiRequest<{ version: BoardVersionDetail; frames: VersionFrame[] }>(version(id)),
  setVisibility: (id: string, isClientVisible: boolean, expectedRowVersion: number) => send(version(id, "/visibility"), "PATCH", { isClientVisible, expectedRowVersion }),
  setDownload: (id: string, clientDownloadEnabled: boolean, expectedRowVersion: number) =>
    send(version(id, "/download-access"), "PATCH", { clientDownloadEnabled, expectedRowVersion }),

  draftNotes: (id: string, at: Page = {}) => apiRequest<{ comments: BoardNote[]; nextCursor: string | null }>(board(id, `/comments${page(at)}`)),
  versionNotes: (id: string, at: Page = {}) => apiRequest<{ comments: BoardNote[]; nextCursor: string | null }>(version(id, `/comments${page(at)}`)),
  addDraftNote: (id: string, input: { body: string; frameId?: string | null; parentId?: string }) => send(board(id, "/comments"), "POST", input),
  addVersionNote: (id: string, input: { body: string; frameId?: string | null; parentId?: string; visibility?: "internal" | "client" }) =>
    send(version(id, "/comments"), "POST", input),

  requestExport: (id: string, input: { versionId: string; layout: 1 | 4 | 6; audience?: "client" }) => send<{ export: BoardExport }>(board(id, "/exports"), "POST", input),
  getExport: (exportId: string) => apiRequest<{ export: BoardExport }>(`${WS}/storyboard-exports/${enc(exportId)}`),
  /** The browser downloads it itself: the session cookie goes with the request. */
  shotListUrl: (id: string) => `${getApiBaseUrl().replace(/\/+$/, "")}${board(id, "/shot-list.csv")}`,

  portalList: (at: Page = {}) => apiRequest<{ storyboards: PortalBoardRow[]; nextCursor: string | null }>(`${WS}/portal/storyboards${page(at)}`),
  portalVersion: (id: string) => apiRequest<{ version: OutsideBoardVersion }>(`${WS}/portal/storyboard-versions/${enc(id)}`),
  portalNotes: (id: string, at: Page = {}) => apiRequest<{ comments: OutsideBoardComment[]; nextCursor: string | null }>(version(id, `/comments${page(at)}`)),

  shareNote: (token: string, versionId: string, input: { body: string; frameId: string | null }) =>
    send(share(token, `/storyboard-versions/${enc(versionId)}/comments`), "POST", input),
  shareExport: (token: string, versionId: string, layout: 1 | 4 | 6) =>
    send<{ export: BoardExport }>(share(token, `/storyboard-versions/${enc(versionId)}/exports`), "POST", { layout }),
  getShareExport: (token: string, exportId: string) => apiRequest<{ export: BoardExport }>(share(token, `/storyboard-exports/${enc(exportId)}`)),

  createShareLink: (storyboardId: string, allows: { canApprove: boolean; canDownload: boolean }) =>
    send<{ token: string }>(`${WS}/share-links`, "POST", { scope: "storyboard", storyboardId, mode: "review", ...allows }),
};
