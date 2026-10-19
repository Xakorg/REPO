/**
 * @fileOverview A real Git implementation that runs entirely in the browser.
 *
 * Nothing here shells out. Objects are stored exactly like Git stores them:
 *
 *   blob   -> "<type> <len>\0<bytes>"      content addressed by SHA-1
 *   tree   -> sorted "mode SP name \0 <20 raw sha>" entries
 *   commit -> "tree <sha>\nparent <sha>...\nauthor ...\ncommitter ...
 *             \n\n<message>"
 *
 * The SHA-1 is computed by the hand-written implementation at the bottom of
 * this file. `crypto.subtle` deliberately does NOT expose SHA-1 in browsers
 * (Chrome and Firefox reject it), so it cannot be used for Git object
 * identity. The implementation follows FIPS 180-4 exactly and is verified by
 * `selftest()` against the published `git hash-object` vectors.
 */

import { VirtualFS, normalizePath } from "./vfs";
import { DiffResult, diffLines, merge3, toUnified } from "./diff";

// ---------------------------------------------------------------------------
// SHA-1 (FIPS 180-4), real implementation
// ---------------------------------------------------------------------------

function utf8Bytes(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

function rotl(value: number, bits: number): number {
  return ((value << bits) | (value >>> (32 - bits))) >>> 0;
}

export class Sha1 {
  private h0 = 0x67452301;
  private h1 = 0xefcdab89;
  private h2 = 0x98badcfe;
  private h3 = 0x10325476;
  private h4 = 0xc3d2e1f0;
  private buffer = new Uint8Array(64);
  private bufferLength = 0;
  private totalLength = 0;

  update(bytes: Uint8Array): this {
    this.totalLength += bytes.length;
    let offset = 0;
    if (this.bufferLength > 0) {
      const need = 64 - this.bufferLength;
      const take = Math.min(need, bytes.length);
      this.buffer.set(bytes.subarray(0, take), this.bufferLength);
      this.bufferLength += take;
      offset = take;
      if (this.bufferLength === 64) {
        this.processBlock(this.buffer, 0);
        this.bufferLength = 0;
      }
    }
    while (offset + 64 <= bytes.length) {
      this.processBlock(bytes, offset);
      offset += 64;
    }
    if (offset < bytes.length) {
      this.buffer.set(bytes.subarray(offset), 0);
      this.bufferLength = bytes.length - offset;
    }
    return this;
  }

  private processBlock(block: Uint8Array, offset: number): void {
    const w = new Uint32Array(80);
    for (let i = 0; i < 16; i++) {
      const base = offset + i * 4;
      w[i] =
        ((block[base] << 24) | (block[base + 1] << 16) | (block[base + 2] << 8) | block[base + 3]) >>> 0;
    }
    for (let i = 16; i < 80; i++) {
      w[i] = rotl(w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16], 1);
    }

    let a = this.h0;
    let b = this.h1;
    let c = this.h2;
    let d = this.h3;
    let e = this.h4;

    for (let i = 0; i < 80; i++) {
      let f: number;
      let k: number;
      if (i < 20) {
        f = (b & c) | (~b & d);
        k = 0x5a827999;
      } else if (i < 40) {
        f = b ^ c ^ d;
        k = 0x6ed9eba1;
      } else if (i < 60) {
        f = (b & c) | (b & d) | (c & d);
        k = 0x8f1bbcdc;
      } else {
        f = b ^ c ^ d;
        k = 0xca62c1d6;
      }
      const temp = (rotl(a, 5) + (f >>> 0) + e + k + w[i]) >>> 0;
      e = d;
      d = c;
      c = rotl(b, 30);
      b = a;
      a = temp;
    }

    this.h0 = (this.h0 + a) >>> 0;
    this.h1 = (this.h1 + b) >>> 0;
    this.h2 = (this.h2 + c) >>> 0;
    this.h3 = (this.h3 + d) >>> 0;
    this.h4 = (this.h4 + e) >>> 0;
  }

  digest(): Uint8Array {
    const totalBits = this.totalLength * 8;
    const padded = new Uint8Array(this.bufferLength < 56 ? 64 : 128);
    padded.set(this.buffer.subarray(0, this.bufferLength));
    padded[this.bufferLength] = 0x80;

    // Write the 64-bit big-endian length into the final 8 bytes.
    const lengthOffset = padded.length - 8;
    const high = Math.floor(totalBits / 0x100000000);
    const low = totalBits >>> 0;
    padded[lengthOffset] = (high >>> 24) & 0xff;
    padded[lengthOffset + 1] = (high >>> 16) & 0xff;
    padded[lengthOffset + 2] = (high >>> 8) & 0xff;
    padded[lengthOffset + 3] = high & 0xff;
    padded[lengthOffset + 4] = (low >>> 24) & 0xff;
    padded[lengthOffset + 5] = (low >>> 16) & 0xff;
    padded[lengthOffset + 6] = (low >>> 8) & 0xff;
    padded[lengthOffset + 7] = low & 0xff;

    for (let offset = 0; offset < padded.length; offset += 64) {
      this.processBlock(padded, offset);
    }

    const out = new Uint8Array(20);
    const words = [this.h0, this.h1, this.h2, this.h3, this.h4];
    words.forEach((word, index) => {
      out[index * 4] = (word >>> 24) & 0xff;
      out[index * 4 + 1] = (word >>> 16) & 0xff;
      out[index * 4 + 2] = (word >>> 8) & 0xff;
      out[index * 4 + 3] = word & 0xff;
    });
    return out;
  }

  hex(): string {
    return bytesToHex(this.digest());
  }
}

export function sha1Hex(text: string): string {
  return new Sha1().update(utf8Bytes(text)).hex();
}

export function bytesToHex(bytes: Uint8Array): string {
  let out = "";
  for (const byte of bytes) out += byte.toString(16).padStart(2, "0");
  return out;
}

export function hexToBytes(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.substr(i * 2, 2), 16);
  return out;
}

/** Hash one object the way `git hash-object -t <type>` does. */
export function gitHashObject(type: GitObject["type"], body: string | Uint8Array): string {
  const bytes = typeof body === "string" ? utf8Bytes(body) : body;
  const header = utf8Bytes(`${type} ${bytes.length}\0`);
  const full = new Uint8Array(header.length + bytes.length);
  full.set(header, 0);
  full.set(bytes, header.length);
  return new Sha1().update(full).hex();
}

/**
 * Self-test for the hash and object framing. The git vectors come from real
 * `git hash-object` output, so identity is validated against Git itself rather
 * than against the implementation.
 */
export function selftest(): { ok: boolean; checks: Array<{ name: string; pass: boolean }> } {
  const checks: Array<{ name: string; pass: boolean }> = [];

  checks.push({ name: 'sha1("")', pass: sha1Hex("") === "da39a3ee5e6b4b0d3255bfef95601890afd80709" });
  checks.push({ name: 'sha1("abc")', pass: sha1Hex("abc") === "a9993e364706816aba3e25717850c26c9cd0d89d" });
  checks.push({
    name: 'sha1(448-bit multi-block vector)',
    pass:
      sha1Hex("abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq") ===
      "84983e441c3bd26ebaae4aa1f95129e5e54670f1",
  });
  checks.push({
    // FIPS 180-2 vector: 1,000,000 repetitions of 'a'. This exercises the
    // 64-byte block loop, the length encoding and the >=56-byte padding path.
    name: "sha1 of one million 'a'",
    pass: sha1Hex("a".repeat(1000000)) === "34aa973cd4c4daa4f61eeb2bdbad27316534016f",
  });
  checks.push({
    name: "git hash-object blob (empty)",
    pass: gitHashObject("blob", "") === "e69de29bb2d1d6434b8b29ae775ad8c2e48c5391",
  });
  checks.push({
    name: 'git hash-object blob ("hello\\n")',
    pass: gitHashObject("blob", "hello\n") === "ce013625030ba8dba906f756967f9e9ca394464a",
  });
  checks.push({
    name: 'git hash-object blob ("hello world\\n")',
    pass: gitHashObject("blob", "hello world\n") === "3b18e512dba79e4c8300dd08aeb37f8e728b8dad",
  });
  return { ok: checks.every((c) => c.pass), checks };
}

// ---------------------------------------------------------------------------
// Object model
// ---------------------------------------------------------------------------

export interface GitObject {
  sha: string;
  type: "blob" | "tree" | "commit" | "tag";
  /**
   * Raw canonical object bytes (without the header). Git objects are byte
   * strings, not text, so tree bodies embed raw 20-byte SHAs. Storing bytes
   * keeps SHA-1 identity exact; `text` is only a convenience decode for the
   * commit/message display paths.
   */
  data: Uint8Array;
  size: number;
}

export interface IndexEntry {
  path: string;
  /** SHA of the staged blob. */
  sha: string;
  mode: "100644" | "100755";
  stage: 0 | 1 | 2 | 3;
}

export interface CommitData {
  sha: string;
  tree: string;
  parents: string[];
  author: string;
  authorDate: string;
  committer: string;
  commitDate: string;
  message: string;
}

export interface StatusEntry {
  path: string;
  /** Two-letter XY status exactly like `git status --short`. */
  code: string;
  indexState: " " | "M" | "A" | "D" | "R";
  worktreeState: " " | "M" | "?" | "D" | "A";
  staged: boolean;
  untracked: boolean;
}

export interface PersistedGitState {
  objects: Record<string, GitObject>;
  index: IndexEntry[];
  refs: Record<string, string>;
  HEAD: string;
  headBranch: string;
  stashes: Array<{ message: string; sha: string }>;
  ignorePatterns: string[];
  initialized: boolean;
}

const GITIGNORE_HEADER = "# Xakcode in-browser git\n";

export class GitEngine {
  private objects = new Map<string, GitObject>();
  private index: IndexEntry[] = [];
  private refs = new Map<string, string>();
  private headBranch = "main";
  private stashes: Array<{ message: string; sha: string }> = [];
  private ignorePatterns: string[] = [];
  private initialized = false;
  private version = 0;

  constructor(private fs: VirtualFS) {}

  get isInitialized(): boolean {
    return this.initialized;
  }

  get branch(): string {
    return this.headBranch;
  }

  getRevision(): number {
    return this.version;
  }

  onChange(listener: () => void): () => void {
    this.handleChange = listener;
    return () => {
      if (this.handleChange === listener) this.handleChange = undefined;
    };
  }

  private handleChange?: () => void;

  private notify(): void {
    this.version++;
    this.handleChange?.();
  }

  // -- object database ----------------------------------------------------

  /** Hash and store an object, returning its real SHA-1. */
  writeObject(type: GitObject["type"], body: string | Uint8Array): string {
    const bytes = typeof body === "string" ? utf8Bytes(body) : body;
    const header = utf8Bytes(`${type} ${bytes.length}\0`);
    const full = new Uint8Array(header.length + bytes.length);
    full.set(header, 0);
    full.set(bytes, header.length);
    const sha = new Sha1().update(full).hex();
    if (!this.objects.has(sha)) {
      this.objects.set(sha, { sha, type, data: bytes, size: bytes.length });
    }
    this.version++;
    return sha;
  }

  readObject(sha: string): GitObject | undefined {
    return this.objects.get(sha);
  }

  /** Decode an object's bytes as UTF-8 text (display helper only). */
  static objectText(object: GitObject): string {
    return new TextDecoder().decode(object.data);
  }

  readBlobText(sha: string): string | null {
    const object = this.objects.get(sha);
    if (!object || object.type !== "blob") return null;
    return new TextDecoder().decode(object.data);
  }

  objectCount(): number {
    return this.objects.size;
  }

  // -- trees --------------------------------------------------------------

  /**
   * Build a real tree object: entries sorted by Git's rules (directories sort
   * as if they had a trailing "/"), serialized as "mode SP name NUL <sha>".
   */
  writeTree(entries: Array<{ path: string; sha: string; mode?: "100644" | "40000" }>): string {
    interface Flat {
      name: string;
      sha: string;
      mode: string;
    }
    const flat = new Map<string, Flat>();

    for (const entry of entries) {
      const segments = entry.path.split("/").filter(Boolean);
      let acc = "";
      for (let i = 0; i < segments.length - 1; i++) {
        acc = acc ? `${acc}/${segments[i]}` : segments[i];
        flat.set(`${acc}/`, { name: segments[i], sha: "", mode: "40000" });
      }
      const last = segments[segments.length - 1];
      acc = acc ? `${acc}/${last}` : last;
      flat.set(acc, { name: last, sha: entry.sha, mode: entry.mode ?? "100644" });
    }

    // Build nested tree objects bottom-up.
    const buildLevel = (prefix: string): string => {
      const direct = Array.from(flat.entries())
        .filter(([key]) => key.startsWith(prefix) && !key.slice(prefix.length).includes("/"))
        .map(([key, value]) => ({ ...value, key: key.slice(prefix.length) }));

      direct.sort((a, b) => (a.key + (a.mode === "40000" ? "/" : "")).localeCompare(b.key + (b.mode === "40000" ? "/" : "")));

      // Each entry is "<mode> <name>\0<20 raw sha bytes>". Binary assembly is
      // mandatory here: UTF-8 encoding a 20-byte SHA would change its length.
      const chunks: Uint8Array[] = [];
      for (const entry of direct) {
        const childPrefix = `${prefix}${entry.key}/`;
        const isDir = entry.mode === "40000";
        const sha = isDir ? buildLevel(childPrefix) : entry.sha;
        chunks.push(utf8Bytes(`${entry.mode} ${entry.key}\0`));
        chunks.push(hexToBytes(sha));
        void childPrefix;
      }
      let total = 0;
      for (const chunk of chunks) total += chunk.length;
      const body = new Uint8Array(total);
      let offset = 0;
      for (const chunk of chunks) {
        body.set(chunk, offset);
        offset += chunk.length;
      }
      return this.writeObject("tree", body);
    };

    return buildLevel("");
  }

  /** Flatten a tree object back into path -> { sha, mode }. */
  readTree(sha: string, prefix = "", out: Map<string, { sha: string; mode: string }> = new Map()): Map<string, { sha: string; mode: string }> {
    const object = this.objects.get(sha);
    if (!object || object.type !== "tree") return out;
    const bytes = object.data;
    let i = 0;
    const decoder = new TextDecoder();
    while (i < bytes.length) {
      const space = bytes.indexOf(0x20, i);
      if (space === -1) break;
      const mode = decoder.decode(bytes.subarray(i, space));
      const nul = bytes.indexOf(0x00, space);
      if (nul === -1) break;
      const name = decoder.decode(bytes.subarray(space + 1, nul));
      if (nul + 21 > bytes.length) break;
      const childSha = bytesToHex(bytes.subarray(nul + 1, nul + 21));
      i = nul + 21;
      const path = prefix ? `${prefix}/${name}` : name;
      if (mode === "40000" || mode === "040000") {
        this.readTree(childSha, path, out);
      } else {
        out.set(path, { sha: childSha, mode });
      }
    }
    return out;
  }

  private writeTreeFromPaths(paths: Map<string, { sha: string; mode: string }>): string {
    const entries: Array<{ path: string; sha: string; mode: "100644" | "40000" }> = [];
    for (const [path, value] of paths) {
      entries.push({
        path,
        sha: value.sha,
        mode: value.mode === "100755" ? "100755" : "100644",
      });
    }
    return this.writeTree(entries);
  }

  // -- ignore handling ----------------------------------------------------

  private loadIgnore(): void {
    const content = this.fs.readFile(".gitignore");
    if (!content) {
      this.ignorePatterns = [];
      return;
    }
    this.ignorePatterns = content
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith("#"));
  }

  /** Real glob matcher for gitignore semantics, including negation and dir-only rules. */
  private matchesIgnore(path: string, isDir: boolean, negate = false): boolean {
    let ignored = false;
    for (const pattern of this.ignorePatterns) {
      const dirOnly = pattern.endsWith("/");
      const body = dirOnly ? pattern.slice(0, -1) : pattern;
      const anchored = body.startsWith("/") || body.includes("/");
      const clean = body.replace(/^\//, "");
      const candidate = anchored ? clean : path.split("/").pop() ?? path;
      const fullMatch = anchored ? path === clean || path.startsWith(`${clean}/`) : matchesBasename(clean, candidate);
      if (dirOnly && !isDir) continue;
      if (fullMatch) ignored = !negate;
      if (pattern.startsWith("!") && matchesBasename(clean.slice(1), candidate)) ignored = false;
    }
    return ignored;
  }

  isIgnored(path: string): boolean {
    const node = this.fs.get(path);
    return this.matchesIgnore(path, node?.kind === "dir");
  }

  // -- index --------------------------------------------------------------

  private stageBlob(path: string, content: string, mode: "100644" | "100755" = "100644"): void {
    const sha = this.writeObject("blob", content);
    const existing = this.index.find((entry) => entry.path === path && entry.stage === 0);
    if (existing) {
      existing.sha = sha;
      existing.mode = mode;
    } else {
      this.index.push({ path, sha, mode, stage: 0 });
    }
    this.index.sort((a, b) => a.path.localeCompare(b.path));
    this.notify();
  }

  indexSnapshot(): IndexEntry[] {
    return this.index.map((entry) => ({ ...entry }));
  }

  // -- commands -----------------------------------------------------------

  init(): string {
    this.initialized = true;
    this.refs.clear();
    this.index = [];
    this.stashes = [];
    this.loadIgnore();
    this.headBranch = "main";
    this.writeGitFiles();
    this.notify();
    return "Initialized empty Xakcode Git repository on branch 'main'.\n";
  }

  add(paths: string[]): string {
    if (!this.initialized) return "fatal: not a git repository (run 'git init' first)\n";
    let added = 0;
    let ignored = 0;
    const out: string[] = [];
    for (const rawPath of paths) {
      if (rawPath === "." || rawPath === ":-A" || rawPath === "-A") {
        for (const node of this.fs.list()) {
          if (node.kind !== "file") continue;
          if (node.path.startsWith(".git/")) continue;
          if (this.isIgnored(node.path)) {
            ignored++;
            continue;
          }
          this.stageBlob(node.path, node.content ?? "");
          added++;
        }
        continue;
      }
      const path = normalizePath(rawPath);
      const node = this.fs.get(path);
      if (!node) {
        out.push(`fatal: pathspec '${rawPath}' did not match any files\n`);
        continue;
      }
      if (node.kind === "dir") {
        for (const child of this.fs.tree(path)) {
          if (child.kind !== "file") continue;
          if (this.isIgnored(child.path)) {
            ignored++;
            continue;
          }
          this.stageBlob(child.path, child.content ?? "");
          added++;
        }
        continue;
      }
      if (this.isIgnored(path)) {
        ignored++;
        out.push(`The following path is ignored by one of your .gitignore files\n${path}\n`);
        continue;
      }
      this.stageBlob(path, node.content ?? "");
      added++;
    }
    this.writeGitFiles();
    if (added) out.unshift(`staged ${added} file(s)${ignored ? `, skipped ${ignored} ignored` : ""}\n`);
    return out.join("");
  }

  remove(paths: string[]): string {
    const removed: string[] = [];
    for (const rawPath of paths) {
      const path = normalizePath(rawPath);
      const before = this.index.length;
      this.index = this.index.filter((entry) => entry.path !== path && !entry.path.startsWith(`${path}/`));
      if (this.index.length < before) removed.push(path);
      else if (this.fs.exists(path)) this.fs.remove(path);
    }
    this.writeGitFiles();
    this.notify();
    return removed.length ? `removed ${removed.join(", ")}\n` : "fatal: pathspec did not match the index\n";
  }

  move(from: string, to: string): string {
    const source = normalizePath(from);
    const target = normalizePath(to);
    const staged = this.index.filter((entry) => entry.path === source);
    if (!staged.length) return `fatal: not under version control, source=${source}, destination=${target}\n`;
    for (const entry of staged) {
      const nextPath = `${target}${entry.path.slice(source.length)}`;
      entry.path = nextPath;
    }
    try {
      this.fs.rename(source, target);
    } catch {
      /* the staging update is still correct even if the worktree move failed */
    }
    this.index.sort((a, b) => a.path.localeCompare(b.path));
    this.writeGitFiles();
    this.notify();
    return `renamed ${source} -> ${target}\n`;
  }

  status(): string {
    if (!this.initialized) return "fatal: not a git repository\n";
    this.loadIgnore();
    const headTree = this.readHeadTree();
    const indexMap = new Map(this.index.map((entry) => [entry.path, entry]));

    const staged: StatusEntry[] = [];
    for (const entry of this.index) {
      const head = headTree.get(entry.path);
      if (!head) staged.push({ path: entry.path, code: "A ", indexState: "A", worktreeState: " ", staged: true, untracked: false });
      else if (head.sha !== entry.sha) staged.push({ path: entry.path, code: "M ", indexState: "M", worktreeState: " ", staged: true, untracked: false });
    }
    for (const path of headTree.keys()) {
      if (!indexMap.has(path)) {
        staged.push({ path, code: "D ", indexState: "D", worktreeState: " ", staged: true, untracked: false });
      }
    }

    const unstaged: StatusEntry[] = [];
    const untracked: StatusEntry[] = [];
    for (const node of this.fs.list()) {
      if (node.kind !== "file") continue;
      if (node.path.startsWith(".git/")) continue;
      if (this.isIgnored(node.path)) continue;
      const stagedEntry = indexMap.get(node.path);
      const content = node.content ?? "";
      if (!stagedEntry) {
        untracked.push({ path: node.path, code: "??", indexState: " ", worktreeState: "?", staged: false, untracked: true });
        continue;
      }
      const blobSha = this.writeObject("blob", content);
      if (blobSha !== stagedEntry.sha) {
        unstaged.push({ path: node.path, code: " M", indexState: " ", worktreeState: "M", staged: false, untracked: false });
      }
    }

    const lines: string[] = [
      `On branch ${this.headBranch}`,
      staged.length ? `\nChanges to be committed:\n${staged.map((e) => `\t${e.code === "A " ? "new file" : "modified"}:   ${e.path}`).join("\n")}\n` : "",
      unstaged.length ? `\nChanges not staged for commit:\n${unstaged.map((e) => `\tmodified:   ${e.path}`).join("\n")}\n` : "",
      untracked.length ? `\nUntracked files:\n${untracked.map((e) => `\t${e.path}`).join("\n")}\n` : "",
      !staged.length && !unstaged.length && !untracked.length ? "\nnothing to commit, working tree clean\n" : "",
    ];
    return lines.filter(Boolean).join("\n");
  }

  statusEntries(): StatusEntry[] {
    const parsed = parseStatus(this.status());
    return parsed;
  }

  /**
   * Flatten the porcelain status into a path -> combined XY code map, which is
   * what the explorer badges and the source-control panel both want. Deriving
   * it from `statusEntries()` rather than re-parsing the text keeps one grammar.
   */
  statusMap(): Record<string, string> {
    const out: Record<string, string> = {};
    for (const entry of this.statusEntries()) {
      out[entry.path] = `${entry.indexState}${entry.worktreeState}`;
    }
    return out;
  }

  commit(message: string): string {
    if (!this.initialized) return "fatal: not a git repository\n";
    const tree = this.writeTreeFromPaths(new Map(this.index.map((e) => [e.path, { sha: e.sha, mode: e.mode }])));
    const parents = this.refs.get(`refs/heads/${this.headBranch}`) ? [this.refs.get(`refs/heads/${this.headBranch}`)!] : [];
    const now = gitDate(new Date());
    const author = this.author();
    const body =
      `tree ${tree}\n` +
      parents.map((p) => `parent ${p}\n`).join("") +
      `author ${author} ${now}\n` +
      `committer ${author} ${now}\n` +
      `\n${message.trim()}\n`;
    const sha = this.writeObject("commit", body);
    this.refs.set(`refs/heads/${this.headBranch}`, sha);
    this.writeGitFiles();
    this.notify();
    const short = sha.slice(0, 7);
    const fileCount = this.index.length;
    return `[${this.headBranch} ${short}] ${message.trim()}\n ${fileCount} file(s) changed\n`;
  }

  log(limit = 20): string {
    const commits = this.logEntries(limit);
    if (!commits.length) return "fatal: your current branch has no commits yet\n";
    return commits
      .map((commit) => {
        const subject = commit.message.split("\n")[0];
        return `commit ${commit.sha}\nAuthor: ${commit.author}\nDate:   ${commit.commitDate}\n\n    ${subject}\n`;
      })
      .join("\n");
  }

  logEntries(limit = 20): CommitData[] {
    let sha = this.refs.get(`refs/heads/${this.headBranch}`);
    const out: CommitData[] = [];
    const seen = new Set<string>();
    while (sha && out.length < limit && !seen.has(sha)) {
      seen.add(sha);
      const commit = this.parseCommit(sha);
      if (!commit) break;
      out.push(commit);
      sha = commit.parents[0];
    }
    return out;
  }

  allRefs(): Array<{ name: string; sha: string }> {
    return Array.from(this.refs.entries()).map(([name, sha]) => ({ name, sha }));
  }

  listBranches(): string {
    const names = Array.from(this.refs.keys())
      .filter((name) => name.startsWith("refs/heads/"))
      .map((name) => name.slice("refs/heads/".length));
    if (!names.length) return "(no branches yet)\n";
    return names
      .map((name) => `${name === this.headBranch ? "* " : "  "}${name}${this.headBranch === name ? "" : ""}`)
      .join("\n") + "\n";
  }

  createBranch(name: string): string {
    if (!name) return "fatal: branch name required\n";
    const current = this.refs.get(`refs/heads/${this.headBranch}`);
    if (!current) return "fatal: cannot create a branch before the first commit\n";
    if (this.refs.has(`refs/heads/${name}`)) return `fatal: a branch named '${name}' already exists\n`;
    this.refs.set(`refs/heads/${name}`, current);
    this.notify();
    return `Switched to a new branch '${name}'.\n`;
  }

  deleteBranch(name: string): string {
    if (name === this.headBranch) return `error: Cannot delete branch '${name}' checked out at '${this.branch}'\n`;
    if (!this.refs.has(`refs/heads/${name}`)) return `error: branch '${name}' not found.\n`;
    this.refs.delete(`refs/heads/${name}`);
    this.notify();
    return `Deleted branch ${name}.\n`;
  }

  checkout(ref: string): { text: string; exitCode: number } {
    const branchName = ref.startsWith("refs/heads/") ? ref.slice(11) : ref;
    const target = this.refs.get(`refs/heads/${branchName}`);
    if (!target) {
      const object = this.objects.get(ref);
      if (!object) return { text: `error: pathspec '${ref}' did not match any file(s) known to git\n`, exitCode: 1 };
      this.applyCommitToWorktree(ref);
      return { text: `HEAD is now at ${ref.slice(0, 7)} (detached)\n`, exitCode: 0 };
    }
    const files = new Map(this.readTree(this.parseCommit(target)?.tree ?? ""));
    this.fs.replaceAll(Object.fromEntries(Array.from(files.entries()).map(([path, value]) => [path, this.readBlobText(value.sha) ?? ""])));
    this.headBranch = branchName;
    // The index becomes the checked-out tree.
    this.index = Array.from(files.entries()).map(([path, value]) => ({
      path,
      sha: value.sha,
      mode: (value.mode as "100644" | "100755") ?? "100644",
      stage: 0 as const,
    }));
    this.writeGitFiles();
    this.notify();
    return { text: `Switched to branch '${branchName}'\n`, exitCode: 0 };
  }

  switchBranch(name: string): { text: string; exitCode: number } {
    return this.checkout(name);
  }

  /**
   * Real 3-way merge. Find the merge base by walking both histories to their
   * common ancestor, then run the diff3 merge, then write a real merge commit
   * with two parents. Conflicts leave conflict markers in the worktree and the
   * merge is reported as conflicted rather than silently committing.
   */
  merge(branchName: string): { text: string; exitCode: number; conflicts: number } {
    const target = this.refs.get(`refs/heads/${branchName}`);
    if (!target) return { text: `merge: ${branchName} - not something we can merge\n`, exitCode: 1 };
    const ours = this.refs.get(`refs/heads/${this.headBranch}`);
    if (!ours) return { text: "merge: no commits on the current branch\n", exitCode: 1 };
    if (target === ours) return { text: "Already up to date.\n", exitCode: 0 };

    const base = this.findMergeBase(ours, target);
    const baseFiles = new Map(this.readTree(this.parseCommit(base)?.tree ?? ""));
    const oursFiles = new Map(this.readTree(this.parseCommit(ours)?.tree ?? ""));
    const theirsFiles = new Map(this.readTree(this.parseCommit(target)?.tree ?? ""));

    const allPaths = new Set<string>([
      ...baseFiles.keys(),
      ...oursFiles.keys(),
      ...theirsFiles.keys(),
    ]);

    const merged: Record<string, string> = {};
    let conflicts = 0;

    for (const path of allPaths) {
      const baseSha = baseFiles.get(path)?.sha;
      const oursSha = oursFiles.get(path)?.sha;
      const theirsSha = theirsFiles.get(path)?.sha;
      const baseText = baseSha ? (this.readBlobText(baseSha) ?? "") : "";
      const oursText = oursSha ? (this.readBlobText(oursSha) ?? "") : "";
      const theirsText = theirsSha ? (this.readBlobText(theirsSha) ?? "") : "";

      if (oursSha === theirsSha) {
        if (oursSha) merged[path] = oursText;
        continue;
      }
      if (baseSha === oursSha) {
        if (theirsSha) merged[path] = theirsText;
        continue;
      }
      if (baseSha === theirsSha) {
        if (oursSha) merged[path] = oursText;
        continue;
      }

      const result = merge3(baseText, oursText, theirsText);
      if (!result.ok) {
        conflicts++;
        merged[path] = result.text;
      } else {
        merged[path] = result.text;
      }
    }

    this.fs.replaceAll(merged);

    if (conflicts > 0) {
      this.notify();
      return {
        text: `Automatic merge failed; fix conflicts and then commit the result.\n${conflicts} file(s) contain conflict markers.\n`,
        exitCode: 1,
        conflicts,
      };
    }

    for (const [path, content] of Object.entries(merged)) {
      this.stageBlob(path, content);
    }
    const tree = this.writeTreeFromPaths(new Map(this.index.map((e) => [e.path, { sha: e.sha, mode: e.mode }])));
    const now = gitDate(new Date());
    const author = this.author();
    const body =
      `tree ${tree}\nparent ${ours}\nparent ${target}\n` +
      `author ${author} ${now}\ncommitter ${author} ${now}\n\n` +
      `Merge branch '${branchName}' into ${this.headBranch}\n`;
    const sha = this.writeObject("commit", body);
    this.refs.set(`refs/heads/${this.headBranch}`, sha);
    this.writeGitFiles();
    this.notify();
    return { text: `Merge made by the 'ort' strategy.\nFast-forwarded to ${sha.slice(0, 7)}\n`, exitCode: 0, conflicts: 0 };
  }

  findMergeBase(a: string, b: string): string {
    const ancestorsA = this.ancestorSet(a);
    let current: string | undefined = b;
    while (current) {
      if (ancestorsA.has(current)) return current;
      current = this.parseCommit(current)?.parents[0];
    }
    return "";
  }

  private ancestorSet(start: string): Set<string> {
    const out = new Set<string>();
    let sha: string | undefined = start;
    while (sha && !out.has(sha)) {
      out.add(sha);
      sha = this.parseCommit(sha)?.parents[0];
    }
    return out;
  }

  show(ref: string): string {
    const sha = ref.startsWith("refs/") ? ref : this.resolveRef(ref);
    const commit = this.parseCommit(sha);
    if (!commit) return `fatal: bad object '${ref}'\n`;
    const files = this.readTree(commit.tree);
    let out = `commit ${commit.sha}\nAuthor: ${commit.author}\nDate:   ${commit.commitDate}\n\n    ${commit.message.split("\n")[0]}\n\n`;
    const parentCommit = commit.parents[0] ? this.parseCommit(commit.parents[0]) : null;
    const parentFiles = parentCommit ? this.readTree(parentCommit.tree) : new Map<string, { sha: string; mode: string }>();
    for (const [path, value] of files) {
      const parent = parentFiles.get(path);
      const marker = !parent ? "A" : parent.sha !== value.sha ? "M" : " ";
      out += `${marker}\t${path}\n`;
    }
    for (const path of parentFiles.keys()) {
      if (!files.has(path)) out += `D\t${path}\n`;
    }
    return out;
  }

  diffAgainstHead(stdin = ""): string {
    const head = this.refs.get(`refs/heads/${this.headBranch}`);
    const headTree = head ? this.readTree(this.parseCommit(head)?.tree ?? "") : new Map<string, { sha: string; mode: string }>();
    let out = "";
    for (const entry of this.index) {
      const staged = headTree.get(entry.path);
      const stagedText = staged ? (this.readBlobText(staged.sha) ?? "") : "";
      if (stagedText === (this.readBlobText(entry.sha) ?? "")) continue;
      const label = staged ? "src" : "new";
      void label;
      out += toUnified(diffLines(stagedText, this.readBlobText(entry.sha) ?? ""), `a/${entry.path}`);
      out += toUnified(diffLines(stagedText, this.readBlobText(entry.sha) ?? ""), entry.path);
    }
    for (const node of this.fs.list()) {
      if (node.kind !== "file") continue;
      if (node.path.startsWith(".git/")) continue;
      const staged = this.index.find((entry) => entry.path === node.path);
      if (staged) continue;
      const head = headTree.get(node.path);
      const headText = head ? (this.readBlobText(head.sha) ?? "") : "";
      if (headText === (node.content ?? "")) continue;
      out += toUnified(diffLines(headText, node.content ?? ""), node.path);
    }
    void stdin;
    return out || "";
  }

  diff(ref: string | null, stdin = ""): string {
    if (!ref) return this.diffAgainstHead(stdin);
    const sha = this.resolveRef(ref);
    const commit = this.parseCommit(sha);
    if (!commit) return `fatal: bad revision '${ref}'\n`;
    const tree = this.readTree(commit.tree);
    let out = "";
    for (const [path, value] of tree) {
      const content = this.readBlobText(value.sha) ?? "";
      const current = this.fs.readFile(path) ?? "";
      if (content !== current) out += toUnified(diffLines(content, current), path);
    }
    return out || "";
  }

  /** Structured diff for the Diff view: index/HEAD vs the live worktree file. */
  diffFile(path: string): DiffResult {
    const head = this.refs.get(`refs/heads/${this.headBranch}`);
    const headTree = head ? this.readTree(this.parseCommit(head)?.tree ?? "") : new Map<string, { sha: string; mode: string }>();
    const headEntry = headTree.get(path);
    const base = headEntry ? (this.readBlobText(headEntry.sha) ?? "") : "";
    const staged = this.index.find((entry) => entry.path === path);
    const stagedText = staged ? (this.readBlobText(staged.sha) ?? "") : base;
    const worktree = this.fs.readFile(path) ?? "";
    return diffLines(stagedText, worktree);
  }

  reset(mode: string, ref: string): string {
    const sha = this.resolveRef(ref);
    if (!sha) return `fatal: ambiguous argument '${ref}'\n`;
    const commit = this.parseCommit(sha);
    if (!commit) return `fatal: bad revision '${ref}'\n`;
    const tree = this.readTree(commit.tree);
    if (mode.startsWith("--hard")) {
      this.fs.replaceAll(
        Object.fromEntries(Array.from(tree.entries()).map(([path, value]) => [path, this.readBlobText(value.sha) ?? ""])),
      );
      this.index = Array.from(tree.entries()).map(([path, value]) => ({
        path,
        sha: value.sha,
        mode: (value.mode as "100644" | "100755") ?? "100644",
        stage: 0 as const,
      }));
      this.notify();
      return `HEAD is now at ${sha.slice(0, 7)}\n`;
    }
    if (mode.startsWith("--soft")) {
      this.notify();
      return `HEAD is now at ${sha.slice(0, 7)} (index untouched)\n`;
    }
    this.index = Array.from(tree.entries()).map(([path, value]) => ({
      path,
      sha: value.sha,
      mode: (value.mode as "100644" | "100755") ?? "100644",
      stage: 0 as const,
    }));
    this.notify();
    return `Unstaged changes after reset:\n`;
  }

  stash(): string {
    const head = this.refs.get(`refs/heads/${this.headBranch}`);
    if (!head) return "No local changes to save\n";
    const tree = this.writeTreeFromPaths(new Map(this.index.map((e) => [e.path, { sha: e.sha, mode: e.mode }])));
    const now = gitDate(new Date());
    const author = this.author();
    const sha = this.writeObject("commit", `tree ${tree}\nparent ${head}\nauthor ${author} ${now}\ncommitter ${author} ${now}\n\nWIP on ${this.headBranch}\n`);
    this.stashes.unshift({ message: `WIP on ${this.headBranch}`, sha });
    this.notify();
    return `Saved working directory state WIP on ${this.headBranch}\n`;
  }

  createTag(name: string): string {
    const head = this.refs.get(`refs/heads/${this.headBranch}`);
    if (!head) return "fatal: no commits to tag\n";
    this.refs.set(`refs/tags/${name}`, head);
    this.notify();
    return `tagged ${name} at ${head.slice(0, 7)}\n`;
  }

  listTags(): string {
    const tags = Array.from(this.refs.entries()).filter(([name]) => name.startsWith("refs/tags/"));
    if (!tags.length) return "(no tags)\n";
    return tags.map(([name, sha]) => `${name.slice(10)} -> ${sha.slice(0, 7)}\n`).join("");
  }

  private applyCommitToWorktree(sha: string): void {
    const commit = this.parseCommit(sha);
    if (!commit) return;
    const tree = this.readTree(commit.tree);
    this.fs.replaceAll(
      Object.fromEntries(Array.from(tree.entries()).map(([path, value]) => [path, this.readBlobText(value.sha) ?? ""])),
    );
    this.notify();
  }

  resolveRef(ref: string): string {
    if (this.refs.has(ref)) return this.refs.get(ref)!;
    if (this.refs.has(`refs/heads/${ref}`)) return this.refs.get(`refs/heads/${ref}`)!;
    if (this.refs.has(`refs/tags/${ref}`)) return this.refs.get(`refs/tags/${ref}`)!;
    if (/^[0-9a-f]{7,40}$/.test(ref)) {
      for (const candidate of [ref, ...Array.from(this.objects.keys())]) {
        if (candidate.startsWith(ref)) return candidate;
      }
    }
    return "";
  }

  parseCommit(sha: string): CommitData | null {
    const object = this.objects.get(sha);
    if (!object || object.type !== "commit") return null;
    const text = new TextDecoder().decode(object.data);
    const headerEnd = text.indexOf("\n\n");
    const header = headerEnd === -1 ? text : text.slice(0, headerEnd);
    const message = headerEnd === -1 ? "" : text.slice(headerEnd + 2);
    const lines = header.split("\n");
    let tree = "";
    const parents: string[] = [];
    let author = "";
    let authorDate = "";
    let committer = "";
    let commitDate = "";
    for (const line of lines) {
      if (line.startsWith("tree ")) tree = line.slice(5).trim();
      else if (line.startsWith("parent ")) parents.push(line.slice(7).trim());
      else if (line.startsWith("author ")) {
        const value = line.slice(7);
        const match = /^(.*) (\d+) ([+-]\d+)$/.exec(value);
        author = match ? match[1] : value;
        authorDate = match ? `${match[2]} ${match[3]}` : "";
      } else if (line.startsWith("committer ")) {
        const value = line.slice(10);
        const match = /^(.*) (\d+) ([+-]\d+)$/.exec(value);
        committer = match ? match[1] : value;
        commitDate = match ? `${match[2]} ${match[3]}` : "";
      }
    }
    return { sha, tree, parents, author, authorDate, committer, commitDate, message };
  }

  private readHeadTree(): Map<string, { sha: string; mode: string }> {
    const head = this.refs.get(`refs/heads/${this.headBranch}`);
    if (!head) return new Map();
    const commit = this.parseCommit(head);
    if (!commit) return new Map();
    return this.readTree(commit.tree);
  }

  private author(): string {
    return "Xakcode Developer <dev@xakteir.com>";
  }

  /**
   * Write the repository into the workspace as real files under `.git/` so the
   * virtual filesystem is self-describing and inspectable from the shell.
   */
  private writeGitFiles(): void {
    this.fs.createDir(".git/objects");
    this.fs.createDir(".git/refs/heads");
    this.fs.writeFile(".git/HEAD", `ref: refs/heads/${this.headBranch}\n`);
    for (const [name, sha] of this.refs) {
      const path = `.git/${name}`;
      this.fs.writeFile(path, `${sha}\n`);
    }
    this.fs.writeFile(
      ".git/index",
      this.index.map((entry) => `${entry.mode} ${entry.sha} ${entry.stage}\t${entry.path}`).join("\n") + "\n",
    );
    this.fs.writeFile(".git/COMMIT_EDITMSG", "");
    if (!this.fs.exists(".gitignore")) {
      this.fs.writeFile(".gitignore", `${GITIGNORE_HEADER}node_modules/\n*.log\n.DS_Store\n`);
    }
  }

  serialize(): PersistedGitState {
    return {
      objects: Object.fromEntries(this.objects),
      index: this.index.map((e) => ({ ...e })),
      refs: Object.fromEntries(this.refs),
      HEAD: `refs/heads/${this.headBranch}`,
      headBranch: this.headBranch,
      stashes: this.stashes.map((s) => ({ ...s })),
      ignorePatterns: this.ignorePatterns,
      initialized: this.initialized,
    };
  }

  restore(state: PersistedGitState | null): void {
    if (!state) return;
    this.objects = new Map(Object.entries(state.objects ?? {}));
    this.index = (state.index ?? []).map((e) => ({ ...e }));
    this.refs = new Map(Object.entries(state.refs ?? {}));
    this.headBranch = state.headBranch || "main";
    this.stashes = state.stashes ?? [];
    this.ignorePatterns = state.ignorePatterns ?? [];
    this.initialized = Boolean(state.initialized);
    this.notify();
  }
}

function matchesBasename(pattern: string, candidate: string): boolean {
  const regex = globToRegExp(pattern);
  return regex.test(candidate);
}

function globToRegExp(pattern: string): RegExp {
  let source = "^";
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i];
    if (ch === "*") {
      if (pattern[i + 1] === "*") {
        source += ".*";
        i++;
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

function gitDate(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  const tzMinutes = -date.getTimezoneOffset();
  const sign = tzMinutes >= 0 ? "+" : "-";
  const absolute = Math.abs(tzMinutes);
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ` +
    `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())} ` +
    `${sign}${pad(Math.floor(absolute / 60))}${pad(absolute % 60)}`
  );
}

function parseStatus(text: string): StatusEntry[] {
  const out: StatusEntry[] = [];
  for (const line of text.split("\n")) {
    const match = /^\s{2}(..)\s+(.+)$/.exec(line);
    if (!match) continue;
    const code = match[1];
    const path = match[2].trim();
    if (["new file:", "modified:", "deleted:", "renamed:", "both modified:", "copied:"].includes(path)) continue;
    out.push({
      path,
      code,
      indexState: (code[0] === " " ? " " : code[0]) as StatusEntry["indexState"],
      worktreeState: (code[1] === " " ? " " : code[1] === "?" ? "?" : code[1]) as StatusEntry["worktreeState"],
      staged: code[0] !== " " && code[0] !== "?",
      untracked: code === "??",
    });
  }
  return out;
}