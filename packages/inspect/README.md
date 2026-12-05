# @tiaforge-ui/temper-inspect

A text-only layout and accessibility report for a running page, built for coding agents: one command
instead of a screenshot loop. It works on any page, with or without temper.

```sh
npx temper-inspect http://localhost:5173/contacts/
```

For each URL, it:
- loads the page in headless Chrome or Chromium at each width (default 1280 and 390) and in light and dark mode,
- opens every `<dialog>` and every closed `[popover]` in turn, the way a user does: by clicking a visible
  button that opens it (`commandfor` + `command="show-modal"`, `popovertarget`), so the app sets its state
  first (for example, which contact a detail dialog shows). If that button sits inside another closed
  dialog or popover, that one is opened first. Only when no button opens it is the overlay opened
  directly; the report then says so, and warns if it looks empty (its content probably depends on app
  state),
- reports problems as plain text, with a selector for each element.

Layout and accessibility:

| Check | Code | Severity |
|---|---|---|
| Horizontal overflow (the outermost element that makes the page scroll sideways) | `overflow` | error |
| Dialog or popover stuck in the top-left corner, or extending outside the viewport | `position` | error |
| Text contrast below WCAG AA (4.5:1, or 3:1 for large text) | `contrast` | error below 3:1, otherwise warning |
| Control without an accessible name; image without `alt` | `label`, `alt` | error |
| Field with only a placeholder | `label` | warning |
| Control whose center is covered by another element (clicks go elsewhere) | `covered` | warning |
| Text cut off without an ellipsis | `clipped` | warning |
| Text painted over other text (a fixed height with content that grew, a negative margin, a line-height far below the font size) | `overlap` | warning |
| Content poking out of a box that has a border, a background or a shadow (a long word or URL, a child wider than its parent) | `spill` | warning |
| Text squeezed into a sliver by the layout: a flex or grid item, a table cell or a positioned box whose words stand one per line or break mid-word. The message says what squeezes it | `squeezed` | warning |
| Image stretched: its box has another shape than the image and `object-fit` is `fill` | `distorted` | warning |
| Raster image shown at 1.5× its natural size or more | `upscaled` | info (`--verbose`) |
| Rows that wrapped; tap targets under 24×24 on narrow screens | `wrapped`, `target` | info (`--verbose`) |

The page's structure, as a screen reader user navigates it. What counts is what assistive technology gets: a
visually hidden heading counts, nothing under `aria-hidden="true"` or `inert`, in a closed dialog or not rendered
at a width does.

| Check | Code | Severity |
|---|---|---|
| A heading that skips a level (an h2 followed by an h4), in the page and in each dialog; an empty heading | `heading` | warning |
| The page has headings but no h1 | `heading` | warning |
| The page has more than one h1; it has no headings at all | `heading` | info (`--verbose`) |
| No `main` landmark on a page that has other landmarks (a header, a nav); more than one `main`, banner or contentinfo | `landmark` | warning |
| Landmarks of one kind without names that tell them apart (two `nav` without `aria-label`) | `landmark` | warning |
| No landmarks at all | `landmark` | info (`--verbose`) |
| A dialog (`<dialog>`, `role="dialog"` or `alertdialog`) without an accessible name; a heading inside does not name it | `name` | warning |
| A popover with `role="menu"` without an accessible name | `name` | info (`--verbose`) |
| A control whose visible text is not part of its accessible name (a button reading "Send" with `aria-label="Submit form"`, WCAG 2.5.3 Label in Name). Only where `aria-label` or `aria-labelledby` names it, and only for text with letters (not "×" or a count) | `label-in-name` | warning |
| A focusable element under `aria-hidden="true"`: the keyboard reaches it, a screen reader says nothing | `hidden-focus` | error |

The page's health (is what was measured the real page?):

| Check | Code | Severity |
|---|---|---|
| Uncaught exception or unhandled promise rejection, with file and line | `exception` | error |
| `console.error`, and errors the browser logs itself (a CSP violation) | `console` | warning |
| Request that failed or answered 400 or more | `request` | error for the page, stylesheets, scripts and fonts; warning for the rest |
| Image that did not load; web font that failed to load | `image`, `font` | error; warning |
| Quirks mode (no `<!doctype html>`) | `doctype` | error |
| No viewport meta tag with `width=device-width`; zooming switched off | `viewport`, `zoom` | error; warning |
| `<html>` without `lang`; no `<title>` | `lang`, `title` | warning |
| An id on more than one element | `id` | error when something refers to it, otherwise warning |
| A reference to an id that is not there, or to an element that cannot be its target (`for`, `commandfor`, `popovertarget`, `aria-labelledby`, `list`, `form`; other `aria-*` references, `headers`, `href="#…"`) | `ref` | error for the first group, warning for the second |
| A button that does not do what its attributes say: `popovertarget` on a submit button in a form (it submits), `commandfor` without `type` in a form (Chrome does nothing). As info: a form with two or more buttons without `type`, each of which submits it | `submit` | error; info (`--verbose`) |
| Layout shift while the page loads, with the elements that moved most | `shift` | warning above 0.1, info above 0.01 |
| Animation still running when the page is checked (finite ones get 2 s to end first) | `settle` | info (`--verbose`) |

The page's own CSS (not stylesheets from other origins or `node_modules`):

| Check | Code | Severity |
|---|---|---|
| A declaration the browser dropped, in a stylesheet or a `style` attribute: an unknown property or an invalid value. The message gives the fix it could confirm (`align-item` → `align-items`, `display: flexbox` → `flex`, `margin: 10` → `10px`) and file and line | `css` | error; warning for a property Chrome does not know and that is near no known one (it may be another browser's) |
| `var(--name)` without a fallback where `--name` is defined nowhere, with the nearest defined names (`--tm-color-primary` → `--tm-primary`) | `var` | error; info when no element matches the rule, or when the name is defined but not for these elements |

Not reported as dropped declarations: vendor prefixes, declarations inside `@supports`, and a rejected
declaration next to an accepted one for the same property (a fallback pair).

A dev server such as Vite serves CSS transformed (imports inlined, a preprocessor's output), so a line in what
the browser received is not a line of your file. For such a page the declaration is looked up in the file
under the directory the command runs in; run it from the project's root to get `(src/app.css:12)`. Without a
unique match the finding names the file alone. `--json` carries the declaration as `decl` (file, prop, value).

`exception`, `console` and `request` come from the DevTools side and exist only in this command, and so does
`--outline` (below). All other checks also run in the Vite plugin's `inspect` option, in your own browser tab.

Findings are merged across widths and schemes, and capped per check (`--limit`). The exit code is 1 when
there are errors. `--json` prints machine-readable output.

`--sheet <dir>` also writes a contact sheet per page: one PNG with a row per state (the page, each dialog,
each popover) and a column per width and scheme, at most 3 states per image. Looking at one sheet
replaces a dozen separate screenshots when you also need to judge how it looks. The sheet is scaled down
(a 1280px page shows at 480px), too small to read text or check an icon, so every state is also written
at full size (1 CSS pixel = 1 pixel) to `<dir>/<page>/<state>-<width>-<scheme>.png`, for example
`contacts/01-dialog-dialog-detail-390-dark.png`; `--json` lists them under `shots`.

A state that scrolls (a long page, an app whose main pane scrolls instead of the document, a dialog with more
content than fits) also gets the screens below the first, as a user sees them while scrolling:
`00-page-390-light-2.png`, `-3.png`, up to 5 screens in all. A sticky or fixed header shows on each, as on screen,
and each screen starts above what it covers, so nothing under it is missed. The sheet shows the first screen and
says under it how tall the state's content is and which files show the rest (`more` in `--json`).

With `--sheet`, each finding about an element also gets a crop: a small PNG of the element, outlined in magenta (an
overlay the browser draws, not part of the page), with at least 24px of its surroundings and at least 320×160 in
all, so a 20px icon button is shown with its toolbar. A crop is taken at the first width and scheme where the
finding occurs, with its dialog or popover open, and named after the check:
`contacts/crops/contrast-1-1280-light.png`. The report names it with the finding (`crop` in `--json`). An element
that is not in view is scrolled into view first, and the page scrolled back afterwards; one whose place on the
screen is the problem (`covered`, `position`, `overflow`) is shown where it is. Of a tall element the crop
shows the top 600px, and one wider than the viewport is cut at its edge; the finding then says
`shows 1232×576 of 1232×1400px`. Every line of the report has its crop (`--limit` caps both), none for
info unless `--verbose`, and none for findings about no element (an exception, a failed request, a missing
`lang`). `--no-crops` turns them off.

`--outline` prints what a screen reader gets instead of the findings: Chrome's accessibility tree as a short
outline per state (the page, then each dialog and popover, opened as above), with role, accessible name and the
states that matter. Use it to picture a page you have not seen, or to check what assistive technology hears:

```
  page "Contacts"
    banner
      link "Caley"
      navigation "Main"
        link "Mail"
        link "Contacts" (current page)
    main
      heading 1 "Contacts"
      "All your contacts, sorted by name."
      searchbox "Search"
      checkbox "Favourites only" (checked)
      button "Export" (disabled)
      list (6 items)
        listitem: link "Ada Lovelace"
        … 5 more like it
      button "Add contact"
    at 390, instead:
      in banner:
      -   navigation "Main" (and 2 lines inside)
      +   button "Open menu" (collapsed)
  dialog dialog#add: dialog "Add contact"
    heading 2 "Add contact"
    form
      textbox "Name" (invalid, required)
      button "Save"
```

It is kept short: generic boxes are left out, text that a control's or heading's name already says is not
repeated, a small box goes on one line, four or more siblings that look alike (ten for single controls) fold into
the first with a count, and each state stops after `--outline-lines` lines (default 150). A control without a name
shows as `button (no name)`. The tree does not depend on the color scheme, so `--outline` runs the light scheme
only unless `--schemes` is given; it is printed once, at the first width, with only what differs at the others.
The outline replaces the findings, because the two serve different moments (reading a page, fixing it) and each
would bury the other; the last line counts the errors and warnings, and the exit code is 0. With `--json` the
trees come as data (`outlines`: one per state and width), next to the findings.

`--unused` also lists the style rules of the page's own CSS (the same stylesheets as the checks above) that matched
no element: on none of the pages given, in none of the states checked (the page, each dialog and popover), at no
width and in no scheme. Give it every page that uses the stylesheets, or a rule used on one page is reported for the
others. The same stylesheet under another URL (a query string a dev server adds) is one file.

```sh
npx temper-inspect http://localhost:5173/contacts/ http://localhost:5173/mail/ --unused
```

```
unused CSS: rules of the page's own stylesheets that matched no element on 3 pages, in 20 states, at 1280 and 390, light and dark
("unused" means: in the states this run reached. …)
  src/app.css → 5 of 42 rules unused
    13–14    :where([data-tm-shell="fixed"]), :where([data-tm-shell="fixed"]) > :where(main) (2 rules)
    41       :where([data-tm-rail]) :where(ul)
  src/core.css → 92 of 293 rules unused
    199–209  :where([data-tm-clamp]), :where([data-tm-clamp="2"]), :where([data-tm-clamp="3"]), … (5 rules)
    227      :where([data-tm-cols="3"]) (shares lines with CSS that stays: edit them, do not delete them)
maybe unused, not counted above: 21 rules that match nothing now only for a state or for a class, attribute or element a script may add
    src/core.css:125  :where([hidden]:not([hidden="until-found"]))  ([hidden] is a state set on interaction)
not judged (they depend on a condition this run did not reach): 15 rules
    src/core.css:88  :root, [data-tm-theme]  (@media print: print styles)
counted as used: 61 rules that match only with :empty, :hover, :checked, … ignored (--json lists them)
custom properties defined but never read with var(), nor named in a script: 3
    src/core.css:50  --tm-space-none
```

It is a list of candidates to check before deleting, not a verdict: "unused" means unused in the states this run
reached. Content that appears only after other clicks, typing or data loading was not there to match, so the more
pages and states a run covers, the more the report can be trusted. Where it cannot tell, it errs towards "used":

- A selector is tried with the states a static page is not in left out (`:hover`, `:focus-visible`, `:checked`,
  `:disabled`, `:invalid`, `:empty`, `[open]`, …), and a `:not()` holding such a state left out as a whole; if it then
  matches, the rule counts as used. A pseudo-element counts as its element. `::part()` counts as the host.
- Not judged, with the reason: a rule inside `@media` or `@supports` (also `<link media>` and `@import … media`) whose
  condition held at none of the widths and schemes checked: wider screens, `print`, `forced-colors`,
  `prefers-contrast`, `pointer: coarse`, `prefers-reduced-motion: no-preference` (the run emulates `reduce`); a
  selector Chrome cannot evaluate (another browser's); `:scope` inside `@scope`. A rule inside `@container`, `@scope`
  or `@starting-style` is judged by its selector alone.
- Maybe unused, listed apart and not counted: a rule that matches nothing only for an ARIA state (`aria-expanded`,
  `aria-selected`, `aria-busy`, …), `hidden`, `inert` or `disabled`, or only for a class, id, attribute or element
  name that the page's scripts mention: the source of every script the page loaded (read over the DevTools
  protocol, so all of a bundler's modules), `<template>` content, and framework bindings in the page such as
  Alpine's `:class`. A class built in a script (`` `is-${state}` ``) counts by its prefix.
- Lines: a range holds rules side by side in one block with nothing but comments between them, or a whole `@media`
  (or the like) when every rule in it is unused, so its lines can be deleted as they are. A rule on a line it shares
  with something that stays, or one with used rules nested in it, stands alone and is marked: edit those lines, do
  not delete them. CSS a dev server serves transformed (Sass, Vite) is looked up in the source file under the
  directory the command runs in, by the rule's selector or else its first declaration, one rule at a time; a rule
  that is not found once is listed without a line.
- `@keyframes` no `animation` uses, `@font-face` families no `font-family` uses, and custom properties no `var()`
  reads, in any stylesheet (others' too), `style` attribute or script. Not checked when a stylesheet from another
  origin could not be read, as it may use them.

Not covered: stylesheets inside shadow roots (they are not the page's), `@page`, `@property`, `@counter-style`.
Scripts that load only after a click (a lazy chunk) are not searched. The report comes after the findings and does
not change the exit code. `--json` carries it as `unused`: `files` (each with `ranges`, each listing its rules with
line and selector), `maybe` (with `why`), `notJudged` (with `reason`), `stateOnly`, `keyframes`, `fontFaces` and
`customProperties`.

Scrollbars are hidden and take no space, as on phones and macOS, and so does a reserved scrollbar gutter
(`scrollbar-gutter: stable`, which temper's scroll lock sets on the page while a modal dialog is open): the page
and its dialogs are checked and shot at the full width.

Pages behind a login: pass the session cookie with `--cookie name=value` (set for each page's origin
before it loads) or a token with `--header "Authorization: Bearer …"` (sent with every request, also to
other origins). Both can be repeated. Get the cookie from your dev login, for example
`curl -c - -d 'user=demo&password=demo' http://localhost:3000/login`; temper-inspect does not log in itself.

## Error, empty and loading states

```sh
npx temper-inspect http://localhost:5173/contacts/ --fail /api/contacts --empty /api/contacts --delay /api/contacts
```

Each of these flags adds one more state of every page: the page is loaded again with that fault in place, checked
at every width and scheme, and reported under a name that says what was done. The normal states are checked as
before. Each flag is a state of its own (they are not combined); all can be repeated.

| Flag | What happens to matching requests | State |
|---|---|---|
| `--fail <pattern>[=<status>]` | answered with that status (default 500; a JSON body `{"error": "Internal Server Error"}` for fetch and XHR) | `page, /api/contacts failing (500)` |
| `--fail <pattern>=offline` | fail at network level, as when offline: `fetch` rejects instead of resolving with `ok: false` | `page, /api/contacts failing (offline)` |
| `--empty <pattern>` | go through, and the lists in the JSON answer are emptied: an array becomes `[]`; in an object, every non-empty array, also in nested objects (`{ "items": [...], "total": 24 }` becomes `{ "items": [], "total": 24 }`: counts are left as they are) | `page, /api/contacts empty (items: [])` |
| `--delay <pattern>[=<ms>]` | held back; the page is checked while they are pending, then they are let through. Without `=<ms>` they are held until the check is done (10 s at most, for a page that waits for them to load) | `page, while /api/contacts is loading` |
| `--respond <pattern>=<body>` or `=@<file>` | answered with that body (status 200; JSON, or HTML for an `.html` file, otherwise text; the first `=` ends the pattern) | `page, /api/contacts answering data/one.json` |

A pattern is matched against the request's path and query from the start, up to a `/` or `?`: `/api/contacts`
matches `/api/contacts`, `/api/contacts?page=2` and `/api/contacts/42`, not `/api/contacts-old` or
`/src/api/contacts.js`. `*` matches any characters (`/api/*/photo`). A pattern that starts with `http://` or
`https://` is matched against the whole URL (an API on another origin; a path pattern matches on any origin). The page
itself is never faulted, nor CORS preflights. An answer from another origin carries the CORS headers the page needs.

A faulted state reports what differs from the normal page at the same width and scheme, so the page's own problems
are not repeated: what the page does in consequence (an uncaught exception or unhandled rejection, a
`console.error`, layout problems in what is left). The injected failure itself is expected and is no `request`
finding. Dialogs and popovers are not opened in a faulted state (the normal run covers them). `--sheet` shows the
faulted states like the others; `--json` lists what each fault did under `faults` (pattern, the URLs it matched, the
status or what was emptied).

A fault that did nothing is an error (`fault`), never a clean state: a pattern that matched no request (the message
lists the requests the page made, so the pattern can be fixed), or `--empty` on an answer that is not JSON with a
list in it (HTML, text, an object without arrays: it is passed through unchanged; give the body with `--respond`).
A `--delay <pattern>=<ms>` that ended before the check is a warning: that state shows the page after the response.

Does the page tell the user? Each faulted state is compared with the normal page at the same width and scheme:

| Check | Code | Severity |
|---|---|---|
| `--fail`: nothing visible is there that the normal page does not have (no message, alert or status text, dialog, retry button, `alert()`). Said when the page still shows its loading state instead | `silent` | warning |
| `--fail` together with `--empty` for the same pattern: the failure shows the same as the empty list ("No contacts yet"), so the user is told there is nothing | `silent` | warning |
| `--empty`: no text that the normal page does not have (an empty-state message) | `silent` | warning |
| `--delay`: nothing shows that it is loading: no new text, `aria-busy`, `progress` or `role="progressbar"`, element that keeps animating, or painted box that was not there (a skeleton row, a spinner drawn by CSS) | `silent` | info (`--verbose`) |

`--verbose` also shows what was new (`told`). What it sees: text (also `::before`/`::after` content and the names of
icon buttons and images), in any element, a toast, a live region or a dialog, compared with digits left out (so "0
contacts" instead of "24 contacts" tells nothing). What it does not see: a message that has gone again by the time of
the check (load and `--settle`), one given only by color or an icon without a name, or one inside a canvas; and it
cannot judge what new text says: any new text counts as telling, apart from loading messages ("Loading…", or inside
`aria-busy`, `progress`). The loading check is weaker (a skeleton row with the same class as a real row is not new),
hence info.

Faults are applied in the browser only (DevTools' `Fetch` domain): the dev server gets the same requests as always,
apart from those answered with `--fail` or `--respond`, which never reach it. `--cookie` and `--header` still apply.
In a faulted state the browser cache and service workers are bypassed, so every request is seen.

## A tab as it is: `--connect`

The inspector reaches the states it can by itself: the page as loaded, each dialog and popover with an opener,
and the faults above. For everything else (a form after a failed submit, step 3 of a wizard, a filtered list), let
whatever drives the browser (a Playwright test, an agent's browser tool, a person) bring the tab into the state,
and check the tab as it is now:

```sh
npx temper-inspect --connect 9222                       # the tab of a browser started with --remote-debugging-port=9222
npx temper-inspect --connect 9222 http://localhost:5173/contacts/ --state "form with errors"
```

- `--connect` takes a port (`9222`, on 127.0.0.1), `host:port`, an `http://` DevTools address, or a `ws://` browser
  endpoint (`webSocketDebuggerUrl` from `/json/version`, or Puppeteer's `browser.wsEndpoint()`; not Playwright's
  `wsEndpoint()`, which speaks Playwright's own protocol: give Playwright's browser a debugging port instead).
- Which tab: with a URL, the tab showing it (the fragment does not count), else the tab whose URL starts with it;
  without one, the only tab (blank tabs and the browser's own pages do not count). When that is not exactly one tab,
  the tabs are listed with URL and title and the exit code is 2: it never picks one of several.
- Nothing is loaded, reloaded, opened or closed. Checked are the page and every open dialog and popover, each as its
  own state, as temper's Vite plugin does; while a modal dialog is open, the page behind it is inert and only the
  dialog is checked. No other dialog or popover is opened.
- `--state <name>` names the state in the report and in `--json` (`form with errors`; an open dialog in it is
  `form with errors, dialog dialog#edit`), so that several calls from one test can be told apart.
- Width and scheme: by default only the tab's own, changing nothing; the report says which (`[1000 dark]`).
  `--widths` and `--schemes` emulate each in turn without reloading and put the tab back afterwards, but only in a
  tab no other DevTools client is attached to (a person's browser). A tab driven by Playwright or another DevTools
  client is refused: Chrome keeps one emulation per tab, not one per client, so the inspector's would replace the
  driver's, and when it ends the tab falls back to none: a Playwright page at 1000px, devicePixelRatio 2 and dark
  would end up at its window's size, 1x and light. Set the size and scheme in the driver instead
  (`page.setViewportSize`, `page.emulateMedia`) and run once for each. A page that reacts to its width (closes a menu
  on resize) may also change its state; that is another reason the default changes nothing.
- The tab is left as found: what the check puts into the page (`window.__tsi` and its helpers) is taken out again,
  focus, scroll positions and open overlays are as before, and the tab and the browser stay open. Scrollbars are
  not hidden here, as they are in the inspector's own browser. The stylesheet checks read the page's CSS as usual
  (the audit fetches same-origin stylesheets once more, which the driver's network log shows).
- Exceptions, console errors and failed requests are those that happen during the check: what happened before the
  inspector attached (while the driver clicked its way there) cannot be known.
- If the tab navigates away, closes or crashes during the check, the run fails and says so; unlike without
  `--connect`, it is not repeated in a new tab, which would not be in the state.
- `--sheet` writes a shot of the state at each checked width and scheme; the contact sheet is laid out in a headless
  browser of its own (found as without `--connect`), so no tab or window opens in the attached browser.
- Refused, since they would mislead: `--cookie` and `--header` (the tab has them already), `--browser`, `--settle`
  (let the driver wait for the state), `--no-overlays`, the fault flags (in the driver, intercept the request
  instead, e.g. Playwright's `page.route`), and more than one URL.

In a Playwright test, start the browser with a debugging port and call the inspector where the state is set up
(from Node, `inspectTab` saves spawning the CLI):

```js
import { chromium } from 'playwright';
import { inspectTab, format } from '@tiaforge-ui/temper-inspect';

const browser = await chromium.launch({ args: ['--remote-debugging-port=9222'] });
const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
await page.goto('http://localhost:5173/signup/');
await page.fill('#email', 'not an address');
await page.click('button[type=submit]');
const { findings, where } = await inspectTab(9222, { url: page.url(), state: 'form with errors' });
console.log(format(findings, { allWhere: where }));
// the test carries on: the tab is as it was
await page.fill('#email', 'ada@example.com');
```

`inspectTab(where, { url, state, widths, schemes, sheet, timeout })` returns `{ findings, where, tab, sheets, shots }`.
An agent that drives a browser by other means (its own browser tool, `chrome --remote-debugging-port=9222` it
started) does the same between its steps: bring the page into the state, run
`npx temper-inspect --connect 9222 <its URL> --state "<what it did>"`, read the report, go on.

It needs no npm dependencies. It drives an installed Chrome or Chromium over the DevTools protocol,
using Node's built-in WebSocket (Node 22+). It finds the browser through `CHROME_PATH`, `--browser`,
common binary names, or Flatpak (`com.google.Chrome`, `org.chromium.Chromium`). Each run uses a fresh,
throwaway profile that is removed afterwards; with a Flatpak browser the profile directory and the
directories of `file://` pages are shared into the sandbox, since its `/tmp` is not the host's. Point it at your dev
server, so the page has its real data. Clicking openers runs the page's own handlers, so use dev or
mock data, not a production backend.

## Why does this element look like this? (`--why`)

```sh
npx temper-inspect http://localhost:5173/contacts/ --why "#list .card h2"
```

`--why "<selector>"` replaces the report with an explanation of the elements the selector matches, the
answer DevTools' Styles pane gives, as text:

```
  #list h2 "Ada Lovelace" (1 of 12, in page)
    box: 300×23 at 25,25 [1280 light, 1280 dark]
    box: 358×23 at 16,140 [390 light, 390 dark]
    layout: grid item of ul#list (grid-template-columns: 300px 300px 300px)
    margin: 0px 0px 8px ← `.card h2 { margin: 0 0 8px }` (src/app.css:9)
    color: rgb(34, 34, 34) [1280 light, 390 light] / rgb(238, 238, 238) [1280 dark, 390 dark] ← `.card h2 { color: var(--fg) }` (src/app.css:7)
        loses: `h2 { color: red }` (src/base.css:4): specificity 0,0,1 < 0,1,1
    font-family: Georgia, serif; font-size: 16px ← inherited from body: `body { font: 16px Georgia, serif }` (src/app.css:2)
    browser defaults: display: block; font-weight: 700
```

- An element is shown in the state it is seen in: the page, or the dialog or popover it is in, opened the
  way the report opens it (by clicking its button). An element that is not rendered says why
  (`display: none on …`).
- `box`: its size and position in the viewport. `layout`: what decides its size, where that can be told: a
  flex or grid parent, a max- or min- size it is held at, text that wraps (with what squeezes it, as the
  `squeezed` check words it), content that sticks out of its parent or is taller than its box.
- For display, position, offsets, sizes, flex, margin, padding, gap, border, radius, overflow, color,
  background, font family, size and weight, line-height, opacity and visibility: the computed value, the
  declaration that won (selector, at-rules, `file:line`) and up to two that lost to it, each with why:
  specificity, source order, `!important`, a layer, the style attribute, an invalid value. Inherited values
  name the ancestor. Properties no rule of the page sets are left out; the browser's own defaults get one
  line. `--why-props font-size,color` explains just those properties (shorthands stand for their longhands),
  also when nothing sets them.
- Values that differ between widths and schemes are told once, with where each holds, as findings are.
  Of several matches the first three are shown; a later one only says what differs from the first.
- `file:line` works as for the `css` check, including the lookup in your source file when a dev server
  serves the CSS transformed (`file` alone without a unique match). `--json` carries the same data.
- The exit code is 2 when the selector matches nothing, in the page or any dialog or popover, or is invalid.

This needs the browser's DevTools, so it exists only in this command, not in the Vite plugin.
