"use client";

import * as React from "react";
import { Suspense } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import {
  AlertCircleIcon,
  ArrowRightIcon,
  CheckCircle2Icon,
  MailCheckIcon,
  MailOpenIcon,
} from "lucide-react";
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
  RoleBadge,
  Spinner,
  StatusBadge,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  toast,
} from "@repo/ui";
import { AuthFrame } from "@/components/auth/auth-frame";
import { api, ApiClientError, type PublicInvitationDetail } from "@/lib/api-client";
import { authClient, hasActiveSession } from "@/lib/auth-client";
import { authErrorMessage, invitationErrorMessage } from "@/lib/auth-errors";
import { buildWorkspaceOrigin, resolveHostContext } from "@/lib/tenant";

interface JoinedWorkspace {
  workspaceSlug: string;
  workspaceName: string;
  role: PublicInvitationDetail["role"];
}

function AcceptInviteContent() {
  const searchParams = useSearchParams();
  const router = useRouter();
  const initialId = searchParams.get("id") ?? "";
  // Better Auth appends `error` when an emailed verification link is rejected.
  const linkError = searchParams.get("error");

  const [inviteIdInput, setInviteIdInput] = React.useState(initialId);
  const [invite, setInvite] = React.useState<PublicInvitationDetail | null>(null);
  const [signedInEmail, setSignedInEmail] = React.useState<string | null>(null);
  const [needsVerification, setNeedsVerification] = React.useState(false);
  // Sign-up does not sign in (A9): the emailed link does, in this browser.
  const [awaitingVerification, setAwaitingVerification] = React.useState(false);
  const [loading, setLoading] = React.useState(Boolean(initialId));
  const [submitting, setSubmitting] = React.useState(false);
  const [errorMsg, setErrorMsg] = React.useState<string | null>(null);

  const [modeTab, setModeTab] = React.useState<"register" | "sign-in">("register");
  const [name, setName] = React.useState("");
  const [password, setPassword] = React.useState("");
  const [consentAccepted, setConsentAccepted] = React.useState(true);

  const fetchInviteAndSession = React.useCallback(async (targetId: string) => {
    const [inviteRes, signedIn] = await Promise.all([
      Promise.allSettled([api.getInvitation(targetId.trim())]).then(
        ([res]) => res!,
      ),
      hasActiveSession(),
    ]);
    const meRes: PromiseSettledResult<Awaited<ReturnType<typeof api.getMe>>> =
      signedIn
        ? await Promise.allSettled([api.getMe()]).then(([res]) => res!)
        : { status: "rejected", reason: new Error("Not signed in") };
    return { inviteRes, meRes };
  }, []);

  const applyInviteResult = React.useCallback(
    ({
      inviteRes,
      meRes,
    }: Awaited<ReturnType<typeof fetchInviteAndSession>>) => {
      if (inviteRes.status === "fulfilled") {
        const loadedInvite = inviteRes.value.invitation;
        const currentCtx = resolveHostContext(window.location.host);
        if (
          loadedInvite.workspaceSlug &&
          (currentCtx.mode !== "tenant" ||
            currentCtx.slug !== loadedInvite.workspaceSlug)
        ) {
          const targetOrigin = buildWorkspaceOrigin(
            loadedInvite.workspaceSlug,
            window.location.origin,
          );
          window.location.replace(
            `${targetOrigin}/accept-invite?id=${encodeURIComponent(loadedInvite.id)}`,
          );
          return;
        }
        setInvite(loadedInvite);
        setErrorMsg(null);
      } else {
        setInvite(null);
        // The API shows only invitations that can still be accepted; any
        // other (canceled, used, expired, unknown) is the same 404.
        const gone =
          inviteRes.reason instanceof ApiClientError && inviteRes.reason.status === 404;
        setErrorMsg(
          gone
            ? "This invitation link is no longer valid. Ask your studio to resend the invitation."
            : inviteRes.reason instanceof Error
              ? inviteRes.reason.message
              : "Could not load the invitation. Try again.",
        );
      }

      if (meRes.status === "fulfilled") {
        setSignedInEmail(meRes.value.user.email);
        setNeedsVerification(!meRes.value.user.emailVerified);
      } else {
        setSignedInEmail(null);
      }
      setLoading(false);
    },
    [],
  );

  const loadInviteAndSession = React.useCallback(
    async (targetId: string) => {
      if (!targetId.trim()) return;
      setLoading(true);
      setErrorMsg(null);
      const res = await fetchInviteAndSession(targetId);
      applyInviteResult(res);
    },
    [applyInviteResult, fetchInviteAndSession],
  );

  React.useEffect(() => {
    if (!initialId) return;
    let active = true;
    void fetchInviteAndSession(initialId).then((res) => {
      if (active) applyInviteResult(res);
    });
    return () => {
      active = false;
    };
  }, [initialId, fetchInviteAndSession, applyInviteResult]);

  const finishAndRedirect = async (invitationId: string) => {
    if (consentAccepted) {
      await api
        .recordConsent({
          consentType: "dpdp_processing",
          granted: true,
          policyVersion: "2026-11",
        })
        .catch(() => undefined);
    }

    let joined: JoinedWorkspace;
    try {
      const accepted = await api.acceptInvitation(invitationId);
      toast.success(`Joined ${accepted.workspaceName}.`);
      joined = accepted;
    } catch (err) {
      if (!(err instanceof ApiClientError)) throw err;
      const already = await findExistingMembership(err);
      if (!already) throw new Error(invitationErrorMessage(err, err.message));
      toast.success(`You already joined ${already.workspaceName}.`);
      joined = already;
    }
    enterWorkspace(joined);
  };

  /**
   * The API turns away an accept for an invitation that is no longer pending (a second tab,
   * a retry). If this account is now a member of that workspace, the earlier accept worked:
   * go in. Otherwise the invitation was withdrawn or used by someone else's turn.
   */
  const findExistingMembership = async (err: ApiClientError): Promise<JoinedWorkspace | null> => {
    if (err.code !== "INVITATION_NOT_PENDING" && err.code !== "ALREADY_WORKSPACE_MEMBER") return null;
    const workspaceId = invite?.workspaceId;
    if (!workspaceId) return null;
    const { memberships } = await api.getMe();
    const membership = memberships.find((m) => m.workspaceId === workspaceId);
    return membership
      ? { workspaceSlug: membership.workspaceSlug, workspaceName: membership.workspaceName, role: membership.role }
      : null;
  };

  const enterWorkspace = (joined: JoinedWorkspace) => {
    const destPath = joined.role === "client_reviewer" ? "/portal" : "/";
    const currentCtx = resolveHostContext(window.location.host);
    if (
      currentCtx.mode === "tenant" &&
      currentCtx.slug === joined.workspaceSlug
    ) {
      router.replace(destPath);
      router.refresh();
      return;
    }

    const targetOrigin = buildWorkspaceOrigin(
      joined.workspaceSlug,
      window.location.origin,
    );
    window.location.href = `${targetOrigin}${destPath}`;
  };

  /** The API refuses unverified accounts, so ask for verification first. */
  const continueAfterAuth = async (invitationId: string) => {
    if (!(await hasActiveSession())) {
      setSignedInEmail(null);
      setErrorMsg(
        "You are no longer signed in here. Sign in again, or use Forgot password to set a new password.",
      );
      return false;
    }
    const { user } = await api.getMe();
    setSignedInEmail(user.email);
    setNeedsVerification(!user.emailVerified);
    if (!user.emailVerified) return false;
    await finishAndRedirect(invitationId);
    return true;
  };

  const verificationCallbackUrl = (invitationId: string) =>
    `/accept-invite?id=${encodeURIComponent(invitationId)}`;

  const handleCheckVerification = async () => {
    if (!invite) return;
    setSubmitting(true);
    setErrorMsg(null);
    try {
      const accepted = await continueAfterAuth(invite.id);
      if (!accepted && (await hasActiveSession())) {
        setErrorMsg(
          "Your email is not verified yet. Open the link we sent, then try again.",
        );
      }
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : "Could not accept invitation.",
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleResendVerification = async () => {
    if (!invite) return;
    setSubmitting(true);
    setErrorMsg(null);
    try {
      const res = await authClient.sendVerificationEmail({
        email: invite.email,
        callbackURL: verificationCallbackUrl(invite.id),
      });
      if (res.error) {
        setErrorMsg(authErrorMessage(res.error, "Could not send the verification email. Try again."));
        return;
      }
      toast.success("Verification email sent.");
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : "Could not send verification email.",
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleAcceptAuthenticated = async () => {
    if (!invite) return;
    setSubmitting(true);
    setErrorMsg(null);
    try {
      await continueAfterAuth(invite.id);
    } catch (err) {
      setErrorMsg(
        err instanceof ApiClientError || err instanceof Error
          ? err.message
          : "Could not accept invitation.",
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleRegisterAndAccept = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!invite) return;
    setErrorMsg(null);

    if (password.length < 12) {
      setErrorMsg("Password must be at least 12 characters.");
      return;
    }
    if (!consentAccepted) {
      setErrorMsg("Please accept the privacy and data processing terms to join.");
      return;
    }

    setSubmitting(true);
    try {
      // Sign-up is bound to this invitation (A9); the API checks the id and
      // that the email is the one it was sent to.
      const signUpInput = {
        email: invite.email,
        password,
        name: name.trim(),
        callbackURL: verificationCallbackUrl(invite.id),
        invitationId: invite.id,
      };
      const signUpRes = await authClient.signUp.email(signUpInput);

      if (signUpRes.error) {
        setErrorMsg(
          authErrorMessage(
            signUpRes.error,
            "Could not create the account. If you already have one, use Existing account.",
          ),
        );
        return;
      }

      // The same answer comes back whether or not the address already has an
      // account, so the next step is always the inbox.
      setAwaitingVerification(true);
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : "Failed to complete invitation.",
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleSignInAndAccept = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!invite) return;
    setErrorMsg(null);
    setSubmitting(true);

    try {
      const signInRes = await authClient.signIn.email({
        email: invite.email,
        password,
      });

      if (signInRes.error) {
        setErrorMsg(authErrorMessage(signInRes.error, "Invalid email or password."));
        return;
      }

      const data = signInRes.data as { twoFactorRedirect?: boolean } | null;
      if (data?.twoFactorRedirect) {
        router.push(
          `/sign-in?email=${encodeURIComponent(invite.email)}&redirect=${encodeURIComponent(`/accept-invite?id=${invite.id}`)}`,
        );
        return;
      }

      await continueAfterAuth(invite.id);
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : "Sign-in failed.",
      );
    } finally {
      setSubmitting(false);
    }
  };

  if (loading) {
    return (
      <div className="flex items-center gap-3 py-6 text-sm text-muted-foreground">
        <Spinner />
        <span>Loading invitation details...</span>
      </div>
    );
  }

  if (!invite) {
    return (
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void loadInviteAndSession(inviteIdInput);
        }}
        className="flex flex-col gap-5"
      >
        {errorMsg ? (
          <Alert variant="destructive">
            <AlertCircleIcon />
            <AlertTitle>Invitation unavailable</AlertTitle>
            <AlertDescription>{errorMsg}</AlertDescription>
          </Alert>
        ) : null}

        <FieldGroup>
          <Field>
            <FieldLabel htmlFor="invite-id">Invitation ID</FieldLabel>
            <Input
              id="invite-id"
              placeholder="Paste your invitation ID"
              value={inviteIdInput}
              onChange={(e) => setInviteIdInput(e.target.value)}
              className="font-mono"
            />
            <FieldDescription>
              Enter the invitation ID from your email.
            </FieldDescription>
          </Field>
        </FieldGroup>

        <Button
          type="submit"
          variant="brand"
          size="lg"
          disabled={!inviteIdInput.trim()}
        >
          <MailOpenIcon data-icon="inline-start" />
          Look up invitation
        </Button>
      </form>
    );
  }

  const isClaimable = invite.status === "pending" && !invite.isExpired;
  const emailMatches =
    signedInEmail &&
    signedInEmail.trim().toLowerCase() === invite.email.trim().toLowerCase();

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-col gap-3 rounded-lg border border-border bg-background p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-sm font-medium text-foreground">
            {invite.workspaceName}
          </p>
          <div className="flex flex-wrap items-center gap-1.5">
            <RoleBadge role={invite.role} />
            <StatusBadge
              status={
                invite.isExpired
                  ? "expired"
                  : invite.status === "canceled"
                    ? "revoked"
                    : invite.status === "accepted"
                      ? "accepted"
                      : "pending"
              }
            />
          </div>
        </div>
        <p className="text-xs text-muted-foreground">
          Invited email: <span className="font-mono text-foreground">{invite.email}</span>
        </p>
      </div>

      {errorMsg ? (
        <Alert variant="destructive">
          <AlertCircleIcon />
          <AlertTitle>Action failed</AlertTitle>
          <AlertDescription>{errorMsg}</AlertDescription>
        </Alert>
      ) : null}

      {linkError && !(emailMatches && !needsVerification) ? (
        <Alert variant="warning">
          <AlertCircleIcon />
          <AlertTitle>Verification link not accepted</AlertTitle>
          <AlertDescription>
            The link is invalid or has expired. Sign in and request a new one.
          </AlertDescription>
        </Alert>
      ) : null}

      {!isClaimable ? (
        <Alert variant="warning">
          <AlertCircleIcon />
          <AlertTitle>Invitation cannot be claimed</AlertTitle>
          <AlertDescription>
            This invitation is {invite.isExpired ? "expired" : invite.status}. Ask your agency owner or project manager to send a fresh invite.
          </AlertDescription>
        </Alert>
      ) : awaitingVerification && !signedInEmail ? (
        <div className="flex flex-col gap-4">
          <Alert variant="success">
            <MailCheckIcon />
            <AlertTitle>Check your inbox</AlertTitle>
            <AlertDescription>
              We sent a link to <span className="font-mono">{invite.email}</span>. Open it in this
              browser within an hour to verify your email and join {invite.workspaceName}. If you
              open it in another browser or device, the password you set here is removed as a
              precaution; you can still join from there, then set a new password with{" "}
              <Link href="/forgot-password" className="underline underline-offset-4">
                Forgot password
              </Link>
              . If you already have an account, no email is sent: use Existing account instead.
            </AlertDescription>
          </Alert>
          <Button
            variant="outline"
            size="lg"
            onClick={handleResendVerification}
            disabled={submitting}
          >
            Resend verification email
          </Button>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              setAwaitingVerification(false);
              setModeTab("sign-in");
            }}
            disabled={submitting}
          >
            Use an existing account
          </Button>
        </div>
      ) : emailMatches && needsVerification ? (
        <div className="flex flex-col gap-4">
          <Alert variant="warning">
            <MailCheckIcon />
            <AlertTitle>Verify your email to join</AlertTitle>
            <AlertDescription>
              Open the link we emailed to <span className="font-mono">{invite.email}</span>.
              If you open it on another device or browser, the password you set here is
              removed as a precaution; use{" "}
              <Link href="/forgot-password" className="underline underline-offset-4">
                Forgot password
              </Link>{" "}
              to set a new one.
            </AlertDescription>
          </Alert>
          <Button
            variant="brand"
            size="lg"
            onClick={handleCheckVerification}
            disabled={submitting}
          >
            {submitting ? <Spinner data-icon="inline-start" /> : null}
            I&apos;ve verified my email
          </Button>
          <Button
            variant="outline"
            size="lg"
            onClick={handleResendVerification}
            disabled={submitting}
          >
            Resend verification email
          </Button>
        </div>
      ) : emailMatches ? (
        <div className="flex flex-col gap-4">
          <Alert variant="success">
            <CheckCircle2Icon />
            <AlertTitle>Signed in as {signedInEmail}</AlertTitle>
            <AlertDescription>
              {invite.role === "client_reviewer"
                ? "Accepting activates your scoped Client Review Portal access."
                : "Accepting grants access to the studio workspace."}
            </AlertDescription>
          </Alert>
          <Button
            variant="brand"
            size="lg"
            onClick={handleAcceptAuthenticated}
            disabled={submitting}
          >
            {submitting ? (
              <>
                <Spinner data-icon="inline-start" />
                Joining workspace...
              </>
            ) : (
              <>
                Accept invitation &amp; enter studio
                <ArrowRightIcon data-icon="inline-end" />
              </>
            )}
          </Button>
        </div>
      ) : signedInEmail ? (
        <div className="flex flex-col gap-3">
          <Alert variant="warning">
            <AlertCircleIcon />
            <AlertTitle>Different account active ({signedInEmail})</AlertTitle>
            <AlertDescription>
              This invitation is for <span className="font-mono">{invite.email}</span>. Sign out of{" "}
              <span className="font-mono">{signedInEmail}</span> first so the invited account can accept it.
            </AlertDescription>
          </Alert>
          <Button
            type="button"
            variant="brand"
            size="lg"
            disabled={submitting}
            onClick={async () => {
              setSubmitting(true);
              try {
                await authClient.signOut();
                setSignedInEmail(null);
              } catch (err) {
                toast.error(
                  err instanceof Error ? err.message : "Failed to sign out.",
                );
              } finally {
                setSubmitting(false);
              }
            }}
          >
            {submitting ? (
              <>
                <Spinner data-icon="inline-start" />
                Signing out...
              </>
            ) : (
              <>
                Sign out ({signedInEmail}) to continue
                <ArrowRightIcon data-icon="inline-end" />
              </>
            )}
          </Button>
        </div>
      ) : (
        <>
          <Tabs
            value={modeTab}
            onValueChange={(v) => setModeTab(v as "register" | "sign-in")}
          >
            <TabsList variant="underline" className="gap-6">
              <TabsTrigger variant="underline" value="register">
                Create account
              </TabsTrigger>
              <TabsTrigger variant="underline" value="sign-in">
                Existing account
              </TabsTrigger>
            </TabsList>

            <TabsContent value="register" className="pt-4">
              <form onSubmit={handleRegisterAndAccept} className="flex flex-col gap-4">
                <FieldGroup>
                  <Field>
                    <FieldLabel htmlFor="invite-name">Full name</FieldLabel>
                    <Input
                      id="invite-name"
                      required
                      placeholder="Alex Rivera"
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      disabled={submitting}
                    />
                  </Field>
                  <Field>
                    <FieldLabel htmlFor="invite-password">Create password</FieldLabel>
                    <Input
                      id="invite-password"
                      type="password"
                      required
                      minLength={12}
                      placeholder="Minimum 12 characters"
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      disabled={submitting}
                    />
                    <FieldDescription>
                      Password policy requires at least 12 characters.
                    </FieldDescription>
                  </Field>
                  <Field orientation="horizontal">
                    <Checkbox
                      id="dpdp-consent"
                      checked={consentAccepted}
                      onCheckedChange={(checked) =>
                        setConsentAccepted(Boolean(checked))
                      }
                    />
                    <FieldLabel htmlFor="dpdp-consent" className="text-xs font-normal">
                      I consent to workspace account processing under GDPR &amp; DPDP terms.
                    </FieldLabel>
                  </Field>
                </FieldGroup>

                <Button
                  type="submit"
                  variant="brand"
                  size="lg"
                  disabled={submitting || !name.trim() || password.length < 12}
                >
                  {submitting ? (
                    <>
                      <Spinner data-icon="inline-start" />
                      Creating account...
                    </>
                  ) : (
                    <>
                      Create account &amp; join
                      <ArrowRightIcon data-icon="inline-end" />
                    </>
                  )}
                </Button>
              </form>
            </TabsContent>

            <TabsContent value="sign-in" className="pt-2">
              <form onSubmit={handleSignInAndAccept} className="flex flex-col gap-4">
                <FieldGroup>
                  <Field>
                    <FieldLabel htmlFor="existing-password">Password</FieldLabel>
                    <Input
                      id="existing-password"
                      type="password"
                      required
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      disabled={submitting}
                    />
                  </Field>
                </FieldGroup>

                <Link
                  href="/forgot-password"
                  className="self-start text-xs text-muted-foreground underline-offset-4 hover:underline"
                >
                  Forgot password?
                </Link>

                <Button
                  type="submit"
                  variant="brand"
                  size="lg"
                  disabled={submitting || !password}
                >
                  {submitting ? (
                    <>
                      <Spinner data-icon="inline-start" />
                      Signing in...
                    </>
                  ) : (
                    <>
                      Sign in &amp; accept invitation
                      <ArrowRightIcon data-icon="inline-end" />
                    </>
                  )}
                </Button>
              </form>
            </TabsContent>
          </Tabs>
        </>
      )}
    </div>
  );
}

export default function AcceptInvitePage() {
  return (
    <AuthFrame
      title="Accept invitation"
      subtitle="Join this studio with your invitation."
      footer={
        <Link
          href="/sign-in"
          className="text-foreground underline-offset-4 hover:underline"
        >
          Already accepted? Sign in
        </Link>
      }
    >
      <Suspense fallback={<Spinner />}>
        <AcceptInviteContent />
      </Suspense>
    </AuthFrame>
  );
}
