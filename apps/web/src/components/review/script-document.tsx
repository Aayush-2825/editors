/**
 * A script's blocks to read: a published version for the team, the client and a guest, and
 * the other views of a draft. Nothing here reaches the studio's code; what a card shows is
 * given by whoever renders (`renderCard`).
 */
import * as React from "react";
import type { ScriptBlock, ScriptInline, ScriptTableContent, ScriptText } from "@repo/shared";
import { cn } from "@/lib/cn";
import { safeHref } from "@/lib/safe-href";

export type RenderCard = (block: ScriptBlock) => React.ReactNode;

function Text({ text, styles }: ScriptText) {
  return (
    <span
      className={cn(
        styles.bold && "font-semibold",
        styles.italic && "italic",
        styles.code && "font-mono",
        styles.underline && styles.strike ? "underline line-through" : styles.underline ? "underline" : styles.strike && "line-through",
      )}
    >
      {text}
    </span>
  );
}

const Inline = ({ parts }: { parts: readonly ScriptInline[] }) => (
  <>
    {parts.map((part, at) => {
      if (part.type !== "link") return <Text key={at} {...part} />;
      const words = part.content.map((inner, n) => <Text key={n} {...inner} />);
      const href = safeHref(part.href);
      return href ? (
        <a key={at} href={href} target="_blank" rel="noreferrer noopener" className="text-fg-strong underline">
          {words}
        </a>
      ) : (
        <React.Fragment key={at}>{words}</React.Fragment>
      );
    })}
  </>
);

const wordsOf = (block: ScriptBlock) => (block.content && !("rows" in block.content) ? <Inline parts={block.content} /> : null);

const Table = ({ content }: { content: ScriptTableContent }) => (
  <div className="overflow-x-auto">
    <table className="w-full border-collapse text-left text-body">
      <tbody>
        {content.rows.map((row, at) => (
          <tr key={at} className="border-b border-subtle">
            {row.cells.map((cell, n) => (
              <td key={n} className="px-2 py-1 align-top">
                <Inline parts={cell.content} />
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  </div>
);

const said = (value: unknown) => String(value ?? "").trim();

function Content({ block, number, renderCard }: { block: ScriptBlock; number: number; renderCard: RenderCard }) {
  const { type, props } = block;
  switch (type) {
    case "heading":
      return <h3 className="pt-3 text-section text-fg-strong">{wordsOf(block)}</h3>;
    case "scriptSection":
      return (
        <div className="pt-4">
          <h3 className="text-section text-fg-strong">{said(props.title) || "Untitled section"}</h3>
          {said(props.durationSeconds) ? <p className="text-caption text-fg-muted">{`${said(props.durationSeconds)} seconds`}</p> : null}
          {said(props.notes) ? <p className="text-body-sm text-fg-secondary">{`Team notes: ${said(props.notes)}`}</p> : null}
        </div>
      );
    case "sceneBlock":
      return (
        <div className="border-t border-subtle pt-3">
          <p className="text-caption text-fg-muted">{["Scene", said(props.location), said(props.timeOfDay)].filter(Boolean).join(" · ")}</p>
          <h3 className="text-section text-fg-strong">{wordsOf(block)}</h3>
        </div>
      );
    case "shotBlock":
      return (
        <div className="border-l-2 border-subtle pl-3">
          <p className="text-caption text-fg-muted">
            {["Shot", said(props.shotNumber), said(props.size), said(props.movement), said(props.durationSeconds) && `${said(props.durationSeconds)} s`]
              .filter(Boolean)
              .join(" · ")}
          </p>
          <p className="text-body text-fg-primary">{wordsOf(block)}</p>
        </div>
      );
    case "bulletListItem":
      return (
        <p className="flex gap-2 text-body text-fg-primary">
          <span aria-hidden="true">•</span>
          <span>{wordsOf(block)}</span>
        </p>
      );
    case "numberedListItem":
      return (
        <p className="flex gap-2 text-body text-fg-primary">
          <span className="tabular-nums">{`${number}.`}</span>
          <span className="min-w-0">{wordsOf(block)}</span>
        </p>
      );
    case "checkListItem":
      return (
        <p className="text-body text-fg-primary">
          {props.checked === true ? "☑ " : "☐ "}
          {wordsOf(block)}
        </p>
      );
    case "quote":
      return <blockquote className="border-l-2 border-control pl-3 text-body text-fg-secondary">{wordsOf(block)}</blockquote>;
    case "codeBlock":
      return <pre className="overflow-x-auto bg-inset px-3 py-2 font-mono text-mono text-fg-primary">{wordsOf(block)}</pre>;
    case "divider":
      return <hr className="border-subtle" />;
    case "table":
      return block.content && "rows" in block.content ? <Table content={block.content} /> : null;
    case "paragraph":
    case "toggleListItem":
      return <p className="min-h-5 text-body whitespace-pre-wrap text-fg-primary">{wordsOf(block)}</p>;
    default:
      return <>{renderCard(block)}</>;
  }
}

export function ScriptBlocks({ blocks, renderCard }: { blocks: readonly ScriptBlock[]; renderCard: RenderCard }) {
  // Numbered items count on until something else comes between them.
  const numbers: number[] = [];
  for (const block of blocks) numbers.push(block.type === "numberedListItem" ? (numbers.at(-1) ?? 0) + 1 : 0);
  return (
    <div className="flex flex-col gap-2 break-words">
      {blocks.map((block, at) => (
        <div key={block.id} data-block={block.id}>
          <Content block={block} number={numbers[at]!} renderCard={renderCard} />
          {block.children.length > 0 ? (
            <div className="pt-2 pl-6">
              <ScriptBlocks blocks={block.children} renderCard={renderCard} />
            </div>
          ) : null}
        </div>
      ))}
    </div>
  );
}
