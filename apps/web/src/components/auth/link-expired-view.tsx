"use client";

import * as React from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { AuthError, AuthFieldError, authFieldProps, AuthNotice, authAction, authLink } from "@/components/auth/auth-parts";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Spinner } from "@/components/ui/spinner";
import { useToast } from "@/components/ui/toast";
import { authClient } from "@/lib/auth-client";
import {
  authErrorMessage,
  formatAuthLinkError,
  normalizeAuthLinkKind,
  sanitizeAuthRedirectPath,
} from "@/lib/auth-errors";
import { resolveHostContext } from "@/lib/tenant";
import { emailProblem, useFieldErrors } from "@/lib/use-field-errors";
import { CodecArt } from "@/components/icons/codec-art";

export function LinkExpiredView() {
  const searchParams = useSearchParams();
  const errorCode = searchParams.get("error");
  const kind = normalizeAuthLinkKind(searchParams.get("kind"));
  const initialEmail = searchParams.get("email") ?? "";
  const redirectParam = sanitizeAuthRedirectPath(searchParams.get("redirect"));

  const [email, setEmail] = React.useState(initialEmail);
  const [sending, setSending] = React.useState(false);
  const [sent, setSent] = React.useState(false);
  const [requestError, setRequestError] = React.useState<string | null>(null);
  const { push: notify } = useToast();
  const { errors, check } = useFieldErrors({ email: emailProblem(email) });

  const recoveryMessage = formatAuthLinkError(errorCode, kind);
  const isVerification = kind === "verification";

  const handleSendNewLink = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const normalizedEmail = email.trim().toLowerCase();
    setRequestError(null);
    if (!check(e.currentTarget)) return;

    setSending(true);

    try {
      if (isVerification) {
        const res = await authClient.sendVerificationEmail({
          email: normalizedEmail,
          callbackURL: `${window.location.origin}/verify-email?verified=1`,
        });
        if (res.error) {
          setRequestError(authErrorMessage(res.error, "Could not send a new link. Try again."));
          return;
        }
      } else {
        const hostCtx = resolveHostContext(window.location.host);
        const destPath =
          redirectParam ??
          (hostCtx.mode === "control-plane" ? "/auth/workspaces" : "/");
        const callbackURL = `${window.location.origin}${destPath}`;
        const errorParams = new URLSearchParams({
          kind: "magic-link",
          email: normalizedEmail,
        });
        if (redirectParam) {
          errorParams.set("redirect", redirectParam);
        }
        const errorCallbackURL = `${window.location.origin}/auth/link-expired?${errorParams.toString()}`;

        const res = await authClient.signIn.magicLink({
          email: normalizedEmail,
          callbackURL,
          errorCallbackURL,
        });
        if (res.error) {
          setRequestError(authErrorMessage(res.error, "Could not send a new link. Try again."));
          return;
        }
      }

      setSent(true);
      notify({ message: "New link sent.", tone: "success" });
    } catch {
      setRequestError("Could not send a new link. Try again.");
    } finally {
      setSending(false);
    }
  };

  if (sent) {
    return (
      <div className="flex flex-col gap-4">
        <div aria-live="polite">
          <CodecArt name="emblem-envelope" className="mx-auto" />
          <AuthNotice tone="success" title="Check your inbox">
            If an active account exists for {email.trim().toLowerCase()}, a new{" "}
            {isVerification ? "verification" : "sign-in"} link has been sent.
          </AuthNotice>
        </div>

        <div className="flex flex-col items-center gap-2">
          <Button
            className={authAction}
            onClick={() => {
              setSent(false);
              setRequestError(null);
            }}
          >
            Send another link
          </Button>
          <Link href="/sign-in" className={`${authLink} text-caption`}>
            Back to sign in
          </Link>
        </div>
      </div>
    );
  }

  return (
    <form noValidate onSubmit={handleSendNewLink} className="flex flex-col gap-4">
      <AuthNotice tone="attention" title={isVerification ? "Verification link expired" : "Sign-in link expired"}>
        {recoveryMessage}
      </AuthNotice>

      <AuthError title="Could not send link" message={requestError} />

      <div className="flex flex-col gap-1.5">
        <Label htmlFor="recovery-email">Work email</Label>
        <Input
          id="recovery-email"
          type="email"
          autoComplete="email"
          required
          placeholder="editor@agency.studio"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          disabled={sending}
          {...authFieldProps("recovery-email", errors.email, "recovery-email-hint")}
        />
        <AuthFieldError id="recovery-email" error={errors.email} />
        <p id="recovery-email-hint" className="text-caption text-fg-muted">
          {isVerification
            ? "We will email a fresh link to verify your address."
            : "Links are single-use and expire after 15 minutes."}
        </p>
      </div>

      <Button type="submit" variant="primary" inert={sending} className={authAction}>
        {sending ? (
          <>
            <Spinner />
            Sending a new link...
          </>
        ) : (
          "Send a new link"
        )}
      </Button>
    </form>
  );
}
