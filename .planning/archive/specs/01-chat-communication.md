# Codec Studio — Chat & Communication Feature Specification

## 1. Product Vision

Build a professional, real-time communication system specifically designed for video-editing agencies.

Codec Studio Chat should not be another generic Slack clone. It should connect agency communication with projects, clients, editors, video reviews, tasks, assets, and approvals.

The objective is to make conversations actionable: users should be able to discuss work, share media, provide feedback, assign tasks, track decisions, and communicate with clients without constantly switching between different parts of the application.

**Core principle:** Every conversation should retain its project context and, wherever possible, connect to the actual work being discussed.

## 2. Research and Product Benchmarks

Use the following products as feature and UX references:

| Product | Features to learn from |
|---|---|
| Frame.io | Timestamped comments, video annotations, internal-only feedback, mentions, version-specific discussions |
| Dropbox Replay | Synchronized review sessions, frame-based comments, external collaboration, version history |
| Wipster | Feedback-to-task workflows, approval tracking, version comparison |
| Slack | Channels, DMs, threads, search, saved messages, activity inbox, notification controls |
| ClickUp | Chat-to-task conversion, announcements, saved messages, AI summaries, project integration |

### Research findings

1. Video-review platforms excel at making feedback precise and connected to media.
2. Team communication platforms excel at organizing messages, threads, mentions, and notifications.
3. Project management platforms excel at converting discussions into actionable work.
4. Codec Studio should combine these three strengths while keeping the interface simple and agency-focused.

The main differentiator should be media-aware communication and the connection between conversations and project workflows.

## 3. Conversation Architecture

Organize chat around workspaces, projects, and users.

### A. Project Conversations

Every project should have two separate communication spaces:

**1. Team Chat (Internal)**
- Only authorized agency team members.
- Used by project managers, editors, designers, and other assigned staff.
- Private internal discussions.
- Production coordination, pricing discussions, editor assignments, project issues, and internal decisions.
- Clients must never access this conversation.

**2. Client Chat (Shared)**
- Accessible to authorized project team members and explicitly invited client members.
- Used for project updates, questions, clarifications, file sharing, and delivery discussions.
- Client-visible communication only.
- Must have strict membership and permission controls.

Do not mix internal and client-visible messages in one conversation with a simple visibility toggle. Separate conversations provide a safer and clearer permission model.

### B. Direct Messages

Support:
- One-to-one direct messages.
- Private group conversations.
- Internal employee-to-employee messaging.
- Conversation member management.
- Conversation-specific notification settings.

Clients should only be able to message users and participate in conversations permitted by their project access.

### C. Centralized Inbox

Provide a unified communication inbox containing:
- All conversations.
- Unread messages.
- Mentions.
- Direct messages.
- Thread replies.
- Saved messages and follow-ups.

Allow users to filter and quickly switch between conversations.

## 4. Core Messaging Features

Implement the following features.

### Message Composition
- Real-time message sending and receiving.
- Rich-text formatting: bold, italic, lists, links, etc.
- Emoji picker.
- Emoji reactions.
- @ Mentions with user suggestions.
- File attachments.
- Image and video previews.
- Link previews.
- Quote/reply functionality.
- Draft preservation.
- Keyboard shortcuts.
- Message editing and deletion.
- Sending, delivered, and read states where appropriate.

### Conversation Features
- Threaded replies.
- Typing indicators.
- Online, away, and offline presence.
- Group conversations.
- Pinned messages.
- Saved messages.
- Message forwarding.
- Copy message link.
- Mute/unmute conversations.
- Mark as unread.
- Conversation-specific notification preferences.
- Conversation member management.

### Message Actions

Every message should have an action menu containing:
- Reply in thread.
- React.
- Edit (own messages).
- Delete (with appropriate permissions).
- Copy message.
- Copy message link.
- Save for later.
- Pin/unpin.
- Forward.
- Create task from message.

Threads should have their own reply counts and notification behavior. Users should be able to follow or unfollow threads without receiving unnecessary notifications.

## 5. Media-Aware Communication (High Priority)

This is one of Codec Studio's most important differentiators.

Messages should be able to reference existing project resources rather than requiring users to repeatedly upload or describe everything.

Support the following references:

### A. Video References
- Share a video from a project.
- Share a specific video version.
- Link directly to a timestamp.
- Link to a time range.
- Open the referenced video at the correct playback position.
- Display a video preview card inside the conversation.

Example:

"Please check the transition between 00:32 and 00:39."

The message should be able to include a clickable video reference that opens the exact version and timestamp.

### B. Asset References
Allow users to share existing:
- Video files.
- Images.
- Audio files.
- Documents.
- Thumbnails.
- Brand assets.
- Other project resources.

Reuse the existing project asset storage and permission system. Avoid duplicating files unnecessarily.

### C. Task References
Display contextual task cards inside conversations containing:
- Task title.
- Assignee.
- Status.
- Due date.
- Project.
- Link to task details.

### D. Approval References
Allow sharing an approval request and its status inside chat.

The chat message should link to the actual approval record rather than becoming an approval itself.

### E. Review Comment References
Allow users to share existing video-review comments within conversations.

Preserve:
- Video reference.
- Version.
- Timestamp.
- Comment author.
- Comment content.

## 6. Chat-to-Task Integration (High Priority)

Allow users to convert messages into tasks without manually rewriting the original discussion.

Example:

Message:
"The background music needs to be reduced from 00:25 to 00:45."

Action:
Create Task from Message.

Automatically populate:
- Task title and description.
- Original message reference.
- Project reference.
- Message sender.
- Video/version reference, if available.
- Timestamp or time range, if available.

The task creator can then assign an editor, add a due date, and confirm creation.

Important:
- Preserve the original message.
- Maintain a link between the task and conversation.
- Show task creation activity in the conversation.
- Allow users to navigate from the task back to the original discussion.

This integration should work with the existing task management system.

## 7. Notifications and Inbox

Create a centralized notification experience.

### Notification Categories
- Direct messages.
- @ Mentions.
- Thread replies.
- New project messages.
- Message reactions (configurable).
- Task assignments generated from conversations.
- Important project announcements.
- Approval-related updates.
- Follow-up reminders.

### Notification Actions
- Mark as read/unread.
- Mark all as read.
- Open conversation.
- Mute conversation.
- Follow/unfollow thread.
- Save notification for later.

### Notification Preferences
Allow users to configure:
- All messages.
- Mentions and direct messages only.
- Important updates only.
- Muted conversations.
- Email notification preferences.
- Email digests.
- Quiet hours.

Avoid sending an email for every ordinary message or reaction.

Real-time in-app notifications should be the default.

## 8. Search and Message Organization

As project conversations grow, finding previous discussions must remain easy.

Implement global chat search and project-specific search.

### Search Filters
- Search message content.
- Search by sender.
- Search by project.
- Search by conversation.
- Search by date range.
- Search messages containing attachments.
- Search messages containing links or references.

Example:

Search: "thumbnail"  
Project: Nike Campaign  
Sender: Rahul

Display matching messages with:
- Conversation name.
- Sender.
- Date and time.
- Relevant message content.
- Thread context.
- Linked files or resources.

Also implement:
- Saved messages.
- Pinned messages.
- Important project announcements.
- Copyable links to individual messages.

Search results must always respect tenant and conversation permissions.

## 9. Client Communication Experience

The client interface should be considerably simpler than the internal agency interface.

### Client Capabilities
- Communicate with the assigned project team.
- Send and receive messages.
- Upload files and references.
- Share feedback.
- Reference video timestamps.
- Receive project updates.
- View relevant task and delivery information.
- Receive approval notifications.
- Access previous project conversations permitted to them.

### Agency Capabilities
- Manage client conversation participants.
- Share selected project updates.
- Communicate internally without client visibility.
- Send delivery and review notifications.
- Track unanswered client questions.
- Maintain a complete project communication history.

Important security rule: Having access to a review link must not automatically grant access to project chat. Review permissions and conversation membership must be separate.

## 10. Advanced Features and Differentiators

Implement these after the core messaging experience is stable.

### A. AI Conversation Summaries

Summarize long project conversations.

Example:

"Nike Campaign — Summary since your last visit"

- Client requested two changes.
- Rahul uploaded Version 3.
- Music correction task was created.
- Thumbnail selection is pending.
- Final approval is still awaited.

Allow users to generate a summary for:
- A conversation.
- A thread.
- A project.
- Discussions since their last visit.

### B. AI Action-Item Extraction

Detect actionable requests within conversations.

Example:

"We need to change the ending and add the updated logo."

AI suggests:
1. Change the ending sequence.
2. Add the updated logo.

Users must review and confirm before creating tasks. Never silently assign tasks or change project statuses.

### C. Project Decision Log

Allow authorized users to mark important messages as decisions.

Example:
- Approved background music: Track B.
- Final aspect ratio: 16:9.
- Delivery format: MP4.
- Approved introduction: Version 2.

Display these decisions in a dedicated project section.

This will help new editors and project managers understand previously agreed decisions without reading thousands of messages.

### D. Client Update Generator

Generate client-friendly updates using authorized project activity.

Example internal activity:
- Initial cut completed.
- Audio correction pending.
- Thumbnail ready.

Suggested message:

"The first video cut is ready. We are finalizing the audio adjustments, and the thumbnail is also prepared. We will share the updated preview shortly."

The project manager must review and send the message.

### E. Unanswered Questions and Follow-ups

Detect messages that explicitly request a response.

Allow users to:
- Mark a message as requiring a response.
- Set a follow-up reminder.
- Track whether a response was received.
- See overdue follow-ups.

Do not automatically interpret every question mark as a required follow-up.

### F. Voice and Video Messages

Allow users to share short audio messages and recorded screen explanations.

Useful for:
- Explaining complicated editing instructions.
- Demonstrating visual corrections.
- Reviewing a timeline.
- Explaining creative decisions.

### G. Live Review Rooms

Future advanced feature:
- Shared video playback.
- Synchronized playback controls.
- Shared timestamps.
- Live discussion.
- Optional audio communication.
- Session summaries.

This should be a later feature, not part of the initial chat implementation.

## 11. Recommended Chat Interface

Use a modern three-column layout.

### Left Sidebar — Conversations
- Inbox.
- Mentions.
- Saved messages.
- Project conversations.
- Team Chat and Client Chat under each project.
- Direct messages.
- Group conversations.
- Search and create conversation controls.

### Middle Panel — Conversation
- Conversation name and details.
- Participant information.
- Message history.
- Threaded replies.
- Rich-text composer.
- Attachments.
- Mentions.
- Reactions.
- Message action menus.

### Right Sidebar — Project Context

Make the panel collapsible.

Show:
- Project information.
- Project members.
- Related video versions.
- Recent assets.
- Active tasks.
- Pending approvals.
- Pinned messages.
- Important decisions.

The chat should also be accessible from within a project's workspace without forcing users to lose their project context.

Design inspiration:
- Slack for communication organization.
- Linear for visual simplicity and interactions.
- Frame.io for video-related collaboration.

Avoid making the interface look like a generic messaging clone. Use a clean, professional agency-oriented visual language consistent with the existing Codec Studio application.

## 12. Data Model Considerations

Adapt the following entities to the existing database architecture rather than duplicating existing concepts.

| Entity | Responsibility |
|---|---|
| conversations | Project channels, direct messages and group messages |
| conversation_members | Participants, roles and membership settings |
| messages | Message content, sender and thread relationships |
| message_attachments | References to uploaded files or assets |
| message_reactions | Emoji reactions |
| message_mentions | Mentioned users |
| message_read_states | Per-user read and unread tracking |
| message_references | Links to tasks, assets, video versions and timestamps |
| saved_messages | User-specific saved messages |
| notifications | Notification records and read status |
| conversation_settings | Muting and notification preferences |
| message_follow_ups | Follow-up reminders and their status |
| project_decisions | Confirmed decisions linked to conversations |

Suggested message metadata:
- `id`
- `conversation_id`
- `sender_id`
- `content`
- `content_type`
- `parent_message_id`
- `created_at`
- `edited_at`
- `deleted_at`

Use structured references for linked resources instead of embedding fragile URLs in message content.

All relevant records must be correctly scoped to the agency/workspace and authorized project.

## 13. Security and Permission Requirements

These requirements are non-negotiable.

1. Strict multi-tenant isolation.
2. Enforce conversation membership on every read and write.
3. Clients must never access internal team conversations.
4. Project membership must not automatically grant access to unrelated DMs.
5. Validate permissions on attachments and media references.
6. Validate access before broadcasting real-time events.
7. Search results must respect the same permissions as direct conversation access.
8. Notification content must not leak messages to unauthorized recipients.
9. Deleted and edited messages must be handled consistently.
10. Maintain appropriate audit history for important actions.
11. Protect against unauthorized WebSocket subscriptions.
12. Use secure file access and signed URLs where appropriate.

Do not rely on frontend visibility controls for security. All permissions must be enforced server-side.

## 14. Implementation Roadmap

### Phase 1 — Core Communication (Build First)

- Project Team Chat.
- Project Client Chat.
- One-to-one DMs.
- Group DMs.
- Real-time messaging.
- Threaded replies.
- Rich-text composer.
- File attachments.
- Image and video previews.
- Mentions.
- Emoji reactions.
- Message edit/delete.
- Typing indicators.
- Unread/read states.
- Basic in-app notifications.
- Conversation search.
- Pinned messages.
- Saved messages.
- Strict tenant and project permissions.

### Phase 2 — Project-Aware Communication

- Message-to-task conversion.
- Task references.
- Video and version references.
- Timestamp-linked messages.
- Review comment references.
- Approval references.
- Global search improvements.
- Advanced notification preferences.
- Email notifications and digests.
- Follow-up reminders.
- Project announcements.
- Project context sidebar.
- Client communication improvements.

### Phase 3 — Intelligent Collaboration

- AI conversation summaries.
- AI action-item extraction.
- Project decision log.
- Unanswered-question tracking.
- Client update generator.
- Voice and video messages.
- AI-assisted project activity summaries.

### Phase 4 — Advanced Collaboration

- Live synchronized review rooms.
- Screen sharing.
- Audio/video calls.
- Advanced communication automations.
- Third-party collaboration integrations.
- Communication analytics.

## 15. Development and Acceptance Criteria

Before considering the chat system complete, verify the following:

### Functional Tests
- Messages are delivered in real time.
- Threads and replies work correctly.
- Mentions generate appropriate notifications.
- Read/unread states are maintained per user.
- Attachments can be viewed and downloaded by authorized participants.
- Message search returns correct results.
- Edits and deletions behave consistently.
- Tasks created from messages preserve their original context.
- Video references open the correct version and timestamp.

### Permission Tests
- A client cannot access Team Chat through API or WebSocket.
- A client cannot access another client's conversation.
- A user cannot access another agency's messages.
- Unauthorized users cannot retrieve private attachments.
- Search cannot reveal messages from inaccessible conversations.
- Notifications cannot expose unauthorized message content.

### Reliability Tests
- Reconnection works after network interruption.
- Duplicate messages are prevented.
- Message ordering remains consistent.
- Unread counts remain accurate.
- Real-time events reach only authorized participants.
- Concurrent edits and deletions are handled correctly.

## 16. Features to Avoid in the Initial Release

Do not unnecessarily expand the project into a complete Slack replacement.

Avoid initially:
- Public community channels.
- Complex channel hierarchies.
- Advanced conferencing.
- Custom bot ecosystems.
- Elaborate user status systems.
- Excessive administrative settings.
- Complicated notification rules.
- AI agents that automatically modify project data without user confirmation.

Prioritize project communication, media context, task integration, client isolation, and reliability.

## 17. Final Product Direction

Codec Studio Chat should become the communication backbone of the agency workspace.

The experience should allow:

- Agency members to coordinate privately.
- Clients to communicate with their assigned project teams.
- Editors to receive precise video-related instructions.
- Project managers to convert discussions into tasks.
- Teams to preserve important decisions.
- Users to find any previous conversation quickly.
- AI to summarize project discussions and help identify outstanding work.

**The five most important differentiators are:**

1. Video-aware conversations with version and timestamp references.
2. Message-to-task conversion with preserved context.
3. Strictly separated internal and client communication.
4. AI-powered summaries and action-item extraction.
5. A searchable project decision history.

**Final guiding principle:** Do not just build a chat feature where people exchange messages. Build a communication system where every conversation can contribute to the successful delivery of a video project.
