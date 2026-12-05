// --connect: a second headless Chrome stands in for the driver (Playwright, an agent's browser tool, a person). It brings
// a tab into a state (a form with errors, an open dialog, a scroll position, focus), temper-inspect checks that tab, and
// the tab is as it was afterwards. Skipped (apart from the helpers) when no Chrome/Chromium is installed; the Playwright
// test at the end also when Playwright is not installed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { inspectTab } from '../lib/inspect.js';
import { pickTab, refuseWithConnect, endpoint } from '../lib/connect.js';
import { findBrowser, launch } from '../lib/cdp.js';

let browser = null;
try { browser = findBrowser(); } catch {}
const skip = !browser && 'no Chrome/Chromium found';
const fixtures = fileURLToPath(new URL('./fixtures/', import.meta.url));
const bin = fileURLToPath(new URL('../bin/temper-inspect.js', import.meta.url));

async function serve() {
  const srv = createServer(async (req, res) => {
    try { res.setHeader('content-type', 'text/html'); res.end(await readFile(join(fixtures, decodeURIComponent(req.url.split('?')[0])))); }
    catch { res.statusCode = 404; res.end(); }
  });
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  return { srv, base: `http://127.0.0.1:${srv.address().port}/` };
}

// The driver's browser: launched by cdp.js with a debugging port, which it writes into its profile.
async function driverBrowser() {
  const tmp = mkdtempSync(join(tmpdir(), 'temper-inspect-test-'));
  const prev = process.env.TMPDIR;
  process.env.TMPDIR = tmp;
  const b = await launch(browser);
  if (prev === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = prev;
  const profile = readdirSync(tmp).find(d => d.startsWith('temper-inspect-'));
  const [port, path] = readFileSync(join(tmp, profile, 'DevToolsActivePort'), 'utf8').trim().split('\n');
  return { b, port, ws: `ws://127.0.0.1:${port}${path}`, async close() { await b.close(); rmSync(tmp, { recursive: true, force: true }); } };
}

// A driver of its own over a raw DevTools connection: opens tabs, drives them, and can let go of one (detach), so the
// tab is then driven by nobody, as a person's tab is.
async function driver(ws) {
  const sock = new WebSocket(ws);
  await new Promise(r => { sock.onopen = r; });
  let id = 0; const waits = new Map();
  sock.onmessage = ({ data }) => { const m = JSON.parse(data); if (m.id) waits.get(m.id)?.(m); };
  const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
    waits.set(++id, m => m.error ? reject(new Error(m.error.message)) : resolve(m.result));
    sock.send(JSON.stringify({ id, method, params, sessionId }));
  });
  return {
    async open(url) {
      const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
      let { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
      await send('Page.enable', {}, sessionId);
      const tab = {
        targetId,
        eval: async expression => {
          const { result, exceptionDetails } = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, sessionId);
          if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
          return result.value;
        },
        async goto(u) { await send('Page.navigate', { url: u }, sessionId); await tab.eval('new Promise(r => document.readyState === "complete" ? r() : addEventListener("load", r))'); },
        async detach() { await send('Target.detachFromTarget', { sessionId }); sessionId = null; },
        async attach() { ({ sessionId } = await send('Target.attachToTarget', { targetId, flatten: true })); },
      };
      await tab.goto(url);
      return tab;
    },
    close: () => sock.close(),
  };
}

// What has to be the same before and after the check.
const LOOK = `JSON.stringify({ url: location.href, width: innerWidth, height: innerHeight, dpr: devicePixelRatio,
  dark: matchMedia('(prefers-color-scheme: dark)').matches, y: scrollY, focus: document.activeElement?.id || document.activeElement?.localName,
  value: document.getElementById('email').value, error: !document.getElementById('email-error').hidden,
  dialog: document.getElementById('edit').open, tips: document.getElementById('tips').matches(':popover-open'),
  globals: Object.getOwnPropertyNames(window).filter(n => n.startsWith('__tsi')), symbols: Object.getOwnPropertySymbols(window).map(String),
  sheets: document.adoptedStyleSheets.length, styles: document.querySelectorAll('style').length, nodes: document.querySelectorAll('*').length })`;

// The form submitted with a bad address (its error message shows), the address field focused, scrolled down.
const FORM_WITH_ERRORS = `(() => {
  document.getElementById('email').value = 'abc';
  document.getElementById('signup').requestSubmit();
  document.getElementById('email').focus();
  scrollTo(0, 300);
})()`;

const line = f => `${f.state}: ${f.severity} ${f.code}: ${f.selector ? f.selector + ' ' : ''}${f.message}`;

test('a tab is picked by URL, or as the only one; never among several', () => {
  const t = (url, title = '') => ({ type: 'page', url, title, targetId: url });
  const tabs = [t('http://localhost:5173/contacts/', 'Contacts'), t('http://localhost:5173/contacts/42'), t('about:blank'), t('chrome://newtab/'), { type: 'service_worker', url: 'http://localhost:5173/sw.js' }];
  assert.throws(() => pickTab(tabs), /The browser has 2 tabs; give the URL of the one to check:\n {2}http:\/\/localhost:5173\/contacts\/ {2}\(Contacts\)\n {2}http:\/\/localhost:5173\/contacts\/42$/);
  assert.equal(pickTab(tabs, 'http://localhost:5173/contacts/').url, 'http://localhost:5173/contacts/', 'exact');
  assert.equal(pickTab(tabs, 'http://localhost:5173/contacts/#top').url, 'http://localhost:5173/contacts/', 'the fragment does not count');
  assert.equal(pickTab(tabs, 'http://localhost:5173/contacts/4').url, 'http://localhost:5173/contacts/42', 'by its start');
  assert.throws(() => pickTab(tabs, 'http://localhost:5173/settings/'), /No tab shows http:\/\/localhost:5173\/settings\/\. Tabs:\n {2}http:\/\/localhost:5173\/contacts\//);
  assert.throws(() => pickTab([t('http://a/x?1'), t('http://a/x?2')], 'http://a/x'), /2 tabs show http:\/\/a\/x; give the URL of one exactly/);
  assert.equal(pickTab([t('http://a/'), t('about:blank')]).url, 'http://a/', 'a blank tab does not count');
  assert.throws(() => pickTab([t('about:blank')]), /no page open \(only blank or browser pages\)/);
});

test('options that do not apply to an attached tab are refused', async () => {
  assert.throws(() => refuseWithConnect(['connect', 'cookie']), /--cookie does not go with --connect: the page is not loaded/);
  assert.throws(() => refuseWithConnect(['fail']), /--fail does not go with --connect: faults need the page loaded afresh/);
  assert.throws(() => refuseWithConnect(['settle']), /--settle does not go with --connect/);
  assert.throws(() => refuseWithConnect(['no-overlays']), /--no-overlays does not go with --connect/);
  assert.throws(() => refuseWithConnect([], ['http://a/', 'http://b/']), /checks one tab/);
  refuseWithConnect(['connect', 'state', 'widths', 'schemes', 'sheet', 'json', 'verbose', 'limit', 'timeout'], ['http://a/']);
  await assert.rejects(endpoint('nonsense here'), /--connect takes a port/);
  await assert.rejects(endpoint('1'), /No browser answers at http:\/\/127\.0\.0\.1:1 .*--remote-debugging-port/);
  assert.equal(await endpoint('ws://127.0.0.1:9222/devtools/browser/x'), 'ws://127.0.0.1:9222/devtools/browser/x');
});

test('the CLI refuses what does not apply, and --state without --connect', async () => {
  const run = (...args) => new Promise(r => {
    const child = spawn(process.execPath, [bin, ...args]);
    let out = '';
    child.stderr.on('data', d => out += d); child.stdout.on('data', d => out += d);
    child.on('exit', code => r({ code, out }));
  });
  for (const [args, re] of [
    [['--connect', '9222', '--header', 'Authorization: x'], /--header does not go with --connect/],
    [['--connect', '9222', '--browser', 'chromium'], /--browser does not go with --connect/],
    [['--connect', '9222', '--empty', '/api/x'], /--empty does not go with --connect/],
    [['http://a/', '--state', 'x'], /--state names the state of an attached tab: it goes with --connect/],
    [['--connect'], /--connect needs a port/],
  ]) {
    const { code, out } = await run(...args);
    assert.equal(code, 2, out);
    assert.match(out, re);
  }
});

test('a state set up by a driver is checked and left as it was', { skip }, async () => {
  const { srv, base } = await serve();
  const chrome = await driverBrowser();
  const d = await driver(chrome.ws);
  try {
    const url = `${base}connect.html`;
    const tab = await d.open(url);
    await tab.eval(FORM_WITH_ERRORS);
    // a console error while the check runs is reported; the one from loading, before the attach, is not
    await tab.eval(`{ const t = setInterval(() => { if (window.__tsi) { console.error('during the check'); clearInterval(t); } }, 1); }`);
    const before = await tab.eval(LOOK);
    assert.match(before, /"value":"abc","error":true/);

    const { findings, where, tab: found } = await inspectTab(chrome.port, { state: 'form with errors' });
    assert.equal(found.url, url);
    assert.deepEqual(where, [`${JSON.parse(before).width} light`]);
    const lines = findings.map(line);
    assert.ok(lines.includes('form with errors: error contrast: p#email-error text contrast 1.75:1, needs 4.5:1 (#f4b4b4 on #ffffff)'), lines.join('\n'));
    assert.ok(lines.some(l => /^form with errors: error css: .*paddin-top/.test(l)), `the stylesheet checks read the attached tab's CSS:\n${lines.join('\n')}`);
    assert.ok(lines.some(l => /^form with errors: warning console: console\.error: during the check/.test(l)), lines.join('\n'));
    assert.ok(!lines.some(l => /logged before the check/.test(l)), lines.join('\n'));
    assert.ok(!findings.some(f => f.state === 'page'), 'every state is named after --state');
    assert.equal(await tab.eval(LOOK), before, 'the tab is as it was');

    // an open modal dialog and an open popover: each its own state; the page behind the modal is not checked
    await tab.eval(`document.querySelector('[commandfor=edit]').click(); document.querySelector('#edit input').focus()`);
    const open = await tab.eval(LOOK);
    assert.match(open, /"focus":"input",.*"dialog":true/);
    const editing = (await inspectTab(chrome.ws, { url, state: 'editing' })).findings.map(line);
    assert.ok(editing.includes('editing, dialog dialog#edit: warning label: #edit input has only a placeholder, no label'), editing.join('\n'));
    assert.ok(!editing.some(l => /contrast: p#email-error/.test(l)), 'the page behind the modal dialog is not checked');
    assert.equal(await tab.eval(LOOK), open, 'still open, focus where it was');

    // the driver attached: widths and schemes would take its emulation with them, so they are refused
    await assert.rejects(inspectTab(chrome.port, { widths: [390] }), /--widths cannot be used with this tab: another DevTools client/);
    await assert.rejects(inspectTab(chrome.port, { schemes: ['dark'] }), /--schemes cannot be used with this tab/);

    // nobody attached (a person's tab): emulated without reloading, and put back
    await tab.eval(`document.getElementById('edit').close(); document.getElementById('email').focus(); document.getElementById('tips').showPopover()`);
    const loose = await tab.eval(LOOK);
    await tab.detach();
    const wide = await inspectTab(`127.0.0.1:${chrome.port}`, { url, widths: [390, 700], schemes: ['light', 'dark'], state: 'tips' });
    assert.deepEqual(wide.where, ['390 light', '390 dark', '700 light', '700 dark']);
    const contrast = wide.findings.find(f => f.code === 'contrast' && f.selector === 'p#email-error');
    assert.deepEqual(contrast?.where, ['390 light', '700 light'], 'light only: the dark scheme was emulated');
    assert.ok(wide.findings.some(f => f.state === 'tips, popover div#tips'), wide.findings.map(line).join('\n'));
    await tab.attach();
    assert.equal(await tab.eval(LOOK), loose, 'size, scheme, scroll, focus and the open popover as before');

    // the driver carries on
    await tab.eval(`document.getElementById('tips').hidePopover(); document.querySelector('[commandfor=edit]').click()`);
    assert.equal(await tab.eval(`document.getElementById('edit').open`), true);
    await tab.goto(`${base}faults.html`);
    assert.equal(await tab.eval('document.title'), 'Contacts');
  } finally {
    d.close();
    await chrome.close();
    srv.close();
  }
});

test('tabs: several are listed, one is picked by URL; a file:// tab gets its stylesheet checks', { skip }, async () => {
  const { srv, base } = await serve();
  const chrome = await driverBrowser();
  const d = await driver(chrome.ws);
  try {
    await d.open(`${base}connect.html`);
    await d.open(`${base}faults.html?tell=none`);
    await assert.rejects(inspectTab(chrome.port), e => e.message.startsWith('The browser has 2 tabs') && e.message.includes(`${base}connect.html  (Signup)`) && e.message.includes(`${base}faults.html?tell=none  (Contacts)`));
    const { tab } = await inspectTab(chrome.port, { url: `${base}faults` });
    assert.equal(tab.url, `${base}faults.html?tell=none`);
    const file = pathToFileURL(join(fixtures, 'connect.html')).href;
    await d.open(file);
    const { findings } = await inspectTab(chrome.port, { url: file });
    assert.ok(findings.some(f => f.code === 'css' && /paddin-top.*\(connect\.html:11\)$/.test(line(f))), findings.map(line).join('\n'));
  } finally {
    d.close();
    await chrome.close();
    srv.close();
  }
});

test('a tab that navigates away during the check is not replaced: the run fails, saying why', { skip }, async () => {
  const { srv, base } = await serve();
  const chrome = await driverBrowser();
  const d = await driver(chrome.ws);
  try {
    const tab = await d.open(`${base}connect.html`);
    await tab.eval(`{ const t = setInterval(() => { if (window.__tsi) { clearInterval(t); location.href = '${base}faults.html'; } }, 1); }`);
    await assert.rejects(inspectTab(chrome.port), /The tab navigated away \(to .*faults\.html\) during the check\. With --connect it is not replaced by a new one/);
    assert.equal(await tab.eval('document.title'), 'Contacts', 'the tab is still there');
  } finally {
    d.close();
    await chrome.close();
    srv.close();
  }
});

// Playwright is not a dependency of this repository: this runs where it happens to be installed.
let playwright = null;
try { playwright = createRequire(import.meta.url)('playwright'); } catch {}

test('a Playwright script clicks into a state, temper-inspect checks it, the script carries on', { skip: !playwright && 'Playwright not installed' }, async t => {
  const port = 9300 + Math.floor(Math.random() * 600);
  const pw = await playwright.chromium.launch({ args: [`--remote-debugging-port=${port}`] }).catch(() => null);
  if (!pw) return t.skip('Playwright has no browser installed');
  const { srv, base } = await serve();
  try {
    const page = await pw.newPage({ viewport: { width: 1000, height: 700 }, colorScheme: 'dark', deviceScaleFactor: 2 });
    await page.goto(`${base}connect.html`);
    await page.fill('#email', 'abc');
    await page.click('button[type=submit]');
    await page.click('text=Edit profile');
    const look = () => page.evaluate(`(${LOOK})`);
    const before = await look();
    const { findings, where } = await inspectTab(port, { state: 'editing' });
    assert.deepEqual(where, ['1000 dark']);
    assert.ok(findings.some(f => f.state === 'editing, dialog dialog#edit' && f.code === 'label'), findings.map(line).join('\n'));
    await assert.rejects(inspectTab(port, { widths: [390] }), /another DevTools client/);
    assert.equal(await look(), before, 'Playwright\'s viewport, devicePixelRatio and color scheme are untouched');
    await page.click('#edit button');
    await page.goto(`${base}faults.html`);
    assert.equal(await page.title(), 'Contacts');
  } finally {
    await pw.close();
    srv.close();
  }
});
