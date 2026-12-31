"use client";

/**
 * The workspace's search (Cmd+K). Before anything is typed it says what can be searched and
 * offers the reader's own pages, which the frame takes from the server-filtered rail.
 */
import * as React from "react";
import Link from "next/link";
import { api } from "@/lib/api-client";
import { taskHref } from "@/lib/hierarchy";
import { Button } from "./button";
import { Dialog, DialogContent } from "./dialog";
import { Input } from "./input";
import { useToast } from "./toast";

/** As high as each other: 32px, 44 on a phone. */
const HEIGHT = "h-control-cta max-md:h-11";
const LINK =
  "flex min-h-control-flat items-center truncate rounded-control px-2 text-body-sm text-fg-primary hover:bg-raised hover:text-fg-strong max-md:min-h-11 pointer-coarse:min-h-11";

export interface SearchDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  workspaceName: string;
  jumpLinks: readonly { label: string; href: string }[];
}

type Results = Awaited<ReturnType<typeof api.searchWorkspace>>;

export function SearchDialog({ open, onOpenChange, workspaceName, jumpLinks }: SearchDialogProps) {
  const { push } = useToast();
  const [query, setQuery] = React.useState("");
  const [results, setResults] = React.useState<Results | null>(null);

  const search = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!query.trim()) return;
    try {
      setResults(await api.searchWorkspace(query.trim()));
    } catch {
      push({ message: "Search failed.", tone: "urgent" });
    }
  };

  const group = (title: string, links: readonly { key: string; label: string; href: string }[]) =>
    links.length > 0 ? (
      <section aria-label={title}>
        <h3 className="px-2 text-caption text-fg-muted">{title}</h3>
        <ul>
          {links.map((link) => (
            <li key={link.key}>
              <Link href={link.href} onClick={() => onOpenChange(false)} className={LINK}>
                <span className="truncate">{link.label}</span>
              </Link>
            </li>
          ))}
        </ul>
      </section>
    ) : null;

  const shown = results && query.trim() ? results : null;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent flat title={`Search ${workspaceName}`} className="rounded-panel">
        <div className="flex flex-col gap-3">
          <form className="controls-regular flex gap-2" onSubmit={(event) => void search(event)}>
            <Input
              flat
              aria-label={`Search ${workspaceName}`}
              value={query}
              maxLength={120}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Search projects, tasks, messages"
              className={HEIGHT}
            />
            <Button flat type="submit" variant="primary" className={HEIGHT}>
              Search
            </Button>
          </form>
          {shown ? (
            <div className="flex max-h-72 flex-col gap-3 overflow-y-auto">
              {group("Projects", shown.projects.map((p) => ({ key: p.id, label: p.name, href: `/projects/${encodeURIComponent(p.id)}` })))}
              {group("Tasks", shown.tasks.map((t) => ({ key: t.id, label: t.title, href: taskHref(t.projectId, t.id) })))}
              {group("Messages", shown.messages.map((m) => ({ key: m.id, label: m.body, href: `/chat?channelId=${encodeURIComponent(m.channelId)}` })))}
              {shown.projects.length + shown.tasks.length + shown.messages.length === 0 ? (
                <p className="py-4 text-center text-body-sm text-fg-secondary">No matching results found.</p>
              ) : null}
            </div>
          ) : (
            <>
              <p className="text-body-sm text-fg-secondary">Type a name or a word and press Enter.</p>
              {group("Jump to", jumpLinks.map((link) => ({ key: link.href, ...link })))}
            </>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
