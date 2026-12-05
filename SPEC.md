# temper — spec (v0)

Status, 2026-11-07: core look decided, `src/core.css` prototyped. See §8 for what is built and what
is missing.
First consumer: caley (replacing Pico CSS). Second: tia.vision (Astro marketing/portfolio site).

## 0. What we learned from caley + Pico

- Pico is 83 KB minified. Caley still has about 2,900 lines of app SCSS on top of it.
- Caley's `main.scss` has a comment about landing "just above Pico in specificity but below component
  scoped / #id overrides". Agents ended up fighting specificity.
- The app code has 48 `margin-*: 0` overrides. Pico puts outer margins on inputs, buttons and
  headings, so every layout has to cancel them.
- Pico's spacing tokens overlap and are easy to mix up: `--pico-spacing`,
  `--pico-form-element-spacing-vertical`, `--pico-typography-spacing-vertical`,
  `--pico-block-spacing-*`. This is where agents mixed up margin and padding.
- Pico's modifier classes mix two separate ideas: `.secondary`/`.contrast` choose a color,
  `.outline` chooses a style. They look like Bootstrap/Tailwind classes but mean different things.
- Gaps in Pico led caley to write its own versions of the same things: `icon-btn`, `close-btn`,
  `nav-btn`, `page-btn`, `link-btn`, `delete-btn` (button variants); `form-error`, `error-msg`,
  `pgp-error`, `form-success` (status text); `detail-row`/`detail-label`, `compose-row`,
  `rrule-row` (label/value rows); attachment chips (badges).
- Caley already uses modern HTML: `<dialog>`, `popover`, `commandfor`/`command`, `<template>`.
  sinter sets `aria-busy` while requests are running.

## 1. Design principles (in priority order)

### 1.1 AI-first: a small vocabulary that is enforced

1. **Semantic HTML first.** `button`, `input`, `select`, `textarea`, `dialog`, `details`, `table`,
   `article`, `nav`, `dl`, `progress` and `[popover]` look finished with no attributes at all.
2. **Use ARIA/HTML state before inventing anything.** `disabled`, `aria-busy`, `aria-invalid`,
   `aria-current`, `aria-pressed`, `aria-expanded`, `:user-invalid`, `[open]`, `:popover-open`.
3. **Variants are enumerated `data-*` attributes, not classes.** Each attribute is one axis with a
   closed set of values:
   - Values on one axis are mutually exclusive (`data-tm-variant` can't be both outline and ghost).
     Classes can't guarantee that (`.secondary.outline.contrast`).
   - Editors can autocomplete attribute values from `html-custom-data.json`. There is no standard
     way to do that for classes.
   - A checker can validate them exactly (see 1.1.6).
   - Names unlike any other framework's mean agents don't pull in Bootstrap/Tailwind habits.
   - They bind directly with sinter's `data-sn-attr`.
4. **No spacing utilities, and components never set an outer margin.** This is the one rule that
   stops the margin/padding mixups:
   > Components own their padding (set by density). Parents own the space between children
   > (`data-tm-gap`). Nothing has an outer margin.

   Prose content (`data-tm-prose`) is the only exception, where the rhythm comes from the text flow.
5. **One size scale everywhere:** `xs sm md lg xl`, used the same way in `data-tm-gap`, `data-tm-size`,
   `--tm-space-*`, `--tm-radius-*` and `--tm-text-*`. No numeric scales, because agents would
   read `4` as Tailwind's 1rem.
6. **The vocabulary comes from one machine-readable source.** `vocab.json` generates:
   - `llms.txt`: rules, the full vocabulary, copy-paste recipes and anti-patterns (sinter does the same).
   - `html-custom-data.json` for VS Code and other editors.
   - `temper check`, a CLI and Vite plugin that fails the build on unknown attribute values or
     unknown `--tm-*` tokens, with a "did you mean" suggestion. It warns on hard-coded colors and on
     margins set on library elements. It is standalone, with no sinter dependency.
   - A test that asserts every vocab entry has a CSS selector, and every selector has a vocab entry.
7. **App CSS always wins.** All library CSS lives in `@layer tm.reset, tm.base, tm.layout, tm.components`,
   with selectors wrapped in `:where()`. Unlayered app CSS beats it without `!important` or tricks.
8. **Recipes over components.** `llms.txt` ships about 15 exact HTML recipes: app shell, toolbar,
   form, settings section, list + detail split, empty state, confirm dialog, menu, tabs, and so on.
   Agents copy recipes. They don't make up markup.
9. **Measure it.** An agent eval suite of about 30 tasks ("add a danger outline button under the
   form", "make this list denser"). The score is the number of checker errors and visual diffs per
   task. Rerun it whenever the vocabulary changes.

### 1.2 Tiny

| Bundle | Budget (brotli) |
|---|---|
| `core.css` | **≤ 6.6 KB** (6,800 B; Pico is about 11 KB gzipped) |
| each module | ≤ 1.5 KB |
| `all.css` | ≤ 12.6 KB (12,950 B) |

How we stay under budget:
- Each color is declared once with `light-dark()`. Pico declares its palette about 3 times.
- The palette is derived from 2–3 input variables with relative color syntax. No palette tables.
- No vendor prefixes and no legacy fallbacks.
- `:where()`, so no repeated high-specificity selectors.
- Plain CSS source, bundled and minified with Lightning CSS. No Sass.

CI enforces the budgets (`size-limit`).

### 1.3 Light/dark, switched automatically

- `:root { color-scheme: light dark }`. Every token uses `light-dark()`, so the OS setting switches
  the theme with no JS.
- `data-tm-theme="light|dark"` overrides the theme on **any element**, not just `<html>`, because it
  only sets `color-scheme`. That makes it possible to have a dark hero on a light page (tia.vision),
  or to force an email-reader iframe to light (caley).
- Recommend `<meta name="color-scheme" content="light dark">` to avoid a flash on load. An optional
  5-line snippet stores a user override.
- Dark mode is designed, not inverted: higher surfaces get *lighter* instead of using shadows, and
  accent chroma is lower.
- Also covered: `prefers-reduced-motion`, `prefers-contrast: more` (stronger borders), and
  `forced-colors`: icons, marks, switch thumbs and lines are drawn so they keep the text color; selected,
  pressed and current items get a `Highlight` ring (their fills become the canvas color); focus stays an outline.
- Right to left: logical properties throughout; the few values without a logical form (a translate, a scale, an
  inset shadow, a background position) take their sign from `--_x`, which is -1 under `:dir(rtl)`.
- Print: the rail, FAB, toasts and tooltips are not printed; a fixed shell and `data-tm-scroll` areas print in full;
  light scheme, no shadows. Each module owns its print rules.
- Safe areas: with `viewport-fit=cover` the rail, drawer, FAB and toast region add `env(safe-area-inset-*)`.

### 1.4 Consistent, modern look: "Graphite" (decided)

- Near-grey neutrals (`--tm-neutral-tint: 0.01`, a faint lean toward the accent hue), graphite (L 0.145) in dark mode.
  In light mode the page is off-white (`--tm-bg` L 0.985, tinted like the other neutrals) and surfaces, fields and
  overlays are white, so cards, fields and menus lift off the page (decided 2026-11-24; until then page and surfaces
  were all white and only borders separated them). Print is on white paper. Structure comes from 1px borders; there are
  no resting shadows. Only overlays (dialog, popover) get a shadow.
- **Main buttons are monochrome:** black in light mode, white in dark mode
  (`--tm-primary: var(--tm-neutral)`). The accent is reserved for selection, focus, links and checked
  controls. So black means "do this" and blue means "this is selected or interactive".
- Default radius `--tm-radius` = 0.5rem. Everything else is derived from it (`sm` = 0.6×,
  `lg` = 1.5×, badges 0.67×, `full`).
- Headings: weight 600, tracking −0.025em.
- Two font weights, both present in static system fonts: 400 for text, menu and rail items; 600 for buttons, labels,
  summaries, table headers, badges and other emphasis (decided 2026-11-24). No in-between weights: Segoe UI has
  400/600/700, Roboto and Ubuntu 400/500/700, DejaVu 400/700, so 550 or 450 rendered medium on one system and bold or
  regular on another. 600 is Semibold with Segoe UI, SF Pro and Noto Sans, and Bold (700) where no 600 exists.
- **One control height.** Button, input, select and icon-button are all `--tm-control-h`
  (comfortable 2.5rem, compact 2rem), so toolbars line up without extra work.
- `data-tm-density="compact|comfortable"` can go on any subtree and scales control padding and height.
  Caley sets `compact` on `<html>`. tia.vision keeps the default.
- Focus: `outline: 2px solid var(--tm-accent); outline-offset: 2px` on `:focus-visible` only.
- Motion: 150 ms ease-out. Dialogs and popovers animate in and out with `@starting-style` and
  `transition-behavior: allow-discrete`. Navigations within the site cross-fade (cross-document view
  transitions, decided 2026-11-09, on by default; off with `@view-transition { navigation: none; }` in the
  app's CSS, and with reduced motion). Shared-element morphs (`view-transition-name`) are the app's, or
  sinter's `data-sn-transition`.
- Type: system font stack (zero bytes) through `--tm-font-sans` / `--tm-font-mono`. App UI uses a
  fixed rem scale. Only the `prose` module uses fluid `clamp()`. `text-wrap: balance` on headings,
  `pretty` on paragraphs, `tabular-nums` in tables and `<time>`.

### 1.5 Modern CSS and HTML

Baseline target: **Baseline 2024** (Chrome/Edge 123+, Firefox 120+, Safari 17.5+). This is set by
`light-dark()`.

| Required (in baseline) | Progressive enhancement only |
|---|---|
| `light-dark()`, `oklch()`, relative color syntax, `color-mix()` | `appearance: base-select` (customizable `<select>`) |
| `@layer`, `:where()`, `:has()`, CSS nesting | `field-sizing: content` (auto-growing textarea) |
| container queries | `interpolate-size` (animated `<details>`) |
| `:user-invalid`, `accent-color` | anchor positioning (menus placed next to their trigger) |
| `<dialog>`, `popover`, `@starting-style` | `contrast-color()` |

Each enhancement must look fine without it, and there are no JS polyfills.

**Decided 2026-11-07: enhancements are a build-time choice.** The default build contains only
features that work in all three engines (Chromium, Firefox, WebKit). Each enhancement is its own
source partial, keyed by its `web-features` id (for example `customizable-select`), and is included
only when you opt in:

```js
// vite.config.js
temper({ enhance: ['customizable-select', 'field-sizing'] })  // or enhance: 'all'
```

The partials live in `src/enhance/<id>.css` and build to `dist/enhance/<id>.css`. The Vite plugin
appends the chosen ones to `core.css`/`all.css` wherever the app imports them; without the plugin, import
`@tiaforge-ui/temper/enhance/<id>.css` after `core.css`. Unknown ids fail with a suggestion.
Implemented: `customizable-select` (2026-11-07).

The precompiled `dist/*.css` files are the default (all-engine) build, so a build step is optional.
Once an enhancement becomes Baseline in all engines, it moves into the default build in a minor
release.

### 1.6 Easy palette swap, with good defaults

The palette is driven by a few inputs (defaults shown):

```css
:root {
  --tm-hue: 255;            /* accent hue, OKLCH degrees ("Vivid" blue) */
  --tm-chroma: 0.19;        /* accent saturation */
  --tm-neutral-tint: 0.01;  /* how much the greys lean toward --tm-neutral-hue; 0 = pure grey */
  --tm-primary: var(--tm-neutral); /* main buttons; var(--tm-accent) for colored ones */
}
```

`kitchen-sink/theme-examples.css` shows two complete alternative looks (Ink, Fjord), each a single
block of token overrides.

Every role token is derived from those inputs at **fixed OKLCH lightness**. OKLCH lightness tracks
perceived brightness, so contrast stays about the same for any hue. `npm run contrast`
(`scripts/contrast.mjs`) sweeps hues 0–360 (with neutral tint 0 and 0.02) in light and dark mode,
lets headless Chrome resolve the tokens, and checks WCAG AA for each text/background pair: 4.5:1 for
text and solid buttons, 3:1 for the accent as a UI color (focus ring, checked box). For each hue it
also reports the highest chroma that still passes. `--own` checks a palette at its own hue, chroma and
tint; `--css`/`--root` load a theme block (for example `--css kitchen-sink/theme-examples.css --root
data-example-theme=ink`). `npm test` runs the `--own` check for the default look, Ink and Fjord
(skipped without Chrome).

Result, 2026-11-07: with the light-mode accent at L 0.53, green to cyan hues (155–225) were too light
once clipped to sRGB, and the accent solid button and accent text on the accent soft fill dropped to
4.1:1. The light-mode accent is now L 0.47, the lightest value at which every hue passes at the
default chroma 0.19 (dark mode passed already). Above the default, hues 170–205 need a cap: at chroma
0.215 they reach 4.4:1, so keep teal accents at 0.20 or less. Yellow needs no cap: tone ink is
capped at L 0.5 and the text on solid yellow switches to black.

Role tokens (the only colors components use):

```
--tm-bg  --tm-surface  --tm-surface-raised  --tm-fill  --tm-field  --tm-field-border
--tm-text  --tm-text-muted  --tm-border  --tm-border-strong
--tm-accent  --tm-neutral  --tm-danger  --tm-success  --tm-warning  --tm-info
--tm-primary   (the tone of default buttons: accent, or neutral for a monochrome look)
--tm-tone      (current tone; derived per element: --tm-tone-ink, --tm-tone-soft, --tm-tone-on)
```

Any role can also be set directly with a literal color (brand colors). Caley's old `#2563eb` is
`--tm-hue: 263; --tm-chroma: 0.215`.

## 2. Vocabulary (complete list for core)

| Attribute | Values | Applies to | Notes |
|---|---|---|---|
| `data-tm-variant` | `secondary outline ghost link` (default = primary/solid) | button, `a[role=button]`, input[type=submit] | Same names as shadcn, which models have seen a lot. |
| `data-tm-tone` | `accent neutral danger success warning info` | button, badge, callout, text, progress | Sets `--tm-tone`. It works with every variant. A custom color can be set via `style="--tm-tone: …"` (calendar colors through sinter `data-sn-style`). |
| `data-tm-size` | `sm md lg` | button, input, select, badge | |
| `data-tm-icon` | boolean | button | Square, `--tm-control-h` wide. Requires an `aria-label` (the checker enforces this). Replaces icon-btn, close-btn and nav-btn. |
| `data-tm-layout` | `stack row grid split center` | any container | stack = vertical flow, row = horizontal wrapping cluster, grid = auto-fit columns (`--tm-min` sets the column minimum), split = sidebar + content, center = max-width container |
| `data-tm-gap` | `none xs sm md lg xl` | any `data-tm-layout` | **The only spacing control.** |
| `data-tm-align` / `data-tm-justify` | `start center end stretch` / `start center end between` | any `data-tm-layout` | |
| `data-tm-density` | `compact comfortable` | any subtree | |
| `data-tm-theme` | `light dark` | any subtree | |
| `data-tm-badge` | boolean | span | Uses tone. Replaces attachment and type chips. |
| `data-tm-callout` | boolean | div, `[role=alert]`, `[role=status]` | Uses tone. Replaces form-error, pgp-error and similar. |
| `data-tm-muted` | boolean | any text | |
| `data-tm-truncate` | boolean | any | Single-line ellipsis. |
| `data-tm-lazy` | boolean | list container | Its rows far off screen skip layout and paint (`content-visibility: auto`); `--tm-lazy-h` is the row height guess. |
| `data-tm-sr-only` | boolean | any | Visible to screen readers only; shown while it has focus (skip links). |
| `data-tm-pairs` | boolean | `dl` | dt/dd shown as a label/value grid using subgrid. Replaces detail-row and compose-row. |
| `data-tm-sticky` | `top bottom` | page header, toolbar, save bar | Sticks to an edge of the nearest scroll container; opaque, a line toward the content, above the sticky table header. |
| `data-tm-join` | boolean | wrapper of buttons, fields, selects | One unit: shared borders, rounded only at the ends (toolbar groups, split button, pager, search + button). |

That is about 15 attributes. The goal is that the whole core vocabulary plus its rules fit in an
`llms.txt` of about 200 lines.

### Things styled without any attributes

Buttons, every input type, `role="switch"` checkboxes, `select`, `textarea`, `label > input`
stacking, `fieldset/legend`, `dialog` (with header, body and footer from `header/footer` children),
`[popover]`, `details/summary`, `table`, `article` (card), `nav ul`, `progress`, `meter`, `code/pre/kbd`,
`hr`, `mark`. `[aria-busy=true]` blocks pointer input at once and shows an inline spinner after `--tm-busy-delay` (200ms), so a fast request shows nothing; a dimmed container fades back when it ends. `[aria-invalid]`
and `:user-invalid` get the danger border and message styling.

## 3. Feature split

```
temper/core.css       tokens, reset, typography, layout primitives, buttons, forms, dialog,
                         popover, details, table, card, badge, callout, aria-busy
temper/app.css        full-height app shell: nav rail/sidebar, collapsible rail, scroll containers (caley)
temper/menu.css       popover menus and dropdowns, anchor positioning, menu separators
temper/nav.css        tabs, segmented control, breadcrumbs, pagination
temper/data.css       dense list rows (mail list), selection states, sticky headers, resize handle
temper/feedback.css   toast stack, skeleton, empty state
temper/forms.css      fields with icons, units and buttons (data-tm-field), read-only, required marker, autofill,
                         range, indeterminate progress
temper/sheet.css      dialogs as sheets (data-tm-sheet): side panels, bottom sheets
temper/prose.css      long-form text (`data-tm-prose`), fluid type: email reader, blog, tia.vision
temper/site.css       marketing: hero, section, feature grid, timeline, nav bar (tia.vision)
temper/all.css        everything
```

Every module uses only core tokens and adds to the same `vocab.json`. The checker only accepts
attributes from modules that are actually imported.

## 4. Integration with sinter

**Decided 2026-11-07: no coupling.** temper knows nothing about sinter and the reverse. They
meet only through web standards: ARIA attributes and plain custom properties.

- Style `aria-busy`, which sinter sets on elements while their request runs.
- `temper check` is a standalone CLI/Vite plugin. Editors can load both `html-custom-data.json`
  files side by side.
- Later, not now: a marker for rows pending an optimistic update.
- Tokens are plain custom properties, so `data-sn-style="{'--tm-tone': cal.color}"` colors
  badges, dots and event chips.
- Verify that sinter's own elements (`sn-resource`, `sn-sync`, `sn-event`) never take up layout space.
  Use `display: contents` or `none`, in sinter itself, not in temper.

## 5. Engineering

- Repo: plain CSS in `src/`, plus `vocab.json`, plus `scripts/` (build, generate docs and custom
  data, contrast validator, size check).
- Tests: Playwright screenshots of a kitchen-sink page in {light, dark} × {compact, comfortable} ×
  3 hues. Also the vocab ↔ selector consistency test, contrast sweep, size budgets and agent evals.
- Package: `@tiaforge-ui/temper` (to be confirmed), ESM-free CSS exports per module, MIT.
- Version the vocabulary with semver. Removing or renaming an attribute value is a major version.

## 6. Caley migration plan

1. Map the Pico tokens caley uses to temper roles (`--pico-muted-color` → `--tm-text-muted`, …).
   A codemod can do most of this.
2. Replace `.secondary/.outline/.contrast/.small` with `data-tm-variant`/`data-tm-tone`/`data-tm-size`.
3. Delete the local reinventions listed in §0.
4. Delete the `margin: 0` overrides. They should become unnecessary.
5. Run `temper check` in CI. Then, page by page, move layouts to `data-tm-layout` + `data-tm-gap`.

Expected result: Pico (83 KB) plus a large share of the 2,900 lines of SCSS goes away.

## 7. Decisions log

All 2026-11-07.

1. Attributes are unprefixed (`data-tm-variant`, `data-tm-tone`, …). Tokens use the `--tm-*` prefix. Apps
   must not use these attribute names for their own purposes; the checker flags it.
2. Name `temper`, package `@tiaforge-ui/temper` (agreed in principle).
3. Look: Graphite, accent "Vivid" (hue 255, chroma 0.19), black/white main buttons, badges as small
   rounded rectangles (`--tm-badge-radius`).
4. `role="switch"` checkboxes and `dl[data-tm-pairs]` are in core.
5. Progressive enhancements (customizable `<select>` and so on) are opt-in at build time (§1.5).
6. temper and sinter stay decoupled (§4). A pending-row marker is deferred.

## 8. Status

Built:
- `src/core.css`: tokens, reset, base typography, layout primitives, buttons, fields, checkbox,
  radio, switch, progress, card, dialog, popover, details, table, label/value pairs, badge, callout.
  About 4.5 KB gzipped with naive minification.
- `kitchen-sink/`: caley-like screens plus a reference sheet, with switchers for theme example,
  light/dark and density. `scripts/shoot.sh` screenshots each combination with headless Chrome.
- Verified in Chrome and Firefox: relative color syntax with `light-dark()` origins and calc-based
  black/white text selection.

Lessons:
- Mix colors `in oklab`, not `in oklch`: mixing with white swings the hue through pink.
- Derived tone tokens are declared on `*`, so a tone set on a parent reaches its children.
- `light-dark()` only accepts colors, so shadows put it around the color, not the whole shadow.

- Package `@tiaforge-ui/temper`: `npm run build` bundles `src/*.css` to `dist/` with Lightning
  CSS (targets Chrome 123, Firefox 120, Safari 17.5, so nothing modern is lowered) and fails above
  the size budgets. Core: 3,955 B brotli, 4,499 B gzip.
- `vocab.json` is the single source. `npm run gen` writes `llms.txt` (from
  `docs/llms.template.md`) and `html-custom-data.json`. `npm test` fails when they are stale or when
  vocab and CSS disagree.
- `temper check [paths]` (`lib/check.js`): TM101 invalid value (suggests the right axis, e.g.
  `data-tm-variant="danger"` → `data-tm-tone="danger"`), TM102 boolean with value, TM103 icon button
  without label, TM104 a `data-tm-*` name temper does not have, or one of temper's names without the prefix (fixable), TM201 unknown token, TM202 reserved `--tm-` prefix,
  TM203 derived token set. Later: TM107 needs another attribute, TM108 wrong element, TM109 wrong
  parent or missing ancestor, TM110 module not imported, TM111 `false` renders the attribute
  (all driven by `tags`, `with`, `parent` and `inside` in vocab.json), TM112 deprecated name;
  app CSS warnings TM204 `!important`, TM205 fixed color, TM206 outer margin (and margin/padding
  in `style`), TM207 a space-scale value written out, TM208 restyled temper variant. Structure and accessibility (`structureRules`; they judge only what is
  certain, so an element holding a component, slot or rendered expression is skipped): TM113 `aria-label="TODO"`
  (the stub `--fix` writes where a label is missing; an error, so the build fails until it is replaced), TM114
  dialog without `aria-label` or `aria-labelledby` (a heading inside does not name it; reported whatever it holds,
  since only the dialog element can carry the name; `--fix` points it at its heading), TM115 table without `<th>`, TM116 `data-tm-tooltip` on something that cannot take focus,
  and, in whole documents, TM117 skipped heading level, TM118 duplicate id, TM119 `popovertarget`, `commandfor`,
  `for`, `list` or `aria-*` pointing at a missing id (with "did you mean"), TM120 popover or dialog nothing opens;
  TM121 two solid buttons side by side; TM122 a `<button>` in a `data-tm-field` inside a wrapping `<label>` (its name
  joins the field's name); TM123 a `data-tm-tooltip` that never shows because the `::after` is taken (a text button
  that opens a popover has the dropdown caret, `data-tm-stretch` its overlay, a direct child of an `aria-sort` header
  the sort arrow). Computed values are reduced
  to the literals they can produce; `types/*.d.ts` (generated) types them for React, Vue, Astro,
  Svelte component props and sinter's `data-sn-attr`. No findings on caley's current frontend.

Missing, roughly in order:
1. ~~Vite plugin for the checker, and enhancement partials with the build option for them.~~ Done.
2. ~~Trim `llms.txt` (322 lines now; goal about 200).~~ Done: about 150 lines; the rest is in `llms-full.txt`.
3. ~~Contrast validator (hue sweep, WCAG AA).~~ Done: `npm run contrast`, see §1.6.
4. Modules: `app`, `menu`, `icons`, `feedback` (toasts, tooltips), `table` (data tables), `forms` (fields with
   adornments via `data-tm-field`, read-only, required marker, autofill, range, indeterminate progress) and `prose`
   (`data-tm-prose`: rhythm for long-form text, reading measure through `--tm-measure`, fluid h1/h2, blockquote,
   figure, inline images, plain layout tables; 2026-11-23) and `sheet` (`data-tm-sheet="end|start|bottom|narrow"`: a
   dialog as a side panel or bottom sheet; 2026-11-24) exist; `nav` ended up in core. Core dialogs lock the page
   scroll behind a modal (keeping the scrollbar's space) and keep header and footer in view in a tall dialog;
   popovers and menus fade in and out. Next: `site` (site
   header and footer, hero) for tia.vision.
5. ~~Visual regression tests~~ Done: `npm run visual`, 37 states of the kitchen-sink pages
   compared pixel by pixel with `test/visual/` (machine-specific baselines; `--update` accepts a change).
   Agent evals: done through the eval harness and the six caley migration runs. README: done, with
   2560×1440 screenshots from `npm run readme-shots`.
