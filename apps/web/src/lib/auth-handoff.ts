import { api } from "@/lib/api-client";
import { buildWorkspaceOrigin } from "@/lib/tenant";

/**
 * Opens a workspace, which is on a host of its own, with the session of this one. The token goes
 * in a form and not in the address: it stays out of the history and the logs, and the other host
 * can tell that one of our own pages sent it. Rejects when no session could be handed over.
 */
export async function openWorkspaceWithSession(slug: string, path: string): Promise<void> {
  const { token } = await api.createAuthHandoff(slug, path);
  const form = document.createElement("form");
  form.method = "post";
  form.action = `${buildWorkspaceOrigin(slug, window.location.origin)}/api/v1/auth/handoff/consume`;
  form.hidden = true;
  const input = document.createElement("input");
  input.type = "hidden";
  input.name = "token";
  input.value = token;
  form.append(input);
  document.body.append(form);
  form.submit();
  form.remove();
}
