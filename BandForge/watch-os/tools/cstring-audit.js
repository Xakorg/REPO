#!/usr/bin/env node
/*
 * cstring-audit.js -- proves the JS slot survives a real Vela C-string load.
 *
 * Xiaomi Vela copies the slot into a C string and hands it to QuickJS. That
 * means the slot must contain no NUL byte before the trailer, no CR/LF, no
 * control or non-ASCII byte, and the Base85 payload inside L("...") must not
 * contain an unescaped quote, apostrophe or backslash. This tool extracts the
 * exact bytes 0x2CF56..0x2F6BD from a shipped bin, evaluates the C string up
 * to the first NUL in an isolated vm context with Vela stubs, and fails on any
 * SyntaxError, runtime error or widget-budget overflow.
 */
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const JS_OFF = 0x2CF56;
const SLOT = 10087;
const TRAILER = 0x2F6BD;
const SIZE = 638121;
const MAGIC = 0x1234A55A;
const MAX_OBJECTS = 34;

let pass = 0;
const fails = [];
function ok(cond, msg) {
  if (cond) { pass++; } else { fails.push(msg); console.log('FAIL ' + msg); }
}

function audit(file) {
  const name = path.basename(file);
  if (!fs.existsSync(file)) { ok(false, name + ': missing'); return; }
  const b = fs.readFileSync(file);

  ok(b.length === SIZE, name + ': ' + b.length + ' B, expected ' + SIZE);
  ok(b.readUInt32LE(0) === MAGIC, name + ': magic 0x' + b.readUInt32LE(0).toString(16));
  ok(b.slice(TRAILER, TRAILER + 3).toString('hex') === '441e00', name + ': trailer');
  if (b.length !== SIZE) return;

  const slot = b.slice(JS_OFF, JS_OFF + SLOT);
  const firstNul = slot.indexOf(0);
  ok(firstNul < 0, name + ': NUL byte at slot offset ' + firstNul);
  const cstr = slot.slice(0, firstNul < 0 ? SLOT : firstNul);

  let bad = 0, badAt = -1;
  for (let i = 0; i < cstr.length; i++) {
    const c = cstr[i];
    if (c < 0x20 || c > 0x7e) { bad++; if (badAt < 0) badAt = i; }
  }
  ok(bad === 0, name + ': ' + bad + ' non-printable bytes, first at ' + badAt);
  ok(cstr.toString('latin1').indexOf('\r') < 0 && cstr.toString('latin1').indexOf('\n') < 0,
    name + ': CR/LF in slot');

  /* the Base85 argument of the single eval loader call (packed bins only) */
  const text = cstr.toString('latin1');
  const packedBin = text.indexOf('eval(L(') >= 0;
  if (packedBin) {
    const m = text.match(/L\("([\s\S]*?)"\)/);
    ok(!!m, name + ': no L("...") payload found');
    if (m) {
      const payload = m[1];
      ok(payload.length > 100, name + ': payload only ' + payload.length + ' chars');
      ok(payload.indexOf('"') < 0, name + ': quote inside Base85 payload');
      ok(payload.indexOf("'") < 0, name + ': apostrophe inside Base85 payload');
      ok(payload.indexOf('\\') < 0, name + ': backslash inside Base85 payload');
      let weird = 0;
      for (let i = 0; i < payload.length; i++) {
        const c = payload.charCodeAt(i);
        if (c < 0x21 || c > 0x7e) weird++;
      }
      ok(weird === 0, name + ': ' + weird + ' bytes outside 0x21-0x7E in payload');
    }
  } else {
    ok(text.indexOf('eval(L(') < 0, name + ': stray eval loader');
    console.log(name.padEnd(22) + 'plain JS (no packed loader)');
  }

  const tokens = text.match(/BANDFORGE_[A-Z]+_JSON/g) || [];
  ok(tokens.length === 7, name + ': ' + tokens.length + ' data tokens, expected 7');

  /* isolated Vela stub runtime: no require, no process, hard timeout */
  const objects = [];
  let exits = 0;
  const sandbox = {
    create_label: (parent, x, y, w, h) => {
      const o = { kind: 'label', x, y, w, h, text: '', font: 0, color: 0 };
      objects.push(o);
      return o;
    },
    create_img: (parent, src, x, y) => {
      const o = { kind: 'img', src, x, y };
      objects.push(o);
      return o;
    },
    set_label_font: (o, f) => { o.font = f; },
    set_label_content_align: () => {},
    set_label_text: (o, t) => { o.text = '' + t; },
    set_label_color: () => {},
    set_obj_display: () => {},
    set_obj_hidden: () => {},
    set_img_src: () => {},
    addEvent: () => {},
    exit_game: () => { exits++; },
    setInterval: () => 1,
    clearInterval: () => {},
    setTimeout: () => 1,
    clearTimeout: () => {}
  };
  sandbox.console = { log: () => {}, error: () => {} };

  let err = null;
  try {
    const script = new vm.Script(text, { filename: name + ':slot' });
    script.runInNewContext(sandbox, { timeout: 5000 });
  } catch (e) {
    err = e;
  }
  ok(!err, name + ': C-string eval threw ' + (err && err.message));
  if (!err) {
    ok(objects.length > 0, name + ': app created no widgets');
    ok(objects.length <= MAX_OBJECTS, name + ': ' + objects.length + ' widgets, budget ' + MAX_OBJECTS);
    ok(sandbox.create_label !== undefined, name + ': sandbox intact');
  }
  console.log(name.padEnd(22) + objects.length + ' widgets  ' +
    (err ? 'EVAL FAILED: ' + err.message : 'C-string eval OK'));
}

function main() {
  const root = path.join(__dirname, '..');
  audit(path.join(root, 'bandforge_os.bin'));
  audit(path.join(root, 'hello_bfos.bin'));
  console.log('\n' + pass + ' checks passed, ' + fails.length + ' failed');
  if (fails.length) process.exit(1);
}

if (require.main === module) main();
module.exports = { audit };
