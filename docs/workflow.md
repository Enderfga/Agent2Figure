# Multi-Engine Workflow on Claw Orchestrator

`a2f generate` runs a durable workflow on a local [Claw Orchestrator](https://github.com/Enderfga/claw-orchestrator) (`clawo`) server. Install and start it once:

```bash
npm i -g @enderfga/claw-orchestrator
clawo serve &
a2f doctor --require generate   # exits 1 if the server is not reachable
```

The workflow runs these steps:

1. **Evidence indexing**: deterministically extracts sections, sentences, equations and figure captions from `.tex` (following `\input`/`\include`, reading only the document body, with simple `\newcommand` macros expanded), `.md`, `.txt`, or `.pdf` (via `pdftotext`).
2. **Semantic planning**: a planner agent writes a coordinate-free `spec.json`. With `--explore`, a `clawo fanout` writes three layout archetypes in parallel and a selector keeps the strongest.
3. **Geometry verification**: a `clawo` acceptance contract compiles `spec.json` with `a2f compile --audit --strict` at the run's printed width and venue (overlap, boundary attachment, alignment, orthogonality, crossings, minimum printed font size, density, unresolved image assets). Agents cannot edit or skip this check.
4. **Cross-family fresh-session review**: a reviewer on a different model family first reads the cold-read preview (`figure.cold.png`, described below) with no caption or paper, then grades the full render (`figure.png`, `figure.gray.png`) against the spec and caption.
5. **Typed patch loop and rollback**: if defects remain, the patcher applies typed JSON patch operations and recompiles. Every round is snapshotted under `rounds/round_k/` with `run-report.json`, and `restore-best` restores the highest-scoring hard-passing round before the final vector PDF is exported.

## Common Options

```bash
a2f generate \
  --paper paper.tex \
  --caption "Overview of our method architecture." \
  --out-dir ./fig1_run \
  --planner claude --reviewer agy \
  --venue neurips --palette showlab --density balanced \
  --max-rounds 4 --max-budget 3.0 \
  --explore --interactive
```

| Flag | Effect |
|---|---|
| `--venue <preset>` | Printed width and minimum font size (`neurips` 140 mm, `icml` 171 mm, `cvpr` 174 mm, `eccv` 122 mm, `aaai` 177 mm, `nature_1col` 89 mm, `nature_2col` 183 mm, `slides_16_9` 254 mm); passed to every compile in the run |
| `--width-mm <mm>` | Printed width (50–260 mm); overrides the venue's width |
| `--planner`, `--reviewer` | Engines on `clawo`: `claude`, `codex`, `agy`, `grok`, `opencode` |
| `--ref-image <file>` | Whiteboard photo, hand sketch, or reference figure for sketch-to-vector synthesis |
| `--explore` | Parallel `clawo fanout` over 3 layout archetypes before picking one to refine |
| `--interactive` | Pauses once at a `clawo human_gate` after the first verified preview; approval `--comment` steers `spec.json` |
| `--hybrid-assets` | Allows `kind: "asset"` images generated through OpenAI or Gemini (needs an API key; see below) |
| `--max-budget <usd>` | Spend cap enforced across all workflow turns by `clawo` |
| `--skip-visual-review` | Gates only on deterministic compilation and the structural audit |
| `--dry-run` | Prints the workflow without starting it |

Palette and density default to `a2f.config.json` (searched upward from the run directory), then `showlab` and `balanced`. Agents and checks call the CLI through the `node` entry on your `PATH` (and `a2f` when it is installed globally), so a run that resumes after a Node upgrade still finds it.

## Steering an Existing Figure

`a2f steer` applies one natural-language request as a typed patch through one `clawo` agent turn. The target is a `generate` run directory (it reads `spec.json` and recompiles into `out/`, then snapshots the round) or any FigureSpec file:

```bash
a2f steer ./fig1_run "switch to the Show Lab palette and compact density"
a2f steer figure.spec.json "move the loss arrow below the decoder" --out-dir out/fig
```

The printed width comes from the spec, its venue or `a2f.config.json`; pass `--venue` or `--width-mm` to change it.

## The Cold-Read Preview

`figure.cold.png` shows the figure as a first-time reader skims it. Before laying it out again, the compiler removes:

- nodes marked `detailLevel: "L3"`, with everything inside them, and every edge that touches them (so no arrow points at nothing); the flow through them stays: a node that led into a removed node gets a plain arrow to each node the removed ones led on to (Encoder → Debug probe → Decoder reads Encoder → Decoder);
- containers left without children;
- secondary text: leaf `sublabel`s, module `lines`, container `subtitle`s, edge `label`s and note `items`, except on nodes and edges marked `detailLevel: "L1"`.

Mark the nodes and labels a reader must see at a glance as `L1`, and fine detail as `L3`.

## Hybrid Visual Assets

Set `OPENAI_API_KEY` (default model `gpt-image-1`, override via `OPENAI_IMAGE_MODEL` and optional `OPENAI_BASE_URL`) or `GEMINI_API_KEY` / `GOOGLE_API_KEY` (default model `gemini-2.5-flash-image`, override via `GEMINI_IMAGE_MODEL` and optional `GEMINI_BASE_URL`), then pass `--resolve-assets` to `compile` or `--hybrid-assets` to `generate`.

- Generated images are cropped to the node's declared `aspect`, content-hashed and cached under `<out-dir>/.assets/`. Later compiles, `patch --compile-dir` and `watch` reuse the cache without `--resolve-assets` and without calling an API (`watch --out-dir <dir>` looks in the cache of a compile that used `--out-dir`, then next to the spec).
- An asset `src` may name a local image file, an http(s) URL or a data URI. A local file is used only when it is a regular file (not a directory, FIFO or device) of at most 32 MB whose bytes are a PNG, JPEG, WebP, GIF or SVG image, and a raster of at most 50 megapixels; the file type comes from its bytes, not its extension.
- A data URI passes the same checks as a local file (at most 32 MB of data, the bytes a PNG, JPEG, WebP, GIF or SVG image whatever type the URI names, a raster of at most 50 megapixels) and is embedded as base64 labelled with the type its bytes have; one that fails is drawn as the placeholder, and the compile warning says why.
- An http(s) image is downloaded when the figure is compiled (`compile`, `patch --compile-dir`, `watch`), not by the exporters: the download has 15 seconds to finish, may be at most 32 MB, must be sent with an `image/*` content type and pass the same checks as a local file. It is kept in `<out-dir>/.assets/` and reused by later compiles; delete the cached `remote_*` file to download it again.
- An asset with no image renders as a `[visual asset]` placeholder, and so does one whose file or download is refused; the warning names the reason. `compile` warns for each one, `--strict` fails on them, and `--resolve-assets` exits 1 when it cannot generate an image (for example without a key). `generate --hybrid-assets` refuses to start without a key.
- Generated images are not part of the repository, so the same spec compiled on another machine generates its own images.

Run `a2f doctor` to check every runtime dependency.
