export const STATUS_NAMES = [
  "urgent",
  "attention",
  "success",
  "progress",
  "info",
  "neutral",
] as const;

export type StatusName = (typeof STATUS_NAMES)[number];

/** Static class maps so Tailwind sees every name (no string-built classes). */
export const STATUS_DOT: Record<StatusName, string> = {
  urgent: "bg-status-urgent",
  attention: "bg-status-attention",
  success: "bg-status-success",
  progress: "bg-status-progress",
  info: "bg-status-info",
  neutral: "bg-status-neutral",
};

export const STATUS_TINT: Record<StatusName, string> = {
  urgent: "bg-status-urgent-tint text-status-urgent-fg",
  attention: "bg-status-attention-tint text-status-attention-fg",
  success: "bg-status-success-tint text-status-success-fg",
  progress: "bg-status-progress-tint text-status-progress-fg",
  info: "bg-status-info-tint text-status-info-fg",
  neutral: "bg-status-neutral-tint text-status-neutral-fg",
};

export const STATUS_SOLID: Record<StatusName, string> = {
  urgent: "bg-status-urgent text-status-urgent-on",
  attention: "bg-status-attention text-status-attention-on",
  success: "bg-status-success text-status-success-on",
  progress: "bg-status-progress text-status-progress-on",
  info: "bg-status-info text-status-info-on",
  neutral: "bg-status-neutral text-status-neutral-on",
};

export const STATUS_TEXT: Record<StatusName, string> = {
  urgent: "text-status-urgent-fg",
  attention: "text-status-attention-fg",
  success: "text-status-success-fg",
  progress: "text-status-progress-fg",
  info: "text-status-info-fg",
  neutral: "text-status-neutral-fg",
};

export const STATUS_BORDER: Record<StatusName, string> = {
  urgent: "border-status-urgent",
  attention: "border-status-attention",
  success: "border-status-success",
  progress: "border-status-progress",
  info: "border-status-info",
  neutral: "border-status-neutral",
};
