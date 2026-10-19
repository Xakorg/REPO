"use client";

/**
 * Settings.
 *
 * Every control here writes through `updatePreferences`, which persists the
 * whole `StoredProject` to IndexedDB, so a change made here survives a
 * reload rather than living only for the session. There is no client-only
 * shadow copy of a preference anywhere: the store is the single source of
 * truth and this panel only mutates it.
 *
 * The sections are:
 *
 *   Appearance  - the four real palettes declared in `icons.tsx` (`THEMES`),
 *                 each rendered from its own CSS custom properties, so the
 *                 swatch you see is the palette you get.
 *   Editor      - font size, tab size, wrap, minimap, line numbers, the
 *                 preview entry point and the project name.
 *   Keyboard    - the live binding table read back out of the command
 *                 registry, not a hand-maintained copy.
 *   Snapshots   - IndexedDB checkpoints: take, restore, delete.
 *   Storage     - `estimateUsage()` against the real IndexedDB quota plus
 *                 live counts from the engines.
 *   About       - the model, the proxy allow-list, and an honest description
 *                 of where this IDE's boundaries are.
 *
 * Import/export lives at the footer because it is destructive-adjacent: the
 * export is a real JSON download of the workspace and the import replaces
 * the in-memory file map wholesale.
 */

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { AI_MODEL, NETWORK_ALLOW_LIST, useWorkspace } from "@/lib/code/workspace-store";
import { bindingTable } from "@/lib/ide/commands";
import { estimateUsage } from "@/lib/ide/persistence";
import { THEMES, themeById, Icon } from "./icons";
import { formatAgo, formatBytes } from "./panel-utils";

type SectionId = "appearance" | "editor" | "keyboard" | "snapshots" | "storage" | "about";

const SECTIONS: Array<{ id: SectionId; label: string; icon: "palette" | "file-code" | "terminal" | "save" | "source-control" | "info" }> = [
  { id: "appearance", label: "Appearance", icon: "palette" },
  { id: "editor", label: "Editor", icon: "file-code" },
  { id: "keyboard", label: "Keyboard", icon: "terminal" },
  { id: "snapshots", label: "Snapshots", icon: "save" },
  { id: "storage", label: "Storage", icon: "source-control" },
  { id: "about", label: "About", icon: "info" },
];

export function SettingsPanel() {
  const open = useWorkspace((state) => state.settingsOpen);
  const toggle = useWorkspace((state) => state.toggleSettings);
  const [section, setSection] = useState<SectionId>("appearance");

  useEffect(() => {
    if (!open) return undefined;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        toggle(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, toggle]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-40 flex justify-end bg-black/40"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) toggle(false);
      }}
      role="dialog"
      aria-modal="true"
      aria-label="Settings"
    >
      <div className="w-full max-w-[720px] h-full flex flex-col bg-[#0b0e15] border-l border-white/15 shadow-2xl">
        <header className="flex items-center gap-3 h-[46px] px-4 border-b border-white/10">
          <Icon name="settings" size={15} className="text-white/55" />
          <div className="flex-1 min-w-0">
            <h2 className="text-[13.5px] font-bold text-white">Settings</h2>
            <p className="text-[10.5px] text-white/35 -mt-[1px]">
              Stored per account in IndexedDB under the workspace project record.
            </p>
          </div>
          <button
            type="button"
            onClick={() => toggle(false)}
            title="Close settings (Esc)"
            className="h-[24px] w-[24px] grid place-items-center rounded text-white/55 hover:text-white hover:bg-white/10"
          >
            <Icon name="close" size={14} />
          </button>
        </header>

        <div className="flex flex-1 min-h-0">
          <nav className="w-[168px] shrink-0 border-r border-white/10 py-2 overflow-y-auto">
            {SECTIONS.map((entry) => (
              <button
                key={entry.id}
                type="button"
                onClick={() => setSection(entry.id)}
                className={[
                  "flex w-full items-center gap-2 px-3 h-[30px] text-left text-[12.5px]",
                  section === entry.id
                    ? "bg-sky-500/20 text-white border-l-2 border-sky-400"
                    : "text-white/55 hover:text-white hover:bg-white/[0.05] border-l-2 border-transparent",
                ].join(" ")}
              >
                <Icon name={entry.icon} size={13} />
                {entry.label}
              </button>
            ))}
          </nav>

          <section className="flex-1 min-w-0 overflow-y-auto px-5 py-4">
            {section === "appearance" ? <AppearanceSection /> : null}
            {section === "editor" ? <EditorSection /> : null}
            {section === "keyboard" ? <KeyboardSection /> : null}
            {section === "snapshots" ? <SnapshotsSection /> : null}
            {section === "storage" ? <StorageSection /> : null}
            {section === "about" ? <AboutSection /> : null}
          </section>
        </div>

        <footer className="flex items-center gap-2 h-[44px] px-4 border-t border-white/10 bg-black/25">
          <ExportImportControls />
        </footer>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */

function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <div className="flex items-start gap-4 py-2.5 border-b border-white/[0.06] last:border-b-0">
      <div className="w-[190px] shrink-0 pt-[3px]">
        <div className="text-[12.5px] text-white/80">{label}</div>
        {hint ? <div className="text-[10.5px] leading-snug text-white/35 mt-[2px]">{hint}</div> : null}
      </div>
      <div className="flex-1 min-w-0 flex items-center gap-2">{children}</div>
    </div>
  );
}

function Toggle({ checked, onChange, label }: { checked: boolean; onChange: (next: boolean) => void; label: string }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      onClick={() => onChange(!checked)}
      className={[
        "relative h-[18px] w-[34px] rounded-full transition-colors",
        checked ? "bg-sky-500" : "bg-white/15",
      ].join(" ")}
    >
      <span
        className={[
          "absolute top-[2px] h-[14px] w-[14px] rounded-full bg-white transition-all",
          checked ? "left-[18px]" : "left-[2px]",
        ].join(" ")}
      />
    </button>
  );
}

function NumberField({
  value,
  min,
  max,
  onChange,
  suffix,
}: {
  value: number;
  min: number;
  max: number;
  onChange: (next: number) => void;
  suffix?: string;
}) {
  return (
    <div className="inline-flex items-center rounded border border-white/15 bg-white/[0.04] overflow-hidden">
      <button
        type="button"
        onClick={() => onChange(Math.max(min, value - 1))}
        className="w-[24px] h-[24px] text-white/60 hover:text-white hover:bg-white/10"
        aria-label="Decrease"
      >
        -
      </button>
      <span className="w-[44px] text-center text-[12px] font-mono text-white tabular-nums">
        {value}
        {suffix ?? ""}
      </span>
      <button
        type="button"
        onClick={() => onChange(Math.min(max, value + 1))}
        className="w-[24px] h-[24px] text-white/60 hover:text-white hover:bg-white/10"
        aria-label="Increase"
      >
        +
      </button>
    </div>
  );
}

/* ------------------------------------------------------------------ */

function AppearanceSection() {
  const theme = useWorkspace((state) => state.theme);
  const update = useWorkspace((state) => state.updatePreferences);
  const current = themeById(theme);

  return (
    <div>
      <SectionHeading title="Appearance" subtitle="Four palettes ship with the IDE. Each swatch is drawn from that palette's own token colours." />

      <div className="grid grid-cols-2 gap-2 mb-4">
        {Object.values(THEMES).map((entry) => {
          const active = entry.id === theme;
          return (
            <button
              key={entry.id}
              type="button"
              onClick={() => update({ theme: entry.id })}
              className={[
                "rounded-md border p-2.5 text-left transition-colors",
                active ? "border-sky-400 bg-sky-500/10" : "border-white/12 hover:border-white/30 bg-white/[0.03]",
              ].join(" ")}
            >
              <div className="flex items-center gap-2 mb-2">
                <span className="text-[12.5px] font-semibold text-white">{entry.label}</span>
                {active ? <Icon name="check" size={12} className="text-sky-300" /> : null}
                <span className="ml-auto text-[9.5px] uppercase tracking-wide text-white/35">
                  {entry.dark ? "dark" : "light"}
                </span>
              </div>
              <div className="flex gap-1">
                {[entry.variables["--xak-bg"], entry.variables["--xak-bg-panel"], entry.tokens["keyword"] ?? "#c678dd", entry.variables["--xak-text"]].map(
                  (colour, index) => (
                    <span
                      key={index}
                      className="h-[16px] w-[28px] rounded-sm border border-black/40"
                      style={{ background: colour ?? "#000" }}
                    />
                  ),
                )}
              </div>
            </button>
          );
        })}
      </div>

      <Field label="Active palette" hint="Applied to the editor, terminal ANSI colours and panels alike.">
        <span className="text-[12px] font-mono text-white/70">{current.id}</span>
        <span className="text-[11px] text-white/35">
          {Object.keys(current.tokens).length} token colours, {current.ansi.length} ANSI entries
        </span>
      </Field>

      <Field label="Dark or light shell" hint="Toggles between the two defaults; pick a specific palette above for contrast or ocean.">
        <button
          type="button"
          onClick={() => update({ theme: current.dark ? "xakcode-light" : "xakcode-dark" })}
          className="h-[26px] px-3 rounded border border-white/15 text-[12px] text-white/80 hover:text-white hover:bg-white/10"
        >
          Switch to {current.dark ? "light" : "dark"}
        </button>
      </Field>
    </div>
  );
}

function EditorSection() {
  const fontSize = useWorkspace((state) => state.fontSize);
  const tabSize = useWorkspace((state) => state.tabSize);
  const wordWrap = useWorkspace((state) => state.wordWrap);
  const minimap = useWorkspace((state) => state.minimap);
  const lineNumbers = useWorkspace((state) => state.lineNumbers);
  const projectName = useWorkspace((state) => state.projectName);
  const entryPoint = useWorkspace((state) => state.entryPoint);
  const update = useWorkspace((state) => state.updatePreferences);

  return (
    <div>
      <SectionHeading title="Editor" subtitle="Buffer-level preferences. They apply to every open tab immediately." />

      <Field label="Font size" hint="9 to 28 pixels. The editor and terminal share it.">
        <NumberField value={fontSize} min={9} max={28} onChange={(next) => update({ fontSize: next })} suffix="px" />
      </Field>

      <Field label="Tab size" hint="Spaces inserted by the Tab key and the indent guides.">
        <div className="inline-flex rounded border border-white/15 overflow-hidden">
          {[2, 4, 8].map((size) => (
            <button
              key={size}
              type="button"
              onClick={() => update({ tabSize: size })}
              className={[
                "w-[34px] h-[24px] text-[12px] font-mono",
                tabSize === size ? "bg-sky-500/30 text-white" : "text-white/50 hover:bg-white/10",
              ].join(" ")}
            >
              {size}
            </button>
          ))}
        </div>
      </Field>

      <Field label="Word wrap" hint="Wrap long lines instead of scrolling horizontally.">
        <Toggle checked={wordWrap} onChange={(next) => update({ wordWrap: next })} label="Word wrap" />
      </Field>

      <Field label="Minimap" hint="The scroll overview on the right edge of the editor.">
        <Toggle checked={minimap} onChange={(next) => update({ minimap: next })} label="Minimap" />
      </Field>

      <Field label="Line numbers" hint="Absolute line numbers in the gutter.">
        <Toggle checked={lineNumbers} onChange={(next) => update({ lineNumbers: next })} label="Line numbers" />
      </Field>

      <Field label="Project name" hint="Shown in the title bar and used as the export filename.">
        <input
          value={projectName}
          onChange={(event) => update({ name: event.target.value })}
          spellCheck={false}
          className="flex-1 h-[26px] px-2 rounded bg-white/[0.05] border border-white/15 text-[12.5px] text-white outline-none focus:border-sky-400"
        />
      </Field>

      <Field label="Preview entry point" hint="The file the live preview and built-in browser load first.">
        <input
          value={entryPoint}
          onChange={(event) => update({ entryPoint: event.target.value })}
          spellCheck={false}
          className="flex-1 h-[26px] px-2 rounded bg-white/[0.05] border border-white/15 font-mono text-[12px] text-white outline-none focus:border-sky-400"
        />
      </Field>
    </div>
  );
}

function KeyboardSection() {
  const [filter, setFilter] = useState("");
  const table = useMemo(() => bindingTable(), []);
  const rows = useMemo(() => {
    const needle = filter.trim().toLowerCase();
    if (!needle) return table;
    return table.filter(
      (row) =>
        row.title.toLowerCase().includes(needle) ||
        row.category.toLowerCase().includes(needle) ||
        row.binding.toLowerCase().includes(needle),
    );
  }, [table, filter]);

  return (
    <div>
      <SectionHeading title="Keyboard" subtitle="Read straight out of the command registry, so this list cannot drift from what is actually bound." />

      <input
        value={filter}
        onChange={(event) => setFilter(event.target.value)}
        placeholder="Filter by command, category or shortcut"
        className="w-full h-[28px] px-2.5 mb-3 rounded bg-white/[0.05] border border-white/15 text-[12.5px] text-white outline-none focus:border-sky-400 placeholder:text-white/25"
      />

      <div className="rounded border border-white/10 overflow-hidden">
        <div className="grid grid-cols-[1fr_150px_140px] gap-2 px-2.5 py-1.5 bg-white/[0.05] text-[10px] font-black uppercase tracking-wider text-white/40">
          <span>Command</span>
          <span>Category</span>
          <span>Shortcut</span>
        </div>
        <div className="max-h-[46vh] overflow-y-auto divide-y divide-white/[0.05]">
          {rows.length === 0 ? (
            <div className="px-2.5 py-4 text-[12px] text-white/40">No command matches that filter.</div>
          ) : (
            rows.map((row) => (
              <div key={row.id} className="grid grid-cols-[1fr_150px_140px] gap-2 px-2.5 py-[5px] items-center text-[12px]">
                <span className="truncate text-white/80">{row.title}</span>
                <span className="truncate text-white/40">{row.category}</span>
                <span className="font-mono text-[11.5px] text-sky-300/85">{row.binding || "-"}</span>
              </div>
            ))
          )}
        </div>
      </div>
      <p className="mt-2 text-[10.5px] text-white/35">
        {rows.length} of {table.length} commands bound. Bindings are single chords, e.g.{" "}
        <span className="font-mono text-white/55">Ctrl+Shift+P</span>, so every shortcut listed here is reachable
        with one keypress.
      </p>
    </div>
  );
}

function SnapshotsSection() {
  const snapshots = useWorkspace((state) => state.snapshots);
  const takeSnapshot = useWorkspace((state) => state.takeSnapshot);
  const restoreSnapshot = useWorkspace((state) => state.restoreSnapshot);
  const removeSnapshot = useWorkspace((state) => state.removeSnapshot);
  const refreshSnapshots = useWorkspace((state) => state.refreshSnapshots);
  const fileCount = useWorkspace((state) => Object.keys(state.fileMap()).length);
  const [label, setLabel] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    void refreshSnapshots();
  }, [refreshSnapshots]);

  const take = async () => {
    setBusy(true);
    try {
      await takeSnapshot(label.trim() || `snapshot ${new Date().toLocaleTimeString()}`);
      setLabel("");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div>
      <SectionHeading title="Snapshots" subtitle={`A snapshot is a full copy of the ${fileCount}-file workspace written to IndexedDB. Restoring overwrites the current buffers.`} />

      <div className="flex gap-2 mb-3">
        <input
          value={label}
          onChange={(event) => setLabel(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") void take();
          }}
          placeholder="Snapshot label"
          className="flex-1 h-[28px] px-2.5 rounded bg-white/[0.05] border border-white/15 text-[12.5px] text-white outline-none focus:border-sky-400 placeholder:text-white/25"
        />
        <button
          type="button"
          onClick={() => void take()}
          disabled={busy}
          className="h-[28px] px-3 rounded bg-sky-500/85 hover:bg-sky-500 text-white text-[12px] font-semibold disabled:opacity-50"
        >
          Take snapshot
        </button>
      </div>

      <div className="rounded border border-white/10 divide-y divide-white/[0.05]">
        {snapshots.length === 0 ? (
          <div className="px-3 py-5 text-center">
            <p className="text-[12.5px] text-white/55">No snapshots yet.</p>
            <p className="text-[11px] text-white/30 mt-1">Take one before a big refactor so you can walk it back.</p>
          </div>
        ) : (
          snapshots
            .slice()
            .sort((a, b) => b.createdAt - a.createdAt)
            .map((snapshot) => (
              <div key={snapshot.id} className="flex items-center gap-3 px-3 py-2">
                <div className="flex-1 min-w-0">
                  <div className="text-[12.5px] text-white/85 truncate">{snapshot.label}</div>
                  <div className="text-[10.5px] text-white/35">
                    {Object.keys(snapshot.files).length} files - {formatAgo(snapshot.createdAt)}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => void restoreSnapshot(snapshot.id)}
                  className="h-[24px] px-2 rounded border border-white/15 text-[11.5px] text-white/75 hover:text-white hover:bg-white/10"
                >
                  Restore
                </button>
                <button
                  type="button"
                  onClick={() => void removeSnapshot(snapshot.id)}
                  className="h-[24px] w-[24px] grid place-items-center rounded text-white/45 hover:text-red-300 hover:bg-red-500/15"
                  title="Delete snapshot"
                >
                  <Icon name="trash" size={13} />
                </button>
              </div>
            ))
        )}
      </div>
    </div>
  );
}

function StorageSection() {
  const fs = useWorkspace((state) => state.fs);
  const git = useWorkspace((state) => state.git);
  const chats = useWorkspace((state) => state.chats);
  const mcpServers = useWorkspace((state) => state.mcpServers);
  const revision = useWorkspace((state) => state.revision);
  const lastSavedAt = useWorkspace((state) => state.lastSavedAt);
  const dirty = useWorkspace((state) => state.dirty);
  const [usage, setUsage] = useState<{ usage: number; quota: number; projects: number } | null>(null);

  useEffect(() => {
    let alive = true;
    void estimateUsage()
      .then((value) => {
        if (alive) setUsage(value);
      })
      .catch(() => {
        /* Firefox can refuse quota estimation; the section degrades to counts. */
      });
    return () => {
      alive = false;
    };
  }, []);

  const nodes = fs.list();
  const files = nodes.filter((node) => node.kind === "file").length;
  const dirs = nodes.filter((node) => node.kind === "dir").length;
  const bytes = nodes.reduce((total, node) => total + (node.kind === "file" ? (fs.readFile(node.path)?.length ?? 0) : 0), 0);

  const rows: Array<{ label: string; value: string }> = [
    { label: "Workspace files", value: `${files} files in ${dirs} folders` },
    { label: "Workspace bytes", value: formatBytes(bytes) },
    { label: "Git objects", value: `${git.objectCount()} (${git.isInitialized ? git.branch : "no repository"})` },
    { label: "Chat sessions", value: `${chats.length} (${chats.filter((chat) => chat.pinned).length} pinned, ${chats.filter((chat) => chat.archived).length} archived)` },
    { label: "MCP servers", value: `${mcpServers.length} configured` },
    { label: "Workspace revision", value: `#${revision} - ${dirty ? "unsaved buffer changes" : lastSavedAt ? `saved ${formatAgo(lastSavedAt)}` : "clean"}` },
    { label: "IndexedDB", value: usage ? `${formatBytes(usage.usage)} of ${formatBytes(usage.quota)} (${((usage.usage / usage.quota) * 100).toFixed(2)}%)` : "quota unavailable in this browser" },
    { label: "Project records", value: usage ? String(usage.projects) : "unknown" },
  ];

  return (
    <div>
      <SectionHeading title="Storage" subtitle="Everything the IDE keeps is in this browser: IndexedDB for files, git objects, chats and settings." />
      <div className="rounded border border-white/10 divide-y divide-white/[0.05]">
        {rows.map((row) => (
          <div key={row.label} className="flex items-center gap-3 px-3 py-2">
            <span className="w-[170px] shrink-0 text-[12px] text-white/45">{row.label}</span>
            <span className="flex-1 min-w-0 font-mono text-[12px] text-white/85 truncate">{row.value}</span>
          </div>
        ))}
      </div>
      <p className="mt-3 text-[11px] leading-relaxed text-white/40">
        Clearing site data for this origin deletes the workspace, the git object store, every chat and every
        snapshot. Take an export first if any of it matters.
      </p>
    </div>
  );
}

function AboutSection() {
  const mcpServers = useWorkspace((state) => state.mcpServers);
  const mode = useWorkspace((state) => state.mode);

  return (
    <div>
      <SectionHeading title="About" subtitle="What is real, what is local, and where the network is involved." />

      <div className="space-y-3 text-[12.5px] leading-relaxed text-white/65">
        <p>
          <span className="text-white/90 font-semibold">AI.</span> Completions, chat and agent turns are sent to{" "}
          <span className="font-mono text-sky-300/90">{AI_MODEL}</span> through <code className="font-mono text-white/80">/api/code/ai</code>,
          which reads <code className="font-mono text-white/80">GEMINI_API_KEY</code> from the server environment. The key never
          reaches the browser. The active chat mode is <span className="text-white/90 font-semibold">{mode}</span>.
        </p>
        <p>
          <span className="text-white/90 font-semibold">Network allow-list.</span> The preview proxy refuses any host that is not
          on this list, and additionally refuses private, loopback and link-local addresses after resolving them:
        </p>
        <ul className="ml-4 space-y-[3px] font-mono text-[11.5px] text-white/55">
          {NETWORK_ALLOW_LIST.map((host) => (
            <li key={host}>- {host}</li>
          ))}
        </ul>
        <p>
          <span className="text-white/90 font-semibold">Shell.</span> The terminal runs an in-browser shell over the virtual
          workspace filesystem. It is a real parser with pipes, redirection, globbing and heredocs, but it is not your
          operating system shell and it cannot reach host paths.
        </p>
        <p>
          <span className="text-white/90 font-semibold">Preview.</span> The preview and the built-in browser render inside a
          sandboxed <code className="font-mono text-white/80">iframe</code> with <code className="font-mono text-white/80">srcdoc</code> and
          no <code className="font-mono text-white/80">allow-same-origin</code>, so scripts run in an opaque origin that cannot read
          this page. Network access from inside that frame is proxied through <code className="font-mono text-white/80">/api/code/proxy</code>.
        </p>
        <p>
          <span className="text-white/90 font-semibold">MCP.</span> {mcpServers.length} server(s) configured. stdio servers are spawned
          by <code className="font-mono text-white/80">/api/code/mcp</code> with <code className="font-mono text-white/80">child_process</code> and speak
          JSON-RPC 2.0 over stdin/stdout; HTTP and SSE servers are contacted directly.
        </p>
        <p>
          <span className="text-white/90 font-semibold">Source control.</span> Commits are computed in the browser: SHA-1 over the
          canonical git object format via WebCrypto, a real index, and objects persisted in IndexedDB. No host{" "}
          <code className="font-mono text-white/80">git</code> binary is invoked.
        </p>
      </div>
    </div>
  );
}

function SectionHeading({ title, subtitle }: { title: string; subtitle: string }) {
  return (
    <div className="mb-3 pb-2 border-b border-white/10">
      <h3 className="text-[14px] font-bold text-white">{title}</h3>
      <p className="text-[11.5px] text-white/40 mt-[2px]">{subtitle}</p>
    </div>
  );
}

function ExportImportControls() {
  const exportWorkspace = useWorkspace((state) => state.exportWorkspace);
  const importWorkspace = useWorkspace((state) => state.importWorkspace);
  const projectName = useWorkspace((state) => state.projectName);
  const pushOutput = useWorkspace((state) => state.pushOutput);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const [busy, setBusy] = useState(false);

  const doExport = () => {
    const text = exportWorkspace();
    const blob = new Blob([text], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `${projectName || "workspace"}.xakcode.json`;
    anchor.click();
    URL.revokeObjectURL(url);
    pushOutput("ide", "success", `Exported ${text.length} bytes.`);
  };

  const doImport = async (file: File | undefined) => {
    if (!file) return;
    setBusy(true);
    try {
      const text = await file.text();
      await importWorkspace(text);
      pushOutput("ide", "success", `Imported ${file.name}.`);
    } catch (error) {
      pushOutput("ide", "error", `Import failed: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <input
        ref={fileRef}
        type="file"
        accept="application/json,.json"
        className="hidden"
        onChange={(event) => {
          void doImport(event.target.files?.[0]);
          event.target.value = "";
        }}
      />
      <button
        type="button"
        onClick={doExport}
        className="h-[28px] px-3 rounded border border-white/15 text-[12px] text-white/80 hover:text-white hover:bg-white/10"
      >
        Export workspace
      </button>
      <button
        type="button"
        onClick={() => fileRef.current?.click()}
        disabled={busy}
        className="h-[28px] px-3 rounded border border-white/15 text-[12px] text-white/80 hover:text-white hover:bg-white/10 disabled:opacity-50"
      >
        {busy ? "Importing..." : "Import workspace"}
      </button>
      <span className="ml-auto text-[11px] text-white/35">
        Export writes a single JSON file with every buffer, git object reference and setting.
      </span>
    </>
  );
}
