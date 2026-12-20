"use client";

import * as React from "react";
import { Suspense } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { AuthCard } from "@/components/auth/auth-card";
import { AuthError, AuthNotice, authAction, authLink } from "@/components/auth/auth-parts";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Spinner } from "@/components/ui/spinner";
import { useToast } from "@/components/ui/toast";
import { authClient } from "@/lib/auth-client";
import { errorCopy } from "@/lib/reason-copy";
import { authErrorMessage } from "@/lib/auth-errors";
import { cn } from "@/lib/cn";

function ResetPasswordContent() {
  const searchParams = useSearchParams();
  const router = useRouter();
  const token = searchParams.get("token") ?? "";
  const tokenError = searchParams.get("error");

  const [newPassword, setNewPassword] = React.useState("");
  const [confirmPassword, setConfirmPassword] = React.useState("");
  const [errorMsg, setErrorMsg] = React.useState<string | null>(
    tokenError ? "This password reset link is invalid or expired." : null,
  );
  const [done, setDone] = React.useState(false);
  const [pending, setPending] = React.useState(false);
  // The field the last check refused; it takes focus instead of the message.
  const [refused, setRefused] = React.useState<"new" | "confirm" | null>(null);
  const newRef = React.useRef<HTMLInputElement>(null);
  const confirmRef = React.useRef<HTMLInputElement>(null);
  const { push: notify } = useToast();

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setRefused(null);

    if (newPassword.length < 12) {
      setErrorMsg("Password must be at least 12 characters long.");
      setRefused("new");
      newRef.current?.focus();
      return;
    }
    if (newPassword !== confirmPassword) {
      setErrorMsg("Passwords do not match.");
      setRefused("confirm");
      confirmRef.current?.focus();
      return;
    }
    if (!token) {
      setErrorMsg("This reset link is missing or incomplete.");
      return;
    }

    setPending(true);
    try {
      const res = await authClient.resetPassword({
        newPassword,
        token,
      });

      if (res.error) {
        setErrorMsg(authErrorMessage(res.error, "Could not reset password."));
        return;
      }

      setDone(true);
      notify({ message: "Password updated. Your previous sessions were signed out.", tone: "success" });
      setTimeout(() => {
        router.push("/sign-in");
      }, 1500);
    } catch (err) {
      setErrorMsg(
        errorCopy(err, "Password reset failed."),
      );
    } finally {
      setPending(false);
    }
  };

  if (done) {
    return (
      <div className="flex flex-col gap-4" aria-live="polite">
        <AuthNotice tone="success" title="Password updated">
          Password updated. Your previous sessions were signed out.
        </AuthNotice>
        <Link href="/sign-in" className={cn(buttonVariants({ variant: "primary" }), authAction)}>
          Continue to sign in
        </Link>
      </div>
    );
  }

  const tooShort = newPassword.length > 0 && newPassword.length < 12;
  const mismatch = confirmPassword.length > 0 && confirmPassword !== newPassword;

  return (
    <form onSubmit={handleSubmit} className="flex flex-col gap-4">
      <AuthError id="reset-error" title="Unable to reset password" message={errorMsg} autoFocus={!refused} />

      <div className="flex flex-col gap-1.5">
        <Label htmlFor="new-password">New password</Label>
        <Input
          ref={newRef}
          id="new-password"
          type="password"
          autoComplete="new-password"
          required
          minLength={12}
          placeholder="Minimum 12 characters"
          value={newPassword}
          onChange={(e) => setNewPassword(e.target.value)}
          aria-invalid={tooShort || refused === "new"}
          aria-describedby={refused === "new" ? "new-password-hint reset-error" : "new-password-hint"}
          disabled={pending}
        />
        <p id="new-password-hint" className="text-caption text-fg-muted">
          Studio security policy requires at least 12 characters.
        </p>
      </div>

      <div className="flex flex-col gap-1.5">
        <Label htmlFor="confirm-password">Confirm password</Label>
        <Input
          ref={confirmRef}
          id="confirm-password"
          type="password"
          autoComplete="new-password"
          required
          value={confirmPassword}
          onChange={(e) => setConfirmPassword(e.target.value)}
          aria-invalid={mismatch || refused === "confirm"}
          aria-describedby={refused === "confirm" ? "reset-error" : undefined}
          disabled={pending}
        />
      </div>

      <Button
        type="submit"
        variant="primary"
        inert={pending || !token || newPassword.length < 12}
        className={authAction}
      >
        {pending ? (
          <>
            <Spinner />
            Updating password...
          </>
        ) : (
          "Set new password"
        )}
      </Button>
    </form>
  );
}

export default function ResetPasswordPage() {
  return (
    <AuthCard
      title="Set a new password"
      subtitle="Choose a strong password of at least 12 characters for your account."
      footer={
        <Link href="/sign-in" className={authLink}>
          Return to sign in
        </Link>
      }
    >
      <Suspense fallback={<Spinner />}>
        <ResetPasswordContent />
      </Suspense>
    </AuthCard>
  );
}
