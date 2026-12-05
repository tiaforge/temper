// --why "<selector>": why an element looks the way it does, as text. For each match, at each width and color scheme:
// its box, what decides its size, and for each style that decides how it looks the declaration that won (selector,
// file:line) and the ones that lost to it, with why they lost. The cascade comes from the DevTools protocol
// (CSS.getMatchedStylesForNode lists the matching rules in cascade order, with their source ranges, and the rules
// of each ancestor for inherited values); the page itself measures the box. CLI only: the Vite plugin runs in the
// page, which cannot see the cascade.
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch, findBrowser } from './cdp.js';
import { install } from './audit.js';
import { NO_GUTTERS, locateDecl } from './inspect.js';

const sides = p => ['top', 'right', 'bottom', 'left'].map(s => p.replace('%', s));
// What is shown by default: a name and the longhands it stands for, in the order they are printed.
export const GROUPS = {
  display: ['display'], position: ['position'], inset: ['top', 'right', 'bottom', 'left'],
  width: ['width'], 'min-width': ['min-width'], 'max-width': ['max-width'],
  height: ['height'], 'min-height': ['min-height'], 'max-height': ['max-height'],
  flex: ['flex-grow', 'flex-shrink', 'flex-basis'],
  margin: sides('margin-%'), padding: sides('padding-%'), gap: ['row-gap', 'column-gap'],
  border: [...sides('border-%-width'), ...sides('border-%-style'), ...sides('border-%-color')],
  'border-radius': ['border-top-left-radius', 'border-top-right-radius', 'border-bottom-right-radius', 'border-bottom-left-radius'],
  overflow: ['overflow-x', 'overflow-y'],
  color: ['color'], background: ['background-color', 'background-image'],
  'font-family': ['font-family'], 'font-size': ['font-size'], 'font-weight': ['font-weight'], 'line-height': ['line-height'],
  opacity: ['opacity'], visibility: ['visibility'],
};
const INHERITED = new Set(['color', 'font-family', 'font-size', 'font-weight', 'font-style', 'font-stretch', 'font-variant', 'line-height',
  'letter-spacing', 'word-spacing', 'text-align', 'text-indent', 'text-transform', 'text-shadow', 'white-space', 'white-space-collapse',
  'text-wrap', 'text-wrap-mode', 'word-break', 'overflow-wrap', 'hyphens', 'visibility', 'cursor', 'direction', 'writing-mode',
  'list-style-type', 'list-style-position', 'list-style-image', 'quotes', 'tab-size', 'caret-color', 'accent-color', 'color-scheme',
  'font-feature-settings', 'font-variation-settings', 'font-kerning', 'font-optical-sizing', 'text-rendering', 'border-collapse',
  'border-spacing', 'empty-cells', 'caption-side', 'pointer-events', '-webkit-text-fill-color', 'text-underline-offset']);
const inherits = p => INHERITED.has(p) || p.startsWith('--');

/**
 * Loads each URL at each width and color scheme, finds `selector` in the page and in every dialog and popover (each
 * opened the way the inspector opens it), and explains the first `max` matches.
 * `props`: names to explain instead of the default set (shorthands stand for their longhands); these are shown even
 * when a browser default or nothing decides them. `root`: where a dev server's stylesheets are looked up (locateDecl).
 * @returns {Promise<Array<{url, selector, count, error?, elements: Array<{index, state, selector, items}>}>>}
 *   items: [{ key, variants: [{ where: ['1280 light', …], text, data }] }], one variant per distinct result
 */
export async function why(urls, selector, { widths = [1280, 390], schemes = ['light', 'dark'], height = 900, settle = 800,
  overlays = true, browser, cookies = [], headers = {}, timeout = 30000, props = null, max = 3, root = process.cwd() } = {}) {
  const share = [...new Set(urls.filter(u => u.startsWith('file:')).map(u => dirname(fileURLToPath(u))))];
  const b = await launch(browser ? browser.split(' ') : findBrowser(), { share, timeout });
  const origins = [...new Set(urls.filter(u => /^https?:/.test(u)).map(u => new URL(u).origin))];
  const out = [];
  try {
    const page = await b.newPage();
    if (Object.keys(headers).length || cookies.length) await page.send('Network.enable');
    if (Object.keys(headers).length) await page.send('Network.setExtraHTTPHeaders', { headers });
    for (const origin of origins) for (const { name, value } of cookies) {
      const { success } = await page.send('Network.setCookie', { name, value, url: origin + '/' });
      if (!success) throw new Error(`Could not set cookie ${name} for ${origin}`);
    }
    for (const url of urls) {
      const result = { url, selector, count: 0, elements: [] };
      const found = new Map(); // index -> { state, selector, items: Map key -> Map text -> { data, where } }
      for (const width of widths) for (const scheme of schemes) {
        const at = `${width} ${scheme}`;
        let step;
        try { step = await explainAt(page, url, selector, { width, height, scheme, settle, overlays, props, max, root }); }
        catch (e) { throw new Error(`${url} at ${at}: ${e.message}`, { cause: e }); }
        if (step.error) { result.error = step.error; break; }
        result.count = Math.max(result.count, step.count);
        for (const el of step.elements) {
          const entry = found.get(el.index) ?? found.set(el.index, { index: el.index, state: el.state, selector: el.selector, items: new Map() }).get(el.index);
          for (const { key, text, vals = [], data } of el.items) {
            const variants = entry.items.get(key) ?? entry.items.set(key, new Map()).get(key);
            const v = variants.get(text) ?? variants.set(text, { text, data, where: [], vals: [] }).get(text);
            v.where.push(at);
            v.vals.push(vals);
          }
        }
      }
      result.elements = [...found.values()].sort((a, c) => a.index - c.index).map(e => ({ ...e,
        items: [...e.items].map(([key, variants]) => ({ key, variants: [...variants.values()].map(fill) })) }));
      out.push(result);
    }
  } finally {
    await b.close();
  }
  return out;
}

// A variant's text with its computed values put in (\u0001 marks each): a value that is the same wherever the rule is
// is told once, one that differs (a color in light and in dark) is told with where it holds, on the same line.
function fill({ text, data, where, vals }) {
  let i = 0;
  const differs = vals.some(v => v.join('\0') !== vals[0].join('\0'));
  return { where, text: text.replace(/\u0001/g, () => {
    const k = i++, by = Map.groupBy(where.map((w, j) => ({ w, x: vals[j][k] })), e => e.x);
    return by.size === 1 ? vals[0][k] : [...by].map(([x, es]) => `${x} [${es.map(e => e.w).join(', ')}]`).join(' / ');
  }), data, ...(differs ? { values: Object.fromEntries(where.map((w, j) => [w, vals[j]])) } : {}) };
}

// One URL at one width and scheme: load it, find the matches, then explain each in its state.
async function explainAt(page, url, selector, { width, height, scheme, settle, overlays, props, max, root }) {
  await page.goto(url, { width, height, scheme, settle });
  await page.evaluate(NO_GUTTERS);
  await page.evaluate(`(${install.toString()})(${JSON.stringify({ overlays, overlayWait: 200 })})`);
  await page.evaluate('window.__tsi.prepare()');
  const sheets = new Map(), off = page.on('CSS.styleSheetAdded', ({ header }) => sheets.set(header.styleSheetId, header));
  try {
    await page.send('DOM.enable');
    await page.send('CSS.enable');
    await page.send('DOM.getDocument', { depth: 0 });
    await page.evaluate('window.__tsi.list()');
    const plan = await page.evaluate(`(${find.toString()})(${JSON.stringify(selector)})`);
    if (plan.error) return { error: plan.error };
    const ctx = { page, url, sheets, root, devServer: plan.devServer, expansions: new Map(), locations: new Map(), viteIds: new Map() };
    const elements = [];
    const picked = plan.states.slice(0, max);
    for (const state of [...new Set(picked)]) {
      let name = 'page';
      if (state >= 0) {
        name = await page.evaluate(`window.__tsi.open(${state})`);
        if (!name) {
          for (let k = 0; k < picked.length; k++) if (picked[k] === state)
            elements.push({ index: k, state: 'a dialog or popover', selector: plan.names[k], items: [{ key: 'box', text: 'box: not shown: the dialog or popover it is in could not be opened', data: { box: null } }] });
          continue;
        }
      }
      for (let k = 0; k < picked.length; k++) if (picked[k] === state) elements.push({ index: k, state: name, ...await explain(ctx, k, props) });
      if (state >= 0) await page.evaluate(`window.__tsi.close(${state})`);
    }
    return { count: plan.states.length, elements };
  } finally {
    off();
    await page.send('CSS.disable').catch(() => {});
    await page.send('DOM.disable').catch(() => {});
  }
}

/**
 * In the page: the elements `selector` matches, ordered by the state they are shown in: the page first (-1), then
 * the overlays in the order list() found them. An element inside a closed dialog or popover (or that is one) belongs
 * to the innermost one, which is opened to show it.
 */
function find(selector) {
  let els;
  try { els = [...document.querySelectorAll(selector)]; } catch (e) { return { error: `invalid selector "${selector}": ${e.message.split('\n')[0]}` }; }
  const overlays = window.__tsi.overlays();
  const stateOf = el => { for (let e = el; e; e = e.parentElement) { const i = overlays.indexOf(e); if (i >= 0) return i; } return -1; };
  const all = els.map((el, k) => ({ el, s: stateOf(el), k })).sort((a, b) => a.s - b.s || a.k - b.k);
  window.__tsiWhyEls = all.map(x => x.el);
  return { states: all.map(x => x.s), names: all.map(x => window.__tsi.sel(x.el)), devServer: !!document.querySelector('script[src*="/@vite/client"]') };
}

/**
 * In the page, with the element as `this`: its name, box, computed values of `props`, writing mode, ancestors (for
 * inherited values) and what decides its size, as lines of text.
 */
function measure(props) {
  const el = this, tsi = window.__tsi, s = getComputedStyle(el), r = el.getBoundingClientRect(), px = Math.round;
  const name = e => tsi.sel(e).split(' "')[0];
  const chain = [];
  for (let a = el.parentElement; a; a = a.parentElement) chain.push(a);
  const computed = Object.fromEntries(props.map(p => [p, s.getPropertyValue(p)]));
  const base = { selector: tsi.sel(el), computed, vertical: !s.writingMode.startsWith('horizontal'), rtl: s.direction === 'rtl',
    ancestors: chain.map(name), parentFlex: !!el.parentElement && /flex/.test(getComputedStyle(el.parentElement).display) };
  if (!el.checkVisibility()) {
    const none = [el, ...chain].find(e => getComputedStyle(e).display === 'none');
    return { ...base, box: null, hidden: none ? (none === el ? 'display: none' : `display: none on ${name(none)}`) : 'not rendered', layout: [] };
  }
  const layout = [], p = el.parentElement, ps = p && getComputedStyle(p);
  const replaced = /^(IMG|SVG|VIDEO|CANVAS|IFRAME|INPUT|SELECT|TEXTAREA|OBJECT|EMBED|PROGRESS|METER|BUTTON)$/i.test(el.tagName);
  const num = v => parseFloat(v) || 0;
  if (s.display === 'contents') layout.push('display: contents: it has no box of its own; its children are laid out as its parent\'s');
  else if (s.display === 'inline' && !replaced) layout.push('inline box: width, height and vertical margins do not apply; its text sets its size');
  else {
    if (s.position === 'absolute' || s.position === 'fixed')
      layout.push(`positioned (${s.position}) against ${s.position === 'fixed' || !el.offsetParent ? 'the viewport' : name(el.offsetParent)}: sized by its content unless width or both left and right are set`);
    else if (ps && /flex/.test(ps.display)) layout.push(`flex item of ${name(p)} (flex-direction: ${ps.flexDirection}${ps.flexWrap === 'nowrap' ? '' : ', ' + ps.flexWrap}): flex: ${s.flexGrow} ${s.flexShrink} ${s.flexBasis}`);
    else if (ps && /grid/.test(ps.display)) layout.push(`grid item of ${name(p)} (grid-template-columns: ${ps.gridTemplateColumns.slice(0, 80)})`);
    else if (s.display === 'table-cell') layout.push('table cell: the table\'s column widths decide its width');
    else if (p && !s.display.startsWith('inline') && s.float === 'none') {
      const cw = p.clientWidth - num(ps.paddingLeft) - num(ps.paddingRight);
      // a block with width: auto fills its parent's content box; one that does not has a width or max-width of its own
      const fills = Math.abs(r.width + num(s.marginLeft) + num(s.marginRight) - cw) < 1;
      layout.push(fills ? `block: fills the content box of ${name(p)} (${px(cw)}px)` : `block in ${name(p)} (content box ${px(cw)}px), not filling it`);
    }
    // what holds it at its size: a max- or min- size it has reached (sizes in px only; a % is relative to an unknown box)
    const pad = (a, b) => s.boxSizing === 'border-box' ? 0 : num(s[`padding${a}`]) + num(s[`padding${b}`]) + num(s[`border${a}Width`]) + num(s[`border${b}Width`]);
    const w = r.width - pad('Left', 'Right'), h = r.height - pad('Top', 'Bottom');
    for (const [k, v] of [['max-width', w], ['min-width', w], ['max-height', h], ['min-height', h]]) {
      const lim = s.getPropertyValue(k);
      if (lim.endsWith('px') && num(lim) > 0 && Math.abs(num(lim) - v) < 0.5) layout.push(`held at its ${k} (${lim})`);
    }
    // its text wraps or its content does not fit: what squeezes it, in the words of the squeezed check
    let lines = 0, last = -Infinity;
    // its own lines: text and inline children, not the text of block children stacked inside it
    const range = document.createRange(), rects = [];
    const walk = node => {
      for (const n of node.childNodes) {
        if (n.nodeType === 3 && n.textContent.trim()) { range.selectNodeContents(n); for (const q of range.getClientRects()) if (q.width >= 1) rects.push(q); }
        else if (n.nodeType === 1 && /^(inline|contents)$/.test(getComputedStyle(n).display)) walk(n);
      }
    };
    walk(el);
    rects.sort((a, b) => a.top - b.top);
    for (const q of rects) if (q.top + q.height / 2 - last > q.height * 0.5) { lines++; last = q.top + q.height / 2; }
    const tight = el.scrollWidth > el.clientWidth + 1 && s.overflowX !== 'visible';
    if (lines > 1 || tight) {
      const squeeze = tsi.squeeze(el);
      layout.push(`${lines > 1 ? `its text runs onto ${lines} lines` : 'its content is wider than its box'}${squeeze ? '. ' + squeeze : ''}`);
    }
    if (p && ps && ps.display !== 'contents' && s.position !== 'absolute' && s.position !== 'fixed') {
      const pr = p.getBoundingClientRect(), left = pr.left + p.clientLeft + num(ps.paddingLeft), right = left + p.clientWidth - num(ps.paddingLeft) - num(ps.paddingRight);
      const over = Math.max(r.right - right, left - r.left);
      if (over > 1) layout.push(`sticks out of the content box of ${name(p)} by ${px(over)}px${/flex/.test(ps.display) && s.minWidth === 'auto'
        ? ': a flex item does not shrink below its content (min-width: auto); min-width: 0 lets it' : /grid/.test(ps.display) && s.minWidth === 'auto' ? ': a grid item does not shrink below its content (min-width: auto); min-width: 0, or minmax(0, 1fr) for its column, lets it' : ''}`);
    }
    if (el.scrollHeight > el.clientHeight + 1 && !['auto', 'scroll'].includes(s.overflowY) && s.display !== 'inline')
      layout.push(`its content is ${el.scrollHeight - el.clientHeight}px taller than its box (height ${s.height})${s.overflowY === 'visible' ? ' and spills out' : ' and is cut off'}`);
  }
  return { ...base, box: { x: px(r.left), y: px(r.top), width: px(r.width), height: px(r.height) }, hidden: null, layout };
}

// ── the cascade, from CSS.getMatchedStylesForNode ──

// A logical longhand as the physical one it sets in horizontal writing (direction: rtl swaps the inline sides).
function physical(name, rtl) {
  const side = { 'block-start': 'top', 'block-end': 'bottom', 'inline-start': rtl ? 'right' : 'left', 'inline-end': rtl ? 'left' : 'right' };
  let m;
  if ((m = name.match(/^(margin|padding|inset|border)-(block|inline)-(start|end)(-.+)?$/))) {
    const s = side[`${m[2]}-${m[3]}`];
    return m[1] === 'inset' ? s : `${m[1]}-${s}${m[4] ?? ''}`;
  }
  if ((m = name.match(/^border-(start|end)-(start|end)-radius$/))) return `border-${m[1] === 'start' ? 'top' : 'bottom'}-${(m[2] === 'start') !== rtl ? 'left' : 'right'}-radius`;
  if ((m = name.match(/^(min-|max-)?(inline|block)-size$/))) return `${m[1] ?? ''}${m[2] === 'inline' ? 'width' : 'height'}`;
  return { 'overflow-inline': 'overflow-x', 'overflow-block': 'overflow-y' }[name] ?? name;
}

const IMPORTANT = /\s*!\s*important\s*$/i;

/**
 * The declarations of one element, in cascade order (the protocol lists the matching rules so: by origin, layer,
 * specificity and source order; !important is decided below). Each: { prop, value, important, invalid, origin:
 * 'user-agent' | 'attribute' | 'author' | 'inline', order, rule, specificity, layer, prop object }.
 */
function declarations({ matchedCSSRules = [], inlineStyle, attributesStyle }) {
  const out = [];
  let order = 0;
  const add = (style, origin, rule = null, matching = [], specificity = null) => {
    const props = style?.cssProperties ?? [];
    // the declarations as written (they have a source range); the expanded longhands after them have none
    const written = props.some(p => p.range) ? props.filter(p => p.range) : props;
    for (const p of written) {
      if (p.disabled) continue;
      out.push({ prop: p.name, value: p.value.replace(IMPORTANT, ''), important: !!p.important, invalid: p.parsedOk === false,
        origin, rule, matching, specificity, layer: rule?.layers?.map(l => l.text).join('.') ?? '', order: order++, range: p.range, styleSheetId: style.styleSheetId });
    }
  };
  let attrs = !attributesStyle;
  for (const { rule, matchingSelectors } of matchedCSSRules) {
    const matching = matchingSelectors.map(i => rule.selectorList.selectors[i]?.text).filter(Boolean);
    if (!attrs && rule.origin !== 'user-agent') { add(attributesStyle, 'attribute'); attrs = true; }
    const spec = matchingSelectors.map(i => rule.selectorList.selectors[i]?.specificity).filter(Boolean)
      .reduce((a, b) => !a || [b.a - a.a, b.b - a.b, b.c - a.c].find(d => d) > 0 ? b : a, null);
    add(rule.style, rule.origin === 'user-agent' ? 'user-agent' : 'author', rule, matching, spec);
  }
  if (!attrs) add(attributesStyle, 'attribute');
  add(inlineStyle, 'inline');
  return out;
}

// The declaration that wins for longhand `p` among `decls` (those that set it, in cascade order), or null.
function winner(decls) {
  const valid = decls.filter(d => !d.invalid);
  const imp = valid.filter(d => d.important);
  if (!imp.length) return valid.at(-1) ?? null;
  // !important turns the order around: the browser's beats the page's, the style attribute beats rules, and among
  // rules an earlier layer beats a later one (unlayered rules come last)
  const ua = imp.filter(d => d.origin === 'user-agent'), inline = imp.filter(d => d.origin === 'inline');
  if (ua.length) return ua.at(-1);
  if (inline.length) return inline.at(-1);
  const rank = layerRanks(decls);
  return imp.reduce((a, b) => rank(b) < rank(a) || rank(b) === rank(a) && b.order > a.order ? b : a);
}

// The rank of a declaration's layer in cascade order (the order the protocol lists the layers' rules in); unlayered last.
const layerRanks = decls => {
  const first = new Map();
  for (const d of decls) if (d.layer && !first.has(d.layer)) first.set(d.layer, d.order);
  return d => d.layer ? first.get(d.layer) : Infinity;
};

const specText = s => s ? `${s.a},${s.b},${s.c}` : '';
const cmpSpec = (a, b) => !a || !b ? 0 : a.a - b.a || a.b - b.b || a.c - b.c;
const layerName = d => d.layer ? `@layer ${d.layer}` : 'unlayered';

// Why `l` lost to `w`, in a few words.
function reason(l, w) {
  if (l.invalid) return 'invalid, the browser dropped it';
  if (w.important && !l.important) return `the winner is !important`;
  if (w.origin === 'inline' && l.origin !== 'inline') return 'the style attribute beats rules';
  if (l.origin === 'attribute') return 'an HTML attribute loses to any rule';
  if (w.layer !== l.layer) return w.important ? `!important in ${layerName(w)} beats !important in ${layerName(l)} (for !important an earlier layer wins)`
    : `layer order: ${layerName(l)} < ${layerName(w)}`;
  const c = cmpSpec(l.specificity, w.specificity);
  if (c < 0) return `specificity ${specText(l.specificity)} < ${specText(w.specificity)}`;
  if (l.rule && l.rule === w.rule) return 'earlier in the same rule';
  return `same specificity, comes earlier`;
}

const clip = (s, n) => s.length > n ? s.slice(0, n - 1) + '…' : s;

// The selector a rule matched with (the matching ones of a selector list), and the at-rules it sits in.
function ruleText(rule, matching) {
  let sel = (matching.length ? matching : rule.selectorList.selectors.map(s => s.text)).join(', ');
  if (rule.nestingSelectors?.length) sel = `${rule.nestingSelectors.toReversed().join(' → ')} → ${sel}`;
  const at = [...(rule.media ?? []).filter(m => m.source !== 'linkedSheet' && m.source !== 'inlineSheet').map(m => `@media ${m.text}`),
    ...(rule.containerQueries ?? []).map(c => `@container ${c.name ? c.name + ' ' : ''}${c.text}`),
    ...(rule.supports ?? []).map(s => `@supports ${s.text}`), ...(rule.layers?.length ? [`@layer ${rule.layers.map(l => l.text).join('.')}`] : [])];
  return { sel, at };
}

// file:line of a declaration in an author stylesheet. A dev server's transformed CSS gets the line from the source
// file, the way the css and var checks get theirs (locateDecl); without a unique match, the file alone.
async function locate(ctx, d) {
  const h = ctx.sheets.get(d.styleSheetId);
  if (!h) return null;
  if (h.isConstructed || !h.sourceURL) return 'a constructed stylesheet';
  const key = `${d.styleSheetId}\0${d.range?.startLine}\0${d.prop}\0${d.value}`;
  if (ctx.locations.has(key)) return ctx.locations.get(key);
  let file = label(h.sourceURL, ctx.url), transformed = ctx.devServer;
  if (h.isInline && h.ownerNode) {
    if (!ctx.viteIds.has(h.ownerNode)) {
      let id = null;
      try {
        const { object } = await ctx.page.send('DOM.resolveNode', { backendNodeId: h.ownerNode });
        id = (await ctx.page.send('Runtime.callFunctionOn', { objectId: object.objectId, returnByValue: true,
          functionDeclaration: 'function () { return this.getAttribute?.("data-vite-dev-id") ?? null; }' })).result.value;
      } catch {}
      ctx.viteIds.set(h.ownerNode, id);
    }
    const id = ctx.viteIds.get(h.ownerNode);
    if (id) { file = id.split('?')[0]; transformed = true; }
  }
  let at;
  if (transformed) {
    const f = locateDecl({ message: ` (${file})`, decl: { file, prop: d.prop, value: d.value } }, ctx.url, ctx.root);
    at = f.message.slice(2, -1);
  } else at = d.range ? `${file}:${(h.isInline ? h.startLine : 0) + d.range.startLine + 1}` : file;
  ctx.locations.set(key, at);
  return at;
}

// A stylesheet's URL as the css check names it: its path from the page's directory, or its path on the server.
function label(u, page) {
  try {
    const x = new URL(u), dir = page.replace(/[?#].*$/, '').replace(/[^/]*$/, '');
    return decodeURIComponent(x.href.startsWith(dir) ? x.pathname.slice(new URL(dir).pathname.length) : x.pathname) || x.pathname;
  } catch { return u; }
}

// A declaration as data (--json) and as text.
async function describe(ctx, d, from) {
  const out = { origin: d.origin, prop: d.prop, value: d.value, ...(d.important ? { important: true } : {}) };
  if (d.rule) {
    const { sel, at } = ruleText(d.rule, d.matching);
    Object.assign(out, { selector: sel, ...(at.length ? { at } : {}), ...(d.specificity ? { specificity: specText(d.specificity) } : {}) });
    if (d.origin === 'author') out.source = await locate(ctx, d);
  }
  if (from) out.inheritedFrom = from;
  const decl = `${d.prop}: ${clip(d.value, 70)}${d.important ? ' !important' : ''}`;
  out.text = d.origin === 'inline' ? `style="${decl}"`
    : d.origin === 'attribute' ? `an HTML attribute (${decl})`
    : d.origin === 'user-agent' ? `browser default (${clip(out.selector, 40)} { ${decl} })`
    : `\`${clip(out.selector, 80)} { ${decl} }\`${out.at ? ' in ' + out.at.join(' ') : ''}${out.source ? ` (${out.source})` : ''}`;
  if (from) out.text = `inherited from ${from}: ${out.text}`;
  return out;
}

// Shorthand-like formatting of computed values: four sides as 1 to 4 values, kinds (width, style, color) in turn.
function values(longhands, computed) {
  const all = new Set(longhands.map(p => computed[p]));
  if (all.size === 1) return [...all][0];
  const kinds = new Map();
  for (const p of longhands) {
    const k = ['top', 'right', 'bottom', 'left'].includes(p) ? 'inset' : p.replace(/-(top|bottom)-(left|right)-/, '-*-').replace(/-(top|right|bottom|left)(?=-|$)/, '-*');
    (kinds.get(k) ?? kinds.set(k, []).get(k)).push(computed[p]);
  }
  return [...kinds.values()].map(v => {
    if (v.length === 4) { const [t, r, b, l] = v; return (l === r ? b === t ? r === t ? [t] : [t, r] : [t, r, b] : v).join(' '); }
    return [...new Set(v)].join(' ');
  }).join(' ');
}

// How the page expands a property into longhands (a shorthand set to `inherit` in a style object lists them).
async function expand(ctx, names) {
  const missing = [...new Set(names)].filter(n => !ctx.expansions.has(n));
  if (missing.length) {
    const lists = await ctx.page.evaluate(`${JSON.stringify(missing)}.map(n => { const s = document.createElement('div').style; s.setProperty(n, 'inherit'); return [...s]; })`);
    missing.forEach((n, i) => ctx.expansions.set(n, lists[i].length ? lists[i] : [n]));
  }
}

// Element number k of the matches: measured in the page, its cascade read over the protocol.
async function explain(ctx, k, props) {
  const { page } = ctx;
  const { result } = await page.send('Runtime.evaluate', { expression: `window.__tsiWhyEls[${k}]` });
  const { nodeId } = await page.send('DOM.requestNode', { objectId: result.objectId });
  const groups = props ? Object.fromEntries(props.map(p => [p, GROUPS[p] ?? null])) : { ...GROUPS };
  await expand(ctx, Object.keys(groups).filter(g => !groups[g]));
  for (const g in groups) groups[g] ??= ctx.expansions.get(g);
  const longhands = [...new Set(Object.values(groups).flat())];
  const m = await page.send('Runtime.callFunctionOn', { objectId: result.objectId, returnByValue: true,
    functionDeclaration: measure.toString(), arguments: [{ value: longhands }] });
  if (m.exceptionDetails) throw new Error(m.exceptionDetails.exception?.description ?? m.exceptionDetails.text);
  const me = m.result.value;
  const matched = await page.send('CSS.getMatchedStylesForNode', { nodeId });
  const own = declarations(matched);
  const ancestors = (matched.inherited ?? []).map(declarations);
  await expand(ctx, [...own, ...ancestors.flat()].map(d => d.prop));
  // the physical longhands each declaration sets (an invalid one too: it is told as one that lost)
  const sets = d => ctx.expansions.get(d.prop).map(p => me.vertical ? p : physical(p, me.rtl));
  const setting = (decls, p) => decls.filter(d => sets(d).includes(p));
  // an ancestor's name, when the protocol's list of ancestors is the page's (it is one entry per element, parent first)
  const nameOf = i => ancestors.length === me.ancestors.length ? me.ancestors[i] : 'an ancestor';

  // For each longhand: the winning declaration and where it is (own, inherited from ancestor i), and the losers.
  const decide = p => {
    const mine = setting(own, p), w = winner(mine);
    if (w && !(inherits(p) && /^(inherit|unset)$/.test(w.value))) return { w, losers: mine.filter(d => d !== w && d.origin !== 'user-agent'), from: null };
    if (!inherits(p) && !w) return null;
    for (let i = 0; i < ancestors.length; i++) {
      const theirs = setting(ancestors[i], p), aw = winner(theirs);
      if (aw && !/^(inherit|unset)$/.test(aw.value)) return { w: aw, losers: [], from: nameOf(i) };
    }
    return null;
  };

  const items = [{ key: 'box', text: me.box ? `box: ${me.box.width}×${me.box.height} at ${me.box.x},${me.box.y}` : `box: not rendered (${me.hidden})`, data: { box: me.box, hidden: me.hidden } }];
  if (me.layout.length) items.push({ key: 'layout', text: me.layout.map((l, i) => `${i ? '        ' : 'layout: '}${l}`).join('\n'), data: me.layout });
  const defaults = [], defaultVals = [], rows = [];
  for (const [group, hands] of Object.entries(groups)) {
    if (!props && group === 'inset' && me.computed.position === 'static') continue;
    if (!props && group === 'flex' && !me.parentFlex) continue;
    // longhands that the same declaration decides are told together
    const buckets = new Map();
    for (const p of hands) {
      const d = decide(p);
      const key = d ? `${d.from ?? ''}\0${d.w.order}` : 'none';
      (buckets.get(key) ?? buckets.set(key, { d, hands: [] }).get(key)).hands.push(p);
    }
    const lines = [], data = [], ua = [], vals = [];
    // a shorthand is named as written when it decides just these longhands; a longhand by its physical name
    const named = (hs, d) => {
      const own = d && sets(d.w);
      return hs.length === hands.length ? group : own?.length > 1 && own.length === hs.length && hs.every(p => own.includes(p)) ? d.w.prop : hs.join(', ');
    };
    for (const { d, hands: hs } of buckets.values()) {
      const name = named(hs, d), value = values(hs, me.computed);
      if (!d) { if (props) { vals.push(value || '(no value)'); lines.push(`${name}: \u0001 (no rule sets it${hs.some(inherits) ? ', here or on an ancestor' : ''}: initial value)`); data.push({ prop: name, value, winner: null }); } continue; }
      // the browser's own styles: one short mention, all of a group's together (its margin is four declarations)
      if (d.w.origin === 'user-agent' && !props) { if (!d.from) ua.push(...hs); continue; }
      const winnerData = await describe(ctx, d.w, d.from);
      const losers = [];
      const ordered = d.losers.toSorted((a, b) => b.order - a.order);
      for (const l of ordered.slice(0, 2)) losers.push({ ...await describe(ctx, l), reason: reason(l, d.w) });
      vals.push(value);
      lines.push(`${name}: \u0001 ← ${winnerData.text}`);
      for (const l of losers) lines.push(`    loses: ${l.text}: ${l.reason}`);
      if (ordered.length > 2) lines.push(`    … and ${ordered.length - 2} more that lose`);
      data.push({ prop: name, value, winner: winnerData, losers });
    }
    if (lines.length) rows.push({ key: group, text: lines.join('\n'), vals, data,
      alone: data.length === 1 && data[0].winner && !data[0].losers.length ? data[0].winner.text : null });
    if (ua.length) { defaults.push(`${named(ua, null)}: \u0001`); defaultVals.push(values(ua, me.computed)); }
  }
  // properties that one declaration decides, with nothing that lost (font-family, font-size, line-height from one
  // inherited font: …), are told on one line
  for (const row of rows) {
    const same = row.alone && rows.filter(r => r.alone === row.alone);
    if (!same || same.length < 2) { items.push(row); continue; }
    if (same[0] !== row) continue;
    items.push({ key: same.map(r => r.key).join(' '), text: `${same.map(r => `${r.data[0].prop}: \u0001`).join('; ')} ← ${row.alone}`,
      vals: same.flatMap(r => r.vals), data: same.flatMap(r => r.data) });
  }
  if (defaults.length) items.push({ key: 'defaults', text: `browser defaults: ${defaults.join('; ')}`, vals: defaultVals, data: defaults });
  return { selector: me.selector, items };
}

/** The text report: per URL, each element with its items; an item that differs between widths and schemes is told
 * once per variant, with where it holds. */
export function formatWhy(results, { allWhere = [] } = {}) {
  const out = [];
  for (const r of results) {
    out.push(r.url);
    if (r.error) { out.push(`  ${r.error}`); continue; }
    if (!r.count) { out.push(`  "${r.selector}" matches nothing, in the page or in any of its dialogs and popovers.`); continue; }
    const shown = r.elements.length;
    out.push(`  "${r.selector}": ${r.count} element${r.count > 1 ? 's' : ''}${r.count > shown ? `, the first ${shown} shown (narrow the selector, e.g. with :nth-child(), to see another)` : ''}`);
    // what a later match shares with the first one (the same rules on the next card) is not told again
    const told = new Map(r.elements[0]?.items.map(i => [i.key, JSON.stringify(i.variants.map(v => [v.text, v.where]))]));
    for (const e of r.elements) {
      out.push('', `  ${e.selector} (${r.count > 1 ? `${e.index + 1} of ${r.count}, ` : ''}in ${e.state})`);
      const items = e === r.elements[0] ? e.items : e.items.filter(i => i.key === 'box' || told.get(i.key) !== JSON.stringify(i.variants.map(v => [v.text, v.where])));
      const same = e.items.length - items.length;
      for (const { variants } of items) for (const v of variants) {
        const where = v.where.length === allWhere.length ? '' : ` [${v.where.join(', ')}]`;
        const [first, ...rest] = v.text.split('\n');
        out.push(`    ${first}${where}`, ...rest.map(l => `    ${l}`));
      }
      if (same) out.push(`    ${items.length > 1 ? 'the rest' : 'layout and styles'} as for ${r.elements[0].index + 1} of ${r.count}`);
    }
  }
  return out.join('\n');
}
