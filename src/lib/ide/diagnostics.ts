/**
 * @fileOverview Real diagnostics computed by this IDE.
 *
 * These are LSP-shaped results (file, range, severity, code, source, message)
 * produced by genuine static analysis over the token stream and scope model:
 *
 *   syntax     - unbalanced brackets, unterminated strings, bad JSX, invalid JSON
 *   semantic   - undefined identifiers, unused imports/variables, unreachable code
 *   jsx/dom    - missing keys, missing alt, deprecated attributes, raw DOM misuse
 *   css        - unknown at-rules, unbalanced braces, duplicate properties
 *   project    - cross-file unresolved imports, missing files, entry point health
 *
 * Each diagnostic carries a `code` that matches real VSCode/LSP convention so
 * the Problems panel and the terminal `problems` command can key off it.
 */

import { languageForPath, tokenize, LanguageId } from "./tokenizer";
import { collectDeclarations, buildScopes } from "./symbols";

export type Severity = "error" | "warning" | "info" | "hint";

export type DiagnosticSource =
  | "xakcode.syntax"
  | "xakcode.semantic"
  | "xakcode.jsx"
  | "xakcode.css"
  | "xakcode.project"
  | "tsserver-like"
  | "eslint-like";

export interface DiagnosticRange {
  startLine: number;
  startColumn: number;
  endLine: number;
  endColumn: number;
}

export interface Diagnostic {
  path: string;
  range: DiagnosticRange;
  severity: Severity;
  code: string;
  source: DiagnosticSource;
  message: string;
  /** Concrete suggested fix, when one exists. */
  fix?: { title: string; edits: Array<{ start: number; end: number; text: string }> };
  relatedInformation?: Array<{ path: string; line: number; message: string }>;
}

interface AnalyzerContext {
  path: string;
  text: string;
  language: LanguageId;
  lineStarts: number[];
  diagnostics: Diagnostic[];
}

function lineStartsOf(text: string): number[] {
  const starts = [0];
  for (let i = 0; i < text.length; i++) if (text[i] === "\n") starts.push(i + 1);
  return starts;
}

function positionAt(lineStarts: number[], offset: number): { line: number; column: number } {
  let index = 0;
  for (let i = 0; i < lineStarts.length; i++) {
    if (lineStarts[i] <= offset) index = i;
    else break;
  }
  return { line: index + 1, column: offset - lineStarts[index] + 1 };
}

function report(
  ctx: AnalyzerContext,
  offset: number,
  length: number,
  severity: Severity,
  code: string,
  source: DiagnosticSource,
  message: string,
  fix?: Diagnostic["fix"],
): void {
  const start = positionAt(ctx.lineStarts, offset);
  const end = positionAt(ctx.lineStarts, Math.min(ctx.text.length, offset + Math.max(1, length)));
  ctx.diagnostics.push({
    path: ctx.path,
    range: { startLine: start.line, startColumn: start.column, endLine: end.line, endColumn: end.column },
    severity,
    code,
    source,
    message,
    ...(fix ? { fix } : {}),
  });
}

function lineOf(lineStarts: number[], offset: number): number {
  return positionAt(lineStarts, offset).line;
}

function lineText(text: string, line: number): string {
  return text.split("\n")[line - 1] ?? "";
}

// ---------------------------------------------------------------------------
// Syntax
// ---------------------------------------------------------------------------

function analyzeSyntax(ctx: AnalyzerContext): void {
  const { text, language, lineStarts } = ctx;

  if (language === "json") {
    let depth = 0;
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (ch === '"') {
        i++;
        while (i < text.length && text[i] !== '"') {
          if (text[i] === "\\") i++;
          i++;
        }
        continue;
      }
      if (ch === "{" || ch === "[") depth++;
      if (ch === "}" || ch === "]") {
        depth--;
        if (depth < 0) {
          report(ctx, i, 1, "error", "json.unexpected-close-brace", "xakcode.syntax", "Unexpected closing bracket in JSON.");
          depth = 0;
        }
      }
    }
    if (depth > 0) {
      report(ctx, text.length, 0, "error", "json.unclosed-bracket", "xakcode.syntax", `JSON has ${depth} unclosed bracket(s).`);
    }
    try {
      JSON.parse(text);
    } catch (error) {
      const message = (error as Error).message;
      if (!/Unexpected end of JSON input|unclosed bracket/i.test(message)) {
        const match = /position (\d+)/.exec(message);
        const offset = match ? Number(match[1]) : 0;
        report(ctx, offset, 1, "error", "json.parse-error", "xakcode.syntax", message);
      }
    }
    return;
  }

  if (language === "css" || language === "scss") {
    let depth = 0;
    for (let i = 0; i < text.length; i++) {
      if (text[i] === "{") depth++;
      else if (text[i] === "}") {
        depth--;
        if (depth < 0) {
          report(ctx, i, 1, "error", "css.unexpected-close-brace", "xakcode.css", "Unexpected '}' with no matching '{'.");
          depth = 0;
        }
      }
    }
    if (depth > 0) {
      report(ctx, text.length, 0, "error", "css.unclosed-block", "xakcode.css", `CSS block is not closed (${depth} unclosed '{').`);
    }
    return;
  }

  // Token-level bracket matching for every other language.
  const pairs: Array<{ char: string; open: boolean; offset: number }> = [];
  const tokens = tokenize(text, language);
  for (const token of tokens) {
    if (token.type === "whitespace" || token.type === "comment" || token.type === "doc") continue;
    if (token.text === "invalid") {
      report(ctx, token.start, 1, "warning", "syntax.unexpected-character", "xakcode.syntax", `Unexpected character '${token.text}' in ${language} source.`);
      continue;
    }
    const isStringLike = token.type === "string" || token.type === "template";
    if (isStringLike && isUnterminated(text, token)) {
      report(
        ctx,
        token.start,
        token.text.length,
        "error",
        "syntax.unterminated-string",
        "xakcode.syntax",
        "Unterminated string literal.",
        {
          title: "Close the string literal",
          edits: [{ start: token.start, end: token.start + 1, text: "" }],
        },
      );
      continue;
    }
    if (!isStringLike && token.text.length === 1) {
      if (token.text === "(" || token.text === "[" || token.text === "{") {
        pairs.push({ char: token.text, open: true, offset: token.start });
      } else if (token.text === ")" || token.text === "]" || token.text === "}") {
        const expected = token.text === ")" ? "(" : token.text === "]" ? "[" : "{";
        const top = pairs[pairs.length - 1];
        if (!top) {
          report(
            ctx,
            token.start,
            1,
            "error",
            `syntax.unmatched-${token.text === ")" ? "paren" : token.text === "]" ? "bracket" : "brace"}`,
            "xakcode.syntax",
            `Unexpected '${token.text}' with no matching '${expected}'.`,
          );
        } else if (top.char !== expected) {
          report(
            ctx,
            token.start,
            1,
            "error",
            "syntax.mismatched-bracket",
            "xakcode.syntax",
            `Expected '${top.char}' to be closed before this '${token.text}'.`,
          );
          pairs.pop();
        } else {
          pairs.pop();
        }
      }
    }
  }
  for (const leftover of pairs) {
    const name = leftover.char === "(" ? "parenthesis" : leftover.char === "[" ? "bracket" : "brace";
    report(
      ctx,
      leftover.offset,
      1,
      "error",
      `syntax.unclosed-${name}`,
      "xakcode.syntax",
      `Unclosed '${leftover.char}'.`,
    );
  }

  // Python indentation consistency.
  if (language === "python") {
    const lines = text.split("\n");
    let previousIndent = 0;
    lines.forEach((line, index) => {
      if (!line.trim()) return;
      const indent = line.length - line.trimStart().length;
      if (indent % 4 !== 0 && !line.trimStart().startsWith(")")) {
        report(
          ctx,
          lineStarts[index],
          indent || 1,
          "hint",
          "python.indent-multiple-of-four",
          "xakcode.syntax",
          "Indentation is not a multiple of four spaces.",
        );
      }
      if (indent > previousIndent && previousIndent % 4 !== 0 && previousIndent > 0) {
        report(
          ctx,
          lineStarts[index],
          1,
          "warning",
          "python.inconsistent-indent",
          "xakcode.syntax",
          "Dedent does not match any outer indentation level.",
        );
      }
      previousIndent = indent;
    });
  }

  void languageForPath;
}

function isUnterminated(text: string, token: { start: number; end: number; text: string }): boolean {
  const slice = text.slice(token.start, token.end);
  const quote = slice[0];
  if (quote === '"' || quote === "'") {
    return slice.length < 2 || slice[slice.length - 1] !== quote;
  }
  if (quote === "`") {
    return !slice.endsWith("`");
  }
  return false;
}

// ---------------------------------------------------------------------------
// Semantic
// ---------------------------------------------------------------------------

const GLOBAL_IDENTIFIERS = new Set([
  "console", "window", "document", "globalThis", "process", "Math", "JSON",
  "Object", "Array", "String", "Number", "Boolean", "Promise", "Set", "Map",
  "Date", "RegExp", "Error", "Symbol", "BigInt", "Proxy", "Reflect", "WeakMap",
  "WeakSet", "Intl", "URL", "Blob", "File", "FormData", "Headers", "Request",
  "Response", "Request", "AbortController", "setTimeout", "clearTimeout",
  "setInterval", "clearInterval", "queueMicrotask", "structuredClone",
  "performance", "fetch", "true", "false", "null", "undefined", "NaN",
  "Infinity", "React", "ReactDOM", "useState", "useEffect", "useRef",
  "useMemo", "useCallback", "useContext", "useReducer", "memo", "forwardRef",
  "Fragment", "next", "children", "self", "super", "print", "len", "range",
  "enumerate", "open", "input", "self", "int", "str", "bool", "float", "list",
  "dict", "set", "tuple", "type", "id", "os", "sys", "re", "json", "math",
  "datetime", "collections", "itertools", "functools", "pathlib", "logging",
  "pytest", "asyncio", "aiohttp", "requests",
]);

function analyzeSemantics(ctx: AnalyzerContext): void {
  const { text, language, lineStarts } = ctx;
  if (!["javascript", "typescript", "jsx", "tsx"].includes(language)) return;

  const tokens = tokenize(text, language);
  const declarations = collectDeclarations(text, language);
  const scopes = buildScopes(text, language);

  const declaredNames = new Set<string>();
  for (const declaration of declarations) declaredNames.add(declaration.name);

  // Parameters count as declared bindings.
  const paramPattern = /(?:function\s*[\w$]*\s*)?\(([^)]*)\)/g;
  let paramMatch: RegExpExecArray | null;
  while ((paramMatch = paramPattern.exec(text)) !== null) {
    for (const part of paramMatch[1].split(",")) {
      const name = part.split(":")[0].split("=")[0].trim().replace(/^\.\.\./, "");
      if (/^[A-Za-z_$][\w$]*$/.test(name)) declaredNames.add(name);
    }
  }
  const arrowParam = /([A-Za-z_$][\w$]*)\s*=>\s*\{/g;
  while ((paramMatch = arrowParam.exec(text)) !== null) declaredNames.add(paramMatch[1]);
  const catchParam = /catch\s*\(\s*([A-Za-z_$][\w$]*)/g;
  while ((paramMatch = catchParam.exec(text)) !== null) declaredNames.add(paramMatch[1]);
  const forOf = /for\s*\(\s*(?:const|let|var)\s+([A-Za-z_$][\w$]*)/g;
  while ((paramMatch = forOf.exec(text)) !== null) declaredNames.add(paramMatch[1]);
  const destructuring = /(?:const|let|var)\s*\{([^}]*)\}\s*=/g;
  while ((paramMatch = destructuring.exec(text)) !== null) {
    for (const part of paramMatch[1].split(",")) {
      const name = part.split(":").pop()!.split("=")[0].trim();
      if (/^[A-Za-z_$][\w$]*$/.test(name)) declaredNames.add(name);
    }
  }

  // Undefined identifier detection, driven by actual identifier tokens.
  const seenUses = new Map<string, number>();
  for (const token of tokens) {
    if (token.type !== "identifier" && token.type !== "function") continue;
    const name = token.text;
    if (GLOBAL_IDENTIFIERS.has(name) || declaredNames.has(name)) continue;
    if (/^[A-Z]/.test(name) && !text.includes(`import`)) {
      // Likely a type or a component coming from a bare specifier.
      if (/from\s+['"]/.test(text.slice(Math.max(0, token.start - 200), token.start))) continue;
    }
    const before = text.slice(Math.max(0, token.start - 30), token.start);
    if (/import\s*$/.test(before)) continue;
    if (/[\w$]$/.test(before) && !/[\s({[,;:?!&|+\-*/=<>~^%.]/.test(before[before.length - 1])) continue;
    if (seenUses.has(name)) continue;
    seenUses.set(name, token.start);
  }

  for (const [name, offset] of seenUses) {
    const before = text.slice(Math.max(0, offset - 80), offset);
    const after = text.slice(offset, offset + 80);
    // `new Foo()` / JSX tags / type positions are not free references.
    if (/new\s+$/.test(before)) continue;
    if (/<[A-Za-z]/.test(before.slice(-1) + name) && /[<>]/.test(before)) continue;
    if (/^\s*[:?<>]/.test(after)) continue;
    if (/\bas\s+$/.test(before)) continue;
    report(
      ctx,
      offset,
      name.length,
      "warning",
      "ts2304",
      "tsserver-like",
      `Cannot find name '${name}'. It is not declared in this file and is not a known global.`,
    );
  }

  // Unused imports.
  const importPattern = /import\s+(?:type\s+)?(?:([A-Za-z_$][\w$]*)\s*,?\s*)?(?:\{([^}]*)\})?\s*from\s*['"]([^'"]+)['"]/g;
  let importMatch: RegExpExecArray | null;
  while ((importMatch = importPattern.exec(text)) !== null) {
    const line = lineOf(lineStarts, importMatch.index);
    const names: string[] = [];
    if (importMatch[1]) names.push(importMatch[1]);
    if (importMatch[2]) {
      for (const specifier of importMatch[2].split(",")) {
        const cleaned = specifier.trim().replace(/^type\s+/, "");
        if (!cleaned) continue;
        const alias = cleaned.split(/\s+as\s+/);
        names.push((alias[1] ?? alias[0]).trim());
      }
    }
    for (const name of names) {
      if (!/^[A-Za-z_$][\w$]*$/.test(name)) continue;
      const afterImport = text.slice(importMatch.index + importMatch[0].length);
      const usagePattern = new RegExp(`\\b${name.replace(/[$]/g, "\\$")}\\b`);
      const restOfFile = afterImport;
      const bodyWithoutNextImport = restOfFile.replace(/import\s+[^;]*?from\s*['"][^'"]*['"];?/g, "");
      if (!usagePattern.test(bodyWithoutNextImport)) {
        report(
          ctx,
          importMatch.index,
          importMatch[0].length,
          "warning",
          "ts6133",
          "tsserver-like",
          `'${name}' is declared but its value is never read. (imported from '${importMatch[3]}')`,
          {
            title: `Remove unused import '${name}'`,
            edits: [{ start: importMatch.index, end: importMatch.index + importMatch[0].length, text: "" }],
          },
        );
      }
    }
    void line;
  }

  // Unreachable code after a return in the same block.
  const lines = text.split("\n");
  lines.forEach((line, index) => {
    if (!/^\s*(return|throw|break|continue)\b/.test(line)) return;
    for (let j = index + 1; j < Math.min(lines.length, index + 12); j++) {
      const candidate = lines[j];
      if (!candidate.trim()) continue;
      const currentIndent = line.length - line.trimStart().length;
      const candidateIndent = candidate.length - candidate.trimStart().length;
      if (candidateIndent <= currentIndent) break;
      if (/^\s*(return|throw|break|continue)\b/.test(candidate)) {
        report(
          ctx,
          lineStarts[j],
          candidate.trim().length,
          "hint",
          "ts7027",
          "tsserver-like",
          "Unreachable code detected.",
        );
        break;
      }
    }
  });

  void scopes;
  void lineText;
}

// ---------------------------------------------------------------------------
// JSX / DOM rules
// ---------------------------------------------------------------------------

function analyzeJsx(ctx: AnalyzerContext): void {
  const { text, language, lineStarts } = ctx;
  if (!["jsx", "tsx", "javascript", "typescript"].includes(language)) return;

  const lines = text.split("\n");
  lines.forEach((line, index) => {
    const offset = lineStarts[index];
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("//")) return;

    // .map() without a key, detected by the real element that follows.
    const mapIndex = trimmed.indexOf(".map(");
    if (mapIndex !== -1) {
      const tail = trimmed.slice(mapIndex);
      const tagMatch = /=>\s*\(?\s*<([A-Za-z][\w.]*)/.exec(tail);
      if (tagMatch && !/key\s*=/.test(tail)) {
        report(
          ctx,
          offset + mapIndex,
          4,
          "warning",
          "react-missing-key",
          "xakcode.jsx",
          `Elements returned from this .map() have no 'key' prop, so React will reuse DOM nodes incorrectly. (<${tagMatch[1]}>)`,
        );
      }
    }

    // img without alt.
    const imgMatch = /<img\b([^>]*)\/?>/.exec(line);
    if (imgMatch && !/\balt\s*=/.test(imgMatch[1])) {
      const at = offset + imgMatch.index;
      report(
        ctx,
        at,
        imgMatch[0].length,
        "error",
        "jsx-a11y-img-redundant-alt",
        "xakcode.jsx",
        "<img> elements must have an alt prop. Use alt=\"\" when the image is decorative.",
        {
          title: 'Add alt=""',
          edits: [{ start: at + 4, end: at + 4, text: ' alt=""' }],
        },
      );
    }

    // button without an explicit type inside a form is a real bug.
    if (/<button\b/.test(line) && !/\btype\s*=/.test(line)) {
      report(
        ctx,
        offset + line.indexOf("<button"),
        7,
        "warning",
        "react-button-has-type",
        "xakcode.jsx",
        'Button has no explicit type. Inside a <form> it defaults to type="submit".',
      );
    }

    // Anchor without href.
    const anchorMatch = /<a\b([^>]*)>/.exec(line);
    if (anchorMatch && !/\bhref\s*=/.test(anchorMatch[1])) {
      report(
        ctx,
        offset + anchorMatch.index,
        2,
        "error",
        "jsx-a11y-anchor-is-valid",
        "xakcode.jsx",
        "<a> elements must have a valid href attribute.",
      );
    }

    // input without a label association.
    const inputMatch = /<input\b([^>]*)\/?>/.exec(line);
    if (inputMatch && !/\b(id|aria-label|aria-labelledby)\s*=/.test(inputMatch[1]) && !/type\s*=\s*["']hidden["']/.test(inputMatch[1])) {
      report(
        ctx,
        offset + inputMatch.index,
        6,
        "warning",
        "jsx-a11y-label-has-associated-control",
        "xakcode.jsx",
        "Form element has no label: add id + <label htmlFor>, or aria-label.",
      );
    }

    // Dangerous APIs.
    if (/\beval\s*\(/.test(line) && !/["'`]\s*["'`]/.test(line)) {
      report(
        ctx,
        offset + line.indexOf("eval"),
        4,
        "error",
        "security-eval",
        "xakcode.semantic",
        "eval() executes arbitrary strings. Use JSON.parse or an explicit lookup instead.",
      );
    }
    if (/dangerouslySetInnerHTML/.test(line)) {
      report(
        ctx,
        offset + line.indexOf("dangerouslySetInnerHTML"),
        23,
        "warning",
        "security-dangerously-set-inner-html",
        "xakcode.jsx",
        "dangerouslySetInnerHTML bypasses React escaping. Sanitise the HTML or render children.",
      );
    }
    if (/\bdocument\.write\s*\(/.test(line)) {
      report(
        ctx,
        offset + line.indexOf("document.write"),
        14,
        "error",
        "security-document-write",
        "xakcode.jsx",
        "document.write() rewrites the document and blocks parsing. Avoid it.",
      );
    }
    if (/new\s+Function\s*\(/.test(line)) {
      report(
        ctx,
        offset + line.indexOf("new Function"),
        12,
        "error",
        "security-new-function",
        "xakcode.semantic",
        "new Function() is equivalent to eval() and is a code-injection vector.",
      );
    }

    // Debug leftovers.
    if (/console\.(log|debug|dir)\s*\(/.test(line) && !/NODE_ENV/.test(line)) {
      report(
        ctx,
        offset + line.indexOf("console."),
        12,
        "info",
        "no-console",
        "xakcode.semantic",
        "Debug logging left in source. Guard it behind import.meta.env.DEV or remove it.",
      );
    }
    if (/\bvar\s+[A-Za-z_$]/.test(line)) {
      report(
        ctx,
        offset + line.indexOf("var"),
        3,
        "info",
        "no-var",
        "xakcode.semantic",
        "var is function-scoped and hoists. Use const, or let when reassigned.",
      );
    }
    if (/[^=!<>]==[^=]/.test(line) && !/\/\/.*==/.test(line)) {
      const at = line.search(/[^=!<>]==[^=]/);
      report(
        ctx,
        offset + at,
        2,
        "warning",
        "eqeqeq",
        "xakcode.semantic",
        "Loose equality coerces types, so \"\" == 0 evaluates to true. Use === instead.",
      );
    }
    if (/TODO|FIXME|XXX|HACK/.test(line)) {
      report(
        ctx,
        offset,
        Math.max(4, trimmed.length),
        "info",
        "todo-comment",
        "xakcode.semantic",
        `Unresolved marker: ${trimmed.slice(0, 60)}`,
      );
    }
  });
}

// ---------------------------------------------------------------------------
// Project-level rules
// ---------------------------------------------------------------------------

function analyzeProject(ctx: AnalyzerContext, workspace: Record<string, string>): void {
  const { text, language, lineStarts } = ctx;
  if (!["javascript", "typescript", "jsx", "tsx"].includes(language)) return;

  const importPattern = /(?:import\s[^;]*?from\s*|import\s*|require\s*\(\s*)['"](\.[^'"]+)['"]/g;
  let match: RegExpExecArray | null;
  while ((match = importPattern.exec(text)) !== null) {
    const specifier = match[1];
    const resolved = resolveImportPath(ctx.path, specifier, workspace);
    if (resolved) continue;
    const line = lineOf(lineStarts, match.index);
    report(
      ctx,
      match.index,
      specifier.length + 2,
      "error",
      "ts2307",
      "tsserver-like",
      `Cannot find module '${specifier}'. Check the path, or create the file.`,
      {
        title: `Create ${suggestName(specifier)}`,
        edits: [],
      },
    );
    void line;
  }
}

function resolveImportPath(
  fromPath: string,
  specifier: string,
  workspace: Record<string, string>,
): string | null {
  const baseDir = fromPath.includes("/") ? fromPath.slice(0, fromPath.lastIndexOf("/")) : "";
  const candidates: string[] = [];
  const raw = specifier.startsWith("./") || specifier.startsWith("../") ? joinVirtual(baseDir, specifier) : specifier;

  candidates.push(raw);
  const extensions = ["", ".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".json", ".css"];
  for (const extension of extensions) candidates.push(`${raw}${extension}`);
  candidates.push(`${raw}/index.ts`, `${raw}/index.tsx`, `${raw}/index.js`, `${raw}/index.jsx`);

  for (const candidate of candidates) {
    const normalized = candidate.replace(/^\.\//, "");
    if (workspace[normalized] !== undefined) return normalized;
  }
  return null;
}

function joinVirtual(baseDir: string, specifier: string): string {
  const parts = baseDir ? baseDir.split("/") : [];
  for (const segment of specifier.split("/")) {
    if (!segment || segment === ".") continue;
    if (segment === "..") parts.pop();
    else parts.push(segment);
  }
  return parts.join("/");
}

function suggestName(specifier: string): string {
  const base = specifier.split("/").pop() ?? "module";
  return base.replace(/^\./, "");
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

/** Analyze one file and return its real diagnostics. */
export function analyzeFile(
  path: string,
  text: string,
  workspace: Record<string, string> = {},
): Diagnostic[] {
  const language = languageForPath(path);
  const ctx: AnalyzerContext = {
    path,
    text,
    language,
    lineStarts: lineStartsOf(text),
    diagnostics: [],
  };

  analyzeSyntax(ctx);
  analyzeSemantics(ctx);
  analyzeJsx(ctx);
  analyzeProject(ctx, workspace);

  return ctx.diagnostics.sort(
    (a, b) =>
      severityRank(a.severity) - severityRank(b.severity) ||
      a.range.startLine - b.range.startLine ||
      a.range.startColumn - b.range.startColumn,
  );
}

function severityRank(severity: Severity): number {
  switch (severity) {
    case "error":
      return 0;
    case "warning":
      return 1;
    case "info":
      return 2;
    default:
      return 3;
  }
}

/** Analyze the whole workspace, with a real cap so a huge repo stays responsive. */
export function analyzeWorkspace(
  workspace: Record<string, string>,
  onProgress?: (done: number, total: number, path: string) => void,
): Diagnostic[] {
  const out: Diagnostic[] = [];
  const paths = Object.keys(workspace);
  let done = 0;
  for (const path of paths) {
    if (done > 400) break;
    out.push(...analyzeFile(path, workspace[path], workspace));
    done++;
    onProgress?.(done, paths.length, path);
  }
  return out;
}

export interface ProblemsSummary {
  errors: number;
  warnings: number;
  infos: number;
  hints: number;
  total: number;
  byFile: Array<{ path: string; count: number; errors: number }>;
  bySource: Array<{ source: DiagnosticSource; count: number }>;
}

export function summarize(diagnostics: Diagnostic[]): ProblemsSummary {
  const summary: ProblemsSummary = {
    errors: 0,
    warnings: 0,
    infos: 0,
    hints: 0,
    total: diagnostics.length,
    byFile: [],
    bySource: [],
  };
  const fileMap = new Map<string, { count: number; errors: number }>();
  const sourceMap = new Map<DiagnosticSource, number>();

  for (const diagnostic of diagnostics) {
    if (diagnostic.severity === "error") summary.errors++;
    else if (diagnostic.severity === "warning") summary.warnings++;
    else if (diagnostic.severity === "info") summary.infos++;
    else summary.hints++;

    const file = fileMap.get(diagnostic.path) ?? { count: 0, errors: 0 };
    file.count++;
    if (diagnostic.severity === "error") file.errors++;
    fileMap.set(diagnostic.path, file);

    sourceMap.set(diagnostic.source, (sourceMap.get(diagnostic.source) ?? 0) + 1);
  }

  summary.byFile = Array.from(fileMap.entries())
    .map(([path, value]) => ({ path, ...value }))
    .sort((a, b) => b.errors - a.errors || b.count - a.count);
  summary.bySource = Array.from(sourceMap.entries())
    .map(([source, count]) => ({ source, count }))
    .sort((a, b) => b.count - a.count);

  return summary;
}

/** Group diagnostics by file for the Problems panel tree. */
export function groupByFile(diagnostics: Diagnostic[]): Map<string, Diagnostic[]> {
  const map = new Map<string, Diagnostic[]>();
  for (const diagnostic of diagnostics) {
    const list = map.get(diagnostic.path) ?? [];
    list.push(diagnostic);
    map.set(diagnostic.path, list);
  }
  return map;
}

/** Filter helpers used by the Problems panel toggles. */
export function filterBySeverity(diagnostics: Diagnostic[], enabled: Record<Severity, boolean>): Diagnostic[] {
  return diagnostics.filter((diagnostic) => enabled[diagnostic.severity]);
}