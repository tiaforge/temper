// --sheet's pictures of a part of the page, against fixtures served over HTTP from the repository root: a crop per
// finding (crop.html: a finding far down a long page, in a scrolling box, a tall one, one in a dialog, one about no
// element) and the screens below the first (crop.html's long page with a sticky header, shell.html's scrolling pane,
// crop.html's dialog with scrolling content). The pictures must leave the page as it was: the findings of a run with
// --sheet are those of a run without. Skipped when no Chrome/Chromium is installed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inflateSync } from 'node:zlib';
import { inspect, format } from '../lib/inspect.js';
import { findBrowser } from '../lib/cdp.js';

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

/** Decodes a PNG as Chrome writes it (8 bits, RGB or RGBA, not interlaced): { width, height, at(x, y) -> [r, g, b] }. */
function png(file) {
  const buf = readFileSync(file), idat = [];
  let width, height, channels;
  for (let i = 8; i < buf.length;) {
    const len = buf.readUInt32BE(i), type = buf.toString('latin1', i + 4, i + 8), data = buf.subarray(i + 8, i + 8 + len);
    if (type === 'IHDR') { width = data.readUInt32BE(0); height = data.readUInt32BE(4); channels = { 2: 3, 6: 4 }[data[9]]; assert.equal(data[8], 8); }
    if (type === 'IDAT') idat.push(data);
    i += 12 + len;
  }
  const raw = inflateSync(Buffer.concat(idat)), stride = width * channels, px = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    const f = raw[y * (stride + 1)], row = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1)), o = y * stride;
    for (let x = 0; x < stride; x++) {
      const a = x >= channels ? px[o + x - channels] : 0, b = y ? px[o - stride + x] : 0, c = x >= channels && y ? px[o - stride + x - channels] : 0;
      const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
      px[o + x] = row[x] + [0, a, b, (a + b) >> 1, pa <= pb && pa <= pc ? a : pb <= pc ? b : c][f];
    }
  }
  return { width, height, at: (x, y) => [...px.subarray(y * stride + x * channels, y * stride + x * channels + 3)] };
}
const has = (img, rgb) => { for (let y = 0; y < img.height; y++) for (let x = 0; x < img.width; x++) if (img.at(x, y).every((v, i) => Math.abs(v - rgb[i]) < 8)) return true; return false; };
const MAGENTA = [255, 0, 255], GREEN = [0, 255, 0];

test('--sheet: a crop per finding, the screens below the first, and the page left as it was', { skip: !browser && 'no Chrome/Chromium found' }, async () => {
  const { srv, base } = await serve();
  // A temp dir of its own: other test files launch browsers in parallel, and their profiles would show up in a shared one.
  const tmp = mkdtempSync(join(tmpdir(), 'temper-inspect-test-'));
  const prevTmp = process.env.TMPDIR;
  process.env.TMPDIR = tmp;
  try {
    const urls = ['crop', 'shell', 'broken'].map(f => `${base}${f}.html`);
    const sheet = join(tmp, 'sheet');
    const { findings, shots } = await inspect(urls, { settle: 200, sheet });
    const find = (file, code, selector, state = 'page') => findings.find(f => f.url.endsWith(file) && f.state === state && f.code === code && f.selector.startsWith(selector));

    // the page as it was: a run without --sheet finds the same
    const plain = await inspect(urls, { settle: 200 });
    const key = f => JSON.stringify({ ...f, crop: undefined });
    assert.deepEqual(findings.map(key).sort(), plain.findings.map(key).sort());

    // a crop for an element far down the page, at the first width and scheme where it occurs, marked
    const far = find('crop.html', 'contrast', 'p#far');
    assert.ok(far.crop.file.startsWith(join(sheet, 'packages-inspect-test-fixtures-crop-html', 'crops', 'contrast-')));
    assert.match(far.crop.file, /contrast-\d-1280-light\.png$/);
    assert.deepEqual([far.crop.width, far.crop.scheme, far.crop.note], [1280, 'light', undefined]);
    let img = png(far.crop.file);
    assert.ok(img.width >= 320 && img.width <= 1280 && img.height >= 160 && img.height <= 200, `${img.width}×${img.height}`);
    assert.ok(has(img, MAGENTA), 'the element is marked');
    // a 20px icon button gets its surroundings: the smallest crop
    img = png(find('crop.html', 'label', 'button').crop.file);
    assert.deepEqual([img.width, img.height], [320, 160]);
    assert.ok(has(img, MAGENTA));
    // in a scrolling box; a block taller than a crop shows its top, and says so
    assert.ok(existsSync(find('crop.html', 'contrast', 'p#inbox').crop.file));
    const tall = find('crop.html', 'contrast', 'div#tall').crop;
    assert.match(tall.note, /^shows \d+×\d+ of \d+×1400px$/);
    assert.ok(png(tall.file).height <= 600);
    // inside a dialog: taken while it is open (closed, its text has no box and gets no crop)
    const fine = find('crop.html', 'contrast', 'p#fine', 'dialog dialog#long');
    assert.ok(has(png(fine.crop.file), MAGENTA));
    // in an app shell's scrolling pane
    assert.ok(existsSync(find('shell.html', 'contrast', 'p#bottom').crop.file));
    // none for a finding about no element, nor for info without verbose
    assert.equal(find('crop.html', 'lang', '').crop, undefined);
    assert.equal(find('crop.html', 'opened', 'button', 'dialog dialog#long').crop, undefined);
    // one where the finding is about the element's place on the screen: not scrolled away from it
    assert.ok(has(png(find('broken.html', 'overflow', 'div.wide').crop.file), MAGENTA));
    // the text report names it
    assert.ok(format(findings).includes(`p#far text contrast 1.84:1, needs 4.5:1 (#bbbbbb on #f6fbff) [1280 light, 390 light] (crop: ${far.crop.file})`));

    // below the fold: the long page's screens go down to its end, under the sticky header; the first screen does not
    const shot = (file, state = 'page') => shots.find(s => s.url.endsWith(file) && s.state === state && s.width === 1280 && s.scheme === 'light');
    for (const s of [shot('crop.html'), shot('shell.html')]) {
      assert.ok(s.more.length >= 2 && s.shown === s.height && s.height > 2400, JSON.stringify(s));
      assert.ok(!has(png(s.file), GREEN));
      img = png(s.more.at(-1));
      assert.deepEqual([img.width, img.height], [1280, 900]);
      assert.ok(has(img, GREEN), `${s.more.at(-1)} shows the end of the page`);
    }
    assert.match(shot('crop.html').more[0], /00-page-1280-light-2\.png$/);
    // a dialog whose content scrolls
    assert.ok(shot('crop.html', 'dialog dialog#long').more.length >= 1);
    // a page that does not scroll has none
    assert.equal(shot('broken.html').more, undefined);

    // the cap: at most `screens` screens, and the shot says how far they go; crops at most `limit` per check; none at all
    // with crops: false
    const one = { settle: 200, widths: [1280], schemes: ['light'] };
    const capped = await inspect([`${base}crop.html`], { ...one, sheet: join(tmp, 'capped'), screens: 2, limit: 1 });
    const s = capped.shots.find(s => s.state === 'page');
    assert.equal(s.more.length, 1);
    assert.ok(s.shown < s.height);
    assert.equal(capped.findings.filter(f => f.code === 'contrast' && f.state === 'page' && f.crop).length, 1);
    const off = await inspect([`${base}crop.html`], { ...one, sheet: join(tmp, 'off'), crops: false });
    assert.deepEqual(off.findings.filter(f => f.crop), []);
    assert.ok(!existsSync(join(tmp, 'off', 'packages-inspect-test-fixtures-crop-html', 'crops')));
  } finally {
    srv.close();
    if (prevTmp === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = prevTmp;
    rmSync(tmp, { recursive: true, force: true });
  }
});
