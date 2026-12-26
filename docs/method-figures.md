# Method figures

How to draw the main figure of a paper with `a2f compile`. For the fields of the spec see
[figurespec.md](figurespec.md); this page is about what to draw.

## What a method figure is

The one picture a reader studies to understand how the method works, often before the text. After half a minute
they should be able to say what goes in, what is new, and what comes out.

- **Draw what flows, not only what processes it.** Boxes with module names joined by arrows say little. Between them show the thing itself: the image, the sentence, the trajectory, the tokens, and how it differs after each step.
- **Real material from the paper.** Photos, renders and examples come from the paper's own figure files (`asset` with `aspect: "natural"` and `crop`). A worked example uses the paper's words and its symbols ($x_t$, $z$, $\pi_\theta$).
- **Never make up a number.** No invented scores, coordinates, ids, weights or probabilities, not even as an illustration: readers check them, and they look like results. Where the paper gives no value, use its symbol, a shaded cell or a sketch.
- **Draw the verbs.** List what the method does to its data: mask, average, crop, align, select, share. The one or two that make it new are drawn as actions: which cells are blocked, which two arrows the third lies between, what is cut out and where it goes. A box that says "structured attention mask" or "adaptive fusion" shows a name, not the method.
- **One thing stands out: what is new.** It gets the most room and the one strong color. Parts every reader knows (a standard encoder, a tokenizer) are small and plain.
- **Every connection in the text is in the drawing**, and no other. This is where generated figures fail most: an input stands beside the network with no arrow into it, a skip or a second input is left out, two different things (weights once, features at every step) share one arrow. What is frozen, trained, shared or only used in training is marked.
- **An example is the paper's own and does what the method does.** Do not pair an input with an output the paper got another way, and say what a table's numbers are for.
- **Color follows the data.** One kind of data keeps its color through the whole figure. Do not color boxes for variety.
- **Wide and low**: for a two-column figure (174 mm) 2 to 3.2 times as wide as high and at most about 90 words; on a 122 to 140 mm page 1.5 to 2.4 times; in one column (84 to 88 mm) 1.2 to 2 times, with at most five small boxes in a row and operations written on the arrows. Labels are nouns of one to four words; the caption explains.
- A step repeated for every item is drawn once, with "for each".

## Ways to build it

Pick one that fits before drawing:

- **One real example, start to finish**: the reader follows one input through the method. Best when the states in between can be looked at.
- **The same drawing twice**, before and after: when the method changes one part of something known. Everything else stays identical.
- **One step up close**, with the rest of the system in a line of text: when the contribution is one operation.
- **The pipeline, with its new part enlarged**: when several parts work together. Three to five parts, not one panel per section. Join the small box and its enlargement with an edge of `"kind": "zoom"`.
- **A loop with a critic**: when something checks the work and sends it back. The critic stands in the middle, each loop on its own side; solid lines carry the work, dashed lines the critique, and every outcome (accept, revise, reject) has its own line to where it leads.
- **Paths in a space**: when the point is how something moves (sampling, editing, optimization). Draw the space yourself as an SVG for `symbol`, one per case with the same start, goal and scale, so that only the path differs. Set its `viewBox` to the printed size in mm: 7 pt text is then 2.5 units high.
- **Unrolled over time**: draw one step in full; the others are small copies that show only what is carried from step to step, and that thing visibly changes.

## Working order

1. Read the method section, the introduction and the captions. List the parts, and for each: what it receives, what it returns, whether it is trained. This list is what you check the drawing against.
2. Open every figure file of the paper that shows data or examples (not its method figure, if you are asked to draw that one anew). Note which pictures you can use and crop. Where the paper has no picture of a state in between, draw a plain sketch in the colors of the data that no one can take for a result, and say in your report that it is one. Never make a picture that looks like real output.
3. Say in one sentence what a reader must take away, and choose one way to build it. Decide what is large.
4. Write the spec. `a2f explain <kind>` prints the fields of one kind; `a2f schema --reference` everything. Compile: `a2f compile fig.json -o out --audit --pdf`.
5. **Look at `figure.png`**, whole and at the size it prints. Then check:
   - **Trace it like a stranger.** Read the figure alone and write down, part by part, what it says goes in and comes out. Then hold that against your list from step 1 and against the text. A warning `no arrow reaches or leaves …` names a part you forgot to connect. If you can, have someone else do this who has not seen your list.
   - `a2f check-facts fig.json --paper main.tex`: every number and name must be in the paper.
   - Open `figure.squint.png`, the figure blurred until its labels are gone. Can you still see where it starts, where it leads and what matters most? Is the thing that stands out the new part, and is it a drawing rather than a box of words? If everything weighs the same, the figure is not done.
   - Is there empty space, a long detour of an arrow, text smaller than 7 pt?
6. Where the text leaves a detail to the figure you are replacing ("the mask in Figure 2"), name it in the drawing, do not guess it, and ask the authors. Check that the caption still fits: words such as "top" and "left", colors, panel letters.
7. Improve it by taking away, or by replacing a box with the thing it stands for. If a change adds words, take others out.

## Useful pieces

| To show | Use |
|---|---|
| a photo, render or plot from the paper | `asset` with `src`, `"aspect": "natural"`, `crop`, `widthMm`, `"frameless": true` for a bare picture |
| a point, a region or a name on a picture | its `marks` (`at` in fractions; `shape` is `dot`, `ring` or `box`; `size` is `[width, height]`; also `label`, `labelSide`, `role`) and `tag`; use the colors of the things they stand for |
| a sentence, a sequence, a small table with real contents | `cells` (`"style": "tokens"` for separate cells; `mark`: `focus`, `masked`, `empty`, `strike`; `spans` name runs of cells) |
| part of a picture, enlarged beside it | an edge with `"kind": "zoom"` and `fromMark`, the `id` of a `box` mark |
| which tokens attend to which | `cells` with `rowLabels` (query) and `colLabels` (key), blocked cells marked `empty` |
| features, latents, a feature map | `tensor`, `volume3d`, `token_seq` |
| a known network | `module`, or `trapezoid` for an encoder or decoder |
| the operation between two states | the label of the edge between them |
| before and after | `variants`: one `base`, and `cases` that change parts of it |
| words without a box | `text` |
| your own drawing | `symbol` (an SVG file) with `widthMm` |
| something done per item or per layer | `repeat` on a panel (`"× N"`) |

A picture in a paper's PDF can be taken out with `pdfimages -png file.pdf out` (the embedded photos) or
`pdftoppm -r 300 -png file.pdf out` (the page as drawn). `pdfimages` writes the transparency of a picture as a second, gray
picture of the same size; combine the two, or take the page as drawn. 200 dpi at the printed size is enough.

Two stacked stages line up when the parts that match carry the same `peer` name; it gives boxes and pictures the same width and height, so do not use it for parts that should only stand level. An arrow that takes a long way round
(`connector_detour`) usually meets a panel title or the label under a picture: put the label on top (`labelSide`),
shorten the title or move it (`"titleAlign": "end"`), or set `fromSide` and `toSide`. Edges go to whole nodes; to point at one cell, make it a node of its own.

`"palette": "vivid"` gives clear colors for data; `showlab` and `semantic` are quieter; `focus` is gray with one accent.
