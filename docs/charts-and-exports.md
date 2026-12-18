# Data Charts, Auditing, PPTX and PDF Exports

## Standalone SVG Auditor

`a2f audit` is an independent checker for any SVG: Agent2Figure output, matplotlib charts, Inkscape
drawings or draw.io exports. It parses the file itself (transforms, `<use>`, CSS styles, markers,
text runs) and computes every element's ink from what is drawn, so it never relies on the
compiler's own bookkeeping.

```bash
a2f audit figure.svg --density --strict          # print size from the SVG
a2f audit figure.svg --width-mm 84 --strict      # or an explicit printed width
```

**Reading the file.** SVGs with Agent2Figure structure classes (`a2f-node`, `a2f-container`,
`a2f-edge`, `a2f-edge-label`, `a2f-badge`, `a2f-emblem`, `a2f-math`) are read by those classes
(`"mode": "a2f"`). Any other SVG is read generically: closed visible shapes are nodes (or
containers when they enclose other shapes), open strokes with an arrowhead (a marker or a
separately drawn head) are connectors, and each text belongs to the smallest shape around it.
An arrowhead a marker draws is ink of the element that places it (a filmstrip's timeline arrow
reaches as far as its head). A node's drop shadow and the marks it draws as decoration (class
`a2f-decoration`, such as a token strip's attention arcs) are part of its ink for overlaps and
collisions, but not of the outline that alignment and edge attachment read.
A file that is not an SVG, has no usable canvas or draws nothing fails (`not_svg`,
`invalid_canvas`, `nothing_to_audit`). A file that expands past what the auditor reads fails with
`scene_too_complex`: `<use>` references that multiply to more than 1,000,000 visited elements or
200,000 drawn shapes and texts, or `<!ENTITY>` declarations that expand to more than 1 M characters
(or 10 × the file's length). A `<use>` of its own ancestor is a circular reference and draws nothing.

**Printed size.** Font sizes are evaluated at `--width-mm` when given, otherwise at the root
element's physical width (`width="174mm"`, `in`, `pt`, `cm`, or `data-a2f-target-width-mm`),
otherwise at 174 mm. An Agent2Figure figure narrower than its target prints at its root width, and is audited there. The report's `print` field has the same shape wherever it appears (`a2f audit --json`, `audit.json` from `compile`, `figure_audit` and `figure_compile` over MCP, `a2f chart`): `widthMm` (the width measured at), `source` (where it came from, for example `--venue neurips`, `SVG root width` or `explicit width`), `minFontPt`, and `targetWidthMm` when the SVG records the width it was laid out for. `a2f audit` also reads an Agent2Figure
SVG that has no physical size at the width recorded in its metadata, and `--min-font-pt` defaults
to the minimum the SVG records for its venue, else 7 pt. Sizes include sub/superscript tspans
(`font-size="0.72em"`), CSS sizes (`style="font-size: 7.8px"`, the `font` shorthand, `<style>`
rules), group transforms and math. An `a2f-math` group takes its size from `data-a2f-font-px` when
present; otherwise from its own `transform`, since typeset glyphs are drawn in 1/1000 em
(`scale(size/1000)`), and each script's size from the scale of its glyphs (about 0.7 of the base).
A run is a sub/superscript when it is shifted off its baseline, smaller than its text element, or marked `data-a2f-script="1"` (how Agent2Figure marks scripts it sets as text elements of their own). `minEffectiveFontPt` is the smallest run anywhere; `minScriptFontPt` the smallest sub/superscript.

**Hard checks** (any one fails `--strict`):

| Code | Fires when |
|---|---|
| `shape_overlap` | the drawn ink of two nodes overlaps |
| `dangling_endpoint` | an arrow tip is more than 1 px from the outline of its endpoint (a circle is measured as a circle, a trapezoid by its polygon, a card without its drop shadow), or the endpoint is not drawn at all. A frameless graphic (graph, molecule, curve, scatter) has no outline: a tip on the bounding box of its drawing (within 2 px) attaches, and only a tip off that box or deep inside it is dangling. A frameless container draws no outline either: its edge attaches on the ink of one of its members, which the auditor reads from the source spec the SVG embeds |
| `edge_not_drawn` | an Agent2Figure edge the compiler could not route (its group carries `data-a2f-route-error`, for example an edge between a node and the container around it) or whose group draws no path |
| `connector_through_shape` | a connector passes through a node that is not its endpoint, or doubles back through its own endpoint |
| `connector_through_text` | a connector or its arrowhead crosses text (container headers, node titles and captions, the legend) |
| `connector_overlap` | two connectors share a collinear stretch over 20 px (6–20 px is soft), or their arrowheads overlap; same-style edges bundled into one endpoint are allowed |
| `non_orthogonal_connector` | an Agent2Figure edge has a diagonal segment (soft for other SVGs) |
| `canvas_overflow` | a node, container, connector, label, badge or emblem extends beyond the viewBox |
| `label_collision`, `label_on_connector`, `label_on_border` | an edge label covers a node, another label or text; hides part of another connector; or straddles a container border or stage divider |
| `badge_overlap` | a text badge or header pill overlaps anything: its own node's border or drawing, another node, a connector, a label, text or a border |
| `emblem_overlap` | an icon emblem overlaps anything other than the corner of its own node |
| `text_overflow` | text or math leaves the canvas or crosses the frame of its own node, container, badge or label |
| `text_collision` | two texts overprint, text overlaps a drawn line or icon (faint texture excepted) or another node, crosses a foreign border, or a white plate behind an annotation erases part of the drawing |
| `unrendered_markup` | plain text shows TeX (`\frac`, control symbols such as `\{`, `\%`, `\,` or a norm typed with backslash-bars, `$…$`), raw `x_t`, a caret before a superscript (`y^2`, `‖v‖^2`, `10^-3`), `_{`/`^{` braces or unbalanced braces. Code blocks, prices (`$5 and $10`: a `$` pair counts as math only when the opening `$` is followed by a non-space and the closing `$` follows one and is not followed by a digit) and Windows paths are exempt |
| `unresolved_asset` | a placeholder (`[visual asset]`, class `a2f-placeholder`) or an image without a source |
| `missing_glyph` | a character the text's own font lacks; the renderer then swaps the whole run to a fallback font, which the auditor also measures |
| `small_font` | a run prints below `--min-font-pt` (hard when more than 1.2 pt below; soft otherwise), or a sub/superscript prints below the script floor, max(5 pt, 0.7 × `--min-font-pt`), by more than 3% (hard) |

**Soft checks** (reported, never fail): `endpoint_gap` (an arrow meets the bounding box of a
frameless graphic more than 3 px from its nearest stroke), `connector_crossing`, `alignment_error` and
`edge_misaligned` (near-miss centers or ragged edges of peers and sibling panels: more than 1 px
and less than 12 px apart, the same range in which layout lines leaves up),
`title_baseline_misaligned` (same-row titles on different baselines), `legend_missing_entry` (the
figure's plain solid arrow needs no entry),
`legend_unused_entry`, `legend_swatch_mismatch` and `legend_ambiguous` (the legend against the
roles and edge styles actually drawn), `grayscale_ambiguous` (roles, edge kinds or entries of one
legend that differ only in hue: outlines or lines less than 7.5 L* apart whose fills are also less
than 4 L* apart, L* being the lightness a grayscale print keeps and the measure the built-in
palettes are laddered in), `ink_annotation_mismatch` (a declared `data-a2f-ink` box larger
than the drawing), `unbalanced_whitespace` (cards floating in a taller row; with `--density`, blank
area spread over the figure), `low_occupancy`, `large_empty_region`, `tinted_background`,
`awkward_aspect_ratio`, `gray_ink` (the darkest text, or the plain arrows, are gray rather than
black: L* above 25 with chroma below 20) and `bold_overuse` (half or more of the figure's text,
by characters, is bold).

**Issues.** Each issue has a `code`, a `severity`, the `elementId` to fix (a node, container or
edge id; `legend`; `meta.title`; or `figure` for the whole canvas), optional `relatedIds` and a
`region` (`[x, y, w, h]` in SVG units), a `message` and a `patchHint` that names the actual cause
(for example, a port on a stretched slot, a port on the bounding box of a round or slanted shape
instead of its outline, or a target that is not drawn).

## Quantitative Data Charts

Render publication-grade matplotlib charts (`bar`, `grouped_bar`, `horizontal_bar`, `stacked_bar`, `line`, `ablation`, `scatter_pareto`, `heatmap`, `scaling_law`, and multi-panel `composite`) sharing the same house palettes (or your custom `a2f.config.json` palette) and the same bundled fonts: a chart spec's `font` (`carlito`, `times` or `helvetica`, default `carlito`) picks the text face, and `$…$` math is set in Computer Modern, as the schematic track sets it. Needs Python 3 with matplotlib and numpy:

```bash
a2f chart examples/ablation-chart.spec.json --out-dir out/chart --trim
```

Outputs a selectable-text vector PDF, an editable SVG, a 300 dpi PNG and a grayscale preview (`<prefix>.gray.png`), then audits the SVG at its printed size and writes `<prefix>.audit.json`. `--strict` exits 1 on a hard audit violation; `--json` prints the result. The page is the chart's target width (`targetWidthMm`, 174 mm by default), so it goes in the paper at 1:1. Series take the palette's colours in order, each moved in lightness only as far as needed to stay at least 7.5 L* from the ones before it (the lightness a grayscale print keeps, and the step the audit asks of two lines), so series stay apart in a grayscale print. Grouped and stacked bars put their legend above the plot (the title moves above it when they would meet) unless `legendLoc` places it inside, where it gets an opaque white box so gridlines do not run through it. In multi-panel charts, a panel title may run past its plot up to the next panel's letter in its row (or the page edge); titles that still do not fit are reduced together (not below 8 pt) and then wrapped, and the panel letters share one baseline (the first line of the highest title) at the left edge of each panel; each adjustment is reported as a warning.

### ChartSpec

A chart spec is a JSON file: one chart of a `type`, or a `composite` of panels. `a2f chart` checks it before rendering: an unknown field, a wrong value or data whose lengths disagree (five labels and four values) is reported at its line and column with a did-you-mean, and nothing is rendered. `a2f schema --chart` prints the JSON Schema (the MCP tool `figure_schema` with part `chart` returns the same). Every field:

<!-- BEGIN GENERATED: chart reference (src/spec/chart-schema.ts; regenerate with UPDATE_DOCS=1 npx vitest run tests/cli-chart.test.ts) -->
### Every chart

Figure settings (top level of a single chart or a composite; not inside panels):

| Field | Type | | Description |
|---|---|---|---|
| `prefix` | string | optional | Output file prefix: &lt;prefix&gt;.pdf, .svg, .png (default "chart") |
| `palette` | "semantic" \| "warm_diagram" \| "nmi_pastel" \| "austere" \| "showlab" | optional | House palette (default: a2f.config.json, else "showlab") |
| `customPalette` | object | optional | Hex colours per role (trainable, primary, aux, accent, highlight) put first in the series colours |
| `font` | "carlito" \| "times" \| "helvetica" | optional | Font profile (default: a2f.config.json, else "carlito") |
| `fontSize` | number 4–30 | optional | Base font size in pt (default 8.8) |
| `targetWidthMm` | number 20–500 | optional | Printed width in mm (default 174) |
| `aspectRatio` | number 0.2–10 | optional | Width ÷ height (default 2.5; the height is at least 1.9 in) |

Axis fields (every kind, and every panel):

| Field | Type | | Description |
|---|---|---|---|
| `title` | string | optional | Title above the plot, left-aligned and bold; reduced (not below 8 pt) or wrapped to fit |
| `xlabel` | string | optional | x-axis label |
| `ylabel` | string | optional | y-axis label |
| `xlim` | [number, number] | optional | x-axis range [min, max] |
| `ylim` | [number, number] | optional | y-axis range [min, max] |
| `baseline` | { value, label?, align? } | optional | A dotted horizontal reference line, e.g. a reference score: { value, label?, align? } |

### `bar`

One bar per label; highlighted bars in the palette colour, the others gray, values printed on top. The kind drawn when `type` is left out.

| Field | Type | | Description |
|---|---|---|---|
| `labels` | string[] | required | Bar labels (x ticks); "\n" breaks a label |
| `values` | number[] | required | One value per label |
| `errors` | number[] | optional | Error bar half-lengths, one per label |
| `highlightIndices` | integer ≥ 0[] | optional | Indices of the bars drawn in the palette colour (default: the last) |
| `directLabels` | boolean | optional | Print each value above its bar (default true) |

### `horizontal_bar`

Like bar, with horizontal bars and labels on the y axis, top to bottom.

| Field | Type | | Description |
|---|---|---|---|
| `labels` | string[] | required | Bar labels (y ticks), top to bottom |
| `values` | number[] | required | One value per label |
| `errors` | number[] | optional | Error bar half-lengths, one per label |
| `highlightIndices` | integer ≥ 0[] | optional | Indices of the bars drawn in the palette colour (default: the last) |
| `directLabels` | boolean | optional | Print each value after its bar (default true) |

### `grouped_bar`

Side-by-side bars per group, one colour per series, with a legend.

| Field | Type | | Description |
|---|---|---|---|
| `groups` | string[] | required | Group labels (x ticks) |
| `series` | { name, values, color?, errors? }[] | required | Bar series: { name, values (one per group), errors?, color? } |
| `legendNcol` | integer ≥ 1 | optional | Legend columns (default: series count, at most 3) |
| `legendLoc` | string | optional | "above" (over the plot, right-aligned in one row; the default of grouped and stacked bars) or a matplotlib location inside the plot, e.g. "upper right", "lower left" |

### `stacked_bar`

One stacked bar per group, one colour per series, with a legend.

| Field | Type | | Description |
|---|---|---|---|
| `groups` | string[] | required | Group labels (x ticks) |
| `series` | { name, values, color? }[] | required | Stacked series, bottom first: { name, values (one per group), color? } |
| `legendNcol` | integer ≥ 1 | optional | Legend columns (default: series count, at most 3) |
| `legendLoc` | string | optional | "above" (over the plot, right-aligned in one row; the default of grouped and stacked bars) or a matplotlib location inside the plot, e.g. "upper right", "lower left" |

### `line`

Lines with markers over shared x values, optional ±std bands; the first series is drawn strongest.

| Field | Type | | Description |
|---|---|---|---|
| `x` | number[] | required | x values shared by every series |
| `series` | { name, values, color?, std?, linestyle? }[] | required | Lines: { name, values (one per x), std?, linestyle?, color? } |
| `xticks` | number[] | optional | Explicit x tick positions |
| `xticklabels` | string[] | optional | Labels for xticks |
| `legendLoc` | string | optional | "above" (over the plot, right-aligned in one row; the default of grouped and stacked bars) or a matplotlib location inside the plot, e.g. "upper right", "lower left" |

### `scaling_law`

Log-log lines over shared x values (compute, parameters, data).

| Field | Type | | Description |
|---|---|---|---|
| `x` | number[] | required | x values (positive) shared by every series |
| `series` | { name, values, color? }[] | required | Lines: { name, values (positive, one per x), color? } |
| `legendLoc` | string | optional | "above" (over the plot, right-aligned in one row; the default of grouped and stacked bars) or a matplotlib location inside the plot, e.g. "upper right", "lower left" |

### `ablation`

One bar per step in one colour, fading from faint to full; the last step bold.

| Field | Type | | Description |
|---|---|---|---|
| `labels` | string[] | required | Step labels (x ticks), first to last |
| `values` | number[] | required | One value per step |
| `color` | string | optional | Bar colour (hex; default: the first palette colour) |

### `heatmap`

A matrix of values as coloured cells with a colour bar, optionally annotated.

| Field | Type | | Description |
|---|---|---|---|
| `values` | number[][] | required | Rows of values, all the same length |
| `cmap` | string | optional | matplotlib colour map (default "YlGnBu") |
| `xlabels` | string[] | optional | Column labels, one per column |
| `ylabels` | string[] | optional | Row labels, one per row |
| `annotate` | boolean | optional | Print each value in its cell (default true) |

### `scatter_pareto`

Named points; "hero" points drawn as stars in the palette colour.

| Field | Type | | Description |
|---|---|---|---|
| `points` | { name, x, y, hero?, color?, offset? }[] | required | Points: { name, x, y, hero?, color?, offset? } |

### `composite`

Several panels in one figure, each with a bold letter tag on its title baseline. Each panel is a chart of any kind above with its axis fields and an optional `tag` (default a, b, c, …).

| Field | Type | | Description |
|---|---|---|---|
| `panels` | node[] | required | The panels, left to right then top to bottom: each a chart of any kind, with an optional tag |
| `ncols` | integer ≥ 1 | optional | Panels per row (default: all in one row) |
| `widthRatios` | number[] | optional | Relative panel widths, one per column |
| `suptitle` | string | optional | Title above all panels |
<!-- END GENERATED: chart reference -->

## Co-Author Editable PowerPoint Export

Convert any compiled SVG into native editable PowerPoint shapes, lines, arrowheads, gradients, rounded-clip images, and real text runs (pass `--pptx` directly to `a2f compile`, or run standalone). Needs Python 3, plus Pillow when the figure embeds raster images:

```bash
a2f compile examples/video-world-model.spec.json --out-dir out/demo --pptx
# Standalone (optional --groups for PowerPoint Selection Pane grouping):
python3 extras/export_pptx.py out/demo/figure.svg -o out/demo/figure.pptx
```

The slide is the figure's printed size (a figure printed 174 mm wide gives a 174 mm slide; one narrower than its target, a slide of its own width) and font sizes are real points. Bundled fonts map to their metric twins in Office (Carlito to Calibri, Liberation Serif to Times New Roman, Liberation Sans to Arial, the symbol font to Cambria Math). Each TeX formula becomes one freeform shape named after its source, which is also its alt text.

## Vector PDF Export and Trimming

`a2f compile --pdf` prints the SVG with headless Chrome or Chromium (found automatically, or set `A2F_CHROME_BIN`), keeping text selectable. The PDF carries no wall-clock timestamp, so exporting the same figure twice gives identical files; set `SOURCE_DATE_EPOCH` to stamp a fixed creation date instead. A browser that cannot start is reported at once, and any failed export makes `compile` exit 1.

The PDF has the figure's printed size as its page size (the content width, at most the target width), with its fonts embedded as TrueType: the bundled fonts cover every character the compile and the audit accept. A character outside them (reported by a compile warning and a hard `missing_glyph`) is drawn from a host font, which can embed as Type 3. Trimming only removes empty margins and keeps the 1:1 scale.

`--trim` (only together with `--pdf`) crops the page boxes to the exact vector ink bounding box using Ghostscript's `bbox` device, without rasterizing text or paths. It needs Ghostscript and the Python package pikepdf; standalone:

```bash
python3 extras/trim_pdf.py --pad 2 out/demo/figure.pdf
```

## MCP Server and Agent Skill

Register `a2f-mcp` (installed with the package) in Claude Code, Cursor, Codex, or Antigravity:

```json
{
  "mcpServers": {
    "agent2figure": { "command": "a2f-mcp" }
  }
}
```

Without a global install, use `"command": "npx", "args": ["-y", "-p", "@enderfga/agent2figure", "a2f-mcp"]`; from a clone, `"command": "node", "args": ["/path/to/Agent2Figure/dist/bin/mcp-server.js"]`. The server tells the host its typical loop and exposes:

| Tool | What it does |
|---|---|
| `figure_schema` | Language reference, one part per call: `guide` (default, about 3k tokens: authoring rules, venues, palettes, every kind's fields), `spec` (FigureSpec JSON Schema), `patch` (FigurePatch JSON Schema), `kind:<name>` (one node kind), `chart` (ChartSpec JSON Schema) |
| `figure_validate` | Validates a spec file or an inline spec without writing anything |
| `figure_compile` | Compiles to SVG/PNG (and PDF/PPTX), audits at the printed width; `includeImage` returns the preview |
| `figure_audit` | Audits any SVG; width and minimum font default to what the SVG records |
| `figure_patch` | Applies typed patch operations; writes to `outPath`, or over the spec only with `overwrite: true` |
| `figure_index_evidence` | Ranks paper evidence for a caption |
| `figure_generate`, `figure_status` | Start and follow the `clawo` workflow |
| `figure_chart`, `figure_export_pptx` | Data charts and PowerPoint export |

All paths are absolute; every parameter is described and range-checked, and each tool is annotated as read-only, destructive or open-world. The same operations back the CLI, so widths, venues, assets and audits behave identically.

Or copy [`skills/agent2figure/SKILL.md`](../skills/agent2figure/SKILL.md) into your coding agent's skills folder.
