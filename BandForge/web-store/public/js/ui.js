/**
 * BandForge shared UI utilities.
 *
 * All functions are pure or operate on the live DOM. No build step, no
 * dependencies, just vanilla ES modules.
 */

/**
 * Single element query.
 * @param {string} selector
 * @param {Element|Document} [root=document]
 * @returns {Element|null}
 */
export function $(selector, root = document) {
  return root.querySelector(selector);
}

/**
 * Multiple element query.
 * @param {string} selector
 * @param {Element|Document} [root=document]
 * @returns {NodeListOf<Element>}
 */
export function $$(selector, root = document) {
  return root.querySelectorAll(selector);
}

/**
 * Open a native <dialog> by id.
 * @param {string} id
 */
export function openDialog(id) {
  const dialog = document.getElementById(id);
  if (!(dialog instanceof HTMLDialogElement)) return;
  dialog.showModal();
  const autofocus = dialog.querySelector('[autofocus]');
  if (autofocus instanceof HTMLElement) autofocus.focus();
}

/**
 * Close a native <dialog> by id.
 * @param {string} id
 */
export function closeDialog(id) {
  const dialog = document.getElementById(id);
  if (!(dialog instanceof HTMLDialogElement)) return;
  dialog.close();
}

/**
 * Close all open dialogs.
 */
export function closeAllDialogs() {
  for (const dialog of document.querySelectorAll('dialog[open]')) {
    dialog.close();
  }
}

/**
 * Escape HTML special characters.
 * @param {string} value
 * @returns {string}
 */
export function escapeHtml(value) {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

/**
 * Generate initials from a display name.
 * @param {string} name
 * @returns {string}
 */
export function initials(name) {
  const words = String(name || 'BandForge').trim().split(/\s+/);
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return (words[0][0] + words[words.length - 1][0]).toUpperCase();
}

/**
 * Format a number with metric suffixes (K, M).
 * @param {number} count
 * @returns {string}
 */
export function formatCount(count) {
  const value = Number(count || 0);
  if (!Number.isFinite(value)) return '0';
  if (value >= 1_000_000) return (value / 1_000_000).toFixed(1).replace(/\.0$/, '') + 'M';
  if (value >= 1_000) return (value / 1_000).toFixed(1).replace(/\.0$/, '') + 'K';
  return String(value);
}

/**
 * Format bytes as human-readable string.
 * @param {number} bytes
 * @returns {string}
 */
export function formatBytes(bytes) {
  const value = Number(bytes || 0);
  if (!Number.isFinite(value)) return '0 B';
  if (value < 1024) return value + ' B';
  if (value < 1024 * 1024) return (value / 1024).toFixed(1) + ' KiB';
  return (value / (1024 * 1024)).toFixed(2) + ' MiB';
}

/**
 * Format a timestamp as a readable date.
 * @param {number} ts
 * @returns {string}
 */
export function formatDate(ts) {
  const value = Number(ts || 0);
  if (!Number.isFinite(value)) return '—';
  try {
    return new Date(value).toLocaleDateString(undefined, {
      year: 'numeric',
      month: 'short',
      day: 'numeric'
    });
  } catch {
    return '—';
  }
}

/**
 * Relative time string (e.g., "2 hours ago").
 * @param {number} ts
 * @returns {string}
 */
export function timeAgo(ts) {
  const value = Number(ts || 0);
  if (!Number.isFinite(value)) return '—';
  const delta = Math.max(0, Date.now() - value);
  const seconds = Math.floor(delta / 1000);
  if (seconds < 60) return 'just now';
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return minutes + 'm ago';
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return hours + 'h ago';
  const days = Math.floor(hours / 24);
  if (days < 7) return days + 'd ago';
  return formatDate(value);
}

/**
 * Type label for store items.
 * @param {'watchface'|'app'} type
 * @returns {string}
 */
export function typeLabel(type) {
  return type === 'watchface' ? 'Watchface (.bin)' : 'BDFOS App';
}

/**
 * Sanitise watch text to pure ASCII (0x20-0x7E) for font 4163.
 * @param {string} input
 * @param {number} [maxLength=160]
 * @returns {string}
 */
export function sanitizeWatchText(input, maxLength = 160) {
  let text = String(input || '').trim();
  text = text.replace(/[\u2018\u2019]/g, "'").replace(/[\u201c\u201d]/g, '"').replace(/\u2013|\u2014/g, '-');
  text = text.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  text = text.replace(/[^\x20-\x7E]/g, '').replace(/\s+/g, ' ').trim();
  return text.slice(0, maxLength);
}

/**
 * Parse outbox code (BLE payload format preview).
 * @param {string} code
 * @returns {{ok: boolean, error?: string, records?: Array<{label: string, detail: string}>}}
 */
export function parseOutboxCode(code) {
  const text = String(code || '').trim();
  if (!text) return { ok: false, error: 'Paste a code string first.' };
  const parts = text.split(';').filter(Boolean);
  const records = [];
  for (const part of parts) {
    const [type, ...rest] = part.split('.');
    if (type === 'R' || type === 'T') {
      const payload = rest.join('.');
      records.push({ label: type === 'R' ? 'Reply' : 'Task', detail: payload });
    } else if (type === 'C') {
      const [target, cmd] = rest;
      records.push({ label: 'Command', detail: target + ' / ' + cmd });
    } else if (type === 'N') {
      const [name, value] = rest;
      records.push({ label: 'Note', detail: name + ': ' + value });
    } else {
      return { ok: false, error: 'Unknown record type: ' + type };
    }
  }
  return { ok: true, records };
}

/**
 * Copy text to clipboard with fallback.
 * @param {string} text
 * @returns {Promise<boolean>}
 */
export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.setAttribute('readonly', '');
    textarea.style.position = 'absolute';
    textarea.style.left = '-9999px';
    document.body.appendChild(textarea);
    textarea.select();
    try {
      document.execCommand('copy');
      document.body.removeChild(textarea);
      return true;
    } catch {
      document.body.removeChild(textarea);
      return false;
    }
  }
}

/**
 * Safe URL string (only http/https).
 * @param {string} url
 * @returns {string}
 */
export function safeUrl(url) {
  const value = String(url || '').trim();
  if (!value) return '';
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? value : '';
  } catch {
    return '';
  }
}

/**
 * Toast notification.
 * @param {string} message
 * @param {'success'|'error'|'info'} [kind='info']
 * @param {number} [duration=4000]
 */
export function toast(message, kind = 'info', duration = 4000) {
  const container = document.getElementById('toast-container');
  if (!container) return;
  const toast = document.createElement('div');
  toast.className = 'toast toast--' + kind;
  toast.setAttribute('role', 'status');
  toast.setAttribute('aria-live', 'polite');
  toast.textContent = message;
  container.appendChild(toast);
  requestAnimationFrame(() => toast.classList.add('is-visible'));
  setTimeout(() => {
    toast.classList.remove('is-visible');
    setTimeout(() => toast.remove(), 240);
  }, duration);
}

/**
 * Wire all <dialog> close buttons and backdrop clicks.
 */
export function wireDialogs() {
  document.addEventListener('click', (event) => {
    const target = event.target instanceof Element ? event.target.closest('[data-close]') : null;
    if (!target) return;
    const dialog = target.closest('dialog');
    if (dialog instanceof HTMLDialogElement) dialog.close();
  });

  document.addEventListener('click', (event) => {
    const dialog = event.target instanceof HTMLDialogElement ? event.target : null;
    if (!dialog) return;
    const rect = dialog.getBoundingClientRect();
    if (
      event.clientX < rect.left ||
      event.clientX > rect.right ||
      event.clientY < rect.top ||
      event.clientY > rect.bottom
    ) {
      dialog.close();
    }
  });

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      for (const dialog of document.querySelectorAll('dialog[open]')) {
        dialog.close();
      }
    }
  });
}

