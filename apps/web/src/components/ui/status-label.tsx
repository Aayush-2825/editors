import { CodecIcon, type CodecIconName } from "@/components/icons/codec-icons";
import { cn } from "@/lib/cn";
import { STATUS_TEXT, type StatusName } from "./status";

/** One shape for each status, so that it can be told apart without its colour. */
const STATUS_ICON: Record<StatusName, CodecIconName> = {
  urgent: "status-overdue",
  attention: "status-waiting",
  success: "status-done",
  progress: "status-progress",
  info: "status-confirming",
  neutral: "status-draft",
};

/** The shape of a status, in its own colour: the word beside it says the same. */
export function StatusMark({ status }: { status: StatusName }) {
  return <CodecIcon name={STATUS_ICON[status]} className="size-4.5 shrink-0" />;
}

export interface StatusLabelProps {
  status: StatusName;
  label: string;
  className?: string;
}

/** The status of a row or a page: an icon and a word, no fill (DESIGN_SYSTEM 12.1). */
export function StatusLabel({ status, label, className }: StatusLabelProps) {
  return (
    <span
      data-status={status}
      className={cn("inline-flex items-center gap-1 text-body-sm whitespace-nowrap", STATUS_TEXT[status], className)}
    >
      <StatusMark status={status} />
      {label}
    </span>
  );
}
