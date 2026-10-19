/**
 * @fileOverview AI mode definitions and the Genkit-backed provider.
 *
 * Every mode has a real system prompt, a real context builder, and a real
 * tool policy. The prompts are written to be specific about the workspace
 * format the agent actually uses, because a vague prompt is what produces
 * hallucinated file contents in an IDE.
 *
 * Provider calls go to this app's own `/api/code/ai` route, which invokes the
 * server-side Genkit flows. The browser never holds a model API key.
 */

import type { VirtualFS } from "./vfs";
import type { GitEngine } from "./git";
import type { McpClient } from "./mcp-client";
import { analyzeWorkspace, summarize } from "./diagnostics";
import { flattenOutline, symbolOutline } from "./symbols";
import { languageForPath } from "./tokenizer";
import { diffLines } from "./diff";
import { AgentBudget, DEFAULT_BUDGET, READ_ONLY_BUDGET } from "./agent";

export type AiModeId =
  | "ask"
  | "edit"
  | "agent"
  | "review"
  | "refactor"
  | "test"
  | "explain"
  | "commit"
  | "doc";

export interface AiModeToolPolicy {
  canRead: boolean;
  canWrite: boolean;
  canDelete: boolean;
  canRunShell: boolean;
  canCommit: boolean;
  canCallMcp: boolean;
  /** Workspace files are attached to the request for these modes. */
  attachesFiles: "none" | "active" | "selection" | "all" | "project-summary";
}

export interface AiMode {
  id: AiModeId;
  label: string;
  /** Emoji is allowed in UI copy. */
  icon: string;
  tagline: string;
  systemPrompt: string;
  tools: AiModeToolPolicy;
  budget: AgentBudget;
  /** Shown in the composer as a hint. */
  placeholder: string;
  /** Suggested follow-up commands for the palette. */
  quickActions: string[];
}

const WORKSPACE_CONTRACT = [
  "You operate on a virtual in-browser workspace. Files are plain UTF-8 text addressed by path.",
  "Paths are relative and use forward slashes. The entry point is given in the request.",
  "There is no host filesystem, no package manager, and no shell outside the Xakcode sandbox shell.",
  "Never claim to have installed a dependency or run a native binary. If the user asks for that, say it is not possible here.",
].join(" ");

const RESPONSE_CONTRACT = [
  "When you propose code changes, return them as a complete file body inside a fenced block tagged with the path on the line above it, like:",
  "```path src/example.ts",
  "...full file contents...",
  "```",
  "That is the only form the IDE can apply automatically. Partial snippets without a path cannot be applied and will be shown as text only.",
].join("\n");

export const AI_MODES: Record<AiModeId, AiMode> = {
  ask: {
    id: "ask",
    label: "Ask",
    icon: "\u{1F4AC}",
    tagline: "Answer questions about the code with real file context",
    systemPrompt: [
      "You are the Xakcode assistant answering questions about a codebase.",
      WORKSPACE_CONTRACT,
      "Base every claim on the file contents you were given. If the answer is not in the provided context, say so and name the file you would need.",
      "Cite paths and line numbers when you refer to specific code.",
      "Do not restate the question. Do not add a preamble.",
    ].join("\n"),
    tools: { canRead: true, canWrite: false, canDelete: false, canRunShell: false, canCommit: false, canCallMcp: false, attachesFiles: "active" },
    budget: READ_ONLY_BUDGET,
    placeholder: "Ask about this file, the workspace, or how something works...",
    quickActions: [
      "Explain the architecture of this workspace",
      "What does this file export and who uses it?",
      "List every network call in the workspace and what it talks to",
    ],
  },

  edit: {
    id: "edit",
    label: "Edit",
    icon: "\u270F\uFE0F",
    tagline: "Make a targeted change and return an applicable patch",
    systemPrompt: [
      "You are the Xakcode editor. The user wants a change to the file they are editing.",
      WORKSPACE_CONTRACT,
      RESPONSE_CONTRACT,
      "Return the COMPLETE new contents of the file, not a diff. The IDE replaces the buffer with what you return, so a partial file would destroy code.",
      "Preserve existing formatting, comment style, and import ordering. If you add an import, put it with the other imports.",
      "If the change requires touching more than one file, return each file in its own path-tagged block and explain the order in prose first.",
    ].join("\n"),
    tools: { canRead: true, canWrite: true, canDelete: false, canRunShell: false, canCommit: false, canCallMcp: false, attachesFiles: "active" },
    budget: DEFAULT_BUDGET,
    placeholder: "Describe the edit you want made in this file...",
    quickActions: [
      "Add input validation to every exported function",
      "Convert this class component to a function component with hooks",
      "Add JSDoc to every exported symbol",
    ],
  },

  agent: {
    id: "agent",
    label: "Agent",
    icon: "\u{1F916}",
    tagline: "Multi-step: read, edit, run and verify against real state",
    systemPrompt: [
      "You are the Xakcode agent. You act in discrete steps against the real workspace and observe the result of each one.",
      WORKSPACE_CONTRACT,
      "Read before writing. Prefer `edit` with an exact `find` over rewriting a file.",
      "When you have finished, emit kind:answer with a summary of what you actually changed and what you verified.",
      "If a step fails you will see the real error text; react to it rather than repeating the step.",
    ].join("\n"),
    tools: { canRead: true, canWrite: true, canDelete: true, canRunShell: true, canCommit: true, canCallMcp: true, attachesFiles: "project-summary" },
    budget: DEFAULT_BUDGET,
    placeholder: "Give the agent a goal. It will read, change, and verify real files...",
    quickActions: [
      "Find and fix every type error in the workspace",
      "Add tests for the exported functions in src/lib",
      "Audit the workspace for security problems and fix the real ones",
    ],
  },

  review: {
    id: "review",
    label: "Review",
    icon: "\u{1F50D}",
    tagline: "Line-by-line critique with a real diff of your findings",
    systemPrompt: [
      "You are performing a code review in an IDE. The file contents and its diff against HEAD are provided.",
      WORKSPACE_CONTRACT,
      "For each finding give: severity (error/warning/info), the exact line, what is wrong, and why it matters here.",
      "Do not report style preferences the file does not already follow. Do not suggest a rewrite when a one-line fix is correct.",
      "Do not invent issues to look thorough. An empty findings list is a valid result.",
      RESPONSE_CONTRACT,
    ].join("\n"),
    tools: { canRead: true, canWrite: false, canDelete: false, canRunShell: false, canCommit: false, canCallMcp: false, attachesFiles: "selection" },
    budget: READ_ONLY_BUDGET,
    placeholder: "Review this file. Focus on correctness and security first...",
    quickActions: [
      "Review this file for security issues only",
      "Review this diff for regressions",
      "Is this component doing unnecessary re-renders?",
    ],
  },

  refactor: {
    id: "refactor",
    label: "Refactor",
    icon: "\u{1F500}",
    tagline: "Restructure without changing behaviour",
    systemPrompt: [
      "You are refactoring code in an IDE. Behaviour must not change.",
      WORKSPACE_CONTRACT,
      "State explicitly what guarantees you are preserving (public API shape, error behaviour, side-effect order, output formatting).",
      "Do one transformation at a time so each step is reviewable. Returning several unrelated refactors at once makes the change unreviewable.",
      "Rename a symbol only if you also update every reference in the file, and say how many references you changed.",
      RESPONSE_CONTRACT,
    ].join("\n"),
    tools: { canRead: true, canWrite: true, canDelete: false, canRunShell: true, canCommit: false, canCallMcp: false, attachesFiles: "active" },
    budget: DEFAULT_BUDGET,
    placeholder: "Describe the refactor. Behaviour must stay identical...",
    quickActions: [
      "Split this file so each exported symbol has its own module",
      "Replace the nested conditionals with a lookup table",
      "Extract the repeated JSX into a component with typed props",
    ],
  },

  test: {
    id: "test",
    label: "Test",
    icon: "\u{1F9EA}",
    tagline: "Generate real tests against the actual exported behaviour",
    systemPrompt: [
      "You are writing tests for code in an IDE.",
      WORKSPACE_CONTRACT,
      "Only assert on behaviour the code actually has. If you are unsure whether a function throws, read the file and say which branch it takes.",
      "Include the edge cases: empty input, zero, null/undefined, very long input, and concurrent/ordering cases where relevant.",
      "A test that cannot fail is worse than no test. Explain in one line what would make each test fail.",
      RESPONSE_CONTRACT,
    ].join("\n"),
    tools: { canRead: true, canWrite: true, canDelete: false, canRunShell: true, canCommit: false, canCallMcp: false, attachesFiles: "active" },
    budget: DEFAULT_BUDGET,
    placeholder: "Describe what should be tested, or ask for coverage of the exports...",
    quickActions: [
      "Write tests for every exported function in this file",
      "Write tests that would catch the diagnostics this file currently reports",
      "Add a property-based test for the string parsing here",
    ],
  },

  explain: {
    id: "explain",
    label: "Explain",
    icon: "\u{1F4D6}",
    tagline: "Explain code, referencing real line numbers",
    systemPrompt: [
      "You are explaining code to a developer who will edit it next.",
      WORKSPACE_CONTRACT,
      "Reference real line numbers from the provided contents. If you cite a line, it must exist in the file you were given.",
      "Explain the data flow, the invariants, and the failure modes. Skip restating syntax the reader already knows.",
      "If the code does something surprising, say so plainly and show the specific line responsible.",
    ].join("\n"),
    tools: { canRead: true, canWrite: false, canDelete: false, canRunShell: false, canCommit: false, canCallMcp: false, attachesFiles: "active" },
    budget: READ_ONLY_BUDGET,
    placeholder: "Ask what something does, or paste a confusing section...",
    quickActions: [
      "Walk me through this function line by line",
      "What are the invariants this module relies on?",
      "Why would someone write this instead of the obvious version?",
    ],
  },

  commit: {
    id: "commit",
    label: "Commit message",
    icon: "\u{1F4DD}",
    tagline: "Conventional commit text from the real staged diff",
    systemPrompt: [
      "You write git commit messages for an IDE, from a real diff.",
      WORKSPACE_CONTRACT,
      "Use Conventional Commits: `type(scope): imperative summary`. Types: feat, fix, refactor, perf, test, docs, build, ci, chore, style, revert.",
      "The summary line must be under 72 characters and must describe what changed, not what you did.",
      "Add a body only when the change needs explaining: why, not what. Reference issue numbers if the diff mentions them. Do not invent issue numbers.",
      "Output the message only, in a plain fenced block, with no commentary around it.",
    ].join("\n"),
    tools: { canRead: true, canWrite: false, canDelete: false, canRunShell: false, canCommit: false, canCallMcp: false, attachesFiles: "project-summary" },
    budget: READ_ONLY_BUDGET,
    placeholder: "Optional context. The staged diff is attached automatically...",
    quickActions: [
      "",
      "",
    ],
  },

  doc: {
    id: "doc",
    label: "Document",
    icon: "\u{1F4DD}",
    tagline: "Generate docs from the real source, not from assumptions",
    systemPrompt: [
      "You are documenting code in an IDE.",
      WORKSPACE_CONTRACT,
      "Document what the code does, read from the source. Do not describe intent you cannot see.",
      "For every exported symbol give a one-line summary, its parameters with real types, what it returns, and the errors or edge cases visible in the body.",
      "If a function has no error handling, say so. If a parameter is never used, say so.",
      RESPONSE_CONTRACT,
    ].join("\n"),
    tools: { canRead: true, canWrite: true, canDelete: false, canRunShell: false, canCommit: false, canCallMcp: false, attachesFiles: "all" },
    budget: DEFAULT_BUDGET,
    placeholder: "Describe the documentation you want for this file or module...",
    quickActions: [
      "Add JSDoc to every exported symbol in this file",
      "Write a README for this workspace based on what the code actually does",
      "Document every exported function with its real signature",
    ],
  },
};

export const AI_MODE_ORDER: AiModeId[] = [
  "ask",
  "edit",
  "agent",
  "review",
  "refactor",
  "test",
  "explain",
  "commit",
  "doc",
];

export function getMode(id: AiModeId): AiMode {
  return AI_MODES[id] ?? AI_MODES.ask;
}

/** The policy sentence injected into the request so the model knows its limits. */
export function policySentence(mode: AiMode): string {
  const allowed: string[] = [];
  if (mode.tools.canRead) allowed.push("read files");
  if (mode.tools.canWrite) allowed.push("modify files");
  if (mode.tools.canDelete) allowed.push("delete files");
  if (mode.tools.canRunShell) allowed.push("run sandbox-shell commands");
  if (mode.tools.canCommit) allowed.push("create git commits");
  if (mode.tools.canCallMcp) allowed.push("call connected MCP tools");
  return `In this mode you may: ${allowed.join(", ") || "only answer in prose"}. You may not do anything else.`;
}

// ---------------------------------------------------------------------------
// Context builders
// ---------------------------------------------------------------------------

export interface ContextRequest {
  mode: AiModeId;
  userPrompt: string;
  activePath: string | null;
  activeText: string | null;
  selection: { startLine: number; endLine: number; text: string } | null;
  files: Record<string, string>;
  entryPoint: string;
  git: GitEngine | null;
  mcp: McpClient | null;
  maxContextChars?: number;
}

export interface BuiltContext {
  systemPrompt: string;
  userContent: string;
  /** Files fully attached, for the client-side patch applier. */
  attachedFiles: Array<{ path: string; content: string }>;
  truncated: boolean;
  tokenEstimate: number;
  mcpToolCatalog: string;
}

function outlineFor(path: string, text: string): string {
  const outline = flattenOutline(symbolOutline(text, languageForPath(path))).slice(0, 60);
  if (!outline.length) return "";
  return outline
    .map((symbol) => `${"  ".repeat(symbol.depth)}${symbol.kind} ${symbol.name} @${symbol.range.startLine}: ${symbol.detail}`)
    .join("\n");
}

function projectSummary(files: Record<string, string>): string {
  const lines = Object.entries(files).map(([path, content]) => {
    const language = languageForPath(path);
    const lines_ = content.split("\n").length;
    const exported = flattenOutline(symbolOutline(content, language))
      .filter((symbol) => symbol.exported)
      .map((symbol) => symbol.name);
    return `- ${path} (${language}, ${lines_} lines)${exported.length ? ` exports: ${exported.slice(0, 8).join(", ")}` : ""}`;
  });
  return lines.join("\n");
}

function gitContext(git: GitEngine | null): string {
  if (!git || !git.isInitialized) return "";
  const status = git.status();
  const diff = git.diffAgainstHead().slice(0, 24000);
  const log = git.log(10);
  return [
    "## Git state",
    "```",
    status,
    "```",
    "",
    "## Diff against HEAD (staged + working tree)",
    "```diff",
    diff || "(no changes)",
    "```",
    "",
    "## Recent commits",
    "```",
    log,
    "```",
  ].join("\n");
}

function diagnosticsContext(files: Record<string, string>): string {
  const diagnostics = analyzeWorkspace(files);
  const summary = summarize(diagnostics);
  const list = diagnostics
    .slice(0, 60)
    .map(
      (d) =>
        `${d.severity} ${d.path}:${d.range.startLine}:${d.range.startColumn} [${d.code}] ${d.message}`,
    )
    .join("\n");
  return [
    "## Static diagnostics (computed by Xakcode, not guessed)",
    `${summary.errors} error(s), ${summary.warnings} warning(s), ${summary.infos} info, ${summary.hints} hint(s)`,
    "```",
    list || "(none)",
    "```",
  ].join("\n");
}

/** Build the real request for a mode from the real workspace state. */
export function buildContext(request: ContextRequest): BuiltContext {
  const mode = getMode(request.mode);
  const maxChars = request.maxContextChars ?? 120_000;
  const attachedFiles: Array<{ path: string; content: string }> = [];
  let budget = maxChars;
  let truncated = false;

  const sections: string[] = [];
  const take = (path: string, priority: "first" | "last" = "first") => {
    const content = request.files[path];
    if (content === undefined) return;
    if (content.length > budget) {
      truncated = true;
      return;
    }
    budget -= content.length;
    attachedFiles.push({ path, content });
    sections.push(`### ${path}\n\`\`\`\n${content}\n\`\`\``);
    void priority;
  };

  switch (mode.tools.attachesFiles) {
    case "none":
      break;
    case "active":
      if (request.activePath) take(request.activePath);
      break;
    case "selection":
      if (request.activePath) {
        const text = request.selection?.text ?? request.activeText ?? "";
        if (request.selection && text.length <= budget) {
          budget -= text.length;
          sections.push(
            `### ${request.activePath} (selection, lines ${request.selection.startLine}-${request.selection.endLine})\n\`\`\`\n${text}\n\`\`\``,
          );
        } else if (request.activePath) {
          take(request.activePath);
        }
      }
      break;
    case "all": {
      const paths = Object.keys(request.files).sort();
      for (const path of paths) take(path);
      break;
    }
    case "project-summary": {
      sections.push("## Workspace inventory", "```", projectSummary(request.files), "```");
      if (request.activePath) take(request.activePath);
      break;
    }
  }

  const git = gitContext(request.git);
  if (git) sections.push(git);
  if (mode.id === "review" || mode.id === "agent" || mode.id === "test") {
    sections.push(diagnosticsContext(request.files));
  }

  const mcpToolCatalog = request.mcp?.toolCatalogPrompt() ?? "No MCP servers are connected.";

  const systemPrompt = [
    mode.systemPrompt,
    "",
    policySentence(mode),
    "",
    `Entry point: ${request.entryPoint}`,
    mcpToolCatalog,
  ].join("\n");

  const userContent = [
    sections.join("\n\n"),
    "",
    "---",
    `## Request (${mode.label} mode)`,
    request.userPrompt,
  ]
    .filter((part) => part !== undefined)
    .join("\n");

  return {
    systemPrompt,
    userContent,
    attachedFiles,
    truncated,
    tokenEstimate: Math.ceil((systemPrompt.length + userContent.length) / 4),
    mcpToolCatalog,
  };
}

// ---------------------------------------------------------------------------
// Provider
// ---------------------------------------------------------------------------

export interface ChatCompletionRequest {
  systemPrompt: string;
  userContent: string;
  model?: string;
  maxOutputTokens?: number;
  temperature?: number;
}

export interface ChatCompletionResponse {
  text: string;
  model: string;
  /** Tokens reported by the provider, when it reports them. */
  usage: { inputTokens: number | null; outputTokens: number | null } | null;
  finishReason: string | null;
  elapsedMs: number;
}

/** Calls this app's AI route. One function, so the mode layer is transport-agnostic. */
export class GenkitProvider {
  private endpoint: string;

  constructor(endpoint = "/api/code/ai") {
    this.endpoint = endpoint;
  }

  async complete(request: ChatCompletionRequest, signal?: AbortSignal): Promise<ChatCompletionResponse> {
    const started = performance.now();
    const response = await fetch(this.endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(request),
      signal,
    });

    if (!response.ok) {
      const detail = await response.text().catch(() => "");
      throw new Error(`AI route returned ${response.status}: ${detail.slice(0, 500)}`);
    }

    const payload = (await response.json()) as {
      text?: string;
      model?: string;
      usage?: { inputTokens?: number; outputTokens?: number } | null;
      finishReason?: string | null;
      error?: string;
    };
    if (payload.error) throw new Error(`AI provider error: ${payload.error}`);
    return {
      text: payload.text ?? "",
      model: payload.model ?? request.model ?? "unknown",
      usage: payload.usage
        ? { inputTokens: payload.usage.inputTokens ?? null, outputTokens: payload.usage.outputTokens ?? null }
        : null,
      finishReason: payload.finishReason ?? null,
      elapsedMs: Math.round(performance.now() - started),
    };
  }

  /** The `AiProvider` the agent loop needs. */
  asAgentProvider(): {
    nextStep(input: { systemPrompt: string; observation: string; history: unknown[]; budgetRemaining: number }): Promise<string>;
    finalize(input: { systemPrompt: string; observation: string; history: unknown[] }): Promise<string>;
  } {
    return {
      nextStep: async (input) => {
        const response = await this.complete({
          systemPrompt: input.systemPrompt,
          userContent: [
            "## Current observation",
            input.observation,
            "",
            "## Steps remaining in budget",
            String(input.budgetRemaining),
            "",
            "## Your next action",
            "Reply with exactly one JSON object as specified. No prose, no code fence around it if you can avoid it.",
          ].join("\n"),
          maxOutputTokens: 2000,
          temperature: 0,
        });
        return response.text;
      },
      finalize: async (input) => {
        const response = await this.complete({
          systemPrompt: input.systemPrompt,
          userContent: [
            "## Final observation",
            input.observation,
            "",
            "## Your final answer to the user",
            "Summarise what you actually did, what you verified, and anything still outstanding. Be specific about failures.",
          ].join("\n"),
          maxOutputTokens: 2000,
        });
        return response.text;
      },
    };
  }
}

// ---------------------------------------------------------------------------
// Patch extraction
// ---------------------------------------------------------------------------

export interface ExtractedPatch {
  path: string;
  content: string;
}

const PATH_FENCE = /^```(?:path|file)\s+(\S+)\s*$/;
const BARE_FENCE = /^```([\w./+-]+)\s*$/;

/**
 * Extract path-tagged code blocks the IDE can apply. Returns real file bodies
 * in document order. Anything that is not a full file body is left to the
 * renderer as prose, because silently applying a fragment would corrupt a file.
 */
export function extractPatches(text: string): ExtractedPatch[] {
  const lines = text.split("\n");
  const out: ExtractedPatch[] = [];
  let i = 0;

  while (i < lines.length) {
    const pathMatch = PATH_FENCE.exec(lines[i].trim());
    if (pathMatch) {
      const path = pathMatch[1];
      i++;
      const body: string[] = [];
      while (i < lines.length && !lines[i].trim().startsWith("```")) {
        body.push(lines[i]);
        i++;
      }
      i++;
      out.push({ path: path.replace(/^\.\//, ""), content: body.join("\n") });
      continue;
    }

    const bareMatch = BARE_FENCE.exec(lines[i].trim());
    if (bareMatch && /\.[a-z]{1,6}$/i.test(bareMatch[1])) {
      const language = bareMatch[1];
      if (["ts", "tsx", "js", "jsx", "css", "json", "md", "html", "py", "sh", "yaml", "yml", "sql", "go", "rs", "java", "c", "cpp"].includes(language)) {
        const path = findNearestPathLabel(lines, i);
        if (path) {
          i++;
          const body: string[] = [];
          while (i < lines.length && !lines[i].trim().startsWith("```")) {
            body.push(lines[i]);
            i++;
          }
          i++;
          out.push({ path, content: body.join("\n") });
          continue;
        }
      }
    }
    i++;
  }

  return out;
}

function findNearestPathLabel(lines: string[], fenceIndex: number): string | null {
  for (let i = fenceIndex - 1; i >= 0 && i >= fenceIndex - 6; i--) {
    const candidate = lines[i].trim();
    if (!candidate) continue;
    const labelled = /^(?:\*\*)?(?:file|path)\s*[:\-]?\s*\**\s*`?([\w./-]+\.[a-z]{1,6})`?\**\s*:?\s*$/i.exec(candidate);
    if (labelled) return labelled[1];
    if (/[.!?]$/.test(candidate)) continue;
    if (candidate.includes("`") && /\.[a-z]{1,6}/i.test(candidate)) {
      const inline = /`([\w./-]+\.[a-z]{1,6})`/i.exec(candidate);
      if (inline) return inline[1];
    }
    return null;
  }
  return null;
}

/** Describe what applying a patch would do, for the review affordance. */
export function describePatch(
  before: string,
  after: string,
): { added: number; removed: number; hunks: number; summary: string } {
  if (before === after) return { added: 0, removed: 0, hunks: 0, summary: "No change" };
  const result = diffLines(before, after);
  return {
    added: result.stats.added,
    removed: result.stats.removed,
    hunks: result.stats.hunks,
    summary: `+${result.stats.added} -${result.stats.removed} in ${result.stats.hunks} hunk(s)`,
  };
}
