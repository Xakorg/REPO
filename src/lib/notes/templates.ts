/**
 * ============================================================================
 * XAKTEIR NOTES — TEMPLATES, DAILY NOTES, BACKLINKS, GRAPH
 * ============================================================================
 *
 * Everything that turns a flat list of documents into a navigable body of work:
 *
 *   - TEMPLATES. A template is a document kind `note` with a reserved tag. It
 *     defines the title pattern, the body, the notebook, tags, colour and ink
 *     preset. Applying one creates a real document with real fields; it does not
 *     store a pointer back to the template, because a note that silently changes
 *     when its template is edited is a bug report waiting to happen.
 *
 *   - DAILY NOTES. One note per calendar date, with an id derived from the date
 *     so opening "today" twice finds the same note. The body is assembled from a
 *     section list the user can edit, which is how most people actually use a
 *     daily note: headings they fill in.
 *
 *   - BACKLINKS. Real, computed from the `links` field of every document plus
 *     the wiki-link spans, not a stored denormalised copy that drifts.
 *
 *   - GRAPH. Nodes and edges derived from the same data, with orphan detection.
 *
 *   - STATS. Real word counts over the real bodies.
 */

// ---------------------------------------------------------------------------
// Templates
// ---------------------------------------------------------------------------

/** The tag that marks a note as a template. */
export const TEMPLATE_TAG = 'xakteir-template';

/** A note template. */
export interface NoteTemplate {
  /** Template id. Equal to the document id of the template note. */
  id: string;
  name: string;
  description: string;
  /** Title pattern. `{{date}}`, `{{time}}`, `{{title}}` are substituted. */
  titlePattern: string;
  /** Body, in the bodyFormat below. */
  body: string;
  bodyFormat: 'html' | 'md';
  notebookId: string;
  tags: string[];
  colour: string;
  /** Ink preset applied to new ink in this template's notes. */
  inkTool: string;
  inkSmoothing: 'smooth' | 'balanced' | 'responsive';
  /** Whether new notes from this template start locked. */
  locked: boolean;
  /** Built-in templates cannot be deleted, only hidden. */
  builtIn: boolean;
  hidden: boolean;
  /** Epoch millis. */
  createdAt: number;
  /** How many notes were created from it. Advisory; drifts if notes are deleted. */
  useCount: number;
}

/** The built-in templates. Real, useful, and editable after being copied. */
export const BUILT_IN_TEMPLATES: NoteTemplate[] = [
  {
    id: 'tpl_empty',
    name: 'Blank',
    description: 'An empty note with no structure.',
    titlePattern: '',
    body: '',
    bodyFormat: 'html',
    notebookId: '',
    tags: [],
    colour: '',
    inkTool: 'pen',
    inkSmoothing: 'balanced',
    locked: false,
    builtIn: true,
    hidden: false,
    createdAt: 0,
    useCount: 0,
  },
  {
    id: 'tpl_meeting',
    name: 'Meeting notes',
    description: 'Attendees, agenda, decisions and actions.',
    titlePattern: 'Meeting {{date}}',
    body: [
      '## Attendees',
      '',
      '- ',
      '',
      '## Agenda',
      '',
      '1. ',
      '',
      '## Decisions',
      '',
      '- ',
      '',
      '## Actions',
      '',
      '- [ ] ',
      '',
      '## Notes',
      '',
    ].join('\n'),
    bodyFormat: 'md',
    notebookId: '',
    tags: ['meeting'],
    colour: '#3b82f6',
    inkTool: 'pen',
    inkSmoothing: 'balanced',
    locked: false,
    builtIn: true,
    hidden: false,
    createdAt: 0,
    useCount: 0,
  },
  {
    id: 'tpl_daily',
    name: 'Daily note',
    description: 'Inbox, tasks and a log for one day.',
    titlePattern: '{{date}}',
    body: [
      '## Inbox',
      '',
      '- ',
      '',
      '## Tasks',
      '',
      '- [ ] ',
      '',
      '## Log',
      '',
    ].join('\n'),
    bodyFormat: 'md',
    notebookId: '',
    tags: ['daily'],
    colour: '',
    inkTool: 'pen',
    inkSmoothing: 'smooth',
    locked: false,
    builtIn: true,
    hidden: false,
    createdAt: 0,
    useCount: 0,
  },
  {
    id: 'tpl_lecture',
    name: 'Lecture',
    description: 'A class or talk, with questions worth revisiting.',
    titlePattern: 'Lecture {{date}}',
    body: [
      '## Summary',
      '',
      '',
      '## Key points',
      '',
      '- ',
      '',
      '## Questions',
      '',
      '- ',
      '',
      '## To review',
      '',
      '- ',
      '',
    ].join('\n'),
    bodyFormat: 'md',
    notebookId: '',
    tags: ['lecture', 'study'],
    colour: '#22c55e',
    inkTool: 'pen',
    inkSmoothing: 'balanced',
    locked: false,
    builtIn: true,
    hidden: false,
    createdAt: 0,
    useCount: 0,
  },
  {
    id: 'tpl_project',
    name: 'Project brief',
    description: 'Goal, scope, milestones and risks.',
    titlePattern: '{{title}}',
    body: [
      '## Goal',
      '',
      '',
      '## In scope',
      '',
      '- ',
      '',
      '## Out of scope',
      '',
      '- ',
      '',
      '## Milestones',
      '',
      '- ',
      '',
      '## Risks',
      '',
      '- ',
      '',
    ].join('\n'),
    bodyFormat: 'md',
    notebookId: '',
    tags: ['project'],
    colour: '#a855f7',
    inkTool: 'marker',
    inkSmoothing: 'balanced',
    locked: false,
    builtIn: true,
    hidden: false,
    createdAt: 0,
    useCount: 0,
  },
  {
    id: 'tpl_travel',
    name: 'Travel',
    description: 'Itinerary, bookings and documents.',
    titlePattern: 'Trip to {{title}}',
    body: [
      '## Itinerary',
      '',
      '| When | What | Where |',
      '| --- | --- | --- |',
      '|  |  |  |',
      '',
      '## Bookings',
      '',
      '- ',
      '',
      '## Documents',
      '',
      '- ',
      '',
      '## Notes',
      '',
    ].join('\n'),
    bodyFormat: 'md',
    notebookId: '',
    tags: ['travel'],
    colour: '#06b6d4',
    inkTool: 'pen',
    inkSmoothing: 'responsive',
    locked: false,
    builtIn: true,
    hidden: false,
    createdAt: 0,
    useCount: 0,
  },
  {
    id: 'tpl_ink',
    name: 'Ink page',
    description: 'A titled page with the ink surface already open.',
    titlePattern: '{{date}}',
    body: '',
    bodyFormat: 'html',
    notebookId: '',
    tags: ['ink'],
    colour: '#eab308',
    inkTool: 'pencil',
    inkSmoothing: 'smooth',
    locked: false,
    builtIn: true,
    hidden: false,
    createdAt: 0,
    useCount: 0,
  },
  {
    id: 'tpl_private',
    name: 'Private journal',
    description: 'A note that starts locked and asks for a passphrase.',
    titlePattern: '{{date}}',
    body: '## Today\n\n',
    bodyFormat: 'md',
    notebookId: '',
    tags: ['journal'],
    colour: '',
    inkTool: 'pen',
    inkSmoothing: 'balanced',
    locked: true,
    builtIn: true,
    hidden: false,
    createdAt: 0,
    useCount: 0,
  },
];

/** Substitutes `{{date}}`, `{{time}}` and `{{title}}` into a title pattern. */
export function applyTitlePattern(
  pattern: string,
  when: Date = new Date(),
  extra: Record<string, string> = {},
): string {
  const pad = (value: number): string => String(value).padStart(2, '0');
  const date = `${when.getFullYear()}-${pad(when.getMonth() + 1)}-${pad(when.getDate())}`;
  const time = `${pad(when.getHours())}:${pad(when.getMinutes())}`;
  const replacements: Record<string, string> = {
    date,
    time,
    weekday: String(when.getDay()),
    year: String(when.getFullYear()),
    month: pad(when.getMonth() + 1),
    day: pad(when.getDate()),
    ...extra,
  };
  return pattern.replace(/\{\{\s*([a-zA-Z]+)\s*\}\}/g, (match, key: string) => {
    const value = replacements[key.toLowerCase()];
    return value === undefined ? match : value;
  });
}

/** Fields a template contributes to a new note. */
export interface AppliedTemplate {
  title: string;
  body: string;
  bodyFormat: 'html' | 'md';
  notebookId: string;
  tags: string[];
  colour: string;
  inkTool: string;
  inkSmoothing: 'smooth' | 'balanced' | 'responsive';
  locked: boolean;
  /** True when the template was found among the built-ins. */
  builtIn: boolean;
}

/**
 * Resolves a template by id, preferring a user template over a built-in with the
 * same id, and returns the fields for a new note.
 */
export function applyTemplate(
  templates: NoteTemplate[],
  templateId: string,
  overrides: { notebookId?: string; when?: Date; extra?: Record<string, string> } = {},
): AppliedTemplate {
  const userTemplate = templates.find((template) => template.id === templateId);
  const template =
    userTemplate ?? BUILT_IN_TEMPLATES.find((entry) => entry.id === templateId) ?? BUILT_IN_TEMPLATES[0];
  const when = overrides.when ?? new Date();

  return {
    title: applyTitlePattern(template.titlePattern, when, overrides.extra ?? {}),
    body: template.body,
    bodyFormat: template.bodyFormat,
    notebookId: overrides.notebookId ?? template.notebookId,
    tags: template.tags.slice(),
    colour: template.colour,
    inkTool: template.inkTool,
    inkSmoothing: template.inkSmoothing,
    locked: template.locked,
    builtIn: template.builtIn,
  };
}

/**
 * Parses a template out of a note document.
 *
 * A template is an ordinary note carrying `TEMPLATE_TAG`, so the user can create
 * one by tagging a note rather than only through the template dialog. That is
 * also why template notes are hidden from the normal note list.
 */
export function noteToTemplate(
  id: string,
  title: string,
  body: string,
  bodyFormat: 'html' | 'md',
  tags: string[],
  notebookId: string,
  colour: string,
  createdAt: number,
): NoteTemplate | null {
  if (tags.indexOf(TEMPLATE_TAG) < 0) return null;
  return {
    id,
    name: title || 'Untitled template',
    description: '',
    titlePattern: '',
    body,
    bodyFormat,
    notebookId,
    tags: tags.filter((tag) => tag !== TEMPLATE_TAG),
    colour,
    inkTool: 'pen',
    inkSmoothing: 'balanced',
    locked: false,
    builtIn: false,
    hidden: false,
    createdAt,
    useCount: 0,
  };
}

// ---------------------------------------------------------------------------
// Daily notes
// ---------------------------------------------------------------------------

/** One section of a daily note. */
export interface DailySection {
  /** Heading text. */
  heading: string;
  /** Body under the heading. */
  body: string;
  /** Whether a new daily note starts with this section present. */
  includeByDefault: boolean;
}

/** The default daily note layout, all sections included. */
export const DEFAULT_DAILY_SECTIONS: DailySection[] = [
  { heading: 'Inbox', body: '', includeByDefault: true },
  { heading: 'Tasks', body: '- [ ] ', includeByDefault: true },
  { heading: 'Log', body: '', includeByDefault: true },
];

/**
 * Assembles a daily note body from a section list.
 *
 * Sections excluded by `includeByDefault` are omitted, but a section that
 * already exists in an existing body is preserved: the caller passes the current
 * body and this only fills in what is missing. That matters because a daily note
 * is long-lived — the user edits it all day and re-opening must not reset it.
 */
export function assembleDailyBody(
  sections: DailySection[],
  existingBody: string,
  format: 'html' | 'md',
): string {
  const included = sections.filter((section) => section.includeByDefault);
  if (format === 'html') {
    const parts: string[] = [];
    for (const section of included) {
      // Preserve whatever is already under this heading rather than overwriting.
      const existing = extractSectionHtml(existingBody, section.heading);
      const body = existing !== null ? existing : toHtml(section.body);
      parts.push(`<h2>${section.heading}</h2>${body || '<p></p>'}`);
    }
    return parts.join('\n');
  }

  const parts: string[] = [];
  for (const section of included) {
    const existing = extractSectionMarkdown(existingBody, section.heading);
    parts.push(`## ${section.heading}`);
    parts.push('');
    parts.push(existing !== null ? existing : section.body);
    parts.push('');
  }
  return parts.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd();
}

/** Converts a short plain-text or markdown fragment to HTML paragraphs. */
function toHtml(text: string): string {
  if (!text.trim()) return '';
  return text
    .split(/\n{2,}/)
    .map((block) => {
      const escaped = block
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');
      return `<p>${escaped.replace(/\n/g, '<br />')}</p>`;
    })
    .join('\n');
}

/** Reads the body under a `## heading` in markdown, or null when absent. */
export function extractSectionMarkdown(body: string, heading: string): string | null {
  const pattern = new RegExp(`^##\\s+${escapeRegExp(heading)}\\s*$`, 'im');
  const match = pattern.exec(body);
  if (!match) return null;
  const rest = body.slice(match.index + match[0].length);
  const nextHeading = /^##\s+/m.exec(rest);
  const section = nextHeading ? rest.slice(0, nextHeading.index) : rest;
  return section.replace(/^\n+|\n+$/g, '');
}

/** Reads the body under an `<h2>heading</h2>` in HTML, or null when absent. */
export function extractSectionHtml(body: string, heading: string): string | null {
  const pattern = new RegExp(
    `<h2[^>]*>\\s*${escapeRegExp(heading)}\\s*</h2>([\\s\\S]*?)(?=<h2[\\s>]|</article>|$)`,
    'i',
  );
  const match = pattern.exec(body);
  if (!match) return null;
  return match[1].trim();
}

/** Escapes a string for use inside a RegExp. */
function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Calendar data for one month, including leading and trailing days. */
export interface CalendarCell {
  /** YYYY-MM-DD, or empty for a padding cell outside the month. */
  iso: string;
  day: number;
  /** True when the cell is outside the requested month. */
  outside: boolean;
  /** True when the cell is today. */
  today: boolean;
  /** True when at least one note has this dailyDate. */
  hasNote: boolean;
  /** Number of notes dated this day. */
  count: number;
  /** True when this day has a daily note specifically. */
  hasDaily: boolean;
}

/**
 * Builds a 6x7 calendar grid for a month.
 *
 * Starts on Monday, because that is what most people in the audience expect and
 * because a calendar app that starts on Sunday is a constant small annoyance.
 * Six rows always, so the grid height never changes as the user pages through
 * months — a layout that jumps is a layout that loses clicks.
 */
export function buildCalendar(
  year: number,
  month0: number,
  dailyDates: Set<string>,
  countsByDate: Map<string, number>,
  todayIso: string,
): CalendarCell[] {
  const first = new Date(year, month0, 1);
  // getDay() is 0 for Sunday. Shift so Monday is 0.
  const leading = (first.getDay() + 6) % 7;
  const cells: CalendarCell[] = [];
  const startDate = new Date(year, month0, 1 - leading);

  for (let index = 0; index < 42; index++) {
    const date = new Date(startDate.getFullYear(), startDate.getMonth(), startDate.getDate() + index);
    const pad = (value: number): string => String(value).padStart(2, '0');
    const iso = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
    cells.push({
      iso,
      day: date.getDate(),
      outside: date.getMonth() !== month0,
      today: iso === todayIso,
      hasNote: (countsByDate.get(iso) ?? 0) > 0,
      count: countsByDate.get(iso) ?? 0,
      hasDaily: dailyDates.has(iso),
    });
  }
  return cells;
}

/** Weekday labels, Monday first. */
export const CALENDAR_WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

// ---------------------------------------------------------------------------
// Backlinks and the graph
// ---------------------------------------------------------------------------

/** The minimum data needed to build the link graph. */
export interface LinkSource {
  id: string;
  title: string;
  /** Document ids this one links out to. */
  links: string[];
  colour: string;
  pinned: boolean;
  editedAt: number;
  /** True when this document is itself a template and should be hidden. */
  isTemplate: boolean;
  /** True when the note is in the trash. */
  trashed: boolean;
}

/** A built graph, ready to lay out. */
export interface LinkGraph {
  nodes: Array<{
    id: string;
    title: string;
    colour: string;
    pinned: boolean;
    /** Undirected degree: inbound plus outbound. */
    degree: number;
    inDegree: number;
    outDegree: number;
    orphan: boolean;
  }>;
  edges: Array<{ from: string; to: string; weight: number }>;
  /** Ids that do not correspond to any document. Broken links. */
  dangling: string[];
  /** Nodes with no inbound links, for the orphans panel. */
  orphans: string[];
}

/**
 * Builds the link graph.
 *
 * Undirected degree is used for node sizing because a link is a link: a note with
 * 100 mentions of one note is connected to it in one place, and sizing by
 * multiplicity makes the referenced note enormous for no useful reason. The edge
 * weight still carries the multiplicity for anyone who wants it.
 *
 * Edges that point at a document that does not exist are collected as dangling
 * rather than silently dropped, so the UI can offer to create them.
 */
export function buildGraph(sources: LinkSource[]): LinkGraph {
  const byId = new Map<string, LinkSource>();
  for (const source of sources) {
    if (source.trashed) continue;
    byId.set(source.id, source);
  }

  const nodes = new Map<string, { inDegree: number; outDegree: number }>();
  const edgeWeights = new Map<string, number>();
  const dangling = new Set<string>();

  for (const source of byId.values()) {
    if (!nodes.has(source.id)) nodes.set(source.id, { inDegree: 0, outDegree: 0 });
    for (const target of source.links) {
      if (target === source.id) {
        // A self-link is real (a note linking to itself in a table of contents)
        // and contributes to neither degree. Keep it out of the graph so the
        // layout does not draw a zero-length edge.
        continue;
      }
      if (!byId.has(target)) {
        dangling.add(target);
        continue;
      }
      if (!nodes.has(target)) nodes.set(target, { inDegree: 0, outDegree: 0 });
      const degrees = nodes.get(source.id) as { inDegree: number; outDegree: number };
      degrees.outDegree += 1;
      (nodes.get(target) as { inDegree: number; outDegree: number }).inDegree += 1;
      const key = `${source.id}\u0000${target}`;
      edgeWeights.set(key, (edgeWeights.get(key) ?? 0) + 1);
    }
  }

  const out: LinkGraph = {
    nodes: [],
    edges: [],
    dangling: Array.from(dangling).sort(),
    orphans: [],
  };

  for (const source of byId.values()) {
    if (source.isTemplate) continue;
    const degrees = nodes.get(source.id) ?? { inDegree: 0, outDegree: 0 };
    const node = {
      id: source.id,
      title: source.title,
      colour: source.colour,
      pinned: source.pinned,
      degree: degrees.inDegree + degrees.outDegree,
      inDegree: degrees.inDegree,
      outDegree: degrees.outDegree,
      orphan: degrees.inDegree === 0 && degrees.outDegree === 0,
    };
    out.nodes.push(node);
    if (node.orphan) out.orphans.push(node.id);
  }

  for (const [key, weight] of edgeWeights) {
    const [from, to] = key.split('\u0000');
    out.edges.push({ from, to, weight });
  }

  out.nodes.sort((a, b) => b.degree - a.degree || a.title.localeCompare(b.title));
  out.edges.sort((a, b) => b.weight - a.weight || a.from.localeCompare(b.from));
  return out;
}

/**
 * Lays the graph out with a deterministic force simulation.
 *
 * Deterministic on purpose: there is no `Math.random()` in the seeding, so the
 * same graph always draws the same way. A graph that reshuffles every time the
 * panel opens is unusable, because the user builds spatial memory of it.
 *
 * The simulation runs a fixed number of iterations synchronously. For a few
 * hundred nodes that is a few milliseconds, and it is not worth a worker.
 */
export function layoutGraph(
  graph: LinkGraph,
  width: number,
  height: number,
  iterations = 220,
): Map<string, { x: number; y: number }> {
  const positions = new Map<string, { x: number; y: number }>();
  const nodes = graph.nodes;
  if (nodes.length === 0) return positions;

  // Seed on a phyllotaxis spiral, which spreads nodes evenly and is stable.
  const golden = Math.PI * (3 - Math.sqrt(5));
  nodes.forEach((node, index) => {
    const radius = Math.sqrt((index + 0.5) / nodes.length) * Math.min(width, height) * 0.42;
    const angle = index * golden;
    positions.set(node.id, {
      x: width / 2 + radius * Math.cos(angle),
      y: height / 2 + radius * Math.sin(angle),
    });
  });

  const degrees = new Map<string, number>();
  for (const node of nodes) degrees.set(node.id, Math.max(1, node.degree));

  const edges = graph.edges;
  const repulsion = (Math.min(width, height) * 0.9) / Math.sqrt(nodes.length);
  const alphaStart = 1;

  for (let step = 0; step < iterations; step++) {
    // Cool linearly, like d3-force. This is what stops it jittering forever.
    const alpha = alphaStart * (1 - step / iterations) ** 2 + 0.02;

    const displacement = new Map<string, { dx: number; dy: number }>();
    for (const node of nodes) displacement.set(node.id, { dx: 0, dy: 0 });

    // Repulsion, O(n^2). Fine at this scale and avoids a quadtree.
    for (let i = 0; i < nodes.length; i++) {
      const a = positions.get(nodes[i].id) as { x: number; y: number };
      const da = displacement.get(nodes[i].id) as { dx: number; dy: number };
      for (let j = i + 1; j < nodes.length; j++) {
        const b = positions.get(nodes[j].id) as { x: number; y: number };
        const db = displacement.get(nodes[j].id) as { dx: number; dy: number };
        let dx = a.x - b.x;
        let dy = a.y - b.y;
        let distance = Math.sqrt(dx * dx + dy * dy);
        if (distance < 0.01) {
          // Coincident nodes. Nudge apart deterministically using the index.
          dx = (i % 7) - 3;
          dy = (j % 7) - 3;
          distance = Math.sqrt(dx * dx + dy * dy) || 1;
        }
        const force = (repulsion * repulsion) / distance;
        const fx = (dx / distance) * force;
        const fy = (dy / distance) * force;
        da.dx += fx;
        da.dy += fy;
        db.dx -= fx;
        db.dy -= fy;
      }
    }

    // Attraction along edges, stronger for high-degree hubs so they end up
    // central rather than flung to the rim by the repulsion above.
    for (const edge of edges) {
      const a = positions.get(edge.from);
      const b = positions.get(edge.to);
      if (!a || !b) continue;
      const dx = a.x - b.x;
      const dy = a.y - b.y;
      const distance = Math.sqrt(dx * dx + dy * dy) || 1;
      const strength = 0.035 * Math.min(3, edge.weight) * (1 + Math.log(degrees.get(edge.from) ?? 1) * 0.2);
      const fx = (dx / distance) * strength * distance * 0.12;
      const fy = (dy / distance) * strength * distance * 0.12;
      const da = displacement.get(edge.from) as { dx: number; dy: number };
      const db = displacement.get(edge.to) as { dx: number; dy: number };
      da.dx -= fx;
      da.dy -= fy;
      db.dx += fx;
      db.dy += fy;
    }

    // Gravity toward the centre keeps disconnected nodes from drifting off.
    const cx = width / 2;
    const cy = height / 2;
    for (const node of nodes) {
      const position = positions.get(node.id) as { x: number; y: number };
      const delta = displacement.get(node.id) as { dx: number; dy: number };
      delta.dx += (cx - position.x) * 0.012;
      delta.dy += (cy - position.y) * 0.012;
    }

    const limit = Math.min(width, height) * 0.12;
    for (const node of nodes) {
      const position = positions.get(node.id) as { x: number; y: number };
      const delta = displacement.get(node.id) as { dx: number; dy: number };
      const magnitude = Math.sqrt(delta.dx * delta.dx + delta.dy * delta.dy);
      const scale = magnitude > limit ? limit / magnitude : 1;
      position.x += delta.dx * scale * alpha;
      position.y += delta.dy * scale * alpha;
      // Clamp inside the viewport so a node is never drawn off-canvas and
      // therefore invisible and unclickable.
      position.x = Math.max(18, Math.min(width - 18, position.x));
      position.y = Math.max(18, Math.min(height - 18, position.y));
    }
  }

  return positions;
}

// ---------------------------------------------------------------------------
// Stats
// ---------------------------------------------------------------------------

/** Aggregate writing statistics over a set of notes. */
export interface WritingStats {
  noteCount: number;
  wordCount: number;
  characterCount: number;
  lockedCount: number;
  trashedCount: number;
  /** Notes edited today. */
  editedToday: number;
  /** Words in notes edited today. */
  wordsToday: number;
  /** Longest note by word count. */
  longestId: string;
  longestWords: number;
  /** Histogram of words per note, bucketed by 100. */
  histogram: Array<{ label: string; count: number }>;
  /** ISO date -> notes edited that day, for the heat strip. */
  byDay: Map<string, number>;
}

/** Body text plus the metadata needed to compute stats. */
export interface StatSource {
  id: string;
  body: string;
  editedAt: number;
  locked: boolean;
  trashed: boolean;
}

/**
 * Computes real writing statistics.
 *
 * Word counts are computed from the actual stored body. A locked note's body is
 * ciphertext, so it is counted by note but not by word, and `lockedCount` is
 * reported so the total is not mistaken for complete.
 */
export function computeWritingStats(sources: StatSource[], todayIso: string): WritingStats {
  const out: WritingStats = {
    noteCount: 0,
    wordCount: 0,
    characterCount: 0,
    lockedCount: 0,
    trashedCount: 0,
    editedToday: 0,
    wordsToday: 0,
    longestId: '',
    longestWords: 0,
    histogram: [],
    byDay: new Map(),
  };

  const buckets = new Map<number, number>();
  let dayCount = 0;

  for (const source of sources) {
    if (source.trashed) {
      out.trashedCount += 1;
      continue;
    }
    out.noteCount += 1;
    if (source.locked) {
      out.lockedCount += 1;
      continue;
    }
    const words = countWords(source.body);
    out.wordCount += words;
    out.characterCount += source.body.length;
    if (words > out.longestWords) {
      out.longestWords = words;
      out.longestId = source.id;
    }
    const bucket = Math.floor(words / 100) * 100;
    buckets.set(bucket, (buckets.get(bucket) ?? 0) + 1);

    if (source.editedAt > 0) {
      const day = isoOf(source.editedAt);
      if (day) {
        if (day === todayIso) {
          out.editedToday += 1;
          out.wordsToday += words;
        }
        byDayAdd(out.byDay, day);
        dayCount += 1;
      }
    }
  }

  void dayCount;
  for (const [bucket, count] of Array.from(buckets.entries()).sort((a, b) => a[0] - b[0])) {
    out.histogram.push({ label: bucket === 0 ? '0-99' : `${bucket}-${bucket + 99}`, count });
  }
  return out;
}

/** Adds one to a map's value. */
function byDayAdd(map: Map<string, number>, key: string): void {
  map.set(key, (map.get(key) ?? 0) + 1);
}

/** ISO date from epoch millis, local time. */
function isoOf(epochMs: number): string {
  if (!epochMs) return '';
  const date = new Date(epochMs);
  const pad = (value: number): string => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** Counts words in HTML or markdown. Strips tags first so markup is not counted. */
export function countWords(body: string): number {
  const text = body
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/[#*_>`~[\]()!-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!text) return 0;
  return text.split(' ').filter((word) => word.length > 0).length;
}

/**
 * Computes a streak of consecutive days with at least one edit.
 *
 * Walking back from today rather than forward from the first record means a
 * streak that started six months ago and is still alive reports correctly, and
 * an empty history reports zero rather than a number derived from nothing.
 */
export function computeStreak(byDay: Map<string, number>, todayIso: string): number {
  if (byDay.size === 0) return 0;
  let streak = 0;
  const cursor = new Date(
    parseInt(todayIso.slice(0, 4), 10),
    parseInt(todayIso.slice(5, 7), 10) - 1,
    parseInt(todayIso.slice(8, 10), 10),
  );
  // If today has no edits yet, the streak is not broken until tomorrow, so start
  // counting from yesterday. This matches how every writing streak app behaves
  // and avoids the "my streak vanished at midnight" complaint.
  if (!byDay.has(todayIso)) {
    cursor.setDate(cursor.getDate() - 1);
  }
  for (let step = 0; step < 3650; step++) {
    const pad = (value: number): string => String(value).padStart(2, '0');
    const iso = `${cursor.getFullYear()}-${pad(cursor.getMonth() + 1)}-${pad(cursor.getDate())}`;
    if (!byDay.has(iso)) break;
    streak += 1;
    cursor.setDate(cursor.getDate() - 1);
  }
  return streak;
}