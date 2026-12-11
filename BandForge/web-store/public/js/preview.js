/**
 * 192x490 canvas previews.
 *
 * Every card paints a real raster preview at the watch's native resolution.
 * A published PNG from Storage is layered on top when it loads; otherwise a
 * deterministic BDFOS screen is drawn from the listing metadata, so the grid
 * still looks like the watch even in demo mode.
 */
import { escapeHtml } from './ui.js'; // eslint-disable-line no-unused-vars

const PALETTES = [
  { top: '#0b1a15', bottom: '#050b09', accent: '#34d399', second: '#10b981', text: '#f3f4f6', muted: '#9ca3af' },
  { top: '#141008', bottom: '#080603', accent: '#f59e0b', second: '#b45309', text: '#fef3c7', muted: '#d6b46a' },
  { top: '#08131a', bottom: '#04090d', accent: '#38bdf8', second: '#0ea5e9', text: '#e0f2fe', muted: '#7dd3fc' },
  { top: '#160b12', bottom: '#0a0508', accent: '#f472b6', second: '#be185d', text: '#fce7f3', muted: '#f9a8d4' }
];

function hashString(value) {
  let hash = 2166136261;
  const text = String(value || 'bandforge');
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function mulberry32(seed) {
  let state = seed >>> 0;
  return () => {
    state += 0x6d2b79f5;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function roundRect(ctx, x, y, width, height, radius) {
  const r = Math.min(radius, width / 2, height / 2);
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + width, y, x + width, y + height, r);
  ctx.arcTo(x + width, y + height, x, y + height, r);
  ctx.arcTo(x, y + height, x, y, r);
  ctx.arcTo(x, y, x + width, y, r);
  ctx.closePath();
}

function truncate(text, length) {
  const value = String(text || '');
  return value.length > length ? value.slice(0, Math.max(0, length - 1)) + '~' : value;
}

function words(value, max) {
  return String(value || '')
    .toUpperCase()
    .replace(/[^A-Z0-9 ]/g, ' ')
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, max);
}

function drawStatus(ctx, palette, item) {
  ctx.fillStyle = palette.muted;
  ctx.font = '600 9px "Space Grotesk", "Inter", sans-serif';
  ctx.textAlign = 'left';
  ctx.fillText('BandForge', 16, 23);
  ctx.textAlign = 'right';
  ctx.fillText(item.verified ? 'VERIFIED  78%' : '78%', 176, 23);
  ctx.strokeStyle = 'rgba(243,244,246,0.14)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(16, 32);
  ctx.lineTo(176, 32);
  ctx.stroke();
}

function drawWatchface(ctx, palette, item, random) {
  ctx.textAlign = 'center';
  ctx.fillStyle = palette.accent;
  ctx.font = '500 10px "Inter", sans-serif';
  ctx.fillText('DUBLIN', 96, 64);

  ctx.fillStyle = palette.text;
  ctx.font = '700 44px "Space Grotesk", "Segoe UI", sans-serif';
  ctx.fillText('10:24', 96, 112);

  ctx.fillStyle = palette.muted;
  ctx.font = '600 9px "Inter", sans-serif';
  ctx.fillText('MON 08 DEC 2026', 96, 130);

  const arcX = 96;
  const arcY = 250;
  const radius = 62;
  ctx.lineWidth = 5;
  ctx.strokeStyle = 'rgba(255,255,255,0.08)';
  ctx.beginPath();
  ctx.arc(arcX, arcY, radius, Math.PI * 0.75, Math.PI * 2.25);
  ctx.stroke();
  ctx.strokeStyle = palette.accent;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.arc(arcX, arcY, radius, Math.PI * 0.75, Math.PI * 0.75 + Math.PI * 1.5 * 0.72);
  ctx.stroke();
  ctx.lineCap = 'butt';

  ctx.fillStyle = palette.text;
  ctx.font = '700 22px "Space Grotesk", sans-serif';
  ctx.fillText('6,420', arcX, arcY + 2);
  ctx.fillStyle = palette.muted;
  ctx.font = '600 8px "Inter", sans-serif';
  ctx.fillText('STEPS', arcX, arcY + 16);

  const metrics = [
    ['HEART', '68 BPM'],
    ['BATTERY', '78%'],
    ['NEXT', 'FAJR 06:12']
  ];
  metrics.forEach(([label, value], index) => {
    const y = 352 + index * 34;
    ctx.textAlign = 'left';
    ctx.fillStyle = palette.muted;
    ctx.font = '600 8px "Inter", sans-serif';
    ctx.fillText(label, 20, y);
    ctx.textAlign = 'right';
    ctx.fillStyle = palette.text;
    ctx.font = '600 10px "Space Grotesk", sans-serif';
    ctx.fillText(value, 172, y);
    ctx.strokeStyle = 'rgba(255,255,255,0.08)';
    ctx.beginPath();
    ctx.moveTo(20, y + 11);
    ctx.lineTo(172, y + 11);
    ctx.stroke();
  });

  ctx.textAlign = 'center';
  ctx.fillStyle = palette.second;
  ctx.font = '600 8px "Inter", sans-serif';
  ctx.fillText(truncate(words(item.title, 3).join(' '), 22), 96, 462);

  for (let i = 0; i < 5; i += 1) {
    ctx.fillStyle = i < 2 ? palette.accent : 'rgba(255,255,255,0.14)';
    ctx.beginPath();
    ctx.arc(80 + i * 8, 476, 1.6, 0, Math.PI * 2);
    ctx.fill();
  }
  void random;
}

function drawApp(ctx, palette, item, random) {
  ctx.textAlign = 'left';
  ctx.fillStyle = palette.accent;
  ctx.font = '600 9px "Inter", sans-serif';
  ctx.fillText(truncate(words(item.title, 3).join(' '), 24), 16, 58);

  ctx.fillStyle = palette.text;
  ctx.font = '700 17px "Space Grotesk", sans-serif';
  ctx.fillText('BandForge', 16, 82);

  const labels = words(item.title, 4);
  const fallback = ['BandForge Mail', 'BandForge Tasks', 'BandForge Notes', 'BandForge Remote'];
  while (labels.length < 4) labels.push(fallback[labels.length]);

  const originX = 16;
  const originY = 104;
  const tile = 76;
  const gap = 8;
  for (let index = 0; index < 4; index += 1) {
    const column = index % 2;
    const row = Math.floor(index / 2);
    const x = originX + column * (tile + gap);
    const y = originY + row * (tile + gap);
    const selected = index === 0;
    ctx.fillStyle = selected ? palette.accent : 'rgba(255,255,255,0.055)';
    roundRect(ctx, x, y, tile, tile, 12);
    ctx.fill();
    if (!selected) {
      ctx.strokeStyle = 'rgba(255,255,255,0.1)';
      ctx.stroke();
    }
    ctx.fillStyle = selected ? '#04110c' : palette.text;
    ctx.font = '700 22px "Space Grotesk", sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(labels[index][0] || 'B', x + tile / 2, y + 36);
    ctx.font = '600 7px "Inter", sans-serif';
    ctx.fillText(truncate(labels[index], 10), x + tile / 2, y + 56);
  }

  ctx.textAlign = 'left';
  ctx.fillStyle = palette.muted;
  ctx.font = '600 8px "Inter", sans-serif';
  ctx.fillText('PAGE 1 / 2', 16, 300);

  const bars = 5 + Math.floor(random() * 3);
  for (let i = 0; i < bars; i += 1) {
    const width = 24 + Math.floor(random() * 120);
    ctx.fillStyle = 'rgba(255,255,255,0.1)';
    roundRect(ctx, 16, 316 + i * 20, 160, 10, 5);
    ctx.fill();
    ctx.fillStyle = i === 0 ? palette.accent : i % 2 === 0 ? palette.second : palette.accent;
    roundRect(ctx, 16, 316 + i * 20, width, 10, 5);
    ctx.fill();
  }

  ctx.fillStyle = palette.text;
  ctx.font = '600 8px "Space Grotesk", sans-serif';
  ctx.fillText(truncate(item.version || '1.0.0', 16), 16, 458);
  ctx.textAlign = 'right';
  ctx.fillStyle = palette.muted;
  ctx.fillText('FONT 4163', 176, 458);

  ctx.textAlign = 'center';
  for (let i = 0; i < 2; i += 1) {
    ctx.fillStyle = i === 0 ? palette.accent : 'rgba(255,255,255,0.16)';
    ctx.beginPath();
    ctx.arc(88 + i * 8, 476, 1.7, 0, Math.PI * 2);
    ctx.fill();
  }
}

function drawBase(ctx, palette, item) {
  const gradient = ctx.createLinearGradient(0, 0, 0, 490);
  gradient.addColorStop(0, palette.top);
  gradient.addColorStop(1, palette.bottom);
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, 192, 490);

  const glow = ctx.createRadialGradient(96, 120, 10, 96, 120, 180);
  glow.addColorStop(0, palette.accent + '26');
  glow.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, 192, 490);

  ctx.strokeStyle = 'rgba(255,255,255,0.035)';
  ctx.lineWidth = 1;
  for (let y = 40; y < 490; y += 32) {
    ctx.beginPath();
    ctx.moveTo(0, y + 0.5);
    ctx.lineTo(192, y + 0.5);
    ctx.stroke();
  }

  drawStatus(ctx, palette, item);
}

function drawCoverImage(ctx, url) {
  const image = new Image();
  image.crossOrigin = 'anonymous';
  const paint = () => {
    try {
      ctx.drawImage(image, 0, 0, 192, 490);
    } catch {
      /* the procedural preview remains if the image cannot be drawn */
    }
  };
  image.addEventListener('load', paint, { once: true });
  image.addEventListener(
    'error',
    () => {
      const retry = new Image();
      retry.addEventListener('load', () => ctx.drawImage(retry, 0, 0, 192, 490), { once: true });
      retry.src = url;
    },
    { once: true }
  );
  image.src = url;
}

/**
 * Paint one card preview.
 * @param {HTMLCanvasElement} canvas
 * @param {object} item store listing
 */
export function paintPreview(canvas, item) {
  if (!(canvas instanceof HTMLCanvasElement) || !item) return;
  const key = String(item.id) + '|' + String(item.previewUrl || '');
  if (canvas.dataset.painted === key) return;
  canvas.dataset.painted = key;
  canvas.width = 192;
  canvas.height = 490;

  const context = canvas.getContext('2d');
  if (!context) return;
  const palette = PALETTES[hashString(item.id + '|' + item.title) % PALETTES.length];
  const random = mulberry32(hashString(item.id + item.title + item.version));

  drawBase(context, palette, item);
  if (item.type === 'watchface') drawWatchface(context, palette, item, random);
  else drawApp(context, palette, item, random);

  canvas.setAttribute(
    'aria-label',
    escapeHtml(item.title) + ' ' + (item.type === 'watchface' ? 'watchface' : 'BandForge OS app') + ' preview'
  );

  if (item.previewUrl) drawCoverImage(context, item.previewUrl);
}
