import type { TaskPriority, TenantRole, WorkflowSystemCategory } from "@repo/shared";

/**
 * Demo content for `pnpm db:seed` (ARCHITECTURE §7.4, D14).
 * Pure data: no I/O, so tests can assert against it.
 */

export type SeedProfile = "demo" | "e2e";
export const SEED_PROFILES: readonly SeedProfile[] = ["demo", "e2e"];

export type SeedUserKey = "owner" | "pm" | "editor" | "scriptwriter" | "client";

export interface SeedUser {
  key: SeedUserKey;
  name: string;
  email: string;
  role: TenantRole;
}

export const SEED_EMAIL_DOMAIN = "starship.test";

export const SEED_WORKSPACE = {
  name: "Starship Studio",
  slug: "starship",
} as const;

export const SEED_CLIENT = {
  name: "Nimbus Foods",
  company: "Nimbus Foods Ltd.",
} as const;

export const SEED_USERS: readonly SeedUser[] = [
  { key: "owner", name: "Maya Okafor", email: `maya@${SEED_EMAIL_DOMAIN}`, role: "agency_owner" },
  { key: "pm", name: "Daniel Reyes", email: `daniel@${SEED_EMAIL_DOMAIN}`, role: "project_manager" },
  { key: "editor", name: "Priya Natarajan", email: `priya@${SEED_EMAIL_DOMAIN}`, role: "editor" },
  {
    key: "scriptwriter",
    name: "Tom Lindqvist",
    email: `tom@${SEED_EMAIL_DOMAIN}`,
    role: "scriptwriter",
  },
  {
    key: "client",
    name: "Sofia Marchetti",
    email: `sofia@${SEED_EMAIL_DOMAIN}`,
    role: "client_reviewer",
  },
];

/** Staff assigned to the seeded project (the client gets a client grant instead). */
export const SEED_PROJECT_STAFF: readonly SeedUserKey[] = ["pm", "editor", "scriptwriter"];

export const SEED_PROJECT = {
  name: "Spring Launch",
  description: "Hero film and social cutdowns for the Nimbus Foods spring range.",
  dueInDays: 30,
} as const;

export interface SeedTask {
  title: string;
  description: string;
  category: WorkflowSystemCategory;
  priority: TaskPriority;
  assignee: SeedUserKey;
  dueInDays: number;
}

export const SEED_TASKS: readonly SeedTask[] = [
  {
    title: "Hero film 60s",
    description: "60-second hero film for the spring range launch.",
    // §4.3: every deliverable's current version is approved.
    category: "approved",
    priority: "high",
    assignee: "editor",
    dueInDays: 10,
  },
  {
    title: "Reel 1 – 9:16",
    description: "Vertical cutdown of the hero film for social.",
    // §4.3: the first upload moves a task out of backlog.
    category: "in_progress",
    priority: "medium",
    assignee: "editor",
    dueInDays: 17,
  },
];

export interface SeedDeliverable {
  title: string;
  taskTitle: string;
  uploadedBy: SeedUserKey;
  frameSize: { width: number; height: number };
  /** Synthetic clips generated at seed time (no real media). */
  versions: readonly { versionNumber: number; fileName: string; daysAgo: number }[];
}

/** Frame rate of every seeded clip. */
export const SEED_FPS = 25;

/** Has the closed review history of `SEED_REVIEW`. */
export const SEED_HERO: SeedDeliverable = {
  title: "Hero film 60s",
  taskTitle: "Hero film 60s",
  uploadedBy: "editor",
  frameSize: { width: 1280, height: 720 },
  versions: [
    { versionNumber: 1, fileName: "hero_v1.mp4", daysAgo: 3 },
    { versionNumber: 2, fileName: "hero_v2.mp4", daysAgo: 1 },
  ],
};

/** A draft nobody has asked to have reviewed yet. */
export const SEED_REEL: SeedDeliverable = {
  title: "Reel 1 – 9:16",
  taskTitle: "Reel 1 – 9:16",
  uploadedBy: "editor",
  frameSize: { width: 720, height: 1280 },
  versions: [{ versionNumber: 1, fileName: "reel_v1.mp4", daysAgo: 1 }],
};

export const SEED_REVIEW = {
  /** Assigned on the client request beside the client; verified, never had to decide. */
  guest: { name: "Owen Blake", email: "owen@nimbusfoods.test" },
  shareLinkLabel: "Spring Launch hero film",
  changesReason: "The logo timing needs another pass before this goes to Nimbus Foods.",
  comments: {
    v1Note: { text: "The logo lands late. Bring it in before the product shot ends.", atMs: 1600 },
    v1Reply: { text: "Moving it half a second earlier in the next cut.", atMs: 1600 },
    guest: { text: "The packaging colours match our brand sheet now.", atMs: 1200 },
    client: { text: "The new logo timing works well. Happy for this to go out.", atMs: 3200 },
  },
} as const;

/** What each profile creates. `e2e` is the clean base for the Gate 1 scenario (§12.1). */
export function profileIncludes(profile: SeedProfile) {
  return {
    tasks: profile === "demo",
    deliverables: profile === "demo",
  };
}

export function parseSeedProfile(argv: readonly string[]): SeedProfile {
  const arg = argv.find((a) => a.startsWith("--profile="));
  const value = arg ? arg.slice("--profile=".length) : "demo";
  if (!(SEED_PROFILES as readonly string[]).includes(value)) {
    throw new Error(`Unknown seed profile "${value}". Use one of: ${SEED_PROFILES.join(", ")}.`);
  }
  return value as SeedProfile;
}
