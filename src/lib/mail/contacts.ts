/**
 * Xakteir Mail — Contacts, address book and recipient autocomplete
 * ============================================================================
 * The address book is derived, not a second database. It is built from the real
 * messages in the mailbox plus the user's explicit saves:
 *
 *   - every address the user has corresponded with becomes a contact
 *   - frequency, recency and reply rate become the ranking signals
 *   - a saved contact pins to the top and can carry notes
 *   - "recent", "frequent", "contact" and "all" are real filtered views
 *   - autocomplete is a scored prefix/substring matcher that understands
 *     "ada", "ada@", "ada@xak" and "Ada Lovelace" equally
 *   - the mention parser produces suggestion groups: matching contacts, matching
 *     threads and free text
 *
 * Nothing is stored outside `users/{uid}/mail`. Saved contact metadata lives on
 * the contact record, which the sync route writes into `mail/labels`? No — into
 * the owner's own profile field `mailContacts`, matching the pattern already used
 * by `mailNicknames` and `mailNotifySenders` in `src/app/mail/page.tsx`. The
 * shape is documented in the README.
 */

import { formatAddress, registrableDomain } from "./address";
import type { MailAddress, MailMessage } from "./types";

/* ------------------------------------------------------------------------- */
/* Contact record                                                             */
/* ------------------------------------------------------------------------- */

export interface MailContact {
  /** Lowercased address. Primary key. */
  address: string;
  /** Best display name seen on an incoming or outgoing message. */
  name: string | null;
  /** Explicitly saved by the user, as opposed to inferred from traffic. */
  saved: boolean;
  /** Messages received from this address. */
  received: number;
  /** Messages sent to this address. */
  sent: number;
  /** Number of threads where this address and the user both spoke. */
  conversations: number;
  /** Most recent interaction, epoch ms. */
  lastInteractionAt: number;
  /** Total inbound bytes, used to spot heavy senders. */
  bytesReceived: number;
  /** User note, e.g. "finance team, prefers Fridays". */
  note: string | null;
  /** Organisation, from the address domain. */
  organisation: string;
  /** True when the address is one of the user's own identities. */
  isSelf: boolean;
  /** Time of the last reply the user sent to them. */
  lastRepliedAt: number | null;
  /** Pinned to the top of autocomplete. */
  pinned: boolean;
  /** Group the user filed them under. */
  group: string | null;
}

export function emptyContact(address: string, name: string | null = null): MailContact {
  return {
    address: address.toLowerCase(),
    name,
    saved: false,
    received: 0,
    sent: 0,
    conversations: 0,
    lastInteractionAt: 0,
    bytesReceived: 0,
    note: null,
    organisation: registrableDomain(address.split("@")[1] ?? null),
    isSelf: false,
    lastRepliedAt: null,
    pinned: false,
    group: null,
  };
}

/* ------------------------------------------------------------------------- */
/* Building the address book                                                  */
/* ------------------------------------------------------------------------- */

export interface BuildAddressBookOptions {
  /** The user's own addresses, so self-sent mail is not a "contact". */
  ownAddresses?: string[];
  /** Explicitly saved contacts, merged over the inferred data. */
  saved?: MailContact[];
  /** Message size source, for the bytes column. */
  sizeOf?: (message: MailMessage) => number;
  now?: number;
}

/**
 * Builds the address book by walking the real mailbox. Sent and received counts
 * are counted separately so the UI can show "you have sent 40 messages, received
 * 12" honestly, and `conversations` counts distinct thread ids so a long back
 * and forth does not inflate it.
 */
export function buildAddressBook(messages: MailMessage[], options: BuildAddressBookOptions = {}): MailContact[] {
  const now = options.now ?? Date.now();
  const own = new Set((options.ownAddresses ?? []).map((a) => a.toLowerCase()));
  const sizeOf = options.sizeOf ?? ((m: MailMessage) => m.rawSizeBytes ?? 0);

  const byAddress = new Map<string, MailContact>();
  const threadsSeen = new Map<string, Set<string>>();

  const touch = (addr: MailAddress, isInbound: boolean, message: MailMessage): MailContact => {
    const key = addr.address.toLowerCase();
    let contact = byAddress.get(key);
    if (!contact) {
      contact = emptyContact(key, addr.name ?? null);
      byAddress.set(key, contact);
    }
    // Prefer a real display name over a bare address.
    if (addr.name && (!contact.name || contact.name.includes("@"))) contact.name = addr.name;

    if (own.has(key)) {
      contact.isSelf = true;
      return contact;
    }

    if (isInbound) {
      contact.received += 1;
      contact.bytesReceived += sizeOf(message);
    } else {
      contact.sent += 1;
      contact.lastRepliedAt = Math.max(contact.lastRepliedAt ?? 0, message.sentAt);
    }

    contact.lastInteractionAt = Math.max(contact.lastInteractionAt, message.sentAt);

    const threads = threadsSeen.get(key) ?? new Set<string>();
    threads.add(message.threadId);
    threadsSeen.set(key, threads);
    return contact;
  };

  for (const message of messages) {
    if (message.deletedAt) continue;
    const isOutbound = own.has(message.from.address.toLowerCase());

    if (!isOutbound) touch(message.from, true, message);
    for (const recipient of message.to) touch(recipient, false, message);
    for (const recipient of message.cc) touch(recipient, false, message);
  }

  for (const [address, threads] of threadsSeen) {
    const contact = byAddress.get(address);
    if (contact) contact.conversations = threads.size;
  }

  // Merge the user's explicit saves on top of the inferred data.
  for (const saved of options.saved ?? []) {
    const existing = byAddress.get(saved.address.toLowerCase());
    if (existing) {
      byAddress.set(existing.address, {
        ...existing,
        ...saved,
        // Inferred counts win, because the saved record may be stale.
        received: existing.received,
        sent: existing.sent,
        conversations: existing.conversations,
        lastInteractionAt: Math.max(existing.lastInteractionAt, saved.lastInteractionAt ?? 0),
        bytesReceived: existing.bytesReceived,
      });
    } else {
      byAddress.set(saved.address.toLowerCase(), { ...emptyContact(saved.address, saved.name), ...saved });
    }
  }

  const list = Array.from(byAddress.values()).filter((c) => c.address.length > 3);
  for (const contact of list) {
    if (contact.organisation === "") contact.organisation = "unknown";
  }
  void now;
  return list.sort(compareContacts);
}

/** Saved first, then pinned, then most recent and most frequent. */
export function compareContacts(a: MailContact, b: MailContact): number {
  if (a.isSelf !== b.isSelf) return a.isSelf ? -1 : 1;
  if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
  if (a.saved !== b.saved) return a.saved ? -1 : 1;
  if (b.lastInteractionAt !== a.lastInteractionAt) return b.lastInteractionAt - a.lastInteractionAt;
  const totalA = a.received + a.sent;
  const totalB = b.received + b.sent;
  if (totalA !== totalB) return totalB - totalA;
  return (a.name ?? a.address).localeCompare(b.name ?? b.address);
}

/* ------------------------------------------------------------------------- */
/* Views                                                                     */
/* ------------------------------------------------------------------------- */

export type ContactView = "all" | "frequent" | "recent" | "saved" | "starred-senders";

export interface ContactViewResult {
  contacts: MailContact[];
  total: number;
  description: string;
}

const RECENT_WINDOW_MS = 30 * 86400000;
const FREQUENT_MIN_MESSAGES = 5;

export function contactsForView(contacts: MailContact[], view: ContactView, now = Date.now()): ContactViewResult {
  switch (view) {
    case "frequent": {
      const filtered = contacts.filter((c) => !c.isSelf && c.received + c.sent >= FREQUENT_MIN_MESSAGES);
      return {
        contacts: filtered,
        total: filtered.length,
        description: `People you exchange at least ${FREQUENT_MIN_MESSAGES} messages with`,
      };
    }
    case "recent": {
      const cutoff = now - RECENT_WINDOW_MS;
      const filtered = contacts.filter((c) => !c.isSelf && c.lastInteractionAt >= cutoff);
      return {
        contacts: filtered.sort((a, b) => b.lastInteractionAt - a.lastInteractionAt),
        total: filtered.length,
        description: "Active in the last 30 days",
      };
    }
    case "saved":
      return {
        contacts: contacts.filter((c) => c.saved),
        total: contacts.filter((c) => c.saved).length,
        description: "Contacts you have explicitly saved",
      };
    case "starred-senders":
      return {
        contacts: contacts.filter((c) => c.received > 0 && c.received >= c.sent),
        total: contacts.filter((c) => c.received > 0 && c.received >= c.sent).length,
        description: "People who write to you more than you write to them",
      };
    default:
      return { contacts, total: contacts.length, description: "Everyone you have corresponded with" };
  }
}

/** Groups by registrable domain — the "who is spamming my inbox" view. */
export function groupContactsByOrganisation(contacts: MailContact[]): Array<{
  organisation: string;
  contacts: MailContact[];
  totalMessages: number;
  unreadShare: number;
}> {
  const byOrg = new Map<string, MailContact[]>();
  for (const contact of contacts) {
    if (contact.isSelf) continue;
    const list = byOrg.get(contact.organisation) ?? [];
    list.push(contact);
    byOrg.set(contact.organisation, list);
  }
  return Array.from(byOrg.entries())
    .map(([organisation, list]) => ({
      organisation,
      contacts: list.sort(compareContacts),
      totalMessages: list.reduce((sum, c) => sum + c.received + c.sent, 0),
      unreadShare: 0,
    }))
    .sort((a, b) => b.totalMessages - a.totalMessages);
}

/* ------------------------------------------------------------------------- */
/* Autocomplete                                                               */
/* ------------------------------------------------------------------------- */

export type SuggestionKind = "contact" | "recent-address" | "organisation" | "new-address";

export interface AddressSuggestion {
  kind: SuggestionKind;
  /** What goes into the input when picked. */
  value: string;
  /** Display name. */
  label: string;
  /** Secondary line: frequency, organisation, or the domain. */
  detail: string;
  /** Match score, higher is better. */
  score: number;
  /** Set for contacts, so picking one can save a name. */
  address?: string;
  contactName?: string | null;
}

/**
 * Scores one address against a query fragment. Handles three shapes of input:
 *
 *   "ada"          -> matches name or local part
 *   "ada@x"        -> matches the address prefix
 *   "Ada Lovelace" -> matches the display name
 *
 * Exact prefix beats substring beats subsequence, and a contact the user has
 * actually corresponded with beats a never-seen address.
 */
export function scoreAddress(query: string, address: string, name: string | null, weight = 1): number {
  const q = query.trim().toLowerCase();
  if (!q) return 0;
  const addr = address.toLowerCase();
  const display = (name ?? "").toLowerCase();
  const local = addr.split("@")[0] ?? "";

  let score = 0;

  if (addr.startsWith(q)) score += 100;
  else if (local.startsWith(q)) score += 80;
  else if (display.startsWith(q)) score += 90;
  else if (display.split(" ").some((part) => part.startsWith(q))) score += 70;
  else if (addr.includes(q)) score += 50;
  else if (display.includes(q)) score += 45;
  else if (isSubsequence(q, display)) score += 20;
  else if (isSubsequence(q, addr)) score += 15;

  return score * weight;
}

function isSubsequence(needle: string, haystack: string): boolean {
  if (needle.length === 0) return true;
  let index = 0;
  for (const ch of haystack) {
    if (ch === needle[index]) index += 1;
    if (index === needle.length) return true;
  }
  return false;
}

/**
 * Full autocomplete for the composer. Recency and frequency act as tie-breakers
 * so the address you mail most often is the first suggestion for its initial.
 */
export function suggestAddresses(
  query: string,
  contacts: MailContact[],
  options: { limit?: number; now?: number; includeRecent?: boolean } = {},
): AddressSuggestion[] {
  const limit = options.limit ?? 8;
  const now = options.now ?? Date.now();
  const q = query.trim();
  const out: AddressSuggestion[] = [];
  const seen = new Set<string>();

  for (const contact of contacts) {
    if (contact.isSelf && !q) continue;
    const weight = contact.saved ? 1.4 : contact.pinned ? 1.3 : 1;
    let score = scoreAddress(q, contact.address, contact.name, weight);

    if (score === 0 && q.length === 0) {
      // Empty query: show the most recently used.
      const ageDays = (now - contact.lastInteractionAt) / 86400000;
      score = Math.max(0, 40 - ageDays) + Math.min(20, contact.received + contact.sent);
    } else if (score > 0) {
      const ageDays = (now - contact.lastInteractionAt) / 86400000;
      score += Math.max(0, 15 - ageDays);
      score += Math.min(15, (contact.received + contact.sent) / 2);
    }

    if (score <= 0) continue;
    const total = contact.received + contact.sent;
    out.push({
      kind: contact.saved ? "contact" : "recent-address",
      value: contact.name ? `${contact.name} <${contact.address}>` : contact.address,
      label: contact.name ?? contact.address,
      detail: total > 0
        ? `${contact.organisation} — ${total} message${total === 1 ? "" : "s"}`
        : contact.organisation,
      score,
      address: contact.address,
      contactName: contact.name,
    });
    seen.add(contact.address);
  }

  if (options.includeRecent !== false) {
    for (const contact of contacts) {
      if (seen.has(contact.address)) continue;
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contact.address)) continue;
      out.push({
        kind: "recent-address",
        value: contact.address,
        label: contact.address,
        detail: contact.organisation,
        score: 1,
        address: contact.address,
        contactName: contact.name,
      });
    }
  }

  // If the query already looks like a complete address, offer it as-is.
  if (/^[^\s@<>,]+@[^\s@<>]+$/.test(q) && !seen.has(q.toLowerCase())) {
    out.push({
      kind: "new-address",
      value: q,
      label: q,
      detail: "New address — press Enter to add it",
      score: 500,
      address: q.toLowerCase(),
      contactName: null,
    });
  }

  // Organisation suggestions when the query looks like a bare domain word.
  const orgs = new Set(contacts.map((c) => c.organisation));
  for (const org of orgs) {
    if (!org || org === "unknown") continue;
    if (org.startsWith(q.toLowerCase()) && q.length >= 3) {
      out.push({
        kind: "organisation",
        value: `@${org}`,
        label: `@${org}`,
        detail: "Everyone at this organisation you have written to",
        score: 40,
      });
    }
  }

  out.sort((a, b) => b.score - a.score);
  return out.slice(0, limit);
}

/** Expands an `@domain` suggestion into the matching addresses. */
export function expandOrganisation(organisation: string, contacts: MailContact[]): MailContact[] {
  const wanted = organisation.replace(/^@/, "").toLowerCase();
  return contacts
    .filter((c) => c.organisation === wanted && !c.isSelf)
    .sort(compareContacts);
}

/* ------------------------------------------------------------------------- */
/* Recipient token parsing                                                    */
/* ------------------------------------------------------------------------- */

export interface RecipientToken {
  /** The raw text the user typed for this chip. */
  raw: string;
  /** A parsed address when the token is complete. */
  address: MailAddress | null;
  /** False while the token is still being typed or is invalid. */
  valid: boolean;
  /** Message for the inline error. */
  problem: string | null;
}

/**
 * Splits a composer input into chips. Commas, semicolons, `<`, `>` and newlines
 * all close a token, because mail clients have to accept whatever the user
 * pasted in.
 */
export function parseRecipientTokens(input: string): RecipientToken[] {
  const tokens: RecipientToken[] = [];
  let current = "";

  const flush = () => {
    const raw = current.trim();
    current = "";
    if (!raw) return;
    tokens.push(classifyToken(raw));
  };

  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i];
    // `<` and `>` are part of the token, NOT separators: `Name <addr@x>` must
    // survive intact so classifyToken can split the display name from the
    // address. The old branch listed `<` as a separator but then `continue`d
    // without appending it, which silently deleted the `<` and made every
    // pasted name-addr chip fail validation.
    if (ch === "," || ch === ";" || ch === "\n" || ch === "\r") {
      flush();
      continue;
    }
    if (ch === ">") {
      current += ch;
      flush();
      continue;
    }
    current += ch;
  }
  flush();

  // The final token is still open while the user types.
  if (current.trim().length > 0) tokens.push(classifyToken(current.trim()));
  return tokens;
}

function classifyToken(raw: string): RecipientToken {
  const angle = /^(.*?)<([^<>]+)>$/.exec(raw);
  const addressPart = angle ? angle[2].trim() : raw.trim();
  const namePart = angle ? angle[1].trim().replace(/^"|"$/g, "") : null;

  if (addressPart.length === 0) {
    return { raw, address: null, valid: false, problem: "No address" };
  }
  if (!addressPart.includes("@")) {
    return { raw, address: null, valid: false, problem: "Needs an @ and a domain" };
  }
  const [local, domain] = addressPart.split("@");
  if (!local || !domain || !domain.includes(".")) {
    return { raw, address: null, valid: false, problem: "That address is not complete yet" };
  }
  if (/\s/.test(addressPart)) {
    return { raw, address: null, valid: false, problem: "An address cannot contain spaces" };
  }

  return {
    raw,
    address: {
      address: addressPart.toLowerCase(),
      rawAddress: addressPart,
      name: namePart && namePart.length > 0 ? namePart : null,
      domain: domain.toLowerCase(),
    },
    valid: true,
    problem: null,
  };
}

/** Serialises parsed tokens back into a `To:` header value. */
export function tokensToHeaderValue(tokens: RecipientToken[]): string {
  return tokens
    .filter((t) => t.valid && t.address)
    .map((t) => (t.address!.name ? `${t.address!.name} <${t.address!.address}>` : t.address!.address))
    .join(", ");
}

/** Case-insensitive duplicate detection, so the composer can refuse them. */
export function findDuplicateRecipients(tokens: RecipientToken[]): Array<{ address: string; count: number }> {
  const counts = new Map<string, number>();
  for (const token of tokens) {
    if (!token.valid || !token.address) continue;
    counts.set(token.address.address, (counts.get(token.address.address) ?? 0) + 1);
  }
  return Array.from(counts.entries())
    .filter(([, count]) => count > 1)
    .map(([address, count]) => ({ address, count }));
}

/** Adds a contact chip, keeping the input string in sync. */
export function appendRecipient(input: string, suggestion: AddressSuggestion): string {
  const needsComma = input.length > 0 && !/[\s,;]$/.test(input);
  const addition = suggestion.value;
  return `${input}${needsComma ? ", " : ""}${addition} `;
}

/* ------------------------------------------------------------------------- */
/* Sender summaries                                                           */
/* ------------------------------------------------------------------------- */

/** One-line description of a correspondent for the reader pane header. */
export function describeCorrespondent(contact: MailContact | undefined, fallback: MailAddress, now = Date.now()): string {
  if (!contact || contact.isSelf) {
    return fallback.name ? formatAddress(fallback) : fallback.address;
  }
  const parts: string[] = [formatAddress({ ...fallback, name: contact.name ?? fallback.name })];
  if (contact.organisation && contact.organisation !== "unknown") parts.push(contact.organisation);
  const ageDays = Math.floor((now - contact.lastInteractionAt) / 86400000);
  if (ageDays === 0) parts.push("last message today");
  else if (ageDays === 1) parts.push("last message yesterday");
  else if (ageDays < 30) parts.push(`last message ${ageDays} days ago`);
  else parts.push(`last message ${Math.round(ageDays / 30)} months ago`);
  parts.push(`${contact.received} received / ${contact.sent} sent`);
  return parts.join(" · ");
}

/** Contacts that have gone quiet, for the "follow up" nudge list. */
export function dormantContacts(contacts: MailContact[], days = 60, now = Date.now()): MailContact[] {
  const cutoff = now - days * 86400000;
  return contacts
    .filter((c) => !c.isSelf && c.received > 0 && c.lastInteractionAt < cutoff)
    .sort((a, b) => a.lastInteractionAt - b.lastInteractionAt);
}

/** Contacts you write to far more than they write back — reply-rate outliers. */
export function imbalanceOutliers(contacts: MailContact[]): MailContact[] {
  return contacts
    .filter((c) => !c.isSelf && c.sent >= 3 && c.sent / Math.max(1, c.received) >= 3)
    .sort((a, b) => b.sent / Math.max(1, b.received) - a.sent / Math.max(1, a.received));
}
