import { z } from 'zod';
import { FONT_PROFILE_IDS } from '../compiler/fonts.js';
import {
  type Diagnostic,
  type JsonPath,
  type LocationIndex,
  type ZodIssue,
  issuesToDiagnostics,
  objectKeys,
  schemaAt,
  suggest,
  valueAt,
  withLocations,
} from './errors.js';
import { typeString } from './reference.js';

/**
 * ChartSpec: the input of `a2f chart` (extras/chart/render_chart.py), one chart or a multi-panel
 * composite. The schema is the single description of what the renderer reads: `a2f chart` validates
 * a spec against it before Python runs, `a2f schema --chart` and the MCP `figure_schema` part
 * "chart" print it as JSON Schema, and docs/charts-and-exports.md carries its field tables.
 */

const num = z.number();
const nums = z.array(num);
const strs = z.array(z.string());
const range = z.tuple([num, num]);

/** Fields every chart and every panel takes: title, axis labels, limits and a reference line. */
const axisFields = {
  title: z.string().optional().describe('Title above the plot, left-aligned and bold; reduced (not below 8 pt) or wrapped to fit'),
  xlabel: z.string().optional().describe('x-axis label'),
  ylabel: z.string().optional().describe('y-axis label'),
  xlim: range.optional().describe('x-axis range [min, max]'),
  ylim: range.optional().describe('y-axis range [min, max]'),
  baseline: z
    .object({
      value: num.describe('y value of the dotted line'),
      label: z.string().optional().describe('Text on the line'),
      align: z.enum(['left', 'right']).optional().describe('Which end the label sits at (default left)'),
    })
    .strict()
    .optional()
    .describe('A dotted horizontal reference line, e.g. a reference score: { value, label?, align? }'),
};

const legendLoc = z
  .string()
  .optional()
  .describe('"above" (over the plot, right-aligned in one row; the default of grouped and stacked bars) or a matplotlib location inside the plot, e.g. "upper right", "lower left"');
const color = z.string().optional().describe('Colour override (hex); default: the palette colour for its position');

const seriesOf = (extra: Record<string, z.ZodType> = {}) =>
  z
    .object({
      name: z.string().describe('Legend name'),
      values: nums.describe('One value per x position (group or x value)'),
      color,
      ...extra,
    })
    .strict();

/** The chart kinds the renderer draws, each with its own data fields. */
const CHART_KINDS = {
  bar: {
    doc: 'One bar per label; highlighted bars in the palette colour, the others gray, values printed on top',
    fields: {
      labels: strs.describe('Bar labels (x ticks); "\\n" breaks a label'),
      values: nums.describe('One value per label'),
      errors: nums.optional().describe('Error bar half-lengths, one per label'),
      highlightIndices: z.array(z.number().int().min(0)).optional().describe('Indices of the bars drawn in the palette colour (default: the last)'),
      directLabels: z.boolean().optional().describe('Print each value above its bar (default true)'),
    },
  },
  horizontal_bar: {
    doc: 'Like bar, with horizontal bars and labels on the y axis, top to bottom',
    fields: {
      labels: strs.describe('Bar labels (y ticks), top to bottom'),
      values: nums.describe('One value per label'),
      errors: nums.optional().describe('Error bar half-lengths, one per label'),
      highlightIndices: z.array(z.number().int().min(0)).optional().describe('Indices of the bars drawn in the palette colour (default: the last)'),
      directLabels: z.boolean().optional().describe('Print each value after its bar (default true)'),
    },
  },
  grouped_bar: {
    doc: 'Side-by-side bars per group, one colour per series, with a legend',
    fields: {
      groups: strs.describe('Group labels (x ticks)'),
      series: z.array(seriesOf({ errors: nums.optional().describe('Error bar half-lengths, one per group') })).min(1).describe('Bar series: { name, values (one per group), errors?, color? }'),
      legendNcol: z.number().int().min(1).optional().describe('Legend columns (default: series count, at most 3)'),
      legendLoc,
    },
  },
  stacked_bar: {
    doc: 'One stacked bar per group, one colour per series, with a legend',
    fields: {
      groups: strs.describe('Group labels (x ticks)'),
      series: z.array(seriesOf()).min(1).describe('Stacked series, bottom first: { name, values (one per group), color? }'),
      legendNcol: z.number().int().min(1).optional().describe('Legend columns (default: series count, at most 3)'),
      legendLoc,
    },
  },
  line: {
    doc: 'Lines with markers over shared x values, optional ±std bands; the first series is drawn strongest',
    fields: {
      x: nums.describe('x values shared by every series'),
      series: z
        .array(
          seriesOf({
            std: nums.optional().describe('Standard deviation per x value, drawn as a band'),
            linestyle: z.string().optional().describe('matplotlib line style (default: solid for the first series, dashed after)'),
          }),
        )
        .min(1)
        .describe('Lines: { name, values (one per x), std?, linestyle?, color? }'),
      xticks: nums.optional().describe('Explicit x tick positions'),
      xticklabels: strs.optional().describe('Labels for xticks'),
      legendLoc,
    },
  },
  scaling_law: {
    doc: 'Log-log lines over shared x values (compute, parameters, data)',
    fields: {
      x: nums.describe('x values (positive) shared by every series'),
      series: z.array(seriesOf()).min(1).describe('Lines: { name, values (positive, one per x), color? }'),
      legendLoc,
    },
  },
  ablation: {
    doc: 'One bar per step in one colour, fading from faint to full; the last step bold',
    fields: {
      labels: strs.describe('Step labels (x ticks), first to last'),
      values: nums.describe('One value per step'),
      color: z.string().optional().describe('Bar colour (hex; default: the first palette colour)'),
    },
  },
  heatmap: {
    doc: 'A matrix of values as coloured cells with a colour bar, optionally annotated',
    fields: {
      values: z.array(nums).min(1).describe('Rows of values, all the same length'),
      cmap: z.string().optional().describe('matplotlib colour map (default "YlGnBu")'),
      xlabels: strs.optional().describe('Column labels, one per column'),
      ylabels: strs.optional().describe('Row labels, one per row'),
      annotate: z.boolean().optional().describe('Print each value in its cell (default true)'),
    },
  },
  scatter_pareto: {
    doc: 'Named points; "hero" points drawn as stars in the palette colour',
    fields: {
      points: z
        .array(
          z
            .object({
              name: z.string().describe('Point label'),
              x: num.describe('x value'),
              y: num.describe('y value'),
              hero: z.boolean().optional().describe('Draw as the highlighted method (star, palette colour, bold label)'),
              color,
              offset: range.optional().describe('Label offset from the point in points [dx, dy] (default [4, 4])'),
            })
            .strict(),
        )
        .min(1)
        .describe('Points: { name, x, y, hero?, color?, offset? }'),
    },
  },
} as const satisfies Record<string, { doc: string; fields: Record<string, z.ZodType> }>;

export type ChartKind = keyof typeof CHART_KINDS | 'composite';
export const CHART_KIND_NAMES = [...Object.keys(CHART_KINDS), 'composite'] as ChartKind[];

/** Settings of the whole figure: a single chart's top level, or a composite's. */
const figureFields = {
  prefix: z
    .string()
    .regex(/^[^\\/]+$/, 'must be a file name prefix, without / or \\')
    .optional()
    .describe('Output file prefix: <prefix>.pdf, .svg, .png (default "chart")'),
  palette: z.enum(['semantic', 'warm_diagram', 'nmi_pastel', 'austere', 'showlab']).optional().describe('House palette (default: a2f.config.json, else "showlab")'),
  customPalette: z.record(z.string(), z.string()).optional().describe('Hex colours per role (trainable, primary, aux, accent, highlight) put first in the series colours'),
  font: z.enum(FONT_PROFILE_IDS as unknown as [string, ...string[]]).optional().describe('Font profile (default: a2f.config.json, else "carlito")'),
  fontSize: num.min(4).max(30).optional().describe('Base font size in pt (default 8.8)'),
  targetWidthMm: num.min(20).max(500).optional().describe('Printed width in mm (default 174)'),
  aspectRatio: num.min(0.2).max(10).optional().describe('Width ÷ height (default 2.5; the height is at least 1.9 in)'),
};

const typeField = (kind: string) => {
  const lit = z.literal(kind);
  // The renderer draws a bar chart when no type is given.
  return (kind === 'bar' ? lit.optional() : lit).describe(kind === 'bar' ? 'Chart kind (default "bar")' : 'Chart kind');
};

/** A chart kind's fields with the axis fields, as one strict object. */
function kindObject(kind: keyof typeof CHART_KINDS, extra: Record<string, z.ZodType>) {
  return z
    .object({ type: typeField(kind), ...axisFields, ...CHART_KINDS[kind].fields, ...extra })
    .strict()
    .describe(CHART_KINDS[kind].doc);
}

const KIND_KEYS = Object.keys(CHART_KINDS) as Array<keyof typeof CHART_KINDS>;

/** One panel of a composite: any chart kind, its tag, no figure settings. */
export const ChartPanelSchema = z.discriminatedUnion(
  'type',
  KIND_KEYS.map((k) => kindObject(k, { tag: z.string().optional().describe('Panel letter (default a, b, c, …)') })) as unknown as [
    z.ZodObject,
    ...z.ZodObject[],
  ],
);

const CompositeSchema = z
  .object({
    type: z.literal('composite').describe('Chart kind'),
    panels: z.array(ChartPanelSchema).min(1).describe('The panels, left to right then top to bottom: each a chart of any kind, with an optional tag'),
    ncols: z.number().int().min(1).optional().describe('Panels per row (default: all in one row)'),
    widthRatios: nums.optional().describe('Relative panel widths, one per column'),
    suptitle: z.string().optional().describe('Title above all panels'),
    ...figureFields,
  })
  .strict()
  .describe('Several panels in one figure, each with a bold letter tag on its title baseline');

/** A ChartSpec file: one chart, or a composite of panels. */
export const ChartSpecSchema = z.discriminatedUnion('type', [
  ...(KIND_KEYS.map((k) => kindObject(k, figureFields)) as unknown as z.ZodObject[]),
  CompositeSchema,
] as unknown as [z.ZodObject, ...z.ZodObject[]]);

// ─── validation ──────────────────────────────────────────────────────────────

const lengthOf = (v: unknown) => (Array.isArray(v) ? v.length : undefined);

/** Lengths that must agree, which the schema cannot express: one value per label, group or x. */
function checkLengths(chart: Record<string, unknown>, base: JsonPath, out: Diagnostic[]): void {
  const err = (path: JsonPath, message: string) => out.push({ severity: 'error', code: 'length_mismatch', path, message });
  const count = (field: string, n: number | undefined, what: string, of: string, path: JsonPath) => {
    const len = lengthOf(valueAt(chart, path.slice(base.length)));
    if (n !== undefined && len !== undefined && len !== n) err(path, `${field} has ${len} item${len === 1 ? '' : 's'} for ${n} ${of}; give one ${what} per ${of.replace(/s$/, '')}`);
  };
  const type = (chart.type as string | undefined) ?? 'bar';
  const labels = lengthOf(chart.labels);
  if (type === 'bar' || type === 'horizontal_bar' || type === 'ablation') {
    count('values', labels, 'value', 'labels', [...base, 'values']);
    count('errors', labels, 'error', 'labels', [...base, 'errors']);
    const hi = chart.highlightIndices;
    if (Array.isArray(hi) && labels !== undefined) {
      hi.forEach((i, k) => {
        if (typeof i === 'number' && i >= labels) err([...base, 'highlightIndices', k], `index ${i} is past the last bar (${labels} labels)`);
      });
    }
  }
  const series = Array.isArray(chart.series) ? chart.series : [];
  const per = type === 'grouped_bar' || type === 'stacked_bar' ? ['groups', lengthOf(chart.groups)] : type === 'line' || type === 'scaling_law' ? ['x values', lengthOf(chart.x)] : undefined;
  if (per) {
    series.forEach((s: unknown, i: number) => {
      const name = (s as { name?: unknown })?.name;
      const label = `series[${i}]${typeof name === 'string' ? ` ("${name}")` : ''}`;
      for (const f of ['values', 'errors', 'std']) {
        const len = lengthOf((s as Record<string, unknown>)?.[f]);
        if (len !== undefined && per[1] !== undefined && len !== per[1]) {
          err([...base, 'series', i, f], `${label}.${f} has ${len} item${len === 1 ? '' : 's'} for ${per[1]} ${per[0]}`);
        }
      }
    });
  }
  if (type === 'line') count('xticklabels', lengthOf(chart.xticks), 'label', 'xticks', [...base, 'xticklabels']);
  if (type === 'heatmap' && Array.isArray(chart.values)) {
    const rows = chart.values as unknown[];
    const cols = lengthOf(rows[0]);
    rows.forEach((r, i) => {
      if (i > 0 && lengthOf(r) !== cols) err([...base, 'values', i], `row ${i} has ${lengthOf(r)} values, row 0 has ${cols}`);
    });
    count('xlabels', cols, 'label', 'columns', [...base, 'xlabels']);
    count('ylabels', rows.length, 'label', 'rows', [...base, 'ylabels']);
  }
  if (type === 'composite' && Array.isArray(chart.panels)) {
    chart.panels.forEach((p: unknown, i: number) => {
      if (p && typeof p === 'object') checkLengths(p as Record<string, unknown>, [...base, 'panels', i], out);
    });
    const ncols = typeof chart.ncols === 'number' ? chart.ncols : chart.panels.length;
    const ratios = lengthOf(chart.widthRatios);
    if (ratios !== undefined && ratios !== ncols) err([...base, 'widthRatios'], `widthRatios has ${ratios} item${ratios === 1 ? '' : 's'} for ${ncols} column${ncols === 1 ? '' : 's'}`);
  }
}

export interface ChartValidation {
  valid: boolean;
  diagnostics: Diagnostic[];
}

/**
 * Validates a ChartSpec: unknown fields (with did-you-mean), wrong types and values, missing data
 * for the chart kind, and data whose lengths disagree. Positions come from `locations` when given.
 */
export function validateChartSpec(raw: unknown, locations?: LocationIndex): ChartValidation {
  const parsed = ChartSpecSchema.safeParse(raw);
  const diagnostics: Diagnostic[] = [];
  if (!parsed.success) {
    // The bar kind's type is optional: the "no type" option is not a value to suggest.
    const issues = parsed.error.issues.map((iss) =>
      'options' in iss && Array.isArray(iss.options) ? ({ ...iss, options: iss.options.filter((o: unknown) => o !== undefined && o !== null) } as ZodIssue) : iss,
    );
    // FigureSpec's coordinate advice ("x" is a coordinate) does not apply to charts, whose data
    // fields are called x and y: an unexpected one is just an unknown field.
    for (const d of issuesToDiagnostics(issues, raw, ChartSpecSchema)) {
      if (d.code !== 'coordinate_key') {
        diagnostics.push(d);
        continue;
      }
      const key = String(d.path[d.path.length - 1]);
      const allowed = objectKeys(schemaAt(ChartSpecSchema, raw, d.path.slice(0, -1)));
      const s = suggest(key, allowed);
      diagnostics.push({ ...d, code: 'unknown_field', message: `unknown field "${key}"`, hint: s ? `did you mean "${s}"?` : `allowed fields: ${allowed.join(', ')}` });
    }
  } else {
    checkLengths(raw as Record<string, unknown>, [], diagnostics);
  }
  return { valid: diagnostics.length === 0, diagnostics: withLocations(diagnostics, locations) };
}

// ─── reference ───────────────────────────────────────────────────────────────

/** JSON Schema (draft 2020-12) of a ChartSpec file, with a description on every field. */
export function buildChartSpecJsonSchema(): Record<string, unknown> {
  // Fields shared by the kinds and by panels are written once, under $defs.
  const generated = z.toJSONSchema(ChartSpecSchema, { io: 'input', unrepresentable: 'any', reused: 'ref' }) as Record<string, unknown>;
  const { $schema, ...rest } = generated;
  return {
    $schema,
    title: 'Agent2Figure ChartSpec',
    description: 'A data chart rendered by `a2f chart` (matplotlib): one chart of a kind, or a composite of panels. Every kind takes the figure and axis fields.',
    ...rest,
  };
}

interface ChartField {
  name: string;
  type: string;
  required: boolean;
  doc: string;
}

/** typeString, with tuples written out (`[number, number]`). */
function chartType(s: z.ZodType): string {
  let inner = s;
  while (inner instanceof z.ZodOptional || inner instanceof z.ZodDefault) inner = inner.unwrap() as z.ZodType;
  if (inner instanceof z.ZodTuple) return `[${(inner.def.items as z.ZodType[]).map(chartType).join(', ')}]`;
  return typeString(s);
}

function chartFields(shape: Record<string, z.ZodType>): ChartField[] {
  return Object.entries(shape).map(([name, s]) => ({
    name,
    type: chartType(s),
    required: !(s instanceof z.ZodOptional || s instanceof z.ZodDefault),
    doc: s.description ?? '',
  }));
}

function cell(s: string): string {
  return s.replace(/\|/g, '\\|').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function table(fields: ChartField[]): string {
  return [
    '| Field | Type | | Description |',
    '|---|---|---|---|',
    ...fields.map((f) => `| \`${f.name}\` | ${cell(f.type)} | ${f.required ? 'required' : 'optional'} | ${cell(f.doc)} |`),
  ].join('\n');
}

/** The ChartSpec field tables of docs/charts-and-exports.md (between its GENERATED markers). */
export function chartReferenceMarkdown(): string {
  const parts: string[] = [];
  parts.push('### Every chart', '', 'Figure settings (top level of a single chart or a composite; not inside panels):', '', table(chartFields(figureFields)), '');
  parts.push('Axis fields (every kind, and every panel):', '', table(chartFields(axisFields)), '');
  for (const kind of KIND_KEYS) {
    parts.push(`### \`${kind}\``, '', `${CHART_KINDS[kind].doc}.${kind === 'bar' ? ' The kind drawn when `type` is left out.' : ''}`, '', table(chartFields(CHART_KINDS[kind].fields)), '');
  }
  const { type: _t, ...composite } = CompositeSchema.shape;
  const own = Object.fromEntries(Object.entries(composite).filter(([k]) => !(k in figureFields))) as Record<string, z.ZodType>;
  parts.push('### `composite`', '', `${CompositeSchema.description ?? ''}. Each panel is a chart of any kind above with its axis fields and an optional \`tag\` (default a, b, c, …).`, '', table(chartFields(own)), '');
  return parts.join('\n').trimEnd();
}
