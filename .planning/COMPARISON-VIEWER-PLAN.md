# Comparison viewer plan: two versions of one video

Planning only. Base: `origin/main` at `fa82f8632d38c028751189d6a646b66ae1d2ac78`. The plan PR is `phase-3/p7-plans`.

`MASTER-EXECUTION-PLAN.md` decides phases, PR grouping, branches, migration numbers and, in its §5, the lock order. **Where this text disagrees with it, it wins.** This plan is built in **P7-A, window W5**, and starts only when it is approved. Nothing before P7 depends on it.

Everything in §1 comes from reading the code at the base SHA. Nothing was run. What needs a real browser to be known is marked **(to measure)**.

**In one paragraph.** A person who can already open two versions of one video may look at them together: side by side, or on one stage with a wipe slider or an A/B switch, at the same frame number. The viewer is a **screen**, not a new object: no table, no action, no endpoint, no lock. Each version is read, authorized and signed on its own, through the routes that already exist. Notes and drawings stay on the version they were made on.

---

## 0. Scope

**In**

- Two versions of the same deliverable: side by side, wipe slider, A/B switch.
- One transport, one playhead by frame number, one sound source.
- Notes and drawings per side; writing to a side that is named on screen.
- Staff page, client portal, share link in review mode; 390px.
- Refreshing the signed playlist while a player stays open (§5.3), which two players need more than one.

**Not in**

| Left out | Why |
|---|---|
| Comparing different videos, or a raw file with a version | Invariant 4: a review is of a deliverable's versions. A raw file has no review and no frames to agree on |
| Comparing scripts or storyboards | P4-B has its own comparison of script versions (SCRIPTS-V2 §7) |
| More than two versions at once | two streams are already the performance question (§8) |
| Moving, copying or carrying notes to a newer version | D8 and FUTURE_REVIEW_PRO R3 (after launch) |
| A joined video file, a joined URL, a server-side render | would be a second copy of the media, with its own access rules |
| Aligning two cuts whose edit differs (offset, markers, scene matching) | see Q4 |
| A "difference" picture | see Q5 |
| Deciding on both versions at once | a decision belongs to one version and its open request |

---

## 1. Current state

### What exists

| File | What it does | Verdict |
|---|---|---|
| `apps/api/src/routes/videos.ts` (version GET) | staff: the version with `_perm`, all live versions of the deliverable, open request, decisions. Client: the projection of the visible versions only | Reuse, once per side |
| same file (`GET …/versions/:versionId/comments`) | paged notes of one version; a client reading them notes an opening | Reuse, once per side |
| same file (`GET …/hls/master.m3u8`, `…/hls/:variantName`) | authorizes `view` on that version, rewrites the playlist, signs each segment | Reuse, once per side |
| `apps/api/src/routes/share-links.ts` (`GET /share/:token`, `…/hls/:versionId/*`) | every visible version in the link's scope with its client notes; playlists check the link, the session and the version | Reuse |
| `apps/api/src/lib/external-media.ts` | the only way anything reaches a client or guest; notes `versions.external_opened_at` first | Reuse, untouched |
| `packages/authz/src/load/views/external.ts`, `rules/visibility.ts` | visible, not archived, not trashed, inside the grant or link scope | Reuse, no new rule |
| `packages/shared/src/timing.ts` | frame ↔ time with rational fps, clamp, proxy rate, timecode | Reuse; one new pure function (`sameRate`) |
| `apps/web/src/components/review/use-frame-clock.ts` | one element's clock in frames; measures the first frame's offset on every playback | Reuse twice, under one leader (§7.3) |
| `apps/web/src/components/review/review-player.tsx` | one `<video>` and one `Hls` | Extend: level cap, playlist refresh |
| `apps/web/src/components/review/use-player-keys.ts` | one listener on `window` | Reuse **once** per page |
| `apps/web/src/components/review/review-surface.tsx` | owns clock, keys, transport, composer and panel | Split: the shell stays, the stage becomes a part (§7.1) |
| `apps/web/src/components/ui/version-stack.tsx` | the versions, newest first | Extend with "Compare with…" beside it |
| `video_annotations` and `AnnotationView` | a drawing's frame, aspect ratio and elements in `0..1`; projected with its comment | Reuse (§9) |

### What is missing or wrong

1. **No comparison anywhere.** Two mounted `ReviewSurface`s would not do: both would listen to the same keys, both would play sound, and both would have a composer.
2. **A playlist is never refreshed.** Segments are signed for 15 minutes when the playlist is read, a finished playlist is read once, and the player listens to no hls.js error. ARCHITECTURE §9.4 says playback asks for the playlist again before it expires; nothing does. A video longer than 15 minutes, or one paused for a while, is expected to stop **(to measure)**. Comparing means pausing, so this must be fixed first (§5.3).
3. **`getQuantizedPresignTtl()` always answers 900 seconds** (`min(900, 900 + something positive)`), so it does not share URLs inside a window as its comment says. The 15-minute limit holds. Not changed here.
4. **The encoder's keyframe distance is about 4 seconds** (`gopSize = fps × 4`), while ARCHITECTURE §9.1 says 2. A seek may decode up to 4 seconds of video, twice when two are open. Measured in the spike (§8) before anyone proposes to re-encode.
5. **No quality cap.** Two half-width players would each be free to load 1080p.
6. **Reading a playlist does not note an opening.** Only the version, comments and share routes write `external_opened_at`. A comparison that loaded side B by its playlist alone would let a client read a video without the record that locks its notes (`COMMENT_SEEN`). §5.2 forbids it.
7. **Drawings:** the table and the projections are there; writing answers 422 `ANNOTATION_NOT_ACCEPTED` and the web draws nothing. The shared element schema is `.passthrough()`, so unknown keys would be stored and shown to a client if writing were simply switched on (§9.2).
8. **The browser test the rule asks for does not exist.** ARCHITECTURE §9.2 wants burned-in frame numbers checked in Chromium in CI. There is no Playwright in the repository; only the worker's timing tests exist. "Two frames compared at the same number" (MASTER, P7-A verification) needs it, unless the Gate 1 run of P3-B has brought it by then.

---

## 2. Which versions can be compared

Both of these, checked per version:

| Condition | If not |
|---|---|
| the same deliverable, and two different versions | the other one is not offered; a hand-written `compare=` is ignored with "That version can't be compared with this one." |
| not deleted, not trashed; for a client or guest also visible to them | it is not in the list they were given; asking for it answers 404 |
| `processing_status = ready` | listed, disabled, with "Still processing" or "Processing failed" |

- **Any review status may be compared**: draft, superseded, changes requested, approved. Comparing decides nothing (Invariant 4 is about what is *reviewed*, and no review is opened by looking).
- The list is the `versions` array the page already has. **No new query decides comparability.**
- The deliverable check is in the web, and that is enough: the server authorizes each version on its own, so a pair of two different videos would show a person only what they may already open one at a time.

**Default pair:** the page's version and the one just before it that this person can see. On v1 the button is not shown.

---

## 3. Data model

**None. This feature needs no migration, table, column or index.** Nothing about a comparison is stored; which two versions, which mode and which frame are in the URL.

If §9 (drawings) lands in the same window, its size check goes into P7-A's one migration (slot assigned at merge, 0031 planned in MASTER §2). It belongs to drawings, not to the viewer.

---

## 4. Authz and audience

**No new action, role, resource or matrix row.** "May compare" is `view` on both versions, asked twice.

| Who | May compare | What they receive for each side |
|---|---|---|
| Owner, manager | every live version | staff projection |
| Editor, scriptwriter with the project | every live version of its deliverables | staff projection |
| Task-scoped editor | versions of deliverables under their tasks; others answer 404 | staff projection |
| Client | versions visible to them, in their granted projects | `toClientView` |
| Guest, review link | visible versions in the link's scope, after the passcode if there is one | `toGuestView` |
| Guest, **presentation** link | **no**: that mode is the video alone (see Q2) | unchanged |
| Platform admin | no (D17) | — |

- **A side never borrows from the other.** Each side's notes, drawings, request, `_perm` and status come from its own answer. No code merges the two answers into one object; the components take `left` and `right`.
- **Staff see the side's audience.** If one version is visible to the client and the other is not, each side carries its own "Client can see this version" mark, so a manager who shows a screen in a call knows what they are showing.
- **A client learns nothing new.** Version numbers are shown today, gaps included (v1 and v3 tell a client that a v2 exists). The viewer shows the same numbers and never says "one version is hidden".
- **Read-only workspace:** comparing works; writing is disabled with the usual reason. Suspended: as today, nothing opens.

### If a version is hidden, or its request is cancelled

| What happens | What a client or guest sees |
|---|---|
| **The request on one side is cancelled** | nothing disappears. Cancelling does not hide a version (B3 Q2): it stays watchable and comparable. Its status goes back to what the projection says, and Approve and Request changes are gone |
| **Side B is hidden, trashed, deleted, or leaves the scope while open** | at the next read of B (window focus, playlist refresh, a note posted) the answer is 404. The page leaves the comparison, keeps side A, and says "That version is no longer available." It does not say why |
| **Side A, the page's own version, goes** | the page's own 404, as today |
| **The link is revoked or expires** | both sides end with the link's message. The page tells the two 404s apart by their code: `SHARE_LINK_NOT_FOUND` ends the page, any other ends side B |
| Segments already signed | keep working for at most 15 minutes. This is the rule for one video too (ARCHITECTURE §5.8); comparing does not lengthen it |
| **A newer version becomes ready** | nothing jumps. The version list offers it; the request on the old version closes as today and a late decision answers 409 `REQUEST_CLOSED` |

---

## 5. Endpoints

### 5.1 Routes

**No new route and no changed response.** The viewer calls, for each side:

| Reader | Version and list | Notes | Video |
|---|---|---|---|
| Staff, client | `GET /workspace/videos/versions/:versionId` | `GET …/:versionId/comments` | `GET …/:versionId/hls/master.m3u8`, `…/hls/:variantName` |
| Guest | `GET /share/:token`, paged by video (see below) | in the same answer | `GET /share/:token/hls/:versionId/…` |

**The share answer is a page, not the whole link.** `GET /share/:token` takes a page query and pages by video; all visible versions of one video are always on the same page. The shipped `readShare` reads every page before the guest page shows anything, and the viewer picks its pair from that full list, among the versions of one video. If loading page by page ever replaces it, the viewer must fetch the page that holds the chosen video first; a missing version then means "not loaded", not "not comparable".

Locks: none. `row_version`: not used. Writing a note uses `POST …/versions/:versionId/comments` (or the share route) with the **named side's** id, unchanged.

**Why no `GET /compare?a=&b=`:** it would need its own projection of two versions, its own leak suite and its own golden entry, to save one request.

### 5.2 Signed URLs for two videos

- **Each side is signed separately, after its own `authorize`.** There is no token for a pair, and no URL that names both.
- **Side B is loaded through its version route first, its playlist second.** For a client that is what writes `external_opened_at`; §1 item 6. A test holds it.
- URLs stay in the player. None is put in the address bar, storage, a log or an error report.

### 5.3 Refreshing a playlist

One change in `review-player.tsx`, used by every player:

1. Before 15 minutes have passed since the playlist was read (at 12 minutes), and also when a segment answers 403, load the master playlist again and return to the same frame, playing or paused as before.
2. The refresh asks the API, so a hidden version, a revoked link (both 404) or an expired one (410) ends there, within the existing 15 minutes.
3. If a refresh fails for the network, try again with growing pauses; then show the error state with "Try again".
4. In a comparison, one side's refresh pauses both; they continue together.

**If this is fixed earlier as a bug of the single player, this section only keeps point 4.** It is worth fixing earlier; it changes no contract.

### 5.4 Errors and fixed web copy

| Case | Copy |
|---|---|
| B answers 404 while open | "That version is no longer available." |
| `compare=` names something not comparable | "That version can't be compared with this one." |
| different frame rates | "These versions have different frame rates, so they play separately." |
| different picture shapes, wipe chosen | "The wipe needs two versions with the same picture shape." |
| two streams are too heavy (§8) | "Playing one version at a time on this device. Pause to compare a frame." |

No server message is shown.

---

## 6. Events, audit, notifications

None. Comparing is reading. Opening side B notes the same opening as a visit to its page; a download from a comparison is the existing download, audited as today.

---

## 7. Web

### 7.1 Structure

- `ReviewSurface` is split without changing its look: the shell (panel, composer, action row) and the **stage** (what is played). The first commit is this split alone, with the existing tests unchanged.
- `CompareStage` holds two `ReviewPlayer`s, one shared clock and one transport. The page has one key listener and one composer, as before.
- The code of the comparison is loaded when it is first opened.

### 7.2 Modes

| Mode | What it is | Notes |
|---|---|---|
| **Side by side** | older version left, newer right, each letterboxed on the neutral stage | default from 1024px |
| **Wipe** | both on one stage; a slider uncovers one over the other | the slider is a real range input: arrows move it, it says "62% of version 3" |
| **A/B** | one stage; a switch shows one or the other at the same frame | `B` key; default under 1024px |

Labels `Version 2` and `Version 3` stay on the picture in all modes, in words. Colour does not carry which is which.

URL on staff and portal pages: `/…/videos/[versionId]?compare=<versionId>&mode=side|wipe|ab&f=<frame>` (nuqs, as `f` and `c` today). A share page keeps the choice in the page, as it does today for the chosen version, so nothing is added to a guest's address. Versions in URLs are ids, never numbers (Invariant 2).

### 7.3 One playhead

- **The position is a frame number**, the source frame, the same thing a note stores.
- **One side leads**: the one with sound. The other follows. Each side keeps its own measured first-frame offset (`use-frame-clock` already does this).
- **Playing:** compare the two presented frames (`requestVideoFrameCallback`). Within 1 frame: nothing. Up to half a second: the follower runs 5% faster or slower until it agrees. More: the follower seeks. If either side waits for data, both wait.
- **Paused, stepping, or opening a note:** both seek to the same frame, and the timecode shows "Matching…" until both have presented it.
- **Without `requestVideoFrameCallback`:** the shipped `currentTime` fallback, corrected only when paused.
- **Different frame rates** (compared exactly, as fractions; 60000/2002 equals 30000/1001): **no synced playback**. Each side has its own play button and timecode, and the page says why. This is FUTURE_REVIEW_PRO R2's rule.
- **Different lengths:** one timeline, as long as the longer. The shorter stops on its last frame with "Version 2 ends here".
- **Sound from one side only.** The switch says "Sound: version 3". Default: the page's own version. Never both.
- The claim is **±1 frame** in Chromium (D16). The words "frame-accurate" are not used.

### 7.4 Notes and decisions

- The panel shows one side's notes at a time, with a two-way switch (`Version 3 · 4`, `Version 2 · 7`). It is the **active side**. Clicking a video also makes it active.
- The timeline carries the active side's markers. Opening a note moves both videos to its frame.
- The composer says where it writes: "Note on version 2 at 00:14:08". Its audience control follows that side's `_perm`. **Changing the active side with an unsent draft keeps the draft on the side it was begun on** and says so; it never moves with the switch.
- **Decisions are for the page's own version only.** The action row names it. To decide on the other one, open it. This keeps one primary action and makes it impossible to approve the wrong side.

### 7.5 390px

- **One stage, never two small players**: two halves of 390px are 195px each and show nothing.
- A/B is the default; wipe is offered; side by side is not.
- The switch and the slider handle are at least 44px. The slider does not take the page's vertical scroll.
- Stage, transport and the A/B switch are visible without scrolling; notes and the sticky composer follow, as today.
- Both videos `playsInline`; only one with sound. Whether an iPhone plays two at once well is **(to measure)** on a real phone; if not, the fallback of §8 applies.

### 7.6 States

| State | What is shown |
|---|---|
| Loading one side | its poster and a spinner; the transport waits for both |
| One side fails | that side: "This version couldn't be played" and "Try again"; the other can be watched alone |
| B no longer available | back to the single view with the message of §5.4 |
| Only one version visible | no Compare button (no dead control) |
| Read-only workspace | compare works; composer disabled with its reason |
| Processing | the version is in the list, disabled, with the reason |

---

## 8. Two streams: the spike and its stop rule

**The first commit of the window is a measurement, not a feature.** Two real versions of 1080p, 30 fps and 60 fps, 60 seconds each, on the owner's ordinary laptop in Chrome and Safari, and on one mid-range phone.

| Measured | Good enough |
|---|---|
| dropped frames while both play, 60 s | under 5% on each side |
| distance between the two sides while playing | 2 frames or less, 95% of the time |
| both on the same frame after a pause or a step | ±1 frame, within 1 second |
| memory after 10 changes of pair | returns to about where it began |

**Limits built in from the start:** `capLevelToPlayerSize` on, `maxBufferLength` lowered from 30 to 12 seconds per side, no preload of side B before Compare is pressed, both `Hls` instances destroyed on leaving.

**Stop rule, in order.** If the table is not met: (1) cap both sides at 720p while playing; (2) cap at 480p; (3) on that device play **one side at a time** and compare paused frames only, with the sentence of §5.4. Step 3 always works, because it is one stream. **No further engineering**: no WebCodecs, no rendered pair, no re-encoding of old videos. If step 3 is needed on the laptop, stop and report before building the modes.

If seeking is what fails, the 4-second keyframe distance (§1 item 4) is reported with the numbers. Changing the encoder affects storage and old videos and is its own decision.

---

## 9. Notes and drawings

Comparison is L-Must, drawings are L-Should. **The viewer is finished and reviewed first; it must not wait for drawings and must work without them.**

### 9.1 What the viewer gives drawings

- The stage draws one **overlay per side**, sized to the picture inside the letterbox, not to the box. In the wipe, a side's overlay is cut together with its picture.
- An overlay shows only drawings of **its own version**, at **their own frame** (paused, or with the note open). A drawing on v2 is never drawn over v3, in no mode: the picture under it is another one (D8).
- Coordinates are `0..1` of the frame, so a side can have any size.

### 9.2 What drawings must bring themselves

Listed here because no other plan has it; it is a part of W5, after the viewer.

- `annotation` on the **existing** comment POST stops being refused. A drawing belongs to a comment with a frame, takes that comment's frame and **audience**, and cannot be on a reply or a general note (422).
- **A strict element schema replaces `.passthrough()`** on the write path: only the known keys and shape types, numbers inside a small margin of `0..1`, at most 200 elements, 2,000 points each, 256 KB in all, with a database `CHECK` on the size. The aspect ratio is taken from the version, not from the request.
- What is stored is what a client can read, so an unknown key is refused, not dropped silently.
- Rendering never uses HTML from an element's text.
- Drawing is on one side at a time, the active one, with the comparison paused. At 390px drawings are shown but not made (see Q6).
- Excalidraw as MASTER A10 and DESIGN_SYSTEM §10 have it: loaded only when someone draws, trimmed options, no fork.

---

## 10. Test plan

Failing first; exact status codes.

### 10.1 Races, each forced in both orderings

The viewer takes no lock and writes nothing, so its races are between a reader and somebody else's change.

| Race | One order | The other |
|---|---|---|
| hide B × client loads B | hidden first: 404, no poster, no note, no opening recorded | loaded first: 200; the next playlist read is 404 |
| client opens B through a comparison × a manager moves B's client note back to the team | opened first: `COMMENT_SEEN` | moved first: the note is not in the client's answer |
| revoke the link × guest reads B's playlist | revoked first: 404 `SHARE_LINK_NOT_FOUND`, nothing signed | read first: signed for at most 15 minutes; the next read 404 |
| trash or delete B × a note posted on B | deleted first: 404 and no row | posted first: 201, and the note goes with its version |
| v4 becomes ready × a decision on v3 from an open comparison | ready first: 409 `REQUEST_CLOSED` | decided first: v3 keeps its result |
| *(web)* A is ready before B × B before A | nothing plays until both are | same |
| *(web)* the answer for the pair chosen first arrives after the one chosen last | the last choice stays | same |
| *(web)* the draft is sent while the active side changes | it goes to the side it was begun on | same |

The first five exist in part in the visibility, comment, share and review suites. W5 adds the missing orderings and does not repeat the others.

### 10.2 Tests

**API** (no new code, so these protect the use): for owner, manager, project editor, task-scoped editor, client, guest: each of two versions of one deliverable, one visible and one not, on version, comments, playlist and variant routes. With internal notes, an internal request and a drawing on the hidden side, **nothing in the client's or guest's answers about the visible side names or counts the hidden one** beyond today's version number.

**Pure functions:** `sameRate` (30000/1001 and 60000/2002 equal; 30/1 and 30000/1001 not; null never equal), clamping with two lengths, the follower's three zones and their borders.

**Web:** no Compare button with one visible version; default pair; `compare=` of another video ignored; one key press moves both once; one element with sound; note goes to the named side; draft stays; decision row only for the page's version; hidden B returns to the single view; different rates have no shared transport; modes at 390px; leaving destroys both players; presentation link has no Compare.

**Playlist refresh:** at 12 minutes with a fake clock; on a 403; same frame afterwards; 404 ends the side; a network failure does not end it.

**Browser, in Chromium** (needs §1 item 8): two files with burned-in frame numbers, one starting at an offset; seek to N and step, both show N ±1.

### 10.3 Mutation checks (scratch copy; each must turn a test red)

1. Drop `view` from the variant playlist route.
2. Load side B by its playlist without its version route.
3. Give the client page the staff `versions` list.
4. Post the note to the page's version instead of the active side.
5. Show side A's drawings on side B.
6. Compare rounded frame rates instead of fractions.
7. Leave sound on for both.
8. Mount the key listener once per side.
9. Offer Approve for the side that is not the page's version.
10. Keep B on screen after a 404.
11. *(drawings)* Put `.passthrough()` back.
12. *(drawings)* Show a drawing of a team note in the client projection.

### 10.4 Manual checklist (needs a browser)

1. Laptop: v2 and v3 side by side, play a minute, pause: the same frame number on both, and the same picture where the cut did not change.
2. Wipe over a colour change; A/B with `B`; step with `,` and `.`.
3. Write one note on each side; open v2 and v3 alone: each has its own.
4. As a client on a 390px phone: A/B, wipe, sound switch, one note.
5. While the client compares, hide v2 as the manager: the client is back on v3 within a refresh.
6. Cancel the request: both stay watchable, the buttons go.
7. Guest review link: compare. Presentation link: no button.
8. Leave a comparison paused for 20 minutes, then press play.
9. Keyboard and screen reader: mode, slider, side switch.
10. Two versions with different frame rates: the sentence, and two separate players.

### 10.5 Golden test

**No change expected.** Version GET, comments, share and review queue answer byte for byte as before; `annotations` is already in the recorded comments. If a response has to change to build this, that is a frozen contract: stop and report.

---

## 11. Windows, review points and size

Inside P7-A, after the billing review point. **MASTER's phase order and PRs do not change.**

| Window | Commits | Ends with |
|---|---|---|
| **W5a** | `web: measure two streams` (numbers in the PR, test page removed); `web: refresh a playlist before it expires`; `web: the stage apart from the review surface` | **review point:** the spike's numbers against §8, and which step of the stop rule applies |
| **W5b** | `shared: equal frame rates`; `web: one playhead for two videos`; `web: compare side by side`; `web: compare by wipe and switch` | green, staff page |
| **W5c** | `web: compare in the portal and on a review link`; `web: compare on a phone`; `test: hidden, revoked and cancelled while comparing` | **review point:** what a client and a guest receive (§4, §10.2, mutations 1 to 5) |
| **W5d** (L-Should) | `shared: strict drawing elements`; `api: a drawing with a comment`; `web: draw on a frame`; `web: drawings per side` | **review point:** the drawing's audience and its schema (mutations 11 and 12) |

These review points are additions to the two that MASTER §2 names for P7-A. They bind once this plan is approved; the P7-A description copies them.

**Effort split into PRs:** no PR of its own. W5a to W5c are about 9 commits and an estimated 2,000 lines without tests; W5d about 4 and 1,200. If P7-A passes its size cap, MASTER §2 splits it at a review point: **W5 moves whole**, with W4 into `phase-7/customisation-billing-2` or into a part of its own after it (BILLING-AUTOMATION-PLAN §14). It has no migration except the drawing check, which stays in part one.

**What can be dropped, in order:** W5d, then the wipe, then guests. Side by side for staff and A/B for clients is the least that meets the scope line.

---

## 12. Open questions for the client

Each can be answered with yes or no. The plan is built on the proposed answer if none comes.

| # | Question | Proposed |
|---|---|---|
| Q1 | May your clients compare versions themselves, and not only your team? | **Yes**, only versions they can already open |
| Q2 | On a presentation link (video only, no notes), should comparing stay switched off? | **Yes** |
| Q3 | If you hide a version while a client is comparing it, is it fine that they are only told "no longer available"? | **Yes** |
| Q4 | When a new cut has a longer intro, so the same moment is at another time, do you need to shift one side by hand? | **No** in the first release; both show the same frame number |
| Q5 | Do you need a "difference" picture that shows only what changed? | **No** in the first release |
| Q6 | Is it fine that on a phone drawings can be seen but not made? | **Yes** |
| Q7 | If a phone or an old laptop cannot play two videos smoothly, is it fine to play one at a time and compare paused frames? | **Yes** |
| Q8 | Should the older version always be on the left? | **Yes** |
| Q9 | Should approving be possible only for the version whose page is open, even while comparing? | **Yes** |

**Needs a yes from the owner of the documents, not from the client:** ARCHITECTURE §9.1 says a keyframe every 2 seconds and the encoder makes one about every 4. Correct the document, or the encoder? Proposed: decide with the spike's numbers.

---

## 13. Risks

- **Two decoders on weak devices** is the only thing that can break the feature. The spike comes first and the last step of the stop rule is always possible.
- **A wrong side** (note, approval) is the mistake a user would remember. Hence one named active side, a draft that does not move, and decisions on the page's version only.
- **Leaks** can come only from merging the two sides' data in the web. The two answers stay apart, and the server sends nothing it does not send today.
- **Splitting `ReviewSurface`** touches the staff page, the portal and the share page at once. It is its own commit with no visible change.

## 14. Deferred items

| Item | Where |
|---|---|
| Carrying notes over as a checklist | FUTURE_REVIEW_PRO R3, after launch |
| Shifting one side; difference picture | Q4, Q5; FUTURE_REVIEW_PRO R2 if asked for |
| `getQuantizedPresignTtl` does not quantize | PR description of this plan |
| Re-encoding with shorter keyframe distance | its own decision, with the spike's numbers |
| Compare inside the canvas (cards) | not planned; CANVAS-MODE allows one player for the whole board |
