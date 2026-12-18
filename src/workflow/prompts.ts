import { ICON_KINDS } from '../spec/lint.js';
import {
  CONTAINER_KIND_ORDER,
  type FieldInfo,
  KIND_DOCS,
  constraintFields,
  edgeFields,
  evidenceFields,
  kindFields,
  legendFields,
  metaFields,
  nodeKinds,
  sharedFieldTypes,
} from '../spec/reference.js';
import { EvidenceUnit } from '../spec/schema.js';

/** Usage notes per kind for the planner, after the field list generated from the schema. */
const KIND_HINTS: Record<string, string> = {
  panel: 'prefer frame:"dashed", or frame:"none" with divider:"dashed", over heavy nested boxes',
  stack: 'e.g. repeat:"×N" for N encoder layers',
  module: 'use emphasis:"solid" sparingly on 1–2 hero trainable/teacher blocks for crisp hierarchy',
  op: 'symbol is any short text; + × ⊕ ⊗ ⊙ · draw as vector glyphs',
  trapezoid: 'for encoders, VAEs and decoders; it always flows horizontally through its wide and narrow faces',
  flow_field: 'with velocity or MeanFlow chord vectors',
  trajectory: 'for action chunks and teacher–student trajectory matching',
  density: 'for priors, posteriors and energy distributions',
  equation: 'prefer it over code for objectives and update rules',
  symbol: 'only when no primitive fits; src is a path relative to the spec',
};

/** Fields every node kind shares; the guide lists them once instead of on every kind. */
const SHARED_NODE_FIELDS = new Set(['id', 'kind', 'role', 'icon', 'detailLevel', 'provenance']);
const SHARED_CONTAINER_FIELDS = new Set([...SHARED_NODE_FIELDS, 'title', 'subtitle', 'badge', 'stepTag', 'gap', 'align', 'frame', 'repeat', 'children']);

function guideFieldList(kind: string, shared: Set<string>): string {
  const fields = kindFields(kind)!.filter((f) => !shared.has(f.name));
  return fields
    .map((f) => {
      const t = f.type === 'string' ? '' : `:${f.type.replace(/ \| /g, '|')}`;
      return `${f.name}${f.required ? '' : '?'}${t}`;
    })
    .join(', ');
}

function fieldLine(fields: FieldInfo[]): string {
  return fields.map((f) => `"${f.name}"${f.required ? '' : '?'}: ${f.type.replace(/ \| /g, '|')}`).join(', ');
}

/**
 * The FigureSpec language for planner and patcher agents. The field lists are generated from the
 * schema (src/spec/reference.ts), so the guide always matches what the compiler accepts.
 */
export function buildFigureSpecGuide(): string {
  const containers = CONTAINER_KIND_ORDER;
  const leaves = nodeKinds().filter((k) => !containers.includes(k));
  const lines: string[] = [];
  lines.push('FigureSpec JSON (coordinate-free, strictly validated; every error names its path, line and column):');
  lines.push('- NEVER write positions or sizes (x, y, width, height, cx, cy, points): containers and edges are compiled into geometry.');
  lines.push('- Top level: { "version"?: "1.0", "meta", "evidence"?, "root": <node>, "edges"?: [<edge>], "legend"?, "constraints"?, "styles"?, "components"? }');
  lines.push(`- meta: { ${fieldLine(metaFields())} }`);
  lines.push('    targetWidthMm: 174 = two-column, 84 = single-column. direction "TB" gives a vertical main axis: a root row (or grid) is transposed, rows ↔ columns; a root col is kept as written.');
  lines.push(`- edge: { ${fieldLine(edgeFields())} }`);
  lines.push(`- legend: "auto" (one entry per role and edge kind the figure uses) or a list of entries { ${fieldLine(legendFields())} }; constraints: { ${fieldLine(constraintFields())} }`);
  lines.push(`- evidence unit: { ${fieldLine(evidenceFields())} }`);
  const t = sharedFieldTypes();
  const compact = (name: string) => `${name}?:${t[name].replace(/ \| /g, '|')}`;
  lines.push(`- Every node: id (letters, digits, _ . -; unique), kind, ${compact('role')}, ${compact('detailLevel')}, ${compact('provenance')}.`);
  const iconKinds = ICON_KINDS.filter((k) => k !== 'code');
  lines.push(`  Leaves also take ${compact('icon')} (drawn on ${iconKinds.join(', ')}, and on code with a title).`);
  lines.push(
    `- Containers (all take title?, subtitle? (under a header), badge?, stepTag?, ${compact('gap')}, ${compact('align')}, ${compact('frame')}, repeat?, children):`,
  );
  for (const k of containers) {
    const own = guideFieldList(k, SHARED_CONTAINER_FIELDS);
    lines.push(`  - "${k}"${own ? ` { ${own} }` : ''}: ${KIND_DOCS[k]}${KIND_HINTS[k] ? `; ${KIND_HINTS[k]}` : ''}.`);
  }
  lines.push('- Leaves (fields beyond the shared ones):');
  for (const k of leaves) {
    lines.push(`  - "${k}" { ${guideFieldList(k, SHARED_NODE_FIELDS)} }: ${KIND_DOCS[k]}${KIND_HINTS[k] ? `; ${KIND_HINTS[k]}` : ''}.`);
  }
  lines.push('  STRONGLY prefer the rich primitives (trapezoid, volume3d, graph, flow_field, token_seq, trajectory, density, equation, matrix, chart_mini) over plain module boxes; set frameless:true inside dashed or open panels so they breathe.');
  lines.push('- Reuse: "styles": { "enc": { "role": "frozen", "icon": "frozen" } } and `"class": "enc"` on nodes or edges (fields written on the node win).');
  lines.push('  "components": { "block": { "params": { "title": "Block" }, "node": { "id": "b", "kind": "panel", "title": "{{title}}", "children": [...] }, "edges": [...] } }');
  lines.push('  and { "use": "block", "id": "enc1", "with": { "title": "Encoder" } } in the tree; children become "enc1.<id>", which edges may reference.');
  lines.push('- Visual aesthetics & proportions (top-venue standard):');
  lines.push('  - For double-column figures (targetWidthMm >= 140), aim for a panoramic aspect ratio of 1.9–3.2:1 (the band the audit accepts): flow stages left to right and keep vertical stacks shallow (at most 2 tiers inside a panel).');
  lines.push('  - Prefer airy frame:"dashed" panels or frame:"none" rows with divider:"dashed" over heavy nested solid boxes.');
  lines.push('  - One figure, one idea: a reader should get the claim from the figure and its caption alone. Show the core mechanism simply rather than every component; to contrast with a baseline, draw both side by side with the same structure so the difference is what stands out.');
  lines.push('  - Write labels in plain sentence or title case, never ALL CAPS, and leave weight to the compiler (it bolds titles only); put concrete examples (inputs, outputs, samples) in the figure when they make the idea visible.');
  lines.push(`- Roles: ${t.role}.`);
  lines.push('- Provenance on non-decorative leaves: { "status": "explicit"|"derived", "evidenceIds": ["u_1"], "section": "§3.1" }.');
  lines.push('- Math: write TeX as $...$ in any label ($u_\\theta(z_t, r, t)$, $\\mathcal{L}$, $\\frac{d}{dt}x$); equation lines are display TeX');
  lines.push('  (\\max_{a}, \\mathrm{sg}(u), \\|v\\|^2). Outside $...$, x_{t} and R^{d} still give sub- and superscripts (braces required).');
  lines.push('  Never leave TeX outside $...$: \\theta, \\frac{d}{dt} x, x_t, y^2 and Q_{θ^-} are drawn as written (write $\\theta$, $x_t$, $Q_{\\theta^-}$).');
  lines.push('  In the JSON every TeX backslash is written twice: "$\\\\beta$", never "$\\beta$" (\\b, \\f, \\t, \\n, \\r are JSON escapes).');
  lines.push('- Fields that validate but would not be drawn in their context produce warnings; treat them as errors to fix.');
  return lines.join('\n');
}

export const FIGURESPEC_GUIDE = buildFigureSpecGuide();

/** The printed size every compile of a run uses: width, optional venue, and the minimum font it implies. */
export interface PrintTargetParams {
  targetWidthMm: number;
  venue?: string;
  minFontPt: number;
}

/** The command-line flags that pin a run's print target: `--width-mm W` and, with a venue, `--venue V`. */
export function printTargetArgs(t: PrintTargetParams): string[] {
  return ['--width-mm', String(t.targetWidthMm), ...(t.venue ? ['--venue', t.venue] : [])];
}

function printTargetFlags(t: PrintTargetParams): string {
  return printTargetArgs(t).join(' ');
}

function describePrintTarget(t: PrintTargetParams): string {
  return `${t.targetWidthMm} mm${t.venue ? ` (venue ${t.venue})` : ''}, minimum font size ${t.minFontPt} pt`;
}

export function buildPlannerPrompt(params: {
  caption: string;
  evidenceUnits: EvidenceUnit[];
  specPath: string;
  outDir: string;
  cliCmd: string;
  palette: string;
  density: string;
  target: PrintTargetParams;
  hybridAssets?: boolean;
  refImagePath?: string;
}): string {
  const t = params.target;
  const evidenceText =
    params.evidenceUnits.length > 0
      ? params.evidenceUnits
          .map((u) => `[${u.id} | ${u.section ?? 'Body'} | ${u.kind}] ${u.text}`)
          .join('\n')
      : '(No external paper file provided; synthesize from the target caption and description.)';

  return `You are the Semantic Planner of Agent2Figure.
Your job is to distill the paper evidence into a clean, coordinate-free FigureSpec JSON file at:
  ${params.specPath}

TARGET CAPTION / REQUEST:
${params.caption}

CONSTRAINTS:
- Target print size: ${describePrintTarget(t)}.
- Palette: "${params.palette}". Density: "${params.density}".
- Keep the figure concise and scannable: prefer 8–16 well-organized leaf nodes over cluttered walls of text.
- Design for publication print scale: keep horizontal breadth reasonable (avoid 7+ wide boxes in a single flat row — group into 2–4 clean panels or a 2-row grid if needed so text stays >= ${t.minFontPt} pt at ${t.targetWidthMm} mm).
- Every non-decorative leaf node MUST link to the evidence IDs below via \`provenance\`.
${params.refImagePath ? `- Visual reference / sketch provided: inspect \`${params.refImagePath}\` carefully and mirror its layout rhythm, panel proportions, and visual hierarchy using coordinate-free FigureSpec containers and primitives (never copy unrelated text).` : ''}
${params.hybridAssets ? '- Hybrid mode enabled: you may use `kind: "asset"` nodes with a concise `prompt` for genuine visual content (scenes, robots, renders, illustrations), keeping architecture & labels pure vector.' : '- Pure vector mode: STRONGLY prefer rich visual-structural primitives (`trapezoid`, `volume3d`, `graph`, `flow_field`, `token_seq`, `trajectory`, `density`, `equation`, `matrix`, `chart_mini`, `stack`, `op`, `io`, `note`) over plain `module` boxes.'}

${FIGURESPEC_GUIDE}

PAPER EVIDENCE UNITS:
${evidenceText}

REQUIRED ACTIONS:
1. Write valid FigureSpec JSON to ${params.specPath}.
2. Run: ${params.cliCmd} compile "${params.specPath}" --out-dir "${params.outDir}" --audit ${printTargetFlags(t)}
3. If validation or hard geometry checks fail (e.g., unrecognized keys, missing edge endpoint, small font), fix ${params.specPath} and re-run until compilation succeeds cleanly.
4. Reply with a brief 3-line summary of the core claim, panel structure, and audit status.`;
}

export function buildColdReaderPrompt(params: { coldPngPath: string; targetWidthMm: number }): string {
  return `You are an independent cold reader reviewing a scientific figure with NO caption and NO paper context.
Inspect this image carefully: ${params.coldPngPath}
It will be printed at ${params.targetWidthMm} mm wide.

Answer in plain, concrete sentences based ONLY on what you literally see (do not guess acronyms):
1. Entry: Where does the figure start — what goes in?
2. Core mechanism: What is the central transformation or idea?
3. Output: What comes out at the end?
4. Reading flow: What is the dominant visual flow direction?
5. Ambiguities: What is unclear, cramped, or could be read two ways?`;
}

export function buildVisualReviewerPrompt(params: {
  previewPngPath: string;
  grayPngPath: string;
  specPath: string;
  auditJsonPath: string;
  reviewOutPath: string;
  caption: string;
  targetWidthMm: number;
  minFontPt?: number;
}): string {
  return `You are a strict NeurIPS/CVPR/AAAI figure reviewer in a fresh session with no author bias.
Inspect ALL of these files:
- Color render (2x): ${params.previewPngPath}
- Grayscale print preview: ${params.grayPngPath}
- FigureSpec JSON: ${params.specPath}
- Structural audit JSON: ${params.auditJsonPath}
- Cold-reader report: provided in your upstream input above.

TARGET CAPTION / CLAIM:
${params.caption}
Target print width: ${params.targetWidthMm} mm${params.minFontPt !== undefined ? `; minimum font size ${params.minFontPt} pt` : ''}.

If the spec's meta.negativePaths lists misreadings the figure must not allow, check each one: a figure that permits one has a major faithfulness defect.

Evaluate honestly on 5 axes (0–100 each):
1. faithfulness (matches caption/evidence without invented claims or broken logic)
2. self_containment (aligned with cold-reader report; if cold reader missed entry/core/output, cap <= 65)
3. conciseness_hierarchy (clear focal point, no text walls or clutter)
4. layout_craft (clean alignment, zero overlap, clear orthogonal paths, balanced whitespace)
5. print_grayscale (legible at ${params.targetWidthMm} mm, hierarchy survives grayscale)

Write a JSON file to ${params.reviewOutPath} with EXACTLY this shape:
{
  "decision": "PASS" | "FAIL",
  "overallScore": 0-100,
  "axes": {
    "faithfulness": 0-100,
    "self_containment": 0-100,
    "conciseness_hierarchy": 0-100,
    "layout_craft": 0-100,
    "print_grayscale": 0-100
  },
  "defects": [
    {
      "severity": "major" | "minor",
      "elementId": "node_or_edge_id_or_panel",
      "issue": "concrete description of what is wrong",
      "specFix": "exact FigureSpec change (e.g., shorten label, regroup into 2x2 grid, add missing edge, change role)"
    }
  ]
}

PASS rule: decision is "PASS" ONLY when overallScore >= 82 AND every axis >= 78 AND there are 0 major defects. Otherwise "FAIL".
Write ${params.reviewOutPath} and output a concise summary.`;
}

export function buildExploreCandidatePrompt(params: {
  archetypeName: string;
  archetypeGuidance: string;
  caption: string;
  evidenceUnits: EvidenceUnit[];
  specPath: string;
  outDir: string;
  cliCmd: string;
  palette: string;
  density: string;
  target: PrintTargetParams;
  hybridAssets?: boolean;
  refImagePath?: string;
}): string {
  const base = buildPlannerPrompt({
    caption: params.caption,
    evidenceUnits: params.evidenceUnits,
    specPath: params.specPath,
    outDir: params.outDir,
    cliCmd: params.cliCmd,
    palette: params.palette,
    density: params.density,
    target: params.target,
    hybridAssets: params.hybridAssets,
    refImagePath: params.refImagePath,
  });
  return `${base}\n\nARCHETYPE ASSIGNMENT (${params.archetypeName}):\n${params.archetypeGuidance}`;
}

export function buildSkeletonSelectorPrompt(params: {
  candidates: Array<{ name: string; specPath: string; pngPath: string; auditPath: string }>;
  winningSpecPath: string;
  caption: string;
}): string {
  const list = params.candidates
    .map((c) => `- ${c.name}:\n    spec:  ${c.specPath}\n    image: ${c.pngPath}\n    audit: ${c.auditPath}`)
    .join('\n');
  return `You are selecting the strongest initial figure composition from parallel candidates for:
"${params.caption}"

Inspect ALL candidate images and their audit reports:
${list}

Choose the SINGLE candidate with the clearest visual hierarchy, strongest self-containment, and cleanest print-scale proportions (prefer candidates whose audit passed hard checks).
Copy the winning candidate's JSON spec verbatim to:
  ${params.winningSpecPath}

Reply with which candidate you picked and a 2-sentence reason.`;
}

export function buildPatcherPrompt(params: {
  specPath: string;
  auditJsonPath: string;
  reviewJsonPath: string;
  patchPath: string;
  outDir: string;
  cliCmd: string;
  target: PrintTargetParams;
}): string {
  return `You are the FigureSpec Patcher of Agent2Figure.
Your job is to repair structural or visual review defects ONLY by patching FigureSpec — NEVER hand-editing SVG.

The figure prints at ${describePrintTarget(params.target)}.

Read:
- Current spec: ${params.specPath}
- Structural audit: ${params.auditJsonPath}
- Visual review (if present): ${params.reviewJsonPath}

Write a typed FigurePatch JSON file to ${params.patchPath} using allowed ops:
- update_meta: { "op": "update_meta", "patch": { ... } }
- update_node: { "op": "update_node", "id": "...", "patch": { ... } }
- add_node: { "op": "add_node", "parentId": "...", "index"?: 0, "node": { ... } }
- remove_node: { "op": "remove_node", "id": "..." }
- move_node: { "op": "move_node", "id": "...", "newParentId": "...", "index"?: 0 }
- wrap_nodes: { "op": "wrap_nodes", "nodeIds": ["a","b"], "container": { "id":"...", "kind":"row"|"col"|"grid"|"panel"|"stack", ... } }
- replace_node: { "op": "replace_node", "id": "...", "node": { ... } } (the node's id defaults to the replaced id; edges to the old id follow the new node)
- unwrap_container: { "op": "unwrap_container", "id": "..." }
- reorder_children: { "op": "reorder_children", "parentId": "...", "order": ["c1","c2",...] }
- add_edge: { "op": "add_edge", "edge": { "from": "...", "to": "...", ... } }
- update_edge: { "op": "update_edge", "id": "...", "patch": { ... } } / remove_edge: { "op": "remove_edge", "id": "..." }
  (an edge without an id is "edge_<index>" by its position in the spec before the patch, for every op of the patch)
- set_legend: { "op": "set_legend", "legend": "auto" | [ ... ] }
Patches apply to the spec as written: component instances ("use") and "class" stay; nodes generated inside an instance are changed through its "with" arguments or the component.

Envelope:
{ "rationale": "what this patch fixes", "ops": [ ... ] }

REQUIRED ACTIONS:
1. Write ${params.patchPath} addressing the highest-impact defects (fix layout/content/hierarchy first).
2. Apply & recompile:
   ${params.cliCmd} patch "${params.specPath}" "${params.patchPath}" --out "${params.specPath}" --compile-dir "${params.outDir}" --strict ${printTargetFlags(params.target)}
3. If the patch fails validation or a hard audit check (non-zero exit; the errors name the path, line and column), fix ${params.patchPath} and re-run until it passes.
4. Reply briefly with what ops were applied.`;
}

export function buildHumanSteerPrompt(params: {
  specPath: string;
  patchPath: string;
  outDir: string;
  cliCmd: string;
  target: PrintTargetParams;
}): string {
  return `You are applying optional human steering feedback from the preceding human_gate approval step.
Check the human approval comment delivered in your input context:
- If the human approved without change requests (empty comment or "ok"/"looks good"/"proceed"), do NOT modify ${params.specPath} and reply "No steering edits requested; proceeding to visual review."
- If the human requested changes (e.g., palette, layout direction, aspect ratio, node emphasis, grouping, or wording), read ${params.specPath}, write a typed FigurePatch JSON to ${params.patchPath}, and run:
  ${params.cliCmd} patch "${params.specPath}" "${params.patchPath}" --out "${params.specPath}" --compile-dir "${params.outDir}" --strict ${printTargetFlags(params.target)}
Reply with a 1-2 sentence summary of the steering applied.`;
}
