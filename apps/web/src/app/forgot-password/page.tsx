"use client";

import * as React from "react";
import Link from "next/link";
import { AuthCard } from "@/components/auth/auth-card";
import { AuthError, AuthFieldError, authFieldProps, AuthNotice, authAction, authLink } from "@/components/auth/auth-parts";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Spinner } from "@/components/ui/spinner";
import { useToast } from "@/components/ui/toast";
import { authClient } from "@/lib/auth-client";
import { errorCopy } from "@/lib/reason-copy";
import { authErrorMessage } from "@/lib/auth-errors";
import { emailProblem, useFieldErrors } from "@/lib/use-field-errors";
import { CodecArt } from "@/components/icons/codec-art";

export default function ForgotPasswordPage() {
  const [email, setEmail] = React.useState("");
  const [submitted, setSubmitted] = React.useState(false);
  const [errorMsg, setErrorMsg] = React.useState<string | null>(null);
  const [pending, setPending] = React.useState(false);
  const { push: notify } = useToast();
  const { errors, check } = useFieldErrors({ email: emailProblem(email) });

  const handleSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setErrorMsg(null);
    if (!check(e.currentTarget)) return;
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
      notify({ message: "Password reset email sent.", tone: "success" });
    } catch (err) {
      setErrorMsg(
        errorCopy(err, "Failed to request password reset."),
      );
    } finally {
      setPending(false);
    }
  };

  return (
    <AuthCard
      title="Reset password"
      subtitle="Enter your email and we will send a reset link."
      footer={
        <Link href="/sign-in" className={authLink}>
          Back to sign in
        </Link>
      }
    >
      {submitted ? (
        <div aria-live="polite">
          <CodecArt name="emblem-envelope" className="mx-auto" />
          <AuthNotice tone="success" title="Check your inbox">
            If an active account exists for {email}, a password reset link has been sent.
          </AuthNotice>
        </div>
      ) : (
        <form noValidate onSubmit={handleSubmit} className="flex flex-col gap-4">
          <AuthError title="Request failed" message={errorMsg} />

          <div className="flex flex-col gap-1.5">
            <Label htmlFor="reset-email">Account email</Label>
            <Input
              id="reset-email"
              type="email"
              autoComplete="email"
              required
              placeholder="you@agency.studio"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              disabled={pending}
              {...authFieldProps("reset-email", errors.email, "reset-email-hint")}
            />
            <AuthFieldError id="reset-email" error={errors.email} />
            <p id="reset-email-hint" className="text-caption text-fg-muted">
              Resetting your password automatically revokes existing active sessions.
            </p>
          </div>

          <Button type="submit" variant="primary" inert={pending} className={authAction}>
            {pending ? (
              <>
                <Spinner />
                Sending reset link...
              </>
            ) : (
              "Send reset link"
            )}
          </Button>
        </form>
      )}
    </AuthCard>
  );
}
