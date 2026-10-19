"use client";

/**
 * AI mode switcher.
 *
 * The nine modes are not cosmetic labels. Each one carries a real system prompt,
 * a real tool policy (read/write/delete/shell/commit/MCP) and a real agent
 * budget, all defined in `src/lib/code/ai-modes.ts` and read by the request
 * builder when the message is sent. Switching mode therefore changes:
 *
 *   - the `systemPrompt` the provider receives,
 *   - which of the workspace files get attached (none, the active file, the
 *     current selection, or a project summary),
 *   - which tools the agent loop is permitted to invoke,
 *   - the max step budget the agent gets before it is stopped,
 *   - the composer's placeholder and the quick actions offered in the palette.
 *
 * The switcher renders that contract back to the user, because a policy you
 * cannot read is a policy you cannot trust. `policySentence` is the same
 * sentence that is appended to the system prompt, so what the panel says and
 * what the model is told are the same string.
 */

import { useEffect, useRef } from "react";
import { AI_MODE_ORDER, getMode, policySentence, type AiModeId } from "@/lib/code/ai-modes";
import { useWorkspace } from "@/lib/code/workspace-store";
import { Icon } from "./icons";

const ATTACHMENT_LABEL: Record<string, string> = {
  none: "prose only, no file contents",
  active: "the active file is attached",
  selection: "the active file plus your selection is attached",
  all: "every workspace file is attached",
  "project-summary": "a project summary is attached",
};

export interface AiModeSwitcherProps {
  value: AiModeId;
  onChange: (mode: AiModeId) => void;
  compact?: boolean;
  /** Hides the policy footer when the switcher sits in a narrow rail. */
  showPolicy?: boolean;
}

export function AiModeSwitcher({ value, onChange, compact = false, showPolicy = true }: AiModeSwitcherProps) {
  const setMode = useWorkspace((state) => state.setMode);
  const agentRun = useWorkspace((state) => state.agentRun);
  const ref = useRef<HTMLDivElement | null>(null);

  const mode = getMode(value);

  // Keep the selected chip in view when the mode changes from a keybinding.
  useEffect(() => {
    const active = ref.current?.querySelector<HTMLElement>('[data-active="true"]');
    active?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [value]);

  const select = (id: AiModeId) => {
    if (id === value) return;
    setMode(id);
    onChange(id);
  };

  if (compact) {
    return (
      <div className="flex flex-col gap-0.5" role="tablist" aria-label="AI mode">
        {AI_MODE_ORDER.map((id) => {
          const item = getMode(id);
          const active = id === value;
          return (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={active}
              data-active={active}
              title={`${item.label} - ${item.tagline}`}
              onClick={() => select(id)}
              className={[
                "w-full h-[26px] rounded text-[10px] font-bold uppercase tracking-wide transition-colors",
                active ? "bg-sky-500/25 text-sky-200 border border-sky-500/50" : "text-white/40 hover:text-white/80 hover:bg-white/5 border border-transparent",
              ].join(" ")}
            >
              {item.label}
            </button>
          );
        })}
      </div>
    );
  }

  return (
    <div ref={ref} className="flex flex-col gap-2">
      <div className="flex flex-wrap gap-1" role="tablist" aria-label="AI mode">
        {AI_MODE_ORDER.map((id) => {
          const item = getMode(id);
          const active = id === value;
          const running = agentRun?.status === "running" && active;
          return (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={active}
              data-active={active}
              title={`${item.label}: ${item.tagline}`}
              onClick={() => select(id)}
              className={[
                "h-[24px] px-2 rounded-full text-[11px] font-semibold transition-colors",
                active
                  ? "bg-sky-500/25 text-sky-100 border border-sky-400/60 shadow-[0_0_0_1px_rgba(56,189,248,0.25)]"
                  : "bg-white/5 text-white/45 border border-white/10 hover:bg-white/10 hover:text-white/80",
              ].join(" ")}
            >
              {item.label}
              {running ? <span className="ml-1 inline-block h-1.5 w-1.5 rounded-full bg-sky-300 animate-pulse align-middle" /> : null}
            </button>
          );
        })}
      </div>

      <div className="rounded border border-white/10 bg-black/25 p-2 space-y-1.5">
        <div className="flex items-baseline gap-2">
          <span className="text-[11px] font-bold text-white">{mode.label}</span>
          <span className="text-[11px] text-white/45">{mode.tagline}</span>
        </div>

        {showPolicy ? (
          <p className="text-[11px] leading-snug text-white/55">{policySentence(mode)}</p>
        ) : null}

        <div className="grid grid-cols-2 gap-x-3 gap-y-1 text-[10px]">
          <PolicyFlag label="context" on={mode.tools.attachesFiles !== "none"} detail={ATTACHMENT_LABEL[mode.tools.attachesFiles]} />
          <PolicyFlag label="shell" on={mode.tools.canRunShell} detail={mode.tools.canRunShell ? "sandbox shell allowed" : "no shell"} />
          <PolicyFlag label="write files" on={mode.tools.canWrite} detail={mode.tools.canWrite ? "edits are returned as patches" : "read only"} />
          <PolicyFlag label="MCP tools" on={mode.tools.canCallMcp} detail={mode.tools.canCallMcp ? "discovered tools callable" : "MCP disabled"} />
          <PolicyFlag label="commit" on={mode.tools.canCommit} detail={mode.tools.canCommit ? "may stage and commit" : "no commits"} />
          <PolicyFlag
            label="budget"
            on
            detail={`${mode.budget.maxSteps} steps, ${mode.budget.maxShellCommands} shell commands, ${Math.round(mode.budget.maxDurationMs / 1000)}s ceiling`}
          />
        </div>

        {mode.quickActions.length ? (
          <div className="pt-1 border-t border-white/8 flex flex-wrap gap-1">
            {mode.quickActions.map((action) => (
              <span
                key={action}
                title="Suggested in the command palette for this mode"
                className="text-[10px] px-1.5 py-0.5 rounded bg-white/5 text-white/45"
              >
                {action}
              </span>
            ))}
          </div>
        ) : null}
      </div>
    </div>
  );
}

function PolicyFlag({ label, on, detail }: { label: string; on: boolean; detail: string }) {
  return (
    <div className="flex items-start gap-1" title={detail}>
      <span className={on ? "text-emerald-400 shrink-0" : "text-white/25 shrink-0"}>
        <Icon name={on ? "check" : "close"} size={11} />
      </span>
      <span className={on ? "text-white/70" : "text-white/30"}>{label}</span>
    </div>
  );
}
