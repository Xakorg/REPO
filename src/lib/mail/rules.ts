/**
 * Xakteir Mail — Rules engine
 * ============================================================================
 * A real condition/action DSL persisted per account under
 * `users/{uid}/mail/rules`. Evaluation is deterministic and side-effect free:
 * `evaluateRules` returns the mutations that should be applied, and the caller
 * (web sync loop, `/api/mail/sync`, or the native engine) performs them. That
 * keeps behaviour identical on every surface and makes the engine testable.
 *
 * Condition grammar:
 *   field      one of RuleField, or `header.<name>` for a raw header lookup
 *   operator   the comparison to perform
 *   value      string | number | boolean | array (for in / notIn)
 *   negate     inverts this single condition
 *
 * Multiple conditions in a rule are ANDed. Multiple rules are evaluated in
 * `priority` order, then `createdAt` order; `stopProcessing` halts the chain.
 *
 * `matches()`, `applyRules()` and `describeRule()` are exported so the rules
 * editor can show a live, human-readable preview of what a draft rule will do.
 */

import { registrableDomain } from "./address";
import type {
  MailMessage,
  MailRule,
  RuleAction,
  RuleCondition,
  RuleField,
  RuleOperator,
} from "./types";

/* ------------------------------------------------------------------------- */
/* Field registry                                                             */
/* ------------------------------------------------------------------------- */

export interface FieldDescriptor {
  field: RuleField;
  label: string;
  /** Data type, drives which operators the editor offers. */
  type: "text" | "number" | "boolean" | "enumeration";
  operators: RuleOperator[];
  /** Suggestions shown in the editor dropdown. */
  suggestions?: string[];
}

const TEXT_OPS: RuleOperator[] = ["contains", "notContains", "equals", "notEquals", "startsWith", "endsWith", "matches", "exists", "notExists"];
const NUM_OPS: RuleOperator[] = ["gt", "gte", "lt", "lte", "equals", "notEquals", "exists"];
const ENUM_OPS: RuleOperator[] = ["in", "notIn", "equals", "notEquals"];

export const RULE_FIELDS: FieldDescriptor[] = [
  { field: "from.address", label: "Sender address", type: "text", operators: TEXT_OPS },
  { field: "from.name", label: "Sender name", type: "text", operators: TEXT_OPS },
  { field: "from.domain", label: "Sender domain", type: "text", operators: [...TEXT_OPS, "matches"] },
  { field: "to.address", label: "Recipient address", type: "text", operators: TEXT_OPS },
  { field: "cc.address", label: "Cc address", type: "text", operators: TEXT_OPS },
  { field: "subject", label: "Subject", type: "text", operators: TEXT_OPS },
  { field: "bodyText", label: "Body (plain text)", type: "text", operators: TEXT_OPS },
  { field: "bodyHtml", label: "Body (HTML)", type: "text", operators: TEXT_OPS },
  { field: "attachment.fileName", label: "Attachment name", type: "text", operators: TEXT_OPS },
  { field: "header.<any>", label: "Any raw header", type: "text", operators: TEXT_OPS, suggestions: ["List-Unsubscribe", "X-Mailer", "Precedence", "Reply-To"] },
  { field: "auth.spf", label: "SPF result", type: "enumeration", operators: ENUM_OPS, suggestions: ["pass", "fail", "softfail", "none", "neutral"] },
  { field: "auth.dkim", label: "DKIM result", type: "enumeration", operators: ENUM_OPS, suggestions: ["pass", "fail", "softfail", "none", "neutral"] },
  { field: "auth.dmarc", label: "DMARC result", type: "enumeration", operators: ENUM_OPS, suggestions: ["pass", "fail", "none"] },
  { field: "threatScore", label: "Threat score", type: "number", operators: NUM_OPS },
  { field: "priorityScore", label: "Priority score", type: "number", operators: NUM_OPS },
  { field: "sizeBytes", label: "Total size (bytes)", type: "number", operators: NUM_OPS },
  { field: "labelIds", label: "Applied label", type: "text", operators: TEXT_OPS },
];

const OPERATOR_LABELS: Record<RuleOperator, string> = {
  contains: "contains",
  notContains: "does not contain",
  equals: "is",
  notEquals: "is not",
  startsWith: "starts with",
  endsWith: "ends with",
  matches: "matches regex",
  in: "is one of",
  notIn: "is none of",
  gt: "is greater than",
  gte: "is at least",
  lt: "is less than",
  lte: "is at most",
  exists: "exists",
  notExists: "does not exist",
  isTrue: "is true",
  isFalse: "is false",
};

export function operatorLabel(op: RuleOperator): string {
  return OPERATOR_LABELS[op] ?? op;
}

export function fieldDescriptor(field: RuleField): FieldDescriptor | undefined {
  return RULE_FIELDS.find((f) => f.field === field);
}

/* ------------------------------------------------------------------------- */
/* Field extraction                                                           */
/* ------------------------------------------------------------------------- */

/** Every value a condition can compare against, as strings. */
export function extractFieldValues(message: MailMessage, field: RuleField, headers: Record<string, string> = {}): string[] {
  switch (field) {
    case "from.address":
      return [message.from.address];
    case "from.name":
      return [message.from.name ?? ""];
    case "from.domain":
      return [message.from.domain ?? registrableDomain(message.from.address)];
    case "to.address":
      return message.to.map((a) => a.address);
    case "cc.address":
      return message.cc.map((a) => a.address);
    case "subject":
      return [message.subject];
    case "bodyText":
      return [message.bodyText];
    case "bodyHtml":
      return [message.bodyHtml];
    case "attachment.fileName":
      return message.attachmentSummaries.map((a) => a.fileName);
    case "auth.spf":
      return [message.auth.spf];
    case "auth.dkim":
      return [message.auth.dkim];
    case "auth.dmarc":
      return [message.auth.dmarc];
    case "threatScore":
      return [String(message.threatScore)];
    case "priorityScore":
      return [String(message.priorityScore)];
    case "sizeBytes":
      return [String(estimateSizeBytes(message))];
    case "labelIds":
      return message.labels;
    default: {
      if (field.startsWith("header.")) {
        const name = field.slice("header.".length).toLowerCase();
        const value = headers[name];
        return value === undefined ? [] : [value];
      }
      return [];
    }
  }
}

/** RFC 5322 §3.6 quoted-printable estimate of the wire size. */
export function estimateSizeBytes(message: MailMessage): number {
  if (typeof message.rawSizeBytes === "number") return message.rawSizeBytes;
  const text = `${message.subject}\n${message.bodyText}`;
  // 3 bytes per char worst case after QP encoding, 4/3 for base64 bodies.
  return Math.ceil(new TextEncoder().encode(text).byteLength * 1.37)
    + (message.attachmentSummaries ?? []).reduce((sum, a) => sum + Math.ceil((a.sizeBytes * 4) / 3) + 512, 0);
}

/* ------------------------------------------------------------------------- */
/* Condition evaluation                                                       */
/* ------------------------------------------------------------------------- */

function toArray(value: RuleCondition["value"]): string[] {
  if (Array.isArray(value)) return value.map((v) => String(v));
  return [String(value)];
}

/** Evaluates one condition against a message. */
export function evaluateCondition(condition: RuleCondition, message: MailMessage, headers: Record<string, string> = {}): boolean {
  const raw = extractFieldValues(message, condition.field, headers);
  const hasValue = raw.length > 0 && raw.some((v) => v.trim().length > 0);

  const numericCompare = (actual: number): number | null => {
    const wanted = Number(condition.value);
    if (Number.isNaN(wanted) || Number.isNaN(actual)) return null;
    switch (condition.operator) {
      case "gt": return actual - wanted;
      case "gte": return actual - wanted;
      case "lt": return actual - wanted;
      case "lte": return actual - wanted;
      case "equals": return actual - wanted;
      case "notEquals": return actual - wanted;
      default: return null;
    }
  };

  let result: boolean;

  switch (condition.operator) {
    case "exists":
      result = hasValue;
      break;
    case "notExists":
      result = !hasValue;
      break;
    case "isTrue":
      result = raw.some((v) => v === "true" || v === "1");
      break;
    case "isFalse":
      result = raw.some((v) => v === "false" || v === "0");
      break;
    case "in":
      result = raw.some((v) => toArray(condition.value).some((c) => normalise(c) === normalise(v)));
      break;
    case "notIn":
      result = !raw.some((v) => toArray(condition.value).some((c) => normalise(c) === normalise(v)));
      break;
    case "matches": {
      const pattern = String(condition.value);
      try {
        const re = new RegExp(pattern, condition.caseSensitive ? "" : "i");
        result = raw.some((v) => re.test(v));
      } catch {
        result = false;
      }
      break;
    }
    case "contains":
      result = raw.some((v) => containsFold(v, String(condition.value), condition.caseSensitive));
      break;
    case "notContains":
      result = !raw.some((v) => containsFold(v, String(condition.value), condition.caseSensitive));
      break;
    case "equals":
      result = raw.some((v) => compareEquals(v, condition, message));
      break;
    case "notEquals":
      result = !raw.some((v) => compareEquals(v, condition, message));
      break;
    case "startsWith":
      result = raw.some((v) => fold(v, condition.caseSensitive).startsWith(fold(String(condition.value), condition.caseSensitive)));
      break;
    case "endsWith":
      result = raw.some((v) => fold(v, condition.caseSensitive).endsWith(fold(String(condition.value), condition.caseSensitive)));
      break;
    case "gt":
    case "gte":
    case "lt":
    case "lte": {
      const numericField = condition.field === "threatScore" || condition.field === "priorityScore" || condition.field === "sizeBytes";
      if (numericField) {
        const actual = Number(raw[0]);
        const diff = numericCompare(actual);
        if (diff === null) { result = false; break; }
        switch (condition.operator) {
          case "gt": result = diff > 0; break;
          case "gte": result = diff >= 0; break;
          case "lt": result = diff < 0; break;
          case "lte": result = diff <= 0; break;
          default: result = false;
        }
      } else {
        result = false;
      }
      break;
    }
    default:
      result = false;
  }

  return condition.negate ? !result : result;
}

function fold(value: string, caseSensitive: boolean): string {
  return caseSensitive ? value : value.toLowerCase();
}

function normalise(value: string): string {
  return value.trim().toLowerCase();
}

function containsFold(haystack: string, needle: string, caseSensitive: boolean): boolean {
  if (needle.length === 0) return true;
  return fold(haystack, caseSensitive).includes(fold(needle, caseSensitive));
}

function compareEquals(actual: string, condition: RuleCondition, message: MailMessage): boolean {
  const wanted = String(condition.value);
  if (condition.field === "from.domain") {
    return normalise(actual) === normalise(wanted)
      || normalise(registrableDomain(actual)) === normalise(registrableDomain(wanted));
  }
  if (condition.field === "to.address" || condition.field === "cc.address") {
    return normalise(actual) === normalise(wanted);
  }
  if (condition.field === "sizeBytes") {
    return Number(actual) === Number(wanted);
  }
  void message;
  return fold(actual, condition.caseSensitive) === fold(wanted, condition.caseSensitive);
}

/* ------------------------------------------------------------------------- */
/* Actions                                                                    */
/* ------------------------------------------------------------------------- */

/** A mutation the caller must apply. Deliberately typed, never executed here. */
export type RuleMutation =
  | { kind: "folder"; folder: string; messageId: string }
  | { kind: "addLabel"; labelId: string; messageId: string }
  | { kind: "removeLabel"; labelId: string; messageId: string }
  | { kind: "flag"; field: "isRead" | "isStarred" | "isPinned"; value: boolean; messageId: string }
  | { kind: "snooze"; durationMs: number; messageId: string }
  | { kind: "category"; category: string; messageId: string }
  | { kind: "forward"; address: string; messageId: string }
  | { kind: "reply"; templateId: string; messageId: string }
  | { kind: "blockSender"; address: string; messageId: string }
  | { kind: "notify"; messageId: string }
  | { kind: "delete"; messageId: string }
  | { kind: "spam"; spam: boolean; messageId: string }
  | { kind: "archive"; messageId: string };

const SNOOZE_PRESETS: Record<string, number> = {
  "1h": 3600000,
  "3h": 3 * 3600000,
  "tomorrow": 14 * 3600000,
  "next-week": 7 * 86400000,
  "weekend": 3 * 86400000,
};

const VALID_FOLDERS = new Set(["inbox", "sent", "drafts", "archive", "spam", "trash", "outbox", "snoozed", "scheduled"]);

/** Translates one action into the mutation it implies. */
export function translateAction(action: RuleAction, message: MailMessage, now = Date.now()): RuleMutation | null {
  const value = action.value;
  // `now` is accepted so the signature can grow time-aware actions later; the
  // snooze case deliberately emits a DURATION, not an absolute wake time.
  void now;
  switch (action.type) {
    case "moveToFolder": {
      const folder = String(value ?? "archive").toLowerCase();
      if (!VALID_FOLDERS.has(folder)) return null;
      return { kind: "folder", folder, messageId: message.id };
    }
    case "addLabel":
      return value ? { kind: "addLabel", labelId: String(value), messageId: message.id } : null;
    case "removeLabel":
      return value ? { kind: "removeLabel", labelId: String(value), messageId: message.id } : null;
    case "markRead":
      return { kind: "flag", field: "isRead", value: true, messageId: message.id };
    case "markUnread":
      return { kind: "flag", field: "isRead", value: false, messageId: message.id };
    case "star":
      return { kind: "flag", field: "isStarred", value: true, messageId: message.id };
    case "unstar":
      return { kind: "flag", field: "isStarred", value: false, messageId: message.id };
    case "pin":
      return { kind: "flag", field: "isPinned", value: true, messageId: message.id };
    case "snooze": {
      const raw = String(value ?? "3h");
      const preset = SNOOZE_PRESETS[raw];
      const asMinutes = /^(\d+)m(in)?$/.exec(raw);
      // `durationMs` is always a DURATION, never an absolute wake time. The
      // minutes form ("45m") must therefore be converted to ms like the presets
      // — returning `now + n*60000` here would make a consumer that computes
      // `snoozedUntil = now + durationMs` land in the 2050s, so the message
      // would never come back to the inbox.
      const duration = preset ?? (asMinutes ? Number(asMinutes[1]) * 60000 : Number(raw));
      return Number.isFinite(duration) && duration > 0
        ? { kind: "snooze", durationMs: duration, messageId: message.id }
        : null;
    }
    case "setCategory":
      return value ? { kind: "category", category: String(value), messageId: message.id } : null;
    case "forwardTo":
      return value ? { kind: "forward", address: String(value).toLowerCase(), messageId: message.id } : null;
    case "replyTemplate":
      return value ? { kind: "reply", templateId: String(value), messageId: message.id } : null;
    case "markSpam":
      return { kind: "spam", spam: true, messageId: message.id };
    case "neverSpam":
      return { kind: "spam", spam: false, messageId: message.id };
    case "archive":
      return { kind: "archive", messageId: message.id };
    case "delete":
      return { kind: "delete", messageId: message.id };
    case "blockSender":
      return value ? { kind: "blockSender", address: String(value).toLowerCase(), messageId: message.id } : null;
    case "notify":
      return { kind: "notify", messageId: message.id };
    default:
      return null;
  }
}

/* ------------------------------------------------------------------------- */
/* Rule evaluation                                                            */
/* ------------------------------------------------------------------------- */

export interface RuleEvaluation {
  /** Ids of the rules that matched, in evaluation order. */
  matchedRuleIds: string[];
  /** Mutations to apply, in order. */
  mutations: RuleMutation[];
  /** Per-rule trace, for the "why did this file there?" panel. */
  trace: Array<{
    ruleId: string;
    ruleName: string;
    matched: boolean;
    failedConditionIndex: number | null;
    mutations: RuleMutation[];
  }>;
}

/**
 * Evaluates all rules against a message. `inboundOnly` rules are skipped for
 * messages the user sent themselves.
 */
export function evaluateRules(
  message: MailMessage,
  rules: MailRule[],
  options: { headers?: Record<string, string>; now?: number; labelNames?: Map<string, string> } = {},
): RuleEvaluation {
  const now = options.now ?? Date.now();
  const isInbound = message.accountId !== "outbound" && message.from.address.length > 0;
  const ordered = [...rules].sort((a, b) => a.priority - b.priority || a.createdAt - b.createdAt);

  const trace: RuleEvaluation["trace"] = [];
  const mutations: RuleMutation[] = [];
  const matchedRuleIds: string[] = [];

  for (const rule of ordered) {
    if (!rule.enabled) {
      trace.push({ ruleId: rule.id, ruleName: rule.name, matched: false, failedConditionIndex: null, mutations: [] });
      continue;
    }
    if (rule.inboundOnly && !isInbound) {
      trace.push({ ruleId: rule.id, ruleName: rule.name, matched: false, failedConditionIndex: null, mutations: [] });
      continue;
    }

    let matched = true;
    let failedIndex: number | null = null;
    for (let i = 0; i < rule.conditions.length; i += 1) {
      if (!evaluateCondition(rule.conditions[i], message, options.headers)) {
        matched = false;
        failedIndex = i;
        break;
      }
    }

    if (matched) {
      const produced = rule.actions
        .map((action) => translateAction(action, message, now))
        .filter((m): m is RuleMutation => m !== null);
      mutations.push(...produced);
      matchedRuleIds.push(rule.id);
      trace.push({ ruleId: rule.id, ruleName: rule.name, matched: true, failedConditionIndex: null, mutations: produced });
      if (rule.stopProcessing) break;
    } else {
      trace.push({ ruleId: rule.id, ruleName: rule.name, matched: false, failedConditionIndex: failedIndex, mutations: [] });
    }
  }

  return { matchedRuleIds, mutations, trace };
}

/** Convenience: does this single rule match the message? */
export function matches(
  rule: Pick<MailRule, "conditions">,
  message: MailMessage,
  headers: Record<string, string> = {},
): boolean {
  return rule.conditions.every((c) => evaluateCondition(c, message, headers));
}

/* ------------------------------------------------------------------------- */
/* Rule authoring helpers                                                     */
/* ------------------------------------------------------------------------- */

let conditionCounter = 0;

export function makeCondition(partial: Partial<RuleCondition> = {}): RuleCondition {
  conditionCounter += 1;
  return {
    id: `cond_${Date.now().toString(36)}_${conditionCounter}`,
    field: partial.field ?? "from.address",
    operator: partial.operator ?? "contains",
    value: partial.value ?? "",
    caseSensitive: partial.caseSensitive ?? false,
    negate: partial.negate ?? false,
  };
}

let actionCounter = 0;

export function makeAction(partial: Partial<RuleAction> = {}): RuleAction {
  actionCounter += 1;
  return {
    id: `act_${Date.now().toString(36)}_${actionCounter}`,
    type: partial.type ?? "moveToFolder",
    value: partial.value ?? null,
  };
}

/** Validates a rule before saving; returns human-readable problems. */
export function validateRule(rule: Pick<MailRule, "name" | "conditions" | "actions">): string[] {
  const problems: string[] = [];
  if (!rule.name || rule.name.trim().length === 0) problems.push("Give the rule a name so you can find it later.");
  if (rule.conditions.length === 0) problems.push("Add at least one condition.");
  if (rule.actions.length === 0) problems.push("Add at least one action, otherwise the rule does nothing.");
  for (const condition of rule.conditions) {
    if (condition.operator === "matches") {
      try {
        // Constructing the expression is the validation step; an invalid
        // pattern throws and we report it rather than silently never matching.
        const probe = new RegExp(String(condition.value), condition.caseSensitive ? "" : "i");
        probe.test("");
      } catch {
        problems.push(`The "matches regex" condition on ${fieldDescriptor(condition.field)?.label ?? condition.field} needs a valid regular expression.`);
      }
    }
    const needsValue = !["exists", "notExists", "isTrue", "isFalse"].includes(condition.operator);
    if (needsValue && String(condition.value ?? "").trim().length === 0) {
      problems.push(`Condition on ${fieldDescriptor(condition.field)?.label ?? condition.field} needs a value.`);
    }
  }
  return problems;
}

/**
 * Human-readable summary of a rule, e.g.
 * "If sender address contains @acme.com then move to inbox, add label Receipts".
 */
export function describeRule(rule: Pick<MailRule, "conditions" | "actions">, labelNames?: Map<string, string>): string {
  const ifPart = rule.conditions
    .map((c) => {
      const descriptor = fieldDescriptor(c.field);
      const label = descriptor?.label ?? c.field;
      const value = Array.isArray(c.value) ? c.value.join(", ") : String(c.value);
      return `${c.negate ? "not " : ""}${label} ${operatorLabel(c.operator)}${["exists", "notExists", "isTrue", "isFalse"].includes(c.operator) ? "" : ` "${value}"`}`;
    })
    .join(" and ");

  const thenPart = rule.actions
    .map((a) => describeAction(a, labelNames))
    .filter(Boolean)
    .join(", ");

  return `If ${ifPart || "(no conditions)"} then ${thenPart || "(no actions)"}`;
}

export function describeAction(action: RuleAction, labelNames?: Map<string, string>): string {
  const value = action.value === null || action.value === undefined ? "" : String(action.value);
  switch (action.type) {
    case "moveToFolder": return `move to ${value}`;
    case "addLabel": return `label ${labelNames?.get(value) ?? value}`;
    case "removeLabel": return `remove label ${labelNames?.get(value) ?? value}`;
    case "markRead": return "mark as read";
    case "markUnread": return "mark as unread";
    case "star": return "star";
    case "unstar": return "unstar";
    case "pin": return "pin to top";
    case "snooze": return `snooze for ${value}`;
    case "forwardTo": return `forward to ${value}`;
    case "replyTemplate": return `reply with template ${value}`;
    case "setCategory": return `categorise as ${value}`;
    case "markSpam": return "mark as spam";
    case "neverSpam": return "never mark as spam";
    case "archive": return "archive";
    case "delete": return "delete";
    case "blockSender": return `block ${value}`;
    case "notify": return "notify me";
    default: return action.type;
  }
}

/**
 * Dry-runs every rule against a corpus and reports what would change. Powers
 * the "test rules against 500 messages" button in the rules editor, so a user
 * never has to save a rule to find out it was too broad.
 */
export function simulateRules(
  messages: MailMessage[],
  rules: MailRule[],
  options: { headersByMessage?: Map<string, Record<string, string>>; now?: number } = {},
): {
  messageId: string;
  ruleIds: string[];
  mutations: RuleMutation[];
}[] {
  const out: { messageId: string; ruleIds: string[]; mutations: RuleMutation[] }[] = [];
  for (const message of messages) {
    const headers = options.headersByMessage?.get(message.id) ?? {};
    const evaluation = evaluateRules(message, rules, { headers, now: options.now });
    if (evaluation.matchedRuleIds.length > 0) {
      out.push({ messageId: message.id, ruleIds: evaluation.matchedRuleIds, mutations: evaluation.mutations });
    }
  }
  return out;
}

/** Counts how many messages each rule would affect, for the rules list UI. */
export function countRuleMatches(rule: MailRule, messages: MailMessage[]): number {
  let count = 0;
  for (const message of messages) {
    if (matches(rule, message)) count += 1;
  }
  return count;
}
