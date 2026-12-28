"use client";

/** A thing a block points at, for the team. What is not available says so and nothing else. */
import * as React from "react";
import Link from "next/link";
import type { Reference, ResolvedReference } from "@repo/shared";
import { Button, flatButtonVariants } from "@/components/ui/button";
import { MediaGlyph, type GlyphShape } from "@/components/ui/media-glyph";
import { formatTimecode } from "@/components/ui/timecode";
import { useToast } from "@/components/ui/toast";
import { api } from "@/lib/api-client";
import { errorCopy } from "@/lib/reason-copy";
import { isPictureName } from "@/lib/script-media";
import { useResolve, useRetry } from "./references";

const Line = ({ children }: { children: React.ReactNode }) => <p className="py-2 text-body-sm text-fg-muted">{children}</p>;


export function MediaCard({ reference }: { reference: Reference }) {
  const item = useResolve()(reference);
  const retry = useRetry()(reference);
  if (!item && retry) {
    return (
      <div className="flex flex-wrap items-center gap-2 py-1">
        <p className="text-body-sm text-fg-muted">Could not be loaded.</p>
        <Button flat size="sm" variant="ghost" onClick={retry}>
          Try again
        </Button>
      </div>
    );
  }
  if (!item) return <Line>Loading…</Line>;
  if (!item.available) return <Line>Not available</Line>;
  return <Shown item={item} />;
}

function Picture({ src, shape, isWide }: { src: string | null; shape: GlyphShape; isWide?: boolean }) {
  const [broken, setBroken] = React.useState<string | null>(null);
  return (
    <span className={isWide ? "block w-full" : "block w-40 shrink-0"}>
      {src && broken !== src ? (
        // A signed address that runs out: the image optimiser would keep the file past it.
        // eslint-disable-next-line @next/next/no-img-element
        <img src={src} alt="" className="w-full border border-frame bg-surface" onError={() => setBroken(src)} />
      ) : (
        <MediaGlyph shape={shape} />
      )}
    </span>
  );
}

function Card({ picture, title, meta, action }: { picture?: React.ReactNode; title: string; meta: string; action?: React.ReactNode }) {
  return (
    <div className="flex w-full flex-wrap items-center gap-3 py-2">
      {picture}
      <div className="min-w-0 flex-1">
        <p className="break-words text-body text-fg-primary">{title}</p>
        {meta ? <p className="text-caption text-fg-muted">{meta}</p> : null}
      </div>
      {action}
    </div>
  );
}

const Open = ({ href, children }: { href: string; children: string }) => (
  <Link href={href} className={flatButtonVariants({ variant: "ghost", size: "sm" })}>
    {children}
  </Link>
);

function Shown({ item }: { item: Extract<ResolvedReference, { available: true }> }) {
  const { push } = useToast();
  if (item.kind === "deliverable") {
    const { view } = item;
    const project = encodeURIComponent(view.projectId);
    return (
      <Card
        picture={<Picture src={view.posterUrl} shape="video" />}
        title={view.name}
        meta={[view.version ? `v${view.version.versionNumber}` : "Planned", view.version?.durationMs ? formatTimecode(view.version.durationMs) : ""].filter(Boolean).join(" · ")}
        action={
          view.version ? (
            <Open href={`/projects/${project}/videos/${encodeURIComponent(view.version.id)}`}>{view.playable ? "Play" : "Open"}</Open>
          ) : undefined
        }
      />
    );
  }
  if (item.kind === "project_file") {
    const { view } = item;
    const open = async () => {
      // Opened before the address is known, or the browser takes it for a pop-up.
      const tab = window.open("about:blank", "_blank");
      try {
        const { url } = await api.getRawFileUrl(view.projectId, view.id, view.playable ? "playback" : "download");
        if (tab) {
          tab.opener = null;
          tab.location.href = url;
        }
      } catch (error) {
        tab?.close();
        push({ message: errorCopy(error, "The file could not be opened."), tone: "urgent" });
      }
    };
    const isImage = isPictureName(view.name);
    const isPicture = isImage && view.posterUrl !== null;
    const card = (
      <Card
        picture={isPicture ? undefined : <Picture src={view.posterUrl} shape={isImage ? "image" : view.playable ? "video" : "file"} />}
        title={view.name}
        meta={view.durationMs ? formatTimecode(view.durationMs) : ""}
        action={
          <Button flat size="sm" variant="ghost" onClick={() => void open()}>
            {view.playable ? "Play" : "Open"}
          </Button>
        }
      />
    );
    return isPicture ? (
      <div className="w-full">
        <Picture src={view.posterUrl} shape="image" isWide />
        {card}
      </div>
    ) : (
      card
    );
  }
  if (item.kind === "task") {
    const { view } = item;
    return (
      <Card
        title={view.title}
        meta={[view.status.label, view.assignee?.name].filter(Boolean).join(" · ")}
        action={<Open href={`/tasks?project=${encodeURIComponent(view.projectId)}&task=${encodeURIComponent(view.id)}`}>Open task</Open>}
      />
    );
  }
  if (item.kind === "library_item") {
    return <Card title={item.view.title} meta={item.view.fileName} action={<Open href="/library">Open library</Open>} />;
  }
  // A script points at none of the other kinds; a canvas does, and draws them itself.
  if (item.kind !== "script") return <Line>Not available</Line>;
  return <Card title={item.view.title} meta="Script" action={<Open href={`/scripts/${encodeURIComponent(item.view.id)}`}>Open</Open>} />;
}
