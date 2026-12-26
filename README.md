<p align="center"><img src="assets/gallery/hero-world-policy.png" width="100%"/></p>

<h1 align="center">Agent2Figure: Evidence-Grounded Scientific Figure Generation via Geometry Compilation to Editable Vectors</h1>

<p align="center">
  📄 <a href="https://arxiv.org/abs/2612.02439">Paper</a> •
  🌐 <a href="https://enderfga.cn/Agent2Figure">Project Page</a> •
  💻 <a href="https://github.com/Enderfga/Agent2Figure">Code</a> •
  🚀 <a href="https://github.com/Enderfga/claw-orchestrator">Claw Orchestrator</a> •
  📚 <a href="#citation">Citation</a>
</p>

**Agent2Figure** turns paper text, a target caption, or a declarative FigureSpec (architecture diagrams, pipelines, hybrid visual scenes, and quantitative data charts) into editable vector SVG, selectable-text PDF, native PowerPoint, and LaTeX/TikZ figures. It runs on [**Claw Orchestrator**](https://github.com/Enderfga/claw-orchestrator) (`clawo`) by separating semantic planning from deterministic geometry compilation and repairing residual issues at the specification level.

## News

- **[2026-12]** New: `a2f poster` lays out a print-ready conference poster at exact paper size ([guide](docs/poster.md)).
- **[2026-12]** Agent2Figure is accepted to AAAI 2027. Paper preprint and open-source release on Claw Orchestrator.
- **[2026-09]** Our earlier coordinate-free layout recipe, *Declare, Compile, Look*, was presented as an oral at the ECCV 2026 Multimodal Digital Agents Workshop.

## Highlights

- 🧩 **Coordinate-free FigureSpec**: language models declare typed elements, relations, grouping constraints, and paper provenance while raw coordinates are rejected at schema time.
- 📐 **Deterministic geometry compiler**: text measured with the bundled fonts' own glyph metrics, hierarchical constraint layout, port spreading, and orthogonal obstacle-avoiding routing place every box and connector; an independent SVG auditor checks the result and reports any residual overlap or misalignment.
- 🖼️ **Hybrid visual-vector figures**: embed photorealistic or stylized image assets inside a compiled vector skeleton so visuals stay rich while boxes, math, and arrows remain editable.
- 🔍 **Cross-family runtime verification**: `clawo` enforces deterministic SVG and print-scale checks alongside fresh-session cold reads and visual reviews on a separate model family, rolling back to the best round automatically.
- 📦 **Camera-ready vector exports**: instant browser-free PNG previews, searchable TrueType vector PDFs with zero Type 3 fonts, data charts, native editable PPTX files for co-authors, and LaTeX code (`--tikz`) that a paper can `\input`, set in its own font, relabel and restyle.
- 🔢 **Numbers checked against the paper**: `a2f check-facts` lists every number and technical name in a figure, chart or poster that the paper does not contain.
- 🪧 **Conference posters**: `a2f poster` fills an A0 or 48 x 36 in page from a PosterSpec with no coordinates, keeps your figures vector, and reports text, contrast or image resolution that will not print well.

## Gallery

All figures below come straight from Agent2Figure, with no hand-edited coordinates. The hero, video world model, ligand design and data chart are compiled from the specs in [`examples/`](examples); the LaTeX-to-figure result is the FigureSpec a `clawo` run wrote, recompiled without edits in the showlab palette. Math in labels and equation cards is typeset TeX. The hero and the ligand design embed images generated from the prompts in their specs; without an image API key a fresh clone compiles those nodes as placeholders and says so.

| Causal Video World Model (Pure Vector) | Structure-Guided Ligand Design (Hybrid Bio-AI) |
|:---:|:---:|
| <img src="assets/gallery/video-world-model.png" width="100%"> | <img src="assets/gallery/bio-protein-design.png" width="100%"> |
| **Autonomous LaTeX to Figure (`clawo` Claude + Gemini)** | **Multi-Panel Data Chart (Paper Tables 2 & 4)** |
| <img src="assets/gallery/live-e2e-round2.png" width="100%"> | <img src="assets/gallery/multipanel-eval.png" width="100%"> |

**Conference poster** (`a2f poster`, from [`examples/poster`](examples/poster/agent2figure.poster.json)):

<p align="center"><img src="assets/gallery/poster.png" width="62%"></p>

More examples and paper comparisons are on the [project page](https://enderfga.cn/Agent2Figure).

## Quick Start

```bash
npm i -g @enderfga/agent2figure   # the a2f and a2f-mcp commands
a2f doctor                        # checks the dependencies below and says which features are ready
```

From a clone instead: `npm install && npm run build && npm link` (or run `node dist/bin/cli.js` with the same arguments).

| Needed for | Dependency |
|---|---|
| Everything | Node.js 22 or newer |
| Vector PDF (`--pdf`) | Google Chrome or Chromium (or `A2F_CHROME_BIN` pointing at one) |
| PowerPoint (`--pptx`) | Python 3; Pillow when the figure embeds raster images |
| LaTeX code (`--tikz`) | None to export (`a2f doctor` does not look for TeX); a TeX installation with TikZ to typeset it |
| Data charts (`a2f chart`) | Python 3 with matplotlib and numpy |
| PDF trimming (`--trim`) | Ghostscript and the Python package pikepdf |
| Indexing PDF papers, PDF figures on a poster | poppler (`pdftotext`, `pdftocairo`) |
| Multi-agent workflow (`a2f generate`) | Claw Orchestrator: `npm i -g @enderfga/claw-orchestrator`, then `clawo serve &` |
| Generated image assets | `OPENAI_API_KEY`, or `GEMINI_API_KEY` / `GOOGLE_API_KEY` |

`a2f doctor --require pdf,pptx` exits 1 if a dependency of those features is missing.

Start from an example FigureSpec, then compile, audit, and preview it into SVG, 2× PNGs, PDF, and editable PPTX:

```bash
a2f init flow -o fig.spec.json   # the video world model example (examples/video-world-model.spec.json)
a2f compile fig.spec.json --out-dir out/demo --pdf --pptx --audit --strict --venue neurips

# Live-reloading local workbench (color, grayscale, colorblind, cold-read, X-Ray, 1:1 print ruler)
a2f watch fig.spec.json

# LaTeX code to \input in a paper: figure.tikz, figure-standalone.tex and the style file a2f-tikz.sty
a2f compile fig.spec.json --out-dir out/demo --tikz
```

The first `compile` writes `out/demo/figure.svg`, `figure.png`, `figure.gray.png`, `figure.cold.png`, `figure.squint.png` (blurred, to see what stands out), `figure.pdf`, `figure.pptx` and `audit.json`. The figure is laid out and audited at its printed width: `--width-mm` first, then `--venue`, then the spec's `meta.targetWidthMm` and `meta.venue`, then `a2f.config.json`, then 174 mm. `compile` exits 1 when a requested export fails and, with `--strict`, when the audit finds a hard violation, the router could not draw an edge, an image asset is still a placeholder, or (with `--tikz`) a part of the figure was exported as an image; bad options or unreadable files exit 2.

Check that a figure shows no number the paper does not have:

```bash
a2f check-facts fig.spec.json --paper paper/main.tex   # add --all to see the line each one was found on
```

Lay out a poster from the example, then point your coding agent at [docs/poster.md](docs/poster.md) and your paper:

```bash
a2f poster examples/poster/agent2figure.poster.json -o out/poster --pdf
```

Initialize a paper- or institution-specific theme (`a2f.config.json`) and run the full multi-engine pipeline from a paper file (with optional whiteboard/sketch `--ref-image`) on a local `clawo` server:

```bash
a2f init config
a2f generate --paper paper.tex \
  --caption "Overview of our method architecture." \
  --out-dir out/fig1 --planner claude --reviewer agy --venue neurips --max-rounds 4 --max-budget 3.0
```

> **Best results in practice**: we strongly recommend combining three steps instead of running fully hands-off generation: (1) pair the compiler with **high-quality visual references or generated image assets** (`--hybrid-assets`, which needs an image API key), (2) use **human-in-the-loop steering** (`--interactive`) to confirm the initial skeleton and layout direction before multi-round visual refinement, and (3) **pre-specify a paper-specific or institution-specific color palette and visual motif** upfront so figures stay cohesive with your paper and do not fall into a generic look.

- 🖍️ **Method figures: what to draw, ways to build one, and how to check it** ([guide](docs/method-figures.md)).
- 🧩 **FigureSpec schema, patching and implementation notes** ([guide](docs/figurespec.md)).
- 🔁 **Multi-engine `clawo` workflow, `--explore` fan-out and hybrid assets** ([guide](docs/workflow.md)).
- 📊 **Standalone SVG audit, data charts, PPTX and PDF trimming** ([guide](docs/charts-and-exports.md)).
- 📝 **LaTeX/TikZ export: fonts, references, colours and line styles from the paper** ([guide](docs/charts-and-exports.md#latex--tikz-export)).
- 🪧 **Conference posters: what makes one work, the PosterSpec and the print checks** ([guide](docs/poster.md)).
- 🛠️ **Agent Skill for Claude Code, Codex, Cursor and Antigravity** ([skill](skills/agent2figure/SKILL.md)).

## Ways to run

| | For | Start here |
|---|---|---|
| **CLI compiler, watch & auditor** | Deterministic compilation, live `a2f watch` workbench, hybrid assets and SVG audits | `a2f compile` / `a2f watch` above |
| **Claw Orchestrator workflow** | End-to-end paper (or `--ref-image` sketch) to vector figure with cross-family visual review | `a2f generate` ([guide](docs/workflow.md)) |
| **MCP server (`a2f-mcp`)** | Schema, validate, compile, audit, patch, chart, PPTX and generate tools for any MCP host | [`docs/charts-and-exports.md`](docs/charts-and-exports.md#mcp-server-and-agent-skill) |
| **Agent Skill** | Dropping Agent2Figure straight into a coding agent | [`skills/agent2figure/SKILL.md`](skills/agent2figure/SKILL.md) |
| **Data charts & PPTX** | Quantitative matplotlib plots and native editable PowerPoint export | [`docs/charts-and-exports.md`](docs/charts-and-exports.md) |

## Citation

```bibtex
@misc{fang2026agent2figure,
  title         = {Agent2Figure: Evidence-Grounded Scientific Figure Generation via Geometry Compilation to Editable Vectors},
  author        = {Fang, Guian and Liu, Mengsha and Shou, Mike Zheng},
  year          = {2026},
  eprint        = {2612.02439},
  archivePrefix = {arXiv},
  primaryClass  = {cs.CV}
}
```

<details>
<summary><b>Workshop version (ECCV 2026 Multimodal Digital Agents Workshop, Oral)</b></summary>

The coordinate-free layout recipe at the core of Agent2Figure was presented as an oral at the ECCV 2026 Multimodal Digital Agents Workshop, under the title *Declare, Compile, Look: Coordinate-Free Layout Generation with Vision-in-the-Loop Repair*.

```bibtex
@inproceedings{fang2026declare,
  title     = {Declare, Compile, Look: Coordinate-Free Layout Generation with Vision-in-the-Loop Repair},
  author    = {Fang, Guian and Liu, Mengsha and Shou, Mike Zheng},
  booktitle = {ECCV 2026 Multimodal Digital Agents Workshop},
  year      = {2026},
  url       = {https://openreview.net/forum?id=Romd50Ce0w}
}
```

</details>

## Acknowledgement

Agent2Figure runs on [Claw Orchestrator](https://github.com/Enderfga/claw-orchestrator) and bundles the OFL [Carlito](https://fonts.google.com/specimen/Carlito) font family for deterministic glyph metrics. Our data-chart styling and QA workflow are adapted from [nature-skills (`nature-figure`)](https://github.com/Yuan1z0825/nature-skills/tree/main/skills/nature-figure) and its upstream [figures4papers](https://github.com/ChenLiu-1996/figures4papers) conventions. The default diagram style (black text and arrows, regular-weight box labels), the round-number chart ticks, and the `gray_ink` and `bold_overuse` audit checks follow Zhuang Liu's [Figure & Table Guide](https://github.com/zlab-princeton-internal/figure-guide). We will keep refining this repository continuously with lessons learned from day-to-day paper writing.

## License

Code: [MIT](LICENSE). Bundled fonts: Carlito and Liberation Serif / Sans (SIL Open Font License 1.1), DejaVu Sans Mono and the A2F Symbols subset of DejaVu Sans (Bitstream Vera / DejaVu License); license texts are in `assets/fonts/licenses/`. TeX math is typeset with [MathJax](https://www.mathjax.org/) (Apache-2.0).
