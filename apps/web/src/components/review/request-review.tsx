"use client";

import * as React from "react";
import { APPROVAL_RULE_LABEL, APPROVAL_RULES, type ApprovalRuleValue, type ReviewStatus } from "@repo/shared";
import { ActionButton } from "@/components/ui/action-button";
import { Checkbox } from "@/components/ui/checkbox";
import { Field, FormDialog } from "@/components/ui/form-dialog";
import { Input } from "@/components/ui/input";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/components/ui/toast";
import { api, type OpenReviewRequest, type Perm } from "@/lib/api-client";
import { endOfDay } from "@/lib/hierarchy";
import { offers } from "@/lib/perm";
import { errorCopy } from "@/lib/reason-copy";
import { useIntent } from "@/lib/use-intent";
import { asPerson, PeoplePicker, useCandidates, type PickedPerson } from "./people-picker";

/** Today as a date field writes it, in the zone a deadline is stored in. */
export const today = () => new Date().toISOString().slice(0, 10);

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
  refresh,
}: {
  version: ReviewedVersion;
  /** False while a review is open, the file is not ready or the video is archived. */
  available: boolean;
  refresh: () => Promise<unknown>;
}) {
  const [asking, setAsking] = React.useState(false);
  const { reviewStatus, _perm: perm } = version;
  // A denial for the version's state is worth words only where a new version is the way on.
  const isShown = available && (offers(perm, "request_review_internal") || reviewStatus === "changes_requested");
  return (
    <>
      {isShown ? (
        <ActionButton flat action="request_review_internal" perm={perm} variant="primary" onPress={() => setAsking(true)}>
          Request review
        </ActionButton>
      ) : null}
      {/* Not a child of the button: a refusal stays to be read when the button has gone. */}
      {asking ? <RequestReviewDialog version={version} refresh={refresh} onClose={() => setAsking(false)} /> : null}
    </>
  );
}

function RequestReviewDialog({
  version,
  refresh,
  onClose,
}: {
  version: ReviewedVersion;
  refresh: () => Promise<unknown>;
  onClose: () => void;
}) {
  const { push } = useToast();
  const intent = useIntent();
  const candidates = useCandidates(version.id, "internal");
  const [chosen, setChosen] = React.useState(NOBODY);
  const [rule, setRule] = React.useState<ApprovalRuleValue>("any");
  const [isFinal, setIsFinal] = React.useState(false);
  const [due, setDue] = React.useState("");
  const [message, setMessage] = React.useState("");
  const finalId = React.useId();
  // The rule and the final word are a manager's; so is showing a version to the client.
  const decidesHow = offers(version._perm, "set_client_visible");
  const isLate = due !== "" && due < today();

  return (
    <FormDialog
      title={`Request review of v${version.versionNumber}`}
      submitLabel="Send request"
      ready={chosen.size > 0 && !isLate}
      failure="The request could not be sent. Try again."
      onClose={onClose}
      onSubmit={async () => {
        const words = message.trim();
        const dueAt = endOfDay(due);
        try {
          await intent(
            {
              stage: "internal" as const,
              reviewers: [...chosen].map((userId) => ({ userId })),
              ...(decidesHow ? { rule, isFinal } : {}),
              ...(words ? { message: words } : {}),
              ...(dueAt ? { dueAt } : {}),
              expectedRowVersion: version._perm.rowVersion!,
            },
            (body, key) => api.requestReview(version.id, body, key),
          );
          push({ message: "The review is requested.", tone: "success" });
        } finally {
          // After a refusal too: what is behind the dialog may be out of date.
          await refresh().catch(() => undefined);
        }
      }}
    >
      <PeoplePicker
        label="Reviewers"
        people={candidates.data?.map(asPerson)}
        error={candidates.error}
        onRetry={() => void candidates.refetch()}
        chosen={chosen}
        onChange={setChosen}
        empty="Nobody can review this yet. Add an owner or a project manager to the project."
      />
      {decidesHow ? (
        <>
          <SegmentedControl aria-label="Approval rule" options={RULES} value={rule} onChange={setRule} className="self-start" />
          <label htmlFor={finalId} className="flex items-center gap-3 text-body-sm text-fg-primary pointer-coarse:min-h-11">
            <Checkbox id={finalId} checked={isFinal} onCheckedChange={(checked) => setIsFinal(checked === true)} />
            This approval is final
          </label>
        </>
      ) : null}
      <Field label="Due date (optional)">
        {(id) => <Input flat id={id} type="date" min={today()} value={due} onChange={(event) => setDue(event.target.value)} />}
      </Field>
      {isLate ? <p className="text-body-sm text-status-urgent-fg">Choose today or a later day.</p> : null}
      <Field label="Message (optional)">
        {(id) => <Textarea id={id} rows={3} maxLength={2000} value={message} onChange={(event) => setMessage(event.target.value)} />}
      </Field>
    </FormDialog>
  );
}

const SAID = { approved: "Approved", changes_requested: "Asked for changes", ineligible: "Can no longer review" } as const;

/** What may still be changed about an open review: whom it asks, and whether it goes on. */
export function OpenRequestActions({ request, refresh }: { request: OpenReviewRequest; refresh: () => Promise<unknown> }) {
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
      {editing ? <EditReviewersDialog request={request} refresh={refresh} onClose={() => setEditing(false)} /> : null}
    </>
  );
}

function EditReviewersDialog({
  request,
  refresh,
  onClose,
}: {
  request: OpenReviewRequest;
  refresh: () => Promise<unknown>;
  onClose: () => void;
}) {
  const { push } = useToast();
  const candidates = useCandidates(request.versionId, request.stage);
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

  return (
    <FormDialog
      title="Edit reviewers"
      submitLabel="Save reviewers"
      ready={add.length + remove.length > 0 && seats.length - remove.length + add.length > 0}
      failure="The reviewers could not be changed. Try again."
      onClose={onClose}
      onSubmit={async () => {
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
      />
    </FormDialog>
  );
}
