// --outline: the page as a screen reader gets it, from Chrome's accessibility tree (Accessibility.getFullAXTree), as a
// short indented outline of landmarks, headings and controls with their names and states. CLI only: the tree exists
// only over the DevTools protocol, not in the Vite plugin's page.
//
// Short is the point: an agent reads it to picture a page it has not seen, so ignored and generic nodes are left out
// (their children move up), text a control or heading already has as its name is not repeated, runs of siblings that
// look alike fold into one with a count, and each state is capped.

// Kept wherever they are: what a screen reader user navigates by or acts on.
const KEEP = new Set(`banner navigation main complementary contentinfo region form search
  heading link button checkbox radio switch textbox searchbox combobox listbox option slider spinbutton
  menu menubar menuitem menuitemcheckbox menuitemradio tab tablist tabpanel tree treeitem treegrid grid gridcell
  table row cell columnheader rowheader list listitem radiogroup toolbar dialog alertdialog alert status log timer
  progressbar meter image article figure note tooltip term definition math feed application
  DisclosureTriangle Iframe video audio Date DateTime InputTime ColorWell`.split(/\s+/));
// Kept only with a name (an unnamed group is just a box).
const NAMED = new Set(['group', 'figure']);
// Left out with all they contain: pieces of text layout, list bullets.
const DROP = new Set(['InlineTextBox', 'LineBreak', 'ListMarker']);
// Their content is their name: their text and images are not listed again, only controls nested in them.
const LEAF = new Set(['heading', 'link', 'button', 'checkbox', 'radio', 'switch', 'tab', 'option', 'menuitem', 'menuitemcheckbox',
  'menuitemradio', 'treeitem', 'DisclosureTriangle', 'cell', 'gridcell', 'columnheader', 'rowheader', 'term', 'tooltip', 'image',
  'textbox', 'searchbox', 'combobox', 'slider', 'spinbutton', 'progressbar', 'meter', 'Date', 'DateTime', 'InputTime', 'ColorWell']);
// Fields whose parts are the browser's own (the spin buttons of a date field): nothing inside them is listed
const SEALED = new Set(['textbox', 'searchbox', 'spinbutton', 'slider', 'Date', 'DateTime', 'InputTime', 'ColorWell', 'progressbar', 'meter']);
// Fields: the text next to one is often its label
const FIELD = new Set(['textbox', 'searchbox', 'combobox', 'listbox', 'checkbox', 'radio', 'switch', 'slider', 'spinbutton', 'progressbar',
  'meter', 'date', 'datetime', 'time', 'color']);
// Cells whose content is controls: the controls, not a name made of their text
const CELLS = new Set(['cell', 'gridcell', 'columnheader', 'rowheader', 'treeitem']);
// Roles a screen reader announces with nothing to go on when they have no name
const NEEDS_NAME = new Set(['link', 'button', 'checkbox', 'radio', 'switch', 'textbox', 'searchbox', 'combobox', 'listbox', 'slider',
  'spinbutton', 'menuitem', 'menuitemcheckbox', 'menuitemradio', 'tab', 'dialog', 'alertdialog', 'image', 'iframe', 'progressbar', 'meter',
  'date', 'datetime', 'time', 'color']);
const LANDMARK = new Set(['banner', 'navigation', 'main', 'complementary', 'contentinfo', 'region', 'form', 'search']);
const SHOWN = { DisclosureTriangle: 'button', Iframe: 'iframe', RootWebArea: 'page', Date: 'date', DateTime: 'datetime', InputTime: 'time', ColorWell: 'color' };
// containers that say how many items they hold
const MENU = ['menuitem', 'menuitemcheckbox', 'menuitemradio'];
const ITEMS = { list: [['listitem'], 'items'], listbox: [['option'], 'options'], menu: [MENU, 'items'], menubar: [MENU, 'items'],
  tablist: [['tab'], 'tabs'], tree: [['treeitem'], 'items'], radiogroup: [['radio'], 'options'], table: [['row'], 'rows'], grid: [['row'], 'rows'],
  treegrid: [['row'], 'rows'] };

const squash = s => String(s ?? '').replace(/\s+/g, ' ').trim();
const clip = (s, n) => s.length > n ? s.slice(0, n - 1) + '…' : s;

/**
 * The accessibility tree of the page (overlay false) or of the overlay window.__tsi.open() opened (overlay true) as a
 * compact tree: { role, name?, level?, value?, states?, count?, children? }, text as { role: 'text', name }, and
 * { more: n } where n siblings like the one before it were folded. null when the overlay is not in the tree (not
 * rendered at this width).
 */
export async function axOutline(page, overlay = false) {
  const group = 'temper-inspect-outline';
  try {
    const { nodes } = await page.send('Accessibility.getFullAXTree');
    const byId = new Map(nodes.map(n => [n.nodeId, n]));
    // aria-current is not among the tree's properties: read it from the elements that have it
    const current = new Map(); // backendNodeId -> value
    const els = async expression => {
      const { result } = await page.send('Runtime.evaluate', { expression, objectGroup: group });
      if (!result.objectId) return [];
      const { result: props } = await page.send('Runtime.getProperties', { objectId: result.objectId, ownProperties: true });
      return Promise.all(props.filter(p => /^\d+$/.test(p.name) && p.value?.objectId)
        .map(p => page.send('DOM.describeNode', { objectId: p.value.objectId }).then(r => r.node)));
    };
    for (const node of await els(`[...document.querySelectorAll('[aria-current]')].filter(e => !/^(false)?$/i.test(e.getAttribute('aria-current').trim()))`)) {
      const a = node.attributes ?? [];
      current.set(node.backendNodeId, a[a.indexOf('aria-current') + 1]);
    }
    let root = nodes.find(n => n.role?.value === 'RootWebArea') ?? nodes[0];
    if (overlay) {
      const [el] = await els('[window.__tsi.overlay()].filter(Boolean)');
      root = el && nodes.find(n => n.backendDOMNodeId === el.backendNodeId);
      if (!root) return null;
      // an overlay whose own box is ignored (a plain popover) still shows what it holds; with nothing, it did not render
      if (root.ignored) { const tree = compact(root, byId, current); return tree.children ? { ...tree, role: 'generic' } : null; }
    }
    return compact(root, byId, current);
  } finally {
    await page.send('Runtime.releaseObjectGroup', { objectGroup: group }).catch(() => {});
  }
}

const sigs = new WeakMap();
// what a node looks like without its names: siblings with the same signature fold into one
const sig = n => {
  if (n.more) return '…';
  let s = sigs.get(n);
  if (!s) sigs.set(n, s = `${n.role}${n.level ?? ''}(${(n.children ?? []).map(sig).join(',')})`);
  return s;
};

function compact(root, byId, current) {
  function build(n) {
    const role = n.role?.value;
    if (!role || DROP.has(role)) return [];
    const kids = () => (n.childIds ?? []).flatMap(id => byId.has(id) ? build(byId.get(id)) : []);
    if (n.ignored) return kids();
    // text keeps its outer spaces until it is joined: "All your " + "contacts" + ", sorted" reads as one sentence
    if (role === 'StaticText') { const t = String(n.name?.value ?? '').replace(/\s+/g, ' '); return t.trim() ? [{ role: 'text', name: t }] : []; }
    const name = squash(n.name?.value);
    if (!KEEP.has(role) && !(NAMED.has(role) && name)) return kids();
    return [node(n, role, name, kids())];
  }
  function node(n, role, name, children) {
    const out = { role: SHOWN[role] ?? role };
    const p = Object.fromEntries((n.properties ?? []).map(x => [x.name, x.value?.value]));
    if (role === 'heading' && p.level) out.level = p.level;
    if (name) out.name = name;
    const value = squash(n.value?.value);
    if (value && value !== name && LEAF.has(role) && role !== 'heading') out.value = value;
    const states = [];
    if (current.has(n.backendDOMNodeId)) { const v = current.get(n.backendDOMNodeId); states.push(v === 'true' ? 'current' : `current ${v}`); }
    if (p.expanded !== undefined) states.push(p.expanded ? 'expanded' : 'collapsed');
    if (p.checked !== undefined) states.push(role === 'switch' ? (p.checked === 'true' ? 'on' : 'off') : p.checked === 'true' ? 'checked' : p.checked === 'mixed' ? 'mixed' : 'not checked');
    if (p.pressed !== undefined && p.pressed !== 'false') states.push(p.pressed === 'mixed' ? 'partly pressed' : 'pressed');
    if (p.selected) states.push('selected');
    if (p.disabled) states.push('disabled');
    if (p.invalid && p.invalid !== 'false') states.push('invalid');
    if (p.required) states.push('required');
    if (p.busy) states.push('busy');
    if (states.length) out.states = states;
    if (LEAF.has(role)) {
      // their text is their name; what is left are controls nested in them (a link in a cell, a button in a row header)
      children = SEALED.has(role) ? [] : children.filter(c => c.role !== 'text' && c.role !== 'image');
      if (children.length && CELLS.has(role)) delete out.name;
    } else {
      // text that a name already says is left out: the node's own, or that of the nearest field before or after it
      // (a label's text, an adornment like "kg", an error message the field is described by); the rest joins into
      // one line per run
      const says = (n, text) => n?.name?.toLowerCase().includes(text.trim().toLowerCase());
      const near = (k, step) => { for (k += step; children[k]?.role === 'text'; k += step); return FIELD.has(children[k]?.role) ? children[k] : null; };
      const joined = [];
      children.forEach((c, k) => {
        if (c.role !== 'text') joined.push(c);
        else if (says(out, c.name) || says(near(k, -1), c.name) || says(near(k, 1), c.name)) return;
        else if (joined.at(-1)?.role === 'text') {
          const prev = joined.at(-1);
          prev.name += /\s$/.test(prev.name) || /^[\s,.;:!?)\]]/.test(c.name) ? c.name : ' ' + c.name;
        } else joined.push({ ...c });
      });
      for (const c of joined) if (c.role === 'text') c.name = squash(c.name);
      children = joined;
      if (role === 'row' && children.length) delete out.name; // its cells' text again
    }
    if (ITEMS[role]) {
      // items in nested boxes count too (menuitems in a group), not those of a nested list; a fold marker counts as
      // the items it stands for
      const item = ITEMS[role][0];
      const count = list => list.reduce((s, c, k) => s + (c.more ? (item.includes(list[k - 1]?.role) ? c.more : 0)
        : item.includes(c.role) ? 1 : ITEMS[c.role] ? 0 : count(c.children ?? [])), 0);
      out.count = count(children);
    }
    children = fold(children);
    if (children.length) out.children = children;
    return out;
  }
  const out = node(root, root.role?.value, squash(root.name?.value), (root.childIds ?? []).flatMap(id => byId.has(id) ? build(byId.get(id)) : []));
  return out;
}

// Runs of siblings that look alike: four or more that hold something keep the first; ten or more plain ones keep three.
function fold(children) {
  const out = [];
  for (let i = 0; i < children.length;) {
    let j = i + 1;
    while (j < children.length && sig(children[j]) === sig(children[i])) j++;
    const run = j - i, compound = !!children[i].children, keep = compound ? 1 : 3;
    if (children[i].role !== 'text' && run >= (compound ? 4 : 10)) out.push(...children.slice(i, i + keep), { more: run - keep, after: keep });
    else out.push(...children.slice(i, j));
    i = j;
  }
  return out;
}

/** One line for a node, without its children. */
export function nodeLine(n) {
  if (n.more) return `… ${n.more} more like ${n.after > 1 ? 'these' : 'it'}`;
  if (n.role === 'text') return `"${clip(n.name, 70)}"`;
  const extra = [...(n.count !== undefined && ITEMS[n.role] ? [`${n.count} ${n.count === 1 ? ITEMS[n.role][1].replace(/s$/, '') : ITEMS[n.role][1]}`] : []), ...(n.states ?? [])];
  return `${n.role}${n.level ? ` ${n.level}` : ''}${n.name ? ` "${clip(n.name, 60)}"` : NEEDS_NAME.has(n.role) ? ' (no name)' : ''}${n.value ? ` = "${clip(n.value, 30)}"` : ''}${extra.length ? ` (${extra.join(', ')})` : ''}`;
}

// A small container whose children are all leaves reads well on one line: listitem: link "Ada Lovelace"
const BLOCK = new Set([...LANDMARK, 'page', 'dialog', 'alertdialog', 'table', 'grid', 'treegrid', 'list', 'tree']);
function inline(n) {
  const kids = n.children ?? [];
  if (!kids.length || BLOCK.has(n.role) || kids.length > 6 || kids.some(c => c.children || c.more)) return null;
  const line = `${nodeLine(n)}: ${kids.map(nodeLine).join(', ')}`;
  return line.length <= 120 ? line : null;
}

/** The lines of a tree's children, two spaces per level. */
export function outlineLines(tree) {
  const out = [];
  const walk = (n, depth) => {
    const one = inline(n);
    out.push('  '.repeat(depth) + (one ?? nodeLine(n)));
    if (!one) for (const c of n.children ?? []) walk(c, depth + 1);
  };
  for (const c of tree?.children ?? []) walk(c, 0);
  return out;
}

const indentOf = l => l.length - l.trimStart().length;

/** What changed from lines a to lines b: [{ context, lines: ['- …', '+ …'] }], a removed or added subtree as its first line. */
export function diffOutline(a, b) {
  // longest common subsequence; outlines are a few hundred lines at most
  const m = a.length, n = b.length, L = Array.from({ length: m + 1 }, () => new Uint16Array(n + 1));
  for (let i = m - 1; i >= 0; i--) for (let j = n - 1; j >= 0; j--) L[i][j] = a[i] === b[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
  const ops = [];
  for (let i = 0, j = 0; i < m || j < n;) {
    if (i < m && j < n && a[i] === b[j]) { ops.push(['=', a[i], i]); i++; j++; }
    else if (i < m && (j >= n || L[i + 1][j] >= L[i][j + 1])) { ops.push(['-', a[i], i]); i++; } // removed before added
    else ops.push(['+', b[j++], i]);
  }
  const hunks = [];
  for (let k = 0; k < ops.length;) {
    if (ops[k][0] === '=') { k++; continue; }
    const start = k;
    while (k < ops.length && ops[k][0] !== '=') k++;
    const run = ops.slice(start, k), lines = [];
    for (let r = 0; r < run.length; r++) {
      const [sign, line] = run[r], depth = indentOf(line);
      let inside = 0;
      while (r + 1 < run.length && run[r + 1][0] === sign && indentOf(run[r + 1][1]) > depth) { r++; inside++; }
      lines.push(`${sign} ${line}${inside ? ` (and ${inside} line${inside > 1 ? 's' : ''} inside)` : ''}`);
    }
    // the nearest line above the change that holds it: where in the outline it is
    const first = indentOf(run[0][1]);
    let context = null;
    for (let i = run[0][2] - 1; i >= 0; i--) if (indentOf(a[i]) < first) { context = a[i].trim(); break; }
    hunks.push({ context, lines });
  }
  return hunks;
}

/**
 * The text report of --outline. outlines: [{ url, state, width, tree }], one per state and width (the color scheme
 * changes nothing in the tree). Each state is printed once, at the first width it shows at; another width adds only
 * what is different there. `lines` caps the lines per state.
 */
export function formatOutline(outlines, { lines: max = 150 } = {}) {
  const out = [];
  const capped = (list, indent) => {
    for (const l of list.slice(0, max)) out.push(indent + l);
    if (list.length > max) out.push(`${indent}… ${list.length - max} more line${list.length - max > 1 ? 's' : ''} (--outline-lines to show more)`);
  };
  for (const [url, list] of Map.groupBy(outlines, o => o.url)) {
    out.push(url);
    const widths = [...new Set(list.map(o => o.width))];
    for (const [state, per] of Map.groupBy(list, o => o.state)) {
      const shown = per.filter(o => o.tree), base = shown[0];
      const absent = widths.filter(w => !shown.some(o => o.width === w));
      const where = absent.length && shown.length ? ` [only at ${shown.map(o => o.width).join(', ')}]` : '';
      if (!base) { out.push(`  ${state}: not rendered at ${widths.join(', ')}`); continue; }
      const head = state === 'page' ? nodeLine(base.tree) : ['generic', 'none'].includes(base.tree.role) ? state : `${state}: ${nodeLine(base.tree)}`;
      out.push(`  ${head}${where}`);
      const baseLines = outlineLines(base.tree);
      if (!baseLines.length) out.push('    (nothing a screen reader can reach)');
      capped(baseLines, '    ');
      for (const o of shown.slice(1)) {
        const hunks = diffOutline(baseLines, outlineLines(o.tree));
        if (!hunks.length) continue;
        out.push(`    at ${o.width}, instead:`);
        capped(hunks.flatMap((h, k) => [...(h.context && h.context !== hunks[k - 1]?.context ? [`  in ${h.context}:`] : []), ...h.lines.map(l => `  ${l}`)]), '    ');
      }
    }
  }
  return out.join('\n');
}
