import { writeFileSync, mkdirSync, readFileSync } from 'node:fs';
import { join, dirname, basename, isAbsolute, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch, findBrowser } from './cdp.js';
import { install } from './audit.js';
import { watchRuntime, AUDIT_URL } from './runtime.js';
import { axOutline } from './outline.js';
import { HELPERS, cropOf, withOverlay, screensOf } from './crop.js';
import { faultRun } from './faults.js';
export { inspectTab } from './connect.js'; // --connect: one tab of a running browser, as it is
import { tally } from './unused.js';

/**
 * Loads each URL at each width and color scheme, opens every dialog and popover one at a time, and
 * returns merged findings. With `sheet` (a directory), it also writes contact sheets: one PNG per URL
 * (split into parts of `sheetRows` states) showing every state at every width and scheme, scaled down for an
 * overview, and next to them each state at full size (`<dir>/<page>/<state>-<width>-<scheme>.png`, 1 CSS px = 1 px),
 * to look at details the sheet is too small for. A state that scrolls (a long page, an app shell's pane, a dialog with
 * more content than fits) also gets the screens below the first, up to `screens` in all (`-2.png`, … next to its file).
 * With `crops` (default on), each finding about an element also gets a crop: a small PNG of the element, marked, with
 * some context (`finding.crop`), taken at the first width and scheme where it occurs, at most `limit` per check and
 * state (as the text report shows them), info findings only when `verbose`.
 * Besides the in-page audit, each tab reports what only DevTools sees (runtime.js): exceptions, console errors and
 * failed requests, each in the state during which it happened. A finding with `resource` names the URL it is about.
 * `cookies` ([{ name, value }]) are set for the origin of every http(s) URL before it loads, and `headers`
 * ({ Name: value }) go with every request: for pages behind a login.
 * `timeout`: ms the browser gets to answer one command. A tab that stops answering (its renderer gone, e.g. while
 * a dev server restarts and the page reloads itself) is replaced by a new one and the step is run again, up to
 * `retries` times; `onRetry(message)` hears about it (default: printed to stderr).
 * `outline`: also read each state's accessibility tree (outline.js), once per width: it does not depend on the scheme.
 * `faults` (from faults.js parseFault): each one more state of every page, loaded again with that fault in place;
 * `faults` in the result says what each did.
 * `unused`: also report the rules of the page's own CSS that matched no element in any state (unused.js), as `unused`.
 * @returns {Promise<{findings: Array, sheets: string[], shots: Array<{url, state, width, scheme, file, more?}>, outlines: Array<{url, state, width, tree}>, faults: Array, unused?: object}>}
 */
export async function inspect(urls, { widths = [1280, 390], schemes = ['light', 'dark'], height = 900, settle = 800,
  overlays = true, browser, sheet, sheetRows = 3, cookies = [], headers = {}, timeout = 30000, retries = 2, outline = false,
  onRetry = message => console.error(message), crops = true, limit = 8, verbose = false, screens = 5, faults = [],
  unused = false } = {}) {
  const faulting = faultRun(faults);
  const share = [...new Set(urls.filter(u => u.startsWith('file:')).map(u => dirname(fileURLToPath(u))))];
  const b = await launch(browser ? browser.split(' ') : findBrowser(), { share, timeout });
  const merged = new Map(), sheets = [], shotFiles = [], outlines = [], usage = unused ? tally() : null;
  const origins = [...new Set(urls.filter(u => /^https?:/.test(u)).map(u => new URL(u).origin))];
  const openPage = async () => {
    const page = await b.newPage();
    page.runtime = await watchRuntime(page); // enables Network: also needed for the headers and cookies below
    if (Object.keys(headers).length) await page.send('Network.setExtraHTTPHeaders', { headers });
    for (const origin of origins) for (const { name, value } of cookies) {
      const { success } = await page.send('Network.setCookie', { name, value, url: origin + '/' });
      if (!success) throw new Error(`Could not set cookie ${name} for ${origin}`);
    }
    return page;
  };
  // One width and scheme of one URL: the page, then each overlay. Findings and screenshots only count once the
  // whole step went through, so a step that is run again does not leave half a step behind.
  async function step(page, url, width, scheme, fault = null) {
    const found = [], shots = [], trees = [], cropped = new Map(), rt = page.runtime;
    const fx = faulting.start(page, url, width, scheme, fault); // a faulted state: the page alone, then compared (faults.js)
    const tree = outline && !fault && scheme === schemes[0] ? async (state, overlay) => trees.push({ state, tree: await axOutline(page, overlay) }) : async () => {};
    rt.reset(url);
    await fx.arm();
    await page.goto(url, { width, height, scheme, settle });
    await page.evaluate(NO_GUTTERS);
    await page.evaluate(`(${install.toString()})(${JSON.stringify({ overlays, overlayWait: 200 })})\n//# sourceURL=${AUDIT_URL}`);
    // A file:// page cannot fetch() its own stylesheets, nor read their rules: hand the audit their text (and that of its
    // <style> elements, keyed by their line in the page) over the protocol, so the stylesheet checks see them.
    if (url.startsWith('file:')) {
      const added = [], off = page.on('CSS.styleSheetAdded', ({ header }) => added.push(header));
      await page.send('DOM.enable'); await page.send('CSS.enable'); off();
      const texts = {};
      for (const h of added) if (h.origin === 'regular' && !h.isConstructed && (h.isInline || h.sourceURL.startsWith('file:')))
        try { texts[h.isInline ? `inline:${h.startLine + 1}` : h.sourceURL] ??= (await page.send('CSS.getStyleSheetText', { styleSheetId: h.styleSheetId })).text; } catch {}
      await page.send('CSS.disable'); await page.send('DOM.disable');
      await page.evaluate(`window.__tsiSources = ${JSON.stringify(texts)}`);
    }
    await page.evaluate('window.__tsi.prepare()');
    if (sheet) await page.evaluate(HELPERS);
    const track = usage && await usage.begin(page, url);
    const take = async state => {
      if (!sheet) return;
      // Full size; the contact sheet scales it down when it lays it out.
      const { data } = await page.send('Page.captureScreenshot', { format: 'png', clip: { x: 0, y: 0, width, height, scale: 1 } });
      const scale = Math.min(0.5, 480 / width);
      shots.push({ state, column: `${width} ${scheme}`, width, scheme, data, w: Math.round(width * scale), h: Math.round(height * scale) });
    };
    // A crop for each finding of this state that has none yet (from an earlier width or scheme), up to `limit` per check
    // and severity: so every finding the text report shows has one. Taken while the state is open.
    const cropAll = async list => {
      const group = f => e => e.url === url && e.state === f.state && e.code === f.code && e.severity === f.severity;
      const want = f => {
        if (!f.selector || (f.severity === 'info' && !verbose)) return false;
        const key = keyOf(url, f);
        if (cropped.has(key) || (fx.armed ? merged.has(key) : merged.get(key)?.crop)) return false; // faulted: what the page has too is not reported
        return (fx.armed ? 0 : [...merged.values()].filter(e => e.crop && group(f)(e)).length) + [...cropped.values()].filter(group(f)).length < limit;
      };
      if (!sheet || !crops || !list.some(want)) return;
      await withOverlay(page, async () => {
        for (const f of list) if (want(f)) {
          const c = await cropOf(page, f);
          if (c) cropped.set(keyOf(url, f), { url, state: f.state, code: f.code, severity: f.severity, ...c });
        }
      });
    };
    // The screens below the first of a state that scrolls, added to its shot.
    const below = async (state, overlay) => {
      const shot = sheet && shots.findLast(s => s.state === state);
      if (shot) Object.assign(shot, await screensOf(page, overlay, { width, height, max: screens }) ?? {});
    };
    const pageFound = await page.evaluate(`window.__tsi.check('page')`);
    found.push(...pageFound);
    await fx.look();
    await track?.take('page');
    await tree('page', false);
    await take('page');
    await cropAll(pageFound);
    const count = fx.armed ? 0 : await page.evaluate('window.__tsi.list()');
    for (let i = 0; i < count; i++) {
      rt.begin(); // what the opener's handlers throw or request belongs to the overlay, once its name is known
      const state = await page.evaluate(`window.__tsi.open(${i})`);
      rt.claim(state);
      if (!state) { rt.end(); continue; }
      const stateFound = await page.evaluate(`window.__tsi.check(${JSON.stringify(state)})`);
      found.push(...stateFound);
      await track?.take(state);
      await tree(state, true);
      await take(state);
      await cropAll(stateFound);
      await below(state, state.slice(state.indexOf(' ') + 1));
      await page.evaluate(`window.__tsi.close(${i})`);
      rt.end();
    }
    // A broken <img> is reported by the page with its element; its failed request would say the same again.
    const broken = new Set(found.filter(f => f.code === 'image' && f.resource).map(f => f.resource));
    found.push(...rt.findings().filter(f => !(f.code === 'request' && broken.has(f.resource))));
    // Last, as scrolling the page may load more (lazy images, an endless list): nothing is checked after it.
    await below('page', null);
    const done = await fx.finish({ found, shots }), used = track && await track.result();
    if (!fx.armed) return { ...done, trees, cropped, used };
    // a faulted state's findings were made as the page's and then renamed: their crops go with them
    const named = new Map(done.found.map(f => [keyOf(url, { ...f, state: 'page' }), keyOf(url, f)]));
    return { ...done, trees, used, cropped: new Map([...cropped].flatMap(([key, c]) => named.has(key) ? [[named.get(key), c]] : [])) };
  }
  const replaceable = e => e?.code === 'PAGE_LOST' || e?.code === 'COMMAND_TIMEOUT';
  try {
    let page = await openPage();
    for (const url of urls) {
      const shots = []; // { state, column, data, width, height }
      const cropNo = new Map(); // code -> crops written for this URL
      for (const width of widths) for (const scheme of schemes) for (const fault of [null, ...faults]) {
        for (let attempt = 0; ; attempt++) {
          try {
            const result = await step(page, url, width, scheme, fault);
            for (const f of result.found.map(f => locateDecl(f, url))) {
              // a finding about no element (an exception, a console error, the document) is told apart by its message
              const key = keyOf(url, f);
              const entry = merged.get(key) ?? { url, ...f, where: [] };
              const c = !entry.crop && result.cropped.get(key);
              if (c) {
                const n = (cropNo.get(f.code) ?? 0) + 1, dir = join(sheet, slugOf(url), 'crops');
                cropNo.set(f.code, n);
                mkdirSync(dir, { recursive: true });
                const file = join(dir, `${f.code}-${n}-${width}-${scheme}.png`);
                writeFileSync(file, Buffer.from(c.data, 'base64'));
                entry.crop = { file, width, scheme, ...c.note && { note: c.note } };
              }
              const at = `${width} ${scheme}`;
              if (!entry.where.includes(at)) entry.where.push(at);
              if (!merged.has(key)) merged.set(key, entry);
            }
            shots.push(...result.shots);
            outlines.push(...result.trees.map(t => ({ url, width, ...t })));
            if (result.used) usage.add(url, result.used);
            break;
          } catch (e) {
            if (!replaceable(e) || attempt >= retries) throw new Error(`${url} at ${width} ${scheme}: ${e.message}`, { cause: e });
            onRetry(`temper-inspect: ${url} at ${width} ${scheme}: ${e.message.split('\n')[0]} Trying again in a new tab.`);
            await page.close();
            page = await openPage();
          }
        }
      }
      if (sheet && shots.length) {
        shotFiles.push(...writeShots(url, shots, sheet)); // first: the sheet names the files of the screens below
        sheets.push(...await writeSheets(page, url, shots, sheet, sheetRows));
      }
    }
  } finally {
    await b.close();
  }
  return { findings: [...merged.values()], sheets, shots: shotFiles, outlines, faults: faulting.report(), ...usage && { unused: usage.report({ widths, schemes }) } };
}

/**
 * The source line of a stylesheet finding that has none. A dev server (Vite) serves CSS transformed (imports inlined
 * above it, a preprocessor's output), so the audit gives such a finding the file without a line, and its declaration
 * as `decl`. Here the declaration is searched in the file under `root` (the directory the command runs in, normally
 * the project's): found once, the message ends with `(file:line)`; otherwise the finding stays as it is.
 * (temper's Vite plugin does the same for its dev-page report, lib/vite.js locateDecl.)
 */
export function locateDecl(f, url, root = process.cwd()) {
  if (!f.decl || !f.message.endsWith(` (${f.decl.file})`)) return f;
  const { file, prop, value } = f.decl;
  let dir = '';
  try { dir = dirname(new URL(url).pathname + 'x'); } catch {}
  const esc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`(^|[\\s;{])${esc(prop)}\\s*:\\s*${value.trim().split(/\s+/).map(esc).join('\\s+')}`);
  for (const path of isAbsolute(file) && file.startsWith(root + sep) ? [file] : [join(root, dir, file), join(root, file)]) {
    let lines;
    try { lines = readFileSync(path, 'utf8').split('\n'); } catch { continue; }
    const at = lines.flatMap((l, i) => re.test(l) ? [i + 1] : []);
    if (at.length !== 1) return f;
    return { ...f, message: `${f.message.slice(0, -file.length - 3)} (${relative(root, path).split(sep).join('/')}:${at[0]})` };
  }
  return f;
}

/**
 * The browser runs with hidden scrollbars, which take no space, like the overlay scrollbars of phones and macOS. A
 * reserved scrollbar gutter (`scrollbar-gutter: stable`) still took its 15px there: while a modal dialog was open
 * on a page that scrolls, temper's scroll lock reserves the page's gutter, so the page and every dialog in it were
 * laid out 15px narrower than at that width anywhere (a bottom sheet stopped short of the right edge, content just
 * fitting a phone dialog was reported as overflow, rows wrapped). Without a scrollbar there is no gutter, as with
 * overlay scrollbars. A constructed sheet: no element is added to the page.
 */
export const NO_GUTTERS = `(() => {
  const s = new CSSStyleSheet();
  s.replaceSync('* { scrollbar-width: none !important; }');
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, s];
})()`;

const keyOf = (url, f) => [url, f.state, f.severity, f.code, f.selector, f.selector ? '' : f.message].join('\u0000');

const slugOf = url => new URL(url).pathname.replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '') || 'index';

/**
 * Writes each screenshot at full size into `<dir>/<page slug>/`, named after its state, width and scheme; the screens
 * below the first of a state that scrolls get `-2`, `-3`, … (the shot's `more`).
 */
export function writeShots(url, shots, dir) {
  const sub = join(dir, slugOf(url));
  mkdirSync(sub, { recursive: true });
  const states = [...new Set(shots.map(s => s.state))];
  // Numbered in the order the sheet shows them, so two states whose names slug alike do not overwrite each other.
  const name = state => `${String(states.indexOf(state)).padStart(2, '0')}-${state.replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '').slice(0, 60) || 'state'}`;
  return shots.map(s => {
    const file = join(sub, `${name(s.state)}-${s.width}-${s.scheme}.png`);
    writeFileSync(file, Buffer.from(s.data, 'base64'));
    s.files = [file, ...(s.more ?? []).map((data, i) => {
      const f = file.replace(/\.png$/, `-${i + 2}.png`);
      writeFileSync(f, Buffer.from(data, 'base64'));
      return f;
    })];
    return { url, state: s.state, width: s.width, scheme: s.scheme, file, ...s.more && { more: s.files.slice(1), height: s.height, shown: s.shown } };
  });
}

/** Lays the screenshots out in a grid (rows: states, columns: width × scheme) and screenshots that page. */
export async function writeSheets(page, url, shots, dir, rowsPerSheet) {
  mkdirSync(dir, { recursive: true });
  const columns = [...new Set(shots.map(s => s.column))];
  const states = [...new Set(shots.map(s => s.state))];
  const slug = slugOf(url);
  const esc = t => t.replace(/[&<>"]/g, c => `&#${c.charCodeAt(0)};`);
  // Only the first screen is in the sheet (a 6,000px page scaled into a cell shows nothing): say what is below it, and where.
  const px = n => n.toLocaleString('en-US') + 'px';
  const below = s => !s.more ? '' : `<p>↓ ${px(s.height)} tall${s.shown < s.height ? `, the shots show ${px(s.shown)}` : ''};
    ${s.more.length} more screen${s.more.length > 1 ? 's' : ''}: ${esc(basename(s.files[1]))}${s.more.length > 1 ? ` to -${s.more.length + 1}.png` : ''}</p>`;
  const files = [];
  for (let part = 0; part * rowsPerSheet < states.length; part++) {
    const rows = states.slice(part * rowsPerSheet, (part + 1) * rowsPerSheet);
    const html = `<!doctype html><html><head><style>
      body { margin: 0; padding: 12px; background: #e9e9ec; font: 13px/1.3 system-ui, sans-serif; color: #222; }
      table { border-collapse: separate; border-spacing: 8px; }
      th { text-align: left; font-weight: 600; padding: 0 2px; }
      td { vertical-align: top; } td img { display: block; border: 1px solid #b8b8bf; }
      td.empty { color: #888; } th.state { max-width: 9rem; word-break: break-word; }
      td p { margin: 4px 0 0; color: #555; overflow-wrap: anywhere; }
    </style></head><body><table>
      <tr><th></th>${columns.map(c => `<th>${esc(c)}</th>`).join('')}</tr>
      ${rows.map(state => `<tr><th class="state">${esc(state)}</th>${columns.map(c => {
        const s = shots.find(x => x.state === state && x.column === c);
        return s ? `<td style="width: ${s.w}px"><img src="data:image/png;base64,${s.data}" width="${s.w}" height="${s.h}">${below(s)}</td>` : '<td class="empty">not shown</td>';
      }).join('')}</tr>`).join('')}
    </table></body></html>`;
    const { frameTree } = await page.send('Page.getFrameTree');
    await page.send('Emulation.setDeviceMetricsOverride', { width: 1600, height: 900, deviceScaleFactor: 1, mobile: false });
    await page.send('Page.setDocumentContent', { frameId: frameTree.frame.id, html });
    await new Promise(r => setTimeout(r, 300));
    const { cssContentSize: size } = await page.send('Page.getLayoutMetrics');
    const { data } = await page.send('Page.captureScreenshot', {
      format: 'png', captureBeyondViewport: true, clip: { x: 0, y: 0, width: Math.ceil(size.width), height: Math.ceil(size.height), scale: 1 },
    });
    const file = join(dir, `${slug}${states.length > rowsPerSheet ? `-${part + 1}` : ''}.png`);
    writeFileSync(file, Buffer.from(data, 'base64'));
    files.push(file);
  }
  return files;
}

const RANK = { error: 0, warning: 1, info: 2 };

/** Compact text report: grouped by page and state, at most `limit` lines per check code. */
export function format(findings, { verbose = false, limit = 8, allWhere = [] } = {}) {
  const shown = findings.filter(f => verbose || f.severity !== 'info');
  const counts = Object.fromEntries(['error', 'warning', 'info'].map(s => [s, findings.filter(f => f.severity === s).length]));
  const total = `${counts.error} error(s), ${counts.warning} warning(s)${verbose ? `, ${counts.info} info` : counts.info ? ` (${counts.info} info hidden, --verbose shows them)` : ''}`;
  if (!shown.length) return `No problems found.${counts.info && !verbose ? ` (${counts.info} info hidden, --verbose shows them)` : ''}`;
  const out = [];
  for (const [url, list] of Map.groupBy(shown, f => f.url)) {
    out.push(url);
    for (const [state, items] of Map.groupBy(list, f => f.state)) {
      out.push(`  ${state}`);
      const byCode = Map.groupBy(items.sort((a, b) => RANK[a.severity] - RANK[b.severity]), f => f.code);
      for (const [, group] of byCode) {
        for (const f of group.slice(0, limit)) {
          const where = f.where.length === allWhere.length ? '' : ` [${f.where.join(', ')}]`;
          const crop = f.crop ? ` (crop: ${f.crop.file}${f.crop.note ? `, ${f.crop.note}` : ''})` : '';
          out.push(`    ${f.severity} ${f.code}: ${f.selector ? f.selector + ' ' : ''}${f.message}${where}${crop}`);
        }
        if (group.length > limit) out.push(`    … ${group.length - limit} more ${group[0].code} findings (--limit to show more)`);
      }
    }
  }
  out.push('', total);
  return out.join('\n');
}
