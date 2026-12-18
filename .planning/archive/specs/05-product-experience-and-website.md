# Codec Studio — Complete Product Experience, Feature, Workflow & Public Website Specification

## 1. Objective and Instructions

Codec Studio is a multi-tenant SaaS platform designed specifically for video-editing agencies.

The product brings together:

- Agency and client management.
- Project management.
- Team assignment and workload management.
- Task management.
- Video uploads and media processing.
- Video review, timestamped comments and annotations.
- Client approvals and deliverable management.
- Project asset management.
- Real-time chat and collaboration.
- Notifications and activity tracking.
- Agency dashboards and analytics.
- Editor compensation and payout requests.
- Agency subscription billing.
- Storage management and purchases.
- Collaborative scripting.
- Public marketing website and workspace onboarding.

The goal is to create one connected operating platform for video-editing agencies rather than a collection of disconnected SaaS modules.

### Most important implementation instruction

The application already has an established codebase, architecture, roadmap and several implemented features.

This is a product-quality specification, not an instruction to rebuild the application from scratch.

Before changing anything:

1. Inspect the actual existing implementation.
2. Inspect the current database schema and relationships.
3. Inspect the real UI and user journeys.
4. Inspect API/domain services and server-side permissions.
5. Identify which features already work correctly.
6. Identify features that exist but are basic, incomplete, confusing or unreliable.
7. Identify broken workflows.
8. Identify genuinely missing functionality.

Classify findings as:

- Properly implemented.
- Implemented but basic.
- Partially implemented.
- Broken or inconsistent.
- Missing.
- Unnecessary duplication.

Use the specifications below as the expected product behaviour.

Improve existing features rather than creating duplicate systems. Preserve working functionality and the existing locked architecture.

Do not implement optional product expansions blindly. Evaluate their business value and fit with the release roadmap.

---

# PART I — PRODUCT STRUCTURE AND USER EXPERIENCE

## 2. Product Vision and Positioning

Codec Studio should be positioned as:

**The operating system for video-editing agencies.**

The platform should allow an agency to manage its complete production lifecycle, from receiving a client's initial requirements to delivering approved videos.

Its core value proposition is connecting:

`Client → Brief → Project → Team → Tasks → Assets → Editing → Review → Approval → Delivery`

The agency should not need separate tools to manage ordinary project coordination, video feedback, client communication, team responsibilities and operational visibility.

### Primary user groups

1. Agency Owner.
2. Project Manager.
3. Editor.
4. Scriptwriter.
5. Client Reviewer.
6. Guest Reviewer.
7. Codec Studio Platform Administrator.

Each role must see an interface appropriate to its responsibilities.

### Core product principles

- Projects are the center of agency work.
- Tasks represent individual responsibilities.
- Assets represent resources used to complete work.
- Videos and their versions are the center of the review lifecycle.
- Conversations connect people and work.
- Approvals are explicit business operations.
- Billing belongs to the agency, not individual editors.
- Storage belongs to the workspace, not individual users.
- Client access is always explicitly controlled.
- Every important business operation must preserve its history.

---

## 3. Public Website, Root Domain and Application Routing

This is an important routing requirement.

The main Codec Studio marketing website must live at the original root route:

`https://ROOT_DOMAIN/`

Do not create the main marketing homepage under `/landing`, `/home`, `/marketing` or another subroute.

Do not put the marketing homepage inside the authenticated workspace layout.

The root domain and workspace subdomains serve different purposes.

### A. Original root domain

`ROOT_DOMAIN/`

This is the public Codec Studio marketing website.

It should work for:
- Visitors who have never used Codec Studio.
- Agency owners evaluating the product.
- Existing customers looking for sign-in.
- People interested in starting a new agency workspace.

It must not redirect visitors to a random workspace.

### B. Workspace subdomains

`[slug].ROOT_DOMAIN`

These serve the authenticated agency application.

Examples of workspace functionality:
- Dashboard.
- Projects.
- Clients.
- Tasks.
- Kanban.
- List.
- Assets.
- Video reviews.
- Conversations.
- Team management.
- Workload.
- Billing and usage.
- Workspace settings.

The workspace subdomain must continue using the existing tenant resolution and authentication system.

### C. Client Portal

Preserve the existing scoped `/portal` experience for authenticated `client_reviewer` accounts on their authorized workspace.

### D. Accountless review links

Accountless guests should use the existing secure share-link experience.

They must not gain normal workspace access simply because they can open a shared video.

### Routing requirements

- The marketing homepage is the original `/` root route.
- Workspace routes use `[slug].ROOT_DOMAIN`.
- Client Portal remains appropriately scoped.
- Public share links retain their independent access mechanism.
- Authentication must work across permitted subdomains using the existing Better Auth configuration.
- Root-domain visitors must not accidentally enter tenant resolution.
- Marketing pages must never inherit workspace-only data or permissions.
- Existing health checks and internal routes must remain functional.

Do not break the existing Caddy and tenant-resolution design.

---

# PART II — MAIN PUBLIC LANDING PAGE

## 4. Landing Page Purpose

The root homepage is the first impression of Codec Studio.

Its job is to communicate clearly:

1. What Codec Studio is.
2. Who it is built for.
3. Which problems it solves.
4. How the actual product works.
5. Why an agency should use it.
6. How to get started.

The page should convert agency owners into prospective customers.

It is not an internal product dashboard or a generic SaaS template.

### Target audience

- Small and growing video-editing agencies.
- Freelance editing teams operating as agencies.
- Agencies managing multiple clients.
- Agencies coordinating multiple editors.
- Creative/video production studios.
- Agencies managing high volumes of client revisions and deliverables.

## 5. Recommended Landing Page Content and Structure

The homepage should contain the following sections in this order.

### A. Navigation / Header

Include:

- Codec Studio logo.
- Product.
- Features.
- Workflow.
- For Agencies.
- Pricing.
- Sign In.
- Get Started.

Use appropriate section anchors for content available on the homepage.

The header should be responsive, with a mobile navigation experience.

The navigation should remain visually clean and should not consume unnecessary vertical space.

### B. Hero Section

The hero must immediately establish the product's purpose.

Suggested headline:

**Run your video-editing agency from brief to final delivery.**

Suggested description:

"Manage client projects, assign production work, review videos frame by frame, collect approvals and coordinate your entire agency from one connected workspace."

Primary CTA:

**Get Started**

Secondary CTA:

**Explore the Workflow**

The CTA must connect to actual working onboarding or application routes.

Do not display a nonfunctional Book a Demo button unless a genuine demo/contact workflow exists.

#### Hero visual

Use an actual Codec Studio UI preview or an accurately constructed product visualization.

The visual should communicate:
- Agency workspace.
- Active projects.
- Production progress.
- Tasks.
- Video review.
- Client approval.

Avoid generic stock photography that does not explain the software.

The hero should be visually impactful but not cluttered.

### C. The Problem Section

Explain the actual problems video-editing agencies face:

- Client feedback scattered across messages.
- Editors working without clear assignments.
- Revisions becoming difficult to track.
- Multiple video versions causing confusion.
- Client approvals getting delayed.
- Files scattered across different services.
- Project deadlines being missed.
- Agency owners lacking workload visibility.
- No clear understanding of project profitability.

Explain that Codec Studio connects these workflows.

### D. Complete Production Workflow Section

Visually demonstrate the workflow:

`Client Brief → Project Planning → Team Assignment → Editing → Review → Revisions → Approval → Delivery`

Use screenshots, product UI previews or a clear interactive workflow presentation.

Each step should communicate how the product helps an agency.

### E. Main Product Capabilities

Create substantial product showcases for:

**1. Project Management**

- Manage clients and projects.
- Assign project managers.
- Organize tasks.
- Track progress.
- Manage deadlines.

**2. Team and Workload**

- Assign editors.
- Monitor task allocation.
- Track overdue tasks.
- Understand team workload.
- Manage editor responsibilities.

**3. Video Review**

- Frame-accurate playback.
- Timestamped feedback.
- Video annotations.
- Version history.
- Review threads.
- Client approvals.

**4. Asset Management**

- Centralized project assets.
- Organized folders.
- Searchable files.
- Video versions.
- Client and agency resources.
- Controlled sharing.

**5. Client Collaboration**

- Client Portal.
- Client Chat.
- Review links.
- Feedback.
- Project updates.
- Deliverable approvals.

**6. Agency Operations**

- Dashboards.
- Workload.
- Editor compensation.
- Billing.
- Storage usage.
- Agency visibility.

### F. Video Review Showcase

This deserves a dedicated and visually prominent section because it is a major differentiator.

Show:
- Video player.
- Timeline markers.
- Timestamped comments.
- Annotation tools.
- Version switcher.
- Client feedback.
- Approval status.

Communicate that users can provide feedback directly on the video instead of exchanging vague messages.

### G. Team Collaboration Showcase

Demonstrate how:
- Project Managers assign work.
- Editors receive tasks.
- Team members communicate.
- Clients review.
- Notifications keep everyone informed.

Show the relationship between project chat and production work.

### H. Client Portal Showcase

Explain how clients can:
- Access their projects.
- Review shared videos.
- Leave feedback.
- Approve deliverables.
- See relevant progress.

Emphasize that clients do not see private agency operations.

### I. Agency Dashboard Showcase

Display product capabilities such as:
- Active projects.
- Workload.
- Pending reviews.
- Overdue tasks.
- Recently completed deliverables.
- Editor activity.

Use genuine product metrics only. Do not invent customer statistics or performance claims.

### J. Pricing / Plans

Provide a pricing section only with actual configurable plan information.

Pricing must account for relevant plan dimensions:
- Workspaces.
- Users/seats.
- Storage entitlement.
- Bandwidth entitlement.
- Product features.
- Additional storage.
- Billing frequency.

Do not hardcode invented prices or claim unlimited storage if the product enforces quotas.

Where commercial pricing has not been finalized, use a genuine contact/request-access CTA rather than displaying fabricated prices.

### K. FAQ

Address practical questions:

- Who is Codec Studio designed for?
- Can an agency manage multiple clients?
- Can clients review videos without an account?
- Can users comment at specific video timestamps?
- Are video versions preserved?
- Can an agency separate internal and client communication?
- How does storage work?
- What happens when storage limits are reached?
- Can agencies purchase additional storage?
- How does subscription billing work?
- Can editors see agency billing information?

Answers must reflect actual implemented behaviour.

### L. Final CTA

Reinforce the product value.

Suggested copy:

"Everything your video agency needs to deliver better work, together."

CTA:
**Create Your Agency Workspace**

### M. Footer

Include:
- Product.
- Features.
- Pricing.
- Contact.
- Documentation, if available.
- Terms.
- Privacy.
- Cookie preferences, if applicable.
- Sign In.

### Landing Page Design Requirements

Use the existing Codec Studio brand and design tokens, including the dark-obsidian product identity.

However, the public marketing experience should have its own carefully composed visual hierarchy.

Requirements:
- Premium SaaS visual quality.
- Strong typography.
- Excellent spacing.
- High-quality product screenshots.
- Responsive composition.
- Smooth, restrained motion.
- Strong visual storytelling.
- Clear conversion-focused CTAs.
- Proper mobile layout.
- Accessible contrast and keyboard navigation.

Avoid:
- Excessive cards.
- Extremely long text blocks.
- Generic gradient-heavy AI SaaS designs.
- Random stock imagery.
- Repetitive feature grids.
- Decorative progress bars without meaning.
- Fake statistics.
- Fake testimonials.
- Unimplemented integration logos.
- Unnecessary 3D elements.
- Overly complicated animations.

The homepage should look like a real, established software product, not a template-generated startup website.

### Landing Page Technical Requirements

- Correct root-host route resolution.
- Separate public and authenticated layouts.
- SEO title and description.
- Canonical URL.
- Open Graph metadata.
- Sitemap and robots configuration.
- Responsive imagery.
- Optimized page loading.
- Functional CTA destinations.
- Analytics consent and privacy requirements where applicable.
- No tenant data leakage into public content.

The root page must be accessible without signing in.

---

# PART III — WORKSPACE, USERS AND ACCESS

## 6. Workspace and User Roles

Preserve the existing multi-tenant architecture and workspace membership model.

Roles:

- Agency Owner.
- Project Manager.
- Editor.
- Scriptwriter.
- Client Reviewer.
- Platform Admin.

The platform administrator is an administrative role, not an ordinary agency project participant.

### Agency Owner

Responsible for:
- Workspace.
- Agency team.
- Projects.
- Billing.
- Storage purchases.
- Subscription.
- Editor compensation administration.
- Workspace-level oversight.

### Project Manager

Responsible for:
- Client coordination.
- Project ownership.
- Task distribution.
- Team assignment.
- Deadlines.
- Project progress.
- Review coordination.
- Deliverables.

### Editor

Responsible for:
- Assigned editing tasks.
- Video uploads.
- Version submissions.
- Revision implementation.
- Reviewing relevant feedback.
- Updating assigned work.

### Scriptwriter

Responsible for:
- Script preparation.
- Assigned scripting tasks.
- Collaborative scripts.
- Relevant comments and approvals.

### Client Reviewer

Responsible for:
- Viewing assigned client-facing resources.
- Reviewing videos and scripts.
- Providing feedback.
- Participating in authorized approval processes.

### Guest Reviewer

Responsible for:
- Reviewing specifically shared resources.
- Providing feedback only when the share permission allows it.

Never allow project access, asset access, conversation access or tenant membership to be inferred incorrectly from unrelated permissions.

---

# PART IV — CLIENT AND PROJECT MANAGEMENT

## 7. Client Management

A client should be a reusable organization/entity inside an agency workspace.

One client may have several projects.

Client information should include:

- Name.
- Organization.
- Contact persons.
- Primary contact.
- Email.
- Phone, if provided.
- Business information.
- Brand assets.
- Client-specific notes.
- Assigned projects.
- Authorized client reviewers.
- Client history.

A client should not need to be recreated for every project.

## 8. Project Creation

An authorized Agency Owner or Project Manager should create projects.

Project creation should support:

### Basic information

- Project name.
- Client.
- Description.
- Project category.
- Priority.
- Project Manager.
- Project team.
- Start date.
- Due date.
- Status.

### Project brief

- Requirements.
- Objectives.
- Creative direction.
- Target audience.
- Video quantity.
- Aspect ratios.
- Deliverable formats.
- Reference videos.
- Reference images.
- Brand guidelines.
- Special instructions.

### Project ownership

Each project must have one primary Project Manager.

Multiple other members can be assigned to the project.

Distinguish:

- Project Manager: responsible for project delivery.
- Project Members: authorized participants.
- Task Assignee: responsible for an individual task.

### Project states

Use a project-level lifecycle independent of task statuses.

Suggested states:

- Planning.
- Active.
- On Hold.
- Completed.
- Archived.

## 9. Project Assignment

Example:

Nike Campaign:

| Member | Responsibility |
|---|---|
| Priya | Project Manager |
| Rahul | Video Editor |
| Aman | Motion Graphics |
| Neha | Scriptwriter |
| Nike Reviewer | Client Reviewer |

Project Manager creates tasks and assigns one primary accountable user to each task.

Example:

- Script preparation → Neha.
- Main video edit → Rahul.
- Motion graphics → Aman.
- Final quality check → Priya.

Task assignment must validate project membership, user authorization and role restrictions.

Reassignment should:
- Update the task.
- Record the change.
- Notify affected users.
- Update workload.
- Preserve the task history.

## 10. Project Workspace

A project should provide unified access to:

1. Overview.
2. List.
3. Kanban.
4. Assets.
5. Deliverables.
6. Reviews.
7. Conversations.
8. Activity.
9. Team and Access.

### Project Overview

Display:
- Client.
- Project Manager.
- Team.
- Start/due dates.
- Status.
- Priority.
- Completion progress.
- Active tasks.
- Overdue tasks.
- Tasks in review.
- Pending deliverables.
- Upcoming milestones.
- Recent activity.

Progress should be derived from actual task data, not merely the number of uploaded videos.

---

# PART V — TASKS, KANBAN AND LIST

## 11. Task Management

Preserve the existing flat task architecture.

A task should contain:

- Title.
- Description.
- Project ID.
- Assignee.
- Status.
- Due date.
- Position.
- Relevant custom fields.
- Priority, if configured.
- References to assets.
- Relevant discussion.
- Activity history.

Each task should have one primary assignee.

Collaborators and followers may be supported without introducing multiple accountable primary owners.

## 12. Kanban

Display tasks in configurable workflow-status columns.

Each card should show:

- Task name.
- Assignee.
- Due date.
- Priority.
- Relevant video/asset indicator.
- Comments or discussion indicator.
- Review indicator.
- Overdue status.

Support:
- Drag and drop.
- Per-column pagination.
- Filters.
- Search.
- Status counts.
- Optimistic UI.
- Server validation.
- Rollback on permission failure.

The server must enforce allowed task transitions.

Editors and scriptwriters cannot transition tasks into or out of protected `approved`, `delivered` and `archived` system categories.

## 13. List View

The same underlying tasks must appear in List view.

Recommended fields:

- Task.
- Status.
- Assignee.
- Due date.
- Project.
- Last updated.

Support:
- Sorting.
- Filters.
- Search.
- Keyset pagination.
- Task details.
- Permitted inline updates.

List and Kanban must always remain synchronized.

Do not create separate task records for different views.

---

# PART VI — PROJECT ASSET MANAGEMENT

## 14. Asset Library

Provide centralized asset management at three logical levels:

### Workspace assets

- Agency templates.
- Reusable graphics.
- Reusable licensed resources.
- Agency production assets.

### Client assets

- Logos.
- Brand guidelines.
- Approved fonts.
- Product photography.
- Reusable client references.

### Project assets

- Raw footage.
- Images.
- Audio.
- Working files.
- Graphics.
- Scripts.
- Review videos.
- Final deliverables.

## 15. Asset Organization

Suggested structure:

```text
Project
│
├── Brief & References
├── Client Supplied
├── Brand & Licensing
├── Raw Footage
├── Working Files
│   ├── Premiere
│   ├── After Effects
│   └── Graphics
├── Audio & Voiceovers
├── Review & Exports
├── Approved Deliverables
└── Archive
```

Support:
- File uploads.
- Multiple file uploads.
- Folders.
- Rename.
- Move.
- Delete and restore.
- Search.
- Filters.
- Tags.
- Previews.
- Version history where applicable.
- Download permissions.
- Asset metadata.

### Asset metadata

Track:
- Workspace.
- Client.
- Project.
- Folder.
- Name.
- Description.
- MIME type.
- File size.
- Uploaded by.
- Source.
- Rights owner.
- Usage rights.
- License expiry.
- Tags.
- Storage reference.
- Related version.
- Linked tasks.

### Asset-to-task relationships

Assets should belong to their logical project/client/workspace libraries.

Tasks should reference those assets instead of creating duplicate copies.

An editor assigned to a task should be able to open the relevant assets directly from the task.

Track asset use across projects and tasks where appropriate.

### Permissions

Differentiate:
- Uploader.
- Legal/usage rights owner.
- Project association.
- Task association.
- Access permission.

An editor uploading a client's logo does not become its owner.

Client-facing assets must be explicitly exposed and never inherited automatically just because the client has project access.

---

# PART VII — VIDEO UPLOAD, REVIEW AND DELIVERY

## 16. Complete Video Review Lifecycle

The expected production workflow is:

```text
Project Created
      |
      v
Task Assigned
      |
      v
Editor Uploads Original
      |
      v
Multipart Upload to R2/MinIO
      |
      v
FFmpeg Processing
      |
      v
Video Ready for Review
      |
      v
Project Manager Shares Video
      |
      v
Client Reviews Video
      |
      v
Timestamped Comments
      |
      v
Annotations and Feedback
      |
      v
Revision Task
      |
      v
Editor Uploads New Version
      |
      v
Client Reviews Again
      |
      v
Formal Version Approval
      |
      v
Quality Check
      |
      v
Final Delivery
```

## 17. Video Upload

Preserve:
- Direct multipart uploads.
- 20 GB file support.
- R2/MinIO.
- Atomic upload reservations.
- FFmpeg/ffprobe worker.
- BullMQ.
- HLS generation.
- Signed playlist URLs.
- No VPS media proxying.

Upload states:

- Preparing.
- Uploading.
- Finalizing.
- Processing.
- Ready.
- Failed.

Show:
- Filename.
- Size.
- Progress.
- Upload speed.
- Retry/cancel.
- Processing status.

Do not expose a video for client review before successful processing.

## 18. FFmpeg and HLS Processing

Generate:
- 1080p.
- 720p.
- 480p.
- Poster frames.
- VTT thumbnail sprites.
- Duration metadata.
- FPS.
- Width.
- Height.

Support frame-accurate playback and thumbnail seeking.

Use the existing signed playlist rewriting strategy and direct presigned media segment URLs.

## 19. Version Management

Each deliverable should have an independent version history.

Example:
- V1.
- V2.
- V3.
- V4.

Requirements:
- Never overwrite old versions.
- Every version has its own identity.
- Comments and annotations are tied to exact versions.
- Switching versions is supported.
- Previous feedback remains historical.
- Clearly identify the active/submitted/approved version.

## 20. Timestamped Feedback

Reviewers should be able to:

1. Pause the video.
2. Select Add Comment.
3. Automatically capture the current timestamp.
4. Enter feedback.
5. Attach an annotation.
6. Submit.
7. See the timeline marker.
8. Jump to the referenced timestamp.

Support both point comments and time ranges.

Example:

`00:32–00:39: The transition needs to be smoother.`

Allow threaded replies.

## 21. Excalidraw Annotations

Provide:
- Freehand.
- Arrows.
- Rectangles.
- Circles.
- Text.
- Color selection.
- Undo.
- Redo.
- Clear.

Annotations must be associated with the exact version and frame/timestamp.

Use normalized `0..1` coordinates.

Store structured annotation data, not only flattened screenshots.

## 22. Review Comment Lifecycle

Support:

- Open.
- Resolved.
- Reopened.

Resolving a comment must not automatically complete the task or approve the video.

These are separate workflows.

## 23. Review and Delivery Statuses

Keep the following concepts separate:

- Task status.
- Upload/processing status.
- Version review status.
- Comment status.
- Delivery status.

Possible review lifecycle:

`Draft → Processing → Ready for Review → Changes Requested → Ready for Review → Approved → Delivered`

The permitted transitions must be server-enforced.

### Formal approval

Record:
- Reviewer.
- Project.
- Video/deliverable.
- Exact version.
- Timestamp.
- Approval state.
- Optional note.

Approval must not be inferred from an ordinary message saying "Looks good".

---

# PART VIII — CLIENT PORTAL AND SHARE LINKS

## 24. Authenticated Client Portal

Clients should be able to:

- View assigned projects.
- Access client-visible resources.
- Review submitted video versions.
- Add comments.
- Add annotations.
- Reply to relevant threads.
- Approve through formal approval actions.
- View sanitized project progress.
- Download permitted deliverables.

Clients must not access internal tasks, editor rates, internal discussions, private annotations or unrelated projects.

Preserve the existing invitation-only `client_reviewer` onboarding model.

## 25. Accountless Share Links

Support:
- Single-video sharing.
- Folder sharing.
- Hashed share tokens.
- Optional passcode.
- Expiry.
- Download toggle.
- Guest name/email entry.
- Signed guest review cookie.
- Optional reply-notification opt-in.
- RFC 8058 unsubscribe.
- Immediate revocation.

Explicitly define whether each link is view-only or allows comments/annotations.

A share link must not grant workspace membership or access to other project resources.

---

# PART IX — CHAT AND COLLABORATION

## 26. Chat Architecture

Use project-aware communication rather than building another generic messaging product.

Every project should have two separate spaces:

### Team Chat

Internal agency communication among authorized project members.

### Client Chat

Shared communication between authorized client participants and the assigned agency team.

Do not mix internal and client-visible conversation spaces.

Also support:
- One-to-one DMs.
- Group DMs.
- Project-scoped channels.
- Threads.

Preserve the DM policy enforcing project visibility and editor/scriptwriter cold-DM restrictions.

## 27. Messaging Features

- Real-time messages.
- Rich-text composer.
- Formatting.
- Mentions.
- Emoji reactions.
- Threaded replies.
- File attachments.
- Image/video previews.
- Link previews.
- Message editing.
- Deletion.
- Typing indicators.
- Presence.
- Drafts.
- Pins.
- Saved messages.
- Copy message link.
- Forwarding.
- Mark as unread.

### Message actions

- Reply in thread.
- React.
- Edit.
- Delete.
- Copy.
- Save.
- Pin.
- Forward.
- Create task from message.

## 28. Media-Aware Chat

Allow conversations to reference:
- Videos.
- Versions.
- Timestamps.
- Time ranges.
- Review comments.
- Assets.
- Tasks.
- Approvals.
- Milestones.

Users should be able to open a reference at the exact relevant resource.

## 29. Chat-to-Task Workflow

Example:

"Reduce background music from 00:25 to 00:45."

Allow Create Task from Message.

Populate:
- Task description.
- Project.
- Original sender.
- Message link.
- Relevant timestamp.
- Video/version reference.

Preserve the original message and maintain bidirectional links.

## 30. Chat Search and Organization

Support:
- Global search.
- Project-specific search.
- Sender filters.
- Date filters.
- Attachment filters.
- Mention filters.
- Saved messages.
- Pinned messages.

Use the existing Postgres FTS and `pg_trgm` infrastructure.

Respect project and tenant permissions.

---

# PART X — NOTIFICATIONS AND ACTIVITY FEED

## 31. Notification Architecture

Preserve:
- Socket.IO.
- Redis Pub/Sub.
- Database-first notifications.
- BullMQ.
- Hybrid in-app and email notifications.
- Read suppression.
- Quiet hours.
- Daily digest.
- RFC 8058 unsubscribe.

Notifications should survive disconnections and remain available in the database.

## 32. Notification Categories

### Projects
- Added to project.
- Ownership changed.
- Deadline changed.
- Project updates.

### Tasks
- Assignment.
- Reassignment.
- Due date.
- Overdue.
- Status changes.
- Mentions.

### Video reviews
- New upload.
- Processing completed/failed.
- New version.
- New review comment.
- Reply.
- Changes requested.
- Feedback resolved/reopened.
- Approval.
- Delivery.

### Chat
- DMs.
- Mentions.
- Thread replies.
- Announcements.

### Billing
- Invoice.
- Payment success/failure.
- Renewal.
- Grace period.
- Read-only transition.
- Payment recovery.

### Storage
- 80%.
- 100%.
- 110%.
- Capacity purchase.
- Overage.
- Upload restrictions.

## 33. Delivery Policies

Preserve the following notification timing:

- Important approvals and changes: immediate.
- Mentions: in-app immediately; email after 5–10 minutes if unread.
- DMs: in-app immediately; email after 5–10 minutes if unread.
- Video comments: in-app immediately; email after 5–10 minutes if unread.
- Deadlines: daily digest.
- Quiet hours and user preferences.

Reading the relevant message during the grace period should suppress the unnecessary email, not delete the in-app notification.

## 34. Notification Center

Provide:
- All.
- Unread.
- Mentions.
- Projects.
- Tasks.
- Reviews.
- Billing.
- Storage.

Actions:
- Mark read.
- Mark all read.
- Open resource.
- Clear from current view.

Differentiate the Notification Center from Activity Feed:

Notifications = what needs my attention?

Activity Feed = what happened?

Internal activities must never leak into client-facing activity.

---

# PART XI — ADDITIONAL AGENCY OPERATING CAPABILITIES

These are additional capabilities to investigate in the existing implementation. They should not automatically become new mandatory release commitments.

Use products such as Asana, ClickUp, Teamwork, Frame.io, Dropbox Replay, Wipster and Adobe asset management as references for product behaviour, not as templates to copy blindly.

## 35. Client Request Intake

Clients should eventually be able to submit structured production requests.

Include:
- Video type.
- Requirements.
- Reference media.
- Deliverables.
- Target platform.
- Format.
- Deadline preferences.
- Clarification conversation.

Agency reviews, accepts/rejects and converts accepted requests into projects or tasks.

Clients must not directly create unrestricted internal agency projects.

## 36. Creative Brief Management

Support reusable client briefs containing:
- Creative objectives.
- Audience.
- Brand requirements.
- Creative direction.
- Assets.
- References.
- Delivery formats.
- Constraints.

Allow project teams to reference the original brief throughout production.

## 37. Scope and Change Requests

Define agreed project scope:

- Deliverables.
- Number of videos.
- Formats.
- Revision rounds.
- Deadline.
- Included services.

When a client requests work beyond the agreed scope:

1. Record the change request.
2. Describe the requested change.
3. Estimate additional cost/effort.
4. Evaluate schedule impact.
5. Obtain appropriate approval.
6. Update scope only after authorization.

Do not silently treat unlimited revisions as included work.

## 38. Project Milestones and Dependencies

Evaluate:
- Milestones.
- Project timelines.
- Task dependencies.
- Blocked tasks.
- Calendar view.
- Gantt/timeline view.
- Delivery forecasting.

Example:

Brief → Script → Footage → Editing → QA → Review → Revisions → Delivery.

Milestones and dependencies should complement the existing flat task system.

## 39. Time Tracking and Profitability

Evaluate:
- Estimated task effort.
- Actual time logs.
- Optional task timer.
- Editor cost rates.
- Billable/non-billable classification.
- Project revenue.
- Expenses.
- Budget consumption.
- Project profit.
- Profit margin.

Keep this separate from Codec Studio's subscription billing and existing Editor Payout Ledger.

## 40. Retainer Management

For agencies handling recurring monthly work, evaluate:

- Monthly video quotas.
- Included hours/credits.
- Deliverables consumed.
- Remaining allowance.
- Recurring project workflows.
- Additional work requests.
- Renewal dates.
- Overservicing alerts.
- Configurable rollover policies.

Example:

12 videos included, 8 completed, 2 in progress and 2 remaining.

Use actual approved deliverables rather than merely counting uploads.

## 41. Templates and Automation

Evaluate reusable:
- Project templates.
- Task templates.
- Folder structures.
- QA checklists.
- Workflow configurations.
- Suggested assignments.

Automation examples:

- Project created from template → create initial tasks.
- Video processed → notify Project Manager.
- Client requests changes → notify responsible editor.
- Review approved → move deliverable into next appropriate workflow.
- Deadline approaching → notify assigned person.
- Project completed → create closeout checklist.

Automations must obey server-side permissions and must not execute financial or external communication actions without appropriate authorization.

## 42. Quality Assurance and Final Delivery

Create configurable checklists for:
- Resolution.
- Aspect ratio.
- FPS.
- Audio.
- Synchronization.
- Captions.
- Branding.
- Logo placement.
- Export format.
- File naming.
- Required variants.
- Final playback.

Deliverable packages should support:
- Approved master.
- Social-media exports.
- Thumbnails.
- Subtitles.
- Captions.
- Supporting documents.
- Delivery notes.

Keep approval and final delivery confirmation separate.

## 43. Client Portfolio Management

Provide a consolidated client view:

- Client profile.
- Contacts.
- Active projects.
- Completed projects.
- Pending approvals.
- Current deliverables.
- Recent communication.
- Outstanding requests.
- Retainer consumption.
- Financial information for authorized agency roles.

## 44. Additional Analytics

Evaluate meaningful metrics:

- On-time delivery.
- Average project completion time.
- Average review turnaround.
- Revision rounds.
- First-pass approval rate.
- Editor utilization.
- Project budget consumption.
- Profitability.
- Client profitability.
- Retainer consumption.
- Overdue work.
- Client response delays.

Do not display decorative or fabricated metrics.

## 45. Integrations and AI

Evaluate practical integrations with:
- Premiere Pro.
- After Effects.
- DaVinci Resolve.
- Google Drive.
- Dropbox.
- Calendar providers.
- Accounting systems.

Potential AI functionality:
- Brief-to-project planning.
- Task suggestions.
- Review-thread summaries.
- Action-item extraction.
- Scope-change detection.
- Client update drafting.
- Project health summaries.
- Scheduling-conflict detection.
- Delivery checklist generation.

AI may suggest actions but should not silently assign tasks, approve deliverables, charge customers or alter financial records.

---

# PART XII — DASHBOARDS AND EDITOR PAYOUTS

## 46. Agency Workload

Preserve the existing Phase 4 Workload API.

Display:
- Active projects.
- Overdue tasks.
- Due-soon tasks.
- Tasks in review.
- Delivered this week.
- 48-business-hour inactivity flag.

Preserve timezone/workday-aware calculations and the My Projects Only toggle.

Define exactly what the inactivity metric monitors rather than treating all forms of inactivity as equivalent.

## 47. Editor Home

Preserve the Puck-based customizable dashboard and Widget Registry.

Relevant widgets:
- My assigned tasks.
- Upcoming deadlines.
- Overdue work.
- Clips needing revision.
- Upload cadence heatmap.
- Completed work.
- Your payout balance.
- Payout request shortcut.

Use role-specific defaults and validated user overrides.

## 48. Editor Payout Ledger

Keep the existing payout architecture:

- Compensation profiles.
- Ledger entries.
- Idempotent credit on task approval.
- Payout requests.
- Balance locking using transactional `SELECT ... FOR UPDATE`.
- Agency Owner approve/reject/mark-paid operations.
- External payment reference.
- Immutable audit information.

Do not confuse editor payouts with agency subscription payments to Codec Studio.

The current roadmap supports tracking and manual settlement; automated payout execution is not assumed.

---

# PART XIII — AGENCY ONBOARDING, SUBSCRIPTION AND PAYMENTS

## 49. First Agency Onboarding

The first-time onboarding experience should follow:

```text
Agency Registration
       |
       v
Account Verification
       |
       v
Workspace Creation
       |
       v
Agency Information
       |
       v
Plan Selection / Quote
       |
       v
Setup Fee Invoice
       |
       v
Payment
       |
       v
Workspace Activation
       |
       v
Team Invitation
       |
       v
Project Creation
```

Collect:
- Owner name.
- Agency name.
- Work email.
- Country.
- Billing information.
- Contact information.
- Agency size/expected users.
- Storage requirements.

Do not hardcode commercial prices until they are finalized.

## 50. Gate 1 Manual Onboarding

Preserve the existing pilot arrangement:

- Manual invoice generation/tracking.
- Manual payment verification.
- Setup fee status management.
- Authorized workspace activation.
- Payment reference.
- Payment date.
- Audit record.

Do not pretend the pilot has an automated checkout workflow if it has not been built.

## 51. Gate 3 Automated Billing

Preserve the provider-independent `BillingProvider`:

- Stripe.
- Razorpay.
- Manual.

The system should distinguish:

1. One-time setup fee.
2. Recurring subscription.
3. Storage add-ons.
4. Usage-based overages.
5. Applicable taxes.
6. Refunds and adjustments.

### Payment workflow

1. Agency selects plan.
2. Billing service calculates amount.
3. Provider checkout/subscription request is created.
4. Agency completes payment.
5. Provider sends webhook.
6. Webhook signature is verified.
7. Event is persisted in `billing_webhook_events`.
8. Event is processed idempotently.
9. Invoice/payment record is updated.
10. Subscription entitlement is activated or renewed.
11. Confirmation and receipt are delivered.

Do not trust a successful browser redirect as proof of payment.

## 52. Billing Dashboard

Agency Owner/authorized billing users should see:

- Current plan.
- Subscription status.
- Billing period.
- Next renewal.
- Current recurring amount.
- Storage allowance.
- Purchased storage.
- Outstanding invoices.
- Payment history.
- Payment methods.
- Downloadable invoices.
- Billing details.

Editors and clients must not see private agency billing information.

### Subscription lifecycle

Support:
- Pending.
- Active.
- Past Due.
- Grace Period.
- Read Only.
- Cancelled.

Define upgrades, downgrades, renewals, cancellations, proration, refunds and payment failure policies before enabling automated commercial billing.

---

# PART XIV — STORAGE PURCHASES AND ENFORCEMENT

## 53. Pooled Workspace Storage

Storage belongs to the agency workspace.

It is not purchased by individual editors.

Storage usage must include:

- Original files.
- Stacked video versions.
- Chat/asset files.
- Trash items until permanently purged.

Exclude:
- Generated HLS segments and preview assets.
- Poster frames.
- VTT thumbnail sprites.

Use:

`1 GB = 10^9 bytes`.

Preserve existing storage quota reservations and atomic upload checks.

## 54. Storage Dashboard

Display:
- Included storage.
- Purchased storage.
- Current usage.
- Remaining capacity.
- Percentage used.
- Monthly average.
- Usage by project.
- Usage by asset category.
- Egress bandwidth.

## 55. Additional Storage Purchase

Provide an explicit Buy More Storage workflow.

Agency Owner:
1. Views current usage.
2. Opens storage purchase options.
3. Selects capacity.
4. Sees price and billing period.
5. Reviews proration or recurring cost.
6. Confirms purchase.
7. Completes payment.
8. Waits for server-side payment confirmation.
9. Receives increased storage entitlement.

Treat recurring capacity add-ons and paid overage as different products.

Do not silently enable overage billing.

Storage add-on sizes, rates and pricing rules must be configurable, not hardcoded.

## 56. Storage Enforcement

Preserve the existing thresholds:

| Usage | Behaviour |
|---|---|
| 80% | Warning |
| 100% | Included capacity exhausted |
| 100–110% | Configured 10% burst allowance |
| Above 110% | Block new billable uploads unless paid overage is enabled |

The example 500 GB entitlement therefore has a 550 GB burst ceiling.

Do not automatically put the whole workspace into read-only mode when a storage limit is reached.

When storage blocks uploads:
- Explain why.
- Preserve existing video playback.
- Preserve permitted share-link access.
- Allow authorized billing users to purchase capacity or enable permitted overage.

## 57. Daily Storage Metering

Worker daily cron:
- Measure billed object usage.
- Store daily snapshots.
- Calculate monthly daily-average storage.
- Track egress bandwidth.
- Reconcile actual object storage with application records.

Formula:

`Monthly Average = Sum of Daily Billed Storage / Number of Days`

`Overage = max(0, Monthly Average - Entitled Storage)`

Use configured billing rates.

Do not double-count physical storage because an asset is linked from multiple tasks.

---

# PART XV — NOTIFICATIONS FOR BILLING AND STORAGE

## 58. Billing Notifications

Notify authorized billing contacts about:

- Setup fee invoice.
- Setup fee payment.
- Subscription activation.
- Renewal.
- Failed payment.
- Outstanding invoice.
- Grace period.
- Read-only transition.
- Payment recovery.
- Cancellation.

## 59. Storage Notifications

Notify appropriate agency administrators about:

- 80% usage.
- 100% usage.
- 110% usage.
- Storage add-on confirmation.
- Overage.
- Upload restriction.

Keep billing notifications separate from editor operational notifications.

## 60. Payment Failure and Read-Only

Preserve the seven-calendar-day overdue grace period.

When payment becomes overdue:

1. Mark invoice appropriately.
2. Notify billing contact.
3. Begin grace period.
4. Send reminders.
5. Enter `read_only` after the configured seven-calendar-day period if unresolved.
6. Enforce restrictions across `apps/api` and `apps/realtime`.
7. Preserve permitted read access, playback and existing share links.
8. Restore normal operation after successful payment and reconciliation.

Do not delete project or user data due to an overdue subscription.

Storage-limit enforcement and subscription-payment enforcement are separate policies.

---

# PART XVI — COLLABORATIVE SCRIPTING

## 61. Phase 6 Scripting

Preserve the existing architecture and locked package/license choices.

- BlockNote MPL-2.0.
- Yjs.
- Hocuspocus.
- `/yjs` mounted in `apps/realtime`.
- Session authentication.
- Read-only billing-mode enforcement.
- Workspace/project/restricted visibility.
- Custom `VideoEmbedBlock`.
- `ScriptSectionBlock`.
- `TaskReferenceBlock`.
- `AssetBlock`.
- Relational `script_comments`.
- `script_approvals`.
- Two-layer version history.
- Immutable script versions.
- Transactional Idea → Project conversion.
- Idempotency key.
- Outbox events.
- PM-controlled task creation from script sections.

Do not add the prohibited GPL-3.0 BlockNote XL packages.

Script comments should remain relational records anchored to block IDs, not Yjs comment blocks.

---

# PART XVII — COMMERCIAL AND BUSINESS BOUNDARIES

## 62. Keep Three Financial Workflows Separate

There are three different possible financial relationships:

**Agency → Codec Studio**
- Setup fee.
- Subscription.
- Storage purchases.
- Overage.

**Client → Agency**
- Video service invoices.
- Project payments.
- Retainer collections.

This is not currently a committed payment feature in the roadmap. Audit it separately before introducing client payment collection.

**Agency → Editor**
- Compensation.
- Payout ledger.
- Payout requests.
- Manual settlement.

Do not combine these financial records or payment states.

---

# PART XVIII — ADDITIONAL IMPLEMENTATION AND UX EXPECTATIONS

## 63. Consistent User Experience

All parts of the application should feel like one coherent product.

Requirements:
- Consistent navigation.
- Consistent typography.
- Consistent spacing.
- Consistent interaction patterns.
- Clear loading, empty and error states.
- Appropriate confirmation for destructive actions.
- Clear permission-denied states.
- Search and filters that behave consistently.
- Responsive usability.
- Accessible controls.

Avoid screens that technically work but make users perform unnecessary navigation or repetitive actions.

## 64. Context-Aware Navigation

Users should be able to navigate naturally between related resources.

Examples:

- Project → Task.
- Task → Linked Assets.
- Asset → Originating Task.
- Video → Version.
- Video → Review Comment.
- Comment → Related Task.
- Task → Conversation.
- Conversation → Project.
- Approval → Approved Version.
- Client → All Projects.
- Project → Activity.

Do not force users to manually search for resources already linked to the current workflow.

## 65. Auditability

Important actions should be traceable.

Examples:
- Ownership changes.
- Team assignment changes.
- Task reassignment.
- Asset sharing.
- Visibility changes.
- Video approvals.
- Billing updates.
- Storage purchases.
- Payout decisions.
- Workspace restrictions.

Maintain appropriate actor, time, resource and previous/new state information.

---

# PART XIX — LOCKED EXECUTION ROADMAP

Preserve the existing release gates and technical architecture.

Do not silently change the roadmap to accommodate optional ideas.

## Phase 0 — Infrastructure and Planning

Preserve:
- Monorepo boundaries.
- Frontend/shared/server-only tags.
- Auth client separation.
- Docker/Compose.
- Caddy.
- CI.
- Backup/restore.
- Planning specifications.
- Build/type/lint/test verification.

## Phase 1 — Multi-Tenant Auth, RBAC and Subdomains

Preserve:
- Next.js.
- Fastify.
- Drizzle.
- Better Auth.
- Workspace roles.
- Client reviewer invitations.
- Subdomain resolution.
- `/portal`.
- Cross-subdomain authentication.
- 2FA.
- Audit logs.
- GDPR/DPDP requirements.
- Root-host and health-check handling.

## Phase 2 — Projects, Tasks and Workflows

Preserve:
- Clients.
- Projects.
- Flat tasks.
- Workflow statuses.
- Immutable system categories.
- Custom fields.
- Server-enforced role transitions.
- Client project access.
- List with keyset pagination.
- Paginated Kanban.
- Optimistic rollback on server `403`.

## Phase 3 — Video Upload and Review

Preserve:
- 20 GB multipart uploads.
- R2/MinIO.
- Upload reservations.
- FFmpeg.
- HLS renditions.
- Poster frames.
- VTT thumbnails.
- Frame-accurate HLS player.
- Excalidraw.
- Normalized annotations.
- Timestamped threaded comments.
- Internal/client visibility.
- Version history.
- Accountless share links.
- Client Portal video previews.

## Phase 4 — Workload, Dashboards and Payouts

Preserve:
- Workload API.
- My Projects Only.
- Overdue/dueSoon/inReview/deliveredThisWeek.
- 48-business-hour inactivity.
- Puck.
- Widget registry.
- Editor Home.
- Upload cadence.
- Clips needing revision.
- Editor Payout Ledger.
- Payout Requests.
- CSV export.

This remains Gate 1: Early Pilot.

Manual onboarding and invoice/payment tracking should be retained.

## Phase 5 — Chat, Notifications and Search

Preserve:
- Socket.IO.
- Redis Pub/Sub.
- Project rooms.
- DMs.
- Threads.
- Presence.
- Typing.
- DM policy.
- DB-first notifications.
- BullMQ email.
- Read suppression.
- Quiet hours.
- Digest.
- RFC 8058 unsubscribe.
- Activity Feed.
- Postgres FTS.
- `pg_trgm`.

## Phase 6 — Collaborative Scripting and Idea Conversion

Preserve:
- BlockNote MPL-2.0.
- Yjs.
- Hocuspocus.
- Four specified custom blocks.
- Relational script comments.
- Script approvals.
- Two-layer version history.
- Transactional Idea → Project conversion.

This remains Gate 2: Expanded Pilot.

## Phase 7 — Billing, Storage and Hardening

Preserve:
- Daily storage metering.
- Monthly daily-average overage.
- Egress tracking.
- 80/100/110% enforcement.
- Burst allowance.
- Paid overage.
- `BillingProvider`.
- Stripe.
- Razorpay.
- Manual provider.
- Idempotent webhooks.
- Seven-calendar-day grace.
- `read_only`.
- Backup/restore.
- Load testing.
- Security hardening.

This remains Gate 3: Production Launch.

---

# PART XX — ACCEPTANCE EXPECTATIONS

## 66. End-to-End Agency Journey

Verify that the following experience works coherently:

1. Visitor opens the public Codec Studio root homepage.
2. Agency Owner understands the product and starts onboarding.
3. Workspace is created.
4. Agency completes the applicable manual or automated payment process.
5. Workspace is activated.
6. Agency Owner invites employees.
7. Owner or Project Manager adds a client.
8. Project is created.
9. Project Manager assigns team members.
10. Tasks are created and assigned.
11. Assets are uploaded and linked.
12. Editor works on the assigned task.
13. Video is uploaded.
14. FFmpeg processing completes.
15. Project Manager shares the video.
16. Client reviews it.
17. Client adds timestamped feedback and annotations.
18. Team receives appropriate notifications.
19. Project Manager creates/reassigns revision work.
20. Editor uploads the next version.
21. Client approves the correct version.
22. Project Manager completes the delivery workflow.
23. Workload, activity and project dashboards reflect the changes.
24. Agency Owner can monitor subscription, storage and usage.

## 67. End-to-End Permission Tests

Verify:
- Cross-tenant access denied.
- Internal conversations are inaccessible to clients.
- Private comments are not exposed.
- Guest links cannot access unrelated assets.
- Task transitions respect RBAC.
- Client Portal only exposes authorized projects.
- Billing information is restricted.
- Storage settings are restricted.
- Search respects resource visibility.
- Notification payloads respect permissions.
- Realtime rooms validate membership.

## 68. Reliability Expectations

Verify:
- Real-time reconnection.
- Consistent task state.
- Consistent List/Kanban updates.
- Upload recovery.
- FFmpeg retry/failure handling.
- Video-version consistency.
- Annotation round-trip.
- Notification deduplication.
- Delayed email suppression.
- Duplicate webhook prevention.
- Subscription reconciliation.
- Storage quota reservation concurrency.
- Read-only enforcement.
- Backup restoration.

---

# PART XXI — FINAL AUDIT AND EXECUTION INSTRUCTIONS

## 69. How to Approach the Existing Application

Do not immediately start building every feature in this document.

Start by auditing the application against the specification.

For each section:

1. Identify relevant routes and screens.
2. Inspect the current UI.
3. Inspect APIs/domain services.
4. Inspect database relationships.
5. Test actual user interactions.
6. Check role-specific behaviour.
7. Identify incomplete states.
8. Identify business logic inconsistencies.
9. Identify duplicate or disconnected implementations.
10. Record improvements.

Produce a feature assessment:

| Feature | Existing Status | Actual Problem | Expected Behaviour | Recommended Change |
|---|---|---|---|---|

Distinguish cosmetic problems from functional problems.

A visually attractive screen does not mean the workflow is complete.

A database table does not mean the feature is implemented.

A button that does not perform a complete action is not a completed feature.

A status displayed on the frontend is not sufficient unless the underlying server-side transition is correct.

## 70. Prioritization

Prioritize in this order:

**Priority 1 — Broken core workflows**

Fix existing features that prevent agencies, editors or clients from completing their work.

**Priority 2 — Incomplete product experiences**

Complete the existing project, video-review, asset, client, task, chat, notification and billing interactions.

**Priority 3 — Poor user experience**

Improve navigation, information architecture, context switching, clarity, empty states, feedback and responsive behaviour.

**Priority 4 — Agency-specific capabilities**

Evaluate client intake, scope changes, templates, milestones, profitability, retainers, QA and client portfolios.

**Priority 5 — Advanced capabilities**

Evaluate AI workflows, external integrations, advanced reporting and automation.

Do not pull optional features into already locked release gates without explicitly documenting the trade-off.

## 71. Final Product Vision

Codec Studio should allow an agency to operate its entire client-delivery workflow in one connected platform.

An agency should be able to:

- Acquire and onboard clients.
- Collect project briefs.
- Define scope and deliverables.
- Create projects.
- Assign managers and team members.
- Distribute tasks.
- Organize creative assets.
- Manage production timelines.
- Upload and process videos.
- Review footage frame by frame.
- Annotate and discuss feedback.
- Manage revisions.
- Approve versions.
- Package and deliver final work.
- Communicate with clients.
- Monitor editors and workload.
- Understand project profitability.
- Manage editor compensation.
- Manage subscription and storage.
- Track agency performance.

Clients should receive a simple, professional experience without seeing internal agency operations.

Editors should have a focused interface showing what they need to do, what resources they need, what feedback they have received and what is due.

Project Managers should have complete visibility and control over project delivery.

Agency Owners should understand the operational and financial health of their agency.

The public root homepage should communicate this value immediately and guide prospective agencies into onboarding.

**The ultimate product direction is to make Codec Studio a complete operating system for video-editing agencies, connecting client relationships, creative production, project execution, collaboration, delivery and agency operations without unnecessary fragmentation.**