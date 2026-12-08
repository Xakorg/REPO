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
    const o = { i: objects.length, kind: 'img', src, x, y, w: 0, h: 0, visible: 1 };
    objects.push(o);
    return o;
  };
  sandbox.set_label_font = (o, f) => { o.font = f; if (f !== 4163) problems.push('font ' + f + ' on object ' + o.i); };
  sandbox.set_label_content_align = (o, a) => { o.align = a; };
  sandbox.set_label_text = (o, t) => { o.text = '' + t; };
  sandbox.set_label_color = (o, c) => { o.color = c; };
  sandbox.set_obj_display = (o) => { o.visible = 1; };
  sandbox.set_obj_hidden = (o) => { o.visible = 0; };
  sandbox.set_img_src = (o, s) => { o.src = s; o.visible = 1; };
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

function tap(w, o) {
  if (!o) throw new Error('tap: no object');
  const e = (o.ev || []).filter((x) => x.types.indexOf(7) >= 0)[0];
  if (!e) throw new Error('tap: object ' + o.i + ' (' + (o.text || o.src) + ') has no click event');
  e.cb();
}

function byText(w, text, opts) {
  const exact = !opts || opts.exact !== false;
  const area = clickable(w);
  const hit = area.filter((o) => o.kind === 'label' && (exact ? o.text === text : o.text.indexOf(text) >= 0));
  if (!hit.length) throw new Error('no clickable label "' + text + '"; visible: ' + JSON.stringify(texts(w)));
  return hit[0];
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
  return clickable(w).filter((o) => o.kind === 'label' && o.text !== '' && o.y >= 140 && o.y <= 300 && o.w >= 120).sort((a, b) => a.y - b.y || a.x - b.x);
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

