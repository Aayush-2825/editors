import { cn } from "@/lib/cn";

export interface AvatarProps {
  name: string;
  src?: string | null;
  size?: "sm" | "md" | "lg";
  className?: string;
}

const SIZE = {
  sm: "size-6 text-caption",
  md: "size-8 text-body-sm",
  lg: "size-10 text-h3",
} as const;

export function initialsOf(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  const first = parts[0]?.[0] ?? "";
  const last = parts.length > 1 ? (parts[parts.length - 1]?.[0] ?? "") : "";
  return `${first}${last}`.toUpperCase();
}

/** The name is announced; the picture is decoration. */
export function Avatar({ name, src, size = "md", className }: AvatarProps) {
  return (
    <span
      role="img"
      aria-label={name}
      className={cn(
        "inline-flex shrink-0 items-center justify-center overflow-hidden rounded-full",
        "bg-selected font-semibold text-fg-primary",
        SIZE[size],
        className,
      )}
    >
      {src ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={src} alt="" className="size-full object-cover" />
      ) : (
        <span aria-hidden="true">{initialsOf(name)}</span>
      )}
    </span>
  );
}

export interface AvatarStackProps {
  people: readonly { id: string; name: string; src?: string | null }[];
  /** Shown before collapsing into +N. DESIGN_SYSTEM 5: max 4. */
  max?: number;
  size?: AvatarProps["size"];
}

export const AVATAR_STACK_MAX = 4;

export function AvatarStack({ people, max = AVATAR_STACK_MAX, size = "sm" }: AvatarStackProps) {
  const limit = Math.min(max, AVATAR_STACK_MAX);
  const shown = people.slice(0, limit);
  const extra = people.length - shown.length;
  return (
    <span
      role="group"
      aria-label={people.map((p) => p.name).join(", ")}
      className="inline-flex items-center -space-x-1.5"
    >
      {shown.map((person) => (
        <Avatar
          key={person.id}
          name={person.name}
          src={person.src}
          size={size}
          className="ring-2 ring-surface"
        />
      ))}
      {extra > 0 ? (
        <span
          className={cn(
            "inline-flex items-center justify-center rounded-full bg-raised px-1.5 font-semibold",
            "text-fg-secondary ring-2 ring-surface",
            SIZE[size],
          )}
        >
          +{extra}
        </span>
      ) : null}
    </span>
  );
}
