// Fault injection: one more state of the page per --fail, --empty, --delay or --respond, loaded again with that fault in
// place (Fetch domain, in the browser only: the dev server gets the same requests as always) and compared with the
// normal page at the same width and scheme. A faulted state reports what differs from the normal one: what the page
// does in consequence (an exception, a console error, a layout problem in what is left) and, with the `silent` check,
// whether anything tells the user. The injected failure itself is no finding.
import { readFileSync } from 'node:fs';
import { shortUrl, AUDIT_URL } from './runtime.js';

const KINDS = ['fail', 'empty', 'delay', 'respond'];
const HOLD = 10000; // ms a --delay without =ms holds a request at most

/**
 * A pattern is matched against the request's path and query (`/api/contacts?page=2`) from the start, and ends at a
 * segment: `/api/contacts` matches `/api/contacts`, `/api/contacts?q=a` and `/api/contacts/42`, not `/api/contacts-old`
 * or `/src/api/contacts.js`. `*` stands for any characters. A pattern that starts with http:// or https:// is matched
 * against the whole URL instead (an API on another origin).
 */
export function matcher(pattern) {
  if (!/^(\/|\*|https?:\/\/)/.test(pattern)) throw new Error(`a fault pattern starts with / (a path, e.g. /api/contacts), * or http(s):// (a whole URL), got "${pattern}"`);
  const whole = /^https?:\/\//.test(pattern);
  const re = new RegExp('^' + pattern.split('*').map(s => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*') + (/[*/?&=]$/.test(pattern) ? '' : '(?=$|[/?#&])'));
  return url => { try { const u = new URL(url); return re.test(whole ? u.href : u.pathname + u.search); } catch { return false; } };
}

/**
 * Parses one flag's value into a fault: `fail` takes `<pattern>[=<status>|=offline]`, `delay` `<pattern>[=<ms>]`,
 * `empty` `<pattern>`, `respond` `<pattern>=<body>` or `<pattern>=@<file>`.
 */
export function parseFault(kind, spec) {
  if (!KINDS.includes(kind)) throw new Error(`unknown fault ${kind}`);
  if (!spec || spec.startsWith('--')) throw new Error(`--${kind} needs a pattern, e.g. --${kind} /api/contacts`);
  const flag = `--${kind} ${spec}`;
  const tail = re => { const m = spec.match(re); return m ? [spec.slice(0, m.index), m[1]] : [spec, null]; };
  if (kind === 'fail') {
    const [pattern, v] = tail(/=(\d{3}|offline)$/);
    if (v && v !== 'offline' && (+v < 400 || +v > 599)) throw new Error(`${flag}: the status is 400 to 599`);
    matcher(pattern);
    return v === 'offline' ? { kind, flag, pattern, offline: true } : { kind, flag, pattern, status: v ? +v : 500 };
  }
  if (kind === 'delay') {
    const [pattern, v] = tail(/=(\d+)$/);
    matcher(pattern);
    return { kind, flag, pattern, ms: v ? +v : null };
  }
  if (kind === 'empty') { matcher(spec); return { kind, flag, pattern: spec }; }
  const i = spec.indexOf('=');
  if (i < 1) throw new Error(`${flag}: give the body as <pattern>=<body> or <pattern>=@<file>`);
  const pattern = spec.slice(0, i), value = spec.slice(i + 1);
  matcher(pattern);
  let body = value, file = null;
  if (value.startsWith('@')) {
    file = value.slice(1);
    try { body = readFileSync(file, 'utf8'); } catch (e) { throw new Error(`${flag}: cannot read ${file}: ${e.message}`); }
  }
  let type = /\.html?$/.test(file ?? '') ? 'text/html' : /\.json$/.test(file ?? '') ? 'application/json' : null;
  if (!type) { try { JSON.parse(body); type = 'application/json'; } catch { type = 'text/plain'; } }
  return { kind, flag, pattern, body, type, file };
}

const STATUS = { 400: 'Bad Request', 401: 'Unauthorized', 403: 'Forbidden', 404: 'Not Found', 408: 'Request Timeout', 409: 'Conflict',
  422: 'Unprocessable Content', 429: 'Too Many Requests', 500: 'Internal Server Error', 502: 'Bad Gateway', 503: 'Service Unavailable', 504: 'Gateway Timeout' };

/** The state's name in the report: what was done, so nobody has to guess. */
function stateName(fault, emptied = []) {
  const p = fault.pattern;
  if (fault.kind === 'fail') return `page, ${p} failing (${fault.offline ? 'offline' : fault.status})`;
  if (fault.kind === 'delay') return `page, while ${p} is loading`;
  if (fault.kind === 'respond') return `page, ${p} answering ${fault.file ?? 'the given body'}`;
  return `page, ${p} empty${emptied.length ? ` (${emptied.map(e => e === '' ? '[]' : `${e}: []`).join(', ')})` : ''}`;
}

/**
 * Empties the lists in a JSON value: an array becomes [], and so does every non-empty array in an object, also in
 * nested objects (`{ items: [...], total: 24 }` → `{ items: [], total: 24 }`: counts are left alone, the report names
 * what was emptied). Returns { value, emptied: [paths] } ('' for the value itself), or a reason why it could not be.
 */
export function emptyJson(v) {
  if (Array.isArray(v)) return v.length ? { value: [], emptied: [''] } : { reason: 'it is an empty list already' };
  if (!v || typeof v !== 'object') return { reason: 'it is JSON without a list in it' };
  const emptied = [];
  const walk = (o, path, depth) => {
    const out = {};
    for (const [k, x] of Object.entries(o)) {
      const at = path ? `${path}.${k}` : k;
      if (Array.isArray(x) && x.length) { out[k] = []; emptied.push(at); }
      else out[k] = x && typeof x === 'object' && !Array.isArray(x) && depth < 4 ? walk(x, at, depth + 1) : x;
    }
    return out;
  };
  const value = walk(v, '', 0);
  return emptied.length ? { value, emptied } : { reason: 'it is a JSON object without a non-empty list in it' };
}

/**
 * Runs in the page: what tells the user something, as plain data. `texts`: each visible text (text nodes, and the
 * names of controls and images that have no text), with digits folded (so "24 contacts" and "0 contacts" are the same
 * text); `boxes`: how many painted elements of each kind (tag and classes) are visible; `busy`: loading indicators
 * that are there (aria-busy, progress, an element that keeps animating).
 */
export function snapshot() {
  const fold = t => t.replace(/\d+([.,:]\d+)*/g, '#').replace(/\s+/g, ' ').trim();
  const shown = el => el.checkVisibility({ opacityProperty: true, visibilityProperty: true }) && (r => r.width > 0 && r.height > 0)(el.getBoundingClientRect());
  const name = el => el.localName + (el.id ? '#' + el.id : [...el.classList].slice(0, 2).map(c => '.' + c).join(''));
  const loading = /\b(loading|fetching|please wait|one moment|spinner|wird geladen|lädt|chargement|cargando)\b/i;
  const where = el => el.closest('dialog[open]') ? 'dialog' : el.closest('[popover]:popover-open') ? 'popover'
    : el.closest('[role=alert], [role=status], [role=log], [aria-live]:not([aria-live=off]), output') ? 'live region' : '';
  const texts = [];
  const add = (text, el) => {
    const t = fold(text);
    if (t) texts.push({ text: t, raw: text.trim().replace(/\s+/g, ' ').slice(0, 80), el: name(el), where: where(el),
      loading: loading.test(text) || !!el.closest('[aria-busy=true], progress, [role=progressbar]') });
  };
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let n; (n = walker.nextNode());) {
    const el = n.parentElement;
    if (!el || !n.data.trim() || ['SCRIPT', 'STYLE', 'TEMPLATE', 'NOSCRIPT'].includes(el.tagName) || !shown(el)) continue;
    add(n.data, el);
  }
  // generated text: an empty state is often `.list:empty::after { content: "No contacts yet" }`
  for (const el of document.body.querySelectorAll('*')) for (const pseudo of ['::before', '::after']) {
    const c = getComputedStyle(el, pseudo).content;
    if (!c || c === 'none' || c === 'normal' || !c.includes('"') || !shown(el)) continue;
    add([...c.matchAll(/"((?:[^"\\]|\\.)*)"/g)].map(m => m[1]).join(''), el);
  }
  for (const el of document.body.querySelectorAll('[aria-label], [title], img[alt], input[type=button], input[type=submit]')) {
    if (el.innerText?.trim() || !shown(el)) continue;
    add(el.getAttribute('aria-label') ?? el.getAttribute('alt') ?? el.getAttribute('title') ?? el.value ?? '', el);
  }
  const boxes = {};
  for (const el of document.body.querySelectorAll('*')) {
    if (el.closest('svg') && el.localName !== 'svg' || !shown(el)) continue;
    const s = getComputedStyle(el), r = el.getBoundingClientRect();
    if (r.width < 4 || r.height < 4) continue;
    const painted = !/rgba\(0, 0, 0, 0\)|transparent/.test(s.backgroundColor) || s.backgroundImage !== 'none' || parseFloat(s.borderTopWidth) > 0
      || parseFloat(s.borderLeftWidth) > 0 || s.boxShadow !== 'none' || ['svg', 'img', 'canvas', 'progress'].includes(el.localName);
    if (painted) boxes[name(el)] = (boxes[name(el)] ?? 0) + 1;
  }
  const busy = [];
  for (const el of document.querySelectorAll('[aria-busy=true], progress, [role=progressbar]')) if (shown(el) || el.matches('[aria-busy=true]')) busy.push(`${name(el)}${el.matches('[aria-busy=true]') ? '[aria-busy=true]' : ''}`);
  for (const a of document.getAnimations()) {
    const el = a.effect?.target;
    if (a.playState === 'running' && el?.isConnected && shown(el) && !Number.isFinite(a.effect.getComputedTiming().endTime)) busy.push(`${name(el)} (animated)`);
  }
  return { texts, boxes, busy: [...new Set(busy)] };
}

/**
 * Whether the faulted state tells the user anything the normal state did not. Returns { told, loading, texts }:
 * `told` new text (not a loading message) or a JavaScript alert, `texts` the same folded, for comparing states;
 * `loading` new loading indicators (a loading message, aria-busy, progress, an animation, a painted box that was not
 * there, e.g. a skeleton row).
 */
export function compare(base, now, alerts = []) {
  const had = new Set(base.texts.map(t => t.text));
  const fresh = now.texts.filter(t => !had.has(t.text));
  const news = new Map(fresh.filter(t => !t.loading).map(t => [t.text, `${t.el}${t.where ? ` (${t.where})` : ''} "${t.raw}"`]));
  const told = [...news.values()], texts = new Set([...news.keys(), ...alerts]);
  told.push(...alerts.map(m => `an alert() "${m.slice(0, 80)}"`));
  const busyBefore = new Set(base.busy);
  const loading = [...new Set(fresh.filter(t => t.loading).map(t => `${t.el} "${t.raw}"`))];
  loading.push(...now.busy.filter(b => !busyBefore.has(b)));
  loading.push(...Object.entries(now.boxes).filter(([k, n]) => n > (base.boxes[k] ?? 0)).map(([k]) => `${k} (a box that was not there)`));
  return { told, loading, texts };
}

const list = (items, n = 3) => items.slice(0, n).join(', ') + (items.length > n ? `, and ${items.length - n} more` : '');

/**
 * The fault states of one inspect() run. start(page, url, width, scheme, fault) gives the context of one step; with
 * `fault` null it is the normal state, whose snapshot and findings are kept as the baseline for the faulted ones:
 * - arm(): before the page loads, intercepts its requests (Fetch domain, cache and service workers bypassed),
 * - look(): right after the page was checked, while delayed requests are still held: the in-page snapshot,
 * - finish({ found, shots }): releases what is held, names the state, keeps only what differs from the normal state,
 *   adds `fault` (the fault did nothing) or `silent` (nothing tells the user).
 * report(): what each fault did, for --json: [{ url, state, flag, kind, pattern, …, matched: [urls], emptied }].
 */
export function faultRun(faults) {
  // toldBy: what the failing and the emptied state of one pattern told, per page, width and scheme: a failure shown as
  // the empty list's message tells the user something untrue
  const baselines = new Map(), done = new Map(), toldBy = new Map();
  function crossCheck(key, pattern) {
    const fails = toldBy.get(`${key}\0${pattern}\0fail`) ?? [], empty = toldBy.get(`${key}\0${pattern}\0empty`)?.[0];
    if (!empty) return [];
    return fails.filter(f => f.texts.size && [...f.texts].every(t => empty.texts.has(t))).map(f => ({ state: f.state, severity: 'warning', code: 'silent', selector: '',
      message: `when ${f.what} fails, the page shows what it shows for an empty list (${list(f.told, 2)}): it tells the user there is nothing, not that loading failed` }));
  }
  return {
    report: () => [...done.values()].map(d => ({ ...d, matched: [...d.matched] })),
    start(page, url, width, scheme, fault) {
      const key = `${url}\0${width}\0${scheme}`;
      const ctx = { armed: !!fault, state: 'page' };
      if (!faults.length) return { ...ctx, arm: async () => {}, look: async () => {}, finish: async r => r };
      if (!fault) return {
        ...ctx, arm: async () => {},
        async look() { baselines.set(key, { snap: await page.evaluate(`(${snapshot})()`) }); },
        async finish(r) { const b = baselines.get(key); if (b) b.found = new Set(r.found.filter(f => f.state === 'page').map(sameAs)); return r; },
      };
      const match = matcher(fault.pattern);
      const seen = [], matched = [], held = new Map(), notEmptied = [], emptied = [], alerts = [], audit = new Set();
      let snap = null, early = false, off = [];
      const origin = (() => { try { return new URL(url).origin; } catch { return null; } })();
      const cors = req => { const o = req.headers.Origin ?? req.headers.origin; return o && o !== 'null' && origin && new URL(req.url).origin !== origin ? [{ name: 'Access-Control-Allow-Origin', value: o }, { name: 'Access-Control-Allow-Credentials', value: 'true' }] : []; };
      const b64 = s => Buffer.from(s).toString('base64');
      const go = id => page.send('Fetch.continueRequest', { requestId: id }).catch(() => {});
      async function paused({ requestId, networkId, request, resourceType, frameId, responseStatusCode, responseHeaders }) {
        // the page itself is never faulted (that is an error page, not a state of this page); CORS preflights neither
        if (resourceType === 'Document' && frameId === page.targetId || request.method === 'OPTIONS' || audit.has(networkId) || !match(request.url)) {
          if (!(resourceType === 'Document' && frameId === page.targetId)) seen.push({ url: request.url, type: resourceType, id: networkId });
          return go(requestId);
        }
        matched.push(request.url);
        if (fault.kind === 'fail' && fault.offline) return page.send('Fetch.failRequest', { requestId, errorReason: 'InternetDisconnected' }).catch(() => {});
        if (fault.kind === 'fail') {
          const json = ['Fetch', 'XHR'].includes(resourceType);
          const text = STATUS[fault.status] ?? 'Error';
          return page.send('Fetch.fulfillRequest', { requestId, responseCode: fault.status, responsePhrase: text,
            responseHeaders: [{ name: 'Content-Type', value: json ? 'application/json' : 'text/plain' }, ...cors(request)],
            body: b64(json ? JSON.stringify({ error: text }) : text) }).catch(() => {});
        }
        if (fault.kind === 'respond') return page.send('Fetch.fulfillRequest', { requestId, responseCode: 200,
          responseHeaders: [{ name: 'Content-Type', value: fault.type }, ...cors(request)], body: b64(fault.body) }).catch(() => {});
        if (fault.kind === 'delay') {
          // held for `ms`, or until the check is done; but not for ever: the page may wait for it to load (a script,
          // stylesheet or image), and the check comes after load
          held.set(requestId, setTimeout(() => { held.delete(requestId); if (!snap) early = true; go(requestId); }, fault.ms ?? HOLD));
          return;
        }
        // empty: at the response stage
        const short = shortUrl(request.url, url);
        if (responseStatusCode == null || responseStatusCode >= 300) { notEmptied.push(`${short} answered ${responseStatusCode}`); return go(requestId); }
        let body;
        try { const r = await page.send('Fetch.getResponseBody', { requestId }); body = r.base64Encoded ? Buffer.from(r.body, 'base64').toString('utf8') : r.body; }
        catch { notEmptied.push(`${short} has no body`); return go(requestId); }
        const type = responseHeaders?.find(h => h.name.toLowerCase() === 'content-type')?.value ?? '';
        let out = { reason: `it is ${type.split(';')[0] || 'not JSON'}, not JSON` };
        try { out = emptyJson(JSON.parse(body)); } catch {}
        if (out.reason) { notEmptied.push(`${short}: ${out.reason}`); return go(requestId); }
        emptied.push(...out.emptied.filter(e => !emptied.includes(e)));
        const headers = responseHeaders.filter(h => !/^(content-length|content-encoding|etag)$/i.test(h.name));
        return page.send('Fetch.fulfillRequest', { requestId, responseCode: responseStatusCode, responseHeaders: headers, body: b64(JSON.stringify(out.value)) }).catch(() => {});
      }
      return {
        ...ctx,
        async arm() {
          off = [page.on('Fetch.requestPaused', p => { paused(p); }), page.on('Page.javascriptDialogOpening', ({ message, type }) => { if (type !== 'beforeunload') alerts.push(message); }),
            // the audit reads stylesheet sources itself: not requests of the page (runtime.js tells them apart the same way)
            page.on('Network.requestWillBeSent', ({ requestId, initiator }) => { if (initiator?.stack?.callFrames?.some(f => f.url === AUDIT_URL)) audit.add(requestId); })];
          // a cached response or a service worker would answer without the request being seen
          await page.send('Network.setCacheDisabled', { cacheDisabled: true });
          await page.send('Network.setBypassServiceWorker', { bypass: true }).catch(() => {});
          await page.send('Fetch.enable', { patterns: [{ urlPattern: '*', requestStage: fault.kind === 'empty' ? 'Response' : 'Request' }] });
        },
        async look() {
          snap = await page.evaluate(`(${snapshot})()`);
          ctx.state = stateName(fault, emptied);
        },
        async finish({ found, shots }) {
          for (const [id, timer] of held) { clearTimeout(timer); go(id); }
          held.clear();
          for (const o of off) o();
          await page.send('Fetch.disable').catch(() => {});
          await page.send('Network.setCacheDisabled', { cacheDisabled: false }).catch(() => {});
          await page.send('Network.setBypassServiceWorker', { bypass: false }).catch(() => {});
          const state = ctx.state, short = u => shortUrl(u, url), at = matched.length;
          const entry = done.get(`${url}\0${state}`) ?? { url, state, flag: fault.flag, kind: fault.kind, pattern: fault.pattern,
            ...(fault.kind === 'fail' ? fault.offline ? { offline: true } : { status: fault.status } : {}),
            ...(fault.kind === 'delay' ? { ms: fault.ms } : {}), ...(fault.kind === 'respond' ? { body: fault.file ?? 'given' } : {}), matched: new Set() };
          for (const u of matched) entry.matched.add(u);
          if (fault.kind === 'empty') { entry.emptied = emptied.map(e => e || '[]'); if (notEmptied.length) entry.notEmptied = notEmptied; }
          done.set(`${url}\0${state}`, entry);
          const out = [], rename = f => ({ ...f, state });
          const fail = message => ({ found: [{ state, severity: 'error', code: 'fault', selector: '', message }], shots: shots.map(rename) });
          if (!at) {
            // a fault that matched nothing did nothing: this state is the normal page, and saying nothing would pass it as checked
            const kinds = { Fetch: 0, XHR: 0, EventSource: 1, WebSocket: 1, Document: 2, Script: 3, Stylesheet: 3 };
            const urls = [...new Map(seen.filter(s => !audit.has(s.id)).sort((a, b) => (kinds[a.type] ?? 2) - (kinds[b.type] ?? 2))
              .map(s => [short(s.url), `${short(s.url)}${kinds[s.type] === 0 ? '' : ` (${s.type?.toLowerCase() ?? 'other'})`}`])).values()];
            return fail(`${fault.flag} matched no request, so this state is the normal page and says nothing about the fault. ${urls.length ? `Requests the page made: ${list(urls, 8)}.` : 'The page made no request.'} A pattern matches the path from its start, up to a / or ?: /api/contacts matches /api/contacts?page=2 and /api/contacts/42`);
          }
          if (fault.kind === 'empty' && !emptied.length)
            return fail(`${fault.flag}: nothing was emptied, so this state is the normal page: ${list(notEmptied)}. Only JSON with a list in it can be emptied; give the body with --respond '${fault.pattern}=<body>' instead`);
          if (fault.kind === 'empty' && notEmptied.length)
            out.push({ state, severity: 'warning', code: 'fault', selector: '', message: `${fault.flag}: not emptied, passed through as it was: ${list(notEmptied)}` });
          if (early) out.push({ state, severity: 'warning', code: 'fault', selector: '', message: fault.ms == null
            ? `${fault.flag}: the page did not finish loading while it was held (it waits for it: a script, stylesheet, font or image?), so after ${HOLD / 1000} s it was let through and this shows the page after the response`
            : `${fault.flag}: the delay ended before the page was checked (after load and --settle), so this shows the page after the response; leave out =${fault.ms} to hold it until the check is done` });
          // what is new against the normal page at this width and scheme: the consequences of the fault, not the page's
          // problems again; the injected failure itself is expected
          const base = baselines.get(key), faulted = new Set(matched);
          for (const f of found) {
            if (f.code === 'request' && faulted.has(f.resource)) continue;
            if (base?.found?.has(sameAs(f))) continue;
            out.push(rename(f));
          }
          if (base?.snap && snap && fault.kind !== 'respond' && !early) {
            const { told, loading, texts } = compare(base.snap, snap, alerts);
            const what = list([...new Set(matched.map(short))], 2);
            if (fault.kind !== 'delay') {
              const k = `${key}\0${fault.pattern}\0${fault.kind}`;
              if (!toldBy.has(k)) toldBy.set(k, []);
              toldBy.get(k).push({ state, texts, told, what });
              out.push(...crossCheck(key, fault.pattern));
            }
            if (fault.kind === 'delay') {
              if (!loading.length && !told.length) out.push({ state, severity: 'info', code: 'silent', selector: '', message: `nothing shows that ${what} is loading: no new text, aria-busy, progress element, animation or placeholder while it was pending` });
              else out.push({ state, severity: 'info', code: 'told', selector: '', message: `new on the page while pending: ${list([...loading, ...told])}` });
            } else if (!told.length) {
              const ending = loading.length ? `; the page still shows that it is loading (${list(loading, 2)})` : '';
              out.push({ state, severity: 'warning', code: 'silent', selector: '', message: fault.kind === 'fail'
                ? `nothing tells the user that ${what} failed: no text, alert, status message, dialog or retry button that the normal page does not have${ending}`
                : `nothing tells the user that the list is empty: ${what} answered with ${emptied.map(e => e ? `${e}: []` : '[]').join(', ')}, and the page shows no text the normal page does not have (an empty-state message)${ending}` });
            } else out.push({ state, severity: 'info', code: 'told', selector: '', message: `new on the page: ${list(told)}` });
          }
          return { found: out, shots: shots.map(rename) };
        },
      };
    },
  };
}

const sameAs = f => [f.code, f.selector, f.message].join('\0');
