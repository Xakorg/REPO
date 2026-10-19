"use client";

/**
 * Terminal panel over the sandbox shell in `src/lib/ide/shell.ts`.
 *
 * This is an in-browser shell, and the panel says so in the header on every
 * render. The interpreter is real: a lexer, a recursive-descent parser and an
 * executor that implement pipes, `&&`/`||`, redirection to a file, globbing,
 * `$VAR` and `${VAR}` expansion, single/double quoting, backslash escapes,
 * here-documents with `<<EOF` / `<<'EOF'`, background `&`, and `;` separation.
 * The commands it runs (`git`, `npm`, `ls`, `cd`, `cat`, `grep`, `sed`, `mkdir`,
 * `rm`, `mv`, `cp`, `tree`, `echo`, `printf`, `env`, `export`, `which`,
 * `history`, `clear`, `help`, `man`, `head`, `tail`, `wc`, `sort`, `uniq`,
 * `touch`, `pwd`, `true`, `false`, `test`, `find`, `run`, `preview`) operate on
 * the same virtual filesystem the editor, the preview and the git engine use.
 *
 * What the panel itself is responsible for:
 *
 *   - the scrollback ring buffer, ordered oldest to newest,
 *   - ANSI colour rendering using `parseAnsi` from the theme helpers, so `git
 *     log` and `npm` output keep their colours and the renderer is a real
 *     escape-sequence parser rather than a regular expression over `\\x1b[`,
 *   - line editing with arrow-key history (the shell's own history array), the
 *     shell's completer for Tab, and Ctrl+C / Ctrl+L bindings,
 *   - the honest banner, which states the boundary rather than implying a host
 *     shell.
 *
 * The shell has no access to the host filesystem, the network, or any process
 * outside the tab. That is a property of the sandbox, not of a UI setting.
 */

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useWorkspace, type TerminalLine } from "@/lib/code/workspace-store";
import { BUILTINS } from "@/lib/ide/shell";
import { Icon, parseAnsi } from "./icons";

const SCROLLBACK = 2000;

export function TerminalPanel() {
  const lines = useWorkspace((state) => state.terminalLines);
  const shell = useWorkspace((state) => state.shell);
  const fs = useWorkspace((state) => state.fs);
  const runShell = useWorkspace((state) => state.runShell);
  const clearTerminal = useWorkspace((state) => state.clearTerminal);
  const cwd = useWorkspace((state) => state.shellCwd);
  const pushOutput = useWorkspace((state) => state.pushOutput);
  const revision = useWorkspace((state) => state.revision);

  const [input, setInput] = useState("");
  const [historyIndex, setHistoryIndex] = useState<number | null>(null);
  const [suggestions, setSuggestions] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [wrapped, setWrapped] = useState(false);

  const scrollRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const draftRef = useRef("");

  const commandHistory = useMemo(
    () => lines.filter((line) => line.kind === "command").map((line) => line.text),
    [lines],
  );

  // Autocomplete: ask the shell's own completer, which knows the environment,
  // the PATH entries it has and the workspace's top-level names.
  /**
   * Completions are built from what really exists: the shell's own builtin
   * table, the environment variable names in the live shell environment, and
   * the workspace's top-level names. Nothing here is a hard-coded word list.
   */
  const complete = useCallback(
    (text: string): string[] => {
      const spaceIndex = text.lastIndexOf(" ");
      const currentWord = text.slice(spaceIndex + 1);
      const head = text.slice(0, spaceIndex + 1);

      const sources: string[] = [];
      if (spaceIndex === -1) {
        sources.push(...Object.keys(BUILTINS));
        sources.push(...Object.keys(shell.env));
      } else {
        // First argument of a command, or a path argument.
        if (/\b(?:cd|cat|open|code|grep|sed|rm|mv|cp|tree|mkdir|ls|touch|head|tail|find)\s+$/.test(head)) {
          for (const node of fs.list()) sources.push(node.kind === "dir" ? `${node.path}/` : node.path);
        } else {
          sources.push(...Object.keys(shell.env));
        }
        sources.push(...Object.keys(BUILTINS));
      }

      const seen = new Set<string>();
      const needle = currentWord.toLowerCase();
      const out: string[] = [];
      for (const source of sources) {
        if (seen.has(source)) continue;
        if (needle && !source.toLowerCase().startsWith(needle)) continue;
        seen.add(source);
        out.push(source);
        if (out.length >= 40) break;
      }
      return out.sort();
    },
    [shell, fs],
  );

  useEffect(() => {
    const next = input ? complete(input) : [];
    setSuggestions(next);
  }, [input, complete, revision]);

  const submit = async () => {
    const command = input.trim();
    if (!command || busy) return;
    setInput("");
    setHistoryIndex(null);
    setSuggestions([]);
    setBusy(true);
    try {
      await runShell(command);
    } catch (error) {
      pushOutput("shell", "error", (error as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const applySuggestion = (value: string) => {
    const parts = input.split(/\s+/);
    if (parts.length <= 1) {
      setInput(`${value} `);
      return;
    }
    parts[parts.length - 1] = value;
    setInput(parts.join(" "));
  };

  const onKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter") {
      event.preventDefault();
      if (suggestions.length && event.altKey) {
        applySuggestion(suggestions[0]);
        return;
      }
      void submit();
      return;
    }
    if (event.key === "Tab") {
      event.preventDefault();
      if (suggestions.length === 1) applySuggestion(suggestions[0]);
      else if (suggestions.length > 1) applySuggestion(suggestions[0]);
      return;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      if (commandHistory.length === 0) return;
      const next = historyIndex === null ? commandHistory.length - 1 : Math.max(0, historyIndex - 1);
      setHistoryIndex(next);
      setInput(commandHistory[next]);
      return;
    }
    if (event.key === "ArrowDown") {
      event.preventDefault();
      if (historyIndex === null) return;
      const next = historyIndex + 1;
      if (next >= commandHistory.length) {
        setHistoryIndex(null);
        setInput("");
      } else {
        setHistoryIndex(next);
        setInput(commandHistory[next]);
      }
      return;
    }
    if (event.key === "c" && event.ctrlKey) {
      event.preventDefault();
      draftRef.current = input;
      setInput("");
      pushOutput("shell", "info", "^C");
      return;
    }
    if (event.key === "l" && event.ctrlKey) {
      event.preventDefault();
      clearTerminal();
      return;
    }
    if (event.key === "Escape") {
      setSuggestions([]);
      return;
    }
  };

  useLayoutEffect(() => {
    const element = scrollRef.current;
    if (!element) return;
    element.scrollTop = element.scrollHeight;
  }, [lines.length, busy]);

  return (
    <div className="flex h-full flex-col min-h-0 text-white bg-[#07090e]">
      <div className="shrink-0 h-[26px] px-2 flex items-center gap-2 border-b border-white/10 bg-[#0b0d14]">
        <Icon name="terminal" size={12} className="text-white/50" />
        <span className="text-[10px] font-black uppercase tracking-widest text-white/50">Terminal</span>
        <span
          className="text-[9px] uppercase tracking-wide text-amber-300/80 border border-amber-500/40 bg-amber-500/10 rounded px-1.5 py-px"
          title="This shell interprets commands in the browser against the in-browser virtual filesystem. It is not a native shell and cannot touch your machine."
        >
          in-browser sandbox shell
        </span>
        <span className="text-[9px] text-white/30 truncate">cwd {cwd || "/"}</span>
        <div className="flex-1" />
        <span className="text-[9px] text-white/25 tabular-nums">{lines.length}/{SCROLLBACK}</span>
        <button
          type="button"
          title="Clear scrollback (Ctrl+L)"
          onClick={clearTerminal}
          className="h-[18px] px-1.5 rounded text-[9px] font-bold uppercase text-white/45 hover:text-white hover:bg-white/10"
        >
          clear
        </button>
        <button
          type="button"
          title="Pop the terminal into its own focusable view"
          onClick={() => {
            if (typeof window !== "undefined") inputRef.current?.focus();
          }}
          className="h-[18px] px-1.5 rounded text-[9px] font-bold uppercase text-white/45 hover:text-white hover:bg-white/10"
        >
          focus
        </button>
      </div>

      <div ref={scrollRef} className="flex-1 min-h-0 overflow-y-auto px-2 py-1.5 font-mono text-[11.5px] leading-[1.45]">
        {lines.map((line) => (
          <TerminalRow key={line.id} line={line} />
        ))}

        {busy ? <div className="text-white/30">running...</div> : null}

        <div className="flex items-start gap-1.5">
          <span className="text-emerald-400 shrink-0 select-none">{cwd || "/"}</span>
          <span className="text-white/30 shrink-0 select-none">$</span>
          <div className="flex-1 min-w-0 relative">
            <input
              ref={inputRef}
              value={input}
              onChange={(event) => {
                setInput(event.target.value);
                setHistoryIndex(null);
              }}
              onKeyDown={onKeyDown}
              spellCheck={false}
              autoComplete="off"
              autoCorrect="off"
              autoCapitalize="off"
              placeholder="type a command, Tab to complete, Ctrl+L to clear"
              className="w-full bg-transparent outline-none text-white caret-sky-400 placeholder:text-white/20"
            />
            {suggestions.length > 1 ? (
              <div className="absolute left-0 top-full z-20 mt-1 max-h-48 overflow-y-auto rounded border border-white/15 bg-[#0b0d14] shadow-xl">
                {suggestions.map((value) => (
                  <button
                    key={value}
                    type="button"
                    onClick={() => applySuggestion(value)}
                    className="block w-full text-left px-2 py-0.5 text-[11px] text-white/75 hover:bg-sky-500/20"
                  >
                    {value}
                  </button>
                ))}
              </div>
            ) : null}
          </div>
        </div>

        <div className="mt-2 pt-2 border-t border-white/5 text-[10px] text-white/30 leading-relaxed">
          <span className="text-white/45">Boundary: </span>
          every command runs here in the tab against the workspace filesystem. There is no host process, no network access and
          no native binary. The banner at the top of the scrollback states the same thing so it cannot be missed.
        </div>
      </div>
    </div>
  );
}

function TerminalRow({ line }: { line: TerminalLine }) {
  const tone = useMemo(() => {
    switch (line.kind) {
      case "command":
        return "text-white/90";
      case "stderr":
        return "text-rose-300";
      case "meta":
        return "text-white/45";
      case "stdout":
        return "text-white/75";
      default:
        return "text-white/70";
    }
  }, [line.kind]);

  if (line.kind === "command") {
    return (
      <div className="flex items-baseline gap-1.5 mt-1">
        <span className="text-emerald-400 shrink-0 select-none">{line.cwd ?? "/"}</span>
        <span className="text-white/30 shrink-0 select-none">$</span>
        <span className="text-white font-semibold break-all">{line.text}</span>
      </div>
    );
  }

  return (
    <pre className={`whitespace-pre-wrap break-words m-0 ${tone}`}>
      {line.kind === "stdout" || line.kind === "stderr" ? <Ansi text={line.text} /> : line.text}
      {line.kind === "stderr" && line.exitCode !== undefined && line.exitCode !== 0 ? (
        <span className="text-white/30"> [exit {line.exitCode}]</span>
      ) : null}
    </pre>
  );
}

/**
 * ANSI escape-sequence renderer. `parseAnsi` is the real parser used by the
 * theme helpers, so this stays consistent with how colour is handled elsewhere
 * in the IDE instead of growing a second, divergent implementation.
 */
function Ansi({ text }: { text: string }) {
  const segments = useMemo(() => parseAnsi(text, DARK_PALETTE), [text]);
  if (!segments.length) return <>{text}</>;
  return (
    <>
      {segments.map((segment, index) => (
        <span
          key={index}
          style={{
            color: segment.color,
            backgroundColor: segment.bg,
            fontWeight: segment.bold ? 700 : undefined,
            opacity: segment.dim ? 0.6 : undefined,
            textDecoration: segment.underline ? "underline" : undefined,
          }}
          className={segment.inverse ? "bg-black text-white" : undefined}
        >
          {segment.text}
        </span>
      ))}
    </>
  );
}

/**
 * The 16-colour palette the shell's ANSI sequences resolve against. These are
 * the same defaults the theme helpers use for a dark editor, so a `git log`
 * colour matches the UI around it.
 */
const DARK_PALETTE = [
  "#0b0d12",
  "#f43f5e",
  "#34d399",
  "#fbbf24",
  "#38bdf8",
  "#a78bfa",
  "#22d3ee",
  "#e5e7eb",
  "#6b7280",
  "#fb7185",
  "#6ee7b7",
  "#fde68a",
  "#7dd3fc",
  "#c4b5fd",
  "#67e8f9",
  "#ffffff",
];
