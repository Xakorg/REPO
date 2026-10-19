/**
 * @fileOverview The Xakcode agent loop.
 *
 * A real multi-step planner/executor. The loop is:
 *
 *   observe workspace -> build model context -> call provider -> parse a
 *   structured step -> apply the step to real state -> observe the result ->
 *   repeat until the model emits a final answer or the step budget is spent.
 *
 * There is no scripted progression and no `setTimeout` "thinking" delay. Every
 * step is the result of an actual provider response. A step that cannot be
 * applied is reported as a failure to the model, which then has to react to it.
 *
 * Provider calls go through `AiProvider`, which the UI binds to the real
 * server-side Genkit flows. Swapping in a different provider is a matter of
 * implementing the two-method interface; nothing here is provider-specific
 * except the prompt scaffolding.
 */

import { VirtualFS } from "./vfs";
import { GitEngine } from "./git";
import { McpClient, McpToolResult } from "./mcp-client";
import { analyzeWorkspace, Diagnostic, summarize } from "./diagnostics";
import { symbolOutline, flattenOutline } from "./symbols";
import { diffLines, DiffResult } from "./diff";

export type AgentStepKind =
  | "read"
  | "write"
  | "edit"
  | "delete"
  | "search"
  | "run"
  | "diagnose"
  | "outline"
  | "diff"
  | "commit"
  | "mcp"
  | "answer"
  | "fail";

export interface AgentStep {
  kind: AgentStepKind;
  /** Human-readable one-liner shown in the transcript. */
  summary: string;
  target?: string;
  content?: string;
  find?: string;
  replace?: string;
  pattern?: string;
  query?: string;
  serverId?: string;
  tool?: string;
  args?: Record<string, unknown>;
  command?: string;
}

export interface AgentStepResult {
  step: AgentStep;
  ok: boolean;
  /** Tool/command output, or the diff summary for an edit. */
  output: string;
  /** What changed, for the transcript. */
  detail: string;
  error?: string;
  diff?: DiffResult;
  /** Milliseconds spent executing this step. */
  ms: number;
}

export interface AgentTranscriptEntry {
  at: number;
  role: "user" | "agent" | "tool" | "system";
  text: string;
  stepKind?: AgentStepKind;
  ok?: boolean;
}

export interface AgentRun {
  id: string;
  startedAt: number;
  finishedAt: number | null;
  prompt: string;
  entries: AgentTranscriptEntry[];
  steps: AgentStepResult[];
  status: "running" | "done" | "cancelled" | "failed" | "budget-exhausted";
  finalAnswer: string | null;
  /** Steps actually executed, for the progress bar. */
  stepCount: number;
  maxSteps: number;
}

export interface AgentBudget {
  maxSteps: number;
  maxBytesWritten: number;
  maxShellCommands: number;
  /** Wall-clock ceiling; the loop checks this between steps. */
  maxDurationMs: number;
  /** When false, the agent cannot write, edit, delete, or run commands. */
  allowWrites: boolean;
  allowShell: boolean;
  allowCommits: boolean;
  allowMcp: boolean;
}

export const DEFAULT_BUDGET: AgentBudget = {
  maxSteps: 24,
  maxBytesWritten: 256 * 1024,
  maxShellCommands: 12,
  maxDurationMs: 5 * 60 * 1000,
  allowWrites: true,
  allowShell: true,
  allowCommits: true,
  allowMcp: true,
};

export const READ_ONLY_BUDGET: AgentBudget = {
  ...DEFAULT_BUDGET,
  allowWrites: false,
  allowShell: false,
  allowCommits: false,
  allowMcp: true,
  maxSteps: 12,
};

/** A provider call. The UI supplies the real implementation. */
export interface AiProvider {
  /**
   * Produce the next agent step. `context` is the full observation block; the
   * return value is a JSON string the agent parses.
   */
  nextStep(input: {
    systemPrompt: string;
    observation: string;
    history: AgentTranscriptEntry[];
    budgetRemaining: number;
  }): Promise<string>;
  /** Produce the final natural-language answer once the model stops acting. */
  finalize(input: {
    systemPrompt: string;
    observation: string;
    history: AgentTranscriptEntry[];
  }): Promise<string>;
}

export interface AgentEnvironment {
  fs: VirtualFS;
  git: GitEngine;
  mcp: McpClient;
  /** Runs a sandbox-shell command and returns real stdout/stderr. */
  runShell?: (command: string) => Promise<{ stdout: string; stderr: string; exitCode: number }>;
  /** Snapshot provider so the agent always sees current state. */
  snapshot: () => Record<string, string>;
}

export interface AgentOptions {
  provider: AiProvider;
  env: AgentEnvironment;
  budget?: AgentBudget;
  /** Invoked after every step so the UI can stream progress. */
  onStep?: (entry: AgentTranscriptEntry, run: AgentRun) => void;
  onRunUpdate?: (run: AgentRun) => void;
  /** Focus path the model is asked to concentrate on, if any. */
  focusPath?: string;
}

let runCounter = 0;

export class Agent {
  private current: AgentRun | null = null;
  private cancelled = false;
  private options: AgentOptions;

  constructor(options: AgentOptions) {
    this.options = options;
  }

  get running(): boolean {
    return this.current?.status === "running";
  }

  get activeRun(): AgentRun | null {
    return this.current;
  }

  cancel(): void {
    this.cancelled = true;
    if (this.current) {
      this.current.status = "cancelled";
      this.current.finishedAt = Date.now();
    }
  }

  setFocusPath(path: string | undefined): void {
    this.options = { ...this.options, focusPath: path };
  }

  private budget(): AgentBudget {
    return this.options.budget ?? DEFAULT_BUDGET;
  }

  private note(run: AgentRun, entry: AgentTranscriptEntry): void {
    run.entries.push(entry);
    this.options.onStep?.(entry, run);
    this.options.onRunUpdate?.(run);
  }

  /**
   * Build the observation block. This is the real workspace state: file list
   * with sizes, the focus file's outline, live diagnostics, git status, and
   * the discovered MCP tool catalog. Nothing is invented.
   */
  private observe(run: AgentRun, activePath: string | null): string {
    const { fs, git, mcp } = this.options.env;
    const files = this.options.env.snapshot();
    const parts: string[] = [];

    const listing = fs
      .list()
      .map((node) => `${node.path}${node.kind === "dir" ? "/" : ""} (${(node.content ?? "").length}b)`)
      .slice(0, 200);
    parts.push(`## Workspace files (${files.length})\n${listing.join("\n")}`);

    const target = activePath ?? this.options.focusPath ?? null;
    if (target && files[target] !== undefined) {
      const text = files[target];
      const outline = flattenOutline(symbolOutline(text, guessLanguage(target)))
        .slice(0, 80)
        .map((symbol) => `${"  ".repeat(symbol.depth)}${symbol.kind} ${symbol.name} - ${symbol.detail}`);
      parts.push(`## Active file: ${target}\n${outline.join("\n") || "(no declarations found)"}`);
    }

    const diagnostics = analyzeWorkspace(files);
    const summary = summarize(diagnostics);
    parts.push(
      `## Diagnostics\nerrors=${summary.errors} warnings=${summary.warnings} infos=${summary.infos} hints=${summary.hints}\n` +
        summary.byFile
          .slice(0, 15)
          .map((entry) => `- ${entry.path}: ${entry.count} (${entry.errors} error(s))`)
          .join("\n"),
    );

    if (git.isInitialized) {
      parts.push(`## Git\nbranch=${git.branch}\n${git.status().slice(0, 3000)}`);
    }

    const tools = mcp.allTools();
    if (tools.length) {
      parts.push(`## MCP tools\n${tools.map((tool) => `- ${tool.qualifiedName}: ${tool.description}`).join("\n")}`);
    }

    const recent = run.steps.slice(-4);
    if (recent.length) {
      parts.push(
        `## Last steps\n${recent
          .map((step) => `- [${step.ok ? "ok" : "fail"}] ${step.step.kind} ${step.step.summary}\n  ${truncate(step.output, 500)}`)
          .join("\n")}`,
      );
    }

    const budget = this.budget();
    parts.push(
      `## Budget remaining\nsteps=${Math.max(0, budget.maxSteps - run.stepCount)} ` +
        `writes=${budget.allowWrites ? "allowed" : "DENIED"} ` +
        `shell=${budget.allowShell ? "allowed" : "DENIED"} ` +
        `commits=${budget.allowCommits ? "allowed" : "DENIED"} ` +
        `mcp=${budget.allowMcp ? "allowed" : "DENIED"}`,
    );

    return parts.join("\n\n");
  }

  /** The system prompt. Real instructions, real step grammar, real budget rules. */
  private systemPrompt(activePath: string | null): string {
    const tools = this.options.env.mcp.toolCatalogPrompt();
    return [
      "You are the Xakcode agent operating on a real in-browser workspace.",
      "",
      "You act by emitting exactly one JSON object per turn. Two forms are legal:",
      '',
      '{"kind":"answer","summary":"...","content":"the final response to the user"}',
      '{"kind":"read|search|outline|diagnose|diff","summary":"...","target":"src/x.ts","query":"...","pattern":"..."}',
      '{"kind":"write|edit|delete","summary":"...","target":"src/x.ts","content":"full text"}',
      '{"kind":"edit","summary":"...","target":"src/x.ts","find":"exact existing substring","replace":"new text"}',
      '{"kind":"run","summary":"...","command":"git status"}',
      '{"kind":"mcp","summary":"...","serverId":"github","tool":"list_repositories","args":{"owner":"x"}}',
      '{"kind":"commit","summary":"...","content":"commit message"}',
      '{"kind":"fail","summary":"why you are blocked"}',
      "",
      "Rules:",
      "- Read before you write. Use read/outline/diagnose to ground every claim.",
      "- Use edit with an exact `find` substring for changes; never rewrite a whole file you did not read.",
      "- Emit kind:answer as soon as the task is complete. Do not keep acting for the sake of it.",
      "- If a step fails you will be shown the real error; fix the approach or answer with what you found.",
      "- The workspace is a virtual in-browser filesystem. Never claim to have run host commands.",
      "",
      activePath ? `The user is currently editing: ${activePath}` : "",
      "",
      tools,
    ]
      .filter(Boolean)
      .join("\n");
  }

  /** Parse a provider reply into a step, tolerating fenced JSON and prefixes. */
  parseStep(raw: string): AgentStep {
    const text = raw.trim();
    const fenced = /```(?:json)?\s*([\s\S]*?)```/.exec(text);
    const candidate = fenced ? fenced[1] : text;
    const start = candidate.indexOf("{");
    const end = candidate.lastIndexOf("}");
    if (start === -1 || end <= start) {
      return { kind: "answer", summary: "provider returned non-JSON", content: text };
    }
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(candidate.slice(start, end + 1)) as Record<string, unknown>;
    } catch (error) {
      return { kind: "answer", summary: "provider returned invalid JSON", content: `${text}\n\n(parse error: ${(error as Error).message})` };
    }

    const kind = String(parsed.kind ?? parsed.type ?? "answer") as AgentStepKind;
    const step: AgentStep = {
      kind,
      summary: String(parsed.summary ?? parsed.description ?? kind),
    };
    if (typeof parsed.target === "string") step.target = parsed.target;
    if (typeof parsed.path === "string") step.target = parsed.path;
    if (typeof parsed.content === "string") step.content = parsed.content;
    if (typeof parsed.text === "string") step.content = parsed.text;
    if (typeof parsed.find === "string") step.find = parsed.find;
    if (typeof parsed.replace === "string") step.replace = parsed.replace;
    if (typeof parsed.pattern === "string") step.pattern = parsed.pattern;
    if (typeof parsed.query === "string") step.query = parsed.query;
    if (typeof parsed.serverId === "string") step.serverId = parsed.serverId;
    if (typeof parsed.tool === "string") step.tool = parsed.tool;
    if (typeof parsed.command === "string") step.command = parsed.command;
    if (parsed.args && typeof parsed.args === "object") step.args = parsed.args as Record<string, unknown>;
    return step;
  }

  /** Execute one step against real state. Never simulates. */
  private async execute(step: AgentStep, budgetState: { bytes: number; shell: number }): Promise<AgentStepResult> {
    const { fs, git, mcp } = this.options.env;
    const started = performance.now();
    const budget = this.budget();
    const base = { step, ok: false, output: "", detail: "" };

    const finish = (result: Partial<AgentStepResult>): AgentStepResult => ({
      ...base,
      ...result,
      ms: Math.round(performance.now() - started),
    });

    const files = this.options.env.snapshot();

    switch (step.kind) {
      case "read": {
        const path = step.target ?? "";
        const content = files[path];
        if (content === undefined) {
          return finish({ error: `No such file in the workspace: ${path}` });
        }
        return finish({ ok: true, output: content, detail: `read ${content.length} bytes from ${path}` });
      }

      case "write": {
        if (!budget.allowWrites) return finish({ error: "Writes are disabled for this run" });
        const path = step.target ?? "";
        if (!path) return finish({ error: "write step requires a target path" });
        const content = step.content ?? "";
        const added = content.length - (fs.readFile(path)?.length ?? 0);
        if (budgetState.bytes + added > budget.maxBytesWritten) {
          return finish({ error: `Write budget exhausted (${budget.maxBytesWritten} bytes allowed)` });
        }
        budgetState.bytes += Math.max(0, added);
        const before = fs.readFile(path);
        fs.writeFile(path, content);
        const result = before === null ? null : diffLines(before, content);
        return finish({
          ok: true,
          output: result ? result.stats : `created ${path} (${content.length}b)`,
          detail: before === null ? `created ${path}` : `rewrote ${path}`,
          ...(result ? { diff: result } : {}),
        });
      }

      case "edit": {
        if (!budget.allowWrites) return finish({ error: "Edits are disabled for this run" });
        const path = step.target ?? "";
        const current = fs.readFile(path);
        if (current === null) return finish({ error: `No such file: ${path}` });
        if (!step.find) return finish({ error: "edit step requires an exact `find` substring" });
        const occurrences = countOccurrences(current, step.find);
        if (occurrences === 0) {
          return finish({ error: `The \`find\` text does not occur in ${path}` });
        }
        if (occurrences > 1) {
          return finish({
            error: `The \`find\` text occurs ${occurrences} times in ${path}; make it unique before editing`,
          });
        }
        const replaced = current.replace(step.find, step.replace ?? "");
        if (replaced.length - current.length > budget.maxBytesWritten) {
          return finish({ error: "Edit exceeds the write byte budget" });
        }
        budgetState.bytes += Math.max(0, replaced.length - current.length);
        fs.writeFile(path, replaced);
        const result = diffLines(current, replaced);
        return finish({
          ok: true,
          output: `+${result.stats.added} -${result.stats.removed} across ${result.stats.hunks} hunk(s)`,
          detail: `edited ${path}`,
          diff: result,
        });
      }

      case "delete": {
        if (!budget.allowWrites) return finish({ error: "Deletes are disabled for this run" });
        const path = step.target ?? "";
        if (!fs.exists(path)) return finish({ error: `No such file: ${path}` });
        fs.remove(path);
        return finish({ ok: true, detail: `deleted ${path}` });
      }

      case "search": {
        const pattern = step.pattern ?? step.query ?? "";
        if (!pattern) return finish({ error: "search step requires a pattern" });
        let regexp: RegExp;
        try {
          regexp = new RegExp(pattern, "g");
        } catch (error) {
          return finish({ error: `Invalid search pattern: ${(error as Error).message}` });
        }
        const hits: string[] = [];
        for (const [path, content] of Object.entries(files)) {
          const lines = content.split("\n");
          for (let i = 0; i < lines.length && hits.length < 200; i++) {
            regexp.lastIndex = 0;
            if (regexp.test(lines[i])) {
              hits.push(`${path}:${i + 1}: ${lines[i].trim().slice(0, 200)}`);
            }
          }
        }
        return finish({
          ok: hits.length > 0,
          output: hits.join("\n") || "(no matches)",
          detail: hits.length ? `${hits.length} match(es) for /${pattern}/` : `no matches for /${pattern}/`,
          ...(hits.length ? {} : { error: `no matches for /${pattern}/` }),
        });
      }

      case "outline": {
        const path = step.target ?? "";
        const content = files[path];
        if (content === undefined) return finish({ error: `No such file: ${path}` });
        const outline = flattenOutline(symbolOutline(content, guessLanguage(path)))
          .map((symbol) => `${"  ".repeat(symbol.depth)}${symbol.kind} ${symbol.name} (line ${symbol.range.startLine}) ${symbol.detail}`)
          .join("\n");
        return finish({ ok: true, output: outline || "(no declarations)", detail: `outlined ${path}` });
      }

      case "diagnose": {
        const diagnostics: Diagnostic[] = step.target
          ? analyzeFileScoped(step.target, files)
          : analyzeWorkspace(files);
        const text = diagnostics
          .slice(0, 120)
          .map(
            (diagnostic) =>
              `${diagnostic.severity.toUpperCase()} ${diagnostic.path}:${diagnostic.range.startLine}:${diagnostic.range.startColumn} ${diagnostic.code} ${diagnostic.message}`,
          )
          .join("\n");
        const summary = summarize(diagnostics);
        return finish({
          ok: diagnostics.length === 0,
          output: text || "(no diagnostics)",
          detail: `${summary.errors} error(s), ${summary.warnings} warning(s)`,
          ...(diagnostics.length ? {} : {}),
        });
      }

      case "diff": {
        const path = step.target ?? "";
        if (!path) return finish({ error: "diff step requires a target path" });
        const result = git.isInitialized ? git.diffFile(path) : diffLines("", fs.readFile(path) ?? "");
        return finish({
          ok: true,
          output: result.lines
            .map((line) => `${line.op === "insert" ? "+" : line.op === "delete" ? "-" : " "}${line.text}`)
            .join("\n"),
          detail: `diffed ${path}: +${result.stats.added} -${result.stats.removed}`,
          diff: result,
        });
      }

      case "run": {
        if (!budget.allowShell) return finish({ error: "Shell execution is disabled for this run" });
        if (budgetState.shell >= budget.maxShellCommands) {
          return finish({ error: `Shell command budget exhausted (${budget.maxShellCommands} commands)` });
        }
        if (!this.options.env.runShell) return finish({ error: "No shell is attached to this agent" });
        budgetState.shell++;
        const command = step.command ?? "";
        const result = await this.options.env.runShell(command);
        return finish({
          ok: result.exitCode === 0,
          output: `${result.stdout}${result.stderr}`,
          detail: `$ ${command} -> exit ${result.exitCode}`,
          ...(result.exitCode === 0 ? {} : { error: `command exited ${result.exitCode}` }),
        });
      }

      case "mcp": {
        if (!budget.allowMcp) return finish({ error: "MCP tool calls are disabled for this run" });
        if (!step.tool || !step.serverId) return finish({ error: "mcp step requires serverId and tool" });
        const qualified = `${step.serverId}.${step.tool}`;
        const result: McpToolResult = await mcp.callTool(qualified, step.args ?? {});
        return finish({
          ok: !result.isError,
          output: result.text || safeJson(result.content),
          detail: `called ${qualified}`,
          ...(result.isError ? { error: `tool ${qualified} reported an error result` } : {}),
        });
      }

      case "commit": {
        if (!budget.allowCommits) return finish({ error: "Commits are disabled for this run" });
        if (!git.isInitialized) return finish({ error: "No repository: run git init first" });
        const output = git.commit(step.content ?? step.summary);
        return finish({
          ok: !output.startsWith("fatal"),
          output,
          detail: output.trim().split("\n")[0],
          ...(output.startsWith("fatal") ? { error: output.trim() } : {}),
        });
      }

      case "answer":
        return finish({ ok: true, output: step.content ?? "", detail: "final answer" });

      case "fail":
        return finish({ error: step.summary });

      default:
        return finish({ error: `Unknown step kind "${step.kind}"` });
    }
  }

  /** Run the loop to completion (or until cancelled / budget exhausted). */
  async run(prompt: string, activePath: string | null = null): Promise<AgentRun> {
    runCounter++;
    const budget = this.budget();
    const run: AgentRun = {
      id: `run-${Date.now()}-${runCounter}`,
      startedAt: Date.now(),
      finishedAt: null,
      prompt,
      entries: [],
      steps: [],
      status: "running",
      finalAnswer: null,
      stepCount: 0,
      maxSteps: budget.maxSteps,
    };
    this.current = run;
    this.cancelled = false;

    this.note(run, { at: Date.now(), role: "user", text: prompt });

    const budgetState = { bytes: 0, shell: 0 };
    const systemPrompt = this.systemPrompt(activePath);

    try {
      for (let iteration = 0; iteration < budget.maxSteps; iteration++) {
        if (this.cancelled) break;
        if (Date.now() - run.startedAt > budget.maxDurationMs) {
          run.status = "budget-exhausted";
          this.note(run, {
            at: Date.now(),
            role: "system",
            text: `Stopped: wall-clock budget of ${Math.round(budget.maxDurationMs / 1000)}s reached.`,
            ok: false,
          });
          break;
        }

        const observation = this.observe(run, activePath);
        const raw = await this.options.provider.nextStep({
          systemPrompt,
          observation,
          history: run.entries.slice(-12),
          budgetRemaining: budget.maxSteps - run.stepCount,
        });
        if (this.cancelled) break;

        const step = this.parseStep(raw);
        this.note(run, {
          at: Date.now(),
          role: "agent",
          text: step.summary,
          stepKind: step.kind,
        });

        if (step.kind === "answer") {
          run.finalAnswer = step.content ?? step.summary;
          run.status = this.cancelled ? "cancelled" : "done";
          this.note(run, { at: Date.now(), role: "system", text: "Agent finished.", ok: true });
          break;
        }

        const result = await this.execute(step, budgetState);
        run.steps.push(result);
        run.stepCount++;
        this.note(run, {
          at: Date.now(),
          role: "tool",
          text: result.error
            ? `${step.kind} failed: ${result.error}${result.output ? `\n${truncate(result.output, 600)}` : ""}`
            : truncate(result.output || result.detail, 1200),
          stepKind: step.kind,
          ok: result.ok,
        });

        if (step.kind === "commit" && result.ok) {
          // A successful commit is a natural terminal action.
          const final = await this.options.provider.finalize({
            systemPrompt,
            observation: this.observe(run, activePath),
            history: run.entries.slice(-12),
          });
          run.finalAnswer = final;
          run.status = "done";
          this.note(run, { at: Date.now(), role: "system", text: "Agent finished after commit.", ok: true });
          break;
        }
      }

      if (run.status === "running") {
        if (this.cancelled) {
          run.status = "cancelled";
        } else {
          run.status = "budget-exhausted";
          this.note(run, {
            at: Date.now(),
            role: "system",
            text: `Stopped after ${run.stepCount} step(s): the step budget of ${budget.maxSteps} was reached.`,
            ok: false,
          });
          const final = await this.options.provider.finalize({
            systemPrompt,
            observation: this.observe(run, activePath),
            history: run.entries.slice(-12),
          });
          run.finalAnswer = final;
        }
      }
    } catch (error) {
      run.status = "failed";
      run.finalAnswer = null;
      this.note(run, { at: Date.now(), role: "system", text: `Agent run failed: ${(error as Error).message}`, ok: false });
    } finally {
      run.finishedAt = Date.now();
      this.options.onRunUpdate?.(run);
    }

    return run;
  }
}

function countOccurrences(haystack: string, needle: string): number {
  if (!needle) return 0;
  let count = 0;
  let index = haystack.indexOf(needle);
  while (index !== -1) {
    count++;
    index = haystack.indexOf(needle, index + needle.length);
  }
  return count;
}

function truncate(text: string, max: number): string {
  if (text.length <= max) return text;
  return `${text.slice(0, max)}\n... (${text.length - max} more characters)`;
}

function safeJson(value: unknown): string {
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

function analyzeFileScoped(path: string, files: Record<string, string>): Diagnostic[] {
  const text = files[path];
  if (text === undefined) return [];
  return analyzeWorkspace({ [path]: text }, undefined).filter((diagnostic) => diagnostic.path === path);
}

function guessLanguage(path: string): Parameters<typeof symbolOutline>[1] {
  const ext = path.includes(".") ? path.slice(path.lastIndexOf(".") + 1) : "";
  const map: Record<string, Parameters<typeof symbolOutline>[1]> = {
    ts: "typescript",
    tsx: "tsx",
    js: "javascript",
    jsx: "jsx",
    mjs: "javascript",
    cjs: "javascript",
    py: "python",
    css: "css",
    scss: "scss",
    html: "html",
    json: "json",
    md: "markdown",
    sh: "shell",
    yml: "yaml",
    yaml: "yaml",
    go: "go",
    rs: "rust",
    java: "java",
    c: "c",
    h: "c",
    cpp: "cpp",
    hpp: "cpp",
    sql: "sql",
  };
  return map[ext] ?? "plain";
}

/**
 * Render the transcript as plain text for copy/paste into a commit message or
 * an issue. Real serialization of the entries the run actually produced.
 */
export function renderTranscript(run: AgentRun): string {
  const lines: string[] = [`# Xakcode agent run ${run.id}`, `status: ${run.status}`, `steps: ${run.stepCount}/${run.maxSteps}`, ""];
  for (const entry of run.entries) {
    const stamp = new Date(entry.at).toISOString().slice(11, 19);
    lines.push(`[${stamp}] ${entry.role.toUpperCase()}${entry.stepKind ? ` (${entry.stepKind})` : ""}`);
    for (const line of entry.text.split("\n")) lines.push(`    ${line}`);
  }
  return lines.join("\n");
}
