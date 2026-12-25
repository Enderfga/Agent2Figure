import { containerHasFrame } from '../compiler/layout/containers.js';
import type { Diagnostic, JsonPath } from './errors.js';
import { objectKeys } from './errors.js';
import { EdgeSpecSchema, type FigureSpec, type LayoutNode, cellText, isContainerNode, layoutNodeOptions } from './schema.js';
import { texOutsideMathDiagnostics } from './tex-lint.js';

type At = (path: JsonPath, d: Omit<Diagnostic, 'path' | 'context'>, ctxPath?: JsonPath) => Diagnostic;

let styleFieldCache: string[] | undefined;

/** Every field a style may set: fields of any node kind or of edges, minus identity and structure. */
export function styleFieldNames(): string[] {
  if (styleFieldCache) return styleFieldCache;
  const names = new Set<string>();
  for (const option of layoutNodeOptions()) for (const k of objectKeys(option)) names.add(k);
  for (const k of objectKeys(EdgeSpecSchema)) names.add(k);
  for (const k of ['id', 'children', 'from', 'to']) names.delete(k);
  styleFieldCache = [...names].sort();
  return styleFieldCache;
}

/** Leaf kinds that draw `icon` (code only when it has a title bar). */
export const ICON_KINDS = [
  'module',
  'io',
  'code',
  'trapezoid',
  'graph',
  'flow_field',
  'trajectory',
  'density',
  'token_seq',
  'tensor',
  'matrix',
  'chart_mini',
  'volume3d',
  'asset',
  'cells',
] as const;

/**
 * Fields that validate but would not change the drawing in this context: every one is reported as
 * a warning (`ignored_field`), so nothing in a spec is silently dropped. tests/spec-fields.test.ts
 * compiles every optional field and checks that the warnings here match the fields that really do
 * not change the output.
 *
 * The spec may be one the schema already parsed (with its defaults filled in), so a field is taken
 * as set only when it differs from what absence means: fields a rule here reads have no schema
 * default (volume3d count, trajectory waypoints), or are compared with their default.
 */
export function lintFigureSpec(spec: FigureSpec, at: At): Diagnostic[] {
  const out: Diagnostic[] = [];
  const ignored = (path: JsonPath, message: string, hint?: string) =>
    out.push(at(path, { severity: 'warning', code: 'ignored_field', message, ...(hint ? { hint } : {}) }, path.slice(0, -1)));

  const leaf = (n: Exclude<LayoutNode, { children: LayoutNode[] }>, p: JsonPath) => {
    if ('icon' in n && n.icon && !(ICON_KINDS as readonly string[]).includes(n.kind)) {
      ignored([...p, 'icon'], `"icon" is not drawn on ${n.kind}`, `icons are drawn on ${ICON_KINDS.join(', ')} (code with a title)`);
    }
    switch (n.kind) {
      case 'code':
        if (n.icon && !n.title) ignored([...p, 'icon'], 'a code card draws its icon in the title bar, and it has no title', 'add a title');
        break;
      case 'module':
        if (n.emphasis === 'muted') ignored([...p, 'emphasis'], 'emphasis "muted" draws the same as "normal"', 'use role "muted" for a de-emphasized box');
        break;
      case 'op':
        if (n.label) ignored([...p, 'label'], 'an op does not draw its label', 'name the operation with an edge label or a note next to it');
        break;
      case 'tensor':
        if (n.shape === 'patches' && n.count !== undefined) ignored([...p, 'count'], 'count is drawn only for shape "tokens" or "slices"', 'use rows and cols for patches');
        if (n.shape !== 'patches') {
          for (const f of ['rows', 'cols'] as const) {
            if (n[f] !== undefined) ignored([...p, f], `${f} is drawn only for shape "patches"`, 'use count for tokens and slices');
          }
        }
        break;
      case 'chart_mini':
        if (n.chartType === 'flow') ignored([...p, 'chartType'], 'chartType "flow" draws the same as "line"', 'use "line"');
        if (n.highlightIndex !== undefined) {
          if (n.highlightIndex >= (n.values?.length ?? 4)) {
            const count = n.values?.length ?? 4;
            out.push(
              at(
                [...p, 'highlightIndex'],
                {
                  severity: 'warning',
                  code: 'out_of_range',
                  message: `highlightIndex ${n.highlightIndex} is past the last of ${count} values, so no value is marked`,
                  hint: `use 0–${count - 1}`,
                },
                p,
              ),
            );
          }
        }
        break;
      case 'asset':
        if (n.size === 'fit' && n.widthMm !== undefined) ignored([...p, 'size'], 'has no effect beside widthMm');
        for (const f of ['maskedPatches', 'focusPatches'] as const) {
          if (!n[f]?.length) continue;
          if (!n.patches) ignored([...p, f], `${f} is drawn only when the image is cut into patches`, 'set patches: { rows, cols }');
          else if (n[f].some((i) => i >= n.patches!.rows * n.patches!.cols)) {
            out.push(at([...p, f], { severity: 'warning', code: 'out_of_range', message: `${f} names a patch past the last of ${n.patches.rows * n.patches.cols}`, hint: 'patches are numbered from 0 in reading order' }, p));
          }
        }
        break;
      case 'cells': {
        if (n.icon && !n.label) ignored([...p, 'icon'], 'an icon stands beside the label, and there is none', 'add a label');
        const width = Math.max(...n.rows.map((r) => r.length));
        if (n.rowLabels && n.rowLabels.length !== n.rows.length) {
          out.push(at([...p, 'rowLabels'], { severity: 'warning', code: 'label_count', message: `${n.rowLabels.length} row labels for ${n.rows.length} rows` }, p));
        }
        if (n.colLabels && n.colLabels.length !== width) {
          out.push(at([...p, 'colLabels'], { severity: 'warning', code: 'label_count', message: `${n.colLabels.length} column labels for ${width} columns` }, p));
        }
        n.spans?.forEach((s, i) => {
          if (s.to < s.from || s.to >= width) {
            out.push(at([...p, 'spans', i], { severity: 'warning', code: 'out_of_range', message: `span ${s.from}–${s.to} does not lie on the ${width} columns`, hint: 'columns are numbered from 0, both ends included' }, p));
          } else if (n.spans!.slice(0, i).some((o) => o.from <= s.to && s.from <= o.to)) {
            out.push(at([...p, 'spans', i], { severity: 'warning', code: 'span_overlap', message: 'spans overlap, and they share one line under the cells' }, p));
          }
        });
        if (n.shade && !n.rows.some((r) => r.some((c) => cellText(c) !== '' && Number.isFinite(Number(cellText(c)))))) {
          ignored([...p, 'shade'], 'shade colors cells by their number, and no cell holds one', 'write numbers in the cells, or mark cells instead');
        }
        break;
      }
      case 'symbol':
        if (n.labelSide === 'top' && !n.label && !n.sublabel) ignored([...p, 'labelSide'], 'there is no label to place');
        if (n.role && !n.label && !n.sublabel) {
          ignored([...p, 'role'], "role colors a symbol's caption, and this symbol has none", 'the drawing keeps its own colors');
        }
        break;
      case 'flow_field':
        if (n.vectorLabel !== undefined && n.style !== 'ode' && n.style !== 'meanflow') {
          ignored([...p, 'vectorLabel'], `vectorLabel is drawn only for the "ode" and "meanflow" styles`);
        }
        if (n.chordLabel !== undefined && n.style !== 'meanflow') ignored([...p, 'chordLabel'], `chordLabel is drawn only for the "meanflow" style`);
        break;
      case 'volume3d':
        if (n.style === 'cube' && n.count !== undefined) ignored([...p, 'count'], 'count is drawn only for the "pyramid" and "filmstrip" styles');
        break;
      case 'trajectory':
        if (n.variant !== 'single') {
          if (n.waypoints !== undefined) ignored([...p, 'waypoints'], `waypoints is drawn only for variant "single"`);
          if (n.ribbon === false) ignored([...p, 'ribbon'], `ribbon is drawn only for variant "single"`);
        }
        break;
      default:
        break;
    }
  };

  const walk = (n: LayoutNode, p: JsonPath) => {
    if (!isContainerNode(n)) {
      leaf(n, p);
      return;
    }
    const header = Boolean(n.title || n.stepTag || n.badge);
    const layout = n.kind === 'panel' ? (n.layout ?? 'col') : n.kind === 'stack' ? (n.layout ?? 'col') : n.kind;
    const framed = containerHasFrame(n);
    if (n.subtitle && !header) ignored([...p, 'subtitle'], 'a subtitle is drawn only under a header', 'add a title, stepTag or badge');
    if (n.role && !framed) {
      ignored([...p, 'role'], `role colors a container's frame and header, and this ${n.kind} has none`, 'set a frame or a title, or give the role to its children');
    }
    if (n.frame === 'tinted' && !n.role) ignored([...p, 'frame'], 'a tinted frame takes its fill from role, and none is set', 'set a role, or use frame "card"');
    if (n.kind === 'panel' && n.columns !== undefined && layout !== 'grid') {
      ignored([...p, 'columns'], 'columns applies only to layout "grid"', 'set layout "grid" or remove columns');
    }
    if (n.divider === 'dashed' && layout === 'grid') ignored([...p, 'divider'], 'dividers are drawn between the children of a row or a column, not a grid');
    n.children.forEach((c, i) => {
      if (c.onAxis && (layout !== 'col' || framed)) ignored([...p, 'children', i, 'onAxis'], 'onAxis is read only in a column without a frame', 'wrap the node and what stands above or below it in a col');
    });
    n.children.forEach((c, i) => walk(c, [...p, 'children', i]));
  };
  walk(spec.root, ['root']);

  out.push(...legendCoverage(spec, at));
  out.push(...unconnected(spec, at));
  const marks = new Map<string, Set<string>>();
  const collect = (n: LayoutNode): void => {
    if (isContainerNode(n)) n.children.forEach(collect);
    else if (n.kind === 'asset') marks.set(n.id, new Set((n.marks ?? []).flatMap((m) => (m.id ? [m.id] : []))));
  };
  collect(spec.root);
  spec.edges.forEach((e, i) => {
    if (e.kind === 'zoom') for (const f of ['label', 'role'] as const) if (e[f] !== undefined) ignored(['edges', i, f], 'is not drawn on a zoom, which is two thin lines');
    if (e.fromMark === undefined) return;
    if (e.kind !== 'zoom') ignored(['edges', i, 'fromMark'], 'is read only by an edge of kind "zoom"');
    else if (!marks.get(e.from)?.has(e.fromMark)) ignored(['edges', i, 'fromMark'], `"${e.from}" has no mark with id "${e.fromMark}"`, 'give a mark of that picture this id');
  });
  out.push(...texOutsideMathDiagnostics(spec, at));
  if (spec.constraints?.forbidOverlap === false) {
    ignored(['constraints', 'forbidOverlap'], 'has no effect: the compiler never lets nodes overlap');
  }
  if (spec.constraints?.orthogonalOnly === false) {
    ignored(['constraints', 'orthogonalOnly'], 'has no effect: the compiler routes every edge orthogonally');
  }
  return out;
}

/** Kinds that stand for something the method takes in, works on or gives out. */
const CARRIES = new Set(['asset', 'symbol', 'tensor', 'volume3d', 'cells', 'token_seq', 'module', 'trapezoid', 'io', 'graph']);

/**
 * Parts no arrow touches, in a figure whose other parts are connected. An input drawn without its
 * arrow is the error readers of generated method figures report most, and the easiest to overlook.
 */
function unconnected(spec: FigureSpec, at: At): Diagnostic[] {
  const ends = new Set(spec.edges.flatMap((e) => [e.from, e.to]));
  const loose: Array<{ id: string; path: JsonPath }> = [];
  let joined = 0;
  /** `held`: an arrow reaches a container around the node, or a node drawn as one group with it. */
  const walk = (n: LayoutNode, path: JsonPath, held: boolean): void => {
    if (n.hidden) return;
    const here = held || ends.has(n.id);
    if (isContainerNode(n)) {
      // An unframed column of a picture and its words is one thing: an arrow to either reaches it
      const group = !here && n.kind === 'col' && !n.frame && n.children.length <= 3 && n.children.some((c) => ends.has(c.id));
      n.children.forEach((c, i) => walk(c, [...path, 'children', i], here || group));
      return;
    }
    if (!CARRIES.has(n.kind)) return;
    if (here) joined++;
    else loose.push({ id: n.id, path });
  };
  walk(spec.root, ['root'], false);
  // Where most parts stand free, the figure is a comparison or a gallery, not a flow
  if (joined < 3 || loose.length === 0 || loose.length > joined) return [];
  return [
    at(loose[0].path, {
      severity: 'warning',
      code: 'unconnected',
      message: `no arrow reaches or leaves ${loose.map((l) => `"${l.id}"`).join(', ')}`,
      hint: 'if the method uses or produces it, draw where it goes; if it is only an illustration, leave it as it is',
    }),
  ];
}

/**
 * Mismatches between an explicit legend and what the figure draws. A legend is a key the author
 * curates, so it is held only to what it sets out to explain:
 *
 * - a legend with role entries should explain every role a leaf is filled with (neutral and muted
 *   need no entry; the role of a container frame or of a token group is a tint, not a key);
 * - a legend should explain every edge kind other than plain flow;
 * - a role entry should match some node (leaf, container or token group).
 */
function legendCoverage(spec: FigureSpec, at: At): Diagnostic[] {
  const legend = spec.legend;
  if (!Array.isArray(legend) || legend.length === 0) return [];
  const leafRoles = new Set<string>();
  const anyRoles = new Set<string>();
  const walk = (n: LayoutNode): void => {
    if (n.role) anyRoles.add(n.role);
    if (isContainerNode(n)) n.children.forEach(walk);
    else {
      if (n.role) leafRoles.add(n.role);
      if (n.kind === 'token_seq') for (const g of n.groups) anyRoles.add(g.role);
      if (n.kind === 'cells') for (const c of n.rows.flat()) if (typeof c === 'object' && c.role) anyRoles.add(c.role);
    }
  };
  walk(spec.root);
  const legendRoles = new Set<string>(legend.flatMap((it) => (it.role ? [it.role] : [])));
  const legendEdges = new Set<string>(legend.flatMap((it) => (it.edgeKind ? [it.edgeKind] : [])));
  const out: Diagnostic[] = [];
  const warn = (path: JsonPath, message: string, hint?: string) =>
    out.push(at(path, { severity: 'warning', code: 'legend_coverage', message, ...(hint ? { hint } : {}) }));
  if (legendRoles.size > 0) {
    for (const r of leafRoles) {
      if (r !== 'neutral' && r !== 'muted' && !legendRoles.has(r)) {
        warn(['legend'], `the legend has no entry for role "${r}", which nodes use`, 'add one or use legend: "auto"');
      }
    }
  }
  legend.forEach((it, i) => {
    if (it.role && !anyRoles.has(it.role)) warn(['legend', i, 'role'], `the legend entry for role "${it.role}" matches no node`);
  });
  for (const k of new Set(spec.edges.map((e) => e.kind))) {
    if (k !== 'flow' && k !== 'zoom' && !legendEdges.has(k)) warn(['legend'], `the legend has no entry for edge kind "${k}", which edges use`);
  }
  return out;
}
