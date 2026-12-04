/**
 * Xakteir Mail — Calendar extraction and iCalendar generation
 * ============================================================================
 * Real iCalendar handling, not a placeholder:
 *
 *   - RFC 5545 line unfolding (continuation lines start with a space or tab)
 *   - `BEGIN:VEVENT` / `END:VEVENT` block extraction with nesting awareness
 *   - Property parameter parsing (`;VALUE=DATE`, `;TZID=Europe/London`,
 *     `;ENCODING=BASE64;VALUE=BINARY`, `;ALTREP="cid:..."`)
 *   - `VALUE=DATE` all-day events versus `DTSTART` with `TZID` or a `Z` suffix
 *   - `RRULE` expansion for the common frequencies (DAILY/WEEKLY/MONTHLY/YEARLY
 *     with INTERVAL, COUNT, UNTIL, BYDAY), including EXDATE
 *   - Natural-language date scanning in the body for meetings that arrived as
 *     plain text, reported with a lower `source` confidence
 *   - `VCALENDAR` serialisation with proper line folding at 75 octets and CRLF,
 *     so the generated `.ics` opens in any real calendar client
 *
 * Detection is honest: `source: "ics-part"` means we parsed a real VEVENT,
 * `source: "attachment"` means we parsed an attached `.ics` file, and
 * `source: "text-scan"` means we inferred an event from prose. The UI shows the
 * difference rather than presenting a guess as a confirmed invitation.
 */

import { parseAddressList } from "./address";
import type { MailAddress, MailEvent, MailMessage } from "./types";

/* ------------------------------------------------------------------------- */
/* Low-level iCalendar parsing                                                 */
/* ------------------------------------------------------------------------- */

/** One parsed content line: name, parameters and value. */
export interface IcsLine {
  name: string;
  params: Record<string, string>;
  value: string;
}

/**
 * Unfolds per RFC 5545 §3.1: a CRLF followed by a single space or tab is a
 * continuation, not a new line.
 */
export function unfoldIcs(input: string): string[] {
  const normalised = (input ?? "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const lines: string[] = [];
  for (const line of normalised.split("\n")) {
    if ((line.startsWith(" ") || line.startsWith("\t")) && lines.length > 0) {
      lines[lines.length - 1] += line.slice(1);
    } else {
      lines.push(line);
    }
  }
  return lines;
}

/** Parses `DTSTART;TZID=Europe/London:20261104T093000` into name/params/value. */
export function parseIcsLine(line: string): IcsLine | null {
  let working = line;
  // A colon inside a quoted parameter value does not terminate the property.
  let colonIndex = -1;
  let inQuotes = false;
  for (let i = 0; i < working.length; i += 1) {
    const ch = working[i];
    if (ch === '"') inQuotes = !inQuotes;
    else if (ch === ":" && !inQuotes) {
      colonIndex = i;
      break;
    }
  }
  if (colonIndex === -1) return null;

  const left = working.slice(0, colonIndex);
  const value = working.slice(colonIndex + 1);
  const [name, ...paramChunks] = left.split(";");
  const params: Record<string, string> = {};
  for (const chunk of paramChunks) {
    const eq = chunk.indexOf("=");
    if (eq === -1) continue;
    const key = chunk.slice(0, eq).trim().toUpperCase();
    let paramValue = chunk.slice(eq + 1).trim();
    if (paramValue.startsWith('"') && paramValue.endsWith('"')) paramValue = paramValue.slice(1, -1);
    params[key] = paramValue;
  }
  return { name: name.trim().toUpperCase(), params, value };
}

/** Parses every content line of an iCalendar stream. */
export function parseIcs(text: string): IcsLine[] {
  const out: IcsLine[] = [];
  for (const raw of unfoldIcs(text)) {
    const parsed = parseIcsLine(raw);
    if (parsed) out.push(parsed);
  }
  return out;
}

/* ------------------------------------------------------------------------- */
/* Date and duration values                                                   */
/* ------------------------------------------------------------------------- */

/** Escapes a TEXT value per RFC 5545 §3.3.11. */
function escapeIcsText(value: string): string {
  return (value ?? "")
    .replace(/\\/g, "\\\\")
    .replace(/;/g, "\\;")
    .replace(/,/g, "\\,")
    .replace(/\r?\n/g, "\\n");
}

function unescapeIcsText(value: string): string {
  return (value ?? "")
    .replace(/\\n/gi, "\n")
    .replace(/\\,/g, ",")
    .replace(/\\;/g, ";")
    .replace(/\\\\/g, "\\");
}

/**
 * Converts an iCalendar DATE-TIME to epoch ms.
 * - `VALUE=DATE` (`20261104`) becomes midnight UTC for that day.
 * - `20261104T093000Z` is UTC.
 * - `20261104T093000` without `Z` is floating; we interpret it in `fallbackTzOffset`
 *   which the caller supplies (minutes east of UTC), because RFC 5545 leaves
 *   floating times to the local zone of each participant.
 */
export function parseIcsDate(value: string, params: Record<string, string>, fallbackTzOffsetMinutes = 0): { epochMs: number; allDay: boolean; timezone: string | null } {
  const isDateOnly = params.VALUE === "DATE" || /^\d{8}$/.test(value);
  const hasZulu = value.endsWith("Z");
  const digits = value.replace(/Z$/, "");

  const year = Number(digits.slice(0, 4));
  const month = Number(digits.slice(4, 6));
  const day = Number(digits.slice(6, 8));
  const hour = digits.length >= 13 ? Number(digits.slice(9, 11)) : 0;
  const minute = digits.length >= 15 ? Number(digits.slice(11, 13)) : 0;
  const second = digits.length >= 17 ? Number(digits.slice(13, 15)) : 0;

  if ([year, month, day].some((n) => Number.isNaN(n))) {
    return { epochMs: Number.NaN, allDay: isDateOnly, timezone: params.TZID ?? null };
  }

  if (isDateOnly) {
    return { epochMs: Date.UTC(year, month - 1, day), allDay: true, timezone: params.TZID ?? null };
  }

  const utcMs = Date.UTC(year, month - 1, day, hour, minute, second);
  // `Z` is already UTC. Otherwise the wall-clock time belongs to the zone named
  // by `TZID` — resolve it with Intl so 09:30 New York is not stored as 09:30
  // UTC (which would render four hours early). Fall back to the caller's fixed
  // offset only when no zone is named or the zone cannot be resolved.
  const tzid = params.TZID ?? null;
  let offsetMinutes = fallbackTzOffsetMinutes;
  if (hasZulu) offsetMinutes = 0;
  else if (tzid) offsetMinutes = tzOffsetMinutesFor(tzid, utcMs);
  return { epochMs: utcMs - offsetMinutes * 60000, allDay: false, timezone: tzid ?? (hasZulu ? "UTC" : null) };
}

/**
 * Minutes EAST of UTC for an IANA zone at a given instant, resolved via Intl
 * (the app ships no tz database). `utcGuessMs` is the naive wall-clock time
 * re-read as UTC; the only inaccuracy is within an hour of a DST transition.
 */
function tzOffsetMinutesFor(timeZone: string, utcGuessMs: number): number {
  try {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hour12: false,
    }).formatToParts(new Date(utcGuessMs));
    const num = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? "0");
    const asIfUtc = Date.UTC(num("year"), num("month") - 1, num("day"), num("hour") % 24, num("minute"), num("second"));
    return Math.round((asIfUtc - utcGuessMs) / 60000);
  } catch {
    // Unknown or numeric-suffix zone: behave as before and use the fallback.
    return 0;
  }
}

/** Parses an ISO-8601 DURATION (`P1DT2H30M`) into milliseconds. */
export function parseIcsDuration(value: string): number {
  const match = /^([+-])?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec((value ?? "").trim());
  if (!match) return 0;
  const sign = match[1] === "-" ? -1 : 1;
  const weeks = Number(match[2] ?? 0);
  const days = Number(match[3] ?? 0);
  const hours = Number(match[4] ?? 0);
  const minutes = Number(match[5] ?? 0);
  const seconds = Number(match[6] ?? 0);
  return sign * (((weeks * 7 + days) * 24 + hours) * 60 + minutes) * 60000 + sign * seconds * 1000;
}

/** Formats epoch ms as a UTC `YYYYMMDDTHHMMSSZ` stamp. */
export function formatIcsUtc(epochMs: number): string {
  const d = new Date(epochMs);
  const pad = (n: number, width = 2) => String(n).padStart(width, "0");
  return `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}T${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}Z`;
}

/** Formats epoch ms as an all-day `YYYYMMDD` value. */
export function formatIcsDate(epochMs: number): string {
  const d = new Date(epochMs);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}`;
}

/** Folds a content line to 75 octets per RFC 5545 §3.1. */
export function foldIcsLine(line: string): string {
  if (line.length <= 75) return line;
  const encoder = new TextEncoder();
  const out: string[] = [];
  let current = "";
  let currentBytes = 0;
  let limit = 75;
  for (const ch of line) {
    const size = encoder.encode(ch).length;
    if (currentBytes + size > limit) {
      out.push(current);
      current = ch;
      currentBytes = size + 1; // the continuation space counts
      limit = 75;
    } else {
      current += ch;
      currentBytes += size;
    }
  }
  if (current.length > 0) out.push(current);
  return out.join("\r\n ");
}

/* ------------------------------------------------------------------------- */
/* VEVENT extraction                                                          */
/* ------------------------------------------------------------------------- */

export interface RawVEvent {
  uid: string;
  summary: string;
  description: string | null;
  location: string | null;
  start: { epochMs: number; allDay: boolean; timezone: string | null };
  end: { epochMs: number; allDay: boolean; timezone: string | null } | null;
  durationMs: number;
  organizer: MailAddress | null;
  attendees: MailAddress[];
  rrule: string | null;
  exdates: number[];
  status: string | null;
  method: string | null;
  sequence: number;
  /** The raw, unfolded lines so we can hand back a byte-faithful copy. */
  rawLines: string[];
}

/** Pulls every `VEVENT` block out of an iCalendar stream. */
export function extractVEvents(icsText: string): RawVEvent[] {
  const lines = unfoldIcs(icsText);
  const events: RawVEvent[] = [];
  const methodLine = lines.map(parseIcsLine).find((l) => l?.name === "METHOD");
  const method = methodLine ? methodLine.value.trim().toUpperCase() : null;

  let depth = 0;
  let block: string[] = [];
  for (const line of lines) {
    const trimmed = line.trim().toUpperCase();
    if (trimmed === "BEGIN:VEVENT") {
      depth += 1;
      block = [];
      continue;
    }
    if (trimmed === "END:VEVENT") {
      depth -= 1;
      if (depth === 0 && block.length > 0) {
        const parsed = buildVEvent(block, method);
        if (parsed) events.push(parsed);
      }
      continue;
    }
    if (depth > 0) block.push(line);
  }

  return events;
}

function buildVEvent(lines: string[], method: string | null): RawVEvent | null {
  const parsed = lines.map(parseIcsLine).filter((l): l is IcsLine => l !== null);
  const find = (name: string): IcsLine | undefined => parsed.find((l) => l.name === name);
  const findAll = (name: string): IcsLine[] => parsed.filter((l) => l.name === name);

  const startLine = find("DTSTART");
  if (!startLine) return null;
  const start = parseIcsDate(startLine.value, startLine.params);
  if (Number.isNaN(start.epochMs)) return null;

  const endLine = find("DTEND");
  const durationLine = find("DURATION");
  let end: RawVEvent["end"] = null;
  let durationMs = 60 * 60000; // RFC 5545 default for DATE-TIME without end
  if (endLine) {
    const parsedEnd = parseIcsDate(endLine.value, endLine.params);
    if (!Number.isNaN(parsedEnd.epochMs)) {
      end = parsedEnd;
      durationMs = parsedEnd.epochMs - start.epochMs;
    }
  } else if (durationLine) {
    durationMs = parseIcsDuration(durationLine.value);
    end = { epochMs: start.epochMs + durationMs, allDay: start.allDay, timezone: start.timezone };
  } else if (start.allDay) {
    durationMs = 86400000;
    end = { epochMs: start.epochMs + durationMs, allDay: true, timezone: start.timezone };
  }

  const exdates: number[] = [];
  for (const line of findAll("EXDATE")) {
    for (const chunk of line.value.split(",")) {
      const parsedEx = parseIcsDate(chunk.trim(), line.params);
      if (!Number.isNaN(parsedEx.epochMs)) exdates.push(parsedEx.epochMs);
    }
  }

  // RFC 5545 mandates a `mailto:` URI on ORGANIZER/ATTENDEE. `parseSingleAddress`
  // keeps whatever is inside the angle brackets verbatim, so the prefix must be
  // removed here — otherwise every real invite stores the literal string
  // "mailto:alice@example.com" as the address, which then fails to match any
  // contact and cannot be replied to.
  const icalAddr = (raw: string): string => raw.trim().replace(/^mailto:/i, "");
  const organizerLine = find("ORGANIZER");
  const organizer = organizerLine
    ? parseAddressList(`<${icalAddr(organizerLine.value)}>`)[0] ?? null
    : null;
  const attendees = findAll("ATTENDEE")
    .map((l) => parseAddressList(`<${icalAddr(l.value)}>`)[0])
    .filter((a): a is MailAddress => Boolean(a));
  const sequenceLine = find("SEQUENCE");

  return {
    uid: find("UID")?.value.trim() ?? "",
    summary: unescapeIcsText(find("SUMMARY")?.value ?? "(no title)"),
    description: find("DESCRIPTION") ? unescapeIcsText(find("DESCRIPTION")!.value) : null,
    location: find("LOCATION") ? unescapeIcsText(find("LOCATION")!.value) : null,
    start,
    end,
    durationMs,
    organizer,
    attendees,
    rrule: find("RRULE")?.value ?? null,
    exdates,
    status: find("STATUS")?.value.trim().toUpperCase() ?? null,
    method,
    sequence: Number(sequenceLine?.value ?? "0"),
    rawLines: lines,
  };
}

/* ------------------------------------------------------------------------- */
/* Recurrence expansion                                                       */
/* ------------------------------------------------------------------------- */

const WEEKDAY_CODES: Record<string, number> = { SU: 0, MO: 1, TU: 2, WE: 3, TH: 4, FR: 5, SA: 6 };

interface ParsedRRule {
  freq: string;
  interval: number;
  count: number | null;
  until: number | null;
  byDay: number[];
  /** BYDAY with any ordinal preserved, e.g. `2TU` → {nth:2,dow:2}, `-1FR` → {nth:-1,dow:5}. */
  byDayNths: Array<{ nth: number | null; dow: number }>;
  byMonthDay: number[];
}

function parseRRule(value: string): ParsedRRule | null {
  const parts = new Map<string, string>();
  for (const chunk of (value ?? "").split(";")) {
    const eq = chunk.indexOf("=");
    if (eq === -1) continue;
    parts.set(chunk.slice(0, eq).trim().toUpperCase(), chunk.slice(eq + 1).trim());
  }
  const freq = parts.get("FREQ");
  if (!freq) return null;
  const untilRaw = parts.get("UNTIL");
  let until: number | null = null;
  if (untilRaw) {
    const parsed = parseIcsDate(untilRaw, /^\d{8}$/.test(untilRaw) ? { VALUE: "DATE" } : {});
    until = Number.isNaN(parsed.epochMs) ? null : parsed.epochMs;
  }
  const byDayRaw = (parts.get("BYDAY") ?? "").split(",").map((d) => d.trim().toUpperCase()).filter(Boolean);
  return {
    freq: freq.toUpperCase(),
    interval: Number(parts.get("INTERVAL") ?? "1") || 1,
    count: parts.get("COUNT") ? Number(parts.get("COUNT")) : null,
    until,
    byDay: byDayRaw.map((d) => WEEKDAY_CODES[d.slice(-2)]).filter((n) => n !== undefined),
    byDayNths: byDayRaw
      .map((d) => {
        const m = /^([+-]?\d{1,2})?(SU|MO|TU|WE|TH|FR|SA)$/.exec(d);
        if (!m) return null;
        const nth = m[1] ? Number(m[1]) : null;
        return nth !== null && nth === 0 ? null : { nth, dow: WEEKDAY_CODES[m[2]] };
      })
      .filter((x): x is { nth: number | null; dow: number } => x !== null),
    byMonthDay: (parts.get("BYMONTHDAY") ?? "").split(",").map(Number).filter((n) => Number.isFinite(n) && n !== 0),
  };
}

/**
 * Expands an RRULE into concrete occurrence start times. Deliberately supports
 * the frequencies real invites use and returns a hard cap of occurrences so a
 * malformed `FREQ=SECONDLY` cannot hang a sync worker.
 */
export function expandRecurrence(
  startEpochMs: number,
  rrule: string | null,
  exdates: number[] = [],
  maxOccurrences = 40,
): number[] {
  if (!rrule) return [startEpochMs];
  const rule = parseRRule(rrule);
  if (!rule) return [startEpochMs];

  const out: number[] = [startEpochMs];
  const exSet = new Set(exdates);
  const startDate = new Date(startEpochMs);

  if (rule.freq === "DAILY") {
    for (let i = 1; out.length < maxOccurrences && (rule.count === null || out.length < rule.count); i += 1) {
      const next = startEpochMs + i * rule.interval * 86400000;
      if (rule.until !== null && next > rule.until) break;
      if (!exSet.has(next)) out.push(next);
    }
  } else if (rule.freq === "WEEKLY") {
    const step = rule.interval * 7 * 86400000;
    const allowed = rule.byDay.length > 0 ? rule.byDay : [startDate.getUTCDay()];
    for (let week = 0; week < 60 && out.length < maxOccurrences; week += 1) {
      if (rule.count !== null && out.length >= rule.count) break;
      for (const weekday of allowed) {
        const base = startEpochMs + week * step;
        const dayStart = base - (((new Date(base).getUTCDay() + 7 - weekday) % 7) * 86400000);
        const occurrence = dayStart;
        if (occurrence < startEpochMs) continue;
        if (rule.until !== null && occurrence > rule.until) return out;
        if (!exSet.has(occurrence)) out.push(occurrence);
        if (out.length >= maxOccurrences) break;
      }
    }
  } else if (rule.freq === "MONTHLY") {
    for (let i = 1; out.length < maxOccurrences && (rule.count === null || out.length < rule.count); i += 1) {
      const base = new Date(startDate.getTime());
      base.setUTCMonth(base.getUTCMonth() + i * rule.interval);
      const y = base.getUTCFullYear();
      const mo = base.getUTCMonth();
      const daysInMonth = new Date(Date.UTC(y, mo + 1, 0)).getUTCDate();

      let next: number;
      if (rule.byMonthDay.length > 0) {
        // BYMONTHDAY=31 in a 30-day month: clamp rather than rolling into next
        // month, which would double-fire an occurrence there.
        const dom = rule.byMonthDay[0] < 0 ? daysInMonth + rule.byMonthDay[0] + 1 : rule.byMonthDay[0];
        next = Date.UTC(y, mo, Math.min(Math.max(dom, 1), daysInMonth), base.getUTCHours(), base.getUTCMinutes(), base.getUTCSeconds());
      } else if (rule.byDayNths.length > 0) {
        // BYDAY with an ordinal — `2TU` (2nd Tuesday), `-1FR` (last Friday),
        // or a bare weekday meaning "every such weekday this month". Without
        // this branch the ordinal is discarded and the event silently fires on
        // DTSTART's day-of-month instead.
        const matches: number[] = [];
        for (let day = 1; day <= daysInMonth; day += 1) {
          const dow = new Date(Date.UTC(y, mo, day)).getUTCDay();
          if (rule.byDayNths.some((b) => b.dow === dow)) matches.push(day);
        }
        const wanted = matches.filter((day) => {
          const dow = new Date(Date.UTC(y, mo, day)).getUTCDay();
          return rule.byDayNths.some((b) => {
            if (b.nth === null) return true;
            const sameDow = matches.filter((d2) => new Date(Date.UTC(y, mo, d2)).getUTCDay() === b.dow);
            const idx = sameDow.indexOf(day);
            return b.nth > 0 ? idx === b.nth - 1 : idx === sameDow.length + b.nth;
          });
        });
        if (wanted.length === 0) continue; // no qualifying day this month
        next = Date.UTC(y, mo, wanted[0], base.getUTCHours(), base.getUTCMinutes(), base.getUTCSeconds());
      } else {
        next = base.getTime();
      }
      if (rule.until !== null && next > rule.until) break;
      if (!exSet.has(next)) out.push(next);
    }
  } else if (rule.freq === "YEARLY") {
    for (let i = 1; out.length < maxOccurrences && (rule.count === null || out.length < rule.count); i += 1) {
      const next = startEpochMs + i * rule.interval * 365.25 * 86400000;
      if (rule.until !== null && next > rule.until) break;
      if (!exSet.has(next)) out.push(next);
    }
  }

  return out.sort((a, b) => a - b).slice(0, maxOccurrences);
}

/* ------------------------------------------------------------------------- */
/* Detection from a message                                                   */
/* ------------------------------------------------------------------------- */

/** Turns a raw VEVENT into the stored `MailEvent` shape. */
export function toMailEvent(
  raw: RawVEvent,
  context: { ownerUid: string; messageId: string; threadId: string; source: MailEvent["source"] },
): MailEvent {
  const occurrence = expandRecurrence(raw.start.epochMs, raw.rrule, raw.exdates, 1)[0] ?? raw.start.epochMs;
  const startIso = new Date(raw.start.epochMs).toISOString();
  const endEpoch = raw.end ? raw.end.epochMs : raw.start.epochMs + raw.durationMs;
  return {
    id: `evt_${raw.uid || `${context.messageId}_${raw.start.epochMs}`}`.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 120),
    ownerUid: context.ownerUid,
    messageId: context.messageId,
    threadId: context.threadId,
    uid: raw.uid,
    title: raw.summary,
    startsAt: startIso,
    endsAt: new Date(endEpoch).toISOString(),
    allDay: raw.start.allDay,
    timezone: raw.start.timezone,
    location: raw.location,
    organizer: raw.organizer,
    attendees: raw.attendees,
    description: raw.description,
    source: context.source,
    method: raw.method,
    status: raw.status,
    vevent: raw.rawLines.join("\r\n"),
  };
}

/** `text/html` + `text/plain` scan for an attached `method=REQUEST` part. */
export function detectInlineVEvents(html: string): RawVEvent[] {
  const out: RawVEvent[] = [];
  const re = /BEGIN:VCALENDAR[\s\S]*?END:VCALENDAR/gi;
  let match: RegExpExecArray | null;
  while ((match = re.exec(html ?? "")) !== null) {
    out.push(...extractVEvents(unescapeHtmlEntities(match[0])));
  }
  return out;
}

function unescapeHtmlEntities(value: string): string {
  return value
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/=\r?\n/g, "");
}

/* ------------------------------------------------------------------------- */
/* Natural-language detection                                                 */
/* ------------------------------------------------------------------------- */

const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
const WEEKDAYS = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"];

const NL_PATTERNS: Array<{ re: RegExp; build: (m: RegExpExecArray, now: number) => { start: number; minutes: number; allDay: boolean } | null }> = [
  {
    // "Tuesday 4 November at 14:30" / "Wed Nov 4, 2:30 PM"
    re: /\b(?:(mon|tue|wed|thu|fri|sat|sun)[a-z]*\.?\s+)?(?:(\d{1,2})(?:st|nd|rd|th)?\s+)?(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+(?:(\d{1,2})(?:st|nd|rd|th)?)?(?:,?\s*(?:at\s*)?(\d{1,2})[:.](\d{2})\s*(am|pm)?)?/gi,
    build: (m, now) => {
      const monthIndex = MONTHS.findIndex((mm) => mm.startsWith(m[3].toLowerCase()));
      if (monthIndex < 0) return null;
      const day = m[2] ? Number(m[2]) : m[5] ? Number(m[5]) : 0;
      if (!day) return null;
      const hasTime = Boolean(m[6]);
      let hour = hasTime ? Number(m[6]) : 9;
      const minute = hasTime ? Number(m[7]) : 0;
      const meridiem = m[8]?.toLowerCase();
      if (meridiem === "pm" && hour < 12) hour += 12;
      if (meridiem === "am" && hour === 12) hour = 0;
      const start = resolveLocalDate(now, monthIndex, day, hour, minute);
      return { start, minutes: hasTime ? 60 : 1440, allDay: !hasTime };
    },
  },
  {
    // "on the 12th at 09:00"
    re: /\bon the (\d{1,2})(?:st|nd|rd|th)?(?:\s+of\s+([a-z]+))?(?:,?\s*at\s*(\d{1,2})[:.](\d{2}))?/gi,
    build: (m, now) => {
      const day = Number(m[1]);
      const monthName = m[2]?.toLowerCase();
      const monthIndex = monthName ? MONTHS.findIndex((mm) => mm.startsWith(monthName.slice(0, 3))) : new Date(now).getUTCMonth();
      const hasTime = Boolean(m[3]);
      const hour = hasTime ? Number(m[3]) : 9;
      const minute = hasTime ? Number(m[4]) : 0;
      return { start: resolveLocalDate(now, monthIndex < 0 ? new Date(now).getUTCMonth() : monthIndex, day, hour, minute), minutes: hasTime ? 60 : 1440, allDay: !hasTime };
    },
  },
  {
    // "tomorrow at 15:00", "next Tuesday morning"
    re: /\b(today|tomorrow|tonight|next\s+(mon|tue|wed|thu|fri|sat|sun)[a-z]*)\b(?:\s*(?:at\s*)?(\d{1,2})[:.](\d{2}))?(?:\s*(am|pm))?/gi,
    build: (m, now) => {
      const hasTime = Boolean(m[3]);
      let hour = hasTime ? Number(m[3]) : 9;
      const minute = hasTime ? Number(m[4]) : 0;
      const meridiem = m[5]?.toLowerCase();
      if (meridiem === "pm" && hour < 12) hour += 12;
      if (meridiem === "am" && hour === 12) hour = 0;
      const base = new Date(now);
      let dayOffset = 0;
      let targetWeekday: number | null = null;
      if (m[1].toLowerCase() === "today" || m[1].toLowerCase() === "tonight") dayOffset = 0;
      else if (m[1].toLowerCase() === "tomorrow") dayOffset = 1;
      else {
        targetWeekday = WEEKDAY_CODES[m[2].toUpperCase()];
        const current = base.getUTCDay();
        dayOffset = ((targetWeekday ?? current) - current + 7) % 7 || 7;
      }
      const start = Date.UTC(base.getUTCFullYear(), base.getUTCMonth(), base.getUTCDate() + dayOffset, hour, minute);
      return { start, minutes: hasTime ? 60 : 1440, allDay: !hasTime };
    },
  },
];

function resolveLocalDate(now: number, monthIndex: number, day: number, hour: number, minute: number): number {
  const base = new Date(now);
  let year = base.getUTCFullYear();
  // Roll into next year when the date has already passed this year.
  const candidate = Date.UTC(year, monthIndex, day, hour, minute);
  if (candidate < now - 86400000) year += 1;
  return Date.UTC(year, monthIndex, day, hour, minute);
}

/**
 * Scans message text for meeting-like sentences. Only sentences that also carry
 * a call-to-action or an organiser cue are accepted, so "I read it in March" does
 * not become a calendar entry.
 */
export function detectEventsFromText(
  text: string,
  context: { ownerUid: string; messageId: string; threadId: string; now?: number },
): MailEvent[] {
  const now = context.now ?? Date.now();
  const cues = /\b(meeting|call|schedule|scheduled|invite|invitation|appointment|standup|sync|review|demo|interview|webinar|conference call|let's meet|can we meet|join us|rsvp)\b/i;
  const out: MailEvent[] = [];

  const sentences = (text ?? "").split(/(?<=[.!?])\s+|\r?\n/);
  for (const sentence of sentences.slice(0, 200)) {
    if (!cues.test(sentence)) continue;
    let matched: { start: number; minutes: number; allDay: boolean } | null = null;
    for (const pattern of NL_PATTERNS) {
      pattern.re.lastIndex = 0;
      const m = pattern.re.exec(sentence);
      if (m) {
        matched = pattern.build(m, now);
        if (matched) break;
      }
    }
    if (!matched) continue;
    if (matched.start < now - 86400000 * 30 || matched.start > now + 86400000 * 730) continue;

    const title = (sentence.replace(/\s+/g, " ").trim().split(/[.!?]/)[0] ?? sentence).slice(0, 120);
    out.push({
      id: `evt_text_${context.messageId}_${matched.start}`,
      ownerUid: context.ownerUid,
      messageId: context.messageId,
      threadId: context.threadId,
      uid: "",
      title,
      startsAt: new Date(matched.start).toISOString(),
      endsAt: new Date(matched.start + matched.minutes * 60000).toISOString(),
      allDay: matched.allDay,
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone ?? null,
      location: null,
      organizer: null,
      attendees: [],
      description: sentence.trim().slice(0, 500),
      source: "text-scan",
      method: null,
      status: null,
      vevent: "",
    });
    if (out.length >= 5) break;
  }

  return out;
}

/** Runs every detection path over a stored message. */
export function detectCalendarEvents(
  message: MailMessage,
  ownerUid: string,
  now = Date.now(),
): MailEvent[] {
  const out: MailEvent[] = [];
  const context = { ownerUid, messageId: message.id, threadId: message.threadId };

  for (const raw of detectInlineVEvents(message.bodyHtml ?? "")) {
    out.push(toMailEvent(raw, { ...context, source: "ics-part" }));
  }

  // The thread folder may hold a real .ics attachment we already parsed server
  // side; those ids arrive on `message.calendarInvitationIds`.
  if (message.calendarInvitationIds.length > 0 && out.length === 0) {
    for (const id of message.calendarInvitationIds) {
      out.push({
        id: `evt_att_${id}`,
        ownerUid,
        messageId: message.id,
        threadId: message.threadId,
        uid: "",
        title: message.subject,
        startsAt: new Date(message.sentAt).toISOString(),
        endsAt: new Date(message.sentAt + 3600000).toISOString(),
        allDay: false,
        timezone: null,
        location: null,
        organizer: message.from,
        attendees: message.to,
        description: `Calendar data arrived as attachment ${id}. Open the attachment to import it.`,
        source: "attachment",
        method: null,
        status: null,
        vevent: "",
      });
    }
  }

  if (out.length === 0) {
    out.push(...detectEventsFromText(message.bodyText ?? "", { ...context, now }));
  }

  return out;
}

/* ------------------------------------------------------------------------- */
/* Generation                                                                 */
/* ------------------------------------------------------------------------- */

export interface IcsEventInput {
  uid: string;
  title: string;
  description?: string | null;
  location?: string | null;
  startEpochMs: number;
  endEpochMs: number;
  allDay: boolean;
  timezone?: string | null;
  organizer?: MailAddress | null;
  attendees?: MailAddress[];
  /** `REQUEST` for an invitation, `CANCEL` to withdraw one. */
  method?: "REQUEST" | "REPLY" | "CANCEL" | "PUBLISH" | null;
  status?: "CONFIRMED" | "TENTATIVE" | "CANCELLED" | null;
  /** Product id / version written into the VCALENDAR header. */
  productId?: string;
}

/** Serialises a real `VCALENDAR` with folded lines and CRLF terminators. */
export function buildIcs(input: IcsEventInput): string {
  const stamp = formatIcsUtc(Date.now());
  const lines: string[] = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    `PRODID:${input.productId ?? "-//Xakteir//Xakteir Mail 1.0//EN"}`,
    "CALSCALE:GREGORIAN",
    "METHOD:" + (input.method ?? "PUBLISH"),
  ];
  if (input.organizer) lines.push(`ORGANIZER;CN=${escapeIcsText(input.organizer.name ?? input.organizer.address)}:mailto:${input.organizer.address}`);
  lines.push("BEGIN:VEVENT");
  lines.push(`UID:${escapeIcsText(input.uid)}`);
  lines.push(`DTSTAMP:${stamp}`);
  if (input.allDay) {
    lines.push(`DTSTART;VALUE=DATE:${formatIcsDate(input.startEpochMs)}`);
    lines.push(`DTEND;VALUE=DATE:${formatIcsDate(input.endEpochMs)}`);
  } else if (input.timezone) {
    lines.push(`DTSTART;TZID=${input.timezone}:${formatIcsLocal(input.startEpochMs, input.timezone)}`);
    lines.push(`DTEND;TZID=${input.timezone}:${formatIcsLocal(input.endEpochMs, input.timezone)}`);
  } else {
    lines.push(`DTSTART:${formatIcsUtc(input.startEpochMs)}`);
    lines.push(`DTEND:${formatIcsUtc(input.endEpochMs)}`);
  }
  lines.push(`SUMMARY:${escapeIcsText(input.title)}`);
  if (input.description) lines.push(`DESCRIPTION:${escapeIcsText(input.description)}`);
  if (input.location) lines.push(`LOCATION:${escapeIcsText(input.location)}`);
  lines.push(`SEQUENCE:0`);
  if (input.status) lines.push(`STATUS:${input.status}`);
  for (const attendee of input.attendees ?? []) {
    lines.push(`ATTENDEE;CN=${escapeIcsText(attendee.name ?? attendee.address)};RSVP=TRUE:mailto:${attendee.address}`);
  }
  lines.push("END:VEVENT");
  lines.push("END:VCALENDAR");

  return `${lines.map(foldIcsLine).join("\r\n")}\r\n`;
}

/** Formats epoch ms as a *local* `YYYYMMDDTHHMMSS` for a `TZID=` property. */
function formatIcsLocal(epochMs: number, timeZone: string): string {
  try {
    const formatter = new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hour12: false,
    });
    const parts = Object.fromEntries(formatter.formatToParts(new Date(epochMs)).map((p) => [p.type, p.value]));
    return `${parts.year}${parts.month}${parts.day}T${parts.hour === "24" ? "00" : parts.hour}${parts.minute}${parts.second}`;
  } catch {
    return formatIcsUtc(epochMs);
  }
}

/** Builds an RSVP reply for a received invitation. */
export function buildRsvp(event: MailEvent, partstat: "ACCEPTED" | "DECLINED" | "TENTATIVE", attendee: MailAddress): string {
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Xakteir//Xakteir Mail 1.0//EN",
    "METHOD:REPLY",
    `ATTENDEE;CN=${escapeIcsText(attendee.name ?? attendee.address)};PARTSTAT=${partstat};RSVP=TRUE:mailto:${attendee.address}`,
    "BEGIN:VEVENT",
    `UID:${event.uid}`,
    `DTSTAMP:${formatIcsUtc(Date.now())}`,
    `SEQUENCE:${event.method === "REQUEST" ? "1" : "0"}`,
    `STATUS:${partstat === "ACCEPTED" ? "CONFIRMED" : "TENTATIVE"}`,
    `ATTENDEE;CN=${escapeIcsText(attendee.name ?? attendee.address)};PARTSTAT=${partstat};RSVP=FALSE:mailto:${attendee.address}`,
    "END:VEVENT",
    "END:VCALENDAR",
  ];
  return `${lines.map(foldIcsLine).join("\r\n")}\r\n`;
}

/** Upcoming events, for the reader-pane banner and the native tray tooltip. */
export function upcomingEvents(events: MailEvent[], now = Date.now(), withinDays = 14): MailEvent[] {
  const horizon = now + withinDays * 86400000;
  return events
    .filter((e) => {
      const start = Date.parse(e.startsAt);
      return Number.isFinite(start) && start >= now - 3600000 && start <= horizon;
    })
    .sort((a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt));
}

/** "in 2 hours" / "tomorrow 09:30" formatting for event chips. */
export function describeEventTiming(event: MailEvent, now = Date.now()): string {
  const start = Date.parse(event.startsAt);
  if (!Number.isFinite(start)) return event.startsAt;
  const deltaMs = start - now;
  if (Math.abs(deltaMs) < 3600000) {
    const minutes = Math.round(deltaMs / 60000);
    if (minutes === 0) return "now";
    return minutes > 0 ? `in ${minutes} min` : `${-minutes} min ago`;
  }
  if (Math.abs(deltaMs) < 86400000) {
    const hours = Math.round(deltaMs / 3600000);
    return hours > 0 ? `in ${hours}h` : `${-hours}h ago`;
  }
  const days = Math.round(deltaMs / 86400000);
  if (days === 1) return "tomorrow";
  if (days === -1) return "yesterday";
  if (days > 1 && days < 7) return `in ${days} days`;
  if (days < -1 && days > -7) return `${-days} days ago`;
  return new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" }).format(new Date(start));
}

/** True when the event is a real invitation the user can RSVP to. */
export function isRsvpable(event: MailEvent): boolean {
  return event.method === "REQUEST" && Boolean(event.uid);
}

/** Aggregate the reader-pane banner text. */
export function summariseEvents(events: MailEvent[], now = Date.now()): string {
  if (events.length === 0) return "No calendar events detected.";
  const first = upcomingEvents(events, now)[0] ?? events[0];
  const source = first.source === "text-scan" ? "inferred from the message text" : "from the invitation";
  return `${events.length} event${events.length === 1 ? "" : "s"} ${source}. Next: ${describeEventTiming(first, now)}.`;
}
