/** The address of a video, asked for on the click and never before (CANVAS-MODE-PLAN §8). */
import { api, getApiBaseUrl } from "./api-client";

const base = () => getApiBaseUrl().replace(/\/+$/, "");

/** The team's and a client's own HLS route: the server authorizes it again. */
export const versionPlaylist = (versionId: string) => `${base()}/api/v1/workspace/videos/versions/${encodeURIComponent(versionId)}/hls/master.m3u8`;
/** A guest's, inside their link. */
export const sharePlaylist = (token: string, versionId: string) => `${base()}/api/v1/share/${encodeURIComponent(token)}/hls/${encodeURIComponent(versionId)}/master.m3u8`;
export const rawPlayback = async (projectId: string, fileId: string) => (await api.getRawFileUrl(projectId, fileId, "playback")).url;
