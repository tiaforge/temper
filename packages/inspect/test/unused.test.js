// --unused: the rules of the page's own CSS that matched no element in any state, width, scheme or page checked.
// The fixtures are served over HTTP from the repository root; a second server is another origin, and a path under
// /node_modules/ is a library's. The browser tests are skipped when no Chrome/Chromium is installed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inspect } from '../lib/inspect.js';
import { findBrowser, launch } from '../lib/cdp.js';
import { install } from '../lib/audit.js';
import { formatUnused, locateRule } from '../lib/unused.js';

let browser = null;
try { browser = findBrowser(); } catch {}
const root = fileURLToPath(new URL('../../..', import.meta.url));
const fixtures = fileURLToPath(new URL('./fixtures/', import.meta.url));

async function serve() {
  const other = createServer(async (req, res) => {
    res.setHeader('access-control-allow-origin', '*');
    res.setHeader('content-type', 'text/css');
    res.end(await readFile(join(fixtures, 'unused-lib.css')));
  });
  await new Promise(r => other.listen(0, '127.0.0.1', r));
  const srv = createServer(async (req, res) => {
    try {
      const path = decodeURIComponent(req.url.split('?')[0]);
      let body = await readFile(path.startsWith('/node_modules/') ? join(fixtures, 'unused-lib.css') : join(root, path));
      if (extname(path) === '.html') body = String(body).replace(/__OTHER__/g, `http://127.0.0.1:${other.address().port}`).replace(/__FIXTURES__/g, fixtures);
      res.setHeader('content-type', extname(path) === '.css' ? 'text/css' : 'text/html');
      res.end(body);
    } catch { res.statusCode = 404; res.end(); }
  });
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  return { close: () => { srv.close(); other.close(); }, base: `http://127.0.0.1:${srv.address().port}/packages/inspect/test/fixtures/` };
}

// A run with its own temp dir (other test files launch browsers in parallel), from the repository root, so files
// are named from there.
async function isolated(fn) {
  const tmp = mkdtempSync(join(tmpdir(), 'temper-inspect-test-'));
  const prevTmp = process.env.TMPDIR, prevDir = process.cwd();
  process.env.TMPDIR = tmp;
  process.chdir(root);
  try {
    return await fn();
  } finally {
    process.chdir(prevDir);
    if (prevTmp === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = prevTmp;
    rmSync(tmp, { recursive: true, force: true });
  }
}
const run = (urls, opts) => isolated(async () => (await inspect(urls, { settle: 100, onRetry: () => {}, ...opts, unused: true })).unused);

const css = 'packages/inspect/test/fixtures/unused.css';
// parseCSS lives inside install() (which runs in the page); it uses nothing around it, so it can be taken out and run here
const source = install.toString(), start = source.indexOf('  function parseCSS(text) {');
const parseCSS = new Function(`${source.slice(start, source.indexOf('\n  }\n', start) + 4)}; return parseCSS;`)();
// every style rule with its declarations, nested ones and those in at-rules too: `.a { color: red }`
const rulesOf = text => (function flat(items) {
  return items.flatMap(n => n.t === 'rule' ? [`${n.sel} { ${n.body.filter(d => d.t === 'decl').map(d => `${d.prop}: ${d.value}`).join('; ')} }`, ...flat(n.body)] : n.body ? flat(n.body) : []);
})(parseCSS(text));
const lines = r => r.from == null ? '?' : r.to > r.from ? `${r.from}–${r.to}` : `${r.from}`;
const ranges = (u, file) => u.files.find(f => f.file === file)?.ranges.map(r => `${lines(r)} ${r.rules.map(x => x.selector).join(', ')}${r.shared ? ' (shared)' : ''}`);
const listed = (list, file = css) => list.filter(x => x.file === file).map(x => `${x.line} ${x.selector} | ${x.why ?? x.reason ?? x.states.join(' ')}`);

test('unused rules across pages, states, widths and schemes; what is not judged, and why', { skip: !browser && 'no Chrome/Chromium found' }, async () => {
  const { close, base } = await serve();
  try {
    const u = await run([`${base}unused-a.html`, `${base}unused-b.html`], {});
    assert.deepEqual([u.pages, u.states], [2, 3]); // a: the page and its dialog; b: the page
    // the same sheet under another query string is one file; a library's sheet (node_modules, another origin) is in no list
    assert.deepEqual(u.files.map(f => f.file), ['packages/inspect/test/fixtures/unused-gone.css', 'packages/inspect/test/fixtures/unused-src.scss', css]);
    assert.ok(!JSON.stringify(u).includes('vendor-dead'));
    // plainly dead: folded where nothing but comments stands between them, a whole @media when all of it is dead, and a
    // rule on the line of a used one on its own, to be edited rather than deleted. Used: .narrow (only at 390), .darkonly
    // (only in dark), .in-dialog (only once the dialog's button was clicked), .second-only (on the second page only).
    assert.deepEqual(ranges(u, css), [
      '3–6 .dead-1, .dead-2, .dead-3',
      '9 .ghost:hover',
      '20 .dead-same-line (shared)',
      '20 .dead-same-line-2 (shared)',
      '21–24 .dead-in-media, .dead-in-media-2',
    ]);
    const f = u.files.find(f => f.file === css);
    assert.deepEqual([f.rules, f.unused, f.whole], [25, 8, undefined]);
    assert.ok(u.files.find(f => f.file.endsWith('unused-gone.css')).whole);
    // a range that is not shared can be deleted as it is: then exactly its rules are gone, and the rest parses as before
    const file = readFileSync(join(root, css), 'utf8');
    for (const r of f.ranges.filter(r => !r.shared)) {
      const rest = file.split('\n').filter((_, i) => i + 1 < r.from || i + 1 > r.to).join('\n');
      assert.deepEqual(rulesOf(rest), rulesOf(file).filter(x => !r.rules.some(d => x.startsWith(d.selector + ' {'))), `${r.from}–${r.to}`);
    }
    // a dev server's output of a preprocessed file: lines of the source, found by selector or by a declaration
    assert.deepEqual(ranges(u, 'packages/inspect/test/fixtures/unused-src.scss'), ['8 .panel .dead-inner', '11–13 .scss-dead']);
    assert.deepEqual(listed(u.maybe), [
      '17 .menu.is-open | .is-open is named in the page\'s scripts or markup',
      '18 .menu [aria-expanded="true"] | [aria-expanded] is a state set on interaction',
      '19 .panel[data-state="loading"] | [data-state] is named in the page\'s scripts or markup',
    ]);
    assert.deepEqual(listed(u.notJudged), [
      '13 .wide | @media (min-width: 1600px): no checked width or scheme matches',
      '14 .card | @media print: print styles',
    ]);
    assert.deepEqual(listed(u.stateOnly), ['8 .card:hover | :hover', '10 .card:not(:focus-visible) | :focus-visible']);
    // --read-in-js is named in a script, spin is animated
    assert.deepEqual([u.keyframes, u.fontFaces, u.customProperties].map(l => l.map(d => `${d.line} ${d.name}`)),
      [['27 never'], ['30 Nowhere Sans'], ['28 --dead-var']]);

    const text = formatUnused(u);
    assert.match(text, /^unused CSS: rules of the page's own stylesheets that matched no element on 2 pages, in 3 states, at 1280 and 390, light and dark\n\("unused" means: in the states this run reached\./);
    assert.match(text, /\n {2}packages\/inspect\/test\/fixtures\/unused\.css → 8 of 25 rules unused\n {4}3–6 {4}\.dead-1, \.dead-2, \.dead-3 \(3 rules\)\n {4}9 {6}\.ghost:hover\n/);
    assert.match(text, /\n {2}packages\/inspect\/test\/fixtures\/unused-gone\.css → all 2 rules unused: the file can probably go\n {2}packages\/inspect\/test\/fixtures\/unused-src/);
    assert.match(text, /\n {4}20 {5}\.dead-same-line \(shares lines with CSS that stays: edit them, do not delete them\)\n/);
    assert.match(text, /\nnot judged \(they depend on a condition this run did not reach\): 2 rules\n {4}packages\/inspect\/test\/fixtures\/unused\.css:13 {2}\.wide {2}\(@media \(min-width: 1600px\): no checked width or scheme matches\)\n/);
  } finally { close(); }
});

test('what a run does not reach is not called unused: one width, one scheme, no dialogs, one page', { skip: !browser && 'no Chrome/Chromium found' }, async () => {
  const { close, base } = await serve();
  try {
    const u = await run([`${base}unused-a.html`], { widths: [1280], schemes: ['light'], overlays: false });
    assert.equal(u.states, 1);
    assert.deepEqual(listed(u.notJudged).filter(l => /narrow|darkonly/.test(l)), [
      '11 .narrow | @media (max-width: 500px): no checked width or scheme matches',
      '12 .darkonly | @media (prefers-color-scheme: dark): no checked width or scheme matches',
    ]);
    // the dialog was not opened, but the script that fills it names the class
    assert.ok(listed(u.maybe).includes('15 .in-dialog | .in-dialog is named in the page\'s scripts or markup'));
    // on this page nothing has it, and no script names it
    assert.ok(ranges(u, css).includes('16 .second-only'), ranges(u, css).join('\n'));
  } finally { close(); }
});

// Chrome's own rule usage tracking, through the same states, must not have used any rule the report calls unused. (It
// is no substitute for the report: it counts a :hover rule, and rules for the content of a closed dialog, as unused.)
test('no rule reported unused was used by the browser in the same states', { skip: !browser && 'no Chrome/Chromium found' }, async () => {
  const { close, base } = await serve();
  try {
    const urls = [`${base}unused-a.html`, `${base}unused-b.html`];
    const u = await run(urls, {});
    const used = new Set(), dead = u.files.find(f => f.file === css).ranges.flatMap(r => r.rules.map(x => `${x.line} ${x.selector}`));
    await isolated(async () => {
      const b = await launch(browser);
      try {
        for (const url of urls) for (const width of [1280, 390]) for (const scheme of ['light', 'dark']) {
          const page = await b.newPage(), sheets = new Map();
          page.on('CSS.styleSheetAdded', ({ header }) => sheets.set(header.styleSheetId, header.sourceURL));
          await page.send('DOM.enable'); await page.send('CSS.enable'); await page.send('CSS.startRuleUsageTracking');
          await page.goto(url, { width, height: 900, scheme, settle: 100 });
          await page.evaluate(`(${install.toString()})({ overlays: true, overlayWait: 100 }); window.__tsi.prepare()`);
          for (let i = 0, n = await page.evaluate('window.__tsi.list()'); i < n; i++)
            if (await page.evaluate(`window.__tsi.open(${i})`)) await page.evaluate(`window.__tsi.close(${i})`);
          for (const { styleSheetId, startOffset, endOffset, used: yes } of (await page.send('CSS.stopRuleUsageTracking')).ruleUsage) {
            if (!yes || !sheets.get(styleSheetId)?.includes('/unused.css')) continue;
            const { text } = await page.send('CSS.getStyleSheetText', { styleSheetId });
            used.add(`${text.slice(0, startOffset).split('\n').length} ${text.slice(startOffset, endOffset).split('{')[0].trim()}`);
          }
          await page.close();
        }
      } finally { await b.close(); }
    });
    assert.ok(used.has('2 .used') && used.has('11 .narrow') && used.has('12 .darkonly'), [...used].join('\n')); // the keys line up
    assert.deepEqual(dead.filter(d => used.has(d)), []);
  } finally { close(); }
});

test('the line of a rule in a preprocessed file, and where it ends', () => {
  const src = ['// x', '$gap: 4px;', '', '.panel {', '  padding: $gap;', '  .used-inner { color: red; }', '', '  .dead-inner { color: blue; }', '}', '',
    '.scss-dead,', '.other {', '  margin: 3px; /* } */', '  content: "}";', '}', '.a { color: red; }', '.b { color: red; }'];
  const at = (raw, decl, served = new Map([[raw, 1]])) => locateRule(src, { raw, decl }, served);
  assert.deepEqual(at('.scss-dead, .other', { prop: 'margin', value: '3px' }), { line: 11, end: 15 }); // by its selector; braces in comments and strings skipped
  assert.deepEqual(at('.panel .dead-inner', { prop: 'color', value: 'blue' }), { line: 8, end: 8 }); // by its declaration
  assert.deepEqual(at('.panel', { prop: 'padding', value: '4px' }), { line: 4, end: 9 }); // the selector, though a variable gave the value
  assert.equal(at('.gone', { prop: 'color', value: 'red' }), null); // its declaration is there twice: no line rather than a wrong one
  assert.equal(at('.panel', { prop: 'padding', value: '4px' }, new Map([['.panel', 2]])), null); // served twice: the selector says nothing
});
