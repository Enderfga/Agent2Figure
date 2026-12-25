/**
 * Connector geometry shared by layout (gutter and lane sizing), the router and the edge emitter:
 * clearance and lane constants, the edge-label box, and the structural relation between an edge's
 * two endpoints in the node tree. Layout and router read the same relation, so the space layout
 * reserves is the space the router uses.
 */

import { type ContainerNode, type EdgeSpec, type LayoutNode, isContainerNode } from '../spec/schema.js';
import { effectiveContainerLayout } from './layout/containers.js';
import { measureLineExtents, measureTextWidth } from './text-measure.js';

export type Side = 'left' | 'right' | 'top' | 'bottom';

/** Preferred free space between a connector and any box, frame or text. */
export const EDGE_CLEARANCE = 8;
/** Preferred distance between a connector and a parallel container frame line. */
export const EDGE_FRAME_CLEARANCE = 10;
/** Distance between two parallel connectors that share a channel. */
export const EDGE_LANE = 8;
/** Arrowhead length along the line (marker width in user units). */
export const ARROW_LENGTH = 8.5;
/** Corner radius of a rounded bend. */
export const CORNER_RADIUS = 6;
/** Straight run the arrowhead needs before a bend: the head, 6px of visible shaft, and the corner. */
export const MIN_TERMINAL_RUN = ARROW_LENGTH + 6 + CORNER_RADIUS + 1;
/** Straight run a connector leaves its source with before it may bend. */
export const MIN_START_RUN = 10;
/** Shortest gap between two directly connected siblings: arrowhead plus a visible shaft. */
export const MIN_CONNECTED_GAP = 24;
/**
 * Gap a connector needs to change lanes inside it: its start run out of the source, the bend, and
 * the arrowhead's terminal run into the target. Reflow tightens no gap a connector crosses below
 * this (or below the gap's own token, when that is smaller).
 */
export const MIN_BEND_GAP = Math.ceil(MIN_START_RUN + MIN_TERMINAL_RUN);

// ── Edge labels ──

/** Labels wider than this on one line are broken into two lines. */
export const EDGE_LABEL_WRAP_PX = 120;
const LABEL_PAD_X = 4;
const LABEL_PAD_Y = 2.5;

export interface EdgeLabelBox {
  lines: string[];
  fontPx: number;
  lineHeight: number;
  /** Height of the first line above its baseline (more than the font's ascent for tall math). */
  ascent: number;
  /** Size of the white knock-out box behind the text. */
  w: number;
  h: number;
}

/** Font size edge labels are drawn at: the small size of the type scale. */
export function edgeLabelFontPx(scale: { edgeFontPx: number }): number {
  return scale.edgeFontPx;
}

/** Splits text on spaces that are outside `{...}` groups and `$...$` math. */
function labelWords(text: string): string[] {
  const words: string[] = [];
  let depth = 0;
  let inMath = false;
  let cur = '';
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '\\' && i + 1 < text.length) {
      cur += ch + text[i + 1];
      i++;
      continue;
    }
    if (ch === '$') inMath = !inMath;
    else if (ch === '{') depth++;
    else if (ch === '}') depth = Math.max(0, depth - 1);
    if (ch === ' ' && depth === 0 && !inMath) {
      if (cur) words.push(cur);
      cur = '';
      continue;
    }
    cur += ch;
  }
  if (cur) words.push(cur);
  return words;
}

/**
 * The box an edge label occupies: one line, or two balanced lines when one line would be wider
 * than EDGE_LABEL_WRAP_PX (labels never take more than two lines). Router, layout and emitter all
 * size labels through this function.
 */
export function edgeLabelBox(label: string, scale: { edgeFontPx: number }, forceWrap = false): EdgeLabelBox {
  const fontPx = edgeLabelFontPx(scale);
  // Edge labels are set in the regular weight (emit/edges.ts), and measured as drawn
  const measure = (s: string) => measureTextWidth(s, fontPx);
  let lines = [label];
  const words = labelWords(label);
  if (words.length >= 2 && (forceWrap || measure(label) > EDGE_LABEL_WRAP_PX)) {
    let best: string[] | null = null;
    let bestW = Infinity;
    for (let k = 1; k < words.length; k++) {
      const a = words.slice(0, k).join(' ');
      const b = words.slice(k).join(' ');
      const w = Math.max(measure(a), measure(b));
      if (w < bestW) {
        bestW = w;
        best = [a, b];
      }
    }
    if (best) lines = best;
  }
  const textW = Math.max(...lines.map(measure));
  // A line holds its glyphs above and below the baseline; math (a fraction, a tall operator) can
  // reach further than plain text, and the box grows to hold it.
  const ext = lines.map((l) => measureLineExtents(l, fontPx));
  const ascent = Math.max(fontPx * 0.8, ext[0].ascent);
  const descent = Math.max(fontPx * 0.2, ext[ext.length - 1].descent);
  const lineHeight = Math.round(Math.max(fontPx * 1.15, ...ext.map((e) => e.ascent + e.descent + fontPx * 0.15)) * 10) / 10;
  return {
    lines,
    fontPx,
    lineHeight,
    ascent,
    w: Math.round((textW + LABEL_PAD_X * 2) * 10) / 10,
    h: Math.round((ascent + descent + LABEL_PAD_Y * 2 + (lines.length - 1) * lineHeight) * 10) / 10,
  };
}

/** Baselines of a label's lines when its box is centered on `cy`. */
export function edgeLabelBaselines(box: EdgeLabelBox, cy: number): number[] {
  const top = cy - box.h / 2;
  return box.lines.map((_, i) => top + LABEL_PAD_Y + box.ascent + i * box.lineHeight);
}

// ── Stop-gradient pill ──

/**
 * The `sg` pill a stop-gradient edge carries: its label is set at the small size of the type scale,
 * and the pill is sized around it.
 */
export function stopgradPill(scale: { badgeFontPx: number }): { w: number; h: number; fontPx: number } {
  const fontPx = scale.badgeFontPx;
  return { w: Math.ceil(measureTextWidth('sg', fontPx, { bold: true }) + 8), h: Math.ceil(fontPx + 3), fontPx };
}

/** Center of the `sg` pill a stop-gradient edge carries: the middle of its longest segment. */
export function stopgradPillCenter(pts: Array<{ x: number; y: number }>): { x: number; y: number } | null {
  if (pts.length < 2) return null;
  let best = 0;
  let bestLen = -1;
  for (let i = 0; i + 1 < pts.length; i++) {
    const len = Math.hypot(pts[i + 1].x - pts[i].x, pts[i + 1].y - pts[i].y);
    if (len > bestLen) {
      bestLen = len;
      best = i;
    }
  }
  return { x: (pts[best].x + pts[best + 1].x) / 2, y: (pts[best].y + pts[best + 1].y) / 2 };
}

// ── Structural relation of an edge's endpoints ──

export interface TreeIndex {
  nodes: Map<string, LayoutNode>;
  /** Root-first chain of ids from the root to the node (inclusive). */
  chains: Map<string, string[]>;
}

export function buildTreeIndex(root: LayoutNode): TreeIndex {
  const nodes = new Map<string, LayoutNode>();
  const chains = new Map<string, string[]>();
  const walk = (n: LayoutNode, chain: string[]) => {
    const next = [...chain, n.id];
    nodes.set(n.id, n);
    chains.set(n.id, next);
    if (isContainerNode(n)) for (const c of n.children) walk(c, next);
  };
  walk(root, []);
  return { nodes, chains };
}

/**
 * How an edge sits in the tree, seen from the deepest container holding both endpoints (the LCA):
 * - `ancestor`: one endpoint contains the other (no meaningful connector exists);
 * - `adjacent`: the endpoints lie in neighbouring tracks of the LCA (next to each other in a row,
 *   above each other in a column, or neighbouring cells of one grid row or column);
 * - `skip`: same row (or column) of the LCA with tracks in between; the connector bypasses them in
 *   a lane on `laneSide` of the LCA;
 * - `cross`: different rows and columns of a grid; the connector leaves and enters vertically.
 */
export interface EdgeTopology {
  relation: 'ancestor' | 'adjacent' | 'skip' | 'cross';
  lcaId: string | null;
  mode: 'row' | 'col' | 'grid' | null;
  idxA: number;
  idxB: number;
  rowA: number;
  colA: number;
  rowB: number;
  colB: number;
  /** Axis along which the connector travels between the two tracks. */
  axis: 'h' | 'v';
  /** The target lies after the source along `axis` (right of it, or below it). */
  forward: boolean;
  laneSide?: Side;
}

export function gridColumns(c: ContainerNode): number {
  return Math.max(1, Math.min(c.columns ?? 2, c.children.length));
}

/** Track (row, column) of child `idx` in container `c`. */
export function trackOf(c: ContainerNode, idx: number): { row: number; col: number } {
  const mode = effectiveContainerLayout(c);
  if (mode === 'row') return { row: 0, col: idx };
  if (mode === 'col') return { row: idx, col: 0 };
  const cols = gridColumns(c);
  return { row: Math.floor(idx / cols), col: idx % cols };
}

/**
 * Side of the LCA a bypass lane runs on. Forward bypasses in a row go over the top and backward
 * ones (feedback loops) under the bottom; in a column forward bypasses run on the right (left when
 * the right edge carries a repeat pill) and backward ones on the other side.
 */
export function skipLaneSide(lca: ContainerNode, axis: 'h' | 'v', forward: boolean): Side {
  if (axis === 'h') return forward ? 'top' : 'bottom';
  const fwd: Side = lca.repeat ? 'left' : 'right';
  if (forward) return fwd;
  return fwd === 'right' ? 'left' : 'right';
}

export function edgeTopology(edge: Pick<EdgeSpec, 'from' | 'to'>, tree: TreeIndex): EdgeTopology | null {
  const ca = tree.chains.get(edge.from);
  const cb = tree.chains.get(edge.to);
  if (!ca || !cb) return null;
  const base = { idxA: -1, idxB: -1, rowA: 0, colA: 0, rowB: 0, colB: 0, axis: 'h' as const, forward: true };
  if (ca.includes(edge.to) || cb.includes(edge.from)) {
    return { ...base, relation: 'ancestor', lcaId: null, mode: null };
  }
  let lca = -1;
  for (let i = 0; i < Math.min(ca.length, cb.length); i++) {
    if (ca[i] === cb[i]) lca = i;
    else break;
  }
  const lcaNode = lca >= 0 ? tree.nodes.get(ca[lca]) : undefined;
  if (!lcaNode || !isContainerNode(lcaNode)) return null;
  const idxA = lcaNode.children.findIndex((c) => c.id === ca[lca + 1]);
  const idxB = lcaNode.children.findIndex((c) => c.id === cb[lca + 1]);
  if (idxA < 0 || idxB < 0) return null;
  const ta = trackOf(lcaNode, idxA);
  const tb = trackOf(lcaNode, idxB);
  const common = {
    lcaId: lcaNode.id,
    mode: effectiveContainerLayout(lcaNode),
    idxA,
    idxB,
    rowA: ta.row,
    colA: ta.col,
    rowB: tb.row,
    colB: tb.col,
  };
  // Tracks holding only a hidden node between the two ends are empty paper: the ends face each other
  const clearBetween = (axis: 'row' | 'col') =>
    lcaNode.children.every((c, i) => {
      const t = trackOf(lcaNode, i);
      const [same, at, a, b] = axis === 'col' ? [t.row === ta.row, t.col, ta.col, tb.col] : [t.col === ta.col, t.row, ta.row, tb.row];
      return !same || at <= Math.min(a, b) || at >= Math.max(a, b) || Boolean(c.hidden);
    });
  if (ta.row === tb.row) {
    const forward = tb.col > ta.col;
    if (clearBetween('col')) return { ...common, relation: 'adjacent', axis: 'h', forward };
    return { ...common, relation: 'skip', axis: 'h', forward, laneSide: skipLaneSide(lcaNode, 'h', forward) };
  }
  if (ta.col === tb.col) {
    const forward = tb.row > ta.row;
    if (clearBetween('row')) return { ...common, relation: 'adjacent', axis: 'v', forward };
    return { ...common, relation: 'skip', axis: 'v', forward, laneSide: skipLaneSide(lcaNode, 'v', forward) };
  }
  return { ...common, relation: 'cross', axis: 'v', forward: tb.row > ta.row };
}

/**
 * Topologies of all edges, with bypass lanes spread over both sides of their container. A lane
 * moves to the opposite side when that side has fewer conflicts: another bypass on the same side
 * whose span interleaves with it (a < b < c < d for a→c and b→d, which must cross), or a connector
 * between neighbouring tracks that runs across the lane.
 */
export function edgeTopologies(edges: Array<Pick<EdgeSpec, 'from' | 'to' | 'fromSide' | 'toSide'>>, tree: TreeIndex): Array<EdgeTopology | null> {
  const topos = edges.map((e) => edgeTopology(e, tree));
  const placed: Array<{ lca: string; axis: 'h' | 'v'; side: Side; lo: number; hi: number }> = [];
  const interleaves = (a: { lo: number; hi: number }, b: { lo: number; hi: number }) =>
    (a.lo < b.lo && b.lo < a.hi && a.hi < b.hi) || (b.lo < a.lo && a.lo < b.hi && b.hi < a.hi);
  const adjacent = topos.filter((t): t is EdgeTopology => Boolean(t && t.relation === 'adjacent'));
  /** Connectors between neighbouring tracks of `lca` that a lane on `side` of track `track` crosses. */
  const crossings = (t: EdgeTopology, side: Side, span: { lo: number; hi: number }): number => {
    let n = 0;
    for (const a of adjacent) {
      if (a.lcaId !== t.lcaId) continue;
      if (t.axis === 'v' && a.axis === 'h' && a.rowA > span.lo && a.rowA < span.hi) {
        const gapCol = Math.min(a.colA, a.colB);
        if ((side === 'right' && gapCol === t.colA) || (side === 'left' && gapCol === t.colA - 1)) n++;
      }
      if (t.axis === 'h' && a.axis === 'v' && a.colA > span.lo && a.colA < span.hi) {
        const gapRow = Math.min(a.rowA, a.rowB);
        if ((side === 'bottom' && gapRow === t.rowA) || (side === 'top' && gapRow === t.rowA - 1)) n++;
      }
    }
    return n;
  };
  topos.forEach((t, i) => {
    if (!t || t.relation !== 'skip' || !t.laneSide || !t.lcaId) return;
    const e = edges[i];
    // Explicit equal sides choose the lane side; other explicit sides leave the lane unknown
    if (e.fromSide !== 'auto' || e.toSide !== 'auto') {
      if (e.fromSide === e.toSide && e.fromSide !== 'auto') t.laneSide = e.fromSide as Side;
      else t.laneSide = undefined;
      return;
    }
    const along = t.axis === 'h' ? [t.colA, t.colB] : [t.rowA, t.rowB];
    const span = { lo: Math.min(along[0], along[1]), hi: Math.max(along[0], along[1]) };
    const conflicts = (side: Side) =>
      placed.filter((p) => p.lca === t.lcaId && p.axis === t.axis && p.side === side && interleaves(p, span)).length + crossings(t, side, span);
    let side = t.laneSide;
    const flip: Side = side === 'top' ? 'bottom' : side === 'bottom' ? 'top' : side === 'left' ? 'right' : 'left';
    if (conflicts(flip) < conflicts(side)) side = flip;
    t.laneSide = side;
    placed.push({ lca: t.lcaId, axis: t.axis, side, ...span });
  });
  return topos;
}
