// --why: the cascade of one selector's elements, against fixtures served over HTTP from the repository root: a rule
// that wins and one that loses with file:line, an inherited value, !important, a layer, an element inside a closed
// dialog, values that differ between widths and schemes, a dev server's transformed CSS, and a selector that matches
// nothing. Skipped when no Chrome/Chromium is installed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { join, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { why, formatWhy } from '../lib/why.js';
import { findBrowser } from '../lib/cdp.js';

let browser = null;
try { browser = findBrowser(); } catch {}
const root = fileURLToPath(new URL('../../..', import.meta.url));
const skip = !browser && 'no Chrome/Chromium found';

async function serve() {
  const srv = createServer(async (req, res) => {
    const path = decodeURIComponent(req.url.split('?')[0]);
    if (path === '/@vite/client') { res.setHeader('content-type', 'text/javascript'); res.end(''); return; }
    try {
      let body = await readFile(join(root, path), 'utf8');
      // as a dev server serves CSS: transformed, with an inlined import above the file's own text
      if (path.endsWith('/why-dev.css')) body = '/* inlined import */\n.imported { color: red; }\n\n\n' + body;
      res.setHeader('content-type', extname(path) === '.css' ? 'text/css' : 'text/html');
      res.end(body);
    } catch { res.statusCode = 404; res.end(); }
  });
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  return { srv, base: `http://127.0.0.1:${srv.address().port}/packages/inspect/test/fixtures/` };
}

const item = (el, key) => el.items.find(i => i.key === key);
const allWhere = ['1280 light', '1280 dark', '390 light', '390 dark'];

test('--why: winner and losers with file:line, inherited values, differences between schemes and widths', { skip }, async () => {
  const { srv, base } = await serve();
  try {
    const [r] = await why([`${base}why.html`], '.card h2', { settle: 100, root });
    assert.equal(r.count, 2);
    assert.equal(r.elements.length, 2);
    const [first] = r.elements;
    assert.equal(first.state, 'page');
    assert.match(first.selector, /h2 "First title"/);

    // color: a different rule wins in light and in dark, each with the rule it beat and why
    const color = item(first, 'color').variants;
    assert.equal(color.length, 2);
    const light = color.find(v => v.where.includes('1280 light')), dark = color.find(v => v.where.includes('1280 dark'));
    assert.deepEqual(light.where, ['1280 light', '390 light']);
    assert.equal(light.data[0].winner.source, 'why.css:7');
    assert.equal(light.data[0].winner.selector, '.card h2');
    assert.equal(light.data[0].value, 'rgb(34, 34, 34)');
    assert.deepEqual(light.data[0].losers.map(l => [l.source, l.reason]), [['why.css:4', 'specificity 0,0,1 < 0,1,1']]);
    assert.equal(dark.data[0].winner.source, 'why.css:19');
    assert.deepEqual(dark.data[0].winner.at, ['@media (prefers-color-scheme: dark)']);
    assert.deepEqual(dark.data[0].losers.map(l => [l.source, l.reason]), [['why.css:7', 'same specificity, comes earlier'], ['why.css:4', 'specificity 0,0,1 < 0,1,1']]);

    // inherited: named after the ancestor and the rule it comes from
    const font = item(first, 'font-family').variants;
    assert.equal(font.length, 1);
    assert.equal(font[0].data[0].winner.inheritedFrom, 'body');
    assert.equal(font[0].data[0].winner.source, 'why.css:2');

    // the box differs between widths; the browser's own styles get one line
    assert.equal(item(first, 'box').variants.length, 2);
    assert.match(item(first, 'defaults').variants[0].text, /^browser defaults: display: block; font-weight: 700$/);

    const text = formatWhy([r], { allWhere });
    assert.match(text, /"\.card h2": 2 elements/);
    assert.match(text, /color: rgb\(34, 34, 34\) ← `\.card h2 \{ color: #222 \}` \(why\.css:7\) \[1280 light, 390 light\]\n {8}loses: `h2 \{ color: red \}` \(why\.css:4\): specificity 0,0,1 < 0,1,1/);
    assert.match(text, /font-family: Georgia, serif ← inherited from body: `body \{ font-family: Georgia, serif \}` \(why\.css:2\)\n/);
    // the second card has the same rules: told once
    assert.match(text, /h2 "Second title" \(2 of 2, in page\)\n {4}box: .*\n {4}box: .*\n {4}layout and styles as for 1 of 2/);

    // padding: one rule at 1280, the @media one at 390 (asked for with props)
    const [p] = await why([`${base}why.html`], 'article.card', { settle: 100, root, props: ['padding'], max: 1 });
    const pad = item(p.elements[0], 'padding').variants;
    assert.deepEqual(pad.map(v => [v.where, v.data[0].value, v.data[0].winner.source]),
      [[['1280 light', '1280 dark'], '24px', 'why.css:12'], [['390 light', '390 dark'], '8px', 'why.css:15']]);
    assert.match(formatWhy([p], { allWhere }), /, the first 1 shown/);
  } finally { srv.close(); }
});

test('--why: an element inside a closed dialog, !important, layers, an inline <style>', { skip }, async () => {
  const { srv, base } = await serve();
  const one = { settle: 100, root, widths: [390], schemes: ['light'] };
  try {
    const [note] = await why([`${base}why.html`], '.note', one);
    assert.equal(note.count, 1);
    const el = note.elements[0];
    assert.equal(el.state, 'dialog dialog#detail');
    assert.ok(item(el, 'box').variants[0].data.box.width > 0, 'measured with its dialog open');
    assert.equal(item(el, 'color').variants[0].data[0].winner.source, 'why.css:30');

    const [tag] = await why([`${base}why.html`], '.tag', one);
    const c = item(tag.elements[0], 'color').variants[0].data[0];
    assert.equal(c.winner.important, true);
    assert.deepEqual(c.losers.map(l => [l.source, l.reason]), [['why.css:23', 'the winner is !important']]);

    const [lay] = await why([`${base}why.html`], '#lay', one);
    const p = item(lay.elements[0], 'padding').variants[0].data[0];
    assert.equal(p.winner.source, 'why.css:28');
    assert.deepEqual(p.losers.map(l => [l.source, l.reason]), [['why.css:26', 'layer order: @layer base < unlayered']]);
    // a rule in the page's own <style>, by its line in the HTML file; the flex parent in the layout
    assert.equal(item(lay.elements[0], 'flex').variants[0].data[0].winner.source, 'why.html:10');
    assert.match(item(lay.elements[0], 'layout').variants[0].text, /flex item of div\.row/);

    // wrapping text: what squeezes it, in the squeezed check's words
    const [desc] = await why([`${base}geometry-broken.html`], '#desc', one);
    assert.match(item(desc.elements[0], 'layout').variants[0].text, /its text runs onto \d+ lines\. It is a flex item that shrinks \(flex-shrink: 1\) next to a sibling that does not/);
  } finally { srv.close(); }
});

test('--why: a dev server\'s transformed CSS is looked up in the source file, the file alone without a unique match', { skip }, async () => {
  const { srv, base } = await serve();
  try {
    const [r] = await why([`${base}why-dev.html`], '.dev', { settle: 100, root, widths: [390], schemes: ['light'] });
    const el = r.elements[0];
    assert.equal(item(el, 'color').variants[0].data[0].winner.source, 'packages/inspect/test/fixtures/why-dev.css:3');
    assert.equal(item(el, 'padding').variants[0].data[0].winner.source, 'why-dev.css'); // padding: 4px is there twice
  } finally { srv.close(); }
});

test('--why: a selector that matches nothing exits with 2; an invalid one too', { skip }, async () => {
  const { srv, base } = await serve();
  try {
    const [r] = await why([`${base}why.html`], '.nothing', { settle: 100, root, widths: [390], schemes: ['light'] });
    assert.equal(r.count, 0);
    assert.match(formatWhy([r]), /"\.nothing" matches nothing, in the page or in any of its dialogs and popovers/);
    const cli = fileURLToPath(new URL('../bin/temper-inspect.js', import.meta.url));
    const run = args => new Promise(resolve => execFile(process.execPath, [cli, `${base}why.html`, ...args, '--widths', '390', '--schemes', 'light', '--settle', '100'],
      (e, stdout) => resolve({ code: e?.code ?? 0, stdout })));
    const none = await run(['--why', '#nope']);
    assert.equal(none.code, 2);
    assert.match(none.stdout, /matches nothing/);
    const bad = await run(['--why', 'p[']);
    assert.equal(bad.code, 2);
    assert.match(bad.stdout, /invalid selector "p\["/);
    const found = await run(['--why', '.note', '--json']);
    assert.equal(found.code, 0);
    assert.equal(JSON.parse(found.stdout)[0].elements[0].state, 'dialog dialog#detail');
  } finally { srv.close(); }
});
