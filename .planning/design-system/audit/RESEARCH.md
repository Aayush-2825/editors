# Placement research (OV0)

Read on 29 December 2026 (this session's date). Summaries in our own words; no third-party screenshots or assets were copied. "Vendor page" means the page was fetched and read; "search" means only a search-result summary of the page was seen, so treat it as weaker.

| Product | What sits where | Source | Page date |
|---|---|---|---|
| Linear | Board and list are one view toggle; columns scroll sideways; cards omit descriptions and `Space` peeks. Inbox opens a notification into the item with its properties beside it. 2026 refresh evened out header bars. | vendor: [board layout](https://linear.app/docs/board-layout), [inbox](https://linear.app/docs/inbox); search: [design refresh](https://linear.app/now/behind-the-latest-design-refresh), [2026-03-12 changelog](https://linear.app/changelog/2026-03-12-ui-refresh) | undated; 12 Mar 2026 |
| Frame.io | Three resizable, collapsible panels: navigation left, assets or player centre, details and comments right. Comment box sits under the play bar with a public/internal switch, timestamp toggle and drawing tool. Still images get zoom and a mini map. | vendor: [panels](https://help.frame.io/en/articles/9101032-panel-overview), [commenting](https://help.frame.io/en/articles/9105251-commenting-on-your-media) | 9 Sep 2026 |
| Milanote | Tools in a left bar, dragged onto the board; each board has an "unsorted" tray opened from the top right; comments are objects or markers on cards. | search: [unsorted notes](https://help.milanote.com/en/articles/111399-unsorted-notes), [comments](https://help.milanote.com/en/articles/10684379-comments) | undated |
| Miro | Board name top left, creation tools left with undo/redo under them, sharing top right, frames, zoom and minimap bottom right. | search: [help center](https://help.miro.com/hc/articles/20967864443410) (the toolbar article refused our fetch) | undated |
| FigJam | Toolbar floats at the bottom; no standing side panels; comment mode pins to the canvas and lists in a right sidebar. | search: [UI3 post](https://www.figma.com/blog/our-approach-to-designing-ui3/); vendor: [comments](https://help.figma.com/hc/en-us/articles/360039825314) | undated |
| Notion | Narrow centred page by default, per-page `Full width`; comments in the right margin or a pane with Open/Resolved. | search: [page style](https://notion.com/help/customize-and-style-your-content); vendor: [comments](https://www.notion.com/help/comments-mentions-and-reminders) | © 2026 |
| StudioBinder | Comments sidebar beside work; storyboard grid with adjustable columns and a "+ frame" tile; presentation mode plays one panel at a time. | search: [comments](https://www.studiobinder.com/blog/collaborate-with-comments/), [display storyboards](https://www.studiobinder.com/blog/how-to-display-storyboards) | undated |
| Boords | Board/shot-list tabs and Edit/Review switch in the header; right sidebar holds comments, script, images, activity; double-click opens the frame; animatic plays stored durations; share link has its own appearance settings. | vendor: [storyboard views](https://boords.com/docs/storyboard-views) | undated |

## Patterns by surface, and what we take

| Surface | What recurs | Our decision |
|---|---|---|
| Project page | navigation left, work centre, details right and collapsible (Frame.io); one view switch in the header (Linear) | tree · sections · one side panel; two header rows |
| Review page | player centre, comments right, composer under the picture or pinned in the panel, audience switch beside send (Frame.io) | keep composer pinned in the rail with the audience switch; details as a rail tab |
| Canvas | tools left (Miro, Milanote) or bottom (FigJam); zoom and map bottom right; objects dragged from a tray | left dock (bottom is taken by our tab bar below 1024, and FigJam's bottom bar draws complaints); assets drawer; minimap bottom right |
| Script editor | centred column with a width switch; comments in the margin or a pane (Notion) | centred reading column, width toggle, right rail |
| Storyboards | grid + right sidebar + one-at-a-time presentation + animatic (Boords, StudioBinder) | same shape, with what our data already holds |
| Home | no strong common pattern found | ordered columns from our own §6.1 |
| Tasks | sideways lanes, compact cards, peek (Linear) | already close; fix clipping, keep inspector |
| Chat | not researched: none of the eight is a chat product | keep the existing two-pane plan |
| Empty states, content widths | the pages read say almost nothing about either | our own rules (§7 and PROPOSED P3); **not** evidence from research |

Not verified: Linear peek documentation and the Figma UI3 help article returned 404; Miro's toolbar article returned 403; no competitor was tried hands-on.
