"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { isInternalTenantRole, type AuthMethodsSummary } from "@repo/shared";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Spinner } from "@/components/ui/spinner";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useToast } from "@/components/ui/toast";
import { AuthError, AuthFieldError, authFieldProps, AuthNotice, authAction, authLink } from "@/components/auth/auth-parts";
import { authClient } from "@/lib/auth-client";
import { authErrorMessage, sanitizeRedirectPath } from "@/lib/auth-errors";
import { api, DEFAULT_AUTH_METHODS } from "@/lib/api-client";
import { openWorkspaceWithSession } from "@/lib/auth-handoff";
import { resolveHostContext } from "@/lib/tenant";
import { googleBrand } from "@/lib/design-tokens";
import { errorCopy } from "@/lib/reason-copy";
import { emailProblem, useFieldErrors } from "@/lib/use-field-errors";
import { CodecArt } from "@/components/icons/codec-art";

type AuthMethodTab = "password" | "email-otp" | "magic-link";
type SocialProvider = "google" | "github";

function GoogleMark() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      className="size-4 shrink-0"
      fill="none"
    >
      <path
        d="M21.8 12.23c0-.68-.06-1.36-.19-2.02H12v3.83h5.5a4.7 4.7 0 0 1-2.04 3.09v2.56h3.3c1.93-1.78 3.04-4.4 3.04-7.46Z"
        fill={googleBrand.blue}
      />
      <path
        d="M12 22c2.75 0 5.07-.91 6.76-2.46l-3.3-2.56c-.91.61-2.09.98-3.46.98-2.66 0-4.91-1.79-5.71-4.21H2.88v2.64A10 10 0 0 0 12 22Z"
        fill={googleBrand.green}
      />
      <path
        d="M6.29 13.75A6.01 6.01 0 0 1 5.97 12c0-.61.11-1.2.32-1.75V7.61H2.88a10 10 0 0 0 0 8.78l3.41-2.64Z"
        fill={googleBrand.yellow}
      />
      <path
        d="M12 6.04c1.5 0 2.84.52 3.9 1.52l2.92-2.92C17.06 2.99 14.75 2 12 2a10 10 0 0 0-9.12 5.61l3.41 2.64c.8-2.42 3.05-4.21 5.71-4.21Z"
        fill={googleBrand.red}
      />
    </svg>
  );
}

function GitHubMark() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      className="size-4 shrink-0 fill-current"
    >
      <path
        fillRule="evenodd"
        clipRule="evenodd"
        d="M12 2C6.48 2 2 6.59 2 12.25c0 4.53 2.87 8.37 6.84 9.73.5.09.68-.22.68-.49 0-.24-.01-1.05-.01-1.91-2.78.62-3.37-1.2-3.37-1.2-.46-1.18-1.11-1.5-1.11-1.5-.91-.64.07-.62.07-.62 1 .07 1.53 1.05 1.53 1.05.9 1.57 2.35 1.12 2.92.85.09-.66.35-1.12.64-1.38-2.22-.26-4.56-1.14-4.56-5.07 0-1.12.39-2.03 1.03-2.75-.1-.26-.45-1.31.1-2.73 0 0 .84-.27 2.75 1.05A9.38 9.38 0 0 1 12 6.95c.85 0 1.71.12 2.51.35 1.91-1.32 2.75-1.05 2.75-1.05.55 1.42.2 2.47.1 2.73.64.72 1.03 1.63 1.03 2.75 0 3.94-2.34 4.8-4.57 5.06.36.32.68.94.68 1.9 0 1.37-.01 2.48-.01 2.82 0 .27.18.59.69.49A10.26 10.26 0 0 0 22 12.25C22 6.59 17.52 2 12 2Z"
      />
    </svg>
  );
}

function LastUsedChip() {
  return <span className="text-caption text-fg-muted">Last used</span>;
}

/** Digits only, six of them: what the emailed and authenticator codes are. */
function toCode(value: string): string {
  return value.replace(/\D/g, "").slice(0, 6);
}

function CodeInput({
  id,
  value,
  onChange,
  disabled,
  error,
  formErrorId,
}: {
  id: string;
  value: string;
  onChange: (value: string) => void;
  disabled: boolean;
  /** Why it was not sent. */
  error?: string | null;
  /** The form's own error, while the code that was sent is the wrong one. */
  formErrorId?: string;
}) {
  const said = authFieldProps(id, error, `${id}-hint`);
  return (
    <>
      <Input
        id={id}
        inputMode="numeric"
        autoComplete="one-time-code"
        autoFocus
        value={value}
        onChange={(e) => onChange(toCode(e.target.value))}
        disabled={disabled}
        {...(formErrorId ? { "aria-invalid": true, "aria-describedby": `${formErrorId} ${id}-hint` } : said)}
        className="text-center font-mono tracking-widest"
      />
      <AuthFieldError id={id} error={error} />
    </>
  );
}

const hint = "text-caption text-fg-muted";
const field = "flex flex-col gap-1.5";
const form = "flex flex-col gap-4";
const tab = "h-auto min-h-10 flex-1 flex-col justify-center gap-0 rounded-tile px-2 py-1 pointer-coarse:min-h-11";

function emptySubscribe() {
  return () => {};
}

function readLastUsedLoginMethodClient(): string | null {
  try {
    return authClient.getLastUsedLoginMethod();
  } catch {
    return null;
  }
}

export interface SignInFormProps {
  workspaceSlug?: string | null;
  redirectTo?: string | null;
  defaultEmail?: string;
  initialError?: string | null;
}

export function SignInForm({
  workspaceSlug,
  redirectTo,
  defaultEmail = "",
  initialError = null,
}: SignInFormProps) {
  const router = useRouter();
  const { push: notify } = useToast();
  const [step, setStep] = React.useState<"credentials" | "two-factor">(
    "credentials",
  );
  const lastUsedMethod = React.useSyncExternalStore(
    emptySubscribe,
    readLastUsedLoginMethodClient,
    () => null,
  );
  const [selectedTab, setSelectedTab] = React.useState<AuthMethodTab | null>(
    null,
  );
  const [methods, setMethods] =
    React.useState<AuthMethodsSummary>(DEFAULT_AUTH_METHODS);

  const defaultAuthMethod: AuthMethodTab =
    lastUsedMethod === "email-otp"
      ? "email-otp"
      : lastUsedMethod === "magic-link"
        ? "magic-link"
        : "password";
  const authMethod = selectedTab ?? defaultAuthMethod;

  const [email, setEmail] = React.useState(defaultEmail);
  const [password, setPassword] = React.useState("");
  const [rememberMe, setRememberMe] = React.useState(true);

  const [otpSent, setOtpSent] = React.useState(false);
  const [otpCode, setOtpCode] = React.useState("");
  const [magicLinkSent, setMagicLinkSent] = React.useState(false);
  const [socialPending, setSocialPending] =
    React.useState<SocialProvider | null>(null);

  const [totpCode, setTotpCode] = React.useState("");
  const [backupCode, setBackupCode] = React.useState("");
  const [trustDevice, setTrustDevice] = React.useState(true);
  const [twoFactorTab, setTwoFactorTab] = React.useState<"totp" | "backup">(
    "totp",
  );
  const [errorMsg, setErrorMsg] = React.useState<string | null>(initialError);
  const [pending, setPending] = React.useState(false);

  React.useEffect(() => {
    let active = true;

    void api.getAuthMethods().then((summary) => {
      if (active) {
        setMethods(summary);
      }
    });

    return () => {
      active = false;
    };
  }, []);

  const navigateAfterAuth = React.useCallback(async () => {
    if (redirectTo) {
      router.push(sanitizeRedirectPath(redirectTo));
      router.refresh();
      return;
    }

    try {
      const hostCtx = resolveHostContext(window.location.host);
      if (hostCtx.mode === "tenant" && hostCtx.slug) {
        const current = await api.getCurrentWorkspace(hostCtx.slug);
        if (current.actor.role && isInternalTenantRole(current.actor.role)) {
          router.push("/");
        } else {
          router.push("/portal");
        }
        router.refresh();
        return;
      }

      const me = await api.getMe();
      if (me.user.isPlatformAdmin) {
        router.push("/admin");
      } else if (me.memberships.length === 1 && me.memberships[0]) {
        const m = me.memberships[0];
        try {
          await openWorkspaceWithSession(m.workspaceSlug, isInternalTenantRole(m.role) ? "/" : "/portal");
          return;
        } catch {
          router.push("/auth/workspaces");
        }
      } else {
        router.push("/auth/workspaces");
      }
      router.refresh();
    } catch {
      const fallbackPath =
        resolveHostContext(window.location.host).mode === "control-plane"
          ? "/auth/workspaces"
          : "/";
      router.push(fallbackPath);
      router.refresh();
    }
  }, [redirectTo, router]);

  const emailForm = useFieldErrors({ email: emailProblem(email) });
  const passwordForm = useFieldErrors({ email: emailProblem(email), password: password ? null : "Enter your password." });
  const codeForm = useFieldErrors({ code: otpCode.length === 6 ? null : "Enter the 6 digits from the email." });
  const secondStep = useFieldErrors(
    twoFactorTab === "totp"
      ? { code: totpCode.length === 6 ? null : "Enter the 6 digits from your authenticator app." }
      : { code: backupCode.trim().length >= 4 ? null : "Enter one of your backup codes." },
  );

  const handleMethodChange = (value: string) => {
    setSelectedTab(value as AuthMethodTab);
    emailForm.reset();
    passwordForm.reset();
    setErrorMsg(null);
  };

  const handleCredentialsSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setErrorMsg(null);
    if (!passwordForm.check(e.currentTarget)) return;
    setPending(true);

    try {
      const res = await authClient.signIn.email({
        email: email.trim().toLowerCase(),
        password,
        rememberMe,
      });

      if (res.error) {
        setErrorMsg(
          authErrorMessage(res.error, "Unable to sign in. Check your credentials."),
        );
        return;
      }

      const data = res.data as { twoFactorRedirect?: boolean } | null;
      if (data?.twoFactorRedirect) {
        setStep("two-factor");
        notify({ message: "Two-factor verification required.", tone: "info" });
        return;
      }

      notify({ message: workspaceSlug ? "Signed in." : "Signed in to Codec Studio.", tone: "success" });
      await navigateAfterAuth();
    } catch (err) {
      setErrorMsg(
        errorCopy(err, "Network error while signing in."),
      );
    } finally {
      setPending(false);
    }
  };

  const handleSendEmailOtp = async (e?: React.FormEvent<HTMLFormElement>) => {
    e?.preventDefault();
    const normalizedEmail = email.trim().toLowerCase();
    setErrorMsg(null);
    if (e && !emailForm.check(e.currentTarget)) return;

    codeForm.reset();
    setPending(true);

    try {
      const res = await authClient.emailOtp.sendVerificationOtp({
        email: normalizedEmail,
        type: "sign-in",
      });

      if (res.error) {
        setErrorMsg(
          authErrorMessage(res.error, "Could not send the sign-in code. Try again."),
        );
        return;
      }

      setOtpSent(true);
      setOtpCode("");
      notify({ message: "6-digit sign-in code sent to your inbox.", tone: "success" });
    } catch (err) {
      setErrorMsg(
        errorCopy(err, "Unable to send OTP code."),
      );
    } finally {
      setPending(false);
    }
  };

  const handleVerifyEmailOtp = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setErrorMsg(null);
    if (!codeForm.check(e.currentTarget)) return;
    setPending(true);

    try {
      const res = await authClient.signIn.emailOtp({
        email: email.trim().toLowerCase(),
        otp: otpCode.trim(),
      });

      if (res.error) {
        setErrorMsg(
          authErrorMessage(res.error, "Invalid or expired 6-digit email code."),
        );
        return;
      }

      const data = res.data as { twoFactorRedirect?: boolean } | null;
      if (data?.twoFactorRedirect) {
        setStep("two-factor");
        notify({ message: "Two-factor verification required.", tone: "info" });
        return;
      }

      notify({ message: workspaceSlug ? "Signed in." : "Signed in to Codec Studio.", tone: "success" });
      await navigateAfterAuth();
    } catch (err) {
      setErrorMsg(
        errorCopy(err, "Unable to verify email code."),
      );
    } finally {
      setPending(false);
    }
  };

  const handleSendMagicLink = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setErrorMsg(null);
    if (!emailForm.check(e.currentTarget)) return;
    setPending(true);

    try {
      const normalizedEmail = email.trim().toLowerCase();
      const hostCtx = resolveHostContext(window.location.host);
      const defaultDest =
        !workspaceSlug && hostCtx.mode === "control-plane"
          ? "/auth/workspaces"
          : "/";
      const targetPath = redirectTo
        ? sanitizeRedirectPath(redirectTo)
        : defaultDest;
      const callbackURL = `${window.location.origin}${targetPath}`;
      const errorParams = new URLSearchParams({ kind: "magic-link" });
      if (normalizedEmail) {
        errorParams.set("email", normalizedEmail);
      }
      if (redirectTo) {
        const safeRedirect = sanitizeRedirectPath(redirectTo);
        if (safeRedirect !== "/") {
          errorParams.set("redirect", safeRedirect);
        }
      }
      const errorCallbackURL = `${window.location.origin}/auth/link-expired?${errorParams.toString()}`;

      const res = await authClient.signIn.magicLink({
        email: normalizedEmail,
        callbackURL,
        errorCallbackURL,
      });

      if (res.error) {
        setErrorMsg(
          authErrorMessage(res.error, "Could not send the sign-in link. Try again."),
        );
        return;
      }

      setMagicLinkSent(true);
      notify({ message: "Sign-in link sent.", tone: "success" });
    } catch (err) {
      setErrorMsg(
        errorCopy(err, "Unable to send magic link."),
      );
    } finally {
      setPending(false);
    }
  };

  const handleSocialSignIn = async (provider: SocialProvider) => {
    setErrorMsg(null);
    setSocialPending(provider);

    try {
      const hostCtx = resolveHostContext(window.location.host);
      const defaultDest =
        !workspaceSlug && hostCtx.mode === "control-plane"
          ? "/auth/workspaces"
          : "/";
      const callbackURL = `${window.location.origin}${
        redirectTo ? sanitizeRedirectPath(redirectTo) : defaultDest
      }`;
      const errorCallbackURL = `${window.location.origin}/sign-in?error=social_auth_failed`;
      const res = await authClient.signIn.social({
        provider,
        callbackURL,
        errorCallbackURL,
      });

      if (res.error) {
        setErrorMsg(
          authErrorMessage(res.error, `Unable to continue with ${provider}.`),
        );
        setSocialPending(null);
      }
    } catch (err) {
      setErrorMsg(
        errorCopy(err, `Unable to continue with ${provider}.`),
      );
      setSocialPending(null);
    }
  };

  const handleVerifyTwoFactor = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setErrorMsg(null);
    if (!secondStep.check(e.currentTarget)) return;
    setPending(true);

    try {
      if (twoFactorTab === "totp") {
        const res = await authClient.twoFactor.verifyTotp({
          code: totpCode.trim(),
          trustDevice,
        });
        if (res.error) {
          setErrorMsg(authErrorMessage(res.error, "Invalid 6-digit authenticator code."));
          return;
        }
      } else {
        const res = await authClient.twoFactor.verifyBackupCode({
          code: backupCode.trim(),
          trustDevice,
        });
        if (res.error) {
          setErrorMsg(authErrorMessage(res.error, "Invalid backup recovery code."));
          return;
        }
      }

      notify({ message: "Two-factor verification complete.", tone: "success" });
      await navigateAfterAuth();
    } catch (err) {
      setErrorMsg(
        errorCopy(err, "Two-factor verification failed."),
      );
    } finally {
      setPending(false);
    }
  };

  if (step === "two-factor") {
    return (
      <form noValidate onSubmit={handleVerifyTwoFactor} className={form}>
        <p className="font-semibold break-words">Two-factor challenge for {email}</p>

        <AuthError id="two-factor-error" title="Verification failed" message={errorMsg} />

        <Tabs
          value={twoFactorTab}
          onValueChange={(v) => {
            setTwoFactorTab(v as "totp" | "backup");
            secondStep.reset();
            setErrorMsg(null);
          }}
        >
          <TabsList aria-label="Verification method" className="flex w-full">
            <TabsTrigger value="totp" className="flex-1 px-2 pointer-coarse:h-11">
              Authenticator code
            </TabsTrigger>
            <TabsTrigger value="backup" className="flex-1 px-2 pointer-coarse:h-11">
              Backup code
            </TabsTrigger>
          </TabsList>

          <TabsContent value="totp" className={field}>
            <Label htmlFor="totp-code">6-digit TOTP code</Label>
            <CodeInput
              id="totp-code"
              value={totpCode}
              onChange={setTotpCode}
              disabled={pending}
              error={secondStep.errors.code}
              formErrorId={errorMsg ? "two-factor-error" : undefined}
            />
            <p id="totp-code-hint" className={hint}>
              Enter the time-based code from your authenticator app.
            </p>
          </TabsContent>

          <TabsContent value="backup" className={field}>
            <Label htmlFor="backup-code">Recovery backup code</Label>
            <Input
              id="backup-code"
              autoComplete="one-time-code"
              placeholder="xxxx-xxxx"
              value={backupCode}
              onChange={(e) => setBackupCode(e.target.value)}
              disabled={pending}
              {...(errorMsg
                ? { "aria-invalid": true, "aria-describedby": "two-factor-error backup-code-hint" }
                : authFieldProps("backup-code", secondStep.errors.code, "backup-code-hint"))}
              className="font-mono"
            />
            <AuthFieldError id="backup-code" error={secondStep.errors.code} />
            <p id="backup-code-hint" className={hint}>
              Use one of your single-use backup codes generated during 2FA setup.
            </p>
          </TabsContent>
        </Tabs>

        <div className="flex items-center gap-2 pointer-coarse:min-h-11">
          <Checkbox
            id="trust-device"
            checked={trustDevice}
            onCheckedChange={(checked) => setTrustDevice(Boolean(checked))}
          />
          <Label htmlFor="trust-device" className="font-normal">
            Trust this browser for 30 days
          </Label>
        </div>

        <div className="flex flex-col gap-2">
          <Button
            type="submit"
            variant="primary"
            inert={pending}
            className={authAction}
          >
            {pending ? <Spinner /> : null}
            Verify &amp; continue
          </Button>
          <Button
            variant="ghost"
            className={authAction}
            onClick={() => {
              setStep("credentials");
              setErrorMsg(null);
            }}
          >
            Use a different account
          </Button>
        </div>
      </form>
    );
  }

  const showGoogle = methods.social.google;
  const showGitHub = methods.social.github;
  const hasSocial = showGoogle || showGitHub;
  const normalizedEmail = email.trim().toLowerCase();

  const emailField = (id: string, error: string | null | undefined, hintId?: string) => (
    <div className={field}>
      <Label htmlFor={id}>Work email</Label>
      <Input
        id={id}
        type="email"
        autoComplete="email"
        required
        placeholder="editor@agency.studio"
        value={email}
        onChange={(e) => setEmail(e.target.value)}
        disabled={pending}
        {...authFieldProps(id, error, hintId)}
      />
      <AuthFieldError id={id} error={error} />
    </div>
  );

  return (
    <div className="flex flex-col gap-4">
      <AuthError id="signin-error" title="Sign-in error" message={errorMsg} />

      <Tabs value={authMethod} onValueChange={handleMethodChange}>
        <TabsList aria-label="Sign-in method" className="flex w-full items-stretch rounded-well">
          <TabsTrigger value="password" className={tab}>
            <span>Password</span>
            {lastUsedMethod === "email" ? <LastUsedChip /> : null}
          </TabsTrigger>
          <TabsTrigger value="email-otp" className={tab}>
            <span>Email OTP</span>
            {lastUsedMethod === "email-otp" ? <LastUsedChip /> : null}
          </TabsTrigger>
          <TabsTrigger value="magic-link" className={tab}>
            <span>Magic Link</span>
            {lastUsedMethod === "magic-link" ? <LastUsedChip /> : null}
          </TabsTrigger>
        </TabsList>

        <TabsContent value="password">
          <form noValidate onSubmit={handleCredentialsSubmit} className={form}>
            {emailField("signin-email", passwordForm.errors.email)}

            <div className={field}>
              <div className="flex items-center justify-between gap-2">
                <Label htmlFor="signin-password">Password</Label>
                <Link href="/forgot-password" className={`${authLink} text-caption`}>
                  Forgot password?
                </Link>
              </div>
              <Input
                id="signin-password"
                type="password"
                autoComplete="current-password"
                required
                placeholder="Minimum 12 characters"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                disabled={pending}
                {...authFieldProps("signin-password", passwordForm.errors.password)}
              />
              <AuthFieldError id="signin-password" error={passwordForm.errors.password} />
            </div>

            <div className="flex items-center gap-2 pointer-coarse:min-h-11">
              <Checkbox
                id="remember-me"
                checked={rememberMe}
                disabled={pending}
                onCheckedChange={(checked) => setRememberMe(Boolean(checked))}
              />
              <Label htmlFor="remember-me" className="font-normal">
                Remember me on this device
              </Label>
            </div>

            <Button
              type="submit"
              variant="primary"
              inert={pending}
              className={authAction}
            >
              {pending ? (
                <>
                  <Spinner />
                  Signing in
                </>
              ) : (
                "Sign in"
              )}
            </Button>
          </form>
        </TabsContent>

        <TabsContent value="email-otp">
          {!otpSent ? (
            <form noValidate onSubmit={handleSendEmailOtp} className={form}>
              {emailField("otp-email", emailForm.errors.email, "otp-email-hint")}
              <p id="otp-email-hint" className={hint}>
                We will email a 6-digit code to your account.
              </p>
              <Button
                type="submit"
                variant="primary"
                inert={pending}
                className={authAction}
              >
                {pending ? (
                  <>
                    <Spinner />
                    Sending code
                  </>
                ) : (
                  "Send 6-digit code"
                )}
              </Button>
            </form>
          ) : (
            <form noValidate onSubmit={handleVerifyEmailOtp} className={form}>
              <div className="flex items-center justify-between gap-2 rounded-tile bg-raised px-3 py-2 text-body-sm">
                <span className="min-w-0 truncate text-fg-secondary">
                  Code sent to <span className="text-fg-primary">{email.trim()}</span>
                </span>
                <Button
                  variant="ghost"
                  size="sm"
                  className="pointer-coarse:min-h-11"
                  onClick={() => {
                    setOtpSent(false);
                    setOtpCode("");
                    setErrorMsg(null);
                  }}
                >
                  Change
                </Button>
              </div>

              <div className={field}>
                <Label htmlFor="email-otp-code">6-digit code</Label>
                <CodeInput
                  id="email-otp-code"
                  value={otpCode}
                  onChange={setOtpCode}
                  disabled={pending}
                  error={codeForm.errors.code}
                  formErrorId={errorMsg ? "signin-error" : undefined}
                />
                <p id="email-otp-code-hint" className={hint}>
                  Enter the 6-digit code from your email.
                </p>
              </div>

              <div className="flex flex-col gap-2">
                <Button
                  type="submit"
                  variant="primary"
                  inert={pending}
                  className={authAction}
                >
                  {pending ? (
                    <>
                      <Spinner />
                      Verifying code...
                    </>
                  ) : (
                    "Verify & sign in"
                  )}
                </Button>
                <Button
                  variant="ghost"
                  inert={pending}
                  className={authAction}
                  onClick={() => void handleSendEmailOtp()}
                >
                  Resend code
                </Button>
              </div>
            </form>
          )}
        </TabsContent>

        <TabsContent value="magic-link">
          {magicLinkSent ? (
            <div className={form}>
              <CodecArt name="emblem-envelope" className="mx-auto" />
              <AuthNotice tone="success" title="Check your inbox">
                If an account exists for {normalizedEmail}, a sign-in link has been sent.
              </AuthNotice>
              <Button
                className={authAction}
                onClick={() => {
                  setMagicLinkSent(false);
                  setErrorMsg(null);
                }}
              >
                Send another link
              </Button>
            </div>
          ) : (
            <form noValidate onSubmit={handleSendMagicLink} className={form}>
              {emailField("magic-email", emailForm.errors.email, "magic-email-hint")}
              <p id="magic-email-hint" className={hint}>
                We will email a sign-in link to your account.
              </p>
              <Button
                type="submit"
                variant="primary"
                inert={pending}
                className={authAction}
              >
                {pending ? (
                  <>
                    <Spinner />
                    Sending link
                  </>
                ) : (
                  "Send magic link"
                )}
              </Button>
            </form>
          )}
        </TabsContent>
      </Tabs>

      {hasSocial ? (
        <div className="flex flex-col gap-2">
          <div className="flex items-center gap-3">
            <span aria-hidden="true" className="h-px flex-1 bg-subtle" />
            <span className="text-caption text-fg-muted">Or continue with</span>
            <span aria-hidden="true" className="h-px flex-1 bg-subtle" />
          </div>

          {showGoogle ? (
            <Button
              inert={pending || socialPending !== null}
              className={authAction}
              onClick={() => void handleSocialSignIn("google")}
            >
              {socialPending === "google" ? <Spinner /> : <GoogleMark />}
              <span>Continue with Google</span>
              {lastUsedMethod === "google" ? <LastUsedChip /> : null}
            </Button>
          ) : null}

          {showGitHub ? (
            <Button
              inert={pending || socialPending !== null}
              className={authAction}
              onClick={() => void handleSocialSignIn("github")}
            >
              {socialPending === "github" ? <Spinner /> : <GitHubMark />}
              <span>Continue with GitHub</span>
              {lastUsedMethod === "github" ? <LastUsedChip /> : null}
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
