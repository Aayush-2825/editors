/** Signing in or out forgets who the last note was for. */
import { describe, expect, it, vi } from "vitest";
import { authClient } from "@/lib/auth-client";
import { recallAudience, rememberAudience } from "@/lib/review-audience";

// Before the import: the client keeps the `fetch` it was created with.
vi.hoisted(() => {
  globalThis.fetch = async () =>
    new Response(JSON.stringify({ success: true }), { headers: { "content-type": "application/json" } });
});

describe("the remembered audience", () => {
  it("is forgotten on sign-out", async () => {
    rememberAudience("maya:w1", "d1", "client");
    expect(recallAudience("maya:w1", "d1")).toBe("client");
    await authClient.signOut();
    await vi.waitFor(() => expect(recallAudience("maya:w1", "d1")).toBe("internal"));
  });
});
