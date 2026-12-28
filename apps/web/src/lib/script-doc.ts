/** What the web works out from a script's blocks: running time, the shot list and hooks. */
import { eachScriptBlock, scriptBlockText, type ScriptBlock } from "@repo/shared";

export const WORDS_PER_MINUTE = 150;

/** Writing that puts no space between words, so that counting words says nothing. */
const UNSPACED = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/gu;

export const clock = (seconds: number) => `${Math.floor(seconds / 60)}:${String(Math.round(seconds) % 60).padStart(2, "0")}`;

const prop = (block: ScriptBlock, name: string) => String(block.props[name] ?? "").trim();
const seconds = (value: string) => {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : 0;
};

/** A section that opens the video: several of them are variants of which one is used. */
export const isHook = (block: ScriptBlock) => block.type === "scriptSection" && /^hook\b/i.test(prop(block, "title"));

export interface SceneTime {
  id: string;
  title: string;
  seconds: number;
  /** A hook variant after the first: shown, and left out of the total. */
  isAlternative: boolean;
}

export interface RunningTime {
  /** Null where nothing can be estimated. */
  total: number | null;
  scenes: SceneTime[];
}

/** Words that are said: not headings, notes, scene lines or what a shot shows. */
const SPOKEN = new Set(["paragraph", "bulletListItem", "numberedListItem", "checkListItem", "toggleListItem", "quote", "table"]);
const HEADS = new Set(["scriptSection", "sceneBlock", "heading"]);

/** Spoken words at 150 a minute plus the shots' durations, per scene and in all (§12.2 N1). */
export function runningTime(blocks: readonly ScriptBlock[], perMinute = WORDS_PER_MINUTE): RunningTime {
  let words = "";
  const scenes: (SceneTime & { words: number; shots: number })[] = [];
  let open = { id: "", title: "Opening", seconds: 0, isAlternative: false, words: 0, shots: 0 };
  let hooks = 0;
  const close = () => {
    if (open.words > 0 || open.shots > 0) scenes.push(open);
  };
  for (const block of eachScriptBlock(blocks)) {
    if (HEADS.has(block.type)) {
      close();
      const hook = isHook(block);
      if (hook) hooks += 1;
      open = {
        id: block.id,
        title: scriptBlockText(block) || "Untitled scene",
        seconds: 0,
        isAlternative: hook && hooks > 1,
        words: 0,
        shots: 0,
      };
    } else if (block.type === "shotBlock") {
      open.shots += seconds(prop(block, "durationSeconds"));
    } else if (SPOKEN.has(block.type)) {
      const text = scriptBlockText(block);
      words += text;
      open.words += text.split(/\s+/).filter(Boolean).length;
    }
  }
  close();
  const timed = scenes.map(({ words: said, shots, ...scene }) => ({ ...scene, seconds: Math.round((said * 60) / perMinute + shots) }));
  const unspaced = words.match(UNSPACED)?.length ?? 0;
  if (unspaced > words.replace(/\s/g, "").length / 4) return { total: null, scenes: [] };
  return { total: timed.reduce((sum, scene) => sum + (scene.isAlternative ? 0 : scene.seconds), 0), scenes: timed };
}

export interface Shot {
  id: string;
  number: string;
  size: string;
  movement: string;
  location: string;
  description: string;
  durationSeconds: string;
  isDone: boolean;
  projectFileIds: string[];
}

export const fileIdsOf = (value: unknown) => String(value ?? "").split(",").filter(Boolean);

/** Every shot in order, with the location of the scene it stands in (§12.2 N3). */
export function shotList(blocks: readonly ScriptBlock[]): Shot[] {
  const shots: Shot[] = [];
  let location = "";
  for (const block of eachScriptBlock(blocks)) {
    if (block.type === "sceneBlock") location = prop(block, "location");
    if (block.type !== "shotBlock") continue;
    shots.push({
      id: block.id,
      number: prop(block, "shotNumber") || String(shots.length + 1),
      size: prop(block, "size"),
      movement: prop(block, "movement"),
      location,
      description: scriptBlockText(block),
      durationSeconds: prop(block, "durationSeconds"),
      isDone: block.props.isDone === true,
      projectFileIds: fileIdsOf(block.props.projectFileIds),
    });
  }
  return shots;
}

/** A cell that a spreadsheet would read as a formula is given a leading quote. */
const cell = (value: string) => `"${(/^[=+\-@\t\r]/.test(value) ? `'${value}` : value).replaceAll('"', '""')}"`;

export const shotCsv = (shots: readonly Shot[]) =>
  [
    ["Shot", "Size", "Movement", "Location", "Description", "Seconds", "Done", "Footage files"],
    ...shots.map((shot) => [shot.number, shot.size, shot.movement, shot.location, shot.description, shot.durationSeconds, shot.isDone ? "Yes" : "No", String(shot.projectFileIds.length)]),
  ]
    .map((row) => row.map(cell).join(","))
    .join("\r\n");

export const sectionTitles = (blocks: readonly ScriptBlock[]) =>
  [...eachScriptBlock(blocks)]
    .filter((block) => HEADS.has(block.type))
    .map((block) => scriptBlockText(block).trim().slice(0, 160))
    .filter(Boolean)
    .slice(0, 50);

export const strippedNotice = (count: number) =>
  count === 1 ? "1 block will not be shown to the client." : `${count} blocks will not be shown to the client.`;
