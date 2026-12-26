# Investigation: can the canvas hold 2,000 items

- **Branch:** `web/canvas-spike`, base `origin/main` at `167ea95669a9b2ed6f3bb54054ce08697e67dfed`
- **Question:** the stop rule of [`CANVAS-MODE-PLAN.md`](../CANVAS-MODE-PLAN.md) §2, before any screen of `P5-B` is built.
- **Library:** `@xyflow/react` 13.1.0, MIT, pinned exactly. Its small attribution is kept.
- **Data:** made up in the browser. No API, worker, storage or database was used.

## Verdict: STOP

**The board of §2 (2,000 items, 400 of them with posters) does not pan at a steady rate when it is zoomed far out.** At 10 % zoom about 1,260 cards are on screen at once. On this laptop that gives **27 fps on battery** and 48 to 56 fps plugged in. The limit is 45. With the processor slowed to two thirds it gives 37.

Everything else passed:

- The same board at 25 % zoom and above: 50 fps or more on battery, 60 plugged in.
- The board of 300 items and 400 arrows: 55 fps or more at every zoom, on battery too.
- One video at most, no media request before a click, keyboard, touch, target size and memory.

So this is a limit on how much may be on screen at once, not a failure of the library or of the cards. No remedy was built. §6 lists them; choosing one is a person's decision.

## 1. Stop rule, line by line

| Threshold | From | Result | |
|---|---|---|---|
| 2,000 items, 400 with posters, pan and zoom at a steady rate | plan §2 | 27.3 fps at 10 % zoom on battery; 47.8 to 55.5 plugged in, with 8 to 24 % of frames late | **fail** |
| `onlyRenderVisibleElements` confirmed | plan §2 | needed: without it 18 fps at 100 % zoom, 60 with it (both on battery) | pass |
| One video at a time | plan §2, task | 1 at most, over three cards played in turn | pass |
| 300 items, 400 arrows at 45 fps or more | task | lowest 54.8 on battery, 60 plugged in | pass |
| No media request before a click | task | 0; 3 after three were played | pass |
| Focus and arrow keys between items | task | §4 | pass |
| Pinch and pan at 390px | task | 60 fps each, touch emulated | pass |
| Memory growth under 100 MB over a minute of panning | task | 43 to 53 MB for the process, 1.6 to 2.2 MB of JavaScript | pass |
| About 60 posters mounted at most | plan §8 | 40 on the large board, 54 on the small one; above 60 the cards go flat | pass |
| Memory returns after panning across and back | plan §8 | measured after a garbage collection, not after a wait: JavaScript returns, the rest of the process was not followed | **not shown** |

The plan gives no number for "steady". The task's 45 fps is used for it.

## 2. How it was measured

- **Laptop:** HP Victus 15, Ryzen 5 5600H, 16 GB, Windows 11, 1920x1080 at 60 Hz. Chrome drew on the integrated AMD Radeon, in a window of 1426x788 at a pixel ratio of 1.25.
- **Browser:** Chrome with a new, empty profile, driven over its own debugging protocol. The browser itself made the wheel, pinch and touch gestures.
- **Build:** a production bundle. The dev route is a 404 there, so the gate was taken out of the working copy for the measurement, put back afterwards and never committed.
- **Session:** `proxy.ts` sends visitors without a session cookie to sign-in. The test browser had a cookie with the value `placeholder`. It is no session and signs nobody in.
- **What is counted:** `fps` is painted frames per second while the gestures run. "Late" is a frame that took more than 22 ms. "Moved" is how often per second the board really changed place, which is lower than fps because gestures pause when they turn round.

The first pass ran on battery and the later ones plugged in; Windows recorded the change of power source between them. That was not planned. It turned out to be the most useful finding, because the same bundle size and board differ by a factor of two.

## 3. Frame rates

The highest number of cards and of posters on the page is in brackets.

### 2,000 items, 400 posters, 400 arrows

| | Battery (`f5b6434`) | Plugged in (`62e62ae`) | Battery, culling off |
|---|---|---|---|
| Pan at 100 % | 60 (21 / 5) | 60 | 18.5 (2,000 / 400) |
| Pan at 50 % | 59.8 (60 / 12) | 60 | 18.3 |
| Pan at 27 % | 50.3 (188 / 40) | 60 | 17.3 |
| **Pan at 10 %** | **27.3 (1,260 / 0)** | **47.8**, then 54.2, 53.0, 51.4, 52.3, 55.5 | 41.9 |
| Zoom 100 to 25 % | 59.7 | 60 | 20.7 |
| Zoom 40 to 10 % | 59.1 | 60 | 21.0 |

At 10 %, in more detail:

| | fps | Late frames | 95th percentile | Moved per second |
|---|---|---|---|---|
| Battery | 27.3 | not kept | 83.4 ms | 10.7 |
| Plugged in, whole pass | 47.8 | 24 % | 33.4 ms | 29.1 |
| Plugged in, five runs of this alone | 51.4 to 55.5 | 8 to 17 % | 33.3 to 33.4 ms | 32.8 to 36.7 |
| Plugged in, processor 1.5 times slower | 37.1 | 44 % | 50 ms | 20.5 |
| Plugged in, processor 2 times slower | 30.2 | 48 % | 66.7 ms | 16.2 |
| For comparison: 300 items, 2 times slower | 60 | 0 | 16.8 ms | 43.6 |

### 300 items, 120 posters, 400 arrows

| | Battery | Plugged in |
|---|---|---|
| Pan at 100 % | 59.9 (22 / 10) | 60 |
| Pan at 50 % | 59.6 (60 / 24) | 60 |
| Pan at 27 % | 56.9 (191 / 0) | 60 |
| Pan at 10 % | 59.8 (300 / 0) | 60 |
| Zoom 100 to 25 % | 60 | 60 |
| Zoom 40 to 10 % | 54.8 (128 / 54) | 60 |

### Memory over a minute of panning

| | JavaScript | Process | Nodes on the page |
|---|---|---|---|
| 2,000 items, battery | 8.6 to 10.2 MB | 47 to 90 MB | 463 to 1,248 |
| 2,000 items, plugged in | 8.5 to 10.2 MB | 49 to 92 MB | 463 to 1,248 |
| 300 items, battery | 7.2 to 9.3 MB | 46 to 94 MB | not kept |
| 300 items, plugged in | 7.2 to 9.4 MB | 46 to 99 MB | 523 to 1,572 |

The minute ends at 50 % zoom and starts at a closer one, so part of the growth is that more cards are on screen.

## 4. Keyboard, touch and requests, in the real browser

- Tab, Shift+Tab, the arrows, Home and End land on the expected item. The focus ring is solid and in view. Escape stops a video, and a second Escape leaves to the toolbar.
- At 390px the list comes first and the board is one press away, to look at only. One finger pans, also when it starts on a card, and starts no video. Two fingers zoom the board and not the page. A tap on Play starts one video.
- No button or link is under 44px on the board, on the list or on the phone.
- A video stops when its card leaves the screen.
- The page asked the server for itself, its scripts and `/api/auth/get-session`. The last comes from the providers of the root layout, on every page, not from the canvas.

## 5. What only the real browser showed

Each was fixed after a test that failed.

1. Arrows disappeared once the cards had been measured. The library needs its `Handle` elements on the page as well as the positions we give it.
2. The focus fell back to the page after a click on Play, because the button is replaced by the player.
3. "Show everything" did nothing with culling on. The library waits for cards that it does not draw.
4. Cards that were a few pixels out of line were read in the wrong order.
5. Play could not be pressed on a board that is only to look at. The library turns the pointer off in every card that cannot be moved.
6. The attribution was a target of 15px.

## 6. Ways on (none was built)

| | What | For | Against |
|---|---|---|---|
| A | **Do not zoom out so far:** a higher minimum zoom, about 25 %, on large boards | smallest change; everything at 25 % and above passed on battery | "Show everything" cannot show 2,000 items at once |
| B | **Fewer items on a board:** lower the limit of 2,000 in plan §4 | simple and honest; 300 passed in every state | the limit between 300 and 2,000 has still to be measured |
| C | **One drawing instead of cards** below 25 %: all blocks on a single `<canvas>` | takes the cause away | a second way of drawing, and focus and names for screen readers must be kept beside it |
| D | **Groups when far out:** one block per group of items | useful to read as well | needs a rule for what belongs together |
| E | **Accept it as it is** | plugged in it stays above 45 | on battery it does not, and slower laptops have no reserve |

Culling off when far out is not one of them: 41.9 fps on battery is still under the limit, and it is far worse at every other zoom.

**Recommended:** A, and B if a real project ever comes near the limit. Under A, `P5-B` can use what is here as it stands. A needs one more run of the 10 % row, at the new minimum.

## 7. For `P5-B`, once a way on is chosen

- `canvas-board.tsx` is the only file that imports the library. `canvas-view.tsx` loads it with `next/dynamic`, so no other page carries it. `canvas-imports.test.ts` holds both.
- `RequestPlayback` in `player.tsx` is where HLS and the authorized address go in. The player, the list, the reading order and the keys know nothing of the made-up data in `spike/`.
- `spike/` and `app/dev/canvas-spike/` can be deleted together.
- Plan §2 asks for the version in the pnpm catalogue. The repository has no catalogue and its workspace file was out of scope, so the exact version is in `apps/web/package.json`.
- Not built: making arrows, deleting and undo, selecting several, names on arrows, groups.

## 8. Not measured

- Safari, Firefox, a real phone, a real trackpad and a screen reader.
- Real videos over HLS and real posters from storage. The clip is 1.7 KB and in memory.
- Dragging a card on the large board.
- Boards between 300 and 2,000 items.
- `62e62ae` and later on battery. Between it and `f5b6434` the board changed in styles, one class and one button.
- The last code commit, `1d74828`, changes how "Show everything" asks for the bounds. It was checked in the browser on the development server with 300 items; the large passes were not repeated.
