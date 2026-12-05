#!/usr/bin/env node
import { dirname } from 'node:path';
import { inspect, format } from '../lib/inspect.js';
import { formatOutline } from '../lib/outline.js';

const args = process.argv.slice(2);
const opt = (name, fallback) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args.splice(i, 2)[1] : fallback; };
const flag = name => { const i = args.indexOf(`--${name}`); return i >= 0 ? (args.splice(i, 1), true) : false; };
const all = name => { const out = []; for (let i; (i = args.indexOf(`--${name}`)) >= 0;) out.push(args.splice(i, 2)[1]); return out; };

if (!args.length || flag('help')) {
  console.log(`Usage: temper-inspect <url...> [options]

Loads each page in headless Chrome at each width and color scheme, opens every dialog and popover,
and reports layout and accessibility problems as text: horizontal overflow, overlays stuck in a
corner or outside the viewport, text contrast, clipped text, controls without a name, controls
covered by other elements, images without alt, text painted over other text, content poking out of
its box, text squeezed into a sliver, stretched images; the page's structure: headings that skip a
level, no h1, no main landmark, landmarks without names that tell them apart, dialogs without a name,
visible text missing from the accessible name, focusable elements under aria-hidden; the page's
health: uncaught exceptions,
console errors, failed requests, broken images and fonts, quirks mode, a missing viewport tag, lang or
title, duplicate ids and references to ids that do not exist, buttons that submit their form by
accident, layout shift while loading; and the page's own CSS: declarations the browser dropped
(unknown property, invalid value) and var(--name) that is defined nowhere. Point it at a running dev
server.

Options:
  --widths 1280,390     viewport widths (default 1280,390)
  --schemes light,dark  color schemes (default light,dark)
  --settle 800          ms to wait after load for data to arrive (default 800)
  --timeout 30000       ms the browser gets to answer one command; a tab that stops answering (e.g. its
                        renderer went away while the dev server restarted) is replaced and the step
                        run again, twice at most (default 30000)
  --no-overlays         do not open dialogs and popovers
  --verbose             also show info (wrapped rows, small tap targets, upscaled images, animations
                        still running)
  --limit 8             max lines per check and state
  --sheet <dir>         also write contact sheets: one PNG per page showing every state (page, each
                        dialog and popover) at every width and scheme, 3 states per image, scaled
                        down; plus each state at full size in <dir>/<page>/ for a closer look (a
                        page or dialog that scrolls: also the screens below the first, -2.png …),
                        and a crop per finding: the element, marked, with some context, in
                        <dir>/<page>/crops/ and named in the report
  --no-crops            with --sheet, do not write the crops
  --json                print findings as JSON
  --browser <cmd>       browser command (default: CHROME_PATH or the first Chrome/Chromium found)
  --cookie name=value   set a cookie for each page's origin before it loads, e.g. a session cookie
                        for pages behind a login (repeatable)
  --header "Name: value"  send this header with every request, e.g. Authorization (repeatable)
  --why "<selector>"    instead of the report: why the elements this selector matches look as they do,
                        in the page or in the dialog or popover they are in: their box, what decides
                        their size, and for color, background, font, margin, padding, gap, border,
                        radius, display, position, sizes, overflow and opacity the rule that won
                        (selector, file:line) and the ones that lost, with why. Exit code 2 when
                        nothing matches
  --why-props a,b       with --why: explain these properties instead (e.g. font-size,color)
  --outline             print, instead of the findings, what a screen reader gets: per state an indented
                        outline of landmarks, headings and controls with their names and states, from
                        Chrome's accessibility tree; once, with what differs at other widths. Light
                        scheme only unless --schemes is given. With --json: the trees as data.
                        Exit code 0
  --outline-lines 150   max lines per state in the outline

Exit code 1 when there are errors.`);
  process.exit(args.length ? 0 : 2);
}

const widths = opt('widths', '1280,390').split(',').map(Number);
const outline = flag('outline'), outlineLines = Number(opt('outline-lines', '150'));
// the tree does not depend on the color scheme: one is enough, unless asked for (the findings count below covers it)
const schemes = opt('schemes', outline ? 'light' : 'light,dark').split(',');
const settle = Number(opt('settle', '800'));
const timeout = Number(opt('timeout', '30000'));
const limit = Number(opt('limit', '8'));
const browser = opt('browser');
const sheet = opt('sheet');
const json = flag('json'), verbose = flag('verbose'), overlays = !flag('no-overlays'), crops = !flag('no-crops');
const asksWhy = args.includes('--why'), whySelector = opt('why'), whyProps = opt('why-props');

try {
  const cookies = all('cookie').map(c => {
    const i = c?.indexOf('=') ?? -1;
    if (i < 1) throw new Error(`--cookie needs name=value, got "${c ?? ''}"`);
    return { name: c.slice(0, i).trim(), value: c.slice(i + 1).trim() };
  });
  const headers = Object.fromEntries(all('header').map(h => {
    const i = h?.indexOf(':') ?? -1;
    if (i < 1) throw new Error(`--header needs "Name: value", got "${h ?? ''}"`);
    return [h.slice(0, i).trim(), h.slice(i + 1).trim()];
  }));
  if (asksWhy) {
    if (!whySelector) throw new Error('--why needs a selector, e.g. --why "#list .card h2"');
    const { why, formatWhy } = await import('../lib/why.js');
    const props = whyProps?.split(',').map(p => p.trim()).filter(Boolean);
    const results = await why(args, whySelector, { widths, schemes, settle, timeout, overlays, browser, cookies, headers, props });
    console.log(json ? JSON.stringify(results, null, 2) : formatWhy(results, { allWhere: widths.flatMap(w => schemes.map(s => `${w} ${s}`)) }));
    process.exit(results.some(r => r.error || !r.count) ? 2 : 0);
  }
  const { findings, sheets, shots, outlines } = await inspect(args, { widths, schemes, settle, timeout, overlays, browser, sheet, cookies, headers, outline, crops, limit, verbose });
  const allWhere = widths.flatMap(w => schemes.map(s => `${w} ${s}`));
  if (outline) {
    // instead of the findings: the outline is for reading a page, the findings for fixing one; mixed, each hides the other
    const n = s => findings.filter(f => f.severity === s).length;
    console.log(json ? JSON.stringify({ outlines, findings }, null, 2)
      : `${formatOutline(outlines, { lines: outlineLines })}\n\nThe report has ${n('error')} error(s) and ${n('warning')} warning(s): run without --outline to see them.`);
    process.exit(0);
  }
  console.log(json ? JSON.stringify({ findings, sheets, shots }, null, 2) : format(findings, { verbose, limit, allWhere }));
  if (sheets.length && !json) {
    const dirs = [...new Set(shots.map(s => dirname(s.file)))];
    console.log(`\nContact sheets (overview, scaled down):\n${sheets.map(f => '  ' + f).join('\n')}`);
    console.log(`Full-size screenshots (<state>-<width>-<scheme>.png; -2.png … the screens below the first):\n${dirs.map(d => '  ' + d + '/').join('\n')}`);
  }
  process.exit(findings.some(f => f.severity === 'error') ? 1 : 0);
} catch (e) {
  console.error(e.message);
  process.exit(2);
}
