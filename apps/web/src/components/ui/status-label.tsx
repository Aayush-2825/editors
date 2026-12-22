import {
  CircleAlertIcon,
  CircleCheckIcon,
  CircleDashedIcon,
  CircleIcon,
  ClockIcon,
  InfoIcon,
  type LucideIcon,
} from "lucide-react";
import { cn } from "@/lib/cn";
import { ICON_STROKE } from "@/lib/icon-stroke";
import { STATUS_TEXT, type StatusName } from "./status";

/** One shape for each status, so that it can be told apart without its colour. */
const STATUS_ICON: Record<StatusName, LucideIcon> = {
  urgent: CircleAlertIcon,
  attention: ClockIcon,
  success: CircleCheckIcon,
  progress: CircleDashedIcon,
  info: InfoIcon,
  neutral: CircleIcon,
};

/** The shape of a status, in the colour of the text around it. */
export function StatusMark({ status }: { status: StatusName }) {
  const Icon = STATUS_ICON[status];
  return <Icon aria-hidden="true" strokeWidth={ICON_STROKE} className="size-3.5 shrink-0" />;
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
