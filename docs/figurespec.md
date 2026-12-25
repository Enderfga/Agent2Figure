# FigureSpec Reference

FigureSpec is a coordinate-free JSON specification of a figure. It names typed nodes, groups them in containers, connects them with edges and links them to paper evidence; the compiler computes every position, size and connector path. Raw coordinate keys such as `x`, `y`, `width`, `height`, `cx`, `cy` and `points` are rejected.

Specs are read as JSON with comments: `//` and `/* */` comments and trailing commas are accepted.

## A minimal spec

```jsonc
{
  "$schema": "./figurespec.schema.json", // optional: editor autocomplete (see "Editor support")
  "meta": { "claim": "An encoder maps images to latents that a decoder reconstructs." },
  "root": {
    "id": "main", "kind": "row",
    "children": [
      { "id": "img", "kind": "io", "label": "Image x" },
      { "id": "enc", "kind": "trapezoid", "label": "Encoder", "dir": "compress", "role": "trainable" },
      { "id": "z", "kind": "tensor", "label": "Latent z", "shape": "tokens" },
      { "id": "dec", "kind": "trapezoid", "label": "Decoder", "dir": "expand", "role": "trainable" }
    ]
  },
  "edges": [
    { "from": "img", "to": "enc" },
    { "from": "enc", "to": "z" },
    { "from": "z", "to": "dec" }
  ]
}
```

`version` defaults to `"1.0"`, and `edges` to none. Every field of every kind is listed in the [field reference](#field-reference) below; `a2f explain <kind>` prints the same table in the terminal.

Commands are written as `a2f …` (installed by `npm i -g @enderfga/agent2figure`, or by `npm link` in a checkout); in a checkout without it, run `node dist/bin/cli.js …` with the same arguments.

## Errors

All problems are reported at once, each with its file position, its JSON path, the node it belongs to and, for a misspelled kind, field or value, the closest valid name:

```text
spec.json:8:28: root.children[0].kind [modul "a"]: unknown kind "modul"; did you mean "module"?
spec.json:10:66: root.children[1].children[0].role [module "mha"]: invalid role "trainble"; did you mean "trainable"?
spec.json:10:78: root.children[1].children[0].sublable [module "mha"]: unknown field "sublable" on module; did you mean "sublabel"?
spec.json:10:95: root.children[1].children[0].width [module "mha"]: "width" is a coordinate; FigureSpec is coordinate-free: place nodes with containers (row, col, grid, panel, stack) and relations (edges); the compiler computes every position and size
spec.json:15:35: edges[0].to [edge a → mah]: dangling edge: "edge_0" ends at unknown node "mah"; did you mean "mha"?
```

`compile --json` returns the same problems as `diagnostics` (path, line, column, code, hint) for tools and agents.

An edge that joins a node to a container around it (`edge_to_ancestor`) is an error too: its connector would have to cross the container's own contents. Connect the node to a sibling, or attach the edge to the container from a node outside it.

A field that validates but would not change the drawing in its context (an `icon` on a kind that draws none, `rows` on a token-strip tensor, a `subtitle` without a header, a `role` on a container that draws no frame) is reported as a warning, so nothing in a spec is silently ignored.

## Direction

`meta.direction: "TB"` makes the figure's main axis vertical. What happens depends on the axis the root lays its children along:

- The root already runs top to bottom (a `col`, or a `panel` or `stack` with layout `col`, their default): the tree is laid out exactly as written.
- The root runs left to right (a `row`, a `panel` or `stack` with layout `row`, or a `grid`, which fills row by row): the whole tree is transposed so the same figure reads top to bottom. Every `row` becomes a column and every `col` a row, panels and stacks swap their `layout`, grids swap rows and columns (`columns` becomes the old row count; an incomplete last row keeps column-major order), and explicit edge ports turn with the figure (`right` ↔ `bottom`, `left` ↔ `top`). Leaves keep their own drawing.

With `"LR"` (the default) the tree is laid out exactly as written, whatever its root. The generated description (see Accessibility) states the direction the root is actually laid out in.

## Legend, badges and alignment

- **Legend**: `legend` lists entries (`{ label, role }` or `{ label, edgeKind }`), or is `"auto"`: one entry per role the nodes are drawn in (neutral and muted excluded) and per edge kind other than `flow`. Every swatch is drawn the way most of its nodes are drawn (solid, dashed, token chip, card outline or gradient box). A long legend wraps into rows instead of widening the figure. Validation warns when an explicit legend misses a role or edge kind the figure uses, or lists a role no node uses.
- **Badges, icons and assets**: a text `badge` is a chip inside a card or a tab above a box, never on a border; `badge: "frozen"` pins a snowflake emblem on the corner. An `icon` sits inline before the first title line. An `asset` image keeps its declared `aspect` (`fit: "cover"` crops to fill the card instead); `size: "fit"` grows it toward its row's height. `flow_field` takes its arrow labels from `vectorLabel` and `chordLabel` (`""` hides one); its default ticks are flow times (`0 … 1`, MeanFlow adds `r` and `t`), and custom `leftTag` / `rightTag` without `midTags` draw no mid ticks.
- **Row alignment**: titled primitives in a row (or grid row) share one title baseline, framed or not. Framed cards and framed panels in a row share one height when each one's content fills at least 60% of it; otherwise they keep their own heights with their tops aligned, and a frame grows to a taller sibling's height only while it stays that full. `align: "stretch"` always gives them one height. Frameless graphics center on the frames beside them, and other boxes center on the panel or card next to them.
- **Roles in grayscale**: in every built-in palette each role has its own hue. The four laddered roles `primary`, `trainable`, `frozen` and `aux` also have their own gray: their outlines sit at least 7.5 L* apart and their fills at least 4 L* apart, so filled boxes and legend swatches separate in print even without their outlines. The audit's `grayscale_ambiguous` check uses the same two steps, and `figure.gray.png`, the grayscale view of `a2f watch` and the grayscale SVG show each colour at the gray of its luminance, the lightness those steps are measured in (CSS `grayscale()`, which weighs the gamma-encoded values, would darken reds and blues against greens). `accent`, `highlight` and `danger` differ from them in hue and in outline and fill together, not by the fill alone, so keep them for one or two highlights. A `customPalette` hex sets a role's hue; its fill keeps the base palette's lightness for that role, while the outline is the given colour, so check `figure.gray.png`. The `customPalette` of `a2f.config.json` applies only while that file's `palette` is the one in effect: `--palette` or a spec's own `meta.palette` naming another palette leaves it out (a spec's `customPalette` still applies, key by key over the file's).

## Typography

**Fonts.** `meta.font` (or `font` in `a2f.config.json`) picks the typeface of every label: `carlito` (default, Calibri metrics), `times` (Liberation Serif, Times New Roman metrics) or `helvetica` (Liberation Sans, Arial/Helvetica metrics). The fonts ship with the package, so measurement, the PNG preview and the PDF use the same glyphs. The PPTX names each font's metric-compatible Office twin (Carlito as Calibri, Liberation Serif as Times New Roman, Liberation Sans as Arial), so text keeps its width there but is drawn by the Office font.

**Print size.** A figure is laid out for its target width (`meta.targetWidthMm`, or the venue's) and printed at its natural width: the target, or less when the content and title need less (a small diagram is never padded out to the full column). The compiled SVG says so: its root has the printed width in mm (`width="174mm"`, or for example `width="96mm"`) and a matching height, and `data-a2f-target-width-mm` records the target. The SVG, the PDF page and the PPTX slide are all exactly the printed size, so `\includegraphics{figure.pdf}` without a `width` puts it in the paper at 1:1. Font sizes in the PDF and PPTX are the real point sizes, and the audit measures them at the printed width; the compile summary says `96 mm wide (target 174 mm)` when the two differ.

**Type scale.** Text comes in four sizes, in points at the target width: titles (panel and figure titles), labels (node titles), sublabels (sublabels, captions, equation cards) and small text (edge labels, badges, axis ticks, the legend). The default is 9 / 8 / 7 / 7 pt; venue presets set their own, and `constraints.minFontPt` raises the scale so its smallest size is at least that. Sub- and superscripts are 70% of their base and never smaller than 5 pt. Weights are regular (400) and bold (700) only.

Fonts do not grow or shrink with the content. If the content is wider than the target width allows, the compiler reflows it: narrower text wrapping and tighter gaps first, then a tighter type scale (labels and titles move toward the smallest size, never below it). Gaps that connectors run through shrink no further than an arrow needs, and a gap holding an edge label stays as wide as the label at the type scale. Only if it still does not fit is the figure printed smaller, and the compile reports the size it needed and the sizes it prints at (`warnings`, and `print` in the SVG metadata).

**Math.** `$…$` in any label (titles, sublabels, edge labels, legend entries, extra lines) is inline TeX: base TeX plus `amsmath`/`amssymb`, `\boldsymbol`, `\color` and `\newcommand`. Every TeX backslash is written twice in JSON (`"$\\beta$"`, `"$\\frac{1}{2}$"`): a single one is a JSON escape (`\b` a backspace, `\f` a form feed, `\t` a tab, `\n` a line break), so validation rejects a command whose backslash was read as one and names the string as it should be written. Each line of an `equation` node is display-style TeX, so variables are italic, `\mathrm{sg}` and digits upright, `-` is a minus sign and `\frac` stacks. Write words in equation lines as `\text{…}`; in a line with no TeX command at all (the plain style, `γ max_{a'} Q(s', a')`), common operator names (`max`, `min`, `argmax`, `log`, `exp`, `softmax`, `sg`, …) are set upright as operators. A line of an equation that contains `$` is set as text with inline math instead. Math is typeset with MathJax into glyph outlines, so it looks the same in the PNG preview, the PDF and PowerPoint, and it is measured exactly for layout; it never breaks across lines. In the SVG each formula is a `<g class="a2f-math">` with its TeX source in `data-a2f-tex`, `aria-label` and `<title>`. A `$` that opens math must be followed by a non-space, and the closing `$` must follow a non-space and not precede a digit, so `$5 vs $10` stays text; `\$` is a literal dollar sign. When TeX cannot typeset a formula (an unknown command, unbalanced braces), the compile warns and draws its source as text, measured as drawn: `$…$` as written, an equation line as its source.

**Scripts outside math.** `x_{t}` and `R^{d}` nest (`x_{t_{k}}`), and `x_{i}^{2}` stacks both scripts on one base. Braces are required: `x_t`, `y^2`, an unbraced script inside a group (`Q_{θ^-}`) and TeX commands (`\theta`, `\frac`) outside `$…$` are drawn as written, and validation warns about them (`tex_outside_math`) with the label rewritten in `$…$`.

**Symbols.** Characters the label font lacks (`∇ ∈ ℝ ∥ ⊕ ⟨ ⟩`, arrows, most math operators, circled step numbers `①`–`⑩`) are drawn from a bundled symbol font and named explicitly in the SVG, so every renderer uses the same glyphs. A letter with an accent the label font cannot draw on it (`v⃗`, and `x̂` `x̃` in Carlito) is typeset as TeX (`\vec{v}`), so the accent is never drawn from a second font. Characters no bundled font of the figure's profile has (in `times` and `helvetica`, for example, `⑪`–`⑳`) print in a host font or as missing-glyph boxes: the compile warns about them and the audit reports them as a hard `missing_glyph`.

**Normalization.** Text runs (not math or code) are normalized as they are set: ligature characters pasted from PDFs (`ﬁ`, `ﬃ`) are spelled out as letters, `--` becomes an en dash and `---` an em dash, a numeric range `1-4` becomes `1–4` (identifiers such as `x86-64` and dates stay), a hyphen opening a number (`-0.5`, `(-1, 1)`) becomes a minus sign, and `×` between operands gets a thin space on each side (`t × h × w`).

## Reuse: styles and components

**Styles** are named bundles of fields, applied to nodes and edges with `class` (a name or a list of names). Fields written on the node itself win; later classes win over earlier ones. A style cannot set `id`, `kind`, `children` (or `from`/`to` on an edge).

```json
"styles": {
  "frozenEncoder": { "role": "frozen", "icon": "frozen" },
  "skip": { "kind": "residual", "fromSide": "top", "toSide": "top" }
},
"root": { "id": "main", "kind": "row", "children": [
  { "id": "vit", "kind": "module", "label": "ViT", "class": "frozenEncoder" }
] },
"edges": [ { "from": "a", "to": "c", "class": "skip" } ]
```

**Components** are parameterized subtrees. A component has a `node` (its subtree), optional `params` (a list of required names, or an object of defaults where `null` means required) and optional `edges` between its own nodes. Instantiate one anywhere in the tree with `use`:

```json
"components": {
  "sublayer": {
    "params": { "title": "Sublayer", "body": null },
    "node": { "id": "s", "kind": "stack", "title": "{{title}}", "children": [
      { "id": "f", "kind": "module", "label": "{{body}}", "role": "trainable" },
      { "id": "add", "kind": "op", "symbol": "⊕" },
      { "id": "norm", "kind": "module", "label": "LayerNorm" }
    ] },
    "edges": [ { "from": "f", "to": "add" }, { "from": "add", "to": "norm" } ]
  }
},
"root": { "id": "enc", "kind": "row", "children": [
  { "use": "sublayer", "id": "attn", "with": { "title": "Attention", "body": "Multi-Head Attention" } },
  { "use": "sublayer", "id": "ffn", "with": { "body": "Feed-Forward" } }
] },
"edges": [ { "from": "attn.norm", "to": "ffn.f" } ]
```

`{{name}}` in any string of the template is replaced by the argument; a string that is exactly `"{{name}}"` takes the argument's value of any JSON type (a number for `rows`, a list for `lines`). The template's root takes the instance id; every other id becomes `<instance id>.<id>`, and the component's edges get the same prefix, so edges anywhere in the spec can reference `attn.norm`. An instance may also set `role`, `detailLevel`, `provenance` and `class` on the instance root. Components may use other components (up to 8 levels); a cycle is an error. An error inside an instance points at the line in the component template, or at the argument that produced the value.

A project can keep shared components and styles in a library file, named by `a2f.config.json`:

```json
{ "palette": "showlab", "components": "figures/components.json" }
```

The library holds `{ "components": {...}, "styles": {...} }` (a list of files is also accepted; later files override earlier ones, and a spec's own definitions override the library). Compiled figures embed the library definitions they use, so they stay self-contained.

## The `symbol` escape hatch

When no primitive fits, a `symbol` node inlines an SVG drawing (a lab icon, an Inkscape sketch, a TikZ export through dvisvgm) as vector art:

```json
{ "id": "robot", "kind": "symbol", "src": "art/robot-arm.svg", "label": "Robot arm", "size": "md" }
```

`src` is a file relative to the spec, or a `data:image/svg+xml` URI. The file is sanitized: scripts, `foreignObject`, animation, event-handler attributes and external references are removed, ids are prefixed per node, and `<style>` rules with simple selectors become inline styles so nothing leaks into the figure. The drawing keeps its aspect ratio (`meet`); `size` sets its area. A file that cannot be read compiles to a placeholder with a warning.

## The source travels with the figure

The compiled `figure.svg` embeds the spec it was compiled from (gzip + base64 in `<metadata id="a2f-source">`) and the compiler version, so the figure in a paper repository is its own source:

```bash
a2f extract figure.svg -o spec.json     # recover the spec
a2f verify figure.svg --spec-dir specs/ # recompile it and compare byte for byte
```

`verify` exits non-zero when this compiler produces different bytes, and says which version compiled the figure. Asset and symbol files are read from `--spec-dir`, and only from inside it. Without `--spec-dir`, the SVG is treated as untrusted: a figure compiled into another directory records the spec's directory relative to itself (`data-a2f-spec-dir`), and `verify` follows that path only when it stays inside the SVG's own directory (symbolic links resolved). A recorded path that climbs out with `..` (as `compile spec.json --out-dir out` records it) or an absolute one is not followed: files are read from the SVG's directory instead, and `verify` prints a note naming the recorded path. Pass `--spec-dir` for such a figure (`a2f verify out/figure.svg --spec-dir .`).

## Accessibility

The root `<svg>` has `role="img"`, a `<title>` (the figure title, or the claim) and a `<desc>` with a description generated from the spec: claim, caption, reading direction, the groups and their members, and every connection with its label (detail level L3 is left out). `compile --alt` also writes it to `<prefix>.alt.txt` for `\Description{...}` or a submission system. Labels are read the way they are drawn: in the SVG, formulas are spelled in Unicode (`$\mathbb{R}^{N \times d}$` reads `ℝ^(N × d)`, `x_{t_{k}}` reads `x_(t_k)`); in the `.alt.txt` file formulas stay `$…$` TeX and scripts outside math become TeX math (`$x_{t_{k}}$`), so the text pastes into `\Description{...}`. Literal dollars (`$5 vs $10`, `\$3`) read as dollars in both.

## Editor support

`a2f schema -o figurespec.schema.json` writes the JSON Schema generated from the compiler's own schema: every kind with its fields, enum values, bounds, defaults and descriptions, including `styles`, `components`, `use` and `class`. Point a spec's `"$schema"` at the file for autocomplete and inline errors. `schema --patch` writes the schema of patch files, and `explain <kind>` prints the fields of one kind.

## Patch operations

Refinement edits FigureSpec through typed operations rather than rewriting SVG output. A patch file is:

```json
{
  "rationale": "shorten a label and drop an edge",
  "ops": [
    { "op": "update_node", "id": "enc", "patch": { "label": "ViT-L", "sublabel": null } },
    { "op": "remove_edge", "id": "edge_2" }
  ]
}
```

```bash
a2f patch spec.json patch.json --compile-dir out/demo --strict
# Or steer a run directory (holding spec.json) in natural language via clawo:
a2f steer out/run "switch to Show Lab palette and compact density"
```

Operations: `update_meta` (`patch`: meta fields), `update_node` (`id`, `patch`; `null` removes an optional field; `id` cannot change), `add_node` (`parentId`, `node`, `index?`), `remove_node` (`id`; edges to the removed nodes go with them), `move_node` (`id`, `newParentId`, `index?`; cycle-checked), `wrap_nodes` (`nodeIds` of siblings, `container` without children), `replace_node` (`id`, `node`; the new node's id defaults to the replaced id, and edges to the old id follow the new node), `unwrap_container` (`id`), `reorder_children` (`parentId`, `order`), `add_edge` (`edge`), `update_edge` (`id`, `patch`), `remove_edge` (`id`) and `set_legend` (`legend`: entries or `"auto"`).

- An edge without an id is addressed as `edge_<index>`, its position in the spec before the patch, for every op of the patch (removing `edge_1` does not renumber `edge_2`). A patch that changes edges writes these ids into the result.
- Patches apply to the spec as written: component instances, `class` and `styles` stay. Nodes generated inside an instance are changed through the instance's `with` arguments or the component itself.
- `--strict` exits 1 when the recompiled figure fails a hard audit check or has an edge the router could not draw, and lists the issues.

## Field reference

<!-- BEGIN GENERATED: field reference (src/spec/reference.ts; regenerate with UPDATE_DOCS=1 npx vitest run tests/spec-docs.test.ts) -->
### Top level

| Field | Type | | Description |
|---|---|---|---|
| `version` | "1.0" | default "1.0" | Always "1.0" (default) |
| `meta` | { title?, claim, caption?, targetWidthMm?, venue?, density?, palette?, customPalette?, font?, direction?, negativePaths? } | required | Figure-level settings |
| `evidence` | { id, kind?, section?, text }[] | optional | Paper evidence units nodes link to through provenance |
| `root` | node | required | The root node of the layout tree |
| `edges` | { id?, from, to, label?, kind?, role?, fromSide?, toSide?, bidirectional?, fromMark?, detailLevel?, provenance? }[] | default [] | Connections between nodes |
| `legend` | "auto" \| { label, role?, edgeKind? }[] | optional | Legend entries { label, role? or edgeKind? }, or "auto": one per role and edge kind used |
| `constraints` | { minFontPt?, forbidOverlap?, orthogonalOnly?, maxLeafNodes? } | optional | Compile-time checks |
| `$schema` | string | optional | JSON Schema for editors (the file `a2f schema` writes) |
| `styles` | object | optional | Named field bundles applied with `class` (like \tikzset) |
| `components` | object | optional | Parameterized subtrees instantiated with `use` (like \newcommand) |

### `meta`

| Field | Type | | Description |
|---|---|---|---|
| `title` | string | optional | Figure title drawn above the content |
| `claim` | string | required | One sentence the figure argues (required; first line of the alt text) |
| `caption` | string | optional | Target paper caption (alt text and reviewers) |
| `targetWidthMm` | number 50–260 | default 174 | Printed width in mm (174 two-column, 84 single-column) of the SVG, PDF and PPTX |
| `venue` | "neurips" \| "icml" \| "cvpr" \| "eccv" \| "aaai" \| "nature_1col" \| "nature_2col" \| "slides_16_9" | optional | Venue preset (type scale, minimum font size, and width when targetWidthMm is not set) |
| `density` | "compact" \| "balanced" \| "detailed" | default "balanced" | Spacing: gaps, padding and margins |
| `palette` | "warm_diagram" \| "semantic" \| "nmi_pastel" \| "austere" \| "showlab" \| "focus" \| "vivid" | default "showlab" | Color palette |
| `customPalette` | { primary?, trainable?, frozen?, aux?, accent?, highlight?, danger?, ink?, background? } | optional | Hex overrides per role: primary, trainable, frozen, aux, accent, highlight, danger, ink, background |
| `font` | "carlito" \| "times" \| "helvetica" | default "carlito" | Typeface of every label: carlito (Calibri metrics), times (Times New Roman metrics) or helvetica (Arial metrics) |
| `direction` | "LR" \| "TB" | default "LR" | LR (as written), or TB for a vertical main axis: a root running left to right is transposed |
| `negativePaths` | string[] | optional | Misreadings the figure must not allow (for reviewers; not drawn) |

### Edges

| Field | Type | | Description |
|---|---|---|---|
| `id` | string | optional | Edge id (default edge_&lt;index&gt;); patches address edges by id |
| `from` | string | required | Source node id (instance children are "&lt;instance&gt;.&lt;child&gt;") |
| `to` | string | required | Target node id |
| `label` | string | optional | Text placed along the edge |
| `kind` | "flow" \| "residual" \| "cond" \| "loss" \| "control" \| "dashed" \| "stopgrad" \| "ema" \| "loop" \| "zoom" | default "flow" | Line style and meaning: flow, residual, cond, loss, control, dashed, stopgrad (sg badge), ema, loop |
| `role` | "primary" \| "trainable" \| "frozen" \| "aux" \| "accent" \| "neutral" \| "muted" \| "highlight" \| "danger" | optional | Color of the line: accent for the connection the figure is about |
| `fromSide` | "auto" \| "left" \| "right" \| "top" \| "bottom" | default "auto" | Port side on the source (auto picks by geometry) |
| `toSide` | "auto" \| "left" \| "right" \| "top" \| "bottom" | default "auto" | Port side on the target |
| `bidirectional` | boolean | optional | Arrowheads at both ends |
| `fromMark` | string | optional | With kind zoom: id of the mark on the picture `from` that the lines open from |
| `detailLevel` | "L1" \| "L2" \| "L3" | optional | L3 edges are hidden in the cold-read render |
| `provenance` | { status?, evidenceIds?, section?, quote? } | optional | Link to paper evidence (recorded in the embedded source, not drawn) |

### `legend` entries

| Field | Type | | Description |
|---|---|---|---|
| `label` | string | required | Legend text |
| `role` | "primary" \| "trainable" \| "frozen" \| "aux" \| "accent" \| "neutral" \| "muted" \| "highlight" \| "danger" | optional | Swatch of a node role |
| `edgeKind` | "flow" \| "residual" \| "cond" \| "loss" \| "control" \| "dashed" \| "stopgrad" \| "ema" \| "loop" \| "zoom" | optional | Swatch of an edge kind |

### `evidence` units

| Field | Type | | Description |
|---|---|---|---|
| `id` | string | required | Id nodes cite in provenance.evidenceIds |
| `kind` | "sentence" \| "equation" \| "caption" \| "table" \| "section" | default "sentence" | What the unit is |
| `section` | string | optional | Section it comes from, e.g. §3.1 |
| `text` | string | required | The quoted paper text |

### `constraints`

| Field | Type | | Description |
|---|---|---|---|
| `minFontPt` | number 5–14 | default 7 | Smallest printed font size in pt the layout and audit enforce (default 7) |
| `forbidOverlap` | boolean | default true | Always true: the compiler never overlaps nodes (false has no effect) |
| `orthogonalOnly` | boolean | default true | Always true: edges are always orthogonal (false has no effect) |
| `maxLeafNodes` | integer 2–60 | optional | Leaf budget before a conciseness warning (default by density: 20, 24, 36) |

### `panel` (container)

A titled stage or group; lays out its children as a row, column or grid.

| Field | Type | | Description |
|---|---|---|---|
| `id` | string | required | Unique id (letter first; letters, digits, _ . -). Edges name nodes by id |
| `kind` | "panel" | required | Node kind |
| `role` | "primary" \| "trainable" \| "frozen" \| "aux" \| "accent" \| "neutral" \| "muted" \| "highlight" \| "danger" | optional | Semantic color role from the palette |
| `detailLevel` | "L1" \| "L2" \| "L3" | optional | L1 essential, L2 normal, L3 detail (hidden in the cold-read render) |
| `provenance` | { status?, evidenceIds?, section?, quote? } | optional | Link to paper evidence: { status, evidenceIds?, section?, quote? } |
| `hidden` | boolean | optional | Keep its place, draw nothing (a flow through it is joined up) |
| `peer` | string | optional | Leaves of one peer name share one size; containers of one peer name share the gaps between their parts |
| `onAxis` | boolean | optional | In an unframed col inside a row: the member the row lines up on |
| `title` | string | optional | Header text |
| `subtitle` | string | optional | Second header line (needs a title, stepTag or badge) |
| `titleAlign` | "start" \| "end" | optional | end: title at the right, clear of an arrow from above |
| `badge` | string | optional | Pill at the right end of the header |
| `stepTag` | string | optional | Step marker pill before the title, e.g. "a" |
| `gap` | "xs" \| "sm" \| "md" \| "lg" | optional | Spacing between children |
| `align` | "start" \| "center" \| "end" \| "stretch" | optional | Cross-axis alignment of children |
| `frame` | "card" \| "dashed" \| "tinted" \| "none" | optional | Card (default for panel/stack), dashed outline, tinted with the role color, or none |
| `repeat` | string | optional | Repeat pill on the right edge, e.g. "×N" |
| `layout` | "row" \| "col" \| "grid" | optional | How children are arranged (default col) |
| `columns` | integer 1–6 | optional | Columns of a grid layout |
| `divider` | "none" \| "dashed" | optional | Dashed lines between children (vertical in a row, horizontal in a column) |
| `children` | node[] | required | Child nodes, in reading order |

### `row` (container)

Children side by side, left to right.

| Field | Type | | Description |
|---|---|---|---|
| `id` | string | required | Unique id (letter first; letters, digits, _ . -). Edges name nodes by id |
| `kind` | "row" | required | Node kind |
| `role` | "primary" \| "trainable" \| "frozen" \| "aux" \| "accent" \| "neutral" \| "muted" \| "highlight" \| "danger" | optional | Semantic color role from the palette |
| `detailLevel` | "L1" \| "L2" \| "L3" | optional | L1 essential, L2 normal, L3 detail (hidden in the cold-read render) |
| `provenance` | { status?, evidenceIds?, section?, quote? } | optional | Link to paper evidence: { status, evidenceIds?, section?, quote? } |
| `hidden` | boolean | optional | Keep its place, draw nothing (a flow through it is joined up) |
| `peer` | string | optional | Leaves of one peer name share one size; containers of one peer name share the gaps between their parts |
| `onAxis` | boolean | optional | In an unframed col inside a row: the member the row lines up on |
| `title` | string | optional | Header text |
| `subtitle` | string | optional | Second header line (needs a title, stepTag or badge) |
| `titleAlign` | "start" \| "end" | optional | end: title at the right, clear of an arrow from above |
| `badge` | string | optional | Pill at the right end of the header |
| `stepTag` | string | optional | Step marker pill before the title, e.g. "a" |
| `gap` | "xs" \| "sm" \| "md" \| "lg" | optional | Spacing between children |
| `align` | "start" \| "center" \| "end" \| "stretch" | optional | Cross-axis alignment of children |
| `frame` | "card" \| "dashed" \| "tinted" \| "none" | optional | Card (default for panel/stack), dashed outline, tinted with the role color, or none |
| `repeat` | string | optional | Repeat pill on the right edge, e.g. "×N" |
| `divider` | "none" \| "dashed" | optional | Dashed lines between children (vertical in a row, horizontal in a column) |
| `children` | node[] | required | Child nodes, in reading order |

### `col` (container)

Children stacked top to bottom.

| Field | Type | | Description |
|---|---|---|---|
| `id` | string | required | Unique id (letter first; letters, digits, _ . -). Edges name nodes by id |
| `kind` | "col" | required | Node kind |
| `role` | "primary" \| "trainable" \| "frozen" \| "aux" \| "accent" \| "neutral" \| "muted" \| "highlight" \| "danger" | optional | Semantic color role from the palette |
| `detailLevel` | "L1" \| "L2" \| "L3" | optional | L1 essential, L2 normal, L3 detail (hidden in the cold-read render) |
| `provenance` | { status?, evidenceIds?, section?, quote? } | optional | Link to paper evidence: { status, evidenceIds?, section?, quote? } |
| `hidden` | boolean | optional | Keep its place, draw nothing (a flow through it is joined up) |
| `peer` | string | optional | Leaves of one peer name share one size; containers of one peer name share the gaps between their parts |
| `onAxis` | boolean | optional | In an unframed col inside a row: the member the row lines up on |
| `title` | string | optional | Header text |
| `subtitle` | string | optional | Second header line (needs a title, stepTag or badge) |
| `titleAlign` | "start" \| "end" | optional | end: title at the right, clear of an arrow from above |
| `badge` | string | optional | Pill at the right end of the header |
| `stepTag` | string | optional | Step marker pill before the title, e.g. "a" |
| `gap` | "xs" \| "sm" \| "md" \| "lg" | optional | Spacing between children |
| `align` | "start" \| "center" \| "end" \| "stretch" | optional | Cross-axis alignment of children |
| `frame` | "card" \| "dashed" \| "tinted" \| "none" | optional | Card (default for panel/stack), dashed outline, tinted with the role color, or none |
| `repeat` | string | optional | Repeat pill on the right edge, e.g. "×N" |
| `divider` | "none" \| "dashed" | optional | Dashed lines between children (vertical in a row, horizontal in a column) |
| `children` | node[] | required | Child nodes, in reading order |

### `grid` (container)

Children in a grid, filled row by row.

| Field | Type | | Description |
|---|---|---|---|
| `id` | string | required | Unique id (letter first; letters, digits, _ . -). Edges name nodes by id |
| `kind` | "grid" | required | Node kind |
| `role` | "primary" \| "trainable" \| "frozen" \| "aux" \| "accent" \| "neutral" \| "muted" \| "highlight" \| "danger" | optional | Semantic color role from the palette |
| `detailLevel` | "L1" \| "L2" \| "L3" | optional | L1 essential, L2 normal, L3 detail (hidden in the cold-read render) |
| `provenance` | { status?, evidenceIds?, section?, quote? } | optional | Link to paper evidence: { status, evidenceIds?, section?, quote? } |
| `hidden` | boolean | optional | Keep its place, draw nothing (a flow through it is joined up) |
| `peer` | string | optional | Leaves of one peer name share one size; containers of one peer name share the gaps between their parts |
| `onAxis` | boolean | optional | In an unframed col inside a row: the member the row lines up on |
| `title` | string | optional | Header text |
| `subtitle` | string | optional | Second header line (needs a title, stepTag or badge) |
| `titleAlign` | "start" \| "end" | optional | end: title at the right, clear of an arrow from above |
| `badge` | string | optional | Pill at the right end of the header |
| `stepTag` | string | optional | Step marker pill before the title, e.g. "a" |
| `gap` | "xs" \| "sm" \| "md" \| "lg" | optional | Spacing between children |
| `align` | "start" \| "center" \| "end" \| "stretch" | optional | Cross-axis alignment of children |
| `frame` | "card" \| "dashed" \| "tinted" \| "none" | optional | Card (default for panel/stack), dashed outline, tinted with the role color, or none |
| `repeat` | string | optional | Repeat pill on the right edge, e.g. "×N" |
| `columns` | integer 1–6 | optional | Number of columns (default 2) |
| `children` | node[] | required | Child nodes, in reading order |

### `stack` (container)

A repeated block (e.g. N× encoder layers): a card with offset shadow cards and a repeat pill.

| Field | Type | | Description |
|---|---|---|---|
| `id` | string | required | Unique id (letter first; letters, digits, _ . -). Edges name nodes by id |
| `kind` | "stack" | required | Node kind |
| `role` | "primary" \| "trainable" \| "frozen" \| "aux" \| "accent" \| "neutral" \| "muted" \| "highlight" \| "danger" | optional | Semantic color role from the palette |
| `detailLevel` | "L1" \| "L2" \| "L3" | optional | L1 essential, L2 normal, L3 detail (hidden in the cold-read render) |
| `provenance` | { status?, evidenceIds?, section?, quote? } | optional | Link to paper evidence: { status, evidenceIds?, section?, quote? } |
| `hidden` | boolean | optional | Keep its place, draw nothing (a flow through it is joined up) |
| `peer` | string | optional | Leaves of one peer name share one size; containers of one peer name share the gaps between their parts |
| `onAxis` | boolean | optional | In an unframed col inside a row: the member the row lines up on |
| `title` | string | optional | Header text |
| `subtitle` | string | optional | Second header line (needs a title, stepTag or badge) |
| `titleAlign` | "start" \| "end" | optional | end: title at the right, clear of an arrow from above |
| `badge` | string | optional | Pill at the right end of the header |
| `stepTag` | string | optional | Step marker pill before the title, e.g. "a" |
| `gap` | "xs" \| "sm" \| "md" \| "lg" | optional | Spacing between children |
| `align` | "start" \| "center" \| "end" \| "stretch" | optional | Cross-axis alignment of children |
| `frame` | "card" \| "dashed" \| "tinted" \| "none" | optional | Card (default for panel/stack), dashed outline, tinted with the role color, or none |
| `repeat` | string | optional | Repeat pill on the right edge, e.g. "×N" |
| `layout` | "row" \| "col" | optional | Direction of the repeated layers (default col); direction "TB" swaps it when the tree is transposed |
| `divider` | "none" \| "dashed" | optional | Dashed lines between children (vertical in a row, horizontal in a column) |
| `children` | node[] | required | Child nodes, in reading order |

### `module`

A rounded box for a model component.

| Field | Type | | Description |
|---|---|---|---|
| `id` | string | required | Unique id (letter first; letters, digits, _ . -). Edges name nodes by id |
| `kind` | "module" | required | Node kind |
| `role` | "primary" \| "trainable" \| "frozen" \| "aux" \| "accent" \| "neutral" \| "muted" \| "highlight" \| "danger" | optional | Semantic color role from the palette |
| `icon` | "frozen" \| "flame" \| "lock" \| "eye" \| "robot" \| "camera" \| "db" \| "chip" | optional | Pure-vector micro-icon before the first title line |
| `detailLevel` | "L1" \| "L2" \| "L3" | optional | L1 essential, L2 normal, L3 detail (hidden in the cold-read render) |
| `provenance` | { status?, evidenceIds?, section?, quote? } | optional | Link to paper evidence: { status, evidenceIds?, section?, quote? } |
| `hidden` | boolean | optional | Keep its place, draw nothing (a flow through it is joined up) |
| `peer` | string | optional | Leaves of one peer name share one size; containers of one peer name share the gaps between their parts |
| `onAxis` | boolean | optional | In an unframed col inside a row: the member the row lines up on |
| `label` | string | required | Main text |
| `sublabel` | string | optional | Smaller second line |
| `badge` | string | optional | Short tag: a chip inside a card or a tab above a box; "frozen" pins a snowflake on the corner |
| `emphasis` | "normal" \| "hero" \| "solid" \| "muted" | optional | hero: stronger box; solid: filled high-contrast box (use on 1–2 key blocks) |
| `accentBar` | boolean | optional | Colored bar along the left edge |
| `lines` | string[] | optional | Extra text lines under the label |
| `widthMm` | number 8–180 | optional | Printed width; the words wrap inside it |

### `io`

An input or output (data, prompt, result); optionally dashed.

| Field | Type | | Description |
|---|---|---|---|
| `id` | string | required | Unique id (letter first; letters, digits, _ . -). Edges name nodes by id |
| `kind` | "io" | required | Node kind |
| `role` | "primary" \| "trainable" \| "frozen" \| "aux" \| "accent" \| "neutral" \| "muted" \| "highlight" \| "danger" | optional | Semantic color role from the palette |
| `icon` | "frozen" \| "flame" \| "lock" \| "eye" \| "robot" \| "camera" \| "db" \| "chip" | optional | Pure-vector micro-icon before the first title line |
| `detailLevel` | "L1" \| "L2" \| "L3" | optional | L1 essential, L2 normal, L3 detail (hidden in the cold-read render) |
| `provenance` | { status?, evidenceIds?, section?, quote? } | optional | Link to paper evidence: { status, evidenceIds?, section?, quote? } |
| `hidden` | boolean | optional | Keep its place, draw nothing (a flow through it is joined up) |
| `peer` | string | optional | Leaves of one peer name share one size; containers of one peer name share the gaps between their parts |
| `onAxis` | boolean | optional | In an unframed col inside a row: the member the row lines up on |
| `label` | string | required | Main text |
| `sublabel` | string | optional | Smaller second line |
| `badge` | string | optional | Short tag: a chip inside a card or a tab above a box; "frozen" pins a snowflake on the corner |
| `dashed` | boolean | optional | Dashed outline (optional or external data) |

### `op`

An operator glyph: a circle for ⊕ ⊗ ⊙ + ×, a pill for longer symbols (Concat, softmax).

| Field | Type | | Description |
|---|---|---|---|
| `id` | string | required | Unique id (letter first; letters, digits, _ . -). Edges name nodes by id |
| `kind` | "op" | required | Node kind |
| `role` | "primary" \| "trainable" \| "frozen" \| "aux" \| "accent" \| "neutral" \| "muted" \| "highlight" \| "danger" | optional | Semantic color role from the palette |
| `icon` | "frozen" \| "flame" \| "lock" \| "eye" \| "robot" \| "camera" \| "db" \| "chip" | optional | Pure-vector micro-icon before the first title line |
| `detailLevel` | "L1" \| "L2" \| "L3" | optional | L1 essential, L2 normal, L3 detail (hidden in the cold-read render) |
| `provenance` | { status?, evidenceIds?, section?, quote? } | optional | Link to paper evidence: { status, evidenceIds?, section?, quote? } |
| `hidden` | boolean | optional | Keep its place, draw nothing (a flow through it is joined up) |
| `peer` | string | optional | Leaves of one peer name share one size; containers of one peer name share the gaps between their parts |
| `onAxis` | boolean | optional | In an unframed col inside a row: the member the row lines up on |
| `symbol` | string | required | Glyph or short text: + × ⊕ ⊗ ⊙ · draw as vector glyphs; longer text draws a pill |
| `label` | string | optional | Name of the operation (not drawn; used in alt text) |
| `shape` | "circle" \| "pill" | optional | circle (default for 1–2 characters) or pill |

### `tensor`

A tensor drawn as patches, a token strip or stacked slices.

| Field | Type | | Description |
|---|---|---|---|
| `id` | string | required | Unique id (letter first; letters, digits, _ . -). Edges name nodes by id |
| `kind` | "tensor" | required | Node kind |
| `role` | "primary" \| "trainable" \| "frozen" \| "aux" \| "accent" \| "neutral" \| "muted" \| "highlight" \| "danger" | optional | Semantic color role from the palette |
| `icon` | "frozen" \| "flame" \| "lock" \| "eye" \| "robot" \| "camera" \| "db" \| "chip" | optional | Pure-vector micro-icon before the first title line |
| `detailLevel` | "L1" \| "L2" \| "L3" | optional | L1 essential, L2 normal, L3 detail (hidden in the cold-read render) |
| `provenance` | { status?, evidenceIds?, section?, quote? } | optional | Link to paper evidence: { status, evidenceIds?, section?, quote? } |
| `hidden` | boolean | optional | Keep its place, draw nothing (a flow through it is joined up) |
| `peer` | string | optional | Leaves of one peer name share one size; containers of one peer name share the gaps between their parts |
| `onAxis` | boolean | optional | In an unframed col inside a row: the member the row lines up on |
| `label` | string | required | Main text |
| `sublabel` | string | optional | Smaller second line |
| `shape` | "patches" \| "tokens" \| "slices" | default "patches" | patches (grid of cells), tokens (strip) or slices (stack) |
| `rows` | integer 1–8 | optional | Rows of patches (shape patches) |
| `cols` | integer 1–8 | optional | Columns of patches (shape patches) |
| `count` | integer 2–8 | optional | Number of tokens or slices |

### `matrix`

A matrix with a fill pattern (dense, causal mask, diagonal, sparse).

| Field | Type | | Description |
|---|---|---|---|
| `id` | string | required | Unique id (letter first; letters, digits, _ . -). Edges name nodes by id |
| `kind` | "matrix" | required | Node kind |
| `role` | "primary" \| "trainable" \| "frozen" \| "aux" \| "accent" \| "neutral" \| "muted" \| "highlight" \| "danger" | optional | Semantic color role from the palette |
| `icon` | "frozen" \| "flame" \| "lock" \| "eye" \| "robot" \| "camera" \| "db" \| "chip" | optional | Pure-vector micro-icon before the first title line |
| `detailLevel` | "L1" \| "L2" \| "L3" | optional | L1 essential, L2 normal, L3 detail (hidden in the cold-read render) |
| `provenance` | { status?, evidenceIds?, section?, quote? } | optional | Link to paper evidence: { status, evidenceIds?, section?, quote? } |
| `hidden` | boolean | optional | Keep its place, draw nothing (a flow through it is joined up) |
| `peer` | string | optional | Leaves of one peer name share one size; containers of one peer name share the gaps between their parts |
| `onAxis` | boolean | optional | In an unframed col inside a row: the member the row lines up on |
| `label` | string | required | Main text |
| `sublabel` | string | optional | Smaller second line |
| `rows` | integer 2–8 | default 4 | Rows drawn |
| `cols` | integer 2–8 | default 4 | Columns drawn |
| `pattern` | "dense" \| "causal" \| "diag" \| "sparse" | default "dense" | Fill pattern |
| `frameless` | boolean | optional | Draw the graphic without its card (for dashed or open panels) |

### `code`

A monospace code or pseudo-code card.

| Field | Type | | Description |
|---|---|---|---|
| `id` | string | required | Unique id (letter first; letters, digits, _ . -). Edges name nodes by id |
| `kind` | "code" | required | Node kind |
| `role` | "primary" \| "trainable" \| "frozen" \| "aux" \| "accent" \| "neutral" \| "muted" \| "highlight" \| "danger" | optional | Semantic color role from the palette |
| `icon` | "frozen" \| "flame" \| "lock" \| "eye" \| "robot" \| "camera" \| "db" \| "chip" | optional | Pure-vector micro-icon before the first title line |
| `detailLevel` | "L1" \| "L2" \| "L3" | optional | L1 essential, L2 normal, L3 detail (hidden in the cold-read render) |
| `provenance` | { status?, evidenceIds?, section?, quote? } | optional | Link to paper evidence: { status, evidenceIds?, section?, quote? } |
| `hidden` | boolean | optional | Keep its place, draw nothing (a flow through it is joined up) |
| `peer` | string | optional | Leaves of one peer name share one size; containers of one peer name share the gaps between their parts |
| `onAxis` | boolean | optional | In an unframed col inside a row: the member the row lines up on |
| `title` | string | optional | Title bar text (also where the icon goes) |
| `badge` | string | optional | Short tag: a chip inside a card or a tab above a box; "frozen" pins a snowflake on the corner |
| `lines` | string[] | required | Code lines (monospace) |

### `chart_mini`

A tiny decorative bar or line chart.

| Field | Type | | Description |
|---|---|---|---|
| `id` | string | required | Unique id (letter first; letters, digits, _ . -). Edges name nodes by id |
| `kind` | "chart_mini" | required | Node kind |
| `role` | "primary" \| "trainable" \| "frozen" \| "aux" \| "accent" \| "neutral" \| "muted" \| "highlight" \| "danger" | optional | Semantic color role from the palette |
| `icon` | "frozen" \| "flame" \| "lock" \| "eye" \| "robot" \| "camera" \| "db" \| "chip" | optional | Pure-vector micro-icon before the first title line |
| `detailLevel` | "L1" \| "L2" \| "L3" | optional | L1 essential, L2 normal, L3 detail (hidden in the cold-read render) |
| `provenance` | { status?, evidenceIds?, section?, quote? } | optional | Link to paper evidence: { status, evidenceIds?, section?, quote? } |
| `hidden` | boolean | optional | Keep its place, draw nothing (a flow through it is joined up) |
| `peer` | string | optional | Leaves of one peer name share one size; containers of one peer name share the gaps between their parts |
| `onAxis` | boolean | optional | In an unframed col inside a row: the member the row lines up on |
| `label` | string | required | Main text |
| `sublabel` | string | optional | Smaller second line |
| `chartType` | "bar" \| "line" \| "flow" | default "bar" | bar or line ("flow" draws as line) |
| `values` | number[] | optional | Data values (2–10) |
| `highlightIndex` | integer ≥ 0 | optional | Value marked in the role color: a solid bar, or a dot on a line chart (default the last value) |
| `frameless` | boolean | optional | Draw the graphic without its card (for dashed or open panels) |

### `asset`

An image (local file or URL) or a placeholder until `prompt` is generated.

| Field | Type | | Description |
|---|---|---|---|
| `id` | string | required | Unique id (letter first; letters, digits, _ . -). Edges name nodes by id |
| `kind` | "asset" | required | Node kind |
| `role` | "primary" \| "trainable" \| "frozen" \| "aux" \| "accent" \| "neutral" \| "muted" \| "highlight" \| "danger" | optional | Semantic color role from the palette |
| `icon` | "frozen" \| "flame" \| "lock" \| "eye" \| "robot" \| "camera" \| "db" \| "chip" | optional | Pure-vector micro-icon before the first title line |
| `detailLevel` | "L1" \| "L2" \| "L3" | optional | L1 essential, L2 normal, L3 detail (hidden in the cold-read render) |
| `provenance` | { status?, evidenceIds?, section?, quote? } | optional | Link to paper evidence: { status, evidenceIds?, section?, quote? } |
| `hidden` | boolean | optional | Keep its place, draw nothing (a flow through it is joined up) |
| `peer` | string | optional | Leaves of one peer name share one size; containers of one peer name share the gaps between their parts |
| `onAxis` | boolean | optional | In an unframed col inside a row: the member the row lines up on |
| `label` | string | optional | Main text |
| `sublabel` | string | optional | Smaller second line |
| `src` | string | optional | Image file (relative to the spec), http(s) URL or data URI |
| `prompt` | string | optional | Image-generation prompt used by --resolve-assets |
| `aspect` | "1:1" \| "4:3" \| "3:2" \| "16:9" \| "3:4" \| "natural" | default "4:3" | Shape of the image box; natural keeps the shape of the file, as a photo needs |
| `crop` | value | optional | Part of the image to show, as fractions: [left, top, right, bottom] |
| `widthMm` | number 4–180 | optional | Printed width of the image, instead of size |
| `transparent` | boolean | optional | Ask the image generator for an isolated subject on a plain background |
| `size` | "sm" \| "md" \| "lg" \| "fit" | default "md" | Image box size; fit grows the image toward about 60% of its row's height |
| `fit` | "contain" \| "cover" | optional | contain (default) shows the whole image at its aspect; cover fills the box and crops |
| `labelSide` | "top" \| "bottom" | default "bottom" | top leaves the lower side free for arrows |
| `marks` | { at, shape?, size?, label?, labelSide?, role?, id? }[] | optional | Marks on the image: [{ at: [x, y], shape?: dot \| ring \| box, size?: [w, h], label?, labelSide?, role?, id? }], in fractions of what is shown |
| `tag` | string | optional | Small tag in the upper left corner of the image |
| `badge` | string | optional | Short tag: a chip in the card; "frozen" pins a snowflake on the corner |
| `frameless` | boolean | optional | Draw the image with no card around it |
| `patches` | { rows, cols } | optional | Cut the image into rows × cols patches |
| `maskedPatches` | integer ≥ 0[] | optional | Patches covered in gray, numbered from 0 in reading order |
| `focusPatches` | integer ≥ 0[] | optional | Patches outlined in the accent color, numbered likewise |

### `text`

Words on the page with no box around them: a step, a remark beside a drawing, a value.

| Field | Type | | Description |
|---|---|---|---|
| `id` | string | required | Unique id (letter first; letters, digits, _ . -). Edges name nodes by id |
| `kind` | "text" | required | Node kind |
| `role` | "primary" \| "trainable" \| "frozen" \| "aux" \| "accent" \| "neutral" \| "muted" \| "highlight" \| "danger" | optional | Semantic color role from the palette |
| `icon` | "frozen" \| "flame" \| "lock" \| "eye" \| "robot" \| "camera" \| "db" \| "chip" | optional | Pure-vector micro-icon before the first title line |
| `detailLevel` | "L1" \| "L2" \| "L3" | optional | L1 essential, L2 normal, L3 detail (hidden in the cold-read render) |
| `provenance` | { status?, evidenceIds?, section?, quote? } | optional | Link to paper evidence: { status, evidenceIds?, section?, quote? } |
| `hidden` | boolean | optional | Keep its place, draw nothing (a flow through it is joined up) |
| `peer` | string | optional | Leaves of one peer name share one size; containers of one peer name share the gaps between their parts |
| `onAxis` | boolean | optional | In an unframed col inside a row: the member the row lines up on |
| `label` | string | required | Main text |
| `sublabel` | string | optional | Smaller second line |
| `align` | "start" \| "center" | optional | center (default) or start: flush left |
| `widthMm` | number 5–180 | optional | Printed width at which the words wrap |
| `strong` | boolean | optional | Bold, for the name of a side or stage |

### `cells`

Real contents in cells: a sentence as tokens, a small table or matrix with its actual values; each cell can be marked.

| Field | Type | | Description |
|---|---|---|---|
| `id` | string | required | Unique id (letter first; letters, digits, _ . -). Edges name nodes by id |
| `kind` | "cells" | required | Node kind |
| `role` | "primary" \| "trainable" \| "frozen" \| "aux" \| "accent" \| "neutral" \| "muted" \| "highlight" \| "danger" | optional | Semantic color role from the palette |
| `icon` | "frozen" \| "flame" \| "lock" \| "eye" \| "robot" \| "camera" \| "db" \| "chip" | optional | Pure-vector micro-icon before the first title line |
| `detailLevel` | "L1" \| "L2" \| "L3" | optional | L1 essential, L2 normal, L3 detail (hidden in the cold-read render) |
| `provenance` | { status?, evidenceIds?, section?, quote? } | optional | Link to paper evidence: { status, evidenceIds?, section?, quote? } |
| `hidden` | boolean | optional | Keep its place, draw nothing (a flow through it is joined up) |
| `peer` | string | optional | Leaves of one peer name share one size; containers of one peer name share the gaps between their parts |
| `onAxis` | boolean | optional | In an unframed col inside a row: the member the row lines up on |
| `label` | string | optional | Name of the data, above the cells |
| `sublabel` | string | optional | Smaller second line |
| `rows` | ((string \| number \| { text?, mark?, role? })[])[] | required | Rows of cells: a string, a number, or { text?, role?, mark? }; mark: focus (accent), mute, masked (covered), empty (dashed) or strike |
| `rowLabels` | string[] | optional | One label per row, left of the cells |
| `colLabels` | string[] | optional | One label per column, above the cells |
| `style` | "grid" \| "tokens" | default "grid" | grid (shared borders) or tokens (separate cells) |
| `shade` | boolean | optional | Shade cells by their numbers, light to dark |
| `align` | "start" \| "center" | default "center" | Text of the cells: center, or start for sentences |
| `spans` | { from, to, label, mark? }[] | optional | Brackets under the cells naming a run of columns: [{ from, to, label, mark? }], columns numbered from 0 |

### `note`

A callout, checklist or tag.

| Field | Type | | Description |
|---|---|---|---|
| `id` | string | required | Unique id (letter first; letters, digits, _ . -). Edges name nodes by id |
| `kind` | "note" | required | Node kind |
| `role` | "primary" \| "trainable" \| "frozen" \| "aux" \| "accent" \| "neutral" \| "muted" \| "highlight" \| "danger" | optional | Semantic color role from the palette |
| `icon` | "frozen" \| "flame" \| "lock" \| "eye" \| "robot" \| "camera" \| "db" \| "chip" | optional | Pure-vector micro-icon before the first title line |
| `detailLevel` | "L1" \| "L2" \| "L3" | optional | L1 essential, L2 normal, L3 detail (hidden in the cold-read render) |
| `provenance` | { status?, evidenceIds?, section?, quote? } | optional | Link to paper evidence: { status, evidenceIds?, section?, quote? } |
| `hidden` | boolean | optional | Keep its place, draw nothing (a flow through it is joined up) |
| `peer` | string | optional | Leaves of one peer name share one size; containers of one peer name share the gaps between their parts |
| `onAxis` | boolean | optional | In an unframed col inside a row: the member the row lines up on |
| `label` | string | required | Main text |
| `items` | string[] | optional | Bullet or checklist items |
| `style` | "callout" \| "checklist" \| "tag" | default "callout" | callout box, checklist or tag pill |

### `trapezoid`

An encoder/decoder funnel that compresses or expands, drawn left to right.

| Field | Type | | Description |
|---|---|---|---|
| `id` | string | required | Unique id (letter first; letters, digits, _ . -). Edges name nodes by id |
| `kind` | "trapezoid" | required | Node kind |
| `role` | "primary" \| "trainable" \| "frozen" \| "aux" \| "accent" \| "neutral" \| "muted" \| "highlight" \| "danger" | optional | Semantic color role from the palette |
| `icon` | "frozen" \| "flame" \| "lock" \| "eye" \| "robot" \| "camera" \| "db" \| "chip" | optional | Pure-vector micro-icon before the first title line |
| `detailLevel` | "L1" \| "L2" \| "L3" | optional | L1 essential, L2 normal, L3 detail (hidden in the cold-read render) |
| `provenance` | { status?, evidenceIds?, section?, quote? } | optional | Link to paper evidence: { status, evidenceIds?, section?, quote? } |
| `hidden` | boolean | optional | Keep its place, draw nothing (a flow through it is joined up) |
| `peer` | string | optional | Leaves of one peer name share one size; containers of one peer name share the gaps between their parts |
| `onAxis` | boolean | optional | In an unframed col inside a row: the member the row lines up on |
| `label` | string | required | Main text |
| `sublabel` | string | optional | Smaller second line |
| `badge` | string | optional | Short tag: a chip inside a card or a tab above a box; "frozen" pins a snowflake on the corner |
| `dir` | "compress" \| "expand" | default "compress" | compress (wide → narrow) or expand (narrow → wide) |
| `layers` | integer 1–4 | default 3 | Number of stacked layers |
| `variant` | "stacked" \| "funnel" | default "stacked" | stacked layers or a single funnel |
| `emphasis` | "normal" \| "solid" | optional | solid: filled high-contrast funnel |

### `volume3d`

A 3D volume: cube, feature pyramid or film strip.

| Field | Type | | Description |
|---|---|---|---|
| `id` | string | required | Unique id (letter first; letters, digits, _ . -). Edges name nodes by id |
| `kind` | "volume3d" | required | Node kind |
| `role` | "primary" \| "trainable" \| "frozen" \| "aux" \| "accent" \| "neutral" \| "muted" \| "highlight" \| "danger" | optional | Semantic color role from the palette |
| `icon` | "frozen" \| "flame" \| "lock" \| "eye" \| "robot" \| "camera" \| "db" \| "chip" | optional | Pure-vector micro-icon before the first title line |
| `detailLevel` | "L1" \| "L2" \| "L3" | optional | L1 essential, L2 normal, L3 detail (hidden in the cold-read render) |
| `provenance` | { status?, evidenceIds?, section?, quote? } | optional | Link to paper evidence: { status, evidenceIds?, section?, quote? } |
| `hidden` | boolean | optional | Keep its place, draw nothing (a flow through it is joined up) |
| `peer` | string | optional | Leaves of one peer name share one size; containers of one peer name share the gaps between their parts |
| `onAxis` | boolean | optional | In an unframed col inside a row: the member the row lines up on |
| `label` | string | required | Main text |
| `sublabel` | string | optional | Smaller second line |
| `style` | "cube" \| "pyramid" \| "filmstrip" | default "cube" | cube, pyramid (feature pyramid) or filmstrip (video frames) |
| `count` | integer 2–5 | optional | Levels of a pyramid (default 3) or frames of a film strip (default 4) |

### `graph`

A small graph: GNN, MLP lattice or molecule.

| Field | Type | | Description |
|---|---|---|---|
| `id` | string | required | Unique id (letter first; letters, digits, _ . -). Edges name nodes by id |
| `kind` | "graph" | required | Node kind |
| `role` | "primary" \| "trainable" \| "frozen" \| "aux" \| "accent" \| "neutral" \| "muted" \| "highlight" \| "danger" | optional | Semantic color role from the palette |
| `icon` | "frozen" \| "flame" \| "lock" \| "eye" \| "robot" \| "camera" \| "db" \| "chip" | optional | Pure-vector micro-icon before the first title line |
| `detailLevel` | "L1" \| "L2" \| "L3" | optional | L1 essential, L2 normal, L3 detail (hidden in the cold-read render) |
| `provenance` | { status?, evidenceIds?, section?, quote? } | optional | Link to paper evidence: { status, evidenceIds?, section?, quote? } |
| `hidden` | boolean | optional | Keep its place, draw nothing (a flow through it is joined up) |
| `peer` | string | optional | Leaves of one peer name share one size; containers of one peer name share the gaps between their parts |
| `onAxis` | boolean | optional | In an unframed col inside a row: the member the row lines up on |
| `label` | string | required | Main text |
| `sublabel` | string | optional | Smaller second line |
| `badge` | string | optional | Short tag: a chip inside a card or a tab above a box; "frozen" pins a snowflake on the corner |
| `style` | "gnn" \| "mlp" \| "molecule" | default "gnn" | gnn, mlp or molecule |
| `frameless` | boolean | optional | Draw the graphic without its card (for dashed or open panels) |

### `flow_field`

Probability-flow streamlines between p_0 and p_1 densities.

| Field | Type | | Description |
|---|---|---|---|
| `id` | string | required | Unique id (letter first; letters, digits, _ . -). Edges name nodes by id |
| `kind` | "flow_field" | required | Node kind |
| `role` | "primary" \| "trainable" \| "frozen" \| "aux" \| "accent" \| "neutral" \| "muted" \| "highlight" \| "danger" | optional | Semantic color role from the palette |
| `icon` | "frozen" \| "flame" \| "lock" \| "eye" \| "robot" \| "camera" \| "db" \| "chip" | optional | Pure-vector micro-icon before the first title line |
| `detailLevel` | "L1" \| "L2" \| "L3" | optional | L1 essential, L2 normal, L3 detail (hidden in the cold-read render) |
| `provenance` | { status?, evidenceIds?, section?, quote? } | optional | Link to paper evidence: { status, evidenceIds?, section?, quote? } |
| `hidden` | boolean | optional | Keep its place, draw nothing (a flow through it is joined up) |
| `peer` | string | optional | Leaves of one peer name share one size; containers of one peer name share the gaps between their parts |
| `onAxis` | boolean | optional | In an unframed col inside a row: the member the row lines up on |
| `label` | string | required | Main text |
| `sublabel` | string | optional | Smaller second line |
| `badge` | string | optional | Short tag: a chip inside a card or a tab above a box; "frozen" pins a snowflake on the corner |
| `style` | "ode" \| "meanflow" \| "consistency" \| "denoise" | default "ode" | ode, meanflow, consistency or denoise |
| `leftTag` | string | optional | Tick at the left end of the time axis (default 0) |
| `rightTag` | string | optional | Tick at the right end of the time axis (default 1) |
| `midTags` | string[] | optional | Up to 3 tags along the axis (default: r, t for meanflow; t_1, t_2 for consistency) |
| `vectorLabel` | string | optional | Label of the velocity arrow (default v; "" hides it) |
| `chordLabel` | string | optional | Label of the average-velocity chord of the meanflow style (default u; "" hides it) |
| `frameless` | boolean | optional | Draw the graphic without its card (for dashed or open panels) |

### `token_seq`

A multimodal token sequence with attention arcs.

| Field | Type | | Description |
|---|---|---|---|
| `id` | string | required | Unique id (letter first; letters, digits, _ . -). Edges name nodes by id |
| `kind` | "token_seq" | required | Node kind |
| `role` | "primary" \| "trainable" \| "frozen" \| "aux" \| "accent" \| "neutral" \| "muted" \| "highlight" \| "danger" | optional | Semantic color role from the palette |
| `icon` | "frozen" \| "flame" \| "lock" \| "eye" \| "robot" \| "camera" \| "db" \| "chip" | optional | Pure-vector micro-icon before the first title line |
| `detailLevel` | "L1" \| "L2" \| "L3" | optional | L1 essential, L2 normal, L3 detail (hidden in the cold-read render) |
| `provenance` | { status?, evidenceIds?, section?, quote? } | optional | Link to paper evidence: { status, evidenceIds?, section?, quote? } |
| `hidden` | boolean | optional | Keep its place, draw nothing (a flow through it is joined up) |
| `peer` | string | optional | Leaves of one peer name share one size; containers of one peer name share the gaps between their parts |
| `onAxis` | boolean | optional | In an unframed col inside a row: the member the row lines up on |
| `label` | string | required | Main text |
| `sublabel` | string | optional | Smaller second line |
| `groups` | { count, role, tag? }[] | required | Token groups: [{ count 1–6, role, tag? }] (1–4 groups) |
| `attentionArcs` | boolean | default true | Draw attention arcs above the tokens |
| `frameless` | boolean | optional | Draw the graphic without its card (for dashed or open panels) |

### `trajectory`

An action trajectory, teacher–student trajectories or a MeanFlow chord.

| Field | Type | | Description |
|---|---|---|---|
| `id` | string | required | Unique id (letter first; letters, digits, _ . -). Edges name nodes by id |
| `kind` | "trajectory" | required | Node kind |
| `role` | "primary" \| "trainable" \| "frozen" \| "aux" \| "accent" \| "neutral" \| "muted" \| "highlight" \| "danger" | optional | Semantic color role from the palette |
| `icon` | "frozen" \| "flame" \| "lock" \| "eye" \| "robot" \| "camera" \| "db" \| "chip" | optional | Pure-vector micro-icon before the first title line |
| `detailLevel` | "L1" \| "L2" \| "L3" | optional | L1 essential, L2 normal, L3 detail (hidden in the cold-read render) |
| `provenance` | { status?, evidenceIds?, section?, quote? } | optional | Link to paper evidence: { status, evidenceIds?, section?, quote? } |
| `hidden` | boolean | optional | Keep its place, draw nothing (a flow through it is joined up) |
| `peer` | string | optional | Leaves of one peer name share one size; containers of one peer name share the gaps between their parts |
| `onAxis` | boolean | optional | In an unframed col inside a row: the member the row lines up on |
| `label` | string | required | Main text |
| `sublabel` | string | optional | Smaller second line |
| `badge` | string | optional | Short tag: a chip inside a card or a tab above a box; "frozen" pins a snowflake on the corner |
| `waypoints` | integer 3–8 | optional | Waypoints of a single trajectory (default 5) |
| `ribbon` | boolean | default true | Uncertainty ribbon around a single trajectory |
| `variant` | "single" \| "teacher_student" \| "meanflow_chord" | default "single" | single, teacher_student or meanflow_chord |
| `frameless` | boolean | optional | Draw the graphic without its card (for dashed or open panels) |

### `density`

A shaded one- or two-mode probability density.

| Field | Type | | Description |
|---|---|---|---|
| `id` | string | required | Unique id (letter first; letters, digits, _ . -). Edges name nodes by id |
| `kind` | "density" | required | Node kind |
| `role` | "primary" \| "trainable" \| "frozen" \| "aux" \| "accent" \| "neutral" \| "muted" \| "highlight" \| "danger" | optional | Semantic color role from the palette |
| `icon` | "frozen" \| "flame" \| "lock" \| "eye" \| "robot" \| "camera" \| "db" \| "chip" | optional | Pure-vector micro-icon before the first title line |
| `detailLevel` | "L1" \| "L2" \| "L3" | optional | L1 essential, L2 normal, L3 detail (hidden in the cold-read render) |
| `provenance` | { status?, evidenceIds?, section?, quote? } | optional | Link to paper evidence: { status, evidenceIds?, section?, quote? } |
| `hidden` | boolean | optional | Keep its place, draw nothing (a flow through it is joined up) |
| `peer` | string | optional | Leaves of one peer name share one size; containers of one peer name share the gaps between their parts |
| `onAxis` | boolean | optional | In an unframed col inside a row: the member the row lines up on |
| `label` | string | required | Main text |
| `sublabel` | string | optional | Smaller second line |
| `modes` | 1 \| 2 | default 2 | One or two modes |
| `frameless` | boolean | optional | Draw the graphic without its card (for dashed or open panels) |

### `equation`

An equation card: each line is display TeX (a line with $...$ is text with inline math).

| Field | Type | | Description |
|---|---|---|---|
| `id` | string | required | Unique id (letter first; letters, digits, _ . -). Edges name nodes by id |
| `kind` | "equation" | required | Node kind |
| `role` | "primary" \| "trainable" \| "frozen" \| "aux" \| "accent" \| "neutral" \| "muted" \| "highlight" \| "danger" | optional | Semantic color role from the palette |
| `icon` | "frozen" \| "flame" \| "lock" \| "eye" \| "robot" \| "camera" \| "db" \| "chip" | optional | Pure-vector micro-icon before the first title line |
| `detailLevel` | "L1" \| "L2" \| "L3" | optional | L1 essential, L2 normal, L3 detail (hidden in the cold-read render) |
| `provenance` | { status?, evidenceIds?, section?, quote? } | optional | Link to paper evidence: { status, evidenceIds?, section?, quote? } |
| `hidden` | boolean | optional | Keep its place, draw nothing (a flow through it is joined up) |
| `peer` | string | optional | Leaves of one peer name share one size; containers of one peer name share the gaps between their parts |
| `onAxis` | boolean | optional | In an unframed col inside a row: the member the row lines up on |
| `title` | string | optional | Header text |
| `badge` | string | optional | Short tag: a chip inside a card or a tab above a box; "frozen" pins a snowflake on the corner |
| `lines` | string[] | required | Equation lines (1–6) |
| `frameless` | boolean | optional | Draw the graphic without its card (for dashed or open panels) |

### `symbol`

Escape hatch: an SVG file inlined as sanitized vector art, aspect ratio kept.

| Field | Type | | Description |
|---|---|---|---|
| `id` | string | required | Unique id (letter first; letters, digits, _ . -). Edges name nodes by id |
| `kind` | "symbol" | required | Node kind |
| `role` | "primary" \| "trainable" \| "frozen" \| "aux" \| "accent" \| "neutral" \| "muted" \| "highlight" \| "danger" | optional | Semantic color role from the palette |
| `icon` | "frozen" \| "flame" \| "lock" \| "eye" \| "robot" \| "camera" \| "db" \| "chip" | optional | Pure-vector micro-icon before the first title line |
| `detailLevel` | "L1" \| "L2" \| "L3" | optional | L1 essential, L2 normal, L3 detail (hidden in the cold-read render) |
| `provenance` | { status?, evidenceIds?, section?, quote? } | optional | Link to paper evidence: { status, evidenceIds?, section?, quote? } |
| `hidden` | boolean | optional | Keep its place, draw nothing (a flow through it is joined up) |
| `peer` | string | optional | Leaves of one peer name share one size; containers of one peer name share the gaps between their parts |
| `onAxis` | boolean | optional | In an unframed col inside a row: the member the row lines up on |
| `src` | string | required | SVG file (relative to the spec) or data:image/svg+xml URI; scripts and external references are removed |
| `label` | string | optional | Caption under the drawing |
| `sublabel` | string | optional | Second caption line |
| `size` | "sm" \| "md" \| "lg" | default "md" | Drawing size (equal area for any aspect ratio) |
| `widthMm` | number 3–180 | optional | Printed width of the drawing, instead of size |
| `labelSide` | "top" \| "bottom" | default "bottom" | top leaves the lower side free for arrows |
<!-- END GENERATED: field reference -->

## Implementation Notes

This TypeScript implementation uses the glyph metrics of the bundled fonts (`opentype.js`; registry in `src/compiler/fonts.ts`), MathJax 3 for TeX, recursive constraint layout, port spreading, and orthogonal A\* obstacle-avoiding routing, with instant browser-free PNG previews via `@resvg/resvg-js`. The paper's benchmark tables were measured on the earlier research prototype built with Kiwisolver and Dijkstra routing.
