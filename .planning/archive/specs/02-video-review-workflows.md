# Review & Clarifications for Existing Roadmap: Video Review, Kanban, Lists & Project Workflows

I want to clarify how the features already defined in the roadmap should work together from the actual user's perspective. This is not a request to introduce a new roadmap, change the locked architecture, or expand the existing release scope.

Focus specifically on the existing Phase 2, Phase 3, Phase 4 and Phase 5 specifications.

The goal is to make sure that Projects, Tasks, Video Uploads, Video Reviews, Annotations, Client Sharing, Kanban, List, Workload, Chat, Notifications and Activity Feed operate as one connected system rather than separate features.

---

## 1. Define the complete actor interaction model

First, clearly establish how each actor interacts with projects, tasks and video reviews.

| Actor | Expected responsibilities |
|---|---|
| Agency Owner | Workspace oversight, project management, permissions and agency-level configuration |
| Project Manager | Creates projects, manages tasks, assigns editors, uploads/reviews deliverables, manages client access, shares videos and handles approval workflows |
| Editor | Works on assigned tasks, uploads original videos and new versions, reviews feedback and completes revisions |
| Scriptwriter | Works on assigned scripts and participates in relevant discussions and reviews |
| Client Reviewer | Accesses authorized project videos, watches them, provides timestamped feedback, annotates and participates in review/approval |
| Guest Reviewer | Accesses specifically shared videos/folders through accountless share links, subject to link permissions |

Important permission rules:

- Editors and scriptwriters must not be able to transition tasks into or out of protected `approved`, `delivered` and `archived` system categories.
- Client reviewers should interact with reviews through dedicated review endpoints, not directly manipulate internal tasks or Kanban.
- Guest reviewers must not become workspace members or gain access to unrelated project resources.
- Internal project information must never leak into client-facing interfaces.

Preserve the existing server-enforced RBAC model.

## 2. Define the complete video upload and review lifecycle

The following should be the expected end-to-end experience.

1. Project Manager creates a project.
2. Project Manager creates a video-editing task and assigns an editor.
3. Editor works on the video.
4. Editor uploads the original video from the assigned project/task.
5. System performs multipart upload directly to R2/MinIO.
6. Upload completes and FFmpeg processing begins.
7. System generates HLS variants, thumbnails, poster frames and video metadata.
8. Once processing succeeds, the video becomes available for playback and review.
9. Project Manager selects the appropriate video and shares it with the client through the Client Portal or an accountless share link.
10. Client watches the video and provides feedback using timestamped comments and annotations.
11. The editor and project manager receive the appropriate notifications.
12. Project Manager reviews feedback and creates or updates revision tasks.
13. Editor implements the requested changes.
14. Editor uploads the next version without overwriting previous versions.
15. Project Manager reviews the new version and submits it for client review.
16. Client reviews the latest version.
17. This cycle continues until the deliverable is formally approved.
18. Project Manager handles final delivery and updates the associated task/project workflow.

This complete lifecycle should be reflected in the implementation, UI and database relationships.

## 3. Video upload and processing UX

The existing roadmap specifies 20 GB multipart uploads, quota reservations, FFmpeg HLS processing and video metadata generation. Make sure the actual upload experience is fully defined.

### Upload options

Inside a project/task, an authorized user should be able to:

- Upload an original video.
- Upload a new version of an existing video.
- Upload supporting assets and files.

### Upload interface

Display:

- File name and size.
- Upload progress.
- Upload speed.
- Remaining time.
- Current upload state.
- Cancel and retry controls.
- Processing progress/state.

### Required upload states

Define and handle:

- Preparing.
- Uploading.
- Finalizing.
- Processing.
- Ready.
- Failed.

A video must not become available for client review just because its original file has finished uploading. It should become reviewable only after the necessary processing is successfully completed.

Handle failed uploads, incomplete multipart uploads and FFmpeg failures without creating inconsistent video records.

### Video versioning

Versioning needs to be explicitly defined.

For an individual deliverable, provide a version history such as:

| Version | Uploaded by | Review state |
|---|---|---|
| V1 | Rahul | Previous version |
| V2 | Rahul | Changes requested |
| V3 | Rahul | Awaiting review |
| V4 | — | Not uploaded |

The example is illustrative; define the actual review states separately.

Requirements:

- New versions must never overwrite previous versions.
- Each version needs an independent identity.
- Comments must belong to the exact video version on which they were created.
- Annotations must remain associated with their original version and frame.
- Users must be able to switch between versions.
- Previous comments and annotations must remain accessible as historical feedback.
- Clearly indicate which version is currently submitted for review.
- The Project Manager should control which version is shared with the client.

Do not automatically carry old feedback into a new version as if it were newly submitted feedback.

Historical feedback may be displayed for reference, but its original version association must be preserved.

---

## 4. Video player and timestamped review experience

The video player is the central interface of the review workflow.

The existing roadmap already specifies:

- Frame-accurate HLS playback.
- Excalidraw annotation overlay.
- Normalized `0..1` annotation coordinates.
- Threaded timestamped comments.
- Internal/client visibility.
- Version switching.

Define how all these capabilities work together.

### A. Timestamped comments

A reviewer should be able to pause a video at any point and create a comment associated with that timestamp.

Example:

Video: Campaign Final Cut  
Version: V2  
Timestamp: 00:32

Comment:
"The transition here feels too abrupt. Please make it smoother."

Expected interaction:

1. Pause the video.
2. Select Add Comment.
3. Automatically capture the current playback timestamp.
4. Enter feedback.
5. Optionally add an annotation.
6. Submit the comment.
7. Show a marker on the video timeline.
8. Allow other authorized participants to click the marker and jump to the relevant timestamp.
9. Support threaded replies.

Also support time-range comments.

Example:

`00:32–00:39: The transition is too abrupt.`

Point comments and time-range comments should be distinguishable.

### B. Timeline markers

Display markers on the video timeline for comments.

Markers should help users identify:
- Unresolved feedback.
- Resolved feedback.
- Relevant review discussions.

Internal/client visibility must be enforced by the backend. Do not rely on different marker colors or frontend hiding as a security mechanism.

### C. Excalidraw annotations

Allow reviewers to annotate the paused video frame.

Required interactions:

- Freehand drawing.
- Arrows.
- Rectangles.
- Circles.
- Text.
- Color selection.
- Undo.
- Redo.
- Clear annotation.

Use cases:

- Point to an incorrectly positioned element.
- Circle an object that needs removal.
- Indicate where text should move.
- Show a visual correction.
- Mark an area that needs adjustment.

Important implementation requirements:

- Store the actual structured annotation data.
- Associate annotations with the exact video version.
- Preserve their timestamp/frame association.
- Use normalized coordinates so annotations remain correctly positioned across different player sizes and aspect ratios.
- Connect the annotation to its corresponding comment thread.
- Ensure internal annotations are never exposed to unauthorized clients or guests.

Do not store only a flattened screenshot of an annotation.

### D. Comment lifecycle

Explicitly define comment states:

- Open.
- Resolved.
- Reopened.

Example:

Client: "The logo is too small."

Editor: "Updated it in V3."

Authorized user marks the feedback as resolved.

If the client still disagrees, the thread can be reopened.

The original feedback must remain preserved.

Important distinction:

- Resolving a comment does not mean the task is completed.
- Completing a task does not mean the video is approved.
- Approving a video does not automatically mean it has been delivered.

These must remain separate operations.

---

## 5. Internal and client visibility

Visibility is one of the most important requirements.

The existing roadmap has:

- `visibility: 'internal' | 'client'` for timestamped comments.
- `isClientVisible` for authenticated Client Portal video previews.

Define how these interact.

### Expected visibility rules

| Content | Agency Owner / PM | Editor | Client Reviewer | Guest Reviewer |
|---|---|---|---|---|
| Internal review comments | Authorized | Authorized | No | No |
| Client-visible comments | Yes | Authorized | Yes | Only within share scope |
| Internal annotations | Authorized | Authorized | No | No |
| Client-visible annotations | Yes | Authorized | Yes | Only within share scope |
| Internal project files | According to access | According to access | No | No |
| Shared videos | Yes | Authorized | Yes | Yes, within link scope |
| Internal Kanban and task details | Yes | According to role | No | No |

### Example

Internal comment:

"The client's reference is not technically feasible with the available footage. We should suggest an alternative."

Client-visible comment:

"We recommend using a slightly different transition to maintain visual consistency."

Both comments can exist on the same video, but the client must only see the authorized client-visible discussion.

### Mandatory security behaviour

- Internal comments must not appear in Client Portal API responses.
- Internal comments must not appear in guest share-link responses.
- Internal annotations must not be exposed.
- Replies must respect the visibility of their parent thread.
- Notifications must not leak internal message content.
- Search must respect comment visibility.
- A client-visible comment must not expose an otherwise inaccessible video.
- Guest access must remain restricted to the specific shared resources.

Enforce these rules server-side.

---

## 6. Client Portal and Accountless Share Links

Preserve the two sharing mechanisms already specified in Phase 3.

### A. Authenticated Client Portal

Intended for existing agency clients.

Expected workflow:

1. Project Manager invites the client reviewer.
2. Client accepts the invitation and signs in.
3. Client opens the assigned projects.
4. Client sees videos explicitly made available to them.
5. Client watches the video.
6. Client adds timestamped comments and annotations.
7. Client participates in the review workflow.
8. Client receives authorized project and review updates.

Client Portal access must remain restricted to explicitly assigned projects and client-visible resources.

### B. Accountless Share Links

Intended for external reviewers who do not need a Codec Studio account.

Expected workflow:

1. Project Manager selects a video or folder.
2. Clicks Share.
3. Configures sharing permissions.
4. Generates a secure share link.
5. Sends the link externally.
6. Guest opens the link.
7. Guest enters a passcode when required.
8. Guest enters their name and email.
9. Signed guest review cookie maintains access within the permitted scope.

The roadmap already specifies hashed share tokens, expiry, passcodes, download toggles, guest identity and optional reply-notification opt-in.

Make the actual share settings explicit:

| Setting | Expected behaviour |
|---|---|
| Link expiry | Link becomes inaccessible after expiry |
| Passcode | Passcode required before access |
| Download permission | Allow or prohibit downloading |
| Resource scope | Single video or selected folder |
| Review permission | Define whether the guest can only view or also comment |
| Guest identity | Collect name and email |
| Notification opt-in | Guest chooses whether to receive reply notifications |

The guest's ability to comment, annotate or approve must be explicitly defined. Do not assume that access to a video automatically grants all review capabilities.

Also support:

- Immediate link revocation.
- Expiry and creation information.
- Displaying which resources are shared.
- Invalidation of existing guest sessions after revocation or expiry.
- Appropriate audit/activity records.
- No access to Kanban, internal chat or unrelated project resources.

---

## 7. Kanban workflow

Phase 2 specifies flat tasks, custom workflow statuses mapped to immutable `systemCategory`, per-column pagination and drag-and-drop with optimistic rollback on server `403`.

Preserve this architecture.

### Kanban structure

Each column represents a configured workflow status.

An illustrative board:

| To Do | In Progress | In Review | Approved |
|---|---|---|---|
| Create intro | Edit campaign | Client review | Final video |
| Design thumbnail | Add music | Check audio | |
| Export video | Correct colors | | |

The exact statuses and their system-category mappings must be defined using the existing workflow design.

### Task cards

Each card should display:

- Task title.
- Assignee.
- Due date.
- Priority, if configured.
- Associated project.
- Attachment/video indicator.
- Comment count.
- Review indicator.
- Overdue indicator.

### Drag-and-drop behaviour

Example: An editor completes an assigned editing task and moves it into In Review.

Expected workflow:

1. User drags the task card.
2. UI optimistically displays it in the destination column.
3. API validates authorization and workflow transition.
4. Server saves the updated status and position.
5. Other authorized users receive the update through the available application update mechanism.
6. Activity history records the change.

If API validation fails with `403`, immediately rollback the optimistic update and restore the original position.

Do not allow frontend-only transitions around server-enforced protected workflow categories.

### Kanban updates

When a task changes:
- Status should update.
- Task counts should update.
- Relevant users should receive the appropriate update.
- Activity history should reflect the change.
- Workload metrics should reflect the new status.

The board must display the same underlying task information as List view.

---

## 8. List view

List view and Kanban must operate on the same task records.

They are two representations of the same workflow, not separate task management systems.

### Suggested columns

| Task | Status | Assignee | Due Date | Project | Updated |
|---|---|---|---|---|---|
| Intro editing | In Progress | Rahul | 12 Dec | Nike | Today |
| Thumbnail design | To Do | Priya | 13 Dec | Nike | Yesterday |
| Final export | In Review | Rahul | 14 Dec | Nike | Today |

### Expected interactions

- Sort by task name, due date, status and assignee.
- Filter by project, status, assignee and due date.
- Search tasks.
- Open task details.
- Update fields permitted by the user's role.
- Navigate large task collections using the existing keyset pagination approach.

Define exactly which fields support inline editing and which roles can edit them.

### Synchronization between Kanban and List

If an editor changes a task's status in Kanban:
- List must reflect the updated status.
- Task details must reflect the updated status.
- Workload metrics must reflect the change.

If an authorized project manager changes the task's assignee or due date in List:
- Kanban cards must reflect the updated information.
- Workload information must be refreshed accordingly.

Both views must use the same server-side workflow and permission rules.

---

## 9. Clearly separate task, processing, review and delivery statuses

This is an important architectural clarification.

The existing roadmap defines task workflow statuses, but the complete video-review lifecycle also needs its own state definitions.

Do not put everything into one status field.

Define separate concepts:

| Status type | What it represents |
|---|---|
| Task status | Work assigned to a person and its progress |
| Upload/processing status | Upload and FFmpeg processing progress |
| Review status | Current review state of a specific video version |
| Comment status | Whether a particular feedback thread is open, resolved or reopened |
| Delivery status | Whether the deliverable has been formally delivered |

A video can be technically Ready while its review status is Awaiting Review.

A comment can be Resolved while the video still needs another revision.

A video version can be Approved while the associated delivery task is not yet Delivered.

These states must not conflict.

### Suggested conceptual review lifecycle

`Draft → Processing → Ready for Review → Changes Requested → Ready for Review → Approved → Delivered`

This is a proposed lifecycle to formalize, not an assumption that these states or transitions are already implemented.

Define:
- Who can submit a version for review.
- Who can request changes.
- Who can resolve or reopen feedback.
- Who can formally approve a version.
- Who can mark a deliverable as delivered.
- Which transitions affect task status.
- Which transitions generate notifications.

### Formal approval

Approval must be a dedicated action and record, not merely a chat message or a resolved comment.

Record:

- Reviewer identity.
- Project ID.
- Deliverable/video ID.
- Exact version ID.
- Approval timestamp.
- Approval status.
- Optional review note.

The same version must be identifiable when looking at historical approval records.

---

## 10. Project updates and Activity Feed

Phase 2 already exposes live project and deliverable status to authorized Client Portal users.

Phase 5 introduces the Activity Feed and real-time infrastructure.

Define how these interact.

### Important project events

Record relevant activities such as:

- Video uploaded.
- Video processing completed or failed.
- New version created.
- Version submitted for review.
- Client feedback added.
- Internal feedback added.
- Thread reply added.
- Comment resolved or reopened.
- Task assigned.
- Task status changed.
- Approval requested.
- Approval received.
- Deliverable marked delivered.
- Share link created or revoked.

Do not turn every ordinary chat message or reaction into an important project activity event.

### Visibility

| Event | Agency team | Client |
|---|---|---|
| New original upload | Yes | Only when appropriate |
| Processing completed | Yes | Only when appropriate |
| New version submitted for client review | Yes | Yes |
| Internal comment | Yes | No |
| Client-visible comment | Authorized | Authorized |
| Task assignment changed | Yes | No |
| Internal task details changed | Yes | No |
| Relevant client-facing project status changed | Yes | Yes |
| Approval received | Yes | Yes |
| Deliverable marked delivered | Yes | Yes |

Maintain separate access policies for internal and client-facing activity, even if both use the same underlying event system.

### Phase sequencing clarification

Phase 2 includes live project/deliverable status updates, while Socket.IO real-time infrastructure is introduced in Phase 5.

Clarify whether Phase 2 live updates mean fresh, database-backed status when pages are loaded/refreshed or actual push-based real-time updates.

The database-backed workflow should function in Phase 2. Phase 5 should add the real-time event propagation.

Do not make earlier phases depend on infrastructure scheduled for later phases.

---

## 11. Phase 4 Workload integration

Your existing Phase 4 specifies:

- Active task count.
- Overdue tasks.
- Due-soon tasks.
- Tasks in review.
- Delivered this week.
- 48-business-hour inactivity detection.

Clarify exactly which events drive these metrics.

For example, how does a task enter `inReview`?

Suggested interaction:

1. Editor completes the assigned work.
2. Required video processing succeeds.
3. Project Manager submits the version for review.
4. The associated task moves into the relevant review workflow status.
5. Workload API counts the task as in review.

When changes are requested, the task should return to the appropriate working status.

### Inactivity detection

Define what inactivity measures:

- No task update.
- No editor upload.
- No client response.
- No project manager activity.
- No review activity.

These are different conditions.

Avoid one ambiguous inactivity metric. Specify the triggering events and which actor's inactivity is being measured.

Make sure dashboard indicators, workload APIs and Kanban/List views use consistent underlying data.

---

## 12. Phase 5 Chat and Notification integration

Use the already planned Socket.IO, Redis Pub/Sub and DB-first notification architecture to connect video-review activity with communication.

Do not build a separate notification or messaging system for video reviews.

Example: A client adds a timestamped comment.

Expected workflow:

1. Review API validates the participant's permissions.
2. Comment and visibility are persisted.
3. Appropriate real-time events are published.
4. Authorized project manager and editor receive the update.
5. Notification records are created.
6. BullMQ handles appropriate delayed email notifications.
7. Reading the content during the configured suppression window cancels unnecessary email delivery.
8. Activity Feed records the relevant event according to visibility rules.

Preserve the existing notification timing decisions from Phase 5, including immediate notifications for approvals/changes and the read-suppressed grace period for mentions, DMs and video comments.

### Search clarification

Phase 5 currently defines Postgres full-text search across projects, tasks, messages, scripts and assets.

Include video-review comments in unified search as well.

Users should be able to find previous feedback using terms and relevant project/video/version context.

Search must enforce the same tenant, project and visibility permissions as the underlying resources.

---

## 13. Specific gaps to resolve in the existing specification

Before implementation, clarify the following points.

| Area | Required clarification |
|---|---|
| Video versioning | How is a version linked to its parent deliverable? |
| Video upload | What are the complete upload and processing states? |
| Comment anchoring | Does every comment reference an exact version and timestamp or time range? |
| Annotation anchoring | How are drawings persisted against the exact frame and version? |
| Comment lifecycle | Who can resolve and reopen feedback? |
| Review lifecycle | What are the allowed version-level review states and transitions? |
| Formal approval | What is the approval record and which actor can execute it? |
| Task integration | How does feedback become a revision task? |
| Client visibility | How do video visibility, comment visibility and annotation visibility interact? |
| Guest sharing | Can guests comment, annotate or only view? |
| Share-link security | How do expiry, revocation and existing guest sessions interact? |
| Folder sharing | How is access scoped to the selected folder and its contents? |
| Kanban | What are the actual configured statuses and immutable system-category mappings? |
| List | Which columns support sorting, filtering and inline editing? |
| Task updates | Which roles can change which fields? |
| Workload | Which events determine in-review and inactivity metrics? |
| Activity Feed | Which events are internal and which can be exposed to clients? |
| Realtime | Which updates are database-backed in Phase 2 and which become pushed events in Phase 5? |

## 14. Expected outcome

The existing roadmap should result in one connected workflow:

**Project → Task → Video Upload → Processing → Video Version → Share → Client Review → Timestamped Feedback → Annotation → Revision Task → New Version → Review → Approval → Delivery.**

Kanban and List should reflect the same underlying task workflow.

Workload and dashboards should reflect actual task and review progress.

Chat and notifications should communicate relevant changes.

Activity Feed should preserve the history of important project events.

Client Portal and accountless share links should provide controlled external access without exposing internal agency workflows.

### Final architectural principle

Treat the video/deliverable as the central object connecting:

- Original video files.
- Video versions.
- HLS playback assets.
- Timestamped comments.
- Time-range feedback.
- Excalidraw annotations.
- Review threads.
- Client and internal visibility.
- Share permissions.
- Approval records.
- Associated project tasks.

Treat tasks, video-review states, comment states and delivery states as separate but connected concepts.

**The objective is not to add more features to the roadmap. It is to fully define the interactions, permissions, state transitions and data relationships of the features already planned, so that the entire system works coherently for Agency Owners, Project Managers, Editors, Scriptwriters, Client Reviewers and Guest Reviewers.**
