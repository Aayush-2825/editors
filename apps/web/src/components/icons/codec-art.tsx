/**
 * Object art (DESIGN_SYSTEM 12.3, tier 1): things, emblems and empty states at 64 to 160px,
 * drawn in the grammar of the A / B / C folders. Flat fills, the `--folder-*` palette, the
 * same 160 by 110 frame and baseline, so that any of them can stand where a folder stands.
 *
 * All of it is decoration. What a thing is, and why a list is empty, is said in words beside
 * it. Movement needs an ancestor marked `group/media` or `group/ic`, or the `lit` prop.
 */
import * as React from "react";
import { cn } from "@/lib/cn";
import { FOLDER_BACK, FOLDER_FRONT, FolderArt, MOVE } from "@/components/ui/folder-art";

const BACK = "fill-folder-back";
const FRONT = "fill-folder-front";
const CLIP = "fill-folder-clip";
const PHOTO = "fill-folder-photo";
const PAGE = "fill-folder-page";
const INK = "fill-folder-ink";
const LINE = "fill-none stroke-folder-ink";

const UP = `${MOVE} motion-safe:poke:-translate-y-1.5`;
const UP_LATE = `${UP} motion-safe:delay-25`;
const TIP_LEFT = `${MOVE} origin-bottom motion-safe:poke:-rotate-6 motion-safe:poke:-translate-x-1`;
const TIP_RIGHT = `${MOVE} origin-bottom motion-safe:delay-25 motion-safe:poke:rotate-6 motion-safe:poke:translate-x-1`;
const POP = `${MOVE} origin-center motion-safe:delay-50 motion-safe:poke:scale-110`;
const NUDGE = `${MOVE} origin-center motion-safe:delay-25 motion-safe:poke:translate-x-1 motion-safe:poke:scale-110`;

/** A page with a turned corner, standing on the baseline. */
const Sheet = ({ x = 46, y = 14, w = 68, h = 86, fill = FRONT }: { x?: number; y?: number; w?: number; h?: number; fill?: string }) => (
  <>
    <path d={`M${x} ${y + 6}a6 6 0 0 1 6-6h${w - 24}l18 18v${h - 24}a6 6 0 0 1-6 6h-${w - 12}a6 6 0 0 1-6-6Z`} className={fill} />
    <path d={`M${x + w - 18} ${y}l18 18h-12a6 6 0 0 1-6-6Z`} className={BACK} />
  </>
);

const Bars = ({ x, y, widths, gap = 11 }: { x: number; y: number; widths: readonly number[]; gap?: number }) => (
  <>
    {widths.map((w, i) => (
      <rect key={i} x={x} y={y + i * gap} width={w} height="5" rx="2.5" className={INK} />
    ))}
  </>
);

/** A screen or a frame: the flat 16:9 that a video is. */
const Screen = ({ x, y, w, h, fill = FRONT }: { x: number; y: number; w: number; h: number; fill?: string }) => (
  <rect x={x} y={y} width={w} height={h} rx="6" className={fill} />
);

const Play = ({ x, y, s = 1, className = "fill-fg-strong" }: { x: number; y: number; s?: number; className?: string }) => (
  <path d={`M${x} ${y}l${Math.round(180 * s) / 10} ${Math.round(100 * s) / 10}-${Math.round(180 * s) / 10} ${Math.round(100 * s) / 10}Z`} className={className} />
);

const Sprockets = ({ y, from = 40, count = 6 }: { y: number; from?: number; count?: number }) => (
  <>
    {Array.from({ length: count }, (_, i) => (
      <rect key={i} x={from + i * 14} y={y} width="8" height="5" rx="1" className={INK} />
    ))}
  </>
);

/** A head and shoulders. */
const Person = ({ cx, cy, r, fill }: { cx: number; cy: number; r: number; fill: string }) => {
  const at = (n: number) => Math.round(n * 10) / 10;
  const side = at(r * 0.6);
  const curve = at(r * 1.4);
  return (
    <g className={fill}>
      <circle cx={cx} cy={cy} r={r} />
      <path d={`M${at(cx - r * 1.8)} 101v-${side}a${curve} ${curve} 0 0 1 ${curve}-${curve}h${at(r * 0.8)}a${curve} ${curve} 0 0 1 ${curve} ${curve}v${side}Z`} />
    </g>
  );
};

const Check = ({ d, className }: { d: string; className?: string }) => (
  <path
    d={d}
    pathLength={1}
    strokeWidth="5"
    strokeLinecap="round"
    strokeLinejoin="round"
    strokeDasharray="1"
    className={cn(LINE, "motion-safe:poke:animate-draw", className)}
  />
);

const Folder = ({ children }: { children?: React.ReactNode }) => (
  <>
    <path d={FOLDER_BACK} className={BACK} />
    {children}
    <path d={FOLDER_FRONT} className={cn(FRONT, MOVE, "origin-bottom motion-safe:poke:-skew-x-3 motion-safe:poke:scale-y-90")} />
  </>
);

const OBJECTS = {
  "raw-clip": (
    <>
      <g className={TIP_LEFT}>
        <Screen x={22} y={30} w={92} h={62} fill={BACK} />
      </g>
      <Screen x={34} y={38} w={92} h={63} />
      <Sprockets y={43} count={4} />
      <Sprockets y={91} />
      <g className={NUDGE}>
        <Play x={72} y={60} />
      </g>
      <g className={UP}>
        <rect x="104" y="27" width="12" height="7" rx="2" className={CLIP} />
        <rect x="96" y="31" width="30" height="24" rx="4" className={CLIP} />
        <circle cx="111" cy="43" r="7" className={INK} />
      </g>
    </>
  ),
  video: (
    <>
      <g className={TIP_LEFT}>
        <Screen x={24} y={20} w={100} h={66} fill={BACK} />
      </g>
      <Screen x={30} y={30} w={100} h={71} />
      <Sprockets y={36} />
      <Sprockets y={89} />
      <g className={NUDGE}>
        <Play x={71} y={55} />
      </g>
    </>
  ),
  /* Planned: the folder of a video whose film is not there yet. */
  "planned-video": (
    <>
      <rect x="24" y="36" width="112" height="63" rx="6" className={BACK} />
      <rect x="30" y="42" width="100" height="51" rx="3" className={INK} />
      <g className={NUDGE}>
        <Play x={72} y={57.5} s={1.05} className={FRONT} />
      </g>
      <g className={`${MOVE} origin-bottom-left motion-safe:poke:-rotate-6`}>
        <rect x="24" y="18" width="112" height="14" rx="4" className={FRONT} />
        <path d="M40 18h11l-8 14H32ZM68 18h11l-8 14H60ZM96 18h11l-8 14H88Z" className={INK} />
      </g>
    </>
  ),
  script: (
    <>
      <g className={TIP_LEFT}>
        <rect x="40" y="18" width="62" height="80" rx="6" className={BACK} />
      </g>
      <g className={UP}>
        <Sheet fill={PAGE} />
        <Bars x={58} y={40} widths={[40, 40, 28, 36]} />
      </g>
    </>
  ),
  storyboard: (
    <>
      <g className={TIP_LEFT}>
        <Screen x={16} y={20} w={72} h={41} fill={PHOTO} />
      </g>
      <g className={TIP_RIGHT}>
        <Screen x={72} y={20} w={72} h={41} fill={CLIP} />
      </g>
      <Screen x={32} y={47} w={96} h={54} />
      <circle cx="54" cy="64" r="6" className={INK} />
      <path d="M40 93l28-23 19 15 15-12 18 14v6Z" className={INK} />
    </>
  ),
  "task-card": (
    <>
      <rect x="44" y="20" width="84" height="74" rx="6" className={BACK} />
      <g className={UP}>
        <rect x="32" y="28" width="84" height="73" rx="6" className={FRONT} />
        <rect x="56" y="20" width="36" height="16" rx="4" className={CLIP} />
        <rect x="44" y="46" width="14" height="14" rx="3" className={INK} />
        <path d="M47 53l3 3 5-6" strokeWidth="2.5" className="fill-none stroke-folder-clip" />
        <rect x="44" y="68" width="14" height="14" rx="3" className={INK} />
        <Bars x={66} y={50} widths={[36, 28]} gap={22} />
      </g>
    </>
  ),
  image: (
    <>
      <g className={TIP_RIGHT}>
        <Screen x={44} y={20} w={94} h={66} fill={BACK} />
      </g>
      <g className={TIP_LEFT}>
        <Screen x={24} y={30} w={96} h={71} fill={PHOTO} />
        <circle cx="48" cy="50" r="9" className={PAGE} />
        <path d="M32 93l28-30 20 18 14-12 18 18v6Z" className={INK} />
      </g>
    </>
  ),
  audio: (
    <>
      <g className={TIP_RIGHT}>
        <Screen x={40} y={18} w={100} h={68} fill={BACK} />
      </g>
      <Screen x={22} y={32} w={108} h={69} />
      {[14, 30, 46, 24, 52, 36, 18, 40, 22].map((h, i) => (
        <rect
          key={i}
          x={33 + i * 10}
          y={66.5 - h / 2}
          width="6"
          height={h}
          rx="3"
          className={cn(i % 2 ? CLIP : INK, MOVE, "origin-center", i % 2 ? "motion-safe:delay-25 motion-safe:poke:scale-y-125" : "motion-safe:poke:scale-y-75")}
        />
      ))}
    </>
  ),
  pdf: (
    <>
      <Sheet />
      <Bars x={58} y={38} widths={[32, 40]} />
      <g className={NUDGE}>
        <rect x="32" y="62" width="60" height="28" rx="4" className={PHOTO} />
        <path d="M42 83V69h5a4 4 0 0 1 0 8h-5M57 69v14h3a7 7 0 0 0 0-14ZM73 83V69h9M73 76h7" strokeWidth="3.5" strokeLinejoin="round" className={LINE} />
      </g>
    </>
  ),
  doc: (
    <>
      <g className={TIP_LEFT}>
        <rect x="40" y="18" width="62" height="80" rx="6" className={BACK} />
      </g>
      <g className={UP}>
        <Sheet />
        <Bars x={58} y={42} widths={[40, 40, 40, 24]} />
      </g>
    </>
  ),
  "brand-asset": (
    <Folder>
      <g className={TIP_LEFT}>
        <circle cx="54" cy="44" r="20" className={CLIP} />
      </g>
      <g className={UP_LATE}>
        <rect x="68" y="22" width="34" height="40" rx="4" className={PAGE} />
      </g>
      <g className={TIP_RIGHT}>
        <path d="M112 22l24 40H90Z" className={PHOTO} />
      </g>
    </Folder>
  ),
  archived: (
    <>
      <g className={UP}>
        <rect x="24" y="30" width="112" height="22" rx="6" className={FRONT} />
      </g>
      <rect x="32" y="54" width="96" height="47" rx="6" className={BACK} />
      <rect x="62" y="64" width="36" height="10" rx="5" className={FRONT} />
    </>
  ),
} satisfies Record<string, React.ReactNode>;

const EMBLEMS = {
  /* Sign in, invitation, magic link. */
  envelope: (
    <>
      <rect x="28" y="36" width="104" height="65" rx="6" className={BACK} />
      <g className={`${MOVE} motion-safe:poke:-translate-y-3`}>
        <rect x="42" y="16" width="76" height="62" rx="4" className={PAGE} />
        <Bars x={54} y={28} widths={[52, 40]} />
      </g>
      <path d="M28 50l52 30 52-30v45a6 6 0 0 1-6 6H34a6 6 0 0 1-6-6Z" className={FRONT} />
      <g className={POP}>
        <circle cx="122" cy="36" r="14" className={CLIP} />
        <path d="M116 36l4 4 8-8" strokeWidth="4" strokeLinecap="round" strokeLinejoin="round" className={LINE} />
      </g>
    </>
  ),
  /* The client portal says hello: their film on a screen, the work behind it. */
  welcome: (
    <>
      <g className={TIP_LEFT}>
        <Screen x={18} y={26} w={60} h={46} fill={CLIP} />
      </g>
      <g className={TIP_RIGHT}>
        <Screen x={82} y={26} w={60} h={46} fill={PHOTO} />
      </g>
      <Screen x={34} y={36} w={92} h={56} />
      <rect x="66" y="92" width="28" height="9" rx="2" className={BACK} />
      <g className={NUDGE}>
        <Play x={72} y={52} s={1.1} />
      </g>
      <g className={POP}>
        <path d="M124 8l4 9 9 4-9 4-4 9-4-9-9-4 9-4Z" className={PAGE} />
      </g>
    </>
  ),
  "guest-link": (
    <>
      <g className={TIP_LEFT}>
        <Screen x={26} y={22} w={82} h={58} fill={BACK} />
      </g>
      <Screen x={40} y={32} w={92} h={62} />
      <Play x={76} y={46} />
      <g className={`${MOVE} motion-safe:poke:translate-x-1`}>
        <rect x="24" y="72" width="42" height="24" rx="12" strokeWidth="8" className="fill-none stroke-folder-clip" />
      </g>
      <g className={`${MOVE} motion-safe:poke:-translate-x-1`}>
        <rect x="52" y="72" width="42" height="24" rx="12" strokeWidth="8" className="fill-none stroke-folder-page" />
      </g>
    </>
  ),
  denied: (
    <>
      <Folder />
      <g className={`${MOVE} origin-bottom motion-safe:poke:-rotate-6`}>
        <path d="M68 58V45a12 12 0 0 1 24 0v13" strokeWidth="7" className="fill-none stroke-folder-photo" />
        <rect x="58" y="54" width="44" height="34" rx="6" className={PAGE} />
        <circle cx="80" cy="68" r="5" className={INK} />
        <rect x="77.5" y="70" width="5" height="10" rx="2" className={INK} />
      </g>
    </>
  ),
  "not-found": (
    <Folder>
      <g className={`${MOVE} origin-bottom motion-safe:poke:rotate-6 motion-safe:poke:-translate-y-2`}>
        <g transform="rotate(8 92 44)">
          <rect x="68" y="12" width="48" height="56" rx="4" className={PAGE} />
          <path d="M83 26a9 9 0 1 1 13 8c-3 2-4 3-4 7" strokeWidth="5" strokeLinecap="round" className={LINE} />
          <circle cx="92" cy="49" r="3" className={INK} />
        </g>
      </g>
    </Folder>
  ),
} satisfies Record<string, React.ReactNode>;

const EMPTY = {
  folder: <Folder />,
  inbox: (
    <>
      <path d="M46 30h68l18 44H28Z" className={BACK} />
      <g className={`${MOVE} motion-safe:poke:-translate-y-2`}>
        <rect x="54" y="18" width="52" height="56" rx="4" className={CLIP} />
        <Check d="M68 40l9 9 16-17" />
      </g>
      <path d="M24 64h34a22 22 0 0 0 44 0h34v31a6 6 0 0 1-6 6H30a6 6 0 0 1-6-6Z" className={FRONT} />
    </>
  ),
  tasks: (
    <>
      <rect x="26" y="14" width="32" height="87" rx="6" className={BACK} />
      <rect x="64" y="14" width="32" height="87" rx="6" className={BACK} />
      <rect x="102" y="14" width="32" height="87" rx="6" className={BACK} />
      <rect x="30" y="20" width="24" height="18" rx="3" className={FRONT} />
      <rect x="30" y="42" width="24" height="18" rx="3" className={FRONT} />
      <rect x="106" y="20" width="24" height="18" rx="3" className={CLIP} />
      <g className={`${MOVE} origin-center motion-safe:poke:-rotate-6 motion-safe:poke:-translate-y-2`}>
        <rect x="68" y="34" width="24" height="30" rx="3" className={PAGE} />
        <path d="M73 43h14M73 50h9" strokeWidth="3" strokeLinecap="round" className={LINE} />
      </g>
    </>
  ),
  videos: (
    <>
      <path d="M78 87h60a6 6 0 0 1 6 6v2a6 6 0 0 1-6 6H78Z" className={BACK} />
      {[102, 116, 130].map((x) => (
        <rect key={x} x={x} y="91" width="7" height="6" rx="1" className={INK} />
      ))}
      <g className={`${MOVE} origin-center motion-safe:poke:rotate-45`}>
        <circle cx="76" cy="58" r="43" className={FRONT} />
        {[0, 72, 144, 216, 288].map((turn) => (
          <circle key={turn} cx="76" cy="33" r="11" transform={`rotate(${turn} 76 58)`} className={INK} />
        ))}
        <circle cx="76" cy="58" r="8" className={PAGE} />
      </g>
    </>
  ),
  scripts: (
    <>
      <g className={TIP_LEFT}>
        <rect x="36" y="20" width="62" height="78" rx="6" className={BACK} />
      </g>
      <Sheet fill={PAGE} />
      <Bars x={58} y={40} widths={[40, 28]} />
      <g className={`${MOVE} motion-safe:poke:translate-x-1.5 motion-safe:poke:-translate-y-1`}>
        <path d="M92 92l4-16 30-30 12 12-30 30Z" className={PHOTO} />
        <path d="M92 92l4-16 12 12Z" className={INK} />
      </g>
    </>
  ),
  storyboards: (
    <>
      <g className={`${MOVE} motion-safe:poke:-translate-x-1.5`}>
        <Screen x={16} y={20} w={72} h={41} fill={PHOTO} />
      </g>
      <g className={`${MOVE} motion-safe:poke:translate-x-1.5`}>
        <Screen x={72} y={20} w={72} h={41} fill={CLIP} />
      </g>
      <g className={UP}>
        <Screen x={32} y={47} w={96} h={54} />
        <rect x="69" y="71" width="22" height="6" rx="3" className={INK} />
        <rect x="77" y="63" width="6" height="22" rx="3" className={INK} />
      </g>
    </>
  ),
  review: (
    <>
      <rect x="30" y="50" width="86" height="51" rx="6" className={FRONT} />
      <g className={`${MOVE} origin-bottom-left motion-safe:poke:-rotate-12`}>
        <rect x="30" y="32" width="86" height="16" rx="4" className={PHOTO} />
        <path d="M44 32h12l-9 16H35ZM70 32h12l-9 16H61ZM96 32h12l-9 16H87Z" className={INK} />
      </g>
      <Play x={63} y={64} />
      <g className={POP}>
        <circle cx="120" cy="82" r="19" className={CLIP} />
        <Check d="M111 82l6 6 11-12" />
      </g>
    </>
  ),
  search: (
    <>
      <Folder />
      <g className={`${MOVE} motion-safe:poke:-translate-x-2 motion-safe:poke:-translate-y-1`}>
        <path d="M108 66l24 24" strokeWidth="12" strokeLinecap="round" className="fill-none stroke-folder-photo" />
        <circle cx="94" cy="52" r="24" className={PAGE} />
        <circle cx="94" cy="52" r="15" className={INK} />
      </g>
    </>
  ),
  deleted: (
    <>
      <path d="M48 44h64l-5 51a6 6 0 0 1-6 6H59a6 6 0 0 1-6-6Z" className={FRONT} />
      <path d="M66 56v32M80 56v32M94 56v32" strokeWidth="5" strokeLinecap="round" className={LINE} />
      <g className={`${MOVE} origin-bottom-left motion-safe:poke:-rotate-12 motion-safe:poke:-translate-y-1`}>
        <rect x="68" y="20" width="24" height="12" rx="4" className={PHOTO} />
        <rect x="40" y="28" width="80" height="12" rx="4" className={PHOTO} />
      </g>
    </>
  ),
  chat: (
    <>
      <g className={UP}>
        <path d="M62 16h66a8 8 0 0 1 8 8v36a8 8 0 0 1-8 8h-4v14l-18-14H62a8 8 0 0 1-8-8V24a8 8 0 0 1 8-8Z" className={CLIP} />
      </g>
      <g className={`${MOVE} origin-bottom-left motion-safe:delay-25 motion-safe:poke:scale-105`}>
        <path d="M32 40h58a8 8 0 0 1 8 8v32a8 8 0 0 1-8 8H52l-22 13V88a8 8 0 0 1-6-8V48a8 8 0 0 1 8-8Z" className={FRONT} />
        <circle cx="44" cy="64" r="5" className={INK} />
        <circle cx="61" cy="64" r="5" className={INK} />
        <circle cx="78" cy="64" r="5" className={INK} />
      </g>
    </>
  ),
  invoices: (
    <>
      <g className={`${MOVE} origin-bottom motion-safe:poke:-translate-y-2 motion-safe:poke:-rotate-3`}>
        <rect x="40" y="18" width="70" height="46" rx="4" className={CLIP} />
        <circle cx="75" cy="36" r="9" className={INK} />
      </g>
      <rect x="28" y="40" width="104" height="61" rx="6" className={FRONT} />
      <rect x="96" y="58" width="42" height="26" rx="4" className={BACK} />
      <circle cx="108" cy="71" r="5" className={PAGE} />
    </>
  ),
  team: (
    <>
      <g className={`${MOVE} motion-safe:poke:-translate-x-1.5`}>
        <Person cx={42} cy={52} r={12} fill={PHOTO} />
      </g>
      <g className={`${MOVE} motion-safe:poke:translate-x-1.5`}>
        <Person cx={118} cy={52} r={12} fill={CLIP} />
      </g>
      <g className={UP}>
        <Person cx={80} cy={40} r={17} fill={FRONT} />
      </g>
    </>
  ),
} satisfies Record<string, React.ReactNode>;

/** The folders are FolderArt's. */
const FOLDERS = { "folder-empty": "empty-folder", "folder-peek": "folder", "folder-film": "film-folder" } as const;

export type CodecObject = keyof typeof OBJECTS | keyof typeof FOLDERS;
export type CodecEmblem = keyof typeof EMBLEMS;
export type CodecEmpty = keyof typeof EMPTY;
export type CodecArtName = CodecObject | `emblem-${CodecEmblem}` | `empty-${CodecEmpty}`;

export const CODEC_ART_NAMES: readonly CodecArtName[] = [
  ...(Object.keys(FOLDERS) as CodecObject[]),
  ...(Object.keys(OBJECTS) as CodecObject[]),
  ...(Object.keys(EMBLEMS) as CodecEmblem[]).map((name) => `emblem-${name}` as const),
  ...(Object.keys(EMPTY) as CodecEmpty[]).map((name) => `empty-${name}` as const),
];

function drawing(name: CodecArtName): React.ReactNode {
  if (name.startsWith("emblem-")) return EMBLEMS[name.slice(7) as CodecEmblem];
  if (name.startsWith("empty-")) return EMPTY[name.slice(6) as CodecEmpty];
  return OBJECTS[name as keyof typeof OBJECTS];
}

export function CodecArt({ name, lit, glyph, className }: { name: CodecArtName; lit?: boolean; /** What it stands for in a grid: `data-glyph`. */ glyph?: string; className?: string }) {
  const folder = FOLDERS[name as keyof typeof FOLDERS];
  const art = folder ? <FolderArt shape={folder} glyph={glyph} className={cn("w-32", className)} /> : null;
  if (art) return lit ? <span data-lit="" className="contents">{art}</span> : art;
  return (
    <svg data-art={name} data-glyph={glyph} data-lit={lit ? "" : undefined} aria-hidden="true" focusable="false" viewBox="0 0 160 110" className={cn("w-32", className)}>
      {drawing(name)}
    </svg>
  );
}

