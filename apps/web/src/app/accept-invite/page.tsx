"use client";

import * as React from "react";
import { Suspense } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { LockIcon } from "lucide-react";
import { AuthCard } from "@/components/auth/auth-card";
import { AuthError, AuthFieldError, authFieldProps, AuthNotice, authAction, authLink } from "@/components/auth/auth-parts";
import { PasswordStrengthBar } from "@/components/auth/password-strength";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Spinner } from "@/components/ui/spinner";
import type { StatusName } from "@/components/ui/status";
import { StatusBadge } from "@/components/ui/status-badge";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useToast } from "@/components/ui/toast";
import { api, ApiClientError, type PublicInvitationDetail } from "@/lib/api-client";
import { authClient, hasActiveSession } from "@/lib/auth-client";
import { authErrorMessage, invitationErrorMessage } from "@/lib/auth-errors";
import { buildWorkspaceOrigin, resolveHostContext } from "@/lib/tenant";
import { errorCopy, CopyError } from "@/lib/reason-copy";
import { useFieldErrors } from "@/lib/use-field-errors";
import { CodecArt } from "@/components/icons/codec-art";

interface JoinedWorkspace {
  workspaceSlug: string;
  workspaceName: string;
  role: PublicInvitationDetail["role"];
}

const CONSENT_NEEDED = "Please accept the privacy and data processing terms to join.";
/** What the box says they agree to. */
const CONSENT = { granted: true, policyVersion: "2026-11" } as const;

const ROLE_LABEL: Record<PublicInvitationDetail["role"], string> = {
  agency_owner: "Agency Owner",
  project_manager: "Project Manager",
  editor: "Editor",
  scriptwriter: "Scriptwriter",
  client_reviewer: "Client Reviewer",
};

function invitationState(invite: PublicInvitationDetail): { status: StatusName; label: string } {
  if (invite.isExpired) return { status: "urgent", label: "Expired" };
  if (invite.status === "canceled") return { status: "neutral", label: "Revoked" };
  if (invite.status === "accepted") return { status: "success", label: "Accepted" };
  return { status: "attention", label: "Pending" };
}

const field = "flex flex-col gap-1.5";

function AcceptInviteContent({
  unconsented,
  setUnconsented,
}: {
  /** Already a member, but without the consent on record. */
  unconsented: JoinedWorkspace | null;
  setUnconsented: (joined: JoinedWorkspace | null) => void;
}) {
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
  // Never ticked for them: a consent is something a person does (DPDP Act, section 6).
  const [consentAccepted, setConsentAccepted] = React.useState(false);
  const [consentRefused, setConsentRefused] = React.useState(false);
  const consentBox = React.useRef<HTMLButtonElement>(null);
  const consentError = consentRefused && !consentAccepted ? CONSENT_NEEDED : null;
  const { push: notify } = useToast();
  // One of these forms is on the page at a time.
  const lookup = useFieldErrors({ id: inviteIdInput.trim() ? null : "Enter the invitation ID from your email." });
  const register = useFieldErrors({
    name: name.trim() ? null : "Enter your full name.",
    password: password.length >= 12 ? null : "Use a password of at least 12 characters.",
  });
  const existing = useFieldErrors({ password: password ? null : "Enter your password." });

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
            : errorCopy(inviteRes.reason, "Could not load the invitation. Try again."),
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

  /** Before anything is sent. Without the consent it says so at the box, which takes the focus. */
  const hasConsent = () => {
    if (consentAccepted) return true;
    setConsentRefused(true);
    consentBox.current?.focus();
    return false;
  };

  /** The consent, asked for a second time when the first try fails. False when both did. */
  const recordConsent = async () => {
    const send = () => api.recordConsent({ consentType: "dpdp_processing", ...CONSENT });
    try {
      await send().catch(send);
      return true;
    } catch {
      return false;
    }
  };

  /** Nobody goes in without a consent on record: when it fails, the page stays and offers Retry. */
  const consentAndEnter = async (joined: JoinedWorkspace) => {
    const isRecorded = await recordConsent();
    setUnconsented(isRecorded ? null : joined);
    if (isRecorded) enterWorkspace(joined);
  };

  const handleRetryConsent = async () => {
    if (!unconsented || submitting) return;
    setSubmitting(true);
    await consentAndEnter(unconsented);
    setSubmitting(false);
  };

  const finishAndRedirect = async (invitationId: string) => {
    if (!consentAccepted) throw new CopyError(CONSENT_NEEDED);
    try {
      const accepted = await api.acceptInvitation(invitationId, CONSENT);
      notify({ message: `Joined ${accepted.workspaceName}.`, tone: "success" });
      enterWorkspace(accepted);
    } catch (err) {
      if (!(err instanceof ApiClientError)) throw err;
      const already = await findExistingMembership(err);
      if (!already) throw new CopyError(invitationErrorMessage(err, errorCopy(err, "Could not accept invitation.")));
      notify({ message: `You already joined ${already.workspaceName}.`, tone: "success" });
      // This accept wrote nothing, so their consent is recorded on its own.
      await consentAndEnter(already);
    }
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
    setErrorMsg(null);
    if (!hasConsent()) return;
    setSubmitting(true);
    try {
      const accepted = await continueAfterAuth(invite.id);
      if (!accepted && (await hasActiveSession())) {
        setErrorMsg(
          "Your email is not verified yet. Open the link we sent, then try again.",
        );
      }
    } catch (err) {
      setErrorMsg(
        errorCopy(err, "Could not accept invitation."),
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
      notify({ message: "Verification email sent.", tone: "success" });
    } catch (err) {
      setErrorMsg(
        errorCopy(err, "Could not send verification email."),
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleAcceptAuthenticated = async () => {
    if (!invite) return;
    setErrorMsg(null);
    if (!hasConsent()) return;
    setSubmitting(true);
    try {
      await continueAfterAuth(invite.id);
    } catch (err) {
      setErrorMsg(
        errorCopy(err, "Could not accept invitation."),
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleRegisterAndAccept = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!invite) return;
    setErrorMsg(null);
    if (!register.check(e.currentTarget)) {
      // Said along with the fields; the first of those has the focus.
      setConsentRefused(true);
      return;
    }
    if (!hasConsent()) return;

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
        errorCopy(err, "Failed to complete invitation."),
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleSignInAndAccept = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!invite) return;
    setErrorMsg(null);
    if (!existing.check(e.currentTarget)) {
      setConsentRefused(true);
      return;
    }
    if (!hasConsent()) return;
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
        errorCopy(err, "Sign-in failed."),
      );
    } finally {
      setSubmitting(false);
    }
  };

  if (loading) {
    return (
      <div className="flex items-center gap-3 py-4 text-fg-secondary" role="status">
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
          if (lookup.check(e.currentTarget)) void loadInviteAndSession(inviteIdInput);
        }}
        noValidate
        className="flex flex-col gap-4"
      >
        <AuthError title="Invitation unavailable" message={errorMsg} />

        <div className={field}>
          <Label htmlFor="invite-id">Invitation ID</Label>
          <Input
            id="invite-id"
            autoComplete="off"
            placeholder="Paste your invitation ID"
            value={inviteIdInput}
            onChange={(e) => setInviteIdInput(e.target.value)}
            {...authFieldProps("invite-id", lookup.errors.id, "invite-id-hint")}
            className="font-mono"
          />
          <AuthFieldError id="invite-id" error={lookup.errors.id} />
          <p id="invite-id-hint" className="text-caption text-fg-muted">
            Enter the invitation ID from your email.
          </p>
        </div>

        <Button type="submit" variant="primary" className={authAction}>
          Look up invitation
        </Button>
      </form>
    );
  }

  const isClaimable = invite.status === "pending" && !invite.isExpired;
  const emailMatches =
    signedInEmail &&
    signedInEmail.trim().toLowerCase() === invite.email.trim().toLowerCase();
  const state = invitationState(invite);
  // In every way to join, since each of them records it. One is on the page at a time.
  const consentField = (
    <div className={field}>
      <div className="flex items-start gap-2 pointer-coarse:min-h-11">
        <Checkbox
          ref={consentBox}
          id="dpdp-consent"
          className="mt-0.5"
          checked={consentAccepted}
          {...authFieldProps("dpdp-consent", consentError)}
          onCheckedChange={(checked) => setConsentAccepted(checked === true)}
        />
        <Label htmlFor="dpdp-consent" className="text-caption font-normal">
          I consent to workspace account processing under GDPR &amp; DPDP terms.
        </Label>
      </div>
      <AuthFieldError id="dpdp-consent" error={consentError} />
    </div>
  );
  const forgotLink = (
    <Link href="/forgot-password" className={authLink}>
      Forgot password
    </Link>
  );

  return (
    <div className="flex flex-col gap-4">
      <CodecArt name="emblem-envelope" className="mx-auto" />
      <div className="flex flex-col gap-3 rounded-well bg-raised p-4">
        <p className="text-h3 break-words text-fg-strong">{invite.workspaceName}</p>
        <div className="flex flex-wrap items-center gap-1.5">
          <StatusBadge status="neutral" label={ROLE_LABEL[invite.role]} />
          <StatusBadge status={state.status} label={state.label} />
        </div>
      </div>

      <div className={field}>
        <Label htmlFor="invite-email">Invited email</Label>
        <div className="relative">
          <Input
            id="invite-email"
            type="email"
            autoComplete="email"
            readOnly
            value={invite.email}
            aria-describedby="invite-email-hint"
            className="pr-9"
          />
          <LockIcon
            aria-hidden="true"
            className="pointer-events-none absolute top-1/2 right-3 size-4 -translate-y-1/2 text-fg-muted"
          />
        </div>
        <p id="invite-email-hint" className="text-caption text-fg-muted">
          Locked: this invitation is for this address only.
        </p>
      </div>

      <AuthError id="invite-error" title="Action failed" message={errorMsg} />

      {linkError && !(emailMatches && !needsVerification) ? (
        <AuthNotice tone="attention" title="Verification link not accepted">
          The link is invalid or has expired. Sign in and request a new one.
        </AuthNotice>
      ) : null}

      {unconsented ? (
        <div className="flex flex-col gap-3">
          <div role="alert">
            <AuthNotice tone="urgent" title="Consent not recorded">
              You are a member of {unconsented.workspaceName}, but your consent was not recorded. Retry to go in.
            </AuthNotice>
          </div>
          <Button variant="primary" className={authAction} onClick={() => void handleRetryConsent()} loading={submitting}>
            Retry
          </Button>
        </div>
      ) : !isClaimable ? (
        <AuthNotice tone="attention" title="Invitation cannot be claimed">
          This invitation is {invite.isExpired ? "expired" : invite.status}. Ask your agency owner or project manager to send a fresh invite.
        </AuthNotice>
      ) : awaitingVerification && !signedInEmail ? (
        <div className="flex flex-col gap-3">
          <div aria-live="polite">
            <AuthNotice tone="success" title="Check your inbox">
              We sent a link to {invite.email}. Open it in this browser within an hour to verify your
              email and join {invite.workspaceName}. If you open it in another browser or device, the
              password you set here is removed as a precaution; you can still join from there, then
              set a new password with {forgotLink}. If you already have an account, no email is sent:
              use Existing account instead.
            </AuthNotice>
          </div>
          <Button className={authAction} onClick={handleResendVerification} inert={submitting}>
            Resend verification email
          </Button>
          <Button
            variant="ghost"
            className={authAction}
            onClick={() => {
              setAwaitingVerification(false);
              setModeTab("sign-in");
            }}
            inert={submitting}
          >
            Use an existing account
          </Button>
        </div>
      ) : emailMatches && needsVerification ? (
        <div className="flex flex-col gap-3">
          <AuthNotice tone="attention" title="Verify your email to join">
            Open the link we emailed to {invite.email}. If you open it on another device or browser,
            the password you set here is removed as a precaution; use {forgotLink} to set a new one.
          </AuthNotice>
          {consentField}
          <Button
            variant="primary"
            className={authAction}
            onClick={handleCheckVerification}
            inert={submitting}
          >
            {submitting ? <Spinner /> : null}
            I&apos;ve verified my email
          </Button>
          <Button className={authAction} onClick={handleResendVerification} inert={submitting}>
            Resend verification email
          </Button>
        </div>
      ) : emailMatches ? (
        <div className="flex flex-col gap-3">
          <AuthNotice tone="success" title={`Signed in as ${signedInEmail}`}>
            {invite.role === "client_reviewer"
              ? "Accepting activates your scoped Client Review Portal access."
              : "Accepting grants access to the studio workspace."}
          </AuthNotice>
          {consentField}
          <Button
            variant="primary"
            className={authAction}
            onClick={handleAcceptAuthenticated}
            inert={submitting}
          >
            {submitting ? (
              <>
                <Spinner />
                Joining workspace...
              </>
            ) : (
              "Accept invitation & enter studio"
            )}
          </Button>
        </div>
      ) : signedInEmail ? (
        <div className="flex flex-col gap-3">
          <AuthNotice tone="attention" title={`Different account active (${signedInEmail})`}>
            This invitation is for {invite.email}. Sign out of {signedInEmail} first so the invited
            account can accept it.
          </AuthNotice>
          <Button
            variant="primary"
            className={`${authAction} h-auto py-2 whitespace-normal`}
            inert={submitting}
            onClick={async () => {
              setSubmitting(true);
              try {
                await authClient.signOut();
                setSignedInEmail(null);
              } catch (err) {
                notify({ message: errorCopy(err, "Failed to sign out."), tone: "urgent" });
              } finally {
                setSubmitting(false);
              }
            }}
          >
            {submitting ? (
              <>
                <Spinner />
                Signing out...
              </>
            ) : (
              `Sign out (${signedInEmail}) to continue`
            )}
          </Button>
        </div>
      ) : (
        <Tabs
          value={modeTab}
          onValueChange={(v) => {
            setModeTab(v as "register" | "sign-in");
            // The other form has not been sent yet.
            setConsentRefused(false);
          }}
        >
          <TabsList aria-label="How to join" className="flex w-full">
            <TabsTrigger value="register" className="flex-1 px-2 pointer-coarse:h-11">
              Create account
            </TabsTrigger>
            <TabsTrigger value="sign-in" className="flex-1 px-2 pointer-coarse:h-11">
              Existing account
            </TabsTrigger>
          </TabsList>

          <TabsContent value="register">
            <form noValidate onSubmit={handleRegisterAndAccept} className="flex flex-col gap-4">
              <div className={field}>
                <Label htmlFor="invite-name">Full name</Label>
                <Input
                  id="invite-name"
                  autoComplete="name"
                  required
                  placeholder="Alex Rivera"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  disabled={submitting}
                  {...authFieldProps("invite-name", register.errors.name)}
                />
                <AuthFieldError id="invite-name" error={register.errors.name} />
              </div>
              <div className={field}>
                <Label htmlFor="invite-password">Create password</Label>
                <Input
                  id="invite-password"
                  type="password"
                  autoComplete="new-password"
                  required
                  minLength={12}
                  placeholder="Minimum 12 characters"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  disabled={submitting}
                  {...authFieldProps("invite-password", register.errors.password, "invite-password-strength")}
                />
                <AuthFieldError id="invite-password" error={register.errors.password} />
                <PasswordStrengthBar id="invite-password-strength" password={password} />
              </div>
              {consentField}

              <Button
                type="submit"
                variant="primary"
                inert={submitting}
                className={authAction}
              >
                {submitting ? (
                  <>
                    <Spinner />
                    Creating account...
                  </>
                ) : (
                  "Create account & join"
                )}
              </Button>
            </form>
          </TabsContent>

          <TabsContent value="sign-in">
            <form noValidate onSubmit={handleSignInAndAccept} className="flex flex-col gap-4">
              <div className={field}>
                <div className="flex items-center justify-between gap-2">
                  <Label htmlFor="existing-password">Password</Label>
                  <Link href="/forgot-password" className={`${authLink} text-caption`}>
                    Forgot password?
                  </Link>
                </div>
                <Input
                  id="existing-password"
                  type="password"
                  autoComplete="current-password"
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  disabled={submitting}
                  {...authFieldProps("existing-password", existing.errors.password)}
                />
                <AuthFieldError id="existing-password" error={existing.errors.password} />
              </div>
              {consentField}

              <Button
                type="submit"
                variant="primary"
                inert={submitting}
                className={authAction}
              >
                {submitting ? (
                  <>
                    <Spinner />
                    Signing in...
                  </>
                ) : (
                  "Sign in & accept invitation"
                )}
              </Button>
            </form>
          </TabsContent>
        </Tabs>
      )}
    </div>
  );
}

export default function AcceptInvitePage() {
  const [unconsented, setUnconsented] = React.useState<JoinedWorkspace | null>(null);
  return (
    <AuthCard
      title="Accept invitation"
      subtitle="Join this studio with your invitation."
      footer={
        // It would lead into the workspace past the consent that is still missing.
        unconsented ? null : (
          <Link href="/sign-in" className={authLink}>
            Already accepted? Sign in
          </Link>
        )
      }
    >
      <Suspense fallback={<Spinner />}>
        <AcceptInviteContent unconsented={unconsented} setUnconsented={setUnconsented} />
      </Suspense>
    </AuthCard>
  );
}
