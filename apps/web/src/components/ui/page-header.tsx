"use client";

import * as React from "react";
import Link from "next/link";
import { cn } from "@/lib/cn";
import { Button, buttonVariants, flatButtonVariants, type ButtonVariant } from "./button";
import { ConfirmButton } from "./confirm-button";

/**
 * One action, described as data. PageHeader renders it, so a page cannot put
 * a second solid button in the header: `primaryAction` is one object, not a list.
 */
export interface HeaderAction {
  label: string;
  icon?: React.ReactNode;
  onClick?: () => void;
  /** Renders a link-styled button instead. */
  href?: string;
  loading?: boolean;
  /** Fixed-copy reason the action is unavailable right now. */
  disabledReason?: string;
  /** Turns the action into a ConfirmButton with this armed label. */
  confirmLabel?: string;
}

export interface PageHeaderProps {
  title: string;
  /** Status chip, due date, counts; rendered under the title. */
  meta?: React.ReactNode;
  /** At most one: the type is a single object, not an array. */
  primaryAction?: HeaderAction;
  secondaryActions?: readonly HeaderAction[];
  /** Icon buttons about the page itself, such as its shortcuts. */
  tools?: React.ReactNode;
  tabs?: React.ReactNode;
  className?: string;
  /** The flat look of DESIGN_SYSTEM section 12. New and moved screens set it. */
  flat?: boolean;
}

function ActionButton({ action, variant, flat }: { action: HeaderAction; variant: ButtonVariant; flat: boolean }) {
  const content = (
    <>
      {action.icon}
      {action.label}
    </>
  );
  if (action.confirmLabel && action.onClick) {
    return (
      <ConfirmButton
        label={content}
        confirmLabel={action.confirmLabel}
        onConfirm={action.onClick}
        flat={flat}
        variant={variant}
        loading={action.loading}
        disabledReason={action.disabledReason}
      />
    );
  }
  if (action.href && !action.disabledReason) {
    return (
      <Link href={action.href} className={(flat ? flatButtonVariants : buttonVariants)({ variant })}>
        {content}
      </Link>
    );
  }
  return (
    <Button
      flat={flat}
      variant={variant}
      onClick={action.onClick}
      loading={action.loading}
      disabledReason={action.disabledReason}
    >
      {content}
    </Button>
  );
}

export function PageHeader({
  title,
  meta,
  primaryAction,
  secondaryActions = [],
  tools,
  tabs,
  className,
  flat = false,
}: PageHeaderProps) {
  return (
    // The space under the top bar is the header's own, so that no page can lose it.
    <header className={cn("flex flex-col gap-3", flat && "pt-4", className)}>
      <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
        <div className="min-w-0">
          <h1 className="text-h1 text-fg-strong">{title}</h1>
          {meta ? (
            <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-body-sm text-fg-secondary">
              {meta}
            </div>
          ) : null}
        </div>
        {primaryAction || secondaryActions.length > 0 || tools ? (
          <div className="flex flex-wrap items-center gap-2">
            {tools}
            {secondaryActions.map((action) => (
              <ActionButton key={action.label} action={action} variant="secondary" flat={flat} />
            ))}
            {primaryAction ? <ActionButton action={primaryAction} variant="primary" flat={flat} /> : null}
          </div>
        ) : null}
      </div>
      {tabs}
    </header>
  );
}
