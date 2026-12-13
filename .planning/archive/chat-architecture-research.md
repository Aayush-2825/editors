# Codec Studio Chat Architecture Research

## Open-Source Projects Studied

### A. Rediscord
- Repository: https://github.com/igorm84/rediscord
- Framework: React with mock data
- License: Unknown - needs verification
- Assessment: Good visual reference for Discord-style layout, uses mock data

### B. Stoat / Revolt
- Repository: https://github.com/stoatchat/for-web
- Framework: SolidJS
- License: AGPL-3.0 - NOT compatible with Codec Studio's model
- Assessment: Strong architecture reference but code cannot be reused due to license

### C. FreedomTalk
- Repository: https://github.com/notdezzi/freedomtalk
- Framework: Next.js
- Stack: Next.js + Fastify + Socket.IO (matches Codec Studio stack)
- License: Needs verification
- Assessment: Best technical fit for architecture patterns

### D. Chat Systems
- Repository: https://github.com/petar-basic/chat-systems
- Framework: React
- Orientation: Slack-oriented
- License: Needs verification
- Assessment: Supplementary reference for threads, search, reactions

## Chosen Approach

**Adapt UI patterns from multiple references, build on existing Codec Studio backend**

Reasons:
1. Backend already exists with channels, messages, reactions, threads, permissions, Socket.IO
2. No license conflicts - implement UI patterns independently
3. Architecture alignment with existing Socket.IO events and API routes
4. Agency-specific needs (project-aware, client/internal separation)

### UI Layout
- Navigation rail, channel sidebar, main conversation area, collapsible right panel, user presence panel
- Dark-first using Codec Studio tokens (#0A0A0C, #121216)
- Graphite/dark neutral surfaces, proper contrast
- Spacing scale: 4, 8, 12, 16, 24, 32 px

### Features
1. Channel navigation with unread/mention indicators
2. Rich messaging (text, markdown, emoji reactions)
3. Threaded replies (existing threadParentId infrastructure)
4. File attachments with previews (existing storage)
5. Mentions with autocomplete
6. Message editing, pinning, deletion
7. Search within channels
8. Quick conversation navigation
9. Real-time typing and presence
10. Project-aware discussions
11. Message-to-task workflow
12. Strong client/internal separation

### License Decisions
- No code from AGPL-3.0 projects
- UI patterns reimplemented from inspiration
- All backend integration uses existing Codec Studio APIs