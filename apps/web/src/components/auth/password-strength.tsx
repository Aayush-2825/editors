import * as React from "react";
import { STATUS_DOT, STATUS_TEXT, type StatusName } from "@/components/ui/status";
import { cn } from "@/lib/cn";

export interface PasswordStrength {
  level: 0 | 1 | 2 | 3;
  label: string;
}

const MIN_LENGTH = 12;

/**
 * A hint only: the server's rule is the 12 character minimum. Three kinds of
 * character, or 16 characters, reads as strong.
 */
export function passwordStrength(password: string): PasswordStrength {
  if (!password) return { level: 0, label: "Use at least 12 characters." };
  if (password.length < MIN_LENGTH) return { level: 1, label: "Too short: use at least 12 characters." };
  const kinds = [/[a-z]/, /[A-Z]/, /\d/, /[^A-Za-z0-9]/].filter((kind) => kind.test(password)).length;
  const onlyRepeats = new Set(password).size < 5;
  if (!onlyRepeats && (kinds >= 3 || password.length >= 16)) return { level: 3, label: "Strong password." };
  return { level: 2, label: "Fair password: longer or more varied is stronger." };
}

const TONE: Record<1 | 2 | 3, StatusName> = { 1: "urgent", 2: "attention", 3: "success" };

export function PasswordStrengthBar({ password, id }: { password: string; id?: string }) {
  const { level, label } = passwordStrength(password);
  return (
    <div className="flex flex-col gap-1.5">
      <div aria-hidden="true" className="grid grid-cols-3 gap-1">
        {[1, 2, 3].map((segment) => (
          <span
            key={segment}
            data-filled={segment <= level}
            className={cn("h-1 rounded-full", level && segment <= level ? STATUS_DOT[TONE[level]] : "track-hatch")}
          />
        ))}
      </div>
      <p id={id} aria-live="polite" className={cn("text-caption", level ? STATUS_TEXT[TONE[level]] : "text-fg-muted")}>
        {label}
      </p>
    </div>
  );
}
