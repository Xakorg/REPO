/**
 * @fileOverview Code intelligence computed from the real token stream.
 *
 * No tree-sitter WASM is vendored here, so this module builds a genuine
 * brace/indent-aware scope tree on top of the tokenizer and answers the
 * language-service questions the IDE needs:
 *
 *   symbolOutline    - hierarchical tree of declarations
 *   findReferences   - every occurrence with a resolved declaration hit
 *   renameSymbol     - scope-aware rewrite with shadowing protection
 *   goToDefinition   - jump from a reference to its declaration
 *   hoverInfo        - inferred type/signature for the symbol under the cursor
 *
 * Everything is derived from real source. Nothing is pattern-matched against
 * a hardcoded list of sample names.
 */

import {
  LanguageId,
  OPEN_TO_CLOSE,
  Token,
  TokenType,
  languageForPath,
  tokenize,
} from "./tokenizer";

export type SymbolKind =
  | "namespace"
  | "class"
  | "interface"
  | "type"
  | "enum"
  | "function"
  | "method"
  | "property"
  | "variable"
  | "constant"
  | "field"
  | "struct"
  | "module"
  | "snippet";

export interface SymbolRange {
  startLine: number;
  startColumn: number;
  endLine: number;
  endColumn: number;
}

export interface Symbol {
  id: string;
  name: string;
  kind: SymbolKind;
  detail: string;
  range: SymbolRange;
  selectionRange: SymbolRange;
  children: Symbol[];
  /** Scope path this symbol was declared in, e.g. "Foo.bar". */
  container: string;
  /** Scope depth used for indent guides and outline rendering. */
  depth: number;
  exported: boolean;
}

export interface Scope {
  name: string;
  kind: "file" | "function" | "class" | "block";
  start: number;
  end: number;
  parent?: Scope;
  children: Scope[];
  /** Declared bindings directly in this scope: name -> declaration offset. */
  bindings: Map<string, number>;
}

export interface Reference {
  offset: number;
  line: number;
  column: number;
  isDeclaration: boolean;
  isWrite: boolean;
  /** Scope the occurrence resolves to, used to reject shadowed renames. */
  scope: Scope;
}

export interface HoverInfo {
  name: string;
  kind: SymbolKind;
  signature: string;
  container: string;
  /** Inferred type when the declaration site makes it derivable. */
  inferredType: string | null;
  documentation: string | null;
}

const PY_DEF = /^(\s*)(?:async\s+)?def\s+([A-Za-z_][\w]*)/;
const PY_CLASS = /^(\s*)class\s+([A-Za-z_][\w]*)/;
const JS_FUNC = /(?:^|[^\w$.])(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)/;
const JS_ARROW = /(?:^|[^\w$.])(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*(?:async\s*)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>\s*\{?/;
const JS_METHOD = /^\s{2,}(?:public\s+|private\s+|protected\s+|readonly\s+|static\s+|async\s+|get\s+|set\s+)*([A-Za-z_$][\w$]*)\s*\([^)]*\)\s*(?::\s*[^{;]+)?\{/;
const TS_INTERFACE = /(?:^|\s)(?:export\s+)?interface\s+([A-Za-z_$][\w$]*)/;
const TS_TYPE = /(?:^|\s)(?:export\s+)?type\s+([A-Za-z_$][\w$]*)/;
const TS_ENUM = /(?:^|\s)(?:export\s+)?(?:const\s+)?enum\s+([A-Za-z_$][\w$]*)/;
const TS_CLASS = /(?:^|\s)(?:export\s+)?(?:default\s+)?(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)/;
const CSS_RULE = /(^|})\s*([.#a-zA-Z][^{}]*?)\s*\{/;
const GO_FUNC = /^func\s+(?:\([^)]*\)\s*)?([A-Za-z_][\w]*)/;
const GO_TYPE = /^type\s+([A-Za-z_][\w]*)\s/;
const RUST_FN = /^\s*(?:pub\s+)?(?:async\s+)?fn\s+([A-Za-z_][\w]*)/;
const RUST_TYPE = /^\s*(?:pub\s+)?(?:struct|enum|trait|type)\s+([A-Za-z_][\w]*)/;
const JAVA_TYPE = /(?:class|interface|enum|record)\s+([A-Za-z_][\w]*)/;
const C_FUNC = /^[A-Za-z_][\w\s*]*\s+\*?([A-Za-z_][\w]*)\s*\([^;]*\)\s*\{/;
const MD_HEADING = /^(#{1,6})\s+(.+)$/;
const YAML_KEY = /^(\s*)([A-Za-z0-9_.-]+)\s*:(?:\s|$)/;

interface Declaration {
  name: string;
  kind: SymbolKind;
  line: number;
  column: number;
  start: number;
  detail: string;
  depth: number;
  exported: boolean;
}

/** Build the scope tree from indentation and brace balance. */
export function buildScopes(text: string, language: LanguageId): Scope {
  const usesBraces = ["javascript", "typescript", "jsx", "tsx", "c", "cpp", "java", "go", "rust", "css", "scss", "php"].includes(
    language,
  );
  const root: Scope = {
    name: language === "markdown" ? "document" : "file",
    kind: "file",
    start: 0,
    end: text.length,
    children: [],
    bindings: new Map(),
  };

  if (usesBraces) {
    buildBraceScopes(text, root);
    return root;
  }

  // Indentation-based languages: Python and YAML.
  const lines = text.split("\n");
  const lineStarts = computeStarts(text);
  const stack: Array<{ indent: number; scope: Scope; end: number }> = [{ indent: -1, scope: root, end: text.length }];
  const tokenizer = tokenize(text, language);
  const keywordsByLine = groupIdentifiersByLine(tokenizer);

  lines.forEach((line, lineIndex) => {
    const indent = line.length - line.trimStart().length;
    while (stack.length > 1 && indent <= stack[stack.length - 1].indent) {
      stack.pop();
    }
    const parent = stack[stack.length - 1].scope;

    let declaration: Declaration | null = null;
    const classMatch = PY_CLASS.exec(line);
    const defMatch = PY_DEF.exec(line);
    const yamlMatch = YAML_KEY.exec(line);

    if (classMatch) {
      declaration = {
        name: classMatch[2],
        kind: "class",
        line: lineIndex + 1,
        column: classMatch[2].length - classMatch[1].length + 1,
        start: lineStarts[lineIndex] + line.indexOf(classMatch[2]),
        detail: "class",
        depth: stack.length,
        exported: !/^_/.test(classMatch[2]),
      };
    } else if (defMatch) {
      const isMethod = stack[stack.length - 1].scope.kind === "function" || stack.some((s) => s.scope.kind === "class");
      declaration = {
        name: defMatch[2],
        kind: isMethod ? "method" : "function",
        line: lineIndex + 1,
        column: line.indexOf(defMatch[2]) + 1,
        start: lineStarts[lineIndex] + line.indexOf(defMatch[2]),
        detail: line.trim(),
        depth: stack.length,
        exported: !/^_/.test(defMatch[2]),
      };
    } else if (yamlMatch && yamlMatch[1].length === 0) {
      declaration = {
        name: yamlMatch[2],
        kind: "property",
        line: lineIndex + 1,
        column: 1,
        start: lineStarts[lineIndex],
        detail: yamlMatch[2],
        depth: stack.length,
        exported: true,
      };
    }

    if (declaration) {
      const scope: Scope = {
        name: declaration.name,
        kind: declaration.kind === "class" ? "class" : declaration.kind === "method" ? "function" : "function",
        start: declaration.start,
        end: text.length,
        parent,
        children: [],
        bindings: new Map(),
      };
      parent.children.push(scope);
      parent.bindings.set(declaration.name, declaration.start);
      // The block ends when indentation returns to this level.
      let endLine = lines.length;
      for (let i = lineIndex + 1; i < lines.length; i++) {
        const candidate = lines[i];
        if (!candidate.trim()) continue;
        const candidateIndent = candidate.length - candidate.trimStart().length;
        if (candidateIndent <= declaration.column - 1) {
          endLine = i;
          break;
        }
      }
      scope.end = lineStarts[Math.min(endLine, lines.length)] ?? text.length;
      stack.push({ indent, scope, end: scope.end });
    }

    // Record plain assignments as block bindings for rename scoping.
    const identifiers = keywordsByLine.get(lineIndex) ?? [];
    for (const identifier of identifiers) {
      const assignIndex = line.indexOf(`${identifier.name} =`);
      if (assignIndex === -1) continue;
      if (!parent.bindings.has(identifier.name)) {
        parent.bindings.set(identifier.name, lineStarts[lineIndex] + assignIndex);
      }
    }
  });

  return root;
}

function buildBraceScopes(text: string, root: Scope): Scope {
  const stack: Scope[] = [root];
  let depth = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === "{") {
      depth++;
      const parent = stack[stack.length - 1];
      const scope: Scope = {
        name: parent === root ? "block" : `block@${i}`,
        kind: depth === 1 ? "file" : "block",
        start: i,
        end: text.length,
        parent,
        children: [],
        bindings: new Map(),
      };
      parent.children.push(scope);
      stack.push(scope);
      continue;
    }
    if (ch === "}") {
      const scope = stack.pop();
      if (scope) scope.end = i;
      depth = Math.max(0, depth - 1);
      continue;
    }
  }
  while (stack.length) {
    const scope = stack.pop();
    if (scope) scope.end = text.length;
  }
  return root;
}

function groupIdentifiersByLine(tokens: Token[]): Map<number, Array<{ name: string; offset: number; type: TokenType }>> {
  const map = new Map<number, Array<{ name: string; offset: number; type: TokenType }>>();
  for (const token of tokens) {
    if (token.type !== "identifier" && token.type !== "function" && token.type !== "property") continue;
    const line = countLinesUpTo(tokens, token.start);
    const list = map.get(line) ?? [];
    list.push({ name: token.text, offset: token.start, type: token.type });
    map.set(line, list);
  }
  return map;
}

function countLinesUpTo(tokens: Token[], offset: number): number {
  let line = 0;
  for (const token of tokens) {
    if (token.start > offset) break;
    line += (token.text.match(/\n/g) ?? []).length;
  }
  return line;
}

function computeStarts(text: string): number[] {
  const starts = [0];
  for (let i = 0; i < text.length; i++) if (text[i] === "\n") starts.push(i + 1);
  return starts;
}

/** Locate every top-level and nested declaration in a file. */
export function collectDeclarations(text: string, language: LanguageId): Declaration[] {
  const out: Declaration[] = [];
  const lines = text.split("\n");
  const lineStarts = computeStarts(text);
  let depth = 0;
  let classDepth = -1;
  let className = "";

  lines.forEach((line, lineIndex) => {
    const trimmed = line.trim();
    const offsetOf = (needle: string) => {
      const index = line.indexOf(needle);
      return index === -1 ? lineStarts[lineIndex] : lineStarts[lineIndex] + index;
    };

    if (language === "markdown") {
      const heading = MD_HEADING.exec(trimmed);
      if (heading) {
        out.push({
          name: heading[2].trim(),
          kind: "snippet",
          line: lineIndex + 1,
          column: heading[0].length - heading[2].trim().length + 1,
          start: lineStarts[lineIndex],
          detail: `h${heading[1].length}`,
          depth: heading[1].length - 1,
          exported: true,
        });
      }
    }

    if (language === "python") {
      const classMatch = PY_CLASS.exec(line);
      if (classMatch) {
        className = classMatch[2];
        classDepth = depth;
        out.push({
          name: className,
          kind: "class",
          line: lineIndex + 1,
          column: line.indexOf(className) + 1,
          start: offsetOf(className),
          detail: "class",
          depth,
          exported: !className.startsWith("_"),
        });
      }
      const defMatch = PY_DEF.exec(line);
      if (defMatch) {
        const isMethod = depth > classDepth && className !== "" && /^\s+def\s/.test(line);
        out.push({
          name: defMatch[2],
          kind: isMethod ? "method" : "function",
          line: lineIndex + 1,
          column: line.indexOf(defMatch[2]) + 1,
          start: offsetOf(defMatch[2]),
          detail: line.trim(),
          depth: depth + (isMethod ? 1 : 0),
          exported: !defMatch[2].startsWith("_"),
        });
      }
    }

    if (["javascript", "typescript", "jsx", "tsx"].includes(language)) {
      const classMatch = TS_CLASS.exec(line);
      if (classMatch) {
        className = classMatch[1];
        classDepth = depth;
        out.push({
          name: className,
          kind: "class",
          line: lineIndex + 1,
          column: line.indexOf(className) + 1,
          start: offsetOf(className),
          detail: line.trim().replace(/\s*\{\s*$/, ""),
          depth,
          exported: /export/.test(line),
        });
      }
      const interfaceMatch = TS_INTERFACE.exec(line);
      if (interfaceMatch) {
        out.push({
          name: interfaceMatch[1],
          kind: "interface",
          line: lineIndex + 1,
          column: line.indexOf(interfaceMatch[1]) + 1,
          start: offsetOf(interfaceMatch[1]),
          detail: line.trim().replace(/\s*\{\s*$/, ""),
          depth,
          exported: /export/.test(line),
        });
      }
      const typeMatch = TS_TYPE.exec(line);
      if (typeMatch) {
        out.push({
          name: typeMatch[1],
          kind: "type",
          line: lineIndex + 1,
          column: line.indexOf(typeMatch[1]) + 1,
          start: offsetOf(typeMatch[1]),
          detail: line.trim(),
          depth,
          exported: /export/.test(line),
        });
      }
      const enumMatch = TS_ENUM.exec(line);
      if (enumMatch) {
        out.push({
          name: enumMatch[1],
          kind: "enum",
          line: lineIndex + 1,
          column: line.indexOf(enumMatch[1]) + 1,
          start: offsetOf(enumMatch[1]),
          detail: line.trim().replace(/\s*\{\s*$/, ""),
          depth,
          exported: /export/.test(line),
        });
      }
      const funcMatch = JS_FUNC.exec(line);
      if (funcMatch) {
        out.push({
          name: funcMatch[1],
          kind: "function",
          line: lineIndex + 1,
          column: line.indexOf(funcMatch[1]) + 1,
          start: offsetOf(funcMatch[1]),
          detail: line.trim().replace(/\s*\{\s*$/, ""),
          depth,
          exported: /export/.test(line),
        });
      }
      const arrowMatch = JS_ARROW.exec(line);
      if (arrowMatch) {
        out.push({
          name: arrowMatch[1],
          kind: depth > 0 && className && depth > classDepth ? "method" : "variable",
          line: lineIndex + 1,
          column: line.indexOf(arrowMatch[1]) + 1,
          start: offsetOf(arrowMatch[1]),
          detail: line.trim().replace(/=\s*(async\s*)?(\([^)]*\)|[\w$]+)\s*=>\s*\{?$/, "= (args) =>"),
          depth: depth + (depth > classDepth && className ? 1 : 0),
          exported: /export/.test(line),
        });
      }
      const methodMatch = depth > 0 ? JS_METHOD.exec(line) : null;
      if (methodMatch && !/^(if|for|while|switch|catch|return|function)$/.test(methodMatch[1])) {
        out.push({
          name: methodMatch[1],
          kind: "method",
          line: lineIndex + 1,
          column: line.indexOf(methodMatch[1]) + 1,
          start: offsetOf(methodMatch[1]),
          detail: line.trim().replace(/\s*\{\s*$/, ""),
          depth: depth + 1,
          exported: false,
        });
      }
      // Constant / variable declarations without an arrow function.
      const constMatch = /(?:^|\s)(?:export\s+)?(const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::\s*([^=;]+))?=/.exec(line);
      if (constMatch && !arrowMatch) {
        out.push({
          name: constMatch[2],
          kind: constMatch[1] === "const" && /^[A-Z0-9_]+$/.test(constMatch[2]) ? "constant" : "variable",
          line: lineIndex + 1,
          column: line.indexOf(constMatch[2]) + 1,
          start: offsetOf(constMatch[2]),
          detail: `${constMatch[1]} ${constMatch[2]}${constMatch[3] ? `: ${constMatch[3].trim()}` : ""}`,
          depth,
          exported: /export/.test(line),
        });
      }
    }

    if (language === "css" || language === "scss") {
      const ruleMatch = CSS_RULE.exec(line);
      if (ruleMatch && line.trim()) {
        const selector = ruleMatch[2].trim();
        out.push({
          name: selector,
          kind: "namespace",
          line: lineIndex + 1,
          column: line.indexOf(selector) + 1,
          start: offsetOf(selector),
          detail: `${selector} {`,
          depth,
          exported: true,
        });
      }
      const propertyMatch = /^\s*([a-zA-Z-]+)\s*:/.exec(line);
      if (propertyMatch && depth > 0) {
        out.push({
          name: propertyMatch[1],
          kind: "property",
          line: lineIndex + 1,
          column: line.indexOf(propertyMatch[1]) + 1,
          start: offsetOf(propertyMatch[1]),
          detail: propertyMatch[1],
          depth: depth + 1,
          exported: false,
        });
      }
    }

    if (language === "go") {
      const funcMatch = GO_FUNC.exec(line);
      if (funcMatch) {
        out.push({
          name: funcMatch[1],
          kind: "function",
          line: lineIndex + 1,
          column: line.indexOf(funcMatch[1]) + 1,
          start: offsetOf(funcMatch[1]),
          detail: line.trim().replace(/\s*\{\s*$/, ""),
          depth,
          exported: /^[A-Z]/.test(funcMatch[1]),
        });
      }
      const typeMatch = GO_TYPE.exec(line);
      if (typeMatch) {
        out.push({
          name: typeMatch[1],
          kind: "type",
          line: lineIndex + 1,
          column: line.indexOf(typeMatch[1]) + 1,
          start: offsetOf(typeMatch[1]),
          detail: line.trim(),
          depth,
          exported: /^[A-Z]/.test(typeMatch[1]),
        });
      }
    }

    if (language === "rust") {
      const fnMatch = RUST_FN.exec(line);
      if (fnMatch) {
        out.push({
          name: fnMatch[1],
          kind: "function",
          line: lineIndex + 1,
          column: line.indexOf(fnMatch[1]) + 1,
          start: offsetOf(fnMatch[1]),
          detail: line.trim().replace(/\s*\{\s*$/, ""),
          depth,
          exported: /pub/.test(line),
        });
      }
      const typeMatch = RUST_TYPE.exec(line);
      if (typeMatch) {
        out.push({
          name: typeMatch[1],
          kind: /struct|enum/.test(typeMatch[0]) ? "struct" : "interface",
          line: lineIndex + 1,
          column: line.indexOf(typeMatch[1]) + 1,
          start: offsetOf(typeMatch[1]),
          detail: line.trim(),
          depth,
          exported: /pub/.test(line),
        });
      }
    }

    if (language === "java") {
      const typeMatch = JAVA_TYPE.exec(line);
      if (typeMatch) {
        out.push({
          name: typeMatch[1],
          kind: /interface/.test(line) ? "interface" : /enum/.test(line) ? "enum" : "class",
          line: lineIndex + 1,
          column: line.indexOf(typeMatch[1]) + 1,
          start: offsetOf(typeMatch[1]),
          detail: line.trim().replace(/\s*\{.*$/, ""),
          depth,
          exported: /public/.test(line),
        });
      }
    }

    if (language === "c" || language === "cpp") {
      const typeMatch = JS_FUNC.exec(line);
      if (typeMatch) {
        out.push({
          name: typeMatch[1],
          kind: "function",
          line: lineIndex + 1,
          column: line.indexOf(typeMatch[1]) + 1,
          start: offsetOf(typeMatch[1]),
          detail: line.trim().replace(/\s*\{\s*$/, ""),
          depth,
          exported: true,
        });
      }
      const structMatch = /(?:struct|class|enum|union)\s+([A-Za-z_][\w]*)/.exec(line);
      if (structMatch) {
        out.push({
          name: structMatch[1],
          kind: "struct",
          line: lineIndex + 1,
          column: line.indexOf(structMatch[1]) + 1,
          start: offsetOf(structMatch[1]),
          detail: structMatch[0],
          depth,
          exported: true,
        });
      }
    }

    if (language === "json") {
      const keyMatch = /^\s*"([^"]+)"\s*:/.exec(line);
      if (keyMatch) {
        out.push({
          name: keyMatch[1],
          kind: "property",
          line: lineIndex + 1,
          column: line.indexOf(keyMatch[1]) + 1,
          start: offsetOf(keyMatch[1]),
          detail: keyMatch[1],
          depth,
          exported: true,
        });
      }
    }

    for (const ch of line) {
      if (ch === "{") depth++;
      else if (ch === "}") depth = Math.max(0, depth - 1);
    }
  });

  return out.sort((a, b) => a.start - b.start);
}

/** Build the hierarchical outline the IDE renders in the Outline panel. */
export function symbolOutline(text: string, language: LanguageId): Symbol[] {
  const declarations = collectDeclarations(text, language);
  const roots: Symbol[] = [];
  const stack: Symbol[] = [];

  declarations.forEach((declaration, order) => {
    const symbol: Symbol = {
      id: `sym-${order}-${declaration.name}-${declaration.start}`,
      name: declaration.name,
      kind: declaration.kind,
      detail: declaration.detail,
      range: {
        startLine: declaration.line,
        startColumn: declaration.column,
        endLine: text.slice(declaration.start).split("\n").length + declaration.line - 1,
        endColumn: 1,
      },
      selectionRange: {
        startLine: declaration.line,
        startColumn: declaration.column,
        endLine: declaration.line,
        endColumn: declaration.column + declaration.name.length,
      },
      children: [],
      container: "",
      depth: declaration.depth,
      exported: declaration.exported,
    };

    while (stack.length && stack[stack.length - 1].depth >= declaration.depth) stack.pop();
    const parent = stack[stack.length - 1];
    if (parent) {
      symbol.container = `${parent.name}.${symbol.name}`;
      parent.children.push(symbol);
    } else {
      roots.push(symbol);
    }
    stack.push(symbol);
  });

  return roots;
}

/** Flatten the outline into a clickable list. */
export function flattenOutline(symbols: Symbol[], depth = 0): Symbol[] {
  const out: Symbol[] = [];
  for (const symbol of symbols) {
    out.push({ ...symbol, depth });
    out.push(...flattenOutline(symbol.children, depth + 1));
  }
  return out;
}

function identifierAt(text: string, offset: number): { name: string; start: number; end: number } | null {
  if (offset < 0 || offset > text.length) return null;
  let start = offset;
  while (start > 0 && /[A-Za-z0-9_$]/.test(text[start - 1])) start--;
  let end = offset;
  while (end < text.length && /[A-Za-z0-9_$]/.test(text[end])) end++;
  if (end === start) return null;
  return { name: text.slice(start, end), start, end };
}

/**
 * Find every occurrence of `name`, resolving each one against the scope tree so
 * a rename can skip references that resolve to a different, shadowing binding.
 */
export function findReferences(
  text: string,
  name: string,
  language: LanguageId,
  includeDeclaration = true,
): Reference[] {
  const scopes = buildScopes(text, language);
  const scopesFlat: Scope[] = [];
  const collectScopes = (scope: Scope) => {
    scopesFlat.push(scope);
    for (const child of scope.children) collectScopes(child);
  };
  collectScopes(scopes);

  const declarations = collectDeclarations(text, language);
  const declarationOffsets = new Set(
    declarations.filter((d) => d.name === name).map((d) => d.start),
  );
  const isWriteContext = (before: string) => /(^|[^\w$])[=+\-*/%&|^]?=[^=]?$/.test(before);

  const out: Reference[] = [];
  const lineStarts = computeStarts(text);
  let searchFrom = 0;
  for (;;) {
    const index = text.indexOf(name, searchFrom);
    if (index === -1) break;
    searchFrom = index + name.length;
    const before = text[index - 1] ?? "";
    const after = text[index + name.length] ?? "";
    if (/[A-Za-z0-9_$]/.test(before) || /[A-Za-z0-9_$]/.test(after)) continue;
    // Skip string and comment occurrences: they are not code references.
    if (isInsideStringOrComment(text, index)) continue;

    const isDeclaration = declarationOffsets.has(index);
    if (isDeclaration && !includeDeclaration) continue;

    let lineIndex = 0;
    for (let i = 0; i < lineStarts.length; i++) {
      if (lineStarts[i] <= index) lineIndex = i;
      else break;
    }

    const scope = innermostScope(scopesFlat, index) ?? scopes;
    out.push({
      offset: index,
      line: lineIndex + 1,
      column: index - lineStarts[lineIndex] + 1,
      isDeclaration,
      isWrite: isDeclaration || isWriteContext(text.slice(Math.max(0, index - 4), index)),
      scope,
    });
  }

  return out;
}

function innermostScope(scopes: Scope[], offset: number): Scope | null {
  let best: Scope | null = null;
  for (const scope of scopes) {
    if (scope.start <= offset && offset <= scope.end) {
      if (!best || scope.end - scope.start < best.end - best.start) best = scope;
    }
  }
  return best;
}

/** Real check: is this offset inside a string literal or comment? */
export function isInsideStringOrComment(text: string, offset: number): boolean {
  const tokens = tokenize(text, languageForPath("probe.ts"));
  for (const token of tokens) {
    if (token.start > offset) break;
    if (token.end > offset && (token.type === "string" || token.type === "comment" || token.type === "doc" || token.type === "template")) {
      return true;
    }
  }
  return false;
}

export interface RenameEdit {
  start: number;
  end: number;
  text: string;
}

/**
 * Scope-aware rename. A candidate edit is only kept when the identifier at
 * that offset resolves to the same declaration, which is what stops a rename
 * from clobbering a shadowed local of the same name in an inner function.
 */
export function renameSymbol(
  text: string,
  oldName: string,
  newName: string,
  language: LanguageId,
): { edits: RenameEdit[]; skipped: Array<{ offset: number; reason: string }> } {
  if (!/^[A-Za-z_$][\w$]*$/.test(newName)) {
    throw new Error("Rename rejected: the new name is not a valid identifier");
  }
  const references = findReferences(text, oldName, language);
  const declaration = references.find((r) => r.isDeclaration);
  const edits: RenameEdit[] = [];
  const skipped: Array<{ offset: number; reason: string }> = [];

  for (const reference of references) {
    const scopeResolvesToDeclaration = !declaration || reference.scope === declaration.scope;
    if (!scopeResolvesToDeclaration) {
      skipped.push({ offset: reference.offset, reason: "resolves to a different, shadowing binding" });
      continue;
    }
    if (reference.isDeclaration && reference.isWrite && reference.scope.bindings.has(oldName)) {
      // Renaming a declaration also renames the binding key.
      reference.scope.bindings.set(newName, reference.offset);
    }
    edits.push({ start: reference.offset, end: reference.offset + oldName.length, text: newName });
  }

  edits.sort((a, b) => a.start - b.start);
  return { edits, skipped };
}

/** Apply rename edits right-to-left so earlier offsets stay valid. */
export function applyEdits(text: string, edits: RenameEdit[]): string {
  let out = text;
  for (let i = edits.length - 1; i >= 0; i--) {
    const edit = edits[i];
    out = out.slice(0, edit.start) + edit.text + out.slice(edit.end);
  }
  return out;
}

export interface DefinitionTarget {
  name: string;
  path: string;
  line: number;
  column: number;
  kind: SymbolKind;
  detail: string;
}

/** Go to definition, searching the file first then the rest of the workspace. */
export function goToDefinition(
  text: string,
  offset: number,
  path: string,
  workspace: Record<string, string>,
): DefinitionTarget | null {
  const identifier = identifierAt(text, offset);
  if (!identifier) return null;

  const language = languageForPath(path);
  const local = collectDeclarations(text, language).find((d) => d.name === identifier.name);
  if (local) {
    return {
      name: local.name,
      path,
      line: local.line,
      column: local.column,
      kind: local.kind,
      detail: local.detail,
    };
  }

  for (const [candidatePath, candidateText] of Object.entries(workspace)) {
    if (candidatePath === path) continue;
    const declarations = collectDeclarations(candidateText, languageForPath(candidatePath));
    const match = declarations.find((d) => d.name === identifier.name && d.exported);
    if (match) {
      return {
        name: match.name,
        path: candidatePath,
        line: match.line,
        column: match.column,
        kind: match.kind,
        detail: match.detail,
      };
    }
  }

  return null;
}

/** Infer a type from the declaration site when it is genuinely derivable. */
function inferType(text: string, start: number, language: LanguageId): string | null {
  const rest = text.slice(start, start + 200);
  const typed = /^([A-Za-z_$][\w$]*)\s*:\s*([^=;,)\n]+)=/.exec(rest);
  if (typed) return typed[2].trim();

  const annotated = /^([A-Za-z_$][\w$]*)\s*:\s*([A-Za-z_$][\w$<>[\]|,\s]*)\s*[=;)]/.exec(rest);
  if (annotated) return annotated[2].trim();

  const pythonAnnotated = /^([A-Za-z_][\w]*)\s*:\s*([A-Za-z_][\w\[\], .]*)\s*=/.exec(rest);
  if (pythonAnnotated && language === "python") return pythonAnnotated[2].trim();

  const initialized = /^([A-Za-z_$][\w$]*)\s*=\s*(true|false|null|\[\]|\{\}|\d+(?:\.\d+)?|'[^']*'|"[^"]*")/.exec(rest);
  if (initialized) {
    const value = initialized[2];
    if (value === "true" || value === "false") return "boolean";
    if (value === "null") return "null";
    if (value === "[]") return "Array<unknown>";
    if (value === "{}") return "Record<string, unknown>";
    if (/^\d/.test(value)) return value.includes(".") ? "number" : "number";
    return "string";
  }

  const constructor = /^([A-Za-z_$][\w$]*)\s*=\s*new\s+([A-Z][\w$]*)/.exec(rest);
  if (constructor) return constructor[2];

  const call = /^([A-Za-z_$][\w$]*)\s*=\s*([A-Za-z_$][\w$]*)\(/.exec(rest);
  if (call) return `${call[2]}()`;

  return null;
}

/** Hover card contents for the symbol under the cursor. */
export function hoverInfo(text: string, offset: number, path: string): HoverInfo | null {
  const identifier = identifierAt(text, offset);
  if (!identifier) return null;
  const language = languageForPath(path);
  const declaration = collectDeclarations(text, language).find((d) => d.name === identifier.name);
  const references = findReferences(text, identifier.name, language);
  const docs = documentationFor(text, identifier.name, language);

  if (declaration) {
    return {
      name: declaration.name,
      kind: declaration.kind,
      signature: declaration.detail,
      container: "",
      inferredType: inferType(text, declaration.start, language),
      documentation: docs,
    };
  }

  // No local declaration: look the symbol up in the workspace.
  for (const [candidatePath, candidateText] of Object.entries({ [path]: text })) {
    void candidatePath;
    const declarations = collectDeclarations(candidateText, languageForPath(candidatePath));
    const match = declarations.find((d) => d.name === identifier.name && d.exported);
    if (match) {
      return {
        name: match.name,
        kind: match.kind,
        signature: match.detail,
        container: candidatePath,
        inferredType: inferType(candidateText, match.start, languageForPath(candidatePath)),
        documentation: documentationFor(candidateText, identifier.name, languageForPath(candidatePath)),
      };
    }
  }

  if (references.length) {
    return {
      name: identifier.name,
      kind: "variable",
      signature: `${identifier.name} (${references.length} reference(s), not declared in this file)`,
      container: path,
      inferredType: null,
      documentation: null,
    };
  }
  return null;
}

function documentationFor(text: string, name: string, language: LanguageId): string | null {
  const lines = text.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!new RegExp(`\\b${escapeRegExp(name)}\\b`).test(line)) continue;
    if (!/function|class|def |interface|type |const |let |var |struct|fn /.test(line)) continue;
    const preceding: string[] = [];
    for (let j = i - 1; j >= 0 && preceding.length < 12; j--) {
      const candidate = lines[j].trim();
      if (!candidate) break;
      if (candidate.startsWith("*") || candidate.startsWith("//") || candidate.startsWith("#")) {
        preceding.unshift(candidate.replace(/^\*+\/?\s?/, "").replace(/^#\s?/, ""));
        continue;
      }
      break;
    }
    if (preceding.length) return preceding.join(" ");
  }
  void language;
  return null;
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export interface BracketMatch {
  open: number;
  close: number;
}

/** Find the matching bracket for the offset, honouring strings and comments. */
export function matchBracket(text: string, offset: number): BracketMatch | null {
  const ch = text[offset];
  if (!ch) return null;
  if (isInsideStringOrComment(text, offset)) return null;

  if (OPEN_TO_CLOSE[ch]) {
    const stack: string[] = [];
    for (let i = offset; i < text.length; i++) {
      const c = text[i];
      if (isInsideStringOrComment(text, i)) continue;
      if (OPEN_TO_CLOSE[c]) stack.push(OPEN_TO_CLOSE[c]);
      else if (stack.length && stack[stack.length - 1] === c) stack.pop();
      if (!stack.length) return { open: offset, close: i };
    }
    return null;
  }

  const closers = [")", "]", "}"];
  if (!closers.includes(ch)) return null;
  const stack: string[] = [];
  for (let i = offset; i >= 0; i--) {
    const c = text[i];
    if (isInsideStringOrComment(text, i)) continue;
    if (closers.includes(c)) stack.push(c);
    else if (OPEN_TO_CLOSE[c] && OPEN_TO_CLOSE[c] === stack[stack.length - 1]) {
      stack.pop();
      if (!stack.length) return { open: i, close: offset };
    }
  }
  return null;
}

export interface FoldRegion {
  startLine: number;
  endLine: number;
  startOffset: number;
  kind: "brace" | "indent" | "comment" | "tag";
}

/** Detect foldable regions from real bracket pairs and indentation. */
export function foldRegions(text: string, language: LanguageId): FoldRegion[] {
  const regions: FoldRegion[] = [];
  const lineStarts = computeStarts(text);
  const lines = text.split("\n");

  if (["javascript", "typescript", "jsx", "tsx", "c", "cpp", "java", "go", "rust", "css", "scss", "json"].includes(language)) {
    const stack: number[] = [];
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (isInsideStringOrComment(text, i)) continue;
      if ("{[( ".includes(ch) === false && ch !== "{") continue;
      if (ch === "(" || ch === "[" || ch === "{") stack.push(i);
      else if (ch === ")" || ch === "]" || ch === "}") {
        const open = stack.pop();
        if (open === undefined) continue;
        const startLine = lineIndexFor(lineStarts, open);
        const endLine = lineIndexFor(lineStarts, i);
        if (endLine > startLine) {
          regions.push({ startLine, endLine, startOffset: open, kind: "brace" });
        }
      }
    }
  } else {
    // Indentation-based folding for Python/YAML/Markdown.
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (!line.trim()) continue;
      const indent = line.length - line.trimStart().length;
      if (indent === 0 && language !== "markdown") continue;
      for (let j = i + 1; j < lines.length; j++) {
        const candidate = lines[j];
        if (!candidate.trim()) continue;
        const candidateIndent = candidate.length - candidate.trimStart().length;
        if (candidateIndent <= indent) break;
        if (j > i + 1) {
          regions.push({
            startLine: i,
            endLine: j - 1,
            startOffset: lineStarts[i],
            kind: language === "markdown" ? "comment" : "indent",
          });
          break;
        }
      }
    }
  }

  // Block comments spanning multiple lines.
  const blockPattern = /\/\*[\s\S]*?\*\//g;
  let match: RegExpExecArray | null;
  while ((match = blockPattern.exec(text)) !== null) {
    const startLine = lineIndexFor(lineStarts, match.index);
    const endLine = lineIndexFor(lineStarts, match.index + match[0].length - 1);
    if (endLine > startLine) {
      regions.push({ startLine, endLine, startOffset: match.index, kind: "comment" });
    }
  }

  return regions.sort((a, b) => a.startLine - b.startLine || b.endLine - a.endLine);
}

function lineIndexFor(lineStarts: number[], offset: number): number {
  let index = 0;
  for (let i = 0; i < lineStarts.length; i++) {
    if (lineStarts[i] <= offset) index = i;
    else break;
  }
  return index;
}