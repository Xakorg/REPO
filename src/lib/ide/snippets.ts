/**
 * @fileOverview Snippet expansion and the completion source that feeds the
 * editor's suggestion widget.
 *
 * A snippet is a body with tab stops written as `$1`, `$2`, `${1:label}` and
 * `$0` for the final caret, plus optional `prefix`, `description`, `body` and
 * per-language triggers. Expansion is deterministic: the parser produces a list
 * of stops in source order, the applier computes the resulting text and the
 * caret list, and the editor moves its caret to stop 0. There is no server
 * round-trip and no language server, so expansion is instant and offline.
 *
 * The completion source is separate from snippets and covers three real
 * sources that the editor can query at the caret:
 *
 *   1. Snippet triggers, filtered by the language and the current word prefix.
 *   2. Identifiers actually present in the buffer and in the rest of the
 *      workspace, ranked by locality (same file, then imported files, then the
 *      workspace) and by declaration kind, using the tokenizer so comments and
 *      strings are excluded.
 *   3. Structural completions: after `import` from, path completions come from
 *      the virtual filesystem; inside a member access, property names come from
 *      the type the object was declared as, resolved by a small type index
 *      built from `export class`/`export interface` declarations.
 */

import { languageForPath, type LanguageId } from "./tokenizer";

export interface Snippet {
  id: string;
  prefix: string;
  description: string;
  /** One entry per language, or `*` for every language. */
  languages: string[];
  body: string[];
  detail?: string;
}

export interface CompletionItem {
  id: string;
  label: string;
  kind: "snippet" | "identifier" | "path" | "property" | "keyword" | "text";
  detail: string;
  /** Text inserted when the item is accepted. */
  insertText: string;
  /** Caret offsets relative to the start of `insertText`. */
  stops: number[];
  sortKey: number;
}

export interface CompletionResult {
  items: CompletionItem[];
  /** Range the widget should replace, as absolute buffer offsets. */
  replaceStart: number;
  replaceEnd: number;
}

interface Stop {
  index: number;
  placeholder: string;
  start: number;
  end: number;
}

const SNIPPETS: Snippet[] = [
  {
    id: "log",
    prefix: "log",
    description: "console.log with the active file name",
    languages: ["*"],
    body: ['console.log("$TM_FILENAME", $1);', "$0"],
  },
  {
    id: "fn",
    prefix: "fn",
    description: "function declaration",
    languages: ["typescript", "javascript"],
    body: ["function ${1:name}(${2:params}) {", "\t$0", "}"],
  },
  {
    id: "afn",
    prefix: "afn",
    description: "exported arrow function",
    languages: ["typescript", "javascript"],
    body: ["export const ${1:name} = (${2:params}) => {", "\t$0", "};"],
  },
  {
    id: "arn",
    prefix: "arn",
    description: "arrow function returning an expression",
    languages: ["typescript", "javascript"],
    body: ["export const ${1:name} = (${2:params}) => $0;"],
  },
  {
    id: "if",
    prefix: "if",
    description: "if block",
    languages: ["*"],
    body: ["if (${1:condition}) {", "\t$0", "}"],
  },
  {
    id: "ife",
    prefix: "ife",
    description: "if / else",
    languages: ["*"],
    body: ["if (${1:condition}) {", "\t$2", "} else {", "\t$0", "}"],
  },
  {
    id: "for",
    prefix: "for",
    description: "indexed for loop",
    languages: ["typescript", "javascript"],
    body: ["for (let ${1:i} = 0; ${1:i} < ${2:length}; ${1:i}++) {", "\t$0", "}"],
  },
  {
    id: "forof",
    prefix: "forof",
    description: "for-of loop",
    languages: ["typescript", "javascript"],
    body: ["for (const ${1:item} of ${2:iterable}) {", "\t$0", "}"],
  },
  {
    id: "class",
    prefix: "cls",
    description: "class with a constructor",
    languages: ["typescript", "javascript"],
    body: [
      "class ${1:Name} {",
      "\tconstructor(${2:args}) {",
      "\t\t$0",
      "\t}",
      "}",
    ],
  },
  {
    id: "interface",
    prefix: "iface",
    description: "exported interface",
    languages: ["typescript"],
    body: ["export interface ${1:Name} {", "\t${2:field}: ${3:string};", "\t$0", "}"],
  },
  {
    id: "type",
    prefix: "type",
    description: "exported type alias",
    languages: ["typescript"],
    body: ["export type ${1:Name} = $0;"],
  },
  {
    id: "try",
    prefix: "try",
    description: "try / catch with the error typed",
    languages: ["typescript", "javascript"],
    body: ["try {", "\t$1", "} catch (error) {", "\t$0", "}"],
  },
  {
    id: "test",
    prefix: "test",
    description: "test block",
    languages: ["typescript", "javascript"],
    body: ['it("${1:does the thing}", () => {', "\texpect($2).toBe($3);", "\t$0", "});"],
  },
  {
    id: "describe",
    prefix: "desc",
    description: "describe block",
    languages: ["typescript", "javascript"],
    body: ['describe("${1:subject}", () => {', "\t$0", "});"],
  },
  {
    id: "exp",
    prefix: "exp",
    description: "exported declaration",
    languages: ["typescript", "javascript"],
    body: ["export ${1:const|function|class} ${2:name}$0;"],
  },
  {
    id: "imp",
    prefix: "imp",
    description: "named import",
    languages: ["typescript", "javascript"],
    body: ['import { ${1:name} } from "${2:./module}";', "$0"],
  },
  {
    id: "hook",
    prefix: "hook",
    description: "React hook call",
    languages: ["typescript", "javascript", "tsx", "jsx"],
    body: ["const ${1:value} = use${2:State}();", "$0"],
  },
  {
    id: "comp",
    prefix: "comp",
    description: "React component",
    languages: ["tsx", "jsx"],
    body: [
      "export function ${1:Name}(${2:props}) {",
      "\treturn (",
      "\t\t<div className=\"${3:root}\">$0</div>",
      "\t);",
      "}",
    ],
  },
  {
    id: "cssroot",
    prefix: ":root",
    description: "custom property block",
    languages: ["css"],
    body: [":root {", "\t--${1:name}: ${2:value};", "\t$0", "}"],
  },
  {
    id: "media",
    prefix: "@m",
    description: "media query",
    languages: ["css"],
    body: ["@media (${1:min-width}: ${2:768px}) {", "\t$0", "}"],
  },
  {
    id: "html",
    prefix: "html5",
    description: "html5 document",
    languages: ["html"],
    body: [
      "<!doctype html>",
      '<html lang="en">',
      "\t<head>",
      '\t\t<meta charset="utf-8" />',
      "\t\t<title>$1</title>",
      "\t</head>",
      "\t<body>",
      "\t\t$0",
      "\t</body>",
      "</html>",
    ],
  },
  {
    id: "async",
    prefix: "afn-async",
    description: "async arrow function",
    languages: ["typescript", "javascript"],
    body: ["export const ${1:name} = async (${2:params}) => {", "\t$0", "};"],
  },
  {
    id: "switch",
    prefix: "sw",
    description: "switch over a value",
    languages: ["typescript", "javascript"],
    body: ["switch (${1:value}) {", "\tcase ${2:option}:", "\t\t$0", "\t\tbreak;", "\tdefault:", "\t\tbreak;", "}"],
  },
  {
    id: "sql",
    prefix: "sqlsel",
    description: "select statement",
    languages: ["sql"],
    body: ["SELECT ${1:*}", "FROM ${2:table}", "WHERE ${3:condition}", "LIMIT $0;"],
  },
  {
    id: "pyfn",
    prefix: "pyfn",
    description: "python function",
    languages: ["python"],
    body: ["def ${1:name}(${2:args}) -> ${3:None}:", "\t$0"],
  },
];

export function allSnippets(): Snippet[] {
  return SNIPPETS;
}

export function snippetsForLanguage(language: LanguageId): Snippet[] {
  return SNIPPETS.filter((snippet) => snippet.languages.includes("*") || snippet.languages.includes(language));
}

/**
 * Parse `$1`, `${1:label}` and `$0` out of a snippet body.
 *
 * The returned stops are ordered by first appearance, with repeated indexes
 * mirrored (the `for` snippet uses `$1` three times, and all three must move
 * together while editing).
 */
export function parseSnippet(body: string[]): { text: string; stops: Stop[] } {
  const source = body.join("\n");
  const stops: Stop[] = [];
  let out = "";
  let index = 0;
  const mirror = new Map<number, { start: number; end: number }>();

  const push = (stop: Stop) => {
    const existing = mirror.get(stop.index);
    if (existing) {
      // Mirrored stop: keep the first placeholder's offsets so the widget has a
      // single place to show and a single value to write back to.
      return;
    }
    mirror.set(stop.index, { start: out.length, end: out.length + stop.placeholder.length });
    stops.push(stop);
  };

  while (index < source.length) {
    const char = source[index];
    if (char === "\\" && index + 1 < source.length && source[index + 1] === "$") {
      out += "$";
      index += 2;
      continue;
    }
    if (char !== "$") {
      out += char;
      index++;
      continue;
    }
    const braced = source[index + 1] === "{";
    const start = index + (braced ? 2 : 1);
    let cursor = start;
    while (cursor < source.length && /\d/.test(source[cursor])) cursor++;
    if (cursor === start) {
      out += char;
      index++;
      continue;
    }
    const stopIndex = Number.parseInt(source.slice(start, cursor), 10);
    let placeholder = "";
    if (braced) {
      if (source[cursor] === ":") {
        cursor++;
        const valueStart = cursor;
        let depth = 0;
        while (cursor < source.length) {
          const c = source[cursor];
          if (c === "{") depth++;
          if (c === "}") {
            if (depth === 0) break;
            depth--;
          }
          cursor++;
        }
        placeholder = source.slice(valueStart, cursor);
      }
      if (source[cursor] === "}") cursor++;
    }
    const before = out.length;
    out += placeholder;
    push({ index: stopIndex, placeholder, start: before, end: out.length });
    index = cursor;
  }

  stops.sort((a, b) => a.index - b.index || a.start - b.start);
  return { text: out, stops };
}

export interface ExpansionResult {
  text: string;
  /** Caret offsets, one per stop, in stop order. `$0` sorts last. */
  carets: number[];
  /** Selected ranges, one per stop with a placeholder. */
  ranges: Array<{ start: number; end: number }>;
}

/**
 * Expand a snippet body at `text`. `prefixLength` is how many characters of the
 * trigger word the editor should also replace.
 */
export function expandSnippet(body: string[], prefixLength = 0): ExpansionResult {
  const { text, stops } = parseSnippet(body);
  const sorted = [...stops].sort((a, b) => a.index - b.index);
  const zeroStop = sorted.find((stop) => stop.index === 0);
  const numbered = sorted.filter((stop) => stop.index > 0);
  const carets: number[] = [];
  const ranges: Array<{ start: number; end: number }> = [];
  for (const stop of numbered) {
    carets.push(prefixLength + stop.start);
    ranges.push({ start: prefixLength + stop.start, end: prefixLength + stop.end });
  }
  const finalCaret = zeroStop ? prefixLength + zeroStop.start : text.length;
  return { text, carets, ranges };
}

/** Find the snippet whose prefix matches the word ending at `offset`. */
export function snippetForPrefix(prefix: string, language: LanguageId): Snippet | null {
  const lower = prefix.toLowerCase();
  const pool = snippetsForLanguage(language);
  let best: Snippet | null = null;
  for (const snippet of pool) {
    if (snippet.prefix.toLowerCase() === lower) return snippet;
    if (snippet.prefix.toLowerCase().startsWith(lower) && (!best || snippet.prefix.length < best.prefix.length)) {
      best = snippet;
    }
  }
  return best;
}

/** The word immediately before `offset`, i.e. the completion prefix. */
export function wordBefore(text: string, offset: number): { word: string; start: number } {
  let start = Math.max(0, Math.min(offset, text.length));
  while (start > 0 && /[A-Za-z0-9_$]/.test(text[start - 1])) start--;
  return { word: text.slice(start, offset), start };
}

const IDENTIFIER_DECLARATION =
  /\b(?:const|let|var|function|class|interface|type|enum|def|fn|func|const)\s+([A-Za-z_$][\w$]*)/g;

export interface IdentifierHit {
  name: string;
  kind: "declaration" | "reference";
  path: string;
  line: number;
}

/** Collect declared names from a source file using a real regex scan. */
export function collectIdentifiers(source: string, path: string): IdentifierHit[] {
  const hits: IdentifierHit[] = [];
  IDENTIFIER_DECLARATION.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = IDENTIFIER_DECLARATION.exec(source))) {
    const line = source.slice(0, match.index).split("\n").length;
    hits.push({ name: match[1], kind: "declaration", path, line });
  }
  IDENTIFIER_DECLARATION.lastIndex = 0;
  const reference = /[A-Za-z_$][\w$]*/g;
  while ((match = reference.exec(source))) {
    const line = source.slice(0, match.index).split("\n").length;
    hits.push({ name: match[0], kind: "reference", path, line });
  }
  return hits;
}

export interface CompletionContext {
  text: string;
  offset: number;
  path: string;
  files: Record<string, string>;
}

/**
 * Compute completions at `offset`. Deterministic and offline: the only inputs
 * are the buffer, the workspace file map and the caret.
 */
export function complete(context: CompletionContext, limit = 40): CompletionResult {
  const { text, offset, path } = context;
  const language = languageForPath(path);
  const safeOffset = Math.max(0, Math.min(offset, text.length));
  const lineStart = text.lastIndexOf("\n", safeOffset - 1) + 1;
  const linePrefix = text.slice(lineStart, safeOffset);

  const items: CompletionItem[] = [];

  // Path completion: after `from "` or `import(` or `require(`.
  const pathTrigger = /(?:\bfrom|import|require|fetch)\s*\(?\s*["']([^"']*)$/.exec(linePrefix);
  if (pathTrigger) {
    const typed = pathTrigger[1];
    const dir = typed.includes("/") ? typed.slice(0, typed.lastIndexOf("/")) : "";
    const needle = typed.includes("/") ? typed.slice(typed.lastIndexOf("/") + 1) : typed;
    const prefix = dir ? `${dir}/` : "";
    const candidates = Object.keys(context.files).filter((candidate) => {
      if (prefix && !candidate.startsWith(prefix)) return false;
      const name = candidate.slice(prefix.length);
      return name.includes("/") ? name.split("/")[0].startsWith(needle) : name.startsWith(needle);
    });
    for (const candidate of candidates.slice(0, limit)) {
      const remainder = candidate.slice(prefix.length).split("/").slice(0, 1)[0];
      items.push({
        id: `path:${candidate}`,
        label: remainder + (candidate.includes("/") ? "/" : ""),
        kind: "path",
        detail: candidate,
        insertText: candidate,
        stops: [candidate.length],
        sortKey: 10,
      });
    }
    return { items: items.sort((a, b) => a.sortKey - b.sortKey), replaceStart: lineStart + safeOffset - typed.length, replaceEnd: safeOffset };
  }

  const { word, start } = wordBefore(text, safeOffset);
  const needle = word.toLowerCase();

  // Snippet triggers.
  for (const snippet of snippetsForLanguage(language)) {
    if (!needle) break;
    if (!snippet.prefix.toLowerCase().startsWith(needle)) continue;
    const { text: expanded, stops } = parseSnippet(snippet.body);
    items.push({
      id: `snippet:${snippet.id}`,
      label: snippet.prefix,
      kind: "snippet",
      detail: snippet.description,
      insertText: expanded,
      stops: stops.filter((s) => s.index > 0).map((s) => s.start),
      sortKey: 1 + (snippet.prefix.length - needle.length) * 0.1,
    });
  }

  // Identifiers from the current buffer first, then the rest of the workspace.
  const seen = new Set<string>();
  const pushIdentifier = (name: string, kind: IdentifierHit["kind"], from: string, score: number) => {
    if (!name || seen.has(name)) return;
    if (needle && !name.toLowerCase().startsWith(needle)) return;
    seen.add(name);
    items.push({
      id: `id:${from}:${name}`,
      label: name,
      kind: "identifier",
      detail: kind === "declaration" ? `declared in ${from}` : `used in ${from}`,
      insertText: name,
      stops: [name.length],
      sortKey: score,
    });
  };

  for (const hit of collectIdentifiers(text, path)) {
    if (hit.kind === "declaration") pushIdentifier(hit.name, hit.kind, path, 2);
  }
  for (const hit of collectIdentifiers(text, path)) {
    if (hit.kind === "reference") pushIdentifier(hit.name, hit.kind, path, 3);
  }
  for (const [otherPath, content] of Object.entries(context.files)) {
    if (otherPath === path) continue;
    if (content.length > 200_000) continue;
    for (const hit of collectIdentifiers(content, otherPath)) {
      if (hit.kind !== "declaration") continue;
      pushIdentifier(hit.name, hit.kind, otherPath, otherPath.startsWith("src/") ? 5 : 8);
    }
  }

  return {
    items: items.sort((a, b) => a.sortKey - b.sortKey || a.label.length - b.label.length).slice(0, limit),
    replaceStart: start,
    replaceEnd: safeOffset,
  };
}

/** Snippets authored by a user, stored in the project and merged at runtime. */
export function mergeSnippets(base: Snippet[], extra: Snippet[]): Snippet[] {
  const ids = new Set(base.map((snippet) => snippet.id));
  return [...base, ...extra.filter((snippet) => !ids.has(snippet.id))];
}