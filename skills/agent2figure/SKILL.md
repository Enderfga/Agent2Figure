---
name: agent2figure
description: Evidence-grounded scientific figure generation via deterministic geometry compilation to editable vectors (SVG/PDF/PPTX/TikZ) and publication data charts, orchestrated by Claw Orchestrator (clawo). Also lays out print-ready conference posters. Use when creating, refining, or auditing paper method/architecture/teaser figures, quantitative charts, or a conference poster.
---

# Agent2Figure — Compile Scientific Figures, Don't Predict Coordinates

Agent2Figure separates **semantic decisions** (what the figure shows and how elements relate, grounded in paper text) from **geometric solving** (glyph-exact box widths, alignment, boundary anchors, and obstacle-avoiding orthogonal routing).

Never hand-code raw SVG coordinates or guess box widths. Always author a coordinate-free **FigureSpec JSON** (or **ChartSpec JSON** for data plots) and let `a2f` compile, audit, and refine it.

**Setup**: `a2f` and `a2f-mcp` come from the npm package (`npm i -g @enderfga/agent2figure`), or from a checkout with `npm install && npm run build && npm link`. Run `a2f doctor` to see which features are ready (`a2f doctor --require pdf,pptx` exits 1 if one is not). `a2f explain <kind>` prints the fields of one node kind and `a2f schema --reference` the full FigureSpec and FigurePatch JSON Schemas with venues, palettes and authoring rules. Over MCP, `figure_schema` returns one part at a time: `guide` (default, about 3k tokens: rules, venues, palettes and every kind's fields in compact form), `spec`, `patch`, `kind:<name>` or `chart`.

---

## Diagrams, Architecture & Hybrid Teasers

### Option 1: Autonomous Multi-Engine Pipeline on `clawo` (Recommended)
Runs **Evidence Index → Semantic Planner (or `--explore` 3-skeleton fanout) → Deterministic Compiler → Runtime Geometry Contract → Cross-Family Cold Read & Harsh Review → Typed Spec Patch → Vector PDF of the best hard-passing round**:

```bash
a2f generate \
  --paper paper.tex \
  --caption "Overview of our method architecture..." \
  --out-dir ./fig1_run \
  --planner claude --reviewer agy \
  --venue neurips --palette showlab --density balanced \
  --max-rounds 4 --max-budget 3.0
```

- `--venue neurips|icml|cvpr|eccv|aaai|nature_1col|nature_2col|slides_16_9` sets the printed width and minimum font size (`--width-mm` overrides the width); `a2f init config` locks a paper- or institution-specific palette and venue in `a2f.config.json`.
- Needs a running Claw Orchestrator (`npm i -g @enderfga/claw-orchestrator`, `clawo serve &`).
- Add `--ref-image sketch.png` to compile a whiteboard sketch or reference figure directly into editable vectors.
- Add `--explore` to explore 3 parallel layout archetypes via `clawo fanout` and pick the strongest skeleton.
- Add `--interactive` to park once at a `clawo human_gate` after the first verified preview and steer `spec.json` via approval comments.
- Add `--hybrid-assets` to embed generated visual assets (`kind: "asset"`) inside the compiled vector skeleton; it needs `OPENAI_API_KEY` or `GEMINI_API_KEY`.

### Option 2: Interactive Spec → Watch → Patch Loop
For the main figure of a paper read `docs/method-figures.md` first: what to draw, ways to build it, and the order to work in. Look at `figure.squint.png`: with the labels blurred, the new part and the main line must still stand out. Trace every arrow of the finished picture against the paper, then run `a2f check-facts spec.json --paper main.tex`.

1. Bootstrap a template or paper theme: `a2f init minimal|pipeline|flow|hybrid|bio|config` (`minimal` also writes the JSON Schema for editor autocomplete)
2. Index paper evidence (follows recursive LaTeX `\input`/`\include`): `a2f index paper.tex --caption "..." --out evidence.json`
3. Write coordinate-free `spec.json` (`panel/row/col/grid/stack`, leaves `module/equation/trapezoid/flow_field/volume3d/graph/token_seq/trajectory/density/io/op/tensor/matrix/cells/text/code/chart_mini/asset/note/symbol` (`symbol` inlines an SVG file when no primitive fits), `provenance` links; never `x/y/width/height`). `a2f explain <kind>` lists a kind's fields. Math is inline TeX between `$…$`, and every TeX backslash is written twice in JSON: `"$\\beta$"`, not `"$\beta$"` (`\b` is a JSON escape). `meta.font` picks the bundled typeface (`carlito` default, `times`, `helvetica`). Repeated looks go in `styles` (applied with `class`) and repeated subtrees in `components` (placed with `use`); see `docs/figurespec.md`.
4. Live-preview & inspect with colorblind/grayscale/cold-read/X-Ray toggles and 1:1 print ruler: `a2f watch spec.json`
5. Compile, audit, and export SVG + PNG + selectable-text PDF + editable PPTX:
   - `a2f compile spec.json --out-dir ./out --pdf --trim --pptx --audit --strict --venue neurips [--resolve-assets]`
   - For a LaTeX paper add `--tikz`: it writes `figure.tikz` to `\input`, `a2f-tikz.sty` to copy beside the paper and load with `\usepackage{a2f-tikz}`, and `figure-standalone.tex` to compile the figure alone. TeX typesets its text and math. Never edit `figure.tikz`, which the next compile overwrites: change wording in the spec, and the font, colours, line styles or references from the paper with `\atfset{font=document}`, `\atfrecolor`, `\atfrestyle` and `\atfrelabel` (`docs/charts-and-exports.md`). `a2f watch spec.json --tikz --out-dir ./out` keeps it current.
   - Exit 0 means every requested file was written and, with `--strict`, the audit has no hard violation, every edge was drawn, no image asset is a placeholder and, with `--tikz`, no part of the figure was exported as an image; exit 1 lists what failed; exit 2 is a usage or input error.
   - Repair via typed `patch.json` (`a2f patch spec.json patch.json --compile-dir ./out --audit`; `a2f schema --patch` shows the operations) or natural-language steering through clawo (`a2f steer spec.json "..." --out-dir ./out`, or `a2f steer <generate-run-dir> "..."`).
6. Mark detail with `detailLevel`: `figure.cold.png` (what the cold reader sees) drops `L3` nodes with their edges (keeping the flow through them as a plain arrow), and drops sublabels, module lines, subtitles, edge labels and note items unless the node or edge is `L1`.
7. The SVG carries a generated description of the figure (`<desc>`); `a2f compile ... --alt` also writes it to `figure.alt.txt` for `\Description{...}`. It also embeds its spec: `a2f extract figure.svg -o spec.json` recovers it and `a2f verify figure.svg` recompiles it and checks the bytes match.

---

## Quantitative Data Charts
Render publication-style vector charts (`bar`, `grouped_bar`, `horizontal_bar`, `stacked_bar`, `line`, `ablation`, `scatter_pareto`, `heatmap`, `scaling_law`, and multi-panel `composite`) sharing the exact same palettes (`warm_diagram`, `semantic`, `nmi_pastel`, `austere`, `showlab`, or `a2f.config.json`) and bundled Carlito typography:

```bash
a2f chart chart.spec.json --out-dir ./out/chart --trim --strict
```

Writes PDF, SVG, PNG and a grayscale preview, and audits the SVG at its printed size. A ChartSpec is plain JSON: a `type` with its data (`labels`/`values`, `groups`/`series`, `x`/`series`, `points`, …) or `"type": "composite"` with `panels`; `a2f schema --chart` (MCP: `figure_schema` part `chart`) lists every field, and `a2f chart` reports a wrong field at its line and column before rendering.

---

## Conference Posters
Read `docs/poster.md` first (what makes a poster work, the PosterSpec, the working order), then:

```bash
a2f poster poster.json -o ./out --pdf --paper main.tex   # poster.svg, .png, .pdf at exact paper size; --pptx for an editable copy
```

Give one thing a quarter to a third of the page, the most telling example or the method figure, and cut the least useful sections to pay for it. Take every number from the paper; `--paper` looks each one up. Fix each `FAIL`, then look at the PNG and the PDF.

---

## Standalone Structural Auditor
```bash
a2f audit figure.svg --density --strict   # width and minimum font are read from an Agent2Figure SVG; --width-mm overrides
```

## Seven Non-Negotiable Rules
1. **One claim per figure**: every node earns its place in `meta.claim`; use `meta.density: "compact"` (or `a2f generate --density compact`) for tight columns.
2. **Panoramic proportions**: double-column method figures (`174 mm`) should flow horizontally left-to-right (`1.9–3.2:1` aspect ratio, the band the audit accepts), using airy `frame: "dashed"` panels, `divider: "dashed"` rows, `frameless: true` math primitives, and horizontal `trapezoid` funnels rather than tall boxed stacks.
3. **Print width is real size**: pick the venue (`--venue` or `meta.venue`), or set `meta.targetWidthMm` (`174` full-width, `84` single-column); the command line overrides the spec, the spec overrides `a2f.config.json`. Never ship unreadable tiny labels.
4. **Never outline text**: vector PDFs must keep selectable TrueType subsets (`pdffonts` shows 0 Type 3).
5. **One palette, color = role**: keep colors consistent across diagrams and data charts; the palette is `--palette`, else `meta.palette`, else `a2f.config.json`, whose `customPalette` colours apply only with its own palette. Use `emphasis: "solid"` sparingly for 1–2 hero trainable/encoder anchors; check `figure.gray.png`.
6. **Black ink, regular labels**: primary text and plain arrows are black, box labels are regular weight and only titles are bold; colour and dashes mark edge kinds that mean something. The audit's `gray_ink` and `bold_overuse` flag a figure that drifts from this.
7. **Hybrid when visuals matter**: use `kind: "asset"` for physical scenes/renders and rich vector primitives (`trapezoid`, `flow_field`, `trajectory`, `volume3d`, `graph`, `token_seq`, `density`) for arrows, architecture, and math.
