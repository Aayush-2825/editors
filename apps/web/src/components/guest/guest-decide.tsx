"use client";

import * as React from "react";
import type { DecideReviewRequestInput } from "@repo/shared";
import { DecideActions } from "@/components/review/decide-actions";
import { Button } from "@/components/ui/button";
import { Field, FormDialog } from "@/components/ui/form-dialog";
import { Input } from "@/components/ui/input";
import { useToast } from "@/components/ui/toast";
import { api, ApiClientError, type Perm } from "@/lib/api-client";
import { useCopy } from "@/lib/use-copy";
import { useFieldErrors } from "@/lib/use-field-errors";
import { useGuestShare } from "@/lib/use-guest-share";
import { useIntent } from "@/lib/use-intent";
import { EntryDialog } from "./guest-entry";

type Wish = DecideReviewRequestInput["decision"];

/**
 * Approve and Request changes for a guest, on a link that takes decisions (`canDecide`, so
 * never where the studio is read-only). They are there while a review is open; the
 * first press asks who it is, then for the code, and then does what was pressed. Once
 * the address is confirmed only the version's `_perm` decides.
 */
/** A video's version or a script's: what a decision needs of either. */
export interface DecidedVersion {
  id: string;
  versionNumber: number;
  openRequest: { id: string } | null;
  _perm: Perm;
}

export function GuestDecide({ version }: { version: DecidedVersion }) {
  const { token, share, reload } = useGuestShare();
  const { push } = useToast();
  const { errorCopy } = useCopy();
  const intent = useIntent();
  const [wish, setWish] = React.useState<Wish>("approve");
  const [step, setStep] = React.useState<"who" | "code" | null>(null);
  /** Why no code is on its way, in the dialog that asks for it. */
  const [notice, setNotice] = React.useState<string | null>(null);
  /** The press that was waiting for the code. */
  const [resumes, setResumes] = React.useState(false);

  const request = version.openRequest;
  const isVerified = share.verification?.verified === true;

  const sendCode = async () => {
    setNotice(null);
    try {
      await api.sendGuestCode(token);
      return true;
    } catch (error) {
      setNotice(errorCopy(error, "The code could not be sent. Try again in a moment."));
      return false;
    }
  };
  const askForCode = () => {
    setStep("code");
    void sendCode();
  };
  const press = (next: Wish) => {
    setWish(next);
    if (share.guest) askForCode();
    else setStep("who");
  };

  /** After the code: what was pressed, if it is still there to do. */
  const carryOn = async () => {
    const read = await reload().catch(() => null);
    // The code was right, but not what may be done with it now: nothing is decided on a guess.
    if (!read) return push({ message: "Your email is confirmed. Reload the page to continue.", tone: "neutral" });
    // A script's and a board's version are not among the videos.
    const now: DecidedVersion | undefined = [read.script?.version, read.storyboard?.version, ...read.versions].find((one) => one?.id === version.id);
    if (!now?.openRequest) return push({ message: "This review is closed.", tone: "neutral" });
    // Never why: that would tell who else was asked.
    if (!now._perm.actions.includes(wish)) {
      return push({ message: "Your email is confirmed. There is nothing for you to decide here.", tone: "neutral" });
    }
    if (wish === "request_changes") return setResumes(true);
    try {
      await intent({ decision: "approve" as const }, (body, key) => api.decideAsGuest(token, now.openRequest!.id, body, key));
      push({ message: "Your approval is recorded.", tone: "success" });
    } catch (error) {
      push({ message: errorCopy(error, "Could not approve. Try again."), tone: "urgent" });
    }
    await reload().catch(() => undefined);
  };

  return (
    <>
      {!request ? null : isVerified ? (
        <DecideActions
          key={resumes ? "resumed" : "fresh"}
          startAsking={resumes}
          versionNumber={version.versionNumber}
          perm={version._perm}
          send={(input, key) => api.decideAsGuest(token, request.id, input, key)}
          refresh={reload}
        />
      ) : (
        <>
          <Button flat onClick={() => press("request_changes")}>
            Request changes
          </Button>
          <Button flat variant="primary" onClick={() => press("approve")}>
            {`Approve v${version.versionNumber}`}
          </Button>
        </>
      )}
      {step === "who" ? (
        // It closes itself when it is done; the code's dialog is open by then.
        <EntryDialog onEntered={askForCode} onClose={() => setStep((now) => (now === "who" ? null : now))} />
      ) : null}
      {step === "code" ? (
        <CodeDialog
          title={wish === "approve" ? `Enter your code to approve v${version.versionNumber}` : "Enter your code to request changes"}
          submitLabel={wish === "approve" ? `Approve v${version.versionNumber}` : "Continue"}
          email={share.verification?.email ?? share.guest?.email ?? "your address"}
          notice={notice}
          sendCode={sendCode}
          onCode={async (code) => {
            await api.confirmGuestCode(token, code);
            await carryOn();
          }}
          onClose={() => setStep(null)}
        />
      ) : null}
    </>
  );
}

function CodeDialog({
  title,
  submitLabel,
  email,
  notice,
  sendCode,
  onCode,
  onClose,
}: {
  title: string;
  submitLabel: string;
  email: string;
  notice: string | null;
  sendCode: () => Promise<boolean>;
  onCode: (code: string) => Promise<void>;
  onClose: () => void;
}) {
  const [code, setCode] = React.useState("");
  const [sending, setSending] = React.useState(false);
  const [isResent, setIsResent] = React.useState(false);
  /** The code that did not work, until another one is typed. */
  const [refused, setRefused] = React.useState<string | null>(null);
  const errorId = React.useId();
  const { errors, check } = useFieldErrors({ code: code.length === 6 ? null : "Enter the six digits from the email." });
  return (
    <FormDialog
      title={title}
      description={`We send six digits to ${email}, to be sure that it is you. They work for ten minutes.`}
      submitLabel={submitLabel}
      check={check}
      errorId={errorId}
      failure="Could not check the code. Try again."
      onClose={onClose}
      onSubmit={async () => {
        try {
          await onCode(code);
        } catch (error) {
          if (error instanceof ApiClientError && error.code.startsWith("CODE_")) setRefused(code);
          throw error;
        }
      }}
    >
      <Field label="Code" error={errors.code}>
        {(id, invalid) => (
          <Input
            flat
            id={id}
            {...(refused === code ? { "aria-invalid": true, "aria-describedby": errorId } : invalid)}
            inputMode="numeric"
            autoComplete="one-time-code"
            value={code}
            // Pasted with spaces or a dash it is still the code.
            onChange={(event) => setCode(event.target.value.replace(/\D/g, "").slice(0, 6))}
          />
        )}
      </Field>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p role="status" className="text-body text-fg-secondary">
          {notice ?? (isResent ? "A new code is on its way." : null)}
        </p>
        <Button
          flat
          variant="ghost"
          loading={sending}
          onClick={async () => {
            setSending(true);
            setIsResent(false);
            setIsResent(await sendCode());
            setSending(false);
          }}
        >
          Send a new code
        </Button>
      </div>
    </FormDialog>
  );
}
