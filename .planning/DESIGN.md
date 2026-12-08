# Codec Studio: Design Priorities and Page Layouts

P1 = act now, P2 = current work, P3 = reference. A number in brackets is the phase in which a feature arrives.

This file decides priority and placement. The Step 2 page inventory decides current data sources. Never show features from a later phase, fake data or "coming soon" blocks.

## Decisions

- Name: "Codec Studio" on sign-in and platform admin; the agency's workspace name inside its workspace.
- Tips, rates and payout settlement are `agency_owner` only. `platform_admin` sees no agency payouts.
- Scriptwriters can upload scripts, references and cuts, and delete only their own.
- Client downloads are off unless enabled for that video.
- All team roles get Customize Dashboard as a small icon button, limited to blocks their role may use.

## Home screens

| Role | Question it answers | P1 | P2 | P3 |
| --- | --- | --- | --- | --- |
| Agency owner | What is blocked or waiting on me? | Payout requests, overdue work, inactive editors, billing problems (7) | Team workload, items in review | Storage, activity, upload cadence, CSV export |
| Project manager | What will miss its deadline? | Overdue and due soon, inactive editors, client change requests | Review queue, team workload | Storage, activity, CSV export |
| Editor | What do I work on next? | Clips needing revision, next deadline | My tasks, assigned projects, amount owed | Upload cadence, payout history |
| Scriptwriter | What do I write next? | Next deadline, script change requests (6) | My tasks, assigned projects, draft scripts (6) | Delivery cadence |
| Client | What needs my approval? | Videos waiting for approval | Project progress, upcoming deliveries | Approved and delivered history |
| Platform admin | Which agency needs help? | Suspended or read-only workspaces, unpaid setup fees | All workspaces, create workspace | Quotas, audit log |

## Page priorities

| Page | P1 | P2 | P3 |
| --- | --- | --- | --- |
| Projects | Late or at-risk projects | Project cards with progress | Filters, archived |
| Project | Tasks needing action | Board, list, videos, files | Project settings |
| Video review | Player, approve or request changes | Comments, drawing, versions | Download, share |
| Payouts (owner) | Pending requests | Balances, send tip | Rates, history |
| Payouts (editor) | Amount owed, request payout | Pending requests | Ledger |
| Team | Pending invites | Members and roles | Removed members |
| Chat (5) | Unread mentions | Current conversation | Channel details |
| Script (6) | The document | Comments, approval | Version history |
| Billing (7) | Overdue invoice or limit | Storage used | Past invoices |

## Layouts

### Team app frame

Left icon rail: Home, Projects, Payouts, Team (only what the role may open). Chat and Scripts join the rail in phases 5 and 6.
Top bar: workspace / page on the left; notifications and account on the right. Search joins in phase 5.

### Editor and scriptwriter home

```text
+--------------------------------+------------------+
| HERO: next item to fix         | Next deadline    |
| [thumbnail] name, feedback     +------------------+
| [ Open revision ]              | Amount owed      |
+--------------------------------+------------------+
| My tasks (list)                | Assigned projects|
+--------------------------------+------------------+
| Upload cadence (small)                            |
+---------------------------------------------------+
```

Scriptwriter: the hero shows the next assigned task; no amount owed.

### Owner and PM home

```text
+--------------------------------+------------------+
| HERO: most urgent queue        | Overdue          |
| 3 rows with an action each     +------------------+
|                                | Inactive editors |
+--------------------------------+------------------+
| Team workload table            | Review queue     |
+--------------------------------+------------------+
| Storage        | Activity      | Upload cadence   |
+----------------+---------------+------------------+
```

The owner's hero starts with payout requests. The PM's starts with overdue work.

### Client portal

```text
+---------------------------------------------------+
| Agency name                                    Me |
+---------------------------------------------------+
| [ large video thumbnail ]   Title, due date       |
|                             [ Watch & Review ]    |
+---------------------------------------------------+
| Other videos waiting (thumbnail row)              |
+---------------------------------------------------+
| Project progress (one bar per project)            |
+---------------------------------------------------+
| Approved and delivered                            |
+---------------------------------------------------+
```

One Watch & Review button for the featured video. No repeated count tiles.

### Video review

```text
+------------------------------------+--------------+
|             PLAYER                 | Comments     |
| timeline with comment markers      | by timecode  |
| versions      [Changes] [Approve]  | write...     |
+------------------------------------+--------------+
```

### Other pages

- Projects: title, filter, New button; late items first. Project tabs: Board, List, Videos, Files.
- Payouts (owner): pending requests, balances with Tip, rates and history.
- Payouts (editor): owed now with Request, pending requests, ledger.
- Team: pending invites, members with role, Invite button.
- Platform admin: problem workspaces, then the full workspace table.

### Mobile

One column in priority order, hero first. Small numbers sit two per row. Bottom bar: Home, Projects, Payouts, More (only what the role may open); Chat joins in phase 5.

## Design rules

| Element | Rule |
| --- | --- |
| Colors | Near-black page, charcoal cards. Orange-red urgent, yellow main action, green approved or paid, white neutral. Add a label or icon |
| Hero | One per page. Calm charcoal when nothing needs action |
| Spacing | 4, 8, 12, 16, 24, 32 px only. 24 between sections, 16 between cards, 8 under headings |
| Cards | Same padding, radius and border everywhere. No border inside a border |
| Text | Three levels: large numbers and titles, normal content, small muted details |
| Charts | Only with real data that helps a decision. No chart inside a hero |
| Wording | No internal or marketing labels |
| States | Every block has loading, empty and error versions |
| Access | Hide what a role cannot use, and block it in the API too |
