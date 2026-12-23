/**
 * The realtime-access consumer (§5.8, A8b). `member.access_changed` is written
 * in the command's transaction; the API also publishes it directly after
 * commit. This consumer republishes the durable event so a missed direct
 * publish still evicts. `workspace.status_changed` has no direct publish: it
 * arrives with the relay, within seconds. Acting twice is harmless, so neither
 * needs `processed_events`.
 */
import { REALTIME_ACCESS_CHANNEL, type WorkspaceStatusMessage } from "@repo/shared";
import type { ConsumerEvent } from "./envelope.js";
import { isEvent } from "./envelope.js";
import type { Publish } from "./inbox.js";

export async function consumeRealtimeAccess(deps: { readonly publish: Publish }, event: ConsumerEvent): Promise<void> {
  if (isEvent(event, "workspace.status_changed")) {
    const message: WorkspaceStatusMessage = { workspaceId: event.workspaceId, change: "workspace_status" };
    await deps.publish(REALTIME_ACCESS_CHANNEL, JSON.stringify(message));
    return;
  }
  if (!isEvent(event, "member.access_changed")) return;
  const { userId, change, projectIds } = event.payload;
  await deps.publish(REALTIME_ACCESS_CHANNEL, JSON.stringify({ workspaceId: event.workspaceId, userId, change, projectIds }));
}
