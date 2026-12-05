// --connect: attach to a browser that is already running and check one tab as it is now, in the state some other
// driver (Playwright, an agent's browser tool, a person) brought it into. Nothing is loaded, opened or closed; whatever
// the check puts into the page is taken out again, and the tab and the browser stay as they were.
import { install } from './audit.js';
import { launch, findBrowser } from './cdp.js';
import { watchRuntime, AUDIT_URL } from './runtime.js';
import { locateDecl, writeShots, writeSheets } from './inspect.js';

/** Options that make no sense for a tab that is checked as it is, with why: refused, not ignored. */
const REFUSED = {
  cookie: 'the page is not loaded: the tab has its cookies already (set them in the driver)',
  header: 'the page is not loaded: the tab sends its own headers (set them in the driver)',
  browser: 'no browser is started: --connect names the running one',
  settle: 'nothing is loaded, so there is nothing to wait for (let the driver wait for the state)',
  'no-overlays': 'no dialog or popover is opened; the ones open now are part of the state and always checked',
  fail: 'faults need the page loaded afresh (in the driver, intercept the request instead, e.g. Playwright\'s page.route)',
  empty: 'faults need the page loaded afresh (in the driver, intercept the request instead, e.g. Playwright\'s page.route)',
  delay: 'faults need the page loaded afresh (in the driver, intercept the request instead, e.g. Playwright\'s page.route)',
  respond: 'faults need the page loaded afresh (in the driver, intercept the request instead, e.g. Playwright\'s page.route)',
  why: 'it loads the page afresh to explain an element; run it without --connect',
  'why-props': 'it goes with --why, which loads the page afresh',
  outline: 'it loads the page afresh to read the accessibility tree; run it without --connect',
  'outline-lines': 'it goes with --outline, which loads the page afresh',
  unused: 'a rule is unused only across every page and state of a run; run it without --connect',
};

/** Throws for the first option (names without --) that does not go with --connect, or for more than one URL. */
export function refuseWithConnect(given, urls = []) {
  for (const name of given) if (REFUSED[name]) throw new Error(`--${name} does not go with --connect: ${REFUSED[name]}.`);
  if (urls.length > 1) throw new Error('--connect checks one tab: give at most one URL, the tab\'s.');
}

/**
 * The browser's DevTools WebSocket from what --connect was given: a port (9222), host:port, an http:// DevTools
 * address (both asked for /json/version), or a ws:// browser endpoint, used as it is.
 */
export async function endpoint(where) {
  const s = String(where ?? '').trim();
  if (/^wss?:\/\//.test(s)) return s;
  const base = /^\d+$/.test(s) ? `http://127.0.0.1:${s}` : /^[\w.-]+:\d+$/.test(s) ? `http://${s}` : /^https?:\/\//.test(s) ? s.replace(/\/+$/, '') : null;
  if (!base) throw new Error(`--connect takes a port (9222), host:port, an http:// DevTools address or a ws:// browser endpoint, got "${s}"`);
  let version;
  try { version = await (await fetch(`${base}/json/version`, { signal: AbortSignal.timeout(5000) })).json(); }
  catch (e) { throw new Error(`No browser answers at ${base} (${e.cause?.code ?? e.message}). Start it with --remote-debugging-port, e.g. chrome --remote-debugging-port=9222, or chromium.launch({ args: ['--remote-debugging-port=9222'] }) in Playwright.`); }
  if (!version.webSocketDebuggerUrl) throw new Error(`${base}/json/version names no browser endpoint`);
  return version.webSocketDebuggerUrl;
}

// Tabs that are a page of the user's, not the browser's own (a new-tab page, DevTools, an extension).
const own = t => t.type === 'page' && !/^(about:blank|(chrome|devtools|chrome-extension|chrome-untrusted|edge|brave):)/.test(t.url);
const describe = tabs => tabs.map(t => `  ${t.url}${t.title && t.title !== t.url ? `  (${t.title})` : ''}`).join('\n');

/**
 * The tab to check among the browser's targets: with `url`, the tab showing it (the same URL apart from the fragment,
 * else the tabs whose URL starts with it); without, the only tab. Never one picked among several: that throws, listing
 * them.
 */
export function pickTab(targets, url) {
  const tabs = targets.filter(own);
  if (url) {
    const bare = u => u.replace(/#.*$/, '');
    let found = tabs.filter(t => bare(t.url) === bare(url));
    if (!found.length) found = tabs.filter(t => t.url.startsWith(url));
    if (found.length === 1) return found[0];
    if (!found.length) throw new Error(`No tab shows ${url}. ${tabs.length ? `Tabs:\n${describe(tabs)}` : 'The browser has no page open.'}`);
    throw new Error(`${found.length} tabs show ${url}; give the URL of one exactly:\n${describe(found)}`);
  }
  if (tabs.length === 1) return tabs[0];
  if (!tabs.length) throw new Error(`The browser has no page open${targets.some(t => t.type === 'page') ? ' (only blank or browser pages)' : ''}.`);
  throw new Error(`The browser has ${tabs.length} tabs; give the URL of the one to check:\n${describe(tabs)}`);
}

/** A DevTools connection to a running browser; `session(targetId)` attaches to one tab, with the methods inspect uses. */
async function connect(wsUrl, timeout) {
  const ws = new WebSocket(wsUrl);
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = () => reject(new Error(`Could not connect to the browser at ${wsUrl}`));
  });
  let nextId = 1, closed = null;
  const pending = new Map(), listeners = new Set(), lost = new Map();
  const fail = (match, e) => { for (const [id, p] of pending) if (match(p)) { pending.delete(id); clearTimeout(p.timer); p.reject(e); } };
  ws.onclose = () => { closed = new Error('The browser closed the DevTools connection'); fail(() => true, closed); };
  ws.onmessage = ({ data }) => {
    const msg = JSON.parse(data);
    if (msg.id) {
      const p = pending.get(msg.id);
      if (!p) return;
      pending.delete(msg.id); clearTimeout(p.timer);
      msg.error ? p.reject(new Error(`${p.method}: ${msg.error.message} ${msg.error.data ?? ''}`.trim())) : p.resolve(msg.result);
      return;
    }
    for (const l of listeners) l(msg);
  };
  const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
    if (closed) return reject(closed);
    if (sessionId && lost.has(sessionId)) return reject(lost.get(sessionId));
    const id = nextId++;
    const timer = setTimeout(() => { pending.delete(id); reject(Object.assign(new Error(`The browser did not answer ${method} within ${Math.round(timeout / 1000)} s`), { code: 'COMMAND_TIMEOUT' })); }, timeout);
    pending.set(id, { resolve, reject, method, sessionId, timer });
    ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
  });
  async function session(targetId) {
    const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
    // The tab is not replaced when it goes away (a new one would not be in the state): what waits on it fails, saying so.
    const lose = why => {
      if (lost.has(sessionId)) return;
      const e = Object.assign(new Error(`The tab ${why} during the check. With --connect it is not replaced by a new one, since that would not be in the state to check: bring the tab into the state again and run it again.`), { code: 'TAB_LOST' });
      lost.set(sessionId, e);
      fail(p => p.sessionId === sessionId, e);
    };
    listeners.add(msg => {
      if (msg.method === 'Target.detachedFromTarget' && msg.params.sessionId === sessionId) lose('was closed or detached');
      if (msg.sessionId !== sessionId) return;
      if (msg.method === 'Inspector.targetCrashed') lose('crashed');
      if (msg.method === 'Page.frameNavigated' && !msg.params.frame.parentId) lose(`navigated away (to ${msg.params.frame.url})`);
    });
    const s = (method, params) => send(method, params, sessionId);
    return {
      targetId, send: s,
      async evaluate(expression) {
        const { result, exceptionDetails } = await s('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
        if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
        return result.value;
      },
      on(method, fn) {
        const l = msg => { if (msg.sessionId === sessionId && msg.method === method) fn(msg.params); };
        listeners.add(l);
        return () => listeners.delete(l);
      },
      // Leaves the tab to its driver: our session's domains end with it.
      detach: () => send('Target.detachFromTarget', { sessionId }).catch(() => {}),
    };
  }
  return { send, session, close() { ws.onclose = null; ws.close(); } };
}

// In the page: keep what the check will overwrite (the audit's globals, which a Vite dev client may have set too, and
// scroll positions) under one symbol, and put it back afterwards.
const SAVE = `(() => {
  const k = Symbol.for('temper-inspect.connect');
  if (window[k]) return;
  const globals = ['__tsi', '__tsiParsed', '__tsiSources'].map(n => [n, Object.hasOwn(window, n), window[n]]);
  const scrolled = [...document.querySelectorAll('*')].filter(e => e.scrollTop || e.scrollLeft).map(e => [e, e.scrollTop, e.scrollLeft]);
  window[k] = { globals, x: scrollX, y: scrollY, scrolled };
})()`;
const RESTORE = `(() => {
  const k = Symbol.for('temper-inspect.connect'), s = window[k];
  if (!s) return;
  for (const [n, had, v] of s.globals) { if (had) window[n] = v; else delete window[n]; }
  for (const [e, top, left] of s.scrolled) if (e.isConnected) { e.scrollTop = top; e.scrollLeft = left; }
  if (scrollX !== s.x || scrollY !== s.y) scrollTo(s.x, s.y);
  delete window[k];
})()`;
const LOOK = `({ url: location.href, title: document.title, width: innerWidth, height: innerHeight, dpr: devicePixelRatio,
  scheme: matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light', x: scrollX, y: scrollY })`;

/**
 * Checks one tab of a running browser as it is: the page (or, while a modal dialog is open, that dialog alone) and
 * every open dialog and popover as its own state, the way temper's Vite plugin does in the developer's own tab.
 * `where`: a port, host:port, an http:// DevTools address or a ws:// browser endpoint. `url`: which tab (else the only
 * one). `state`: a name for the state in the report (default 'page'; open overlays are named after it). By default the
 * tab is checked at its own size and scheme; `widths` and `schemes` emulate each in turn without reloading and put the
 * tab back afterwards, only while no other DevTools client (the driver) is attached to the tab: Chrome would drop that
 * client's own emulation (its viewport, devicePixelRatio, color scheme) when ours ends. `sheet`: as inspect().
 * Exceptions, console errors and failed requests are those that happen during the check only.
 * @returns {Promise<{findings, sheets, shots, where: string[], tab: {url, title}}>}
 */
export async function inspectTab(where, { url, state, widths, schemes, sheet, sheetRows = 3, timeout = 30000 } = {}) {
  const b = await connect(await endpoint(where), timeout);
  try {
    const { targetInfos } = await b.send('Target.getTargets');
    const tab = pickTab(targetInfos, url);
    // Emulation is one per tab, not one per DevTools client: an override of ours replaces the driver's, and when ours
    // ends the tab falls back to none, not to the driver's (a Playwright tab at 1000px, devicePixelRatio 2, dark ends up
    // at its window's size, 1x, light). That cannot be undone after detaching, so it is only done in a tab nobody else drives.
    if ((widths?.length || schemes?.length) && tab.attached) throw new Error(`${widths?.length ? '--widths' : '--schemes'} cannot be used with this tab: another DevTools client (its driver, or open DevTools) is attached to it, and Chrome would drop that client's own emulation (size, devicePixelRatio, color scheme) once temper-inspect's ends, so the tab could not be left as found. Set the width or scheme in the driver and run once for each (in Playwright: page.setViewportSize, page.emulateMedia).`);
    const page = await b.session(tab.targetId);
    try { return await check(page, { state, widths, schemes, sheet, sheetRows }); }
    finally { await page.detach(); }
  } finally { b.close(); }
}

async function check(page, { state, widths, schemes, sheet, sheetRows }) {
  const before = await page.evaluate(LOOK);
  const url = before.url, name = state || 'page';
  // the runtime's listeners first: enabling Runtime and Log replays what was logged before the attach, and reset() drops it
  await page.send('Page.enable');
  const rt = await watchRuntime(page);
  await page.send('Runtime.enable');
  await page.evaluate(SAVE);
  const columns = (widths?.length ? widths : [null]).flatMap(w => (schemes?.length ? schemes : [null]).map(s => [w, s]));
  const merged = new Map(), shots = [], checked = [];
  try {
    for (const [width, scheme] of columns) {
      rt.reset(url); // what happens from here on belongs to this width and scheme
      if (width) await page.send('Emulation.setDeviceMetricsOverride', { width, height: before.height, deviceScaleFactor: before.dpr, mobile: false });
      if (scheme) await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: scheme }] });
      if (width || scheme) await page.evaluate('new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, 300))))');
      // installed per column: the audit reads the viewport's size when installed
      await page.evaluate(`(${install.toString()})({ overlays: false, overlayWait: 0 })\n//# sourceURL=${AUDIT_URL}`);
      if (url.startsWith('file:')) await fileSources(page);
      await page.evaluate('window.__tsi.prepare()');
      const now = await page.evaluate(LOOK), at = `${now.width} ${now.scheme}`;
      checked.push(at);
      // as the Vite plugin: a modal dialog makes the page behind it inert, so then the dialog alone is checked
      const { open, modal, found } = await page.evaluate(`(() => {
        const t = window.__tsi, open = t.checkOpen(), modal = !!document.querySelector('dialog:modal');
        return { open, modal, found: modal ? [] : t.check('page') };
      })()`);
      const rename = s => s === 'page' ? name : state ? `${state}, ${s}` : s;
      const all = [...found, ...open.flatMap(o => o.findings), ...rt.findings()].map(f => locateDecl({ ...f, state: rename(f.state) }, url));
      for (const f of all) {
        const key = [f.state, f.severity, f.code, f.selector, f.selector ? '' : f.message].join('\0');
        const entry = merged.get(key) ?? { url, ...f, where: [] };
        if (!entry.where.includes(at)) entry.where.push(at);
        merged.set(key, entry);
      }
      if (sheet) {
        const { data } = await page.send('Page.captureScreenshot', { format: 'png', clip: { x: 0, y: 0, width: now.width, height: now.height, scale: 1 } });
        const scale = Math.min(0.5, 480 / now.width);
        shots.push({ state: modal ? rename(open.at(-1)?.state ?? 'page') : name, column: at, width: now.width, scheme: now.scheme, data, w: Math.round(now.width * scale), h: Math.round(now.height * scale) });
      }
    }
  } finally {
    await restore(page, before, { widths, schemes });
  }
  const findings = [...merged.values()];
  let sheets = [], shotFiles = [];
  if (sheet && shots.length) {
    shotFiles = writeShots(url, shots, sheet);
    sheets = await sheetsElsewhere(url, shots, sheet, sheetRows);
  }
  return { findings, sheets, shots: shotFiles, where: checked, tab: { url, title: before.title } };
}

/** Puts back what the check changed: the audit's globals, the emulation, scroll positions. Checks that it worked. */
async function restore(page, before, { widths, schemes }) {
  // no other client emulates anything in this tab (inspectTab checked), so without our overrides it is as it was
  if (widths?.length) await page.send('Emulation.clearDeviceMetricsOverride').catch(() => {});
  if (schemes?.length) await page.send('Emulation.setEmulatedMedia', { features: [] }).catch(() => {});
  if (widths?.length || schemes?.length) await page.evaluate('new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))');
  await page.evaluate(RESTORE);
  const after = await page.evaluate(LOOK);
  const changed = ['width', 'height', 'dpr', 'scheme'].filter(k => after[k] !== before[k]);
  if (changed.length) throw new Error(`The tab could not be put back as it was: ${changed.map(k => `${k} ${before[k]} → ${after[k]}`).join(', ')}.`);
}

/** A file:// page cannot fetch() its own stylesheets: their text over the protocol, as inspect.js does in step(). */
async function fileSources(page) {
  const added = [], off = page.on('CSS.styleSheetAdded', ({ header }) => added.push(header));
  await page.send('DOM.enable'); await page.send('CSS.enable'); off();
  const texts = {};
  for (const h of added) if (h.origin === 'regular' && !h.isConstructed && (h.isInline || h.sourceURL.startsWith('file:')))
    try { texts[h.isInline ? `inline:${h.startLine + 1}` : h.sourceURL] ??= (await page.send('CSS.getStyleSheetText', { styleSheetId: h.styleSheetId })).text; } catch {}
  await page.send('CSS.disable'); await page.send('DOM.disable');
  await page.evaluate(`window.__tsiSources = ${JSON.stringify(texts)}`);
}

/**
 * The contact sheet is laid out in a page of its own: not in the attached browser (a new tab, in a headed browser a
 * window, would show up in the driver's browser), but in a headless browser started for it. Without one: no sheet,
 * the full-size shots are there anyway.
 */
async function sheetsElsewhere(url, shots, dir, rows) {
  let cmd;
  try { cmd = findBrowser(); } catch { console.error('temper-inspect: no Chrome/Chromium here to lay out the contact sheet; the full-size screenshots are written.'); return []; }
  const b = await launch(cmd);
  try { return await writeSheets(await b.newPage(), url, shots, dir, rows); }
  finally { await b.close(); }
}
