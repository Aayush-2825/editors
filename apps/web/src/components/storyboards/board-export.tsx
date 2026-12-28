"use client";

/** A PDF of one published version: asked for, waited for, then taken. */
import * as React from "react";
import { useQuery } from "@tanstack/react-query";
import { Button, flatButtonVariants } from "@/components/ui/button";
import { Select } from "@/components/ui/select";
import { useToast } from "@/components/ui/toast";
import { errorCopy } from "@/lib/reason-copy";
import { safeHref } from "@/lib/safe-href";
import type { BoardExport } from "@/lib/storyboard-wire";

export interface PdfExportProps {
  /** Ask for the file in this layout. */
  request: (layout: 1 | 4 | 6) => Promise<{ export: BoardExport }>;
  read: (exportId: string) => Promise<{ export: BoardExport }>;
  /** What the button says. */
  label?: string;
}

export function PdfExport({ request, read, label = "Make PDF" }: PdfExportProps) {
  const { push } = useToast();
  const [layout, setLayout] = React.useState<1 | 4 | 6>(4);
  const [made, setMade] = React.useState<string | null>(null);
  const [asking, setAsking] = React.useState(false);
  const state = useQuery({
    queryKey: ["storyboard-export", made],
    queryFn: async () => (await read(made!)).export,
    enabled: made !== null,
    refetchInterval: ({ state }) => (state.data?.status === "pending" || !state.data ? 2000 : false),
    gcTime: 0,
  });
  const file = state.data;
  const href = file?.status === "ready" ? safeHref(file.url ?? "") : undefined;
  const isWaiting = made !== null && !state.error && (!file || file.status === "pending");

  return (
    <div className="flex flex-wrap items-center gap-2">
      <Select aria-label="Frames on a page" className="w-auto" value={String(layout)} onChange={(event) => setLayout(Number(event.target.value) as 1 | 4 | 6)}>
        <option value="1">1 frame a page</option>
        <option value="4">4 frames a page</option>
        <option value="6">6 frames a page</option>
      </Select>
      <Button
        flat
        loading={asking || isWaiting}
        onClick={async () => {
          setAsking(true);
          setMade(null);
          try {
            setMade((await request(layout)).export.id);
          } catch (error) {
            push({ message: errorCopy(error, "The PDF could not be made."), tone: "urgent" });
          }
          setAsking(false);
        }}
      >
        {label}
      </Button>
      {isWaiting ? (
        <p role="status" className="text-body-sm text-fg-secondary">
          Making the file…
        </p>
      ) : null}
      {href ? (
        <a href={href} rel="noopener noreferrer" target="_blank" className={flatButtonVariants({ variant: "ghost" })}>
          Download PDF
        </a>
      ) : null}
      {state.error || file?.status === "failed" ? (
        <p role="alert" className="text-body-sm text-status-urgent-fg">
          The PDF could not be made. Try again.
        </p>
      ) : null}
    </div>
  );
}
