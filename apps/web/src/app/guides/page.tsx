"use client";

import * as React from "react";
import { BookOpenIcon, CheckCircle2Icon, PlusIcon } from "lucide-react";
import { canAuthorGuides } from "@repo/shared";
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
import { AppStudioFrame } from "@/components/studio/app-studio-frame";
import { useWorkspaceSession } from "@/components/providers";
import { api, ApiClientError } from "@/lib/api-client";

type GuideRow = Awaited<ReturnType<typeof api.listStudioGuides>>["guides"][number];

export default function GuidesPage() {
  const sessionCtx = useWorkspaceSession();
  const [guides, setGuides] = React.useState<GuideRow[]>([]);
  const [unreadRequiredCount, setUnreadRequiredCount] = React.useState(0);
  const [activeId, setActiveId] = React.useState("");
  const [loading, setLoading] = React.useState(true);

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
    setUnreadRequiredCount(res.unreadRequiredCount);
    if (res.guides[0]) {
      setActiveId((prev) => prev || res.guides[0]!.id);
    }
  }, []);

  React.useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const res = await api.listStudioGuides();
        if (!active) return;
        setGuides(res.guides);
        setUnreadRequiredCount(res.unreadRequiredCount);
        if (res.guides[0]) {
          setActiveId((prev) => prev || res.guides[0]!.id);
        }
      } catch (err) {
        if (active) {
          toast.error(err instanceof ApiClientError ? err.message : "Could not load guides.");
        }
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  const role = sessionCtx?.currentWorkspace?.actor.role ?? null;
  const isPlatformAdmin = Boolean(sessionCtx?.currentWorkspace?.actor.isPlatformAdmin);
  const canAuthor = canAuthorGuides(role, isPlatformAdmin);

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
      toast.error(err instanceof ApiClientError ? err.message : "Failed to publish guide.");
    }
  };

  const handleMarkRead = async (guideId: string) => {
    try {
      await api.markStudioGuideRead(guideId);
      await loadGuides();
      toast.success("Marked as read.");
    } catch (err) {
      toast.error(err instanceof ApiClientError ? err.message : "Action failed.");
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
          <Button variant="brand" size="sm" onClick={() => setCreateOpen(true)}>
            <PlusIcon className="size-4" />
            <span>New guide</span>
          </Button>
        ) : null
      }
    >
      <div className="grid gap-6 lg:grid-cols-12">
        {/* Left SOP sidebar inspired by ref-8 */}
        <aside className="space-y-3 rounded-2xl border border-border bg-[#141417] p-4 lg:col-span-3">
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
                <p className="px-2 pt-2 text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
                  {cat}
                </p>
                {list.map((g) => (
                  <button
                    key={g.id}
                    type="button"
                    onClick={() => setActiveId(g.id)}
                    className={`flex w-full items-center justify-between rounded-xl px-3 py-2 text-left text-xs transition-colors ${
                      g.id === activeId
                        ? "bg-secondary text-foreground"
                        : "text-muted-foreground hover:bg-secondary/40 hover:text-foreground"
                    }`}
                  >
                    <span className="truncate">{g.title}</span>
                    {g.isRead ? (
                      <CheckCircle2Icon className="size-3.5 shrink-0 text-emerald-400" />
                    ) : g.isRequired ? (
                      <span className="size-2 shrink-0 rounded-full bg-amber-400" />
                    ) : null}
                  </button>
                ))}
              </div>
            );
          })}
        </aside>

        {/* Right SOP Reader */}
        <section className="rounded-2xl border border-border bg-[#141417] p-6 lg:col-span-9">
          {loading ? (
            <Skeleton className="h-72 w-full rounded-xl" />
          ) : !activeGuide ? (
            <div className="py-16 text-center">
              <BookOpenIcon className="mx-auto mb-3 size-9 text-muted-foreground" />
              <p className="text-sm font-medium text-foreground">No studio guides yet</p>
              <p className="mt-1 text-xs text-muted-foreground">
                Publish editing SOPs, style rules, and compliance checklists for your editors.
              </p>
            </div>
          ) : (
            <div className="space-y-5">
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-background/50 p-4">
                <div>
                  <p className="text-[11px] font-medium uppercase tracking-wider text-amber-400">
                    {activeGuide.category}
                  </p>
                  <h1 className="mt-0.5 text-xl font-semibold text-foreground">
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
            <Input
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="Guide title (e.g. Studio Editing SOP)"
            />
            <div className="flex items-center justify-between gap-3">
              <select
                value={category}
                onChange={(e) =>
                  setCategory(e.target.value as "editing" | "compliance" | "onboarding")
                }
                className="flex-1 rounded-lg border border-border bg-background px-3 py-2 text-xs text-foreground"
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
            <textarea
              value={bodyMarkdown}
              onChange={(e) => setBodyMarkdown(e.target.value)}
              placeholder="Write SOP steps, export settings, naming rules..."
              className="min-h-[180px] w-full rounded-xl border border-border bg-background p-3 text-sm text-foreground"
            />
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
