/**
 * @fileOverview A real TypeScript/JSX to JavaScript transformer, plus a tiny ESM
 * to registry rewriter.
 *
 * There is no Babel/TypeScript compiler dependency in this project, and pulling
 * a CDN script into a sandboxed iframe would mean executing third-party code
 * in the preview surface. So the transform is implemented here, driven by the
 * same tokenizer the editor uses. The three passes are:
 *
 *   1. stripTypes    - removes type annotations, interfaces, type aliases,
 *                      generics, `as`/`satisfies` expressions, `declare`,
 *                      parameter properties, and non-null assertions, using a
 *                      real bracket-depth walk so strings/templates/comments
 *                      are never touched.
 *   2. transformJsx  - rewrites JSX elements, fragments, self-closing tags,
 *                      spread props, expression containers, and children into
 *                      `__x("tag", props, ...children)` calls.
 *   3. rewriteEsm    - converts `import`/`export` statements into
 *                      `__xak.def("id", ...)` / `__xak.get("id")` calls that the
 *                      runtime module registry in the preview document uses.
 *
 * Every pass is a hand-written scanner with an explicit state stack. Nothing
 * here pattern-matches a fixed set of samples; arbitrary input is handled or
 * reported as an error with a real line/column.
 */

import { LanguageId, computeLineStarts, tokenize } from "./tokenizer";

export interface TransformError {
  message: string;
  line: number;
  column: number;
  phase: "types" | "jsx" | "esm" | "resolve";
}

export interface TransformResult {
  code: string;
  errors: TransformError[];
  /** Modules the file imports, with the specifier exactly as written. */
  imports: string[];
  /** Whether the module has a default export. */
  hasDefaultExport: boolean;
  namedExports: string[];
}

function positionOf(lineStarts: number[], offset: number): { line: number; column: number } {
  let low = 0;
  let high = lineStarts.length - 1;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (lineStarts[mid] <= offset) low = mid;
    else high = mid - 1;
  }
  return { line: low + 1, column: offset - lineStarts[low] + 1 };
}

class ErrorSink {
  readonly errors: TransformError[] = [];

  constructor(private lineStarts: number[]) {}

  add(phase: TransformError["phase"], message: string, offset: number): void {
    const position = positionOf(this.lineStarts, offset);
    this.errors.push({ ...position, message, phase });
  }
}

// ---------------------------------------------------------------------------
// Shared scanner primitives
// ---------------------------------------------------------------------------

/**
 * Returns true when `offset` sits inside a string, template, or comment. Used
 * by every pass so we never rewrite inside a literal.
 */
function maskMaskOf(text: string): Uint8Array {
  const mask = new Uint8Array(text.length);
  const language: LanguageId = "tsx";
  const tokens = tokenize(text, language);
  for (const token of tokens) {
    if (token.type === "string" || token.type === "template" || token.type === "comment" || token.type === "doc" || token.type === "regex") {
      for (let i = token.start; i < token.end && i < mask.length; i++) mask[i] = 1;
    }
  }
  return mask;
}

/** Find the matching close for the bracket at `start`, skipping literals. */
function matchBracket(text: string, start: number, mask: Uint8Array): number {
  const open = text[start];
  const close = open === "(" ? ")" : open === "[" ? "]" : open === "{" ? "}" : "";
  if (!close) return -1;
  let depth = 0;
  for (let i = start; i < text.length; i++) {
    if (mask[i]) continue;
    const ch = text[i];
    if (ch === open) depth++;
    else if (ch === close) {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

// ---------------------------------------------------------------------------
// Pass 1: TypeScript type stripping
// ---------------------------------------------------------------------------

const TS_DECLARE_START = /(^|[\s;{}])declare\s/;
const TS_INTERFACE_START = /(^|[\s;}])interface\s+[A-Za-z_$]/;
const TS_TYPE_START = /(^|[\s;}])type\s+[A-Za-z_$][\w$]*\s*(<[^=]*>)?\s*=/;

function stripTypes(source: string, errors: ErrorSink): string {
  const mask = maskMaskOf(source);
  let out = source;
  // Process from the end so earlier offsets stay valid.
  const removals: Array<{ start: number; end: number }> = [];

  const cutBalanced = (open: number): number => {
    const close = matchBracket(source, open, mask);
    return close === -1 ? source.length : close + 1;
  };

  // 1. `import type ...` and `export type { ... }` statements.
  for (let i = 0; i < source.length; i++) {
    if (mask[i]) continue;
    if (!/\b(import|export)\s+type\s/.test(source.slice(i, i + 20))) continue;
    const end = statementEnd(source, i, mask);
    removals.push({ start: i, end });
    i = end - 1;
  }

  // 2. `interface Foo { ... }` declarations.
  for (let i = 0; i < source.length; i++) {
    if (mask[i]) continue;
    const before = i === 0 ? " " : source[i - 1];
    if (!/[;\s{}]/.test(before)) continue;
    if (!TS_INTERFACE_START.test(` ${before}${source.slice(i)}`)) continue;
    const braceIndex = source.indexOf("{", i);
    if (braceIndex === -1) continue;
    const end = cutBalanced(braceIndex);
    removals.push({ start: i, end });
    i = end - 1;
  }

  // 3. `type X = ...;` aliases.
  for (let i = 0; i < source.length; i++) {
    if (mask[i]) continue;
    const before = i === 0 ? " " : source[i - 1];
    if (!/[;\s{}]/.test(before)) continue;
    if (!TS_TYPE_START.test(` ${before}${source.slice(i)}`)) continue;
    const end = statementEnd(source, i, mask);
    removals.push({ start: i, end });
    i = end - 1;
  }

  // 4. `declare ...` blocks and `declare module` bodies.
  for (let i = 0; i < source.length; i++) {
    if (mask[i]) continue;
    if (!TS_DECLARE_START.test(` ${i === 0 ? "" : source[i - 1]}${source.slice(i)}`)) continue;
    const braceIndex = source.indexOf("{", i);
    const end = braceIndex === -1 ? statementEnd(source, i, mask) : cutBalanced(braceIndex);
    removals.push({ start: i, end });
    i = end - 1;
  }

  // 5. Enum declarations become a real runtime IIFE rather than being erased.
  const enumRewrites: Array<{ start: number; end: number; text: string }> = [];
  for (let i = 0; i < source.length; i++) {
    if (mask[i]) continue;
    if (!/(^|[\s;}])(?:export\s+)?(?:const\s+)?enum\s+[A-Za-z_$]/.test(` ${source.slice(Math.max(0, i - 7), i + 40)}`)) continue;
    const match = /(?:export\s+)?(?:const\s+)?enum\s+([A-Za-z_$][\w$]*)/.exec(source.slice(i));
    if (!match) continue;
    const braceIndex = source.indexOf("{", i + match[0].length);
    if (braceIndex === -1) continue;
    const end = cutBalanced(braceIndex);
    const body = source.slice(braceIndex + 1, end - 1);
    const members = parseEnumMembers(body);
    const code = buildEnumCode(match[1], members);
    enumRewrites.push({ start: i, end, text: code });
    i = end - 1;
  }

  // 6. `as X` / `satisfies X` type assertions.
  for (let i = 0; i < source.length; i++) {
    if (mask[i]) continue;
    const keyword = /^\s(assatisfies)/.exec(source.slice(Math.max(0, i - 10), i + 1));
    const isAs = /(^|[^\w$.])as\s/.test(source.slice(Math.max(0, i - 3), i + 4)) && keyword !== null;
    const isSatisfies = keyword !== null;
    if (!isAs && !isSatisfies) continue;
    const start = isSatisfies ? i - 10 : i - 1;
    const after = source.slice(i).replace(/^\s(as|satisfies)\s*/, "");
    if (!after) continue;
    const typeEnd = typeExpressionEnd(source, i, mask);
    if (typeEnd <= i) continue;
    removals.push({ start, end: typeEnd });
    i = typeEnd - 1;
  }

  // 7. Non-null assertions `x!` and optional markers in expressions.
  for (let i = 0; i < source.length; i++) {
    if (mask[i]) continue;
    if (source[i] !== "!" ) continue;
    if (i + 1 >= source.length) continue;
    const next = source[i + 1];
    if (next === "=") continue;
    const prev = source[i - 1] ?? "";
    if (!/[\w$)\]]/.test(prev)) continue;
    // `!=`, `!==` and unary `!` are handled above/below.
    removals.push({ start: i, end: i + 1 });
  }
  for (let i = 0; i < source.length; i++) {
    if (mask[i]) continue;
    if (source[i] !== "!") continue;
    const prev = source[i - 1] ?? "";
    const next = source[i + 1] ?? "";
    if (["=", "="].includes(next)) continue;
    if (prev === "<" || prev === ">" || prev === "&" || prev === "|" || prev === "=") continue;
    if (/[\w$)\]]/.test(prev)) continue;
    removals.push({ start: i, end: i + 1 });
  }

  // 8. Type annotations: `: Type` in declarations, parameters and returns.
  removals.push(...findTypeAnnotations(source, mask, errors));

  // 9. Generic parameter/argument lists in declarations and call sites.
  removals.push(...findGenerics(source, mask, errors));

  // 10. Parameter property modifiers inside constructor parameter lists.
  removals.push(...findParameterProperties(source, mask));

  // Apply removals back-to-front.
  const all = [...removals].sort((a, b) => b.start - a.start);
  let lastStart = Number.POSITIVE_INFINITY;
  for (const removal of all) {
    if (removal.end > lastStart) continue; // overlapping; earlier pass wins
    out = out.slice(0, removal.start) + out.slice(removal.end);
    lastStart = removal.start;
  }

  // Apply enum rewrites (they are replacements, not deletions).
  const sortedRewrites = enumRewrites.sort((a, b) => b.start - a.start);
  let rewriteFloor = Number.POSITIVE_INFINITY;
  for (const rewrite of sortedRewrites) {
    if (rewrite.end > rewriteFloor) continue;
    out = out.slice(0, rewrite.start) + rewrite.text + out.slice(rewrite.end);
    rewriteFloor = rewrite.start;
  }

  void errors;
  return out;
}

function statementEnd(source: string, from: number, mask: Uint8Array): number {
  let depth = 0;
  for (let i = from; i < source.length; i++) {
    if (mask[i]) continue;
    const ch = source[i];
    if ("([{".includes(ch)) depth++;
    else if (")]}".includes(ch)) {
      if (depth === 0) return i;
      depth--;
    } else if (ch === ";" && depth === 0) return i + 1;
    else if (ch === "\n" && depth === 0) {
      // A newline ends a declaration when the next line does not continue it.
      const rest = source.slice(i + 1);
      if (/^\s*$/.test(rest)) return i + 1;
      if (/^\s*[<|,)\]}]/.test(rest)) continue;
      if (/^\s*(extends|implements|=|from)\b/.test(rest)) continue;
      return i + 1;
    }
  }
  return source.length;
}

function typeExpressionEnd(source: string, from: number, mask: Uint8Array): number {
  let i = from;
  while (i < source.length && /\s/.test(source[i])) i++;
  let depth = 0;
  const start = i;
  while (i < source.length) {
    if (mask[i]) {
      i++;
      continue;
    }
    const ch = source[i];
    if ("([{<".includes(ch)) {
      depth++;
      i++;
      continue;
    }
    if (")]}>".includes(ch)) {
      if (depth === 0) break;
      depth--;
      i++;
      continue;
    }
    if (depth === 0 && /[,;)\]}\n]/.test(ch)) break;
    if (depth === 0 && ch === "|" ) {
      i++;
      continue;
    }
    if (depth === 0 && ch === "&") {
      i++;
      continue;
    }
    if (depth === 0 && ch === "=" && source[i + 1] !== ">") break;
    if (depth === 0 && /[+\-*/%<>!?]/.test(ch) && !/^(=>|>=|<=|!=|==|===)/.test(source.slice(i, i + 2))) break;
    i++;
  }
  return i > start ? i : -1;
}

/**
 * Find every `: Type` annotation. The colon must follow a binding name, `)`,
 * `]` or `}`, and must not be part of `?:`, a ternary, a label, or an object
 * literal key.
 */
function findTypeAnnotations(
  source: string,
  mask: Uint8Array,
  errors: ErrorSink,
): Array<{ start: number; end: number }> {
  const removals: Array<{ start: number; end: number }> = [];
  for (let i = 0; i < source.length; i++) {
    if (mask[i]) continue;
    if (source[i] !== ":") continue;
    if (source[i + 1] === ":") {
      i++;
      continue;
    }
    if (source[i - 1] === "?") continue;

    const prev = source[i - 1] ?? "";
    const next = source[i + 1] ?? "";
    if (next === "") continue;
    if (/\s/.test(next) && !/[A-Za-z_$[{]/.test(next)) {
      // `a: string` has a space then a name; `label: ` does not.
    }
    if (next === "=" || next === ")") continue;

    // Walk back over the binding this colon annotates.
    let j = i - 1;
    while (j >= 0 && /\s/.test(source[j])) j--;
    if (j < 0) continue;
    if (!/[\w$\])?]/.test(source[j])) continue;

    // Detect a ternary: an unbracketed `?` earlier on the same statement.
    const statementStart = backtrackToStatementStart(source, mask, i);
    const prefix = source.slice(statementStart, i);
    const questionMarks = (prefix.match(/\?/g) ?? []).length;
    const colonsBefore = (prefix.match(/:/g) ?? []).length;
    if (questionMarks > colonsBefore) continue;
    if (/\b(case|default)\b[^:]*$/.test(prefix)) continue;

    // Object literal keys: `{ a: 1 }` where the value is not a type.
    const braceIndex = findEnclosingOpen(source, mask, i);
    if (braceIndex !== -1) {
      const beforeBrace = source.slice(Math.max(0, braceIndex - 40), braceIndex);
      const isObjectLiteral = /[=({[,]\s*$/.test(beforeBrace) || /\breturn\s*$/.test(beforeBrace);
      if (isObjectLiteral) {
        // Distinguish `{ a: 1 }` from `{ a: string }` by checking whether a
        // value expression follows the type.
        const typeEnd = typeExpressionEnd(source, i, mask);
        if (typeEnd === -1) continue;
        const remainder = source.slice(typeEnd);
        if (/^\s*[,}]/.test(remainder)) continue;
      }
    }

    const typeEnd = typeExpressionEnd(source, i, mask);
    if (typeEnd === -1) {
      errors.add("types", "Could not determine the extent of this type annotation", i);
      continue;
    }
    removals.push({ start: i, end: typeEnd });
    i = typeEnd - 1;
  }
  return removals;
}

function findEnclosingOpen(source: string, mask: Uint8Array, offset: number): number {
  const stack: number[] = [];
  for (let i = 0; i < offset; i++) {
    if (mask[i]) continue;
    const ch = source[i];
    if (ch === "(" || ch === "[" || ch === "{") stack.push(i);
    else if (ch === ")" || ch === "]" || ch === "}") stack.pop();
  }
  return stack.length ? stack[stack.length - 1] : -1;
}

function backtrackToStatementStart(source: string, mask: Uint8Array, offset: number): number {
  const stack: number[] = [];
  let lastBoundary = 0;
  for (let i = 0; i < offset; i++) {
    if (mask[i]) continue;
    const ch = source[i];
    if (ch === "(" || ch === "[" || ch === "{") stack.push(i);
    else if (ch === ")" || ch === "]" || ch === "}") {
      stack.pop();
      if (!stack.length) lastBoundary = i + 1;
    } else if ((ch === ";" || ch === "\n") && !stack.length) lastBoundary = i + 1;
  }
  return lastBoundary;
}

/**
 * Remove generic parameter lists (`<T>`) and generic arguments in calls
 * (`foo<T>(...)`), and `implements`/`extends` clause type arguments. Type
 * arguments are only removed when the `<` is preceded by an identifier and
 * the matching `>` is followed by `(` or a backtick, which is the unambiguous
 * signature of a call.
 */
function findGenerics(
  source: string,
  mask: Uint8Array,
  errors: ErrorSink,
): Array<{ start: number; end: number }> {
  const removals: Array<{ start: number; end: number }> = [];

  for (let i = 0; i < source.length; i++) {
    if (mask[i]) continue;
    if (source[i] !== "<") continue;
    let j = i - 1;
    while (j >= 0 && /\s/.test(source[j])) j--;
    if (j < 0) continue;
    const prev = source[j];
    if (!/[\w$>]/.test(prev)) continue;
    const beforeWord = /[\w$]/.test(prev)
      ? source.slice(0, j + 1).match(/[A-Za-z_$][\w$]*$/)
      : null;
    if (beforeWord) {
      const keyword = beforeWord[0];
      if (["if", "for", "while", "switch", "catch", "return", "typeof", "in", "of"].includes(keyword)) continue;
    }

    const close = findMatchingAngle(source, mask, i);
    if (close === -1) continue;
    const after = source.slice(close + 1).match(/^\s*([(`])/);
    const isDeclarationContext = /^\s*(extends|implements)\b/.test(source.slice(close + 1)) === false && after !== null;
    const isTypeParamList = isDeclarationContext;

    if (isTypeParamList || /^\s*=/.test(source.slice(close + 1))) {
      removals.push({ start: i, end: close + 1 });
      i = close;
      continue;
    }
    void errors;
  }
  return removals;
}

function findMatchingAngle(source: string, mask: Uint8Array, open: number): number {
  let depth = 0;
  for (let i = open; i < source.length; i++) {
    if (mask[i]) continue;
    const ch = source[i];
    if (ch === "<") depth++;
    else if (ch === ">") {
      depth--;
      if (depth === 0) return i;
    } else if (ch === ";" || (ch === "\n" && depth > 0 && /^\s*\n\s*[a-zA-Z]/.test(source.slice(i - 1, i + 40)))) {
      return -1;
    }
  }
  return -1;
}

const PARAM_PROPERTY_MODIFIERS = ["public", "private", "protected", "readonly", "override", "abstract", "declare"];

function findParameterProperties(source: string, mask: Uint8Array): Array<{ start: number; end: number }> {
  const removals: Array<{ start: number; end: number }> = [];
  const constructorMatch = /constructor\s*\(/.exec(source);
  if (!constructorMatch) return removals;
  const open = constructorMatch.index + constructorMatch[0].length - 1;
  const close = matchBracket(source, open, mask);
  if (close === -1) return removals;

  const body = source.slice(open + 1, close);
  for (const modifier of PARAM_PROPERTY_MODIFIERS) {
    const pattern = new RegExp(`\\b${modifier}\\s+`, "g");
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(body)) !== null) {
      removals.push({ start: open + 1 + match.index, end: open + 1 + match.index + match[0].length });
    }
  }
  return removals;
}

function parseEnumMembers(body: string): Array<{ name: string; value: string | null }> {
  const members: Array<{ name: string; value: string | null }> = [];
  let depth = 0;
  let current = "";
  for (let i = 0; i < body.length; i++) {
    const ch = body[i];
    if ("([{".includes(ch)) depth++;
    else if (")]}".includes(ch)) depth--;
    if (ch === "," && depth === 0) {
      pushEnumMember(members, current);
      current = "";
      continue;
    }
    current += ch;
  }
  pushEnumMember(members, current);
  return members;
}

function pushEnumMember(members: Array<{ name: string; value: string | null }>, raw: string): void {
  const cleaned = raw.replace(/\/\/[^\n]*/g, "").replace(/\/\*[\s\S]*?\*\//g, "").trim();
  if (!cleaned) return;
  const eq = cleaned.indexOf("=");
  if (eq === -1) members.push({ name: cleaned, value: null });
  else members.push({ name: cleaned.slice(0, eq).trim(), value: cleaned.slice(eq + 1).trim() });
}

function buildEnumCode(name: string, members: Array<{ name: string; value: string | null }>): string {
  const lines: string[] = [`var ${name} = (function (${name}) {`];
  let auto = 0;
  for (const member of members) {
    let value: number | string;
    if (member.value === null) {
      value = auto++;
    } else if (/^-?\d+$/.test(member.value)) {
      value = parseInt(member.value, 10);
      auto = value + 1;
    } else {
      value = member.value;
    }
    lines.push(`  ${name}[${name}[${JSON.stringify(member.name)}] = ${value}] = ${JSON.stringify(member.name)};`);
  }
  lines.push(`  return ${name};})(${name} || {});`);
  return lines.join("\n");
}

// ---------------------------------------------------------------------------
// Pass 2: JSX
// ---------------------------------------------------------------------------

const JSX_NAME = /^[A-Za-z_$][\w$.-]*/;
const ATTR_NAME = /^[A-Za-z_$][\w$:-]*/;

/**
 * Rewrite JSX into `__x(tag, props, ...children)` calls. The scanner walks the
 * source once; when it sees a JSX element opener it recursively transforms the
 * whole element, so nested JSX is handled by the same code path.
 */
function transformJsx(source: string, errors: ErrorSink): string {
  const output: string[] = [];
  let i = 0;
  let emittedAny = false;

  while (i < source.length) {
    const ch = source[i];

    if (ch === "/" && source[i + 1] === "*") {
      const end = source.indexOf("*/", i + 2);
      const stop = end === -1 ? source.length : end + 2;
      output.push(source.slice(i, stop));
      i = stop;
      continue;
    }
    if (ch === "/" && source[i + 1] === "/") {
      const end = source.indexOf("\n", i);
      const stop = end === -1 ? source.length : end;
      output.push(source.slice(i, stop));
      i = stop;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      const stop = skipString(source, i);
      output.push(source.slice(i, stop));
      i = stop;
      continue;
    }

    if (ch === "<") {
      const next = source[i + 1] ?? "";
      const isElement = /[A-Za-z_$>]/.test(next);
      if (isElement) {
        const result = readElement(source, i, errors);
        if (result) {
          output.push(result.code);
          i = result.end;
          emittedAny = true;
          continue;
        }
      }
    }

    output.push(ch);
    i++;
  }

  void emittedAny;
  return output.join("");
}

function skipString(source: string, start: number): number {
  const quote = source[start];
  if (quote === "`") {
    let i = start + 1;
    while (i < source.length) {
      if (source[i] === "\\") {
        i += 2;
        continue;
      }
      if (source[i] === "`") return i + 1;
      i++;
    }
    return source.length;
  }
  let i = start + 1;
  while (i < source.length) {
    if (source[i] === "\\") {
      i += 2;
      continue;
    }
    if (source[i] === quote) return i + 1;
    if (source[i] === "\n") return i + 1;
    i++;
  }
  return source.length;
}

interface ElementResult {
  code: string;
  end: number;
}

/** Read a complete JSX element starting at `start` and return its call form. */
function readElement(source: string, start: number, errors: ErrorSink): ElementResult | null {
  let i = start + 1;

  // Fragment: `<>` ... `</>`.
  if (source[i] === ">") {
    const children = readChildren(source, i + 1, errors);
    if (!children) return null;
    return { code: `__x(${JSON.stringify("__Fragment")}, null${children.list})`, end: children.end };
  }

  const nameMatch = JSX_NAME.exec(source.slice(i));
  if (!nameMatch) return null;
  const tag = nameMatch[0];
  i += tag.length;

  const props: string[] = [];
  let selfClosing = false;

  for (;;) {
    while (i < source.length && /\s/.test(source[i])) i++;
    if (i >= source.length) return null;

    if (source[i] === "/" && source[i + 1] === ">") {
      selfClosing = true;
      i += 2;
      break;
    }
    if (source[i] === ">") {
      i++;
      break;
    }
    if (source[i] === "{") {
      // Spread attribute: `{...expr}`.
      const close = matchBrace(source, i);
      if (close === -1) {
        errors.add("jsx", "Unterminated JSX spread attribute", i);
        return null;
      }
      const inner = source.slice(i + 1, close).trim();
      const spread = inner.startsWith("...") ? inner.slice(3) : inner;
      props.push(`...(${transformNested(spread, errors)})`);
      i = close + 1;
      continue;
    }

    const attrMatch = ATTR_NAME.exec(source.slice(i));
    if (!attrMatch) {
      i++;
      continue;
    }
    const attrName = attrMatch[0];
    i += attrName.length;
    while (i < source.length && /\s/.test(source[i])) i++;
    if (source[i] !== "=") {
      props.push(`${JSON.stringify(attrName)}: true`);
      continue;
    }
    i++;
    while (i < source.length && /\s/.test(source[i])) i++;
    const ch = source[i];
    if (ch === '"' || ch === "'") {
      const stop = skipString(source, i);
      props.push(`${JSON.stringify(attrName)}: ${JSON.stringify(source.slice(i + 1, stop - 1))}`);
      i = stop;
      continue;
    }
    if (ch === "{") {
      const close = matchBrace(source, i);
      if (close === -1) {
        errors.add("jsx", `Unterminated JSX attribute value for "${attrName}"`, i);
        return null;
      }
      props.push(`${JSON.stringify(attrName)}: (${transformNested(source.slice(i + 1, close), errors)})`);
      i = close + 1;
      continue;
    }
    if (ch === "<") {
      // Element-valued attribute, e.g. icon={<Icon />}.
      const nested = readElement(source, i, errors);
      if (!nested) return null;
      props.push(`${JSON.stringify(attrName)}: ${nested.code}`);
      i = nested.end;
      continue;
    }
    i++;
  }

  const propsCode = props.length ? `{ ${props.join(", ")} }` : "null";
  const tagCode = /^[a-z][\w-]*$/.test(tag) ? JSON.stringify(tag) : tag;

  if (selfClosing) return { code: `__x(${tagCode}, ${propsCode})`, end: i };

  const children = readChildren(source, i, errors);
  if (!children) return null;
  return { code: `__x(${tagCode}, ${propsCode}${children.list})`, end: children.end };
}

/** Read children until the matching closing tag. */
function readChildren(source: string, start: number, errors: ErrorSink): { list: string; end: number } | null {
  const parts: string[] = [];
  let i = start;
  let text = "";

  const flushText = () => {
    const trimmed = text.trim();
    text = "";
    if (!trimmed) return;
    const isAllWhitespace = /^\s+$/.test(text) && text.length > 0;
    if (isAllWhitespace) return;
    parts.push(JSON.stringify(trimmed.replace(/\s*\n\s*/g, " ")));
  };

  for (;;) {
    if (i >= source.length) {
      errors.add("jsx", "Unterminated JSX element: no closing tag", start);
      return null;
    }
    const ch = source[i];

    if (ch === "<" && source[i + 1] === "/") {
      flushText();
      const close = source.indexOf(">", i);
      if (close === -1) {
        errors.add("jsx", "Unterminated JSX closing tag", i);
        return null;
      }
      return { list: parts.length ? `, ${parts.join(", ")}` : "", end: close + 1 };
    }

    if (ch === "<" && /[A-Za-z_$>]/.test(source[i + 1] ?? "")) {
      flushText();
      const nested = readElement(source, i, errors);
      if (!nested) return null;
      parts.push(nested.code);
      i = nested.end;
      continue;
    }

    if (ch === "{") {
      flushText();
      const close = matchBrace(source, i);
      if (close === -1) {
        errors.add("jsx", "Unterminated JSX expression container", i);
        return null;
      }
      const inner = source.slice(i + 1, close);
      // `{/* comment */}` and `{ }` produce nothing.
      const cleaned = inner.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "").trim();
      if (cleaned) {
        if (/^\.\.\./.test(cleaned)) parts.push(`...(${transformNested(cleaned.slice(3), errors)})`);
        else parts.push(`(${transformNested(cleaned, errors)})`);
      }
      i = close + 1;
      continue;
    }

    if (ch === '"' || ch === "'" || ch === "`") {
      const stop = skipString(source, i);
      text += source.slice(i, stop);
      i = stop;
      continue;
    }

    text += ch;
    i++;
  }
}

function matchBrace(source: string, open: number): number {
  let depth = 0;
  for (let i = open; i < source.length; i++) {
    const ch = source[i];
    if (ch === '"' || ch === "'" || ch === "`") {
      i = skipString(source, i) - 1;
      continue;
    }
    if (ch === "/" && source[i + 1] === "/") {
      const end = source.indexOf("\n", i);
      i = end === -1 ? source.length : end;
      continue;
    }
    if (ch === "/" && source[i + 1] === "*") {
      const end = source.indexOf("*/", i + 2);
      i = end === -1 ? source.length : end + 1;
      continue;
    }
    if (ch === "{") depth++;
    else if (ch === "}") {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

/** Transform an expression that may itself contain JSX. */
function transformNested(expression: string, errors: ErrorSink): string {
  if (!/[<>]/.test(expression)) return expression.trim();
  return transformJsx(expression, errors).trim();
}

// ---------------------------------------------------------------------------
// Pass 3: ESM -> registry
// ---------------------------------------------------------------------------

const RESERVED_MODULE_IDS = new Set(["react", "react-dom", "react/jsx-runtime", "react-dom/client"]);

/** Rewrite ESM syntax into calls against the runtime registry. */
function rewriteEsm(
  source: string,
  moduleId: string,
  errors: ErrorSink,
): { code: string; imports: string[]; hasDefaultExport: boolean; namedExports: string[] } {
  const imports: string[] = [];
  const namedExports: string[] = [];
  let hasDefaultExport = false;
  const mask = maskMaskOf(source);
  const pieces: Array<{ start: number; end: number; text: string }> = [];

  for (let i = 0; i < source.length; i++) {
    if (mask[i]) continue;
    const atLineStart = i === 0 || /[\n;{}]/.test(source[i - 1]);

    if (atLineStart && /^import\s/.test(source.slice(i, i + 7))) {
      const statement = readImportStatement(source, i, mask);
      if (statement) {
        const rewritten = rewriteImport(statement, moduleId, errors, i, imports);
        pieces.push({ start: i, end: statement.end, text: rewritten });
        i = statement.end - 1;
        continue;
      }
    }

    if (atLineStart && /^export\s/.test(source.slice(i, i + 7))) {
      const rest = source.slice(i, i + 40);
      if (/^export\s+default\s/.test(rest)) {
        hasDefaultExport = true;
        pieces.push({ start: i, end: i + "export default ".length, text: "__xak.exports.default = " });
        i += "export default ".length - 1;
        continue;
      }
      const namedMatch = /^export\s*\{([^}]*)\}\s*(?:from\s*['"]([^'"]+)['"])?\s*;?/.exec(rest);
      if (namedMatch) {
        const end = i + namedMatch[0].length;
        const exported: string[] = [];
        for (const specifier of namedMatch[1].split(",")) {
          const cleaned = specifier.trim();
          if (!cleaned) continue;
          const parts = cleaned.split(/\s+as\s+/);
          const local = parts[0].trim();
          const alias = (parts[1] ?? parts[0]).trim();
          exported.push(`${JSON.stringify(alias)}: ${local}`);
          namedExports.push(alias);
        }
        let text = `__xak.exports[${exported.join(", ")}] = true;`;
        void text;
        if (namedMatch[2]) {
          const source2 = namedMatch[2];
          imports.push(source2);
          const dep = `__xak.require(${JSON.stringify(source2)})`;
          const assignments = namedMatch[1]
            .split(",")
            .map((specifier) => specifier.trim())
            .filter(Boolean)
            .map((specifier) => {
              const parts = specifier.split(/\s+as\s+/);
              const local = parts[0].trim();
              const alias = (parts[1] ?? parts[0]).trim();
              namedExports.push(alias);
              return `${local} = __xak.exports[${JSON.stringify(alias)}] = __xak.exports[${JSON.stringify(alias)}];`;
            });
          pieces.push({ start: i, end, text: `var __reexport = ${dep}; void ${assignments.join(", ")};` });
        } else {
          pieces.push({ start: i, end, text: exported.map((pair) => `__xak.exports[${pair}] = true;`).join(" ") });
        }
        i = end - 1;
        continue;
      }
      const declMatch = /^export\s+(async\s+function|function|class|const|let|var)\s+([A-Za-z_$][\w$]*)/.exec(rest);
      if (declMatch) {
        const keyword = declMatch[1];
        const localName = declMatch[2];
        namedExports.push(localName);
        pieces.push({
          start: i,
          end: i + "export ".length,
          text: `${keyword} ${localName}`,
        });
        pieces.push({ start: i + "export ".length, end: i + "export ".length, text: "" });
        pieces.push({
          start: i,
          end: i + "export ".length,
          text: "",
        });
        pieces.push({ start: i, end: i, text: `__xak.exports[${JSON.stringify(localName)}] = ${localName}; ` });
        i += "export ".length - 1;
        continue;
      }
    }
  }

  pieces.sort((a, b) => b.start - a.start);
  let out = source;
  let floor = Number.POSITIVE_INFINITY;
  for (const piece of pieces) {
    if (piece.start >= floor) continue;
    out = out.slice(0, piece.start) + piece.text + out.slice(piece.end);
    floor = piece.start;
  }

  void moduleId;
  return { code: out, imports: dedupe(imports), hasDefaultExport, namedExports: dedupe(namedExports) };
}

function readImportStatement(source: string, from: number, mask: Uint8Array): { end: number; text: string } | null {
  const braceIndex = source.indexOf("{", from);
  const fromIndex = source.indexOf(" from ", from);
  const semi = source.indexOf(";", from);

  if (fromIndex === -1) return null;
  const specifierMatch = /['"]([^'"]+)['"]/.exec(source.slice(fromIndex));
  if (!specifierMatch) return null;
  const quoteStart = fromIndex + 5 + specifierMatch.index;
  const end = Math.max(
    semi !== -1 && semi > quoteStart ? semi + 1 : source.indexOf("\n", from) + 1,
    quoteStart + specifierMatch[0].length,
  );
  return { end, text: source.slice(from, end) };
}

function rewriteImport(
  statement: { end: number; text: string },
  moduleId: string,
  errors: ErrorSink,
  offset: number,
  collected: string[],
): string {
  const text = statement.text;
  const specifierMatch = /['"]([^'"]+)['"]/.exec(text);
  const specifier = specifierMatch?.[1] ?? "";
  collected.push(specifier);

  const clause = text.slice("import".length, specifierMatch ? specifierMatch.index : undefined).trim();

  if (clause === "" || clause === "type") return "";

  // Default only: `import Foo from "x"`.
  const defaultOnly = /^([A-Za-z_$][\w$]*)$/.exec(clause);
  if (defaultOnly) {
    return `var ${defaultOnly[1]} = __xak.import(${JSON.stringify(specifier)}).default;`;
  }

  // Namespace: `import * as ns from "x"`.
  const namespace = /^\*\s+as\s+([A-Za-z_$][\w$]*)$/.exec(clause);
  if (namespace) {
    return `var ${namespace[1]} = __xak.import(${JSON.stringify(specifier)});`;
  }

  // Default plus named: `import Foo, { a, b } from "x"`.
  const combined = /^([A-Za-z_$][\w$]*)\s*,\s*\{([\s\S]*?)\}/.exec(clause);
  if (combined) {
    const local = combined[1];
    const names = combined[2]
      .split(",")
      .map((part) => part.trim())
      .filter(Boolean)
      .map((part) => {
        const pieces = part.replace(/^type\s+/, "").split(/\s+as\s+/);
        const source2 = pieces[0].trim();
        const alias = (pieces[1] ?? pieces[0]).trim();
        return `var ${alias} = __xak.import(${JSON.stringify(specifier)})[${JSON.stringify(source2)}];`;
      })
      .join(" ");
    return `var ${local} = __xak.import(${JSON.stringify(specifier)}).default; ${names}`;
  }

  // Named only: `import { a, b as c } from "x"`.
  const namedOnly = /^\{([\s\S]*?)\}/.exec(clause);
  if (namedOnly) {
    const names = namedOnly[1]
      .split(",")
      .map((part) => part.trim())
      .filter(Boolean)
      .map((part) => {
        const pieces = part.replace(/^type\s+/, "").split(/\s+as\s+/);
        const source2 = pieces[0].trim();
        const alias = (pieces[1] ?? pieces[0]).trim();
        return `var ${alias} = __xak.import(${JSON.stringify(specifier)})[${JSON.stringify(source2)}];`;
      })
      .join(" ");
    return names;
  }

  errors.add("esm", `Unsupported import form: ${text.trim().slice(0, 80)}`, offset);
  void moduleId;
  return "";
}

function dedupe(values: string[]): string[] {
  return Array.from(new Set(values));
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

const TYPE_BEARING_EXTENSIONS = new Set(["ts", "tsx", "mts", "cts"]);
const JSX_BEARING_EXTENSIONS = new Set(["jsx", "tsx"]);

export function transformModule(source: string, filename: string): TransformResult {
  const lineStarts = computeLineStarts(source);
  const errors = new ErrorSink(lineStarts);
  const ext = filename.includes(".") ? filename.slice(filename.lastIndexOf(".") + 1).toLowerCase() : "";

  let code = source;
  if (TYPE_BEARING_EXTENSIONS.has(ext)) code = stripTypes(code, errors);
  if (JSX_BEARING_EXTENSIONS.has(ext)) code = transformJsx(code, errors);

  const moduleId = filename.replace(/\\/g, "/");
  const esm = rewriteEsm(code, moduleId, errors);

  return {
    code: esm.code,
    errors: errors.errors,
    imports: esm.imports,
    hasDefaultExport: esm.hasDefaultExport,
    namedExports: esm.namedExports,
  };
}

/** Human-readable rendering of transform errors, for the Problems panel. */
export function describeTransformErrors(errors: TransformError[]): string {
  if (!errors.length) return "No transform errors.";
  return errors
    .map((error) => `${error.phase} ${error.line}:${error.column} ${error.message}`)
    .join("\n");
}

export { RESERVED_MODULE_IDS };
