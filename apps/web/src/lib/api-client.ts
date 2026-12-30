import type { Mention, MentionCandidate, MentionSubject } from "@/lib/mentions";
import type {
  ExtendGraceInput,
  InvoicePaymentMethod,
  RecordPaymentInput,
  RecordSetupFeeInput,
  StorageQuotaLevel,
  VoidInvoiceInput,
  AccessRequestBuyingRoute,
  AccessRequestSource,
  AccessRequestStatus,
  AccessRequestTeamSize,
  AmendReviewersInput,
  AuditLogEntry,
  AuthMethodsSummary,
  CancelReviewRequestInput,
  CommentVisibility,
  ConsentRecordInput,
  ConsentType,
  CreateAccessRequestInput,
  CreateClientInput,
  CreateLedgerAdjustmentInput,
  CreatePayoutRequestInput,
  CreateProjectInput,
  CreateReviewRequestInput,
  CreateTaskInput,
  CreateUploadInput,
  CreateWorkflowStatusInput,
  CreateWorkspaceInput,
  DecideReviewRequestInput,
  CurrentActor,
  EmploymentType,
  GdprDeleteResult,
  GdprExportPayload,
  InvitationInput,
  InvitationStatus,
  LedgerEntryType,
  NormalizedAnnotationElement,
  PayoutRateMode,
  PayoutRequestStatus,
  ProjectStatus,
  ReviewPayoutRequestInput,
  RoleUpdateInput,
  SignUploadRequest,
  UploadResult,
  SendToClientBody,
  SetupFeeStatus,
  ShareLinkMode,
  ShareLinkScope,
  StaffReviewDecisionView,
  AnyReviewRequestView,
  TaskPriority,
  TenantRole,
  UpdateProjectInput,
  UpdateShareLinkInput,
  UpdateTaskInput,
  UpdateWorkflowStatusInput,
  InboxCountResponse,
  InboxResponse,
  InboxTab,
  UpdateNotificationPreferencesInput,
  UpsertCompensationProfileInput,
  UpdateAccessRequestInput,
  VideoAssetKind,
  VideoTranscodeStatus,
  WorkflowSystemCategory,
  WorkspacePlanConfig,
  WorkspaceRole,
  WorkspaceStatus,
  WorkspaceSummary,
  DuplicateSuggestion,
  ReviewerCandidate,
  ReviewQueueQuery,
  ReviewQueueResponse,
  ReviewStageValue,
  ReviewStatus,
  ProjectAccessRequestView,
  FolderCounts,
  EditedItem,
  HierarchyCrumb,
  PlanVideoInput,
  RawFileItem,
  RawFolderItem,
  RawLinks,
  RawManifest,
  RawOwner,
  ProjectSection,
  ProjectTab,
  Reference,
  ResolvedReference,
  ScriptVisibility,
  UpdateScriptInput,
} from "@repo/shared";
import { announceSessionBoundary, onSessionBoundary } from "./session-boundary";
import type {
  OutsideScriptVersion,
  OutsideScriptVideos,
  PortalScriptRow,
  ScriptDetail,
  ScriptDiff,
  ScriptRow,
  ScriptVersionDetail,
  ScriptVersionRow,
  WireVersionNote,
} from "./script-wire";
import type { OutsideBoardComment, OutsideBoardVersion } from "./storyboard-wire";
import type { OutsideCanvas, OutsideCanvasComment } from "./canvas-wire";
import { getApiBaseUrl } from "./auth-client";
export { getApiBaseUrl };
import type { HomeResponse } from "./home-wire";
import type { TeamDashboardResponse, TeamFilters, TeamPersonResponse } from "./team-wire";
import { resolveHostContext } from "./tenant";

/** What `POST /workspace/uploads` returns: the reservation Uppy then fills. */
export interface UploadSession {
  id: string;
  intent: "new_version" | "new_deliverable" | "project_file";
  objectKey: string;
  contentType: string;
  partSizeBytes: number;
  totalParts: number;
  expiresAt: string;
  /** An existing cut this looks like, for a new deliverable. */
  duplicateSuggestion?: DuplicateSuggestion | null;
}

const scriptPath = (scriptId: string, rest = "") => `/api/v1/workspace/scripts/${encodeURIComponent(scriptId)}${rest}`;
const scriptVersionPath = (versionId: string, rest = "") => `/api/v1/workspace/script-versions/${encodeURIComponent(versionId)}${rest}`;

/** What a review is asked about: a version of a video, or of a script. */
export type ReviewedPath = "videos/versions" | "script-versions" | "storyboard-versions";

const MENTION_PATHS: Record<MentionSubject["kind"], string> = {
  video: "videos/versions",
  script_version: "script-versions",
  task: "tasks",
  script: "scripts",
};

export class ApiClientError extends Error {
  status: number;
  code: string;

  /** Why `authorize` refused (§5.9), such as `read_only` or `state`. */
  reason?: string;

  /** Seconds from `Retry-After` on a 429. */
  retryAfterSeconds?: number;

  constructor(status: number, code: string, message: string, reason?: string, retryAfterSeconds?: number) {
    super(message);
    this.name = "ApiClientError";
    this.status = status;
    this.code = code;
    this.reason = reason;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

export interface PlatformWorkspaceRow extends WorkspaceSummary {
  /** §6.6: sent back as `expectedRowVersion` on a status change. */
  rowVersion: number;
  memberCount: number;
  pendingInvitationCount: number;
}

export interface AccessRequestRow {
  id: string;
  name: string;
  email: string;
  agencyName: string;
  teamSize: AccessRequestTeamSize;
  buyingRoute: AccessRequestBuyingRoute;
  status: AccessRequestStatus;
  message: string | null;
  reviewNote: string | null;
  reviewedByUserId: string | null;
  reviewedAt: string | null;
  workspaceId: string | null;
  source: AccessRequestSource;
  createdAt: string;
  updatedAt: string;
}

export interface MeResponse {
  user: {
    id: string;
    email: string;
    emailVerified: boolean;
    name: string;
    isPlatformAdmin: boolean;
    twoFactorEnabled: boolean;
  };
  memberships: Array<{
    id: string;
    workspaceId: string;
    workspaceName: string;
    workspaceSlug: string;
    workspaceStatus: WorkspaceStatus;
    role: TenantRole;
    employmentType: EmploymentType;
    clientId: string | null;
    createdAt: string;
  }>;
  consents: Array<{
    id: string;
    userId: string;
    workspaceId: string | null;
    consentType: ConsentType;
    granted: boolean;
    policyVersion: string;
    recordedAt: string;
  }>;
}

export interface WorkspaceCurrentResponse {
  /** `lockSource` comes to the owner alone. */
  workspace: WorkspaceSummary & { lockSource?: "admin" | "overdue" | null };
  actor: CurrentActor;
  allowedProjectIds: string[];
  _perm: Perm;
}

/** What the server lets this caller do with one object (§5.9). */
export interface Perm {
  actions: string[];
  /** Actions to show disabled, with why. */
  denied?: Record<string, string>;
  rowVersion?: number;
}

/* What clients and guests receive: the server's projections, never staff rows. */

export type ClientReviewStatus =
  | "in_preparation"
  | "awaiting_review"
  | "changes_requested"
  | "approved"
  | "delivered";

export interface ClientProjectRow {
  id: string;
  name: string;
  status: ProjectStatus;
  dueAt: string | null;
  _perm: Perm;
}

export interface ClientDeliverableRow {
  id: string;
  projectId: string;
  name: string;
  folderName: string | null;
  status: ClientReviewStatus | null;
  deliveredAt: string | null;
  versionCount: number;
  currentVersion: { id: string; versionNumber: number; reviewStatus: ClientReviewStatus } | null;
  _perm: Perm;
}

export interface ClientVersionRow {
  id: string;
  deliverableId: string;
  versionNumber: number;
  processingStatus: "uploading" | "processing" | "ready" | "failed" | "trashed";
  reviewStatus: ClientReviewStatus;
  durationFrames: number | null;
  fpsNum: number | null;
  fpsDen: number | null;
  width: number | null;
  height: number | null;
  createdAt: string;
  posterUrl: string | null;
  /** `null` when nothing is asked of the client on this version. */
  openRequest: ClientOpenRequest | null;
  _perm: Perm;
}

export interface ClientCommentRow {
  /** Who it names; left out when it names nobody. */
  mentions?: Mention[];
  id: string;
  versionId: string;
  parentId: string | null;
  frame: number | null;
  plainText: string | null;
  annotations: Array<{
    id: string;
    frame: number;
    aspectRatio: string;
    elements: NormalizedAnnotationElement[];
  }>;
  author: { kind: "member" | "client" | "guest"; name: string | null; role: string | null };
  createdAt: string;
  resolvedAt: string | null;
  _perm: Perm;
}

export interface ClientVideoDetailResponse {
  deliverable: ClientDeliverableRow;
  version: ClientVersionRow;
  versions: ClientVersionRow[];
}

export interface WorkspacePortalResponse {
  workspace: {
    id: string;
    name: string;
    slug: string;
    status: WorkspaceStatus;
  } | null;
  client: {
    id: string;
    name: string;
    company: string | null;
  } | null;
  projects: ClientProjectRow[];
  deliverables: ClientDeliverableRow[];
  /** The current version of each deliverable above. */
  versions: ClientVersionRow[];
  /** Videos are paged; projects are whole on every page. */
  nextCursor: string | null;
}

export interface PortalContainerRow {
  id: string;
  parentId: string | null;
  name: string;
  counts: { containers: number; projects: number };
}

export interface PortalProjectRow {
  id: string;
  /** The folder it is in; null at the top. */
  containerId: string | null;
  name: string;
  status: ProjectStatus;
  dueAt: string | null;
  counts: { videos: number };
}

export interface PortalHierarchyResponse {
  client: { id: string; name: string } | null;
  containers: PortalContainerRow[];
  projects: PortalProjectRow[];
}

export interface WorkspaceProjectRow {
  _perm?: Perm;
  id: string;
  workspaceId: string;
  clientId: string | null;
  clientName: string | null;
  clientCompany: string | null;
  name: string;
  description: string | null;
  status: ProjectStatus;
  dueAt: string | null;
  createdById: string | null;
  createdAt: string;
  updatedAt: string;
  totalTasks: number;
  openTasks: number;
  isAssignedToMe?: boolean;
}

export interface WorkflowStatusRow {
  id: string;
  workspaceId: string;
  label: string;
  systemCategory: WorkflowSystemCategory;
  color: string;
  position: number;
  isDefault: boolean;
}

export interface WorkspaceTaskRow {
  _perm?: Perm;
  id: string;
  /** §6.6: sent back as `expectedRowVersion` on a state change. */
  rowVersion: number;
  workspaceId: string;
  projectId: string;
  projectName: string;
  statusId: string;
  statusLabel: string;
  statusColor: string;
  systemCategory: WorkflowSystemCategory;
  assigneeId: string | null;
  assigneeName: string | null;
  title: string;
  description: string | null;
  priority: TaskPriority;
  dueAt: string | null;
  /** Fractional-indexing key; sorts by byte. Requests still send a column index. */
  position: string;
  createdAt: string;
  updatedAt: string;
}

export interface VideoVersionRow {
  /** Present on staff lists and the version page. */
  _perm?: Perm;
  id: string;
  assetId: string;
  versionNumber: number;
  fileSizeBytes: number;
  durationMs: number | null;
  /** Rounded, for lists only; the player counts frames with `fpsNum` / `fpsDen`. */
  fps: number | null;
  fpsNum: number | null;
  fpsDen: number | null;
  durationFrames: number | null;
  reviewStatus?: ReviewStatus;
  width: number | null;
  height: number | null;
  transcodeStatus: VideoTranscodeStatus;
  transcodeError: string | null;
  isClientVisible: boolean;
  clientDownloadEnabled?: boolean;
  createdById: string | null;
  createdAt: string;
}

export interface BillingInvoiceRow {
  id: string;
  provider: string;
  amountCents: number;
  currency: string;
  status: string;
  dueAt: string;
  paidAt: string | null;
  /** Grace extended to this day, past the usual seven. */
  graceUntil?: string | null;
  paymentMethod?: InvoicePaymentMethod | null;
  /** Set on a storage order: the GB it adds once paid. */
  storageGb?: number | null;
  createdAt?: string;
  kind?: "plan" | "storage" | "setup";
  /** A plan invoice's own days, both counted. */
  periodStart?: string | null;
  periodEnd?: string | null;
  number?: string | null;
  /** In the list: paid at the provider and not confirmed here, so it takes no second payment. */
  isConfirming?: boolean;
}

/** What the owner filled in for their receipts; version 0 while there is nothing. */
export interface BillingDetails {
  legalName: string;
  address: string;
  country: string;
  taxNumber: string;
  rowVersion: number;
}

export interface BillingInvoiceDetail {
  invoice: BillingInvoiceRow;
  lines: { kind: string; description: string; quantity: number; amountCents: number }[];
  lastPayment: "duplicate" | "mismatch" | "confirming" | "failed" | null;
  receiptNumber: string | null;
}

export interface BillingReceipt {
  receipt: {
    number: string;
    issuedAt: string;
    seller: { name: string };
    buyer: { name: string; address: string; country: string; taxNumber: string };
  };
  invoice: BillingInvoiceRow;
  lines: { description: string; amountCents: number }[];
}

/** An invoice as the platform console reads it, its own notes included. */
export interface PlatformInvoiceRow extends BillingInvoiceRow {
  voidReason: string | null;
  paymentReference: string | null;
}

/** One agency on the console's list: totals and money, never content. */
export interface PlatformBillingRow {
  id: string;
  name: string;
  slug: string;
  status: WorkspaceStatus;
  rowVersion: number;
  setupFeeStatus: SetupFeeStatus;
  planName: string;
  storageQuotaBytes: number;
  billedBytes: number;
  quotaState: { percentUsed: number; level: StorageQuotaLevel; uploadsBlocked: boolean };
  amountDueCents: number;
  currency: string;
  amountsDue: { currency: string; amountCents: number }[];
  oldestDueAt: string | null;
  overdueInvoiceCount: number;
  openInvoiceCount: number;
  createdAt: string;
}

export interface PlatformWorkspaceBilling {
  workspace: {
    id: string;
    name: string;
    slug: string;
    status: WorkspaceStatus;
    lockSource?: "admin" | "overdue" | null;
    rowVersion: number;
    setupFeeStatus: SetupFeeStatus;
    planConfig: WorkspacePlanConfig;
  };
  billedBytes: number;
  previewBytes: number;
  quotaState: PlatformBillingRow["quotaState"];
  invoices: PlatformInvoiceRow[];
}

export interface PlatformListParams extends PageParams {
  search?: string;
  status?: WorkspaceStatus;
}

/** Tree A (FOLDERS-V2-AND-HIERARCHY-PLAN §5): a client, or the "No client" root. */
export interface HierarchyClientRow {
  id: string;
  name: string;
  counts: { projects: number };
  _perm: Perm;
}

export interface HierarchyContainerRow {
  nodeType: "container";
  id: string;
  name: string;
  counts: { containers: number; projects: number };
  rowVersion: number;
  _perm: Perm;
}

export interface HierarchyProjectRow {
  nodeType: "production";
  id: string;
  name: string;
  status: ProjectStatus;
  dueAt: string | null;
  counts: { videos: number };
  _perm: Perm;
}

/** Where in the tree: a client id or `none`, or a container. */
export type HierarchyPlace = { clientId: string; parentId?: never } | { parentId: string; clientId?: never };

export interface HierarchyNodesResponse {
  path: HierarchyCrumb[];
  containers: HierarchyContainerRow[];
  projects: HierarchyProjectRow[];
  nextCursor: string | null;
}

/** `EditedItem` as it comes over the wire. */
export type EditedVideo = Omit<EditedItem<Perm>, "dueAt"> & { dueAt: string | null };

/** The raw items of a project as they come over the wire. */
export type RawFolderRow = RawFolderItem<Perm>;
export type RawFileRow = Omit<RawFileItem<Perm>, "createdAt"> & { createdAt: string };

export interface RawListParams extends PageParams {
  folderId?: string;
  /** `me`, a member id, or `none`. */
  owner?: string;
}

export interface RawListResponse {
  /** From the first folder this person may know of. */
  path: { id: string; name: string }[];
  /** On the first page only. */
  folders: RawFolderRow[];
  files: RawFileRow[];
  nextCursor: string | null;
}

export type RawTarget = { kind: "folder" | "file"; id: string };

const rawPath = (projectId: string, rest = "") => `/api/v1/workspace/projects/${encodeURIComponent(projectId)}/raw${rest}`;

export interface EditedListParams extends PageParams {
  status?: EditedItem["status"]["key"];
  /** `me`, a user id, or `none`. */
  assigneeId?: string;
  group?: string;
  sort?: "updated_desc" | "name_asc";
}

/** The header of a project. Someone here only through a task gets no `path` and no people. */
export interface ProjectWorkspaceResponse {
  project: {
    id: string;
    name: string;
    status: ProjectStatus;
    dueAt: string | null;
    client: { id: string; name: string } | null;
    _perm: Perm;
  };
  path: HierarchyCrumb[];
  people: { name: string; role: string }[];
  peopleCount: number;
  tabs: ProjectTab[];
  sections: ProjectSection[];
  canManageShares: boolean;
}

export interface PageParams {
  cursor?: string;
  limit?: number;
}

export interface VideoListParams extends PageParams {
  folderName?: string;
  unfiled?: "true";
  archived?: "true" | "false";
}

/** A console command on one workspace: sent once, however often it is pressed. */
function platformCommand(workspaceId: string, path: string, body: object, idempotencyKey: string) {
  return apiRequest<unknown>(`/api/v1/platform/workspaces/${encodeURIComponent(workspaceId)}${path}`, {
    method: "POST",
    body: JSON.stringify(body),
    headers: { "Idempotency-Key": idempotencyKey },
  });
}

function queryString(params: object): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) if (value !== undefined) search.set(key, String(value));
  const text = search.toString();
  return text ? `?${text}` : "";
}

export interface VideoAssetRow {
  _perm?: Perm;
  isArchived?: boolean;
  id: string;
  projectId: string;
  taskId: string | null;
  title: string;
  folderName: string | null;
  assetKind: VideoAssetKind;
  isClientVisible: boolean;
  clientDownloadEnabled?: boolean;
  createdById: string | null;
  createdAt: string;
  updatedAt: string;
  versions: VideoVersionRow[];
}

/** A comment is pinned to a source frame; `null` is a general note. */
export interface CreateCommentBody {
  frame: number | null;
  body: string;
  parentId?: string | null;
  visibility?: CommentVisibility;
  mentions?: string[];
}

export interface VideoCommentRow {
  /** Who it names; left out when it names nobody. */
  mentions?: Mention[];
  id: string;
  versionId: string;
  parentId: string | null;
  authorDisplayName: string;
  /** Both null for a general note. */
  timestampMs: number | null;
  frameNumber: number | null;
  body: string;
  visibility: CommentVisibility;
  resolvedAt: string | null;
  createdAt: string;
  _perm?: Perm;
}

export interface VideoAnnotationRow {
  id: string;
  versionId: string;
  commentId: string | null;
  timestampMs: number;
  frameNumber: number;
  aspectRatio: string;
  elements: NormalizedAnnotationElement[];
}

/** The open review request of a version, as staff see it (§5.10). */
export type OpenReviewRequest = AnyReviewRequestView & { _perm?: Perm };

/** The same for a client or a guest: no seats, no rule and nothing of the internal stage. */
export interface ClientOpenRequest {
  id: string;
  versionId: string;
  stage: "client";
  status: string;
  message: string | null;
  dueAt: string | null;
  requestedBy: { name: string } | null;
}

export interface VideoVersionDetailResponse {
  asset: VideoAssetRow & { _perm: Perm };
  version: VideoVersionRow & {
    _perm: Perm;
    uploadedBy?: { name: string; role: string | null } | null;
  };
  versions: VideoVersionRow[];
  posterUrl: string | null;
  annotations: VideoAnnotationRow[];
  /** `null` when no review is open on this version. */
  openRequest: OpenReviewRequest | null;
  /** What was decided on this version, oldest first. */
  decisions: StaffReviewDecisionView[];
}

export interface ProjectFolderRow {
  id: string;
  projectId: string;
  name: string;
  createdAt: string;
}

export interface ProjectMemberRow {
  id: string;
  userId: string;
  role: WorkspaceRole;
  employmentType: EmploymentType;
  clientId: string | null;
  name: string;
  email: string;
  hasProjectAccess: boolean;
  isAssignedToProject: boolean;
}

export interface ShareLinkRow {
  id: string;
  /** §6.6: sent back as `expectedRowVersion` on a state change. */
  rowVersion: number;
  scope: ShareLinkScope;
  mode: ShareLinkMode;
  assetId: string | null;
  projectId: string | null;
  folderName: string | null;
  hasPasscode: boolean;
  expiresAt: string | null;
  canComment: boolean;
  canApprove: boolean;
  canDownload: boolean;
  revokedAt: string | null;
  createdAt: string;
  label: string | null;
  target: {
    type: "deliverable" | "folder" | "project" | "script" | "storyboard" | "canvas";
    name: string | null;
    projectId: string | null;
    projectName: string | null;
  };
  status: "active" | "expired" | "revoked";
  createdBy: string | null;
  lastOpenedAt: string | null;
  /** Everyone who has come through it. */
  guestCount: number;
  undeliveredCount: number;
  _perm: Perm;
}

export interface ShareLinkDetail extends ShareLinkRow {
  guests: { name: string | null; email: string; verified: boolean; lastSeenAt: string | null }[];
  /** Addresses whose last mail about this link did not arrive. */
  undelivered: string[];
}

export interface PayoutEditorSummaryRow {
  userId: string;
  name: string;
  email: string;
  role: WorkspaceRole;
  rateMode: PayoutRateMode;
  rateCents: number;
  currency: string;
  totalEarnedCents: number;
  totalTipsCents: number;
  totalClaimedCents: number;
  approvedThisMonthCents: number;
  owedNowCents: number;
}

export interface PayoutLedgerEntryRow {
  id: string;
  editorUserId: string;
  editorName: string;
  projectId: string | null;
  taskId: string | null;
  entryType: LedgerEntryType;
  amountCents: number;
  currency: string;
  note: string;
  createdAt: string;
}

export interface PayoutRequestRow {
  id: string;
  /** §6.6: sent back as `expectedRowVersion` on a state change. */
  rowVersion: number;
  editorUserId: string;
  editorName: string;
  amountCents: number;
  currency: string;
  payoutMethod: string;
  payoutDetails: string;
  status: PayoutRequestStatus;
  externalReference: string | null;
  note: string | null;
  reviewedAt: string | null;
  createdAt: string;
  _perm: Perm;
}

export interface PayoutSummaryResponse {
  _perm: Perm;
  payoutsEnabled: boolean;
  editors: PayoutEditorSummaryRow[];
  ledgerEntries: PayoutLedgerEntryRow[];
  requests: PayoutRequestRow[];
  ledgerNextCursor: string | null;
  requestsNextCursor: string | null;
}

export interface ShareViewResponse {
  requiresPasscode: boolean;
  requiresGuestEntry: boolean;
  guest?: { name: string; email: string } | null;
  /** About the caller's own session; left out until they have given a name. */
  verification?: { email: string; verified: boolean };
  workspaceName: string;
  scope: ShareLinkScope;
  mode: ShareLinkMode;
  deliverables: ClientDeliverableRow[];
  versions: ClientVersionRow[];
  comments: ClientCommentRow[];
  /** On a script's link only; null while nothing of it is shown. */
  script?: { version: OutsideScriptVersion; comments: WireVersionNote[] } | null;
  /** On a board's link only; null while no version of it is shown. */
  storyboard?: { version: OutsideBoardVersion; comments: OutsideBoardComment[] } | null;
  /** On a canvas link only; null while nothing of it is published. */
  canvas?: (OutsideCanvas & { comments: OutsideCanvasComment[] }) | null;
  nextCursor: string | null;
  /** What the link and the workspace allow this visitor, so that nothing is offered that cannot work. */
  canComment: boolean;
  canDecide: boolean;
  workspaceStatus: "active" | "read_only";
}

export interface KanbanBoardResponse {
  statuses: WorkflowStatusRow[];
  columns: Record<
    string,
    {
      tasks: WorkspaceTaskRow[];
      hasMore: boolean;
      totalCount: number;
    }
  >;
}

export interface NotificationPreferencesRow {
  id: string;
  workspaceId: string;
  userId: string;
  emailApprovals: boolean;
  emailMentions: boolean;
  emailDailyDigest: boolean;
  quietHoursStart: number | null;
  quietHoursEnd: number | null;
  unsubscribeToken: string;
  updatedAt: string;
}

export interface WorkspaceMemberRow {
  id: string;
  workspaceId: string;
  userId: string;
  role: TenantRole;
  employmentType: EmploymentType;
  clientId: string | null;
  createdAt: string;
  name: string;
  email: string;
  twoFactorEnabled: boolean;
  projectIds: string[];
}

export interface WorkspaceInvitationRow {
  id: string;
  workspaceId: string;
  email: string;
  role: TenantRole;
  employmentType: EmploymentType;
  clientId: string | null;
  projectIds: string[];
  status: InvitationStatus;
  expiresAt: string;
  inviterId: string;
  createdAt: string;
}

export interface WorkspaceClientRow {
  id: string;
  workspaceId: string;
  name: string;
  company: string | null;
  contactEmail: string | null;
  createdAt: string;
  /** Members of this client who can sign in; on the list only. */
  contactCount?: number;
}

export interface PublicInvitationDetail {
  id: string;
  workspaceId: string;
  workspaceName: string;
  workspaceSlug: string;
  workspaceStatus: WorkspaceStatus;
  email: string;
  role: TenantRole;
  employmentType: EmploymentType;
  clientId: string | null;
  status: InvitationStatus;
  expiresAt: string;
  isExpired: boolean;
}

function getActiveBrowserTenantSlug(): string | null {
  if (typeof window === "undefined") return null;
  const ctx = resolveHostContext(window.location.host);
  return ctx.mode === "tenant" ? ctx.slug : null;
}

/**
 * Paths whose 401 is already announced. Without this, a query that keeps being
 * refused would clear the cache and ask again for ever. A success on the path,
 * or a new sign-in, arms it again.
 */
const refused = new Set<string>();
onSessionBoundary((boundary) => {
  if (boundary === "auth") refused.clear();
});

/** The workspace the loaded data came from. */
let requestedSlug: string | null = null;

export async function apiRequest<T>(
  path: string,
  options: RequestInit & { workspaceSlug?: string | null } = {},
): Promise<T> {
  const { workspaceSlug, headers: customHeaders, ...init } = options;
  const headers = new Headers(customHeaders);

  if (init.body && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }

  const resolvedSlug =
    workspaceSlug !== undefined ? workspaceSlug : getActiveBrowserTenantSlug();
  if (resolvedSlug) {
    headers.set("X-Workspace-Slug", resolvedSlug);
    if (requestedSlug && requestedSlug !== resolvedSlug) announceSessionBoundary("workspace");
    requestedSlug = resolvedSlug;
  }

  const baseUrl = getApiBaseUrl().replace(/\/+$/, "");
  const response = await fetch(`${baseUrl}${path}`, {
    ...init,
    headers,
    credentials: "include",
  });

  const text = await response.text();
  let parsed: unknown = null;
  if (text) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = { message: text };
    }
  }

  if (response.status === 401 && !refused.has(path)) {
    refused.add(path);
    announceSessionBoundary("unauthorized");
  } else if (response.ok) {
    refused.delete(path);
  }

  if (!response.ok) {
    const errObj =
      parsed && typeof parsed === "object"
        ? (parsed as Record<string, unknown>)
        : {};
    const code =
      typeof errObj.code === "string" ? errObj.code : `HTTP_${response.status}`;
    const message =
      typeof errObj.message === "string"
        ? errObj.message
        : `Request failed with status ${response.status}`;
    const retryAfter = Number(response.headers.get("retry-after"));
    throw new ApiClientError(
      response.status,
      code,
      message,
      typeof errObj.reason === "string" ? errObj.reason : undefined,
      Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : undefined,
    );
  }

  return parsed as T;
}

export const DEFAULT_AUTH_METHODS: AuthMethodsSummary = {
  emailPassword: true,
  magicLink: true,
  emailOtp: true,
  social: {
    google: false,
    github: false,
  },
};

export const api = {
  // Public Auth Discovery
  getAuthMethods: async (): Promise<AuthMethodsSummary> => {
    try {
      const res = await apiRequest<Partial<AuthMethodsSummary>>(
        "/api/v1/auth/methods",
      );
      return {
        emailPassword:
          typeof res.emailPassword === "boolean"
            ? res.emailPassword
            : DEFAULT_AUTH_METHODS.emailPassword,
        magicLink:
          typeof res.magicLink === "boolean"
            ? res.magicLink
            : DEFAULT_AUTH_METHODS.magicLink,
        emailOtp:
          typeof res.emailOtp === "boolean"
            ? res.emailOtp
            : DEFAULT_AUTH_METHODS.emailOtp,
        social: {
          google: Boolean(res.social?.google),
          github: Boolean(res.social?.github),
        },
      };
    } catch {
      return DEFAULT_AUTH_METHODS;
    }
  },

  // Me & Compliance
  getMe: () => apiRequest<MeResponse>("/api/v1/me"),
  exportMyData: () =>
    apiRequest<GdprExportPayload>("/api/v1/me/export", { method: "POST" }),
  deleteMyAccount: () =>
    apiRequest<GdprDeleteResult>("/api/v1/me", { method: "DELETE" }),
  recordConsent: (input: ConsentRecordInput) =>
    apiRequest<{ consent: MeResponse["consents"][number] }>("/api/v1/me/consents", {
      method: "POST",
      body: JSON.stringify(input),
    }),

  // Public onboarding requests (Gate 1 manual review)
  submitAccessRequest: (input: CreateAccessRequestInput) =>
    apiRequest<{ ok: boolean }>(
      "/api/v1/public/access-requests",
      {
        method: "POST",
        body: JSON.stringify(input),
      },
    ),

  // Platform Admin
  listPlatformWorkspaces: (query: PlatformListParams = {}) =>
    apiRequest<{ workspaces: PlatformWorkspaceRow[]; nextCursor: string | null }>(
      `/api/v1/platform/workspaces${queryString(query)}`,
    ),
  getPlatformWorkspaceBilling: (workspaceId: string) =>
    apiRequest<PlatformWorkspaceBilling>(`/api/v1/platform/workspaces/${encodeURIComponent(workspaceId)}/billing`),
  createPlatformInvoice: (
    workspaceId: string,
    input: { amountCents: number; currency: string; dueAt?: string },
    idempotencyKey: string,
  ) => platformCommand(workspaceId, "/billing/invoices", input, idempotencyKey),
  runPlatformGraceCheck: (workspaceId: string) =>
    apiRequest<unknown>(`/api/v1/platform/workspaces/${encodeURIComponent(workspaceId)}/billing/run-grace-check`, {
      method: "POST",
    }),
  recordInvoicePayment: (workspaceId: string, invoiceId: string, input: RecordPaymentInput, idempotencyKey: string) =>
    platformCommand(workspaceId, `/billing/invoices/${encodeURIComponent(invoiceId)}/record-payment`, input, idempotencyKey),
  voidPlatformInvoice: (workspaceId: string, invoiceId: string, input: VoidInvoiceInput, idempotencyKey: string) =>
    platformCommand(workspaceId, `/billing/invoices/${encodeURIComponent(invoiceId)}/void`, input, idempotencyKey),
  extendInvoiceGrace: (workspaceId: string, invoiceId: string, input: ExtendGraceInput, idempotencyKey: string) =>
    platformCommand(workspaceId, `/billing/invoices/${encodeURIComponent(invoiceId)}/extend-grace`, input, idempotencyKey),
  recordSetupFee: (workspaceId: string, input: RecordSetupFeeInput, idempotencyKey: string) =>
    platformCommand(workspaceId, "/setup-fee", input, idempotencyKey),
  resendOwnerInvitation: (workspaceId: string, idempotencyKey: string) =>
    platformCommand(workspaceId, "/owner-invitation/resend", {}, idempotencyKey),
  createPlatformWorkspace: (input: CreateWorkspaceInput) =>
    apiRequest<{
      workspace: WorkspaceSummary & { planConfig: WorkspacePlanConfig };
      ownerInvitation: WorkspaceInvitationRow;
    }>("/api/v1/platform/workspaces", {
      method: "POST",
      body: JSON.stringify(input),
    }),
  updateWorkspaceStatus: (
    workspaceId: string,
    status: WorkspaceStatus,
    expectedRowVersion: number,
    reason?: string,
  ) =>
    apiRequest<{ workspace: WorkspaceSummary }>(
      `/api/v1/platform/workspaces/${encodeURIComponent(workspaceId)}/status`,
      {
        method: "PATCH",
        body: JSON.stringify({ status, expectedRowVersion, reason }),
      },
    ),
  updateWorkspaceSettings: (
    workspaceId: string,
    payload: {
      setupFeeStatus?: SetupFeeStatus;
      payoutsEnabled?: boolean;
      priceCents?: number;
      currency?: string;
      storagePricePerGbCents?: number;
    },
  ) =>
    apiRequest<{ workspace: WorkspaceSummary }>(
      `/api/v1/platform/workspaces/${encodeURIComponent(workspaceId)}/settings`,
      {
        method: "PATCH",
        body: JSON.stringify(payload),
      },
    ),
  listAccessRequests: (status?: AccessRequestStatus) =>
    apiRequest<{ accessRequests: AccessRequestRow[] }>(
      status
        ? `/api/v1/platform/access-requests?status=${encodeURIComponent(status)}`
        : "/api/v1/platform/access-requests",
    ),
  updateAccessRequest: (
    requestId: string,
    input: UpdateAccessRequestInput,
  ) =>
    apiRequest<{ accessRequest: AccessRequestRow }>(
      `/api/v1/platform/access-requests/${encodeURIComponent(requestId)}`,
      {
        method: "PATCH",
        body: JSON.stringify(input),
      },
    ),

  // Invitations
  getInvitation: (invitationId: string) =>
    apiRequest<{ invitation: PublicInvitationDetail }>(
      `/api/v1/invitations/${encodeURIComponent(invitationId)}`,
    ),
  /** The consent goes with the accept: the API writes both or neither. */
  acceptInvitation: (invitationId: string, consent: { granted: true; policyVersion: string }) =>
    apiRequest<{
      accepted: boolean;
      workspaceId: string;
      workspaceSlug: string;
      workspaceName: string;
      role: TenantRole;
      memberId: string;
    }>(`/api/v1/invitations/${encodeURIComponent(invitationId)}/accept`, {
      method: "POST",
      body: JSON.stringify({ consent }),
    }),

  // Tenant Workspace
  getCurrentWorkspace: (slug?: string | null) =>
    apiRequest<WorkspaceCurrentResponse>("/api/v1/workspace/current", {
      workspaceSlug: slug,
    }),
  /** The client's folders and projects, whole. */
  getPortalHierarchy: () => apiRequest<PortalHierarchyResponse>("/api/v1/workspace/portal/hierarchy"),
  getPortalContext: (slug?: string | null, page: PageParams = {}, signal?: AbortSignal) =>
    apiRequest<WorkspacePortalResponse>(`/api/v1/workspace/portal${queryString(page)}`, {
      workspaceSlug: slug,
      signal,
    }),
  listMembers: (slug?: string | null, page: PageParams = {}, signal?: AbortSignal) =>
    apiRequest<{ members: WorkspaceMemberRow[]; nextCursor: string | null }>(
      `/api/v1/workspace/members${queryString(page)}`,
      { workspaceSlug: slug, signal },
    ),
  listInvitations: (slug?: string | null, page: PageParams = {}, signal?: AbortSignal) =>
    apiRequest<{ invitations: WorkspaceInvitationRow[]; nextCursor: string | null; _perm?: Perm }>(
      `/api/v1/workspace/invitations${queryString(page)}`,
      { workspaceSlug: slug, signal },
    ),
  createInvitation: (input: InvitationInput, slug?: string | null) =>
    apiRequest<{ invitation: WorkspaceInvitationRow }>(
      "/api/v1/workspace/invitations",
      {
        method: "POST",
        body: JSON.stringify(input),
        workspaceSlug: slug,
      },
    ),
  revokeInvitation: (invitationId: string, slug?: string | null) =>
    apiRequest<{ invitation: WorkspaceInvitationRow }>(
      `/api/v1/workspace/invitations/${encodeURIComponent(invitationId)}`,
      {
        method: "DELETE",
        workspaceSlug: slug,
      },
    ),
  updateMemberRole: (
    memberId: string,
    input: RoleUpdateInput,
    slug?: string | null,
  ) =>
    apiRequest<{ member: WorkspaceMemberRow }>(
      `/api/v1/workspace/members/${encodeURIComponent(memberId)}/role`,
      {
        method: "PATCH",
        body: JSON.stringify(input),
        workspaceSlug: slug,
      },
    ),
  removeMember: (memberId: string, slug?: string | null) =>
    apiRequest<{ removed: boolean; memberId: string }>(
      `/api/v1/workspace/members/${encodeURIComponent(memberId)}`,
      {
        method: "DELETE",
        workspaceSlug: slug,
      },
    ),
  listClients: (slug?: string | null, page: PageParams = {}, signal?: AbortSignal) =>
    apiRequest<{ clients: WorkspaceClientRow[]; nextCursor: string | null }>(
      `/api/v1/workspace/clients${queryString(page)}`,
      { workspaceSlug: slug, signal },
    ),
  createClient: (input: CreateClientInput, slug?: string | null) =>
    apiRequest<{ client: WorkspaceClientRow }>("/api/v1/workspace/clients", {
      method: "POST",
      body: JSON.stringify(input),
      workspaceSlug: slug,
    }),
  updateClientAccess: (
    memberId: string,
    projectIds: string[],
    slug?: string | null,
  ) =>
    apiRequest<{ memberId: string; clientId: string; projectIds: string[] }>(
      `/api/v1/workspace/members/${encodeURIComponent(memberId)}/client-access`,
      {
        method: "PUT",
        body: JSON.stringify({ projectIds }),
        workspaceSlug: slug,
      },
    ),
  listAuditLogs: (limit = 50, offset = 0, slug?: string | null) =>
    apiRequest<{ auditLogs: AuditLogEntry[] }>(
      `/api/v1/workspace/audit-logs?limit=${limit}&offset=${offset}`,
      { workspaceSlug: slug },
    ),

  pageAuditLogs: (cursor?: string, signal?: AbortSignal) =>
    apiRequest<{ auditLogs: AuditLogEntry[]; nextCursor: string | null }>(
      `/api/v1/workspace/audit-logs${queryString({ cursor })}`,
      { signal },
    ),

  // Tree A: clients, folders and projects
  listHierarchyClients: (query: PageParams & { search?: string } = {}, signal?: AbortSignal) =>
    apiRequest<{
      clients: HierarchyClientRow[];
      unassigned: { counts: { projects: number } } | null;
      nextCursor: string | null;
    }>(`/api/v1/workspace/hierarchy/clients${queryString(query)}`, { signal }),
  listHierarchyNodes: (query: PageParams & HierarchyPlace, signal?: AbortSignal) =>
    apiRequest<HierarchyNodesResponse>(`/api/v1/workspace/hierarchy/nodes${queryString(query)}`, { signal }),
  createContainer: (input: { clientId?: string; parentId?: string | null; name: string }, idempotencyKey: string) =>
    apiRequest<{ container: { id: string; name: string } }>("/api/v1/workspace/hierarchy/containers", {
      method: "POST",
      body: JSON.stringify(input),
      headers: { "Idempotency-Key": idempotencyKey },
    }),
  renameContainer: (containerId: string, input: { name: string; expectedRowVersion: number }) =>
    apiRequest<unknown>(`/api/v1/workspace/hierarchy/containers/${encodeURIComponent(containerId)}`, {
      method: "PATCH",
      body: JSON.stringify(input),
    }),
  moveContainer: (containerId: string, input: { parentId: string | null; expectedRowVersion: number }) =>
    apiRequest<unknown>(`/api/v1/workspace/hierarchy/containers/${encodeURIComponent(containerId)}/move`, {
      method: "POST",
      body: JSON.stringify(input),
    }),
  deleteContainer: (containerId: string, expectedRowVersion: number) =>
    apiRequest<{ deleted: boolean }>(
      `/api/v1/workspace/hierarchy/containers/${encodeURIComponent(containerId)}${queryString({ expectedRowVersion })}`,
      { method: "DELETE" },
    ),
  /** `expectedContainerId` is where the person last saw it. */
  placeProject: (projectId: string, input: { containerId: string | null; expectedContainerId: string | null }) =>
    apiRequest<unknown>(`/api/v1/workspace/projects/${encodeURIComponent(projectId)}/placement`, {
      method: "PUT",
      body: JSON.stringify(input),
    }),
  getProjectWorkspace: (projectId: string, signal?: AbortSignal) =>
    apiRequest<ProjectWorkspaceResponse>(`/api/v1/workspace/projects/${encodeURIComponent(projectId)}/workspace`, { signal }),

  listEdited: (projectId: string, query: EditedListParams = {}, signal?: AbortSignal) =>
    apiRequest<{ items: EditedVideo[]; nextCursor: string | null }>(
      `/api/v1/workspace/projects/${encodeURIComponent(projectId)}/edited${queryString(query)}`,
      { signal },
    ),
  listRaw: (projectId: string, query: RawListParams = {}, signal?: AbortSignal) =>
    apiRequest<RawListResponse>(rawPath(projectId, queryString(query)), { signal }),
  createRawFolder: (projectId: string, input: { parentId: string | null; name: string }, idempotencyKey: string) =>
    apiRequest<{ folder: { id: string; name: string } }>(rawPath(projectId, "/folders"), {
      method: "POST",
      body: JSON.stringify(input),
      headers: { "Idempotency-Key": idempotencyKey },
    }),
  renameRaw: (projectId: string, { kind, id }: RawTarget, input: { name: string; expectedRowVersion: number }) =>
    apiRequest<unknown>(rawPath(projectId, `/${kind}s/${encodeURIComponent(id)}`), {
      method: "PATCH",
      body: JSON.stringify(input),
    }),
  deleteRaw: (projectId: string, { kind, id }: RawTarget, expectedRowVersion: number) =>
    apiRequest<unknown>(rawPath(projectId, `/${kind}s/${encodeURIComponent(id)}${queryString({ expectedRowVersion })}`), {
      method: "DELETE",
    }),
  moveRawFolder: (projectId: string, folderId: string, input: { parentId: string | null; expectedRowVersion: number }) =>
    apiRequest<unknown>(rawPath(projectId, `/folders/${encodeURIComponent(folderId)}/move`), {
      method: "POST",
      body: JSON.stringify(input),
    }),
  moveRawFiles: (projectId: string, files: { id: string; expectedRowVersion: number }[], folderId: string | null) =>
    apiRequest<unknown>(rawPath(projectId, "/files/move"), { method: "POST", body: JSON.stringify({ files, folderId }) }),
  /** The original to save, or what a browser can show of it. */
  getRawFileUrl: (projectId: string, fileId: string, use: "download" | "playback", signal?: AbortSignal) =>
    apiRequest<{ url: string; mimeType?: string }>(rawPath(projectId, `/files/${encodeURIComponent(fileId)}/${use}`), { signal }),
  /** Every file below a folder, or all there are, with its path. */
  getRawManifest: (projectId: string, query: { folderId?: string; cursor?: string } = {}, signal?: AbortSignal) =>
    apiRequest<RawManifest>(rawPath(projectId, `/manifest${queryString(query)}`), { signal }),
  /** At most `RAW_LINKS_LIMIT` files. The answer holds credentials: never log or cache it. */
  getRawDownloadLinks: (projectId: string, fileIds: readonly string[], signal?: AbortSignal) =>
    apiRequest<RawLinks>(rawPath(projectId, "/files/download-links"), { method: "POST", body: JSON.stringify({ fileIds }), signal }),
  /** `workspace_members.id`s. */
  assignRaw: (projectId: string, input: { targets: RawTarget[]; add: string[]; remove: string[] }) =>
    apiRequest<unknown>(rawPath(projectId, "/assignments"), { method: "PUT", body: JSON.stringify(input) }),
  listRawAssignees: (projectId: string, query: { q?: string } = {}, signal?: AbortSignal) =>
    apiRequest<{ assignees: RawOwner[] }>(rawPath(projectId, `/assignees${queryString(query)}`), { signal }),
  planVideo: (projectId: string, input: PlanVideoInput, idempotencyKey: string) =>
    apiRequest<{ deliverableId: string; taskId: string }>(
      `/api/v1/workspace/projects/${encodeURIComponent(projectId)}/videos/plan`,
      { method: "POST", body: JSON.stringify(input), headers: { "Idempotency-Key": idempotencyKey } },
    ),

  // Phase 2: Projects, Workflow Statuses & Flat Tasks
  listProjects: (slug?: string | null, page: PageParams = {}, signal?: AbortSignal) =>
    apiRequest<{ projects: WorkspaceProjectRow[]; nextCursor: string | null; _perm?: Perm }>(
      `/api/v1/workspace/projects${queryString(page)}`,
      { workspaceSlug: slug, signal },
    ),
  getProject: (projectId: string, slug?: string | null) =>
    apiRequest<{ project: WorkspaceProjectRow; statuses: WorkflowStatusRow[]; _perm?: Perm }>(
      `/api/v1/workspace/projects/${encodeURIComponent(projectId)}`,
      { workspaceSlug: slug },
    ),
  requestProjectAccess: (
    projectId: string,
    input: { message?: string },
    idempotencyKey: string,
    slug?: string | null,
  ) =>
    apiRequest<{ status: "received" }>(
      `/api/v1/workspace/projects/${encodeURIComponent(projectId)}/access-requests`,
      {
        method: "POST",
        body: JSON.stringify(input),
        headers: { "Idempotency-Key": idempotencyKey },
        workspaceSlug: slug,
      },
    ),
  listProjectAccessRequests: (slug?: string | null, page: PageParams = {}, signal?: AbortSignal) =>
    apiRequest<{ requests: ProjectAccessRequestView[]; nextCursor: string | null }>(
      `/api/v1/workspace/access-requests${queryString(page)}`,
      { workspaceSlug: slug, signal },
    ),
  decideProjectAccessRequest: (
    requestId: string,
    input: { decision: "approve" | "decline"; expectedRowVersion: number },
    slug?: string | null,
  ) =>
    apiRequest<{ request: ProjectAccessRequestView }>(
      `/api/v1/workspace/access-requests/${encodeURIComponent(requestId)}/decision`,
      { method: "POST", body: JSON.stringify(input), workspaceSlug: slug },
    ),
  createProject: (input: CreateProjectInput, slug?: string | null) =>
    apiRequest<{ project: WorkspaceProjectRow; grantedContacts: number }>("/api/v1/workspace/projects", {
      method: "POST",
      body: JSON.stringify(input),
      workspaceSlug: slug,
    }),
  updateProject: (
    projectId: string,
    input: UpdateProjectInput,
    slug?: string | null,
  ) =>
    apiRequest<{ project: WorkspaceProjectRow }>(
      `/api/v1/workspace/projects/${encodeURIComponent(projectId)}`,
      {
        method: "PATCH",
        body: JSON.stringify(input),
        workspaceSlug: slug,
      },
    ),
  deleteProject: (projectId: string, slug?: string | null) =>
    apiRequest<{ deleted: boolean; projectId: string }>(
      `/api/v1/workspace/projects/${encodeURIComponent(projectId)}`,
      {
        method: "DELETE",
        workspaceSlug: slug,
      },
    ),
  listWorkflowStatuses: (slug?: string | null) =>
    apiRequest<{ statuses: WorkflowStatusRow[] }>(
      "/api/v1/workspace/workflow-statuses",
      { workspaceSlug: slug },
    ),
  createWorkflowStatus: (
    input: CreateWorkflowStatusInput,
    slug?: string | null,
  ) =>
    apiRequest<{ status: WorkflowStatusRow }>(
      "/api/v1/workspace/workflow-statuses",
      {
        method: "POST",
        body: JSON.stringify(input),
        workspaceSlug: slug,
      },
    ),
  updateWorkflowStatus: (
    statusId: string,
    input: UpdateWorkflowStatusInput,
    slug?: string | null,
  ) =>
    apiRequest<{ status: WorkflowStatusRow }>(
      `/api/v1/workspace/workflow-statuses/${encodeURIComponent(statusId)}`,
      {
        method: "PATCH",
        body: JSON.stringify(input),
        workspaceSlug: slug,
      },
    ),
  listTasks: (
    params: {
      projectId?: string;
      statusId?: string;
      assigneeId?: string;
      priority?: TaskPriority;
      search?: string;
      cursor?: string;
      limit?: number;
    } = {},
    slug?: string | null,
  ) => {
    const sp = new URLSearchParams();
    if (params.projectId) sp.set("projectId", params.projectId);
    if (params.statusId) sp.set("statusId", params.statusId);
    if (params.assigneeId) sp.set("assigneeId", params.assigneeId);
    if (params.priority) sp.set("priority", params.priority);
    if (params.search) sp.set("search", params.search);
    if (params.cursor) sp.set("cursor", params.cursor);
    if (params.limit) sp.set("limit", String(params.limit));
    const qs = sp.toString();
    return apiRequest<{
      tasks: WorkspaceTaskRow[];
      hasMore: boolean;
      nextCursor: string | null;
    }>(`/api/v1/workspace/tasks${qs ? `?${qs}` : ""}`, {
      workspaceSlug: slug,
    });
  },
  getKanbanBoard: (
    params: {
      projectId?: string;
      assigneeId?: string;
      priority?: TaskPriority;
      search?: string;
      limitPerColumn?: number;
    } = {},
    slug?: string | null,
  ) => {
    const sp = new URLSearchParams();
    if (params.projectId) sp.set("projectId", params.projectId);
    if (params.assigneeId) sp.set("assigneeId", params.assigneeId);
    if (params.priority) sp.set("priority", params.priority);
    if (params.search) sp.set("search", params.search);
    if (params.limitPerColumn) {
      sp.set("limitPerColumn", String(params.limitPerColumn));
    }
    const qs = sp.toString();
    return apiRequest<KanbanBoardResponse>(
      `/api/v1/workspace/tasks/kanban${qs ? `?${qs}` : ""}`,
      { workspaceSlug: slug },
    );
  },
  createTask: (input: CreateTaskInput, slug?: string | null) =>
    apiRequest<{ task: WorkspaceTaskRow }>("/api/v1/workspace/tasks", {
      method: "POST",
      body: JSON.stringify(input),
      workspaceSlug: slug,
    }),
  updateTask: (
    taskId: string,
    input: UpdateTaskInput,
    slug?: string | null,
  ) =>
    apiRequest<{ task: WorkspaceTaskRow }>(
      `/api/v1/workspace/tasks/${encodeURIComponent(taskId)}`,
      {
        method: "PATCH",
        body: JSON.stringify(input),
        workspaceSlug: slug,
      },
    ),
  deleteTask: (taskId: string, slug?: string | null) =>
    apiRequest<{ deleted: boolean; taskId: string }>(
      `/api/v1/workspace/tasks/${encodeURIComponent(taskId)}`,
      {
        method: "DELETE",
        workspaceSlug: slug,
      },
    ),

  // Phase 3: Videos, HLS, Excalidraw Annotations & Share Links
  listProjectVideos: (
    projectId: string,
    slug?: string | null,
    query: VideoListParams = {},
    signal?: AbortSignal,
  ) =>
    apiRequest<{ assets: VideoAssetRow[]; nextCursor: string | null; folderCounts: FolderCounts; _perm?: Perm }>(
      `/api/v1/workspace/projects/${encodeURIComponent(projectId)}/videos${queryString(query)}`,
      { workspaceSlug: slug, signal },
    ),
  // Upload sessions (A7a): initiate reserves, Uppy signs and uploads, complete verifies.
  createUpload: (input: CreateUploadInput, idempotencyKey: string, slug?: string | null) =>
    apiRequest<UploadSession>("/api/v1/workspace/uploads", {
      method: "POST",
      body: JSON.stringify(input),
      headers: { "Idempotency-Key": idempotencyKey },
      workspaceSlug: slug,
    }),
  signUpload: (id: string, request: SignUploadRequest, slug?: string | null) =>
    apiRequest<{ url: string; headers?: Record<string, string> }>(
      `/api/v1/workspace/uploads/${encodeURIComponent(id)}/sign`,
      { method: "POST", body: JSON.stringify(request), workspaceSlug: slug },
    ),
  markUploadStarted: (id: string, uploadId: string, slug?: string | null) =>
    apiRequest<{ id: string; uploadId: string }>(
      `/api/v1/workspace/uploads/${encodeURIComponent(id)}/started`,
      { method: "POST", body: JSON.stringify({ uploadId }), workspaceSlug: slug },
    ),
  completeUpload: (id: string, slug?: string | null) =>
    apiRequest<{ status: "completed"; actualBytes: number; result: UploadResult }>(
      `/api/v1/workspace/uploads/${encodeURIComponent(id)}/complete`,
      { method: "POST", body: JSON.stringify({}), workspaceSlug: slug },
    ),
  abortUpload: (id: string, slug?: string | null) =>
    apiRequest<{ id: string; status: "aborted" }>(
      `/api/v1/workspace/uploads/${encodeURIComponent(id)}/abort`,
      { method: "POST", workspaceSlug: slug },
    ),
  toggleVideoVisibility: (
    versionId: string,
    isClientVisible: boolean,
    expectedRowVersion: number,
    slug?: string | null,
  ) =>
    apiRequest<{ version: VideoVersionRow }>(
      `/api/v1/workspace/videos/versions/${encodeURIComponent(versionId)}/visibility`,
      {
        method: "PATCH",
        body: JSON.stringify({ isClientVisible, expectedRowVersion }),
        workspaceSlug: slug,
      },
    ),
  setVideoClientDownload: (
    versionId: string,
    clientDownloadEnabled: boolean,
    expectedRowVersion: number,
    slug?: string | null,
  ) =>
    apiRequest<{ version: VideoVersionRow }>(
      `/api/v1/workspace/videos/versions/${encodeURIComponent(versionId)}/download-access`,
      {
        method: "PATCH",
        body: JSON.stringify({ clientDownloadEnabled, expectedRowVersion }),
        workspaceSlug: slug,
      },
    ),
  getVideoVersionDetail: (versionId: string, slug?: string | null) =>
    apiRequest<VideoVersionDetailResponse | ClientVideoDetailResponse>(
      `/api/v1/workspace/videos/versions/${encodeURIComponent(versionId)}`,
      { workspaceSlug: slug },
    ),
  getVideoDownloadUrl: (versionId: string, slug?: string | null) =>
    apiRequest<{ downloadUrl: string }>(
      `/api/v1/workspace/videos/versions/${encodeURIComponent(versionId)}/download`,
      { workspaceSlug: slug },
    ),
  getFolderDownloadUrls: (
    projectId: string,
    options?: { folderName?: string | null; unfiled?: boolean },
    slug?: string | null,
  ) => {
    const params = new URLSearchParams();
    if (options?.folderName) {
      params.set("folderName", options.folderName);
    } else if (options?.unfiled) {
      params.set("unfiled", "true");
    }
    const qs = params.toString();
    return apiRequest<{
      files: Array<{
        assetId: string;
        versionId: string;
        title: string;
        fileName: string;
        downloadUrl: string;
      }>;
    }>(
      `/api/v1/workspace/projects/${encodeURIComponent(projectId)}/folders/download${qs ? `?${qs}` : ""}`,
      { workspaceSlug: slug },
    );
  },
  listVideoComments: <T = VideoCommentRow | ClientCommentRow>(
    versionId: string,
    page: PageParams = {},
    signal?: AbortSignal,
    slug?: string | null,
  ) =>
    apiRequest<{ comments: T[]; nextCursor: string | null }>(
      `/api/v1/workspace/videos/versions/${encodeURIComponent(versionId)}/comments${queryString(page)}`,
      { workspaceSlug: slug, signal },
    ),
  createVideoComment: (
    versionId: string,
    input: CreateCommentBody,
    slug?: string | null,
  ) =>
    apiRequest<{ comment: VideoCommentRow; annotation: null }>(
      `/api/v1/workspace/videos/versions/${encodeURIComponent(versionId)}/comments`,
      {
        method: "POST",
        body: JSON.stringify(input),
        workspaceSlug: slug,
      },
    ),
  getReviewQueue: (query: Partial<ReviewQueueQuery>, signal?: AbortSignal) =>
    apiRequest<ReviewQueueResponse>(`/api/v1/workspace/review-queue${queryString(query)}`, { signal }),
  listReviewerCandidates: (versionId: string, stage: ReviewStageValue, of: ReviewedPath = "videos/versions") =>
    apiRequest<{ candidates: ReviewerCandidate[] }>(
      `/api/v1/workspace/${of}/${encodeURIComponent(versionId)}/reviewer-candidates?stage=${stage}`,
    ),
  requestReview: (versionId: string, input: CreateReviewRequestInput, idempotencyKey: string, of: ReviewedPath = "videos/versions") =>
    apiRequest<unknown>(`/api/v1/workspace/${of}/${encodeURIComponent(versionId)}/review-requests`, {
      method: "POST",
      body: JSON.stringify(input),
      headers: { "Idempotency-Key": idempotencyKey },
    }),
  sendToClient: (versionId: string, input: SendToClientBody, idempotencyKey: string) =>
    apiRequest<{ shareLink: { id: string; reused: boolean; url: string | null } | null }>(
      `/api/v1/workspace/videos/versions/${encodeURIComponent(versionId)}/send-to-client`,
      { method: "POST", body: JSON.stringify(input), headers: { "Idempotency-Key": idempotencyKey } },
    ),
  deliverVideo: (assetId: string, expectedRowVersion: number) =>
    apiRequest<unknown>(`/api/v1/workspace/deliverables/${encodeURIComponent(assetId)}/deliver`, {
      method: "POST",
      body: JSON.stringify({ expectedRowVersion }),
    }),
  cancelReviewRequest: (requestId: string, input: CancelReviewRequestInput) =>
    apiRequest<unknown>(`/api/v1/workspace/review-requests/${encodeURIComponent(requestId)}/cancel`, {
      method: "POST",
      body: JSON.stringify(input),
    }),
  amendReviewers: (requestId: string, input: AmendReviewersInput) =>
    apiRequest<unknown>(`/api/v1/workspace/review-requests/${encodeURIComponent(requestId)}/reviewers`, {
      method: "PATCH",
      body: JSON.stringify(input),
    }),
  decideReviewRequest: (requestId: string, input: DecideReviewRequestInput, idempotencyKey: string) =>
    apiRequest<unknown>(`/api/v1/workspace/review-requests/${encodeURIComponent(requestId)}/decisions`, {
      method: "POST",
      body: JSON.stringify(input),
      headers: { "Idempotency-Key": idempotencyKey },
    }),
  setCommentResolved: (commentId: string, resolved: boolean, slug?: string) =>
    apiRequest<{ comment: unknown }>(
      `/api/v1/workspace/comments/${encodeURIComponent(commentId)}/${resolved ? "resolve" : "reopen"}`,
      { method: "POST", workspaceSlug: slug },
    ),
  createShareLink: (
    input: {
      scope: ShareLinkScope;
      mode?: ShareLinkMode;
      assetId?: string;
      projectId?: string;
      folderName?: string;
      passcode?: string;
      expiresAt?: string | null;
      canComment?: boolean;
      canApprove?: boolean;
      canDownload?: boolean;
    },
    slug?: string | null,
  ) =>
    apiRequest<{
      shareLink: { id: string; scope: ShareLinkScope; mode: ShareLinkMode };
      token: string;
    }>("/api/v1/workspace/share-links", {
      method: "POST",
      body: JSON.stringify(input),
      workspaceSlug: slug,
    }),
  listShareLinks: (projectId?: string, slug?: string | null, page: PageParams = {}, signal?: AbortSignal) =>
    apiRequest<{ shareLinks: ShareLinkRow[]; nextCursor: string | null; _perm?: Perm }>(
      `/api/v1/workspace/share-links${queryString({ projectId, ...page })}`,
      { workspaceSlug: slug, signal },
    ),
  getShareLink: (shareLinkId: string) =>
    apiRequest<{ shareLink: ShareLinkDetail }>(`/api/v1/workspace/share-links/${encodeURIComponent(shareLinkId)}`),
  /** The address opens the link, and taking it is recorded: ask only when someone wants to copy it. */
  getShareLinkUrl: (shareLinkId: string) =>
    apiRequest<{ url: string }>(`/api/v1/workspace/share-links/${encodeURIComponent(shareLinkId)}/url`),
  updateShareLink: (shareLinkId: string, input: UpdateShareLinkInput) =>
    apiRequest<{ shareLink: ShareLinkRow }>(`/api/v1/workspace/share-links/${encodeURIComponent(shareLinkId)}`, {
      method: "PATCH",
      body: JSON.stringify(input),
    }),
  revokeShareLink: (shareLinkId: string, expectedRowVersion: number, slug?: string | null) =>
    apiRequest<{ revoked: boolean; shareLinkId: string }>(
      `/api/v1/workspace/share-links/${encodeURIComponent(shareLinkId)}`,
      {
        method: "DELETE",
        body: JSON.stringify({ expectedRowVersion }),
        workspaceSlug: slug,
      },
    ),
  getShareDownloadUrl: (token: string, versionId: string) =>
    apiRequest<{ downloadUrl: string }>(
      `/api/v1/share/${encodeURIComponent(token)}/versions/${encodeURIComponent(versionId)}/download`,
    ),
  listProjectFolders: (projectId: string, slug?: string | null) =>
    apiRequest<{ folders: ProjectFolderRow[] }>(
      `/api/v1/workspace/projects/${encodeURIComponent(projectId)}/folders`,
      { workspaceSlug: slug },
    ),
  createProjectFolder: (
    projectId: string,
    name: string,
    slug?: string | null,
  ) =>
    apiRequest<{ folder: ProjectFolderRow }>(
      `/api/v1/workspace/projects/${encodeURIComponent(projectId)}/folders`,
      {
        method: "POST",
        body: JSON.stringify({ name }),
        workspaceSlug: slug,
      },
    ),
  deleteProjectFolder: (
    projectId: string,
    folderId: string,
    slug?: string | null,
  ) =>
    apiRequest<{ deleted: boolean; folderId: string }>(
      `/api/v1/workspace/projects/${encodeURIComponent(projectId)}/folders/${encodeURIComponent(folderId)}`,
      {
        method: "DELETE",
        workspaceSlug: slug,
      },
    ),
  updateVideoAsset: (
    assetId: string,
    input: { title?: string; folderName?: string | null },
    slug?: string | null,
  ) =>
    apiRequest<{ asset: VideoAssetRow }>(
      `/api/v1/workspace/videos/assets/${encodeURIComponent(assetId)}`,
      {
        method: "PATCH",
        body: JSON.stringify(input),
        workspaceSlug: slug,
      },
    ),
  archiveVideoAsset: (assetId: string, expectedRowVersion: number, slug?: string | null) =>
    apiRequest<{ asset: VideoAssetRow }>(
      `/api/v1/workspace/videos/assets/${encodeURIComponent(assetId)}/archive`,
      {
        method: "POST",
        body: JSON.stringify({ expectedRowVersion }),
        workspaceSlug: slug,
      },
    ),
  unarchiveVideoAsset: (assetId: string, expectedRowVersion: number, slug?: string | null) =>
    apiRequest<{ asset: VideoAssetRow }>(
      `/api/v1/workspace/videos/assets/${encodeURIComponent(assetId)}/unarchive`,
      {
        method: "POST",
        body: JSON.stringify({ expectedRowVersion }),
        workspaceSlug: slug,
      },
    ),
  deleteVideoAsset: (assetId: string, slug?: string | null) =>
    apiRequest<{ deleted: boolean; assetId: string }>(
      `/api/v1/workspace/videos/assets/${encodeURIComponent(assetId)}`,
      {
        method: "DELETE",
        workspaceSlug: slug,
      },
    ),
  deleteVideoVersion: (versionId: string, slug?: string | null) =>
    apiRequest<{ deleted: boolean; versionId: string; assetDeleted: boolean }>(
      `/api/v1/workspace/videos/versions/${encodeURIComponent(versionId)}`,
      {
        method: "DELETE",
        workspaceSlug: slug,
      },
    ),
  listProjectMembers: (projectId: string, slug?: string | null, page: PageParams = {}, signal?: AbortSignal) =>
    apiRequest<{ members: ProjectMemberRow[]; nextCursor: string | null }>(
      `/api/v1/workspace/projects/${encodeURIComponent(projectId)}/members${queryString(page)}`,
      { workspaceSlug: slug, signal },
    ),
  updateProjectClientAccess: (
    projectId: string,
    memberId: string,
    granted: boolean,
    slug?: string | null,
  ) =>
    apiRequest<{ memberId: string; projectId: string; granted: boolean }>(
      `/api/v1/workspace/projects/${encodeURIComponent(projectId)}/client-access`,
      {
        method: "PUT",
        body: JSON.stringify({ memberId, granted }),
        workspaceSlug: slug,
      },
    ),
  updateProjectMemberAssignment: (
    projectId: string,
    input: { memberId: string; assigned: boolean },
    slug?: string | null,
  ) =>
    apiRequest<{
      memberId: string;
      projectId: string;
      assigned: boolean;
    }>(
      `/api/v1/workspace/projects/${encodeURIComponent(projectId)}/member-assignments`,
      {
        method: "PUT",
        body: JSON.stringify(input),
        workspaceSlug: slug,
      },
    ),
  getShareView: (token: string, page: PageParams = {}) =>
    apiRequest<ShareViewResponse>(`/api/v1/share/${encodeURIComponent(token)}${queryString(page)}`),
  /** Mails six digits to the address of this session. The answer is the same whoever is asked to review. */
  sendGuestCode: (token: string) =>
    apiRequest<{ sent: true }>(`/api/v1/share/${encodeURIComponent(token)}/verification`, { method: "POST" }),
  confirmGuestCode: (token: string, code: string) =>
    apiRequest<{ verification: { email: string; verified: boolean } }>(
      `/api/v1/share/${encodeURIComponent(token)}/verification/confirm`,
      { method: "POST", body: JSON.stringify({ code }) },
    ),
  decideAsGuest: (token: string, requestId: string, input: DecideReviewRequestInput, idempotencyKey: string) =>
    apiRequest<unknown>(
      `/api/v1/share/${encodeURIComponent(token)}/review-requests/${encodeURIComponent(requestId)}/decisions`,
      { method: "POST", body: JSON.stringify(input), headers: { "Idempotency-Key": idempotencyKey } },
    ),
  createGuestSession: (
    token: string,
    input: {
      name: string;
      email: string;
      passcode?: string;
    },
  ) =>
    apiRequest<{ authenticated: boolean; guest: { name: string; email: string } }>(
      `/api/v1/share/${encodeURIComponent(token)}/guest`,
      {
        method: "POST",
        body: JSON.stringify(input),
      },
    ).then((session) => {
      // A guest is someone new in this tab.
      announceSessionBoundary("auth");
      return session;
    }),
  postShareComment: (
    token: string,
    versionId: string,
    input: CreateCommentBody,
  ) =>
    apiRequest<{ comment: ClientCommentRow; annotation: null }>(
      `/api/v1/share/${encodeURIComponent(token)}/versions/${encodeURIComponent(versionId)}/comments`,
      {
        method: "POST",
        body: JSON.stringify(input),
      },
    ),

  // The team's numbers, one person's work, and Home
  getTeamDashboard: (query: TeamFilters & PageParams = {}, signal?: AbortSignal) =>
    apiRequest<TeamDashboardResponse>(`/api/v1/workspace/team-dashboard${queryString(query)}`, { signal }),
  getTeamPerson: (
    userId: string,
    query: { tasksCursor?: string; deliverablesCursor?: string; limit?: number } = {},
    signal?: AbortSignal,
  ) =>
    apiRequest<TeamPersonResponse>(
      `/api/v1/workspace/team-dashboard/${encodeURIComponent(userId)}${queryString(query)}`,
      { signal },
    ),
  getTeamCsvUrl: (filters: TeamFilters = {}) =>
    `${getApiBaseUrl()}/api/v1/workspace/team-dashboard/export.csv${queryString(filters)}`,
  getHome: (signal?: AbortSignal) => apiRequest<HomeResponse>("/api/v1/workspace/home", { signal }),

  // Payouts & Tips, CSV Export
  getTasksCsvUrl: (projectId?: string) =>
    `${getApiBaseUrl()}/api/v1/workspace/tasks/export.csv${projectId ? `?projectId=${encodeURIComponent(projectId)}` : ""}`,
  getPayoutSummary: (
    editorUserId?: string,
    slug?: string | null,
    query: { ledgerCursor?: string; requestsCursor?: string; limit?: number } = {},
    signal?: AbortSignal,
  ) =>
    apiRequest<PayoutSummaryResponse>(`/api/v1/workspace/payouts/summary${queryString({ editorUserId, ...query })}`, {
      workspaceSlug: slug,
      signal,
    }),
  updatePayoutSettings: (payoutsEnabled: boolean, slug?: string | null) =>
    apiRequest<{ payoutsEnabled: boolean }>("/api/v1/workspace/payouts/settings", {
      method: "PATCH",
      body: JSON.stringify({ payoutsEnabled }),
      workspaceSlug: slug,
    }),
  upsertCompensationProfile: (
    userId: string,
    input: UpsertCompensationProfileInput,
    slug?: string | null,
  ) =>
    apiRequest<{ profile: unknown }>(
      `/api/v1/workspace/payouts/profiles/${encodeURIComponent(userId)}`,
      {
        method: "PUT",
        body: JSON.stringify(input),
        workspaceSlug: slug,
      },
    ),
  createLedgerAdjustment: (
    input: CreateLedgerAdjustmentInput,
    slug?: string | null,
  ) =>
    apiRequest<{ entry: PayoutLedgerEntryRow }>("/api/v1/workspace/payouts/ledger", {
      method: "POST",
      body: JSON.stringify(input),
      workspaceSlug: slug,
    }),
  createPayoutRequest: (
    input: CreatePayoutRequestInput,
    slug?: string | null,
  ) =>
    apiRequest<{ request: PayoutRequestRow }>("/api/v1/workspace/payouts/requests", {
      method: "POST",
      body: JSON.stringify(input),
      workspaceSlug: slug,
    }),
  reviewPayoutRequest: (
    requestId: string,
    input: ReviewPayoutRequestInput,
    slug?: string | null,
  ) =>
    apiRequest<{ request: PayoutRequestRow }>(
      `/api/v1/workspace/payouts/requests/${encodeURIComponent(requestId)}`,
      {
        method: "PATCH",
        body: JSON.stringify(input),
        workspaceSlug: slug,
      },
    ),

  // Phase 5: Realtime Chat, Notifications & Postgres FTS
  listChannels: (slug?: string | null) =>
    apiRequest<{
      _perm: Perm;
      channels: Array<{
        id: string;
        kind: "workspace" | "project" | "dm";
        name: string;
        description?: string | null;
        projectId: string | null;
        unreadCount?: number;
      }>;
    }>("/api/v1/workspace/channels", { workspaceSlug: slug }),
  createChannel: (
    input: {
      kind: "workspace" | "project";
      name: string;
      description?: string;
      projectId?: string;
    },
    slug?: string | null,
  ) =>
    apiRequest<{
      channel: {
        id: string;
        kind: "workspace" | "project" | "dm";
        name: string;
        description?: string | null;
        projectId: string | null;
      };
    }>("/api/v1/workspace/channels", {
      method: "POST",
      body: JSON.stringify(input),
      workspaceSlug: slug,
    }),
  createDm: (recipientUserId: string, slug?: string | null) =>
    apiRequest<{
      channel: {
        id: string;
        kind: "workspace" | "project" | "dm";
        name: string;
        projectId: string | null;
      };
    }>("/api/v1/workspace/dms", {
      method: "POST",
      body: JSON.stringify({ recipientUserId }),
      workspaceSlug: slug,
    }),
  listChannelMessages: (
    channelId: string,
    slug?: string | null,
    options?: {
      q?: string;
      limit?: number;
      before?: { createdAt: string; id: string };
    },
  ) => {    const query = new URLSearchParams();
    if (options?.q) query.set("q", options.q);
    if (options?.limit) query.set("limit", String(options.limit));
    if (options?.before) {
      query.set("beforeCreatedAt", options.before.createdAt);
      query.set("beforeId", options.before.id);
    }
    const queryString = query.toString();
    return apiRequest<{
      channel: {
        id: string;
        kind: "workspace" | "project" | "dm";
        name: string;
        description?: string | null;
      };
      messages: Array<{
        id: string;
        channelId: string;
        authorUserId: string;
        authorName: string;
        threadParentId: string | null;
        body: string;
        attachments: Array<{
          kind: "project" | "video" | "link";
          id?: string;
          title: string;
          url: string;
        }>;
        isPinned: boolean;
        editedAt: string | null;
        createdAt: string;
        reactions: Array<{
          emoji: string;
          count: number;
          reactedByMe: boolean;
        }>;
        replyCount: number;
      }>;
      hasMore: boolean;
      nextCursor: { createdAt: string; id: string } | null;
    }>(
      `/api/v1/workspace/channels/${encodeURIComponent(channelId)}/messages${
        queryString ? `?${queryString}` : ""
      }`,
      { workspaceSlug: slug },
    );
  },
  markChannelRead: (channelId: string, slug?: string | null) =>
    apiRequest<{ ok: boolean; lastReadAt: string }>(
      `/api/v1/workspace/channels/${encodeURIComponent(channelId)}/read`,
      { method: "POST", workspaceSlug: slug },
    ),
  sendChannelMessage: (
    channelId: string,
    body: string,
    threadParentId?: string,
    attachments?: Array<{
      kind: "project" | "video" | "link";
      id?: string;
      title: string;
      url: string;
    }>,
    slug?: string | null,
  ) =>
    apiRequest<{
      message: {
        id: string;
        channelId: string;
        authorUserId: string;
        authorName: string;
        threadParentId: string | null;
        body: string;
        attachments: Array<{
          kind: "project" | "video" | "link";
          id?: string;
          title: string;
          url: string;
        }>;
        isPinned: boolean;
        editedAt: string | null;
        createdAt: string;
        reactions: Array<{
          emoji: string;
          count: number;
          reactedByMe: boolean;
        }>;
        replyCount: number;
      };
    }>(`/api/v1/workspace/channels/${encodeURIComponent(channelId)}/messages`, {
      method: "POST",
      body: JSON.stringify({ body, threadParentId, attachments }),
      workspaceSlug: slug,
    }),
  updateChatMessage: (messageId: string, body: string, slug?: string | null) =>
    apiRequest<{ message: { id: string; body: string; editedAt: string } }>(
      `/api/v1/workspace/messages/${encodeURIComponent(messageId)}`,
      { method: "PATCH", body: JSON.stringify({ body }), workspaceSlug: slug },
    ),
  deleteChatMessage: (messageId: string, slug?: string | null) =>
    apiRequest<{ ok: boolean; id: string }>(
      `/api/v1/workspace/messages/${encodeURIComponent(messageId)}`,
      { method: "DELETE", workspaceSlug: slug },
    ),
  toggleMessageReaction: (
    messageId: string,
    emoji: string,
    slug?: string | null,
  ) =>
    apiRequest<{ added: boolean; emoji: string }>(
      `/api/v1/workspace/messages/${encodeURIComponent(messageId)}/reactions`,
      { method: "POST", body: JSON.stringify({ emoji }), workspaceSlug: slug },
    ),
  pinChatMessage: (messageId: string, pinned: boolean, slug?: string | null) =>
    apiRequest<{ message: { id: string; isPinned: boolean } }>(
      `/api/v1/workspace/messages/${encodeURIComponent(messageId)}/pin`,
      { method: "PATCH", body: JSON.stringify({ pinned }), workspaceSlug: slug },
    ),
  getInbox: (query: { tab: InboxTab; cursor?: string }, signal?: AbortSignal) =>
    apiRequest<InboxResponse>(`/api/v1/workspace/inbox${queryString(query)}`, { signal }),
  getInboxCount: () => apiRequest<InboxCountResponse>("/api/v1/workspace/inbox/count"),
  readInboxItem: (id: string, read: boolean) =>
    apiRequest<{ ok: true }>(`/api/v1/workspace/inbox/${encodeURIComponent(id)}/read`, {
      method: "POST",
      body: JSON.stringify({ read }),
    }),
  archiveInboxItem: (id: string) =>
    apiRequest<{ ok: true }>(`/api/v1/workspace/inbox/${encodeURIComponent(id)}/archive`, { method: "POST" }),
  getNotificationPreferences: (slug?: string | null) =>
    apiRequest<{ preferences: NotificationPreferencesRow; _perm: Perm }>(
      "/api/v1/workspace/notification-preferences",
      { workspaceSlug: slug },
    ),
  updateNotificationPreferences: (
    input: UpdateNotificationPreferencesInput,
    slug?: string | null,
  ) =>
    apiRequest<{ preferences: NotificationPreferencesRow; _perm: Perm }>(
      "/api/v1/workspace/notification-preferences",
      {
        method: "PATCH",
        body: JSON.stringify(input),
        workspaceSlug: slug,
      },
    ),
  searchWorkspace: (q: string, slug?: string | null) =>
    apiRequest<{
      projects: Array<{ id: string; name: string; status: string }>;
      tasks: Array<{ id: string; projectId: string; title: string; priority: string }>;
      videos: Array<{ id: string; projectId: string; title: string }>;
      messages: Array<{ id: string; channelId: string; body: string }>;
    }>(`/api/v1/workspace/search?q=${encodeURIComponent(q)}`, {
      workspaceSlug: slug,
    }),
  createAuthHandoff: (targetSlug: string, redirectPath?: string) =>
    apiRequest<{ token: string; targetSlug: string }>("/api/v1/auth/handoff", {
      method: "POST",
      body: JSON.stringify({ targetSlug, redirectPath }),
    }),
  // Scripts (SCRIPTS-V2-PLAN §5.2).
  listScripts: (
    slug?: string | null,
    query: { projectId?: string; search?: string; status?: string; archived?: string; cursor?: string; limit?: number } = {},
    signal?: AbortSignal,
  ) =>
    apiRequest<{ _perm: Perm; scripts: ScriptRow[]; nextCursor?: string | null }>(
      `/api/v1/workspace/scripts${queryString(query)}`,
      { workspaceSlug: slug, signal },
    ),
  createScript: (input: { title: string; projectId?: string | null; visibility?: ScriptVisibility; hook?: string }) =>
    apiRequest<{ script: ScriptRow }>("/api/v1/workspace/scripts", { method: "POST", body: JSON.stringify(input) }),
  getScript: (scriptId: string) => apiRequest<ScriptDetail>(scriptPath(scriptId)),
  updateScript: (scriptId: string, input: UpdateScriptInput) =>
    apiRequest<{ script: ScriptRow }>(scriptPath(scriptId), { method: "PATCH", body: JSON.stringify(input) }),
  deleteScript: (scriptId: string, expectedRowVersion: number) =>
    apiRequest<{ ok: true }>(scriptPath(scriptId, `?expectedRowVersion=${expectedRowVersion}`), { method: "DELETE" }),
  setScriptArchived: (scriptId: string, isArchived: boolean, expectedRowVersion: number) =>
    apiRequest<{ script: ScriptRow }>(scriptPath(scriptId, isArchived ? "/archive" : "/unarchive"), {
      method: "POST",
      body: JSON.stringify({ expectedRowVersion }),
    }),
  listScriptVersions: (scriptId: string, page: PageParams = {}, signal?: AbortSignal) =>
    apiRequest<{ versions: ScriptVersionRow[]; nextCursor: string | null }>(
      scriptPath(scriptId, `/versions${queryString(page)}`),
      { signal },
    ),
  createScriptVersion: (scriptId: string, label: string, reason: "manual" | "auto" = "manual") =>
    apiRequest<{ version: { id: string; versionNumber: number; label: string }; strippedBlockCount: number }>(
      scriptPath(scriptId, "/versions"),
      { method: "POST", body: JSON.stringify({ label, reason }) },
    ),
  restoreScriptVersion: (scriptId: string, versionId: string) =>
    apiRequest<{ script: ScriptRow }>(scriptPath(scriptId, `/versions/${encodeURIComponent(versionId)}/restore`), {
      method: "POST",
      body: "{}",
    }),
  getScriptVersion: (versionId: string) =>
    apiRequest<{ version: ScriptVersionDetail }>(scriptVersionPath(versionId)),
  diffScriptVersions: (versionId: string, against: string) =>
    apiRequest<ScriptDiff>(scriptVersionPath(versionId, `/diff${queryString({ against })}`)),
  listScriptVersionComments: (versionId: string, page: PageParams = {}) =>
    apiRequest<{ comments: WireVersionNote[]; nextCursor: string | null }>(
      scriptVersionPath(versionId, `/comments${queryString(page)}`),
    ),
  createScriptVersionComment: (
    versionId: string,
    input: { body: string; parentId?: string; blockId?: string | null; visibility?: "internal" | "client"; mentions?: string[] },
  ) => apiRequest<unknown>(scriptVersionPath(versionId, "/comments"), { method: "POST", body: JSON.stringify(input) }),
  setCommentAudience: (commentId: string, audience: "internal" | "client", replyIds: string[] = []) =>
    apiRequest<unknown>(`/api/v1/workspace/comments/${encodeURIComponent(commentId)}/audience`, {
      method: "PATCH",
      body: JSON.stringify({ audience, replyIds }),
    }),
  setScriptVersionVisibility: (versionId: string, isClientVisible: boolean, expectedRowVersion: number) =>
    apiRequest<unknown>(scriptVersionPath(versionId, "/visibility"), {
      method: "PATCH",
      body: JSON.stringify({ isClientVisible, expectedRowVersion }),
    }),
  createScriptComment: (scriptId: string, blockId: string, body: string, mentions?: string[]) =>
    apiRequest<unknown>(scriptPath(scriptId, "/comments"), { method: "POST", body: JSON.stringify({ blockId, body, mentions }) }),
  /** Who a comment of this audience may name, by the start of the name. */
  listMentionCandidates: (subject: MentionSubject, audience: CommentVisibility, q: string, signal?: AbortSignal) =>
    apiRequest<{ candidates: MentionCandidate[] }>(
      `/api/v1/workspace/${MENTION_PATHS[subject.kind]}/${encodeURIComponent(subject.id)}/mention-candidates?${new URLSearchParams({ audience, q })}`,
      { signal },
    ),
  resolveScriptComment: (scriptId: string, commentId: string) =>
    apiRequest<{ ok: boolean }>(scriptPath(scriptId, `/comments/${encodeURIComponent(commentId)}/resolve`), {
      method: "PATCH",
      body: "{}",
    }),
  createScriptShareLink: (scriptId: string) =>
    apiRequest<{ shareLink: { id: string }; token: string }>("/api/v1/workspace/share-links", {
      method: "POST",
      body: JSON.stringify({ scope: "script", scriptId, mode: "review", canApprove: true }),
    }),
  convertScriptToProject: (
    scriptId: string,
    input: { projectName?: string; idempotencyKey: string; sectionTitles?: string[] },
  ) =>
    apiRequest<{ project: { id: string; name: string }; tasksCreated: number }>(
      scriptPath(scriptId, "/convert-to-project"),
      { method: "POST", body: JSON.stringify(input) },
    ),
  listPortalScripts: (page: PageParams = {}) =>
    apiRequest<{ scripts: PortalScriptRow[]; nextCursor: string | null }>(
      `/api/v1/workspace/portal/scripts${queryString(page)}`,
    ),
  getOutsideScriptVersion: (versionId: string) =>
    apiRequest<{ version: OutsideScriptVersion; videos: OutsideScriptVideos }>(scriptVersionPath(versionId)),
  postShareScriptComment: (token: string, versionId: string, input: { body: string; blockId?: string | null }) =>
    apiRequest<unknown>(
      `/api/v1/share/${encodeURIComponent(token)}/script-versions/${encodeURIComponent(versionId)}/comments`,
      { method: "POST", body: JSON.stringify(input) },
    ),
  resolveReferences: (refs: Reference[], signal?: AbortSignal) =>
    apiRequest<{ items: ResolvedReference[] }>("/api/v1/workspace/references/resolve", {
      method: "POST",
      body: JSON.stringify({ refs }),
      signal,
    }),
  claimProject: (projectId: string, slug?: string | null) =>
    apiRequest<{ claimed: boolean; projectId: string }>(
      `/api/v1/workspace/projects/${encodeURIComponent(projectId)}/claim`,
      { method: "POST", body: "{}", workspaceSlug: slug },
    ),
  // Phase 7: Billing, Library, Guides
  listBillingInvoices: (slug?: string | null, page: PageParams = {}, signal?: AbortSignal) =>
    apiRequest<{ invoices: BillingInvoiceRow[]; nextCursor: string | null }>(
      `/api/v1/workspace/billing/invoices${queryString(page)}`,
      { workspaceSlug: slug, signal },
    ),
  getBillingInvoice: (invoiceId: string) =>
    apiRequest<BillingInvoiceDetail>(`/api/v1/workspace/billing/invoices/${encodeURIComponent(invoiceId)}`),
  getBillingReceipt: (invoiceId: string) =>
    apiRequest<BillingReceipt>(`/api/v1/workspace/billing/invoices/${encodeURIComponent(invoiceId)}/receipt`),
  checkoutInvoice: (invoiceId: string, provider: "stripe" | "razorpay", idempotencyKey: string) =>
    apiRequest<{ url: string; expiresAt: string | null }>(
      `/api/v1/workspace/billing/invoices/${encodeURIComponent(invoiceId)}/checkout`,
      { method: "POST", body: JSON.stringify({ provider }), headers: { "Idempotency-Key": idempotencyKey } },
    ),
  updateBillingProfile: (input: Omit<BillingDetails, "rowVersion"> & { expectedRowVersion: number }) =>
    apiRequest<{ profile: BillingDetails }>("/api/v1/workspace/billing/profile", { method: "PATCH", body: JSON.stringify(input) }),
  getWorkspaceBilling: (slug?: string | null) =>
    apiRequest<{
      _perm: Perm;
      planConfig: {
        tierName: string;
        storageQuotaBytes: number;
        burstPercent: number;
        overageEnabled: boolean;
        currency?: string;
        priceCents?: number;
        storagePricePerGbCents?: number;
      };
      workspaceStatus: string;
      billedBytes: number;
      previewBytes: number;
      profile: BillingDetails;
      nextInvoiceDate: string | null;
      providers: ("stripe" | "razorpay")[];
      quotaState: {
        percentUsed: number;
        level: "ok" | "warning_80" | "limit_100" | "blocked_110";
        uploadsBlocked: boolean;
      };
      snapshots: Array<{
        id: string;
        billedBytes: number;
        previewBytes: number;
        snapshotDate: string;
      }>;
      invoices: BillingInvoiceRow[];
    }>("/api/v1/workspace/billing", { workspaceSlug: slug }),
  purchaseStorage: (
    input: { gigabytes: number; provider?: "stripe" | "razorpay" | "manual" },
    idempotencyKey: string,
    slug?: string | null,
  ) =>
    apiRequest<{
      invoice: { id: string; status: string };
      checkoutUrl: string;
    }>("/api/v1/workspace/billing/storage", {
      method: "POST",
      body: JSON.stringify(input),
      headers: { "Idempotency-Key": idempotencyKey },
      workspaceSlug: slug,
    }),
  getPlatformBilling: (query: PlatformListParams = {}) =>
    apiRequest<{ workspaces: PlatformBillingRow[]; nextCursor: string | null }>(
      `/api/v1/platform/billing${queryString(query)}`,
    ),
  listLibraryResources: (slug?: string | null) =>
    apiRequest<{
      _perm: Perm;
      resources: Array<{
        id: string;
        title: string;
        category: string;
        kind: string;
        fileName: string;
        url: string;
        sizeBytes: number;
        createdAt: string;
      }>;
    }>("/api/v1/workspace/library", { workspaceSlug: slug }),
  createLibraryResource: (
    input: {
      title: string;
      category: string;
      kind: string;
      fileName: string;
      url: string;
      sizeBytes?: number;
    },
    slug?: string | null,
  ) =>
    apiRequest<{ resource: { id: string } }>("/api/v1/workspace/library", {
      method: "POST",
      body: JSON.stringify(input),
      workspaceSlug: slug,
    }),
  deleteLibraryResource: (resourceId: string, slug?: string | null) =>
    apiRequest<{ ok: boolean }>(
      `/api/v1/workspace/library/${encodeURIComponent(resourceId)}`,
      { method: "DELETE", workspaceSlug: slug },
    ),
  listStudioGuides: (slug?: string | null) =>
    apiRequest<{
      _perm: Perm;
      guides: Array<{
        id: string;
        title: string;
        category: string;
        isRequired: boolean;
        bodyMarkdown: string;
        isRead: boolean;
        updatedAt: string;
      }>;
      unreadRequiredCount: number;
    }>("/api/v1/workspace/guides", { workspaceSlug: slug }),
  createStudioGuide: (
    input: {
      title: string;
      category: "editing" | "compliance" | "onboarding";
      isRequired: boolean;
      bodyMarkdown: string;
    },
    slug?: string | null,
  ) =>
    apiRequest<{ guide: { id: string } }>("/api/v1/workspace/guides", {
      method: "POST",
      body: JSON.stringify(input),
      workspaceSlug: slug,
    }),
  markStudioGuideRead: (guideId: string, slug?: string | null) =>
    apiRequest<{ ok: boolean }>(
      `/api/v1/workspace/guides/${encodeURIComponent(guideId)}/read`,
      { method: "POST", body: "{}", workspaceSlug: slug },
    ),
};
