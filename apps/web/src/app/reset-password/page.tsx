"use client";

import * as React from "react";
import { Suspense } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { AlertCircleIcon, CheckCircle2Icon, KeyRoundIcon } from "lucide-react";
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

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);

    if (newPassword.length < 12) {
      setErrorMsg("Password must be at least 12 characters long.");
      return;
    }
    if (newPassword !== confirmPassword) {
      setErrorMsg("Passwords do not match.");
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
      toast.success("Password updated. Your previous sessions were signed out.");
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
      <div className="flex flex-col gap-4">
        <Alert variant="success">
          <CheckCircle2Icon />
          <AlertTitle>Password updated</AlertTitle>
          <AlertDescription>
            Password updated. Your previous sessions were signed out.
          </AlertDescription>
        </Alert>
        <Button variant="brand" size="lg" asChild>
          <Link href="/sign-in">Continue to sign in</Link>
        </Button>
      </div>
    );
  }

  return (
    <form onSubmit={handleSubmit} className="flex flex-col gap-5">
      {errorMsg ? (
        <Alert variant="destructive">
          <AlertCircleIcon />
          <AlertTitle>Unable to reset password</AlertTitle>
          <AlertDescription>{errorMsg}</AlertDescription>
        </Alert>
      ) : null}

      <FieldGroup>
        <Field data-invalid={newPassword.length > 0 && newPassword.length < 12}>
          <FieldLabel htmlFor="new-password">New password</FieldLabel>
          <Input
            id="new-password"
            type="password"
            autoComplete="new-password"
            required
            minLength={12}
            placeholder="Minimum 12 characters"
            value={newPassword}
            onChange={(e) => setNewPassword(e.target.value)}
            aria-invalid={newPassword.length > 0 && newPassword.length < 12}
            disabled={pending}
          />
          <FieldDescription>
            Studio security policy requires at least 12 characters.
          </FieldDescription>
        </Field>

        <Field data-invalid={confirmPassword.length > 0 && confirmPassword !== newPassword}>
          <FieldLabel htmlFor="confirm-password">Confirm password</FieldLabel>
          <Input
            id="confirm-password"
            type="password"
            autoComplete="new-password"
            required
            value={confirmPassword}
            onChange={(e) => setConfirmPassword(e.target.value)}
            aria-invalid={confirmPassword.length > 0 && confirmPassword !== newPassword}
            disabled={pending}
          />
        </Field>
      </FieldGroup>

      <Button type="submit" disabled={pending || !token || newPassword.length < 12}>
        {pending ? (
          <>
            <Spinner data-icon="inline-start" />
            Updating password...
          </>
        ) : (
          <>
            <KeyRoundIcon data-icon="inline-start" />
            Set new password
          </>
        )}
      </Button>
    </form>
  );
}

export default function ResetPasswordPage() {
  return (
    <AuthFrame
      title="Set a new password"
      subtitle="Choose a strong password of at least 12 characters for your account."
      footer={
        <Link
          href="/sign-in"
          className="text-primary underline-offset-4 hover:underline"
        >
          Return to sign in
        </Link>
      }
    >
      <Suspense fallback={<Spinner />}>
        <ResetPasswordContent />
      </Suspense>
    </AuthFrame>
  );
}
