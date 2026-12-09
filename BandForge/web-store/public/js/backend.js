/**
 * Firebase read-only catalog adapter.
 *
 * Loads the modular v10 SDK straight from gstatic (no bundler, no npm install).
 * The site only reads `store_items`; it never authenticates, uploads, publishes,
 * reports, or writes download counters. If the CDN or Firestore is unavailable
 * the adapter returns a labelled offline catalog whose bundles ship with the
 * site, so every listing stays downloadable.
 */
import { demoCatalog } from './demo-catalog.js';

export const SDK_VERSION = '10.14.1';
const CDN = 'https://www.gstatic.com/firebasejs/' + SDK_VERSION;

export class BackendError extends Error {
  constructor(message, code = 'backend/error', cause) {
    super(message);
    this.name = 'BackendError';
    this.code = code;
    this.cause = cause;
  }
}

function friendlyError(error) {
  const code = String((error && error.code) || '');
  const messages = {
    'permission-denied': 'Firestore denied the read. Check that store_items allows public reads.',
    'unavailable': 'Firestore is unreachable right now. The bundled catalog stays visible.',
    'failed-precondition': 'Firestore needs an index or migration before this query can run.',
    'resource-exhausted': 'The Firebase project hit a quota limit. Try again later.',
    'deadline-exceeded': 'Firebase timed out before answering. Retry the action.'
  };
  if (messages[code]) return messages[code];
  const raw = String((error && error.message) || '').replace(/^Firebase:\s*/i, '').trim();
  return raw || 'Unexpected Firebase error.';
}

function loadErrorMessage(error) {
  const message = String((error && error.message) || error || 'unknown error');
  if (/failed to fetch|networkerror|importing a module script failed|load failed/i.test(message)) {
    return 'Firebase SDK could not be loaded from gstatic.com. Check the network or a content blocker, then reload.';
  }
  return ('Firebase could not start: ' + message).slice(0, 240);
}

function toMillis(value) {
  if (!value) return 0;
  if (typeof value.toMillis === 'function') return value.toMillis();
  if (typeof value.seconds === 'number') return value.seconds * 1000;
  const parsed = Date.parse(String(value));
  return Number.isFinite(parsed) ? parsed : 0;
}

function text(value, fallback = '') {
  return typeof value === 'string' ? value : fallback;
}

function normalizeItem(id, data) {
  if (!data || typeof data !== 'object') return null;
  const type = data.type === 'watchface' ? 'watchface' : 'app';
  return {
    id,
    title: text(data.title, 'Untitled listing').slice(0, 120),
    type,
    description: text(data.description).slice(0, 1200),
    version: text(data.version, '1.0.0').slice(0, 32),
    authorName: text(data.authorName, 'BandForge developer').slice(0, 80),
    binUrl: text(data.binUrl),
    previewUrl: text(data.previewUrl),
    downloads: Number.isFinite(Number(data.downloads)) ? Math.max(0, Math.round(Number(data.downloads))) : 0,
    verified: data.verified === true,
    createdAt: toMillis(data.createdAt),
    demo: false
  };
}

export async function createBackend(config) {
  const state = {
    mode: 'demo',
    reason: '',
    db: null,
    sdk: null,
    projectId: (config && config.projectId) || 'bandforge-47576'
  };

  try {
    if (!config || !config.projectId || !config.apiKey) {
      throw new Error('Firebase config is incomplete.');
    }
    const [appMod, fsMod] = await Promise.all([
      import(CDN + '/firebase-app.js'),
      import(CDN + '/firebase-firestore.js')
    ]);

    let app;
    try {
      app = appMod.initializeApp(config);
    } catch (error) {
      if (error && error.code === 'app/duplicate-app') app = appMod.getApp();
      else throw error;
    }

    state.db = fsMod.getFirestore(app);
    state.sdk = { fsMod };
    state.mode = 'firebase';
    state.reason = '';
  } catch (error) {
    state.mode = 'demo';
    state.reason = loadErrorMessage(error);
  }

  function subscribeStore(handlers) {
    if (state.mode !== 'firebase') {
      const items = demoCatalog(state.reason);
      queueMicrotask(() => handlers.onData({ items, demo: true, reason: state.reason }));
      return () => {};
    }
    const { fsMod } = state.sdk;
    const storeQuery = fsMod.query(
      fsMod.collection(state.db, 'store_items'),
      fsMod.orderBy('createdAt', 'desc'),
      fsMod.limit(80)
    );
    return fsMod.onSnapshot(
      storeQuery,
      (snapshot) => {
        const items = [];
        snapshot.forEach((docSnap) => {
          const item = normalizeItem(docSnap.id, docSnap.data());
          if (item) items.push(item);
        });
        handlers.onData({ items, demo: false, reason: '' });
      },
      (error) => {
        handlers.onError(new BackendError(friendlyError(error), error && error.code, error));
      }
    );
  }

  return Object.freeze({
    get mode() {
      return state.mode;
    },
    get reason() {
      return state.reason;
    },
    get projectId() {
      return state.projectId;
    },
    subscribeStore
  });
}
