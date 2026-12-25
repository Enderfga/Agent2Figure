import { z } from 'zod';
import { VariantsNodeSchema } from './authoring.js';
import { EdgeSpecSchema, EvidenceUnitSchema, FigureSpecSchema, LegendItemSchema, layoutNodeOptions } from './schema.js';

/**
 * The FigureSpec field reference, derived from the zod schema: one description per field, a type
 * string read from the schema, and generators for the docs table (docs/figurespec.md), the planner
 * guide (src/workflow/prompts.ts) and `a2f explain`. tests/spec-docs.test.ts fails when a schema
 * field has no description or the generated docs section is stale.
 */

/** What each kind is for (first line of its docs section and of its planner-guide entry). */
export const KIND_DOCS: Record<string, string> = {
  panel: 'A titled stage or group; lays out its children as a row, column or grid',
  row: 'Children side by side, left to right',
  col: 'Children stacked top to bottom',
  grid: 'Children in a grid, filled row by row',
  stack: 'A repeated block (e.g. N× encoder layers): a card with offset shadow cards and a repeat pill',
  module: 'A rounded box for a model component',
  io: 'An input or output (data, prompt, result); optionally dashed',
  op: 'An operator glyph: a circle for ⊕ ⊗ ⊙ + ×, a pill for longer symbols (Concat, softmax)',
  tensor: 'A tensor drawn as patches, a token strip or stacked slices',
  matrix: 'A matrix with a fill pattern (dense, causal mask, diagonal, sparse)',
  code: 'A monospace code or pseudo-code card',
  chart_mini: 'A tiny decorative bar or line chart',
  asset: 'An image (local file or URL) or a placeholder until `prompt` is generated',
  text: 'Words on the page with no box around them: a step, a remark beside a drawing, a value',
  cells: 'Real contents in cells: a sentence as tokens, a small table or matrix with its actual values; each cell can be marked',
  note: 'A callout, checklist or tag',
  trapezoid: 'An encoder/decoder funnel that compresses or expands, drawn left to right',
  volume3d: 'A 3D volume: cube, feature pyramid or film strip',
  graph: 'A small graph: GNN, MLP lattice or molecule',
  flow_field: 'Probability-flow streamlines between p_0 and p_1 densities',
  token_seq: 'A multimodal token sequence with attention arcs',
  trajectory: 'An action trajectory, teacher–student trajectories or a MeanFlow chord',
  density: 'A shaded one- or two-mode probability density',
  equation: 'An equation card: each line is display TeX (a line with $...$ is text with inline math)',
  symbol: 'Escape hatch: an SVG file inlined as sanitized vector art, aspect ratio kept',
};

/** Field descriptions: `kind.field`, or `*.field` for fields shared by every node kind. */
export const FIELD_DOCS: Record<string, string> = {
  // shared node fields
  '*.id': 'Unique id (letter first; letters, digits, _ . -). Edges name nodes by id',
  '*.kind': 'Node kind',
  '*.role': 'Semantic color role from the palette',
  '*.icon': 'Pure-vector micro-icon before the first title line',
  '*.detailLevel': 'L1 essential, L2 normal, L3 detail (hidden in the cold-read render)',
  '*.provenance': 'Link to paper evidence: { status, evidenceIds?, section?, quote? }',
  '*.hidden': 'Keep its place, draw nothing (a flow through it is joined up)',
  '*.peer': 'Leaves of one peer name share one size; containers of one peer name share the gaps between their parts',
  '*.onAxis': 'In an unframed col inside a row: the member the row lines up on',
  'text.strong': 'Bold, for the name of a side or stage',
  'text.align': 'center (default) or start: flush left',
  '*.label': 'Main text',
  '*.sublabel': 'Smaller second line',
  '*.badge': 'Short tag: a chip inside a card or a tab above a box; "frozen" pins a snowflake on the corner',
  '*.frameless': 'Draw the graphic without its card (for dashed or open panels)',
  '*.title': 'Header text',
  '*.lines': 'Lines of text, one per entry',
  // containers
  '*.subtitle': 'Second header line (needs a title, stepTag or badge)',
  '*.stepTag': 'Step marker pill before the title, e.g. "a"',
  '*.gap': 'Spacing between children',
  '*.align': 'Cross-axis alignment of children',
  '*.frame': 'Card (default for panel/stack), dashed outline, tinted with the role color, or none',
  '*.repeat': 'Repeat pill on the right edge, e.g. "×N"',
  '*.divider': 'Dashed lines between children (vertical in a row, horizontal in a column)',
  '*.children': 'Child nodes, in reading order',
  'panel.badge': 'Pill at the right end of the header',
  'row.badge': 'Pill at the right end of the header',
  'col.badge': 'Pill at the right end of the header',
  'grid.badge': 'Pill at the right end of the header',
  'stack.badge': 'Pill at the right end of the header',
  'panel.layout': 'How children are arranged (default col)',
  'panel.columns': 'Columns of a grid layout',
  'grid.columns': 'Number of columns (default 2)',
  'stack.layout': 'Direction of the repeated layers (default col); direction "TB" swaps it when the tree is transposed',
  // leaves
  'module.emphasis': 'hero: stronger box; solid: filled high-contrast box (use on 1–2 key blocks)',
  'module.accentBar': 'Colored bar along the left edge',
  'module.lines': 'Extra text lines under the label',
  'io.dashed': 'Dashed outline (optional or external data)',
  'op.symbol': 'Glyph or short text: + × ⊕ ⊗ ⊙ · draw as vector glyphs; longer text draws a pill',
  'op.label': 'Name of the operation (not drawn; used in alt text)',
  'op.shape': 'circle (default for 1–2 characters) or pill',
  'tensor.shape': 'patches (grid of cells), tokens (strip) or slices (stack)',
  'tensor.rows': 'Rows of patches (shape patches)',
  'tensor.cols': 'Columns of patches (shape patches)',
  'tensor.count': 'Number of tokens or slices',
  'matrix.rows': 'Rows drawn',
  'matrix.cols': 'Columns drawn',
  'matrix.pattern': 'Fill pattern',
  'code.title': 'Title bar text (also where the icon goes)',
  'code.lines': 'Code lines (monospace)',
  'chart_mini.chartType': 'bar or line ("flow" draws as line)',
  'chart_mini.values': 'Data values (2–10)',
  'chart_mini.highlightIndex': 'Value marked in the role color: a solid bar, or a dot on a line chart (default the last value)',
  'asset.src': 'Image file (relative to the spec), http(s) URL or data URI',
  'asset.prompt': 'Image-generation prompt used by --resolve-assets',
  'asset.aspect': 'Shape of the image box; natural keeps the shape of the file, as a photo needs',
  'asset.crop': 'Part of the image to show, as fractions: [left, top, right, bottom]',
  'asset.widthMm': 'Printed width of the image, instead of size',
  'asset.transparent': 'Ask the image generator for an isolated subject on a plain background',
  'asset.size': 'Image box size; fit grows the image toward about 60% of its row\'s height',
  'asset.fit': 'contain (default) shows the whole image at its aspect; cover fills the box and crops',
  'asset.labelSide': 'top leaves the lower side free for arrows',
  'asset.marks': 'Marks on the image: [{ at: [x, y], shape?: dot | ring | box, size?: [w, h], label?, labelSide?, role?, id? }], in fractions of what is shown',
  'asset.tag': 'Small tag in the upper left corner of the image',
  'asset.badge': 'Short tag: a chip in the card; "frozen" pins a snowflake on the corner',
  'asset.frameless': 'Draw the image with no card around it',
  'asset.patches': 'Cut the image into rows × cols patches',
  'asset.maskedPatches': 'Patches covered in gray, numbered from 0 in reading order',
  'asset.focusPatches': 'Patches outlined in the accent color, numbered likewise',
  'cells.label': 'Name of the data, above the cells',
  'cells.rows': 'Rows of cells: a string, a number, or { text?, role?, mark? }; mark: focus (accent), mute, masked (covered), empty (dashed) or strike',
  'cells.rowLabels': 'One label per row, left of the cells',
  'cells.colLabels': 'One label per column, above the cells',
  'cells.style': 'grid (shared borders) or tokens (separate cells)',
  'cells.spans': 'Brackets under the cells naming a run of columns: [{ from, to, label, mark? }], columns numbered from 0',
  'cells.shade': 'Shade cells by their numbers, light to dark',
  'note.items': 'Bullet or checklist items',
  'note.style': 'callout box, checklist or tag pill',
  'trapezoid.dir': 'compress (wide → narrow) or expand (narrow → wide)',
  'trapezoid.layers': 'Number of stacked layers',
  'trapezoid.variant': 'stacked layers or a single funnel',
  'trapezoid.emphasis': 'solid: filled high-contrast funnel',
  'volume3d.style': 'cube, pyramid (feature pyramid) or filmstrip (video frames)',
  'volume3d.count': 'Levels of a pyramid (default 3) or frames of a film strip (default 4)',
  'graph.style': 'gnn, mlp or molecule',
  'flow_field.style': 'ode, meanflow, consistency or denoise',
  'flow_field.leftTag': 'Tick at the left end of the time axis (default 0)',
  'flow_field.rightTag': 'Tick at the right end of the time axis (default 1)',
  'flow_field.midTags': 'Up to 3 tags along the axis (default: r, t for meanflow; t_1, t_2 for consistency)',
  'flow_field.vectorLabel': 'Label of the velocity arrow (default v; "" hides it)',
  'flow_field.chordLabel': 'Label of the average-velocity chord of the meanflow style (default u; "" hides it)',
  'token_seq.groups': 'Token groups: [{ count 1–6, role, tag? }] (1–4 groups)',
  'token_seq.attentionArcs': 'Draw attention arcs above the tokens',
  'trajectory.waypoints': 'Waypoints of a single trajectory (default 5)',
  'trajectory.ribbon': 'Uncertainty ribbon around a single trajectory',
  'trajectory.variant': 'single, teacher_student or meanflow_chord',
  'density.modes': 'One or two modes',
  'equation.title': 'Header text',
  'equation.lines': 'Equation lines (1–6)',
  'symbol.src': 'SVG file (relative to the spec) or data:image/svg+xml URI; scripts and external references are removed',
  'symbol.label': 'Caption under the drawing',
  'symbol.sublabel': 'Second caption line',
  'symbol.labelSide': 'top leaves the lower side free for arrows',
  'module.widthMm': 'Printed width; the words wrap inside it',
  '*.titleAlign': 'end: title at the right, clear of an arrow from above',
  'symbol.widthMm': 'Printed width of the drawing, instead of size',
  'text.widthMm': 'Printed width at which the words wrap',
  'cells.align': 'Text of the cells: center, or start for sentences',
  'symbol.size': 'Drawing size (equal area for any aspect ratio)',
  // edges
  'edge.id': 'Edge id (default edge_<index>); patches address edges by id',
  'edge.from': 'Source node id (instance children are "<instance>.<child>")',
  'edge.to': 'Target node id',
  'edge.label': 'Text placed along the edge',
  'edge.kind': 'Line style and meaning: flow, residual, cond, loss, control, dashed, stopgrad (sg badge), ema, loop',
  'edge.role': 'Color of the line: accent for the connection the figure is about',
  'edge.fromSide': 'Port side on the source (auto picks by geometry)',
  'edge.toSide': 'Port side on the target',
  'edge.fromMark': 'With kind zoom: id of the mark on the picture `from` that the lines open from',
  'edge.bidirectional': 'Arrowheads at both ends',
  'edge.detailLevel': 'L3 edges are hidden in the cold-read render',
  'edge.provenance': 'Link to paper evidence (recorded in the embedded source, not drawn)',
  'edge.class': 'Style name(s) from `styles`',
  // meta
  'meta.title': 'Figure title drawn above the content',
  'meta.claim': 'One sentence the figure argues (required; first line of the alt text)',
  'meta.caption': 'Target paper caption (alt text and reviewers)',
  'meta.targetWidthMm': 'Printed width in mm (174 two-column, 84 single-column) of the SVG, PDF and PPTX',
  'meta.venue': 'Venue preset (type scale, minimum font size, and width when targetWidthMm is not set)',
  'meta.density': 'Spacing: gaps, padding and margins',
  'meta.font': 'Typeface of every label: carlito (Calibri metrics), times (Times New Roman metrics) or helvetica (Arial metrics)',
  'meta.palette': 'Color palette',
  'meta.customPalette': 'Hex overrides per role: primary, trainable, frozen, aux, accent, highlight, danger, ink, background',
  'meta.direction': 'LR (as written), or TB for a vertical main axis: a root running left to right is transposed',
  'meta.negativePaths': 'Misreadings the figure must not allow (for reviewers; not drawn)',
  // top level
  'top.version': 'Always "1.0" (default)',
  'top.meta': 'Figure-level settings',
  'top.evidence': 'Paper evidence units nodes link to through provenance',
  'top.root': 'The root node of the layout tree',
  'top.edges': 'Connections between nodes',
  'top.legend': 'Legend entries { label, role? or edgeKind? }, or "auto": one per role and edge kind used',
  'top.constraints': 'Compile-time checks',
  'top.$schema': 'JSON Schema for editors (the file `a2f schema` writes)',
  'top.styles': 'Named field bundles applied with `class` (like \\tikzset)',
  'top.components': 'Parameterized subtrees instantiated with `use` (like \\newcommand)',
  'evidence.id': 'Id nodes cite in provenance.evidenceIds',
  'evidence.kind': 'What the unit is',
  'evidence.section': 'Section it comes from, e.g. §3.1',
  'evidence.text': 'The quoted paper text',
  'legend.label': 'Legend text',
  'legend.role': 'Swatch of a node role',
  'legend.edgeKind': 'Swatch of an edge kind',
  'constraints.minFontPt': 'Smallest printed font size in pt the layout and audit enforce (default 7)',
  'constraints.forbidOverlap': 'Always true: the compiler never overlaps nodes (false has no effect)',
  'constraints.orthogonalOnly': 'Always true: edges are always orthogonal (false has no effect)',
  'constraints.maxLeafNodes': 'Leaf budget before a conciseness warning (default by density: 20, 24, 36)',
};

export interface FieldInfo {
  name: string;
  type: string;
  required: boolean;
  default?: unknown;
  doc?: string;
}

function unwrapInfo(schema: z.ZodType): { inner: z.ZodType; optional: boolean; default?: unknown } {
  let s = schema;
  let optional = false;
  let dflt: unknown;
  for (;;) {
    if (s instanceof z.ZodOptional) {
      optional = true;
      s = s.unwrap() as z.ZodType;
    } else if (s instanceof z.ZodDefault) {
      optional = true;
      dflt = s.def.defaultValue;
      s = s.unwrap() as z.ZodType;
    } else if (s instanceof z.ZodLazy) {
      s = s.unwrap() as z.ZodType;
    } else if (s instanceof z.ZodPipe) {
      s = s.in as z.ZodType;
    } else break;
  }
  return { inner: s, optional, default: dflt };
}

/** A bound the schema states: zod reports none as ±Infinity, and an integer's as the safe-integer range. */
function numberBound(v: number | null | undefined): number | null {
  return v === null || v === undefined || !Number.isFinite(v) || Math.abs(v) >= Number.MAX_SAFE_INTEGER ? null : v;
}

/** A compact type string: `"a" | "b"`, `integer 1–8`, `string[]`, `{ count, role, tag? }[]`. */
export function typeString(schema: z.ZodType): string {
  const { inner } = unwrapInfo(schema);
  if (inner instanceof z.ZodEnum) return (inner.options as readonly string[]).map((o) => JSON.stringify(o)).join(' | ');
  if (inner instanceof z.ZodLiteral) return [...(inner.values as Set<unknown>)].map((v) => JSON.stringify(v)).join(' | ');
  if (inner instanceof z.ZodString) return 'string';
  if (inner instanceof z.ZodBoolean) return 'boolean';
  if (inner instanceof z.ZodNumber) {
    const min = numberBound(inner.minValue);
    const max = numberBound(inner.maxValue);
    const base = inner.isInt ? 'integer' : 'number';
    if (min !== null && max !== null) return `${base} ${min}–${max}`;
    if (min !== null) return `${base} ≥ ${min}`;
    return base;
  }
  if (inner instanceof z.ZodArray) {
    const el = typeString(inner.element as z.ZodType);
    return el.includes('|') ? `(${el})[]` : `${el}[]`;
  }
  // A discriminated union is also a ZodUnion: it is a node, not a list of alternatives.
  if (inner instanceof z.ZodDiscriminatedUnion || inner instanceof z.ZodLazy) return 'node';
  if (inner instanceof z.ZodUnion) return (inner.options as readonly z.ZodType[]).map(typeString).join(' | ');
  if (inner instanceof z.ZodObject) {
    const keys = Object.entries(inner.shape as Record<string, z.ZodType>).map(([k, v]) => (unwrapInfo(v).optional ? `${k}?` : k));
    return `{ ${keys.join(', ')} }`;
  }
  if (inner instanceof z.ZodRecord) return 'object';
  return 'value';
}

function fieldsOf(shape: Record<string, z.ZodType>, scope: string, shared = true): FieldInfo[] {
  return Object.entries(shape).map(([name, s]) => {
    const info = unwrapInfo(s);
    const doc = FIELD_DOCS[`${scope}.${name}`] ?? (shared ? FIELD_DOCS[`*.${name}`] : undefined);
    return {
      name,
      type: name === 'children' ? 'node[]' : typeString(s),
      required: !info.optional,
      ...(info.default !== undefined ? { default: info.default } : {}),
      ...(doc ? { doc } : {}),
    };
  });
}

const kindOptions = layoutNodeOptions;
const kindOf = (o: z.ZodObject) => (o.shape.kind as z.ZodLiteral<string>).value;

export const CONTAINER_KIND_ORDER = ['panel', 'row', 'col', 'grid', 'stack'];

/** Every node kind, containers first, in schema order. */
export function nodeKinds(): string[] {
  const kinds = kindOptions().map(kindOf);
  return [...CONTAINER_KIND_ORDER.filter((k) => kinds.includes(k)), ...kinds.filter((k) => !CONTAINER_KIND_ORDER.includes(k))];
}

/** Fields of one node kind (`id` and `kind` first). */
export function kindFields(kind: string): FieldInfo[] | undefined {
  const option = kindOptions().find((o) => kindOf(o) === kind);
  if (!option) return undefined;
  const fields = fieldsOf(option.shape as Record<string, z.ZodType>, kind);
  const order = (f: FieldInfo) => (f.name === 'id' ? 0 : f.name === 'kind' ? 1 : f.name === 'children' ? 3 : 2);
  return fields.sort((a, b) => order(a) - order(b));
}

export function edgeFields(): FieldInfo[] {
  return fieldsOf(EdgeSpecSchema.shape as Record<string, z.ZodType>, 'edge', false);
}

export function metaFields(): FieldInfo[] {
  return fieldsOf(FigureSpecSchema.shape.meta.shape as Record<string, z.ZodType>, 'meta', false);
}

export function topLevelFields(): FieldInfo[] {
  const shape = FigureSpecSchema.shape as Record<string, z.ZodType>;
  const core = fieldsOf(shape, 'top', false);
  const authoring: FieldInfo[] = ['$schema', 'styles', 'components'].map((name) => ({
    name,
    type: name === '$schema' ? 'string' : 'object',
    required: false,
    doc: FIELD_DOCS[`top.${name}`],
  }));
  return [...core, ...authoring];
}

export function evidenceFields(): FieldInfo[] {
  return fieldsOf(EvidenceUnitSchema.shape as Record<string, z.ZodType>, 'evidence', false);
}

/** Type strings of the fields shared by every node kind, read from one kind that has them all. */
export function sharedFieldTypes(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const f of [...kindFields('module')!, ...kindFields('panel')!]) out[f.name] ??= f.type;
  return out;
}

export function legendFields(): FieldInfo[] {
  return fieldsOf(LegendItemSchema.shape as Record<string, z.ZodType>, 'legend', false);
}

export function constraintFields(): FieldInfo[] {
  const c = unwrapInfo(FigureSpecSchema.shape.constraints).inner as z.ZodObject;
  return fieldsOf(c.shape as Record<string, z.ZodType>, 'constraints', false);
}

/** Every documented field path that lacks a description (empty when the reference is complete). */
export function undocumentedFields(): string[] {
  const missing: string[] = [];
  for (const kind of nodeKinds()) for (const f of kindFields(kind)!) if (!f.doc) missing.push(`${kind}.${f.name}`);
  for (const [scope, fields] of [
    ['edge', edgeFields()],
    ['meta', metaFields()],
    ['top', topLevelFields()],
    ['legend', legendFields()],
    ['evidence', evidenceFields()],
    ['constraints', constraintFields()],
  ] as const) {
    for (const f of fields) if (!f.doc) missing.push(`${scope}.${f.name}`);
  }
  return missing;
}

/** A Markdown table cell: pipes escaped, and angle brackets so `edge_<index>` is not read as HTML. */
function cell(s: string): string {
  return s.replace(/\|/g, '\\|').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function fieldTable(fields: FieldInfo[]): string {
  const rows = fields.map((f) => {
    const req = f.required ? 'required' : f.default !== undefined ? `default ${JSON.stringify(f.default)}` : 'optional';
    return `| \`${f.name}\` | ${cell(f.type)} | ${req} | ${cell(f.doc ?? '')} |`;
  });
  return ['| Field | Type | | Description |', '|---|---|---|---|', ...rows].join('\n');
}

/** The generated field reference of docs/figurespec.md (between its GENERATED markers). */
export function fieldReferenceMarkdown(): string {
  const parts: string[] = [];
  parts.push('### Top level', '', fieldTable(topLevelFields()), '');
  parts.push('### `meta`', '', fieldTable(metaFields()), '');
  parts.push('### Edges', '', fieldTable(edgeFields()), '');
  parts.push('### `legend` entries', '', fieldTable(legendFields()), '');
  parts.push('### `evidence` units', '', fieldTable(evidenceFields()), '');
  parts.push('### `constraints`', '', fieldTable(constraintFields()), '');
  for (const kind of nodeKinds()) {
    const container = CONTAINER_KIND_ORDER.includes(kind);
    parts.push(`### \`${kind}\`${container ? ' (container)' : ''}`, '', `${KIND_DOCS[kind] ?? ''}.`, '', fieldTable(kindFields(kind)!), '');
  }
  return parts.join('\n').trimEnd();
}

/** One planner-guide line per kind: `"module": { id, kind:"module", label, sublabel?, … }`. */
export function kindSignature(kind: string): string {
  const fields = kindFields(kind)!;
  const items = fields.map((f) => {
    if (f.name === 'kind') return `kind:"${kind}"`;
    if (f.name === 'id' || f.name === 'children') return f.name;
    const enumLike = /^"/.test(f.type) || f.type.startsWith('integer') || f.type.startsWith('number') || f.type === 'boolean';
    const t = f.type === 'string' ? '' : enumLike ? `:${f.type.replace(/ \| /g, '|')}` : `:${f.type}`;
    return `${f.name}${f.required ? '' : '?'}${t}`;
  });
  return `{ ${items.join(', ')} }`;
}

/** `a2f explain <kind>` text. */
/** The fields of `variants`, which is written in a spec but expanded before anything is drawn. */
function explainVariants(): string {
  const rows = (shape: Record<string, z.ZodType>) =>
    Object.entries(shape).map(([k, v]) => `  ${k.padEnd(13)}${v.description ?? ''}${v.safeParse(undefined).success ? '' : '  (required)'}`);
  const shape = VariantsNodeSchema.shape as unknown as Record<string, z.ZodType>;
  const one = (shape.cases as unknown as { element: { shape: Record<string, z.ZodType> } }).element.shape;
  return ['variants: One drawing repeated, only its differences written down', '', ...rows(shape), '', 'Each case:', ...rows(one), '', 'Example:', '  { "id": "v", "kind": "variants",', '    "base": { "id": "net", "kind": "col", "children": [ … ] }, "edges": [ … ],', '    "cases": [ { "id": "before", "title": "Before", "hide": ["gate"] }, { "id": "ours", "title": "Ours" } ] }'].join('\n');
}

export function explainKind(kind: string): string | undefined {
  if (kind === 'variants') return explainVariants();
  const fields = kindFields(kind);
  if (!fields) return undefined;
  const width = Math.max(...fields.map((f) => f.name.length)) + 2;
  const lines = [`${kind}: ${KIND_DOCS[kind] ?? ''}`, ''];
  for (const f of fields) {
    const req = f.required ? 'required' : f.default !== undefined ? `default ${JSON.stringify(f.default)}` : 'optional';
    lines.push(`  ${f.name.padEnd(width)}${f.type}  (${req})`);
    if (f.doc) lines.push(`  ${''.padEnd(width)}${f.doc}`);
  }
  return lines.join('\n');
}
