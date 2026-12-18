# Codec Studio — Project Management, Project Assignment & Asset Management Specification

## 1. Product Vision

Build a complete project and resource management system specifically designed for video-editing agencies.

A project should be the central workspace for delivering work to a client. It should contain all information, people, tasks, assets, deliverables, deadlines, communication and activity associated with that engagement.

The objective is to make it easy for an agency to answer:

- Which projects are currently active?
- Which client does each project belong to?
- Who is responsible for managing each project?
- Which editors and other team members are assigned?
- What is each person currently working on?
- Which tasks and deliverables are pending?
- Which assets belong to which projects?
- Where are the original files, working files and final deliverables?
- Who uploaded or manages each asset?
- What can clients access?
- Which projects are overdue, blocked or at risk?
- Is the agency assigning more work than its editors can handle?

This specification focuses on the existing Phase 1, Phase 2, Phase 3 and Phase 4 architecture. It does not propose replacing the current database architecture or introducing a separate project management system.

## 2. Research Findings and Product References

Use these products as functional references.

### Asana — Project ownership and accountability

Important patterns:
- One clearly identified project owner.
- Multiple project members.
- Tasks with one accountable assignee.
- Collaborators for people who need visibility.
- Project overview containing objectives, resources and responsibilities.
- Clear due dates and task ownership.

The important lesson is to distinguish project ownership from individual task ownership.

A project manager owns the project's delivery, but does not need to be personally assigned every task.

### ClickUp — Client delivery and resource management

Important patterns:
- Client intake and project setup.
- Standardized project templates.
- Capturing objectives, scope, constraints and timelines.
- Assigning primary task owners.
- Time estimates and workload management.
- Reassigning work based on team capacity.
- Client-specific views with limited information.

The important lesson is that project creation, team allocation and task distribution should form one connected workflow.

### Frame.io — Creative project and asset organization

Important patterns:
- Workspace → Project → Folder → File.
- Version stacks for related files.
- Project-specific access permissions.
- Different levels of resource permissions.
- Controlled sharing and content ownership.

The important lesson is that project resources need a proper organization structure and explicit permissions.

### Adobe Experience Manager Assets — Digital asset management

Important patterns:
- Asset titles and descriptions.
- File types and technical metadata.
- Tags and searchable properties.
- Ownership and usage rights.
- Asset permissions.
- Modification history and version history.

The important lesson is that a file library should be searchable and contextual, rather than just a collection of uploaded filenames.

## 3. Project Information Architecture

Organize the product around the following relationships:

```text
Workspace (Agency)
│
├── Clients
│   ├── Client A
│   │   ├── Client Profile
│   │   ├── Client Contacts
│   │   ├── Client Brand Assets
│   │   └── Projects
│   │       ├── Project 1
│   │       │   ├── Project Overview
│   │       │   ├── Project Team
│   │       │   ├── Tasks
│   │       │   ├── Asset Library
│   │       │   ├── Deliverables
│   │       │   ├── Reviews
│   │       │   ├── Conversations
│   │       │   └── Activity
│   │       │
│   │       └── Project 2
│   │
│   └── Client B
│       └── Projects
│
├── Agency Team
├── Shared Agency Resources
└── Workspace Administration
```

This is a logical relationship structure, not a requirement to implement every item as a physical folder or database hierarchy.

A client should be a reusable entity within a workspace. Multiple projects can belong to the same client.

A project should belong to one client and one agency workspace.

Tasks, files, reviews and conversations should be connected to their respective projects.

Do not create a separate task management structure for each project. Preserve the existing flat task architecture and use `projectId` to associate tasks with their projects.

## 4. Project Creation and Intake Workflow

Project creation should be controlled rather than allowing users to create projects without sufficient information.

### Who can create projects?

- Agency Owner: Can create and manage all agency projects.
- Project Manager: Can create and manage projects within their authorized workspace permissions.
- Editors: Cannot independently create or assign agency projects.
- Scriptwriters: Cannot independently create or assign agency projects.
- Client Reviewers: Cannot create internal agency projects.

### Step 1: Create a project

Provide a clearly visible Create Project action.

The creation interface should capture the following information.

#### Basic information

- Project name.
- Client.
- Project description.
- Project category or service type.
- Project priority.
- Start date.
- Target completion date.
- Project status.
- Project manager.
- Assigned team.

#### Project brief

Capture:
- Client requirements.
- Project objectives.
- Expected deliverables.
- Video quantity.
- Video formats and aspect ratios.
- Target audience.
- Creative direction.
- Reference videos and images.
- Brand requirements.
- Special instructions.
- Delivery requirements.
- Revision expectations.

#### Contacts

- Primary client contact.
- Additional client contacts.
- Internal project manager.
- Assigned editors.
- Other relevant team members.
- Authorized client reviewers.

### Step 2: Project creation from an existing client

The Project Manager should be able to select an existing client.

When selected, display the relevant client information:

- Client name.
- Organization details.
- Primary contact.
- Additional contacts.
- Existing projects.
- Available brand assets.
- Client-specific notes and preferences.

The same client should not need to be recreated for every new engagement.

### Step 3: Assign project owner and team

Before activating the project, the Project Manager must identify:

1. One primary Project Manager responsible for delivery.
2. The team members who need project access.
3. The initial task owners.
4. The authorized client reviewers.

### Step 4: Create the project

Once the required details and assignments are confirmed, create the project.

The project should initially appear in the appropriate planning state.

Do not automatically assign every available team member to every new project.

## 5. Project Ownership and Assignment Model

This is one of the most important parts of the system.

Project ownership, project membership and task assignment are three different things.

### A. Project Owner

Every project should have one primary Project Manager responsible for the overall project.

The Project Manager is accountable for:

- Project progress.
- Client coordination.
- Team allocation.
- Task distribution.
- Deadline management.
- Deliverable tracking.
- Review coordination.
- Project communication.
- Project status updates.

The Agency Owner should retain workspace-level oversight.

Project ownership should be reassigned through an explicit action with an activity record.

### B. Project Members

A project can have multiple assigned team members.

For example:

Nike Campaign:

| Member | Project responsibility |
|---|---|
| Priya | Project Manager |
| Rahul | Video Editor |
| Aman | Motion Graphics |
| Neha | Scriptwriter |
| Client Reviewer | External review |

The project team determines who has access to the project, its authorized resources and relevant collaboration features.

Membership should not automatically mean that everyone is responsible for every task.

### C. Task Assignee

Each task should have one primary accountable assignee.

For example:

| Task | Assignee |
|---|---|
| Edit campaign introduction | Rahul |
| Create motion graphics | Aman |
| Write video script | Neha |
| Final quality check | Priya |

Other participants can be collaborators, followers or mentioned users, where needed.

Preserve the existing `assigneeId` approach rather than introducing unrestricted multiple primary assignees.

If several people have separate responsibilities, create separate tasks.

### Important distinction

- Project Manager owns project delivery.
- Project Members have authorized project access.
- Task Assignee owns the completion of a particular task.
- Client Reviewer provides external feedback and performs authorized review actions.
- Guest Reviewer receives only specifically shared access.

Do not confuse membership with task responsibility.

## 6. Project Assignment Workflow

Define the complete allocation process.

### Example: New Nike Campaign

**Step 1 — Project creation**

Agency Owner or Project Manager creates a Nike Campaign project and associates it with the Nike client record.

**Step 2 — Project Manager assignment**

Priya is designated as the primary Project Manager.

**Step 3 — Team assignment**

Priya adds Rahul, Aman and Neha to the project team based on their required responsibilities.

**Step 4 — Client assignment**

The authorized Nike client reviewers receive access through the existing `client_project_access` mechanism and invitation flow.

**Step 5 — Task planning**

Priya creates the required tasks:

- Script preparation.
- Raw footage organization.
- Main video editing.
- Motion graphics.
- Audio correction.
- Thumbnail design.
- Final export.
- Quality check.

**Step 6 — Task assignment**

Individual tasks are assigned to appropriate editors or scriptwriters.

Each assigned task should include:

- Clear title.
- Description.
- Project reference.
- Assignee.
- Due date.
- Status.
- Relevant reference assets.
- Expected output.
- Optional effort estimate.

**Step 7 — Capacity check**

Before finalizing the assignments, the Project Manager should be able to inspect whether the selected people already have too much work.

**Step 8 — Activate project**

Once the initial ownership, team and tasks are established, the project becomes active.

**Step 9 — Ongoing management**

The Project Manager monitors the project through task views, activity, workload and deliverable progress.

### Reassignment

Authorized Project Managers should be able to:

- Change the primary Project Manager.
- Add or remove project members.
- Reassign tasks.
- Adjust task due dates.
- Update project information.

Every significant reassignment should create an activity record and notify affected users.

Removing someone from a project must also revoke access to resources that were available only through that project, subject to any other independent permissions they hold.

## 7. Project Status and Overview

Every project should have a dedicated overview page.

### Project-level information

Display:

- Project name.
- Client name.
- Project Manager.
- Project team.
- Project priority.
- Start date.
- Target completion date.
- Current status.
- Completion progress.
- Number of tasks.
- Overdue tasks.
- Tasks in review.
- Pending deliverables.
- Recent activity.

### Suggested project states

Define project-level states separately from task workflow statuses:

- Planning.
- Active.
- On Hold.
- Completed.
- Archived.

These are suggested states to formalize in the existing project model.

Do not reuse task workflow statuses as project statuses.

### Project progress

Project progress should be derived from the underlying task information.

Do not calculate progress merely from the number of uploaded files.

For example:

- 10 total tasks.
- 6 completed tasks.
- 2 in progress.
- 2 not started.

Display a 60% completion indicator if the chosen calculation uses completed tasks divided by total tasks.

For more meaningful progress reporting, allow important deliverables to be weighted in a future extension. Do not make weighted calculations a prerequisite for the initial implementation.

### Project overview sections

The project interface should provide:

1. Overview.
2. List.
3. Kanban.
4. Assets.
5. Deliverables.
6. Reviews.
7. Conversations.
8. Activity.
9. Team and access settings.

The right level of navigation can be adapted to the existing application design, but these resources should be easy to reach from the project.

## 8. Asset Management: What Assets Should Codec Studio Manage?

The application should provide a structured project asset library.

Avoid treating every uploaded file as an independent attachment buried inside a task or conversation.

### Asset categories

#### A. Client-supplied assets

Examples:
- Brand logos.
- Brand guidelines.
- Product photos.
- Raw video footage.
- Reference images.
- Reference videos.
- Audio recordings.
- Project briefs.
- Client documents.

#### B. Creative and working assets

Examples:
- Premiere Pro project files.
- After Effects project files.
- Photoshop and Illustrator files.
- Motion graphics.
- Graphics and overlays.
- Audio tracks.
- Voiceovers.
- Scripts.
- Subtitles and captions.
- LUTs and other editing resources.

#### C. Review assets

Examples:
- Draft video exports.
- Preview videos.
- Review versions.
- Annotated references.
- Feedback-related attachments.
- Supporting files used during review.

#### D. Final deliverables

Examples:
- Approved final videos.
- Final social-media exports.
- Different aspect-ratio exports.
- Final thumbnails.
- Final audio files.
- Final subtitles.
- Client delivery documents.

#### E. Agency resources

Examples:
- Reusable templates.
- Agency-created graphics.
- Licensed stock assets.
- Reusable motion graphics.
- Brand-independent production resources.

Agency resources should be separate from client-specific materials.

## 9. Asset Organization and Library Structure

Provide a dedicated Assets section inside every project.

An illustrative default folder structure:

```text
Nike Campaign
│
├── 01 - Project Brief & References
│   ├── Project Brief.pdf
│   ├── Reference Videos
│   └── Reference Images
│
├── 02 - Client Supplied
│   ├── Raw Footage
│   ├── Images
│   └── Documents
│
├── 03 - Brand & Licensing
│   ├── Logos
│   ├── Brand Guidelines
│   └── Licensed Media
│
├── 04 - Working Files
│   ├── Premiere Projects
│   ├── After Effects
│   ├── Graphics
│   └── Audio
│
├── 05 - Review & Exports
│   ├── V1
│   ├── V2
│   └── V3
│
├── 06 - Approved Deliverables
│   ├── Final Video
│   ├── Social Exports
│   └── Thumbnails
│
└── 07 - Archive
```

This should be a suggested project organization template, not a rigid requirement for every project.

Allow authorized users to create folders, rename them and move assets according to permissions.

### Asset organization requirements

- Upload individual files.
- Upload multiple files together.
- Upload folders where supported.
- Move assets between folders.
- Rename assets.
- Preview supported files.
- Search assets.
- Filter by file type.
- Filter by uploader.
- Filter by date.
- Filter by tags.
- Filter by project.
- Sort by name, size and modification date.
- Display file details.
- Download authorized assets.
- Delete and restore assets where supported.

Avoid creating unnecessary duplicate uploads when an existing authorized project asset can simply be linked to another task.

## 10. Asset Metadata and Ownership

Every asset should have sufficient information for organization, search, permissions and tracking.

### Suggested asset metadata

| Field | Purpose |
|---|---|
| Asset ID | Unique asset identity |
| Workspace ID | Tenant ownership |
| Client ID | Client association, where applicable |
| Project ID | Project association |
| Folder ID | Folder location |
| Name | Original or displayed filename |
| Title | Human-readable asset title |
| Description | Asset explanation |
| Asset type | Video, image, audio, document, etc. |
| MIME type | Technical file type |
| File size | Original storage size |
| Uploaded by | User who uploaded the asset |
| Asset source | Client, agency, external, etc. |
| Asset rights owner | Person or organization owning the rights |
| Tags | Search and organization |
| Created at | Upload/creation date |
| Updated at | Last relevant update |
| Version reference | Related asset version or version stack |
| Visibility | Internal or explicitly client-visible |
| Usage rights | Permitted use and restrictions |
| License expiry | Expiry where applicable |
| Linked task | Associated task, if any |

Technical video metadata should reuse the existing FFprobe output, including duration, FPS, dimensions and format information.

### Important distinction: uploader, owner and assignee

Do not combine these into a single field.

- Uploader: Who uploaded the file.
- Rights owner: Who owns or controls the usage rights.
- Project association: Which project uses the asset.
- Task association: Which work item requires or produces the asset.
- Responsible person: Who is responsible for managing the associated work, if applicable.

An editor uploading a client's logo does not become the legal owner of that logo.

Similarly, uploading an asset should not automatically assign the entire asset library to that editor.

## 11. How Assets Should Be Assigned and Used

Assets should primarily belong to projects or reusable client/workspace libraries.

Tasks should reference the assets they need.

### Example

Project: Nike Campaign

Assets:
- Nike Logo.svg
- Brand Guidelines.pdf
- Raw Footage.mp4
- Background Music.wav
- Campaign Reference.mov

Task: Edit Campaign Introduction

Assigned to: Rahul

Linked assets:
- Raw Footage.mp4
- Nike Logo.svg
- Campaign Reference.mov
- Background Music.wav

Rahul should be able to open these resources directly from the task without navigating through the entire asset library.

### Expected behaviour

1. Asset is uploaded into the relevant project library.
2. Asset receives its project association and metadata.
3. Authorized team members can access it.
4. Project Manager or editor links it to the relevant task.
5. Task assignee works using the linked asset.
6. Resulting output is uploaded and associated with the relevant deliverable.
7. The original asset remains available and is not accidentally overwritten.

Support:
- Link existing project assets to tasks.
- Attach new files to tasks.
- Show linked asset details.
- Open asset from task.
- Navigate back to the originating task from an asset.
- Identify assets used by multiple tasks.

An asset itself should not require a primary task assignee in every case. Its management responsibility should normally follow the project and associated task ownership.

An optional asset custodian can be introduced where a project genuinely needs an individual responsible for a specific resource.

## 12. Asset Versioning and Lifecycle

Media deliverables already have a versioning requirement in Phase 3.

Apply a consistent principle to other important working assets without creating unnecessary versioning complexity for every file.

For video deliverables:
- V1, V2, V3 and subsequent versions.
- Preserve original files.
- Preserve comments and annotations against their original versions.
- Clearly identify the latest submitted and approved versions.

For other assets:
- Avoid silently overwriting important source files.
- Provide version history where it is useful.
- Preserve the original uploaded file when a new version is uploaded.
- Show uploader and modification information.

### Suggested asset lifecycle

- Uploaded.
- Processing, where applicable.
- Ready.
- In Use.
- Shared.
- Archived.
- Trashed.
- Purged.

These are suggested lifecycle labels, not replacements for the existing video-processing states or review statuses.

### Important storage distinction

Do not expose platform-generated HLS segments, VTT thumbnail sprites and poster-frame processing artifacts as ordinary user-managed assets.

Preserve the existing Phase 3 and Phase 7 distinction between customer-billed original/working assets and platform-generated preview assets.

Soft-deleted files should remain subject to the existing Trash and quota-retention rules.

## 13. Client, Project and Workspace Asset Scope

Assets should have explicit ownership and visibility boundaries.

I recommend three logical scopes.

### A. Workspace-level shared resources

Examples:
- Agency templates.
- Reusable graphics.
- Agency-created lower thirds.
- Licensed reusable assets.
- General production resources.

Accessible only to authorized workspace members.

### B. Client-level resources

Examples:
- Brand logos.
- Brand guidelines.
- Approved client fonts.
- Product images.
- Recurring brand assets.

These can be reused across multiple projects belonging to the same client, subject to permissions.

### C. Project-level resources

Examples:
- Project-specific footage.
- Reference material.
- Working files.
- Review versions.
- Project-specific graphics.
- Final deliverables.

Project-level assets should be accessible only through the appropriate project/resource permissions.

An asset from a client library must not automatically become visible to every client reviewer.

A Project Manager should explicitly decide when a client-facing user is allowed to access a particular asset.

## 14. Asset Permissions

Use the existing tenant and project permission model.

Suggested access behaviour:

| Actor | Asset permissions |
|---|---|
| Agency Owner | Workspace-level asset oversight and management |
| Project Manager | Manage assets within authorized projects |
| Assigned Editor | Upload and manage permitted working assets in assigned projects |
| Scriptwriter | Access relevant script and project resources |
| Client Reviewer | View and interact only with client-visible resources |
| Guest Reviewer | Access only explicitly shared assets |

Resource actions should be permission-controlled:

- View.
- Upload.
- Edit metadata.
- Rename.
- Move.
- Delete.
- Restore.
- Download.
- Share.
- Manage access.

The system should not automatically grant permission to every asset simply because a user can access its project overview.

Use inherited project-level access where appropriate, with explicit restricted-resource handling.

All asset endpoints, previews, signed URLs, downloads and search results must enforce permissions server-side.

## 15. Project and Task Allocation Through Workload

Project assignment should be based on the availability of the team, not merely on who happens to be selected by the Project Manager.

Before assigning work, the Project Manager should be able to understand:

- Current active projects per editor.
- Number of assigned tasks.
- Overdue tasks.
- Tasks due soon.
- Tasks currently in review.
- Upcoming deadlines.
- Available working capacity.
- Team member availability.

### Recommended allocation workflow

1. Create the project.
2. Assign the Project Manager.
3. Identify the required skill sets.
4. Select the proposed project team.
5. Inspect each member's workload.
6. Create project tasks.
7. Assign one accountable editor or other team member per task.
8. Set due dates.
9. Add effort estimates where appropriate.
10. Confirm that the assignments are reasonable.

### Workload clarification

The current Phase 4 scope specifies task counts and workload indicators but does not explicitly specify time estimates or capacity-based effort calculations.

A project with two tasks could involve twenty hours of work, while a project with ten tasks could involve only five hours.

Task count alone is not a reliable measure of actual capacity.

I recommend supporting an optional numeric effort/time-estimate field through the existing custom-field system, if capacity-based assignment is required.

At minimum, retain the current metrics and clarify whether the initial pilot will use task counts only or estimated effort.

Do not force time tracking into every task merely to make workload calculations possible.

### Reassignment

When a Project Manager moves a task from an overloaded editor to another editor:

- Validate the new assignee's project access.
- Validate their role and availability.
- Update the task.
- Record the reassignment.
- Notify both the previous and new assignees.
- Refresh relevant Workload and project views.

## 16. Project Visibility and the My Projects Only Toggle

Your existing Phase 4 already specifies a My Projects Only toggle.

Make its meaning explicit.

It should filter project/workload data to projects where the current user has an authorized assignment or membership.

It must not bypass authorization rules.

For example:

A Project Manager assigned to five projects should be able to see their assigned workload.

An Agency Owner should retain the appropriate workspace-wide oversight.

An Editor should only see projects and tasks they are authorized to access.

A Client Reviewer should not see an internal agency project list or other clients' information.

The same visibility rules must apply to:
- Project list.
- Project overview.
- Kanban.
- List.
- Workload.
- Search.
- Dashboards.
- CSV exports.
- Assets.
- Activity.

Filtering is not a substitute for authorization.

## 17. Project Updates and Activity History

Every project should maintain an activity history for important changes.

Record events such as:

- Project created.
- Project Manager assigned or changed.
- Project team member added or removed.
- Client reviewer invited or removed.
- Project status changed.
- Project due date changed.
- Task created.
- Task assigned or reassigned.
- Task status changed.
- Asset uploaded.
- Asset renamed or moved.
- New asset version uploaded.
- Asset shared.
- Asset visibility changed.
- Asset deleted or restored.
- Deliverable approved.
- Project completed or archived.

Each event should record:
- Actor.
- Project.
- Related resource.
- Action.
- Previous value where relevant.
- New value where relevant.
- Timestamp.

Internal and client-facing activity must be separated by permission.

For example, changing an internal editor assignment should not expose the editor's private workload details to the client.

### Project status updates

Provide a project overview update that allows the Project Manager to communicate:

- Current progress.
- Completed work.
- Remaining work.
- Blockers.
- Upcoming deadlines.
- Client actions required.

Client-facing updates should expose only sanitized information relevant to that client's project.

Use the Phase 5 Activity Feed and real-time notification architecture for event propagation when available.

## 18. Recommended Project Interface

The Project workspace should provide a coherent place to manage all project-related work.

### Project Header

Display:
- Project name.
- Client.
- Project Manager.
- Team avatars.
- Project status.
- Priority.
- Due date.
- Project actions.

Actions:
- Edit project.
- Manage team.
- Update status.
- Share authorized resources.
- Archive project.

### Project Navigation

Provide these sections:

**1. Overview**

Project brief, deadlines, team, progress and important updates.

**2. List**

Structured view of all project tasks.

**3. Kanban**

Visual task board grouped by workflow status.

**4. Assets**

Project file and media library with folders, metadata and search.

**5. Deliverables**

Client-facing outputs and their delivery/review states.

**6. Reviews**

Video versions, feedback, annotations and approvals.

**7. Conversations**

Internal Team Chat and authorized Client Chat.

**8. Activity**

Project history and important changes.

**9. Team & Access**

Project ownership, membership and client access configuration.

The interface should be clean and consistent with the existing Codec Studio design system.

Avoid presenting all project information as dense cards. Prioritize clear information hierarchy, meaningful data and easy navigation.

## 19. Database and Architecture Clarifications

Adapt the implementation to the existing Drizzle/Postgres schema. Do not duplicate existing entities or introduce unnecessary parallel systems.

The existing roadmap already includes:
- `clients`
- `projects`
- `tasks`
- `workflow_statuses`
- `custom_field_definitions`
- `custom_field_values`
- `workspace_members`
- `client_project_access`

It also specifies `tasks.assigneeId`.

The following relationships and responsibilities need to be explicitly covered.

### Project assignment

Consider a project membership/assignment relationship that records:

- `projectId`
- `userId`
- `projectRole`
- `membershipStatus`
- `assignedBy`
- `assignedAt`

The primary Project Manager should be explicitly represented on the project or through an equivalent enforced ownership relationship.

Do not use task assignment as a substitute for project membership.

Do not create duplicate user-role information when the existing workspace membership model already supplies it.

### Asset management

The asset model needs to represent:

- Workspace ownership.
- Optional client association.
- Project association.
- Folder relationship.
- File metadata.
- Uploaded-by identity.
- Rights ownership and source.
- Visibility.
- Version relationship.
- Relevant task associations.
- Storage object reference.
- Deletion and retention state.

Potential logical entities, if not already present:

| Entity | Purpose |
|---|---|
| `project_members` | Project team membership and access |
| `asset_folders` | Organizational folder structure |
| `assets` | Logical asset metadata and storage association |
| `asset_versions` | Version history for applicable assets |
| `asset_tags` | Searchable categorization |
| `asset_task_links` | Associations between assets and tasks |
| `asset_permissions` | Only if project-level inheritance is insufficient |
| `asset_activity` | Asset-level history, if not handled by the general activity system |

These are proposed structures, not mandatory additional tables. Reuse existing file, upload, review and audit concepts wherever possible.

For example, existing video version stacks should not be duplicated through a second competing video-version implementation.

### Storage references

Separate the logical asset record from the underlying physical storage object.

This makes it possible to:
- Reuse authorized resources across tasks.
- Keep original files unchanged.
- Track asset versions.
- Change metadata without moving physical files.
- Reference a resource without uploading it again.

If an asset is linked to multiple tasks, it should not need to be stored multiple times.

Storage and quota calculations should count the actual stored objects according to the existing billing rules rather than counting every reference.

## 20. Acceptance and Verification Criteria

### Project Management

- A project can be created and linked to an existing client.
- A project has one primary Project Manager.
- Multiple authorized team members can be assigned.
- Client reviewers can be granted access to specific projects.
- Project ownership can be reassigned.
- Project members can be added and removed.
- Project data is isolated across workspaces.
- Project progress reflects actual task data.
- Project status is independent of task status.

### Assignment

- Each task has one accountable primary assignee.
- The task assignee must have appropriate project access.
- Project membership and task ownership remain separate.
- Unauthorized users cannot assign restricted roles.
- Reassignment creates activity records.
- Relevant notifications are delivered.
- Workload views reflect assignment changes.

### Asset Management

- Assets can be uploaded into the correct project.
- Folder creation and organization work.
- Asset metadata is preserved.
- Asset search and filtering work.
- Existing assets can be linked to tasks.
- Video versions preserve their original identities.
- Assets can be shared only with authorized recipients.
- Deletion and restoration behave according to retention rules.
- Storage references do not create duplicate physical files.
- Client assets cannot leak across projects or clients.

### Workload and Reporting

- My Projects Only respects permissions.
- Project Managers can inspect authorized project workload.
- Editors see their assigned work.
- Overdue and due-soon task indicators remain accurate.
- Task assignment changes update workload.
- CSV exports respect workspace and project access.

## 21. Important Decisions to Clarify Before Implementation

The current roadmap does not fully settle these matters. Clarify them without expanding the locked release scope unnecessarily.

1. Can only Project Managers and Agency Owners create projects, or can other authorized roles request project creation?
2. Does every project require exactly one primary Project Manager?
3. Can multiple Project Managers manage one project, or are additional managers collaborators?
4. Is project membership required before a person can be assigned a task?
5. Can Editors upload files to any authorized project asset folder, or only designated working folders?
6. Can clients upload source material through the Client Portal?
7. Can clients reuse brand assets across multiple projects belonging to their organization?
8. Should there be a separate workspace-level agency asset library?
9. Which assets support version history beyond video deliverables?
10. Are asset custodians needed, or should responsibility remain with the associated task assignee?
11. Will workload use task counts only during the pilot, or should effort estimates be supported?
12. Which project information is available to clients, and which remains internal?
13. What happens to task and asset access when a project member is removed?
14. How are archived projects and their assets handled?
15. How are client-supplied assets and licensed third-party assets tracked to prevent unauthorized reuse?

## 22. Final Product Direction

Codec Studio should have three connected management concepts:

**Projects = Delivery ownership**

Defines the client engagement, assigned Project Manager, team, scope, deadlines, permissions and overall delivery progress.

**Tasks = Work ownership**

Defines exactly what needs to be done, who is accountable, when it is due and what resources are required.

**Assets = Resource ownership and organization**

Defines what files exist, where they belong, who uploaded them, who owns their usage rights, who can access them and which tasks or deliverables use them.

The intended relationship is:

`Client → Project → Project Manager + Team → Tasks → Assigned Editors → Project Assets → Deliverables`

A Project Manager should be able to create a project, assemble the right team, distribute tasks, organize resources, monitor capacity and oversee delivery without needing separate spreadsheets or disconnected file storage.

Editors should see their assigned projects, tasks and relevant resources.

Clients should see their own projects, permitted assets and client-facing progress without accessing internal agency operations.

Agency Owners should have a clear view of all projects, team allocation, client relationships and delivery performance.

**Final guiding principle: Project assignment determines who has responsibility and access to the engagement. Task assignment determines who is accountable for doing the work. Asset management determines which resources belong to the engagement, how they are organized, and who is authorized to use them. Keep these three concepts separate but tightly connected.**
