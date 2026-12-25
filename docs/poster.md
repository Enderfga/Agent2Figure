# Conference posters

`a2f poster poster.json --pdf` lays out one page of exact paper size from a **PosterSpec**: rows and
columns of text, figures and tables, with no coordinates. Text has a fixed size; figures and bar
charts grow or shrink until the page is full, and whatever does not fit is reported in millimetres.

```bash
a2f poster poster.json -o out --pdf          # poster.svg, poster.png (preview), poster.pdf (print)
a2f poster poster.json --paper main.tex      # also looks up every number in the paper
a2f poster poster.json --strict --json       # exit 1 when a print check fails
a2f poster poster.json --pptx                # an editable PowerPoint page
```

A complete example is [`examples/poster`](../examples/poster/agent2figure.poster.json). PDF figures need poppler (`pdftocairo`).

## What a conference poster is

A guided tour of one paper that its author stands next to. A visitor should be able to read off the
problem, the idea, how it works, how well it works against what, and what it looks like, in order.

- The **paper title** is the largest text, at the top with authors, affiliations and logos. A slogan never replaces it.
- **Five to eight numbered or titled sections** that follow the paper's own story: problem, method, setup if it matters, results, examples or analysis, takeaways.
- **The paper's own figures carry it.** Show the method figure large, real examples, and the main result as a chart or a trimmed table. Every figure or table has a sentence beside it saying what to see.
- **One thing is much bigger than the rest**: a single telling example, or the method figure, takes a quarter to a third of the page, placed in the middle or at the top of the wide column, with its few words set large. Sections of equal size and equal type read as a report. Pay for it by cutting the least useful sections, not by shrinking everything. It need not be a figure: one question with two answers, or two numbers at 200 pt or more with a label each, works when it lets a stranger get the point without any notation. Check a photo first: at 90 dpi it can be at most `pixels / 90 x 25.4` mm wide.
- Section titles say the finding ("The middle takes more layers"), not the topic ("Analysis").
- Short bullets, not paragraphs: about 400 to 700 words in all. Never paste the abstract.
- **Color marks meaning**: one color for our method everywhere, one for the problem or the baseline, a highlighter for the few phrases to remember. Do not color at random.
- Numbers, names and claims come from the paper. Do not round, merge or invent any. Say what a metric is and whether higher is better.
- Leave out anything you do not have (logos, QR targets) instead of drawing a stand-in.

## Working order

1. Read the whole paper and open every figure file. List the candidates: which figures explain the idea, show results, or show examples, and at what size their labels read.
2. Write the story as section titles with one sentence each. Decide what is largest after the title: usually the method figure or the most telling example.
3. Write `poster.json`. Give related material to the same column, and put figures in the wide column.
4. Compile and **look at the PNG and at the PDF**, whole and in crops; the PDF is what prints. Fix every `FAIL`. On `overflow` cut words or a block; on `underfill` try `"widths": "balance"`, move a block, or shorten the neighbouring column, which sets the height. Do not shrink text below the sizes given here to make room.
5. Look at it small, as from across a hall (`--preview-px 400`): the title and the one big thing should still be clear. If everything is equally gray, enlarge one and cut others.
6. Run it with `--paper main.tex`: a number marked `MISSING` is not in the paper. Then check that each number stands beside the right thing, and that the order of reading is clear.

## The spec

```json
{
  "kind": "poster",
  "meta": { "title": "…", "claim": "one sentence for the file's description" },
  "page": { "widthMm": 841, "heightMm": 1189, "marginMm": 26, "gapMm": 11 },
  "colors": { "ink": "#1D2430", "ours": "#17756B", "bad": "#A3301C", "tint": "#E3F1EE" },
  "type": { "title": { "pt": 72, "bold": true, "lineHeight": 1.08, "balance": true } },
  "root": { "kind": "col", "children": [] }
}
```

`colors` names hex values used anywhere a color is expected; `background`, `ink`, `muted`, `mark` (the
highlighter) and `accent` exist already. `meta.font` is `carlito` (default), `times` or `helvetica`. Without a `page` the sheet is A0 portrait with a 28 mm margin and 14 mm gaps. `type` adds or replaces text styles
(`{pt, bold?, italic?, lineHeight?, balance?, growTo?, digits?}`; `growTo` lets text enlarge up to that size to fill spare height, `digits` drops the empty space under big numbers); the defaults for A0 are `title` 96, `authors` 38,
`heading` 54, `lead` 42, `body` 32, `caption` 26 and `small` 24. A dense A0 poster reads well with title 70 to 80,
heading 46, body 30, tables 29, small 26.

For 48 x 36 in landscape, use three columns (or a wide middle one), title about 100, heading 46, body 29.

Text takes `$math$`, `**bold**`, `==highlight==`, `{color|colored text}`, `x^{1}` and `\n`; they nest (`{ours|**0.92**}`). A marker needs text right after it and a closing one, so `a == b` stays as written; `\*`, `\=`, `\{` and `\$` are the characters themselves. Repeated spaces collapse, so separate authors with commas or `·`, as in `Ann Lee^{1,*} · Bo Chen^{2}`. File paths are relative to the spec. Give a block an `id` to see it named in messages.

| kind | fields |
|---|---|
| `row` | `children`, `gapMm`, `widths`: weights such as `[1, 2]`, exact ones such as `["60mm", 1]`, `"balance"` (2 or 3 columns get the split at which they need the same height) or `"justify"` (figures without captions, of any shape, at one height); `align`: `top`, `middle`, `bottom` |
| `col` | `children`, `gapMm`, `padMm` (`n`, `[v, h]` or `[t, r, b, l]`), `fill`, `ink`, `stroke`, `strokeMm`, `dashed`, `radiusMm`, `bar: {side, color, mm}`, `bleed` (fill runs to the paper edge; its content keeps the page margin, so add no horizontal `padMm`), `justify`: `top`, `middle`, `spread` |
| `heading` | `text`, `number`, `style` (a larger one for the main section), `color`, `discColor`, `rule` (color of the line under it) |
| `text` | `text`, `style`, `align`, `color`, `strongColor` (color of bold spans) |
| `bullets` | `items` (at most 8), `marker`: `square`, `dash`, `number`; `markerColor`, `strongColor`, `style` |
| `figure` | `src` (SVG, PDF, PNG, JPEG, WebP, or a FigureSpec `.json`), `crop: [left, top, right, bottom]` as fractions, `caption`, `captionAlign`, `captionStyle`, `captionColor`, `minScale` (0.2 to 1, default 0.75: how far the page may shrink it), `maxHeightMm`, `align`, `mat` and `matPadMm` (ground behind it), `thumbnail: true` when it is shown for its look and its labels need not read |
| `table` | `columns`, `rows` (strings), `highlight` (row numbers from 0), `highlightFill`, `highlightColor`, `shade: [{column, fill}]`, `groups: [{label, from, to}]` (labels over spans of columns), `rowLines`, `ruleColor`, `align`, `style` |
| `bars` | `series: [{name, color}]`, `rows: [{label, values, color}]` (`color` picks out one row), `emphasis` (the series with bold values, default the last), `legend`, `decimals`, `max`, `reference: {value, label}` |
| `lines` | `series: [{name, color, points: [[x, y], …], error, dashed, scatter}]`, `xLabel`, `yLabel`, `xRange`, `yRange`, `logX`, `xTicks: [{at, label}]`, `shape` (least and most height over width). Each line is named at its end, so there is no legend. Take the points from the paper's tables or data files; never read them off a plot by eye |
| `qr` | `data` (up to about 200 bytes), `sizeMm` (20 or more), `color`, `align` |
| `rule` | `color`, `thicknessMm`, `widthMm` |

Wrap each section in its own `col` with a small `gapMm`: spare height goes between sections, and a heading stays with its text. Neighbouring headings line up when each fits on one line.

Every node also takes `id` and `heightMm` (an exact height). A table cell or a bar holds one value; crop a
multi-panel figure to the panel you need instead of shrinking the whole.

A header, a big example beside the story, and a closing band:

```json
{ "kind": "col", "children": [
  { "kind": "col", "fill": "ours", "ink": "#FFFFFF", "bleed": true, "padMm": [6, 0], "children": [
    { "kind": "text", "style": "title", "text": "Paper Title" },
    { "kind": "text", "style": "authors", "text": "Ann Lee^{1,*} · Bo Chen^{2}" } ] },
  { "kind": "row", "widths": [1, 1.9], "gapMm": 18, "children": [
    { "kind": "col", "gapMm": 8, "children": [
      { "kind": "heading", "number": "1", "text": "What goes wrong today", "rule": "ink" },
      { "kind": "bullets", "items": ["**Point** in a few words"] } ] },
    { "kind": "col", "gapMm": 8, "children": [
      { "kind": "heading", "number": "2", "text": "Our idea in one example", "rule": "ink" },
      { "kind": "figure", "src": "example.pdf" } ] } ] },
  { "kind": "row", "widths": ["60mm", 1], "align": "middle", "children": [
    { "kind": "qr", "data": "https://…", "sizeMm": 60 },
    { "kind": "text", "style": "lead", "text": "Takeaway" } ] } ] }
```

A figure from the paper that is too small or low in resolution can be rebuilt from `row`, `col` and `text` as a
panel of filled boxes, or, when it needs arrows, as a FigureSpec `.json` used as `src`.

## Print checks

`FAIL`: content taller than the page, more than 40 mm left empty in a column, a word or table wider than its column, text under
24 pt or figure labels under 11 pt (at A0), contrast under 4.5 (3 for text of 48 pt or more), a picture under 90 dpi, a set height or width that the content does not fit. Warnings are the same limits less far
off. `nothing_dominates` warns when four or more headed sections are all of
similar size. Pictures inside a PDF get a
warning when they are not sharp; pictures inside an SVG are not checked. Passing means the poster prints; it does not mean it is good.
