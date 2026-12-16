import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { describe, expect, it, vi } from "vitest";
import { escapeHtml, renderEmailTemplate, sanitizeHttpUrl } from "./templates.js";
import type { MailTransport, SendMailInput } from "./transport.js";
import { createEmailProcessor, isValidEmailJobPayload } from "./worker.js";
import { createWorkerHealthServer } from "../health.js";

describe("worker email templates", () => {
  it("renders workspace_invite with escaped HTML and safe URL", () => {
    const rendered = renderEmailTemplate({
      type: "workspace_invite",
      to: "editor@example.com",
      workspaceName: "Acme <Studio>",
      inviterName: "Jane & Co",
      role: "project_manager",
      inviteUrl: "https://acme.localhost:3000/accept-invite?id=inv_123",
      expiresInDays: 7,
    });

    expect(rendered.subject).toBe("You're invited to join Acme <Studio>");
    expect(rendered.html).toContain("Acme &lt;Studio&gt;");
    expect(rendered.html).toContain("Jane &amp; Co");
    expect(rendered.html).toContain("project manager");
    expect(rendered.html).toContain("https://acme.localhost:3000/accept-invite?id=inv_123");
    expect(rendered.text).toContain("Accept invitation:");
  });

  it("renders email_verification, password_reset, and two_factor_otp", () => {
    const verify = renderEmailTemplate({
      type: "email_verification",
      to: "user@example.com",
      userName: "Aayush",
      verificationUrl: "https://app.example.com/verify?token=abc",
    });
    expect(verify.subject).toBe("Verify your email address");
    expect(verify.html).toContain("Verify Email");

    const reset = renderEmailTemplate({
      type: "password_reset",
      to: "user@example.com",
      resetUrl: "https://app.example.com/reset?token=xyz",
    });
    expect(reset.subject).toBe("Reset your password");
    expect(reset.html).toContain("Reset Password");

    const otp = renderEmailTemplate({
      type: "two_factor_otp",
      to: "user@example.com",
      otp: "482910",
      expiresInMinutes: 10,
    });
    expect(otp.subject).toBe("Your two-factor verification code");
    expect(otp.html).toContain("482910");
    expect(otp.text).toContain("10 minutes");

    const magicLink = renderEmailTemplate({
      type: "magic_link",
      to: "user@example.com",
      userName: "Aayush",
      magicLinkUrl: "https://acme.localhost:3000/api/auth/magic-link/verify?token=ml_123",
      expiresInMinutes: 5,
    });
    expect(magicLink.subject).toBe("Your magic sign-in link");
    expect(magicLink.html).toContain("Sign In with Magic Link");
    expect(magicLink.html).toContain("5 minutes");
    expect(magicLink.text).toContain("ml_123");

    const emailOtp = renderEmailTemplate({
      type: "email_otp",
      to: "user@example.com",
      otp: "739201",
      expiresInMinutes: 5,
    });
    expect(emailOtp.subject).toBe("Your sign-in verification code");
    expect(emailOtp.html).toContain("739201");
    expect(emailOtp.text).toContain("739201");
    expect(emailOtp.text).toContain("5 minutes");
  });

  it("blocks javascript: URLs in templates", () => {
    expect(sanitizeHttpUrl("javascript:alert(1)")).toBe("#");
    expect(escapeHtml("<script>")).toBe("&lt;script&gt;");
  });
});

describe("email processor", () => {
  it("dispatches valid email jobs to the transport", async () => {
    const sent: SendMailInput[] = [];
    const mockTransport: MailTransport = {
      sendMail: vi.fn(async (input) => {
        sent.push(input);
        return { messageId: "msg-1" };
      }),
    };

    const processor = createEmailProcessor(mockTransport, "noreply@studio.test");
    const result = await processor({
      id: "job-1",
      data: {
        type: "two_factor_otp",
        to: "owner@studio.test",
        otp: "123456",
      },
    });

    expect(result).toEqual({ messageId: "msg-1", type: "two_factor_otp" });
    expect(sent).toHaveLength(1);
    expect(sent[0]?.from).toBe("noreply@studio.test");
    expect(sent[0]?.to).toBe("owner@studio.test");
    expect(sent[0]?.html).toContain("123456");

    const mlResult = await processor({
      id: "job-2",
      data: {
        type: "magic_link",
        to: "editor@studio.test",
        magicLinkUrl: "https://acme.localhost:3000/api/auth/magic-link/verify?token=abc",
      },
    });
    expect(mlResult).toEqual({ messageId: "msg-1", type: "magic_link" });

    const otpResult = await processor({
      id: "job-3",
      data: {
        type: "email_otp",
        to: "editor@studio.test",
        otp: "654321",
      },
    });
    expect(otpResult).toEqual({ messageId: "msg-1", type: "email_otp" });
  });

  it("rejects malformed job payloads", async () => {
    const mockTransport: MailTransport = {
      sendMail: vi.fn(async () => ({ messageId: "ignored" })),
    };
    const processor = createEmailProcessor(mockTransport, "noreply@studio.test");

    expect(isValidEmailJobPayload({ type: "two_factor_otp", to: "invalid" })).toBe(false);
    await expect(
      processor({
        id: "bad-job",
        // @ts-expect-error testing runtime payload guard
        data: { type: "unknown", to: "a@b.com" },
      }),
    ).rejects.toThrow("Invalid email job payload");
  });
});

describe("worker health server", () => {
  it("returns 200 on GET /health and 404 on unknown paths", async () => {
    const server = createWorkerHealthServer({
      getStatus: () => ({
        status: "ok",
        service: "worker",
        redisStatus: "ready",
        emailWorkerRunning: true,
        outbox: { lagSeconds: 0, pending: 0, dead: 0 },
      }),
    });

    server.listen(0, "127.0.0.1");
    await once(server, "listening");

    try {
      const address = server.address() as AddressInfo;
      const healthRes = await fetch(`http://127.0.0.1:${address.port}/health`);
      expect(healthRes.status).toBe(200);
      const body = (await healthRes.json()) as Record<string, unknown>;
      expect(body).toEqual({
        status: "ok",
        service: "worker",
        redisStatus: "ready",
        emailWorkerRunning: true,
        outbox: { lagSeconds: 0, pending: 0, dead: 0 },
      });

      const notFoundRes = await fetch(`http://127.0.0.1:${address.port}/unknown`);
      expect(notFoundRes.status).toBe(404);
    } finally {
      server.close();
    }
  });
});
