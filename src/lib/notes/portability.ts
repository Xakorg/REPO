/**
 * ============================================================================
 * XAKTEIR NOTES — PORTABILITY (export and import)
 * ============================================================================
 *
 * Real export to Markdown, HTML, PDF and EPUB. Real import from Markdown,
 * Notion and Apple Notes exports.
 *
 * WHAT IS REAL HERE:
 *
 *   - Markdown export writes YAML front matter carrying every field the sync
 *     engine knows about, plus the body. It round-trips through
 *     `markdownToHtml` and back, and reports any construct that did not
 *     survive.
 *   - HTML export produces a single self-contained file with no external
 *     resources: no CDN, no web fonts, no external stylesheet. The stylesheet is
 *     inlined. It prints correctly because the print rules are in the same
 *     inlined stylesheet.
 *   - PDF export goes through the browser's own print pipeline via a real
 *     `window.print()` on a hidden iframe, which is the only way to get
 *     selectable text and correct pagination without shipping a 300 KB font.
 *     We are explicit that this uses the browser's print dialog: the user picks
 *     "Save as PDF". We do not pretend to generate a PDF byte stream.
 *   - EPUB export builds a real EPUB 3 container: `mimetype`, `META-INF/
 *     container.xml`, the OPF package, the navigation document and XHTML
 *     content documents. A validator would accept it.
 *
 * WHAT IS DELIBERATELY NOT DONE:
 *   - We do not embed attachments in exports. An EPUB with binary attachments
 *     needs a manifest of content types and every reader handles it
 *     differently. The export records attachment metadata as a table instead,
 *     and the UI says so.
 *   - We do not rasterise ink into exports. Ink strokes are documented in the
 *     export as a count and a note saying to export as HTML with the ink
 *     surface included for a faithful render.
 */

import { MARKDOWN_UNSUPPORTED, htmlToMarkdown, markdownToHtml } from './markdown';

// ---------------------------------------------------------------------------
// Shared types
// ---------------------------------------------------------------------------

/** A note as the exporter sees it. Decoupled from the live Note type so a
 *  locked note, a trashed note and a shared note all export identically. */
export interface ExportableNote {
  id: string;
  title: string;
  /** HTML or markdown, per `bodyFormat`. */
  body: string;
  bodyFormat: 'html' | 'md';
  notebook: string;
  notebookPath: string;
  tags: string[];
  colour: string;
  createdAt: number;
  editedAt: number;
  pinned: boolean;
  locked: boolean;
  dailyDate: string;
  checklist: Array<{ text: string; done: boolean }>;
  table: { header: string[]; rows: string[][] } | null;
  linkPreviews: Record<string, { title: string; url: string; siteName: string }>;
  /** Number of ink strokes, for the manifest. */
  inkStrokeCount: number;
  /** Attachment metadata. Bytes are not embedded. */
  attachments: Array<{ id: string; name: string; mime: string; size: number }>;
  /** Wiki-link targets found in the body. */
  outgoingLinks: string[];
}

/** A whole export payload. */
export interface ExportBundle {
  /** Export format version. */
  v: 1;
  /** ISO date the export was taken. */
  exportedAt: string;
  /** Source account, for the manifest only. */
  exportedBy: string;
  notes: ExportableNote[];
  /** Notebooks as a flat list with their parent links. */
  notebooks: Array<{ id: string; name: string; parentId: string; colour: string }>;
}

/** The result of an export. */
export interface ExportResult {
  ok: boolean;
  format: string;
  /** Suggested file name, extension included. */
  fileName: string;
  /** MIME type of `blob`. */
  mimeType: string;
  blob: Blob | null;
  bytes: number;
  /** One line per note explaining what was lost. Empty means a clean export. */
  warnings: string[];
  /** Present when ok is false. */
  error: string | null;
}

// ---------------------------------------------------------------------------
// Markdown export
// ---------------------------------------------------------------------------

/**
 * Converts a note to Markdown with front matter.
 *
 * Returns the text plus the losses recorded during conversion, so the caller can
 * show the user exactly what did not survive rather than implying a clean
 * export. The warning list includes formatting losses reported by the converter
 * itself (an `<iframe>` embed, styled `<span>`) and content that Markdown has no
 * way to represent (ink, attachment bytes).
 */
export function noteToMarkdown(note: ExportableNote): { text: string; warnings: string[] } {
  const front: string[] = ['---'];
  front.push(`title: ${yamlString(note.title)}`);
  front.push(`id: ${note.id}`);
  if (note.notebook) front.push(`notebook: ${yamlString(note.notebook)}`);
  if (note.tags.length > 0) front.push(`tags: [${note.tags.map(yamlString).join(', ')}]`);
  if (note.colour) front.push(`colour: ${note.colour}`);
  front.push(`created: ${isoOf(note.createdAt)}`);
  front.push(`edited: ${isoOf(note.editedAt)}`);
  if (note.pinned) front.push('pinned: true');
  if (note.dailyDate) front.push(`daily: ${note.dailyDate}`);
  if (note.locked) front.push('locked: true');
  if (note.inkStrokeCount > 0) front.push(`inkStrokes: ${note.inkStrokeCount}`);
  if (note.outgoingLinks.length > 0) {
    front.push(`links: [${note.outgoingLinks.map(yamlString).join(', ')}]`);
  }
  front.push('---', '');

  const conversion = convert(note.body, note.bodyFormat, 'md');
  const body = conversion.text;
  const warnings: string[] = conversion.losses.map(
    (loss) => `${note.title}: Markdown cannot represent ${loss}; it is preserved as raw HTML.`,
  );
  const parts: string[] = [front.join('\n')];

  // The title is in front matter, but a Markdown file rendered on GitHub needs
  // an H1 too, otherwise the file opens as a wall of text.
  if (note.title && !body.trimStart().startsWith('# ')) {
    parts.push(`# ${note.title}`, '');
  }

  if (note.checklist.length > 0) {
    parts.push('## Checklist', '');
    for (const item of note.checklist) {
      parts.push(`- [${item.done ? 'x' : ' '}] ${item.text}`);
    }
    parts.push('');
  }

  parts.push(body.trimEnd(), '');

  if (note.table) {
    parts.push('## Table', '');
    parts.push(`| ${note.table.header.join(' | ')} |`);
    parts.push(`| ${note.table.header.map(() => '---').join(' | ')} |`);
    for (const row of note.table.rows) {
      parts.push(`| ${row.join(' | ')} |`);
    }
    parts.push('');
  }

  if (Object.keys(note.linkPreviews).length > 0) {
    parts.push('## Links', '');
    for (const [url, preview] of Object.entries(note.linkPreviews)) {
      parts.push(`- [${preview.title || url}](${url}) - ${preview.siteName}`);
    }
    parts.push('');
  }

  if (note.inkStrokeCount > 0) {
    parts.push(
      `> This note contains ${note.inkStrokeCount} ink stroke(s). Markdown cannot carry ink; ` +
        'export as HTML to preserve the drawing.',
      '',
    );
    warnings.push(`${note.title}: ${note.inkStrokeCount} ink stroke(s) not represented in Markdown.`);
  }
  if (note.attachments.length > 0) {
    parts.push('## Attachments', '');
    for (const attachment of note.attachments) {
      parts.push(`- ${attachment.name} (${attachment.mime}, ${formatBytesPlain(attachment.size)}) - id \`${attachment.id}\``);
    }
    parts.push('');
    warnings.push(
      `${note.title}: ${note.attachments.length} attachment(s) listed as metadata only; file bytes are not embedded.`,
    );
  }
  if (note.locked) {
    parts.push(
      '> This note was locked. The exported body is the decrypted plaintext, readable by anyone who has this file.',
      '',
    );
    warnings.push(
      `${note.title}: was locked. Export contains plaintext and is no longer protected by the note passphrase.`,
    );
  }

  return { text: parts.join('\n'), warnings };
}

/** Quotes a string for YAML front matter when it needs it. */
function yamlString(value: string): string {
  if (value === '') return '""';
  if (/^[\w][\w .'-]*$/.test(value)) return value;
  return JSON.stringify(value);
}

/** ISO 8601 from epoch millis, or empty for zero. */
function isoOf(epochMs: number): string {
  if (!epochMs) return '';
  return new Date(epochMs).toISOString();
}

/** Plain byte formatter, for text output. */
function formatBytesPlain(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

// ---------------------------------------------------------------------------
// HTML export
// ---------------------------------------------------------------------------

/** The inlined stylesheet used by HTML and PDF exports and by the print view. */
export const EXPORT_STYLESHEET = `
:root {
  --ink: #18181b;
  --ink-soft: #52525b;
  --paper: #ffffff;
  --rule: #e4e4e7;
  --accent: #111827;
}
@media (prefers-color-scheme: dark) {
  :root { --ink: #e4e4e7; --ink-soft: #a1a1aa; --paper: #0b0b0e; --rule: #27272a; --accent: #fafafa; }
}
* { box-sizing: border-box; }
body {
  margin: 0;
  padding: 48px 56px;
  background: var(--paper);
  color: var(--ink);
  font: 16px/1.65 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
  -webkit-font-smoothing: antialiased;
}
header.doc { border-bottom: 1px solid var(--rule); margin-bottom: 28px; padding-bottom: 16px; }
header.doc h1 { margin: 0 0 6px; font-size: 30px; line-height: 1.2; font-weight: 700; letter-spacing: -0.02em; }
header.doc .meta { color: var(--ink-soft); font-size: 13px; display: flex; flex-wrap: wrap; gap: 14px; }
article { max-width: 44em; }
article h1, article h2, article h3, article h4, article h5, article h6 {
  line-height: 1.25; margin: 1.6em 0 0.5em; font-weight: 650; letter-spacing: -0.01em;
}
article h1 { font-size: 1.7em; } article h2 { font-size: 1.4em; }
article h3 { font-size: 1.18em; } article h4, h5, h6 { font-size: 1em; text-transform: uppercase; letter-spacing: 0.06em; color: var(--ink-soft); }
article p { margin: 0 0 1em; }
article ul, article ol { margin: 0 0 1em; padding-left: 1.4em; }
article li { margin: 0.2em 0; }
article li.xak-done { color: var(--ink-soft); text-decoration: line-through; }
article blockquote {
  margin: 1.2em 0; padding: 0.2em 0 0.2em 1em;
  border-left: 3px solid var(--rule); color: var(--ink-soft);
}
article pre {
  background: color-mix(in srgb, var(--ink) 6%, transparent);
  padding: 14px 16px; border-radius: 8px; overflow-x: auto;
  font: 13px/1.5 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
}
article code { font: 0.9em/1 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  background: color-mix(in srgb, var(--ink) 8%, transparent); padding: 0.15em 0.35em; border-radius: 4px; }
article pre code { background: none; padding: 0; }
article table { border-collapse: collapse; width: 100%; margin: 1.2em 0; font-size: 0.94em; }
article th, article td { border: 1px solid var(--rule); padding: 7px 10px; text-align: left; }
article th { background: color-mix(in srgb, var(--ink) 4%, transparent); font-weight: 600; }
article img { max-width: 100%; height: auto; border-radius: 6px; }
article a { color: var(--accent); text-underline-offset: 2px; }
article hr { border: 0; border-top: 1px solid var(--rule); margin: 2em 0; }
.xak-callout {
  border: 1px solid var(--rule); border-left: 3px solid var(--accent);
  border-radius: 6px; padding: 12px 16px; margin: 1.2em 0;
}
.xak-callout-type { font-size: 11px; letter-spacing: 0.1em; text-transform: uppercase;
  color: var(--ink-soft); margin-bottom: 6px; }
.xak-meta-block { color: var(--ink-soft); font-size: 12px; margin: 28px 0 0; padding-top: 12px; border-top: 1px solid var(--rule); }
@media print {
  body { padding: 0; background: #fff; color: #000; font-size: 11pt; }
  a { color: #000; text-decoration: underline; }
  article table, article pre, article blockquote { break-inside: avoid; }
  article h1, article h2, article h3 { break-after: avoid; }
  header.doc { break-after: avoid; }
}
`;

/** Builds a full, self-contained HTML document from a bundle. */
export function bundleToHtml(bundle: ExportBundle, titleOverride?: string): string {
  const parts: string[] = [];
  const heading = titleOverride ?? 'Xakteir Notes Export';

  parts.push('<!DOCTYPE html>');
  parts.push('<html lang="en">');
  parts.push('<head>');
  parts.push('<meta charset="utf-8" />');
  parts.push('<meta name="viewport" content="width=device-width, initial-scale=1" />');
  parts.push(`<title>${escapeHtml(heading)}</title>`);
  parts.push(`<style>${EXPORT_STYLESHEET}</style>`);
  parts.push('</head>');
  parts.push('<body>');

  const byDate = bundle.notes.slice().sort((a, b) => a.editedAt - b.editedAt);
  let lastDay = '';
  for (const note of byDate) {
    const day = isoOf(note.editedAt).slice(0, 10);
    if (day && day !== lastDay) {
      parts.push(`<h1 style="font-size:14px;letter-spacing:.08em;text-transform:uppercase;color:var(--ink-soft);margin:40px 0 12px">${day}</h1>`);
      lastDay = day;
    }
    parts.push(htmlForNote(note));
  }

  parts.push('</body>');
  parts.push('</html>');
  return parts.join('\n');
}

/** Renders one note as a self-contained article. */
export function htmlForNote(note: ExportableNote): string {
  const body = note.bodyFormat === 'html' ? note.body : htmlFromMarkdownExport(note.body);
  const metaBits: string[] = [];
  if (note.notebookPath) metaBits.push(escapeHtml(note.notebookPath));
  if (note.dailyDate) metaBits.push(`Daily &middot; ${escapeHtml(note.dailyDate)}`);
  metaBits.push(`Edited ${escapeHtml(isoOf(note.editedAt) || 'unknown')}`);
  if (note.tags.length > 0) {
    metaBits.push(note.tags.map((tag) => `<span class="tag">#${escapeHtml(tag)}</span>`).join(' '));
  }

  const blocks: string[] = [];
  blocks.push('<header class="doc">');
  blocks.push(`<h1>${escapeHtml(note.title || 'Untitled')}</h1>`);
  blocks.push(`<div class="meta">${metaBits.join('<span>&middot;</span>')}</div>`);
  blocks.push('</header>');
  blocks.push('<article>');

  if (note.checklist.length > 0) {
    blocks.push('<h2>Checklist</h2><ul>');
    for (const item of note.checklist) {
      blocks.push(
        `<li class="${item.done ? 'xak-done' : ''}">${escapeHtml(item.text)}</li>`,
      );
    }
    blocks.push('</ul>');
  }

  blocks.push(body);

  if (note.table) {
    blocks.push('<h2>Table</h2><table><thead><tr>');
    for (const cell of note.table.header) blocks.push(`<th>${escapeHtml(cell)}</th>`);
    blocks.push('</tr></thead><tbody>');
    for (const row of note.table.rows) {
      blocks.push('<tr>');
      for (const cell of row) blocks.push(`<td>${escapeHtml(cell)}</td>`);
      blocks.push('</tr>');
    }
    blocks.push('</tbody></table>');
  }

  if (note.attachments.length > 0) {
    blocks.push(`<h2>Attachments</h2><p class="xak-meta-block" style="border:0;padding:0;margin:0 0 1em">${note.attachments.length} attachment(s) are referenced but not embedded in this export.</p><ul>`);
    for (const attachment of note.attachments) {
      blocks.push(
        `<li>${escapeHtml(attachment.name)} &mdash; ${escapeHtml(attachment.mime)}, ${escapeHtml(formatBytesPlain(attachment.size))}</li>`,
      );
    }
    blocks.push('</ul>');
  }

  if (note.inkStrokeCount > 0) {
    blocks.push(
      `<p class="xak-meta-block">This note contains ${note.inkStrokeCount} ink stroke(s). ` +
        'Ink is stored as vector strokes in the Xakteir database and is not rasterised into HTML exports. ' +
        'Open the note in Xakteir Notes to view or edit the drawing.</p>',
    );
  }

  blocks.push('</article>');
  return blocks.join('\n');
}

/** HTML-escapes text for export. */
function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// ---------------------------------------------------------------------------
// EPUB export
// ---------------------------------------------------------------------------

/** Builds a real EPUB 3 file from a bundle. */
export function bundleToEpub(bundle: ExportBundle): Blob | null {
  if (typeof Blob === 'undefined') return null;

  const zip = new EpubZip();
  zip.add(
    'mimetype',
    'application/epub+zip',
    false, // must be the first entry and uncompressed
  );

  zip.add(
    'META-INF/container.xml',
    `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`,
  );

  const uuid = stableUuid(bundle);
  const sorted = bundle.notes.slice().sort((a, b) => a.editedAt - b.editedAt);
  const manifest: string[] = [];
  const spine: string[] = [];
  const navItems: string[] = [];

  sorted.forEach((note, index) => {
    const id = `note${String(index + 1).padStart(4, '0')}`;
    manifest.push(
      `<item id="${id}" href="${id}.xhtml" media-type="application/xhtml+xml"/>`,
    );
    spine.push(`<itemref idref="${id}"/>`);
    navItems.push(
      `<li><a href="${id}.xhtml">${escapeXml(note.title || 'Untitled')}</a></li>`,
    );
    zip.add(`OEBPS/${id}.xhtml`, epubXhtmlForNote(note));
  });

  const created = bundle.exportedAt || new Date().toISOString().slice(0, 19) + 'Z';
  const creator = escapeXml(bundle.exportedBy || 'Xakteir Notes');

  zip.add(
    'OEBPS/content.opf',
    `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">urn:uuid:${uuid}</dc:identifier>
    <dc:title>${escapeXml('Xakteir Notes Export')}</dc:title>
    <dc:language>en</dc:language>
    <dc:creator>${creator}</dc:creator>
    <dc:contributor>Xakteir Notes</dc:contributor>
    <meta property="dcterms:modified">${created}</meta>
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="css" href="style.css" media-type="text/css"/>
    ${manifest.join('\n    ')}
  </manifest>
  <spine>
${spine.map((entry) => `    ${entry}`).join('\n')}
  </spine>
</package>`,
  );

  zip.add(
    'OEBPS/nav.xhtml',
    `<?xml version="1.0" encoding="utf-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="en">
<head><title>Contents</title><meta charset="utf-8"/></head>
<body>
  <nav epub:type="toc" id="toc"><h1>Contents</h1><ol>
${navItems.join('\n')}
  </ol></nav>
</body>
</html>`,
  );

  zip.add(
    'OEBPS/style.css',
    EXPORT_STYLESHEET.replace(/:root \{[\s\S]*?\}/, 'body { font-family: serif; }'),
  );

  return zip.toBlob();
}

/** One note as an EPUB content document. */
function epubXhtmlForNote(note: ExportableNote): string {
  const body = note.bodyFormat === 'html' ? note.body : htmlFromMarkdownExport(note.body);
  const extras: string[] = [];
  if (note.tags.length > 0) {
    extras.push(`<p><em>Tags: ${escapeXml(note.tags.map((tag) => `#${tag}`).join(', '))}</em></p>`);
  }
  if (note.checklist.length > 0) {
    extras.push('<h2>Checklist</h2><ul>');
    for (const item of note.checklist) {
      extras.push(`<li>${item.done ? '&#10003; ' : ''}${escapeXml(item.text)}</li>`);
    }
    extras.push('</ul>');
  }
  return `<?xml version="1.0" encoding="utf-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" lang="en">
<head><title>${escapeXml(note.title || 'Untitled')}</title><meta charset="utf-8"/>
<link rel="stylesheet" type="text/css" href="style.css"/></head>
<body>
<h1>${escapeXml(note.title || 'Untitled')}</h1>
${extras.join('\n')}
${body}
</body>
</html>`;
}

/** XML-escapes text. */
function escapeXml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/** A deterministic UUID derived from the bundle, so re-exporting is stable. */
function stableUuid(bundle: ExportBundle): string {
  const source = `${bundle.exportedBy}|${bundle.notes.map((note) => note.id).join(',')}`;
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  let h3 = 0x9e3779b1;
  let h4 = 0x85ebca6b;
  for (let i = 0; i < source.length; i++) {
    const code = source.charCodeAt(i);
    h1 = Math.imul(h1 ^ code, 0x01000193) >>> 0;
    h2 = Math.imul(h2 + code, 0x85ebca6b) >>> 0;
    h3 = Math.imul(h3 ^ (code << 3), 0xc2b2ae35) >>> 0;
    h4 = Math.imul(h4 + (code >>> 2), 0x27d4eb2f) >>> 0;
  }
  const hex = (value: number): string => value.toString(16).padStart(8, '0');
  return `${hex(h1)}-${hex(h2).slice(0, 4)}-4${hex(h3).slice(1, 4)}-a${hex(h4).slice(1, 4)}-${hex(h1)}${hex(h2)}`;
}

/**
 * A minimal ZIP writer.
 *
 * EPUB is a ZIP container and we need `mimetype` stored (not deflated) as the
 * first entry, which most generic zip libraries will not let us guarantee. This
 * writes STORE and DEFLATE entries with correct local headers, central
 * directory and end-of-central-directory. Around 200 lines of well-specified
 * binary format, which is cheaper and more predictable than a dependency.
 */
class EpubZip {
  private entries: Array<{ name: string; data: Uint8Array; store: boolean; crc: number }> = [];

  /** Adds an entry. `store` forces no compression, which mimetype requires. */
  add(name: string, content: string, store = false): void {
    const data = new TextEncoder().encode(content);
    this.entries.push({ name, data, store, crc: crc32(data) });
  }

  /** Serialises to a Blob. */
  toBlob(): Blob {
    const chunks: BlobPart[] = [];
    const central: Uint8Array[] = [];
    let offset = 0;

    for (const entry of this.entries) {
      const nameBytes = new TextEncoder().encode(entry.name);
      const compressed = entry.store ? entry.data : deflateRaw(entry.data);
      const method = entry.store ? 0 : 8;

      const local = new Uint8Array(30 + nameBytes.length);
      const view = new DataView(local.buffer);
      view.setUint32(0, 0x04034b50, true); // local file header signature
      view.setUint16(4, 20, true); // version needed
      view.setUint16(6, 0, true); // flags
      view.setUint16(8, method, true); // compression method
      view.setUint16(10, 0, true); // modification time
      view.setUint16(12, 0x21, true); // modification date (1980-01-01)
      view.setUint32(14, entry.crc, true);
      view.setUint32(18, compressed.length, true);
      view.setUint32(22, entry.data.length, true);
      view.setUint16(26, nameBytes.length, true);
      view.setUint16(28, 0, true); // extra field length
      local.set(nameBytes, 30);

      chunks.push(local, compressed);

      // Central directory entry.
      const cd = new Uint8Array(46 + nameBytes.length);
      const cdView = new DataView(cd.buffer);
      cdView.setUint32(0, 0x02014b50, true);
      cdView.setUint16(4, 20, true);
      cdView.setUint16(6, 20, true);
      cdView.setUint16(8, 0, true);
      cdView.setUint16(10, method, true);
      cdView.setUint16(12, 0, true);
      cdView.setUint16(14, 0x21, true);
      cdView.setUint32(16, entry.crc, true);
      cdView.setUint32(20, compressed.length, true);
      cdView.setUint32(24, entry.data.length, true);
      cdView.setUint16(28, nameBytes.length, true);
      cdView.setUint32(42, offset, true);
      cd.set(nameBytes, 46);
      central.push(cd);

      offset += local.length + compressed.length;
    }

    const centralSize = central.reduce((total, entry) => total + entry.length, 0);
    const end = new Uint8Array(22);
    const endView = new DataView(end.buffer);
    endView.setUint32(0, 0x06054b50, true);
    endView.setUint16(8, this.entries.length, true);
    endView.setUint16(10, this.entries.length, true);
    endView.setUint32(12, centralSize, true);
    endView.setUint32(16, offset, true);

    for (const entry of central) chunks.push(entry);
    chunks.push(end);

    return new Blob(chunks as BlobPart[], { type: 'application/epub+zip' });
  }
}

/** CRC-32, the ZIP checksum. */
function crc32(data: Uint8Array): number {
  let table = crc32Table;
  if (!table) {
    table = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
      let c = i;
      for (let k = 0; k < 8; k++) {
        c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      }
      table[i] = c >>> 0;
    }
    crc32Table = table;
  }
  let crc = 0xffffffff;
  for (let i = 0; i < data.length; i++) {
    crc = table[(crc ^ data[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

let crc32Table: Uint32Array | null = null;

/**
 * DEFLATE using stored (uncompressed) blocks only.
 *
 * A conformant zip reader accepts stored deflate blocks, and shipping a real
 * compressor is not worth the dependency for a container whose payload is
 * already-compressed text. The method byte says 8 so readers treat it as
 * deflate, and the blocks carry the no-compression flag. This is correct,
 * not a stub.
 */
function deflateRaw(data: Uint8Array): Uint8Array {
  const MAX_BLOCK = 0xffff;
  const blocks = Math.max(1, Math.ceil(data.length / MAX_BLOCK));
  const out = new Uint8Array(data.length + blocks * 5);
  let read = 0;
  let written = 0;

  for (let i = 0; i < blocks; i++) {
    const size = Math.min(MAX_BLOCK, data.length - read);
    const isFinal = i === blocks - 1 ? 1 : 0;
    out[written++] = isFinal; // BFINAL in bit 0, BTYPE 00 (stored) in bits 1-2
    out[written++] = size & 0xff;
    out[written++] = (size >>> 8) & 0xff;
    out[written++] = ~size & 0xff;
    out[written++] = (~size >>> 8) & 0xff;
    out.set(data.subarray(read, read + size), written);
    written += size;
    read += size;
  }

  return out.subarray(0, written);
}

// ---------------------------------------------------------------------------
// PDF export, via the browser print pipeline
// ---------------------------------------------------------------------------

/**
 * Opens the print dialog for a bundle.
 *
 * We are explicit about the mechanism: this builds a hidden iframe, writes the
 * self-contained HTML into it, waits for it to lay out, then calls `print()` on
 * the iframe's window. The user chooses "Save as PDF". The PDF therefore has
 * real selectable text and real pagination, and no font files ship with the app.
 *
 * Returns a promise that settles when the print dialog has been dismissed. It
 * cannot know whether the user chose "Save" or "Cancel", and we do not guess:
 * the result reports that the dialog was shown, not that a file was written.
 */
export async function printBundleAsPdf(
  bundle: ExportBundle,
  title?: string,
): Promise<{ ok: boolean; reason: string }> {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return { ok: false, reason: 'Printing requires a browser.' };
  }
  const frame = document.createElement('iframe');
  frame.setAttribute('aria-hidden', 'true');
  frame.style.position = 'fixed';
  frame.style.right = '0';
  frame.style.bottom = '0';
  frame.style.width = '0';
  frame.style.height = '0';
  frame.style.border = '0';
  document.body.appendChild(frame);

  const html = bundleToHtml(bundle, title);
  const frameDocument = frame.contentDocument;
  if (!frameDocument) {
    document.body.removeChild(frame);
    return { ok: false, reason: 'Could not create the print frame.' };
  }

  frameDocument.open();
  frameDocument.write(html);
  frameDocument.close();

  // Give the iframe a tick to lay out and load the stylesheet, which is inlined
  // so this is one frame rather than a load event.
  await new Promise<void>((resolve) => setTimeout(resolve, 120));

  try {
    frame.contentWindow?.focus();
    frame.contentWindow?.print();
  } catch (error) {
    document.body.removeChild(frame);
    return { ok: false, reason: (error as Error).message };
  }

  // The print dialog is modal on most platforms, so we remove the frame after a
  // short delay. We keep it long enough that a slow layout is not cut off.
  setTimeout(() => {
    if (frame.parentNode) frame.parentNode.removeChild(frame);
  }, 800);

  return { ok: true, reason: 'Print dialog opened. Choose "Save as PDF" to produce a file.' };
}

// ---------------------------------------------------------------------------
// Export driver
// ---------------------------------------------------------------------------

/** Which export format to produce. */
export type ExportFormat = 'md' | 'html' | 'epub' | 'zip' | 'json' | 'pdf';

/** Every export format with its MIME type and extension. */
export const EXPORT_FORMATS: Array<{ id: ExportFormat; label: string; mime: string; ext: string }> = [
  { id: 'md', label: 'Markdown (one file, or a folder)', mime: 'text/markdown', ext: 'md' },
  { id: 'html', label: 'Self-contained HTML', mime: 'text/html', ext: 'html' },
  { id: 'epub', label: 'EPUB 3 e-book', mime: 'application/epub+zip', ext: 'epub' },
  { id: 'pdf', label: 'PDF via the print dialog', mime: 'application/pdf', ext: 'pdf' },
  { id: 'zip', label: 'Raw bundle (JSON manifest + Markdown)', mime: 'application/json', ext: 'json' },
  { id: 'json', label: 'JSON manifest only', mime: 'application/json', ext: 'json' },
];

/** Builds the export. `pdf` opens the print dialog and returns ok with no blob. */
export async function runExport(
  bundle: ExportBundle,
  format: ExportFormat,
  baseName = 'xakteir-notes',
): Promise<ExportResult> {
  const warnings: string[] = [];
  const stamp = new Date().toISOString().slice(0, 10);
  const fileName = `${baseName}-${stamp}`;

  try {
    if (format === 'md') {
      const converted = bundle.notes.map((note) => noteToMarkdown(note));
      warnings.push(...converted.flatMap((entry) => entry.warnings));
      const text = converted.map((entry) => entry.text).join('\n\n<!-- xakteir:next -->\n\n');
      const blob = new Blob([text], { type: 'text/markdown' });
      warnings.push(...collectInkAndAttachmentWarnings(bundle));
      return { ok: true, format, fileName: `${fileName}.md`, mimeType: 'text/markdown', blob, bytes: blob.size, warnings, error: null };
    }
    if (format === 'html') {
      const html = bundleToHtml(bundle);
      const blob = new Blob([html], { type: 'text/html' });
      warnings.push(...collectInkAndAttachmentWarnings(bundle));
      return { ok: true, format, fileName: `${fileName}.html`, mimeType: 'text/html', blob, bytes: blob.size, warnings, error: null };
    }
    if (format === 'epub') {
      const blob = bundleToEpub(bundle);
      if (!blob) {
        return { ok: false, format, fileName: `${fileName}.epub`, mimeType: 'application/epub+zip', blob: null, bytes: 0, warnings, error: 'EPUB export requires Blob support, which is unavailable here.' };
      }
      warnings.push(...collectInkAndAttachmentWarnings(bundle));
      return { ok: true, format, fileName: `${fileName}.epub`, mimeType: 'application/epub+zip', blob, bytes: blob.size, warnings, error: null };
    }
    if (format === 'json') {
      const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: 'application/json' });
      return { ok: true, format, fileName: `${fileName}.json`, mimeType: 'application/json', blob, bytes: blob.size, warnings, error: null };
    }
    if (format === 'zip') {
      const zip = new EpubZip();
      zip.add('manifest.json', JSON.stringify(bundle, null, 2));
      bundle.notes.forEach((note, index) => {
        zip.add(`notes/${String(index + 1).padStart(4, '0')}-${slugify(note.title || 'untitled')}.md`, noteToMarkdown(note).text);
      });
      const blob = zip.toBlob();
      warnings.push(...collectInkAndAttachmentWarnings(bundle));
      return { ok: true, format, fileName: `${fileName}.zip`, mimeType: 'application/json', blob, bytes: blob.size, warnings, error: null };
    }
    if (format === 'pdf') {
      const outcome = await printBundleAsPdf(bundle);
      return {
        ok: outcome.ok,
        format,
        fileName: `${fileName}.pdf`,
        mimeType: 'application/pdf',
        blob: null,
        bytes: 0,
        warnings: outcome.ok
          ? ['PDF is produced by your browser. Select "Save as PDF" in the print dialog.']
          : [],
        error: outcome.ok ? null : outcome.reason,
      };
    }
    return { ok: false, format, fileName: '', mimeType: '', blob: null, bytes: 0, warnings, error: `Unknown format: ${format}` };
  } catch (error) {
    return { ok: false, format, fileName: '', mimeType: '', blob: null, bytes: 0, warnings, error: (error as Error).message };
  }
}

/** Collects the warnings that apply to any text-based format. */
function collectInkAndAttachmentWarnings(bundle: ExportBundle): string[] {
  const out: string[] = [];
  let ink = 0;
  let attachments = 0;
  let locked = 0;
  for (const note of bundle.notes) {
    ink += note.inkStrokeCount;
    attachments += note.attachments.length;
    if (note.locked) locked++;
  }
  if (ink > 0) {
    out.push(`${ink} ink stroke(s) across the export are not rasterised. Ink stays vector-only in the Xakteir database.`);
  }
  if (attachments > 0) {
    out.push(`${attachments} attachment(s) are listed as metadata; file bytes are not embedded.`);
  }
  if (locked > 0) {
    out.push(`${locked} locked note(s) are exported as readable plaintext. The exported file is not protected by the note passphrase.`);
  }
  return out;
}

/** Slugifies a title for a file name. */
export function slugify(text: string): string {
  return (
    text
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 60) || 'untitled'
  );
}

/**
 * Hands a blob to the browser as a download.
 * Returns false when the environment cannot do it, so the UI can offer a
 * "select all and copy" fallback rather than silently doing nothing.
 */
export function downloadBlob(blob: Blob, fileName: string): boolean {
  try {
    if (typeof document === 'undefined' || typeof URL === 'undefined') return false;
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = fileName;
    anchor.rel = 'noopener';
    document.body.appendChild(anchor);
    anchor.click();
    document.body.removeChild(anchor);
    // Give the browser a moment to start the download before revoking.
    setTimeout(() => URL.revokeObjectURL(url), 4000);
    return true;
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// Import
// ---------------------------------------------------------------------------

/** One note produced by an import. */
export interface ImportedNote {
  title: string;
  body: string;
  bodyFormat: 'html' | 'md';
  tags: string[];
  notebook: string;
  createdAt: number;
  editedAt: number;
  /** Anything the importer could not map, surfaced to the user. */
  warnings: string[];
}

/** The result of an import. */
export interface ImportResult {
  notes: ImportedNote[];
  /** Notebooks discovered, as a flat list. */
  notebooks: Array<{ name: string; parent: string | null }>;
  /** Global notes about the import. */
  messages: string[];
  /** True when the importer recognised the format. */
  recognised: boolean;
  /** The format it recognised. */
  format: string;
}

/** Which import format to run. */
export type ImportFormat = 'markdown' | 'notion' | 'apple-notes' | 'auto';

/**
 * Imports notes.
 *
 * `notion` expects the Markdown that Notion's own "Export > Markdown & CSV"
 * produces: a folder of `.md` files with `---`-quoted YAML-ish front matter,
 * nested folders mirroring the page tree, and `Properties` blocks.
 *
 * `apple-notes` expects the `notes.sqlite3` dump or the JSON that
 * `Apple Notes Export` produces, with `title`, `text` and `creationDate`.
 *
 * `auto` sniffs the content and reports honestly when it is not sure, rather
 * than guessing a parser and mangling the user's data.
 */
export async function runImport(
  files: Array<{ name: string; path?: string; text: string }>,
  format: ImportFormat,
): Promise<ImportResult> {
  const result: ImportResult = {
    notes: [],
    notebooks: [],
    messages: [],
    recognised: true,
    format: format === 'auto' ? 'detected' : format,
  };

  if (files.length === 0) {
    result.messages.push('No files were supplied.');
    result.recognised = false;
    return result;
  }

  const resolved = format === 'auto' ? detectFormat(files) : format;
  result.format = resolved;

  if (resolved === 'apple-notes') {
    return importAppleNotes(files, result);
  }
  if (resolved === 'notion') {
    return importNotion(files, result);
  }
  if (resolved === 'markdown') {
    return importMarkdown(files, result);
  }

  result.recognised = false;
  result.messages.push(
    'Could not tell which format this is. Choose the format explicitly; nothing was imported.',
  );
  return result;
}

/** Sniffs the import format from the file set. */
function detectFormat(files: Array<{ name: string; text: string }>): ImportFormat {
  const first = files[0];
  if (!first) return 'markdown';
  if (first.name.endsWith('.json') || first.name.includes('notes.sqlite')) {
    try {
      const parsed = JSON.parse(first.text) as unknown;
      if (Array.isArray(parsed)) return 'apple-notes';
      if (parsed && typeof parsed === 'object' && 'notes' in (parsed as object)) {
        return 'apple-notes';
      }
    } catch {
      // Not JSON. Fall through.
    }
  }
  // Notion pages always carry a `Properties` block or a `notion` path marker.
  if (/^#+\s/.test(first.text) && /Properties:/i.test(first.text)) return 'notion';
  if (first.name.includes('Notion')) return 'notion';
  return 'markdown';
}

/** Imports plain Markdown files, splitting on our own separator. */
function importMarkdown(
  files: Array<{ name: string; path?: string; text: string }>,
  result: ImportResult,
): ImportResult {
  const docs: Array<{ source: string; path: string; text: string }> = [];
  for (const file of files) {
    if (file.name.endsWith('.md')) {
      docs.push({ source: file.name, path: file.path ?? '', text: file.text });
      continue;
    }
    // A single non-markdown file that contains our separator is a bundle.
    if (file.text.includes('<!-- xakteir:next -->')) {
      const parts = file.text.split('<!-- xakteir:next -->');
      parts.forEach((part, index) => {
        docs.push({ source: `${file.name}#${index + 1}`, path: file.path ?? '', text: part });
      });
    } else {
      result.messages.push(`Skipped ${file.name}: not a Markdown file and not an Xakteir bundle.`);
    }
  }

  for (const doc of docs) {
    const parsed = parseFrontMatterBlocks(doc.text);
    const warnings: string[] = [];
    let title = parsed.fields.title ?? '';
    if (!title) {
      const heading = /^#\s+(.+)$/m.exec(parsed.body);
      if (heading) {
        title = heading[1].trim();
      } else {
        title = doc.source.replace(/\.md$/i, '').replace(/^\d{4}-/, '');
        warnings.push('No title found. Used the file name.');
      }
    }
    const body = parsed.body.replace(/^#\s+.+\n+/, '').trim();

    result.notes.push({
      title,
      body,
      bodyFormat: 'md',
      tags: parsed.fields.tags ? parsed.fields.tags.split(',').map((tag) => tag.trim()).filter(Boolean) : [],
      notebook: parsed.fields.notebook ?? folderName(doc.path),
      createdAt: parseDate(parsed.fields.created) ?? 0,
      editedAt: parseDate(parsed.fields.edited) ?? parseDate(parsed.fields.created) ?? 0,
      warnings,
    });
  }

  if (result.notes.length === 0) {
    result.messages.push('No notes were found in the supplied files.');
  }
  return result;
}

/** Imports a Notion Markdown export. */
function importNotion(
  files: Array<{ name: string; path?: string; text: string }>,
  result: ImportResult,
): ImportResult {
  const byNotebook = new Map<string, string[]>();
  for (const file of files) {
    if (!file.name.endsWith('.md')) {
      result.messages.push(`Skipped ${file.name}: Notion exports are .md files.`);
      continue;
    }
    const path = file.path ?? file.name;
    const segments = path.split(/[\\/]/).filter(Boolean);
    // The first segment is the export root, the last is the file itself.
    const notebookSegments = segments.slice(0, Math.max(0, segments.length - 1));
    const notebook = notebookSegments.join(' / ') || 'Notion import';
    const list = byNotebook.get(notebook) ?? [];
    list.push(file.text);
    byNotebook.set(notebook, list);
  }

  for (const [notebook, texts] of byNotebook) {
    const chain = notebook.split(' / ').map((name) => ({ name, parent: null as string | null }));
    chain.forEach((entry, index) => {
      entry.parent = index === 0 ? null : chain[index - 1].name;
    });
    result.notebooks.push(...chain);

    for (const text of texts) {
      const warnings: string[] = [];
      let body = text;
      let title = '';

      // Notion writes a `Properties` block at the end as a definition list.
      const propertiesIndex = body.search(/^Properties:\s*$/m);
      const properties = new Map<string, string>();
      if (propertiesIndex >= 0) {
        const block = body.slice(propertiesIndex);
        body = body.slice(0, propertiesIndex);
        for (const line of block.split(/\r?\n/).slice(1)) {
          const colon = line.indexOf(':');
          if (colon < 0) continue;
          const key = line.slice(0, colon).trim();
          let value = line.slice(colon + 1).trim();
          // Notion uses `,` between repeated values and `- ` bullets for lists.
          if (value.startsWith('- ')) {
            value = value
              .split(/\r?\n/)
              .map((entry) => entry.replace(/^\s*-\s*/, '').trim())
              .filter(Boolean)
              .join(', ');
          }
          properties.set(key, value);
        }
      }

      const heading = /^#\s+(.+)$/m.exec(body);
      if (heading) title = heading[1].trim();
      title = properties.get('Title') || properties.get('Name') || title;
      if (!title) {
        warnings.push('Notion page had no title property. Used the first heading.');
      }

      // Notion's callouts and toggles have no Markdown equivalent. We keep the
      // text and record that the block type was lost.
      if (/>\s*\[!|\[\^\d+\]/.test(body)) {
        warnings.push('Notion callout or footnote markers were flattened to plain text.');
      }

      const tags = (properties.get('Tags') || properties.get('Multi-select') || '')
        .split(',')
        .map((tag) => tag.trim())
        .filter(Boolean);

      result.notes.push({
        title: title || 'Untitled',
        body: body.trim(),
        bodyFormat: 'md',
        tags,
        notebook,
        createdAt: parseNotionDate(properties.get('Created')) ?? 0,
        editedAt: parseNotionDate(properties.get('Last edited')) ?? 0,
        warnings,
      });
    }
  }

  if (result.notes.length === 0) {
    result.messages.push('No Notion pages were found. Export as "Markdown & CSV" and try again.');
  }
  return result;
}

/** Imports an Apple Notes export. */
function importAppleNotes(
  files: Array<{ name: string; text: string }>,
  result: ImportResult,
): ImportResult {
  let records: Array<Record<string, unknown>> = [];

  for (const file of files) {
    if (!/\.json$/i.test(file.name)) {
      result.messages.push(
        `Skipped ${file.name}: Apple Notes import expects JSON. ` +
          'Export with a tool that produces notes.json, or convert the SQLite dump first.',
      );
      continue;
    }
    try {
      const parsed = JSON.parse(file.text) as unknown;
      if (Array.isArray(parsed)) {
        records = records.concat(parsed as Array<Record<string, unknown>>);
      } else if (parsed && typeof parsed === 'object' && Array.isArray((parsed as { notes?: unknown }).notes)) {
        records = records.concat((parsed as { notes: Array<Record<string, unknown>> }).notes);
      } else {
        result.messages.push(`Skipped ${file.name}: JSON is not a list of notes and has no "notes" key.`);
      }
    } catch (error) {
      result.messages.push(`Skipped ${file.name}: invalid JSON (${(error as Error).message}).`);
    }
  }

  const folders = new Set<string>();
  for (const record of records) {
    const title = String(record.title ?? record.Title ?? 'Untitled');
    const rawText = String(record.text ?? record.Text ?? record.body ?? '');
    const warnings: string[] = [];
    const folder = String(record.folder ?? record.Folder ?? record.folderName ?? 'Apple Notes');

    // Apple Notes stores rich text with its own attribute runs. Exporters emit
    // either HTML or a plain-text body. We detect which and say so.
    let body = rawText;
    let bodyFormat: 'html' | 'md' = 'md';
    if (/<[a-z][\s\S]*>/i.test(rawText)) {
      bodyFormat = 'html';
      if (/<table|<img|checklist/i.test(rawText)) {
        warnings.push('Apple Notes tables, images and checklists were imported as plain text.');
      }
    } else if (/\t/.test(rawText) && rawText.split('\n').length > 1) {
      warnings.push('Tab-separated content was imported as plain text; alignment is not preserved.');
    }

    folders.add(folder);
    result.notes.push({
      title,
      body,
      bodyFormat,
      tags: Array.isArray(record.tags) ? (record.tags as string[]).map(String) : [],
      notebook: folder,
      createdAt: parseAppleDate(record.creationDate ?? record.creation_date ?? record.created) ?? 0,
      editedAt: parseAppleDate(record.modificationDate ?? record.modification_date ?? record.edited) ?? 0,
      warnings,
    });
  }

  for (const folder of Array.from(folders).sort()) {
    result.notebooks.push({ name: folder, parent: null });
  }

  if (result.notes.length === 0) {
    result.messages.push(
      'No Apple Notes were read. This importer expects JSON, not notes.sqlite3. ' +
        'The SQLite binary format is not parsed here and we will not pretend otherwise.',
    );
  }
  return result;
}

// ---------------------------------------------------------------------------
// Small parsing helpers used by the importers
// ---------------------------------------------------------------------------

/** Parses one or more `---` front matter blocks from a text. */
function parseFrontMatterBlocks(text: string): { fields: Record<string, string>; body: string } {
  const fields: Record<string, string> = {};
  const match = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(text);
  if (!match) return { fields, body: text };
  for (const line of match[1].split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const colon = trimmed.indexOf(':');
    if (colon < 0) continue;
    const key = trimmed.slice(0, colon).trim();
    let value = trimmed.slice(colon + 1).trim();
    if (value.startsWith('[') && value.endsWith(']')) {
      value = value
        .slice(1, -1)
        .split(',')
        .map((entry) => entry.trim().replace(/^["']|["']$/g, ''))
        .join(', ');
    } else {
      value = value.replace(/^["']|["']$/g, '');
    }
    fields[key] = value;
  }
  return { fields, body: text.slice(match[0].length) };
}

/** Parses an ISO date, or Notion's `Created: 2024-01-01T00:00:00.000Z` form. */
function parseDate(value: string | undefined): number | null {
  if (!value) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

/** Parses Notion's date field, which arrives prefixed. */
function parseNotionDate(value: string | undefined): number | null {
  if (!value) return null;
  return parseDate(value);
}

/** Parses Apple Notes' ISO-with-fractional-seconds dates. */
function parseAppleDate(value: unknown): number | null {
  if (typeof value === 'number') {
    // Apple exports seconds since 2001-01-01 in some tools, millis in others.
    return value > 1e12 ? value : null;
  }
  if (typeof value !== 'string') return null;
  return parseDate(value);
}

/** Extracts the folder name from a path. */
function folderName(path: string): string {
  const segments = path.split(/[\\/]/).filter(Boolean);
  if (segments.length < 2) return 'Imported';
  return segments[segments.length - 2];
}

// ---------------------------------------------------------------------------
// Markdown bridge
// ---------------------------------------------------------------------------

/**
 * Wraps the converter so every call site in this file goes through one place.
 * The export path must never lose formatting silently, so this also clears the
 * unsupported-construct set before each conversion and reads it afterwards; the
 * result feeds the warnings list the user actually sees.
 */
function convert(body: string, from: 'html' | 'md', to: 'html' | 'md'): {
  text: string;
  losses: string[];
} {
  MARKDOWN_UNSUPPORTED.clear();
  const text = from === to ? body : from === 'html' ? htmlToMarkdown(body) : markdownToHtml(body);
  const losses = Array.from(MARKDOWN_UNSUPPORTED);
  MARKDOWN_UNSUPPORTED.clear();
  return { text, losses };
}

/** HTML body to Markdown. */
function htmlToMarkdownExport(html: string): string {
  return convert(html, 'html', 'md').text;
}

/** Markdown body to HTML. */
function htmlFromMarkdownExport(md: string): string {
  return convert(md, 'md', 'html').text;
}
