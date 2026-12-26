"use client";

import * as React from "react";
import {
  BellIcon,
  Building2Icon,
  KeyRoundIcon,
  Link2Icon,
  MailIcon,
  PlusIcon,
  SearchIcon,
  ShieldCheckIcon,
  UsersIcon,
} from "lucide-react";
import { TENANT_ROLES, type WorkspaceRole } from "@repo/shared";
import {
  ArcGauge,
  AvatarStack,
  BrandMark,
  Button,
  CLIP_COLORS,
  ColourBars,
  CountNumeral,
  EmptyIllustration,
  FilmLeader,
  Input,
  InviteFlowDiagram,
  InviteTimeline,
  LevelMeter,
  MemberFrameStrip,
  RenderBar,
  RingGauge,
  RoleGlyph,
  StatusGlyph,
  Tabs,
  TabsList,
  TabsTrigger,
  TooltipProvider,
  formatRoleLabel,
  getInitials,
} from "@repo/ui";

import { ICON_STROKE } from "@/lib/icon-stroke";
const SAMPLE_AVATARS = [
  { id: "mem_1", name: "Aria Vance" },
  { id: "mem_2", name: "Marcus Chen" },
  { id: "mem_3", name: "Elena Rostova" },
  { id: "mem_4", name: "Devon Brooks" },
  { id: "mem_5", name: "Sora Takahashi" },
  { id: "mem_6", name: "Liam Patel" },
];

const ALL_ROLES: WorkspaceRole[] = ["platform_admin", ...TENANT_ROLES];

const SAMPLE_FRAMES = [
  { id: "mem_1", name: "Aria Vance", twoFactorEnabled: true },
  { id: "mem_2", name: "Marcus Chen", twoFactorEnabled: true },
  { id: "mem_3", name: "Elena Rostova", twoFactorEnabled: false },
];

const SAMPLE_FRAMES_FULL = Array.from({ length: 14 }).map((_, i) => ({
  id: `mem_${i + 1}`,
  name: `Member ${i + 1}`,
  twoFactorEnabled: i % 3 !== 2,
}));

export function DesignBoardClient() {
  const [tab, setTab] = React.useState("password");
  const [playheadTab, setPlayheadTab] = React.useState("members");

  return (
    <TooltipProvider>
      <div className="min-h-dvh bg-background text-foreground">
        <div className="mx-auto flex w-full max-w-300 flex-col gap-12 px-6 py-12">
          {/* Header */}
          <header className="flex flex-wrap items-end justify-between gap-4 border-b border-border pb-6">
            <div className="flex items-center gap-3.5">
              <span className="flex size-10 items-center justify-center rounded-md bg-accent-bg text-accent-fg">
                <BrandMark className="size-5" />
              </span>
              <div className="flex flex-col gap-1">
                <h1 className="text-display text-foreground">
                  Codec Studio design board
                </h1>
                <p className="text-caption text-muted-foreground">
                  Plus Jakarta Sans · 4px grid · 1.5px stroke · medium-saturation clip colours
                </p>
              </div>
            </div>
            <span className="studio-tabular font-mono text-caption text-tertiary-foreground">
              01:00:00:00
            </span>
          </header>

          {/* 1. Type Scale */}
          <section className="flex flex-col gap-5">
            <h2 className="text-title text-foreground">Type scale</h2>
            <div className="divide-y divide-border rounded-lg border border-border bg-card">
              {[
                {
                  role: "Display",
                  spec: "48 / 1.0 · 500 · -0.035em",
                  cls: "text-display text-foreground",
                  sample: "Good morning, Aria",
                },
                {
                  role: "Stat number",
                  spec: "56 / 1.0 · 500 · -0.03em · tabular",
                  cls: "text-stat text-foreground",
                  sample: "67%",
                },
                {
                  role: "Title",
                  spec: "28 / 1.15 · 500 · -0.025em",
                  cls: "text-title text-foreground",
                  sample: "Team & Access",
                },
                {
                  role: "Heading",
                  spec: "20 / 1.25 · 500 · -0.015em",
                  cls: "text-heading text-foreground",
                  sample: "Invite studio member",
                },
                {
                  role: "Body large",
                  spec: "16 / 1.5 · 400 · 0",
                  cls: "text-body-lg text-foreground",
                  sample: "Acme Post review session",
                },
                {
                  role: "Body",
                  spec: "14 / 1.45 · 400 · 0",
                  cls: "text-body text-foreground",
                  sample: "Aria Vance invited Marcus Chen to Northstar cut.",
                },
                {
                  role: "Label",
                  spec: "13 / 1.3 · 500 · 0",
                  cls: "text-label text-foreground",
                  sample: "Manage team & invites",
                },
                {
                  role: "Caption",
                  spec: "12 / 1.35 · 400 · +0.005em",
                  cls: "text-caption text-muted-foreground",
                  sample: "2 minutes ago · Mon, Dec 7",
                },
                {
                  role: "Mono (timecode & IDs only)",
                  spec: "12 / 1.35 · tabular",
                  cls: "studio-tabular font-mono text-caption text-muted-foreground",
                  sample: "01:14:22:08 · usr_01j9k4",
                },
              ].map((row) => (
                <div
                  key={row.role}
                  className="grid grid-cols-1 gap-2 px-5 py-4 md:grid-cols-12 md:items-baseline"
                >
                  <div className="md:col-span-3">
                    <p className="text-label text-foreground">{row.role}</p>
                    <p className="text-caption text-tertiary-foreground">{row.spec}</p>
                  </div>
                  <div className="md:col-span-9">
                    <p className={row.cls}>{row.sample}</p>
                  </div>
                </div>
              ))}
            </div>
          </section>

          {/* 2. Clip Colours & Avatars */}
          <section className="flex flex-col gap-5">
            <h2 className="text-title text-foreground">Clip colours &amp; avatars</h2>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-8">
              {CLIP_COLORS.map((clip, idx) => {
                const sampleName = SAMPLE_AVATARS[idx % SAMPLE_AVATARS.length]!.name;
                return (
                  <div
                    key={clip.key}
                    style={{
                      borderLeftWidth: "3px",
                      borderLeftColor: clip.hex,
                    }}
                    className="flex flex-col gap-3 rounded-lg border border-border bg-card p-3.5"
                  >
                    <div
                      style={{
                        backgroundColor: clip.softBg,
                        color: clip.textHex,
                        border: `1px solid ${clip.borderHex}`,
                      }}
                      className="flex size-10 items-center justify-center rounded-md text-label"
                    >
                      {getInitials(sampleName)}
                    </div>
                    <div>
                      <p className="text-label text-foreground">{clip.label}</p>
                      <p className="studio-tabular font-mono text-caption text-tertiary-foreground">
                        {clip.hex}
                      </p>
                    </div>
                  </div>
                );
              })}
            </div>
          </section>

          {/* 3. Role Glyphs, Status Glyphs & Base Icons */}
          <section className="grid min-w-0 gap-8 lg:grid-cols-12">
            <div className="flex min-w-0 flex-col gap-4 lg:col-span-6">
              <h2 className="text-title text-foreground">Role glyphs</h2>
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                {ALL_ROLES.map((role) => (
                  <div
                    key={role}
                    className="flex items-center gap-2.5 rounded-lg border border-border bg-card px-3.5 py-3"
                  >
                    <RoleGlyph role={role} className="text-muted-foreground" />
                    <span className="text-label text-foreground">
                      {formatRoleLabel(role)}
                    </span>
                  </div>
                ))}
              </div>
            </div>

            <div className="flex min-w-0 flex-col gap-4 lg:col-span-6">
              <h2 className="text-title text-foreground">Status glyphs &amp; icons</h2>
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                {(
                  [
                    ["two_factor_on", "2FA on"],
                    ["two_factor_off", "2FA off"],
                    ["active", "Active"],
                    ["pending", "Pending"],
                    ["read_only", "Read-only"],
                    ["accepted", "Accepted"],
                    ["revoked", "Revoked"],
                    ["suspended", "Suspended"],
                  ] as const
                ).map(([kind, text]) => (
                  <div
                    key={kind}
                    className="flex items-center gap-2.5 rounded-lg border border-border bg-card px-3.5 py-3"
                  >
                    <StatusGlyph kind={kind} />
                    <span className="text-caption text-foreground">{text}</span>
                  </div>
                ))}
              </div>
              <div className="flex flex-wrap items-center gap-4 rounded-lg border border-border bg-card px-4 py-3 text-muted-foreground">
                <UsersIcon strokeWidth={ICON_STROKE} className="size-4" />
                <ShieldCheckIcon strokeWidth={ICON_STROKE} className="size-4" />
                <BellIcon strokeWidth={ICON_STROKE} className="size-4" />
                <Building2Icon strokeWidth={ICON_STROKE} className="size-4" />
                <SearchIcon strokeWidth={ICON_STROKE} className="size-4" />
                <PlusIcon strokeWidth={ICON_STROKE} className="size-4" />
                <span className="text-caption text-tertiary-foreground">
                  1.5px stroke · 16px / 20px
                </span>
              </div>
            </div>
          </section>

          {/* 4. Control Room Instruments */}
          <section className="flex min-w-0 flex-col gap-5">
            <h2 className="text-title text-foreground">Control Room instruments</h2>
            <div className="grid min-w-0 gap-6 lg:grid-cols-12">
              {/* LevelMeter: Empty (0 GB) + Active Zones + Horizontal */}
              <div className="flex min-w-0 flex-col justify-between gap-4 rounded-lg border border-border bg-card p-6 lg:col-span-5">
                <span className="text-label text-muted-foreground">LevelMeter (0 / 220 / 410 / 480 GB)</span>
                <div className="flex items-end justify-between gap-4 py-2">
                  <LevelMeter used={0} total={500} />
                  <LevelMeter used={220} total={500} />
                  <LevelMeter used={410} total={500} />
                  <LevelMeter used={480} total={500} />
                </div>
                <LevelMeter used={220} total={500} orientation="horizontal" />
              </div>

              {/* MemberFrameStrip + CountNumeral */}
              <div className="flex min-w-0 flex-col justify-between gap-5 rounded-lg border border-border bg-card p-6 lg:col-span-4">
                <span className="text-label text-muted-foreground">MemberFrameStrip &amp; CountNumeral</span>
                <div className="flex flex-col gap-4">
                  <div className="flex flex-col gap-1.5">
                    <span className="text-caption text-tertiary-foreground">2 of 3 enabled</span>
                    <MemberFrameStrip members={SAMPLE_FRAMES} />
                  </div>
                  <div className="flex flex-col gap-1.5">
                    <span className="text-caption text-tertiary-foreground">14 members (wraps at 12)</span>
                    <MemberFrameStrip members={SAMPLE_FRAMES_FULL} />
                  </div>
                </div>
                <div className="flex items-baseline gap-4">
                  <CountNumeral value={3} className="text-title text-foreground" />
                  <CountNumeral value={1} className="text-title text-muted-foreground" />
                  <CountNumeral value={14} className="text-title text-tertiary-foreground" />
                </div>
              </div>

              {/* FilmLeader + ColourBars */}
              <div className="flex min-w-0 flex-col items-center justify-between gap-4 rounded-lg border border-border bg-card p-6 lg:col-span-3">
                <span className="self-start text-label text-muted-foreground">FilmLeader &amp; ColourBars</span>
                <FilmLeader size={160} />
                <ColourBars />
              </div>

              {/* InviteTimeline + RenderBar */}
              <div className="flex min-w-0 flex-col gap-5 rounded-lg border border-border bg-card p-6 lg:col-span-12">
                <div className="flex flex-wrap items-center justify-between gap-4">
                  <InviteTimeline stage="sent" clipId="inv_1" />
                  <InviteTimeline stage="opened" clipId="inv_2" />
                  <InviteTimeline stage="joined" clipId="inv_3" />
                  <InviteTimeline stage="revoked" clipId="inv_4" />
                </div>
                <div className="grid gap-4 border-t border-border pt-4 sm:grid-cols-2">
                  <RenderBar progress={62} label="Upload progress" />
                  <RenderBar indeterminate label="Submitting" />
                </div>
              </div>
            </div>
          </section>

          {/* 4b. Gauges & Diagrams */}
          <section className="flex min-w-0 flex-col gap-5">
            <h2 className="text-title text-foreground">Gauges &amp; diagrams</h2>
            <div className="grid min-w-0 gap-6 sm:grid-cols-2 lg:grid-cols-12">
              <div className="flex items-center justify-between rounded-lg border border-border bg-card p-6 lg:col-span-5">
                <div className="flex flex-col gap-4">
                  <AvatarStack items={SAMPLE_AVATARS} max={4} size={36} />
                  <span className="text-label text-muted-foreground">Team</span>
                </div>
                <span className="text-stat text-foreground">6</span>
              </div>

              <div className="flex items-center justify-center rounded-lg border border-border bg-card p-6 lg:col-span-3">
                <RingGauge value={67} label="Two-factor" />
              </div>

              <div className="flex items-center justify-center rounded-lg border border-border bg-card p-6 lg:col-span-4">
                <ArcGauge value={0} max={500} caption="of 500 GB" label="Storage" />
              </div>

              <div className="flex flex-wrap items-center justify-between gap-4 rounded-lg border border-border bg-card px-6 py-4 lg:col-span-12">
                <InviteFlowDiagram stage="sent" />
                <InviteFlowDiagram stage="opened" />
                <InviteFlowDiagram stage="joined" />
                <InviteFlowDiagram stage="revoked" />
              </div>
            </div>
          </section>

          {/* 5. Empty-state Illustrations */}
          <section className="flex flex-col gap-5">
            <h2 className="text-title text-foreground">Empty states</h2>
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
              {(
                [
                  ["invitations", "No invitations yet"],
                  ["audit", "No activity yet"],
                  ["studios", "No studios yet"],
                  ["media", "No media uploaded"],
                ] as const
              ).map(([kind, title]) => (
                <div
                  key={kind}
                  className="flex flex-col items-center gap-3 rounded-lg border border-border bg-card p-5 text-center"
                >
                  <EmptyIllustration kind={kind} />
                  <p className="text-label text-foreground">{title}</p>
                </div>
              ))}
            </div>
          </section>

          {/* 6. Controls: Buttons, Inputs & Segmented Tabs */}
          <section className="flex min-w-0 flex-col gap-5">
            <h2 className="text-title text-foreground">Controls</h2>
            <div className="grid min-w-0 gap-6 lg:grid-cols-12">
              <div className="flex min-w-0 flex-col gap-4 rounded-lg border border-border bg-card p-6 lg:col-span-6">
                <h3 className="text-heading text-foreground">Buttons &amp; segmented tabs</h3>
                <div className="flex flex-wrap items-center gap-2.5">
                  <Button variant="brand">Primary action</Button>
                  <Button variant="outline">Secondary</Button>
                  <Button variant="secondary">Raised</Button>
                  <Button variant="ghost">Ghost</Button>
                  <Button variant="destructive">Remove</Button>
                  <Button variant="brand" disabled>
                    Disabled
                  </Button>
                </div>

                <Tabs value={tab} onValueChange={setTab}>
                  <TabsList variant="segmented">
                    <TabsTrigger variant="segmented" value="password">
                      <KeyRoundIcon />
                      Password
                    </TabsTrigger>
                    <TabsTrigger variant="segmented" value="email-otp">
                      <MailIcon />
                      Email code
                    </TabsTrigger>
                    <TabsTrigger variant="segmented" value="magic-link">
                      <Link2Icon />
                      Sign-in link
                    </TabsTrigger>
                  </TabsList>
                </Tabs>

                <Tabs value={playheadTab} onValueChange={setPlayheadTab}>
                  <TabsList variant="playhead">
                    <TabsTrigger variant="playhead" value="members">
                      Members <CountNumeral value={3} className="text-caption text-muted-foreground" />
                    </TabsTrigger>
                    <TabsTrigger variant="playhead" value="invitations">
                      Invitations <CountNumeral value={2} className="text-caption text-muted-foreground" />
                    </TabsTrigger>
                    <TabsTrigger variant="playhead" value="audit">
                      Audit log <CountNumeral value={3} className="text-caption text-muted-foreground" />
                    </TabsTrigger>
                  </TabsList>
                </Tabs>
              </div>

              <div className="flex min-w-0 flex-col gap-4 rounded-lg border border-border bg-card p-6 lg:col-span-6">
                <h3 className="text-heading text-foreground">Inputs (44px)</h3>
                <div className="flex flex-col gap-3">
                  <Input aria-label="Email" placeholder="editor@acme.studio" />
                  <Input
                    aria-label="Email, invalid"
                    aria-invalid="true"
                    defaultValue="invalid@"
                    placeholder="Invalid state"
                  />
                  <Input aria-label="Email, disabled" disabled defaultValue="Disabled input" />
                </div>
              </div>
            </div>
          </section>
        </div>
      </div>
    </TooltipProvider>
  );
}
