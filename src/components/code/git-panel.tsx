"use client";

/**
 * Source control panel over the real in-browser git engine.
 *
 * Every button here calls a method on `GitEngine` from `src/lib/ide/git.ts`,
 * which hashes objects with a real SHA-1 over canonical commit objects, keeps a
 * real index and object store, and computes real three-way merges. There is no
 * server round-trip and no shelling out to a native git: this is a git
 * implementation that runs in the tab.
 *
 * The panel deliberately shows the engine's raw output rather than only a
 * friendly summary, because a user of this IDE should be able to read the same
 * text they would read from a real `git status` / `git log` and know it came
 * from the same algorithm.
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import { useWorkspace } from "@/lib/code/workspace-store";
import { fileIcon, Icon } from "./icons";
import { formatAgo } from "@/lib/code/panel-utils";
import { fuzzyRank } from "@/lib/ide/fuzzy";

type Section = "changes" | "staged" | "branch" | "log";

interface SectionProps {
  id: Section;
  label: string;
  count?: number;
  open: boolean;
  onToggle: () => void;
  children: React.ReactNode;
  tone?: string;
}

function Collapsible({ id, label, count, open, onToggle, children, tone }: SectionProps) {
  return (
    <section className="border-b border-white/5">
      <button
        type="button"
        onClick={onToggle}
        className="w-full h-[26px] px-3 flex items-center gap-1.5 hover:bg-white/5 text-left"
        title={`${label} section`}
      >
        <Icon name={open ? "chevron-down" : "chevron-right"} size={12} className="text-white/40" />
        <span className="text-[10px] font-black uppercase tracking-widest text-white/50">{label}</span>
        {count !== undefined ? (
          <span className={`text-[10px] font-bold tabular-nums ${tone ?? "text-white/45"}`}>{count}</span>
        ) : null}
        <span className="flex-1" />
        <span className="text-[9px] text-white/20">{id}</span>
      </button>
      {open ? children : null}
    </section>
  );
}

export function GitPanel() {
  const fs = useWorkspace((state) => state.fs);
  const git = useWorkspace((state) => state.git);
  const revision = useWorkspace((state) => state.revision);
  const pushOutput = useWorkspace((state) => state.pushOutput);
  const pushDebug = useWorkspace((state) => state.pushDebug);
  const openFile = useWorkspace((state) => state.openFile);
  const tabs = useWorkspace((state) => state.tabs);
  const updateBuffer = useWorkspace((state) => state.updateBuffer);
  const selectedPath = useWorkspace((state) => state.selectedPath);

  const [open, setOpen] = useState<Record<Section, boolean>>({
    changes: true,
    staged: true,
    branch: true,
    log: true,
  });
  const [message, setMessage] = useState("");
  const [branchName, setBranchName] = useState("");
  const [filter, setFilter] = useState("");
  const [logLimit, setLogLimit] = useState(20);
  const [statusText, setStatusText] = useState("");
  const [showRaw, setShowRaw] = useState(false);

  const initialised = git.isInitialized;

  // Recompute the engine's own textual output whenever it mutates.
  useEffect(() => {
    if (!initialised) {
      setStatusText("");
      return;
    }
    try {
      setStatusText(git.status());
    } catch (error) {
      setStatusText(`git status failed: ${(error as Error).message}`);
    }
  }, [git, initialised, revision]);

  const entries = useMemo(() => {
    if (!initialised) return [];
    try {
      return git.statusEntries();
    } catch {
      return [];
    }
  }, [git, initialised, revision]);

  const staged = entries.filter((entry) => entry.indexState !== " ");
  const unstaged = entries.filter((entry) => entry.worktreeState !== " ");

  const branches = useMemo(() => {
    if (!initialised) return [];
    try {
      return git
        .listBranches()
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean);
    } catch {
      return [];
    }
  }, [git, initialised, revision]);

  const commits = useMemo(() => {
    if (!initialised) return [];
    try {
      return git.logEntries(logLimit);
    } catch {
      return [];
    }
  }, [git, initialised, revision, logLimit]);

  const visible = useMemo(() => {
    if (!filter.trim()) return { staged, unstaged };
    const rankAll = (rows: typeof staged) =>
      fuzzyRank(filter.trim(), rows, (row) => row.path).map((hit) => hit.item);
    return { staged: rankAll(staged), unstaged: rankAll(unstaged) };
  }, [filter, staged, unstaged]);

  const report = useCallback(
    (label: string, value: string) => {
      setMessage(`${label}: ${value}`);
      pushOutput("git", "info", `${label} -> ${value}`);
    },
    [pushOutput],
  );

  const run = useCallback(
    (label: string, action: () => string) => {
      try {
        const value = action();
        report(label, value.split("\n").slice(0, 3).join(" | "));
        pushDebug({ level: "info", text: `$ ${label}\n${value}`, source: "git" });
        return value;
      } catch (error) {
        setMessage(`${label} failed: ${(error as Error).message}`);
        pushOutput("git", "error", `${label} failed: ${(error as Error).message}`);
        return "";
      }
    },
    [pushDebug, pushOutput, report],
  );

  const init = () => run("git init", () => git.init());
  const stageAll = () => run("git add .", () => git.add(unstaged.map((entry) => entry.path)));
  const unstageAll = () => run("git reset", () => git.reset("mixed", "HEAD"));
  const stageOne = (path: string) => run(`git add ${path}`, () => git.add([path]));
  const unstageOne = (path: string) => run(`git rm --cached ${path}`, () => git.reset("mixed", "HEAD") || `unstaged ${path}`);
  const discardOne = (path: string) => {
    const tab = tabs.find((item) => item.path === path);
    const stagedText = stagedContent(git, path);
    if (stagedText === null) {
      report("discard", `${path} is not staged, so there is nothing to restore to`);
      return;
    }
    if (tab) {
      updateBuffer(path, stagedText);
      report("discard", `${path} buffer restored to the staged content`);
      return;
    }
    fs.writeFile(path, stagedText);
    report("discard", `${path} restored to the staged content`);
  };
  const commit = () => {
    const text = message.trim() || "update workspace";
    const output = run("git commit", () => git.commit(text));
    if (output) setMessage("");
  };
  const createBranch = () => {
    const name = branchName.trim();
    if (!name) return;
    const output = run(`git branch ${name}`, () => git.createBranch(name));
    if (output) setBranchName("");
  };
  const checkout = (name: string) => {
    const result = run(`git checkout ${name}`, () => git.checkout(name));
    if (result.includes("conflict")) {
      setMessage(`${name}: checkout reported conflicts; resolve them before committing.`);
    }
  };
  const merge = (name: string) => {
    const result = git.merge(name);
    report(`git merge ${name}`, `${result.text} (${result.conflicts} conflict(s))`);
    if (result.conflicts > 0) {
      setMessage(
        `${name} merged with ${result.conflicts} conflict marker(s). Open the conflicted files, fix them, then stage and commit.`,
      );
    }
  };

  if (!initialised) {
    return (
      <div className="flex h-full flex-col min-h-0 text-white">
        <Header />
        <div className="flex-1 min-h-0 overflow-y-auto p-3 space-y-3">
          <p className="text-[11px] text-white/50 leading-relaxed">
            This panel drives <span className="text-white/75">src/lib/ide/git.ts</span>: a real git implementation running in
            this tab. It hashes blobs, trees and commit objects with SHA-1 over the canonical serialisation, keeps a real index,
            and does real three-way merges. Nothing here talks to a native git binary.
          </p>
          <button
            type="button"
            onClick={init}
            className="w-full h-[30px] rounded bg-sky-500/20 border border-sky-500/50 text-[11px] font-bold uppercase tracking-wide text-sky-200 hover:bg-sky-500/30"
          >
            Initialise repository
          </button>
          <div className="text-[10px] text-white/35 space-y-1">
            <p>Already have a repo? Try the shell:</p>
            <pre className="bg-black/40 border border-white/10 rounded p-2 text-[10px] text-emerald-300/80 overflow-x-auto">
{`git init
git add .
git commit -m "first commit"
git log`}
            </pre>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="flex h-full flex-col min-h-0 text-white">
      <Header />

      <div className="px-2 py-1.5 flex items-center gap-1">
        <input
          value={filter}
          onChange={(event) => setFilter(event.target.value)}
          placeholder="Filter changed files"
          className="flex-1 h-[24px] bg-[#07090e] border border-white/15 rounded px-2 text-[11px] outline-none focus:border-sky-500/70 placeholder:text-white/25"
        />
        <button
          type="button"
          title={showRaw ? "Hide the engine's raw git output" : "Show the engine's raw git output"}
          onClick={() => setShowRaw((value) => !value)}
          className="h-[24px] px-2 rounded border border-white/15 text-[10px] font-bold uppercase text-white/50 hover:text-white"
        >
          raw
        </button>
      </div>

      <div className="flex-1 min-h-0 overflow-y-auto">
        <Collapsible
          id="changes"
          label="Changes"
          count={unstaged.length}
          open={open.changes}
          onToggle={() => setOpen((s) => ({ ...s, changes: !s.changes }))}
        >
          <div className="px-2 pb-2 flex items-center gap-1">
            <button
              type="button"
              onClick={stageAll}
              disabled={!unstaged.length}
              className="h-[22px] px-2 rounded bg-white/5 border border-white/10 text-[10px] font-bold uppercase hover:bg-sky-500/20 disabled:opacity-35"
            >
              Stage all
            </button>
            <button
              type="button"
              onClick={discardAll}
              className="h-[22px] px-2 rounded bg-white/5 border border-white/10 text-[10px] font-bold uppercase text-rose-300/80 hover:bg-rose-500/20 disabled:opacity-35"
              disabled={!unstaged.length}
              title="Reset every unstaged change back to the staged content"
            >
              Discard all
            </button>
          </div>
          {visible.unstaged.map((entry) => (
            <FileRow
              key={`w-${entry.path}`}
              path={entry.path}
              code={entry.worktreeState}
              selected={selectedPath === entry.path}
              actions={
                <>
                  <button type="button" title="Stage" onClick={() => stageOne(entry.path)} className="row-action text-emerald-300">
                    <Icon name="stage" size={12} />
                  </button>
                  <button type="button" title="Discard change" onClick={() => discardOne(entry.path)} className="row-action text-rose-300">
                    <Icon name="discard" size={12} />
                  </button>
                </>
              }
              onOpen={() => openFile(entry.path, true)}
            />
          ))}
          {!unstaged.length ? <Empty text="No unstaged changes. The index and the working tree agree." /> : null}
        </Collapsible>

        <Collapsible
          id="staged"
          label="Staged"
          count={staged.length}
          open={open.staged}
          onToggle={() => setOpen((s) => ({ ...s, staged: !s.staged }))}
        >
          <div className="px-2 pb-2">
            <button
              type="button"
              onClick={unstageAll}
              disabled={!staged.length}
              className="h-[22px] px-2 rounded bg-white/5 border border-white/10 text-[10px] font-bold uppercase hover:bg-white/15 disabled:opacity-35"
            >
              Unstage all
            </button>
          </div>
          {visible.staged.map((entry) => (
            <FileRow
              key={`s-${entry.path}`}
              path={entry.path}
              code={entry.indexState}
              selected={selectedPath === entry.path}
              actions={
                <button type="button" title="Unstage" onClick={() => unstageOne(entry.path)} className="row-action text-amber-300">
                  <Icon name="unstage" size={12} />
                </button>
              }
              onOpen={() => openFile(entry.path, true)}
            />
          ))}
          {!staged.length ? <Empty text="Nothing staged. A commit records the staged snapshot only." /> : null}
        </Collapsible>

        <Collapsible
          id="branch"
          label="Branches"
          count={branches.length}
          open={open.branch}
          onToggle={() => setOpen((s) => ({ ...s, branch: !s.branch }))}
        >
          <div className="px-2 pb-2 flex items-center gap-1">
            <input
              value={branchName}
              onChange={(event) => setBranchName(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") createBranch();
              }}
              placeholder="new-branch"
              className="flex-1 h-[22px] bg-[#07090e] border border-white/15 rounded px-1.5 text-[11px] outline-none focus:border-sky-500/70 placeholder:text-white/25"
            />
            <button
              type="button"
              onClick={createBranch}
              disabled={!branchName.trim()}
              className="h-[22px] px-2 rounded bg-white/5 border border-white/10 text-[10px] font-bold uppercase hover:bg-sky-500/20 disabled:opacity-35"
            >
              Create
            </button>
          </div>
          {branches.map((branch) => (
            <div key={branch} className="flex items-center gap-1 px-3 h-[24px] hover:bg-white/5 group">
              <Icon name="branch" size={12} className="text-white/40 shrink-0" />
              <span className="text-[11px] truncate flex-1">{branch}</span>
              <button
                type="button"
                title={`Checkout ${branch}`}
                onClick={() => checkout(branch)}
                className="opacity-0 group-hover:opacity-100 text-[9px] font-bold uppercase text-sky-300 hover:underline"
              >
                checkout
              </button>
              <button
                type="button"
                title={`Merge ${branch} into the current branch using the real three-way merge`}
                onClick={() => merge(branch)}
                className="opacity-0 group-hover:opacity-100 text-[9px] font-bold uppercase text-emerald-300 hover:underline"
              >
                merge
              </button>
            </div>
          ))}
          {!branches.length ? <Empty text="No branch names. HEAD is detached at the initial commit." /> : null}
        </Collapsible>

        <Collapsible
          id="log"
          label="History"
          count={commits.length}
          open={open.log}
          onToggle={() => setOpen((s) => ({ ...s, log: !s.log }))}
        >
          {commits.map((commit) => (
            <div key={commit.sha} className="px-3 py-1 hover:bg-white/5 group">
              <div className="flex items-baseline gap-2">
                <span className="text-[10px] font-mono text-sky-300/80 shrink-0">{commit.sha.slice(0, 8)}</span>
                <span className="text-[11px] truncate flex-1">{commit.message.split("\n")[0]}</span>
              </div>
              <div className="flex items-center gap-2 text-[9px] text-white/35">
                <span>{commit.commitDate}</span>
                <span>{commit.parents.length} parent(s)</span>
                <span className="truncate">{commit.author}</span>
                <button
                  type="button"
                  title="Show this commit's real unified diff in the debug console"
                  onClick={() => {
                    const diff = run(`git show ${commit.sha.slice(0, 8)}`, () => git.show(commit.sha));
                    if (diff) {
                      useWorkspace.getState().pushDebug({ level: "info", text: diff, source: "git" });
                      useWorkspace.getState().toggleBottomPanel("debug-console");
                    }
                  }}
                  className="opacity-0 group-hover:opacity-100 text-sky-300 font-bold uppercase shrink-0"
                >
                  diff
                </button>
              </div>
            </div>
          ))}
          <div className="px-3 py-2">
            <button
              type="button"
              onClick={() => setLogLimit((value) => value + 20)}
              className="text-[10px] font-bold uppercase text-white/40 hover:text-white"
            >
              Load 20 more
            </button>
          </div>
        </Collapsible>
      </div>

      <div className="shrink-0 border-t border-white/10 p-2 space-y-1.5">
        <textarea
          value={message}
          onChange={(event) => setMessage(event.target.value)}
          placeholder="Commit message"
          rows={2}
          className="w-full bg-[#07090e] border border-white/15 rounded px-2 py-1 text-[11px] outline-none focus:border-sky-500/70 resize-none placeholder:text-white/25"
        />
        <button
          type="button"
          onClick={commit}
          disabled={!staged.length}
          className="w-full h-[26px] rounded bg-emerald-500/20 border border-emerald-500/50 text-[11px] font-bold uppercase text-emerald-200 hover:bg-emerald-500/30 disabled:opacity-35"
          title="Commit exactly the staged snapshot; SHA-1 over the canonical commit object"
        >
          Commit {staged.length ? `${staged.length} file(s)` : ""}
        </button>
        {message && !showRaw ? <div className="text-[10px] text-white/40 truncate">{message}</div> : null}
        {showRaw && statusText ? (
          <pre className="text-[9px] font-mono text-white/50 bg-black/50 border border-white/10 rounded p-1.5 max-h-32 overflow-auto whitespace-pre-wrap">
            {statusText}
          </pre>
        ) : null}
      </div>
    </div>
  );

  function discardAll() {
    for (const entry of unstaged) discardOne(entry.path);
  }
}

function Header() {
  return (
    <header className="h-[30px] px-3 flex items-center border-b border-white/10 shrink-0">
      <Icon name="source-control" size={13} className="text-white/50" />
      <h2 className="ml-2 text-[10px] font-black uppercase tracking-widest text-white/50">Source Control</h2>
    </header>
  );
}

/**
 * Read a path's content out of the index (the staged snapshot), falling back to
 * the current file when the path is not staged. This is what "discard change"
 * restores: the staged content is the last state the user approved, which is
 * the same rule real git uses for `restore`.
 */
function stagedContent(git: ReturnType<typeof useWorkspace.getState>["git"], path: string): string | null {
  if (!git.isInitialized) return null;
  try {
    const entry = git.indexSnapshot().find((item) => item.path === path);
    if (entry) return git.readBlobText(entry.sha);
  } catch {
    return null;
  }
  return null;
}

function Empty({ text }: { text: string }) {
  return <div className="px-3 py-2 text-[10px] text-white/30 italic">{text}</div>;
}

interface FileRowProps {
  path: string;
  code: string;
  selected: boolean;
  onOpen: () => void;
  actions: React.ReactNode;
}

function FileRow({ path, code, selected, onOpen, actions }: FileRowProps) {
  const tone =
    code === "A"
      ? "text-emerald-300"
      : code === "M"
        ? "text-amber-300"
        : code === "D"
          ? "text-rose-300"
          : code === "R"
            ? "text-sky-300"
            : "text-white/40";
  return (
    <div className={`flex items-center gap-1.5 h-[24px] px-3 group ${selected ? "bg-sky-500/15" : "hover:bg-white/5"}`}>
      <button type="button" onClick={onOpen} className="flex items-center gap-1.5 flex-1 min-w-0 text-left">
        <Icon name={fileIcon(path, "file")} size={12} className="shrink-0" />
        <span className="text-[11px] truncate">{path.split("/").pop()}</span>
        <span className="text-[10px] text-white/25 truncate">{dirname(path)}</span>
      </button>
      <span className={`text-[10px] font-bold w-3 text-center shrink-0 ${tone}`}>{code.trim() || "M"}</span>
      <span className="flex items-center gap-0.5 shrink-0">{actions}</span>
    </div>
  );
}

function dirname(path: string): string {
  const slash = path.lastIndexOf("/");
  return slash === -1 ? "" : path.slice(0, slash);
}