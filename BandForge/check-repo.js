#!/usr/bin/env node
/*
 * check-repo.js -- static integration audit for BandForge.
 *
 *   node check-repo.js
 *
 * No JDK/Android SDK is required. It catches the mistakes that actually break
 * multi-agent handoffs:
 *   - leftover TODO/FIXME/placeholder markers
 *   - Kotlin package declaration vs. directory
 *   - unbalanced braces/parens/brackets (strings and comments stripped)
 *   - imports of com.bandforge.app.* that do not resolve to a file
 *   - manifest components that do not exist
 *   - BandForgeRepository methods that DefaultBandForgeRepository does not override
 *   - duplicate Kotlin class declarations
 *   - web store required element ids / config values
 */
const fs = require('fs');
const path = require('path');

const ROOT = __dirname;
const results = [];
const pass = (m) => results.push(['PASS', m]);
const fail = (m) => results.push(['FAIL', m]);
const warn = (m) => results.push(['WARN', m]);

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name === '.git' || e.name === 'build' || e.name === '.gradle') continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out); else out.push(p);
  }
  return out;
}
const files = walk(ROOT);
const rel = (p) => path.relative(ROOT, p).replace(/\\/g, '/');
const kotlin = files.filter((f) => f.endsWith('.kt'));
const codeFiles = files.filter((f) => /\.(kt|js|py|html|css|json|kts|xml|toml)$/.test(f));

/* 1. no placeholders ---------------------------------------------------- */
const badMarkers = [];
for (const f of codeFiles) {
  if (/README|ARCHITECTURE|CONTRACT|check-repo\.js/i.test(f)) continue;
  const t = fs.readFileSync(f, 'utf8');
  const hits = t.match(/\b(TODO|FIXME|XXX|PLACEHOLDER)\b/g);
  if (hits) badMarkers.push(rel(f) + ' (' + [...new Set(hits)].join(',') + ')');
}
badMarkers.length ? fail('placeholder markers: ' + badMarkers.join('; ')) : pass('no TODO/FIXME/PLACEHOLDER markers in source');

/* 2. brace balance ------------------------------------------------------ */
function strip(src) {
  let out = '', i = 0;
  const n = src.length;
  while (i < n) {
    const c = src[i], d = src[i + 1];
    if (c === '/' && d === '/') { while (i < n && src[i] !== '\n') i++; continue; }
    if (c === '/' && d === '*') { i += 2; while (i < n && !(src[i] === '*' && src[i + 1] === '/')) i++; i += 2; continue; }
    if (src.startsWith('"""', i)) { i += 3; while (i < n && !src.startsWith('"""', i)) i++; i += 3; continue; }
    if (c === '"' || c === '\'') {
      const q = c; i++;
      while (i < n) {
        if (src[i] === '\\') { i += 2; continue; }
        if (src[i] === q) { i++; break; }
        i++;
      }
      out += '""'; continue;
    }
    if (c === '`') {
      i++;
      while (i < n) {
        if (src[i] === '\\') { i += 2; continue; }
        if (src[i] === '`') { i++; break; }
        i++;
      }
      out += '``'; continue;
    }
    out += c; i++;
  }
  return out;
}
const unbalanced = [];
for (const f of kotlin) {
  const s = strip(fs.readFileSync(f, 'utf8'));
  let b = 0, p = 0, k = 0;
  for (const c of s) {
    if (c === '{') b++; else if (c === '}') b--;
    else if (c === '(') p++; else if (c === ')') p--;
    else if (c === '[') k++; else if (c === ']') k--;
  }
  if (b || p || k) unbalanced.push(rel(f) + ' {}= ' + b + ' ()= ' + p + ' []= ' + k);
}
unbalanced.length ? fail('unbalanced Kotlin: ' + unbalanced.join('; ')) : pass(kotlin.length + ' Kotlin files balanced');

/* 3. package vs directory ---------------------------------------------- */
const pkgBad = [];
for (const f of kotlin) {
  const t = fs.readFileSync(f, 'utf8');
  const m = t.match(/^package\s+([\w.]+)/m);
  if (!m) { pkgBad.push(rel(f) + ' (no package)'); continue; }
  const expect = 'com.bandforge.app.' + path.relative(path.join(ROOT, 'android-app', 'app', 'src', 'main', 'java', 'com', 'bandforge', 'app'), path.dirname(f)).replace(/\\/g, '.');
  const want = expect.replace(/\.$/, '');
  if (m[1] !== want) pkgBad.push(rel(f) + ' package ' + m[1] + ' != ' + want);
}
pkgBad.length ? fail('package mismatch: ' + pkgBad.join('; ')) : pass('all Kotlin packages match directories');

/* 4. internal imports resolve ------------------------------------------ */
const javaRoot = path.join(ROOT, 'android-app', 'app', 'src', 'main', 'java');
const classIndex = new Set();
const symbolIndex = new Set();
for (const f of kotlin) {
  const t = fs.readFileSync(f, 'utf8');
  const pkg = (t.match(/^package\s+([\w.]+)/m) || [, ''])[1];
  const re = /\b(?:class|interface|object|enum class|data class|sealed class|sealed interface|abstract class)\s+([A-Z]\w*)/g;
  let m;
  while ((m = re.exec(t))) { classIndex.add(pkg + '.' + m[1]); symbolIndex.add(pkg + '.' + m[1]); }
  /* top-level composables / helpers (column 0) */
  const fre = /^(?:@\w+(?:\([^)]*\))?\s*)*(?:private |internal |public )?(?:suspend )?fun\s+([A-Za-z_]\w*)/gm;
  while ((m = fre.exec(t))) symbolIndex.add(pkg + '.' + m[1]);
  const vre = /^(?:private |internal |public )?(?:val|var)\s+([A-Za-z_]\w*)/gm;
  while ((m = vre.exec(t))) symbolIndex.add(pkg + '.' + m[1]);
  const tre = /^typealias\s+([A-Za-z_]\w*)/gm;
  while ((m = tre.exec(t))) symbolIndex.add(pkg + '.' + m[1]);
}
const unresolved = [];
for (const f of kotlin) {
  const t = fs.readFileSync(f, 'utf8');
  const re = /^import\s+(com\.bandforge\.app\.[\w.]+)/gm;
  let m;
  while ((m = re.exec(t))) {
    const imp = m[1];
    /* wildcard imports end in a dot; the package itself is the target */
    if (imp.endsWith('.')) continue;
    /* R and BuildConfig are generated by AGP, not declared in source */
    if (imp === 'com.bandforge.app.R' || imp === 'com.bandforge.app.BuildConfig') continue;
    if (!symbolIndex.has(imp) && !classIndex.has(imp)) unresolved.push(rel(f) + ' -> ' + imp);
  }
}
unresolved.length ? fail('unresolved internal imports: ' + [...new Set(unresolved)].join('; ')) : pass('all com.bandforge.app imports resolve');

/* 5. manifest components exist ----------------------------------------- */
const manifest = path.join(ROOT, 'android-app', 'app', 'src', 'main', 'AndroidManifest.xml');
if (fs.existsSync(manifest)) {
  const mf = fs.readFileSync(manifest, 'utf8');
  const names = [...mf.matchAll(/android:name="\.([\w.]+)"/g)].map((m) => 'com.bandforge.app.' + m[1]);
  const missing = names.filter((n) => !classIndex.has(n));
  missing.length ? fail('manifest classes missing: ' + missing.join(', ')) : pass(names.length + ' manifest components resolve');
} else fail('AndroidManifest.xml missing');

/* 6. repository overrides ---------------------------------------------- */
const contracts = kotlin.find((f) => /core[\\/]Contracts\.kt$/.test(f));
const impl = kotlin.find((f) => /data[\\/]DefaultBandForgeRepository\.kt$/.test(f));
if (contracts && impl) {
  const c = fs.readFileSync(contracts, 'utf8');
  const i = fs.readFileSync(impl, 'utf8');
  const ifaceStart = c.indexOf('interface BandForgeRepository');
  const iface = ifaceStart >= 0 ? c.slice(ifaceStart) : '';
  const methods = [...iface.matchAll(/suspend fun\s+(\w+)\s*\(/g)].map((m) => m[1]);
  const missing = methods.filter((m) => !new RegExp('override\\s+suspend\\s+fun\\s+' + m + '\\s*\\(').test(i));
  missing.length ? fail('repository missing overrides: ' + missing.join(', ')) : pass(methods.length + ' repository methods implemented');
} else fail('Contracts.kt or DefaultBandForgeRepository.kt missing');

/* 7. duplicate classes -------------------------------------------------- */
const owners = new Map();
for (const f of kotlin) {
  const t = fs.readFileSync(f, 'utf8');
  const pkg = (t.match(/^package\s+([\w.]+)/m) || [, ''])[1];
  const re = /\b(?:class|interface|object|enum class|data class|sealed class|sealed interface)\s+([A-Z]\w*)/g;
  let m;
  while ((m = re.exec(t))) {
    const k = pkg + '.' + m[1];
    if (owners.has(k)) warn('duplicate declaration ' + k + ' in ' + rel(f) + ' and ' + owners.get(k));
    else owners.set(k, rel(f));
  }
}

/* 8. web store ---------------------------------------------------------- */
const web = path.join(ROOT, 'web-store', 'public');
if (fs.existsSync(path.join(web, 'app.js'))) {
  const app = fs.readFileSync(path.join(web, 'app.js'), 'utf8');
  const html = fs.readFileSync(path.join(web, 'index.html'), 'utf8');
  const ids = ['store-grid', 'search-input', 'mockups'];
  const missing = ids.filter((id) => !html.includes('id="' + id + '"'));
  missing.length ? fail('web store missing ids: ' + missing.join(', ')) : pass('web store shell ids present');
  const forbidden = ['upload-modal', 'auth-key-modal', 'account-button', 'report-modal'];
  const present = forbidden.filter((id) => html.includes('id="' + id + '"'));
  present.length
    ? fail('web store must stay read-only but exposes: ' + present.join(', '))
    : pass('web store is browse + download only');
  const checks = ['0x1234A55A', '638121', '0x2F6BD', 'bandforge-47576'];
  const absent = checks.filter((s) => !app.includes(s) && !html.includes(s));
  absent.length ? fail('web store missing: ' + absent.join(', ')) : pass('web store binary checks present');
  const bundles = [
    'bdfos-1.0.bin',
    'salah-dublin.bin',
    'clicker20.bin',
    'xiaomi-band-8-little-dinosaur.bin',
    'jump-jump-v1.0.bin',
    'mb8-bird-1.0.0.bin',
    'mb8-100f-1.0.0.bin'
  ];
  const missingBundles = bundles.filter((name) => !fs.existsSync(path.join(web, 'downloads', name)));
  missingBundles.length
    ? fail('web store downloads missing: ' + missingBundles.join(', '))
    : pass(bundles.length + ' web bundles hosted');
  if (!app.includes('bandforge-47576')) fail('Firebase project id missing from web app'); else pass('Firebase project wired');
} else fail('web-store/public/app.js missing');

/* 9. watch bins --------------------------------------------------------- */
for (const b of ['watch-os/bandforge_os.bin', 'watch-os/hello_bfos.bin', 'standalone-bins/clicker20/out/clicker20.bin', 'standalone-bins/salah-dublin/out/salah_dublin.bin']) {
  const p = path.join(ROOT, b);
  if (!fs.existsSync(p)) { fail(b + ' missing'); continue; }
  const buf = fs.readFileSync(p);
  const magic = buf.readUInt32LE(0);
  const tr = [...buf.subarray(0x2F6BD, 0x2F6C0)].join(',');
  if (magic === 0x1234A55A && tr === '68,30,0' && buf.length === 638121) pass(b + ' ' + buf.length + ' B / magic / trailer');
  else fail(b + ' bad size/magic/trailer (' + buf.length + ' B)');
}

/* the flashed asset must be byte-identical to the audited watch bin */
const flashed = path.join(ROOT, 'android-app', 'app', 'src', 'main', 'assets', 'bandforge_os.bin');
const source = path.join(ROOT, 'watch-os', 'bandforge_os.bin');
if (fs.existsSync(flashed) && fs.existsSync(source)) {
  fs.readFileSync(flashed).equals(fs.readFileSync(source))
    ? pass('Android asset matches watch-os/bandforge_os.bin')
    : fail('Android asset differs from watch-os/bandforge_os.bin');
} else fail('Android bandforge_os.bin asset missing');

const failed = results.filter((r) => r[0] === 'FAIL').length;
for (const [k, m] of results) console.log(k + '  ' + m);
console.log('\n' + (failed ? failed + ' FAIL' : 'all checks passed'));
process.exit(failed ? 1 : 0);
