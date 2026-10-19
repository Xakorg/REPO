'use client';

/**
 * ============================================================================
 * XAKTEIR SYNC — REACT BINDINGS
 * ============================================================================
 *
 * Hooks that bind the framework-agnostic SyncEngine to React. The engine itself
 * has no React dependency, which is what allows the same code to run in a Qt
 * WebEngine shell and in a Node test harness.
 *
 * All hooks are safe against a missing engine: they return inert values rather
 * than throwing, so a component can render before the engine finishes starting.
 */

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { Firestore } from 'firebase/firestore';
import type { FirebaseStorage } from 'firebase/storage';
import { SyncEngine } from './engine';
import type {
  DocumentsChange,
  LocalDoc,
  PresenceRecord,
  SyncChannel,
  SyncId,
  SyncListener,
  SyncScope,
  SyncStatusSnapshot,
  Unsubscribe,
} from './types';

// ---------------------------------------------------------------------------
// Engine provider
// ---------------------------------------------------------------------------

/**
 * Context carrying an explicitly-constructed engine. Pages that mount their own
 * stack can wrap their subtree in a provider; pages that just want the shared
 * singleton can ignore it entirely.
 */
const EngineContext = createContext<SyncEngine | null>(null);

/** Supplies an engine to the tree. Components read it with {@link useSyncEngine}. */
export function SyncEngineProvider({
  children,
  engine,
}: {
  children: React.ReactNode;
  engine: SyncEngine | null;
}) {
  return <EngineContext.Provider value={engine}>{children}</EngineContext.Provider>;
}

/**
 * Returns the engine from context, or the process-wide singleton when no
 * provider is mounted above this component. Both paths go through the same
 * hooks unconditionally, which keeps the hook order stable.
 */
export function useSyncEngine(): SyncEngine | null {
  const fromContext = useContext(EngineContext);
  const singletonEngine = useSyncEngineSingleton();
  return fromContext ?? singletonEngine;
}

// ---------------------------------------------------------------------------
// Singleton
// ---------------------------------------------------------------------------

let singleton: SyncEngine | null = null;
let singletonKey = '';

/** Options for {@link useSyncEngineSingleton}. */
export interface UseSyncEngineOptions {
  firestore: Firestore | null;
  storage: FirebaseStorage | null;
  uid: string | null;
  email: string | null;
  platform: 'web' | 'voltramax' | 'voltraplay' | 'unknown';
  deviceLabel: string;
  forceOffline?: boolean;
}

/**
 * Creates the process-wide engine and keeps it alive across renders. The engine
 * is rebuilt only when the uid or platform changes, because a rebuild would
 * throw away the outbox ordering for the wrong account.
 */
export function useSyncEngineSingleton(options?: UseSyncEngineOptions): SyncEngine | null {
  const [engine, setEngine] = useState<SyncEngine | null>(singleton);
  const optionsRef = useRef(options);
  optionsRef.current = options;

  useEffect(() => {
    const opts = optionsRef.current;
    if (!opts) return;
    const key = `${opts.uid ?? 'anon'}:${opts.platform}`;

    if (!singleton || singletonKey !== key) {
      if (singleton) singleton.dispose();
      const created = new SyncEngine({
        firestore: opts.firestore,
        storage: opts.storage,
        uid: opts.uid,
        email: opts.email,
        platform: opts.platform,
        deviceLabel: opts.deviceLabel,
        forceOffline: opts.forceOffline,
      });
      singleton = created;
      singletonKey = key;
      setEngine(created);
      void created.start();
      return;
    }

    if (!engine && singleton) setEngine(singleton);
  }, [options?.uid, options?.platform, engine]);

  // Browser connectivity is part of the state machine, so the engine is told
  // about it directly rather than inferring it.
  useEffect(() => {
    if (!engine) return;
    const goOnline = () => {
      if (optionsRef.current?.forceOffline) return;
      void engine.flush('auto');
      void engine.pull();
    };
    const goOffline = () => {
      // No action needed: the engine re-checks navigator.onLine per round, but
      // emitting here makes the badge flip immediately instead of on next poll.
    };
    window.addEventListener('online', goOnline);
    window.addEventListener('offline', goOffline);
    return () => {
      window.removeEventListener('online', goOnline);
      window.removeEventListener('offline', goOffline);
    };
  }, [engine]);

  return engine;
}

// ---------------------------------------------------------------------------
// Status
// ---------------------------------------------------------------------------

/** The zero snapshot, so a component renders before the engine exists. */
const ZERO_STATUS: SyncStatusSnapshot = {
  status: 'idle',
  pendingOps: 0,
  inFlightOps: 0,
  localDocs: 0,
  conflicts: 0,
  lastSyncedAt: null,
  nextRetryInMs: null,
  detail: 'Starting sync.',
  browserOnline: true,
};

/** Subscribes to the engine's status. Re-renders on every status change. */
export function useSyncStatus(engine: SyncEngine | null): SyncStatusSnapshot {
  const [status, setStatus] = useState<SyncStatusSnapshot>(ZERO_STATUS);

  useEffect(() => {
    if (!engine) return;
    const unsubscribe = engine.subscribe('status', (payload) => {
      setStatus(payload as SyncStatusSnapshot);
    });
    setStatus(engine.getStatus());
    return unsubscribe;
  }, [engine]);

  return status;
}

/** Colour tokens for each state, so every app renders the badge identically. */
export const STATUS_STYLE: Record<
  SyncStatusSnapshot['status'],
  { label: string; dot: string; text: string; background: string }
> = {
  idle: {
    label: 'Idle',
    dot: 'bg-zinc-400',
    text: 'text-zinc-300',
    background: 'bg-zinc-500/10',
  },
  syncing: {
    label: 'Syncing',
    dot: 'bg-amber-400 animate-pulse',
    text: 'text-amber-300',
    background: 'bg-amber-500/10',
  },
  offline: {
    label: 'Offline',
    dot: 'bg-orange-500',
    text: 'text-orange-300',
    background: 'bg-orange-500/10',
  },
  error: {
    label: 'Error',
    dot: 'bg-rose-500',
    text: 'text-rose-300',
    background: 'bg-rose-500/10',
  },
  conflict: {
    label: 'Conflict',
    dot: 'bg-fuchsia-500 animate-pulse',
    text: 'text-fuchsia-300',
    background: 'bg-fuchsia-500/10',
  },
  upToDate: {
    label: 'Up to date',
    dot: 'bg-emerald-400',
    text: 'text-emerald-300',
    background: 'bg-emerald-500/10',
  },
};

// ---------------------------------------------------------------------------
// Documents
// ---------------------------------------------------------------------------

/**
 * Subscribes to the document set. The engine pushes a fresh immutable array on
 * every change, so identity comparison is a valid memo key.
 */
export function useSyncDocuments(
  engine: SyncEngine | null,
  filter?: { scope?: SyncScope; kind?: string },
): { docs: LocalDoc[]; loading: boolean; reason: string } {
  const [state, setState] = useState<{ docs: LocalDoc[]; loading: boolean; reason: string }>({
    docs: [],
    loading: true,
    reason: 'initial',
  });

  const filterKey = JSON.stringify(filter ?? null);

  useEffect(() => {
    if (!engine) return;
    const parsed = filterKey === 'null' ? undefined : (JSON.parse(filterKey) as { scope?: SyncScope; kind?: string });

    const apply = (reason: string) => {
      setState({
        docs: engine.listDocuments(parsed),
        loading: false,
        reason,
      });
    };

    const unsubscribe = engine.subscribe('documents', (payload) => {
      const change = payload as DocumentsChange;
      // The engine already filtered, but re-filtering keeps this hook honest if
      // a caller subscribed to the raw channel.
      const docs = parsed
        ? change.docs.filter(
            (d) =>
              (!parsed.scope || d.head.scope === parsed.scope) &&
              (!parsed.kind || d.head.kind === parsed.kind),
          )
        : change.docs;
      setState({ docs, loading: false, reason: change.reason });
    });

    apply('initial');
    return unsubscribe;
  }, [engine, filterKey]);

  return state;
}

/**
 * Subscribes to one document. Returns null until the engine has it, which is
 * what lets a caller show a skeleton rather than a blank pane.
 */
export function useSyncDocument(
  engine: SyncEngine | null,
  scope: SyncScope,
  doc: SyncId | null,
): LocalDoc | null {
  const [localDoc, setLocalDoc] = useState<LocalDoc | null>(
    doc ? engine?.getDocument(scope, doc) ?? null : null,
  );

  useEffect(() => {
    if (!engine || !doc) {
      setLocalDoc(null);
      return;
    }
    const update = () => setLocalDoc(engine.getDocument(scope, doc));
    const unsubscribe = engine.subscribe('documents', update);
    update();
    return unsubscribe;
  }, [engine, scope, doc]);

  return localDoc;
}

/** Reads a single field with automatic re-renders on change. */
export function useSyncField<T>(
  engine: SyncEngine | null,
  scope: SyncScope,
  doc: SyncId | null,
  field: string,
  fallback: T,
): T {
  const [value, setValue] = useState<T>(() =>
    doc ? engine?.read<T>(scope, doc, field, fallback) ?? fallback : fallback,
  );

  useEffect(() => {
    if (!engine || !doc) return;
    const update = () => setValue(engine.read<T>(scope, doc, field, fallback));
    const unsubscribe = engine.subscribe('documents', update);
    update();
    return unsubscribe;
  }, [engine, scope, doc, field, fallback]);

  return value;
}

// ---------------------------------------------------------------------------
// Presence
// ---------------------------------------------------------------------------

/** Subscribes to live collaborators, filtered to those on a document. */
export function usePresence(
  engine: SyncEngine | null,
  doc: SyncId | null = null,
  scope: SyncScope | null = null,
): { people: PresenceRecord[]; connected: boolean } {
  const [people, setPeople] = useState<PresenceRecord[]>([]);
  const [connected, setConnected] = useState(false);

  useEffect(() => {
    if (!engine) return;
    const unsubscribe = engine.subscribePresence((records) => {
      setConnected(true);
      setPeople(
        records.filter((r) => {
          if (!doc) return true;
          if (r.docId !== doc) return false;
          if (scope && r.scope !== scope) return false;
          return true;
        }),
      );
    });
    return () => {
      setConnected(false);
      unsubscribe();
    };
  }, [engine, doc, scope]);

  return { people, connected };
}

// ---------------------------------------------------------------------------
// Channels
// ---------------------------------------------------------------------------

/**
 * Generic channel subscription with a typed payload. Used by the suite
 * components that listen for cross-app events such as `suite:document-opened`.
 */
export function useSyncChannel<T>(
  engine: SyncEngine | null,
  channel: SyncChannel,
  handler: (payload: T) => void,
): void {
  const handlerRef = useRef(handler);
  handlerRef.current = handler;

  useEffect(() => {
    if (!engine) return;
    const listener: SyncListener = (payload) => handlerRef.current(payload as T);
    return engine.subscribe(channel, listener);
  }, [engine, channel]);
}

/**
 * Debounces a rapidly-changing value. Used for the editor's autosave so a
 * keystroke burst becomes one operation instead of thirty.
 */
export function useDebouncedCallback<A extends unknown[]>(
  fn: (...args: A) => void,
  delayMs: number,
): (...args: A) => void {
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const fnRef = useRef(fn);
  fnRef.current = fn;

  useEffect(
    () => () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    },
    [],
  );

  return useCallback(
    (...args: A) => {
      if (timerRef.current) clearTimeout(timerRef.current);
      timerRef.current = setTimeout(() => fnRef.current(...args), delayMs);
    },
    [delayMs],
  );
}

/** A stable callback that always sees the latest closure. */
export function useEvent<A extends unknown[], R>(
  fn: (...args: A) => R,
): (...args: A) => R {
  const ref = useRef(fn);
  ref.current = fn;
  return useCallback((...args: A) => ref.current(...args), []);
}

/** Subscribes and unsubscribes safely, returning the handle for manual use. */
export function useSyncSubscription(
  engine: SyncEngine | null,
  channel: SyncChannel,
  listener: SyncListener,
): Unsubscribe | null {
  return useMemo(() => (engine ? engine.subscribe(channel, listener) : null), [engine, channel, listener]);
}
