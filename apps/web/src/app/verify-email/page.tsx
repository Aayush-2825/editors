"use client";

import * as React from "react";
import { Suspense } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { AlertCircleIcon, CheckCircle2Icon, MailCheckIcon } from "lucide-react";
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

function VerifyEmailContent() {
  const searchParams = useSearchParams();
  const token = searchParams.get("token");

  const [status, setStatus] = React.useState<
    "idle" | "verifying" | "verified" | "error"
  >(token ? "verifying" : "idle");
  const [errorMsg, setErrorMsg] = React.useState<string | null>(null);
  const [email, setEmail] = React.useState("");
  const [sending, setSending] = React.useState(false);

  React.useEffect(() => {
    if (!token) return;
    let active = true;

    authClient
      .verifyEmail({
        query: { token },
      })
      .then((res) => {
        if (!active) return;
        if (res.error) {
          setStatus("error");
          setErrorMsg(res.error.message ?? "This verification link is invalid or expired.");
        } else {
          setStatus("verified");
          toast.success("Email address verified.");
        }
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
  }, [token]);

  const handleResend = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setSending(true);
    try {
      const res = await authClient.sendVerificationEmail({
        email: email.trim().toLowerCase(),
        callbackURL: `${window.location.origin}/verify-email`,
      });
      if (res.error) {
        setErrorMsg(res.error.message ?? "Could not send verification email.");
        return;
      }
      toast.success("Verification email sent.");
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : "Failed to send verification email.",
      );
    } finally {
      setSending(false);
    }
  };

  if (status === "verifying") {
    return (
      <div className="flex items-center gap-3 py-4 text-sm text-muted-foreground">
        <Spinner />
        <span>Checking your verification link...</span>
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
            Your studio email is confirmed. You can now access your workspace.
          </AlertDescription>
        </Alert>
        <Button asChild>
          <Link href="/">Open workspace</Link>
        </Button>
      </div>
    );
  }

  return (
    <form onSubmit={handleResend} className="flex flex-col gap-5">
      {errorMsg ? (
        <Alert variant="destructive">
          <AlertCircleIcon />
          <AlertTitle>Verification needed</AlertTitle>
          <AlertDescription>{errorMsg}</AlertDescription>
        </Alert>
      ) : null}

      <FieldGroup>
        <Field>
          <FieldLabel htmlFor="verify-email">Account email</FieldLabel>
          <Input
            id="verify-email"
            type="email"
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

      <Button type="submit" disabled={sending || !email.trim()}>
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
          className="text-primary underline-offset-4 hover:underline"
        >
          Back to sign in
        </Link>
      }
    >
      <Suspense fallback={<Spinner />}>
        <VerifyEmailContent />
      </Suspense>
    </AuthFrame>
  );
}
