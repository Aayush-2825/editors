"use client";

import * as React from "react";
import Link from "next/link";
import {
  AlertCircleIcon,
  ArrowRightIcon,
  CheckCircle2Icon,
} from "lucide-react";
import {
  ACCESS_REQUEST_BUYING_ROUTES,
  ACCESS_REQUEST_TEAM_SIZES,
  type AccessRequestBuyingRoute,
  type AccessRequestTeamSize,
} from "@repo/shared";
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
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Spinner,
  Textarea,
} from "@repo/ui";
import { AuthFrame } from "@/components/auth/auth-frame";
import { api, ApiClientError } from "@/lib/api-client";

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

  const handleSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setErrorMsg(null);

    if (!name.trim() || !email.trim() || !agencyName.trim()) {
      setErrorMsg("Name, work email, and agency name are required.");
      return;
    }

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
        err instanceof ApiClientError
          ? err.message
          : "Could not submit your request. Try again in a moment.",
      );
    } finally {
      setPending(false);
    }
  };

  return (
    <AuthFrame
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
            <Link
              href="/accept-invite"
              className="text-foreground underline-offset-4 hover:underline"
            >
              Accept invitation
            </Link>
          </span>
          <span>
            Have an account?{" "}
            <Link
              href="/sign-in"
              className="text-foreground underline-offset-4 hover:underline"
            >
              Sign in
            </Link>
          </span>
        </div>
      }
    >
      {submitted ? (
        <div className="flex flex-col gap-4">
          <Alert variant="success">
            <CheckCircle2Icon />
            <AlertTitle>We will be in touch</AlertTitle>
            <AlertDescription>
              Your request is queued for review. If your email already has a
              pending request, we will use that one instead.
            </AlertDescription>
          </Alert>
          <Button asChild variant="outline">
            <Link href="/">Back to Codec Studio</Link>
          </Button>
        </div>
      ) : (
        <form onSubmit={handleSubmit} className="flex flex-col gap-5">
          {errorMsg ? (
            <Alert variant="destructive">
              <AlertCircleIcon />
              <AlertTitle>Request not sent</AlertTitle>
              <AlertDescription>{errorMsg}</AlertDescription>
            </Alert>
          ) : null}

          <FieldGroup>
            <Field>
              <FieldLabel htmlFor="access-name">Your name</FieldLabel>
              <Input
                id="access-name"
                autoComplete="name"
                required
                value={name}
                onChange={(event) => setName(event.target.value)}
                disabled={pending}
              />
            </Field>

            <Field>
              <FieldLabel htmlFor="access-email">Work email</FieldLabel>
              <Input
                id="access-email"
                type="email"
                autoComplete="email"
                required
                placeholder="you@agency.studio"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                disabled={pending}
              />
            </Field>

            <Field>
              <FieldLabel htmlFor="access-agency">Agency name</FieldLabel>
              <Input
                id="access-agency"
                autoComplete="organization"
                required
                value={agencyName}
                onChange={(event) => setAgencyName(event.target.value)}
                disabled={pending}
              />
            </Field>

            <div className="grid gap-4 sm:grid-cols-2">
              <Field>
                <FieldLabel htmlFor="access-team-size">Team size</FieldLabel>
                <Select
                  value={teamSize}
                  onValueChange={(value) =>
                    setTeamSize(value as AccessRequestTeamSize)
                  }
                  disabled={pending}
                >
                  <SelectTrigger id="access-team-size">
                    <SelectValue placeholder="Select team size" />
                  </SelectTrigger>
                  <SelectContent>
                    {ACCESS_REQUEST_TEAM_SIZES.map((size) => (
                      <SelectItem key={size} value={size}>
                        {TEAM_SIZE_LABELS[size]}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </Field>

              <Field>
                <FieldLabel htmlFor="access-route">Starting point</FieldLabel>
                <Select
                  value={buyingRoute}
                  onValueChange={(value) =>
                    setBuyingRoute(value as AccessRequestBuyingRoute)
                  }
                  disabled={pending}
                >
                  <SelectTrigger id="access-route">
                    <SelectValue placeholder="Select route" />
                  </SelectTrigger>
                  <SelectContent>
                    {ACCESS_REQUEST_BUYING_ROUTES.map((route) => (
                      <SelectItem key={route} value={route}>
                        {ROUTE_LABELS[route]}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </Field>
            </div>

            <Field>
              <FieldLabel htmlFor="access-message">
                What are you trying to improve?
              </FieldLabel>
              <Textarea
                id="access-message"
                rows={4}
                placeholder="Client review, version tracking, editor workload..."
                value={message}
                onChange={(event) => setMessage(event.target.value)}
                disabled={pending}
              />
              <FieldDescription>
                Optional. Keep it short; we will follow up with a walkthrough.
              </FieldDescription>
            </Field>

            <div aria-hidden="true" className="hidden">
              <label>
                Website
                <input
                  autoComplete="off"
                  tabIndex={-1}
                  value={website}
                  onChange={(event) => setWebsite(event.target.value)}
                />
              </label>
            </div>
          </FieldGroup>

          <Button type="submit" variant="brand" disabled={pending}>
            {pending ? (
              <>
                <Spinner data-icon="inline-start" />
                Sending request...
              </>
            ) : (
              <>
                Request access
                <ArrowRightIcon data-icon="inline-end" />
              </>
            )}
          </Button>
        </form>
      )}
    </AuthFrame>
  );
}
