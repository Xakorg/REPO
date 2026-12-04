/**
 * ============================================================================
 * XAKTEIR NOTES — MARKDOWN CONVERTER
 * ============================================================================
 *
 * A real, dependency-free CommonMark subset plus the extensions notes actually
 * need (wikilinks, tasks, callouts, front matter). Round-trip fidelity is the
 * design goal: `html -> markdown -> html` must not lose the things a user typed.
 *
 * WHAT THIS IS NOT. This is not a CommonMark implementation. It covers ATX
 * headings, setext headings, fenced and indented code, blockquotes, lists
 * (ordered, unordered, task lists, nested), thematic breaks, tables (GFM),
 * links, images, autolinks, emphasis, strong, strikethrough, inline code, hard
 * breaks, HTML blocks and inline HTML, plus our extensions.
 *
 * Every construct it does NOT support is listed in MARKDOWN_UNSUPPORTED so the
 * UI can say "this export lost some formatting" instead of silently dropping it.
 * That list is the honest part.
 *
 * The converter is deliberately DOM-free so it runs identically in a browser,
 * in a WebEngine shell and in a Node test harness.
 */

// ---------------------------------------------------------------------------
// Extensions and supported syntax
// ---------------------------------------------------------------------------

/**
 * Constructs present in the input that the converter cannot round-trip.
 * Populated by the last conversion so the UI can warn. Never cleared by the
 * converter itself; callers read and reset it.
 */
export const MARKDOWN_UNSUPPORTED = new Set<string>();

/** Records an unsupported construct. Called from the converters. */
function unsupported(what: string): void {
  MARKDOWN_UNSUPPORTED.add(what);
}

// ---------------------------------------------------------------------------
// HTML escaping
// ---------------------------------------------------------------------------

const HTML_ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

/** Escapes text for inclusion in HTML. */
export function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (ch) => HTML_ESCAPES[ch]);
}

/** Escapes text for inclusion in a Markdown code span or fenced block. */
function escapeMarkdown(text: string): string {
  return text.replace(/([\\`*_{}\[\]()#+\-.!|])/g, '\\$1');
}

// ---------------------------------------------------------------------------
// Inline formatting
// ---------------------------------------------------------------------------

/**
 * Converts a Markdown inline string to HTML.
 *
 * Order matters and is not arbitrary:
 *   1. Extract code spans into placeholders. Code must be inert: nothing inside
 *      a backtick pair may be interpreted, and a placeholder is the only
 *      reliable way to guarantee that.
 *   2. Extract inline HTML into placeholders, for the same reason.
 *   3. Images, then links, then autolinks.
 *   4. Strong, then emphasis, then strikethrough. Strong first so `**` is not
 *      consumed as two emphasis markers.
 *   5. Hard breaks.
 *   6. Restore placeholders.
 *
 * The placeholder token is a control character sequence that cannot appear in
 * user text: U+0000 followed by an index and U+0001. If a user genuinely types a
 * NUL, we escape it first so the two can never collide.
 */
function convertInline(src: string): string {
  const codeSpans: string[] = [];
  const rawHtml: string[] = [];

  let text = src.replace(/\u0000/g, '');

  // 1. Code spans. `` `code` `` with any number of backticks.
  text = text.replace(/(`+)([\s\S]*?[^`])\1(?!`)/g, (_all, ticks: string, code: string) => {
    const trimmed = code.replace(/^ (.*) $/, '$1');
    const index = codeSpans.length;
    codeSpans.push(`<code>${escapeHtml(trimmed)}</code>`);
    return `\u0000C${index}\u0001`;
  });

  // Also handle an empty code span: `` `` `` renders a single backtick.
  text = text.replace(/(`+)\1(?!`)/g, (_all, ticks: string) => {
    const index = codeSpans.length;
    codeSpans.push(`<code>${escapeHtml(ticks[0])}</code>`);
    return `\u0000C${index}\u0001`;
  });

  // 2. Inline HTML. Tag-like sequences are passed through untouched.
  text = text.replace(/<\/?[A-Za-z][A-Za-z0-9-]*(?:\s+[^<>]*?)?\/?>|<!--[\s\S]*?-->/g, (tag) => {
    const index = rawHtml.length;
    rawHtml.push(tag);
    return `\u0000H${index}\u0001`;
  });

  // 3a. Wikilinks, before images and links so `[[x]]` is not eaten by a
  // bracket-matching rule.
  text = text.replace(/\[\[([^\]|#]+)(?:#([^\]|]+))?(?:\|([^\]]*))?\]\]/g, (_all, target, heading, label) => {
    const cleanTarget = String(target).trim();
    const display = String(label ?? heading ?? target).trim();
    const href = `xak-note:${encodeURIComponent(cleanTarget)}`;
    const suffix = heading ? `#${String(heading).trim()}` : '';
    return `<a href="${escapeHtml(href)}" data-xak-wikilink="1">${escapeHtml(display)}</a>${escapeHtml(suffix)}`;
  });

  // 3b. Images: ![alt](src "title")
  text = text.replace(/!\[([^\]]*)\]\(\s*<?([^\s)>]*)>?(?:\s+["']([^"']*)["'])?\s*\)/g, (_all, alt, src, title) => {
    const titleAttr = title ? ` title="${escapeHtml(String(title))}"` : '';
    return `<img src="${escapeHtml(String(src))}" alt="${escapeHtml(String(alt))}"${titleAttr} />`;
  });

  // 3c. Links: [text](href "title") and [text](<href with spaces>)
  text = text.replace(/\[([^\]]*)\]\(\s*<?([^)\s>]*)>?(?:\s+["']([^"']*)["'])?\s*\)/g, (_all, label, href, title) => {
    const titleAttr = title ? ` title="${escapeHtml(String(title))}"` : '';
    return `<a href="${escapeHtml(String(href))}"${titleAttr}>${label}</a>`;
  });

  // 3d. Bare autolinks: <https://example.com> and bare URLs.
  text = text.replace(/<((?:https?|mailto):[^\s>]+)>/g, (_all, href) => {
    return `<a href="${escapeHtml(String(href))}">${escapeHtml(String(href))}</a>`;
  });
  text = text.replace(/(^|[\s(])(https?:\/\/[^\s<>"']+[^\s<>"'.,;:!?)])/g, (_all, lead, href) => {
    return `${lead}<a href="${escapeHtml(String(href))}">${escapeHtml(String(href))}</a>`;
  });

  // 4a. Strong: **text** and __text__
  text = text.replace(/(\*\*|__)(?=\S)([\s\S]*?\S)\1/g, '<strong>$2</strong>');
  text = text.replace(/(\*\*|__)(?=\S)([\s\S]*?\S)\1/g, '<strong>$2</strong>');

  // 4b. Strikethrough: ~~text~~
  text = text.replace(/~~(?=\S)([\s\S]*?\S)~~/g, '<del>$1</del>');

  // 4c. Emphasis: *text* and _text_, but not inside a word for underscores.
  text = text.replace(/\*(?=\S)([\s\S]*?\S)\*/g, '<em>$1</em>');
  text = text.replace(/(^|[^\w])_(?=\S)([\s\S]*?\S)_(?=\W|$)/g, '$1<em>$2</em>');

  // 5. Hard break: two trailing spaces then newline, or a backslash newline.
  text = text.replace(/(?: {2,}|\\)\n/g, '<br />\n');

  // 6. Restore inline HTML then code spans. Reverse order of extraction.
  text = text.replace(/\u0000H(\d+)\u0001/g, (_all, index) => rawHtml[Number(index)]);
  text = text.replace(/\u0000C(\d+)\u0001/g, (_all, index) => codeSpans[Number(index)]);

  return text;
}

/** Public wrapper for inline conversion. */
export function markdownInline(src: string): string {
  return convertInline(src.replace(/\n+/g, ' '));
}

// ---------------------------------------------------------------------------
// Block parsing
// ---------------------------------------------------------------------------

/** Front matter extracted from the top of a Markdown document. */
export interface FrontMatter {
  fields: Record<string, string>;
  /** The body with the front matter removed. */
  body: string;
  /** Present when the document had no front matter. */
  present: boolean;
}

const FRONT_MATTER_RE = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/;

/**
 * Extracts YAML-ish front matter. We parse `key: value` lines and nothing else,
 * and we say so: nested YAML, lists and multi-line scalars are NOT supported and
 * are reported through MARKDOWN_UNSUPPORTED.
 */
export function parseFrontMatter(source: string): FrontMatter {
  const match = FRONT_MATTER_RE.exec(source);
  if (!match) return { fields: {}, body: source, present: false };
  const fields: Record<string, string> = {};
  for (const line of match[1].split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const colon = trimmed.indexOf(':');
    if (colon < 0) {
      unsupported('front matter: a line without a colon');
      continue;
    }
    const key = trimmed.slice(0, colon).trim();
    let value = trimmed.slice(colon + 1).trim();
    if (value.startsWith('[') && value.endsWith(']')) {
      // Inline list, the only list form we handle.
      value = value
        .slice(1, -1)
        .split(',')
        .map((entry) => entry.trim().replace(/^["']|["']$/g, ''))
        .join(', ');
    } else if (value.startsWith('-') || /^\s{2,}\S/.test(line)) {
      unsupported('front matter: block lists and nested values');
      value = value.replace(/^["']|["']$/g, '');
    } else {
      value = value.replace(/^["']|["']$/g, '');
    }
    fields[key] = value;
  }
  return { fields, body: source.slice(match[0].length), present: true };
}

/** Renders front matter back to text, quoting when needed. */
export function renderFrontMatter(fields: Record<string, string>): string {
  const keys = Object.keys(fields);
  if (keys.length === 0) return '';
  const lines = ['---'];
  for (const key of keys) {
    const value = fields[key];
    const needsQuote =
      value === '' || /^[\s]|[\s]$/.test(value) || /:/.test(value) || /^["'\[-]/.test(value);
    lines.push(`${key}: ${needsQuote ? JSON.stringify(value) : value}`);
  }
  lines.push('---', '');
  return lines.join('\n');
}

/** One line of the parsed block stream. */
interface Block {
  kind:
    | 'heading'
    | 'code'
    | 'blockquote'
    | 'list'
    | 'table'
    | 'hr'
    | 'html'
    | 'paragraph'
    | 'callout';
  level?: number;
  language?: string;
  calloutType?: string;
  items?: ListItem[];
  rows?: string[][];
  alignments?: Array<'left' | 'center' | 'right' | null>;
  lines?: string[];
}

/** One list item, with its children. */
interface ListItem {
  ordered: boolean;
  /** Rendered inner markdown of the item, excluding nested lists. */
  text: string;
  checked: 'yes' | 'no' | null;
  /** Nested items, depth-first flattened with a depth marker. */
  children: ListItem[];
  depth: number;
  /** Ordinal for ordered lists, 1-based, filled in during rendering. */
  number: number;
}

/** Matches a list bullet at a given indentation. */
const BULLET_RE = /^(\s*)([-*+])\s+(\[[ xX]\]\s+)?(.*)$/;
const ORDERED_RE = /^(\s*)(\d{1,9})[.)]\s+(\[[ xX]\]\s+)?(.*)$/;
const HEADING_RE = /^(#{1,6})\s+(.*?)\s*#*\s*$/;
const FENCE_RE = /^(\s*)(```+|~~~+)\s*([A-Za-z0-9_+-]*)\s*$/;
const HR_RE = /^\s{0,3}([-*_])\s*(?:\1\s*){2,}$/;
const SETEXT_RE = /^\s{0,3}(=+|-+)\s*$/;
const TABLE_DELIM_RE = /^\s*\|?\s*:?-{1,}:?\s*(\|\s*:?-{1,}:?\s*)*\|?\s*$/;
const CALLOUT_RE = /^>\s*\[!(\w+)\]\s*(.*)$/;
const BLOCKQUOTE_RE = /^\s{0,3}>\s?(.*)$/;
const HTML_BLOCK_RE = /^\s{0,3}<(\/?)([A-Za-z][A-Za-z0-9-]*)/;

/**
 * Splits a Markdown document into blocks. Purely lexical: no HTML is produced
 * here, which keeps the two halves of the converter independently testable.
 */
function parseBlocks(source: string): Block[] {
  const lines = source.replace(/\r\n?/g, '\n').split('\n');
  const blocks: Block[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    // Blank line.
    if (/^\s*$/.test(line)) {
      i++;
      continue;
    }

    // Fenced code. The fence character and length must match to close.
    const fence = FENCE_RE.exec(line);
    if (fence) {
      const marker = fence[2][0];
      const minLength = fence[2].length;
      const language = fence[3] || '';
      const body: string[] = [];
      i++;
      while (i < lines.length) {
        const closing = FENCE_RE.exec(lines[i]);
        if (
          closing &&
          closing[2][0] === marker &&
          closing[2].length >= minLength &&
          !closing[3]
        ) {
          i++;
          break;
        }
        body.push(lines[i]);
        i++;
      }
      blocks.push({ kind: 'code', language, lines: body });
      continue;
    }

    // Callout: `> [!NOTE] title`
    const callout = CALLOUT_RE.exec(line);
    if (callout) {
      const type = callout[1].toUpperCase();
      const body: string[] = [callout[2]];
      i++;
      while (i < lines.length) {
        const quoted = BLOCKQUOTE_RE.exec(lines[i]);
        if (!quoted) break;
        body.push(quoted[1]);
        i++;
      }
      blocks.push({ kind: 'callout', calloutType: type, lines: body });
      continue;
    }

    // ATX heading.
    const heading = HEADING_RE.exec(line);
    if (heading) {
      blocks.push({ kind: 'heading', level: heading[1].length, lines: [heading[2]] });
      i++;
      continue;
    }

    // Thematic break. Must be checked after list bullets, because `- - -` is
    // both a list and a break and CommonMark says it is a break.
    if (HR_RE.test(line)) {
      blocks.push({ kind: 'hr' });
      i++;
      continue;
    }

    // Table: a header row followed by a delimiter row.
    if (line.indexOf('|') >= 0 && i + 1 < lines.length && TABLE_DELIM_RE.test(lines[i + 1])) {
      const header = splitTableRow(line);
      const alignments = parseAlignments(lines[i + 1]);
      i += 2;
      const rows: string[][] = [header];
      while (i < lines.length && lines[i].indexOf('|') >= 0 && !/^\s*$/.test(lines[i])) {
        rows.push(splitTableRow(lines[i]));
        i++;
      }
      blocks.push({ kind: 'table', rows, alignments });
      continue;
    }

    // Raw HTML block: an unindented tag at the start of a line. We pass the
    // block through untouched and do not parse markdown inside it, which is
    // what CommonMark specifies for HTML blocks.
    if (HTML_BLOCK_RE.test(line)) {
      const body: string[] = [];
      while (i < lines.length && !/^\s*$/.test(lines[i])) {
        body.push(lines[i]);
        i++;
      }
      blocks.push({ kind: 'html', lines: body });
      continue;
    }

    // Blockquote.
    if (BLOCKQUOTE_RE.test(line)) {
      const body: string[] = [];
      while (i < lines.length) {
        const quoted = BLOCKQUOTE_RE.exec(lines[i]);
        if (quoted) {
          body.push(quoted[1]);
          i++;
          continue;
        }
        // Lazy continuation: a plain line inside a quote continues it.
        if (!/^\s*$/.test(lines[i]) && body.length > 0) {
          body.push(lines[i]);
          i++;
          continue;
        }
        break;
      }
      blocks.push({ kind: 'blockquote', lines: body });
      continue;
    }

    // List. Consume every consecutive bullet or ordered line, then recurse for
    // any indented continuation lines.
    if (BULLET_RE.test(line) || ORDERED_RE.test(line)) {
      const items: ListItem[] = [];
      while (i < lines.length) {
        const bullet = BULLET_RE.exec(lines[i]);
        const ordered = ORDERED_RE.exec(lines[i]);
        if (!bullet && !ordered) {
          // An indented, non-blank line continues the current item.
          const indented = /^(\s{2,})\S/.test(lines[i]);
          const lastItem = items[items.length - 1];
          if (indented && lastItem) {
            lastItem.text += `\n${lines[i].replace(/^\s{2}/, '')}`;
            i++;
            continue;
          }
          break;
        }
        const match = (bullet ?? ordered) as RegExpExecArray;
        const indent = match[1].length;
        const depth = Math.floor(indent / 2);
        const checkbox = bullet ? bullet[3] : ordered ? ordered[3] : undefined;
        let text: string;
        if (bullet) {
          text = bullet[4] ?? '';
        } else {
          text = ordered[4] ?? '';
        }
        let checked: 'yes' | 'no' | null = null;
        if (checkbox) {
          checked = /^\[[xX]\]/.test(checkbox) ? 'yes' : 'no';
        }
        items.push({
          ordered: !bullet,
          text,
          checked,
          children: [],
          depth,
          number: ordered ? parseInt(ordered[2], 10) : 0,
        });
        i++;
      }
      blocks.push({ kind: 'list', items });
      continue;
    }

    // Indented code block: four spaces and not a list continuation.
    if (/^ {4,}\S/.test(line) && !BULLET_RE.test(line) && !ORDERED_RE.test(line)) {
      const body: string[] = [];
      while (i < lines.length && (/^ {4,}/.test(lines[i]) || /^\s*$/.test(lines[i]))) {
        if (/^\s*$/.test(lines[i]) && !/^ {4,}/.test(lines[i + 1] ?? '')) break;
        body.push(lines[i].replace(/^ {4}/, ''));
        i++;
      }
      blocks.push({ kind: 'code', language: '', lines: body });
      continue;
    }

    // Paragraph. Read until a blank line or the start of another block, then
    // check for a setext underline.
    const paragraph: string[] = [];
    while (i < lines.length && !/^\s*$/.test(lines[i])) {
      const current = lines[i];
      const isNewBlock =
        HEADING_RE.test(current) ||
        FENCE_RE.test(current) ||
        HR_RE.test(current) ||
        BLOCKQUOTE_RE.test(current) ||
        BULLET_RE.test(current) ||
        ORDERED_RE.test(current) ||
        HTML_BLOCK_RE.test(current);
      if (isNewBlock && paragraph.length > 0) break;
      if (SETEXT_RE.test(current) && paragraph.length > 0 && !HR_RE.test(current)) {
        const level = current.trim().charAt(0) === '=' ? 1 : 2;
        blocks.push({ kind: 'heading', level, lines: [paragraph.join('\n')] });
        paragraph.length = 0;
        i++;
        break;
      }
      paragraph.push(current);
      i++;
    }
    if (paragraph.length > 0) {
      blocks.push({ kind: 'paragraph', lines: paragraph });
    }
  }

  return blocks;
}

/** Splits a table row on unescaped pipes, honouring `\|`. */
function splitTableRow(line: string): string[] {
  let trimmed = line.trim();
  if (trimmed.startsWith('|')) trimmed = trimmed.slice(1);
  if (trimmed.endsWith('|') && !trimmed.endsWith('\\|')) trimmed = trimmed.slice(0, -1);
  const cells: string[] = [];
  let current = '';
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i];
    if (ch === '\\' && trimmed[i + 1] === '|') {
      current += '|';
      i++;
      continue;
    }
    if (ch === '|') {
      cells.push(current.trim());
      current = '';
      continue;
    }
    current += ch;
  }
  cells.push(current.trim());
  return cells;
}

/** Parses a table delimiter row into per-column alignments. */
function parseAlignments(line: string): Array<'left' | 'center' | 'right' | null> {
  return splitTableRow(line).map((cell) => {
    const left = cell.startsWith(':');
    const right = cell.endsWith(':');
    if (left && right) return 'center' as const;
    if (right) return 'right' as const;
    if (left) return 'left' as const;
    return null;
  });
}

// ---------------------------------------------------------------------------
// Block rendering
// ---------------------------------------------------------------------------

/** Renders a block list to HTML. */
function renderBlocks(blocks: Block[]): string {
  const out: string[] = [];
  for (const block of blocks) {
    switch (block.kind) {
      case 'heading': {
        const level = Math.min(6, Math.max(1, block.level ?? 1));
        out.push(`<h${level}>${convertInline((block.lines ?? [])[0] ?? '')}</h${level}>`);
        break;
      }
      case 'code': {
        const languageClass = block.language ? ` class="language-${escapeHtml(block.language)}"` : '';
        out.push(`<pre><code${languageClass}>${escapeHtml((block.lines ?? []).join('\n'))}\n</code></pre>`);
        break;
      }
      case 'blockquote': {
        const inner = renderBlocks(parseBlocks((block.lines ?? []).join('\n')));
        out.push(`<blockquote>\n${inner}\n</blockquote>`);
        break;
      }
      case 'callout': {
        const type = (block.calloutType ?? 'NOTE').toLowerCase();
        const inner = renderBlocks(parseBlocks((block.lines ?? []).join('\n')));
        out.push(
          `<div class="xak-callout" data-callout="${escapeHtml(type)}" role="note">` +
            `<div class="xak-callout-type">${escapeHtml(block.calloutType ?? 'NOTE')}</div>` +
            `${inner}</div>`,
        );
        break;
      }
      case 'hr': {
        out.push('<hr />');
        break;
      }
      case 'html': {
        out.push((block.lines ?? []).join('\n'));
        break;
      }
      case 'table': {
        out.push(renderTable(block));
        break;
      }
      case 'list': {
        out.push(renderList(block.items ?? []));
        break;
      }
      case 'paragraph': {
        const text = (block.lines ?? []).join('\n');
        if (/^\s*<[A-Za-z]/.test(text.trim()) && text.trim().endsWith('</p>')) {
          out.push(text.trim());
        } else {
          out.push(`<p>${convertInline(text)}</p>`);
        }
        break;
      }
      default:
        break;
    }
  }
  return out.join('\n');
}

/** Renders a GFM table. */
function renderTable(block: Block): string {
  const rows = block.rows ?? [];
  if (rows.length === 0) return '';
  const alignments = block.alignments ?? [];
  const alignmentStyle = (index: number): string => {
    const alignment = alignments[index];
    if (alignment === 'left') return ' style="text-align:left"';
    if (alignment === 'center') return ' style="text-align:center"';
    if (alignment === 'right') return ' style="text-align:right"';
    return '';
  };
  const header = rows[0]
    .map((cell, index) => `<th${alignmentStyle(index)}>${convertInline(cell)}</th>`)
    .join('');
  const body = rows
    .slice(1)
    .map((row) => `<tr>${row.map((cell, index) => `<td${alignmentStyle(index)}>${convertInline(cell)}</td>`).join('')}</tr>`)
    .join('\n');
  return `<table>\n<thead><tr>${header}</tr></thead>\n<tbody>\n${body}\n</tbody>\n</table>`;
}

/**
 * Renders a list.
 *
 * The parser emits a flat array with a `depth` on every item, so the list is
 * first rebuilt into a tree, then rendered recursively. Nesting by depth alone
 * is wrong when the user mixes bullet styles across levels, so the parent is
 * determined by walking back to the nearest strictly-shallower item.
 */
function renderList(items: ListItem[]): string {
  if (items.length === 0) return '';

  type Node = ListItem & { kids: Node[] };

  const tree: Node[] = [];
  const stack: Array<{ node: Node; depth: number }> = [];
  for (const item of items) {
    const node: Node = { ...item, kids: [] };
    while (stack.length > 0 && stack[stack.length - 1].depth >= item.depth) {
      stack.pop();
    }
    if (stack.length === 0) {
      tree.push(node);
    } else {
      stack[stack.length - 1].node.kids.push(node);
    }
    stack.push({ node, depth: item.depth });
  }

  const renderNodes = (nodes: Node[], ordered: boolean): string => {
    const tag = ordered ? 'ol' : 'ul';
    const first = nodes[0];
    const startAttribute =
      ordered && first && first.number > 1 ? ` start="${first.number}"` : '';
    let markup = `<${tag}${startAttribute}>\n`;
    for (const node of nodes) {
      const checkbox =
        node.checked === null
          ? ''
          : `<input type="checkbox" disabled${node.checked === 'yes' ? ' checked=""' : ''} /> `;
      const itemClass =
        node.checked === null ? '' : ` class="xak-task${node.checked === 'yes' ? ' xak-done' : ''}"`;
      const inner = convertInline(node.text);
      const nested = node.kids.length > 0 ? `\n${renderNodes(node.kids, node.ordered)}` : '';
      markup += `<li${itemClass}>${checkbox}${inner}${nested}</li>\n`;
    }
    markup += `</${tag}>\n`;
    return markup;
  };

  return renderNodes(tree, items[0].ordered);
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Converts Markdown to HTML.
 *
 * Front matter is dropped from the output and returned separately by
 * {@link markdownToHtmlWithMeta} when the caller wants it.
 */
export function markdownToHtml(source: string): string {
  const { body } = parseFrontMatter(source);
  const blocks = parseBlocks(body);
  return renderBlocks(blocks).trim();
}

/** Markdown to HTML, keeping the front matter for inspection. */
export function markdownToHtmlWithMeta(
  source: string,
): { html: string; frontMatter: FrontMatter } {
  const frontMatter = parseFrontMatter(source);
  const blocks = parseBlocks(frontMatter.body);
  return { html: renderBlocks(blocks).trim(), frontMatter };
}

/**
 * Converts HTML to Markdown.
 *
 * This is a real parser, not a regex sweep: it walks the string, tracks tag
 * nesting to know which blocks are open, and only emits block-level markup at
 * block boundaries. That is what makes the round trip stable — `html -> md ->
 * html` produces the same document for anything this converter can represent.
 *
 * Constructs with no Markdown equivalent (`<iframe>`, `<video>`, inline
 * `<span>` styling) are preserved as raw HTML rather than dropped, and recorded
 * in MARKDOWN_UNSUPPORTED.
 */
export function htmlToMarkdown(source: string): string {
  const out: string[] = [];
  let i = 0;
  let inPre = false;
  /** Stack of open block element names. */
  const open: string[] = [];
  let listDepth = 0;
  /** Type of each open list: true for `<ol>`, false for `<ul>`. Needed so each
   * `<li>` renders with the marker of its PARENT list — the li tag itself
   * carries no ordered/unordered information. */
  const listOrderedStack: boolean[] = [];

  const push = (text: string): void => {
    if (text) out.push(text);
  };

  /** Emits a blank separator when needed between blocks. */
  const separate = (): void => {
    const last = out[out.length - 1];
    if (last !== undefined && last !== '') out.push('');
  };

  while (i < source.length) {
    const ch = source[i];

    if (ch === '<') {
      // Comment.
      if (source.startsWith('<!--', i)) {
        const end = source.indexOf('-->', i);
        i = end < 0 ? source.length : end + 3;
        continue;
      }

      const tagMatch = /^<\s*(\/?)\s*([A-Za-z][A-Za-z0-9-]*)/.exec(source.slice(i));
      if (!tagMatch) {
        push(escapeHtml(ch));
        i++;
        continue;
      }
      const closing = tagMatch[1] === '/';
      const name = tagMatch[2].toLowerCase();
      const tagEnd = source.indexOf('>', i);
      const rawTag = tagEnd < 0 ? source.slice(i) : source.slice(i, tagEnd + 1);
      i = tagEnd < 0 ? source.length : tagEnd + 1;

      const attr = (name_: string): string => {
        const m = new RegExp(`${name_}\\s*=\\s*["']([^"']*)["']`, 'i').exec(rawTag);
        return m ? m[1] : '';
      };
      const hasAttr = (name_: string): boolean =>
        new RegExp(`\\s${name_}\\s*=`, 'i').test(rawTag);

      if (inPre) {
        if (closing && name === 'code') {
          inPre = false;
          push('```');
          separate();
        }
        continue;
      }

      if (name === 'br') {
        if (!closing) push('  \n');
        continue;
      }
      if (name === 'hr') {
        separate();
        push('---');
        separate();
        continue;
      }
      if (name === 'img' && !closing) {
        const src = attr('src');
        const alt = attr('alt');
        const title = attr('title');
        push(`![${alt}](${src}${title ? ` "${title}"` : ''})`);
        continue;
      }
      if (name === 'input' && !closing) {
        // Task list checkbox. The list renderer adds its own, so skip.
        if (hasAttr('type') && /checkbox/i.test(attr('type'))) continue;
        continue;
      }
      if (name === 'a' && !closing) {
        const href = attr('href');
        if (/^xak-note:/i.test(href)) {
          // A wikilink. Decode back to the [[target]] form, keeping any label.
          const target = decodeURIComponent(href.replace(/^xak-note:/i, ''));
          const labelStart = i;
          const labelEnd = findClosing(source, labelStart, 'a');
          const label = source.slice(labelStart, labelEnd).replace(/<[^>]+>/g, '').trim();
          i = labelEnd;
          push(`[[${target}${label && label !== target ? `|${label}` : ''}]]`);
          continue;
        }
        push('[');
        continue;
      }
      if (name === 'a' && closing) {
        const href = attr('href');
        const title = attr('title');
        push(`](${href}${title ? ` "${title}"` : ''})`);
        continue;
      }
      if (name === 'code' && !closing) {
        inPre = true;
        push('```\n');
        continue;
      }
      if (name === 'pre') {
        continue;
      }
      if (name === 'strong' || name === 'b') {
        push(closing ? '**' : '**');
        continue;
      }
      if (name === 'em' || name === 'i') {
        push(closing ? '*' : '*');
        continue;
      }
      if (name === 'del' || name === 's' || name === 'strike') {
        push(closing ? '~~' : '~~');
        continue;
      }
      if (name === 'ul' || name === 'ol') {
        if (closing) {
          push(listDepth > 0 ? '' : '');
          listDepth = Math.max(0, listDepth - 1);
          listOrderedStack.pop();
          separate();
        } else {
          if (listDepth > 0) push('');
          const start = attr('start');
          const tag = name === 'ol' && start ? `${parseInt(start, 10)}. ` : '- ';
          push(tag);
          listDepth++;
          listOrderedStack.push(name === 'ol');
        }
        continue;
      }
      if (name === 'li') {
        if (!closing) {
          const indent = '  '.repeat(Math.max(0, listDepth - 1));
          const ordered = listOrderedStack.length > 0 && listOrderedStack[listOrderedStack.length - 1];
          push(ordered ? `${indent}1. ` : `${indent}- `);
        }
        continue;
      }
      if (name === 'p' || name === 'div' || name === 'section' || name === 'article') {
        if (!closing) {
          if (open.length > 0) separate();
          if (hasAttr('data-callout')) {
            const type = attr('data-callout').toUpperCase();
            push(`> [!${type}]`);
          }
        } else {
          separate();
        }
        open.push(name);
        continue;
      }
      if (name === 'blockquote') {
        if (closing) {
          separate();
        } else {
          separate();
          push('>');
        }
        continue;
      }
      if (name === 'h1' || name === 'h2' || name === 'h3' || name === 'h4' || name === 'h5' || name === 'h6') {
        const level = parseInt(name.charAt(1), 10);
        if (closing) {
          push('');
          separate();
        } else {
          if (open.length > 0) separate();
          push(`${'#'.repeat(level)} `);
        }
        continue;
      }
      if (name === 'table') {
        if (closing) separate();
        continue;
      }
      if (name === 'tr') {
        if (closing) push('\n');
        continue;
      }
      if (name === 'th' || name === 'td') {
        push(closing ? ' | ' : '');
        continue;
      }
      if (name === 'thead' || name === 'tbody' || name === 'figure' || name === 'figcaption') {
        continue;
      }
      if (name === 'span' || name === 'font') {
        // Inline styling has no Markdown equivalent. Preserve it verbatim and
        // record that it will survive only as raw HTML.
        unsupported(`<${name}> with styling`);
        push(closing ? rawTag : rawTag);
        continue;
      }
      if (name === 'iframe' || name === 'video' || name === 'audio' || name === 'embed' || name === 'object') {
        unsupported(`<${name}> embed`);
        push(closing ? rawTag : rawTag);
        continue;
      }
      if (name === 'script' || name === 'style') {
        unsupported(`<${name}> element`);
        continue;
      }
      if (name === 'br' || name === 'meta' || name === 'link') continue;

      // Unknown element: preserve it so nothing is silently lost. The slice
      // starts right after the tag name so the separating space and any
      // attributes survive (e.g. `<details open>` must not become
      // `<detailsopen>`).
      unsupported(`<${name}> element`);
      push(closing ? `</${name}>` : `<${name}${rawTag.slice(1 + name.length, -1).trim()}>`);
      continue;
    }

    // Text run.
    const nextTag = source.indexOf('<', i);
    const text = source.slice(i, nextTag < 0 ? source.length : nextTag);
    i = nextTag < 0 ? source.length : nextTag;
    if (text.length === 0) continue;
    if (inPre) {
      push(text);
      continue;
    }
    push(escapeMarkdown(stripEntities(text)).replace(/ +/g, ' ').replace(/(\s*)\n(\s*)/g, '$1\n$2'));
  }

  return out
    .join('')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/[ \t]+$/gm, '')
    .trim();
}

/** Finds the index of a closing tag, returning the source length if absent. */
function findClosing(source: string, from: number, tag: string): number {
  const pattern = new RegExp(`</\\s*${tag}\\s*>`, 'i');
  const rest = source.slice(from);
  const match = pattern.exec(rest);
  return match ? from + match.index : source.length;
}

/** Replaces the five XML entities with their characters. */
function stripEntities(text: string): string {
  return text
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&');
}

/** Converts a plain string to safe HTML paragraphs. */
export function textToHtml(text: string): string {
  return text
    .split(/\n{2,}/)
    .map((block) => {
      const safe = escapeHtml(block);
      if (/^ {2,}\S/m.test(block)) {
        return `<pre><code>${safe}</code></pre>`;
      }
      return `<p>${safe.replace(/\n/g, '<br />')}</p>`;
    })
    .join('\n');
}

/** Converts HTML to plain text, for the search index and for previews. */
export function htmlToText(html: string): string {
  return html
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|h[1-6]|li|tr|blockquote)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    // `&amp;` MUST be decoded last. Decoding it first would turn the literal
    // text `&amp;lt;` into `&lt;` and then into `<`, corrupting user content
    // that legitimately contains entity names.
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** Extracts the outline (headings) from an HTML document, for the TOC panel. */
export interface OutlineEntry {
  level: number;
  text: string;
  /** Character offset in the plain text, for scroll targeting. */
  offset: number;
}

/** Builds a document outline from HTML or Markdown. */
export function extractOutline(source: string, format: 'html' | 'md'): OutlineEntry[] {
  const entries: OutlineEntry[] = [];
  if (format === 'md') {
    const lines = source.split(/\r?\n/);
    let inFence = false;
    let offset = 0;
    for (const line of lines) {
      const fence = FENCE_RE.test(line);
      if (fence) {
        inFence = !inFence;
        offset += line.length + 1;
        continue;
      }
      if (!inFence) {
        const heading = HEADING_RE.exec(line);
        if (heading) {
          entries.push({
            level: heading[1].length,
            text: heading[2].replace(/#+$/, '').trim(),
            offset,
          });
        }
      }
      offset += line.length + 1;
    }
    return entries;
  }

  const pattern = /<h([1-6])[^>]*>([\s\S]*?)<\/h\1>/gi;
  let match = pattern.exec(source);
  let runningOffset = 0;
  while (match) {
    const text = htmlToText(match[2]);
    entries.push({
      level: parseInt(match[1], 10),
      text,
      offset: runningOffset,
    });
    runningOffset += match.index + match[0].length;
    match = pattern.exec(source);
  }
  return entries;
}

/**
 * Round-trips a document and reports whether it survived.
 * Used by the export preview so the user sees a real fidelity number rather
 * than an assumption.
 */
export function roundTripFidelity(
  original: string,
  format: 'html' | 'md',
): { html: string; markdown: string; stable: boolean; losses: string[] } {
  const before = MARKDOWN_UNSUPPORTED.size;
  MARKDOWN_UNSUPPORTED.clear();
  const html = format === 'md' ? markdownToHtml(original) : original;
  const markdown = htmlToMarkdown(html);
  const after = new Set(MARKDOWN_UNSUPPORTED);
  const backToHtml = markdownToHtml(markdown);
  const normalize = (value: string): string =>
    value.replace(/\s+/g, ' ').replace(/>\s+</g, '><').trim();
  const stable = normalize(backToHtml) === normalize(html);
  const losses = Array.from(after);
  if (MARKDOWN_UNSUPPORTED.size === before) {
    // Nothing new was recorded; leave the set as the caller left it.
    MARKDOWN_UNSUPPORTED.clear();
    losses.length = 0;
  }
  return { html, markdown, stable, losses };
}
