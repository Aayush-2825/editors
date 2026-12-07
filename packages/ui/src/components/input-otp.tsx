"use client";

import * as React from "react";
import { cn } from "../lib/utils";

export interface InputOTPProps {
  id?: string;
  value: string;
  onChange: (value: string) => void;
  length?: number;
  disabled?: boolean;
  "aria-invalid"?: boolean;
  "aria-label"?: string;
  autoFocus?: boolean;
  className?: string;
}

export function InputOTP({
  id,
  value,
  onChange,
  length = 6,
  disabled = false,
  "aria-invalid": ariaInvalid,
  "aria-label": ariaLabel = "One-time verification code",
  autoFocus = false,
  className,
}: InputOTPProps) {
  const inputsRef = React.useRef<Array<HTMLInputElement | null>>([]);
  const digits = Array.from({ length }, (_, idx) => value[idx] ?? "");

  const updateDigit = (index: number, nextChar: string) => {
    const cleaned = nextChar.replace(/[^a-zA-Z0-9]/g, "");
    if (!cleaned) {
      const next = digits.map((d, i) => (i === index ? "" : d)).join("");
      onChange(next);
      return;
    }

    if (cleaned.length > 1) {
      const merged = cleaned.slice(0, length);
      onChange(merged);
      const focusIdx = Math.min(merged.length, length - 1);
      inputsRef.current[focusIdx]?.focus();
      return;
    }

    const next = digits.map((d, i) => (i === index ? cleaned : d)).join("");
    onChange(next);
    if (index < length - 1) {
      inputsRef.current[index + 1]?.focus();
    }
  };

  const handleKeyDown = (
    index: number,
    event: React.KeyboardEvent<HTMLInputElement>,
  ) => {
    if (event.key === "Backspace" && !digits[index] && index > 0) {
      event.preventDefault();
      const next = digits.map((d, i) => (i === index - 1 ? "" : d)).join("");
      onChange(next);
      inputsRef.current[index - 1]?.focus();
    } else if (event.key === "ArrowLeft" && index > 0) {
      event.preventDefault();
      inputsRef.current[index - 1]?.focus();
    } else if (event.key === "ArrowRight" && index < length - 1) {
      event.preventDefault();
      inputsRef.current[index + 1]?.focus();
    }
  };

  const handlePaste = (event: React.ClipboardEvent<HTMLInputElement>) => {
    const pasted = event.clipboardData
      .getData("text")
      .replace(/[^a-zA-Z0-9]/g, "")
      .slice(0, length);
    if (!pasted) return;
    event.preventDefault();
    onChange(pasted);
    const focusIdx = Math.min(pasted.length, length - 1);
    inputsRef.current[focusIdx]?.focus();
  };

  return (
    <div
      data-slot="input-otp"
      role="group"
      aria-label={ariaLabel}
      className={cn("flex items-center gap-2", className)}
    >
      {digits.map((digit, index) => (
        <input
          key={index}
          id={index === 0 ? id : undefined}
          ref={(el) => {
            inputsRef.current[index] = el;
          }}
          type="text"
          inputMode="numeric"
          autoComplete={index === 0 ? "one-time-code" : "off"}
          autoFocus={autoFocus && index === 0}
          maxLength={length}
          disabled={disabled}
          aria-invalid={ariaInvalid}
          aria-label={`Digit ${index + 1} of ${length}`}
          value={digit}
          onChange={(e) => updateDigit(index, e.target.value)}
          onKeyDown={(e) => handleKeyDown(index, e)}
          onPaste={handlePaste}
          className={cn(
            "studio-tabular flex h-11 w-10 sm:w-11 items-center justify-center rounded-md border border-input bg-background/80 text-center font-mono text-base font-semibold text-foreground shadow-xs transition-[border-color,box-shadow] duration-150 outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/45 disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-destructive/25",
          )}
        />
      ))}
    </div>
  );
}
