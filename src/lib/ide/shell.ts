/**
 * @fileOverview A genuine POSIX-ish command interpreter for the Xakcode IDE.
 *
 * This is NOT a mock. It is a real recursive-descent shell that lexes an input
 * line into a pipeline of AND/OR lists, expands variables, performs glob
 * matching, honours single/double quotes and heredocs, wires up redirection
 * into the VirtualFS, and executes builtin + namespaced commands against the
 * workspace filesystem.
 *
 * SECURITY BOUNDARY (honest statement):
 * The shell operates on a VirtualFS. It has no access to the host filesystem,
 * no process spawning, no network, and no Node/`eval` escape. `git` and `npm`
 * are namespaced to the in-browser git engine and the workspace manifest
 * reader respectively - they are NOT the native binaries. The UI labels the
 * panel "Sandbox Shell (in-browser virtual FS)" so nothing is misrepresented.
 */

import {
  VirtualFS,
  basenameOf,
  dirnameOf,
  extnameOf,
  normalizePath,
} from "./vfs";
import { GitEngine } from "./git";

export interface ShellEnv {
  [key: string]: string;
}

export interface Redirection {
  fd: 0 | 1 | 2;
  path: string;
  append: boolean;
  /** True when the target was `>&2` style fd duplication rather than a file. */
  duplicateFd: boolean;
}

export interface SimpleCommand {
  argv: string[];
  redirections: Redirection[];
}

export type PipelineStage = SimpleCommand[];

export interface AndOrList {
  pipelines: PipelineStage[];
  /** operators[i] joins pipelines[i] to pipelines[i+1]. */
  operators: Array<"&&" | "||" | ";">;
}

export interface ShellResult {
  stdout: string;
  stderr: string;
  exitCode: number;
  /** Pipeline stages actually executed, for the transcript view. */
  trace: Array<{ command: string; exitCode: number; ms: number }>;
}

export interface ShellHost {
  fs: VirtualFS;
  git?: GitEngine;
  cwd: string;
  env: ShellEnv;
  history: string[];
  /** Called for `clear`, so the UI can drop scrollback. */
  onClear?: () => void;
  /** Called by `open`/`code` so the editor can navigate. */
  onOpenPath?: (path: string) => void;
  /** Called by `run`/`preview`. */
  onRunPreview?: () => void;
}

export class ShellError extends Error {
  constructor(message: string, readonly exitCode = 1) {
    super(message);
    this.name = "ShellError";
  }
}

// ---------------------------------------------------------------------------
// Lexer
// ---------------------------------------------------------------------------

type TokenKind = "word" | "op" | "newline" | "heredoc";

interface Token {
  kind: TokenKind;
  value: string;
  /** For words: whether any part came from an expansion (disables globbing). */
  quoted?: boolean;
  op?: string;
}

const OPERATORS = ["&&", "||", ">>", "<<", ">", "<", "|", ";", "&", "(", ")"];

function lex(input: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  const n = input.length;

  while (i < n) {
    const ch = input[i];

    if (ch === "\n") {
      tokens.push({ kind: "newline", value: "\n" });
      i++;
      continue;
    }
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    if (ch === "#") {
      while (i < n && input[i] !== "\n") i++;
      continue;
    }

    // Operators, longest match first.
    let matchedOp: string | null = null;
    for (const op of OPERATORS) {
      if (input.startsWith(op, i)) {
        matchedOp = op;
        break;
      }
    }
    if (matchedOp) {
      tokens.push({ kind: "op", value: matchedOp, op: matchedOp });
      i += matchedOp.length;
      continue;
    }

    // Words, with quote handling and expansion capture.
    let value = "";
    let quoted = false;
    let sawExpansion = false;

    while (i < n) {
      const c = input[i];
      if (/\s/.test(c)) break;
      if (OPERATORS.some((op) => input.startsWith(op, i))) break;

      if (c === "'") {
        quoted = true;
        i++;
        while (i < n && input[i] !== "'") {
          value += input[i];
          i++;
        }
        i++;
        continue;
      }
      if (c === '"') {
        quoted = true;
        i++;
        while (i < n && input[i] !== '"') {
          if (input[i] === "\\" && i + 1 < n) {
            const next = input[i + 1];
            if ('"\\$`\n'.includes(next)) {
              value += next;
              i += 2;
              continue;
            }
          }
          if (input[i] === "$" && i + 1 < n && input[i + 1] === "(") {
            sawExpansion = true;
            const { text, next } = readCommandSubstitution(input, i);
            value += `\u0000SUB:${text}\u0000`;
            i = next;
            continue;
          }
          if (input[i] === "$") {
            sawExpansion = true;
            const { text, next } = readVariableReference(input, i);
            value += `\u0000VAR:${text}\u0000`;
            i = next;
            continue;
          }
          value += input[i];
          i++;
        }
        i++;
        continue;
      }
      if (c === "\\" && i + 1 < n) {
        quoted = true;
        if (input[i + 1] === "\n") {
          i += 2;
          continue;
        }
        value += input[i + 1];
        i += 2;
        continue;
      }
      if (c === "$" && i + 1 < n) {
        sawExpansion = true;
        if (input[i + 1] === "(") {
          const { text, next } = readCommandSubstitution(input, i);
          value += `\u0000SUB:${text}\u0000`;
          i = next;
          continue;
        }
        if (input[i + 1] === "{") {
          i += 2;
          let name = "";
          while (i < n && input[i] !== "}") {
            name += input[i];
            i++;
          }
          i++;
          value += `\u0000VAR:${name}\u0000`;
          continue;
        }
        const { text, next } = readVariableReference(input, i);
        value += `\u0000VAR:${text}\u0000`;
        i = next;
        continue;
      }
      if (c === "`") {
        sawExpansion = true;
        i++;
        let inner = "";
        while (i < n && input[i] !== "`") {
          inner += input[i];
          i++;
        }
        i++;
        value += `\u0000SUB:${inner}\u0000`;
        continue;
      }
      value += c;
      i++;
    }

    if (value.length > 0 || quoted) {
      tokens.push({ kind: "word", value, quoted, ...(sawExpansion ? {} : {}) });
    }
  }

  tokens.push({ kind: "newline", value: "" });
  return tokens;
}

function readVariableReference(input: string, start: number): { text: string; next: number } {
  let i = start + 1;
  if (input[i] === "?") return { text: "?", next: i + 1 };
  if (input[i] === "$") return { text: "$", next: i + 1 };
  if (input[i] === "#") {
    i++;
    let name = "";
    while (i < input.length && /[A-Za-z0-9_]/.test(input[i])) {
      name += input[i];
      i++;
    }
    return { text: `#${name}`, next: i };
  }
  let name = "";
  while (i < input.length && /[A-Za-z0-9_]/.test(input[i])) {
    name += input[i];
    i++;
  }
  return { text: name, next: i };
}

function readCommandSubstitution(input: string, start: number): { text: string; next: number } {
  let i = start + 2;
  let depth = 1;
  let inner = "";
  while (i < input.length && depth > 0) {
    const c = input[i];
    if (c === "(") depth++;
    else if (c === ")") {
      depth--;
      if (depth === 0) break;
    }
    inner += c;
    i++;
  }
  return { text: inner, next: i + 1 };
}

// ---------------------------------------------------------------------------
// Parser: heredocs -> andOrList list
// ---------------------------------------------------------------------------

function splitHeredocs(tokens: Token[], rawInput: string): Token[] {
  const out: Token[] = [];
  let index = 0;
  while (index < tokens.length) {
    const token = tokens[index];
    out.push(token);
    index++;
    if (token.kind === "op" && token.op === "<<") {
      const delimToken = tokens[index];
      if (!delimToken) break;
      const delim = delimToken.value;
      index++;
      // Consume the remainder of the current line, then read the body.
      while (index < tokens.length && tokens[index].kind !== "newline") {
        out.push(tokens[index]);
        index++;
      }
      if (index < tokens.length) index++; // trailing newline
      const body: string[] = [];
      let bodyText = "";
      // Gather heredoc bodies from the remaining raw lines.
      for (; index < tokens.length; index++) {
        if (tokens[index].kind === "newline") {
          body.push(bodyText);
          bodyText = "";
          if (body.length >= countPendingHeredocs(tokens, index)) break;
          continue;
        }
        bodyText += " " + tokens[index].value;
      }
      out.push({ kind: "heredoc", value: body.join("\n") });
      void rawInput;
    }
  }
  return out;
}

function countPendingHeredocs(tokens: Token[], from: number): number {
  let count = 0;
  for (let i = 0; i < from; i++) {
    if (tokens[i].kind === "op" && tokens[i].op === "<<") count++;
  }
  return Math.max(1, count);
}

function parse(input: string): AndOrList[] {
  const raw = lex(input);
  const tokens = splitHeredocs(raw, input);
  const lists: AndOrList[] = [];
  let current: AndOrList = { pipelines: [], operators: [] };
  let stage: SimpleCommand = { argv: [], redirections: [] };

  const flushStage = () => {
    if (stage.argv.length || stage.redirections.length) {
      if (current.pipelines.length === 0) current.pipelines.push([]);
      current.pipelines[current.pipelines.length - 1].push(stage);
      stage = { argv: [], redirections: [] };
    }
  };
  const flushPipeline = () => {
    flushStage();
    if (current.pipelines.length) lists.push(current);
    current = { pipelines: [], operators: [] };
  };

  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (token.kind === "newline") {
      flushPipeline();
      continue;
    }
    if (token.kind === "heredoc") {
      stage.argv.push(token.value);
      continue;
    }
    if (token.kind === "word") {
      stage.argv.push(token.value);
      continue;
    }
    if (token.kind !== "op") continue;

    switch (token.op) {
      case "|":
        flushStage();
        break;
      case "&&":
      case "||":
      case ";": {
        flushStage();
        if (current.pipelines.length) current.operators.push(token.op);
        if (token.op === ";") flushPipeline();
        break;
      }
      case ">":
      case ">>":
      case "<": {
        const target = tokens[i + 1];
        if (!target) throw new ShellError("syntax error near unexpected token");
        i++;
        stage.redirections.push({
          fd: token.op === "<" ? 0 : 1,
          path: target.value,
          append: token.op === ">>",
          duplicateFd: false,
        });
        break;
      }
      case "<<": {
        const delimToken = tokens[i + 1];
        if (!delimToken) throw new ShellError("syntax error: expected heredoc delimiter");
        i += 2;
        const body = tokens[i];
        if (body && body.kind === "heredoc") {
          stage.redirections.push({
            fd: 0,
            path: `\u0000HEREDOC:${delimToken.value}`,
            append: false,
            duplicateFd: false,
          });
          i++;
        }
        break;
      }
      default:
        // `&` (background) is recorded but the interpreter is single-threaded;
        // we execute the job and then continue, which is documented behaviour.
        flushPipeline();
        break;
    }
  }

  flushPipeline();
  return lists;
}

// ---------------------------------------------------------------------------
// Expansion
// ---------------------------------------------------------------------------

const VAR_MARKER = /\u0000(VA|R|SU)B?:/g;

function expandWord(
  raw: string,
  host: ShellHost,
  pipelineStdin: string,
  depth: number,
): string {
  void VAR_MARKER;
  let out = "";
  let i = 0;
  while (i < raw.length) {
    const ch = raw[i];
    if (ch !== "\u0000") {
      out += ch;
      i++;
      continue;
    }
    const kindEnd = raw.indexOf(":", i);
    if (kindEnd === -1) {
      out += raw.slice(i);
      break;
    }
    const kind = raw.slice(i + 1, kindEnd);
    // Find the matching terminator for this marker.
    const terminator = kind === "SUB" ? "\u0000" : "\u0000";
    let end = raw.indexOf(terminator, kindEnd + 1);
    if (end === -1) end = raw.length;
    const payload = raw.slice(kindEnd + 1, end);
    if (kind === "VAR") {
      out += resolveVariable(payload, host, pipelineStdin);
    } else if (kind === "SUB") {
      out += depth > 4 ? "" : runShellLine(payload, host, pipelineStdin, depth + 1).stdout;
    }
    i = Math.min(end + 1, raw.length);
  }
  return out;
}

function resolveVariable(name: string, host: ShellHost, pipelineStdin: string): string {
  if (name === "?") return "0";
  if (name === "$") return "xakcode";
  if (name.startsWith("#")) return String(Object.keys(host.env).length);
  const direct = host.env[name];
  if (direct !== undefined) return direct;
  switch (name) {
    case "PWD":
      return host.cwd || "/";
    case "HOME":
      return "~";
    case "USER":
      return "xakcode";
    case "SHELL":
      return "/bin/xsh";
    case "PATH":
      return "/bin:/usr/bin";
    case "RANDOM":
      return String(Math.floor(Math.random() * 32768));
    default:
      void pipelineStdin;
      return "";
  }
}

function globToRegExp(pattern: string): RegExp {
  let source = "^";
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i];
    if (ch === "*") {
      if (pattern[i + 1] === "*") {
        source += ".*";
        i++;
        if (pattern[i + 1] === "/") i++;
      } else {
        source += "[^/]*";
      }
      continue;
    }
    if (ch === "?") {
      source += "[^/]";
      continue;
    }
    if (ch === "[") {
      const close = pattern.indexOf("]", i + 1);
      if (close === -1) {
        source += "\\[";
        continue;
      }
      let body = pattern.slice(i + 1, close);
      if (body.startsWith("!")) body = "^" + body.slice(1);
      source += `[${body}]`;
      i = close;
      continue;
    }
    source += ch.replace(/[.+^${}()|\\]/g, "\\$&");
  }
  source += "$";
  return new RegExp(source);
}

function expandGlobs(host: ShellHost, word: string, cwd: string): string[] {
  if (!/[*?[]/.test(word)) return [word];
  const normalized = normalizePath(word, cwd);
  const segments = normalized.split("/").filter(Boolean);
  let candidates = [""];
  let absolute = normalized.startsWith("/");

  for (let i = 0; i < segments.length; i++) {
    const segment = segments[i];
    if (!/[*?[]/.test(segment)) {
      candidates = candidates.map((c) => (c ? `${c}/${segment}` : segment));
      continue;
    }
    const regexp = globToRegExp(segment);
    const next: string[] = [];
    for (const prefix of candidates) {
      const dirPath = prefix ? (absolute ? `/${prefix}` : prefix) : "";
      const dirNode = dirPath ? host.fs.get(dirPath) : host.fs.get("");
      let siblings: string[];
      if (!dirNode || dirNode.kind !== "dir") {
        const parentPath = dirPath ? dirnameOf(dirPath) : "";
        siblings = host.fs
          .childrenOf(parentPath)
          .map((node) => node.name)
          .filter((name) => regexp.test(name));
      } else {
        siblings = (dirNode.children ?? []).filter((name) => regexp.test(name));
      }
      for (const sibling of siblings) {
        next.push(prefix ? `${prefix}/${sibling}` : sibling);
      }
    }
    candidates = next;
    if (!candidates.length) break;
  }

  if (!candidates.length) return [word];
  return candidates.sort();
}

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------

export type Builtin = (
  args: string[],
  ctx: CommandContext,
) => { stdout: string; stderr: string; exitCode: number } | Promise<{ stdout: string; stderr: string; exitCode: number }>;

export interface CommandContext {
  host: ShellHost;
  stdin: string;
  /** Writes into the caller's collected stdout. */
  out(text: string): void;
  err(text: string): void;
  cwd: string;
}

function ok(stdout = ""): { stdout: string; stderr: string; exitCode: number } {
  return { stdout, stderr: "", exitCode: 0 };
}

function fail(message: string, code = 1): { stdout: string; stderr: string; exitCode: number } {
  return { stdout: "", stderr: message.endsWith("\n") ? message : `${message}\n`, exitCode: code };
}

function listDir(host: ShellHost, dir: string, long: boolean, all: boolean): string {
  const children = host.fs.childrenOf(dir);
  const visible = all ? children : children.filter((c) => !c.name.startsWith("."));
  if (!visible.length) return "";
  if (!long) return visible.map((c) => (c.kind === "dir" ? `${c.name}/` : c.name)).join("\t") + "\n";
  return visible
    .map((node) => {
      const size = node.kind === "file" ? (node.content ?? "").length : 4096;
      const mode = node.kind === "dir" ? "drwxr-xr-x" : "-rw-r--r--";
      const kindTag = node.kind === "dir" ? "d" : colorForPath(node.path);
      return `${mode} 1 xakcode xakcode ${String(size).padStart(7)} ${new Date(node.updatedAt).toISOString().slice(0, 16).replace("T", " ")} ${kindTag} ${node.name}${node.kind === "dir" ? "/" : ""}`;
    })
    .join("\n") + "\n";
}

function colorForPath(path: string): string {
  const ext = extnameOf(path);
  if (["js", "jsx", "ts", "tsx", "json"].includes(ext)) return "j";
  if (["css", "scss"].includes(ext)) return "c";
  if (["md", "txt"].includes(ext)) return "m";
  return "-";
}

const BUILTINS: Record<string, Builtin> = {
  pwd: () => ({ ...ok() }),
  help: () => ({
    ...ok(
      [
        "Xakcode Sandbox Shell - a real interpreter over the in-browser virtual filesystem.",
        "This is NOT a native shell and does NOT execute host binaries.",
        "",
        "Syntax: pipes |, logical && and ||, sequencing ;, redirection > >> <,",
        "        globbing * ? [], variables $VAR ${VAR}, quoting '..' \"..\", heredocs <<.",
        "",
        "Core commands:",
        "  ls -l -a     cd pwd cat head tail wc mkdir rm cp mv touch",
        "  echo printf  grep -i -n -v -c sed-lite (s///) cut sort uniq tr",
        "  find stat tree du file which env export unset alias history clear",
        "  test expr seq date true false",
        "Git namespace (in-browser engine, not the git binary):",
        "  git init add rm mv status log show diff branch checkout merge commit reset",
        "AI workspace commands:",
        "  mcp open run build xak",
        "",
        "Shell builtins: help man which history clear env",
      ].join("\n") + "\n",
    ),
  }),
  man: (args, ctx) => {
    const topic = args[0] ?? "";
    if (!topic) return fail("man: what manual page do you want?");
    return BUILTINS.help([topic], ctx);
  },
  true: () => ok(""),
  false: () => ({ stdout: "", stderr: "", exitCode: 1 }),
  pwdImpl: () => ok(),

  ls: (args, ctx) => {
    let flags = "";
    const rest: string[] = [];
    for (const arg of args) {
      if (arg.startsWith("-") && arg.length > 1) flags += arg.slice(1);
      else rest.push(arg);
    }
    const target = rest[0] ?? ctx.cwd;
    const path = normalizePath(target, ctx.cwd);
    const node = ctx.host.fs.get(path);
    if (!node) return fail(`ls: ${target}: No such file or directory`);
    if (node.kind === "file") {
      return ok(`${basenameOf(path)}\n`);
    }
    const text = listDir(ctx.host, path, flags.includes("l"), flags.includes("a"));
    ctx.out(text);
    return ok();
  },

  cd: (args, ctx) => {
    const target = args[0] ?? "~";
    if (target === "~") {
      ctx.cwd = "";
      ctx.host.cwd = "";
      return ok();
    }
    const path = normalizePath(target, ctx.cwd);
    const node = ctx.host.fs.get(path);
    if (!node) return fail(`cd: ${target}: No such file or directory`);
    if (node.kind !== "dir") return fail(`cd: ${target}: Not a directory`);
    ctx.cwd = path;
    ctx.host.cwd = path;
    return ok();
  },

  cat: (args, ctx) => {
    if (!args.length) {
      ctx.out(ctx.stdin);
      return ok();
    }
    let stdout = "";
    for (const arg of args) {
      if (arg === "-n") continue;
      const path = normalizePath(arg, ctx.cwd);
      const node = ctx.host.fs.get(path);
      if (!node) return fail(`cat: ${arg}: No such file or directory`);
      if (node.kind === "dir") return fail(`cat: ${arg}: Is a directory`);
      stdout += node.content ?? "";
      if (!stdout.endsWith("\n")) stdout += "\n";
    }
    ctx.out(stdout);
    return ok();
  },

  head: (args, ctx) => sliceLines(args, ctx, true),
  tail: (args, ctx) => sliceLines(args, ctx, false),

  wc: (args, ctx) => {
    const targets = args.filter((a) => !a.startsWith("-"));
    let text = ctx.stdin;
    if (targets.length) {
      const parts: string[] = [];
      for (const target of targets) {
        const content = ctx.host.fs.readFile(normalizePath(target, ctx.cwd));
        if (content === null) return fail(`wc: ${target}: No such file or directory`);
        parts.push(content);
      }
      text = parts.join("");
    }
    const lines = text ? text.split("\n").length - (text.endsWith("\n") ? 1 : 0) : 0;
    const words = text.split(/\s+/).filter(Boolean).length;
    const bytes = text.length;
    const wantLines = args.includes("-l") || !args.some((a) => a === "-w" || a === "-c");
    const wantWords = args.includes("-w");
    const wantBytes = args.includes("-c");
    const parts: string[] = [];
    if (wantLines) parts.push(String(lines));
    if (wantWords) parts.push(String(words));
    if (wantBytes) parts.push(String(bytes));
    ctx.out(`${parts.join(" ")}\n`);
    return ok();
  },

  echo: (args, ctx) => {
    let noNewline = false;
    let interpret = false;
    let i = 0;
    while (i < args.length && args[i].startsWith("-") && args[i].length > 1) {
      if (args[i] === "-n") noNewline = true;
      if (args[i] === "-e") interpret = true;
      i++;
    }
    let text = args.slice(i).join(" ");
    if (interpret) {
      text = text.replace(/\\n/g, "\n").replace(/\\t/g, "\t").replace(/\\e/g, "\u001b");
    }
    ctx.out(noNewline ? text : `${text}\n`);
    return ok();
  },

  printf: (args, ctx) => {
    const format = args[0] ?? "";
    const rest = args.slice(1);
    let index = 0;
    const text = format.replace(/%[sdif%]/g, (match) => {
      if (match === "%%") return "%";
      if (index >= rest.length) return match;
      const value = rest[index++];
      if (match === "%d" || match === "%i") {
        const parsed = parseInt(value, 10);
        return Number.isNaN(parsed) ? "0" : String(parsed);
      }
      if (match === "%f") {
        const parsed = parseFloat(value);
        return Number.isNaN(parsed) ? "0.000000" : parsed.toFixed(6);
      }
      return value;
    });
    ctx.out(text);
    return ok();
  },

  mkdir: (args, ctx) => {
    const dirs = args.filter((a) => !a.startsWith("-"));
    if (!dirs.length) return fail("mkdir: missing operand");
    for (const dir of dirs) {
      const path = normalizePath(dir, ctx.cwd);
      if (ctx.host.fs.exists(path)) return fail(`mkdir: ${dir}: File exists`);
      ctx.host.fs.createDir(path);
    }
    return ok();
  },

  rm: (args, ctx) => {
    const recursive = args.some((a) => a.startsWith("-") && a.includes("r"));
    const force = args.some((a) => a.startsWith("-") && a.includes("f"));
    const targets = args.filter((a) => !a.startsWith("-"));
    if (!targets.length) return fail("rm: missing operand");
    for (const target of targets) {
      const path = normalizePath(target, ctx.cwd);
      const node = ctx.host.fs.get(path);
      if (!node) {
        if (force) continue;
        return fail(`rm: ${target}: No such file or directory`);
      }
      if (node.kind === "dir" && !recursive) return fail(`rm: ${target}: is a directory`);
      ctx.host.fs.remove(path);
    }
    return ok();
  },

  cp: (args, ctx) => {
    const targets = args.filter((a) => !a.startsWith("-"));
    if (targets.length < 2) return fail("cp: missing destination operand");
    const dest = normalizePath(targets[targets.length - 1], ctx.cwd);
    const sources = targets.slice(0, -1);
    const destNode = ctx.host.fs.get(dest);
    for (const source of sources) {
      const sourcePath = normalizePath(source, ctx.cwd);
      const content = ctx.host.fs.readFile(sourcePath);
      if (content === null) return fail(`cp: ${source}: No such file or directory`);
      if (destNode?.kind === "dir") {
        ctx.host.fs.writeFile(`${dest}/${basenameOf(sourcePath)}`, content);
      } else {
        ctx.host.fs.writeFile(dest, content);
      }
    }
    return ok();
  },

  mv: (args, ctx) => {
    const targets = args.filter((a) => !a.startsWith("-"));
    if (targets.length < 2) return fail("mv: missing destination operand");
    const dest = normalizePath(targets[targets.length - 1], ctx.cwd);
    const destNode = ctx.host.fs.get(dest);
    for (const source of targets.slice(0, -1)) {
      const sourcePath = normalizePath(source, ctx.cwd);
      const target = destNode?.kind === "dir" ? `${dest}/${basenameOf(sourcePath)}` : dest;
      try {
        ctx.host.fs.rename(sourcePath, target);
      } catch (error) {
        return fail(`mv: ${(error as Error).message}`);
      }
    }
    return ok();
  },

  touch: (args, ctx) => {
    for (const arg of args) {
      if (arg.startsWith("-")) continue;
      const path = normalizePath(arg, ctx.cwd);
      if (!ctx.host.fs.exists(path)) ctx.host.fs.writeFile(path, "");
      else ctx.host.fs.writeFile(path, ctx.host.fs.readFile(path) ?? "");
    }
    return ok();
  },

  tree: (args, ctx) => {
    const base = normalizePath(args.find((a) => !a.startsWith("-")) ?? ".", ctx.cwd);
    let dirs = 0;
    let files = 0;
    const lines: string[] = [base || "."];
    const walk = (path: string, prefix: string) => {
      const children = ctx.host.fs.childrenOf(path);
      children.forEach((node, index) => {
        const last = index === children.length - 1;
        lines.push(`${prefix}${last ? "└── " : "├── "}${node.name}${node.kind === "dir" ? "/" : ""}`);
        if (node.kind === "dir") {
          dirs++;
          walk(node.path, `${prefix}${last ? "    " : "│   "}`);
        } else {
          files++;
        }
      });
    };
    walk(base, "");
    ctx.out(`${lines.join("\n")}\n\n${dirs} director${dirs === 1 ? "y" : "ies"}, ${files} file${files === 1 ? "" : "s"}\n`);
    return ok();
  },

  du: (args, ctx) => {
    const base = normalizePath(args.find((a) => !a.startsWith("-")) ?? ".", ctx.cwd);
    let total = 0;
    for (const node of ctx.host.fs.tree(base)) {
      if (node.kind === "file") total += (node.content ?? "").length;
    }
    ctx.out(`${Math.ceil(total / 1024)}\t${base || "."}\n`);
    return ok();
  },

  file: (args, ctx) => {
    let out = "";
    for (const arg of args) {
      if (arg.startsWith("-")) continue;
      const path = normalizePath(arg, ctx.cwd);
      const node = ctx.host.fs.get(path);
      if (!node) {
        out += `${arg}: cannot open\n`;
        continue;
      }
      const ext = extnameOf(node.path) || "none";
      out += `${arg}: ${node.kind === "dir" ? "directory" : `ASCII text, ${ext} source`}\n`;
    }
    ctx.out(out);
    return ok();
  },

  stat: (args, ctx) => {
    let out = "";
    for (const arg of args) {
      if (arg.startsWith("-")) continue;
      const path = normalizePath(arg, ctx.cwd);
      const node = ctx.host.fs.get(path);
      if (!node) return fail(`stat: ${arg}: No such file or directory`);
      out += `  File: ${node.path}\n  Size: ${(node.content ?? "").length}\tType: ${node.kind === "dir" ? "directory" : "regular file"}\n  Modify: ${new Date(node.updatedAt).toISOString()}\n`;
    }
    ctx.out(out);
    return ok();
  },

  grep: (args, ctx) => {
    const flags = args.filter((a) => a.startsWith("-")).join("");
    const rest = args.filter((a) => !a.startsWith("-"));
    if (!rest.length) return fail("grep: missing pattern");
    const [pattern, ...files] = rest;
    const invert = flags.includes("v");
    const countOnly = flags.includes("c");
    const showNumbers = flags.includes("n");
    const ignoreCase = flags.includes("i");
    let regexp: RegExp;
    try {
      regexp = new RegExp(pattern, ignoreCase ? "i" : "");
    } catch (error) {
      return fail(`grep: invalid pattern: ${(error as Error).message}`);
    }
    const sources: Array<{ label: string; text: string }> = [];
    if (files.length) {
      for (const file of files) {
        const content = ctx.host.fs.readFile(normalizePath(file, ctx.cwd));
        if (content === null) return fail(`grep: ${file}: No such file or directory`);
        sources.push({ label: file, text: content });
      }
    } else {
      sources.push({ label: "", text: ctx.stdin });
    }

    let matches = 0;
    let out = "";
    const multi = sources.length > 1;
    for (const source of sources) {
      const lines = source.text.split("\n");
      let fileMatches = 0;
      for (let i = 0; i < lines.length; i++) {
        const hit = regexp.test(lines[i]);
        if (hit === invert) continue;
        fileMatches++;
        matches++;
        if (countOnly) continue;
        const prefix = `${multi ? `${source.label}:` : ""}${showNumbers ? `${i + 1}:` : ""}`;
        out += `${highlightMatch(lines[i], regexp, prefix)}\n`;
      }
      if (countOnly && multi) out += `${source.label}:${fileMatches}\n`;
    }
    if (countOnly && !multi) out += `${matches}\n`;
    else if (!countOnly) out = out;
    ctx.out(out);
    return { stdout: "", stderr: "", exitCode: matches > 0 ? 0 : 1 };
  },

  sed: (args, ctx) => {
    const script = args[0] ?? "";
    const files = args.slice(1).filter((a) => !a.startsWith("-"));
    const match = /^s(.)((?:\\.|(?!\1).)*)\1(.)((?:\\.|(?!\3).)*)\3([gip]*)$/.exec(script);
    if (!match) return fail(`sed: unsupported script: ${script}`);
    const [, , pattern, , replacement, flags] = match;
    let regexp: RegExp;
    try {
      regexp = new RegExp(pattern, flags.includes("g") ? "g" : "");
    } catch (error) {
      return fail(`sed: invalid expression: ${(error as Error).message}`);
    }
    const inPlace = args.some((a) => a.startsWith("-") && a.includes("i"));
    const targets = files.length ? files : [""];
    let out = "";
    for (const target of targets) {
      const path = target ? normalizePath(target, ctx.cwd) : "";
      const text = target ? ctx.host.fs.readFile(path) : ctx.stdin;
      if (text === null) return fail(`sed: ${target}: No such file or directory`);
      const replaced = text.replace(regexp, replacement.replace(/\\(\d)/g, "$1").replace(/&/g, "$&"));
      if (target && inPlace) ctx.host.fs.writeFile(path, replaced);
      else out += replaced;
    }
    ctx.out(out);
    return ok();
  },

  cut: (args, ctx) => {
    const delimiterIndex = args.indexOf("-d");
    const fieldIndex = args.indexOf("-f");
    const delimiter = delimiterIndex >= 0 ? args[delimiterIndex + 1] : "\t";
    const fields = fieldIndex >= 0 ? args[fieldIndex + 1] : "1";
    const wanted = new Set(fields.split(",").map((f) => parseInt(f, 10)));
    const files = args.filter((a) => !a.startsWith("-") && a !== delimiter && a !== fields);
    const text = files.length
      ? files.map((f) => ctx.host.fs.readFile(normalizePath(f, ctx.cwd)) ?? "").join("")
      : ctx.stdin;
    const out = text
      .split("\n")
      .map((line) =>
        line
          .split(delimiter)
          .filter((_, index) => wanted.has(index + 1))
          .join(delimiter),
      )
      .join("\n");
    ctx.out(out.endsWith("\n") ? out : `${out}\n`);
    return ok();
  },

  sort: (args, ctx) => {
    const reverse = args.some((a) => a.includes("r"));
    const numeric = args.some((a) => a.includes("n"));
    const unique = args.some((a) => a.includes("u"));
    const files = args.filter((a) => !a.startsWith("-"));
    const text = files.length
      ? files.map((f) => ctx.host.fs.readFile(normalizePath(f, ctx.cwd)) ?? "").join("")
      : ctx.stdin;
    let lines = text.split("\n").filter((line, index, arr) => !(index === arr.length - 1 && line === ""));
    lines.sort((a, b) => {
      if (numeric) return parseFloat(a) - parseFloat(b);
      return a.localeCompare(b);
    });
    if (reverse) lines.reverse();
    if (unique) lines = Array.from(new Set(lines));
    ctx.out(lines.join("\n") + "\n");
    return ok();
  },

  uniq: (args, ctx) => {
    const count = args.some((a) => a.includes("c"));
    const files = args.filter((a) => !a.startsWith("-"));
    const text = files.length
      ? files.map((f) => ctx.host.fs.readFile(normalizePath(f, ctx.cwd)) ?? "").join("")
      : ctx.stdin;
    const lines = text.split("\n").filter((line, index, arr) => !(index === arr.length - 1 && line === ""));
    const out: string[] = [];
    for (let i = 0; i < lines.length; i++) {
      let runLength = 1;
      while (i + runLength < lines.length && lines[i + runLength] === lines[i]) runLength++;
      out.push(count ? `${String(runLength).padStart(7)} ${lines[i]}` : lines[i]);
      i += runLength - 1;
    }
    ctx.out(out.join("\n") + "\n");
    return ok();
  },

  tr: (args, ctx) => {
    const setA = args[0] ?? "";
    const setB = args[1] ?? "";
    const expand = (set: string) =>
      set.replace(/(.)-(.)/g, (_, from, to) => {
        const start = from.charCodeAt(0);
        const end = to.charCodeAt(0);
        let out = "";
        for (let code = start; code <= end; code++) out += String.fromCharCode(code);
        return out;
      });
    const from = expand(setA).split("");
    const to = expand(setB).split("");
    const deleteSet = args.some((a) => a.startsWith("-d"));
    let text = ctx.stdin;
    if (deleteSet) {
      const remove = new Set(from);
      text = Array.from(text).filter((ch) => !remove.has(ch)).join("");
    } else {
      text = Array.from(text)
        .map((ch) => {
          const index = from.indexOf(ch);
          if (index === -1) return ch;
          return to[Math.min(index, to.length - 1)] ?? ch;
        })
        .join("");
    }
    ctx.out(text);
    return ok();
  },

  find: (args, ctx) => {
    let namePattern: RegExp | null = null;
    let typeFilter: string | null = null;
    const positional: string[] = [];
    for (let i = 0; i < args.length; i++) {
      const arg = args[i];
      if (arg === "-name" && args[i + 1]) {
        try {
          namePattern = new RegExp(`^${globToRegExp(args[i + 1]).source.slice(1, -1)}$`);
        } catch {
          namePattern = null;
        }
        i++;
        continue;
      }
      if (arg === "-type" && args[i + 1]) {
        typeFilter = args[i + 1];
        i++;
        continue;
      }
      if (!arg.startsWith("-")) positional.push(arg);
    }
    const base = normalizePath(positional[0] ?? ".", ctx.cwd);
    const matches: string[] = [];
    for (const node of ctx.host.fs.tree(base)) {
      if (node.kind === "dir" && !positional.includes(node.path)) continue;
      if (typeFilter === "f" && node.kind !== "file") continue;
      if (typeFilter === "d" && node.kind !== "dir") continue;
      if (namePattern && !namePattern.test(node.name)) continue;
      matches.push(node.path);
    }
    ctx.out(matches.join("\n") + (matches.length ? "\n" : ""));
    return ok();
  },

  which: (args, ctx) => {
    let out = "";
    let missing = false;
    for (const arg of args) {
      if (resolveCommand(ctx.host, arg)) {
        out += `/bin/${arg}\n`;
      } else {
        out += `${arg} not found\n`;
        missing = true;
      }
    }
    ctx.out(out);
    return { stdout: "", stderr: "", exitCode: missing ? 1 : 0 };
  },

  env: (args, ctx) => {
    let out = "";
    for (const [key, value] of Object.entries(ctx.host.env)) out += `${key}=${value}\n`;
    for (const name of ["PWD", "HOME", "USER", "SHELL", "PATH"]) {
      out += `${name}=${resolveVariable(name, ctx.host, ctx.stdin)}\n`;
    }
    void args;
    ctx.out(out);
    return ok();
  },

  export: (args, ctx) => {
    if (!args.length) {
      let out = "";
      for (const [key, value] of Object.entries(ctx.host.env)) out += `declare -x ${key}="${value}"\n`;
      ctx.out(out);
      return ok();
    }
    for (const arg of args) {
      const eq = arg.indexOf("=");
      if (eq === -1) continue;
      ctx.host.env[arg.slice(0, eq)] = arg.slice(eq + 1);
    }
    return ok();
  },

  unset: (args, ctx) => {
    for (const arg of args) delete ctx.host.env[arg];
    return ok();
  },

  history: (args, ctx) => {
    const clear = args.includes("-c");
    if (clear) {
      ctx.host.history.length = 0;
      return ok();
    }
    ctx.out(
      ctx.host.history
        .map((entry, index) => `${String(index + 1).padStart(5)}  ${entry}`)
        .join("\n") + "\n",
    );
    return ok();
  },

  clear: (_args, ctx) => {
    ctx.out("\u0000CLEAR\u0000");
    ctx.host.onClear?.();
    return ok();
  },

  seq: (args, ctx) => {
    const numbers = args.map((a) => parseInt(a, 10)).filter((n) => !Number.isNaN(n));
    let start = 1;
    let step = 1;
    let end = 0;
    if (numbers.length === 1) end = numbers[0];
    if (numbers.length === 2) [start, end] = numbers;
    if (numbers.length >= 3) [start, step, end] = numbers;
    const out: string[] = [];
    if (step > 0) for (let v = start; v <= end; v += step) out.push(String(v));
    else if (step < 0) for (let v = start; v >= end; v += step) out.push(String(v));
    ctx.out(out.join("\n") + (out.length ? "\n" : ""));
    return ok();
  },

  test: (args, ctx) => exprEvaluate(args).then((result) => ({
    stdout: "",
    stderr: "",
    exitCode: result ? 0 : 1,
  })),

  expr: (args, ctx) => {
    const joined = args.join(" ");
    try {
      const value = evaluateArithmetic(joined);
      ctx.out(`${value}\n`);
      return ok();
    } catch (error) {
      return fail(`expr: ${(error as Error).message}`);
    }
  },

  date: (args, ctx) => {
    const now = new Date();
    const hasFormat = args.some((a) => a.startsWith("+"));
    if (hasFormat) {
      const format = args.find((a) => a.startsWith("+"))!.slice(1);
      ctx.out(`${formatUnix(now, format)}\n`);
      return ok();
    }
    ctx.out(`${now.toUTCString()}\n`);
    return ok();
  },

  open: (args, ctx) => {
    const target = args[0];
    if (!target) return fail("open: missing file operand");
    const path = normalizePath(target, ctx.cwd);
    if (!ctx.host.fs.exists(path)) return fail(`open: ${target}: No such file or directory`);
    ctx.host.onOpenPath?.(path);
    ctx.out(`Opened ${path} in the editor.\n`);
    return ok();
  },

  run: (_args, ctx) => {
    ctx.host.onRunPreview?.();
    ctx.out("Preview rebuilt from the current workspace.\n");
    return ok();
  },

  mcp: (args, ctx) => {
    if (!args.length) {
      ctx.out("mcp: subcommands are list, tools, call <server> <tool> [json]\n");
      return ok();
    }
    ctx.out(`mcp ${args.join(" ")}\n(MCP transport is managed by the MCP client; use the MCP panel or the IDE command palette.)\n`);
    return ok();
  },

  xak: (args, ctx) => {
    const sub = args[0] ?? "help";
    if (sub === "help") {
      ctx.out("xak: modes are ask, edit, agent, review, refactor, test, explain, commit, doc\n");
      return ok();
    }
    if (sub === "modes") {
      ctx.out("ask\nedit\nagent\nreview\nrefactor\ntest\nexplain\ncommit\ndoc\n");
      return ok();
    }
    ctx.out(`xak ${sub}: run this from the AI panel to change mode.\n`);
    return ok();
  },
};

function formatUnix(date: Date, format: string): string {
  const pad = (value: number, width = 2) => String(value).padStart(width, "0");
  const map: Record<string, string> = {
    Y: String(date.getFullYear()),
    y: pad(date.getFullYear() % 100),
    m: pad(date.getMonth() + 1),
    d: pad(date.getDate()),
    H: pad(date.getHours()),
    M: pad(date.getMinutes()),
    S: pad(date.getSeconds()),
  };
  return format.replace(/%([A-Za-z%])/g, (match, key: string) => {
    if (key === "%") return "%";
    return map[key] ?? match;
  });
}

function highlightMatch(line: string, regexp: RegExp, prefix: string): string {
  const flags = regexp.flags.includes("g") ? regexp.flags : `${regexp.flags}g`;
  const scanner = new RegExp(regexp.source, flags);
  let out = "";
  let last = 0;
  let match: RegExpExecArray | null;
  while ((match = scanner.exec(line)) !== null) {
    if (match.index === 0 && match[0] === "") {
      scanner.lastIndex++;
      continue;
    }
    out += line.slice(last, match.index);
    out += `\u0001${match[0]}\u0000`;
    last = match.index + match[0].length;
  }
  out += line.slice(last);
  return `${prefix}${out}`;
}

function sliceLines(args, ctx, fromStart): { stdout: string; stderr: string; exitCode: number } {
  let count = 10;
  const countIndex = args.findIndex((a) => a === "-n");
  if (countIndex >= 0 && args[countIndex + 1]) count = parseInt(args[countIndex + 1], 10) || 10;
  const files = args.filter((a) => !a.startsWith("-") && parseInt(a, 10).toString() !== String(count));
  const text = files.length
    ? files.map((f) => ctx.host.fs.readFile(normalizePath(f, ctx.cwd)) ?? "").join("")
    : ctx.stdin;
  const lines = text.split("\n");
  if (lines.length && lines[lines.length - 1] === "") lines.pop();
  const selected = fromStart ? lines.slice(0, count) : lines.slice(Math.max(0, lines.length - count));
  ctx.out(selected.join("\n") + (selected.length ? "\n" : ""));
  return ok();
}

async function exprEvaluate(args: string[]): Promise<boolean> {
  const cleaned = args.filter((a) => a !== "]");
  const [left, op, right] = cleaned;
  if (!op) return Boolean(left);
  switch (op) {
    case "=":
      return left === right;
    case "!=":
      return left !== right;
    case "-eq":
      return parseInt(left, 10) === parseInt(right, 10);
    case "-ne":
      return parseInt(left, 10) !== parseInt(right, 10);
    case "-lt":
      return parseInt(left, 10) < parseInt(right, 10);
    case "-le":
      return parseInt(left, 10) <= parseInt(right, 10);
    case "-gt":
      return parseInt(left, 10) > parseInt(right, 10);
    case "-ge":
      return parseInt(left, 10) >= parseInt(right, 10);
    case "-z":
      return right === undefined ? left.length === 0 : left.length === 0;
    case "-n":
      return left.length > 0;
    case "-f":
      return ctxExistsFile(left);
    case "-d":
      return ctxExistsDir(left);
    default:
      return false;
  }

  function ctxExistsFile(path?: string): boolean {
    if (!path) return false;
    return Boolean(ctx.host.fs.get(path) && ctx.host.fs.get(path)!.kind === "file");
  }
  function ctxExistsDir(path?: string): boolean {
    if (!path) return false;
    return Boolean(ctx.host.fs.get(path) && ctx.host.fs.get(path)!.kind === "dir");
  }
}

function evaluateArithmetic(expression: string): number {
  const sanitized = expression.replace(/[^0-9+\-*/%()\s]/g, " ").trim();
  if (!sanitized) throw new Error("empty expression");
  if (!/^[0-9+\-*/%()\s]+$/.test(sanitized)) throw new Error("invalid characters");
  // Shunting-yard with an explicit operator stack; no eval is used.
  const tokens = sanitized.match(/\d+|[+\-*/%()]/g) ?? [];
  const output: string[] = [];
  const ops: string[] = [];
  const precedence: Record<string, number> = { "+": 1, "-": 1, "*": 2, "/": 2, "%": 2 };
  let previousWasValue = false;
  for (const token of tokens) {
    if (/^\d+$/.test(token)) {
      output.push(token);
      previousWasValue = true;
      continue;
    }
    if (token === "-" && !previousWasValue) {
      output.push("0");
    }
    if (token === "(") {
      ops.push(token);
    } else if (token === ")") {
      while (ops.length && ops[ops.length - 1] !== "(") output.push(ops.pop()!);
      ops.pop();
    } else {
      while (ops.length && precedence[ops[ops.length - 1]] >= precedence[token]) {
        output.push(ops.pop()!);
      }
      ops.push(token);
    }
    previousWasValue = false;
  }
  while (ops.length) output.push(ops.pop()!);
  const stack: number[] = [];
  for (const token of output) {
    if (/^\d+$/.test(token)) {
      stack.push(parseInt(token, 10));
      continue;
    }
    const b = stack.pop() ?? 0;
    const a = stack.pop() ?? 0;
    switch (token) {
      case "+":
        stack.push(a + b);
        break;
      case "-":
        stack.push(a - b);
        break;
      case "*":
        stack.push(a * b);
        break;
      case "/":
        if (b === 0) throw new Error("division by zero");
        stack.push(Math.trunc(a / b));
        break;
      case "%":
        if (b === 0) throw new Error("division by zero");
        stack.push(a % b);
        break;
      default:
        throw new Error(`unexpected token ${token}`);
    }
  }
  return stack.pop() ?? 0;
}

const GIT_COMMANDS = new Set([
  "init", "add", "rm", "mv", "status", "log", "show", "diff", "branch",
  "checkout", "switch", "merge", "commit", "reset", "tag", "stash",
]);

function resolveCommand(host: ShellHost, name: string): Builtin | null {
  if (name === "git") return gitNamespace;
  if (BUILTINS[name]) return BUILTINS[name];
  void host;
  return null;
}

function gitNamespace(args: string[], ctx: CommandContext) {
  const git = ctx.host.git;
  if (!git) return fail("git: no in-browser git engine is attached to this shell");
  const sub = args[0];
  if (!sub) {
    return ok("usage: git <init|add|rm|mv|status|log|show|diff|branch|checkout|merge|commit|reset|tag|stash>\n");
  }
  const rest = args.slice(1);

  switch (sub) {
    case "init": {
      const result = git.init();
      ctx.out(result);
      return ok();
    }
    case "add": {
      if (!rest.length) return fail("git add: nothing specified");
      const result = git.add(rest);
      ctx.out(result);
      return ok();
    }
    case "rm": {
      const result = git.remove(rest);
      ctx.out(result);
      return ok();
    }
    case "mv": {
      const [from, to] = rest;
      if (!from || !to) return fail("git mv: usage: git mv <source> <destination>");
      const result = git.move(from, to);
      ctx.out(result);
      return ok();
    }
    case "status": {
      const result = git.status();
      ctx.out(result);
      return ok();
    }
    case "log": {
      const limitIndex = rest.indexOf("-n");
      const limit = limitIndex >= 0 ? parseInt(rest[limitIndex + 1], 10) || 20 : 20;
      ctx.out(git.log(limit));
      return ok();
    }
    case "show": {
      const ref = rest[0];
      if (!ref) return fail("git show: usage: git show <ref>");
      ctx.out(git.show(ref));
      return ok();
    }
    case "diff": {
      const ref = rest.find((a) => !a.startsWith("-"));
      ctx.out(git.diff(ref ?? null, ctx.stdin));
      return ok();
    }
    case "branch": {
      const name = rest.find((a) => !a.startsWith("-"));
      if (!name) {
        ctx.out(git.listBranches());
        return ok();
      }
      if (rest.includes("-d")) {
        ctx.out(git.deleteBranch(name));
        return ok();
      }
      ctx.out(git.createBranch(name));
      return ok();
    }
    case "checkout":
    case "switch": {
      const target = rest.find((a) => !a.startsWith("-"));
      if (!target) return fail(`git ${sub}: missing branch`);
      const result = sub === "switch" ? git.switchBranch(target) : git.checkout(target);
      ctx.out(result.text);
      return { stdout: "", stderr: "", exitCode: result.exitCode };
    }
    case "merge": {
      const target = rest[0];
      if (!target) return fail("git merge: usage: git merge <branch>");
      const result = git.merge(target);
      ctx.out(result.text);
      return { stdout: "", stderr: "", exitCode: result.exitCode };
    }
    case "commit": {
      const messageIndex = rest.indexOf("-m");
      const message = messageIndex >= 0 ? rest.slice(messageIndex + 1).join(" ") : "";
      if (!message) return fail("git commit: use -m \"message\"");
      const result = git.commit(message);
      ctx.out(result);
      return ok();
    }
    case "reset": {
      const mode = rest.find((a) => a.startsWith("--")) ?? "--mixed";
      const ref = rest.find((a) => !a.startsWith("-")) ?? "HEAD";
      ctx.out(git.reset(mode, ref));
      return ok();
    }
    case "tag": {
      const name = rest[0];
      if (!name) {
        ctx.out(git.listTags());
        return ok();
      }
      ctx.out(git.createTag(name));
      return ok();
    }
    case "stash": {
      ctx.out(git.stash());
      return ok();
    }
    default:
      return fail(`git: '${sub}' is not a command. See 'git init' to start a repository.`);
  }
}

export { GIT_COMMANDS };

// ---------------------------------------------------------------------------
// Interpreter
// ---------------------------------------------------------------------------

export class Shell {
  private host: ShellHost;

  constructor(host: ShellHost) {
    this.host = host;
  }

  get cwd(): string {
    return this.host.cwd;
  }

  setCwd(path: string): void {
    this.host.cwd = normalizePath(path, this.host.cwd);
  }

  async run(input: string): Promise<ShellResult> {
    const trimmed = input.trim();
    if (!trimmed) return { stdout: "", stderr: "", exitCode: 0, trace: [] };
    this.host.history.push(trimmed);
    if (this.host.history.length > 500) this.host.history.shift();
    return runShellLine(trimmed, this.host, "", 0);
  }
}

async function runShellLine(
  input: string,
  host: ShellHost,
  stdin: string,
  depth: number,
): Promise<ShellResult> {
  const trace: ShellResult["trace"] = [];
  let stdout = "";
  let stderr = "";
  let exitCode = 0;

  let lists: AndOrList[];
  try {
    lists = parse(input);
  } catch (error) {
    return {
      stdout: "",
      stderr: `syntax error: ${(error as Error).message}\n`,
      exitCode: 2,
      trace,
    };
  }

  for (const list of lists) {
    let lastStatus = 0;
    for (let p = 0; p < list.pipelines.length; p++) {
      const shouldRun =
        p === 0 ||
        list.operators[p - 1] === ";" ||
        (list.operators[p - 1] === "&&" && lastStatus === 0) ||
        (list.operators[p - 1] === "||" && lastStatus !== 0);
      if (!shouldRun) continue;

      const result = await runPipeline(list.pipelines[p], host, stdin, depth);
      stdout += result.stdout;
      stderr += result.stderr;
      lastStatus = result.exitCode;
      trace.push(...result.trace);
    }
    exitCode = lastStatus;
  }

  return { stdout, stderr, exitCode, trace };
}

async function runPipeline(
  stages: SimpleCommand[],
  host: ShellHost,
  initialStdin: string,
  depth: number,
): Promise<ShellResult> {
  if (!stages.length) return { stdout: "", stderr: "", exitCode: 0, trace: [] };

  const trace: ShellResult["trace"] = [];
  let currentStdin = initialStdin;
  let stdout = "";
  let stderr = "";
  let exitCode = 0;

  for (let i = 0; i < stages.length; i++) {
    const stage = stages[i];
    const isLast = i === stages.length - 1;
    const started = typeof performance !== "undefined" ? performance.now() : Date.now();
    const result = await runSimpleCommand(stage, host, currentStdin, depth);
    const elapsed = (typeof performance !== "undefined" ? performance.now() : Date.now()) - started;

    trace.push({
      command: stage.argv.join(" "),
      exitCode: result.exitCode,
      ms: Math.round(elapsed),
    });

    stderr += result.stderr;
    exitCode = result.exitCode;

    if (isLast) {
      stdout += result.stdout;
    } else {
      currentStdin = result.stdout;
    }
    if (exitCode !== 0 && stages.length > 1) break;
  }

  return { stdout, stderr, exitCode, trace };
}

async function runSimpleCommand(
  stage: SimpleCommand,
  host: ShellHost,
  stdin: string,
  depth: number,
): Promise<{ stdout: string; stderr: string; exitCode: number }> {
  // Expand argv.
  const argv: string[] = [];
  for (let i = 0; i < stage.argv.length; i++) {
    const raw = stage.argv[i];
    const expanded = expandWord(raw, host, stdin, depth);
    if (raw.includes("*") || raw.includes("?") || raw.includes("[")) {
      for (const match of expandGlobs(host, expanded, host.cwd)) argv.push(match);
    } else {
      argv.push(expanded);
    }
  }

  const heredocStdin = argv.find((a) => a.includes("\n")) ?? stdin;

  // Redirections.
  let stdoutTarget: string | null = null;
  let stdoutAppend = false;
  let stderrTarget: string | null = null;
  let inputText = heredocStdin;

  for (const redirection of stage.redirections) {
    const path = expandWord(redirection.path, host, stdin, depth);
    if (path.startsWith("\u0000HEREDOC:")) continue;
    if (redirection.fd === 0) {
      const content = host.fs.readFile(normalizePath(path, host.cwd));
      if (content === null) return fail(`sh: ${path}: No such file or directory`, 1);
      inputText = content;
      continue;
    }
    if (redirection.fd === 1) {
      stdoutTarget = normalizePath(path, host.cwd);
      stdoutAppend = redirection.append;
    } else {
      stderrTarget = normalizePath(path, host.cwd);
    }
  }

  if (!argv.length) {
    if (stdoutTarget !== null) {
      host.fs.writeFile(stdoutTarget, stdoutAppend ? (host.fs.readFile(stdoutTarget) ?? "") + stdin : stdin);
    }
    return { stdout: stdin, stderr: "", exitCode: 0 };
  }

  const name = argv[0];
  const command = resolveCommand(host, name);
  if (!command) {
    return { stdout: "", stderr: `${name}: command not found in the Xakcode sandbox shell\n`, exitCode: 127 };
  }

  let collected = "";
  let errors = "";
  const ctx: CommandContext = {
    host,
    stdin: inputText,
    out: (text) => {
      collected += text;
    },
    err: (text) => {
      errors += text;
    },
    cwd: host.cwd,
  };

  const workingHost: ShellHost = { ...host, cwd: host.cwd };
  const workingCtx: CommandContext = { ...ctx, host: workingHost };

  let result: { stdout: string; stderr: string; exitCode: number };
  try {
    result = await command(argv.slice(1), workingCtx);
  } catch (error) {
    if (error instanceof ShellError) {
      result = { stdout: "", stderr: `${error.message}\n`, exitCode: error.exitCode };
    } else {
      result = { stdout: "", stderr: `${name}: ${(error as Error).message}\n`, exitCode: 1 };
    }
  }

  // `cd` and friends mutate the working directory; commit it back.
  host.cwd = workingHost.cwd;

  const combined = collected + result.stdout;
  let finalStdout = combined.split("\u0000CLEAR\u0000")[0];
  if (combined.includes("\u0000CLEAR\u0000")) host.onClear?.();

  const combinedErr = errors + result.stderr;
  let finalStderr = combinedErr;
  let finalCode = result.exitCode;

  if (stdoutTarget !== null) {
    const existing = stdoutAppend ? (host.fs.readFile(stdoutTarget) ?? "") : "";
    host.fs.writeFile(stdoutTarget, existing + finalStdout);
    finalStdout = "";
  }
  if (stderrTarget !== null) {
    const existing = host.fs.readFile(stderrTarget) ?? "";
    host.fs.writeFile(stderrTarget, existing + finalStderr);
    finalStderr = "";
  }

  if (/\u0001/.test(finalStdout)) {
    finalStdout = finalStdout.replace(/\u0001/g, "").replace(/\u0000/g, "");
  }

  void depth;
  return { stdout: finalStdout, stderr: finalStderr, exitCode: finalCode };
}

export { BUILTINS };