import { type EdgeSpec, type FigureSpec, type LayoutNode, isContainerNode } from '../../spec/schema.js';
import type { SolvedLayout } from '../layout.js';
import { type Palette, type SemanticRole, roleSolidFill } from '../palettes.js';
import { matrixIntensity } from '../primitives/matrix.js';
import { ARC_OPACITY } from '../primitives/token_seq.js';
import { FONT_FAMILY, measureTextWidth } from '../text-measure.js';
import { areaTint, roleStyle } from './common.js';
import { edgeStroke } from './edges.js';
import { formatRichText } from './text.js';

/** One legend row item: a role swatch or an edge-kind stroke, and its label. */
export interface LegendEntry {
  label: string;
  role?: SemanticRole;
  edgeKind?: EdgeSpec['kind'];
}

/** Roles in the order an automatic legend lists them; neutral and muted carry no meaning to explain. */
const ROLE_ORDER: SemanticRole[] = ['primary', 'trainable', 'frozen', 'aux', 'accent', 'highlight', 'danger'];
const ROLE_LABELS: Record<SemanticRole, string> = {
  primary: 'Primary',
  trainable: 'Trainable',
  frozen: 'Frozen',
  aux: 'Auxiliary',
  accent: 'Accent',
  highlight: 'Highlight',
  danger: 'Danger',
  neutral: 'Neutral',
  muted: 'Muted',
};
const EDGE_ORDER: Array<EdgeSpec['kind']> = ['residual', 'cond', 'loss', 'control', 'stopgrad', 'ema', 'loop', 'dashed'];
const EDGE_LABELS: Record<EdgeSpec['kind'], string> = {
  flow: 'Data flow',
  residual: 'Residual',
  cond: 'Conditioning',
  loss: 'Loss',
  control: 'Control',
  dashed: 'Optional path',
  stopgrad: 'Stop-gradient',
  ema: 'EMA update',
  loop: 'Feedback loop',
  zoom: 'Enlarged',
};

/**
 * How the nodes of one role are drawn, so its swatch can be drawn the same way: a gradient box, a
 * card outline, a solid fill, a dashed outline, a token chip, a tinted panel, attention arcs or
 * matrix cells.
 */
export type SwatchStyle = 'box' | 'outline' | 'solid' | 'dashed' | 'chip' | 'tinted' | 'arc' | 'cells';

/** Kinds drawn as a tinted box; the other kinds draw role-colored marks on white (or no) cards. */
const BOX_KINDS = new Set(['module', 'io', 'op', 'note', 'trapezoid', 'equation']);

/**
 * Each node's role with the way it is drawn (token groups count as chips of their group role). A
 * role-colored container draws a frame in that role's stroke; it is marked so leaves outvote it.
 */
function roleRenderings(root: LayoutNode): Array<{ role: SemanticRole; style: SwatchStyle; container?: boolean }> {
  const out: Array<{ role: SemanticRole; style: SwatchStyle; container?: boolean }> = [];
  const walk = (n: LayoutNode): void => {
    if (n.hidden) return;
    if (isContainerNode(n)) {
      if (n.role) out.push({ role: n.role, style: n.frame === 'tinted' ? 'tinted' : 'outline', container: true });
      n.children.forEach(walk);
      return;
    }
    if (n.kind === 'token_seq') {
      for (const g of n.groups) out.push({ role: g.role, style: 'chip' });
      // A strip draws its own role in its frame, or frameless only in its attention arcs
      if (n.role) out.push({ role: n.role, style: n.frameless && n.attentionArcs ? 'arc' : 'outline' });
      return;
    }
    if (n.kind === 'cells') {
      const own = new Set(n.rows.flat().flatMap((c) => (typeof c === 'object' && c.role ? [c.role] : [])));
      for (const role of own) if (role !== n.role) out.push({ role, style: 'box' });
    }
    if (!n.role) return;
    if (n.kind === 'matrix' && n.frameless) {
      out.push({ role: n.role, style: 'cells' });
      return;
    }
    const solid = (n.kind === 'module' || n.kind === 'trapezoid') && n.emphasis === 'solid';
    const dashed = n.kind === 'io' && n.dashed;
    out.push({ role: n.role, style: solid ? 'solid' : dashed ? 'dashed' : BOX_KINDS.has(n.kind) ? 'box' : 'outline' });
  };
  walk(root);
  return out;
}

/** Roles the figure's nodes are drawn in, and the edge kinds its edges use. */
export function usedRolesAndEdges(spec: FigureSpec): { roles: Set<SemanticRole>; edges: Set<EdgeSpec['kind']> } {
  return {
    roles: new Set(roleRenderings(spec.root).map((r) => r.role)),
    edges: new Set(spec.edges.map((e) => e.kind)),
  };
}

/**
 * The legend's entries: the spec's own list, or for `legend: "auto"` one entry per meaningful role
 * the nodes use and per edge kind other than plain flow the edges use.
 */
export function resolveLegend(spec: FigureSpec): LegendEntry[] {
  if (!spec.legend) return [];
  if (spec.legend !== 'auto') return spec.legend;
  const { roles, edges } = usedRolesAndEdges(spec);
  return [
    ...ROLE_ORDER.filter((r) => roles.has(r)).map((r) => ({ label: ROLE_LABELS[r], role: r })),
    ...EDGE_ORDER.filter((k) => edges.has(k)).map((k) => ({ label: EDGE_LABELS[k], edgeKind: k })),
  ];
}

/**
 * The swatch style of a role: how most of its leaves are drawn (solid emphasis, dashed outline,
 * token chip, card outline or plain box), or its containers' frame when no leaf uses it; an unused
 * role draws a plain box.
 */
export function roleSwatchStyle(spec: FigureSpec, role: SemanticRole): SwatchStyle {
  const all = roleRenderings(spec.root).filter((r) => r.role === role);
  const leaves = all.filter((r) => !r.container);
  const counts = new Map<SwatchStyle, number>();
  // A token group and a strip's attention arcs count half: they are details next to a node drawn in the role.
  for (const r of leaves.length > 0 ? leaves : all) counts.set(r.style, (counts.get(r.style) ?? 0) + (r.style === 'chip' || r.style === 'arc' ? 0.5 : 1));
  let best: SwatchStyle = 'box';
  let bestN = counts.get('box') ?? 0;
  for (const [style, n] of counts) {
    if (n > bestN) {
      best = style;
      bestN = n;
    }
  }
  return best;
}

const SWATCH_W = 24;
const LABEL_GAP = 8;
const ITEM_GAP = 22;

/** Height of one legend row. */
export const LEGEND_ROW_H = 24;

/** Width one legend item takes in a legend row. */
export function legendItemWidth(entry: LegendEntry, fontSize: number): number {
  return SWATCH_W + LABEL_GAP + measureTextWidth(entry.label, fontSize) + ITEM_GAP;
}

/**
 * Items packed into rows no wider than `maxW` (in order; an item wider than `maxW` gets its own row),
 * balanced: as many rows as packing at `maxW` needs, at the narrowest width that keeps that count, so
 * the last row never holds one entry under full rows.
 */
export function legendRows(entries: LegendEntry[], fontSize: number, maxW: number): LegendEntry[][] {
  const greedy = packLegendRows(entries, fontSize, maxW);
  if (greedy.length < 2) return greedy;
  let lo = Math.max(...entries.map((e) => legendItemWidth(e, fontSize) - ITEM_GAP));
  let hi = maxW;
  if (lo >= hi) return greedy;
  for (let i = 0; i < 16 && hi - lo > 0.5; i++) {
    const mid = (lo + hi) / 2;
    if (packLegendRows(entries, fontSize, mid).length <= greedy.length) hi = mid;
    else lo = mid;
  }
  return packLegendRows(entries, fontSize, hi);
}

/** Items packed greedily into rows no wider than `maxW`. */
function packLegendRows(entries: LegendEntry[], fontSize: number, maxW: number): LegendEntry[][] {
  const rows: LegendEntry[][] = [];
  let row: LegendEntry[] = [];
  let w = 0;
  for (const e of entries) {
    const iw = legendItemWidth(e, fontSize);
    if (row.length > 0 && w + iw - ITEM_GAP > maxW) {
      rows.push(row);
      row = [];
      w = 0;
    }
    row.push(e);
    w += iw;
  }
  if (row.length > 0) rows.push(row);
  return rows;
}

/** Drawn width of each legend row. */
export function legendRowWidths(entries: LegendEntry[], fontSize: number, maxW: number): number[] {
  return legendRows(entries, fontSize, maxW).map((r) => r.reduce((a, e) => a + legendItemWidth(e, fontSize), 0) - ITEM_GAP);
}

/** The shading pattern of the first frameless matrix drawn in `role`. */
function firstMatrixPattern(root: LayoutNode, role: SemanticRole): 'dense' | 'causal' | 'diag' | 'sparse' {
  const walk = (n: LayoutNode): 'dense' | 'causal' | 'diag' | 'sparse' | undefined => {
    if (isContainerNode(n)) {
      for (const c of n.children) {
        const p = walk(c);
        if (p) return p;
      }
      return undefined;
    }
    return n.kind === 'matrix' && n.role === role ? n.pattern : undefined;
  };
  return walk(root) ?? 'dense';
}

/** The swatch and label of one legend item, the swatch's left edge at x, centered on cy. */
function legendItem(spec: FigureSpec, palette: Palette, item: LegendEntry, x: number, cy: number, fs: number): string[] {
  const parts: string[] = [];
  if (item.role) {
    const rs = roleStyle(palette, item.role);
    const style = roleSwatchStyle(spec, item.role);
    const sw = style === 'chip' ? 16 : 20;
    const sh = style === 'chip' ? 14 : 13;
    const sx = x + (SWATCH_W - sw) / 2;
    const sy = cy - sh / 2;
    const box = `x="${sx.toFixed(1)}" y="${sy.toFixed(1)}" width="${sw}" height="${sh}"`;
    if (style === 'solid') {
      parts.push(`<rect class="a2f-legend-swatch" ${box} rx="${Math.min(4, palette.radius.md / 2)}" fill="${roleSolidFill(rs)}"/>`);
    } else if (style === 'tinted') {
      parts.push(
        `<rect class="a2f-legend-swatch" ${box} rx="${Math.min(4, palette.radius.md / 2)}" fill="${areaTint(rs)}" stroke="${rs.stroke}" stroke-width="${palette.stroke.container}"/>`,
      );
    } else if (style === 'arc') {
      // Two attention arcs over a baseline of tokens, at the strip's own opacity
      const base = sy + sh;
      parts.push(
        `<path class="a2f-legend-swatch" d="M ${sx.toFixed(1)} ${base.toFixed(1)} Q ${(sx + sw / 2).toFixed(1)} ${(sy - 4).toFixed(1)} ${(sx + sw).toFixed(1)} ${base.toFixed(1)}" fill="none" stroke="${rs.stroke}" stroke-width="${palette.stroke.thin}" opacity="${ARC_OPACITY}"/>`,
        `<path class="a2f-legend-swatch" d="M ${(sx + sw * 0.3).toFixed(1)} ${base.toFixed(1)} Q ${(sx + sw / 2).toFixed(1)} ${(sy + sh / 2).toFixed(1)} ${(sx + sw * 0.7).toFixed(1)} ${base.toFixed(1)}" fill="none" stroke="${rs.stroke}" stroke-width="${palette.stroke.thin}" opacity="${ARC_OPACITY}"/>`,
      );
    } else if (style === 'cells') {
      // The first two rows and columns of the role's matrix, at the matrix's own shading
      const pattern = firstMatrixPattern(spec.root, item.role);
      const cell = (sh - 1.5) / 2;
      const x0 = sx + (sw - 2 * cell - 1.5) / 2;
      for (let r = 0; r < 2; r++) {
        for (let c = 0; c < 2; c++) {
          parts.push(
            `<rect class="a2f-legend-swatch" x="${(x0 + c * (cell + 1.5)).toFixed(1)}" y="${(sy + r * (cell + 1.5)).toFixed(1)}" width="${cell.toFixed(1)}" height="${cell.toFixed(1)}" rx="1" fill="${rs.stroke}" fill-opacity="${matrixIntensity(pattern, r, c).toFixed(2)}"/>`,
          );
        }
      }
    } else if (style === 'chip') {
      parts.push(
        `<rect class="a2f-legend-swatch" ${box} rx="${Math.min(4, palette.radius.sm)}" fill="${rs.fill}" stroke="${rs.stroke}" stroke-width="${palette.stroke.thin}"/>`,
      );
    } else {
      const dash = style === 'dashed' ? ' stroke-dasharray="4 2.5"' : '';
      const fill = style === 'outline' ? '#FFFFFF' : `url(#grad-${item.role})`;
      parts.push(
        `<rect class="a2f-legend-swatch" ${box} rx="${Math.min(4, palette.radius.md / 2)}" fill="${fill}" stroke="${rs.stroke}" stroke-width="${palette.stroke.frame}"${dash}/>`,
      );
    }
  } else if (item.edgeKind) {
    const st = edgeStroke(palette, item.edgeKind);
    parts.push(
      `<line class="a2f-legend-swatch" x1="${x.toFixed(1)}" y1="${cy.toFixed(1)}" x2="${(x + SWATCH_W).toFixed(1)}" y2="${cy.toFixed(1)}" stroke="${st.color}" stroke-width="${st.width}" stroke-linecap="${st.linecap}" ${st.dash}/>`,
    );
  }
  parts.push(
    `<text x="${(x + SWATCH_W + LABEL_GAP).toFixed(1)}" y="${(cy + fs * 0.33).toFixed(1)}" font-family="${FONT_FAMILY}" ` +
      `font-size="${fs}" fill="${palette.subInk}">${formatRichText(item.label)}</text>`,
  );
  return parts;
}

/**
 * Emits the optional legend footer in the layout's legend band, one centered row after another. Each role swatch is drawn
 * like the nodes it stands for (gradient box, solid fill, dashed outline or token chip); each edge
 * kind as a stroke with that kind's color, width and dash.
 */
export function emitLegend(spec: FigureSpec, layout: SolvedLayout, palette: Palette): string[] {
  const scale = layout.scale;
  const entries = resolveLegend(spec);
  const legendParts: string[] = [];
  if (entries.length === 0 || !layout.legendRect) return legendParts;
  const lr = layout.legendRect;
  const fs = scale.subFontPx;

  legendParts.push(
    `<line x1="${lr.x.toFixed(1)}" y1="${(lr.y - 4).toFixed(1)}" x2="${(lr.x + lr.w).toFixed(1)}" y2="${(lr.y - 4).toFixed(1)}" stroke="${palette.panelStroke}" stroke-width="${palette.stroke.hairline}"/>`,
  );

  legendRows(entries, fs, lr.w).forEach((row, ri) => {
    const widths = row.map((e) => legendItemWidth(e, fs));
    const rowW = widths.reduce((a, b) => a + b, 0) - ITEM_GAP;
    let x = lr.x + Math.max(0, (lr.w - rowW) / 2);
    const cy = lr.y + LEGEND_ROW_H * ri + LEGEND_ROW_H / 2;
    row.forEach((item, idx) => {
      legendParts.push(...legendItem(spec, palette, item, x, cy, fs));
      x += widths[idx];
    });
  });
  return legendParts;
}
