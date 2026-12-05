#!/usr/bin/env node
import { dirname } from 'node:path';
import { inspect, format } from '../lib/inspect.js';
import { parseFault } from '../lib/faults.js';
import { inspectTab, refuseWithConnect } from '../lib/connect.js';

const args = process.argv.slice(2);
const opt = (name, fallback) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args.splice(i, 2)[1] : fallback; };
const flag = name => { const i = args.indexOf(`--${name}`); return i >= 0 ? (args.splice(i, 1), true) : false; };
const all = name => { const out = []; for (let i; (i = args.indexOf(`--${name}`)) >= 0;) out.push(args.splice(i, 2)[1]); return out; };
const given = new Set(args.filter(a => a.startsWith('--')).map(a => a.slice(2))); // before the options are taken out

if (!args.length || flag('help')) {
  console.log(`Usage: temper-inspect <url...> [options]

Loads each page in headless Chrome at each width and color scheme, opens every dialog and popover,
and reports layout and accessibility problems as text: horizontal overflow, overlays stuck in a
corner or outside the viewport, text contrast, clipped text, controls without a name, controls
covered by other elements, images without alt, text painted over other text, content poking out of
its box, text squeezed into a sliver, stretched images; the page's health: uncaught exceptions,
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
                        down; plus each state at full size in <dir>/<page>/ for a closer look
  --json                print findings as JSON
  --browser <cmd>       browser command (default: CHROME_PATH or the first Chrome/Chromium found)
  --cookie name=value   set a cookie for each page's origin before it loads, e.g. a session cookie
                        for pages behind a login (repeatable)
  --header "Name: value"  send this header with every request, e.g. Authorization (repeatable)

Faults: each flag adds one more state of every page, loaded again with that fault in place (in the browser
only) and reported with what differs from the normal page, and whether anything tells the user (silent).
A pattern matches the request's path from its start, up to a / or ?: /api/contacts matches
/api/contacts?page=2 and /api/contacts/42, not /src/api/contacts.js; * matches anything; a pattern
starting with http(s):// matches the whole URL. The page itself is never faulted. All repeatable.
  --fail <pattern>[=500]      answer matching requests with this status (default 500)
  --fail <pattern>=offline    fail them at network level, as when offline (fetch rejects)
  --empty <pattern>           let them through and empty the lists in the JSON answer: [] for an array,
                              every non-empty array in an object (counts are left as they are)
  --delay <pattern>[=<ms>]    hold them back and check the page while they are pending (default: held
                              until the check is done)
  --respond <pattern>=<body>  answer them with this body, or =@file (200; JSON, HTML by file name, or text)

A tab of a running browser, as it is (after Playwright, an agent's browser tool or a person brought it
into a state): temper-inspect --connect 9222 [<url>] [--state "form with errors"]
  --connect <where>     a port, host:port, an http:// DevTools address or a ws:// browser endpoint of a
                        browser started with --remote-debugging-port. Checks the tab showing <url> (or
                        whose URL starts with it), or the only tab; lists the tabs when that is not one.
                        Nothing is loaded, opened or closed: the page, or the open modal dialog, and every
                        open dialog and popover are checked, and the tab is left as found. Only errors
                        during the check are seen. At the tab's own size and scheme, unless --widths or
                        --schemes are given: emulated without reloading, then put back, only in a tab no
                        driver is attached to (set them in the driver instead). Not with --cookie,
                        --header, --browser, --settle, --no-overlays or the fault flags.
  --state <name>        the state's name in the report and in --json (default: page)

Exit code 1 when there are errors.`);
  process.exit(args.length ? 0 : 2);
}

const widths = opt('widths', '1280,390').split(',').map(Number);
const schemes = opt('schemes', 'light,dark').split(',');
const settle = Number(opt('settle', '800'));
const timeout = Number(opt('timeout', '30000'));
const limit = Number(opt('limit', '8'));
const browser = opt('browser');
const sheet = opt('sheet');
const json = flag('json'), verbose = flag('verbose'), overlays = !flag('no-overlays');
const connect = opt('connect'), state = opt('state');

try {
  if (given.has('connect')) refuseWithConnect([...given], args);
  else if (given.has('state')) throw new Error('--state names the state of an attached tab: it goes with --connect');
  if (given.has('connect') && (!connect || connect.startsWith('--'))) throw new Error('--connect needs a port, host:port, http:// or ws:// address, e.g. --connect 9222');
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
  const faults = ['fail', 'empty', 'delay', 'respond'].flatMap(kind => all(kind).map(spec => parseFault(kind, spec)));
  const { findings, sheets, shots, faults: did, where } = given.has('connect')
    ? await inspectTab(connect, { url: args[0], state, sheet, timeout, widths: given.has('widths') ? widths : null, schemes: given.has('schemes') ? schemes : null })
    : await inspect(args, { widths, schemes, settle, timeout, overlays, browser, sheet, cookies, headers, faults });
  const allWhere = where ?? widths.flatMap(w => schemes.map(s => `${w} ${s}`));
  console.log(json ? JSON.stringify({ findings, sheets, shots, ...(faults.length ? { faults: did } : {}) }, null, 2) : format(findings, { verbose, limit, allWhere }));
  if (sheets.length && !json) {
    const dirs = [...new Set(shots.map(s => dirname(s.file)))];
    console.log(`\nContact sheets (overview, scaled down):\n${sheets.map(f => '  ' + f).join('\n')}`);
    console.log(`Full-size screenshots (<state>-<width>-<scheme>.png):\n${dirs.map(d => '  ' + d + '/').join('\n')}`);
  }
  process.exit(findings.some(f => f.severity === 'error') ? 1 : 0);
} catch (e) {
  console.error(e.message);
  process.exit(2);
}
