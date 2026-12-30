"use client";

import * as React from "react";
import { CheckCircle2Icon, PlusIcon } from "lucide-react";
import {
  Badge,
  Button,
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  Input,
  Skeleton,
  toast,
} from "@repo/ui";
import { useWorkspaceSession } from "@/components/providers";
import { AppStudioFrame } from "@/components/studio/app-studio-frame";
import { Button as ReasonButton } from "@/components/ui/button";
import { api, type Perm } from "@/lib/api-client";
import { locked, offers } from "@/lib/perm";
import { errorCopy, readOnlyReason } from "@/lib/reason-copy";
import { CodecArt } from "@/components/icons/codec-art";

type GuideRow = Awaited<ReturnType<typeof api.listStudioGuides>>["guides"][number];

export default function GuidesPage() {
  const isOwner = useWorkspaceSession()?.currentWorkspace?._perm?.actions.includes("view_billing") ?? false;
  const [guides, setGuides] = React.useState<GuideRow[]>([]);
  const [unreadRequiredCount, setUnreadRequiredCount] = React.useState(0);
  const [activeId, setActiveId] = React.useState("");
  const [loading, setLoading] = React.useState(true);
  const [perm, setPerm] = React.useState<Perm>();

  const [createOpen, setCreateOpen] = React.useState(false);
  const [title, setTitle] = React.useState("");
  const [category, setCategory] = React.useState<"editing" | "compliance" | "onboarding">(
    "editing",
  );
  const [isRequired, setIsRequired] = React.useState(true);
  const [bodyMarkdown, setBodyMarkdown] = React.useState("");

  const loadGuides = React.useCallback(async () => {
    const res = await api.listStudioGuides();
    setGuides(res.guides);
    setPerm(res._perm);
    setUnreadRequiredCount(res.unreadRequiredCount);
    if (res.guides[0]) {
      setActiveId((prev) => prev || res.guides[0]!.id);
    }
  }, [setActiveId]);

  React.useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const res = await api.listStudioGuides();
        if (!active) return;
        setGuides(res.guides);
        setPerm(res._perm);
        setUnreadRequiredCount(res.unreadRequiredCount);
        if (res.guides[0]) {
          setActiveId((prev) => prev || res.guides[0]!.id);
        }
      } catch (err) {
        if (active) {
          toast.error(errorCopy(err, "Could not load guides."));
        }
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  const canAuthor = offers(perm, "manage_guides");

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim()) return;
    try {
      const res = await api.createStudioGuide({
        title: title.trim(),
        category,
        isRequired,
        bodyMarkdown,
      });
      setTitle("");
      setBodyMarkdown("");
      setCreateOpen(false);
      await loadGuides();
      setActiveId(res.guide.id);
      toast.success("Guide published.");
    } catch (err) {
      toast.error(errorCopy(err, "Failed to publish guide."));
    }
  };

  const handleMarkRead = async (guideId: string) => {
    try {
      await api.markStudioGuideRead(guideId);
      await loadGuides();
      toast.success("Marked as read.");
    } catch (err) {
      toast.error(errorCopy(err, "Action failed."));
    }
  };

  const activeGuide = guides.find((g) => g.id === activeId) ?? null;

  return (
    <AppStudioFrame
      mode="tenant"
      workspaceName="Studio"
      breadcrumbs={[{ label: "Guides" }]}
      pageTitle="Studio Guides & SOPs"
      headerActions={
        canAuthor ? (
          <ReasonButton
            flat
            variant="primary"
            size="sm"
            disabledReason={locked(perm, "manage_guides") ? readOnlyReason(isOwner) : undefined}
            onClick={() => setCreateOpen(true)}
          >
            <PlusIcon className="size-4" />
            <span>New guide</span>
          </ReasonButton>
        ) : null
      }
    >
      <div className="grid gap-6 lg:grid-cols-12">
        {/* Left SOP sidebar inspired by ref-8 */}
        <aside aria-label="Guides" className="space-y-3 rounded-2xl border border-border bg-surface p-4 lg:col-span-3">
          <div className="flex items-center justify-between rounded-xl border border-border bg-background/50 px-3 py-2 text-xs">
            <span className="text-muted-foreground">Required unread</span>
            <Badge variant={unreadRequiredCount > 0 ? "warning" : "success"}>
              {unreadRequiredCount}
            </Badge>
          </div>

          {(["editing", "compliance", "onboarding"] as const).map((cat) => {
            const list = guides.filter((g) => g.category === cat);
            if (list.length === 0) return null;
            return (
              <div key={cat} className="space-y-1">
                <p className="px-2 pt-2 text-xs font-medium uppercase tracking-wider text-muted-foreground">
                  {cat}
                </p>
                {list.map((g) => (
                  <button
                    key={g.id}
                    type="button"
                    aria-current={g.id === activeId ? "true" : undefined}
                    onClick={() => setActiveId(g.id)}
                    className={`flex w-full items-center justify-between rounded-xl px-3 py-2 text-left text-xs transition-colors ${
                      g.id === activeId
                        ? "bg-secondary text-foreground"
                        : "text-muted-foreground hover:bg-secondary/40 hover:text-foreground"
                    }`}
                  >
                    <span className="truncate">{g.title}</span>
                    {g.isRead ? (
                      <CheckCircle2Icon role="img" aria-label="Read" className="size-3.5 shrink-0 text-emerald-400" />
                    ) : g.isRequired ? (
                      <span className="size-2 shrink-0 rounded-full bg-amber-400">
                        <span className="sr-only">Required, not read yet</span>
                      </span>
                    ) : null}
                  </button>
                ))}
              </div>
            );
          })}
        </aside>

        {/* Right SOP Reader */}
        <section className="rounded-2xl border border-border bg-surface p-6 lg:col-span-9">
          {loading ? (
            <Skeleton className="h-72 w-full rounded-xl" />
          ) : !activeGuide ? (
            <div className="py-16 text-center">
              <CodecArt name="doc" className="mx-auto mb-3" />
              <p className="text-sm font-medium text-foreground">No studio guides yet</p>
              <p className="mt-1 text-xs text-muted-foreground">
                Publish editing SOPs, style rules, and compliance checklists for your editors.
              </p>
            </div>
          ) : (
            <div className="space-y-5">
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-background/50 p-4">
                <div>
                  <p className="text-xs font-medium uppercase tracking-wider text-amber-400">
                    {activeGuide.category}
                  </p>
                  <h1 className="mt-0.5 text-h1 tracking-heading text-foreground">
                    {activeGuide.title}
                  </h1>
                </div>
                {activeGuide.isRead ? (
                  <Badge variant="success">Read & acknowledged</Badge>
                ) : (
                  <Button
                    size="sm"
                    variant="brand"
                    onClick={() => void handleMarkRead(activeGuide.id)}
                  >
                    <CheckCircle2Icon className="size-3.5" />
                    <span>Mark as read</span>
                  </Button>
                )}
              </div>

              <div className="whitespace-pre-wrap text-sm leading-relaxed text-foreground/90">
                {activeGuide.bodyMarkdown || "No SOP content added yet."}
              </div>
            </div>
          )}
        </section>
      </div>

      <Dialog open={createOpen} onOpenChange={setCreateOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Publish studio guide</DialogTitle>
          </DialogHeader>
          <form onSubmit={(e) => void handleCreate(e)} className="space-y-4">
            <div className="space-y-1.5">
              <label htmlFor="guide-title" className="text-xs font-medium text-muted-foreground">
                Title
              </label>
              <Input
                id="guide-title"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="e.g. Studio Editing SOP"
              />
            </div>
            <div className="flex items-center justify-between gap-3">
              <select
                aria-label="Category"
                value={category}
                onChange={(e) =>
                  setCategory(e.target.value as "editing" | "compliance" | "onboarding")
                }
                className="flex-1 rounded-lg border border-control bg-background px-3 py-2 text-xs text-foreground"
              >
                <option value="editing">Editing</option>
                <option value="compliance">Compliance</option>
                <option value="onboarding">Onboarding</option>
              </select>
              <label className="flex items-center gap-2 text-xs text-foreground">
                <input
                  type="checkbox"
                  checked={isRequired}
                  onChange={(e) => setIsRequired(e.target.checked)}
                />
                Required reading
              </label>
            </div>
            <div className="space-y-1.5">
              <label htmlFor="guide-body" className="text-xs font-medium text-muted-foreground">
                Text
              </label>
              <textarea
                id="guide-body"
                value={bodyMarkdown}
                onChange={(e) => setBodyMarkdown(e.target.value)}
                placeholder="Write SOP steps, export settings, naming rules..."
                className="min-h-45 w-full rounded-xl border border-control bg-background p-3 text-sm text-foreground"
              />
            </div>
            <div className="flex justify-end gap-2">
              <Button type="button" variant="outline" onClick={() => setCreateOpen(false)}>
                Cancel
              </Button>
              <Button type="submit" disabled={!title.trim()}>
                Publish
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
    </AppStudioFrame>
  );
}
