# Data Charts, Auditing, PPTX, PDF and LaTeX Exports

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

## LaTeX / TikZ Export

`--tikz` also writes the figure as LaTeX code: a `tikzpicture` to `\input` in a paper. Boxes, arrows, gradients and icons are TikZ commands, and TeX typesets every label and formula from its source. The export itself needs no TeX and looks like the SVG, in the same fonts.

```bash
a2f init flow -o fig.spec.json
a2f compile fig.spec.json --out-dir figures --tikz
```

| File | What it is |
|---|---|
| `figure.tikz` | The figure (named after `--prefix`) |
| `figure-standalone.tex` | A document that holds only the figure, to look at it alone (not `figure.tex`, whose PDF would replace the one `--pdf` writes) |
| `a2f-tikz.sty` | The style file, the same for every figure: copy it beside the paper |
| `figure-images/` | Photos and other images, only when the figure has some; keep it beside `figure.tikz` |

The code compiles with pdfLaTeX, LuaLaTeX and XeLaTeX. The style file loads TikZ, amsmath, amssymb and pifont, and the figures use the LaTeX packages of Carlito and TeX Gyre (both in a full TeX Live). If a font is missing, the figure takes one of the document's and the log says so.

### Use it in a paper

Load `a2f-tikz` after the math fonts and after `xcolor` with options (`\usepackage[table]{xcolor}`), which TikZ would otherwise load first without them, and before `cleveref`. Everything below is optional, and what is said inside a `figure` environment holds for that figure only; said in the preamble, it holds for all. The figure is printed at its own width, so compile it for the paper (`--venue` or `--width-mm`) instead of scaling it.

```latex
\documentclass{article}
\usepackage[margin=2cm]{geometry}
\usepackage{hyperref}
\usepackage{a2f-tikz}
\begin{document}
\section{Encoder}\label{sec:encoder}
The \hyperlink{overview:causal_vae}{video encoder} compresses each clip.

\begin{figure}[ht]
  \centering
  \atfset{font=document, min size=6, targets=overview}
  \atfrelabel{panel_enc/2}{Encoder (\S\ref{sec:encoder})}
  \atfrecolor{a2fPrimaryFill}{teal!15}
  \atfrestyle{every panel}{dashed, draw=gray}
  \input{figures/figure.tikz}
  \caption{Overview.}
\end{figure}
\end{document}
```

| Command | What it does |
|---|---|
| `\atfset{font=document}` | Sets the labels in the font of the text around the figure. `document sans` is the document's sans serif font; `carlito`, `times` and `helvetica` are the bundled ones; `exported` (the default) is the one the figure was laid out in |
| `\atfset{min size=6}` | A label that another font makes too wide for its place is made smaller, but not below the figure's minimum font size, which this lowers (in bp). The log names each label that still does not fit. `overflow=warn` only names them; `overflow=off` does neither |
| `\atfrelabel{panel_enc/2}{…}` | Replaces the text of a label, with the paper's own references, citations and macros. Each label in `figure.tikz` carries its name (`a2f label={panel_enc/2}{…}`): the block's id and the number of the line. Lines of one that wraps are `causal_vae/1.1`, `causal_vae/1.2` |
| `\atfrecolor{a2fPrimaryFill}{teal!15}` | Changes a colour, by its name at the top of `figure.tikz` |
| `\atfrestyle{causal_vae}{dashed}` | Changes the outline or fill of one block or arrow, by its id in the spec (`fill=none` or `shade=none` leaves a block empty, and a wider line has a larger arrowhead); `every panel`, `every module` or `every flow` changes all of a kind. A legend sample changes with them while the blocks or arrows it stands for still look alike (none of them has a restyle of its own, or all have the same); `legend/1` names an entry itself. A block drawn in several parts, like the 3D shapes, has no single outline and is not restyled |
| `\atfset{targets=overview}` | Makes each block a link target for `\hyperlink{overview:causal_vae}{…}` (needs `hyperref`; see the limits for French and Turkish, and for TikZ's `external` library) |

These live in the paper, so they survive a new export, and a label name that a new export no longer has is reported in the log. They do not show in the SVG and PNG. Edits to `figure.tikz` itself are overwritten: change wording in the spec. A reference can also be written there, as `"label": "Encoder $\\ref{sec:encoder}$"`.

`a2f watch fig.spec.json --tikz --out-dir figures` writes the code again after every change of the spec, and `latexmk -pvc` then updates the paper. `a2f patch` does not write it: compile again after a patch.

### From a program

```ts
import { compileFigureSpec, exportTikz } from '@enderfga/agent2figure';

const figure = compileFigureSpec(spec, { interchange: true });
if (figure.ok) {
  const { tikz, style, standalone, images, warnings } = exportTikz(figure, { prefix: 'overview' });
}
```

`exportTikz` writes no files; it returns their contents. `style` goes into `a2f-tikz.sty` (`TIKZ_STYLE_FILE`), and each image has its `path` and `data`.

### Limits

- **Another font is a fit, not a new layout.** Boxes keep the size they were given for the exported font. For a paper in Times, compile with `meta.font` set to `times` and then use `font=document`.
- **Symbols and formulas.** Greek letters, arrows and operators typed as Unicode are set in Computer Modern math, so they differ slightly from the SVG. In a class that changes how math looks (acmart, beamer, the Springer classes) formulas follow the class. A matrix or a long script letter can be up to about 6 pt wider than planned. A formula with a command that only MathJax knows (`\oldstyle`, `\symbf`, the plain TeX `\matrix{…}`) or a letter LaTeX's fonts lack (`\mathscr{a}`) makes its block an image, with a warning that names it. Double-struck small letters and digits (`\mathbb{1}`, `\mathbb{h}`) come from the dsfont and bbold packages, both in a full TeX Live; without them they are bold, and the log says so.
- **Commands in formulas.** Only commands MathJax knows reach the `.tikz` file, so a label cannot make LaTeX read or write a file: a formula with any other, even in the body of a `\def` or the argument of a `\ref`, makes its block an image. A command the formula defines gets a name of its own (`\R` becomes `\atfownR`), and what LaTeX or the paper has under that name stays as it is. Dashed rules in an array make an image too. Text given to `\atfrelabel` in the paper is the paper's own and is not checked.
- **amsmath.** In a paper that did not load amsmath, loading it can change the spacing of displayed formulas.
- **French, Turkish and Czech.** Read the figure with `\input` there; do not paste its code into the argument of another command. In a Beamer frame that uses `\atfset` or `\atfrestyle` under Turkish, mark the frame `[fragile]`, as for any TikZ code with `=` there. Under pdfLaTeX, French and Turkish turn the `:` of a `\hyperlink` name into spacing, for the paper's own links too: write `\hyperlink{overview\string:causal_vae}{…}`.
- **TeX Live 2020.** LaTeX before October 2020 finds the images of a figure in a subfolder only with `\graphicspath{{figures/}}`.
- **TikZ's `external` library.** A change of the settings above needs `\tikzset{external/force remake}` once. An externalized figure has no link targets: `targets=` needs the figure typeset in the paper.
- **What TikZ cannot draw.** A drawing feature the export does not know (a blur in the artwork of a `symbol`, for example) makes that block an image and prints a warning. `--strict`, and the MCP tool unless it is told `strict: false`, turn the warning into a failure.
- **unicode-math without bold.** With a math font that has no bold version (TeX Gyre Termes Math, for example), formulas in bold labels are set in regular weight and the log reports a font substitution; `\setmathfont[version=bold,FakeBold=2]{TeX Gyre Termes Math}` gives them one.

### Extending the TikZ export

The export translates the compiler's own drawing, so a change of a layout, a size, a palette or a block built from known shapes needs no work here beyond new golden files. `tests/tikz-contract.test.ts` fails when a block draws something the export does not know, or when a node kind has no fixture. Then:

1. Add the element or attribute to `src/export/tikz/grammar.ts` and raise `GRAMMAR_VERSION`.
2. Draw it in `src/export/tikz/scene.ts`. If TikZ has no faithful equivalent, leave it out of the grammar: the block is exported as an image.
3. Cover it with a fixture in `tests/fixtures/` and a unit test in `tests/tikz.test.ts`.
4. Raise `STYLE_VERSION` in `src/export/tikz/preamble.ts` if the figure needs something new from `a2f-tikz.sty`.
5. Run `UPDATE_GOLDEN=1 npx vitest run tests/golden-tikz.test.ts` and read the diff.
6. With TeX installed, run `npx vitest run tests/tikz-compile.test.ts`, which compiles every example and fixture with each engine (it is skipped without TeX). Without TeX, run the `TeX` workflow on your branch instead (Actions > TeX > Run workflow). Then `npm run build`, since the two scripts run the built CLI: `node scripts/tikz-evidence.mjs --out-dir out/tikz --case <name>` shows the figure beside the original, and `scripts/tikz-compat.mjs` tries the figures in the document classes of journals and conferences.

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
| `figure_compile` | Compiles to SVG/PNG (and PDF, PPTX, or LaTeX code with `exportTikz`), audits at the printed width; `includeImage` returns the preview |
| `figure_audit` | Audits any SVG; width and minimum font default to what the SVG records |
| `figure_patch` | Applies typed patch operations; writes to `outPath`, or over the spec only with `overwrite: true` |
| `figure_index_evidence` | Ranks paper evidence for a caption |
| `figure_generate`, `figure_status` | Start and follow the `clawo` workflow |
| `figure_chart`, `figure_export_pptx` | Data charts and PowerPoint export |

All paths are absolute; every parameter is described and range-checked, and each tool is annotated as read-only, destructive or open-world. The same operations back the CLI, so widths, venues, assets and audits behave identically.

Or copy [`skills/agent2figure/SKILL.md`](../skills/agent2figure/SKILL.md) into your coding agent's skills folder.
