/**
 * @fileOverview Virtual filesystem for the Xakcode in-browser workspace.
 *
 * This is a genuine tree structure held in memory and persisted to IndexedDB.
 * Every file in the workspace is a node; folders are explicit nodes so empty
 * folders survive a reload. Path semantics are POSIX-style: always forward
 * slashes, always normalised, never a leading slash in stored keys.
 */

export type VNodeKind = "file" | "dir";

export interface VNode {
  kind: VNodeKind;
  /** Path relative to workspace root, e.g. "src/lib/shell.ts". Root is "". */
  path: string;
  name: string;
  /** Present only for files. */
  content?: string;
  /** Present only for directories. */
  children?: string[];
  createdAt: number;
  updatedAt: number;
}

/**
 * Alias kept because the workspace store refers to nodes as `VfsNode`. Both
 * names refer to the same interface; there is only one node shape.
 */
export type VfsNode = VNode;

export interface VFileStat {
  path: string;
  size: number;
  lines: number;
  createdAt: number;
  updatedAt: number;
}

/** Normalise an arbitrary user-supplied path into a canonical workspace path. */
export function normalizePath(input: string, cwd = ""): string {
  const raw = String(input ?? "");
  const absolute = raw.startsWith("/");
  const base = absolute ? [] : cwd.split("/").filter(Boolean);
  const out: string[] = [];
  for (const part of raw.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") {
      if (out.length) out.pop();
      continue;
    }
    out.push(part);
  }
  const joined = out.join("/");
  return absolute ? joined : [...base, joined].filter(Boolean).join("/");
}

export function dirnameOf(path: string): string {
  const parts = path.split("/").filter(Boolean);
  parts.pop();
  return parts.join("/");
}

export function basenameOf(path: string): string {
  const parts = path.split("/").filter(Boolean);
  return parts[parts.length - 1] ?? "";
}

export function extnameOf(path: string): string {
  const base = basenameOf(path);
  const dot = base.lastIndexOf(".");
  if (dot <= 0) return "";
  return base.slice(dot + 1).toLowerCase();
}

export function joinPath(...segments: string[]): string {
  return normalizePath(segments.filter(Boolean).join("/"));
}

export class VirtualFS {
  private nodes = new Map<string, VNode>();
  private listeners = new Set<(nodes: Map<string, VNode>) => void>();
  /** Bumped on every mutation so React can cheaply detect change. */
  private revision = 0;

  constructor(initial: VNode[] = []) {
    for (const node of initial) this.nodes.set(node.path, node);
    if (initial.length) this.revision++;
  }

  getRevision(): number {
    return this.revision;
  }

  subscribe(fn: (nodes: Map<string, VNode>) => void): () => void {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  }

  private emit(): void {
    this.revision++;
    for (const fn of this.listeners) fn(this.nodes);
  }

  list(): VNode[] {
    return Array.from(this.nodes.values());
  }

  files(): VNode[] {
    return this.list().filter((n) => n.kind === "file");
  }

  get(path: string): VNode | undefined {
    return this.nodes.get(normalizePath(path));
  }

  exists(path: string): boolean {
    return this.nodes.has(normalizePath(path));
  }

  isDir(path: string): boolean {
    return this.get(path)?.kind === "dir";
  }

  /** Create every missing intermediate directory along `path`. */
  private ensureParents(path: string, now: number): void {
    const parts = path.split("/").filter(Boolean);
    parts.pop();
    let acc = "";
    for (const part of parts) {
      acc = acc ? `${acc}/${part}` : part;
      if (this.nodes.has(acc)) continue;
      this.nodes.set(acc, {
        kind: "dir",
        path: acc,
        name: part,
        children: [],
        createdAt: now,
        updatedAt: now,
      });
      this.linkParent(acc, part);
    }
  }

  private linkParent(path: string, name: string): void {
    const parent = dirnameOf(path);
    if (!parent) return;
    const pnode = this.nodes.get(parent);
    if (!pnode || pnode.kind !== "dir") return;
    if (!pnode.children) pnode.children = [];
    if (!pnode.children.includes(name)) {
      pnode.children.push(name);
      pnode.children.sort();
    }
  }

  private unlinkFromParent(path: string): void {
    const parent = dirnameOf(path);
    if (!parent) return;
    const pnode = this.nodes.get(parent);
    if (!pnode || pnode.kind !== "dir" || !pnode.children) return;
    pnode.children = pnode.children.filter((c) => c !== basenameOf(path));
  }

  createDir(path: string): VNode {
    const clean = normalizePath(path);
    const now = Date.now();
    const existing = this.nodes.get(clean);
    if (existing) return existing;
    this.ensureParents(clean, now);
    const node: VNode = {
      kind: "dir",
      path: clean,
      name: basenameOf(clean),
      children: [],
      createdAt: now,
      updatedAt: now,
    };
    this.nodes.set(clean, node);
    this.linkParent(clean, node.name);
    this.emit();
    return node;
  }

  writeFile(path: string, content: string): VNode {
    const clean = normalizePath(path);
    if (!clean) throw new Error("writeFile: empty path");
    const now = Date.now();
    const existing = this.nodes.get(clean);
    if (existing?.kind === "dir") {
      throw new Error(`writeFile: ${clean} is a directory`);
    }
    this.ensureParents(clean, now);
    const node: VNode = {
      kind: "file",
      path: clean,
      name: basenameOf(clean),
      content,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };
    this.nodes.set(clean, node);
    this.linkParent(clean, node.name);
    this.emit();
    return node;
  }

  readFile(path: string): string | null {
    const node = this.get(path);
    if (!node || node.kind !== "file") return null;
    return node.content ?? "";
  }

  stat(path: string): VFileStat | null {
    const node = this.get(path);
    if (!node || node.kind !== "file") return null;
    const content = node.content ?? "";
    return {
      path: node.path,
      size: content.length,
      lines: content.length ? content.split("\n").length : 0,
      createdAt: node.createdAt,
      updatedAt: node.updatedAt,
    };
  }

  remove(path: string): string[] {
    const clean = normalizePath(path);
    const removed: string[] = [];
    const stack = [clean];
    while (stack.length) {
      const current = stack.pop()!;
      const node = this.nodes.get(current);
      if (!node) continue;
      if (node.kind === "dir" && node.children) {
        for (const child of node.children) stack.push(`${current}/${child}`);
      }
      this.nodes.delete(current);
      removed.push(current);
    }
    if (removed.length) {
      this.unlinkFromParent(clean);
      this.pruneEmptyParents(dirnameOf(clean));
      this.emit();
    }
    return removed.sort();
  }

  private pruneEmptyParents(dir: string): void {
    let current = dir;
    while (current) {
      const node = this.nodes.get(current);
      if (!node || node.kind !== "dir") return;
      if (node.children && node.children.length) return;
      this.nodes.delete(current);
      this.unlinkFromParent(current);
      current = dirnameOf(current);
    }
  }

  rename(from: string, to: string): string[] {
    const src = normalizePath(from);
    const dst = normalizePath(to);
    if (src === dst) return [src];
    if (this.exists(dst)) throw new Error(`rename: destination exists (${dst})`);
    const node = this.nodes.get(src);
    if (!node) throw new Error(`rename: no such path (${src})`);

    const descendants = this.list()
      .filter((n) => n.path === src || n.path.startsWith(`${src}/`))
      .sort((a, b) => a.path.length - b.path.length);

    const moved: Array<{ oldPath: string; newPath: string }> = [];
    for (const d of descendants) {
      const suffix = d.path.slice(src.length);
      const newPath = `${dst}${suffix}`;
      moved.push({ oldPath: d.path, newPath });
    }

    for (const m of moved) this.unlinkFromParent(m.oldPath);
    for (const m of moved) this.nodes.delete(m.oldPath);

    const now = Date.now();
    for (const m of moved) {
      const old = this.list().find((n) => n.path === m.oldPath);
      void old;
    }

    // Rebuild in dependency order so parent dirs exist before children.
    const sourceMap = new Map(descendants.map((d) => [d.path, d]));
    for (const m of moved) {
      const original = sourceMap.get(m.oldPath)!;
      if (original.kind === "dir") this.createDir(m.newPath);
      else this.writeFile(m.newPath, original.content ?? "");
    }
    // Preserve timestamps for files.
    for (const m of moved) {
      const original = sourceMap.get(m.oldPath)!;
      const updated = this.nodes.get(m.newPath);
      if (updated && original.kind === "file") {
        updated.createdAt = original.createdAt;
        updated.updatedAt = Math.max(original.updatedAt, now);
      }
    }
    this.emit();
    return moved.map((m) => m.newPath).sort();
  }

  duplicate(path: string): string | null {
    const src = normalizePath(path);
    const node = this.nodes.get(src);
    if (!node || node.kind !== "file") return null;
    const dir = dirnameOf(src);
    const base = basenameOf(src);
    const dot = base.lastIndexOf(".");
    const stem = dot > 0 ? base.slice(0, dot) : base;
    const ext = dot > 0 ? base.slice(dot) : "";
    let candidate = `${dir ? `${dir}/` : ""}${stem}-copy${ext}`;
    let n = 2;
    while (this.exists(candidate)) {
      candidate = `${dir ? `${dir}/` : ""}${stem}-copy-${n}${ext}`;
      n++;
    }
    this.writeFile(candidate, node.content ?? "");
    return candidate;
  }

  /** Direct children of a directory, folders first, then files, name-sorted. */
  childrenOf(dir: string): VNode[] {
    const clean = normalizePath(dir);
    const out: VNode[] = [];
    for (const node of this.nodes.values()) {
      if (dirnameOf(node.path) === clean) out.push(node);
    }
    return out.sort((a, b) => {
      if (a.kind !== b.kind) return a.kind === "dir" ? -1 : 1;
      return a.name.localeCompare(b.name);
    });
  }

  /** Full recursive tree under `dir` (or the whole workspace when empty). */
  tree(dir = ""): VNode[] {
    const clean = normalizePath(dir);
    return this.list()
      .filter((n) => n.path === clean || n.path.startsWith(clean ? `${clean}/` : ""))
      .sort((a, b) => a.path.localeCompare(b.path));
  }

  move(from: string, to: string): string[] {
    return this.rename(from, to);
  }

  copy(from: string, to: string): string | null {
    const src = this.get(from);
    if (!src || src.kind !== "file") return null;
    this.writeFile(to, src.content ?? "");
    return normalizePath(to);
  }

  totalBytes(): number {
    let total = 0;
    for (const node of this.nodes.values()) {
      if (node.kind === "file") total += (node.content ?? "").length;
    }
    return total;
  }

  /** Replace the whole workspace atomically (used by git checkout). */
  replaceAll(files: Record<string, string>): void {
    this.nodes.clear();
    const now = Date.now();
    this.nodes.set("", {
      kind: "dir",
      path: "",
      name: "",
      children: [],
      createdAt: now,
      updatedAt: now,
    });
    for (const [path, content] of Object.entries(files)) {
      const clean = normalizePath(path);
      this.ensureParents(clean, now);
      this.nodes.set(clean, {
        kind: "file",
        path: clean,
        name: basenameOf(clean),
        content,
        createdAt: now,
        updatedAt: now,
      });
    }
    // Rebuild child lists from scratch so they are consistent.
    for (const node of this.nodes.values()) {
      if (node.kind !== "dir") continue;
      const names = new Set<string>();
      for (const other of this.nodes.values()) {
        if (dirnameOf(other.path) === node.path) names.add(other.name);
      }
      node.children = Array.from(names).sort();
    }
    this.emit();
  }

  serialize(): VNode[] {
    return this.list().map((n) => ({ ...n }));
  }
}

/** Flatten a VNode list into a plain path -> content map. */
export function toFileMap(nodes: VNode[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const node of nodes) {
    if (node.kind === "file") out[node.path] = node.content ?? "";
  }
  return out;
}

/** Convert a flat path -> content map into VNode records. */
export function fromFileMap(files: Record<string, string>): VNode[] {
  const now = Date.now();
  const out: VNode[] = [
    { kind: "dir", path: "", name: "", children: [], createdAt: now, updatedAt: now },
  ];
  const names = new Set<string>();
  for (const [path, content] of Object.entries(files)) {
    const clean = normalizePath(path);
    if (!clean) continue;
    const parts = clean.split("/");
    let acc = "";
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      acc = acc ? `${acc}/${part}` : part;
      if (i === parts.length - 1) {
        out.push({
          kind: "file",
          path: acc,
          name: part,
          content,
          createdAt: now,
          updatedAt: now,
        });
      } else if (!names.has(acc)) {
        names.add(acc);
        out.push({
          kind: "dir",
          path: acc,
          name: part,
          children: [],
          createdAt: now,
          updatedAt: now,
        });
      }
    }
  }
  for (const node of out) {
    if (node.kind !== "dir") continue;
    const children = new Set<string>();
    for (const other of out) {
      if (dirnameOf(other.path) === node.path) children.add(other.name);
    }
    node.children = Array.from(children).sort();
  }
  return out;
}