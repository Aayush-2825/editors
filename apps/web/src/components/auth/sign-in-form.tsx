"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  AlertCircleIcon,
  ArrowRightIcon,
  CheckCircle2Icon,
  KeyRoundIcon,
  Link2Icon,
  MailIcon,
  RotateCwIcon,
  ShieldCheckIcon,
  SparklesIcon,
} from "lucide-react";
import { isInternalTenantRole, type AuthMethodsSummary } from "@repo/shared";
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Button,
  Checkbox,
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
  Input,
  InputOTP,
  RenderBar,
  Separator,
  Spinner,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  toast,
} from "@repo/ui";
import { authClient } from "@/lib/auth-client";
import { authErrorMessage } from "@/lib/auth-errors";
import { api, DEFAULT_AUTH_METHODS } from "@/lib/api-client";
import { buildWorkspaceOrigin, resolveHostContext } from "@/lib/tenant";
import { googleBrand } from "@/lib/design-tokens";

type AuthMethodTab = "password" | "email-otp" | "magic-link";
type SocialProvider = "google" | "github";

function sanitizeRedirectPath(raw: string | null | undefined): string {
  if (!raw) return "/";
  const trimmed = raw.trim();
  if (!trimmed.startsWith("/") || trimmed.startsWith("//")) {
    return "/";
  }
  return trimmed;
}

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
  return (
    <span className="text-xs font-normal text-tertiary-foreground">
      Last used
    </span>
  );
}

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
    if (typeof window !== "undefined") {
      window.dispatchEvent(new Event("codec:auth-success"));
    }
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
        const destPath = isInternalTenantRole(m.role) ? "/" : "/portal";
        const targetOrigin = buildWorkspaceOrigin(
          m.workspaceSlug,
          window.location.origin,
        );
        try {
          const { token } = await api.createAuthHandoff(m.workspaceSlug, destPath);
          window.location.href = `${targetOrigin}/api/v1/auth/handoff/consume?token=${encodeURIComponent(token)}`;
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

  const pulseWaveform = () => {
    if (typeof window !== "undefined") {
      window.dispatchEvent(new Event("codec:auth-typing"));
    }
  };

  const handleMethodChange = (value: string) => {
    const next = value as AuthMethodTab;
    setSelectedTab(next);
    setErrorMsg(null);
    if (typeof window !== "undefined") {
      window.dispatchEvent(new CustomEvent("codec:auth-grade", { detail: next }));
    }
  };

  const handleCredentialsSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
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
        toast("Two-factor verification required.");
        return;
      }

      toast.success(workspaceSlug ? "Signed in." : "Signed in to Codec Studio.");
      await navigateAfterAuth();
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : "Network error while signing in.",
      );
    } finally {
      setPending(false);
    }
  };

  const handleSendEmailOtp = async (e?: React.FormEvent) => {
    e?.preventDefault();
    const normalizedEmail = email.trim().toLowerCase();
    if (!normalizedEmail) return;

    setErrorMsg(null);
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
      toast.success("6-digit sign-in code sent to your inbox.");
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : "Unable to send OTP code.",
      );
    } finally {
      setPending(false);
    }
  };

  const handleVerifyEmailOtp = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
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
        toast("Two-factor verification required.");
        return;
      }

      toast.success(workspaceSlug ? "Signed in." : "Signed in to Codec Studio.");
      await navigateAfterAuth();
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : "Unable to verify email code.",
      );
    } finally {
      setPending(false);
    }
  };

  const handleSendMagicLink = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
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
      toast.success("Sign-in link sent.");
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : "Unable to send magic link.",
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
        err instanceof Error
          ? err.message
          : `Unable to continue with ${provider}.`,
      );
      setSocialPending(null);
    }
  };

  const handleVerifyTwoFactor = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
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

      toast.success("Two-factor verification complete.");
      await navigateAfterAuth();
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : "Two-factor verification failed.",
      );
    } finally {
      setPending(false);
    }
  };

  if (step === "two-factor") {
    return (
      <form onSubmit={handleVerifyTwoFactor} className="flex flex-col gap-5">
        <div className="flex items-center gap-2.5 text-sm font-medium text-foreground">
          <ShieldCheckIcon className="size-4 text-fg-secondary" />
          <span>Two-factor challenge for {email}</span>
        </div>

        {errorMsg ? (
          <Alert variant="destructive">
            <AlertCircleIcon />
            <AlertTitle>Verification failed</AlertTitle>
            <AlertDescription>{errorMsg}</AlertDescription>
          </Alert>
        ) : null}

        <Tabs
          value={twoFactorTab}
          onValueChange={(v) => setTwoFactorTab(v as "totp" | "backup")}
        >
          <TabsList className="w-full">
            <TabsTrigger value="totp" className="flex-1">
              Authenticator code
            </TabsTrigger>
            <TabsTrigger value="backup" className="flex-1">
              Backup code
            </TabsTrigger>
          </TabsList>

          <TabsContent value="totp" className="pt-2">
            <FieldGroup>
              <Field>
                <FieldLabel htmlFor="totp-code">6-digit TOTP code</FieldLabel>
                <InputOTP
                  id="totp-code"
                  value={totpCode}
                  onChange={setTotpCode}
                  autoFocus
                  disabled={pending}
                  aria-invalid={Boolean(errorMsg)}
                />
                <FieldDescription>
                  Enter the time-based code from your authenticator app.
                </FieldDescription>
              </Field>
            </FieldGroup>
          </TabsContent>

          <TabsContent value="backup" className="pt-2">
            <FieldGroup>
              <Field>
                <FieldLabel htmlFor="backup-code">Recovery backup code</FieldLabel>
                <Input
                  id="backup-code"
                  type="text"
                  placeholder="xxxx-xxxx"
                  value={backupCode}
                  onChange={(e) => setBackupCode(e.target.value)}
                  disabled={pending}
                  className="font-mono"
                />
                <FieldDescription>
                  Use one of your single-use backup codes generated during 2FA setup.
                </FieldDescription>
              </Field>
            </FieldGroup>
          </TabsContent>
        </Tabs>

        <Field orientation="horizontal">
          <Checkbox
            id="trust-device"
            checked={trustDevice}
            onCheckedChange={(checked) => setTrustDevice(Boolean(checked))}
          />
          <FieldLabel htmlFor="trust-device" className="font-normal">
            Trust this browser for 30 days
          </FieldLabel>
        </Field>

        <div className="flex flex-col gap-2">
          <Button
            type="submit"
            variant="brand"
            disabled={
              pending ||
              (twoFactorTab === "totp"
                ? totpCode.trim().length < 6
                : backupCode.trim().length < 4)
            }
          >
            {pending ? (
              <Spinner data-icon="inline-start" />
            ) : (
              <KeyRoundIcon data-icon="inline-start" />
            )}
            Verify &amp; continue
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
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

  return (
    <div className="flex flex-col gap-5">
      {errorMsg ? (
        <Alert variant="destructive">
          <AlertCircleIcon />
          <AlertTitle>Sign-in error</AlertTitle>
          <AlertDescription>{errorMsg}</AlertDescription>
        </Alert>
      ) : null}

      <Tabs value={authMethod} onValueChange={handleMethodChange}>
        <TabsList
          variant="playhead"
          aria-label="Sign-in method"
          className="gap-5"
        >
          <TabsTrigger variant="playhead" value="password">
            <KeyRoundIcon />
            <span>Password</span>
            {lastUsedMethod === "email" ? <LastUsedChip /> : null}
          </TabsTrigger>
          <TabsTrigger variant="playhead" value="email-otp">
            <MailIcon />
            <span>Email OTP</span>
            {lastUsedMethod === "email-otp" ? <LastUsedChip /> : null}
          </TabsTrigger>
          <TabsTrigger variant="playhead" value="magic-link">
            <Link2Icon />
            <span>Magic Link</span>
            {lastUsedMethod === "magic-link" ? <LastUsedChip /> : null}
          </TabsTrigger>
        </TabsList>

        <TabsContent value="password" className="pt-4">
          <form onSubmit={handleCredentialsSubmit} className="flex flex-col gap-5">
            <FieldGroup>
              <Field>
                <FieldLabel htmlFor="signin-email">Work email</FieldLabel>
                <Input
                  id="signin-email"
                  type="email"
                  autoComplete="email"
                  required
                  placeholder="editor@agency.studio"
                  value={email}
                  onChange={(e) => {
                    setEmail(e.target.value);
                    pulseWaveform();
                  }}
                  disabled={pending}
                />
              </Field>

              <Field>
                <div className="flex items-center justify-between gap-2">
                  <FieldLabel htmlFor="signin-password">Password</FieldLabel>
                  <Link
                    href="/forgot-password"
                    className="text-caption text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
                  >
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
                  onChange={(e) => {
                    setPassword(e.target.value);
                    pulseWaveform();
                  }}
                  disabled={pending}
                />
              </Field>

              <Field orientation="horizontal">
                <Checkbox
                  id="remember-me"
                  checked={rememberMe}
                  disabled={pending}
                  onCheckedChange={(checked) => setRememberMe(Boolean(checked))}
                />
                <FieldLabel htmlFor="remember-me" className="font-normal">
                  Remember me on this device
                </FieldLabel>
              </Field>
            </FieldGroup>

            <Button
              type="submit"
              variant="brand"
              size="lg"
              disabled={pending || !email.trim() || !password}
            >
              {pending ? (
                <RenderBar indeterminate label="Signing in" />
              ) : (
                <>
                  Sign in
                  <ArrowRightIcon data-icon="inline-end" />
                </>
              )}
            </Button>
          </form>
        </TabsContent>

        <TabsContent value="email-otp" className="pt-4">
          {!otpSent ? (
            <form onSubmit={handleSendEmailOtp} className="flex flex-col gap-5">
              <FieldGroup>
                <Field>
                  <FieldLabel htmlFor="otp-email">Work email</FieldLabel>
                  <Input
                    id="otp-email"
                    type="email"
                    autoComplete="email"
                    required
                    placeholder="editor@agency.studio"
                    value={email}
                    onChange={(e) => {
                      setEmail(e.target.value);
                      pulseWaveform();
                    }}
                    disabled={pending}
                  />
                  <FieldDescription>
                    We will email a 6-digit code to your account.
                  </FieldDescription>
                </Field>
              </FieldGroup>

              <Button
                type="submit"
                variant="brand"
                size="lg"
                disabled={pending || !email.trim()}
              >
                {pending ? (
                  <RenderBar indeterminate label="Sending code" />
                ) : (
                  <>
                    <MailIcon data-icon="inline-start" />
                    Send 6-digit code
                  </>
                )}
              </Button>
            </form>
          ) : (
            <form onSubmit={handleVerifyEmailOtp} className="flex flex-col gap-5">
              <div className="flex items-center justify-between gap-2 rounded-md border border-border bg-card px-3.5 py-2.5 text-xs">
                <span className="min-w-0 truncate text-muted-foreground">
                  Code sent to{" "}
                  <span className="font-mono text-foreground">{email.trim()}</span>
                </span>
                <button
                  type="button"
                  onClick={() => {
                    setOtpSent(false);
                    setOtpCode("");
                    setErrorMsg(null);
                  }}
                  className="shrink-0 cursor-pointer font-medium text-foreground underline-offset-4 hover:underline"
                >
                  Change
                </button>
              </div>

              <FieldGroup>
                <Field>
                  <FieldLabel htmlFor="email-otp-code">6-digit code</FieldLabel>
                  <InputOTP
                    id="email-otp-code"
                    value={otpCode}
                    onChange={setOtpCode}
                    autoFocus
                    disabled={pending}
                    aria-invalid={Boolean(errorMsg)}
                  />
                  <FieldDescription>
                    Enter the 6-digit code from your email.
                  </FieldDescription>
                </Field>
              </FieldGroup>

              <div className="flex flex-col gap-2">
                <Button
                  type="submit"
                  variant="brand"
                  size="lg"
                  disabled={pending || otpCode.trim().length < 6}
                >
                  {pending ? (
                    <>
                      <Spinner data-icon="inline-start" />
                      Verifying code...
                    </>
                  ) : (
                    <>
                      Verify &amp; sign in
                      <ArrowRightIcon data-icon="inline-end" />
                    </>
                  )}
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={pending}
                  onClick={() => void handleSendEmailOtp()}
                >
                  <RotateCwIcon data-icon="inline-start" />
                  Resend code
                </Button>
              </div>
            </form>
          )}
        </TabsContent>

        <TabsContent value="magic-link" className="pt-4">
          {magicLinkSent ? (
            <div className="flex flex-col gap-4 rounded-xl border border-border bg-card p-4">
              <div className="flex items-start gap-3">
                <span className="flex size-8 shrink-0 items-center justify-center rounded-md bg-studio-success/15 text-studio-success">
                  <CheckCircle2Icon className="size-4" />
                </span>
                <div className="flex min-w-0 flex-col gap-1">
                  <p className="text-sm font-medium text-foreground">
                    Check your inbox
                  </p>
                  <p className="text-xs leading-relaxed text-muted-foreground">
                    If an account exists for{" "}
                    <span className="font-mono text-foreground">
                      {email.trim().toLowerCase()}
                    </span>
                    , a sign-in link has been sent.
                  </p>
                </div>
              </div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => {
                  setMagicLinkSent(false);
                  setErrorMsg(null);
                }}
              >
                Send another link
              </Button>
            </div>
          ) : (
            <form onSubmit={handleSendMagicLink} className="flex flex-col gap-5">
              <FieldGroup>
                <Field>
                  <FieldLabel htmlFor="magic-email">Work email</FieldLabel>
                  <Input
                    id="magic-email"
                    type="email"
                    autoComplete="email"
                    required
                    placeholder="editor@agency.studio"
                    value={email}
                    onChange={(e) => {
                      setEmail(e.target.value);
                      pulseWaveform();
                    }}
                    disabled={pending}
                  />
                  <FieldDescription>
                    We will email a sign-in link to your account.
                  </FieldDescription>
                </Field>
              </FieldGroup>

              <Button
                type="submit"
                variant="brand"
                size="lg"
                disabled={pending || !email.trim()}
              >
                {pending ? (
                  <RenderBar indeterminate label="Sending link" />
                ) : (
                  <>
                    <SparklesIcon data-icon="inline-start" />
                    Send magic link
                  </>
                )}
              </Button>
            </form>
          )}
        </TabsContent>
      </Tabs>

      {hasSocial ? (
        <div className="flex flex-col gap-3">
          <div className="flex items-center gap-3">
            <Separator className="flex-1" />
            <span className="text-xs text-tertiary-foreground">
              Or continue with
            </span>
            <Separator className="flex-1" />
          </div>

          <div className="flex flex-col gap-2">
            {showGoogle ? (
              <Button
                type="button"
                variant="outline"
                size="lg"
                disabled={pending || socialPending !== null}
                onClick={() => void handleSocialSignIn("google")}
                className="justify-center gap-2"
              >
                {socialPending === "google" ? (
                  <Spinner data-icon="inline-start" />
                ) : (
                  <GoogleMark />
                )}
                <span>Continue with Google</span>
                {lastUsedMethod === "google" ? <LastUsedChip /> : null}
              </Button>
            ) : null}

            {showGitHub ? (
              <Button
                type="button"
                variant="outline"
                size="lg"
                disabled={pending || socialPending !== null}
                onClick={() => void handleSocialSignIn("github")}
                className="justify-center gap-2"
              >
                {socialPending === "github" ? (
                  <Spinner data-icon="inline-start" />
                ) : (
                  <GitHubMark />
                )}
                <span>Continue with GitHub</span>
                {lastUsedMethod === "github" ? <LastUsedChip /> : null}
              </Button>
            ) : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}
