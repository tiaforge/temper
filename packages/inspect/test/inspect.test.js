// The inspector against its fixtures, served over HTTP from the repository root (they load ../../../../src/all.css):
// every check fires on broken.html, rows.html is clean, and state.html's dialogs are opened through their openers.
// Skipped when no Chrome/Chromium is installed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inspect, format, NO_GUTTERS } from '../lib/inspect.js';
import { findBrowser, launch } from '../lib/cdp.js';
import { install } from '../lib/audit.js';

let browser = null;
try { browser = findBrowser(); } catch {}
const root = fileURLToPath(new URL('../../..', import.meta.url));

async function serve() {
  const srv = createServer(async (req, res) => {
    try {
      const body = await readFile(join(root, decodeURIComponent(req.url.split('?')[0])));
      res.setHeader('content-type', extname(req.url) === '.css' ? 'text/css' : 'text/html');
      res.end(body);
    } catch { res.statusCode = 404; res.end(); }
  });
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  return { srv, base: `http://127.0.0.1:${srv.address().port}/packages/inspect/test/fixtures/` };
}

test('fixtures: every check on broken.html, a clean page, dialogs opened through their openers', { skip: !browser && 'no Chrome/Chromium found' }, async () => {
  const { srv, base } = await serve();
  // A temp dir of its own: other test files launch browsers in parallel, and their profiles would show up in a shared one.
  const tmp = mkdtempSync(join(tmpdir(), 'temper-inspect-test-'));
  const prevTmp = process.env.TMPDIR;
  process.env.TMPDIR = tmp;
  try {
    const sheet = join(tmp, 'sheet');
    const { findings, sheets, shots } = await inspect(['broken', 'rows', 'state'].map(f => `${base}${f}.html`), { settle: 200, sheet });
    const of = (file, state = 'page') => findings.filter(f => f.url.endsWith(file) && f.state === state);
    const codes = list => [...new Set(list.map(f => `${f.severity} ${f.code}`))].sort();
    const all = ['1280 light', '1280 dark', '390 light', '390 dark'];

    // broken.html: overflow, contrast (light mode only: #bbb on white), unlabeled icon button, placeholder-only field,
    // image without alt, a button covered by a pseudo-element, and a dialog with margin: 0 stuck in the corner
    assert.deepEqual(codes(of('broken.html')), ['error alt', 'error contrast', 'error label', 'error overflow', 'info heading', 'info landmark', 'warning covered', 'warning label']);
    const contrast = of('broken.html').find(f => f.code === 'contrast');
    assert.match(contrast.selector, /^p\.faint/);
    assert.deepEqual(contrast.where.sort(), ['1280 light', '390 light']);
    assert.deepEqual(of('broken.html').find(f => f.code === 'overflow').where.length, all.length);
    assert.deepEqual(codes(of('broken.html', 'dialog dialog#d1')), ['error position', 'warning state']);

    // rows.html: a form dialog and a menu popover, both opened by clicking their button; no errors or warnings anywhere
    assert.deepEqual(findings.filter(f => f.url.endsWith('rows.html') && f.severity !== 'info'), []);
    assert.deepEqual(of('rows.html', 'dialog dialog#f').map(f => `${f.code} ${f.selector}`), ['opened button "Open form"']);
    assert.deepEqual(of('rows.html', 'popover div#m').map(f => f.code), ['opened']);

    // state.html: the detail dialog is opened by its card button (so its content is filled in by the app), the nested
    // confirm dialog through the detail dialog's button, and the orphan dialog directly, with a warning that it is empty
    assert.deepEqual(of('state.html', 'dialog dialog#detail').map(f => `${f.severity} ${f.code}`), ['info opened']);
    assert.match(of('state.html', 'dialog dialog#confirm').find(f => f.code === 'opened').selector, /^#detail button/);
    assert.deepEqual(codes(of('state.html', 'dialog dialog#orphan')), ['warning state']);
    assert.deepEqual(findings.filter(f => f.url.endsWith('state.html') && f.severity === 'error'), []);

    // the text report: grouped by page and state, infos hidden unless verbose
    const text = format(findings, { allWhere: all });
    assert.match(text, /broken\.html\n  page\n    error overflow: div\.wide/);
    assert.match(text, /\[1280 light, 390 light\]/);
    assert.doesNotMatch(text, /rows\.html/);
    assert.match(text, /5 error\(s\), 4 warning\(s\) \(\d+ info hidden/);
    assert.match(format(findings, { allWhere: all, verbose: true }), /rows\.html\n  page\n(    info .*\n)+  dialog dialog#f\n    info opened/);
    // --sheet: a scaled-down contact sheet per page (state.html has 4 states, 3 per sheet), and every state at full size
    assert.deepEqual(sheets.filter(f => f.includes('state-html')).map(f => f.slice(sheet.length + 1)).sort(),
      ['packages-inspect-test-fixtures-state-html-1.png', 'packages-inspect-test-fixtures-state-html-2.png']);
    const detail = shots.filter(s => s.url.endsWith('state.html') && s.state === 'dialog dialog#detail');
    assert.deepEqual(detail.map(s => `${s.width} ${s.scheme}`), all);
    const png = readFileSync(detail.find(s => s.width === 390).file);
    assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [390, 900]);
    assert.match(detail[0].file, /packages-inspect-test-fixtures-state-html\/01-dialog-dialog-detail-1280-light\.png$/);
    rmSync(sheet, { recursive: true });
    // the browser profile is removed (also when the browser is a Flatpak, whose /tmp is not ours)
    assert.deepEqual(readdirSync(tmp), []);
  } finally {
    if (prevTmp === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = prevTmp;
    rmSync(tmp, { recursive: true, force: true });
    srv.close();
  }
});

test('--cookie and --header reach pages behind a login', { skip: !browser && 'no Chrome/Chromium found' }, async () => {
  // A protected page: clean with the session cookie and the token, an image without alt (an error) without them.
  const seen = [];
  const srv = createServer((req, res) => {
    seen.push({ url: req.url, cookie: req.headers.cookie ?? '', token: req.headers['x-token'] ?? '' });
    const ok = /(^|; )session=abc 123($|;)/.test(req.headers.cookie ?? '') && req.headers['x-token'] === 't1';
    res.setHeader('content-type', 'text/html');
    res.end(`<!doctype html><html lang="en"><meta name="viewport" content="width=device-width"><title>t</title><main><h1>Private</h1>${ok ? '' : '<img src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7">'}</main></html>`);
  });
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${srv.address().port}/private`;
  const opts = { widths: [390], schemes: ['light'], settle: 50, overlays: false };
  try {
    const anon = await inspect([url], opts);
    assert.deepEqual(anon.findings.map(f => f.code), ['alt']);
    seen.length = 0;
    const authed = await inspect([url], { ...opts, cookies: [{ name: 'session', value: 'abc 123' }], headers: { 'X-Token': 't1' } });
    assert.deepEqual(authed.findings, []);
    assert.ok(seen.some(r => r.url === '/private' && r.token === 't1' && r.cookie.includes('session=abc 123')), JSON.stringify(seen));
  } finally {
    srv.close();
  }
});

test('an overlay the user opened is checked as its own state, and findings carry the data-tm-src of their element', { skip: !browser && 'no Chrome/Chromium found' }, async () => {
  const { srv, base } = await serve();
  const tmp = mkdtempSync(join(tmpdir(), 'temper-inspect-test-'));
  const prevTmp = process.env.TMPDIR;
  process.env.TMPDIR = tmp;
  const b = await launch(browser, { share: [], timeout: 30000 });
  try {
    const page = await b.newPage();
    await page.goto(`${base}broken.html`, { width: 1280, height: 900, scheme: 'light', settle: 200 });
    await page.evaluate(`(${install.toString()})(${JSON.stringify({ overlays: false, overlayWait: 0 })})`);
    await page.evaluate(`document.querySelector('p.faint').setAttribute('data-tm-src', 'src/Page.svelte:7')`);
    assert.deepEqual(await page.evaluate('window.__tsi.checkOpen()'), []); // nothing is open yet
    const contrast = (await page.evaluate(`window.__tsi.check('page')`)).find(f => f.code === 'contrast');
    assert.equal(contrast.src, 'src/Page.svelte:7');
    // the user opens the dialog: it is checked as a state of its own, with the overlay checks
    await page.evaluate(`document.getElementById('d1').showModal()`);
    await new Promise(r => setTimeout(r, 500)); // the dialog animates in; the dev client waits too (delay)
    const open = await page.evaluate('window.__tsi.checkOpen()');
    assert.deepEqual(open.map(o => o.state), ['dialog dialog#d1']);
    assert.deepEqual(open[0].findings.filter(f => f.severity !== 'info').map(f => `${f.severity} ${f.code}`), ['error position']);
    // and checking leaves the page as it was: the next page check is the same as before
    assert.ok((await page.evaluate(`window.__tsi.check('page')`)).some(f => f.code === 'contrast'));
  } finally {
    await b.close();
    if (prevTmp === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = prevTmp;
    rmSync(tmp, { recursive: true, force: true });
    srv.close();
  }
});

// An opener that renders but sits off the page (an app's off-canvas drawer, closed on phones) is not one a user can
// click: a click opened the menu anchored off-screen and reported it outside the viewport, an error of the inspector's.
test('a popover whose button is off-screen is opened directly and said so, not reported as off-screen', { skip: !browser && 'no Chrome/Chromium found' }, async () => {
  const { srv, base } = await serve();
  const tmp = mkdtempSync(join(tmpdir(), 'temper-inspect-test-'));
  const prevTmp = process.env.TMPDIR;
  process.env.TMPDIR = tmp;
  try {
    const { findings } = await inspect([`${base}drawer.html`], { settle: 200, schemes: ['light'] });
    const menu = width => findings.filter(f => f.state === 'popover div#account-menu' && f.where.includes(`${width} light`));
    assert.deepEqual(menu(1280).map(f => `${f.severity} ${f.code}`), ['info opened']);
    assert.deepEqual(menu(390).map(f => `${f.severity} ${f.code} ${f.message}`), ['info state opened directly because its button is hidden or off-screen at this width']);
    assert.deepEqual(findings.filter(f => f.severity === 'error'), []);
  } finally {
    if (prevTmp === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = prevTmp;
    rmSync(tmp, { recursive: true, force: true });
    srv.close();
  }
});

// With hidden scrollbars a reserved gutter took 15px that no screen has: while a modal dialog was open on a page that
// scrolls (temper's scroll lock reserves the page's gutter), the page and its dialogs were laid out 15px narrower, so a
// dialog whose content just fits a phone was reported as overflowing, a sheet's row as wrapped, and the screenshots
// showed a bottom sheet stopping short of the right edge.
test('the scroll lock of an open dialog costs no width: no findings or shots that only the reserved gutter makes', { skip: !browser && 'no Chrome/Chromium found' }, async () => {
  const { srv, base } = await serve();
  const tmp = mkdtempSync(join(tmpdir(), 'temper-inspect-test-'));
  const prevTmp = process.env.TMPDIR;
  process.env.TMPDIR = tmp;
  try {
    const { findings } = await inspect([`${base}locked.html`], { widths: [390], schemes: ['light'], settle: 100 });
    assert.deepEqual(findings.filter(f => f.code !== 'opened').map(f => `${f.state} ${f.severity} ${f.code} ${f.selector}`), []);
    // the layout the inspector sees while the sheet is open: as wide as the screen, the page did not narrow
    const b = await launch(browser, { share: [], timeout: 30000 });
    try {
      const page = await b.newPage();
      await page.goto(`${base}locked.html`, { width: 390, height: 900, scheme: 'light', settle: 100 });
      const measure = `(async () => { const d = document.getElementById('actions'); d.showModal(); d.getAnimations().forEach(a => a.finish());
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))); // the scroll-driven lock
        const r = [Math.round(d.getBoundingClientRect().width), Math.round(document.querySelector('main').getBoundingClientRect().width)]; d.close(); return r; })()`;
      const plain = await page.evaluate(measure);
      await page.evaluate(NO_GUTTERS);
      assert.deepEqual([plain, await page.evaluate(measure)], [[375, 375], [390, 390]], 'without the fix the gutter takes 15px; with it none');
    } finally { await b.close(); }
  } finally {
    if (prevTmp === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = prevTmp;
    rmSync(tmp, { recursive: true, force: true });
    srv.close();
  }
});
