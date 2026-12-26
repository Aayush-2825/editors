"use client";

import * as React from "react";
import Link from "next/link";
import {
  ACCESS_REQUEST_BUYING_ROUTES,
  ACCESS_REQUEST_TEAM_SIZES,
  type AccessRequestBuyingRoute,
  type AccessRequestTeamSize,
} from "@repo/shared";
import { AuthCard } from "@/components/auth/auth-card";
import { authAction, AuthError, AuthFieldError, authFieldProps, authLink, AuthNotice } from "@/components/auth/auth-parts";
import { Button, flatButtonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/cn";
import { api } from "@/lib/api-client";
import { errorCopy } from "@/lib/reason-copy";
import { emailProblem, useFieldErrors } from "@/lib/use-field-errors";

const ROUTE_LABELS: Record<AccessRequestBuyingRoute, string> = {
  pilot: "Pilot",
  agency: "Agency",
  enterprise: "Enterprise",
};

const TEAM_SIZE_LABELS: Record<AccessRequestTeamSize, string> = {
  "1": "Just me",
  "2-10": "2-10 people",
  "11-50": "11-50 people",
  "51+": "51+ people",
};

export default function RequestAccessPage() {
  const [name, setName] = React.useState("");
  const [email, setEmail] = React.useState("");
  const [agencyName, setAgencyName] = React.useState("");
  const [teamSize, setTeamSize] =
    React.useState<AccessRequestTeamSize>("2-10");
  const [buyingRoute, setBuyingRoute] =
    React.useState<AccessRequestBuyingRoute>("agency");
  const [message, setMessage] = React.useState("");
  const [website, setWebsite] = React.useState("");
  const [submitted, setSubmitted] = React.useState(false);
  const [pending, setPending] = React.useState(false);
  const [errorMsg, setErrorMsg] = React.useState<string | null>(null);

  const { errors, check } = useFieldErrors({
    name: name.trim() ? null : "Enter your name.",
    email: emailProblem(email),
    agency: agencyName.trim() ? null : "Enter the name of your agency.",
  });

  const handleSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setErrorMsg(null);
    if (!check(event.currentTarget)) return;

    setPending(true);
    try {
      await api.submitAccessRequest({
        name: name.trim(),
        email: email.trim().toLowerCase(),
        agencyName: agencyName.trim(),
        teamSize,
        buyingRoute,
        message: message.trim() || undefined,
        source: "request-page",
        website: website.trim() || undefined,
      });
      setSubmitted(true);
    } catch (err) {
      setErrorMsg(
        errorCopy(err, "Could not submit your request. Try again in a moment."),
      );
    } finally {
      setPending(false);
    }
  };

  return (
    <AuthCard
      title={submitted ? "Request received" : "Request studio access"}
      subtitle={
        submitted
          ? undefined
          : "Tell us about your agency and how you deliver client work. Codec Studio access is reviewed manually."
      }
      footer={
        <div className="flex flex-col gap-2">
          <span>
            Already invited?{" "}
            <Link href="/accept-invite" className={authLink}>
              Accept invitation
            </Link>
          </span>
          <span>
            Have an account?{" "}
            <Link href="/sign-in" className={authLink}>
              Sign in
            </Link>
          </span>
        </div>
      }
    >
      {submitted ? (
        <div className="flex flex-col gap-4">
          <AuthNotice tone="success" title="We will be in touch">
            Your request is queued for review. If your email already has a pending request, we will use that one instead.
          </AuthNotice>
          <Link href="/" className={cn(flatButtonVariants(), authAction)}>
            Back to Codec Studio
          </Link>
        </div>
      ) : (
        <form noValidate onSubmit={handleSubmit} className="flex flex-col gap-4">
          <AuthError title="Request not sent" message={errorMsg} />

          <Labelled id="access-name" label="Your name" error={errors.name}>
            <Input id="access-name" {...authFieldProps("access-name", errors.name)} autoComplete="name" required value={name} onChange={(event) => setName(event.target.value)} readOnly={pending} />
          </Labelled>
          <Labelled id="access-email" label="Work email" error={errors.email}>
            <Input
              id="access-email"
              {...authFieldProps("access-email", errors.email)}
              type="email"
              autoComplete="email"
              required
              placeholder="you@agency.studio"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              readOnly={pending}
            />
          </Labelled>
          <Labelled id="access-agency" label="Agency name" error={errors.agency}>
            <Input
              id="access-agency"
              {...authFieldProps("access-agency", errors.agency)}
              autoComplete="organization"
              required
              value={agencyName}
              onChange={(event) => setAgencyName(event.target.value)}
              readOnly={pending}
            />
          </Labelled>

          <div className="grid gap-4 sm:grid-cols-2">
            <Labelled id="access-team-size" label="Team size">
              <Select
                id="access-team-size"
                value={teamSize}
                onChange={(event) => setTeamSize(event.target.value as AccessRequestTeamSize)}
                disabled={pending}
              >
                {ACCESS_REQUEST_TEAM_SIZES.map((size) => (
                  <option key={size} value={size}>
                    {TEAM_SIZE_LABELS[size]}
                  </option>
                ))}
              </Select>
            </Labelled>
            <Labelled id="access-route" label="Starting point">
              <Select
                id="access-route"
                value={buyingRoute}
                onChange={(event) => setBuyingRoute(event.target.value as AccessRequestBuyingRoute)}
                disabled={pending}
              >
                {ACCESS_REQUEST_BUYING_ROUTES.map((route) => (
                  <option key={route} value={route}>
                    {ROUTE_LABELS[route]}
                  </option>
                ))}
              </Select>
            </Labelled>
          </div>

          <Labelled id="access-message" label="What are you trying to improve?">
            <Textarea
              id="access-message"
              rows={4}
              placeholder="Client review, version tracking, editor workload..."
              value={message}
              onChange={(event) => setMessage(event.target.value)}
              readOnly={pending}
              aria-describedby="access-message-hint"
            />
            <p id="access-message-hint" className="text-caption text-fg-muted">Optional. Keep it short; we will follow up with a walkthrough.</p>
          </Labelled>

          <div aria-hidden="true" className="hidden">
            <label>
              Website
              <input autoComplete="off" tabIndex={-1} value={website} onChange={(event) => setWebsite(event.target.value)} />
            </label>
          </div>

          <Button flat type="submit" variant="primary" className={authAction} loading={pending}>
            Request access
          </Button>
        </form>
      )}
    </AuthCard>
  );
}

function Labelled({ id, label, error, children }: { id: string; label: string; error?: string | null; children: React.ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <Label htmlFor={id}>{label}</Label>
      {children}
      <AuthFieldError id={id} error={error} />
    </div>
  );
}
