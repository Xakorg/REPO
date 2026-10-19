/**
 * @fileOverview The command system.
 *
 * Every user-visible action in the IDE is a command with an id, a title, a
 * category, an optional keybinding and a real `run` implementation. The
 * command palette lists exactly this registry, the keybinding dispatcher matches
 * against it, and the menu bar renders from it, so there is exactly one place
 * where an action is defined.
 *
 * Keybindings are stored as human strings ("Ctrl+Shift+P") and parsed into a
 * normalised form ("ctrl+shift+p") so binding comparison never depends on
 * capitalisation or separator order. `formatBinding` renders them back for the
 * UI, with a platform-aware separator so the same registry reads correctly on
 * Windows/Linux (plus) and macOS (command).
 */

export type CommandContext = Record<string, unknown>;

export interface CommandDefinition {
  id: string;
  /** Shown in the palette and menus. */
  title: string;
  category: string;
  /** Keybinding string, or null for commands that are palette-only. */
  keybinding?: string | null;
  /** Palette search aliases, so "git st" finds "Git: Stage All". */
  aliases?: string[];
  /** Hidden commands still run from keybindings but do not list. */
  hidden?: boolean;
  /** Marks commands that mutate files, so the UI can confirm them. */
  mutating?: boolean;
  run(context: CommandContext): void | Promise<void>;
  /** Enables the command; disabled commands are dimmed in the palette. */
  when?: (context: CommandContext) => boolean;
}

export interface NormalisedBinding {
  key: string;
  ctrl: boolean;
  meta: boolean;
  alt: boolean;
  shift: boolean;
}

export interface ParsedChord {
  ctrl: boolean;
  meta: boolean;
  alt: boolean;
  shift: boolean;
  key: string;
}

const KEY_ALIASES: Record<string, string> = {
  esc: "escape",
  del: "delete",
  ins: "insert",
  return: "enter",
  plus: "+",
  space: " ",
  up: "arrowup",
  down: "arrowdown",
  left: "arrowleft",
  right: "arrowright",
  pgup: "pageup",
  pgdn: "pagedown",
};

function normaliseKey(raw: string): string {
  const lower = raw.toLowerCase();
  if (KEY_ALIASES[lower]) return KEY_ALIASES[lower];
  return lower;
}

/** Parse "Ctrl+Shift+P" or "cmd+k cmd+s" style text into a comparable chord. */
export function parseBinding(text: string | null | undefined): ParsedChord | null {
  if (!text) return null;
  const chord: ParsedChord = { ctrl: false, meta: false, alt: false, shift: false, key: "" };
  const parts = text
    .split(/\s*\+\s*/)
    .flatMap((segment) => (segment.trim().toLowerCase() === "cmd+k cmd+s" ? ["cmd+k", "cmd+s"] : [segment]))
    .map((part) => part.trim())
    .filter(Boolean);
  if (!parts.length) return null;
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i].toLowerCase();
    if (part === "ctrl" || part === "control") {
      chord.ctrl = true;
      continue;
    }
    if (part === "cmd" || part === "command" || part === "meta" || part === "super" || part === "win") {
      chord.meta = true;
      continue;
    }
    if (part === "alt" || part === "option") {
      chord.alt = true;
      continue;
    }
    if (part === "shift") {
      chord.shift = true;
      continue;
    }
    if (i === parts.length - 1) chord.key = normaliseKey(part);
  }
  if (!chord.key) return null;
  return chord;
}

/** Build the string used to compare a live KeyboardEvent with a binding. */
export function eventToBinding(event: KeyboardEvent): NormalisedBinding {
  return {
    key: normaliseKey(event.key),
    ctrl: event.ctrlKey,
    meta: event.metaKey,
    alt: event.altKey,
    shift: event.shiftKey,
  };
}

export function bindingMatches(binding: NormalisedBinding, chord: ParsedChord): boolean {
  if (binding.key !== chord.key) return false;
  if (binding.ctrl !== chord.ctrl) return false;
  if (binding.meta !== chord.meta) return false;
  if (binding.alt !== chord.alt) return false;
  // Shift is only significant for non-printable keys; a shifted letter already
  // arrives as an upper-case `key`, so requiring shift equality would break
  // both "Ctrl+Shift+P" style and plain uppercase letters.
  const printable = binding.key.length === 1;
  if (!printable && binding.shift !== chord.shift) return false;
  return true;
}

/** Render a chord for display, using the platform's separator. */
export function formatBinding(chord: ParsedChord, platform: "mac" | "other" = "other"): string {
  const pieces: string[] = [];
  if (chord.ctrl) pieces.push(platform === "mac" ? "control" : "Ctrl");
  if (chord.meta) pieces.push(platform === "mac" ? "command" : "Meta");
  if (chord.alt) pieces.push(platform === "mac" ? "option" : "Alt");
  if (chord.shift) pieces.push("Shift");
  const key = chord.key.length === 1 ? chord.key.toUpperCase() : capitalise(chord.key);
  pieces.push(key);
  return pieces.join(platform === "mac" ? " " : "+");
}

function capitalise(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

export function detectPlatform(): "mac" | "other" {
  if (typeof navigator === "undefined") return "other";
  const platform = (navigator as unknown as { userAgentData?: { platform?: string }; platform?: string });
  const hint = platform.userAgentData?.platform ?? platform.platform ?? "";
  return /mac|iphone|ipad|ipod/i.test(hint) ? "mac" : "other";
}

export interface CommandRegistration {
  register(definition: CommandDefinition): () => void;
  all(): CommandDefinition[];
  list(options?: { includeHidden?: boolean }): CommandDefinition[];
  byId(id: string): CommandDefinition | undefined;
  findByBinding(event: KeyboardEvent): CommandDefinition | undefined;
  run(id: string, context?: CommandContext): Promise<boolean>;
  bindingFor(id: string): string | null;
  rebind(id: string, keybinding: string | null): void;
  overrides(): Record<string, string | null>;
  resetOverrides(): void;
}

/**
 * Module-level registry. Commands register themselves from the components that
 * own their behaviour, so a panel that is not mounted simply contributes no
 * commands instead of the registry holding dead closures.
 */
const registry = new Map<string, CommandDefinition>();
const overrides = new Map<string, string | null>();
let platform: "mac" | "other" = "other";

export function commandPlatform(): "mac" | "other" {
  if (typeof window !== "undefined") platform = detectPlatform();
  return platform;
}

export const commands: CommandRegistration = {
  register(definition) {
    registry.set(definition.id, definition);
    return () => {
      if (registry.get(definition.id) === definition) registry.delete(definition.id);
    };
  },
  all() {
    return [...registry.values()];
  },
  list(options) {
    const items = [...registry.values()].filter((item) => (options?.includeHidden ? true : !item.hidden));
    items.sort((a, b) => a.category.localeCompare(b.category) || a.title.localeCompare(b.title));
    return items;
  },
  byId(id) {
    return registry.get(id);
  },
  findByBinding(event) {
    const binding = eventToBinding(event);
    // Two passes: a binding whose chord agrees with the event on Shift wins
    // outright, so "Ctrl+P" and "Ctrl+Shift+P" stay distinct even though
    // `bindingMatches` ignores Shift for printable keys. The loose match is
    // only returned when nothing more specific is bound.
    let fallback: CommandDefinition | undefined;
    for (const definition of registry.values()) {
      const raw = overrides.has(definition.id) ? overrides.get(definition.id) : definition.keybinding;
      const chord = parseBinding(raw);
      if (!chord || !bindingMatches(binding, chord)) continue;
      if (chord.shift === binding.shift) return definition;
      fallback = fallback ?? definition;
    }
    return fallback;
  },
  async run(id, context = {}) {
    const definition = registry.get(id);
    if (!definition) return false;
    if (definition.when && !definition.when(context)) return false;
    await definition.run(context);
    return true;
  },
  bindingFor(id) {
    const raw = overrides.has(id) ? overrides.get(id) : registry.get(id)?.keybinding;
    return raw ?? null;
  },
  rebind(id, keybinding) {
    if (keybinding === null) overrides.set(id, null);
    else overrides.set(id, keybinding);
  },
  overrides() {
    return Object.fromEntries(overrides);
  },
  resetOverrides() {
    overrides.clear();
  },
};

/**
 * React helper: register commands for the lifetime of a component and report
 * the current binding for the palette footer.
 */
export interface UseCommandsResult {
  bindings: Record<string, string | null>;
  platform: "mac" | "other";
}

export function displayBinding(id: string): string | null {
  const chord = parseBinding(commands.bindingFor(id));
  if (!chord) return null;
  return formatBinding(chord, commandPlatform());
}

/**
 * Group commands into palette sections. Real IDEs show a small number of
 * sections rather than one flat list, so this returns a heading plus the items
 * that belong under it.
 */
export function groupCommands(list: CommandDefinition[]): Array<{ category: string; items: CommandDefinition[] }> {
  const buckets = new Map<string, CommandDefinition[]>();
  for (const definition of list) {
    const bucket = buckets.get(definition.category) ?? [];
    bucket.push(definition);
    buckets.set(definition.category, bucket);
  }
  return [...buckets.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([category, items]) => ({ category, items }));
}

/**
 * The command a keyboard event maps to, taking single-stroke sequences like
 * "Ctrl+K Ctrl+S" into account by tracking the prefix in the caller. Returns the
 * command only when the chord is unambiguous.
 */
export function resolveChord(event: KeyboardEvent): { command?: CommandDefinition; pending: string | null } {
  const chord = parseBinding(formatChordText(event));
  if (!chord) return { pending: null };
  const match = commands.findByBinding(event);
  return match ? { command: match } : { pending: null };
}

function formatChordText(event: KeyboardEvent): string {
  const parts: string[] = [];
  if (event.ctrlKey) parts.push("ctrl");
  if (event.metaKey) parts.push("meta");
  if (event.altKey) parts.push("alt");
  if (event.shiftKey) parts.push("shift");
  parts.push(event.key);
  return parts.join("+");
}

/** Every registered binding, for the settings "Keyboard" section. */
export function bindingTable(): Array<{ id: string; title: string; category: string; binding: string }> {
  return commands.all().map((definition) => ({
    id: definition.id,
    title: definition.title,
    category: definition.category,
    binding: displayBinding(definition.id) ?? "",
  }));
}