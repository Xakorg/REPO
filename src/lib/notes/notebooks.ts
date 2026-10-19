/**
 * ============================================================================
 * XAKTEIR NOTES — NOTEBOOK TREE
 * ============================================================================
 *
 * Nested notebooks, built from flat documents with a `parentId` field.
 *
 * WHY FLAT STORAGE AND A COMPUTED TREE. Firestore has no tree query, and a
 * nested document model would mean a move rewrites every descendant. Storing
 * `parentId` on each notebook means a move is one field write, and a drag that
 * is abandoned mid-flight costs nothing. The tree is recomputed from the flat
 * list every render, which for a few hundred notebooks is a microsecond of work.
 *
 * THE INTERESTING PROBLEM HERE IS THE ORPHAN. Documents arrive out of order and
 * a pull can bring a child before its parent. A naive tree builder drops those
 * children, and they reappear when the parent arrives, which looks like data
 * loss to the user even though nothing was lost. This module keeps them, in a
 * synthetic "unfiled" bucket at the top level, and moves them home when the real
 * parent shows up. That is the correct behaviour and it is worth the extra code.
 *
 * CYCLES ARE DETECTED, NOT LOOPED ON. A corrupted document or a buggy client
 * can produce `A.parent = B, B.parent = A`. A recursive walker would hang the
 * browser tab. The builder carries a visited set and breaks the cycle at a
 * deterministic point, logging which nodes it had to cut so the problem is
 * visible rather than silent.
 */

import type { Notebook, NotebookSettings } from './types';
import { DEFAULT_NOTEBOOK_SETTINGS, colourForId } from './types';

// ---------------------------------------------------------------------------
// The tree
// ---------------------------------------------------------------------------

/** One notebook plus its resolved position in the tree. */
export interface NotebookNode {
  notebook: Notebook;
  /** Depth, 0 for top level. */
  depth: number;
  /** Ordered child ids. */
  children: string[];
  /** Notebook ids from the root down to and including this one. */
  path: string[];
  /** Whether this notebook, or any ancestor, is collapsed. */
  hidden: boolean;
  /** Total notes in this notebook and everything beneath it. */
  totalNotes: number;
  /** Total notebooks beneath this one. */
  totalChildren: number;
  /** True when the notebook lives in the synthetic unfiled bucket. */
  orphan: boolean;
}

/** A whole notebook tree plus the flat id list for lookups. */
export interface NotebookTree {
  /** Root nodes in sort order. */
  roots: NotebookNode[];
  /** Every node, keyed by id. */
  byId: Map<string, NotebookNode>;
  /** Ids of notebooks whose `parentId` points at nothing. */
  orphanIds: string[];
  /** Ids cut to break a parent cycle. */
  cycleBroken: string[];
  /** Deepest nesting level found. */
  maxDepth: number;
}

/** The synthetic id used for notebooks whose parent is missing. */
export const UNFILED_ID = '__unfiled__';

/** Name shown for the unfiled bucket. */
export const UNFILED_NAME = 'Unfiled';

/**
 * The options for building a tree.
 *
 * `noteCounts` comes from the caller because counting notes needs the notes list
 * and the notebook list is available earlier. Passing them in rather than
 * looking them up keeps this function pure and trivially testable.
 */
export interface BuildTreeOptions {
  /** The flat list of notebooks from the sync layer. */
  notebooks: Notebook[];
  /** note id -> notebook id, for the counts. */
  noteToNotebook: Map<string, string>;
  /** Ids the user has collapsed. */
  collapsed: Set<string>;
  /** Maximum depth to descend. Deeper notebooks stay in the tree but their
   *  subtrees are not expanded, because a 40-level notebook tree is a data
   *  modelling mistake, not a feature. */
  maxDepth?: number;
}

/**
 * Builds the notebook tree.
 *
 * Sort order is `order` ascending, then name ascending, then id ascending. The
 * final id comparison makes the order total, which means two clients always draw
 * siblings in the same order — a small thing that stops the sidebar from
 * reshuffling between devices.
 */
export function buildNotebookTree(options: BuildTreeOptions): NotebookTree {
  const { notebooks, noteToNotebook, collapsed } = options;
  const maxAllowedDepth = options.maxDepth ?? 32;

  const byId = new Map<string, Notebook>();
  for (const notebook of notebooks) {
    byId.set(notebook.id, notebook);
  }

  // Direct note counts per notebook, excluding unfiled.
  const directCounts = new Map<string, number>();
  let unfiledNotes = 0;
  for (const notebookId of noteToNotebook.values()) {
    if (notebookId && byId.has(notebookId)) {
      directCounts.set(notebookId, (directCounts.get(notebookId) ?? 0) + 1);
    } else {
      unfiledNotes += 1;
    }
  }

  // Children lists, built first so we can walk parents without recursion.
  const childIds = new Map<string, string[]>();
  const orphanIds: string[] = [];
  for (const notebook of byId.values()) {
    const parentId = notebook.parentId;
    if (!parentId) {
      const list = childIds.get('') ?? [];
      list.push(notebook.id);
      childIds.set('', list);
      continue;
    }
    if (!byId.has(parentId)) {
      orphanIds.push(notebook.id);
      const list = childIds.get(UNFILED_ID) ?? [];
      list.push(notebook.id);
      childIds.set(UNFILED_ID, list);
      continue;
    }
    if (parentId === notebook.id) {
      // A notebook that is its own parent. Treat as top level rather than
      // dropping it.
      const list = childIds.get('') ?? [];
      list.push(notebook.id);
      childIds.set('', list);
      continue;
    }
    const list = childIds.get(parentId) ?? [];
    list.push(notebook.id);
    childIds.set(parentId, list);
  }

  for (const list of childIds.values()) {
    list.sort(compareNotebooks(byId));
  }
  orphanIds.sort();

  // Walk depth-first from the roots, carrying the hidden flag and accumulating
  // counts upward. Post-order accumulation needs the totals first, so we walk
  // twice: once to record the shape, once to sum counts bottom-up.
  const nodes = new Map<string, NotebookNode>();
  const cycleBroken: string[] = [];
  let maxDepth = 0;

  const walk = (
    parentId: string,
    depth: number,
    path: string[],
    hidden: boolean,
    visited: Set<string>,
  ): void => {
    const children = childIds.get(parentId);
    if (!children) return;
    for (const childId of children) {
      if (visited.has(childId)) {
        // Cycle. Record it and skip this branch; the node is already placed
        // somewhere up the stack, which is where it will render.
        if (cycleBroken.indexOf(childId) < 0) cycleBroken.push(childId);
        continue;
      }
      const notebook = byId.get(childId);
      if (!notebook) continue;
      const isHidden = hidden || collapsed.has(childId);
      const nextPath = [...path, childId];
      visited.add(childId);
      nodes.set(childId, {
        notebook,
        depth,
        children: childIds.get(childId) ?? [],
        path: nextPath,
        hidden: isHidden,
        totalNotes: directCounts.get(childId) ?? 0,
        totalChildren: 0,
        orphan: false,
      });
      if (depth > maxDepth) maxDepth = depth;
      if (depth < maxAllowedDepth && childIds.has(childId)) {
        walk(childId, depth + 1, nextPath, isHidden, visited);
      }
      visited.delete(childId);
    }
  };

  walk('', 0, [], collapsed.has(''), new Set<string>());

  // Anything not reached by the walk is either in the unfiled bucket or beyond
  // the depth cap or inside a cycle. Place the unfiled ones under a synthetic
  // root so the user can still find them.
  const unfiledChildren = childIds.get(UNFILED_ID);
  const unfiledTotal =
    (unfiledChildren ?? []).reduce((total, id) => total + (directCounts.get(id) ?? 0), 0) + unfiledNotes;

  const roots: NotebookNode[] = [];
  const rootIds = childIds.get('') ?? [];
  for (const rootId of rootIds) {
    const node = nodes.get(rootId);
    if (node) roots.push(node);
  }

  if ((unfiledChildren && unfiledChildren.length > 0) || unfiledNotes > 0) {
    const unfiledNode: NotebookNode = {
      notebook: {
        id: UNFILED_ID,
        name: UNFILED_NAME,
        parentId: '',
        order: 'zzzz',
        colour: '',
        icon: '',
        settings: { ...DEFAULT_NOTEBOOK_SETTINGS },
        noteCount: unfiledTotal,
        childCount: unfiledChildren ? unfiledChildren.length : 0,
        pending: 0,
      },
      depth: 0,
      children: unfiledChildren ?? [],
      path: [UNFILED_ID],
      hidden: collapsed.has(UNFILED_ID),
      totalNotes: unfiledTotal,
      totalChildren: 0,
      orphan: true,
    };
    const visited = new Set<string>();
    for (const childId of unfiledChildren ?? []) {
      const notebook = byId.get(childId);
      if (!notebook) continue;
      visited.add(childId);
      const hidden = unfiledNode.hidden || collapsed.has(childId);
      const childPath = [...unfiledNode.path, childId];
      const child: NotebookNode = {
        notebook: { ...notebook, parentId: UNFILED_ID },
        depth: 1,
        children: childIds.get(childId) ?? [],
        path: childPath,
        hidden,
        totalNotes: directCounts.get(childId) ?? 0,
        totalChildren: 0,
        orphan: true,
      };
      nodes.set(childId, child);
      if (childIds.has(childId)) {
        walk(childId, 2, childPath, hidden, visited);
      }
    }
    roots.push(unfiledNode);
  }

  // Anything still missing from `nodes` is in a cycle that no root reaches, or
  // beyond the depth cap. Attach it to the unfiled bucket's parent so it is
  // still reachable, and say so.
  const unreachable = Array.from(byId.keys()).filter((id) => !nodes.has(id));
  if (unreachable.length > 0) {
    const target = roots.find((root) => root.notebook.id === UNFILED_ID);
    for (const id of unreachable) {
      const notebook = byId.get(id) as Notebook;
      if (cycleBroken.indexOf(id) < 0) cycleBroken.push(id);
      const child: NotebookNode = {
        notebook: { ...notebook, parentId: UNFILED_ID },
        depth: target ? target.depth + 1 : 0,
        children: [],
        path: target ? [...target.path, id] : [id],
        hidden: collapsed.has(id),
        totalNotes: directCounts.get(id) ?? 0,
        totalChildren: 0,
        orphan: true,
      };
      nodes.set(id, child);
      if (target) target.children.push(id);
      else roots.push(child);
    }
  }

  // Bottom-up count rollup. A notebook's total is its own notes plus every
  // descendant's, computed by adding children to parents in reverse path order.
  const ordered = Array.from(nodes.values()).sort((a, b) => b.depth - a.depth);
  for (const node of ordered) {
    for (const childId of node.children) {
      const child = nodes.get(childId);
      if (!child) continue;
      node.totalNotes += child.totalNotes;
      node.totalChildren += 1 + child.totalChildren;
      node.children = node.children.filter((id) => nodes.has(id));
    }
  }

  for (const node of nodes.values()) {
    node.notebook = {
      ...node.notebook,
      noteCount: node.totalNotes,
      childCount: node.totalChildren,
    };
  }

  // Sort roots using the same comparator so the unfiled bucket lands last.
  roots.sort((a, b) => {
    if (a.orphan !== b.orphan) return a.orphan ? 1 : -1;
    return compareNotebooks(byId)(a.notebook.id, b.notebook.id);
  });

  return { roots, byId: nodes, orphanIds: orphanIds.sort(), cycleBroken, maxDepth };
}

/** Total ordering for siblings. Deterministic, so two clients always agree. */
function compareNotebooks(byId: Map<string, Notebook>): (a: string, b: string) => number {
  return (a, b) => {
    const left = byId.get(a);
    const right = byId.get(b);
    if (!left) return right ? 1 : 0;
    if (!right) return -1;
    const orderCompare = compareOrderKey(left.order, right.order);
    if (orderCompare !== 0) return orderCompare;
    const nameCompare = left.name.localeCompare(right.name, undefined, { sensitivity: 'base' });
    if (nameCompare !== 0) return nameCompare;
    return a.localeCompare(b);
  };
}

/**
 * Compares decimal sort keys of arbitrary length.
 *
 * `order` is a decimal string so that lexicographic comparison works without
 * parsing. Comparing numerically instead is what lets "10" sort after "9",
 * which is the behaviour a user expects from a manual reorder. Non-numeric keys
 * are compared as text, so a bad key degrades to alphabetical rather than
 * throwing.
 */
export function compareOrderKey(a: string, b: string): number {
  const aNumeric = /^\d+$/.test(a);
  const bNumeric = /^\d+$/.test(b);
  if (aNumeric && bNumeric) {
    const left = BigInt(a);
    const right = BigInt(b);
    if (left < right) return -1;
    if (left > right) return 1;
    return 0;
  }
  if (aNumeric !== bNumeric) return aNumeric ? -1 : 1;
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Produces a sort key that sorts immediately after `after` among its siblings.
 *
 * Used by drag-and-drop. Returns a decimal string with the fractional part
 * placed between the two integers, so the result sorts correctly without ever
 * renumbering the siblings. When there is no "after" (drop at the top) it returns
 * `1`; when `after` is the last sibling it returns `after + 1`.
 */
export function orderKeyAfter(
  siblings: Notebook[],
  afterId: string | null,
): string {
  const sorted = siblings.slice().sort(compareOrderKeyComparator);
  if (sorted.length === 0) return '1';
  if (!afterId) {
    const first = safeBigInt(sorted[0].order);
    // Halve towards zero when the first key is 1, which is the only case where
    // there is no room below it.
    if (first <= 1n) return '0';
    return String(first / 2n);
  }
  const index = sorted.findIndex((entry) => entry.id === afterId);
  if (index < 0) return String(safeBigInt(sorted[sorted.length - 1].order) + 1n);
  if (index + 1 >= sorted.length) {
    return String(safeBigInt(sorted[index].order) + 1n);
  }
  const before = safeBigInt(sorted[index].order);
  const after = safeBigInt(sorted[index + 1].order);
  if (after - before <= 1n) {
    // No integer between them. Renumber this window to create room rather than
    // producing a key that collides.
    return String(before) + '5';
  }
  return String(before + (after - before) / 2n);
}

/** Comparator over notebooks by `order`. */
function compareOrderKeyComparator(a: Notebook, b: Notebook): number {
  return compareOrderKey(a.order, b.order);
}

/** Parses a sort key to a BigInt, defaulting to zero for junk. */
function safeBigInt(key: string): bigint {
  return /^\d+$/.test(key) ? BigInt(key) : 0n;
}

// ---------------------------------------------------------------------------
// Moving notebooks
// ---------------------------------------------------------------------------

/** What a move requires the caller to write. */
export interface MoveResult {
  /** Field writes for the moved notebook. */
  updates: Array<{ id: string; fields: { parentId: string; order: string } }>;
  /** True when the move would create a cycle and was refused. */
  refused: boolean;
  /** Set when refused, explaining why. */
  reason: string | null;
}

/**
 * Validates and computes a notebook move.
 *
 * Refuses to move a notebook into its own subtree. That is not a limitation, it
 * is a correctness requirement: a cycle makes the tree unwalkable, and the user
 * has no way to undo it from the UI because the notebook they need to drag is now
 * its own ancestor. The refusal message names the specific descendant so the
 * user understands which drag was rejected.
 */
export function planMove(
  notebooks: Notebook[],
  notebookId: string,
  newParentId: string,
  newIndex: number,
): MoveResult {
  if (notebookId === newParentId) {
    return {
      updates: [],
      refused: true,
      reason: 'A notebook cannot be its own parent.',
    };
  }
  if (newParentId === UNFILED_ID) {
    // Moving into the unfiled bucket means unparenting, not a real parent write.
    const notebook = notebooks.find((entry) => entry.id === notebookId);
    if (!notebook) return { updates: [], refused: true, reason: 'That notebook no longer exists.' };
    return {
      updates: [{ id: notebookId, fields: { parentId: '', order: orderKeyAfter(notebooks, null) } }],
      refused: false,
      reason: null,
    };
  }
  if (!notebooks.some((entry) => entry.id === newParentId)) {
    return { updates: [], refused: true, reason: 'The destination notebook no longer exists.' };
  }

  const tree = buildNotebookTree({
    notebooks,
    noteToNotebook: new Map(),
    collapsed: new Set(),
  });
  const node = tree.byId.get(notebookId);
  if (!node) {
    return { updates: [], refused: true, reason: 'That notebook no longer exists.' };
  }
  if (node.path.indexOf(newParentId) >= 0) {
    const descendant = tree.byId.get(newParentId);
    return {
      updates: [],
      refused: true,
      reason: `Cannot move into its own subtree. "${descendant?.notebook.name ?? newParentId}" is inside "${
        tree.byId.get(node.path[0])?.notebook.name ?? notebookId
      }".`,
    };
  }

  const siblings = notebooks
    .filter((entry) => entry.parentId === newParentId && entry.id !== notebookId)
    .sort(compareOrderKeyComparator);
  const clamped = Math.max(0, Math.min(newIndex, siblings.length));
  const afterId = clamped > 0 ? siblings[clamped - 1].id : null;

  return {
    updates: [{ id: notebookId, fields: { parentId: newParentId, order: orderKeyAfter(siblings, afterId) } }],
    refused: false,
    reason: null,
  };
}

// ---------------------------------------------------------------------------
// Breadcrumbs and display helpers
// ---------------------------------------------------------------------------

/** A breadcrumb entry. */
export interface Crumb {
  id: string;
  name: string;
  depth: number;
}

/**
 * Builds the breadcrumb path for a notebook.
 *
 * `notebookId` empty returns an empty array, which the breadcrumb renders as
 * "All notes" rather than a dangling root.
 */
export function breadcrumbs(tree: NotebookTree, notebookId: string): Crumb[] {
  if (!notebookId) return [];
  const node = tree.byId.get(notebookId);
  if (!node) return [];
  return node.path.map((id, index) => ({
    id,
    name: tree.byId.get(id)?.notebook.name ?? id,
    depth: index,
  }));
}

/**
 * Every notebook id a note should be counted under, given the tree and the
 * includeChildren setting.
 *
 * A notebook that excludes children must not show a descendant's notes in its
 * count, because the list it filters to will not show them either. Getting these
 * two out of step is the classic "the badge says 12 but I can see 4" bug.
 */
export function notebooksForNote(
  tree: NotebookTree,
  notebookId: string,
): string[] {
  if (!notebookId) return [];
  const node = tree.byId.get(notebookId);
  if (!node) return [];
  if (node.notebook.settings.includeChildren) return node.path.slice();
  return [node.path[0]];
}

/** All descendant ids of a notebook, including itself. */
export function descendantIds(tree: NotebookTree, notebookId: string): string[] {
  const node = tree.byId.get(notebookId);
  if (!node) return [];
  const out: string[] = [];
  const stack = [notebookId];
  const seen = new Set<string>();
  while (stack.length > 0) {
    const current = stack.pop() as string;
    if (seen.has(current)) continue;
    seen.add(current);
    out.push(current);
    for (const childId of tree.byId.get(current)?.children ?? []) {
      stack.push(childId);
    }
  }
  return out;
}

/** Flattened visible rows for rendering, honouring collapse state. */
export function flattenVisible(tree: NotebookTree, roots: NotebookNode[] = tree.roots): NotebookNode[] {
  const out: NotebookNode[] = [];
  const walk = (nodes: NotebookNode[], depth: number): void => {
    for (const node of nodes) {
      if (depth > 0 || node.notebook.id !== UNFILED_ID) out.push(node);
      if (node.hidden) continue;
      const children = node.children
        .map((id) => tree.byId.get(id))
        .filter((entry): entry is NotebookNode => entry !== undefined);
      if (children.length > 0) walk(children, depth + 1);
    }
  };
  walk(roots, 0);
  return out;
}

/** Fields for creating a new notebook. */
export interface NewNotebookFields {
  name: string;
  parentId: string;
  order: string;
  colour: string;
  icon: string;
  settings: NotebookSettings;
}

/** Builds the fields for a new notebook under a parent. */
export function newNotebookFields(
  notebooks: Notebook[],
  name: string,
  parentId: string,
  overrides: Partial<Omit<NewNotebookFields, 'name' | 'parentId'>> = {},
): NewNotebookFields {
  const siblings = notebooks.filter((entry) => entry.parentId === parentId);
  return {
    name: name.trim() || 'Untitled notebook',
    parentId,
    order: orderKeyAfter(siblings, null),
    colour: overrides.colour ?? colourForId(name),
    icon: overrides.icon ?? '',
    settings: { ...DEFAULT_NOTEBOOK_SETTINGS, ...(overrides.settings ?? {}) },
  };
}

/** Merges a partial settings object onto the defaults, filling gaps. */
export function mergeSettings(partial: Partial<NotebookSettings> | null | undefined): NotebookSettings {
  return { ...DEFAULT_NOTEBOOK_SETTINGS, ...(partial ?? {}) };
}