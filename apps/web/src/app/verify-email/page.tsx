"use client";

import * as React from "react";
import { Suspense } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import {
  AlertCircleIcon,
  ArrowRightIcon,
  CheckCircle2Icon,
  MailCheckIcon,
  RefreshCwIcon,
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
import { AuthFrame } from "@/components/auth/auth-frame";
import { authClient } from "@/lib/auth-client";
import { formatAuthLinkError } from "@/lib/auth-errors";
import { resolveHostContext } from "@/lib/tenant";

type VerifyStatus =
  | "checking"
  | "verifying"
  | "pending"
  | "verified"
  | "error"
  | "idle";

interface SessionUserSummary {
  email: string;
  emailVerified: boolean;
}

async function readSessionUser(): Promise<SessionUserSummary | null> {
  try {
    if (typeof authClient.getSession !== "function") {
      return null;
    }
    const res = await authClient.getSession();
    const user = (
      res as { data?: { user?: { email?: string; emailVerified?: boolean } } | null } | undefined
    )?.data?.user;
    if (!user?.email) {
      return null;
    }
    return {
      email: user.email,
      emailVerified: Boolean(user.emailVerified),
    };
  } catch {
    return null;
  }
}

function getWorkspaceDestination(): string {
  if (typeof window === "undefined") {
    return "/auth/workspaces";
  }
  const hostCtx = resolveHostContext(window.location.host);
  return hostCtx.mode === "control-plane" ? "/auth/workspaces" : "/";
}

function VerifyEmailContent() {
  const searchParams = useSearchParams();
  const token = searchParams.get("token");
  const errorParam = searchParams.get("error");
  const verifiedParam = searchParams.get("verified");
  const pendingParam = searchParams.get("pending");
  const emailParam = searchParams.get("email") ?? "";

  const [status, setStatus] = React.useState<VerifyStatus>(() => {
    if (errorParam) return "error";
    if (token) return "verifying";
    return "checking";
  });
  const [errorMsg, setErrorMsg] = React.useState<string | null>(() =>
    errorParam ? formatAuthLinkError(errorParam, "verification") : null,
  );
  const [email, setEmail] = React.useState(emailParam);
  const [hasSession, setHasSession] = React.useState(false);
  const [sessionEmail, setSessionEmail] = React.useState<string | null>(null);
  const [sending, setSending] = React.useState(false);
  const [checkingStatus, setCheckingStatus] = React.useState(false);
  const [justSent, setJustSent] = React.useState(false);

  React.useEffect(() => {
    let active = true;

    if (errorParam) {
      void readSessionUser().then((user) => {
        if (!active) return;
        setStatus("error");
        setErrorMsg(formatAuthLinkError(errorParam, "verification"));
        if (!user) return;
        setHasSession(true);
        setSessionEmail(user.email);
        setEmail((prev) => prev || user.email);
      });
      return () => {
        active = false;
      };
    }

    if (token) {
      authClient
        .verifyEmail({
          query: { token },
        })
        .then(async (res) => {
          if (!active) return;
          if (res.error) {
            const code = (res.error as { code?: string }).code;
            setStatus("error");
            setErrorMsg(
              code
                ? formatAuthLinkError(code, "verification")
                : (res.error.message ??
                    "This verification link is invalid or expired."),
            );
            return;
          }
          const user = await readSessionUser();
          if (!active) return;
          setHasSession(Boolean(user));
          if (user?.email) setSessionEmail(user.email);
          setStatus("verified");
          toast.success("Email address verified.");
        })
        .catch((err) => {
          if (!active) return;
          setStatus("error");
          setErrorMsg(
            err instanceof Error ? err.message : "Could not verify email.",
          );
        });

      return () => {
        active = false;
      };
    }

    void readSessionUser().then((user) => {
      if (!active) return;
      if (user) {
        setHasSession(true);
        setSessionEmail(user.email);
        setEmail((prev) => prev || user.email);
        if (user.emailVerified) {
          setStatus("verified");
        } else {
          setStatus("pending");
        }
        return;
      }

      setHasSession(false);
      if (verifiedParam === "1") {
        setStatus("verified");
      } else if (pendingParam === "1") {
        setStatus("pending");
      } else {
        setStatus("idle");
      }
    });

    return () => {
      active = false;
    };
  }, [token, errorParam, verifiedParam, pendingParam]);

  const sendVerificationLink = async (targetEmail: string) => {
    const normalized = targetEmail.trim().toLowerCase();
    if (!normalized) return;

    setErrorMsg(null);
    setSending(true);
    try {
      const callbackURL = `${window.location.origin}/verify-email?verified=1&email=${encodeURIComponent(normalized)}`;
      const res = await authClient.sendVerificationEmail({
        email: normalized,
        callbackURL,
      });
      if (res.error) {
        setErrorMsg(res.error.message ?? "Could not send verification email.");
        return;
      }
      setEmail(normalized);
      setJustSent(true);
      setStatus("pending");
      toast.success("Verification email sent.");
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : "Failed to send verification email.",
      );
    } finally {
      setSending(false);
    }
  };

  const handleResendSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    await sendVerificationLink(email);
  };

  const handleCheckVerificationStatus = async () => {
    setCheckingStatus(true);
    setErrorMsg(null);
    try {
      const user = await readSessionUser();
      if (user?.emailVerified) {
        setHasSession(true);
        setSessionEmail(user.email);
        setStatus("verified");
        toast.success("Email address verified.");
        return;
      }
      setErrorMsg(
        "Your email is not verified yet. Open the link in your inbox, then check again.",
      );
    } finally {
      setCheckingStatus(false);
    }
  };

  if (status === "verifying" || status === "checking") {
    return (
      <div className="flex items-center gap-3 py-4 text-sm text-muted-foreground">
        <Spinner />
        <span>
          {status === "verifying"
            ? "Checking your verification link..."
            : "Checking your verification status..."}
        </span>
      </div>
    );
  }

  if (status === "verified") {
    return (
      <div className="flex flex-col gap-4">
        <Alert variant="success">
          <CheckCircle2Icon />
          <AlertTitle>Email verified</AlertTitle>
          <AlertDescription>
            Your studio email is confirmed. You can now continue to your workspace.
          </AlertDescription>
        </Alert>
        <Button variant="brand" size="lg" asChild>
          {hasSession ? (
            <Link href={getWorkspaceDestination()}>
              Open workspace
              <ArrowRightIcon data-icon="inline-end" />
            </Link>
          ) : (
            <Link href="/sign-in">
              Continue to sign in
              <ArrowRightIcon data-icon="inline-end" />
            </Link>
          )}
        </Button>
      </div>
    );
  }

  if (status === "pending") {
    const activeEmail = (email || sessionEmail || "").trim().toLowerCase();

    return (
      <div className="flex flex-col gap-5">
        <Alert variant={justSent ? "success" : "warning"}>
          <MailCheckIcon />
          <AlertTitle>
            {justSent ? "Check your inbox" : "Verification pending"}
          </AlertTitle>
          <AlertDescription>
            {activeEmail ? (
              <>
                Open the verification link sent to{" "}
                <span className="font-mono text-foreground">{activeEmail}</span>{" "}
                to confirm your email address.
              </>
            ) : (
              "Open the verification link in your inbox to confirm your email address."
            )}
          </AlertDescription>
        </Alert>

        {errorMsg ? (
          <Alert variant="destructive">
            <AlertCircleIcon />
            <AlertTitle>Not verified yet</AlertTitle>
            <AlertDescription>{errorMsg}</AlertDescription>
          </Alert>
        ) : null}

        <div className="flex flex-col gap-2">
          {hasSession ? (
            <Button
              type="button"
              variant="brand"
              size="lg"
              disabled={checkingStatus || sending}
              onClick={() => void handleCheckVerificationStatus()}
            >
              {checkingStatus ? (
                <>
                  <Spinner data-icon="inline-start" />
                  Checking verification...
                </>
              ) : (
                <>
                  <RefreshCwIcon data-icon="inline-start" />
                  Check verification status
                </>
              )}
            </Button>
          ) : null}

          {activeEmail ? (
            <Button
              type="button"
              variant={hasSession ? "outline" : "brand"}
              size="lg"
              disabled={sending || checkingStatus}
              onClick={() => void sendVerificationLink(activeEmail)}
            >
              {sending ? (
                <>
                  <Spinner data-icon="inline-start" />
                  Sending verification...
                </>
              ) : (
                <>
                  <MailCheckIcon data-icon="inline-start" />
                  Resend verification email
                </>
              )}
            </Button>
          ) : (
            <Button
              type="button"
              variant="outline"
              size="lg"
              onClick={() => {
                setJustSent(false);
                setErrorMsg(null);
                setStatus("idle");
              }}
            >
              Use a different email
            </Button>
          )}
        </div>
      </div>
    );
  }

  return (
    <form onSubmit={handleResendSubmit} className="flex flex-col gap-5">
      {errorMsg ? (
        <Alert variant="destructive">
          <AlertCircleIcon />
          <AlertTitle>
            {status === "error" ? "Verification link failed" : "Verification needed"}
          </AlertTitle>
          <AlertDescription>{errorMsg}</AlertDescription>
        </Alert>
      ) : null}

      <FieldGroup>
        <Field>
          <FieldLabel htmlFor="verify-email">Account email</FieldLabel>
          <Input
            id="verify-email"
            type="email"
            autoComplete="email"
            required
            placeholder="you@agency.studio"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            disabled={sending}
          />
          <FieldDescription>
            Request a fresh email verification link if your previous link expired.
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
            Sending verification...
          </>
        ) : (
          <>
            <MailCheckIcon data-icon="inline-start" />
            {status === "error" ? "Send a new link" : "Resend verification email"}
          </>
        )}
      </Button>
    </form>
  );
}

export default function VerifyEmailPage() {
  return (
    <AuthFrame
      title="Verify your email"
      subtitle="Confirm ownership of your studio email address to secure notifications and password recovery."
      footer={
        <Link
          href="/sign-in"
          className="text-foreground underline-offset-4 hover:underline"
        >
          Back to sign in
        </Link>
      }
    >
      <Suspense
        fallback={
          <div className="flex items-center gap-3 py-4 text-sm text-muted-foreground">
            <Spinner />
            <span>Checking your verification status...</span>
          </div>
        }
      >
        <VerifyEmailContent />
      </Suspense>
    </AuthFrame>
  );
}
