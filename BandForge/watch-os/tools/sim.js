#!/usr/bin/env node
/*
 * sim.js -- headless mock of the Vela watch runtime.
 *
 * Loads the generated watch-os/src/assembled.js with optional JSON fixtures
 * substituted into the seven BANDFORGE_*_JSON tokens, records every object
 * and event the app creates, and lets tests click labels by their text.
 */
'use strict';
const fs = require('fs');
const vm = require('vm');
const path = require('path');

const ASSEMBLED = path.join(__dirname, '..', 'src', 'assembled.js');
const TOKENS = ['GMAIL', 'CHAT', 'TASKS', 'NOTES', 'CAL', 'MUSIC', 'DRAFT'];
const RES_SIZE = {};
try { for (const r of require('../../resources.json').resources) RES_SIZE[r.name] = { w: r.width || 42, h: r.height || 42 }; } catch (e) {}
function imgSize(src) { return RES_SIZE[src] || { w: 42, h: 42 }; }

function loadSource(fixtures) {
  let src = fs.readFileSync(ASSEMBLED, 'utf8');
  for (const name of TOKENS) {
    const marker = '/*BANDFORGE_' + name + '_JSON*/[]';
    if (src.indexOf(marker) < 0) throw new Error('missing token ' + name);
    if (fixtures && fixtures[name] !== undefined) {
      src = src.replace(marker, '/*BANDFORGE_' + name + '_JSON*/' + JSON.stringify(fixtures[name]));
    }
  }
  return src;
}

function boot(fixtures) {
  const objects = [];
  const intervals = [];
  const timeouts = [];
  const events = [];
  const problems = [];
  const world = { objects, intervals, timeouts, events, problems, exits: 0 };

  const sandbox = {
    console,
    Math,
    Date,
    JSON,
    String,
    Number,
    Array,
    Object,
    Boolean,
    RegExp,
    isNaN,
    parseInt,
    parseFloat,
    NaN,
    Infinity
  };

  sandbox.create_label = (parent, x, y, w, h) => {
    const o = { i: objects.length, kind: 'label', x, y, w, h, text: '', color: 0, font: 0, align: 0, visible: 0 };
    objects.push(o);
    return o;
  };
  sandbox.create_img = (parent, src, x, y) => {
    const o = { i: objects.length, kind: 'img', src, x, y, w: imgSize(src).w, h: imgSize(src).h, visible: 1 };
    objects.push(o);
    return o;
  };
  sandbox.set_label_font = (o, f) => { o.font = f; if (f !== 4163) problems.push('font ' + f + ' on object ' + o.i); };
  sandbox.set_label_content_align = (o, a) => { o.align = a; };
  sandbox.set_label_text = (o, t) => { o.text = '' + t; };
  sandbox.set_label_color = (o, c) => { o.color = c; };
  sandbox.set_obj_display = (o) => { o.visible = 1; };
  sandbox.set_obj_hidden = (o) => { o.visible = 0; };
  sandbox.set_img_src = (o, s) => { o.src = s; const z = imgSize(s); o.w = z.w; o.h = z.h; o.visible = 1; };
  sandbox.addEvent = (o, types, cb) => {
    if (!Array.isArray(types) || types.length !== 1 || types[0] !== 7) {
      problems.push('bad event types ' + JSON.stringify(types) + ' on object ' + o.i);
    }
    o.ev = o.ev || [];
    o.ev.push({ types: types.slice(), cb });
    events.push({ object: o.i, types: types.slice() });
  };
  sandbox.exit_game = () => { world.exits++; };
  sandbox.setInterval = (fn, ms) => { intervals.push({ fn, ms }); return intervals.length; };
  sandbox.clearInterval = () => {};
  sandbox.setTimeout = (fn, ms) => { timeouts.push({ fn, ms }); return timeouts.length; };
  sandbox.clearTimeout = () => {};

  world.sandbox = sandbox;
  try {
    vm.runInNewContext(loadSource(fixtures), sandbox, { timeout: 10000, filename: 'bdfos.js' });
  } catch (e) {
    world.bootError = e;
    problems.push('boot: ' + (e && e.stack ? e.stack.split('\n')[0] : e));
  }
  return world;
}

function visible(w) {
  return w.objects.filter((o) => o.visible);
}

function clickable(w) {
  return visible(w).filter((o) => o.ev && o.ev.length);
}

function overlapArea(a, b) {
  const x0 = Math.max(a.x, b.x), y0 = Math.max(a.y, b.y);
  const x1 = Math.min(a.x + (a.w || 0), b.x + (b.w || 0)), y1 = Math.min(a.y + (a.h || 0), b.y + (b.h || 0));
  return Math.max(0, x1 - x0) * Math.max(0, y1 - y0);
}

function resolveHit(w, label, target) {
  const cands = clickable(w).filter((o) => o !== label && overlapArea(o, label) > 0);
  if (!cands.length) return null;
  if (cands.length === 1) return cands[0];
  const parts = (label.text || '').split('  '); const segIdx = parts.indexOf(target || '');
  const idx2 = Math.max(0, (label.text || '').indexOf(target || '')); const tx = label.x + (label.w || 0) * idx2 / Math.max(1, (label.text || '').length);
  cands.sort((a, b) => overlapArea(b, label) - overlapArea(a, label) || a.i - b.i); const top = cands.filter((o) => overlapArea(o, label) === overlapArea(cands[0], label)); if (top.length > 1 && segIdx >= 0) { top.sort((a, b) => a.x - b.x); return top[Math.min(segIdx, top.length - 1)]; } top.sort((a, b) => Math.abs((a.x + (a.w || 0) / 2) - tx) - Math.abs((b.x + (b.w || 0) / 2) - tx) || a.i - b.i); return top[0];
  return cands[0];
}

function tap(w, o) {
  if (!o) throw new Error('tap: no object');
  let e = (o.ev || []).filter((x) => x.types.indexOf(7) >= 0)[0]; if (!e) { const hit = resolveHit(w, o, o.text || ''); if (hit) e = (hit.ev || []).filter((x) => x.types.indexOf(7) >= 0)[0]; }
  if (!e) throw new Error('tap: object ' + o.i + ' (' + (o.text || o.src) + ') has no click event');
  e.cb();
}

function byText(w, text, opts) {
  const exact = !opts || opts.exact !== false;
  const area = visible(w);
  const hit = area.filter((o) => o.kind === 'label' && (exact ? o.text === text : o.text.indexOf(text) >= 0));
  if (!hit.length) { const fbAll = area.filter((o) => o.kind === 'label' && o.text.indexOf(text) >= 0); const seg = fbAll.filter((o) => o.text.split('  ').indexOf(text) >= 0); const pool = seg.length ? seg : fbAll; for (const cand of pool) { const r2 = resolveHit(w, cand, text); if (r2) return r2; } throw new Error('no visible label "' + text + '"; visible: ' + JSON.stringify(texts(w))); }
  const resolved = resolveHit(w, hit[0], text); if (resolved) return resolved; if (exact) { const fbAll = area.filter((o) => o.kind === 'label' && o.text.indexOf(text) >= 0); const seg = fbAll.filter((o) => o.text.split('  ').indexOf(text) >= 0); const pool = seg.length ? seg : fbAll; for (const cand of pool) { const r2 = resolveHit(w, cand, text); if (r2) return r2; } } return hit[0];
}

function clickText(w, text, opts) {
  tap(w, byText(w, text, opts));
}

function clickContains(w, text) {
  return clickText(w, text, { exact: false });
}

function texts(w) {
  return visible(w).filter((o) => o.kind === 'label' && o.text !== '').map((o) => o.text);
}

function labelTexts(w) {
  return visible(w).filter((o) => o.kind === 'label').map((o) => o.text);
}

function rows(w) {
  return visible(w).filter((o) => o.kind === 'label' && o.text !== '' && o.y >= 90 && o.y <= 320 && o.w >= 120).sort((a, b) => a.y - b.y || a.x - b.x);
}

function tiles(w) {
  return clickable(w).filter((o) => o.kind === 'label' && o.y >= 100 && o.y <= 330 && o.w >= 60 && o.w < 120).sort((a, b) => a.y - b.y || a.x - b.x);
}

function pads(w) {
  return clickable(w).filter((o) => o.kind === 'img' && o.src === 'R_67.bin' && o.y >= 100 && o.y < 280)
    .sort((a, b) => a.y - b.y || a.x - b.x);
}

function clickImg(w, src, yMin, yMax) {
  const hit = clickable(w).filter((o) => o.kind === 'img' && o.src === src && (yMin === undefined || (o.y >= yMin && o.y <= yMax)));
  if (!hit.length) throw new Error('no clickable image "' + src + '"');
  tap(w, hit[0]);
}

function tick(w, n) {
  for (let i = 0; i < n; i++) {
    for (const it of w.intervals) it.fn();
  }
}

function dump(w) {
  return visible(w).filter((o) => o.kind === 'label' && o.text !== '')
    .sort((a, b) => a.y - b.y || a.x - b.x)
    .map((o) => ({ y: o.y, x: o.x, t: o.text, c: o.color, f: o.font }));
}

module.exports = { boot, tap, byText, clickText, clickContains, clickImg, texts, labelTexts, rows, tiles, pads, tick, dump, visible, clickable, TOKENS };

