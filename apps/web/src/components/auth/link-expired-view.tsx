"use client";

import * as React from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import {
  AlertCircleIcon,
  CheckCircle2Icon,
  ClockAlertIcon,
  MailIcon,
} from "lucide-react";
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Button,
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
  Input,
  Spinner,
  toast,
} from "@repo/ui";
import { authClient } from "@/lib/auth-client";
import {
  formatAuthLinkError,
  normalizeAuthLinkKind,
  sanitizeAuthRedirectPath,
} from "@/lib/auth-errors";
import { resolveHostContext } from "@/lib/tenant";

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

  const recoveryMessage = formatAuthLinkError(errorCode, kind);
  const isVerification = kind === "verification";

  const handleSendNewLink = async (e: React.FormEvent) => {
    e.preventDefault();
    const normalizedEmail = email.trim().toLowerCase();
    if (!normalizedEmail) return;

    setRequestError(null);
    setSending(true);

    try {
      if (isVerification) {
        const res = await authClient.sendVerificationEmail({
          email: normalizedEmail,
          callbackURL: `${window.location.origin}/verify-email?verified=1`,
        });
        if (res.error) {
          setRequestError(
            res.error.message ?? "Could not send a new verification link.",
          );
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
          setRequestError(
            res.error.message ??
              "Could not send a new sign-in link. Check your email address and try again.",
          );
          return;
        }
      }

      setSent(true);
      toast.success("New link sent.");
    } catch (err) {
      setRequestError(
        err instanceof Error ? err.message : "Could not send a new link.",
      );
    } finally {
      setSending(false);
    }
  };

  if (sent) {
    return (
      <div className="flex flex-col gap-5">
        <Alert variant="success">
          <CheckCircle2Icon />
          <AlertTitle>Check your inbox</AlertTitle>
          <AlertDescription>
            If an active account exists for{" "}
            <span className="font-mono text-foreground">
              {email.trim().toLowerCase()}
            </span>
            , a new {isVerification ? "verification" : "sign-in"} link has been sent.
          </AlertDescription>
        </Alert>

        <div className="flex flex-col gap-2">
          <Button
            type="button"
            variant="outline"
            size="lg"
            onClick={() => {
              setSent(false);
              setRequestError(null);
            }}
          >
            Send another link
          </Button>
          <Button type="button" variant="ghost" size="sm" asChild>
            <Link href="/sign-in">Back to sign in</Link>
          </Button>
        </div>
      </div>
    );
  }

  return (
    <form onSubmit={handleSendNewLink} className="flex flex-col gap-5">
      <Alert variant="warning">
        <ClockAlertIcon />
        <AlertTitle>
          {isVerification ? "Verification link expired" : "Sign-in link expired"}
        </AlertTitle>
        <AlertDescription>{recoveryMessage}</AlertDescription>
      </Alert>

      {requestError ? (
        <Alert variant="destructive">
          <AlertCircleIcon />
          <AlertTitle>Could not send link</AlertTitle>
          <AlertDescription>{requestError}</AlertDescription>
        </Alert>
      ) : null}

      <FieldGroup>
        <Field>
          <FieldLabel htmlFor="recovery-email">Work email</FieldLabel>
          <Input
            id="recovery-email"
            type="email"
            autoComplete="email"
            required
            placeholder="editor@agency.studio"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            disabled={sending}
          />
          <FieldDescription>
            {isVerification
              ? "We will email a fresh link to verify your address."
              : "Links are single-use and expire after 15 minutes."}
          </FieldDescription>
        </Field>
      </FieldGroup>

      <Button
        type="submit"
        variant="brand"
        size="lg"
        disabled={sending || !email.trim()}
      >
        {sending ? (
          <>
            <Spinner data-icon="inline-start" />
            Sending a new link...
          </>
        ) : (
          <>
            <MailIcon data-icon="inline-start" />
            Send a new link
          </>
        )}
      </Button>
    </form>
  );
}
