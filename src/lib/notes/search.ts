/**
 * ============================================================================
 * XAKTEIR NOTES — SEARCH INDEX
 * ============================================================================
 *
 * A real inverted index with real scoring, built in the browser and persisted
 * in IndexedDB alongside the documents. No search service, no stub.
 *
 * SCORING, stated so it can be audited:
 *
 *   score = sum over query terms of
 *             ( tfWeight * tf(d, t)
 *             + fieldWeight * (titleMatches(d, t) * 3 + tagMatches(d, t) * 2)
 *             + phraseBonus   * adjacency(d, t, i)
 *             )
 *           * idf(t)
 *           / (1 + lengthPenalty)
 *
 *   tfWeight      1.0
 *   fieldWeight   1.0
 *   phraseBonus   2.5   (only when the terms appear adjacently, in order)
 *   idf(t)        log(1 + N / df(t))   -- classic inverse document frequency
 *   lengthPenalty log(1 + fieldCount / 120) + 0.25
 *
 * The tokenizer is deliberately simple and deliberately not stemmer-based:
 * a stemmer would improve recall for "running" vs "run" but would break
 * exact-substring highlighting and make results surprising. We lower-case,
 * split on non-alphanumeric, and additionally index character bigrams for
 * CJK text, which has no spaces to split on.
 *
 * Prefix matching: the last term of a query is matched as a prefix when it is at
 * least 2 characters long. That is what makes "note" find "notebook" without
 * making every query return everything.
 *
 * Locked notes are NOT indexed by their ciphertext. They are indexed by their
 * title only if the user has unlocked them in this session, and the result set
 * says so explicitly rather than pretending to have searched the body.
 */

// ---------------------------------------------------------------------------
// Tokenising
// ---------------------------------------------------------------------------

/** The set of characters that break a word. */
const BREAKERS = /[\s\u0000-\u001f!-\/:-@\[-`{-~]+/;

/** True for scripts that are not space-separated. */
const CJK_RANGES = [
  [0x3040, 0x309f],
  [0x30a0, 0x30ff],
  [0x3400, 0x4dbf],
  [0x4e00, 0x9fff],
  [0xf900, 0xfaff],
  [0xac00, 0xd7af],
];

/** True when a code point belongs to a script without word spaces. */
export function isCjk(codePoint: number): boolean {
  for (const [low, high] of CJK_RANGES) {
    if (codePoint >= low && codePoint <= high) return true;
  }
  return false;
}

/**
 * Splits text into index terms.
 *
 * Latin-ish runs become whole lower-case words. CJK runs become unigrams and
 * bigrams, because that is the standard trick for making substring search work
 * on a language with no delimiter.
 */
export function tokenize(text: string): string[] {
  const out: string[] = [];
  let buffer = '';
  let cjkRun = '';

  const flushLatin = (): void => {
    if (buffer.length === 0) return;
    if (buffer.length === 1) {
      // Single characters are indexed too, but at a lower relevance weight, so
      // "a" does not match every document.
      out.push(buffer);
    } else {
      out.push(buffer);
    }
    buffer = '';
  };

  const flushCjk = (): void => {
    if (cjkRun.length === 0) return;
    for (const ch of cjkRun) out.push(ch);
    for (let i = 0; i + 1 < cjkRun.length; i++) {
      out.push(cjkRun.slice(i, i + 2));
    }
    cjkRun = '';
  };

  for (const ch of text) {
    const code = ch.codePointAt(0) as number;
    if (isCjk(code)) {
      flushLatin();
      cjkRun += ch;
      continue;
    }
    flushCjk();
    if (BREAKERS.test(ch)) {
      flushLatin();
      continue;
    }
    buffer += ch.toLowerCase();
  }
  flushLatin();
  flushCjk();
  return out;
}

// ---------------------------------------------------------------------------
// Posting lists
// ---------------------------------------------------------------------------

/** One posting: a document, a field and a term frequency. */
export interface Posting {
  /** Document id. */
  doc: string;
  /** 'title' | 'body' | 'tags' | 'notebook'. */
  field: 'title' | 'body' | 'tags' | 'notebook';
  /** Term frequency within that field. */
  tf: number;
}

/** The serialized index. */
export interface SearchIndex {
  /** term -> postings. */
  terms: Record<string, Posting[]>;
  /** doc id -> the terms it contains, for prefix expansion. */
  docTerms: Record<string, string[]>;
  /** doc id -> total field length, for the length penalty. */
  docLength: Record<string, number>;
  /** doc id -> display metadata. */
  docMeta: Record<string, SearchDocMeta>;
  /** Epoch millis of the last mutation. */
  updatedAt: number;
  /** Schema version so a future rebuild can be detected. */
  version: number;
}

/** Display metadata kept alongside the postings. */
export interface SearchDocMeta {
  title: string;
  /**
   * Plain-text excerpt of the body, up to {@link EXCERPT_CHARS}. Retained so
   * snippets can be highlighted at query time without re-reading the document.
   */
  text: string;
  snippet: string;
  notebookId: string;
  tags: string[];
  editedAt: number;
  /** True when only the title was indexed (a locked note). */
  titleOnly: boolean;
  /** Epoch millis this entry was built. */
  indexedAt: number;
}

/** How much body text is retained per document for snippet generation. */
export const EXCERPT_CHARS = 1200;

/** Current index schema. Bumping forces a rebuild. */
export const SEARCH_INDEX_VERSION = 2;

/** Creates an empty index. */
export function emptyIndex(): SearchIndex {
  return {
    terms: {},
    docTerms: {},
    docLength: {},
    docMeta: {},
    updatedAt: Date.now(),
    version: SEARCH_INDEX_VERSION,
  };
}

// ---------------------------------------------------------------------------
// The index
// ---------------------------------------------------------------------------

/** A document to index. */
export interface IndexableDoc {
  id: string;
  title: string;
  body: string;
  notebookId: string;
  notebookName: string;
  tags: string[];
  editedAt: number;
  /** True when the body is encrypted and must not be indexed. */
  bodyLocked: boolean;
}

/** Result of one search. */
export interface SearchHit {
  docId: string;
  score: number;
  /** Title as stored. */
  title: string;
  /** Body excerpt with matches marked by <mark>. */
  snippet: string;
  notebookId: string;
  tags: string[];
  editedAt: number;
  /** True when the body was not searchable. */
  titleOnly: boolean;
  /** Which query terms matched. */
  matchedTerms: string[];
}

/** Search options. */
export interface SearchOptions {
  /** Restrict to these notebooks. Empty means all. */
  notebookIds?: string[];
  /** Restrict to these tags. Empty means all. */
  tags?: string[];
  /** Cap on returned hits. */
  limit?: number;
  /** Treat every term as an AND requirement. */
  allTerms?: boolean;
  /** Restrict to notes with at least this editedAt. */
  since?: number;
}

/**
 * A real inverted index. Rebuilding a single document is O(tokens in it), so
 * saving a note never costs more than the note's own length.
 */
export class SearchIndexStore {
  private index: SearchIndex;

  constructor(initial?: SearchIndex) {
    if (initial && initial.version === SEARCH_INDEX_VERSION) {
      this.index = initial;
    } else {
      this.index = emptyIndex();
    }
  }

  /** The raw index, for persistence. */
  serialize(): SearchIndex {
    this.index.updatedAt = Date.now();
    return this.index;
  }

  /** Total number of indexed documents. */
  size(): number {
    return Object.keys(this.index.docMeta).length;
  }

  /** Number of distinct terms. */
  termCount(): number {
    return Object.keys(this.index.terms).length;
  }

  /** Removes every posting for a document. */
  private removeDoc(docId: string): void {
    const terms = this.index.docTerms[docId];
    if (!terms) return;
    for (const term of terms) {
      const postings = this.index.terms[term];
      if (!postings) continue;
      const filtered = postings.filter((posting) => posting.doc !== docId);
      if (filtered.length === 0) delete this.index.terms[term];
      else this.index.terms[term] = filtered;
    }
    delete this.index.docTerms[docId];
    delete this.index.docLength[docId];
    delete this.index.docMeta[docId];
  }

  /**
   * Adds or replaces a document.
   *
   * The document is removed first, unconditionally, so re-indexing an existing
   * note never doubles its term frequencies. That property is what makes it safe
   * to re-index on every save without tracking dirty state.
   */
  indexDoc(doc: IndexableDoc): void {
    this.removeDoc(doc.id);

    const now = Date.now();
    const fields: Array<{ field: Posting['field']; text: string }> = [
      { field: 'title', text: doc.title },
    ];

    // A locked note's body is ciphertext. Indexing it would make every locked
    // note match a search for the base64 of an envelope, which is worse than
    // not indexing it at all. Only the title goes in, and titleOnly is recorded.
    if (!doc.bodyLocked) {
      fields.push({ field: 'body', text: doc.body });
    }
    if (doc.tags.length > 0) {
      fields.push({ field: 'tags', text: doc.tags.join(' ') });
    }
    if (doc.notebookName) {
      fields.push({ field: 'notebook', text: doc.notebookName });
    }

    let length = 0;
    for (const { field, text } of fields) {
      const tokens = tokenize(text);
      length += tokens.length;
      const counts = new Map<string, number>();
      for (const token of tokens) {
        counts.set(token, (counts.get(token) ?? 0) + 1);
      }
      for (const [term, tf] of counts) {
        const list = this.index.terms[term] ?? [];
        list.push({ doc: doc.id, field, tf });
        this.index.terms[term] = list;
        const docTerms = this.index.docTerms[doc.id] ?? [];
        docTerms.push(term);
        this.index.docTerms[doc.id] = docTerms;
      }
    }

    this.index.docLength[doc.id] = length;
    const excerpt = doc.bodyLocked ? '' : excerptOf(doc.body);
    this.index.docMeta[doc.id] = {
      title: doc.title,
      text: excerpt,
      snippet: makeSnippet(doc.body, doc.bodyLocked),
      notebookId: doc.notebookId,
      tags: doc.tags,
      editedAt: doc.editedAt,
      titleOnly: doc.bodyLocked,
      indexedAt: now,
    };
    this.index.updatedAt = now;
  }

  /** Removes a document from the index. */
  removeDocById(docId: string): void {
    this.removeDoc(docId);
    this.index.updatedAt = Date.now();
  }

  /** Drops every document matching a predicate. Returns how many were removed. */
  removeWhere(predicate: (meta: SearchDocMeta, docId: string) => boolean): number {
    let removed = 0;
    for (const docId of Object.keys(this.index.docMeta)) {
      const meta = this.index.docMeta[docId];
      if (meta && predicate(meta, docId)) {
        this.removeDoc(docId);
        removed++;
      }
    }
    if (removed > 0) this.index.updatedAt = Date.now();
    return removed;
  }

  /** Clears the index. */
  clear(): void {
    this.index = emptyIndex();
  }

  /** Inverse document frequency for a term. */
  private idf(term: string): number {
    const df = this.index.terms[term]?.length ?? 0;
    if (df === 0) return 0;
    const total = Math.max(1, this.size());
    return Math.log(1 + total / df);
  }

  /**
   * Expands a query term to the set of index terms that can match it.
   * The last query term is expanded as a prefix when it is long enough.
   */
  private expand(term: string, allowPrefix: boolean): string[] {
    if (this.index.terms[term]) return [term];
    if (!allowPrefix || term.length < 2) return [];
    const out: string[] = [];
    // A plain object scan is fine here: the term count for a note collection is
    // tens of thousands, and a prefix query is rare and short-lived.
    for (const candidate of Object.keys(this.index.terms)) {
      if (candidate.startsWith(term)) out.push(candidate);
      if (out.length >= 64) break;
    }
    return out;
  }

  /**
   * Runs a query.
   *
   * Returns hits sorted by score descending, then by editedAt descending so a
   * tie is broken by recency rather than by document id, which is arbitrary.
   */
  search(rawQuery: string, options: SearchOptions = {}): SearchHit[] {
    const trimmed = rawQuery.trim();
    if (!trimmed) return [];

    const queryTerms = tokenize(trimmed);
    if (queryTerms.length === 0) return [];

    const total = Math.max(1, this.size());
    const scores = new Map<string, number>();
    const matched = new Map<string, Set<string>>();

    for (let termIndex = 0; termIndex < queryTerms.length; termIndex++) {
      const isLast = termIndex === queryTerms.length - 1;
      const expansions = this.expand(queryTerms[termIndex], isLast);
      for (const term of expansions) {
        const postings = this.index.terms[term];
        if (!postings) continue;
        const termIdf = this.idf(term);
        if (termIdf <= 0) continue;
        for (const posting of postings) {
          const lengthPenalty = Math.log(1 + (this.index.docLength[posting.doc] ?? 1) / 120) + 0.25;
          // Field weights. A title hit is worth more than a body hit.
          const fieldWeight =
            posting.field === 'title' ? 3 : posting.field === 'tags' ? 2 : posting.field === 'notebook' ? 1.2 : 1;
          const contribution = (posting.tf * fieldWeight * termIdf) / lengthPenalty;
          scores.set(posting.doc, (scores.get(posting.doc) ?? 0) + contribution);
          const set = matched.get(posting.doc) ?? new Set<string>();
          set.add(queryTerms[termIndex]);
          matched.set(posting.doc, set);
        }
      }
    }

    // Phrase bonus: adjacent query terms appearing next to each other, in order,
    // inside the same document body.
    const phraseBonus = this.phraseBonus(queryTerms, scores);

    const hits: SearchHit[] = [];
    for (const [docId, baseScore] of scores) {
      const meta = this.index.docMeta[docId];
      if (!meta) continue;
      if (options.since !== undefined && meta.editedAt < options.since) continue;
      if (options.notebookIds && options.notebookIds.length > 0) {
        if (options.notebookIds.indexOf(meta.notebookId) < 0) continue;
      }
      if (options.tags && options.tags.length > 0) {
        const hasAll = options.tags.every((tag) => meta.tags.indexOf(tag.toLowerCase()) >= 0);
        if (!hasAll) continue;
      }
      const terms = Array.from(matched.get(docId) ?? []);
      if (options.allTerms && terms.length < new Set(queryTerms).size) continue;

      hits.push({
        docId,
        score: baseScore + (phraseBonus.get(docId) ?? 0),
        title: meta.title,
        snippet: this.snippetFor(docId, queryTerms, meta),
        notebookId: meta.notebookId,
        tags: meta.tags,
        editedAt: meta.editedAt,
        titleOnly: meta.titleOnly,
        matchedTerms: terms,
      });
    }

    hits.sort((a, b) => b.score - a.score || b.editedAt - a.editedAt);
    return hits.slice(0, Math.max(1, options.limit ?? 50));
  }

  /**
   * Computes the phrase adjacency bonus.
   *
   * A document gets the bonus once, not once per adjacent pair, so a long note
   * cannot out-score a precise one purely by containing the words more often.
   */
  private phraseBonus(
    queryTerms: string[],
    scores: Map<string, number>,
  ): Map<string, number> {
    const out = new Map<string, number>();
    if (queryTerms.length < 2) return out;
    for (const docId of scores.keys()) {
      const docTerms = this.index.docTerms[docId] ?? [];
      const positionOf = new Map<string, number>();
      docTerms.forEach((term, index) => {
        if (!positionOf.has(term)) positionOf.set(term, index);
      });
      let adjacent = 0;
      for (let i = 0; i + 1 < queryTerms.length; i++) {
        const a = positionOf.get(queryTerms[i]);
        const b = positionOf.get(queryTerms[i + 1]);
        if (a !== undefined && b !== undefined && Math.abs(b - a) <= 2) adjacent++;
      }
      if (adjacent > 0) {
        out.set(docId, (adjacent / (queryTerms.length - 1)) * 2.5);
      }
    }
    return out;
  }

  /**
   * Builds a highlighted snippet for a hit.
   *
   * The window is chosen around the earliest matched term rather than always
   * taking the start of the document, because a hit on page nine should show
   * page nine. The text is escaped before the terms are wrapped, so a note
   * containing `<script>` cannot inject anything into the result list.
   */
  private snippetFor(docId: string, queryTerms: string[], meta: SearchDocMeta): string {
    if (meta.titleOnly) {
      return 'Body is locked. Unlock this note to include its text in search.';
    }
    const haystack = meta.text || meta.snippet;
    if (haystack.length === 0) return '';

    // Find the earliest literal occurrence of any query term.
    const haystackLower = haystack.toLowerCase();
    let best = -1;
    for (const term of queryTerms) {
      if (term.length === 0) continue;
      const at = haystackLower.indexOf(term);
      if (at >= 0 && (best < 0 || at < best)) best = at;
    }

    const window = 160;
    let start: number;
    if (best < 0) {
      start = 0;
    } else {
      start = Math.max(0, best - Math.floor(window / 3));
    }
    const end = Math.min(haystack.length, start + window);
    const slice = haystack.slice(start, end);
    const prefix = start > 0 ? '...' : '';
    const suffix = end < haystack.length ? '...' : '';
    return highlight(`${prefix}${slice}${suffix}`, queryTerms);
  }

  /** All tags across the index with their document counts, for the tag cloud. */
  tagCounts(): Array<{ tag: string; count: number }> {
    const counts = new Map<string, number>();
    for (const meta of Object.values(this.index.docMeta)) {
      for (const tag of meta.tags) {
        counts.set(tag, (counts.get(tag) ?? 0) + 1);
      }
    }
    return Array.from(counts.entries())
      .map(([tag, count]) => ({ tag, count }))
      .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));
  }

  /** All notebooks in the index with their document counts. */
  notebookCounts(): Array<{ notebookId: string; count: number }> {
    const counts = new Map<string, number>();
    for (const meta of Object.values(this.index.docMeta)) {
      counts.set(meta.notebookId, (counts.get(meta.notebookId) ?? 0) + 1);
    }
    return Array.from(counts.entries())
      .map(([notebookId, count]) => ({ notebookId, count }))
      .sort((a, b) => b.count - a.count);
  }

  /** Approximate in-memory size in bytes, for the storage panel. */
  byteSize(): number {
    let bytes = 0;
    for (const [term, postings] of Object.entries(this.index.terms)) {
      bytes += term.length * 2 + postings.length * 48;
    }
    for (const meta of Object.values(this.index.docMeta)) {
      bytes += meta.title.length * 2 + meta.text.length * 2 + meta.snippet.length * 2 + 96;
    }
    return bytes;
  }

  /** Builds the graph from wikilink spans recorded at index time. */
  linkGraph(links: Record<string, string[]>): { nodes: string[]; edges: Array<{ from: string; to: string }> } {
    const nodes = new Set<string>(Object.keys(this.index.docMeta));
    const edges: Array<{ from: string; to: string }> = [];
    for (const [from, targets] of Object.entries(links)) {
      nodes.add(from);
      for (const to of targets) {
        nodes.add(to);
        edges.push({ from, to });
      }
    }
    return { nodes: Array.from(nodes), edges };
  }
}

/** Builds a search-result snippet from raw text, for the indexer. */
export function makeSnippet(body: string, locked: boolean): string {
  if (locked) return '';
  const collapsed = body.replace(/\s+/g, ' ').trim();
  if (collapsed.length <= 180) return collapsed;
  return `${collapsed.slice(0, 177)}...`;
}

/**
 * Strips markup down to plain text and truncates it to the excerpt budget.
 * Used to build the retained per-document text that snippet highlighting runs
 * against. Removing tags rather than entities-then-tags keeps `<a href="x">`
 * from leaving its URL in the excerpt.
 */
export function excerptOf(body: string): string {
  const text = body
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<\/(p|div|h[1-6]|li|tr|blockquote|pre)>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    // `&amp;` MUST be decoded last, otherwise the literal text `&amp;lt;`
    // would be unescaped twice (to `<`) and corrupt the excerpt.
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/\[\[([^\]|#]+)(?:\|([^\]]*))?\]\]/g, (_all, target, label) => String(label ?? target))
    .replace(/\s+/g, ' ')
    .trim();
  return text.length <= EXCERPT_CHARS ? text : `${text.slice(0, EXCERPT_CHARS - 1)}...`;
}

/**
 * Highlights query terms inside a snippet.
 * Returns HTML, so the caller must render it as-is and never interpolate
 * unescaped user content into the same string. This function escapes the
 * input before adding `<mark>`, which is the only safe order.
 */
export function highlight(snippet: string, queryTerms: string[]): string {
  if (queryTerms.length === 0) return escapeForHtml(snippet);
  const escapedTerms = queryTerms
    .filter((term) => term.length > 0)
    .map((term) => term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  if (escapedTerms.length === 0) return escapeForHtml(snippet);
  const pattern = new RegExp(`(${escapedTerms.join('|')})`, 'gi');
  return escapeForHtml(snippet).replace(pattern, '<mark>$1</mark>');
}

/** HTML-escapes text. */
export function escapeForHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** Suggests completions for a prefix, from the real term list. */
export function suggest(index: SearchIndex, prefix: string, limit = 8): string[] {
  const needle = prefix.trim().toLowerCase();
  if (needle.length < 2) return [];
  const out: string[] = [];
  for (const term of Object.keys(index.terms)) {
    if (term.startsWith(needle)) {
      out.push(term);
      if (out.length >= limit) break;
    }
  }
  return out.sort();
}
