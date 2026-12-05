// The structure checks (headings, landmarks, names of dialogs and menus, label in name, focus under aria-hidden) and
// --outline (the accessibility tree as text), against their fixtures served over HTTP from the repository root.
// Skipped when no Chrome/Chromium is installed; the outline's text functions are tested without one.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inspect } from '../lib/inspect.js';
import { findBrowser, launch } from '../lib/cdp.js';
import { install } from '../lib/audit.js';
import { formatOutline, diffOutline, outlineLines } from '../lib/outline.js';

let browser = null;
try { browser = findBrowser(); } catch {}
const skip = !browser && 'no Chrome/Chromium found';
const root = fileURLToPath(new URL('../../..', import.meta.url));
const CODES = ['heading', 'landmark', 'name', 'label-in-name', 'hidden-focus', 'internal'];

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
// A temp dir of its own: other test files launch browsers in parallel, and their profiles would show up in a shared one.
async function withTmp(fn) {
  const tmp = mkdtempSync(join(tmpdir(), 'temper-inspect-test-')), prev = process.env.TMPDIR;
  process.env.TMPDIR = tmp;
  try { return await fn(); } finally {
    if (prev === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = prev;
    rmSync(tmp, { recursive: true, force: true });
  }
}

test('structure checks: each fires on structure-broken.html, none on the look-alikes of structure-clean.html', { skip }, () => withTmp(async () => {
  const { srv, base } = await serve();
  try {
    const { findings } = await inspect(['structure-broken', 'structure-clean'].map(f => `${base}${f}.html`), { schemes: ['light'], settle: 100 });
    const ours = findings.filter(f => CODES.includes(f.code));
    const of = file => ours.filter(f => f.url.endsWith(file));
    assert.deepEqual(of('structure-clean.html').map(f => `${f.state} ${f.code} ${f.selector} ${f.message}`), []);

    const broken = of('structure-broken.html');
    assert.deepEqual(broken.filter(f => f.where.length !== 2).map(f => `${f.code} ${f.selector} ${f.where}`), [], 'the same at both widths');
    assert.deepEqual(broken.map(f => `${f.state} | ${f.severity} ${f.code} ${f.selector.split(' "')[0]}`).sort(), [
      'dialog dialog#edit | warning name dialog#edit',
      'page | error hidden-focus a#hidden-link',
      'page | error hidden-focus button#hidden-button',
      'page | warning heading h2#mail', // no h1
      'page | warning heading h3#empty',
      'page | warning heading h4#skipped',
      'page | warning label-in-name a#more',
      'page | warning label-in-name button#send',
      'page | warning label-in-name input#email',
      'page | warning landmark ', // no main
      'page | warning landmark nav', // two unnamed navigations
      'popover div#menu | info name div#menu',
    ]);
    const message = selector => broken.find(f => f.selector.startsWith(selector)).message;
    assert.match(message('h4#skipped'), /^h4 "Unread" follows h2 "Mail": it skips level 3/);
    assert.match(message('h2#mail'), /no h1: its outline starts at h2 "Mail"/);
    assert.match(message('button#send'), /it reads "Send", but its accessible name is "Submit form" \(from aria-label\)/);
    assert.match(message('a#more'), /"Read more", but its accessible name is "Pricing details" \(from aria-labelledby\)/);
    assert.match(message('input#email'), /its label reads "Email", but its accessible name is "Your address"/);
    assert.match(message('a#hidden-link'), /inside div#decor, which has aria-hidden="true"/);
    assert.match(broken.find(f => f.code === 'landmark' && !f.selector).message, /no main landmark, but has banner, navigation/);
    assert.match(message('dialog#edit'), /no accessible name.*point aria-labelledby at its heading/);
  } finally {
    srv.close();
  }
}));

// The checks need no DevTools: the Vite plugin runs the same audit in the developer's tab, with only check() and checkOpen().
test('structure checks run in the page alone, as in the Vite plugin, and an open dialog is checked as its own state', { skip }, () => withTmp(async () => {
  const { srv, base } = await serve();
  const b = await launch(browser, { share: [], timeout: 30000 });
  try {
    const page = await b.newPage();
    await page.goto(`${base}structure-broken.html`, { width: 1280, height: 900, scheme: 'light', settle: 100 });
    await page.evaluate(`(${install.toString()})(${JSON.stringify({ overlays: false, overlayWait: 0 })})`);
    const codes = list => list.filter(f => CODES.includes(f.code)).map(f => f.code).sort();
    assert.deepEqual(codes(await page.evaluate(`window.__tsi.check('page')`)),
      ['heading', 'heading', 'heading', 'hidden-focus', 'hidden-focus', 'label-in-name', 'label-in-name', 'label-in-name', 'landmark', 'landmark']);
    await page.evaluate(`document.getElementById('edit').showModal()`);
    await new Promise(r => setTimeout(r, 400));
    const open = await page.evaluate('window.__tsi.checkOpen()');
    assert.deepEqual(open.map(o => `${o.state}: ${codes(o.findings)}`), ['dialog dialog#edit: name']);
  } finally {
    await b.close();
    srv.close();
  }
}));

test('--outline: the accessibility tree as a short outline, once, with what differs at another width', { skip }, () => withTmp(async () => {
  const { srv, base } = await serve();
  try {
    const url = `${base}outline.html`;
    const { outlines } = await inspect([url], { schemes: ['light', 'dark'], settle: 100, outline: true });
    // once per state and width: the color scheme changes nothing in the tree
    assert.deepEqual(outlines.map(o => `${o.state} ${o.width}`),
      ['page 1280', 'dialog dialog#add 1280', 'popover div#drawer 1280', 'page 390', 'dialog dialog#add 390', 'popover div#drawer 390']);
    const text = formatOutline(outlines);
    assert.equal(text.split('\n  dialog')[0], `${url}
  page "Contacts"
    banner
      link "Caley"
      navigation "Main"
        link "Mail"
        link "Contacts" (current page)
    main
      heading 1 "Contacts"
      "All your contacts, sorted by name."
      searchbox "Search"
      checkbox "Favourites only" (checked)
      button "Export" (disabled)
      list (6 items)
        listitem: link "Ada Lovelace"
        … 5 more like it
      button "Add contact"
    at 390, instead:
      in banner:
      -   navigation "Main" (and 2 lines inside)
      +   button "Open menu" (collapsed)`);
    assert.match(text, /\n  dialog dialog#add: dialog "Add contact"\n    heading 2 "Add contact"\n    form\n      textbox "Name" \(invalid, required\)\n      button "Save"\n/);
    // --json: the same tree as data, folded the same way
    const list = outlines.find(o => o.state === 'page' && o.width === 1280).tree.children[1].children.find(c => c.role === 'list');
    assert.deepEqual(list, { role: 'list', count: 6, children: [{ role: 'listitem', children: [{ role: 'link', name: 'Ada Lovelace' }] }, { more: 5, after: 1 }] });
    // a cap per state
    assert.match(formatOutline(outlines, { lines: 3 }), /page "Contacts"\n    banner\n      link "Caley"\n      navigation "Main"\n    … 12 more lines \(--outline-lines to show more\)/);
  } finally {
    srv.close();
  }
}));

test('outline text: inline small boxes, fold like siblings, diff by width', () => {
  const tree = { role: 'page', children: [
    { role: 'navigation', name: 'Main', children: [{ role: 'link', name: 'A' }, { role: 'link', name: 'B' }] },
    { role: 'list', count: 2, children: [{ role: 'listitem', children: [{ role: 'text', name: 'One' }, { role: 'button', name: 'Remove' }] }, { role: 'listitem', children: [{ role: 'text', name: 'Two' }] }] },
    { role: 'button' },
  ] };
  const lines = outlineLines(tree);
  assert.deepEqual(lines, ['navigation "Main"', '  link "A"', '  link "B"', 'list (2 items)', '  listitem: "One", button "Remove"', '  listitem: "Two"', 'button (no name)']);
  const narrow = ['navigation "Main"', '  link "A"', 'button "Menu"', 'list (2 items)', '  listitem: "One", button "Remove"', '  listitem: "Two"', 'button (no name)'];
  assert.deepEqual(diffOutline(lines, narrow), [{ context: 'navigation "Main"', lines: ['-   link "B"', '+ button "Menu"'] }]);
  // a removed box is one line, with what it held counted
  assert.deepEqual(diffOutline(lines, lines.slice(3)), [{ context: null, lines: ['- navigation "Main" (and 2 lines inside)'] }]);
  assert.deepEqual(diffOutline(lines, lines), []);
  // a state that only shows at some widths, and one that renders at none
  const text = formatOutline([
    { url: 'u', state: 'page', width: 1280, tree }, { url: 'u', state: 'page', width: 390, tree },
    { url: 'u', state: 'popover div#d', width: 1280, tree: null }, { url: 'u', state: 'popover div#d', width: 390, tree: { role: 'generic', children: [{ role: 'link', name: 'X' }] } },
    { url: 'u', state: 'dialog dialog#e', width: 1280, tree: null }, { url: 'u', state: 'dialog dialog#e', width: 390, tree: null },
  ]);
  assert.match(text, /\n  popover div#d \[only at 390\]\n    link "X"\n  dialog dialog#e: not rendered at 1280, 390$/);
  assert.doesNotMatch(text, /instead/);
});
