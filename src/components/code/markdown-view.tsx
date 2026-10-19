"use client";

/**
 * Markdown renderer for chat messages, the agent transcript and `man` pages in
 * the terminal.
 *
 * This is a hand-written block parser plus an inline parser. It is deliberately
 * not a general-purpose HTML builder: it produces React elements directly, so
 * the untrusted text a model returns can never become raw markup. Every string
 * in the output goes through a React text node, which means an assistant
 * message containing `<script>` renders as visible characters and nothing else.
 *
 * Supported block forms, all exercised by the chat UI:
 *
 *   headings, paragraphs, block quotes, thematic breaks
 *   ordered and unordered lists (nested, by indentation)
 *   fenced code blocks with an optional language or `path lang` spec
 *   indented code blocks
 *   tables with a header row and a delimiter row
 *
 * Supported inline forms:
 *
 *   `code`, **bold**, *italic*, ~~strike~~, [text](target), autolinked URLs,
 *   and ordered/unordered markers inside list items.
 */

import { Fragment, type ReactNode } from "react";

export interface MarkdownViewProps {
  text: string;
  className?: string;
  /** Rendered when a fenced block declares `path`, so the IDE can offer "open". */
  onOpenPath?: (path: string) => void;
  /** True when the message is being streamed; suppresses the trailing caret. */
  streaming?: boolean;
}

interface Block {
  kind: "paragraph" | "heading" | "code" | "quote" | "list" | "hr" | "table" | "raw";
  level?: number;
  lang?: string;
  path?: string;
  text?: string;
  lines?: string[];
  rows?: string[][];
  ordered?: boolean;
  items?: Array<{ depth: number; ordered: boolean; text: string }>;
  blocks?: Block[];
}

function parseFenceInfo(info: string): { lang: string; path: string | null } {
  const trimmed = info.trim();
  if (!trimmed) return { lang: "", path: null };
  // The response contract in ai-modes.ts uses ```path src/example.ts
  if (/^path\s+/.test(trimmed)) {
    const path = trimmed.replace(/^path\s+/, "").trim();
    const dot = path.lastIndexOf(".");
    return { lang: dot === -1 ? "" : path.slice(dot + 1), path };
  }
  const first = trimmed.split(/\s+/)[0];
  return { lang: first, path: null };
}

/** Split markdown source into blocks. Exported for tests and for the terminal's `man`. */
export function parseBlocks(source: string): Block[] {
  const lines = source.replace(/\r\n/g, "\n").split("\n");
  const blocks: Block[] = [];
  let index = 0;

  const pushParagraph = (buffer: string[]) => {
    if (buffer.length) {
      blocks.push({ kind: "paragraph", text: buffer.join("\n").trim() });
      buffer.length = 0;
    }
  };

  while (index < lines.length) {
    const line = lines[index];

    if (line.trim() === "") {
      index++;
      continue;
    }

    // Fenced code.
    const fence = /^(\s*)(`{3,}|~{3,})\s*(.*)$/.exec(line);
    if (fence) {
      const marker = fence[2][0];
      const markerLength = fence[2].length;
      const body: string[] = [];
      const { lang, path } = parseFenceInfo(fence[3]);
      index++;
      while (index < lines.length) {
        const closing = new RegExp(`^\\s*${marker === "`" ? "`" : "~"}{${markerLength},}\\s*$`);
        if (closing.test(lines[index])) {
          index++;
          break;
        }
        body.push(lines[index]);
        index++;
      }
      blocks.push({ kind: "code", lang, path, text: body.join("\n") });
      continue;
    }

    if (/^\s*(-{3,}|\*{3,}|_{3,})\s*$/.test(line)) {
      blocks.push({ kind: "hr" });
      index++;
      continue;
    }

    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    if (heading) {
      blocks.push({ kind: "heading", level: heading[1].length, text: heading[2] });
      index++;
      continue;
    }

    // Table: a line with pipes followed by a delimiter row.
    if (line.includes("|") && index + 1 < lines.length && /^\s*\|?\s*:?-{2,}/.test(lines[index + 1])) {
      const header = splitRow(line);
      const rows: string[][] = [header];
      index += 2;
      while (index < lines.length && lines[index].includes("|")) {
        rows.push(splitRow(lines[index]));
        index++;
      }
      blocks.push({ kind: "table", rows });
      continue;
    }

    if (/^\s*>\s?/.test(line)) {
      const quote: string[] = [];
      while (index < lines.length && /^\s*>\s?/.test(lines[index])) {
        quote.push(lines[index].replace(/^\s*>\s?/, ""));
        index++;
      }
      blocks.push({ kind: "quote", blocks: parseBlocks(quote.join("\n")) });
      continue;
    }

    const listMarker = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/.exec(line);
    if (listMarker) {
      const items: Array<{ depth: number; ordered: boolean; text: string }> = [];
      while (index < lines.length) {
        const marker = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/.exec(lines[index]);
        if (!marker) {
          // A continuation line of the previous item (indented, no marker).
          const continuation = /^(\s{2,})(.*)$/.exec(lines[index]);
          if (continuation && items.length) {
            items[items.length - 1].text += `\n${continuation[2]}`;
            index++;
            continue;
          }
          break;
        }
        const depth = Math.floor(marker[1].replace(/\t/g, "  ").length / 2);
        const ordered = /\d/.test(marker[2]);
        items.push({ depth, ordered, text: marker[3] });
        index++;
      }
      blocks.push({ kind: "list", items });
      continue;
    }

    // Indented code block.
    if (/^(?: {4}|\t)/.test(line)) {
      const body: string[] = [];
      while (index < lines.length && (/^(?: {4}|\t)/.test(lines[index]) || lines[index].trim() === "")) {
        if (lines[index].trim() === "" && !/^(\s{4}|\t)/.test(lines[index])) break;
        body.push(lines[index].replace(/^(?: {4}|\t)/, ""));
        index++;
      }
      blocks.push({ kind: "code", lang: "", path: null, text: body.join("\n").replace(/\n+$/, "") });
      continue;
    }

    const paragraph: string[] = [];
    while (
      index < lines.length &&
      lines[index].trim() !== "" &&
      !/^\s*(#{1,6}\s|>|```|~~~)/.test(lines[index]) &&
      !/^(\s*)([-*+]|\d+[.)])\s+/.test(lines[index]) &&
      !/^\s*(-{3,}|\*{3,}|_{3,})\s*$/.test(lines[index])
    ) {
      paragraph.push(lines[index]);
      index++;
    }
    pushParagraph(paragraph);
  }

  return blocks;
}

function splitRow(line: string): string[] {
  return line
    .trim()
    .replace(/^\||\|$/g, "")
    .split("|")
    .map((cell) => cell.trim());
}

// ---------------------------------------------------------------------------
// Inline parsing
// ---------------------------------------------------------------------------

const INLINE_PATTERN = new RegExp(
  [
    /(`[^`\n]+`)/,
    /(\*\*[^*\n]+\*\*)/,
    /(__[^_\n]+__)/,
    /(\*[^*\n]+\*)/,
    /(_[^_\n]+_)/,
    /(~~[^~\n]+~~)/,
    /(\[[^\]\n]+\]\([^)\s]+\))/,
    /(https?:\/\/[^\s<>"')]+|\bwww\.[^\s<>"')]+)/,
  ]
    .map((pattern) => pattern.source)
    .join("|"),
  "g",
);

/** Parse inline markdown into React nodes. Never produces raw HTML. */
export function parseInline(text: string): ReactNode[] {
  const out: ReactNode[] = [];
  let cursor = 0;
  let match: RegExpExecArray | null;
  let key = 0;
  INLINE_PATTERN.lastIndex = 0;

  while ((match = INLINE_PATTERN.exec(text))) {
    if (match.index > cursor) out.push(<Fragment key={`t${key++}`}>{text.slice(cursor, match.index)}</Fragment>);
    const token = match[0];
    let rendered: ReactNode = token;

    if (token.startsWith("`")) {
      rendered = (
        <code key={`c${key++}`} className="px-1 py-px rounded bg-white/10 text-[0.92em] text-emerald-200/90 font-mono">
          {token.slice(1, -1)}
        </code>
      );
    } else if (token.startsWith("**") || token.startsWith("__")) {
      rendered = (
        <strong key={`b${key++}`} className="font-semibold text-white">
          {token.slice(2, -2)}
        </strong>
      );
    } else if (token.startsWith("~~")) {
      rendered = (
        <s key={`s${key++}`} className="opacity-60">
          {token.slice(2, -2)}
        </s>
      );
    } else if (token.startsWith("[")) {
      const close = token.indexOf("](");
      const label = token.slice(1, close);
      const target = token.slice(close + 2, -1);
      const external = /^https?:/i.test(target);
      rendered = (
        <a
          key={`a${key++}`}
          href={target}
          target={external ? "_blank" : undefined}
          rel={external ? "noreferrer noopener" : undefined}
          className="text-sky-300 underline decoration-sky-400/50 underline-offset-2 hover:decoration-sky-300 break-all"
        >
          {label}
        </a>
      );
    } else if (token.startsWith("http") || token.startsWith("www.")) {
      const href = token.startsWith("www.") ? `https://${token}` : token;
      rendered = (
        <a
          key={`l${key++}`}
          href={href}
          target="_blank"
          rel="noreferrer noopener"
          className="text-sky-300 underline decoration-sky-400/50 underline-offset-2 break-all"
        >
          {token}
        </a>
      );
    } else if (token.startsWith("*") || token.startsWith("_")) {
      rendered = (
        <em key={`i${key++}`} className="italic">
          {token.slice(1, -1)}
        </em>
      );
    }

    out.push(rendered);
    cursor = match.index + token.length;
  }

  if (cursor < text.length) out.push(<Fragment key={`t${key++}`}>{text.slice(cursor)}</Fragment>);
  return out;
}

function renderList(items: Array<{ depth: number; ordered: boolean; text: string }>, keyBase: string): ReactNode[] {
  if (items.length === 0) return [];
  type Node = { ordered: boolean; depth: number; item: string; children: Node[] };

  // Build a tree from the indentation levels. A marker at depth d becomes a
  // child of the last node at depth d-1; if that does not exist it is promoted
  // to the nearest available parent, which is what happens when an author
  // skips a level.
  const roots: Node[] = [];
  const stack: Node[] = [];
  for (const item of items) {
    const node: Node = { ordered: item.ordered, depth: item.depth, item: item.text, children: [] };
    while (stack.length && stack[stack.length - 1].depth >= item.depth) stack.pop();
    const parent = stack[stack.length - 1];
    if (parent) parent.children.push(node);
    else roots.push(node);
    stack.push(node);
  }

  const renderNode = (node: Node, key: string): ReactNode => {
    const body = (
      <span className="whitespace-pre-wrap">
        {node.item.split("\n").map((line, lineIndex) => (
          <span key={lineIndex} className="block">
            {parseInline(line)}
          </span>
        ))}
      </span>
    );
    const nested = node.children.length ? (
      <span className="block mt-1">
        {renderNodeList(node.children, `${key}-n`)}
      </span>
    ) : null;
    return (
      <li key={key} className="pl-0.5">
        {body}
        {nested}
      </li>
    );
  };

  function renderNodeList(nodes: Node[], key: string): ReactNode {
    const ordered = nodes.every((node) => node.ordered);
    const inner = nodes.map((node, index) => renderNode(node, `${key}-${index}`));
    return ordered ? (
      <ol className="list-decimal pl-5 space-y-1 marker:text-white/35">{inner}</ol>
    ) : (
      <ul className="list-disc pl-5 space-y-1 marker:text-white/35">{inner}</ul>
    );
  }

  return [
    <div key={`${keyBase}-wrap`}>{renderNodeList(roots, keyBase)}</div>,
  ];
}

/**
 * Render markdown. `onOpenPath` lets a ` ```path x.ts ` block become a button
 * that opens the file in the editor.
 */
export function MarkdownView({ text, className = "", onOpenPath, streaming }: MarkdownViewProps) {
  const blocks = parseBlocks(text);

  return (
    <div className={`xak-markdown text-[12.5px] leading-relaxed text-white/75 space-y-2 ${className}`}>
      {blocks.map((block, index) => {
        const key = `${block.kind}-${index}`;
        switch (block.kind) {
          case "heading":
            return (
              <h3
                key={key}
                className={[
                  "font-bold text-white",
                  block.level === 1 ? "text-[15px] mt-3" : block.level === 2 ? "text-[14px] mt-3" : "text-[13px] mt-2",
                ].join(" ")}
              >
                {parseInline(block.text ?? "")}
              </h3>
            );
          case "hr":
            return <hr key={key} className="border-white/10" />;
          case "code":
            return (
              <CodeBlock
                key={key}
                lang={block.lang ?? ""}
                path={block.path ?? null}
                text={block.text ?? ""}
                onOpenPath={onOpenPath}
              />
            );
          case "quote":
            return (
              <blockquote key={key} className="border-l-2 border-sky-500/60 pl-3 text-white/65 italic">
                {renderBlocks(block.blocks ?? [], key, onOpenPath)}
              </blockquote>
            );
          case "list":
            return <Fragment key={key}>{renderList(block.items ?? [], key)}</Fragment>;
          case "table":
            return (
              <div key={key} className="overflow-x-auto">
                <table className="w-full text-[11.5px] border-collapse">
                  <thead>
                    <tr className="border-b border-white/15">
                      {(block.rows?.[0] ?? []).map((cell, cellIndex) => (
                        <th key={cellIndex} className="text-left px-2 py-1 font-semibold text-white/85 whitespace-nowrap">
                          {parseInline(cell)}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {(block.rows ?? []).slice(1).map((row, rowIndex) => (
                      <tr key={rowIndex} className="border-b border-white/5 even:bg-white/[0.02]">
                        {row.map((cell, cellIndex) => (
                          <td key={cellIndex} className="px-2 py-1 align-top">
                            {parseInline(cell)}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            );
          default: {
            const text2 = block.text ?? "";
            if (!text2) return null;
            return (
              <p key={key} className="whitespace-pre-wrap break-words">
                {parseInline(text2)}
                {streaming && index === blocks.length - 1 ? (
                  <span className="ml-0.5 inline-block h-3 w-[6px] animate-pulse bg-sky-400 align-middle" />
                ) : null}
              </p>
            );
          }
        }
      })}
    </div>
  );
}

function renderBlocks(blocks: Block[], keyBase: string, onOpenPath?: (path: string) => void): ReactNode[] {
  return blocks.map((block, index) => {
    const key = `${keyBase}-${index}`;
    if (block.kind === "code") {
      return <CodeBlock key={key} lang={block.lang ?? ""} path={block.path ?? null} text={block.text ?? ""} onOpenPath={onOpenPath} />;
    }
    if (block.kind === "heading") return <p key={key} className="font-semibold text-white">{parseInline(block.text ?? "")}</p>;
    if (block.kind === "paragraph") return <p key={key}>{parseInline(block.text ?? "")}</p>;
    if (block.kind === "list") return <Fragment key={key}>{renderList(block.items ?? [], key)}</Fragment>;
    return <p key={key}>{parseInline(block.text ?? "")}</p>;
  });
}

function CodeBlock({
  lang,
  path,
  text,
  onOpenPath,
}: {
  lang: string;
  path: string | null;
  text: string;
  onOpenPath?: (path: string) => void;
}) {
  const copy = () => {
    if (typeof navigator !== "undefined" && navigator.clipboard) void navigator.clipboard.writeText(text);
  };
  return (
    <div className="rounded border border-white/10 overflow-hidden">
      <div className="flex items-center gap-1.5 px-2 h-[24px] bg-black/40 border-b border-white/10">
        <span className="text-[9px] font-bold uppercase tracking-widest text-white/35">{lang || "text"}</span>
        {path && onOpenPath ? (
          <button
            type="button"
            onClick={() => onOpenPath(path)}
            className="text-[9px] font-bold uppercase text-sky-300 hover:underline"
            title={`Open ${path} in the editor`}
          >
            open
          </button>
        ) : null}
        <div className="flex-1" />
        <button type="button" onClick={copy} className="text-[9px] font-bold uppercase text-white/35 hover:text-white/80">
          copy
        </button>
      </div>
      <pre className="px-3 py-2 overflow-x-auto text-[11.5px] leading-[1.5] font-mono text-emerald-100/85 bg-black/25">
        {text}
      </pre>
    </div>
  );
}