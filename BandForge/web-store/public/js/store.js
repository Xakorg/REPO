/** Read-only catalog: filters, search, sort, canvas previews and downloads. */
import { demoCatalog } from './demo-catalog.js';
import { paintPreview } from './preview.js';
import {
  $,
  $$,
  escapeHtml,
  formatCount,
  formatDate,
  safeUrl,
  timeAgo,
  toast
} from './ui.js';

function slugify(value) {
  return (
    String(value || 'bandforge')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 48) || 'bandforge'
  );
}

function cardTemplate(item) {
  const bin = safeUrl(item.binUrl);
  const downloader = bin
    ? '<a class="btn btn--primary btn--sm" href="' +
      escapeHtml(bin) +
      '" download="' +
      escapeHtml(slugify(item.title) + '.bin') +
      '" data-action="download" data-id="' +
      escapeHtml(item.id) +
      '">Download</a>'
    : '<button class="btn btn--primary btn--sm" type="button" disabled title="This listing has no hosted binary yet.">Unavailable</button>';

  const verified = item.verified
    ? '<span class="pill pill--verified" title="Binary checked against the 638121-byte contract">Verified</span>'
    : '';
  const source = item.demo ? '<span class="pill pill--demo">Bundled</span>' : '';

  return (
    '<article class="store-card' +
    (item.demo ? ' is-demo' : '') +
    '" data-card-id="' +
    escapeHtml(item.id) +
    '">' +
    '<div class="store-card__preview"><div class="watch-preview-frame">' +
    '<canvas class="preview-canvas" width="192" height="490" role="img" data-preview-id="' +
    escapeHtml(item.id) +
    '"></canvas>' +
    '</div><div class="preview-badges">' +
    '<span class="pill pill--type">' +
    escapeHtml(item.type === 'watchface' ? 'Watchface (.bin)' : 'BDFOS App') +
    '</span>' +
    verified +
    source +
    '</div></div>' +
    '<div class="store-card__body">' +
    '<div class="store-card__title-row"><h3 class="store-card__title">' +
    escapeHtml(item.title) +
    '</h3></div>' +
    '<p class="store-card__author"><span class="author-dot" aria-hidden="true">' +
    escapeHtml((item.authorName || 'B')[0].toUpperCase()) +
    '</span> by ' +
    escapeHtml(item.authorName || 'BandForge developer') +
    '</p>' +
    '<p class="store-card__desc">' +
    escapeHtml(item.description || 'No description supplied.') +
    '</p>' +
    '<dl class="store-card__meta">' +
    '<div><dt>Version</dt><dd>' +
    escapeHtml(item.version || '1.0.0') +
    '</dd></div>' +
    '<div><dt>Downloads</dt><dd data-downloads="' +
    escapeHtml(item.id) +
    '">' +
    formatCount(item.downloads) +
    '</dd></div>' +
    '<div><dt>Published</dt><dd title="' +
    escapeHtml(formatDate(item.createdAt)) +
    '">' +
    escapeHtml(timeAgo(item.createdAt)) +
    '</dd></div>' +
    '</dl>' +
    '<div class="store-card__actions">' +
    downloader +
    '</div></div></article>'
  );
}

function skeletonTemplate() {
  return (
    '<article class="store-card skeleton-card" aria-hidden="true">' +
    '<div class="store-card__preview"><div class="skeleton skeleton--watch"></div></div>' +
    '<div class="store-card__body"><div class="skeleton skeleton--line skeleton--lg"></div>' +
    '<div class="skeleton skeleton--line"></div><div class="skeleton skeleton--line skeleton--sm"></div>' +
    '<div class="skeleton skeleton--line"></div><div class="skeleton skeleton--line skeleton--sm"></div></div></article>'
  );
}

export function createStore(backend) {
  const state = {
    items: [],
    filter: 'all',
    query: '',
    sort: 'newest',
    status: 'loading',
    error: '',
    unsubscribe: null,
    observer: null
  };

  const elements = {};

  function queryElements() {
    elements.grid = document.getElementById('store-grid');
    elements.status = document.getElementById('store-status');
    elements.count = document.getElementById('store-count');
    elements.empty = document.getElementById('store-empty');
    elements.search = document.getElementById('search-input');
    elements.searchClear = document.getElementById('search-clear');
    elements.sort = document.getElementById('sort-select');
    elements.refresh = document.getElementById('store-refresh');
    elements.filters = $$('[data-filter]');
    elements.filterCounts = $$('[data-filter-count]');
  }

  function statusMarkup() {
    if (state.status === 'loading') {
      return '<div class="store-status__row"><span class="spinner" aria-hidden="true"></span><p>Loading the catalog from Firebase project <code>' +
        escapeHtml(backend.projectId) +
        '</code>...</p></div>';
    }
    if (state.status === 'live') {
      const total = state.items.length;
      return '<div class="store-status__row"><span class="live-dot" aria-hidden="true"></span><p><strong>Live catalog</strong> &middot; ' +
        total +
        ' listing' +
        (total === 1 ? '' : 's') +
        ' &middot; project <code>' +
        escapeHtml(backend.projectId) +
        '</code></p></div>';
    }
    if (state.status === 'demo') {
      return (
        '<div class="store-status__row store-status__row--warn"><span class="status-icon" aria-hidden="true">!</span><div><p><strong>Bundled catalog.</strong> ' +
        escapeHtml(state.error || 'Firebase is unavailable, so the catalog that ships with this site is shown.') +
        ' Every listed bundle is hosted here and remains downloadable.</p></div>' +
        '<button class="btn btn--ghost btn--sm" type="button" data-store-retry>Retry</button></div>'
      );
    }
    return (
      '<div class="store-status__row store-status__row--error"><span class="status-icon" aria-hidden="true">!</span><div><p><strong>Live catalog unavailable.</strong> ' +
      escapeHtml(state.error || 'Firestore did not answer.') +
      ' Showing the bundled catalog so every download still works.</p></div>' +
      '<button class="btn btn--ghost btn--sm" type="button" data-store-retry>Reconnect</button></div>'
    );
  }

  function updateFilterCounts() {
    const counts = { all: state.items.length, watchface: 0, app: 0 };
    for (const item of state.items) counts[item.type] += 1;
    for (const node of elements.filterCounts) {
      const key = node.getAttribute('data-filter-count');
      node.textContent = String(counts[key] ?? 0);
    }
  }

  function filteredItems() {
    const needle = state.query.trim().toLowerCase();
    const list = state.items.filter((item) => {
      if (state.filter !== 'all' && item.type !== state.filter) return false;
      if (!needle) return true;
      return (
        item.title.toLowerCase().includes(needle) ||
        item.description.toLowerCase().includes(needle) ||
        item.authorName.toLowerCase().includes(needle) ||
        item.version.toLowerCase().includes(needle)
      );
    });
    const sorted = [...list];
    if (state.sort === 'downloads') sorted.sort((a, b) => b.downloads - a.downloads || b.createdAt - a.createdAt);
    else if (state.sort === 'name') sorted.sort((a, b) => a.title.localeCompare(b.title, 'en', { sensitivity: 'base' }));
    else sorted.sort((a, b) => b.createdAt - a.createdAt);
    return sorted;
  }

  function paintWhenVisible() {
    const canvases = $$('canvas.preview-canvas', elements.grid);
    if (!('IntersectionObserver' in window)) {
      for (const canvas of canvases) paintPreview(canvas, state.items.find((item) => item.id === canvas.dataset.previewId));
      return;
    }
    if (state.observer) state.observer.disconnect();
    state.observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          const canvas = entry.target;
          const item = state.items.find((candidate) => candidate.id === canvas.dataset.previewId);
          paintPreview(canvas, item);
          state.observer.unobserve(canvas);
        }
      },
      { rootMargin: '240px 0px' }
    );
    for (const canvas of canvases) state.observer.observe(canvas);
  }

  function render() {
    if (!elements.grid) return;
    updateFilterCounts();
    if (elements.status) elements.status.innerHTML = statusMarkup();
    const list = filteredItems();
    if (elements.count) {
      elements.count.textContent = String(list.length);
    }
    if (!list.length) {
      elements.grid.innerHTML = '';
      if (elements.empty) {
        elements.empty.hidden = false;
        const hasFilters = state.filter !== 'all' || state.query.trim();
        elements.empty.querySelector('[data-empty-text]').textContent = hasFilters
          ? 'No listings match those filters. Clear the search or switch back to All.'
          : 'The catalog has no listings yet.';
      }
      paintWhenVisible();
      return;
    }
    if (elements.empty) elements.empty.hidden = true;
    elements.grid.innerHTML = list.map(cardTemplate).join('');
    paintWhenVisible();
  }

  function setFilter(filter, options = {}) {
    state.filter = ['all', 'watchface', 'app'].includes(filter) ? filter : 'all';
    for (const button of elements.filters) {
      const active = button.getAttribute('data-filter') === state.filter;
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-pressed', active ? 'true' : 'false');
    }
    render();
    if (options.scroll) {
      const section = document.getElementById('store');
      if (section) section.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }

  function connect() {
    if (state.unsubscribe) state.unsubscribe();
    state.unsubscribe = null;
    state.status = 'loading';
    state.error = '';
    if (elements.grid) elements.grid.innerHTML = Array.from({ length: 6 }, skeletonTemplate).join('');
    if (elements.empty) elements.empty.hidden = true;
    if (elements.status) elements.status.innerHTML = statusMarkup();

    state.unsubscribe = backend.subscribeStore({
      onData: (payload) => {
        state.items = payload.items;
        state.status = payload.demo ? 'demo' : 'live';
        state.error = payload.reason || '';
        render();
      },
      onError: (error) => {
        state.error = error.message || 'Firestore did not answer.';
        state.status = 'error';
        if (!state.items.length) state.items = demoCatalog(state.error);
        render();
      }
    });
  }

  function bind() {
    for (const button of elements.filters) {
      button.addEventListener('click', () => setFilter(button.getAttribute('data-filter')));
    }

    if (elements.search) {
      elements.search.addEventListener('input', () => {
        state.query = elements.search.value;
        if (elements.searchClear) elements.searchClear.hidden = !elements.search.value;
        render();
      });
      elements.search.addEventListener('keydown', (event) => {
        if (event.key === 'Escape') {
          elements.search.value = '';
          state.query = '';
          if (elements.searchClear) elements.searchClear.hidden = true;
          render();
        }
      });
    }

    if (elements.searchClear) {
      elements.searchClear.addEventListener('click', () => {
        elements.search.value = '';
        state.query = '';
        elements.searchClear.hidden = true;
        elements.search.focus();
        render();
      });
    }

    if (elements.sort) {
      elements.sort.addEventListener('change', () => {
        state.sort = elements.sort.value;
        render();
      });
    }

    if (elements.refresh) {
      elements.refresh.addEventListener('click', () => {
        if (backend.mode === 'demo') {
          toast('Reloading to retry the Firebase SDK...', 'info');
          setTimeout(() => window.location.reload(), 500);
          return;
        }
        connect();
        toast('Reconnecting to the live catalog...', 'info');
      });
    }

    if (elements.status) {
      elements.status.addEventListener('click', (event) => {
        if (event.target instanceof Element && event.target.closest('[data-store-retry]')) {
          connect();
        }
      });
    }

    if (elements.grid) {
      elements.grid.addEventListener('click', (event) => {
        const target = event.target instanceof Element ? event.target.closest('[data-action="download"]') : null;
        if (!target) return;
        const item = state.items.find((candidate) => candidate.id === target.getAttribute('data-id'));
        if (!item) return;
        toast('Downloading ' + item.title + '.bin', 'success');
      });
    }
  }

  function init() {
    queryElements();
    if (!elements.grid) return;
    bind();
    connect();
  }

  return Object.freeze({
    init,
    refresh: connect,
    setFilter,
    getItems: () => [...state.items]
  });
}
