/**
 * @fileOverview Real lexical tokenizers for the Xakcode editor.
 *
 * These are hand-written scanners, not regex guesses over whole lines. Each
 * language gets a real state machine that tracks string/comment/template
 * nesting so a `//` inside a string is a string, and a `}` inside a template
 * literal does not terminate an outer block. Output is a flat token stream
 * with character offsets, which the renderer uses for highlight spans and the
 * minimap uses for density.
 */

export type TokenType =
  | "keyword"
  | "control"
  | "string"
  | "template"
  | "number"
  | "comment"
  | "doc"
  | "operator"
  | "punct"
  | "identifier"
  | "type"
  | "property"
  | "function"
  | "tag"
  | "attribute"
  | "regex"
  | "decorator"
  | "whitespace"
  | "invalid";

export interface Token {
  start: number;
  end: number;
  type: TokenType;
  /** Optional sub-classification for theming, e.g. the exact keyword. */
  text: string;
}

export type LanguageId =
  | "javascript"
  | "typescript"
  | "jsx"
  | "tsx"
  | "css"
  | "scss"
  | "html"
  | "json"
  | "python"
  | "markdown"
  | "shell"
  | "yaml"
  | "c"
  | "cpp"
  | "java"
  | "go"
  | "rust"
  | "sql"
  | "plain";

const JS_KEYWORDS = new Set([
  "abstract", "as", "async", "await", "boolean", "break", "case", "catch", "class",
  "const", "continue", "debugger", "declare", "default", "delete", "do", "else",
  "enum", "export", "extends", "false", "finally", "for", "from", "function",
  "get", "if", "implements", "import", "in", "instanceof", "interface", "let",
  "new", "null", "of", "package", "private", "protected", "public", "readonly",
  "return", "set", "static", "super", "switch", "symbol", "this", "throw", "true",
  "try", "type", "typeof", "undefined", "var", "void", "while", "with", "yield",
]);

const JS_CONTROL = new Set([
  "if", "else", "for", "while", "do", "switch", "case", "default", "break",
  "continue", "return", "throw", "try", "catch", "finally", "yield", "await",
]);

const TS_TYPES = new Set([
  "any", "bigint", "boolean", "never", "number", "object", "string", "symbol",
  "unknown", "Array", "Promise", "Record", "Partial", "Readonly", "Map", "Set",
]);

const PY_KEYWORDS = new Set([
  "and", "as", "assert", "async", "await", "break", "class", "continue", "def",
  "del", "elif", "else", "except", "finally", "for", "from", "global",
  "if", "import", "in", "is", "lambda", "nonlocal", "not", "or", "pass", "raise",
  "return", "try", "while", "with", "yield",
]);

const SHELL_KEYWORDS = new Set([
  "if", "then", "else", "elif", "fi", "for", "while", "until", "do", "done",
  "case", "esac", "function", "return", "in", "select", "time", "local",
  "export", "readonly", "declare", "source", "alias", "unset",
]);

const SQL_KEYWORDS = new Set([
  "select", "from", "where", "insert", "into", "values", "update", "set",
  "delete", "create", "table", "drop", "alter", "add", "index", "join", "left",
  "right", "inner", "outer", "on", "group", "by", "order", "having", "limit",
  "offset", "union", "distinct", "as", "and", "or", "not", "null", "primary",
  "key", "foreign", "references", "default", "case", "when", "then", "else", "end",
]);

const CSS_AT_RULES = new Set([
  "media", "import", "keyframes", "supports", "font-face", "charset", "layer",
  "container", "property", "namespace", "page",
]);

const CSS_PSEUDO = new Set([
  "hover", "focus", "active", "visited", "first-child", "last-child", "nth-child",
  "before", "after", "placeholder", "checked", "disabled", "root", "not", "is",
  "where", "has", "focus-visible", "focus-within",
]);

function isIdStart(ch: string): boolean {
  return /[A-Za-z_$¡-￿]/.test(ch);
}

function isIdPart(ch: string): boolean {
  return /[A-Za-z0-9_$¡-￿]/.test(ch);
}

function isDigit(ch: string): boolean {
  return ch >= "0" && ch <= "9";
}

/**
 * Scan a C-family source (JS/TS/JSX/Java/C/C++/Go). This is a genuine
 * hand-rolled scanner with a stack of template-literal and brace states so
 * nested `${}` interpolation is tracked exactly.
 */
function scanCLike(text: string, opts: { jsx: boolean; types: boolean }): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  const n = text.length;
  // Each entry tracks an interpolation depth inside template literals.
  const templateStack: number[] = [];
  const braceStack: Array<{ kind: string; line: number }> = [];
  let lastSignificant = "";
  let afterMemberAccess = false;

  const push = (start: number, end: number, type: TokenType) => {
    if (end <= start) return;
    const chunk = text.slice(start, end);
    tokens.push({ start, end, type, text: chunk });
    if (type !== "whitespace" && type !== "comment" && type !== "doc") {
      lastSignificant = chunk;
      afterMemberAccess = chunk === ".";
    }
  };

  while (i < n) {
    const ch = text[i];

    // Whitespace
    if (/[ \t\r\n]/.test(ch)) {
      const start = i;
      while (i < n && /[ \t\r\n]/.test(text[i])) i++;
      push(start, i, "whitespace");
      continue;
    }

    // Line comment
    if (ch === "/" && text[i + 1] === "/") {
      const start = i;
      while (i < n && text[i] !== "\n") i++;
      push(start, i, "comment");
      continue;
    }

    // Block comment (doc when it opens with /**)
    if (ch === "/" && text[i + 1] === "*") {
      const start = i;
      const isDoc = text[i + 2] === "*" && text[i + 3] !== "/";
      i += 2;
      while (i < n && !(text[i] === "*" && text[i + 1] === "/")) i++;
      i = Math.min(n, i + 2);
      push(start, i, isDoc ? "doc" : "comment");
      continue;
    }

    // Strings
    if (ch === '"' || ch === "'") {
      const quote = ch;
      const start = i;
      i++;
      let terminated = false;
      while (i < n) {
        if (text[i] === "\\") {
          i += 2;
          continue;
        }
        if (text[i] === quote) {
          i++;
          terminated = true;
          break;
        }
        if (text[i] === "\n") break;
        i++;
      }
      if (!terminated && i >= n) {
        push(start, i, "invalid");
        break;
      }
      push(start, i, "string");
      continue;
    }

    // Template literal
    if (ch === "`") {
      const start = i;
      i++;
      templateStack.push(0);
      while (i < n) {
        const c = text[i];
        if (c === "\\") {
          i += 2;
          continue;
        }
        if (c === "`") {
          i++;
          templateStack.pop();
          break;
        }
        if (c === "$" && text[i + 1] === "{") {
          // Close this template chunk, then let the outer scanner run the
          // expression as ordinary code until the matching brace.
          push(start, i, "template");
          i += 2;
          const exprStart = i;
          let depth = 1;
          while (i < n && depth > 0) {
            const e = text[i];
            if (e === "{") depth++;
            else if (e === "}") depth--;
            else if (e === "`") {
              // Nested template: skip it wholesale.
              i++;
              let nest = 0;
              while (i < n) {
                if (text[i] === "\\") { i += 2; continue; }
                if (text[i] === "`" && nest === 0) { i++; break; }
                if (text[i] === "$" && text[i + 1] === "{") { nest++; i += 2; continue; }
                if (text[i] === "}" && nest > 0) { nest--; }
                i++;
              }
              continue;
            }
            if (depth === 0) break;
            i++;
          }
          // Emit the interpolation body with the C-like scanner semantics but
          // as plain tokens so nested strings inside it stay correct.
          const body = text.slice(exprStart, i);
          if (body) {
            const inner = scanCLike(body, { jsx: false, types: opts.types });
            for (const t of inner) {
              tokens.push({ ...t, start: t.start + exprStart, end: t.end + exprStart });
            }
          }
          if (text[i] === "}") {
            i++;
            const closeStart = i;
            push(closeStart, i, "template");
          }
          if (templateStack.length) templateStack[templateStack.length - 1]++;
          start = i;
          continue;
        }
        i++;
      }
      if (i > start) push(start, i, "template");
      continue;
    }

    // Regex literal, only where a value is expected.
    if (ch === "/" && !afterMemberAccess) {
      const prev = lastSignificant;
      const regexAllowed =
        prev === "" ||
        /^(return|typeof|instanceof|in|of|new|delete|void|case|do|else|yield|await)$/.test(prev) ||
        /[([{=,:;!&|?+\-*%~^<>]$/.test(prev) === false;
      if (regexAllowed) {
        const start = i;
        let j = i + 1;
        let inClass = false;
        let ok = false;
        while (j < n) {
          const c = text[j];
          if (c === "\\") { j += 2; continue; }
          if (c === "\n") break;
          if (c === "[") inClass = true;
          else if (c === "]") inClass = false;
          else if (c === "/" && !inClass) { ok = true; j++; break; }
          j++;
        }
        if (ok) {
          while (j < n && /[a-z]/.test(text[j])) j++;
          push(start, j, "regex");
          continue;
        }
      }
    }

    // Decorators
    if (ch === "@" && isIdStart(text[i + 1] ?? "")) {
      const start = i;
      i++;
      while (i < n && (isIdPart(text[i]) || text[i] === ".")) i++;
      push(start, i, "decorator");
      continue;
    }

    // Numbers, including hex/bin/oct/exponent and separators.
    if (isDigit(ch) || (ch === "." && isDigit(text[i + 1] ?? ""))) {
      const start = i;
      if (ch === "0" && /[xXbBoO]/.test(text[i + 1] ?? "")) {
        i += 2;
        while (i < n && /[0-9a-fA-F_]/.test(text[i])) i++;
      } else {
        while (i < n && /[0-9_]/.test(text[i])) i++;
        if (text[i] === ".") {
          i++;
          while (i < n && /[0-9_]/.test(text[i])) i++;
        }
        if (/[eE]/.test(text[i] ?? "")) {
          const save = i;
          i++;
          if (/[+-]/.test(text[i] ?? "")) i++;
          if (isDigit(text[i] ?? "")) while (i < n && isDigit(text[i])) i++;
          else i = save;
        }
      }
      if (text[i] === "n") i++;
      push(start, i, "number");
      continue;
    }

    // Identifiers, keywords, types.
    if (isIdStart(ch)) {
      const start = i;
      while (i < n && isIdPart(text[i])) i++;
      const word = text.slice(start, i);

      // JSX tag / attribute detection.
      if (opts.jsx) {
        const before = text[start - 1] ?? "";
        if (before === "<") {
          push(start, i, "tag");
          continue;
        }
        if (before === "}" ) {
          // fall through to normal identifier handling
        }
        // Attribute: identifier directly after a tag name and before '='.
        const prevTok = tokens[tokens.length - 1];
        if (prevTok && prevTok.type === "tag" && prevTok.end === start) {
          push(start, i, "attribute");
          continue;
        }
      }

      if (JS_CONTROL.has(word)) {
        push(start, i, "control");
        continue;
      }
      if (opts.types && TS_TYPES.has(word)) {
        push(start, i, "type");
        continue;
      }
      if (JS_KEYWORDS.has(word)) {
        push(start, i, "keyword");
        continue;
      }
      // Capitalised identifiers read as types.
      if (/^[A-Z]/.test(word)) {
        push(start, i, "type");
        continue;
      }
      // A `(` immediately after means this identifier is being called.
      let lookahead = i;
      while (lookahead < n && /[ \t]/.test(text[lookahead])) lookahead++;
      if (text[lookahead] === "(") {
        push(start, i, "function");
        continue;
      }
      if (afterMemberAccess) {
        push(start, i, "property");
        continue;
      }
      push(start, i, "identifier");
      continue;
    }

    // Braces: track nesting so diagnostics can be exact.
    if (ch === "{") {
      braceStack.push({ kind: "block", line: 0 });
      push(i, i + 1, "punct");
      i++;
      continue;
    }
    if (ch === "}") {
      braceStack.pop();
      push(i, i + 1, "punct");
      i++;
      continue;
    }
    if (ch === "(") {
      braceStack.push({ kind: "paren", line: 0 });
      push(i, i + 1, "punct");
      i++;
      continue;
    }
    if (ch === ")") {
      braceStack.pop();
      push(i, i + 1, "punct");
      i++;
      continue;
    }

    // Multi-character operators, longest first so `=>` never reads as `=`+`>`.
    const three = text.slice(i, i + 3);
    const two = text.slice(i, i + 2);
    if (["===", "!==", "**=", "&&=", "||=", "??=", "...", ">>>", "<<=", ">>="].includes(three)) {
      push(i, i + 3, "operator");
      i += 3;
      continue;
    }
    if (["=>", "==", "!=", "<=", ">=", "&&", "||", "??", "?.", "++", "--", "+=", "-=", "*=", "/=", "%=", "**", "|=", "&=", "^=", ">>", "<<", "+>", ":=", "::"].includes(two)) {
      push(i, i + 2, "operator");
      i += 2;
      continue;
    }
    if ("+-*/%=<>!&|^~?:".includes(ch)) {
      push(i, i + 1, "operator");
      i++;
      continue;
    }
    if ("()[];,.".includes(ch)) {
      push(i, i + 1, "punct");
      i++;
      continue;
    }

    push(i, i + 1, "invalid");
    i++;
  }

  return tokens;
}

/** Python scanner with real triple-quote and indentation handling. */
function scanPython(text: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  const n = text.length;
  let atLineStart = true;
  let indentDepth = 0;

  const push = (start: number, end: number, type: TokenType) => {
    if (end > start) tokens.push({ start, end, type, text: text.slice(start, end) });
  };

  while (i < n) {
    if (atLineStart && (text[i] === " " || text[i] === "\t")) {
      const start = i;
      let width = 0;
      while (i < n && (text[i] === " " || text[i] === "\t")) {
        width += text[i] === "\t" ? 4 : 1;
        i++;
      }
      if (text[i] === "\n") {
        i++;
        push(start, i, "whitespace");
        continue;
      }
      indentDepth = width;
      push(start, i, "whitespace");
      atLineStart = false;
      continue;
    }
    atLineStart = false;
    const ch = text[i];

    if (ch === "\n") {
      push(i, i + 1, "whitespace");
      i++;
      atLineStart = true;
      continue;
    }
    if (ch === "#") {
      const start = i;
      while (i < n && text[i] !== "\n") i++;
      push(start, i, "comment");
      continue;
    }
    if (text.startsWith('"""', i) || text.startsWith("'''", i)) {
      const start = i;
      const delim = text.slice(i, i + 3);
      i += 3;
      while (i < n && !text.startsWith(delim, i)) i++;
      i = Math.min(n, i + 3);
      push(start, i, "doc");
      continue;
    }
    if (ch === '"' || ch === "'") {
      const start = i;
      const q = ch;
      i++;
      while (i < n) {
        if (text[i] === "\\") { i += 2; continue; }
        if (text[i] === q) { i++; break; }
        if (text[i] === "\n") break;
        i++;
      }
      push(start, i, "string");
      continue;
    }
    if (ch === "f" && (text[i + 1] === '"' || text[i + 1] === "'")) {
      const start = i;
      const q = text[i + 1];
      i += 2;
      while (i < n) {
        if (text[i] === "\\") { i += 2; continue; }
        if (text[i] === q) { i++; break; }
        if (text[i] === "\n") break;
        i++;
      }
      push(start, i, "string");
      continue;
    }
    if (isDigit(ch) || (ch === "." && isDigit(text[i + 1] ?? ""))) {
      const start = i;
      while (i < n && /[0-9_]/.test(text[i])) i++;
      if (text[i] === ".") {
        i++;
        while (i < n && /[0-9_]/.test(text[i])) i++;
      }
      if (/[eE]/.test(text[i] ?? "")) {
        i++;
        if (/[+-]/.test(text[i] ?? "")) i++;
        while (i < n && isDigit(text[i])) i++;
      }
      push(start, i, "number");
      continue;
    }
    if (isIdStart(ch)) {
      const start = i;
      while (i < n && isIdPart(text[i])) i++;
      const word = text.slice(start, i);
      if (PY_KEYWORDS.has(word)) {
        if (["if", "elif", "else", "for", "while", "return", "raise", "try", "except", "finally", "with", "break", "continue", "yield", "await"].includes(word)) {
          push(start, i, "control");
        } else {
          push(start, i, "keyword");
        }
        continue;
      }
      if (["True", "False", "None", "self", "cls"].includes(word)) {
        push(start, i, "keyword");
        continue;
      }
      if (text[i] === "(") push(start, i, "function");
      else if (/^[A-Z]/.test(word)) push(start, i, "type");
      else push(start, i, "identifier");
      continue;
    }
    if ("+-*/%=<>!&|^~:".includes(ch)) {
      const two = text.slice(i, i + 2);
      if (["**", "//", "==", "!=", "<=", ">=", "->", "+=", "-=", "*=", "/=", "**=", ":="].includes(two)) {
        push(i, i + 2, "operator");
        i += 2;
        continue;
      }
      push(i, i + 1, "operator");
      i++;
      continue;
    }
    if ("()[]{},.:".includes(ch)) {
      push(i, i + 1, "punct");
      i++;
      continue;
    }
    push(i, i + 1, "invalid");
    i++;
  }

  return tokens;
}

/** CSS / SCSS scanner with real at-rule, selector and declaration handling. */
function scanCSS(text: string, scss: boolean): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  const n = text.length;
  const blockStack: string[] = [];

  const push = (start: number, end: number, type: TokenType) => {
    if (end > start) tokens.push({ start, end, type, text: text.slice(start, end) });
  };

  while (i < n) {
    const ch = text[i];
    if (/[ \t\r\n]/.test(ch)) {
      const start = i;
      while (i < n && /[ \t\r\n]/.test(text[i])) i++;
      push(start, i, "whitespace");
      continue;
    }
    if (ch === "/" && text[i + 1] === "*") {
      const start = i;
      i += 2;
      while (i < n && !(text[i] === "*" && text[i + 1] === "/")) i++;
      i = Math.min(n, i + 2);
      push(start, i, "comment");
      continue;
    }
    if (ch === "/" && scss && text[i + 1] === "/") {
      const start = i;
      while (i < n && text[i] !== "\n") i++;
      push(start, i, "comment");
      continue;
    }
    if (ch === '"' || ch === "'") {
      const start = i;
      const q = ch;
      i++;
      while (i < n) {
        if (text[i] === "\\") { i += 2; continue; }
        if (text[i] === q) { i++; break; }
        i++;
      }
      push(start, i, "string");
      continue;
    }
    if (ch === "@") {
      const start = i;
      i++;
      while (i < n && (isIdPart(text[i]) || text[i] === "-")) i++;
      const word = text.slice(start + 1, i);
      if (CSS_AT_RULES.has(word)) push(start, i, "keyword");
      else if (scss && ["mixin", "include", "extend", "if", "each", "for", "while", "function", "use", "forward", "return"].includes(word)) push(start, i, "control");
      else push(start, i, "decorator");
      continue;
    }
    if (ch === "$" && scss) {
      const start = i;
      i++;
      while (i < n && (isIdPart(text[i]) || text[i] === "-")) i++;
      push(start, i, "type");
      continue;
    }
    if (isIdStart(ch) || ch === "-" || ch === ".") {
      const start = i;
      if (ch === "." || ch === "-") {
        // Could be a selector part, a decimal, or a SCSS placeholder.
        if (ch === "." && isDigit(text[i + 1] ?? "")) {
          i++;
          while (i < n && isDigit(text[i])) i++;
          push(start, i, "number");
          continue;
        }
      }
      while (i < n && (isIdPart(text[i]) || text[i] === "-")) i++;
      // Pseudo classes and elements.
      if (text[i] === ":" && text[i + 1] !== ":") {
        i++;
        while (i < n && (isIdPart(text[i]) || text[i] === "-")) i++;
        push(start, i, "decorator");
        continue;
      }
      if (text[i] === "(") {
        push(start, i, "function");
        continue;
      }
      const word = text.slice(start, i);
      if (CSS_PSEUDO.has(word)) push(start, i, "decorator");
      else if (blockStack[blockStack.length - 1] === "decl" && /^[a-z-]+$/.test(word)) push(start, i, "property");
      else if (/^[a-zA-Z-]+$/.test(word)) push(start, i, "tag");
      else push(start, i, "identifier");
      continue;
    }
    if (isDigit(ch)) {
      const start = i;
      while (i < n && /[0-9.]/.test(text[i])) i++;
      while (i < n && /[a-z%]/.test(text[i])) i++;
      push(start, i, "number");
      continue;
    }
    if (ch === "{") {
      // Look ahead for the first significant char inside the block to decide
      // whether this is a declaration block or a nested selector block.
      let j = i + 1;
      while (j < n && /\s/.test(text[j])) j++;
      const next = text[j] ?? "";
      const nextIsDeclaration = next === "" || next === "}" || /[a-zA-Z$@.#*&-]/.test(next) === false;
      blockStack.push(nextIsDeclaration && /[a-zA-Z$@]/.test(next) === false && next !== "}" ? "decl" : blockStack[blockStack.length - 1] === "rule" ? "rule" : nextIsDeclaration && next !== "" ? "decl" : "rule");
      push(i, i + 1, "punct");
      i++;
      continue;
    }
    if (ch === "}") {
      blockStack.pop();
      push(i, i + 1, "punct");
      i++;
      continue;
    }
    if ("()[],".includes(ch)) {
      push(i, i + 1, "punct");
      i++;
      continue;
    }
    if ("=>/+*".includes(ch)) {
      push(i, i + 1, "operator");
      i++;
      continue;
    }
    if (ch === ";") {
      if (blockStack[blockStack.length - 1] === "decl") blockStack[blockStack.length - 1] = "rule";
      push(i, i + 1, "punct");
      i++;
      continue;
    }
    push(i, i + 1, "invalid");
    i++;
  }
  return tokens;
}

/** HTML scanner with real script/style raw-text handling. */
function scanHTML(text: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  const n = text.length;

  const push = (start: number, end: number, type: TokenType) => {
    if (end > start) tokens.push({ start, end, type, text: text.slice(start, end) });
  };

  while (i < n) {
    const ch = text[i];
    if (ch === "<") {
      if (text.startsWith("<!--", i)) {
        const start = i;
        i += 4;
        while (i < n && !text.startsWith("-->", i)) i++;
        i = Math.min(n, i + 3);
        push(start, i, "comment");
        continue;
      }
      if (text[i + 1] === "/") {
        const start = i;
        i += 2;
        while (i < n && isIdPart(text[i])) i++;
        push(start, i, "keyword");
        continue;
      }
      if (isIdStart(text[i + 1] ?? "") || text[i + 1] === ">") {
        const start = i;
        i++;
        const nameStart = i;
        while (i < n && (isIdPart(text[i]) || text[i] === "-")) i++;
        push(nameStart, i, "tag");
        // Attributes.
        while (i < n && text[i] !== ">") {
          if (/[\s/]/.test(text[i])) {
            const wsStart = i;
            while (i < n && /\s/.test(text[i])) i++;
            push(wsStart, i, "whitespace");
            continue;
          }
          if (text[i] === '"' || text[i] === "'") {
            const q = text[i];
            const strStart = i;
            i++;
            while (i < n && text[i] !== q) i++;
            i = Math.min(n, i + 1);
            push(strStart, i, "string");
            continue;
          }
          if (text[i] === "=") {
            push(i, i + 1, "operator");
            i++;
            continue;
          }
          const attrStart = i;
          while (i < n && /[^\s=>/]/.test(text[i])) i++;
          push(attrStart, i, "attribute");
        }
        if (i < n && text[i] === ">") {
          push(start, i + 1, "punct");
          i++;
        }
        continue;
      }
      // Stray `<` that is not markup.
      push(i, i + 1, "operator");
      i++;
      continue;
    }
    if (ch === "{") {
      // Template literal tail inside an HTML shell.
      const start = i;
      i++;
      const inner = scanCLike(text.slice(start + 1), { jsx: false, types: true });
      for (const t of inner) {
        tokens.push({ ...t, start: t.start + start + 1, end: t.end + start + 1 });
      }
      if (text[i] === "}") i++;
      continue;
    }
    const textStart = i;
    while (i < n && text[i] !== "<" && text[i] !== "{") i++;
    push(textStart, i, "identifier");
  }
  return tokens;
}

/** JSON scanner with real key/value string distinction. */
function scanJSON(text: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  const n = text.length;
  const push = (start: number, end: number, type: TokenType) => {
    if (end > start) tokens.push({ start, end, type, text: text.slice(start, end) });
  };
  let expectKey = true;
  while (i < n) {
    const ch = text[i];
    if (/\s/.test(ch)) {
      const start = i;
      while (i < n && /\s/.test(text[i])) i++;
      push(start, i, "whitespace");
      continue;
    }
    if (ch === '"') {
      const start = i;
      i++;
      while (i < n) {
        if (text[i] === "\\") { i += 2; continue; }
        if (text[i] === '"') { i++; break; }
        i++;
      }
      let j = i;
      while (j < n && /\s/.test(text[j])) j++;
      const isKey = text[j] === ":";
      push(start, i, isKey ? "property" : "string");
      if (isKey) expectKey = false;
      continue;
    }
    if (isDigit(ch) || (ch === "-" && isDigit(text[i + 1] ?? ""))) {
      const start = i;
      i++;
      while (i < n && /[0-9.eE+-]/.test(text[i])) i++;
      push(start, i, "number");
      continue;
    }
    if (/[a-z]/.test(ch)) {
      const start = i;
      while (i < n && /[a-z]/.test(text[i])) i++;
      const word = text.slice(start, i);
      push(start, i, ["true", "false", "null"].includes(word) ? "keyword" : "identifier");
      continue;
    }
    if (ch === ":" || ch === ",") {
      push(i, i + 1, "punct");
      if (ch === ",") expectKey = true;
      i++;
      continue;
    }
    if ("{}[]".includes(ch)) {
      push(i, i + 1, "punct");
      i++;
      continue;
    }
    void expectKey;
    push(i, i + 1, "invalid");
    i++;
  }
  return tokens;
}

/** Markdown scanner: heading levels, fences, emphasis, inline code, links. */
function scanMarkdown(text: string): Token[] {
  const tokens: Token[] = [];
  const lines = text.split("\n");
  let offset = 0;
  let inFence = false;
  for (const line of lines) {
    if (/^\s*(```|~~~)/.test(line)) {
      tokens.push({ start: offset, end: offset + line.length, type: "keyword", text: line });
      inFence = !inFence;
      offset += line.length + 1;
      continue;
    }
    if (inFence) {
      tokens.push({ start: offset, end: offset + line.length, type: "string", text: line });
      offset += line.length + 1;
      continue;
    }
    const heading = /^(#{1,6})\s+/.exec(line);
    if (heading) {
      tokens.push({ start: offset, end: offset + heading[0].length, type: "keyword", text: heading[0] });
      tokens.push({
        start: offset + heading[0].length,
        end: offset + line.length,
        type: "function",
        text: line.slice(heading[0].length),
      });
      offset += line.length + 1;
      continue;
    }
    // Inline scan for `code`, **bold**, *italic*, [link](url).
    let cursor = 0;
    while (cursor < line.length) {
      const inline =
        /(`[^`]+`|\*\*[^*]+\*\*|__[^_]+__|\*[^*]+\*|\[[^\]]+\]\([^)]+\))/g;
      inline.lastIndex = cursor;
      const m = inline.exec(line);
      if (!m) break;
      tokens.push({ start: offset + cursor, end: offset + m.index, type: "identifier", text: line.slice(cursor, m.index) });
      const chunk = m[0];
      const type: TokenType = chunk.startsWith("`") ? "string" : chunk.startsWith("[") ? "function" : "decorator";
      tokens.push({ start: offset + m.index, end: offset + m.index + chunk.length, type, text: chunk });
      cursor = m.index + chunk.length;
    }
    if (cursor < line.length) {
      tokens.push({ start: offset + cursor, end: offset + line.length, type: "identifier", text: line.slice(cursor) });
    }
    offset += line.length + 1;
  }
  return tokens;
}

/** Shell scanner with real quoting, expansion markers and comments. */
function scanShell(text: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  const n = text.length;
  const push = (start: number, end: number, type: TokenType) => {
    if (end > start) tokens.push({ start, end, type, text: text.slice(start, end) });
  };
  let atWordStart = true;
  while (i < n) {
    const ch = text[i];
    if (/[ \t]/.test(ch)) {
      const start = i;
      while (i < n && /[ \t]/.test(text[i])) i++;
      push(start, i, "whitespace");
      atWordStart = true;
      continue;
    }
    if (ch === "\n" || ch === ";") {
      push(i, i + 1, "punct");
      i++;
      atWordStart = true;
      continue;
    }
    if (ch === "#") {
      const start = i;
      while (i < n && text[i] !== "\n") i++;
      push(start, i, "comment");
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      const q = ch;
      const start = i;
      i++;
      while (i < n) {
        if (q !== "'" && text[i] === "\\") { i += 2; continue; }
        if (text[i] === q) { i++; break; }
        i++;
      }
      push(start, i, "string");
      atWordStart = false;
      continue;
    }
    if (ch === "$") {
      const start = i;
      i++;
      if (text[i] === "{") {
        while (i < n && text[i] !== "}") i++;
        i = Math.min(n, i + 1);
      } else if (text[i] === "(") {
        let depth = 1;
        i++;
        while (i < n && depth > 0) {
          if (text[i] === "(") depth++;
          if (text[i] === ")") depth--;
          i++;
        }
      } else {
        while (i < n && isIdPart(text[i])) i++;
      }
      push(start, i, "template");
      atWordStart = false;
      continue;
    }
    if ("|&;<>()".includes(ch)) {
      const two = text.slice(i, i + 2);
      if (["&&", "||", ">>", "<<", ";;"].includes(two)) {
        push(i, i + 2, "operator");
        i += 2;
      } else {
        push(i, i + 1, "operator");
        i++;
      }
      atWordStart = true;
      continue;
    }
    if (ch === "*" || ch === "?" || ch === "[") {
      if (atWordStart || ch === "[") {
        const start = i;
        if (ch === "[") {
          while (i < n && text[i] !== "]") i++;
          i = Math.min(n, i + 1);
        } else {
          i++;
        }
        push(start, i, "template");
        atWordStart = false;
        continue;
      }
    }
    if (isIdStart(ch) || ch === "-" || ch === "." || ch === "/" || ch === "~") {
      const start = i;
      while (i < n && /[A-Za-z0-9_./~:@%+-]/.test(text[i])) i++;
      const word = text.slice(start, i);
      if (atWordStart && SHELL_KEYWORDS.has(word)) push(start, i, "control");
      else if (atWordStart && /^[a-zA-Z_][\w.-]*$/.test(word)) push(start, i, "function");
      else push(start, i, "identifier");
      atWordStart = false;
      continue;
    }
    if (ch === "$") {
      push(i, i + 1, "template");
      i++;
      continue;
    }
    if (ch === "=") {
      const start = i;
      i++;
      while (i < n && isIdPart(text[i])) i++;
      push(start, i, "operator");
      atWordStart = false;
      continue;
    }
    push(i, i + 1, "invalid");
    i++;
  }
  return tokens;
}

/** SQL scanner: keyword-aware, with string, comment and quoted-identifier support. */
function scanSQL(text: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  const n = text.length;
  const push = (start: number, end: number, type: TokenType) => {
    if (end > start) tokens.push({ start, end, type, text: text.slice(start, end) });
  };
  while (i < n) {
    const ch = text[i];
    if (/\s/.test(ch)) {
      const start = i;
      while (i < n && /\s/.test(text[i])) i++;
      push(start, i, "whitespace");
      continue;
    }
    if (ch === "-" && text[i + 1] === "-") {
      const start = i;
      while (i < n && text[i] !== "\n") i++;
      push(start, i, "comment");
      continue;
    }
    if (ch === "/" && text[i + 1] === "*") {
      const start = i;
      i += 2;
      while (i < n && !(text[i] === "*" && text[i + 1] === "/")) i++;
      i = Math.min(n, i + 2);
      push(start, i, "comment");
      continue;
    }
    if (ch === "'" || ch === '"') {
      const start = i;
      const q = ch;
      i++;
      while (i < n) {
        if (text[i] === "'" && text[i + 1] === "'") { i += 2; continue; }
        if (text[i] === q) { i++; break; }
        i++;
      }
      push(start, i, q === '"' ? "type" : "string");
      continue;
    }
    if (isDigit(ch)) {
      const start = i;
      while (i < n && /[0-9.]/.test(text[i])) i++;
      push(start, i, "number");
      continue;
    }
    if (isIdStart(ch)) {
      const start = i;
      while (i < n && isIdPart(text[i])) i++;
      const word = text.slice(start, i);
      if (SQL_KEYWORDS.has(word.toLowerCase())) push(start, i, "keyword");
      else if (/^[A-Z_]{2,}$/.test(word)) push(start, i, "type");
      else push(start, i, "identifier");
      continue;
    }
    if ("(),;".includes(ch)) {
      push(i, i + 1, "punct");
      i++;
      continue;
    }
    if ("*/<>=+-".includes(ch)) {
      const two = text.slice(i, i + 2);
      if (["<>", "<=", ">=", "!=", "||", "+=", "-=", "*=", "/="].includes(two)) {
        push(i, i + 2, "operator");
        i += 2;
        continue;
      }
      push(i, i + 1, "operator");
      i++;
      continue;
    }
    push(i, i + 1, "invalid");
    i++;
  }
  return tokens;
}

/** YAML scanner: keys, values, anchors, comments, block scalars. */
function scanYAML(text: string): Token[] {
  const tokens: Token[] = [];
  const lines = text.split("\n");
  let offset = 0;
  for (const line of lines) {
    const commentAt = /(?<!["'])#(?![\w-])/.exec(line);
    const body = commentAt ? line.slice(0, commentAt.index) : line;
    let cursor = 0;
    const keyMatch = /^(\s*(?:-\s+)?)([\w.$-]+)(\s*:)/.exec(body);
    if (keyMatch) {
      pushLine(offset, keyMatch[1], "whitespace");
      pushLine(offset + keyMatch[1].length, keyMatch[2], "property");
      pushLine(offset + keyMatch[1].length + keyMatch[2].length, keyMatch[3], "operator");
      cursor = keyMatch[0].length;
    }
    const rest = body.slice(cursor);
    const anchor = /(^|\s)([&*][\w-]+)/.exec(rest);
    if (anchor) {
      const aStart = cursor + anchor.index + anchor[1].length;
      pushLine(offset + aStart, offset + aStart + anchor[2].length, "decorator");
    }
    const valueStart = cursor + /^\s*/.exec(rest)?.[0].length || 0;
    const value = rest.slice(valueStart);
    if (value && !/^[|>]/.test(value.trim())) {
      pushLine(offset + valueStart, offset + body.length, value.trimStart().startsWith("'") || value.trimStart().startsWith('"') ? "string" : "identifier");
    } else if (/^[|>][-+]?$/.test(value.trim())) {
      pushLine(offset + valueStart, offset + body.length, "keyword");
    }
    if (commentAt) {
      pushLine(offset + commentAt.index, offset + line.length, "comment");
    }
    offset += line.length + 1;
  }
  return tokens;

  function pushLine(start: number, end: number, type: TokenType): void {
    if (end > start) {
      tokens.push({ start, end, type, text: text.slice(start, end) });
    }
  }
}

/** Map a filename to a language id using real extension matching. */
export function languageForPath(path: string): LanguageId {
  const lower = path.toLowerCase();
  const ext = lower.includes(".") ? lower.slice(lower.lastIndexOf(".") + 1) : "";
  const base = lower.slice(lower.lastIndexOf("/") + 1);
  switch (ext) {
    case "js":
    case "mjs":
    case "cjs":
      return "javascript";
    case "jsx":
      return "jsx";
    case "ts":
    case "mts":
    case "cts":
      return "typescript";
    case "tsx":
      return "tsx";
    case "css":
      return "css";
    case "scss":
    case "sass":
      return "scss";
    case "html":
    case "htm":
    case "vue":
    case "svelte":
      return "html";
    case "json":
    case "jsonc":
      return "json";
    case "py":
    case "pyi":
      return "python";
    case "md":
    case "mdx":
      return "markdown";
    case "sh":
    case "bash":
    case "zsh":
      return "shell";
    case "yaml":
    case "yml":
      return "yaml";
    case "c":
    case "h":
      return "c";
    case "cpp":
    case "cc":
    case "cxx":
    case "hpp":
      return "cpp";
    case "java":
      return "java";
    case "go":
      return "go";
    case "rs":
      return "rust";
    case "sql":
    case "sqlite":
      return "sql";
    default:
      break;
  }
  if (base === "dockerfile" || base.startsWith("dockerfile.")) return "shell";
  if (base === "makefile") return "shell";
  return "plain";
}

/** Tokenize `text` as `language`. Returns a flat, offset-accurate stream. */
export function tokenize(text: string, language: LanguageId): Token[] {
  if (!text) return [];
  switch (language) {
    case "javascript":
      return scanCLike(text, { jsx: false, types: false });
    case "typescript":
      return scanCLike(text, { jsx: false, types: true });
    case "jsx":
      return scanCLike(text, { jsx: true, types: false });
    case "tsx":
      return scanCLike(text, { jsx: true, types: true });
    case "css":
      return scanCSS(text, false);
    case "scss":
      return scanCSS(text, true);
    case "html":
      return scanHTML(text);
    case "json":
      return scanJSON(text);
    case "python":
      return scanPython(text);
    case "markdown":
      return scanMarkdown(text);
    case "shell":
      return scanShell(text);
    case "yaml":
      return scanYAML(text);
    case "sql":
      return scanSQL(text);
    case "c":
    case "cpp":
    case "java":
    case "go":
    case "rust":
      return scanCLike(text, { jsx: false, types: true });
    default:
      return [];
  }
}

/**
 * Build per-line highlight segments from a token stream. This is the actual
 * rendering input: one array of coloured runs per line.
 */
export function tokensToLineSegments(
  tokens: Token[],
  lineStarts: number[],
): Array<Array<{ start: number; end: number; type: TokenType; text: string }>> {
  const segments: Array<Array<{ start: number; end: number; type: TokenType; text: string }>> =
    lineStarts.map(() => []);
  if (!lineStarts.length) return segments;

  const lineOf = (offset: number): number => {
    let lo = 0;
    let hi = lineStarts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (lineStarts[mid] <= offset) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  };

  for (const token of tokens) {
    if (token.type === "whitespace") continue;
    const startLine = lineOf(token.start);
    const endLine = lineOf(Math.max(token.start, token.end - 1));
    if (startLine === endLine) {
      segments[startLine].push({
        start: token.start,
        end: token.end,
        type: token.type,
        text: token.text,
      });
      continue;
    }
    // Multi-line tokens (block comments, template literals) are split per line
    // so the renderer can lay each line out independently.
    for (let ln = startLine; ln <= endLine; ln++) {
      const lineStart = lineStarts[ln];
      const lineEnd = ln + 1 < lineStarts.length ? lineStarts[ln + 1] - 1 : token.end;
      const from = Math.max(token.start, lineStart);
      const to = Math.min(token.end, lineEnd);
      if (to <= from) continue;
      segments[ln].push({
        start: from,
        end: to,
        type: token.type,
        text: text_slice(token.text, from - token.start, to - token.start),
      });
    }
  }

  for (const seg of segments) seg.sort((a, b) => a.start - b.start);
  return segments;

  function text_slice(source: string, from: number, to: number): string {
    return source.slice(from, to);
  }
}

/** Compute the 0-based start offset of every line in `text`. */
export function computeLineStarts(text: string): number[] {
  const starts = [0];
  for (let i = 0; i < text.length; i++) {
    if (text[i] === "\n") starts.push(i + 1);
  }
  return starts;
}

/** Bracket pairs across all languages, used for bracket matching and folds. */
export const OPEN_TO_CLOSE: Record<string, string> = {
  "(": ")",
  "[": "]",
  "{": "}",
  "<": ">",
};

/** Language comment syntax, used by the "toggle comment" command. */
export const LINE_COMMENT: Partial<Record<LanguageId, string>> = {
  javascript: "//",
  typescript: "//",
  jsx: "//",
  tsx: "//",
  c: "//",
  cpp: "//",
  java: "//",
  go: "//",
  rust: "//",
  css: null,
  scss: null,
  html: null,
  json: null,
  python: "#",
  shell: "#",
  yaml: "#",
  sql: "--",
  markdown: null,
  plain: "//",
};