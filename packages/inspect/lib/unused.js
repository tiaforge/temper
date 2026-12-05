// --unused: the style rules of the page's own CSS that matched no element in any state the run reached.
// In the page (installUnused, serialized like audit.js and run after it): each rule's selector is tried with
// querySelector in every state (the page, each dialog and popover), with the states a static page is not in ignored,
// as the audit's targets() does. In Node (tally): the results of every width, scheme and URL are united, and a rule
// is unused only if it matched in none of them. Why not the protocol's CSS rule usage tracking: it knows what the
// engine matched, but counts a :hover rule, and every rule for the content of a closed dialog (display: none, so
// never styled), as unused; and it would leave the scoping, the file:line mapping for dev servers and the way states
// are judged to be done again. The in-page way reuses all of that, and can also run in the Vite plugin.
import { readFileSync, existsSync } from 'node:fs';
import { join, isAbsolute, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AUDIT_URL } from './runtime.js';

export const UNUSED_URL = 'temper-inspect-unused.js';

// Runs in the page, after audit.js's install() and prepare(). Installs window.__tsiUnused:
// names() -> the classes, ids, attributes and element names the selectors use, for the script search in Node;
// init({ mentioned, done }); take() once per state; result() -> what this width and scheme found, per rule.
export function installUnused() {
  const css = window.__tsi?.css, sheets = css?.sheets();
  if (!sheets) { window.__tsiUnused = null; return false; }
  const { splitList, nest, STATES, PSEUDO } = css;
  // More states than the audit ignores: a field is invalid or disabled, a list empty, a custom element defined, a
  // <details> or <dialog> [open], only after something happens.
  const MORE = /:(disabled|enabled|invalid|valid|in-range|out-of-range|read-only|read-write|empty|blank|defined|state\([^)]*\))(?![\w-])|\[\s*open\s*\]/gi;
  const ANY = new RegExp(`${STATES.source}|${MORE.source}`, 'i');
  // attributes that hold a state a user or a script changes: such a selector is "maybe", never plainly dead
  const STATE_ATTR = /^(aria-(expanded|selected|checked|pressed|current|busy|invalid|hidden|disabled|grabbed|sort)|hidden|inert|disabled|checked|selected)$/;

  // One stylesheet = one file: the same sheet under another query string, or on another page, has the same key.
  const devIds = new Set([...document.querySelectorAll('style[data-vite-dev-id]')].map(s => s.getAttribute('data-vite-dev-id').split('?')[0]));
  const page = location.href.replace(/[?#].*$/, '');
  const keyOf = s => s.base !== document.baseURI ? 'url:' + s.base.replace(/[?#].*$/, '') : devIds.has(s.file) ? 'dev:' + s.file : `page:${page}|${s.file}`;
  // conditions on a whole sheet: <link media>, @import … media / supports() (the imported sheet's media is the rule's)
  const sheetConds = new Map();
  const visitSheet = (sh, conds) => {
    const m = sh.media?.mediaText;
    const c = m && m.toLowerCase() !== 'all' ? [...conds, { name: 'media', pre: m }] : conds;
    sheetConds.set(sh.href ?? sh.ownerNode?.textContent, c);
    let list = []; try { list = sh.cssRules; } catch {}
    for (const r of list) if (r.styleSheet) visitSheet(r.styleSheet, r.supportsText ? [...c, { name: 'supports', pre: r.supportsText }] : c);
  };
  for (const sh of document.styleSheets) visitSheet(sh, []);

  // The selector of one part of a list, ready for querySelector, matching at least what it matches in any state:
  // pseudo-elements and states left out, and a :not() with a state in it left out as a whole (what it excludes
  // depends on the state; leaving a state out inside it would match less, not more). What is left out of a compound
  // alone (`.a :hover > b`) becomes `*`, so the structure stays.
  const alone = (str, at) => at === 0 || /[\s>+~(,]/.test(str[at - 1]);
  const dropNots = s => {
    let out = '', k = 0;
    for (let i = s.indexOf(':not('); i >= 0; i = s.indexOf(':not(', k)) {
      let d = 0, e = i + 4; for (; e < s.length; e++) { if (s[e] === '(') d++; else if (s[e] === ')' && --d === 0) break; }
      out += s.slice(k, i) + (ANY.test(s.slice(i + 5, e)) ? alone(s, i) ? '*' : '' : s.slice(i, e + 1));
      k = e + 1;
    }
    return out + s.slice(k);
  };
  const strip = s => dropNots(s).replace(new RegExp(`${PSEUDO.source}|${STATES.source}|${MORE.source}`, 'gi'),
    (m, ...a) => alone(a.at(-1), a.at(-2)) ? '*' : '').trim();
  // Simple selectors outside :not(), with their place: [{ kind: class|id|attr|tag, name, from, to, req }]. req: the
  // selector cannot match unless some element has it (not inside :is(a, b) and the like, nor written with an escape).
  const ident = /^-?(?:[_a-zA-Z -￿]|\\.)(?:[\w -￿-]|\\.)*/;
  const unesc = s => s.replace(/\\(.)/g, '$1');
  const KEEPS = new Set(['is', 'where', 'has', 'matches', '-webkit-any']);
  const oneArg = (s, k) => { for (let d = 0, e = k + 1; e < s.length; e++) { const c = s[e];
    if (c === '(' || c === '[') d++; else if (c === ')' || c === ']') { if (d-- === 0) return true; } else if (c === ',' && !d) return false; } return true; };
  function tokens(s) {
    const out = [], stack = [{ neg: false, req: true }];
    for (let k = 0; k < s.length;) {
      const c = s[k], { neg, req } = stack.at(-1);
      if (c === '(') {
        const name = s.slice(0, k).match(/:([\w-]+)$/)?.[1].toLowerCase();
        stack.push({ neg: neg || name === 'not', req: req && KEEPS.has(name) && oneArg(s, k) }); k++; continue;
      }
      if (c === ')') { if (stack.length > 1) stack.pop(); k++; continue; }
      if (c === '\\') { k += 2; continue; }
      if (c === '"' || c === "'") { const e = s.indexOf(c, k + 1); k = e < 0 ? s.length : e + 1; continue; }
      if (c === '[') {
        let e = k + 1; for (let q = ''; e < s.length && (q || s[e] !== ']'); e++) { if (q) { if (s[e] === q) q = ''; } else if (s[e] === '"' || s[e] === "'") q = s[e]; }
        const m = s.slice(k + 1, e).match(/^\s*([\w-]+)\s*([~|^$*]?=|$)/); // not a namespaced [xlink|href]
        if (m && !neg) out.push({ kind: 'attr', name: m[1].toLowerCase(), from: k, to: e + 1, req });
        k = e + 1; continue;
      }
      if (c === ':') { k += s.slice(k).match(/^::?[\w-]*/)[0].length; continue; }
      if (c === '.' || c === '#') {
        const m = s.slice(k + 1).match(ident);
        if (m && !neg) out.push({ kind: c === '.' ? 'class' : 'id', name: unesc(m[0]), from: k, to: k + 1 + m[0].length, req: req && !m[0].includes('\\') });
        k += 1 + (m?.[0].length ?? 0); continue;
      }
      if (/[a-zA-Z]/.test(c) && (k === 0 || /[\s>+~(,]/.test(s[k - 1]))) {
        const m = s.slice(k).match(/^[a-zA-Z][\w-]*/)[0];
        if (!neg && s[k + m.length] !== '(' && s[k + m.length] !== '|') out.push({ kind: 'tag', name: m.toLowerCase(), from: k, to: k + m.length, req });
        k += m.length; continue;
      }
      k++;
    }
    return out;
  }
  const prep = part => {
    const q0 = strip(part), q = !q0 || /[>+~]$/.test(q0) ? q0 + '*' : /^[>+~]/.test(q0) ? '*' + q0 : q0;
    const states = [...new Set([...part.replace(PSEUDO, '').matchAll(new RegExp(`${STATES.source}|${MORE.source}`, 'gi'))].map(m => m[0].replace(/\s/g, '')))];
    return { q, states, tokens: tokens(q) };
  };

  // The rules, keyframes, @font-face families and custom properties of the page's own sheets; and each sheet's outline,
  // for folding dead rules into line ranges that can be deleted whole: [{ k: 'rule', id, line, end, kids } | { k:
  // 'group', line, end, kids } (@media and the like) | { k: 'other', line, end } (a declaration, any other at-rule)].
  const rules = [], keyframes = [], faces = [], props = [], outlines = {}, GROUP = ['media', 'supports', 'container', 'scope', 'starting-style', 'document', 'layer'];
  for (const s of sheets) {
    if (!s.own || s.serialized) continue;
    const key = keyOf(s), lineOf = l => s.transformed || l == null ? null : s.line + l - 1;
    const defs = body => { for (const d of body) if (d.t === 'decl' && d.prop.startsWith('--')) props.push({ key, line: lineOf(d.line), name: d.prop }); };
    const visit = (items, sel, conds) => items.map(n => {
      const at = { line: lineOf(n.line), end: lineOf(n.end ?? n.line) };
      if (n.t === 'rule') {
        const full = nest(n.sel, sel), decl = n.body.find(d => d.t === 'decl'), id = `${key}\n${n.line}\n${full}`;
        rules.push({ id, key, ...at, sel: full, raw: n.sel,
          decl: decl ? { prop: decl.prop, value: decl.value } : null, conds, scoped: conds.some(c => c.name === 'scope') && /:scope|&/.test(full) });
        defs(n.body);
        return { k: 'rule', id, ...at, kids: visit(n.body, full, conds) };
      }
      if (n.t === 'at' && n.body) {
        if (n.name === 'keyframes') keyframes.push({ key, line: at.line, name: n.pre.trim().replace(/^["']|["']$/g, '') });
        else if (n.name === 'font-face') { const f = n.body.find(d => d.t === 'decl' && d.prop.toLowerCase() === 'font-family'); if (f) faces.push({ key, line: at.line, name: f.value.trim().replace(/^["']|["']$/g, '') }); }
        else if (GROUP.includes(n.name)) {
          if (sel != null) defs(n.body);
          return { k: 'group', ...at, kids: visit(n.body, sel, n.name === 'layer' ? conds : [...conds, { name: n.name, pre: n.pre }]) };
        }
      }
      return { k: 'other', ...at };
    });
    (outlines[key] ??= []).push(visit(s.tree, null, sheetConds.get(s.base) ?? sheetConds.get(s.text) ?? []));
  }

  // A condition that does not hold at this width and scheme: the rule is not judged here. @container, @scope and
  // @starting-style cannot be evaluated here: their rules are judged by the selector alone (if it matches nothing,
  // the condition does not matter; if it matches, the rule counts as used).
  const media = new Map();
  const offOf = conds => {
    for (const c of conds) {
      if (c.name === 'media') { let m = media.get(c.pre); if (m === undefined) media.set(c.pre, m = matchMedia(c.pre).matches); if (!m) return c; }
      else if (c.name === 'supports') { try { if (!CSS.supports(c.pre)) return c; } catch {} }
      else if (c.name === 'document') return c;
    }
    return null;
  };
  // which of two results of a rule stands: a selector Chrome could not evaluate in one state is not judged, even if it
  // could not match in another (a name it needs was on no element); a condition that held nowhere is the weakest
  const RANK = { used: 5, state: 4, maybe: 3, bad: 2, dead: 1, off: 0 };
  const status = new Map(); // id -> { s, why }
  for (const r of rules) {
    const off = offOf(r.conds);
    if (off) status.set(r.id, { s: 'off', why: `@${off.name} ${off.pre}` });
    else if (r.scoped) status.set(r.id, { s: 'bad', why: ':scope in @scope' });
    else r.parts = splitList(r.sel).map(prep);
  }
  let mentioned = new Set();
  const states = [];

  window.__tsiUnused = {
    names() {
      const out = new Set();
      for (const r of rules) for (const p of r.parts ?? []) for (const t of p.tokens ?? []) if (!(t.kind === 'attr' && STATE_ATTR.test(t.name))) out.add(`${t.kind}:${t.name}`);
      return [...out];
    },
    init({ mentioned: m = [], done = [] } = {}) {
      mentioned = new Set(m);
      for (const id of done) if (!status.has(id)) status.set(id, { s: 'used' });
    },
    take(state) {
      states.push(state);
      // What is on the page now: a selector that needs a class, id, attribute or element name no element has cannot
      // match, and querySelector need not walk the whole page to find that out (most of a dead stylesheet is that).
      const has = { tag: new Set(), class: new Set(), id: new Set(), attr: new Set() }, quirks = document.compatMode === 'BackCompat';
      for (const el of document.getElementsByTagName('*')) {
        has.tag.add(el.localName.toLowerCase());
        for (const c of el.classList) has.class.add(c);
        if (el.id) has.id.add(el.id);
        for (const a of el.attributes) has.attr.add(a.name.toLowerCase());
      }
      const may = ts => quirks || ts.every(t => !t.req || has[t.kind].has(t.name));
      const memo = new Map();
      const test = (q, ts) => { let m = memo.get(q); if (m === undefined) { if (!may(ts)) m = false; else try { m = !!document.querySelector(q); } catch { m = null; } memo.set(q, m); } return m; };
      for (const r of rules) {
        const cur = status.get(r.id);
        if (cur && (cur.s === 'used' || cur.s === 'off' || cur.s === 'bad')) continue;
        let got = null, bad = false;
        for (const p of r.parts) {
          const m = test(p.q, p.tokens);
          if (m === null) { bad = true; continue; } // querySelector threw: another browser's selector
          if (m) { got = p.states.length ? { s: 'state', why: p.states.join(' ') } : { s: 'used' }; if (got.s === 'used') break; }
        }
        if (!got && bad) got = { s: 'bad', why: 'Chrome cannot evaluate it' };
        if (!got && cur?.s !== 'maybe') {
          // matched nothing: would it, without the classes, attributes and elements a script may add later?
          for (const p of r.parts) {
            const loose = p.tokens.filter(t => (t.kind === 'attr' && STATE_ATTR.test(t.name)) || mentioned.has(`${t.kind}:${t.name}`));
            if (!loose.length) continue;
            const without = ts => { let q = p.q; for (const t of [...ts].sort((a, b) => b.from - a.from)) q = q.slice(0, t.from) + (t.kind === 'tag' ? '*' : ':is(*)') + q.slice(t.to); return q; };
            const rest = ts => p.tokens.filter(t => !ts.includes(t));
            if (!test(without(loose), rest(loose))) continue;
            const one = loose.find(t => test(without([t]), rest([t])));
            got = { s: 'maybe', why: (one ? [one] : loose).map(t => `${t.kind}:${t.name}`).join(' ') };
            break;
          }
        }
        got ??= { s: 'dead' };
        if (!cur || RANK[got.s] > RANK[cur.s]) status.set(r.id, got);
      }
    },
    result() {
      // what reads custom properties, keyframes and font families: every sheet (others' too) and style attributes
      const text = sheets.map(s => s.text).join('\n') + '\n' + [...document.querySelectorAll('[style]')].map(e => e.getAttribute('style')).join(';\n');
      const vars = new Set([...text.matchAll(/var\(\s*(--[\w-]+)/g)].map(m => m[1]));
      const anim = new Set([...text.matchAll(/(?:^|[;{\s])animation(?:-name)?\s*:([^;}]*)/gi)].flatMap(m => m[1].split(/[\s,]+/)));
      const fonts = [...text.replace(/@font-face\s*\{[^}]*\}/gi, '').matchAll(/(?:^|[;{\s])font(?:-family)?\s*:([^;}]*)/gi)].map(m => m[1].toLowerCase());
      const loaded = new Set([...document.fonts ?? []].filter(f => f.status === 'loaded').map(f => f.family.replace(/^["']|["']$/g, '').toLowerCase()));
      return {
        states, unreadable: css.unreadable(), outlines,
        rules: rules.map(r => ({ id: r.id, key: r.key, line: r.line, end: r.end, sel: r.sel, raw: r.raw, decl: r.decl, ...(status.get(r.id) ?? { s: 'dead' }) })),
        keyframes: keyframes.map(k => ({ ...k, used: anim.has(k.name) })),
        faces: faces.map(f => ({ ...f, used: loaded.has(f.name.toLowerCase()) || fonts.some(v => v.includes(f.name.toLowerCase())) })),
        props: props.map(p => ({ ...p, used: vars.has(p.name) })),
      };
    },
    // markup a script may stamp out later: <template> content (without <style>), and the values of the attributes
    // frameworks bind in the page (Alpine's :class and x-bind, Vue's v-bind, inline handlers). Not plain attributes:
    // that an element has data-x="a" says nothing about whether a script ever sets data-x="b".
    markup() {
      const bound = /^(:|@|x-|v-|on|hx-|ng-|data-bind|\[|\()/;
      return [...document.querySelectorAll('*')].map(e => [...e.attributes].filter(a => bound.test(a.name) || a.name.includes(':')).map(a => a.value).join(' ')).join('\n')
        + [...document.querySelectorAll('template')].map(t => t.innerHTML.replace(/<style[\s\S]*?<\/style>/gi, '')).join('\n');
    },
  };
  return true;
}

// ── Node ──

/**
 * The text of every script the page loaded (over the protocol, so modules a bundler or dev server split up count too),
 * and of its markup, as a set of searchable words: what a script may later put on an element. Not the audit's own
 * scripts, and not the JS modules a dev server wraps CSS in (they hold every selector of the sheet).
 */
async function corpusOf(page) {
  const found = [], off = page.on('Debugger.scriptParsed', p => found.push(p));
  try { await page.send('Debugger.enable'); } catch { off(); return null; }
  off();
  const skip = u => !u || u === AUDIT_URL || u === UNUSED_URL || /^(chrome|devtools|extensions)/.test(u)
    || /\.(css|scss|sass|less|styl|stylus|pcss|postcss)([?#]|$)|[?&]type=style\b/i.test(u);
  const texts = [];
  for (const p of found) if (!skip(p.url)) try { texts.push((await page.send('Debugger.getScriptSource', { scriptId: p.scriptId })).scriptSource); } catch {}
  await page.send('Debugger.disable').catch(() => {});
  texts.push(await page.evaluate('window.__tsiUnused?.markup() ?? ""'));
  const text = texts.join('\n');
  return {
    text,
    words: new Set(text.split(/[^\w-]+/)),
    tags: new Set([...text.matchAll(/["'`<]([a-zA-Z][\w-]*)(?=["'`\s>/])/g)].map(m => m[1].toLowerCase())),
    prefixes: new Set([...text.matchAll(/([\w-]*[-_])(?:\$\{|["'`]\s*\+)/g)].map(m => m[1].replace(/^.*[^\w-]/, ''))),
    dataset: new Set([...text.matchAll(/dataset(?:\.|\[\s*["'`])([\w$]+)/g)].map(m => m[1])),
  };
}

// Is a class, id, attribute or element name in the scripts or markup? A class can also be built (`is-${state}`).
function mentions(c, kind, name) {
  if (kind === 'tag') return c.tags.has(name);
  const plain = /^[\w-]+$/.test(name) ? c.words.has(name) : c.text.includes(name);
  if (plain) return true;
  if (kind === 'attr' && name.startsWith('data-')) return c.dataset.has(name.slice(5).replace(/-([a-z])/g, (_, x) => x.toUpperCase()));
  if (kind === 'class') for (let k = 1; k < name.length; k++) if ('-_'.includes(name[k]) && c.prefixes.has(name.slice(0, k + 1))) return true;
  return false;
}

/**
 * Collects the usage of every step (one URL at one width and scheme) and makes the report.
 * begin(page, url) -> { take(state), result() } for one step; add(url, result) once the step went through.
 */
export function tally() {
  const corpora = new Map(), rules = new Map(), outlines = new Map(), defs = { keyframes: new Map(), faces: new Map(), props: new Map() };
  const RANK = { used: 5, state: 4, maybe: 3, bad: 2, dead: 1, off: 0 }; // as in the page
  const pages = new Set(), states = new Set();
  let unreadable = false;
  return {
    async begin(page, url) {
      const ok = await page.evaluate(`(${installUnused.toString()})()\n//# sourceURL=${UNUSED_URL}`);
      if (!ok) return null;
      if (!corpora.has(url)) corpora.set(url, await corpusOf(page));
      const c = corpora.get(url), names = await page.evaluate('window.__tsiUnused.names()');
      const mentioned = c ? names.filter(n => { const i = n.indexOf(':'); return mentions(c, n.slice(0, i), n.slice(i + 1)); })
        : names; // no script text: everything may come from a script
      const done = [...rules].filter(([, r]) => r.s === 'used').map(([id]) => id);
      await page.evaluate(`window.__tsiUnused.init(${JSON.stringify({ mentioned, done })})`);
      return {
        take: state => page.evaluate(`window.__tsiUnused.take(${JSON.stringify(state)})`),
        result: () => page.evaluate('window.__tsiUnused.result()'),
      };
    },
    add(url, res) {
      pages.add(url);
      for (const s of res.states) states.add(`${url}\n${s}`);
      unreadable ||= res.unreadable;
      for (const [key, blocks] of Object.entries(res.outlines)) if (!outlines.has(key)) outlines.set(key, blocks);
      for (const r of res.rules) {
        const cur = rules.get(r.id);
        if (!cur) rules.set(r.id, { ...r, url });
        else if (RANK[r.s] > RANK[cur.s]) Object.assign(cur, { s: r.s, why: r.why });
      }
      for (const [kind, list] of [['keyframes', res.keyframes], ['faces', res.faces], ['props', res.props]])
        for (const d of list) {
          const id = `${d.key}\n${d.name}`, cur = defs[kind].get(id);
          if (!cur) defs[kind].set(id, { ...d, url }); else cur.used ||= d.used;
        }
    },
    report({ widths, schemes, root = process.cwd() }) {
      const corpus = [...corpora.values()].filter(Boolean);
      return build({ rules: [...rules.values()], outlines, defs, corpus, pages: pages.size, states: states.size, widths, schemes, unreadable, root });
    },
  };
}

// splits a selector list at its top-level commas (as audit.js does in the page)
const splitList = s => { const out = []; let d = 0, q = '', from = 0;
  for (let k = 0; k < s.length; k++) { const c = s[k];
    if (q) { if (c === '\\') k++; else if (c === q) q = ''; } else if (c === '"' || c === "'") q = c;
    else if (c === '(' || c === '[') d++; else if (c === ')' || c === ']') d--; else if (c === ',' && !d) { out.push(s.slice(from, k).trim()); from = k + 1; } }
  out.push(s.slice(from).trim()); return out.filter(Boolean); };

/** Where a sheet is on disk, if it is under root: { path, show } (show: the name to print). */
export function fileOf(key, root = process.cwd()) {
  const under = p => p && (p === root || p.startsWith(root + sep)) && existsSync(p);
  const rel = p => relative(root, p).split(sep).join('/');
  const at = p => under(p) ? { path: p, show: rel(p) } : null;
  if (key.startsWith('dev:')) {
    const p = key.slice(4);
    return (isAbsolute(p) && at(p)) || at(join(root, p)) || { path: null, show: p };
  }
  const [url, label] = key.startsWith('page:') ? key.slice(5).split('|') : [key.slice(4), null];
  let path = null, show = url;
  try {
    const u = new URL(url);
    if (u.protocol === 'file:') path = fileURLToPath(u);
    else { const p = decodeURIComponent(u.pathname); path = join(root, p.endsWith('/') ? p + 'index.html' : p); show = p; }
  } catch {}
  const found = at(path);
  if (found) show = found.show;
  if (label?.startsWith('<style>')) show += ` ${label}`;
  return { path: found?.path ?? null, show };
}

// The source line of a rule a dev server served transformed: its selector, or failing that its first declaration (and
// the line with the '{' above it), found once in the file. The end: where its braces close.
export function locateRule(lines, r, served) {
  const norm = s => s.replace(/\s+/g, ' ').trim();
  let at = -1;
  const first = norm(splitList(r.raw)[0] ?? '');
  if (first && served.get(norm(r.raw)) === 1) {
    const hits = lines.flatMap((l, i) => { const t = norm(l); return t.startsWith(first) && /^($|[\s,{])/.test(t.slice(first.length)) ? [i] : []; });
    if (hits.length === 1) at = hits[0];
  }
  if (at < 0 && r.decl) {
    const esc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(`(^|[\\s;{])${esc(r.decl.prop)}\\s*:\\s*${r.decl.value.trim().split(/\s+/).map(esc).join('\\s+')}`);
    const hits = lines.flatMap((l, i) => re.test(l) ? [i] : []);
    if (hits.length === 1) for (let i = hits[0]; i >= 0 && i >= hits[0] - 20; i--) if (lines[i].includes('{')) { at = i; break; }
  }
  if (at < 0) return null;
  // the closing brace: skip comments (also // in a preprocessor's file) and strings
  const text = lines.slice(at).join('\n');
  let depth = 0, line = at;
  for (let k = 0; k < text.length; k++) {
    const c = text[k];
    if (c === '\n') { line++; continue; }
    if (c === '/' && text[k + 1] === '*') { const e = text.indexOf('*/', k + 2); if (e < 0) break; line += text.slice(k, e).split('\n').length - 1; k = e + 1; continue; }
    if (c === '/' && text[k + 1] === '/' && (k === 0 || /\s/.test(text[k - 1]))) { const e = text.indexOf('\n', k); if (e < 0) break; k = e - 1; continue; }
    if (c === '"' || c === "'") { for (k++; k < text.length && text[k] !== c && text[k] !== '\n'; k++) if (text[k] === '\\') k++; continue; }
    if (c === '{') depth++;
    else if (c === '}' && --depth === 0) return { line: at + 1, end: line + 1 };
  }
  return { line: at + 1, end: at + 1 };
}

// The dead rules of a sheet, folded into ranges of lines that can be deleted whole: siblings in one block with nothing
// but comments between them, and a whole @media (or the like) when every rule in it is dead. A dead rule that holds a
// used nested rule, or that shares its first or last line with something that stays (`.a {} .b {}` on one line, the
// '{' of the block around it), stands alone and is marked shared: its lines need editing, not deleting.
function fold(blocks, statusOf) {
  const ranges = [], known = new Map();
  const dead = n => { let d = known.get(n); if (d === undefined) known.set(n, d = n.k === 'rule' ? statusOf(n.id) === 'dead' && n.kids.every(k => k.k === 'other' || dead(k))
    : n.k === 'group' ? n.kids.length > 0 && n.kids.every(k => k.k !== 'other' && dead(k)) : false); return d; };
  const rulesIn = n => n.k === 'rule' ? [n, ...n.kids.flatMap(rulesIn)] : n.k === 'group' ? n.kids.flatMap(rulesIn) : [];
  const walk = (items, parent) => {
    let run = [];
    const flush = () => { if (run.length) ranges.push({ from: run[0].line, to: run.at(-1).end, rules: run.flatMap(rulesIn) }); run = []; };
    // siblings do not overlap, so what stays can share only its first and last line with a dead one
    const kept = new Set(items.filter(n => !dead(n)).flatMap(n => [n.line, n.end]));
    if (parent) kept.add(parent.line).add(parent.end);
    items.forEach(n => {
      if (dead(n)) {
        if (kept.has(n.line) || kept.has(n.end)) {
          flush(); ranges.push({ from: n.line, to: n.end, rules: rulesIn(n), shared: true });
        } else run.push(n);
        return;
      }
      flush();
      if (n.k === 'rule' && statusOf(n.id) === 'dead') ranges.push({ from: n.line, to: n.end, rules: [n], shared: true }); // rules nested in it are used
      if (n.k !== 'other') walk(n.kids, n);
    });
    flush();
  };
  for (const b of blocks) walk(b, null);
  return ranges;
}

function build({ rules, outlines, defs, corpus, pages, states, widths, schemes, unreadable, root }) {
  const files = new Map(); // key -> { show, path, rules }
  const fileFor = key => { let f = files.get(key); if (!f) files.set(key, f = { key, ...fileOf(key, root), rules: [] }); return f; };
  for (const r of rules) fileFor(r.key).rules.push(r);
  // lines of rules a dev server served transformed, from the file on disk
  for (const f of files.values()) {
    const loose = f.rules.filter(r => r.line == null);
    if (!loose.length || !f.path) continue;
    let lines; try { lines = readFileSync(f.path, 'utf8').split('\n'); } catch { continue; }
    const served = new Map(); for (const r of f.rules) { const k = r.raw.replace(/\s+/g, ' ').trim(); served.set(k, (served.get(k) ?? 0) + 1); }
    for (const r of loose) Object.assign(r, locateRule(lines, r, served) ?? {});
  }
  const out = { pages, states, widths, schemes, files: [], maybe: [], notJudged: [], stateOnly: [], keyframes: [], fontFaces: [], customProperties: [] };
  for (const f of [...files.values()].sort((a, b) => a.show.localeCompare(b.show))) {
    const list = f.rules.toSorted((a, b) => (a.line ?? Infinity) - (b.line ?? Infinity) || (b.end ?? 0) - (a.end ?? 0));
    const byId = new Map(list.map(r => [r.id, r]));
    const one = r => ({ line: r.line ?? null, end: r.end ?? null, selector: r.sel });
    const blocks = outlines.get(f.key);
    let ranges;
    if (blocks?.every(b => b.every(n => n.line != null))) ranges = fold(blocks, id => byId.get(id)?.s).map(r => ({ ...r, rules: r.rules.map(n => one(byId.get(n.id))) }));
    else {
      // served transformed: the lines are the source's, found one rule at a time, so each rule stands alone. Its lines
      // can be deleted only if no other rule has a line in them, unless that rule holds them all (a used rule around
      // a dead nested one).
      const live = list.filter(r => r.s !== 'dead' && r.line != null);
      const shared = (from, to) => live.some(o => { const a = o.line, b = o.end ?? o.line; return a <= to && b >= from && !(a < from && b > to); });
      ranges = list.filter(r => r.s === 'dead').map(r => ({ from: r.line ?? null, to: r.line == null ? null : r.end ?? r.line, rules: [one(r)],
        ...r.line != null && shared(r.line, r.end ?? r.line) && { shared: true } }));
    }
    ranges = ranges.sort((a, b) => (a.from ?? Infinity) - (b.from ?? Infinity)).map(r => ({ ...r, count: r.rules.length }));
    const dead = list.filter(r => r.s === 'dead').length;
    // all of it can go only if it holds nothing but rules (no @keyframes, @font-face or @import another file may need)
    const whole = dead === list.length && !!blocks?.every(b => b.every(n => n.k !== 'other'));
    out.files.push({ file: f.show, rules: list.length, unused: dead, ...whole && { whole }, ranges });
    for (const r of list) {
      const base = { file: f.show, line: r.line ?? null, end: r.end ?? null, selector: r.sel };
      if (r.s === 'maybe') out.maybe.push({ ...base, why: r.why.split(' ').map(maybeWhy).join('; ') });
      else if (r.s === 'off') out.notJudged.push({ ...base, reason: offReason(r.why) });
      else if (r.s === 'bad') out.notJudged.push({ ...base, reason: r.why === ':scope in @scope' ? 'it is relative to an @scope root, which this report does not evaluate'
        : 'Chrome cannot evaluate this selector (another browser\'s, or not valid)' });
      else if (r.s === 'state') out.stateOnly.push({ ...base, states: r.why.split(' ') });
    }
  }
  // definitions nothing reads: in no stylesheet or style attribute of any page, and not named in any script
  const inScripts = name => corpus.some(c => c.text.includes(name));
  const show = d => { const f = fileFor(d.key); let line = d.line;
    if (line == null && f.path && (d.kind === 'prop' || d.kind === 'keyframes')) try {
      const esc = d.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), re = d.kind === 'prop' ? new RegExp(`${esc}\\s*:`) : new RegExp(`@keyframes\\s+["']?${esc}(?![\\w-])`);
      const hits = readFileSync(f.path, 'utf8').split('\n').flatMap((l, i) => re.test(l) ? [i + 1] : []);
      if (hits.length === 1) line = hits[0];
    } catch {}
    return { file: f.show, line, name: d.name }; };
  if (!unreadable) {
    for (const d of defs.keyframes.values()) if (!d.used && !inScripts(d.name)) out.keyframes.push(show({ ...d, kind: 'keyframes' }));
    for (const d of defs.faces.values()) if (!d.used && !inScripts(d.name)) out.fontFaces.push(show({ ...d, kind: 'face' }));
    const props = Map.groupBy([...defs.props.values()], d => d.name);
    for (const [name, list] of props) if (!list.some(d => d.used) && !inScripts(name)) out.customProperties.push(show({ ...list.sort((a, b) => (a.line ?? 0) - (b.line ?? 0))[0], kind: 'prop' }));
  } else out.unreadable = true;
  return out;
}

// why a rule that matched nothing may still be needed, from the token whose absence made it fail (kind:name)
const maybeWhy = t => {
  const i = t.indexOf(':'), kind = t.slice(0, i), name = t.slice(i + 1);
  if (kind === 'attr' && /^(aria-|hidden$|inert$|disabled$|checked$|selected$)/.test(name)) return `[${name}] is a state set on interaction`;
  return `${kind === 'class' ? '.' + name : kind === 'id' ? '#' + name : kind === 'attr' ? `[${name}]` : `<${name}>`} is named in the page's scripts or markup`;
};

const offReason = why => /^@media\b/.test(why) && /\bprint\b/i.test(why) ? `${why}: print styles`
  : /^@media\b/.test(why) && /prefers-reduced-motion/i.test(why) ? `${why}: the run emulates prefers-reduced-motion: reduce, and no checked width or scheme matches`
  : /^@media\b/.test(why) ? `${why}: no checked width or scheme matches`
  : /^@supports\b/.test(why) ? `${why}: Chrome does not pass this test`
  : `${why}: another browser's at-rule`;

const and = list => list.length > 1 ? `${list.slice(0, -1).join(', ')} and ${list.at(-1)}` : `${list[0] ?? ''}`;
const clip = (s, max) => s.length > max ? s.slice(0, max - 1) + '…' : s;

/** The --unused report as text. */
export function formatUnused(u, { limit = 8 } = {}) {
  const out = [`unused CSS: rules of the page's own stylesheets that matched no element on ${u.pages} page${u.pages === 1 ? '' : 's'}, in ${u.states} state${u.states === 1 ? '' : 's'}, at ${and(u.widths)}, ${and(u.schemes)}`,
    '("unused" means: in the states this run reached. Elements that only appear after other clicks, input or data were not seen: a list of candidates to check, not a verdict.)'];
  const files = u.files.filter(f => f.rules);
  if (!files.length) return [...out, '  no stylesheet of the page\'s own was found'].join('\n');
  const pad = files.flatMap(f => f.ranges).reduce((w, r) => Math.max(w, r.from == null ? 1 : `${r.from}${r.to > r.from ? `–${r.to}` : ''}`.length), 0);
  for (const f of files) {
    if (!f.unused) continue;
    out.push(`  ${f.file} → ${f.whole ? `all ${f.rules} rules unused: the file can probably go` : f.unused === f.rules ? `all ${f.rules} rules unused (it holds other at-rules too)` : `${f.unused} of ${f.rules} rules unused`}`);
    if (f.whole) continue;
    for (const r of f.ranges) {
      const lines = r.from == null ? '?' : `${r.from}${r.to > r.from ? `–${r.to}` : ''}`;
      const sels = [...new Set(r.rules.map(x => x.selector))];
      out.push(`    ${lines.padEnd(pad)}  ${clip(sels.slice(0, 3).join(', '), 100)}${sels.length > 3 ? ', …' : ''}${r.count > 1 ? ` (${r.count} rules)` : ''}${r.shared ? ' (shares lines with CSS that stays: edit them, do not delete them)' : ''}${r.from == null ? ' (line not found in the source)' : ''}`);
    }
  }
  const clean = files.filter(f => !f.unused).map(f => f.file);
  if (clean.length) out.push(`  no unused rules: ${clean.join(', ')}`);
  const list = (title, items, line) => {
    if (!items.length) return;
    out.push(title(items.length));
    for (const it of items.slice(0, limit)) out.push(`    ${it.line ? `${it.file}:${it.line}` : it.file}  ${line(it)}`);
    if (items.length > limit) out.push(`    … ${items.length - limit} more (--limit to show more, --json lists all)`);
  };
  list(n => `maybe unused, not counted above: ${n} rule${n === 1 ? '' : 's'} that match nothing now only for a state or for a class, attribute or element a script may add`,
    u.maybe, it => `${clip(it.selector, 80)}  (${it.why})`);
  list(n => `not judged (they depend on a condition this run did not reach): ${n} rule${n === 1 ? '' : 's'}`, u.notJudged, it => `${clip(it.selector, 80)}  (${it.reason})`);
  if (u.stateOnly.length) {
    const names = [...new Set(u.stateOnly.flatMap(s => s.states))];
    out.push(`counted as used: ${u.stateOnly.length} rule${u.stateOnly.length === 1 ? '' : 's'} that match only with ${clip(names.join(', '), 80)} ignored (--json lists them)`);
  }
  if (u.unreadable) out.push('@keyframes, @font-face and custom properties: not checked, a stylesheet from another origin could not be read');
  list(n => `@keyframes no animation uses: ${n}`, u.keyframes, it => it.name);
  list(n => `@font-face families no font-family uses: ${n}`, u.fontFaces, it => it.name);
  list(n => `custom properties defined but never read with var(), nor named in a script: ${n}`, u.customProperties, it => it.name);
  return out.join('\n');
}
