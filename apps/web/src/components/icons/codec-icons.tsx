/**
 * Two-tone UI icons (DESIGN_SYSTEM 12.3, tier 2), for 18 to 24px. Each is two or three flat
 * shapes on a 24 grid, grown from the A / B / C folders.
 *
 * Colour. At rest an icon is one family: periwinkle carries the shape, and a second part is
 * `--icon-secondary`, an indigo light enough (3:1) to be read at 20px; the folders' own back
 * is darker and stays with the large drawings. Its second part takes its own
 * green, amber or coral when the icon is `lit`: pointed at, focused, open or current.
 * Status icons are the exception: their colour is the state, so it is there always.
 *
 * Movement. One small gesture each, `motion-safe:` only. The element that is pointed at or
 * focused carries `group/ic`; an icon with no such ancestor stays still.
 */
import * as React from "react";
import { cn } from "@/lib/cn";
import { MOVE } from "@/components/ui/folder-art";

const BACK = "fill-icon-secondary";
const FRONT = "fill-folder-front";
const INK = "fill-folder-ink";
const LINE = "fill-none stroke-folder-ink";

/* A second part: indigo until lit. */
const TINT = "transition-colors duration-200";
const CLIP = `fill-icon-secondary lit:fill-folder-clip ${TINT}`;
const PHOTO = `fill-icon-secondary lit:fill-folder-photo ${TINT}`;
const PAGE = `fill-icon-secondary lit:fill-folder-page ${TINT}`;
/* For the part that carries the shape: periwinkle until lit. */
const CLIP_MAIN = `fill-folder-front lit:fill-folder-clip ${TINT}`;
const PHOTO_MAIN = `fill-folder-front lit:fill-folder-photo ${TINT}`;
const PAGE_MAIN = `fill-folder-front lit:fill-folder-page ${TINT}`;
/* A mark on a second part: periwinkle on the indigo, ink once the accent shows. */
const MARK = `fill-none stroke-folder-front lit:stroke-folder-ink ${TINT}`;
const MARK_FILL = `fill-folder-front lit:fill-folder-ink ${TINT}`;

const UP = `${MOVE} motion-safe:poke:-translate-y-px`;
const DOWN = `${MOVE} motion-safe:poke:translate-y-px`;
const LEFT = `${MOVE} motion-safe:poke:-translate-x-px`;
const RIGHT = `${MOVE} motion-safe:poke:translate-x-px`;
const POP = `${MOVE} origin-center motion-safe:delay-25 motion-safe:poke:scale-110`;
/* The front flap tips down on its bottom edge. No shear: at 20px it leaves the flap off its back. */
const TILT = `${MOVE} origin-bottom motion-safe:poke:scale-y-90`;

/** A line that draws itself once when lit, and is whole at rest. */
const Draw = ({ d, width = 2, className = LINE }: { d: string; width?: number; className?: string }) => (
  <path
    d={d}
    pathLength={1}
    strokeDasharray="1"
    strokeWidth={width}
    strokeLinecap="round"
    strokeLinejoin="round"
    className={cn(className, "motion-safe:poke:animate-draw")}
  />
);

const Stroke = ({ d, width = 2, className = LINE }: { d: string; width?: number; className?: string }) => (
  <path d={d} strokeWidth={width} strokeLinecap="round" strokeLinejoin="round" className={className} />
);

const Disc = ({ cx, cy, r, className }: { cx: number; cy: number; r: number; className: string }) => (
  <circle cx={cx} cy={cy} r={r} className={className} />
);

const Box = ({ x, y, w, h, r = 1.5, className }: { x: number; y: number; w: number; h: number; r?: number; className: string }) => (
  <rect x={x} y={y} width={w} height={h} rx={r} className={className} />
);

const TAB_BACK = "M2.5 5.5A1.5 1.5 0 0 1 4 4h5.2l2 2.5H20A1.5 1.5 0 0 1 21.5 8v11h-19Z";
const TAB_FRONT = "M2.5 11a1 1 0 0 1 1-1h17a1 1 0 0 1 1 1l-.8 8a1.5 1.5 0 0 1-1.5 1.5H4.8A1.5 1.5 0 0 1 3.3 19Z";

/* A plain triangle, pointing right. */
const tri = (x: number, y: number, w: number, h: number) => `M${x} ${y}l${w} ${h / 2}-${w} ${h / 2}Z`;

const ICONS = {
  /* Navigation */
  home: (
    <>
      <path d="M5 12h14v8a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 5 20Z" className={FRONT} />
      <Box x={10} y={15} w={4} h={6.5} r={0.5} className={INK} />
      <g className={DOWN}>
        <path d="M11.1 3a1.4 1.4 0 0 1 1.8 0l8.4 6.4a.9.9 0 0 1-.55 1.6H3.25a.9.9 0 0 1-.55-1.6Z" className={PHOTO} />
      </g>
    </>
  ),
  inbox: (
    <>
      <g className={UP}>
        <Box x={7} y={3.5} w={10} h={11.5} r={1} className={PAGE} />
      </g>
      <g className={DOWN}>
        <path d="M2.5 11.5H8a4 4 0 0 0 8 0h5.5V19a1.5 1.5 0 0 1-1.5 1.5H4A1.5 1.5 0 0 1 2.5 19Z" className={FRONT} />
      </g>
    </>
  ),
  projects: (
    <>
      <path d={TAB_BACK} className={BACK} />
      <g className={UP}>
        {/* Tall enough to show over the flap at rest: the lit sheet is how this one says it is current. */}
        <Box x={6} y={5} w={12} h={10} r={1} className={PAGE} />
      </g>
      <path d={TAB_FRONT} className={cn(FRONT, TILT)} />
    </>
  ),
  tasks: (
    <>
      <Box x={4} y={4} w={16} h={17.5} r={2} className={FRONT} />
      <Box x={8} y={2.5} w={8} h={4} r={1} className={CLIP} />
      <Draw d="M8 12l2.5 2.5L16 9" />
      <Box x={8} y={17} w={8} h={1.75} r={0.75} className={INK} />
    </>
  ),
  review: (
    <>
      <Box x={3} y={10} w={18} h={11} r={2} className={FRONT} />
      <g className={`${MOVE} origin-bottom-left motion-safe:poke:-rotate-12`}>
        <Box x={3} y={5} w={18} h={4} r={1} className={PHOTO} />
        <path d="M7.5 5h3L8 9H5ZM14.5 5h3L15 9h-3Z" className={INK} />
      </g>
      <path d={tri(10, 12.75, 5, 5.5)} className={cn(INK, RIGHT)} />
    </>
  ),
  scripts: (
    <>
      <Box x={8} y={2.5} w={12} h={16} className={BACK} />
      <Box x={4} y={5.5} w={13} h={16} className={PAGE_MAIN} />
      <g className={RIGHT}>
        <Box x={6.5} y={9} w={7} h={1.75} r={0.75} className={INK} />
        <Box x={6.5} y={12.5} w={8} h={1.75} r={0.75} className={INK} />
      </g>
      <Box x={6.5} y={16} w={5} h={1.75} r={0.75} className={INK} />
    </>
  ),
  chat: (
    <>
      <path d="M9 3h10a2.5 2.5 0 0 1 2.5 2.5v6A2.5 2.5 0 0 1 19 14v3l-3.5-3H9a2.5 2.5 0 0 1-2.5-2.5v-6A2.5 2.5 0 0 1 9 3Z" className={CLIP} />
      <g className={`${MOVE} origin-bottom-left motion-safe:poke:scale-105`}>
        <path d="M4.5 8.5h9a2 2 0 0 1 2 2V16a2 2 0 0 1-2 2H9l-4.5 3.5V18a2 2 0 0 1-2-2v-5.5a2 2 0 0 1 2-2Z" className={FRONT} />
        <Disc cx={5.75} cy={13.25} r={1.1} className={INK} />
        <Disc cx={9} cy={13.25} r={1.1} className={INK} />
        <Disc cx={12.25} cy={13.25} r={1.1} className={INK} />
      </g>
    </>
  ),
  payouts: (
    <>
      <g className={`${MOVE} origin-bottom motion-safe:poke:-translate-y-px motion-safe:poke:-rotate-6`}>
        <Box x={5} y={3.5} w={12} h={9} className={CLIP} />
        <Disc cx={11} cy={6.25} r={1.5} className={INK} />
      </g>
      <Box x={3} y={8.5} w={18} h={12.5} r={2} className={FRONT} />
      <Box x={14} y={12} w={8} h={5.5} r={1} className={BACK} />
      <Disc cx={16.75} cy={14.75} r={1.25} className={PAGE_MAIN} />
    </>
  ),
  billing: (
    <>
      <g className={UP}>
        <Box x={6} y={3} w={12} h={9} className={PHOTO} />
      </g>
      <Box x={2.5} y={7.5} w={19} h={13.5} r={2} className={FRONT} />
      <Box x={2.5} y={10.5} w={19} h={2.75} r={0} className={INK} />
      <Box x={5.5} y={16.5} w={5} h={2} r={0.75} className={INK} />
    </>
  ),
  team: (
    <>
      <g className={UP}>
        <Disc cx={16.5} cy={7.5} r={3} className={PHOTO} />
        <path d="M12 19.5V16a3.5 3.5 0 0 1 3.5-3.5h2.5A3.5 3.5 0 0 1 21.5 16v3.5Z" className={PHOTO} />
      </g>
      <g className={DOWN}>
        <Disc cx={9} cy={8.5} r={4} className={FRONT} />
        <path d="M2.5 21v-2a5 5 0 0 1 5-5h3a5 5 0 0 1 5 5v2Z" className={FRONT} />
      </g>
    </>
  ),
  settings: (
    <g className={`${MOVE} origin-center motion-safe:poke:rotate-45`}>
      {[0, 45, 90, 135].map((turn) => (
        <rect key={turn} x="10" y="2" width="4" height="20" rx="1.25" transform={`rotate(${turn} 12 12)`} className="fill-icon-secondary" />
      ))}
      <Disc cx={12} cy={12} r={7} className={FRONT} />
      <Disc cx={12} cy={12} r={3.75} className={INK} />
      <Disc cx={12} cy={12} r={2} className={PAGE_MAIN} />
    </g>
  ),
  create: (
    <>
      <Box x={7} y={2.5} w={14.5} h={14.5} r={2.5} className={CLIP} />
      <Box x={2.5} y={6} w={15.5} h={15.5} r={2.5} className={FRONT} />
      <g className={`${MOVE} origin-center motion-safe:poke:rotate-90`}>
        <Stroke d="M10.25 10v7.5M6.5 13.75H14" width={2.25} />
      </g>
    </>
  ),
  "rail-collapse": (
    <>
      <Box x={3} y={4} w={18} h={16} r={2} className={FRONT} />
      <Box x={3} y={4} w={6} h={16} r={2} className={PAGE} />
      <g className={LEFT}>
        <Stroke d="M16.5 9l-3 3 3 3" />
      </g>
    </>
  ),
  "rail-expand": (
    <>
      <Box x={3} y={4} w={18} h={16} r={2} className={FRONT} />
      <Box x={3} y={4} w={6} h={16} r={2} className={PAGE} />
      <g className={RIGHT}>
        <Stroke d="M13.5 9l3 3-3 3" />
      </g>
    </>
  ),
  more: (
    <>
      <Box x={3.5} y={3.5} w={7.5} h={7.5} className={FRONT} />
      <Box x={13} y={3.5} w={7.5} h={7.5} className={FRONT} />
      <Box x={3.5} y={13} w={7.5} h={7.5} className={FRONT} />
      <g className={`${MOVE} origin-center motion-safe:poke:rotate-12`}>
        <Box x={13} y={13} w={7.5} h={7.5} className={PAGE} />
      </g>
    </>
  ),

  /* Settings and the platform console */
  security: (
    <>
      <path d="M12 2.5l8.5 3v6c0 5-3.6 8.5-8.5 10-4.9-1.5-8.5-5-8.5-10v-6Z" className={CLIP} />
      <path d="M12 5.25l6 2.1v4.3c0 3.5-2.4 6-6 7.3-3.6-1.3-6-3.8-6-7.3v-4.3Z" className={FRONT} />
      <Draw d="M9 12l2.25 2.25L15.25 10" />
    </>
  ),
  notifications: (
    <>
      <path d="M4.5 6H14a5 5 0 0 0 6.5 5.25V18a2 2 0 0 1-2 2h-14a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2Z" className={FRONT} />
      <Stroke d="M4.5 9l7 5 5-3.5" width={1.75} />
      <g className={POP}>
        <Disc cx={19} cy={6.5} r={3.75} className={PHOTO} />
      </g>
    </>
  ),
  storage: (
    <>
      <g className={UP}>
        <Box x={3} y={4} w={18} h={7} r={2} className={FRONT} />
        <Box x={15} y={6.5} w={3} h={2} r={0.5} className={INK} />
      </g>
      <Box x={3} y={13} w={18} h={7.5} r={2} className="fill-icon-secondary" />
      <Box x={6} y={15.75} w={7} h={2} r={0.75} className="fill-folder-front" />
      <Disc cx={17} cy={16.75} r={1.5} className={CLIP_MAIN} />
    </>
  ),
  audit: (
    <>
      <Box x={4} y={2.5} w={16} h={19} r={2} className={FRONT} />
      <Stroke d="M8.5 7v10" width={1.5} />
      <Disc cx={8.5} cy={7} r={1.75} className={INK} />
      <Disc cx={8.5} cy={12} r={1.75} className={PAGE} />
      <Disc cx={8.5} cy={17} r={1.75} className={INK} />
      <g className={RIGHT}>
        <Stroke d="M12.5 7h4M12.5 12h3M12.5 17h4" width={1.75} />
      </g>
    </>
  ),
  deleted: (
    <>
      <path d="M5.5 9.5h13L17.6 20a1.5 1.5 0 0 1-1.5 1.5H7.9A1.5 1.5 0 0 1 6.4 20Z" className={FRONT} />
      <Stroke d="M10 12.5v6M14 12.5v6" width={1.75} />
      <g className={`${MOVE} origin-bottom-left motion-safe:poke:-translate-y-px motion-safe:poke:-rotate-6`}>
        <Box x={9} y={3.5} w={6} h={3} r={1} className={PHOTO} />
        <Box x={3.5} y={5.5} w={17} h={3} r={1} className={PHOTO} />
      </g>
    </>
  ),
  workspaces: (
    <>
      <g className={UP}>
        <Box x={11} y={3} w={10} h={18} className={PAGE} />
        <Stroke d="M16.5 7h1.5M16.5 11h1.5M16.5 15h1.5" width={1.75} className={MARK} />
      </g>
      <Box x={3} y={8.5} w={11} h={12.5} className={FRONT} />
      <Stroke d="M6 12.5h1.5M10 12.5h.5M6 16.5h1.5M10 16.5h.5" width={1.75} />
    </>
  ),
  "access-requests": (
    <>
      <Disc cx={9} cy={7.5} r={4} className={FRONT} />
      <path d="M2.5 21v-2.5a5 5 0 0 1 5-5h3a5 5 0 0 1 5 5V21Z" className={FRONT} />
      <g className={POP}>
        <Disc cx={18} cy={8} r={4} className={PAGE} />
        <Stroke d="M18 6v2.25h1.5" width={1.5} className={MARK} />
      </g>
    </>
  ),

  /* Top bar, views and page actions */
  search: (
    <g className={`${MOVE} motion-safe:poke:-translate-x-px motion-safe:poke:-translate-y-px`}>
      <Stroke d="M15.5 15.5L20 20" width={3.5} className="fill-none stroke-icon-secondary" />
      <Disc cx={10.5} cy={10.5} r={8} className={FRONT} />
      <Disc cx={10.5} cy={10.5} r={4.75} className={INK} />
      <Disc cx={12} cy={9} r={1.5} className={PAGE_MAIN} />
    </g>
  ),
  "tree-drawer": (
    <>
      <Box x={2.5} y={4} w={19} h={16} r={2} className={FRONT} />
      <Box x={2.5} y={4} w={7.5} h={16} r={2} className={PAGE} />
      <g className={RIGHT}>
        <Stroke d="M13 9h5M13 12h5M13 15h3" width={1.75} />
      </g>
    </>
  ),
  folder: (
    <>
      <path d={TAB_BACK} className={BACK} />
      <path d={TAB_FRONT} className={cn(FRONT, TILT)} />
    </>
  ),
  "folder-open": (
    <>
      <path d={TAB_BACK} className={BACK} />
      <Box x={6} y={6.5} w={12} h={8} r={1} className={PAGE} />
      <path d="M5 12a1 1 0 0 1 1-1h16a.8.8 0 0 1 .75 1.1L20 19.6a1.5 1.5 0 0 1-1.4.9H2.5Z" className={cn(FRONT, TILT)} />
    </>
  ),
  "folder-full": (
    <>
      <path d={TAB_BACK} className={BACK} />
      <g className={`${MOVE} motion-safe:poke:-translate-x-px motion-safe:poke:-translate-y-0.5`}>
        <Box x={5} y={6} w={6} h={7} r={0.75} className="fill-folder-clip" />
      </g>
      <g className={`${MOVE} motion-safe:delay-50 motion-safe:poke:translate-x-px motion-safe:poke:-translate-y-0.5`}>
        <Box x={13} y={6} w={6} h={7} r={0.75} className="fill-folder-photo" />
      </g>
      <g className={`${MOVE} motion-safe:delay-25 motion-safe:poke:-translate-y-0.5`}>
        <Box x={9} y={5} w={6} h={8} r={0.75} className="fill-folder-page" />
      </g>
      <path d={TAB_FRONT} className={cn(FRONT, TILT)} />
    </>
  ),
  "folder-video": (
    <>
      <path d={TAB_BACK} className={BACK} />
      <g className={`${MOVE} motion-safe:poke:-translate-y-0.5 motion-safe:poke:-rotate-3 origin-bottom`}>
        <rect x="5.75" y="5" width="12.5" height="10" rx="1" strokeWidth="1.25" className="fill-folder-ink stroke-folder-front" />
        <path d={tri(10.25, 6.25, 4.5, 3.75)} className="fill-fg-strong" />
      </g>
      <path d={TAB_FRONT} className={cn(FRONT, TILT)} />
    </>
  ),
  "view-grid": (
    <>
      <Box x={3.5} y={3.5} w={7.5} h={7.5} className={FRONT} />
      <Box x={13} y={3.5} w={7.5} h={7.5} className={CLIP} />
      <Box x={3.5} y={13} w={7.5} h={7.5} className={PHOTO} />
      <Box x={13} y={13} w={7.5} h={7.5} className={PAGE_MAIN} />
    </>
  ),
  "view-list": (
    <>
      {[4, 10.25, 16.5].map((y, i) => (
        <g key={y} className={cn(RIGHT, i === 1 && "motion-safe:delay-25", i === 2 && "motion-safe:delay-50")}>
          <Box x={3} y={y} w={4} h={3.5} r={0.75} className={PAGE} />
          <Box x={9} y={y} w={12} h={3.5} r={0.75} className={FRONT} />
        </g>
      ))}
    </>
  ),
  "view-presentation": (
    <>
      <Box x={2.5} y={4} w={19} h={13} r={2} className={FRONT} />
      <path d={tri(10, 7.5, 6, 6)} className={cn(INK, RIGHT)} />
      <Box x={7} y={18.5} w={10} h={2.5} r={1} className={PAGE} />
    </>
  ),
  "view-gallery": (
    <>
      <g className={UP}>
        <Box x={2.5} y={5} w={5.5} h={14} className={CLIP} />
      </g>
      <Box x={9.25} y={5} w={5.5} h={14} className={FRONT} />
      <g className={DOWN}>
        <Box x={16} y={5} w={5.5} h={14} className={PHOTO} />
      </g>
    </>
  ),
  filter: (
    <>
      <Box x={3} y={4} w={18} h={3.5} r={1} className="fill-icon-secondary" />
      <path d="M5.5 9h13L14 14v6.5l-4-2.5v-4Z" className={PAGE_MAIN} />
    </>
  ),
  sort: (
    <>
      <g className={UP}>
        <path d="M7.5 3.5L12 9H9v11.5H6V9H3Z" className={FRONT} />
      </g>
      <g className={DOWN}>
        <path d="M16.5 20.5L12 15h3V3.5h3V15h3Z" className={PAGE} />
      </g>
    </>
  ),
  "new-video": (
    <>
      <path d="M4.5 5.5h12a2 2 0 0 1 2 2v2.8a6.25 6.25 0 0 0-6.9 8.2H4.5a2 2 0 0 1-2-2v-9a2 2 0 0 1 2-2Z" className={FRONT} />
      <path d={tri(7, 8.75, 5.5, 6)} className={INK} />
      <g className={POP}>
        <Disc cx={17.5} cy={16.5} r={5} className={CLIP} />
        <Stroke d="M17.5 14.25v4.5M15.25 16.5h4.5" width={1.75} className={MARK} />
      </g>
    </>
  ),
  upload: (
    <>
      <path d="M3 14h4.5v2.5h9V14H21v5a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 19Z" className="fill-icon-secondary" />
      <g className={UP}>
        <path d="M12 3l6 6.5h-3.5V14h-5V9.5H6Z" className={CLIP_MAIN} />
      </g>
    </>
  ),
  "upload-images": (
    <>
      <path d="M4.5 7h5.8a6.75 6.75 0 0 0 7.2 7.75v3.75a2 2 0 0 1-2 2h-11a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2Z" className={FRONT} />
      <path d="M4.5 18.5l4-4.5 3 2.5 2-2 2.5 3v1Z" className={INK} />
      <g className={UP}>
        <Disc cx={17} cy={8} r={5.5} className={PHOTO} />
        <Stroke d="M17 10.75v-5M14.75 7.75L17 5.5l2.25 2.25" width={1.75} className={MARK} />
      </g>
    </>
  ),
  "play-animatic": (
    <>
      <Box x={7} y={3} w={14.5} h={12} r={2} className={PAGE} />
      <Box x={2.5} y={8} w={15.5} h={13} r={2} className={FRONT} />
      <path d={tri(8, 11.25, 6, 6.5)} className={cn(INK, RIGHT)} />
    </>
  ),
  share: (
    <>
      <Stroke d="M7 12l10-6M7 12l10 6" className="fill-none stroke-icon-secondary" width={2.5} />
      <Disc cx={6} cy={12} r={3.75} className={FRONT} />
      <g className={UP}>
        <Disc cx={17.5} cy={5.75} r={3.25} className={CLIP_MAIN} />
      </g>
      <g className={DOWN}>
        <Disc cx={17.5} cy={18.25} r={3.25} className={PHOTO_MAIN} />
      </g>
    </>
  ),
  download: (
    <>
      <path d="M3 14h4.5v2.5h9V14H21v5a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 19Z" className="fill-icon-secondary" />
      <g className={DOWN}>
        <path d="M9.5 3h5v5H18l-6 6.5L6 8h3.5Z" className={PAGE_MAIN} />
      </g>
    </>
  ),
  publish: (
    <g className={`${MOVE} motion-safe:poke:translate-x-px motion-safe:poke:-translate-y-px`}>
      <path d="M2.5 10.5L21 3l-6.5 18-4-7.5Z" className={FRONT} />
      <path d="M21 3L10.5 13.5l4 7.5Z" className={CLIP} />
    </g>
  ),
  "project-assets": (
    <>
      <g className={`${MOVE} origin-bottom motion-safe:poke:-rotate-12`}>
        <Box x={4} y={4} w={9} h={13} className={CLIP} />
      </g>
      <g className={`${MOVE} origin-bottom motion-safe:delay-25 motion-safe:poke:rotate-12`}>
        <Box x={11} y={4} w={9} h={13} className={PHOTO} />
      </g>
      <path d="M2.5 12h19l-1 7.5a1.5 1.5 0 0 1-1.5 1.5H5a1.5 1.5 0 0 1-1.5-1.5Z" className={FRONT} />
    </>
  ),

  client: (
    <>
      <g className={UP}>
        <Stroke d="M9 8V5.5A1.5 1.5 0 0 1 10.5 4h3A1.5 1.5 0 0 1 15 5.5V8" width={2} className={`fill-none stroke-icon-secondary lit:stroke-folder-page ${TINT}`} />
      </g>
      <Box x={3} y={8} w={18} h={12.5} r={2} className={FRONT} />
      <Box x={3} y={12.5} w={18} h={1.5} r={0} className={INK} />
    </>
  ),

  /* Status: the colour is the state (DESIGN_SYSTEM 2.3), with its word beside it. */
  "status-progress": (
    <>
      <Disc cx={12} cy={12} r={9.5} className="fill-status-progress" />
      <g className={`${MOVE} origin-center motion-safe:poke:rotate-90`}>
        <path d="M12 6a6 6 0 0 1 0 12Z" className={INK} />
      </g>
    </>
  ),
  "status-done": (
    <>
      <Disc cx={12} cy={12} r={9.5} className="fill-status-success" />
      <Draw d="M7.5 12.5l3 3 6-6.5" width={2.25} />
    </>
  ),
  "status-waiting": (
    <>
      <Disc cx={12} cy={12} r={9.5} className="fill-status-attention" />
      <g className={`${MOVE} origin-bottom-left motion-safe:poke:rotate-12`}>
        <Stroke d="M12 7v5.5h4" width={2.25} />
      </g>
    </>
  ),
  "status-overdue": (
    <>
      <path d="M10.3 3.9a2 2 0 0 1 3.4 0l8 13.6a2 2 0 0 1-1.7 3H4a2 2 0 0 1-1.7-3Z" className="fill-status-urgent" />
      <g className={UP}>
        <Stroke d="M12 9v4.5" width={2.25} />
        <Disc cx={12} cy={17} r={1.4} className={INK} />
      </g>
    </>
  ),
  "status-confirming": (
    <g className={`${MOVE} origin-center motion-safe:poke:rotate-180`}>
      <Stroke d="M4.5 10.5a7.6 7.6 0 0 1 13.5-3.3" width={2.75} className="fill-none stroke-status-info" />
      <path d="M20.5 3.5v7h-7Z" className="fill-status-info" />
      <Stroke d="M19.5 13.5A7.6 7.6 0 0 1 6 16.8" width={2.75} className="fill-none stroke-status-info" />
      <path d="M3.5 20.5v-7h7Z" className="fill-status-info" />
    </g>
  ),
  "status-draft": (
    <>
      <Box x={4.5} y={3} w={15} h={18} r={2} className="fill-status-neutral" />
      <Stroke d="M8 8h8M8 12h8" width={1.75} />
      <g className={RIGHT}>
        <Stroke d="M8 16h4" width={1.75} />
      </g>
    </>
  ),
  "status-planned": (
    <>
      <Box x={3} y={5} w={18} h={16} r={2} className="fill-status-neutral" />
      <Stroke d="M8 3v4M16 3v4" width={2.25} className="fill-none stroke-status-neutral" />
      <Box x={3} y={9} w={18} h={1.5} r={0} className={INK} />
      <g className={POP}>
        <Box x={13} y={13} w={4.5} h={4.5} r={1} className={INK} />
      </g>
    </>
  ),
  "status-resolved": (
    <>
      <Box x={3} y={3} w={18} h={18} r={4} className="fill-status-success" />
      <Draw d="M7.5 12.5l3 3 6-6.5" width={2.25} />
    </>
  ),

  /* Home, billing and storage sections */
  due: (
    <>
      <Box x={3} y={5} w={18} h={16} r={2} className={FRONT} />
      <Stroke d="M8 3v4M16 3v4" width={2.25} className="fill-none stroke-folder-front" />
      <Box x={3} y={9} w={18} h={1.5} r={0} className={INK} />
      <g className={POP}>
        <Box x={12.5} y={13} w={5} h={5} r={1} className={PAGE} />
      </g>
    </>
  ),
  uploads: (
    <>
      <g className={`${MOVE} origin-bottom motion-safe:poke:scale-y-110`}>
        <Box x={3} y={12} w={4.5} h={9} r={1} className={FRONT} />
      </g>
      <g className={`${MOVE} origin-bottom motion-safe:delay-25 motion-safe:poke:scale-y-110`}>
        <Box x={9.75} y={6} w={4.5} h={15} r={1} className={CLIP} />
      </g>
      <g className={`${MOVE} origin-bottom motion-safe:delay-50 motion-safe:poke:scale-y-110`}>
        <Box x={16.5} y={9} w={4.5} h={12} r={1} className={FRONT} />
      </g>
    </>
  ),
  meter: (
    <>
      <path d="M4 9.5c0 1.9 3.6 3.5 8 3.5s8-1.6 8-3.5V18c0 1.9-3.6 3.5-8 3.5S4 19.9 4 18Z" className={CLIP} />
      <g className={UP}>
        <ellipse cx="12" cy="6" rx="8" ry="3.5" className={FRONT} />
      </g>
    </>
  ),

  /* Who sees it */
  "team-only": (
    <>
      <g className={UP}>
        <Stroke d="M8 11V8a4 4 0 0 1 8 0v3" width={2.5} className={`fill-none stroke-icon-secondary lit:stroke-folder-page ${TINT}`} />
      </g>
      <Box x={4.5} y={10} w={15} h={11.5} r={2} className={FRONT} />
      <Disc cx={12} cy={14.75} r={2} className={INK} />
      <Box x={11} y={15.5} w={2} h={3.5} r={0.5} className={INK} />
    </>
  ),
  "client-visible": (
    <>
      <path d="M2 12c2-4.5 5.6-7 10-7s8 2.5 10 7c-2 4.5-5.6 7-10 7S4 16.5 2 12Z" className={FRONT} />
      <Disc cx={12} cy={12} r={4.25} className={INK} />
      <g className={POP}>
        <Disc cx={12} cy={12} r={2.25} className={CLIP_MAIN} />
      </g>
    </>
  ),
  "guest-link": (
    <>
      <g className={LEFT}>
        <rect x="2.75" y="8.5" width="11.5" height="7" rx="3.5" strokeWidth="2.5" className="fill-none stroke-folder-front" />
      </g>
      <g className={RIGHT}>
        <rect x="9.75" y="8.5" width="11.5" height="7" rx="3.5" strokeWidth="2.5" className={`fill-none stroke-icon-secondary lit:stroke-folder-page ${TINT}`} />
      </g>
    </>
  ),

  /* The compact twins of the object art, for rows, pickers and chips. */
  "raw-clip": (
    <>
      <Box x={2.5} y={7} w={15} h={13} r={2} className={FRONT} />
      <Stroke d="M5 9.5h1M9 9.5h1M5 17.5h1M9 17.5h1M13 17.5h1" width={1.5} />
      <path d={tri(8, 11, 5, 5)} className={cn(INK, RIGHT)} />
      <g className={UP}>
        <Box x={12.5} y={4.5} w={9} h={7.5} className={CLIP} />
        <Disc cx={17} cy={8.25} r={2} className={MARK_FILL} />
      </g>
    </>
  ),
  video: (
    <>
      <Box x={2.5} y={4.5} w={19} h={15} r={2} className={FRONT} />
      <Stroke d="M5.5 7.25h1M9.5 7.25h1M13.5 7.25h1M17.5 7.25h1M5.5 16.75h1M9.5 16.75h1M13.5 16.75h1M17.5 16.75h1" width={1.5} />
      <path d={tri(9.5, 9, 6, 6)} className={cn("fill-fg-strong", RIGHT)} />
    </>
  ),
  script: (
    <g className={UP}>
      <path d="M5 4a1.5 1.5 0 0 1 1.5-1.5H15l5 5V20a1.5 1.5 0 0 1-1.5 1.5h-12A1.5 1.5 0 0 1 5 20Z" className="fill-folder-page" />
      <path d="M15 2.5l5 5h-3.5A1.5 1.5 0 0 1 15 6Z" className={BACK} />
      <Stroke d="M8.5 11h7M8.5 14.5h7M8.5 18h4" width={1.75} />
    </g>
  ),
  storyboard: (
    <>
      <g className={LEFT}>
        <Box x={2.5} y={4.5} w={10} h={7} className={PHOTO} />
      </g>
      <g className={RIGHT}>
        <Box x={11.5} y={4.5} w={10} h={7} className={CLIP} />
      </g>
      <Box x={4} y={9.5} w={16} h={11} r={2} className={FRONT} />
      <path d="M6 18.5l3.5-4 2.5 2 2-1.5 3 3.5Z" className={INK} />
    </>
  ),
  task: (
    <>
      <Box x={3} y={3.5} w={18} h={17.5} r={2} className={FRONT} />
      <Box x={6} y={7} w={4.5} h={4.5} r={1} className={INK} />
      <Box x={6} y={13.5} w={4.5} h={4.5} r={1} className={INK} />
      <Draw d="M7 9.25l1 1 1.5-2" width={1.25} className="fill-none stroke-folder-clip" />
      <Stroke d="M13 9.25h5M13 15.75h3.5" width={1.75} />
    </>
  ),
  "image-file": (
    <>
      <Box x={2.5} y={4} w={19} h={16} r={2} className="fill-folder-photo" />
      <g className={UP}>
        <Disc cx={8} cy={9} r={2.25} className="fill-folder-page" />
      </g>
      <path d="M4.5 18l5.5-6 4 3.5 2.5-2 3 3V18Z" className={INK} />
    </>
  ),
  audio: (
    <>
      {[
        [3, 9, 6],
        [6.75, 5, 14],
        [10.5, 8, 8],
        [14.25, 3, 18],
        [18, 8, 8],
      ].map(([x, y, h], i) => (
        <g key={x} className={cn(MOVE, "origin-center", i % 2 ? "motion-safe:delay-25 motion-safe:poke:scale-y-75" : "motion-safe:poke:scale-y-125")}>
          <Box x={x!} y={y!} w={2.75} h={h!} r={1.25} className={i % 2 ? CLIP : FRONT} />
        </g>
      ))}
    </>
  ),
  pdf: (
    <>
      <path d="M5 4a1.5 1.5 0 0 1 1.5-1.5H15l5 5V20a1.5 1.5 0 0 1-1.5 1.5h-12A1.5 1.5 0 0 1 5 20Z" className={FRONT} />
      <path d="M15 2.5l5 5h-3.5A1.5 1.5 0 0 1 15 6Z" className={BACK} />
      <g className={RIGHT}>
        <Box x={2.5} y={12} w={13} h={6} r={1} className="fill-folder-photo" />
        <Stroke d="M5.5 15h7" width={1.75} />
      </g>
    </>
  ),
  doc: (
    <g className={UP}>
      <path d="M5 4a1.5 1.5 0 0 1 1.5-1.5H15l5 5V20a1.5 1.5 0 0 1-1.5 1.5h-12A1.5 1.5 0 0 1 5 20Z" className={FRONT} />
      <path d="M15 2.5l5 5h-3.5A1.5 1.5 0 0 1 15 6Z" className={BACK} />
      <Stroke d="M8.5 11h7M8.5 14.5h7M8.5 18h4" width={1.75} />
    </g>
  ),
  "brand-asset": (
    <>
      <g className={LEFT}>
        <Disc cx={7.5} cy={8} r={5} className={CLIP} />
      </g>
      <g className={UP}>
        <path d="M17 3l5 9h-10Z" className={PHOTO} />
      </g>
      <Box x={7} y={13} w={10} h={8.5} className={FRONT} />
    </>
  ),
  archived: (
    <>
      <g className={UP}>
        <Box x={2.5} y={4} w={19} h={5.5} className="fill-icon-secondary" />
      </g>
      <Box x={4} y={10.5} w={16} h={10} className={PAGE_MAIN} />
      <Box x={9} y={13} w={6} h={2.5} r={1.25} className={INK} />
    </>
  ),
} satisfies Record<string, React.ReactNode>;

export type CodecIconName = keyof typeof ICONS;

export const CODEC_ICON_NAMES = Object.keys(ICONS) as CodecIconName[];

/** Always decoration: the link, button or word beside it says what it is. 20px unless sized. */
export function CodecIcon({ name, lit, className }: { name: CodecIconName; lit?: boolean; className?: string }) {
  return (
    <svg
      data-codec-icon={name}
      data-lit={lit ? "" : undefined}
      aria-hidden="true"
      focusable="false"
      viewBox="0 0 24 24"
      className={cn("size-5 shrink-0", className)}
    >
      {ICONS[name]}
    </svg>
  );
}
