/**
 * BandForge catalog entry point.
 *
 * No bundler. The Firebase v10 modular SDK is imported from gstatic at runtime;
 * the rest of the site is plain ES modules. If Firebase cannot load, the store
 * falls back to a labelled offline catalog whose bundles are hosted with the
 * site, so every listing stays downloadable.
 *
 * This site is read-only: it never uploads, publishes, reports, or accepts
 * authentication keys. Those actions live in the Android app.
 */
import { createBackend } from './js/backend.js';
import { createStore } from './js/store.js';
import { initMockups } from './js/mockups.js';
import { $, $$, showToast, wireDialogs } from './js/ui.js';

/** Owner-supplied public client config for Firebase project bandforge-47576. */
const FIREBASE_CONFIG = {
  apiKey: 'AIzaSyA1plFouJxHdnch6SKJ2wT654CKrfC3B3k',
  authDomain: 'bandforge-47576.firebaseapp.com',
  projectId: 'bandforge-47576',
  storageBucket: 'bandforge-47576.firebasestorage.app',
  messagingSenderId: '547568996265',
  appId: '1:547568996265:web:62aa207db5ae7412097eb8'
};

const APK_FILE = 'downloads/BandForge-v1.0.apk';

function isTypingTarget(target) {
  if (!(target instanceof Element)) return false;
  return Boolean(target.closest('input, textarea, select, [contenteditable="true"]'));
}

function initBackendChrome(backend) {
  const badge = document.getElementById('backend-badge');
  const banner = document.getElementById('global-banner');
  const bannerText = document.getElementById('global-banner-text');
  const retry = document.getElementById('global-retry');
  const live = backend.mode === 'firebase';

  document.documentElement.dataset.backend = live ? 'live' : 'demo';

  if (badge) {
    badge.textContent = live ? 'Live' : 'Demo';
    badge.classList.toggle('is-live', live);
    badge.classList.toggle('is-demo', !live);
    badge.title = live
      ? 'Connected to Firebase project ' + backend.projectId
      : backend.reason || 'Firebase is unavailable';
  }

  if (!live && banner && bannerText) {
    banner.hidden = false;
    bannerText.textContent =
      'Firebase SDK unavailable: ' +
      (backend.reason || 'the CDN or project could not be reached.') +
      ' The bundled catalog below stays downloadable.';
  }
  if (retry) {
    retry.addEventListener('click', () => window.location.reload());
  }
}

async function initApkButtons() {
  const buttons = $$('[data-action="apk"]');
  if (!buttons.length) return;
  const url = new URL(APK_FILE, document.baseURI).href;

  const handle = async () => {
    let available = false;
    try {
      const response = await fetch(url, { method: 'HEAD', cache: 'no-store' });
      const type = (response.headers.get('content-type') || '').toLowerCase();
      available =
        response.ok &&
        !type.includes('text/html') &&
        (type.includes('octet-stream') || type.includes('android') || type.includes('zip') || type === '');
    } catch {
      available = false;
    }
    if (available) {
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = 'BandForge-v1.0.apk';
      anchor.rel = 'noopener';
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      showToast('Downloading BandForge-v1.0.apk.', 'success');
      return;
    }
    const modal = document.getElementById('apk-modal');
    if (modal && typeof modal.showModal === 'function') modal.showModal();
  };

  for (const button of buttons) {
    button.addEventListener('click', (event) => {
      event.preventDefault();
      handle();
    });
  }
}

function initChrome() {
  const year = document.getElementById('year');
  if (year) year.textContent = String(new Date().getFullYear());

  const header = document.querySelector('.site-header');
  if (header) {
    const update = () => header.classList.toggle('is-scrolled', window.scrollY > 8);
    update();
    window.addEventListener('scroll', update, { passive: true });
  }

  document.addEventListener('keydown', (event) => {
    if (event.key === '/' && !isTypingTarget(event.target) && !event.metaKey && !event.ctrlKey && !event.altKey) {
      const search = document.getElementById('search-input');
      if (search) {
        event.preventDefault();
        search.focus();
        search.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    }
  });

  for (const link of $$('a[href^="#"]')) {
    link.addEventListener('click', (event) => {
      const id = link.getAttribute('href');
      if (!id || id === '#') return;
      const target = document.querySelector(id);
      if (!target) return;
      event.preventDefault();
      target.scrollIntoView({ behavior: 'smooth', block: 'start' });
      history.replaceState(null, '', id);
    });
  }
}

async function main() {
  wireDialogs();
  initChrome();

  let backend;
  try {
    backend = await createBackend(FIREBASE_CONFIG);
  } catch (error) {
    document.documentElement.dataset.backend = 'demo';
    const banner = document.getElementById('global-banner');
    const text = document.getElementById('global-banner-text');
    if (banner && text) {
      banner.hidden = false;
      text.textContent = 'Firebase failed to start: ' + (error.message || 'unknown error');
    }
    throw error;
  }

  const store = createStore(backend);

  initMockups({
    onOpenStore: (filter) => store.setFilter(filter, { scroll: true })
  });

  store.init();
  initBackendChrome(backend);
  await initApkButtons();

  document.documentElement.classList.add('is-ready');
  document.documentElement.dataset.firebaseProject = backend.projectId;

  window.BandForge = Object.freeze({
    version: '1.0.0',
    projectId: backend.projectId,
    get mode() {
      return backend.mode;
    },
    get reason() {
      return backend.reason;
    },
    store
  });
}

main().catch((error) => {
  console.error('[BandForge] startup failed', error);
  const banner = document.getElementById('global-banner');
  const text = document.getElementById('global-banner-text');
  if (banner && text) {
    banner.hidden = false;
    text.textContent = 'BandForge could not finish starting: ' + (error.message || 'unknown error');
  }
  showToast('BandForge could not finish starting. Check the console for details.', 'error', 8000);
});
