import * as React from "react";
import { Card } from "@/components/ui/card";

export interface AuthCardProps {
  title: string;
  subtitle?: string;
  children: React.ReactNode;
  footer?: React.ReactNode;
}

/**
 * The frame of the auth screens: one centred card on the canvas, comfortable
 * density, no rail (DESIGN_SYSTEM 2.7 and 4).
 */
export function AuthCard({ title, subtitle, children, footer }: AuthCardProps) {
  return (
    <main
      data-density="comfortable"
      className="flex min-h-dvh w-full flex-col items-center justify-center gap-4 bg-canvas px-4 py-8 text-fg-primary"
    >
      <p className="text-h3 text-fg-strong">Codec Studio</p>
      <Card className="flex w-full max-w-md flex-col gap-6">
        <div className="flex flex-col gap-1">
          <h1 className="text-h1 text-fg-strong">{title}</h1>
          {subtitle ? <p className="text-fg-secondary">{subtitle}</p> : null}
        </div>
        <div>{children}</div>
      </Card>
      {footer ? <div className="text-center text-caption text-fg-secondary">{footer}</div> : null}
    </main>
  );
}
