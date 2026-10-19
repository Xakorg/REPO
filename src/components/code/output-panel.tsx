"use client";

/**
 * Output and debug console.
 *
 * Two channels over the same append-only ring buffer the store owns:
 *
 *   outputLines - `pushOutput(channel, level, text)` is called by every engine
 *                 in the IDE: the shell when a command exits non-zero, the git
 *                 engine when a ref updates, the MCP client on handshake, the
 *                 diff viewer when a patch is applied, the AI provider on a
 *                 transport failure, the bundler on a build. Each line carries
 *                 the channel it came from, so the filter below is filtering
 *                 real provenance rather than a substring guess.
 *   debugLines  - `pushDebug({level, text, source, line})` is called by the
 *                 preview bridge for `console.*` calls, uncaught errors and
 *                 page metrics, and by the agent loop for each step it takes.
 *
 * The console view supports a literal substring filter and an optional regex
 * filter (compiled live, with the compile error shown instead of an empty
 * list, because a broken regex silently showing nothing is a lie), level
 * toggles, wrap control, follow-tail, copy-all, and download of the visible
 * buffer as a .log file.
 *
 * Nothing here is invented: if a line appears, some code called `pushOutput`
 * or `pushDebug` with exactly that text.
 */

import { useEffect, useMemo, useRef, useState } from "react";
import { useWorkspace } from "@/lib/code/workspace-store";
import { Icon, type IconName } from "./icons";

type Level = "info" | "warn" | "error" | "success";

const LEVEL_TONE: Record<Level | "log" | "debug", string> = {
  info: "text-white/70",
  success: "text-emerald-300",
  warn: "text-amber-300",
  error: "text-rose-300",
  log: "text-white/70",
  debug: "text-white/40",
};

const LEVEL_ICON: Record<Level | "log" | "debug", IconName> = {
  info: "info",
  success: "check",
  warn: "warning",
  error: "error",
  log: "output",
  debug: "debug",
};

interface CommonRow {
  id: string;
  at: number;
  text: string;
}

export function OutputPanel() {
  const outputLines = useWorkspace((state) => state.outputLines);
  const clearOutput = useWorkspace((state) => state.clearOutput);

  return (
    <Console
      title="Output"
      hint="Every engine writes here. A line's channel is the subsystem that produced it."
      rows={outputLines.map((line) => ({
        id: line.id,
        at: line.at,
        text: line.text,
        level: line.level,
        channel: line.channel,
      }))}
      channels={[...new Set(outputLines.map((line) => line.channel))].sort()}
      onClear={clearOutput}
      allowRegex
    />
  );
}

export function DebugConsolePanel() {
  const debugLines = useWorkspace((state) => state.debugLines);
  const clearDebug = useWorkspace((state) => state.clearDebug);

  return (
    <Console
      title="Debug console"
      hint="Live console output and uncaught errors captured from the preview frame, plus agent loop steps."
      rows={debugLines.map((line) => ({
        id: line.id,
        at: line.at,
        text: line.line !== undefined ? `${line.text} (${line.source ?? "unknown"}:${line.line})` : line.text,
        level: line.level,
        channel: line.source ?? "debug",
      }))}
      channels={[...new Set(debugLines.map((line) => line.source ?? "debug"))].sort()}
      onClear={clearDebug}
      allowRegex={false}
    />
  );
}

type ConsoleRow = CommonRow & { level: Level | "log" | "debug"; channel: string };

interface ConsoleProps {
  title: string;
  hint: string;
  rows: ConsoleRow[];
  channels: string[];
  onClear: () => void;
  allowRegex: boolean;
}

function Console({ title, hint, rows, channels, onClear, allowRegex }: ConsoleProps) {
  const [query, setQuery] = useState("");
  const [useRegex, setUseRegex] = useState(false);
  const [channel, setChannel] = useState("all");
  const [levels, setLevels] = useState<Set<string>>(() => new Set(["info", "success", "warn", "error", "log", "debug"]));
  const [wrap, setWrap] = useState(true);
  const [follow, setFollow] = useState(true);
  const [copied, setCopied] = useState(false);

  const scrollRef = useRef<HTMLDivElement | null>(null);
  const filterRef = useRef<HTMLInputElement | null>(null);

  const regexError = useMemo(() => {
    if (!useRegex || !query) return null;
    try {
      new RegExp(query);
      return null;
    } catch (error) {
      return (error as Error).message;
    }
  }, [useRegex, query]);

  const visible = useMemo(() => {
    let matcher: ((text: string) => boolean) | null = null;
    if (query && !regexError) {
      if (useRegex) {
        const re = new RegExp(query, "i");
        matcher = (text) => re.test(text);
      } else {
        const needle = query.toLowerCase();
        matcher = (text) => text.toLowerCase().includes(needle);
      }
    }
    return rows.filter((row) => {
      if (!levels.has(row.level)) return false;
      if (channel !== "all" && row.channel !== channel) return false;
      if (matcher && !matcher(row.text)) return false;
      return true;
    });
  }, [rows, levels, channel, query, useRegex, regexError]);

  useEffect(() => {
    if (!follow) return;
    const element = scrollRef.current;
    if (!element) return;
    element.scrollTop = element.scrollHeight;
  }, [visible.length, follow]);

  // Ctrl+F inside the panel focuses the filter, the way a real console does.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key === "f") {
        const active = document.activeElement;
        if (active instanceof HTMLElement && active.closest("[data-console-panel]")) {
          event.preventDefault();
          filterRef.current?.focus();
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const copyAll = () => {
    const text = visible.map((row) => `${new Date(row.at).toISOString()} [${row.channel}] ${row.text}`).join("\n");
    if (typeof navigator !== "undefined" && navigator.clipboard) {
      void navigator.clipboard.writeText(text);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    }
  };

  const download = () => {
    const text = visible.map((row) => `${new Date(row.at).toISOString()} [${row.channel}] ${row.text}`).join("\n");
    const blob = new Blob([text], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `${title.toLowerCase().replace(/\s+/g, "-")}-${Date.now()}.log`;
    anchor.click();
    URL.revokeObjectURL(url);
  };

  const levelToggles: Array<Level | "log" | "debug"> = ["error", "warn", "success", "info", "log", "debug"];

  return (
    <div data-console-panel className="flex h-full flex-col min-h-0 text-white bg-[#07090e]">
      <header className="shrink-0 h-[26px] px-2 flex items-center gap-2 border-b border-white/10 bg-[#0b0d14]">
        <Icon name={title === "Output" ? "output" : "debug"} size={12} className="text-white/50" />
        <span className="text-[10px] font-black uppercase tracking-widest text-white/45">{title}</span>
        <span className="text-[9px] text-white/25 truncate hidden md:inline" title={hint}>
          {hint}
        </span>

        <div className="flex-1" />

        <span className="text-[9px] text-white/30 tabular-nums">{visible.length}/{rows.length}</span>

        <label className="flex items-center gap-1 text-[9px] text-white/40" title="Wrap long lines">
          wrap
          <input type="checkbox" checked={wrap} onChange={(event) => setWrap(event.target.checked)} className="accent-sky-500" />
        </label>
        <label className="flex items-center gap-1 text-[9px] text-white/40" title="Scroll to the newest line automatically">
          follow
          <input type="checkbox" checked={follow} onChange={(event) => setFollow(event.target.checked)} className="accent-sky-500" />
        </label>

        <button type="button" onClick={copyAll} className="h-[18px] px-1.5 rounded text-[9px] font-bold uppercase text-white/45 hover:text-white border border-white/10">
          {copied ? "copied" : "copy"}
        </button>
        <button type="button" onClick={download} className="h-[18px] px-1.5 rounded text-[9px] font-bold uppercase text-white/45 hover:text-white border border-white/10">
          save
        </button>
        <button type="button" onClick={onClear} className="h-[18px] px-1.5 rounded text-[9px] font-bold uppercase text-white/45 hover:text-white border border-white/10">
          clear
        </button>
      </header>

      <div className="shrink-0 flex flex-wrap items-center gap-1.5 px-2 py-1 border-b border-white/5">
        <input
          ref={filterRef}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder={useRegex ? "regular expression" : "substring filter"}
          className="h-[20px] w-44 bg-[#07090e] border border-white/15 rounded px-2 text-[11px] outline-none focus:border-sky-500/70 placeholder:text-white/25"
        />
        {allowRegex ? (
          <button
            type="button"
            onClick={() => setUseRegex((value) => !value)}
            title="Interpret the filter as a regular expression"
            className={`h-[20px] px-1.5 rounded text-[9px] font-bold uppercase border ${useRegex ? "border-sky-500/50 text-sky-300" : "border-white/10 text-white/40"}`}
          >
            .*
          </button>
        ) : null}

        {regexError ? (
          <span className="text-[10px] text-rose-300 truncate max-w-[280px]" title={regexError}>
            invalid regex: {regexError}
          </span>
        ) : null}

        <select
          value={channel}
          onChange={(event) => setChannel(event.target.value)}
          className="h-[20px] bg-[#07090e] border border-white/15 rounded px-1 text-[10px] text-white/70 outline-none"
          title="Filter by the subsystem that produced the line"
        >
          <option value="all">all channels</option>
          {channels.map((item) => (
            <option key={item} value={item}>
              {item}
            </option>
          ))}
        </select>

        <div className="flex gap-1">
          {levelToggles.map((level) => (
            <button
              key={level}
              type="button"
              title={`Toggle ${level} lines`}
              onClick={() =>
                setLevels((current) => {
                  const next = new Set(current);
                  if (next.has(level)) next.delete(level);
                  else next.add(level);
                  return next;
                })
              }
              className={[
                "h-[20px] px-1.5 rounded text-[9px] font-bold uppercase border",
                levels.has(level)
                  ? "border-white/20 bg-white/10 text-white/75"
                  : "border-transparent text-white/20 line-through",
              ].join(" ")}
            >
              {level}
            </button>
          ))}
        </div>
      </div>

      <div ref={scrollRef} className="flex-1 min-h-0 overflow-auto font-mono text-[11.5px] leading-[1.5]">
        {visible.length === 0 ? (
          <p className="p-3 text-white/30 italic">
            {rows.length === 0
              ? `Nothing written to ${title.toLowerCase()} yet. This buffer only fills when an engine calls push${title === "Output" ? "Output" : "Debug"}.`
              : "No line matches the current filter."}
          </p>
        ) : (
          visible.map((row) => (
            <div key={row.id} className="flex items-start gap-1.5 px-2 py-px border-b border-white/[0.03] hover:bg-white/[0.03]">
              <span className="shrink-0 text-white/20 tabular-nums select-none">{clock(row.at)}</span>
              <Icon name={LEVEL_ICON[row.level]} size={11} className={`mt-[3px] shrink-0 ${LEVEL_TONE[row.level]}`} />
              <span className="shrink-0 text-[10px] text-sky-300/60 uppercase min-w-[64px]" title={row.channel}>
                {row.channel}
              </span>
              <span className={`flex-1 whitespace-pre-wrap break-words ${LEVEL_TONE[row.level]}`}>
                {wrap ? row.text : <span className="whitespace-pre">{row.text}</span>}
              </span>
            </div>
          ))
        )}
      </div>

      <footer className="shrink-0 h-[20px] px-2 flex items-center gap-3 border-t border-white/10 text-[9px] text-white/30">
        <span>Ctrl+F focuses the filter while this panel is focused</span>
        <span className="ml-auto">{wrap ? "wrapped" : "no wrap"}</span>
      </footer>
    </div>
  );
}

function clock(at: number): string {
  const date = new Date(at);
  const hh = String(date.getHours()).padStart(2, "0");
  const mm = String(date.getMinutes()).padStart(2, "0");
  const ss = String(date.getSeconds()).padStart(2, "0");
  return `${hh}:${mm}:${ss}`;
}
