"use client";

import * as React from "react";
import { Suspense } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { AuthCard } from "@/components/auth/auth-card";
import { authAction, AuthFieldError, authFieldProps, authLink, AuthNotice } from "@/components/auth/auth-parts";
import { Button, flatButtonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Spinner } from "@/components/ui/spinner";
import { useToast } from "@/components/ui/toast";
import { cn } from "@/lib/cn";
import { authClient } from "@/lib/auth-client";
import { formatAuthLinkError, authErrorMessage } from "@/lib/auth-errors";
import { resolveHostContext } from "@/lib/tenant";
import { errorCopy } from "@/lib/reason-copy";
import { emailProblem, useFieldErrors } from "@/lib/use-field-errors";
import { CodecArt } from "@/components/icons/codec-art";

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
  const { push } = useToast();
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
  const { errors, check } = useFieldErrors({ email: emailProblem(email) });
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
                : "This verification link is invalid or expired.",
            );
            return;
          }
          const user = await readSessionUser();
          if (!active) return;
          setHasSession(Boolean(user));
          if (user?.email) setSessionEmail(user.email);
          setStatus("verified");
          push({ message: "Email address verified.", tone: "success" });
        })
        .catch((err) => {
          if (!active) return;
          setStatus("error");
          setErrorMsg(
            errorCopy(err, "Could not verify email."),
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
  }, [token, errorParam, verifiedParam, pendingParam, push]);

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
        setErrorMsg(authErrorMessage(res.error, "Could not send verification email."));
        return;
      }
      setEmail(normalized);
      setJustSent(true);
      setStatus("pending");
      push({ message: "Verification email sent.", tone: "success" });
    } catch (err) {
      setErrorMsg(
        errorCopy(err, "Failed to send verification email."),
      );
    } finally {
      setSending(false);
    }
  };

  const handleResendSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!check(e.currentTarget)) return;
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
        push({ message: "Email address verified.", tone: "success" });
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
    return <Waiting words={status === "verifying" ? "Checking your verification link..." : "Checking your verification status..."} />;
  }

  if (status === "verified") {
    return (
      <div className="flex flex-col gap-4">
        <AuthNotice tone="success" title="Email verified">
          Your studio email is confirmed. You can now continue to your workspace.
        </AuthNotice>
        <Link
          href={hasSession ? getWorkspaceDestination() : "/sign-in"}
          className={cn(flatButtonVariants({ variant: "primary" }), authAction)}
        >
          {hasSession ? "Open workspace" : "Continue to sign in"}
        </Link>
      </div>
    );
  }

  if (status === "pending") {
    const activeEmail = (email || sessionEmail || "").trim().toLowerCase();

    return (
      <div className="flex flex-col gap-4">
        <CodecArt name="emblem-envelope" className="mx-auto" />
        <AuthNotice tone={justSent ? "success" : "attention"} title={justSent ? "Check your inbox" : "Verification pending"}>
          {activeEmail ? (
            <>
              Open the verification link sent to <span className="font-semibold">{activeEmail}</span> to confirm your email
              address.
            </>
          ) : (
            "Open the verification link in your inbox to confirm your email address."
          )}
        </AuthNotice>

        <div aria-live="polite">
          {errorMsg ? (
            <AuthNotice tone="urgent" title="Not verified yet">
              {errorMsg}
            </AuthNotice>
          ) : null}
        </div>

        <div className="flex flex-col gap-2">
          {hasSession ? (
            <Button flat
              variant="primary"
              className={authAction}
              loading={checkingStatus}
              inert={sending}
              onClick={() => void handleCheckVerificationStatus()}
            >
              Check verification status
            </Button>
          ) : null}

          {activeEmail ? (
            <Button flat
              variant={hasSession ? "secondary" : "primary"}
              className={authAction}
              loading={sending}
              inert={checkingStatus}
              onClick={() => void sendVerificationLink(activeEmail)}
            >
              Resend verification email
            </Button>
          ) : (
            <Button flat
              className={authAction}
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
    <form noValidate onSubmit={handleResendSubmit} className="flex flex-col gap-4">
      <div aria-live="polite">
        {errorMsg ? (
          <AuthNotice tone="urgent" title={status === "error" ? "Verification link failed" : "Verification needed"}>
            {errorMsg}
          </AuthNotice>
        ) : null}
      </div>

      <div className="flex flex-col gap-1">
        <Label htmlFor="verify-email">Account email</Label>
        <Input
          id="verify-email"
          type="email"
          autoComplete="email"
          required
          placeholder="you@agency.studio"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          readOnly={sending}
          {...authFieldProps("verify-email", errors.email, "verify-email-hint")}
        />
        <AuthFieldError id="verify-email" error={errors.email} />
        <p id="verify-email-hint" className="text-caption text-fg-muted">Request a fresh verification link if your previous one expired.</p>
      </div>

      <Button flat type="submit" variant="primary" className={authAction} loading={sending}>
        {status === "error" ? "Send a new link" : "Resend verification email"}
      </Button>
    </form>
  );
}

function Waiting({ words }: { words: string }) {
  return (
    <div className="flex items-center gap-3 py-4 text-body-sm text-fg-secondary">
      <Spinner />
      <span>{words}</span>
    </div>
  );
}

export default function VerifyEmailPage() {
  return (
    <AuthCard
      title="Verify your email"
      subtitle="Confirm that this email address is yours, for notices and password recovery."
      footer={
        <Link href="/sign-in" className={authLink}>
          Back to sign in
        </Link>
      }
    >
      <Suspense fallback={<Waiting words="Checking your verification status..." />}>
        <VerifyEmailContent />
      </Suspense>
    </AuthCard>
  );
}
