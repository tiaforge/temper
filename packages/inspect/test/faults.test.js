// Fault injection (--fail, --empty, --delay, --respond): each fault is one more state, reported with what differs from
// the normal page; the injected failure is no finding, its consequences are; `silent` fires when nothing tells the user
// and not when a page does (inline, toast, dialog, alert(), aria-busy with a CSS spinner, skeleton rows, ::after text).
// faults.html chooses how it tells by its query. Skipped (apart from the helpers) when no Chrome/Chromium is installed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { inspect } from '../lib/inspect.js';
import { findBrowser } from '../lib/cdp.js';
import { matcher, parseFault, emptyJson } from '../lib/faults.js';

let browser = null;
try { browser = findBrowser(); } catch {}
const skip = !browser && 'no Chrome/Chromium found';
const fixtures = fileURLToPath(new URL('./fixtures/', import.meta.url));
const bin = fileURLToPath(new URL('../bin/temper-inspect.js', import.meta.url));
const contacts = ['Ada', 'Grace', 'Linus', 'Margaret', 'Ken'].map((name, id) => ({ id, name }));

async function serve() {
  const seen = []; // { path, cookie, header }
  const srv = createServer(async (req, res) => {
    const path = decodeURIComponent(req.url.split('?')[0]);
    seen.push({ path, cookie: req.headers.cookie ?? '', header: req.headers['x-test'] ?? '' });
    const json = v => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(v)); };
    if (path === '/api/contacts') return json(contacts);
    if (path === '/api/paged') return json({ items: contacts, total: contacts.length, meta: { tags: ['a'] } });
    if (path === '/api/text') { res.setHeader('content-type', 'text/plain'); return res.end('hello'); }
    try { res.setHeader('content-type', 'text/html'); res.end(await readFile(join(fixtures, path))); }
    catch { res.statusCode = 404; res.end(); }
  });
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  return { srv, seen, base: `http://127.0.0.1:${srv.address().port}/` };
}

async function withTmp(fn) {
  const tmp = mkdtempSync(join(tmpdir(), 'temper-inspect-test-'));
  const prev = process.env.TMPDIR;
  process.env.TMPDIR = tmp;
  try { return await fn(); } finally {
    if (prev === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = prev;
    rmSync(tmp, { recursive: true, force: true });
  }
}

const line = f => `${f.severity} ${f.code}: ${f.selector ? f.selector + ' ' : ''}${f.message}`;
const opts = { settle: 200, widths: [390], schemes: ['light'], overlays: false };

test('patterns match the path from its start up to a segment, or the whole URL', () => {
  const m = matcher('/api/contacts');
  for (const u of ['/api/contacts', '/api/contacts?page=2', '/api/contacts/42', '/api/contacts#x'])
    assert.ok(m(`http://localhost:5173${u}`), u);
  for (const u of ['/api/contacts-old', '/src/api/contacts.js', '/api/contact', '/'])
    assert.ok(!m(`http://localhost:5173${u}`), u);
  assert.ok(matcher('/api/*/photo')('http://x/api/7/photo'));
  assert.ok(matcher('/api/contacts?page=2')('http://x/api/contacts?page=2&q=a'));
  assert.ok(!matcher('/api/contacts?page=2')('http://x/api/contacts?page=20'));
  assert.ok(matcher('http://api.test:3000/contacts')('http://api.test:3000/contacts?q=1'));
  assert.ok(!matcher('http://api.test:3000/contacts')('http://localhost/contacts'));
  assert.throws(() => matcher('api/contacts'), /starts with \/ \(a path/);
});

test('flags are parsed with their defaults', () => {
  assert.deepEqual(parseFault('fail', '/api/x'), { kind: 'fail', flag: '--fail /api/x', pattern: '/api/x', status: 500 });
  assert.equal(parseFault('fail', '/api/x=404').status, 404);
  assert.equal(parseFault('fail', '/api/x=offline').offline, true);
  assert.throws(() => parseFault('fail', '/api/x=200'), /400 to 599/);
  assert.equal(parseFault('delay', '/api/x').ms, null);
  assert.equal(parseFault('delay', '/api/x=5000').ms, 5000);
  assert.deepEqual(parseFault('respond', '/api/x=[1]').type, 'application/json');
  assert.deepEqual(parseFault('respond', '/api/x=hello').type, 'text/plain');
  assert.throws(() => parseFault('respond', '/api/x'), /<pattern>=<body>/);
  assert.throws(() => parseFault('fail', undefined), /needs a pattern/);
});

test('--empty empties lists, says what, and refuses what has none', () => {
  assert.deepEqual(emptyJson([1, 2]), { value: [], emptied: [''] });
  assert.deepEqual(emptyJson({ items: [1], total: 24, meta: { tags: ['a'], none: [] } }), { value: { items: [], total: 24, meta: { tags: [], none: [] } }, emptied: ['items', 'meta.tags'] });
  assert.match(emptyJson([]).reason, /empty list already/);
  assert.match(emptyJson({ name: 'x' }).reason, /without a non-empty list/);
  assert.match(emptyJson('x').reason, /without a list/);
});

test('a page that handles nothing: consequences and silent are reported, the injected failure is not', { skip }, async () => {
  const { srv, base } = await serve();
  try {
    await withTmp(async () => {
      const url = `${base}faults.html?tell=throw&empty=none`;
      const faults = ['fail /api/contacts', 'fail /api/contacts=offline', 'empty /api/contacts', 'delay /api/contacts', 'fail /api/contact']
        .map(s => parseFault(...s.split(' ')));
      const { findings, faults: did } = await inspect([url], { ...opts, faults });
      const of = state => findings.filter(f => f.state === state).map(line);
      assert.deepEqual(of('page'), [], 'the normal page is clean');

      const fail = of('page, /api/contacts failing (500)');
      assert.ok(fail.some(l => /^error exception: unhandled promise rejection: TypeError: .*\(at line \d+ of the page\)$/.test(l)), fail.join('\n'));
      assert.ok(fail.includes('warning silent: nothing tells the user that /api/contacts failed: no text, alert, status message, dialog or retry button that the normal page does not have'), fail.join('\n'));
      assert.ok(!fail.some(l => /request|Failed to load resource/.test(l)), 'the injected 500 is no finding');

      const offline = of('page, /api/contacts failing (offline)');
      assert.ok(offline.some(l => /^error exception: unhandled promise rejection: TypeError: Failed to fetch/.test(l)), offline.join('\n'));
      assert.ok(offline.some(l => l.startsWith('warning silent:')), offline.join('\n'));
      assert.ok(!offline.some(l => /request|ERR_INTERNET_DISCONNECTED/.test(l)), offline.join('\n'));

      assert.deepEqual(of('page, /api/contacts empty ([])'), ['warning silent: nothing tells the user that the list is empty: /api/contacts answered with [], and the page shows no text the normal page does not have (an empty-state message)']);
      assert.deepEqual(of('page, while /api/contacts is loading'), ['info silent: nothing shows that /api/contacts is loading: no new text, aria-busy, progress element, animation or placeholder while it was pending']);

      // a pattern that matched nothing did nothing: an error that names the requests that were made, and nothing else
      const none = of('page, /api/contact failing (500)');
      assert.equal(none.length, 1, none.join('\n'));
      assert.match(none[0], /^error fault: --fail \/api\/contact matched no request, so this state is the normal page .* Requests the page made: \/api\/contacts\. /);

      // --json: what each fault did
      const by = Object.fromEntries(did.map(d => [d.state, d]));
      assert.deepEqual(by['page, /api/contacts failing (500)'].matched, [`${base}api/contacts`]);
      assert.equal(by['page, /api/contacts failing (500)'].status, 500);
      assert.deepEqual(by['page, /api/contacts empty ([])'].emptied, ['[]']);
      assert.deepEqual(by['page, /api/contact failing (500)'].matched, []);
    });
  } finally { srv.close(); }
});

test('pages that tell the user in different ways are not reported as silent', { skip }, async () => {
  const { srv, base } = await serve();
  try {
    await withTmp(async () => {
      const pages = ['tell=inline&loading=text', 'tell=toast&loading=busy', 'tell=dialog&loading=skeleton', 'tell=alert&loading=spinner&empty=css'];
      const faults = ['fail /api/contacts', 'empty /api/contacts', 'delay /api/contacts'].map(s => parseFault(...s.split(' ')));
      const { findings } = await inspect(pages.map(p => `${base}faults.html?${p}`), { ...opts, faults });
      assert.deepEqual(findings.filter(f => f.code === 'silent' || f.code === 'fault').map(f => `${f.url} ${f.state}: ${line(f)}`), []);
      const told = (page, state) => findings.find(f => f.url.endsWith(page) && f.state === state && f.code === 'told')?.message ?? '';
      assert.match(told('tell=inline&loading=text', 'page, /api/contacts failing (500)'), /p\.error \(live region\) "Contacts could not be loaded/);
      assert.match(told('tell=toast&loading=busy', 'page, /api/contacts failing (500)'), /div\.toast \(live region\) "Something went wrong"/);
      assert.match(told('tell=dialog&loading=skeleton', 'page, /api/contacts failing (500)'), /\(dialog\) "Contacts could not be loaded\."/);
      assert.match(told('tell=alert&loading=spinner&empty=css', 'page, /api/contacts failing (500)'), /an alert\(\) "Could not load"/);
      assert.match(told('tell=alert&loading=spinner&empty=css', 'page, /api/contacts empty ([])'), /ul#list "Nothing here yet"/);
      assert.match(told('tell=inline&loading=text', 'page, while /api/contacts is loading'), /"Loading contacts…"/);
      assert.match(told('tell=toast&loading=busy', 'page, while /api/contacts is loading'), /main\[aria-busy=true\]/);
      assert.match(told('tell=dialog&loading=skeleton', 'page, while /api/contacts is loading'), /div\.skeleton \(a box that was not there\)/);
      assert.match(told('tell=alert&loading=spinner&empty=css', 'page, while /api/contacts is loading'), /div\.spinner \(animated\)/);
    });
  } finally { srv.close(); }
});

test('a failure shown as a loading state or as the empty list\'s message is silent too', { skip }, async () => {
  const { srv, base } = await serve();
  try {
    await withTmp(async () => {
      const faults = ['fail /api/contacts', 'empty /api/contacts'].map(s => parseFault(...s.split(' ')));
      const { findings } = await inspect([`${base}faults.html?tell=stuck&loading=text`, `${base}faults.html?tell=empty`], { ...opts, faults });
      const silent = findings.filter(f => f.code === 'silent').map(f => `${f.url.split('?')[1]} ${f.state}: ${f.message}`);
      assert.deepEqual(silent, [
        'tell=stuck&loading=text page, /api/contacts failing (500): nothing tells the user that /api/contacts failed: no text, alert, status message, dialog or retry button that the normal page does not have; the page still shows that it is loading (p "Loading contacts…")',
        'tell=empty page, /api/contacts failing (500): when /api/contacts fails, the page shows what it shows for an empty list (p "No contacts yet. Add the first one."): it tells the user there is nothing, not that loading failed',
      ]);
    });
  } finally { srv.close(); }
});

test('--empty on an object names what it emptied; on text it says it could not; --respond; cookies and headers still apply', { skip }, async () => {
  const { srv, seen, base } = await serve();
  try {
    await withTmp(async () => {
      const faults = ['empty /api/paged', 'respond /api/paged=[{"name":"Zed"}]'].map(s => parseFault(s.split(' ')[0], s.slice(s.indexOf(' ') + 1)));
      const { findings, faults: did } = await inspect([`${base}faults.html?api=/api/paged`], { ...opts, faults, cookies: [{ name: 'sid', value: 'abc' }], headers: { 'X-Test': 'yes' } });
      assert.ok(did.some(d => d.state === 'page, /api/paged empty (items: [], meta.tags: [])' && d.emptied.join() === 'items,meta.tags'), JSON.stringify(did));
      assert.ok(findings.some(f => f.state === 'page, /api/paged empty (items: [], meta.tags: [])' && f.code === 'told'));
      assert.ok(!findings.some(f => f.state.includes('answering') && f.severity !== 'info'), findings.map(line).join('\n'));
      // the request went through (and --respond never reached the server): with the cookie and the header each time
      const api = seen.filter(s => s.path === '/api/paged'), pages = seen.filter(s => s.path === '/faults.html');
      assert.equal(api.length, 2, 'normal and --empty; --respond answered in the browser');
      assert.ok(pages.length >= 3, 'three loads (the audit also reads the page for its inline styles)');
      for (const s of [...api, ...pages]) assert.deepEqual([s.cookie, s.header], ['sid=abc', 'yes'], s.path);

      const text = await inspect([`${base}faults.html?api=/api/text`], { ...opts, faults: [parseFault('empty', '/api/text')] });
      assert.deepEqual(text.findings.filter(f => f.state !== 'page').map(line),
        ['error fault: --empty /api/text: nothing was emptied, so this state is the normal page: /api/text: it is text/plain, not JSON. Only JSON with a list in it can be emptied; give the body with --respond \'/api/text=<body>\' instead']);
    });
  } finally { srv.close(); }
});

test('a delay shorter than the wait before the check says so instead of reporting the loaded page as loading', { skip }, async () => {
  const { srv, base } = await serve();
  try {
    await withTmp(async () => {
      const { findings } = await inspect([`${base}faults.html?tell=none&loading=none`], { ...opts, faults: [parseFault('delay', '/api/contacts=50')] });
      const lines = findings.filter(f => f.state !== 'page').map(line);
      assert.ok(lines.some(l => /^warning fault: --delay \/api\/contacts=50: the delay ended before the page was checked/.test(l)), lines.join('\n'));
      assert.ok(!lines.some(l => /silent/.test(l)), lines.join('\n'));
    });
  } finally { srv.close(); }
});

test('the CLI: a pattern that matches nothing is an error, a bad pattern stops the run', { skip }, async () => {
  const { srv, base } = await serve();
  const run = (...args) => new Promise(r => {
    const child = spawn(process.execPath, [bin, ...args], { env: process.env });
    let out = '';
    child.stdout.on('data', d => out += d); child.stderr.on('data', d => out += d);
    child.on('exit', code => r({ code, out }));
  });
  try {
    await withTmp(async () => {
      const miss = await run(`${base}faults.html`, '--fail', '/api/contact', '--widths', '390', '--schemes', 'light', '--settle', '200', '--no-overlays');
      assert.equal(miss.code, 1, miss.out);
      assert.match(miss.out, /page, \/api\/contact failing \(500\)\n {4}error fault: --fail \/api\/contact matched no request/);
      const bad = await run(`${base}faults.html`, '--fail', 'api/contacts');
      assert.equal(bad.code, 2);
      assert.match(bad.out, /a fault pattern starts with \//);
    });
  } finally { srv.close(); }
});
