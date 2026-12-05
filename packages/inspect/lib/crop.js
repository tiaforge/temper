// Pictures of a part of the page for `--sheet`, taken while the audit's state is open: a crop per finding (the element
// with some context and a mark around it) and, for a state that scrolls, the screens below the first one.
// Both scroll the page (or the pane, or the dialog) and put every scroll position back afterwards: the next check runs
// on the same page.

const PAD = 24; // context around the element on each side
const MIN_W = 320, MIN_H = 160; // a 20px icon button needs its toolbar around it to be judged
const MAX_H = 600; // of a taller element its top: where a reader starts, and a crop stays smaller than a screen
const IN_PLACE = new Set(['covered', 'position', 'overflow']); // findings about where on the screen an element is
const MARK = { r: 255, g: 0, b: 255, a: 1 }; // magenta: no theme's color, visible on light and on dark

/** In-page part, serialized like the audit: installs window.__tsiCrop. */
export function helpers() {
  const frames = () => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
  const to = (el, top, left) => el.scrollTo({ top, left, behavior: 'instant' }); // not smooth, whatever the page's CSS says
  const up = el => el.parentElement ?? el.getRootNode().host ?? null;
  let saved = [];
  // Every scroll position that scrolling `el` into view can change: its ancestors' and the document's.
  const save = el => {
    for (let a = el; a; a = up(a)) saved.push([a, a.scrollTop, a.scrollLeft]);
    const d = document.scrollingElement;
    if (d) saved.push([d, d.scrollTop, d.scrollLeft]);
  };
  const restore = async () => {
    for (const [e, t, l] of saved.reverse()) if (e.scrollTop !== t || e.scrollLeft !== l) to(e, t, l);
    saved = [];
    await frames();
  };
  // A clip along one axis: the element's span plus PAD, at least `min`, at most `max` (from its start), moved (and cut)
  // to fit into 0..size.
  const span = (a, b, min, max, size, pad) => {
    let lo = a - pad, hi = b + pad;
    if (hi - lo < min) { const c = (a + b) / 2; lo = c - min / 2; hi = c + min / 2; }
    if (hi - lo > max) hi = lo + max;
    if (lo < 0) { hi -= lo; lo = 0; }
    if (hi > size) { lo -= hi - size; hi = size; }
    return [Math.max(0, Math.round(lo)), Math.round(hi)];
  };

  // The element that scrolls a state: the document, else the largest visible pane that scrolls (an app shell's main);
  // for an overlay, the overlay or its largest scrolling part. Only one that hides 40px or more counts.
  const scrolls = e => e.scrollHeight - e.clientHeight >= 40 && /auto|scroll|overlay/.test(getComputedStyle(e).overflowY);
  const visibleArea = e => {
    const r = e.getBoundingClientRect();
    return Math.max(0, Math.min(r.right, innerWidth) - Math.max(r.left, 0)) * Math.max(0, Math.min(r.bottom, innerHeight) - Math.max(r.top, 0));
  };
  function scrollerOf(root) {
    const d = document.scrollingElement;
    if (!root && d.scrollHeight - d.clientHeight >= 40 && getComputedStyle(d).overflowY !== 'hidden') return d;
    const within = root ?? document.body;
    const all = [within, ...within.querySelectorAll('*')].filter(e => e.checkVisibility() && scrolls(e));
    const best = all.map(e => [e, visibleArea(e)]).sort((a, b) => b[1] - a[1])[0];
    return best && best[1] >= (root ? 1 : innerWidth * innerHeight / 4) ? best[0] : null;
  }
  // What stays put while the scroller scrolls (a fixed or sticky header or toolbar) covers the edge of each screen:
  // the next screen starts that much earlier, so nothing that was under it is missed.
  let sc = null, area = null, pinned = [];
  const covered = edge => {
    let px = 0;
    for (const e of pinned) {
      if (e.contains(sc) || !e.checkVisibility()) continue;
      const r = e.getBoundingClientRect();
      if (r.height >= (area.bottom - area.top) / 2 || Math.min(r.right, area.right) - Math.max(r.left, area.left) < (area.right - area.left) * 0.4) continue;
      if (edge === 'top' && r.top <= area.top + 1 && r.bottom > area.top) px = Math.max(px, r.bottom - area.top);
      if (edge === 'bottom' && r.bottom >= area.bottom - 1 && r.top < area.bottom) px = Math.max(px, area.bottom - r.top);
    }
    return Math.ceil(px);
  };

  window.__tsiCrop = {
    /**
     * Returns the clip (page coordinates) and the mark for the element a finding names, scrolled into view if it is not
     * in view, or null when there is nothing to show (no element, not rendered, off-screen for good). `inPlace`: a
     * finding about where the element is on the screen (covered by a fixed bar, a popover past the viewport's edge)
     * would no longer show once scrolled, so such an element is scrolled to only when no part of it is in view.
     * `note` says when the element is larger than what the crop shows.
     */
    async show(selector, inPlace, pad, minW, minH, maxH) {
      const el = window.__tsi?.element?.(selector);
      if (!el || el === document.body || el === document.documentElement || !el.isConnected || !el.checkVisibility()) return null;
      let r = el.getBoundingClientRect();
      if (r.width < 1 && r.height < 1) return null;
      save(up(el) ?? el);
      const inView = (r, all) => {
        const boxes = [{ left: 0, top: 0, right: innerWidth, bottom: innerHeight }];
        for (let a = up(el); a && a !== document.documentElement; a = up(a)) if (getComputedStyle(a).overflow !== 'visible') boxes.push(a.getBoundingClientRect());
        return boxes.every(b => all ? r.left >= b.left - 1 && r.right <= b.right + 1 && r.top >= b.top - 1 && r.bottom <= b.bottom + 1
          : r.right > b.left && r.left < b.right && r.bottom > b.top && r.top < b.bottom);
      };
      if (!inView(r, !inPlace)) {
        // A tall element shows from its top, which is where a reader starts; any other one in the middle of the screen.
        el.scrollIntoView({ block: r.height > maxH - 2 * pad ? 'start' : 'center', inline: 'nearest', behavior: 'instant' });
        await frames();
        r = el.getBoundingClientRect();
        // A sticky or fixed header can lie over the element's top now: scroll back by as much, and the padding.
        let over = 0;
        for (const x of [r.left + 2, (r.left + r.right) / 2]) {
          const hit = document.elementFromPoint(Math.min(Math.max(x, 0), innerWidth - 1), Math.max(r.top + 1, 0));
          if (!hit || el.contains(hit) || hit.contains(el)) continue;
          let pin = hit;
          while (pin && !/fixed|sticky/.test(getComputedStyle(pin).position)) pin = up(pin);
          if (pin) over = Math.max(over, pin.getBoundingClientRect().bottom - r.top);
        }
        if (over > 0) {
          let s = up(el);
          while (s && s !== document.documentElement && !(s.scrollHeight > s.clientHeight && /auto|scroll|hidden/.test(getComputedStyle(s).overflowY))) s = up(s);
          (s && s !== document.documentElement ? s : document.scrollingElement).scrollBy({ top: -(over + pad), behavior: 'instant' });
          await frames();
          r = el.getBoundingClientRect();
        }
      }
      const [x0, x1] = span(r.left, r.right, minW, innerWidth, innerWidth, pad), [y0, y1] = span(r.top, r.bottom, minH, maxH, innerHeight, pad);
      const w = Math.min(r.right, x1) - Math.max(r.left, x0), h = Math.min(r.bottom, y1) - Math.max(r.top, y0);
      if (w < 1 || h < 1) { await restore(); return null; } // off-screen even now (moved off-canvas)
      const R = Math.round, cut = w < r.width - 1 || h < r.height - 1;
      return {
        clip: { x: x0 + scrollX, y: y0 + scrollY, width: x1 - x0, height: y1 - y0 },
        // 3px outside the element, so the mark does not hide its border. Relative to the clip: a screenshot of a clip
        // draws the overlay as if the clip were the viewport.
        mark: { x: R(r.left - x0) - 3, y: R(r.top - y0) - 3, width: R(r.width) + 6, height: R(r.height) + 6 },
        note: cut ? `shows ${R(w)}×${R(h)} of ${R(r.width)}×${R(r.height)}px` : undefined,
      };
    },
    restore,
    /** Starts screens of a state that scrolls (`selector`: the overlay, or null for the page) at its top; null if it does not scroll. */
    async begin(selector) {
      sc = scrollerOf(selector ? window.__tsi?.element?.(selector) : null);
      if (!sc) return null;
      const d = sc === document.scrollingElement, b = sc.getBoundingClientRect();
      area = d ? { top: 0, bottom: innerHeight, left: 0, right: innerWidth }
        : { top: Math.max(0, b.top + sc.clientTop), bottom: Math.min(innerHeight, b.top + sc.clientTop + sc.clientHeight), left: Math.max(0, b.left), right: Math.min(innerWidth, b.right) };
      pinned = [...document.querySelectorAll('*')].filter(e => /fixed|sticky/.test(getComputedStyle(e).position));
      save(sc);
      to(sc, 0, sc.scrollLeft);
      await frames();
      return { scroller: d ? 'document' : null, height: sc.scrollHeight, view: area.bottom - area.top };
    },
    /** Scrolls to the next screen; returns { x, y, shown } (shown: content px down to this screen's bottom) or null at the end. */
    async next() {
      const view = area.bottom - area.top, from = sc.scrollTop, below = covered('bottom');
      to(sc, from + view - below, sc.scrollLeft);
      await frames();
      const step = view - below - covered('top'); // a sticky header sticks only once scrolled: measured there
      to(sc, from + Math.max(view / 2, step), sc.scrollLeft);
      await frames();
      if (sc.scrollTop <= from + 1) return null;
      return { x: scrollX, y: scrollY, shown: Math.round(sc.scrollTop + view) };
    },
    end: restore,
  };
}

export const HELPERS = `(${helpers.toString()})()`;

/** The crop of a finding's element: { data (base64 PNG), note? }, or null. The page is as it was afterwards. */
export async function cropOf(page, { selector, code }) {
  const box = await page.evaluate(`window.__tsiCrop.show(${JSON.stringify(selector)}, ${IN_PLACE.has(code)}, ${PAD}, ${MIN_W}, ${MIN_H}, ${MAX_H})`);
  if (!box) return null;
  try {
    // The protocol's overlay is drawn above everything, the top layer included (a modal dialog and its backdrop), and
    // is no part of the page: nothing is added to its DOM and nothing can restyle it.
    await page.send('Overlay.highlightRect', { ...box.mark, color: { r: 0, g: 0, b: 0, a: 0 }, outlineColor: MARK });
    const { data } = await page.send('Page.captureScreenshot', { format: 'png', clip: { ...box.clip, scale: 1 } });
    return { data, note: box.note };
  } finally {
    await page.send('Overlay.hideHighlight');
    await page.evaluate('window.__tsiCrop.restore()');
  }
}

/** Runs fn with the Overlay domain on (it needs DOM), and switches both off again. */
export async function withOverlay(page, fn) {
  await page.send('DOM.enable'); await page.send('Overlay.enable');
  try { return await fn(); } finally { await page.send('Overlay.disable'); await page.send('DOM.disable'); }
}

/**
 * The screens below the first of a state that scrolls (`selector` names its overlay; null: the page), as a user sees
 * them while scrolling: what is pinned (a sticky header) shows on each, as it does on screen, and the next screen starts
 * above what it covers. At most `max` screens in all, each width × height. Returns { more: [base64 PNG], height, shown }
 * or null when the state does not scroll; scroll positions are put back.
 */
export async function screensOf(page, selector, { width, height, max }) {
  const start = await page.evaluate(`window.__tsiCrop.begin(${JSON.stringify(selector)})`);
  if (!start) return null;
  const more = [];
  let shown = start.view;
  try {
    while (more.length < max - 1) {
      const at = await page.evaluate('window.__tsiCrop.next()');
      if (!at) break;
      const { data } = await page.send('Page.captureScreenshot', { format: 'png', clip: { x: at.x, y: at.y, width, height, scale: 1 } });
      more.push(data);
      shown = at.shown;
    }
  } finally {
    await page.evaluate('window.__tsiCrop.end()');
  }
  return more.length ? { more, height: start.height, shown: Math.min(shown, start.height) } : null;
}
