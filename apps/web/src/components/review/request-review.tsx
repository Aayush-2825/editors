"use client";

import * as React from "react";
import { APPROVAL_RULE_LABEL, APPROVAL_RULES, type ApprovalRuleValue, type ReviewStatus } from "@repo/shared";
import { ActionButton } from "@/components/ui/action-button";
import { CheckField, dayProblem } from "@/components/share/link-settings";
import { Field, FormDialog } from "@/components/ui/form-dialog";
import { Input } from "@/components/ui/input";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/components/ui/toast";
import { api, type OpenReviewRequest, type Perm, type ReviewedPath } from "@/lib/api-client";
import { endOfDay, today } from "@/lib/hierarchy";
import { offers, offersSendToClient } from "@/lib/perm";
import { CopyError, errorCopy } from "@/lib/reason-copy";
import { useFieldErrors } from "@/lib/use-field-errors";
import { useIntent } from "@/lib/use-intent";
import { asPerson, PeoplePicker, useCandidates, type PickedPerson } from "./people-picker";

const RULES = APPROVAL_RULES.map((value) => ({ value, label: APPROVAL_RULE_LABEL[value] }));
const NOBODY: ReadonlySet<string> = new Set();

interface ReviewedVersion {
  id: string;
  versionNumber: number;
  reviewStatus?: ReviewStatus;
  _perm: Perm;
}

/**
 * "Request review": the team's own review. The client is asked with "Send to client",
 * which the server offers from the moment the team has approved.
 */
export function RequestReview({
  version,
  available,
  hasPrimary = false,
  of,
  refresh,
}: {
  /** A script's version is asked about at its own address; a video's is the default. */
  of?: ReviewedPath;
  /** The page already offers its one primary action elsewhere. */
  hasPrimary?: boolean;
  version: ReviewedVersion;
  /** False while a review is open, the file is not ready or the video is archived. */
  available: boolean;
  refresh: () => Promise<unknown>;
}) {
  const [asking, setAsking] = React.useState(false);
  const { reviewStatus, _perm: perm } = version;
  // A denial for the version's state is worth words only where a new version is the way on.
  const isShown = available && (offers(perm, "request_review_internal") || reviewStatus === "changes_requested");
  // One primary action: where the team's review may be skipped, that is "Send to client".
  const variant = hasPrimary || offersSendToClient(perm) ? "secondary" : "primary";
  return (
    <>
      {isShown ? (
        <ActionButton flat action="request_review_internal" perm={perm} variant={variant} onPress={() => setAsking(true)}>
          Request review
        </ActionButton>
      ) : null}
      {/* Not a child of the button: a refusal stays to be read when the button has gone. */}
      {asking ? <RequestReviewDialog version={version} of={of} stage="internal" refresh={refresh} onClose={() => setAsking(false)} /> : null}
    </>
  );
}

/**
 * The client asked about a script: a video has "Send to client", which also invites
 * addresses. A script's link is made on its own page.
 */
export function AskClient({
  version,
  isVisible,
  hasPrimary = false,
  of,
  refresh,
}: {
  version: ReviewedVersion;
  /** Whether the client can see this version already. */
  isVisible: boolean;
  hasPrimary?: boolean;
  of: ReviewedPath;
  refresh: () => Promise<unknown>;
}) {
  const [asking, setAsking] = React.useState(false);
  if (!offersSendToClient(version._perm)) return null;
  return (
    <>
      <ActionButton flat action="request_review_client" perm={version._perm} variant={hasPrimary ? "secondary" : "primary"} onPress={() => setAsking(true)}>
        Send to client
      </ActionButton>
      {asking ? (
        <RequestReviewDialog version={version} of={of} stage="client" shows={!isVisible} refresh={refresh} onClose={() => setAsking(false)} />
      ) : null}
    </>
  );
}

function RequestReviewDialog({
  version,
  of,
  stage,
  shows = false,
  refresh,
  onClose,
}: {
  of?: ReviewedPath;
  stage: "internal" | "client";
  /** The client cannot see it yet, so asking them shows it. */
  shows?: boolean;
  version: ReviewedVersion;
  refresh: () => Promise<unknown>;
  onClose: () => void;
}) {
  const { push } = useToast();
  const intent = useIntent();
  const candidates = useCandidates(version.id, stage, of);
  const isClient = stage === "client";
  const [chosen, setChosen] = React.useState(NOBODY);
  const [rule, setRule] = React.useState<ApprovalRuleValue>("any");
  const [isFinal, setIsFinal] = React.useState(false);
  const [due, setDue] = React.useState("");
  const [message, setMessage] = React.useState("");
  // The rule and the final word are a manager's; so is showing a version to the client.
  const decidesHow = offers(version._perm, "set_client_visible");
  const lateness = dayProblem(due);
  const { errors, check } = useFieldErrors({ reviewers: chosen.size > 0 ? null : "Choose at least one reviewer.", due: lateness });

  return (
    <FormDialog
      title={isClient ? `Send v${version.versionNumber} to the client` : `Request review of v${version.versionNumber}`}
      description={isClient ? `The client will see v${version.versionNumber}. It stays visible after a cancel.` : undefined}
      submitLabel={isClient ? "Send to client" : "Send request"}
      check={check}
      failure="The request could not be sent. Try again."
      onClose={onClose}
      onSubmit={async () => {
        const words = message.trim();
        const dueAt = endOfDay(due);
        try {
          await intent(
            {
              stage,
              reviewers: [...chosen].map((userId) => ({ userId })),
              ...(decidesHow && !isClient ? { rule, isFinal } : {}),
              ...(shows ? { makeClientVisible: true } : {}),
              ...(words ? { message: words } : {}),
              ...(dueAt ? { dueAt } : {}),
              expectedRowVersion: version._perm.rowVersion!,
            },
            (body, key) => (of ? api.requestReview(version.id, body, key, of) : api.requestReview(version.id, body, key)),
          );
          push({ message: "The review is requested.", tone: "success" });
        } finally {
          // After a refusal too: what is behind the dialog may be out of date.
          await refresh().catch(() => undefined);
        }
      }}
    >
      <PeoplePicker
        label={isClient ? "Client contacts" : "Reviewers"}
        people={candidates.data?.map(asPerson)}
        error={candidates.error}
        onRetry={() => void candidates.refetch()}
        chosen={chosen}
        onChange={setChosen}
        empty={
          isClient
            ? "Nobody can review this yet. Give a client contact access to the project."
            : "Nobody can review this yet. Add an owner or a project manager to the project."
        }
        problem={errors.reviewers}
      />
      {decidesHow && !isClient ? (
        <>
          <SegmentedControl aria-label="Approval rule" options={RULES} value={rule} onChange={setRule} className="self-start" />
          <CheckField checked={isFinal} onChange={setIsFinal}>
            This approval is final
          </CheckField>
        </>
      ) : null}
      <Field label="Due date (optional)" error={lateness}>
        {(id, invalid) => <Input flat id={id} {...invalid} type="date" min={today()} value={due} onChange={(event) => setDue(event.target.value)} />}
      </Field>
      <Field label="Message (optional)">
        {(id) => <Textarea id={id} rows={3} maxLength={2000} value={message} onChange={(event) => setMessage(event.target.value)} />}
      </Field>
    </FormDialog>
  );
}

const SAID = { approved: "Approved", changes_requested: "Asked for changes", ineligible: "Can no longer review" } as const;

/** What may still be changed about an open review: whom it asks, and whether it goes on. */
export function OpenRequestActions({
  request,
  of,
  refresh,
}: {
  request: OpenReviewRequest;
  of?: ReviewedPath;
  refresh: () => Promise<unknown>;
}) {
  const { push } = useToast();
  const [editing, setEditing] = React.useState(false);
  return (
    <>
      <ActionButton flat size="sm" variant="ghost" action="amend_reviewers" perm={request._perm} onPress={() => setEditing(true)}>
        Edit reviewers
      </ActionButton>
      <ActionButton
        flat
        size="sm"
        variant="ghost"
        action="cancel_request"
        perm={request._perm}
        confirmLabel="Confirm cancel"
        onPress={async () => {
          try {
            await api.cancelReviewRequest(request.id, { expectedRowVersion: request.rowVersion });
            push({ message: "The review is cancelled.", tone: "success" });
          } catch (error) {
            push({ message: errorCopy(error, "The review could not be cancelled. Try again."), tone: "urgent" });
          }
          await refresh().catch(() => undefined);
        }}
      >
        Cancel request
      </ActionButton>
      {editing ? <EditReviewersDialog request={request} of={of} refresh={refresh} onClose={() => setEditing(false)} /> : null}
    </>
  );
}

function EditReviewersDialog({
  request,
  of,
  refresh,
  onClose,
}: {
  of?: ReviewedPath;
  request: OpenReviewRequest;
  refresh: () => Promise<unknown>;
  onClose: () => void;
}) {
  const { push } = useToast();
  const candidates = useCandidates(request.versionId ?? request.subject.id, request.stage, of);
  const seats = request.reviewers;
  const seated = new Set(seats.map((seat) => seat.userId));
  // Only what was touched, so that a seat taken meanwhile by someone else stays as it is.
  const [removed, setRemoved] = React.useState(NOBODY);
  const [added, setAdded] = React.useState(NOBODY);

  const free = candidates.data?.filter(({ userId }) => !seated.has(userId));
  const people: PickedPerson[] | undefined = free && [
    ...seats.map((seat) => ({
      id: seat.id,
      name: seat.name,
      kind: seat.kind === "guest" ? ("guest" as const) : request.stage === "client" ? ("client" as const) : ("team" as const),
      detail: seat.state === "pending" ? undefined : SAID[seat.state],
      // A decision is history: the server keeps its seat.
      fixed: seat.state === "approved" || seat.state === "changes_requested",
    })),
    ...free.map(asPerson),
  ];
  const remove = seats.filter((seat) => removed.has(seat.id)).map((seat) => seat.id);
  const add = (free ?? []).filter(({ userId }) => added.has(userId)).map(({ userId }) => ({ userId }));
  const { errors, check } = useFieldErrors({
    reviewers: seats.length - remove.length + add.length > 0 ? null : "Keep at least one reviewer, or cancel the request.",
  });

  return (
    <FormDialog
      title="Edit reviewers"
      submitLabel="Save reviewers"
      check={check}
      failure="The reviewers could not be changed. Try again."
      onClose={onClose}
      onSubmit={async () => {
        if (add.length + remove.length === 0) throw new CopyError("Nothing is changed yet.");
        try {
          await api.amendReviewers(request.id, {
            ...(add.length ? { add } : {}),
            ...(remove.length ? { remove } : {}),
            expectedRowVersion: request.rowVersion,
          });
          push({ message: "The reviewers are changed.", tone: "success" });
        } finally {
          await refresh().catch(() => undefined);
        }
      }}
    >
      <PeoplePicker
        label="Reviewers"
        people={people}
        error={candidates.error}
        onRetry={() => void candidates.refetch()}
        chosen={new Set([...seats.filter((seat) => !removed.has(seat.id)).map((seat) => seat.id), ...added])}
        onChange={(next) => {
          setRemoved(new Set(seats.filter((seat) => !next.has(seat.id)).map((seat) => seat.id)));
          setAdded(new Set([...next].filter((id) => !seats.some((seat) => seat.id === id))));
        }}
        empty="Nobody can review this yet."
        problem={errors.reviewers}
      />
    </FormDialog>
  );
}
