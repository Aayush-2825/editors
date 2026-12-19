"use client";

import * as React from "react";
import Link from "next/link";
import { AlertCircleIcon, CheckCircle2Icon, MailIcon } from "lucide-react";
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
import { errorCopy } from "@/lib/reason-copy";
import { authErrorMessage } from "@/lib/auth-errors";

export default function ForgotPasswordPage() {
  const [email, setEmail] = React.useState("");
  const [submitted, setSubmitted] = React.useState(false);
  const [errorMsg, setErrorMsg] = React.useState<string | null>(null);
  const [pending, setPending] = React.useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setPending(true);

    try {
      const redirectTo = `${window.location.origin}/reset-password`;
      const res = await authClient.requestPasswordReset({
        email: email.trim().toLowerCase(),
        redirectTo,
      });

      if (res.error) {
        setErrorMsg(authErrorMessage(res.error, "Could not send password reset email."));
        return;
      }

      setSubmitted(true);
      toast.success("Password reset email sent.");
    } catch (err) {
      setErrorMsg(
        errorCopy(err, "Failed to request password reset."),
      );
    } finally {
      setPending(false);
    }
  };

  return (
    <AuthFrame
      title="Reset password"
      subtitle="Enter your email and we will send a reset link."
      footer={
        <Link
          href="/sign-in"
          className="text-foreground underline-offset-4 hover:underline"
        >
          Back to sign in
        </Link>
      }
    >
      {submitted ? (
        <Alert variant="success">
          <CheckCircle2Icon />
          <AlertTitle>Check your inbox</AlertTitle>
          <AlertDescription>
            If an active account exists for <span className="font-mono">{email}</span>, a password reset link has been sent.
          </AlertDescription>
        </Alert>
      ) : (
        <form onSubmit={handleSubmit} className="flex flex-col gap-5">
          {errorMsg ? (
            <Alert variant="destructive">
              <AlertCircleIcon />
              <AlertTitle>Request failed</AlertTitle>
              <AlertDescription>{errorMsg}</AlertDescription>
            </Alert>
          ) : null}

          <FieldGroup>
            <Field>
              <FieldLabel htmlFor="reset-email">Account email</FieldLabel>
              <Input
                id="reset-email"
                type="email"
                autoComplete="email"
                required
                placeholder="you@agency.studio"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                disabled={pending}
              />
              <FieldDescription>
                Resetting your password automatically revokes existing active sessions.
              </FieldDescription>
            </Field>
          </FieldGroup>

          <Button type="submit" disabled={pending || !email.trim()}>
            {pending ? (
              <>
                <Spinner data-icon="inline-start" />
                Sending reset link...
              </>
            ) : (
              <>
                <MailIcon data-icon="inline-start" />
                Send reset link
              </>
            )}
          </Button>
        </form>
      )}
    </AuthFrame>
  );
}
