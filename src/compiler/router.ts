/**
 * Orthogonal connector router.
 *
 * Guarantees, for every edge it draws:
 * - no segment enters any node's cell (its visible ink and the title/caption text around it) or any
 *   container's header text, except the endpoint's own perpendicular approach to its port;
 * - an edge attached to a container stays outside that container, so it never crosses its children;
 * - no two edges share a collinear segment: each runs in its own lane, except the members of an
 *   explicit bus (a fan-out from one port or a fan-in to one port), which share a trunk and get a
 *   junction dot where they split;
 * - the arrowhead sits on a straight run of at least MIN_TERMINAL_RUN (no head on a bend);
 * - labels never sit on another edge, a node, a frame line, header text or another label.
 * When no such route exists the edge is not drawn and a hard diagnostic is reported instead.
 *
 * Pipeline: sides from the edge's place in the tree (edgeTopology) → ports spread per side, ordered
 * by where each connector goes → A* on a sparse orthogonal grid with costs for bends, crossings,
 * lane proximity, clearance and frame hugging → port reordering from the first routes and a second
 * pass → labels placed against the final geometry.
 */

import { type EdgeSpec, type FigureSpec, type LeafNode, isContainerNode } from '../spec/schema.js';
import {
  ARROW_LENGTH,
  CORNER_RADIUS,
  EDGE_CLEARANCE,
  EDGE_FRAME_CLEARANCE,
  EDGE_LANE,
  type EdgeLabelBox,
  type EdgeTopology,
  MIN_CONNECTED_GAP,
  MIN_START_RUN,
  MIN_TERMINAL_RUN,
  type Side,
  type TreeIndex,
  buildTreeIndex,
  edgeLabelBox,
  edgeTopologies,
  stopgradPill,
  stopgradPillCenter,
} from './edge-geometry.js';
import type { Rect, SolvedLayout, SolvedNode } from './layout.js';
import { containerHeaderBoxes, containerHeaderLayout } from './layout/container-header.js';
import { containerHasFrame, containerPadding } from './layout/containers.js';
import { type MeasureContext, leafBandText, leafInkDepth } from './primitives/index.js';
import { type FunnelOutline, trapezoidOutline } from './primitives/trapezoid.js';
import { withTypesetting } from './text-measure.js';

export type { Side } from './edge-geometry.js';

export interface Point {
  x: number;
  y: number;
}

export interface RoutedEdge {
  id: string;
  spec: EdgeSpec;
  fromSide: Side;
  toSide: Side;
  start: Point;
  end: Point;
  /** Strictly orthogonal polyline (every consecutive pair shares x or y); empty when not drawn. */
  points: Point[];
  /** Center of the label box. */
  labelPos?: Point;
  label?: EdgeLabelBox;
  /** Points where a bus trunk splits (fan-out) or merges (fan-in) that this edge draws as dots. */
  junctions?: Point[];
  /** Bus junctions on this edge's path: its bends there stay sharp. */
  sharpCorners?: Point[];
  /** Set when the edge could not be drawn without breaking a routing guarantee. */
  error?: string;
}

export interface RoutingDiagnostic {
  edgeId: string;
  severity: 'hard' | 'soft';
  code:
    | 'edge_to_ancestor'
    | 'route_failed'
    | 'label_crowded'
    | 'port_crowded'
    | 'arrow_cramped'
    | 'lane_shared'
    | 'side_overridden'
    | 'routing_budget';
  message: string;
}

/**
 * Free space the drawing lacked: a box of w×h around `at` (a crowded label, a cramped arrow), or,
 * with `pad`, room between a framed container's children and its frame on one side (w for the left
 * and right sides, h for the top and bottom): added to what it has, or, with `atLeast`, a lane of
 * that size. `weight` says how much the drawing suffers without it (1 unless said).
 */
export interface SpaceRequest {
  at: Point;
  w: number;
  h: number;
  pad?: { container: string; side: Side; atLeast?: boolean };
  weight?: number;
  /** Other places the same room would serve, tried in order when `at` lies in no gap or padding. */
  alternatives?: Array<{ at: Point; w: number; h: number }>;
}

/** A connector leaving the container that holds both its ends weighs this many crowded labels. */
const EXIT_REQUEST_WEIGHT = 10;

export interface RoutingResult {
  edges: RoutedEdge[];
  diagnostics: RoutingDiagnostic[];
  /** Where more room between tracks would let the router keep every guarantee. */
  space: SpaceRequest[];
}

/**
 * Search effort one compile may spend on routing, in A* expansions, shared by every routing of the
 * figure (space rounds, the cold-read view). Each edge is always routed; once the budget is spent
 * the passes that only make a drawing cleaner (a second port order, side alternatives,
 * untangling) and further layout rounds are skipped, and a soft `routing_budget` diagnostic says so.
 * Real figures use well under a tenth of it.
 */
export interface RoutingBudget {
  remaining: number;
}

export const ROUTING_BUDGET_EXPANSIONS = 10_000_000;

export function routingBudget(): RoutingBudget {
  return { remaining: ROUTING_BUDGET_EXPANSIONS };
}

/** The budget of the routing in progress (routing is synchronous; set by routeEdgesDetailed). */
let activeBudget: RoutingBudget | null = null;

function overBudget(): boolean {
  return activeBudget !== null && activeBudget.remaining <= 0;
}

// ── Tunables ──

const BEND_COST = 28;
const CROSS_COST = 70;
const FRAME_CROSS_COST = 6;
/** Crossing the frame of the container that holds both ends: leaving it and coming back in. */
const HOME_EXIT_COST = 40 * FRAME_CROSS_COST;
/**
 * Per px of a run along a container's header band (between its title and its children): of a
 * container holding neither end, and of one holding an end (where layout opens a lane on request).
 */
const BAND_RUN_COST = 1.5;
const OWN_BAND_RUN_COST = 0.5;
/** Per px of passing through the header band of a container holding neither end. */
const BAND_CROSS_COST = 1.5;
const FRAME_NEAR = EDGE_FRAME_CLEARANCE;
const MIN_SEPARATION = 5; // parallel connectors closer than this read as one line
const PORT_PITCH = 16; // preferred spacing between ports on one side
const MIN_PORT_PITCH = 12; // below this, same-kind connectors merge into a bus
const ARROW_ZONE = MIN_TERMINAL_RUN - CORNER_RADIUS;
const TEXT_BAND = 10; // a gap this wide between a leaf's ink and its cell holds text
const BAND_TEXT_CLEARANCE = 6; // between an approach and the leaf's own text it passes in its band
const MAX_EXPANSIONS = 400_000;
const BLOCK_REACH = 2 * MIN_TERMINAL_RUN + EDGE_LANE; // a sibling this close in front blocks a side
const HUG = 2; // a segment this close to a box runs along its outline
const SHORT_RUN = 2 * CORNER_RADIUS; // an interior run shorter than this cannot hold its two rounded corners
const HAIRPIN_RUN = MIN_CONNECTED_GAP; // turning back closer than this reads as a hairpin
const HOOK_COST = 4 * BEND_COST; // turning back the way it came around a run under SHORT_RUN: a hook
const HAIRPIN_COST = 2 * BEND_COST; // turning back around a run under HAIRPIN_RUN
const JOG_COST = 2 * BEND_COST; // turning on the same way around a run under SHORT_RUN: a step
const STEP_COST = BEND_COST; // turning on the same way around a run under HAIRPIN_RUN: a Z-step

// ── Small geometry helpers ──

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

function sideNormal(side: Side): Point {
  switch (side) {
    case 'left':
      return { x: -1, y: 0 };
    case 'right':
      return { x: 1, y: 0 };
    case 'top':
      return { x: 0, y: -1 };
    case 'bottom':
      return { x: 0, y: 1 };
  }
}

function opposite(side: Side): Side {
  return side === 'left' ? 'right' : side === 'right' ? 'left' : side === 'top' ? 'bottom' : 'top';
}

function isHorizontalSide(side: Side): boolean {
  return side === 'left' || side === 'right';
}

function inflate(r: Rect, pad: number): Rect {
  return { x: r.x - pad, y: r.y - pad, w: r.w + pad * 2, h: r.h + pad * 2 };
}

function rectsOverlap(a: Rect, b: Rect, eps = 0): boolean {
  return a.x < b.x + b.w - eps && a.x + a.w > b.x + eps && a.y < b.y + b.h - eps && a.y + a.h > b.y + eps;
}

function overlap1(a0: number, a1: number, b0: number, b1: number): number {
  return Math.min(Math.max(a0, a1), Math.max(b0, b1)) - Math.max(Math.min(a0, a1), Math.min(b0, b1));
}

/** True when segment ab passes through the open interior of r. */
function segmentHitsRect(a: Point, b: Point, r: Rect, eps = 0.5): boolean {
  const x0 = r.x + eps;
  const x1 = r.x + r.w - eps;
  const y0 = r.y + eps;
  const y1 = r.y + r.h - eps;
  if (x0 >= x1 || y0 >= y1) return false;
  if (Math.abs(a.x - b.x) < 0.05) {
    if (a.x <= x0 || a.x >= x1) return false;
    return Math.max(a.y, b.y) > y0 && Math.min(a.y, b.y) < y1;
  }
  if (a.y <= y0 || a.y >= y1) return false;
  return Math.max(a.x, b.x) > x0 && Math.min(a.x, b.x) < x1;
}

function pathLength(pts: Point[]): number {
  let d = 0;
  for (let i = 0; i + 1 < pts.length; i++) d += Math.abs(pts[i + 1].x - pts[i].x) + Math.abs(pts[i + 1].y - pts[i].y);
  return d;
}

/** Cuts out every stretch in which a path comes back across itself. */
export function withoutLoops(pts: Point[]): Point[] {
  for (let i = 0; i + 1 < pts.length; i++) {
    for (let j = pts.length - 2; j > i + 1; j--) {
      const [a, b, c, d] = [pts[i], pts[i + 1], pts[j], pts[j + 1]];
      if ((a.x === b.x) === (c.x === d.x)) continue;
      const at = a.x === b.x ? { x: a.x, y: c.y } : { x: c.x, y: a.y };
      const on = (p: Point, q: Point) => at.x >= Math.min(p.x, q.x) - 0.01 && at.x <= Math.max(p.x, q.x) + 0.01 && at.y >= Math.min(p.y, q.y) - 0.01 && at.y <= Math.max(p.y, q.y) + 0.01;
      if (on(a, b) && on(c, d)) return withoutLoops(simplifyOrthogonal([...pts.slice(0, i + 1), at, ...pts.slice(j + 1)]));
    }
  }
  return pts;
}

/**
 * Drops repeated points and merges consecutive runs that continue in the same direction. A run
 * that reverses is kept as two segments (never merged into one that points the wrong way).
 */
export function simplifyOrthogonal(pts: Point[]): Point[] {
  const dedup: Point[] = [];
  for (const p of pts) {
    const q = { x: round1(p.x), y: round1(p.y) };
    const prev = dedup[dedup.length - 1];
    if (!prev || Math.abs(prev.x - q.x) > 0.05 || Math.abs(prev.y - q.y) > 0.05) dedup.push(q);
  }
  if (dedup.length <= 2) return dedup;
  const out: Point[] = [dedup[0]];
  for (let i = 1; i < dedup.length - 1; i++) {
    const p0 = out[out.length - 1];
    const p1 = dedup[i];
    const p2 = dedup[i + 1];
    const sameX = Math.abs(p0.x - p1.x) < 0.05 && Math.abs(p1.x - p2.x) < 0.05;
    const sameY = Math.abs(p0.y - p1.y) < 0.05 && Math.abs(p1.y - p2.y) < 0.05;
    const continues = sameX ? Math.sign(p1.y - p0.y) === Math.sign(p2.y - p1.y) : sameY ? Math.sign(p1.x - p0.x) === Math.sign(p2.x - p1.x) : false;
    if (!continues) out.push(p1);
  }
  out.push(dedup[dedup.length - 1]);
  return out;
}

// ── Scene ──

interface Endpoint {
  id: string;
  sn: SolvedNode;
  /** Ports lie on this rect: the leaf's visible ink (anchorRect) or the container frame. */
  attach: Rect;
  /** Keep-out box of the node: the whole leaf cell, or the container frame. */
  cell: Rect;
  /**
   * For a container that draws no frame: per side, the stretch of the side where a member's ink
   * lies on the boundary, so a port always touches a drawn box.
   */
  inkSpans?: Record<Side, { lo: number; hi: number }>;
  /** The member whose ink each side of a frameless group attaches to. */
  inkOwners?: Record<Side, string>;
  /**
   * What a leaf draws in its cell outside `attach` (a badge tab, a title, a caption), when its
   * primitive says; otherwise the whole band beside `attach` counts as text.
   */
  bandText?: Rect[] | null;
  /** How deep behind a side of `attach` the leaf's drawn ink starts at a coordinate (frameless plots). */
  inkDepth?: (side: Side, at: number) => number;
}

interface Scene {
  /** Leaf cells and container header text: no connector enters these (bar its own approach). */
  hard: Array<{ rect: Rect; owner: string; kind: 'cell' | 'text' }>;
  /** Framed container outlines, and the id of the container drawing each. */
  frames: Rect[];
  frameIds: string[];
  /**
   * Other lines containers draw, which labels keep off: stage dividers (as zero-width or
   * zero-height rects) and the depth cards behind repeated stacks.
   */
  marks: Rect[];
  /**
   * The stage dividers among `marks`, as zero-width (vertical) or zero-height (horizontal) rects,
   * each with the free space on either side of it (half its gap). A connector may cross one, but
   * one running beside it reads as a double line.
   */
  dividers: Rect[];
  dividerHalfGaps: number[];
  /**
   * Header bands of framed containers with a header: from the frame's top to the top of its
   * children's area (padding and header, not the lanes reserved below them). A connector does not
   * run along one, and passes through one only on its way into or out of that container.
   */
  bands: Array<{ rect: Rect; id: string }>;
  content: Rect;
}

/**
 * Boxes of the text and pills a container draws in its header band and on its right edge (step
 * tag, title, subtitle, badge, repeat pill), from the same geometry emit/containers.ts draws.
 */
export function containerTextBoxes(sn: SolvedNode, scale: SolvedLayout['scale']): Rect[] {
  if (!sn.isContainer || !isContainerNode(sn.node)) return [];
  return containerHeaderBoxes(containerHeaderLayout(sn.node, sn, scale)).map((b) => inflate(b, 2));
}

function buildScene(layout: SolvedLayout, density: FigureSpec['meta']['density']): Scene {
  const hard: Scene['hard'] = [];
  const bands: Scene['bands'] = [];
  const frames: Rect[] = [];
  const frameIds: string[] = [];
  const marks: Rect[] = [];
  const dividers: Rect[] = [];
  const dividerHalfGaps: number[] = [];
  for (const id of layout.orderedIds) {
    const sn = layout.nodes.get(id)!;
    // A hidden node keeps its place but is not there to route around
    if (sn.node.hidden) continue;
    if (!sn.isContainer) {
      hard.push({ rect: sn.rect, owner: id, kind: 'cell' });
      continue;
    }
    if (isContainerNode(sn.node) && containerHasFrame(sn.node)) {
      frames.push(sn.rect);
      frameIds.push(id);
      if (sn.headerHeight > 0) {
        const { py } = containerPadding(sn.node, density, layout.scale);
        bands.push({ rect: { x: sn.rect.x, y: sn.rect.y, w: sn.rect.w, h: Math.min(sn.rect.h, py + sn.headerHeight) }, id });
      }
    }
    if (isContainerNode(sn.node)) {
      const childRects = sn.childrenIds.map((c) => layout.nodes.get(c)?.rect).filter((r): r is Rect => Boolean(r));
      const hl = containerHeaderLayout(sn.node, sn, layout.scale, childRects);
      if (hl?.depthCard) marks.push(hl.depthCard);
      (hl?.dividerLines ?? []).forEach((d, i) => {
        const line = { x: Math.min(d.x1, d.x2), y: Math.min(d.y1, d.y2), w: Math.abs(d.x2 - d.x1), h: Math.abs(d.y2 - d.y1) };
        marks.push(line);
        dividers.push(line);
        // Dividers lie midway between neighbouring children
        const [a, b] = [childRects[i], childRects[i + 1]];
        dividerHalfGaps.push(line.w === 0 ? (b.x - (a.x + a.w)) / 2 : (b.y - (a.y + a.h)) / 2);
      });
    }
    for (const b of containerTextBoxes(sn, layout.scale)) hard.push({ rect: b, owner: id, kind: 'text' });
  }
  return { hard, frames, frameIds, marks, dividers, dividerHalfGaps, bands, content: layout.contentRect };
}

function endpointOf(layout: SolvedLayout, id: string, measure: MeasureContext): Endpoint {
  const sn = layout.nodes.get(id)!;
  if (!sn.isContainer) {
    const leaf = sn.node as LeafNode;
    const ctx = { ...measure, bands: sn.bands };
    const a = sn.anchorRect;
    // Only a primitive that says where its ink starts gets a depth probe (the others' box is ink)
    const probes = leafInkDepth(leaf, sn.rect, ctx, 'left', a.y + a.h / 2) !== null;
    return {
      id,
      sn,
      attach: a,
      cell: sn.rect,
      bandText: leafBandText(leaf, sn.rect, ctx),
      inkDepth: probes ? (side, at) => leafInkDepth(leaf, sn.rect, ctx, side, at) ?? 0 : undefined,
    };
  }
  if (!isContainerNode(sn.node) || containerHasFrame(sn.node)) return { id, sn, attach: sn.rect, cell: sn.rect };
  // A frameless group has no outline of its own: attach to its members' ink
  const inks: Rect[] = [];
  const cells: Rect[] = [];
  const owners: string[] = [];
  const walk = (nid: string) => {
    const n = layout.nodes.get(nid);
    if (!n) return;
    if (!n.isContainer) {
      inks.push(n.anchorRect);
      cells.push(n.rect);
      owners.push(nid);
      return;
    }
    if (isContainerNode(n.node) && containerHasFrame(n.node)) {
      inks.push(n.rect);
      cells.push(n.rect);
      owners.push(nid);
      return;
    }
    for (const c of n.childrenIds) walk(c);
  };
  walk(id);
  if (inks.length === 0) return { id, sn, attach: sn.rect, cell: sn.rect };
  const union = (rs: Rect[]): Rect => {
    const x0 = Math.min(...rs.map((r) => r.x));
    const y0 = Math.min(...rs.map((r) => r.y));
    const x1 = Math.max(...rs.map((r) => r.x + r.w));
    const y1 = Math.max(...rs.map((r) => r.y + r.h));
    return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
  };
  const attach = union(inks);
  const mid = center(attach);
  const inkSpans = {} as Record<Side, { lo: number; hi: number }>;
  const inkOwners = {} as Record<Side, string>;
  for (const side of ['left', 'right', 'top', 'bottom'] as const) {
    // Members flush with this side of the group; the one nearest the group's middle carries ports
    const flush = inks.map((r, i) => ({ r, i })).filter(({ r }) =>
      side === 'left'
        ? r.x <= attach.x + 1
        : side === 'right'
          ? r.x + r.w >= attach.x + attach.w - 1
          : side === 'top'
            ? r.y <= attach.y + 1
            : r.y + r.h >= attach.y + attach.h - 1,
    );
    const along = (r: Rect) => (isHorizontalSide(side) ? { lo: r.y, hi: r.y + r.h } : { lo: r.x, hi: r.x + r.w });
    const target = isHorizontalSide(side) ? mid.y : mid.x;
    let best = flush[0];
    for (const f of flush) {
      const a = along(f.r);
      const b = along(best.r);
      const dist = Math.max(0, a.lo - target, target - a.hi);
      const bestDist = Math.max(0, b.lo - target, target - b.hi);
      if (dist < bestDist) best = f;
    }
    inkSpans[side] = along(best.r);
    inkOwners[side] = owners[best.i];
  }
  return { id, sn, attach, cell: union(cells), inkSpans, inkOwners };
}

/**
 * True when the band between a leaf's ink and its cell on `side` holds the leaf's own text: a
 * title above the ink or a caption below it (primitives put no text beside their ink).
 */
function holdsText(ep: Endpoint, side: Side): boolean {
  if (ep.sn.isContainer || isHorizontalSide(side)) return false;
  if (sideBand(ep, side) <= TEXT_BAND) return false;
  // Where the primitive says what its band holds, an approach beside that text is fine
  const free = bandFreeStretches(ep, side);
  return free === null || free.length === 0;
}

/**
 * True when a connector cannot attach on `side`: the band in front of it holds the node's own text,
 * or (on a frameless plot) no port in the stretch ports may use meets the plot's ink.
 */
function closedSide(ep: Endpoint, side: Side): boolean {
  return holdsText(ep, side) || !reachesInk(ep, side);
}

/**
 * The stretches of a top or bottom side whose straight approach through the band in front of it
 * passes clear of the text the leaf draws there; null when the leaf does not say what its band holds.
 */
function bandFreeStretches(ep: Endpoint, side: Side, tight = false): Array<{ lo: number; hi: number }> | null {
  if (!ep.bandText || isHorizontalSide(side)) return null;
  const a = ep.attach;
  const c = ep.cell;
  const [y0, y1] = side === 'top' ? [c.y, a.y] : [a.y + a.h, c.y + c.h];
  const span = inkSpan(ep, side, tight);
  let free = [{ lo: span.lo, hi: span.hi }];
  for (const b of ep.bandText) {
    if (b.y + b.h <= y0 + 0.5 || b.y >= y1 - 0.5) continue;
    const cutLo = b.x - BAND_TEXT_CLEARANCE;
    const cutHi = b.x + b.w + BAND_TEXT_CLEARANCE;
    free = free.flatMap((s) => [
      ...(cutLo > s.lo ? [{ lo: s.lo, hi: Math.min(s.hi, cutLo) }] : []),
      ...(cutHi < s.hi ? [{ lo: Math.max(s.lo, cutHi), hi: s.hi }] : []),
    ]);
  }
  return free.filter((s) => s.hi >= s.lo);
}

/** Width of the band between a leaf's ink and its cell on one side. */
function sideBand(ep: Endpoint, side: Side): number {
  const a = ep.attach;
  const c = ep.cell;
  switch (side) {
    case 'left':
      return a.x - c.x;
    case 'right':
      return c.x + c.w - (a.x + a.w);
    case 'top':
      return a.y - c.y;
    case 'bottom':
      return c.y + c.h - (a.y + a.h);
  }
}

/**
 * The stretch of a side its ports may use. On a top or bottom side whose band holds the leaf's own
 * text beside the approach (a badge tab), the widest stretch clear of that text.
 */
function sideSpan(ep: Endpoint, side: Side, tight = false): { lo: number; hi: number; center: number } {
  const span = inkSpan(ep, side, tight);
  if (isHorizontalSide(side) || sideBand(ep, side) <= TEXT_BAND) return span;
  const free = bandFreeStretches(ep, side, tight);
  if (!free || free.length === 0) return span;
  const widest = free.reduce((best, s) => {
    const d = s.hi - s.lo - (best.hi - best.lo);
    if (Math.abs(d) > 0.5) return d > 0 ? s : best;
    const off = (r: { lo: number; hi: number }) => Math.abs((r.lo + r.hi) / 2 - span.center);
    return off(s) < off(best) ? s : best;
  });
  return { lo: widest.lo, hi: widest.hi, center: Math.max(widest.lo, Math.min(widest.hi, span.center)) };
}

/**
 * The stretch of a side its ports may use on the drawn ink, ignoring text in the band in front of it.
 * Ports keep off the corners; `tight` (a side holding more ports than fit otherwise) keeps them
 * only off the rounding of the corners. On a frameless plot the stretch reaches every place a port
 * meets the plot's ink, corners included.
 */
function inkSpan(ep: Endpoint, side: Side, tight = false): { lo: number; hi: number; center: number } {
  const a = ep.attach;
  const ink = ep.inkSpans?.[side];
  // A funnel's short side covers less than its box's height
  const funnel = isHorizontalSide(side) ? funnelOf(ep) : null;
  const along = ink
    ? { s: ink.lo, len: ink.hi - ink.lo }
    : funnel
      ? side === 'left'
        ? { s: funnel.yL0, len: funnel.yL1 - funnel.yL0 }
        : { s: funnel.yR0, len: funnel.yR1 - funnel.yR0 }
      : isHorizontalSide(side)
        ? { s: a.y, len: a.h }
        : { s: a.x, len: a.w };
  const loose = ep.sn.isContainer ? Math.min(16, along.len * 0.25) : Math.min(10, along.len * 0.25);
  const margin = tight ? Math.min(loose, Math.max(TIGHT_PORT_MARGIN, along.len * 0.15)) : loose;
  let lo = along.s + margin;
  let hi = along.s + along.len - margin;
  const contact = inkContact(ep, side);
  if (contact && contact.stretches.length > 0) {
    lo = Math.min(lo, contact.stretches[0].lo);
    hi = Math.max(hi, contact.stretches[contact.stretches.length - 1].hi);
  }
  return { lo, hi, center: along.s + along.len / 2 };
}

/**
 * Round outline of an operator node (circle, or pill with semicircular ends), or null for any other
 * node. Mirrors the shape choice in primitives/op.ts; the outline is fitted to the attach rect.
 */
function roundOutline(ep: Endpoint): { kind: 'circle' | 'pill'; r: number } | null {
  const n = ep.sn.node;
  if (n.kind !== 'op') return null;
  const sym = n.symbol.trim();
  const vectorOp = ['+', '⊕', '×', '⊗', '⊙', '·'].includes(sym);
  const a = ep.attach;
  if (n.shape === 'pill' || (!vectorOp && sym.length > 2)) return { kind: 'pill', r: a.h / 2 };
  return { kind: 'circle', r: Math.min(a.w, a.h) / 2 };
}

/** The drawn polygon of a trapezoid (funnel) node, or null for any other node. */
function funnelOf(ep: Endpoint): FunnelOutline | null {
  const n = ep.sn.node;
  return !ep.sn.isContainer && n.kind === 'trapezoid' ? trapezoidOutline(n, ep.attach) : null;
}

/**
 * Within this distance beside a connector's run on to a plot's ink, other ink must start no nearer
 * the box than the run's end less INK_CONE px per px of distance (see inkRun).
 */
const INK_CLEAR = 6;
/** About 27 degrees: the shallowest angle at which a run may meet a curve. */
const INK_CONE = 2;
/**
 * A stretch of a side where ports meet ink must be at least this long: a shorter one is the end of
 * a hairline running into the side head-on (a baseline), which a connector there would only seem
 * to continue.
 */
const MIN_CONTACT_STRETCH = 3;

/**
 * How far a connector ending at `t` on `side` runs on into the box to meet the node's ink: 0 where
 * the box is the ink. A frameless plot draws less than its box: the connector runs on to where its
 * ink starts on that line. It meets no ink (null, and ends on the box) when nothing is drawn on the
 * line, when that ink starts past the middle of the box (the run would cut across the plot, or stop
 * short of it in its blank middle), or when ink on a line up to INK_CLEAR to either side starts
 * nearer the box than a cone around the run's end allows: the run would graze a mark on its way, or
 * meet a curve so obliquely that it seems to merge into it.
 */
function inkRun(ep: Endpoint, side: Side, t: number): number | null {
  if (!ep.inkDepth) return 0;
  return runOnto((u) => ep.inkDepth!(side, u), t, (isHorizontalSide(side) ? ep.attach.w : ep.attach.h) / 2);
}

/** inkRun for a depth probe `reach` along the side, `half` being half the box across it. */
function runOnto(reach: (u: number) => number, t: number, half: number): number | null {
  const depth = reach(t);
  if (depth > half) return null;
  for (let k = 1; k <= INK_CLEAR && depth > 0; k++) {
    if (reach(t - k) < depth - INK_CONE * k || reach(t + k) < depth - INK_CONE * k) return null;
  }
  return depth;
}

/** Where along one side of a frameless plot a port meets the plot's ink (see inkRun). */
interface InkContact {
  /** Run to the ink of a port at t0 + i (null where it would meet none), every pixel along the side. */
  t0: number;
  runs: Array<number | null>;
  /** The stretches of the side where ports meet ink, in order. */
  stretches: Array<{ lo: number; hi: number }>;
}

/** Contact profiles of a placed node, per side; recomputed when the node moves. */
const contactCache = new WeakMap<SolvedNode, { key: string; sides: Map<Side, InkContact | null> }>();

/**
 * Where ports on `side` of a frameless plot meet its ink; null for a node whose box is its ink, and
 * for a side whose every port meets ink (nothing to choose).
 */
function inkContact(ep: Endpoint, side: Side): InkContact | null {
  if (!ep.inkDepth || ep.sn.isContainer) return null;
  const a = ep.attach;
  const key = `${a.x},${a.y},${a.w},${a.h}`;
  let memo = contactCache.get(ep.sn);
  if (!memo || memo.key !== key) {
    memo = { key, sides: new Map() };
    contactCache.set(ep.sn, memo);
  }
  if (memo.sides.has(side)) return memo.sides.get(side)!;
  const [s0, len] = isHorizontalSide(side) ? [a.y, a.h] : [a.x, a.w];
  const t0 = s0 + 0.5;
  // Probes fall on whole px from t0 (INK_CLEAR is a whole number): probe each line once
  const depths = new Map<number, number>();
  const reach = (u: number) => {
    const k = Math.round(u - t0);
    let d = depths.get(k);
    if (d === undefined) {
      d = ep.inkDepth!(side, t0 + k);
      depths.set(k, d);
    }
    return d;
  };
  const half = (isHorizontalSide(side) ? a.w : a.h) / 2;
  const runs: Array<number | null> = [];
  for (let t = t0; t <= s0 + len - 0.5 + 1e-6; t += 1) runs.push(runOnto(reach, t, half));
  let stretches: InkContact['stretches'] = [];
  runs.forEach((r, i) => {
    if (r === null) return;
    const last = stretches[stretches.length - 1];
    if (last && Math.abs(last.hi - (t0 + i - 1)) < 1e-6) last.hi = t0 + i;
    else stretches.push({ lo: t0 + i, hi: t0 + i });
  });
  const full = stretches.length === 1 && runs.every((r) => r !== null);
  // Samples t0 + i; a stretch of n samples covers about n px
  for (const st of stretches.filter((x) => x.hi - x.lo + 1 < MIN_CONTACT_STRETCH)) {
    for (let t = st.lo; t <= st.hi + 1e-6; t += 1) runs[Math.round(t - t0)] = null;
  }
  stretches = stretches.filter((x) => x.hi - x.lo + 1 >= MIN_CONTACT_STRETCH);
  const contact = full ? null : { t0, runs, stretches };
  memo.sides.set(side, contact);
  return contact;
}

/** The run to the ink of a port at `t` on a profiled side (null where it meets none). */
function contactRun(c: InkContact, t: number): number | null {
  const i = Math.round(t - c.t0);
  return i >= 0 && i < c.runs.length ? c.runs[i] : null;
}

/** Stretches of a frameless plot's side where a port would meet no ink: ports keep out of them. */
function noInkStretches(ep: Endpoint, side: Side): Array<[number, number]> {
  const c = inkContact(ep, side);
  if (!c || c.stretches.length === 0) return [];
  const end = c.t0 + c.runs.length - 1;
  const out: Array<[number, number]> = [];
  let prev = c.t0 - 2;
  for (const s of c.stretches) {
    if (s.lo > prev + 1e-6) out.push([prev, s.lo]);
    prev = s.hi;
  }
  if (end > prev + 1e-6) out.push([prev, end + 2]);
  return out;
}

/**
 * True when a port on `side` can meet the node's drawn ink somewhere in the stretch its ports may
 * use (always, unless the node is a frameless plot).
 */
function reachesInk(ep: Endpoint, side: Side): boolean {
  const c = inkContact(ep, side);
  if (!c) return true;
  const span = sideSpan(ep, side);
  return c.runs.some((r, i) => r !== null && c.t0 + i >= span.lo - 0.01 && c.t0 + i <= span.hi + 0.01);
}

/**
 * The coordinate for a port that wants `want`: `want` itself when it is free, else, on a frameless
 * plot, the free place where the port meets ink that is nearest, counting each px the connector
 * would run on into the plot as INK_RUN_WEIGHT px off; else the nearest free coordinate.
 */
function inkTarget(ep: Endpoint, side: Side, want: number, blocked: Array<[number, number]>, span: { lo: number; hi: number }): number {
  const c = inkContact(ep, side);
  const free = (t: number) => t >= span.lo - 0.01 && t <= span.hi + 0.01 && !blocked.some(([a, b]) => t > a && t < b);
  if (!c || free(want)) return clearOf(want, blocked, span);
  let best: number | null = null;
  let bestCost = Infinity;
  c.runs.forEach((r, i) => {
    const t = c.t0 + i;
    if (r === null || !free(t)) return;
    const cost = Math.abs(t - want) + INK_RUN_WEIGHT * r;
    if (cost < bestCost - 1e-9) {
      bestCost = cost;
      best = t;
    }
  });
  return best ?? clearOf(want, blocked, span);
}

/** A px a connector runs on into a frameless plot weighs this many px of moving its port. */
const INK_RUN_WEIGHT = 2;

/** Least distance from a corner a port keeps on a side crowded with ports (see inkSpan). */
const TIGHT_PORT_MARGIN = 4;

function portPoint(ep: Endpoint, side: Side, t: number): Point {
  const a = ep.attach;
  const funnel = isHorizontalSide(side) ? null : funnelOf(ep);
  if (funnel) {
    // Land on the slanted top or bottom edge of the funnel, not on its bounding box
    const f = Math.max(0, Math.min(1, (t - funnel.x0) / Math.max(1, funnel.x1 - funnel.x0)));
    const y = side === 'top' ? funnel.yL0 + (funnel.yR0 - funnel.yL0) * f : funnel.yL1 + (funnel.yR1 - funnel.yL1) * f;
    return { x: round1(t), y: round1(y) };
  }
  const round = roundOutline(ep);
  if (round) {
    // Land on the drawn outline: project the port along the side normal onto the curve
    const cy = a.y + a.h / 2;
    const cx = a.x + a.w / 2;
    const r = round.r;
    if (isHorizontalSide(side)) {
      const ccx = round.kind === 'circle' ? cx : side === 'left' ? a.x + r : a.x + a.w - r;
      const d = Math.min(r - 0.5, Math.abs(t - cy));
      const off = Math.sqrt(Math.max(0, r * r - d * d));
      return { x: round1(side === 'left' ? ccx - off : ccx + off), y: round1(t) };
    }
    const lo = round.kind === 'circle' ? cx : a.x + r;
    const hi = round.kind === 'circle' ? cx : a.x + a.w - r;
    const ccx = Math.max(lo, Math.min(hi, t));
    const d = Math.min(r - 0.5, Math.abs(t - ccx));
    const off = Math.sqrt(Math.max(0, r * r - d * d));
    return { x: round1(t), y: round1(side === 'top' ? cy - off : cy + off) };
  }
  const depth = inkRun(ep, side, t) ?? 0;
  switch (side) {
    case 'left':
      return { x: round1(a.x + depth), y: round1(t) };
    case 'right':
      return { x: round1(a.x + a.w - depth), y: round1(t) };
    case 'top':
      return { x: round1(t), y: round1(a.y + depth) };
    case 'bottom':
      return { x: round1(t), y: round1(a.y + a.h - depth) };
  }
}

// ── Side selection ──

interface EdgePlan {
  idx: number;
  id: string;
  spec: EdgeSpec;
  from: Endpoint;
  to: Endpoint;
  topo: EdgeTopology | null;
  fromSide: Side;
  toSide: Side;
  error?: RoutingDiagnostic;
  /** Another side each automatically chosen end could use just as well (see sideAlternative). */
  altFromSide?: Side;
  altToSide?: Side;
  /** For a bypass in a lane: the facing pair of sides, straight across the tracks in between. */
  altPair?: { fromSide: Side; toSide: Side };
  /**
   * The innermost framed container holding both ends (neither end itself): the connector and its
   * label stay inside its frame.
   */
  homeId?: string;
  /** The ends and every container they lie in. */
  own: Set<string>;
}

function center(r: Rect): Point {
  return { x: r.x + r.w / 2, y: r.y + r.h / 2 };
}

/** Rough cost of joining two sides, used where the tree gives no answer. */
function estimateSides(a: Endpoint, sa: Side, b: Endpoint, sb: Side): number {
  const pa = portPoint(a, sa, isHorizontalSide(sa) ? center(a.attach).y : center(a.attach).x);
  const pb = portPoint(b, sb, isHorizontalSide(sb) ? center(b.attach).y : center(b.attach).x);
  const na = sideNormal(sa);
  const nb = sideNormal(sb);
  const qa = { x: pa.x + na.x * 20, y: pa.y + na.y * 20 };
  const qb = { x: pb.x + nb.x * 20, y: pb.y + nb.y * 20 };
  let cost = Math.abs(qa.x - qb.x) + Math.abs(qa.y - qb.y);
  // A stub pointing away from the other end costs a detour around its own node
  if (na.x * (qb.x - qa.x) + na.y * (qb.y - qa.y) < 0) cost += 120;
  if (nb.x * (qa.x - qb.x) + nb.y * (qa.y - qb.y) < 0) cost += 120;
  if (closedSide(a, sa)) cost += 200;
  if (closedSide(b, sb)) cost += 200;
  return cost;
}

const ALL_SIDES: Side[] = ['right', 'bottom', 'left', 'top'];

function skipLaneDefault(topo: EdgeTopology): Side {
  if (topo.axis === 'h') return topo.forward ? 'top' : 'bottom';
  return topo.forward ? 'right' : 'left';
}

/**
 * The side an approach can use without crossing its node's own text, and where it meets drawn ink:
 * `side` itself, else the neighbouring side turned toward the other end, else the other neighbour.
 * Left and right never hold text (primitives put titles above and captions below their ink), so a
 * side free of text exists.
 */
function textFreeSide(ep: Endpoint, side: Side, other: Endpoint): Side {
  if (!closedSide(ep, side)) return side;
  return neighbourSides(ep, side, other).find((s) => !closedSide(ep, s)) ?? side;
}

function chooseSides(
  plan: EdgePlan,
  scene: Scene,
  diagnostics: RoutingDiagnostic[],
): { fromSide: Side; toSide: Side; altFromSide?: Side; altToSide?: Side; altPair?: EdgePlan['altPair'] } {
  const { spec, from, to, topo } = plan;
  const autoFrom = spec.fromSide === 'auto';
  const autoTo = spec.toSide === 'auto';
  // A requested side whose band holds the node's title or caption would put the final approach
  // through that text, and one where a frameless plot draws nothing a port could meet would leave
  // the connector ending in blank space: use the nearest usable side instead, and say so
  const requested = (ep: Endpoint, req: EdgeSpec['fromSide'], other: Endpoint, which: 'fromSide' | 'toSide'): Side => {
    const side = req as Side;
    const free = textFreeSide(ep, side, other);
    if (free !== side) {
      const why = holdsText(ep, side)
        ? `that side holds the node's own text (title or caption); the connector attaches on "${free}" instead so it does not cross the text.`
        : `the plot draws nothing a connector could meet on that side (beside its own text); the connector attaches on "${free}" instead so it ends on the drawing.`;
      diagnostics.push({
        edgeId: plan.id,
        severity: 'soft',
        code: 'side_overridden',
        message: `Edge "${plan.id}" asks for ${which} "${side}" of "${ep.id}", but ${why}`,
      });
    }
    return free;
  };
  const fixedFrom = autoFrom ? null : requested(from, spec.fromSide, to, 'fromSide');
  const fixedTo = autoTo ? null : requested(to, spec.toSide, from, 'toSide');
  if (fixedFrom && fixedTo) return { fromSide: fixedFrom, toSide: fixedTo };
  // A bypass could also run straight across the tracks it skips, when nothing stands on a straight
  // line between its ends: which of the two draws cleaner only shows after routing
  let altPair: EdgePlan['altPair'];
  if (topo?.relation === 'skip' && autoFrom && autoTo && straightCorridor(from, to, topo.axis, scene)) {
    const fs: Side = topo.axis === 'h' ? (topo.forward ? 'right' : 'left') : topo.forward ? 'bottom' : 'top';
    const ts = opposite(fs);
    const startRun = spec.bidirectional ? MIN_TERMINAL_RUN : MIN_START_RUN;
    if (!closedSide(from, fs) && !closedSide(to, ts) && approachRoom(from, fs, to, scene) >= startRun && approachRoom(to, ts, from, scene) >= MIN_TERMINAL_RUN) {
      altPair = { fromSide: fs, toSide: ts };
    }
  }

  let fromSide: Side;
  let toSide: Side;
  if (topo && topo.relation !== 'ancestor') {
    if (topo.relation === 'skip') {
      const lane = topo.laneSide ?? skipLaneDefault(topo);
      fromSide = lane;
      toSide = lane;
    } else if (topo.axis === 'h') {
      fromSide = topo.forward ? 'right' : 'left';
      toSide = topo.forward ? 'left' : 'right';
    } else {
      fromSide = topo.forward ? 'bottom' : 'top';
      toSide = topo.forward ? 'top' : 'bottom';
    }
  } else {
    // Not decidable from the tree: pick the cheapest of all side pairs
    let best = Infinity;
    fromSide = 'right';
    toSide = 'left';
    for (const sa of ALL_SIDES) {
      for (const sb of ALL_SIDES) {
        const c = estimateSides(from, sa, to, sb);
        if (c < best) {
          best = c;
          fromSide = sa;
          toSide = sb;
        }
      }
    }
  }

  if (fixedFrom) {
    fromSide = fixedFrom;
    let best = Infinity;
    for (const sb of ALL_SIDES) {
      const c = estimateSides(from, fromSide, to, sb) + (sb === toSide ? -10 : 0);
      if (c < best) {
        best = c;
        toSide = sb;
      }
    }
  } else if (fixedTo) {
    toSide = fixedTo;
    let best = Infinity;
    for (const sa of ALL_SIDES) {
      const c = estimateSides(from, sa, to, toSide) + (sa === fromSide ? -10 : 0);
      if (c < best) {
        best = c;
        fromSide = sa;
      }
    }
  }
  const naturalFrom = fromSide;
  const naturalTo = toSide;
  // An approach must not cross the node's own text
  if (autoFrom) fromSide = textFreeSide(from, fromSide, to);
  if (autoTo) toSide = textFreeSide(to, toSide, from);
  // Both facing approaches blocked by nodes standing between the ends: bypass them over (or under)
  // with both ends on the same side, like a skip lane.
  const aligned = isHorizontalSide(fromSide)
    ? overlap1(from.cell.y, from.cell.y + from.cell.h, to.cell.y, to.cell.y + to.cell.h) > 0
    : overlap1(from.cell.x, from.cell.x + from.cell.w, to.cell.x, to.cell.x + to.cell.w) > 0;
  if (autoFrom && autoTo && aligned && fromSide === opposite(toSide) && sideBlocked(from, fromSide, to, scene) && sideBlocked(to, toSide, from, scene)) {
    const forward = isHorizontalSide(fromSide) ? fromSide === 'right' : fromSide === 'bottom';
    const pairs: Side[] = isHorizontalSide(fromSide) ? (forward ? ['top', 'bottom'] : ['bottom', 'top']) : forward ? ['right', 'left'] : ['left', 'right'];
    for (const s of pairs) {
      if (closedSide(from, s) || closedSide(to, s)) continue;
      if (approachRoom(from, s, to, scene) < MIN_START_RUN || approachRoom(to, s, from, scene) < MIN_TERMINAL_RUN) continue;
      return { fromSide: s, toSide: s, altPair };
    }
  }
  if (autoFrom) fromSide = avoidBlocked(from, fromSide, to, scene);
  if (autoTo) toSide = avoidBlocked(to, toSide, from, scene);
  // The arrow needs its straight run in front of the port: leave a side where header text or a
  // neighbour leaves no room for it
  const startRun = spec.bidirectional ? MIN_TERMINAL_RUN : MIN_START_RUN;
  if (autoTo) toSide = avoidCramped(to, toSide, from, MIN_TERMINAL_RUN, scene);
  if (autoFrom) fromSide = avoidCramped(from, fromSide, to, startRun, scene);
  return {
    fromSide,
    toSide,
    altFromSide: autoFrom ? sideAlternative(from, naturalFrom, fromSide, to, startRun, scene) : undefined,
    altToSide: autoTo ? sideAlternative(to, naturalTo, toSide, from, MIN_TERMINAL_RUN, scene) : undefined,
    altPair: altPair && (altPair.fromSide !== fromSide || altPair.toSide !== toSide) ? altPair : undefined,
  };
}

/**
 * True when some straight line along `axis` joins the two ends' boxes without passing another box
 * or text between them (with clearance on both sides).
 */
function straightCorridor(a: Endpoint, b: Endpoint, axis: 'h' | 'v', scene: Scene): boolean {
  const h = axis === 'h';
  const [lo, hi] = h ? [Math.max(a.attach.y, b.attach.y), Math.min(a.attach.y + a.attach.h, b.attach.y + b.attach.h)] : [Math.max(a.attach.x, b.attach.x), Math.min(a.attach.x + a.attach.w, b.attach.x + b.attach.w)];
  if (hi - lo < 2 * EDGE_CLEARANCE) return false;
  const [g0, g1] = h ? [Math.min(a.cell.x + a.cell.w, b.cell.x + b.cell.w), Math.max(a.cell.x, b.cell.x)] : [Math.min(a.cell.y + a.cell.h, b.cell.y + b.cell.h), Math.max(a.cell.y, b.cell.y)];
  let free = [{ lo, hi }];
  for (const box of scene.hard) {
    if (box.owner === a.id || box.owner === b.id) continue;
    const r = box.rect;
    if (a.sn.isContainer && rectsOverlap(r, a.cell)) continue;
    if (b.sn.isContainer && rectsOverlap(r, b.cell)) continue;
    const [r0, r1, c0, c1] = h ? [r.x, r.x + r.w, r.y, r.y + r.h] : [r.y, r.y + r.h, r.x, r.x + r.w];
    if (r1 <= g0 || r0 >= g1) continue;
    const cut = { lo: c0 - EDGE_CLEARANCE, hi: c1 + EDGE_CLEARANCE };
    free = free.flatMap((f) => [...(cut.lo > f.lo ? [{ lo: f.lo, hi: Math.min(f.hi, cut.lo) }] : []), ...(cut.hi < f.hi ? [{ lo: Math.max(f.lo, cut.hi), hi: f.hi }] : [])]);
  }
  return free.some((f) => f.hi - f.lo > 0.5);
}

/**
 * When an automatic end was turned off its natural side (by its own text, a neighbour in the way or a
 * cramped approach) onto one of the two neighbouring sides, the neighbour on the far side is often
 * just as usable; which of the two draws the cleaner route only shows after routing. Returns that
 * other neighbour when it holds no text, is not blocked and leaves room for the straight run.
 */
function sideAlternative(ep: Endpoint, natural: Side, chosen: Side, other: Endpoint, need: number, scene: Scene): Side | undefined {
  if (chosen === natural || chosen === opposite(natural)) return undefined;
  const alt = opposite(chosen);
  if (closedSide(ep, alt) || sideBlocked(ep, alt, other, scene) || approachRoom(ep, alt, other, scene) < need) return undefined;
  return alt;
}

/** Longest free straight run in front of `side`, over the stretch of the side ports may use. */
function approachRoom(ep: Endpoint, side: Side, other: Endpoint, scene: Scene): number {
  const n = sideNormal(side);
  const span = sideSpan(ep, side);
  const cell = ep.cell;
  const obs = scene.hard
    .filter(
      (h) =>
        h.owner !== ep.id &&
        h.owner !== other.id &&
        !(ep.sn.isContainer && rectsOverlap(h.rect, cell)) &&
        !(other.sn.isContainer && rectsOverlap(h.rect, other.cell)),
    )
    .map((h) => (isHorizontalSide(side) ? { ...h.rect, y: h.rect.y - EDGE_CLEARANCE / 2, h: h.rect.h + EDGE_CLEARANCE } : { ...h.rect, x: h.rect.x - EDGE_CLEARANCE / 2, w: h.rect.w + EDGE_CLEARANCE }));
  const step = Math.max(2, (span.hi - span.lo) / 12);
  let best = 0;
  for (let t = span.lo; t <= span.hi + 0.01; t += step) {
    const p = isHorizontalSide(side) ? { x: side === 'left' ? cell.x : cell.x + cell.w, y: t } : { x: t, y: side === 'top' ? cell.y : cell.y + cell.h };
    best = Math.max(best, rayFree(p, n, obs, 400));
  }
  return best;
}

/** The two sides next to `side`, the one turned toward `other` first. */
function neighbourSides(ep: Endpoint, side: Side, other: Endpoint): Side[] {
  const oc = center(other.attach);
  const c = center(ep.attach);
  return isHorizontalSide(side)
    ? [oc.y > c.y + 0.5 ? 'bottom' : 'top', oc.y > c.y + 0.5 ? 'top' : 'bottom']
    : [oc.x >= c.x ? 'right' : 'left', oc.x >= c.x ? 'left' : 'right'];
}

function avoidCramped(ep: Endpoint, side: Side, other: Endpoint, need: number, scene: Scene): Side {
  if (approachRoom(ep, side, other, scene) >= need) return side;
  for (const s of [...neighbourSides(ep, side, other), opposite(side)]) {
    if (closedSide(ep, s)) continue;
    if (approachRoom(ep, s, other, scene) >= need) return s;
  }
  return side;
}

/** True when a straight approach out of `side` runs into another node before passing `other`. */
function sideBlocked(ep: Endpoint, side: Side, other: Endpoint, scene: Scene): boolean {
  const n = sideNormal(side);
  const c = center(ep.attach);
  const cell = ep.cell;
  const o = other.cell;
  // The approach needs a straight run, a lane and the arrow's run again before anything stands in
  // its way; look no further than the near edge of the other end.
  const toOther = n.x > 0 ? o.x - (cell.x + cell.w) : n.x < 0 ? cell.x - (o.x + o.w) : n.y > 0 ? o.y - (cell.y + cell.h) : cell.y - (o.y + o.h);
  const limit = Math.min(toOther, BLOCK_REACH);
  if (limit <= 0) return false;
  const exit = n.x > 0 ? { x: cell.x + cell.w, y: c.y } : n.x < 0 ? { x: cell.x, y: c.y } : n.y > 0 ? { x: c.x, y: cell.y + cell.h } : { x: c.x, y: cell.y };
  // Only nodes count: header text is narrow enough to route around
  const others = scene.hard
    .filter(
      (h) =>
        h.kind === 'cell' &&
        h.owner !== ep.id &&
        h.owner !== other.id &&
        !(ep.sn.isContainer && rectsOverlap(h.rect, cell)) &&
        !(other.sn.isContainer && rectsOverlap(h.rect, o)),
    )
    .map((h) => h.rect);
  return rayFree(exit, n, others, limit) < limit - 0.5;
}

/** True when `side` of `ep` faces toward `other` (its normal points at the other end's cell). */
function facesToward(ep: Endpoint, side: Side, other: Endpoint): boolean {
  const c = ep.cell;
  const o = other.cell;
  switch (side) {
    case 'right':
      return o.x + o.w > c.x + c.w;
    case 'left':
      return o.x < c.x;
    case 'bottom':
      return o.y + o.h > c.y + c.h;
    case 'top':
      return o.y < c.y;
  }
}

/**
 * Moves an approach off a side that faces a sibling standing between the two ends, onto the
 * neighbouring side toward the other end (when that side is clear).
 */
function avoidBlocked(ep: Endpoint, side: Side, other: Endpoint, scene: Scene): Side {
  if (!sideBlocked(ep, side, other, scene)) return side;
  const alts = neighbourSides(ep, side, other);
  const aligned = isHorizontalSide(side)
    ? overlap1(ep.cell.y, ep.cell.y + ep.cell.h, other.cell.y, other.cell.y + other.cell.h) > 0
    : overlap1(ep.cell.x, ep.cell.x + ep.cell.w, other.cell.x, other.cell.x + other.cell.w) > 0;
  for (const s of alts) {
    if (!aligned && !facesToward(ep, s, other)) continue;
    if (closedSide(ep, s)) continue;
    if (!sideBlocked(ep, s, other, scene)) return s;
  }
  return side;
}

/**
 * A side holds as many ports as fit at MIN_PORT_PITCH; same-kind connectors can share one as a bus.
 * Connectors of other kinds beyond that move (where their side was chosen automatically) to the
 * neighbouring side facing their other end.
 */
function spillOverfullSides(plans: EdgePlan[], scene: Scene, scale: SolvedLayout['scale']): void {
  const load = new Map<string, Array<{ plan: EdgePlan; end: 'start' | 'end' }>>();
  const key = (plan: EdgePlan, end: 'start' | 'end') => portSideKey(endpointFor(plan, end), sideOf(plan, end));
  for (const plan of plans) {
    if (plan.error) continue;
    for (const end of ['start', 'end'] as const) {
      const k = key(plan, end);
      if (!load.has(k)) load.set(k, []);
      load.get(k)!.push({ plan, end });
    }
  }
  const families = (items: Array<{ plan: EdgePlan; end: 'start' | 'end' }>) =>
    new Set(items.map(busFamily)).size;
  const roomOf = (ep: Endpoint, side: Side) => {
    const span = sideSpan(ep, side);
    return Math.floor((span.hi - span.lo) / MIN_PORT_PITCH) + 1;
  };
  // Length a side needs for its ports when labeled connectors keep room for their labels
  const labelH = (it: { plan: EdgePlan }) => (it.plan.spec.label ? edgeLabelBox(it.plan.spec.label, scale).h + 8 : 0);
  const lengthNeeded = (items: Array<{ plan: EdgePlan; end: 'start' | 'end' }>) =>
    items.reduce((acc, it) => acc + Math.max(PORT_PITCH, labelH(it)), 0) - PORT_PITCH;
  for (const [k, items] of [...load.entries()]) {
    const { plan: p0, end: e0 } = items[0];
    const ep = endpointFor(p0, e0);
    const side = sideOf(p0, e0);
    const spanOf = (sd: Side) => {
      const sp = sideSpan(ep, sd);
      return sp.hi - sp.lo;
    };
    // Labeled connectors that cannot each keep their label clear move off first
    const labeled = items
      .filter((it) => it.plan.spec.label && (it.end === 'start' ? it.plan.spec.fromSide : it.plan.spec.toSide) === 'auto')
      .sort((a, b) => labelH(b) - labelH(a) || a.plan.idx - b.plan.idx);
    for (const it of labeled) {
      const here = load.get(k)!;
      if (here.filter((x) => x.plan.spec.label).length <= 2 || lengthNeeded(here) <= spanOf(side)) break;
      const c = center(ep.attach);
      const oc = center(otherEnd(it.plan, it.end).attach);
      const perp: Side[] = isHorizontalSide(side) ? [oc.y > c.y ? 'bottom' : 'top', oc.y > c.y ? 'top' : 'bottom'] : [oc.x > c.x ? 'right' : 'left', oc.x > c.x ? 'left' : 'right'];
      for (const ns of perp) {
        if (closedSide(ep, ns)) continue;
        const nk = portSideKey(ep, ns);
        const there = load.get(nk) ?? [];
        if (lengthNeeded([...there, it]) > spanOf(ns) && there.length > 0) continue;
        if (approachRoom(ep, ns, otherEnd(it.plan, it.end), scene) < (it.end === 'end' ? MIN_TERMINAL_RUN : MIN_START_RUN)) continue;
        if (it.end === 'start') it.plan.fromSide = ns;
        else it.plan.toSide = ns;
        load.set(k, here.filter((x) => x !== it));
        load.set(nk, [...there, it]);
        break;
      }
    }
  }
  for (const [k, items] of [...load.entries()]) {
    if (items.length === 0) continue;
    const { plan: p0, end: e0 } = items[0];
    const ep = endpointFor(p0, e0);
    const side = sideOf(p0, e0);
    let excess = families(items) - roomOf(ep, side);
    if (excess <= 0) continue;
    // Movable: auto-sided ends that have no bus mate on this side, farthest off-axis first
    const counts = new Map<string, number>();
    for (const it of items) counts.set(busFamily(it), (counts.get(busFamily(it)) ?? 0) + 1);
    const c = center(ep.attach);
    const offAxis = (it: { plan: EdgePlan; end: 'start' | 'end' }) => {
      const oc = center(otherEnd(it.plan, it.end).attach);
      return isHorizontalSide(side) ? Math.abs(oc.y - c.y) : Math.abs(oc.x - c.x);
    };
    const movable = items
      .filter((it) => (it.end === 'start' ? it.plan.spec.fromSide : it.plan.spec.toSide) === 'auto' && counts.get(busFamily(it)) === 1)
      .sort((a, b) => offAxis(b) - offAxis(a) || a.plan.idx - b.plan.idx);
    for (const it of movable) {
      if (excess <= 0) break;
      const oc = center(otherEnd(it.plan, it.end).attach);
      const perp: Side[] = isHorizontalSide(side) ? [oc.y > c.y ? 'bottom' : 'top', oc.y > c.y ? 'top' : 'bottom'] : [oc.x > c.x ? 'right' : 'left', oc.x > c.x ? 'left' : 'right'];
      for (const ns of perp) {
        if (closedSide(ep, ns)) continue;
        const nk = portSideKey(ep, ns);
        const there = load.get(nk) ?? [];
        if (families([...there, it]) > roomOf(ep, ns)) continue;
        if (approachRoom(ep, ns, otherEnd(it.plan, it.end), scene) < (it.end === 'end' ? MIN_TERMINAL_RUN : MIN_START_RUN)) continue;
        if (it.end === 'start') it.plan.fromSide = ns;
        else it.plan.toSide = ns;
        load.set(k, load.get(k)!.filter((x) => x !== it));
        load.set(nk, [...there, it]);
        excess--;
        break;
      }
    }
  }
}

// ── Ports ──

interface PortGroup {
  sideKey: string;
  /** Edge ends sharing this port: one, or every member of a bus. */
  members: Array<{ plan: EdgePlan; end: 'start' | 'end' }>;
  bus: boolean;
  /** Ordering key along the side (lower first). */
  order: number[];
  desired: number;
  pos: number;
  /** Stretches of the side where a port's approach would run into a box or header text. */
  blocked: Array<[number, number]>;
}

interface PortState {
  groups: Map<string, PortGroup[]>; // side key -> ordered groups
  /** The stretch of each keyed side its ports use. */
  spans: Map<string, { lo: number; hi: number; center: number }>;
  startGroup: PortGroup[]; // by edge index
  endGroup: PortGroup[];
}

/**
 * Ports of one physical side share a side key. A frameless group attaches on one member's ink, so its
 * ports share that member's side key.
 */
function portSideKey(ep: Endpoint, side: Side): string {
  return `${ep.inkOwners?.[side] ?? ep.id}:${side}`;
}

/**
 * Edge ends that may merge into one bus: the same node (not merely the same side, which a frameless
 * group shares with its member), the same end, kind and arrowheads.
 */
function busFamily(it: { plan: EdgePlan; end: 'start' | 'end' }): string {
  return `${endpointFor(it.plan, it.end).id}|${it.end}|${it.plan.spec.kind}|${it.plan.spec.bidirectional ? 1 : 0}`;
}

function otherEnd(plan: EdgePlan, end: 'start' | 'end'): Endpoint {
  return end === 'start' ? plan.to : plan.from;
}

function sideOf(plan: EdgePlan, end: 'start' | 'end'): Side {
  return end === 'start' ? plan.fromSide : plan.toSide;
}

function endpointFor(plan: EdgePlan, end: 'start' | 'end'): Endpoint {
  return end === 'start' ? plan.from : plan.to;
}

/**
 * Places ordered ports along [lo, hi] as close to their desired coordinates as possible while
 * keeping at least `pitch` between neighbours (isotonic regression with a minimum gap). `pitch` is
 * one number, or one per neighbour pair; pitches shrink in proportion when the side is too short.
 */
export function placeOrdered(desired: number[], lo: number, hi: number, pitch: number | number[]): number[] {
  const n = desired.length;
  if (n === 0) return [];
  const span = Math.max(0, hi - lo);
  const pitches = Array.from({ length: Math.max(0, n - 1) }, (_, i) => (Array.isArray(pitch) ? pitch[i] : pitch));
  const total = pitches.reduce((a, b) => a + b, 0);
  const shrink = total > span && total > 0 ? span / total : 1;
  const offset = [0];
  for (const p of pitches) offset.push(offset[offset.length - 1] + p * shrink);
  const q = desired.map((d, i) => d - offset[i]);
  // Pool adjacent violators: make q non-decreasing at least squared cost
  const blocks: Array<{ sum: number; count: number }> = [];
  for (const v of q) {
    blocks.push({ sum: v, count: 1 });
    while (blocks.length >= 2) {
      const b = blocks[blocks.length - 1];
      const a = blocks[blocks.length - 2];
      if (a.sum / a.count <= b.sum / b.count) break;
      blocks.pop();
      a.sum += b.sum;
      a.count += b.count;
    }
  }
  const fitted: number[] = [];
  for (const b of blocks) for (let i = 0; i < b.count; i++) fitted.push(b.sum / b.count);
  const qLo = lo;
  const qHi = hi - offset[n - 1];
  return fitted.map((v, i) => Math.max(qLo, Math.min(qHi, v)) + offset[i]);
}

/** True when the two ends face each other across free space (right→left, bottom→top, …). */
function facing(plan: EdgePlan): boolean {
  const a = plan.from.cell;
  const b = plan.to.cell;
  if (plan.fromSide === 'right' && plan.toSide === 'left') return b.x >= a.x + a.w;
  if (plan.fromSide === 'left' && plan.toSide === 'right') return a.x >= b.x + b.w;
  if (plan.fromSide === 'bottom' && plan.toSide === 'top') return b.y >= a.y + a.h;
  if (plan.fromSide === 'top' && plan.toSide === 'bottom') return a.y >= b.y + b.h;
  return false;
}

/**
 * Coordinate where a facing edge can run straight: inside the overlap of both sides' spans, at the
 * target's center when the source span covers it, else the source's center, else the nearest point
 * of the overlap to the midpoint of the two centers.
 */
function straightTarget(plan: EdgePlan): number | null {
  if (!facing(plan)) return null;
  const sa = sideSpan(plan.from, plan.fromSide);
  const sb = sideSpan(plan.to, plan.toSide);
  const lo = Math.max(sa.lo, sb.lo);
  const hi = Math.min(sa.hi, sb.hi);
  if (lo > hi) return null;
  const want =
    sb.center >= lo && sb.center <= hi ? sb.center : sa.center >= lo && sa.center <= hi ? sa.center : Math.max(lo, Math.min(hi, (sa.center + sb.center) / 2));
  // A frameless plot at either end: the line where both ends meet ink, else where the arrowhead
  // does, else where the start does; nearest to `want`, counting each px run on into a plot
  const ca = inkContact(plan.from, plan.fromSide);
  const cb = inkContact(plan.to, plan.toSide);
  const na = ca && ca.stretches.length > 0 ? ca : null;
  const nb = cb && cb.stretches.length > 0 ? cb : null;
  if (!na && !nb) return want;
  for (const [needA, needB] of [
    [na, nb],
    [null, nb],
    [na, null],
  ] as const) {
    if (!needA && !needB) continue;
    const runAt = (t: number): number | null => {
      const ra = needA ? contactRun(needA, t) : 0;
      const rb = needB ? contactRun(needB, t) : 0;
      return ra === null || rb === null ? null : ra + rb;
    };
    if (runAt(want) !== null) return want;
    let best: number | null = null;
    let bestCost = Infinity;
    for (let t = Math.ceil(lo); t <= hi + 1e-6; t += 1) {
      const r = runAt(t);
      if (r === null) continue;
      const cost = Math.abs(t - want) + INK_RUN_WEIGHT * r;
      if (cost < bestCost - 1e-9) {
        bestCost = cost;
        best = t;
      }
    }
    if (best !== null) return best;
  }
  return want;
}

/**
 * Intervals along a side where a port's straight approach would run into another box or header
 * text within the arrow's straight run (plus clearance) of the node.
 */
function blockedApproaches(ep: Endpoint, side: Side, scene: Scene, exclude: Set<string>): Array<[number, number]> {
  const n = sideNormal(side);
  const c = ep.cell;
  const reach = MIN_TERMINAL_RUN + EDGE_CLEARANCE;
  const out: Array<[number, number]> = [];
  for (const h of scene.hard) {
    if (h.owner === ep.id || exclude.has(h.owner)) continue;
    const r = h.rect;
    // Distance in front of the cell side, and the interval the box covers along the side
    let dist: number;
    let lo: number;
    let hi: number;
    if (n.x !== 0) {
      dist = n.x > 0 ? r.x - (c.x + c.w) : c.x - (r.x + r.w);
      lo = r.y;
      hi = r.y + r.h;
    } else {
      dist = n.y > 0 ? r.y - (c.y + c.h) : c.y - (r.y + r.h);
      lo = r.x;
      hi = r.x + r.w;
    }
    if (dist < -0.5 || dist > reach) continue;
    if (ep.sn.isContainer && rectsOverlap(r, c)) continue;
    out.push([lo - EDGE_CLEARANCE / 2, hi + EDGE_CLEARANCE / 2]);
  }
  return out;
}

function inBlocked(g: PortGroup, t: number): boolean {
  return g.blocked.some(([a, b]) => t > a && t < b);
}

/** The coordinate nearest to `want` inside the span and outside every blocked interval (else `want`). */
function clearOf(want: number, blocked: Array<[number, number]>, span: { lo: number; hi: number }): number {
  const isFree = (t: number) => t >= span.lo - 0.01 && t <= span.hi + 0.01 && !blocked.some(([a, b]) => t > a && t < b);
  if (isFree(want)) return want;
  const cands = [span.lo, span.hi, ...blocked.flatMap(([a, b]) => [a, b])].filter(isFree);
  if (cands.length === 0) return want;
  return cands.reduce((best, t) => (Math.abs(t - want) < Math.abs(best - want) ? t : best));
}

/**
 * For an edge whose sides are perpendicular (an L), the coordinate along `end`'s side that puts
 * the elbow just outside the other node, so the connector needs a single bend; null when that
 * coordinate lies outside the side's span. When the straight run from there to the other node's
 * level passes through a box or text (a container title, a pill), the nearest coordinate of the
 * span whose run is clear, so the connector still needs one bend.
 */
function elbowTarget(plan: EdgePlan, end: 'start' | 'end', scene: Scene): number | null {
  const side = sideOf(plan, end);
  const otherSide = sideOf(plan, end === 'start' ? 'end' : 'start');
  if (isHorizontalSide(side) === isHorizontalSide(otherSide)) return null;
  const other = otherEnd(plan, end).cell;
  const run = end === 'start' ? MIN_TERMINAL_RUN : plan.spec.bidirectional ? MIN_TERMINAL_RUN : MIN_START_RUN;
  let t: number;
  switch (otherSide) {
    case 'left':
      t = other.x - run;
      break;
    case 'right':
      t = other.x + other.w + run;
      break;
    case 'top':
      t = other.y - run;
      break;
    case 'bottom':
      t = other.y + other.h + run;
      break;
  }
  const ep = endpointFor(plan, end);
  const span = sideSpan(ep, side);
  if (t < span.lo || t > span.hi) return null;
  // The run out of this side to the other node's middle, and what stands in its way
  const o = otherEnd(plan, end);
  const vertical = !isHorizontalSide(side);
  const c = ep.cell;
  const [r0, r1] = vertical
    ? side === 'bottom'
      ? [c.y + c.h, o.cell.y + o.cell.h / 2]
      : [o.cell.y + o.cell.h / 2, c.y]
    : side === 'right'
      ? [c.x + c.w, o.cell.x + o.cell.w / 2]
      : [o.cell.x + o.cell.w / 2, c.x];
  if (r1 <= r0) return t;
  const blockers = scene.hard
    .filter((h) => h.owner !== ep.id && h.owner !== o.id && !(ep.sn.isContainer && rectsOverlap(h.rect, c)) && !(o.sn.isContainer && rectsOverlap(h.rect, o.cell)))
    .map((h) => h.rect)
    .filter((r) => (vertical ? r.y < r1 && r.y + r.h > r0 : r.x < r1 && r.x + r.w > r0));
  const clear = (v: number) => blockers.every((r) => (vertical ? v <= r.x - EDGE_CLEARANCE + 0.05 || v >= r.x + r.w + EDGE_CLEARANCE - 0.05 : v <= r.y - EDGE_CLEARANCE + 0.05 || v >= r.y + r.h + EDGE_CLEARANCE - 0.05));
  if (clear(t)) return t;
  const cands = blockers
    .flatMap((r) => (vertical ? [r.x - EDGE_CLEARANCE, r.x + r.w + EDGE_CLEARANCE] : [r.y - EDGE_CLEARANCE, r.y + r.h + EDGE_CLEARANCE]))
    // Only a coordinate farther from the other node than `t`: a nearer one leaves the arrow less
    // than its terminal run, and the connector would step back out to make room for it
    .filter((v) => v >= span.lo && v <= span.hi && (otherSide === 'left' || otherSide === 'top' ? v <= t : v >= t) && clear(v));
  if (cands.length === 0) return t;
  return cands.reduce((best, v) => (Math.abs(v - t) < Math.abs(best - t) ? v : best));
}

function buildPorts(
  plans: EdgePlan[],
  diagnostics: RoutingDiagnostic[],
  orderHints: Map<string, number[]> | null,
  scene: Scene,
  scale: SolvedLayout['scale'],
): PortState {
  const bySide = new Map<string, Array<{ plan: EdgePlan; end: 'start' | 'end' }>>();
  for (const plan of plans) {
    if (plan.error) continue;
    for (const end of ['start', 'end'] as const) {
      const ep = endpointFor(plan, end);
      const key = portSideKey(ep, sideOf(plan, end));
      if (!bySide.has(key)) bySide.set(key, []);
      bySide.get(key)!.push({ plan, end });
    }
  }

  const state: PortState = { groups: new Map(), spans: new Map(), startGroup: [], endGroup: [] };
  for (const [key, items] of bySide) {
    const { plan: p0, end: e0 } = items[0];
    const ep = endpointFor(p0, e0);
    const side = sideOf(p0, e0);
    const roomIn = (sp: { lo: number; hi: number }) => Math.floor((sp.hi - sp.lo) / MIN_PORT_PITCH) + 1;
    // A side too short for its connectors' ports lets them nearer its corners
    const loose = sideSpan(ep, side);
    const span = roomIn(loose) < items.length ? sideSpan(ep, side, true) : loose;
    state.spans.set(key, span);
    // An operator is a point-like symbol: connectors on one side meet in a single port
    const room = roomIn(span);
    const capacity = roundOutline(ep)?.kind === 'circle' ? 1 : room;

    // One group per edge end; merge same-kind fans into a bus while the side is over capacity
    let groups: PortGroup[] = items.map((it) => ({ sideKey: key, members: [it], bus: false, order: [], desired: 0, pos: 0, blocked: [] }));
    while (groups.length > capacity) {
      const fam = new Map<string, PortGroup[]>();
      for (const g of groups) {
        const m = g.members[0];
        const sig = busFamily(m);
        if (!fam.has(sig)) fam.set(sig, []);
        fam.get(sig)!.push(g);
      }
      let biggest: PortGroup[] | null = null;
      for (const gs of fam.values()) {
        if (gs.length >= 2 && (!biggest || gs.length > biggest.length)) biggest = gs;
      }
      if (!biggest) break;
      const merged: PortGroup = { sideKey: key, members: biggest.flatMap((g) => g.members), bus: true, order: [], desired: 0, pos: 0, blocked: [] };
      groups = [...groups.filter((g) => !biggest!.includes(g)), merged];
    }
    if (groups.length > room) {
      // One report per crowded side, naming its connectors
      const ids = [...new Set(items.map((it) => it.plan.id))];
      diagnostics.push({
        edgeId: ids[0],
        severity: 'soft',
        code: 'port_crowded',
        message: `Side "${side}" of "${ep.id}" carries ${groups.length} connectors of different kinds (${ids.map((id) => `"${id}"`).join(', ')}); ports are closer than ${MIN_PORT_PITCH}px.`,
      });
    }

    // Order: hints from a previous routing pass, else the other end's position along the side
    const axisCoord = (pt: Point) => (isHorizontalSide(side) ? pt.y : pt.x);
    for (const g of groups) {
      const others = g.members.map((m) => axisCoord(center(otherEnd(m.plan, m.end).attach)));
      const avg = others.reduce((a, b) => a + b, 0) / others.length;
      const hint = orderHints?.get(`${key}|${g.members[0].plan.idx}|${g.members[0].end}`);
      g.order = hint ? [...hint, avg, g.members[0].plan.idx] : [0, 0, avg, g.members[0].plan.idx];
    }
    groups.sort((a, b) => {
      for (let i = 0; i < Math.min(a.order.length, b.order.length); i++) {
        if (Math.abs(a.order[i] - b.order[i]) > 1e-6) return a.order[i] - b.order[i];
      }
      return 0;
    });
    const n = groups.length;
    const mid = Math.max(span.lo, Math.min(span.hi, span.center));
    groups.forEach((g, i) => {
      // The group's own far ends are where it is going, not in its way; on a frameless plot, the
      // stretches where a port would meet no ink are kept out of too
      g.blocked = [...blockedApproaches(ep, side, scene, new Set(g.members.map((m) => otherEnd(m.plan, m.end).id))), ...noInkStretches(ep, side)];
      const m0 = g.members[0];
      const straight = !g.bus ? (straightTarget(m0.plan) ?? elbowTarget(m0.plan, m0.end, scene)) : null;
      g.desired = inkTarget(ep, side, straight ?? mid + (i - (n - 1) / 2) * PORT_PITCH, g.blocked, span);
    });
    state.groups.set(key, groups);
    for (const g of groups) {
      for (const m of g.members) {
        if (m.end === 'start') state.startGroup[m.plan.idx] = g;
        else state.endGroup[m.plan.idx] = g;
      }
    }
  }

  settlePorts(plans, state, scale);
  separateRuns(plans, state, scene, scale);
  return state;
}

/**
 * Positions every port group from its desired coordinate: spread along each side with room for
 * labels, kept out of blocked stretches, then straight-capable edges given matching ends.
 */
function settlePorts(plans: EdgePlan[], state: PortState, scale: SolvedLayout['scale']): void {
  const solve = () => {
    for (const [sideKey, groups] of state.groups) {
      const span = state.spans.get(sideKey)!;
      // A labeled connector running on between neighbours needs room for its label on its line
      const half = (g: PortGroup) => {
        const label = g.members.find((m) => m.plan.spec.label)?.plan.spec.label;
        return label ? edgeLabelBox(label, scale).h / 2 + 4 : 0;
      };
      const pitches = groups.slice(1).map((g, i) => Math.max(PORT_PITCH, half(groups[i]) + half(g)));
      const pos = placeOrdered(
        groups.map((g) => g.desired),
        span.lo,
        span.hi,
        pitches,
      );
      groups.forEach((g, i) => (g.pos = pos[i]));
      // Spreading may push a port into a blocked stretch: move it to the nearest free edge of
      // that stretch that keeps its order and spacing
      groups.forEach((g, i) => {
        if (!inBlocked(g, g.pos)) return;
        const lo = i > 0 ? groups[i - 1].pos + MIN_PORT_PITCH : span.lo;
        const hi = i + 1 < groups.length ? groups[i + 1].pos - MIN_PORT_PITCH : span.hi;
        // On a frameless plot: where the port meets ink, preferring a short run on to it
        const { plan: pm, end: em } = g.members[0];
        const ep = endpointFor(pm, em);
        if (inkContact(ep, sideOf(pm, em)) && lo <= hi) {
          const t = inkTarget(ep, sideOf(pm, em), g.pos, g.blocked, { lo, hi });
          if (!inBlocked(g, t)) g.pos = t;
          return;
        }
        const cands = g.blocked.flatMap(([a, b]) => [a, b]).filter((t) => t >= lo - 0.01 && t <= hi + 0.01 && !inBlocked(g, t));
        if (cands.length > 0) g.pos = cands.reduce((best, t) => (Math.abs(t - g.pos) < Math.abs(best - g.pos) ? t : best));
      });
    }
  };
  solve();
  // Straight-capable edges whose two ends were pushed apart: both ends adopt the end that is more
  // constrained (more ports on its side), if that coordinate is still inside both spans.
  for (let iter = 0; iter < 2; iter++) {
    let changed = false;
    for (const plan of plans) {
      if (plan.error) continue;
      const gs = state.startGroup[plan.idx];
      const ge = state.endGroup[plan.idx];
      if (!gs || !ge || gs.bus || ge.bus) continue;
      if (straightTarget(plan) === null || Math.abs(gs.pos - ge.pos) < 0.05) continue;
      const ns = state.groups.get(gs.sideKey)!.length;
      const ne = state.groups.get(ge.sideKey)!.length;
      const target = ns >= ne ? gs.pos : ge.pos;
      const sa = state.spans.get(gs.sideKey)!;
      const sb = state.spans.get(ge.sideKey)!;
      if (target < Math.max(sa.lo, sb.lo) - 0.05 || target > Math.min(sa.hi, sb.hi) + 0.05) continue;
      if (inBlocked(gs, target) || inBlocked(ge, target)) continue;
      gs.desired = target;
      ge.desired = target;
      changed = true;
    }
    if (!changed) break;
    solve();
  }
  // Whatever mismatch is left: move one end onto the other where its side has room for it
  const fits = (g: PortGroup, t: number): boolean => {
    const groups = state.groups.get(g.sideKey)!;
    const span = state.spans.get(g.sideKey)!;
    if (t < span.lo - 0.05 || t > span.hi + 0.05) return false;
    if (inBlocked(g, t)) return false;
    const i = groups.indexOf(g);
    if (i > 0 && t - groups[i - 1].pos < MIN_PORT_PITCH - 0.05) return false;
    if (i + 1 < groups.length && groups[i + 1].pos - t < MIN_PORT_PITCH - 0.05) return false;
    return true;
  };
  for (const plan of plans) {
    if (plan.error) continue;
    const gs = state.startGroup[plan.idx];
    const ge = state.endGroup[plan.idx];
    if (!gs || !ge || gs.bus || ge.bus) continue;
    if (straightTarget(plan) === null || Math.abs(gs.pos - ge.pos) < 0.05) continue;
    if (fits(ge, gs.pos)) ge.pos = gs.pos;
    else if (fits(gs, ge.pos)) gs.pos = ge.pos;
  }
  // That can leave a port nearer than PORT_PITCH to its neighbour, and two connectors leaving a
  // side that close read as one double line: a neighbour holding no straight connection steps away
  // to PORT_PITCH where its side has room
  const straight = (g: PortGroup): boolean => {
    if (g.bus) return true;
    const plan = g.members[0].plan;
    const [gs, ge] = [state.startGroup[plan.idx], state.endGroup[plan.idx]];
    return straightTarget(plan) !== null && Boolean(gs && ge) && Math.abs(gs.pos - ge.pos) < 0.05;
  };
  for (const [sideKey, groups] of state.groups) {
    const span = state.spans.get(sideKey)!;
    for (let i = 0; i + 1 < groups.length; i++) {
      const [a, b] = [groups[i], groups[i + 1]];
      const short = PORT_PITCH - (b.pos - a.pos);
      if (short <= 0.05) continue;
      const up = b.pos + short;
      if (!straight(b) && up <= span.hi + 0.05 && !inBlocked(b, up) && (i + 2 >= groups.length || groups[i + 2].pos - up >= PORT_PITCH - 0.05)) {
        b.pos = up;
        continue;
      }
      const down = a.pos - short;
      if (!straight(a) && down >= span.lo - 0.05 && !inBlocked(a, down) && (i === 0 || down - groups[i - 1].pos >= PORT_PITCH - 0.05)) a.pos = down;
    }
  }
}

/** The straight run an edge reserves at one end: from its port to the tip of its stub. */
interface ReservedRun {
  plan: EdgePlan;
  group: PortGroup;
  a: Point;
  b: Point;
}

function reservedRuns(plans: EdgePlan[], state: PortState, scene: Scene): ReservedRun[] {
  const runs: ReservedRun[] = [];
  for (const plan of plans) {
    if (plan.error) continue;
    const st = computeStubs(plan, portOf(state, plan, 'start'), portOf(state, plan, 'end'), obstaclesFor(scene, plan), scene.frames);
    runs.push({ plan, group: state.startGroup[plan.idx], a: st.start, b: st.startStub });
    runs.push({ plan, group: state.endGroup[plan.idx], a: st.endStub, b: st.end });
  }
  return runs;
}

/** Two runs of different edges on (nearly) one line: closer than a lane and overlapping. */
function runsCollide(r: ReservedRun, s: ReservedRun): boolean {
  const rH = Math.abs(r.a.y - r.b.y) < 0.05;
  const sH = Math.abs(s.a.y - s.b.y) < 0.05;
  if (rH !== sH) return false;
  const dist = rH ? Math.abs(r.a.y - s.a.y) : Math.abs(r.a.x - s.a.x);
  const ov = rH ? overlap1(r.a.x, r.b.x, s.a.x, s.b.x) : overlap1(r.a.y, r.b.y, s.a.y, s.b.y);
  return dist < EDGE_LANE - 0.05 && ov > 0.5;
}

/**
 * Ports on different nodes can face one gap at the same coordinate, so their reserved runs lie on
 * one line and the two connectors would share it. Each such pair is pulled apart: one of the two
 * ports (the one not holding a straight connection, where its side has room) gets the other run's
 * stretch as blocked and moves off it. Pairs that cannot be separated are left to the router,
 * whose shared-line check reports them.
 */
function separateRuns(plans: EdgePlan[], state: PortState, scene: Scene, scale: SolvedLayout['scale']): void {
  for (let round = 0; round < 3; round++) {
    const runs = reservedRuns(plans, state, scene);
    let moved = false;
    for (let i = 0; i < runs.length; i++) {
      for (let j = i + 1; j < runs.length; j++) {
        const r = runs[i];
        const s = runs[j];
        if (r.plan === s.plan || r.group === s.group || r.group.sideKey === s.group.sideKey) continue;
        if (!runsCollide(r, s)) continue;
        // Moving a port that holds a straight connection would bend it: try the other one first
        const anchored = (g: PortGroup) => (!g.bus && straightTarget(g.members[0].plan) !== null ? 1 : 0);
        const order = anchored(r.group) <= anchored(s.group) ? [r, s] : [s, r];
        for (const [mine, theirs] of [order, [order[1], order[0]]]) {
          const g = mine.group;
          const span = state.spans.get(g.sideKey)!;
          const t = isHorizontalSide(sideOf(g.members[0].plan, g.members[0].end)) ? theirs.a.y : theirs.a.x;
          const blocked: Array<[number, number]> = [...g.blocked, [t - EDGE_LANE, t + EDGE_LANE]];
          const want = clearOf(g.pos, blocked, span);
          if (blocked.some(([lo, hi]) => want > lo && want < hi)) continue;
          g.blocked = blocked;
          g.desired = want;
          moved = true;
          break;
        }
      }
    }
    if (!moved) return;
    settlePorts(plans, state, scale);
  }
}

// ── Routing on a sparse orthogonal grid ──

interface Seg {
  /** Fixed coordinate (y of a horizontal segment, x of a vertical one). */
  c: number;
  a: number;
  b: number;
  edge: number;
}

interface RouteWorld {
  scene: Scene;
  hSegs: Seg[];
  vSegs: Seg[];
  /** Arrowhead regions of routed edges (crossing them hides the head). */
  heads: Array<{ rect: Rect; edge: number }>;
  /**
   * Tips of every edge's reserved runs, where its route turns onto (or off) its straight run. Another
   * connector passing next to a tip would leave the owner no free way to reach it.
   */
  tips: Array<{ p: Point; edge: number }>;
  /** Bus keys per edge: edges sharing a key may share segments. */
  busKeys: Map<number, Set<string>>;
}

function mates(world: RouteWorld, a: number, b: number): boolean {
  const ka = world.busKeys.get(a);
  const kb = world.busKeys.get(b);
  if (!ka || !kb) return false;
  for (const k of ka) if (kb.has(k)) return true;
  return false;
}

function addRoute(world: RouteWorld, edge: number, pts: Point[], head = true): void {
  for (let i = 0; i + 1 < pts.length; i++) {
    const p = pts[i];
    const q = pts[i + 1];
    if (Math.abs(p.y - q.y) < 0.05) world.hSegs.push({ c: p.y, a: Math.min(p.x, q.x), b: Math.max(p.x, q.x), edge });
    else world.vSegs.push({ c: p.x, a: Math.min(p.y, q.y), b: Math.max(p.y, q.y), edge });
  }
  if (head && pts.length >= 2) {
    const e = pts[pts.length - 1];
    const d = pts[pts.length - 2];
    const len = Math.min(ARROW_ZONE, Math.abs(e.x - d.x) + Math.abs(e.y - d.y));
    const ux = Math.sign(e.x - d.x);
    const uy = Math.sign(e.y - d.y);
    const tail = { x: e.x - ux * len, y: e.y - uy * len };
    world.heads.push({
      rect: inflate({ x: Math.min(e.x, tail.x), y: Math.min(e.y, tail.y), w: Math.abs(e.x - tail.x), h: Math.abs(e.y - tail.y) }, 4),
      edge,
    });
  }
}

interface RouteRequest {
  edge: number;
  start: Point;
  startStub: Point;
  startDir: number; // direction index of the stub (0:+x 1:-x 2:+y 3:-y)
  end: Point;
  endStub: Point;
  endDir: number; // direction of travel along the final stub (into the node)
  obstacles: Rect[];
  /** Allow sharing a line with other edges (heavily penalised) when nothing else works. */
  allowOverlap: boolean;
  margin: number;
  /**
   * How far outside a box a segment still counts as touching it: running along a box outline reads
   * as part of the box. Less only when the edge's own stub is shorter than that.
   */
  hug: number;
  /** The frame the connector should not leave (its home container's), if any. */
  home: Rect | null;
  /** Containers holding an end (or being one): the connector passes through their header bands. */
  own: Set<string>;
}

const DIRS = [
  { dx: 1, dy: 0 },
  { dx: -1, dy: 0 },
  { dx: 0, dy: 1 },
  { dx: 0, dy: -1 },
];

function dirIndex(n: Point): number {
  if (n.x > 0) return 0;
  if (n.x < 0) return 1;
  if (n.y > 0) return 2;
  return 3;
}

/** Binary min-heap of (key, value) pairs in typed arrays; equal keys pop in insertion order. */
class MinHeap {
  private keys = new Float64Array(1024);
  private vals = new Int32Array(1024);
  private seqs = new Float64Array(1024);
  private n = 0;
  private counter = 0;
  get size(): number {
    return this.n;
  }
  push(key: number, val: number): void {
    if (this.n === this.keys.length) this.grow();
    const { keys, vals, seqs } = this;
    const seq = this.counter++;
    let i = this.n++;
    // Sift up: move parents down until the new entry fits
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (keys[p] < key || (keys[p] === key && seqs[p] < seq)) break;
      keys[i] = keys[p];
      vals[i] = vals[p];
      seqs[i] = seqs[p];
      i = p;
    }
    keys[i] = key;
    vals[i] = val;
    seqs[i] = seq;
  }
  pop(): { key: number; val: number } {
    const { keys, vals, seqs } = this;
    const top = { key: keys[0], val: vals[0] };
    const n = --this.n;
    if (n > 0) {
      const key = keys[n];
      const val = vals[n];
      const seq = seqs[n];
      let i = 0;
      // Sift down: move the smaller child up until the last entry fits
      for (;;) {
        const l = 2 * i + 1;
        if (l >= n) break;
        const r = l + 1;
        const c = r < n && (keys[r] < keys[l] || (keys[r] === keys[l] && seqs[r] < seqs[l])) ? r : l;
        if (key < keys[c] || (key === keys[c] && seq < seqs[c])) break;
        keys[i] = keys[c];
        vals[i] = vals[c];
        seqs[i] = seqs[c];
        i = c;
      }
      keys[i] = key;
      vals[i] = val;
      seqs[i] = seq;
    }
    return top;
  }
  private grow(): void {
    const size = this.keys.length * 2;
    const keys = new Float64Array(size);
    const vals = new Int32Array(size);
    const seqs = new Float64Array(size);
    keys.set(this.keys);
    vals.set(this.vals);
    seqs.set(this.seqs);
    this.keys = keys;
    this.vals = vals;
    this.seqs = seqs;
  }
}

function uniqSorted(vals: number[]): number[] {
  const s = vals.map(round1).sort((a, b) => a - b);
  const out: number[] = [];
  for (const v of s) if (out.length === 0 || v - out[out.length - 1] > 0.05) out.push(v);
  return out;
}

function withMidpoints(vals: number[]): number[] {
  const out = [...vals];
  for (let i = 0; i + 1 < vals.length; i++) if (vals[i + 1] - vals[i] > 3) out.push((vals[i] + vals[i + 1]) / 2);
  return uniqSorted(out);
}

/**
 * Search arrays, kept between searches and stamped per search instead of cleared: per state the
 * cost, parent, run length, and seen/closed stamps; per grid step its cost (shared by the run kinds).
 */
interface SearchBuffers {
  g: Float64Array;
  parent: Int32Array;
  runLen: Float64Array;
  seen: Int32Array;
  closed: Int32Array;
  step: Float64Array;
  stepSeen: Int32Array;
  gen: number;
}
let buffers: SearchBuffers | null = null;

function searchBuffers(n: number): SearchBuffers {
  if (!buffers || buffers.g.length < n || buffers.gen >= 0x7ffffff0) {
    const size = Math.max(n, buffers ? buffers.g.length : 0);
    buffers = {
      g: new Float64Array(size),
      parent: new Int32Array(size),
      runLen: new Float64Array(size),
      seen: new Int32Array(size),
      closed: new Int32Array(size),
      step: new Float64Array(size),
      stepSeen: new Int32Array(size),
      gen: 0,
    };
  }
  buffers.gen++;
  return buffers;
}

/**
 * A* from startStub to endStub over a grid whose lines are obstacle and frame offsets, gap centers,
 * lanes beside every routed segment, and outer lanes around the content. Returns the full
 * polyline (start … end), or null when the stubs cannot be joined.
 */
function astar(world: RouteWorld, req: RouteRequest): Point[] | null {
  const { scene } = world;
  const C = EDGE_CLEARANCE;
  const content = scene.content;
  const bx0 = content.x - req.margin;
  const bx1 = content.x + content.w + req.margin;
  const by0 = content.y - req.margin;
  const by1 = content.y + content.h + req.margin;
  const xs: number[] = [req.startStub.x, req.endStub.x];
  const ys: number[] = [req.startStub.y, req.endStub.y];
  for (const r of req.obstacles) {
    xs.push(r.x - C, r.x + r.w + C);
    ys.push(r.y - C, r.y + r.h + C);
  }
  for (const f of scene.frames) {
    xs.push(f.x - C, f.x + C, f.x + f.w - C, f.x + f.w + C);
    ys.push(f.y - C, f.y + C, f.y + f.h - C, f.y + f.h + C);
  }
  // Lanes just far enough off a divider not to read as running along it
  for (const d of scene.dividers) {
    if (d.w === 0) xs.push(d.x - FRAME_NEAR, d.x + FRAME_NEAR);
    else ys.push(d.y - FRAME_NEAR, d.y + FRAME_NEAR);
  }
  for (let k = 0; k < 3; k++) {
    const o = 2 * C + k * EDGE_LANE;
    xs.push(content.x - o, content.x + content.w + o);
    ys.push(content.y - o, content.y + content.h + o);
  }
  for (const s of world.vSegs) xs.push(s.c - EDGE_LANE, s.c + EDGE_LANE);
  for (const s of world.hSegs) ys.push(s.c - EDGE_LANE, s.c + EDGE_LANE);
  const X = withMidpoints(uniqSorted(xs.filter((v) => v >= bx0 && v <= bx1)));
  const Y = withMidpoints(uniqSorted(ys.filter((v) => v >= by0 && v <= by1)));
  const nx = X.length;
  const ny = Y.length;
  const sx = X.findIndex((v) => Math.abs(v - round1(req.startStub.x)) < 0.06);
  const sy = Y.findIndex((v) => Math.abs(v - round1(req.startStub.y)) < 0.06);
  const ex = X.findIndex((v) => Math.abs(v - round1(req.endStub.x)) < 0.06);
  const ey = Y.findIndex((v) => Math.abs(v - round1(req.endStub.y)) < 0.06);
  if (sx < 0 || sy < 0 || ex < 0 || ey < 0) return null;

  // Per grid line: the obstacles, frames and routed segments a step along it can touch. Each item
  // covers an open interval of lines; they are found by binary search on the sorted coordinates,
  // and every line lists its items in their original order.
  const near = <T>(coords: number[], items: T[], interval: (item: T) => [number, number]): T[][] => {
    const out: T[][] = coords.map(() => []);
    for (const it of items) {
      const [lo, hi] = interval(it);
      let k = firstAbove(coords, lo);
      for (; k < coords.length && coords[k] < hi; k++) out[k].push(it);
    }
    return out;
  };
  const hObs = near(Y, req.obstacles, (r) => [r.y - C, r.y + r.h + C]);
  const vObs = near(X, req.obstacles, (r) => [r.x - C, r.x + r.w + C]);
  const hFrames = near(Y, scene.frames, (f) => [f.y - FRAME_NEAR, f.y + f.h + FRAME_NEAR]);
  const vFrames = near(X, scene.frames, (f) => [f.x - FRAME_NEAR, f.x + f.w + FRAME_NEAR]);
  const hBands = near(Y, scene.bands, (b) => [b.rect.y + 0.5, b.rect.y + b.rect.h - 0.5]);
  const vBands = near(
    X,
    scene.bands.filter((b) => !req.own.has(b.id)),
    (b) => [b.rect.x + 0.5, b.rect.x + b.rect.w - 0.5],
  );
  const hDividers = near(
    Y,
    scene.dividers.filter((d) => d.h === 0),
    (d) => [d.y - FRAME_NEAR, d.y + FRAME_NEAR],
  );
  const vDividers = near(
    X,
    scene.dividers.filter((d) => d.w === 0),
    (d) => [d.x - FRAME_NEAR, d.x + FRAME_NEAR],
  );
  const lane = EDGE_LANE - 0.05;
  const hPar = near(Y, world.hSegs, (s) => [s.c - lane, s.c + lane]);
  const vPar = near(X, world.vSegs, (s) => [s.c - lane, s.c + lane]);
  // Segments across each line, sorted by where they cross it, so a step finds those it crosses by
  // binary search
  const byC = (a: Seg, b: Seg) => a.c - b.c;
  const hPerp = near(Y, world.vSegs, (s) => [s.a + 0.5, s.b - 0.5]).map((l) => l.sort(byC));
  const vPerp = near(X, world.hSegs, (s) => [s.a + 0.5, s.b - 0.5]).map((l) => l.sort(byC));
  const heads = world.heads.filter((h) => !mates(world, h.edge, req.edge) && h.edge !== req.edge);
  // A step can only hit an arrowhead box whose interior its line passes
  const hHeads = near(Y, heads, (h) => [h.rect.y, h.rect.y + h.rect.h]);
  const vHeads = near(X, heads, (h) => [h.rect.x, h.rect.x + h.rect.w]);
  const tips = world.tips.filter((t) => t.edge !== req.edge && !mates(world, t.edge, req.edge));
  const hTips = near(Y, tips, (t) => [t.p.y - MIN_SEPARATION, t.p.y + MIN_SEPARATION]);
  const vTips = near(X, tips, (t) => [t.p.x - MIN_SEPARATION, t.p.x + MIN_SEPARATION]);

  const stepCost = (ix: number, iy: number, d: number): number => {
    const horiz = d < 2;
    const p = { x: X[ix], y: Y[iy] };
    const q = { x: X[ix + DIRS[d].dx], y: Y[iy + DIRS[d].dy] };
    const len = Math.abs(q.x - p.x) + Math.abs(q.y - p.y);
    let cost = len;
    const c = horiz ? p.y : p.x;
    const a0 = horiz ? Math.min(p.x, q.x) : Math.min(p.y, q.y);
    const a1 = horiz ? Math.max(p.x, q.x) : Math.max(p.y, q.y);
    // Boxes: never through, keep clear of their sides
    for (const r of horiz ? hObs[iy] : vObs[ix]) {
      if (segmentHitsRect(p, q, r, -req.hug)) return Infinity;
      const ov = horiz ? overlap1(a0, a1, r.x, r.x + r.w) : overlap1(a0, a1, r.y, r.y + r.h);
      if (ov <= 0) continue;
      const lo = horiz ? r.y : r.x;
      const hi = horiz ? r.y + r.h : r.x + r.w;
      const dist = c < lo ? lo - c : c > hi ? c - hi : 0;
      if (dist < C) cost += (C - dist) * ov * 0.7;
    }
    // Frames: do not run along a frame line; each crossing costs a little
    for (const f of horiz ? hFrames[iy] : vFrames[ix]) {
      const [l0, l1, s0, s1, p0, p1] = horiz ? [f.y, f.y + f.h, f.x, f.x + f.w, f.x, f.x + f.w] : [f.x, f.x + f.w, f.y, f.y + f.h, f.y, f.y + f.h];
      const ov = overlap1(a0, a1, s0, s1);
      if (ov > 0) {
        for (const line of [l0, l1]) {
          const dist = Math.abs(c - line);
          if (dist < FRAME_NEAR) cost += (FRAME_NEAR - dist) * ov * 1.2;
        }
      }
      const from = horiz ? p.x : p.y;
      const to = horiz ? q.x : q.y;
      for (const line of [p0, p1]) {
        const crossed = to > from ? line > from && line <= to : line < from && line >= to;
        if (crossed && c > l0 + 0.5 && c < l1 - 0.5) cost += f === req.home ? HOME_EXIT_COST : FRAME_CROSS_COST;
      }
    }
    // Header bands: never run along one; pass through one only into or out of its container
    for (const band of horiz ? hBands[iy] : vBands[ix]) {
      const ov = horiz ? overlap1(a0, a1, band.rect.x, band.rect.x + band.rect.w) : overlap1(a0, a1, band.rect.y, band.rect.y + band.rect.h);
      if (ov > 0) cost += ov * (!horiz ? BAND_CROSS_COST : req.own.has(band.id) ? OWN_BAND_RUN_COST : BAND_RUN_COST);
    }
    // Dividers: crossing one is free, running beside it is not
    for (const dv of horiz ? hDividers[iy] : vDividers[ix]) {
      const ov = horiz ? overlap1(a0, a1, dv.x, dv.x + dv.w) : overlap1(a0, a1, dv.y, dv.y + dv.h);
      if (ov > 0) cost += (FRAME_NEAR - Math.abs(c - (horiz ? dv.y : dv.x))) * ov * 1.2;
    }
    // Routed edges: own lane, few crossings, keep off arrowheads
    for (const s of horiz ? hPar[iy] : vPar[ix]) {
      if (s.edge === req.edge) continue;
      const ov = overlap1(a0, a1, s.a, s.b);
      if (ov <= 0.5) continue;
      const dist = Math.abs(s.c - c);
      if (mates(world, s.edge, req.edge)) {
        if (dist < 0.05) cost -= len * 0.4;
        continue;
      }
      if (dist < MIN_SEPARATION) {
        if (!req.allowOverlap) return Infinity;
        cost += 600 + ov * 20;
      } else {
        cost += (EDGE_LANE - dist) * ov * 1.5;
      }
    }
    const from = horiz ? p.x : p.y;
    const to = horiz ? q.x : q.y;
    // Crossed: c in (from, to] going up the axis, in [to, from) going down
    const perp = horiz ? hPerp[iy] : vPerp[ix];
    for (let k = to > from ? firstAbove(perp, from, true) : firstAtLeast(perp, to); k < perp.length; k++) {
      const s = perp[k];
      if (to > from ? s.c > to : s.c >= from) break;
      if (s.edge !== req.edge && !mates(world, s.edge, req.edge)) cost += CROSS_COST;
    }
    for (const h of horiz ? hHeads[iy] : vHeads[ix]) if (segmentHitsRect(p, q, h.rect, 0)) cost += 150;
    // Other edges' run tips: passing next to one cuts its owner off from it
    for (const t of horiz ? hTips[iy] : vTips[ix]) {
      const along = horiz ? t.p.x : t.p.y;
      if (along <= a0 - MIN_SEPARATION || along >= a1 + MIN_SEPARATION) continue;
      if (!req.allowOverlap) return Infinity;
      cost += 600;
    }
    return Math.max(len * 0.1, cost);
  };

  // A state is a grid point, the heading it was reached with, and the run it is on. Kind 0: a run of
  // HAIRPIN_RUN or more, or the start stub's run. Kinds 1-2: a run under SHORT_RUN; kinds 3-4: a run
  // under HAIRPIN_RUN; within each pair, which of the two perpendicular headings the path had before
  // the run. Turning back at the end of such a run draws a hook or a hairpin, turning on the same
  // way around a run under SHORT_RUN draws a step: they cost extra, so the run kind is part of the
  // state and A* compares like with like.
  const KINDS = 5;
  const nStates = nx * ny * 4 * KINDS;
  const { g: gBuf, parent, runLen, seen, closed, step: stepBuf, stepSeen, gen } = searchBuffers(nStates);
  const stepAt = (ix: number, iy: number, nd: number): number => {
    const i = (iy * nx + ix) * 4 + nd;
    if (stepSeen[i] !== gen) {
      stepSeen[i] = gen;
      stepBuf[i] = stepCost(ix, iy, nd);
    }
    return stepBuf[i];
  };
  // g, parent and runLen of a state are valid only once `seen` carries this search's stamp
  const gOf = (st: number) => (seen[st] === gen ? gBuf[st] : Infinity);
  const heap = new MinHeap();
  const sid = (ix: number, iy: number, d: number, k: number) => ((iy * nx + ix) * 4 + d) * KINDS + k;
  // Remaining length, plus the bend any path still needs when the end is off both axes
  const h = (ix: number, iy: number) => {
    const dx = Math.abs(X[ix] - X[ex]);
    const dy = Math.abs(Y[iy] - Y[ey]);
    return dx + dy + (dx > 0.05 && dy > 0.05 ? BEND_COST : 0);
  };
  const s0 = sid(sx, sy, req.startDir, 0);
  seen[s0] = gen;
  gBuf[s0] = 0;
  parent[s0] = -1;
  runLen[s0] = 0;
  heap.push(h(sx, sy), s0);
  const endAxis = req.endDir < 2 ? 0 : 1;
  const reverse = [1, 0, 3, 2];
  /** Kind of a run of length `run` on heading `d` entered from heading `before`. */
  const kindOf = (run: number, d: number, before: number): number => {
    if (run >= HAIRPIN_RUN - 0.05) return 0;
    const side = d < 2 ? before - 2 : before; // 0 or 1: which perpendicular heading came before
    return 1 + side + (run >= SHORT_RUN - 0.05 ? 2 : 0);
  };
  const beforeOf = (d: number, k: number): number => {
    const side = (k - 1) % 2;
    return d < 2 ? side + 2 : side;
  };
  /** Cost of turning from heading `d` onto `nd` at the end of a run of kind `k`. */
  const shortRunCost = (d: number, k: number, nd: number): number => {
    if (k === 0) return 0;
    const before = beforeOf(d, k);
    const short = k <= 2;
    if (nd === reverse[before]) return short ? HOOK_COST : HAIRPIN_COST;
    return nd === before ? (short ? JOG_COST : STEP_COST) : 0;
  };
  let best = -1;
  let bestCost = Infinity;
  let expansions = 0;
  while (heap.size > 0 && expansions < MAX_EXPANSIONS) {
    const { key, val: s } = heap.pop();
    if (key >= bestCost) break;
    if (closed[s] === gen) continue;
    closed[s] = gen;
    expansions++;
    const k = s % KINDS;
    const dc = (s - k) / KINDS;
    const d = dc & 3;
    const cell = dc >> 2;
    const ix = cell % nx;
    const iy = (cell - ix) / nx;
    if (ix === ex && iy === ey) {
      // Arriving along the final stub's axis needs it to be heading into the node
      if (d === reverse[req.endDir]) continue;
      const total = gBuf[s] + ((d < 2 ? 0 : 1) === endAxis ? 0 : BEND_COST + shortRunCost(d, k, req.endDir));
      if (total < bestCost) {
        bestCost = total;
        best = s;
      }
      continue;
    }
    for (let nd = 0; nd < 4; nd++) {
      if (nd === reverse[d]) continue;
      const jx = ix + DIRS[nd].dx;
      const jy = iy + DIRS[nd].dy;
      if (jx < 0 || jx >= nx || jy < 0 || jy >= ny) continue;
      const step = stepAt(ix, iy, nd);
      if (step === Infinity) continue;
      const len = Math.abs(X[jx] - X[ix]) + Math.abs(Y[jy] - Y[iy]);
      const bends = (nd < 2) !== (d < 2);
      const run = bends ? len : runLen[s] + len;
      const nk = bends ? kindOf(run, nd, d) : k === 0 ? 0 : kindOf(run, d, beforeOf(d, k));
      const t = sid(jx, jy, nd, nk);
      const ng = gBuf[s] + step + (bends ? BEND_COST + shortRunCost(d, k, nd) : 0);
      if (ng < gOf(t)) {
        seen[t] = gen;
        gBuf[t] = ng;
        parent[t] = s;
        runLen[t] = run;
        heap.push(ng + h(jx, jy), t);
      }
    }
  }
  if (activeBudget) activeBudget.remaining -= expansions;
  if (best < 0) return null;
  const grid: Point[] = [];
  for (let s = best; s >= 0; s = parent[s]) {
    const cell = ((s - (s % KINDS)) / KINDS) >> 2;
    const ix = cell % nx;
    grid.push({ x: X[ix], y: Y[(cell - ix) / nx] });
    if (s === s0) break;
  }
  grid.reverse();
  return simplifyOrthogonal([req.start, ...grid, req.end]);
}

/** Index of the first value above `v` in ascending `xs` (or of segments by their `c`). */
function firstAbove(xs: number[] | Seg[], v: number, bySeg = false): number {
  let lo = 0;
  let hi = xs.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    const x = bySeg ? (xs as Seg[])[mid].c : (xs as number[])[mid];
    if (x > v) hi = mid;
    else lo = mid + 1;
  }
  return lo;
}

/** Index of the first segment whose `c` is at least `v` in segments sorted by `c`. */
function firstAtLeast(segs: Seg[], v: number): number {
  let lo = 0;
  let hi = segs.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (segs[mid].c >= v) hi = mid;
    else lo = mid + 1;
  }
  return lo;
}

/** Free distance from `p` along `n` before hitting one of `obstacles`. */
function rayFree(p: Point, n: Point, obstacles: Rect[], limit: number): number {
  let free = limit;
  for (const r of obstacles) {
    if (n.x !== 0) {
      if (p.y <= r.y + 0.5 || p.y >= r.y + r.h - 0.5) continue;
      const d = n.x > 0 ? r.x - p.x : p.x - (r.x + r.w);
      if (d >= -0.5 && d < free) free = Math.max(0, d);
    } else {
      if (p.x <= r.x + 0.5 || p.x >= r.x + r.w - 0.5) continue;
      const d = n.y > 0 ? r.y - p.y : p.y - (r.y + r.h);
      if (d >= -0.5 && d < free) free = Math.max(0, d);
    }
  }
  return free;
}

/** Distance from a port to its node's cell boundary along the side normal. */
function bandAt(ep: Endpoint, side: Side, port: Point): number {
  const c = ep.cell;
  switch (side) {
    case 'left':
      return port.x - c.x;
    case 'right':
      return c.x + c.w - port.x;
    case 'top':
      return port.y - c.y;
    case 'bottom':
      return c.y + c.h - port.y;
  }
}

interface Stubs {
  start: Point;
  end: Point;
  startStub: Point;
  endStub: Point;
}

/** Distances along `n` from `exit` at which a straight run crosses a frame line. */
function frameCrossings(exit: Point, n: Point, frames: Rect[]): number[] {
  const out: number[] = [];
  for (const f of frames) {
    const [across, lo, hi, lines] = n.x !== 0 ? [exit.y, f.y, f.y + f.h, [f.x, f.x + f.w]] : [exit.x, f.x, f.x + f.w, [f.y, f.y + f.h]];
    if (across <= lo + 0.5 || across >= hi - 0.5) continue;
    for (const l of lines) {
      const d = (l - (n.x !== 0 ? exit.x : exit.y)) * (n.x !== 0 ? n.x : n.y);
      if (d > 0.5) out.push(d);
    }
  }
  return out;
}

/**
 * A stub length near `len`, within [lo, hi], whose tip stays EDGE_CLEARANCE off every frame line the
 * stub crosses: a tip next to a frame line puts the connector's bend on that line, and leaves it no
 * way to reach the tip except along the line or by doubling back.
 */
function clearOfFrameLines(len: number, lo: number, hi: number, lines: number[]): number {
  const near = (l: number) => lines.some((d) => Math.abs(l - d) < EDGE_CLEARANCE - 0.05);
  if (!near(len)) return len;
  const cands = lines.flatMap((d) => [d - EDGE_CLEARANCE, d + EDGE_CLEARANCE]).filter((l) => l >= lo - 0.05 && l <= hi + 0.05 && !near(l));
  if (cands.length === 0) return len;
  return cands.reduce((best, l) => (Math.abs(l - len) < Math.abs(best - len) ? l : best));
}

function computeStubs(plan: EdgePlan, start: Point, end: Point, obstacles: Rect[], frames: Rect[]): Stubs {
  const ns = sideNormal(plan.fromSide);
  const ne = sideNormal(plan.toSide);
  const bs = Math.max(0, bandAt(plan.from, plan.fromSide, start));
  const be = Math.max(0, bandAt(plan.to, plan.toSide, end));
  const exitS = { x: start.x + ns.x * bs, y: start.y + ns.y * bs };
  const exitE = { x: end.x + ne.x * be, y: end.y + ne.y * be };
  const wantS = plan.spec.bidirectional ? MIN_TERMINAL_RUN : MIN_START_RUN;
  const wantE = MIN_TERMINAL_RUN;
  // Longest stub that keeps clearance from the box in front of it
  const room = (free: number) => (free >= 2 * EDGE_CLEARANCE ? free - EDGE_CLEARANCE : free * 0.5);
  const roomS = room(rayFree(exitS, ns, obstacles, 400));
  const roomE = room(rayFree(exitE, ne, obstacles, 400));
  let ls = Math.min(wantS, roomS);
  let le = Math.min(wantE, roomE);
  // Shortest a stub may become to keep its tip off a frame line: half the start run, and the
  // arrowhead plus a visible shaft
  const minS = Math.min(ls, MIN_START_RUN / 2);
  const minE = Math.min(le, ARROW_LENGTH + 6);
  const linesS = frameCrossings(exitS, ns, frames);
  const linesE = frameCrossings(exitE, ne, frames);
  // Facing ends across a narrow gap: both stubs end on one line, the arrow end getting the room
  const gap = isHorizontalSide(plan.fromSide) ? Math.abs(exitE.x - exitS.x) : Math.abs(exitE.y - exitS.y);
  if (facing(plan) && ls + le > gap) {
    le = Math.min(wantE, Math.max(gap * 0.5, gap - Math.min(wantS, Math.max(4, gap * 0.3))));
    ls = gap - le;
    if (gap - minE >= minS) {
      ls = clearOfFrameLines(ls, minS, gap - minE, linesS);
      le = gap - ls;
    }
  } else {
    ls = clearOfFrameLines(ls, minS, roomS, linesS);
    le = clearOfFrameLines(le, minE, roomE, linesE);
  }
  return {
    start,
    end,
    startStub: { x: round1(exitS.x + ns.x * ls), y: round1(exitS.y + ns.y * ls) },
    endStub: { x: round1(exitE.x + ne.x * le), y: round1(exitE.y + ne.y * le) },
  };
}

/** Length of an end's stub beyond its node's cell. */
function stubRun(plan: EdgePlan, end: 'start' | 'end', st: Stubs): number {
  const ep = endpointFor(plan, end);
  const side = sideOf(plan, end);
  const port = end === 'start' ? st.start : st.end;
  const tip = end === 'start' ? st.startStub : st.endStub;
  return Math.abs(tip.x - port.x) + Math.abs(tip.y - port.y) - Math.max(0, bandAt(ep, side, port));
}

/** The frame of an edge's home container, as the scene holds it. */
function homeFrame(scene: Scene, plan: EdgePlan): Rect | null {
  const k = plan.homeId ? scene.frameIds.indexOf(plan.homeId) : -1;
  return k >= 0 ? scene.frames[k] : null;
}

/** The innermost framed container holding both ends of an edge, neither end being it. */
function homeOf(tree: TreeIndex, layout: SolvedLayout, edge: EdgeSpec): string | undefined {
  const ca = tree.chains.get(edge.from) ?? [];
  const cb = tree.chains.get(edge.to) ?? [];
  let home: string | undefined;
  for (let i = 0; i < Math.min(ca.length, cb.length) && ca[i] === cb[i]; i++) {
    if (ca[i] === edge.from || ca[i] === edge.to) break;
    const sn = layout.nodes.get(ca[i]);
    if (sn?.isContainer && isContainerNode(sn.node) && containerHasFrame(sn.node)) home = ca[i];
  }
  return home;
}

/** Obstacles an edge must avoid: every hard box, plus a container endpoint's own frame. */
function obstaclesFor(scene: Scene, plan: EdgePlan): Rect[] {
  const obs = scene.hard.map((h) => h.rect);
  for (const ep of [plan.from, plan.to]) if (ep.sn.isContainer) obs.push(ep.cell);
  return obs;
}

function portOf(state: PortState, plan: EdgePlan, end: 'start' | 'end'): Point {
  const g = end === 'start' ? state.startGroup[plan.idx] : state.endGroup[plan.idx];
  return portPoint(endpointFor(plan, end), sideOf(plan, end), g.pos);
}

/** Keys of the buses an edge belongs to: one per bus port group (a side may carry several). */
function busKeysOf(state: PortState, plan: EdgePlan): Set<string> {
  const keys = new Set<string>();
  for (const g of [state.startGroup[plan.idx], state.endGroup[plan.idx]]) {
    if (g?.bus) keys.add(`${g.sideKey}|${g.members[0].end}|${g.members[0].plan.idx}`);
  }
  return keys;
}

interface Routing {
  routes: Map<number, Point[]>;
  world: RouteWorld;
  /** Edge indices in the order they were routed. */
  order: number[];
}

interface PreparedEdge {
  obstacles: Rect[];
  stubs: Stubs;
}

/**
 * Reserves an edge's straight runs out of and into its ports (and their tips) before any routing,
 * so no connector routed earlier can occupy a run another connector has to take later.
 */
function prepareEdge(world: RouteWorld, p: EdgePlan, state: PortState, scene: Scene): PreparedEdge {
  const obstacles = obstaclesFor(scene, p);
  const stubs = computeStubs(p, portOf(state, p, 'start'), portOf(state, p, 'end'), obstacles, scene.frames);
  addRoute(world, p.idx, [stubs.start, stubs.startStub], false);
  addRoute(world, p.idx, [stubs.endStub, stubs.end]);
  world.tips.push({ p: stubs.startStub, edge: p.idx }, { p: stubs.endStub, edge: p.idx });
  return { obstacles, stubs };
}

/** Routes one prepared edge on the current world and records it there; false when no route exists. */
function routeEdge(world: RouteWorld, routes: Map<number, Point[]>, p: EdgePlan, { obstacles, stubs }: PreparedEdge): boolean {
  // A stub shorter than HUG leaves its tip that close to its own node: touching is all it can avoid
  const runOut = Math.min(stubRun(p, 'start', stubs), stubRun(p, 'end', stubs));
  const base: RouteRequest = {
    edge: p.idx,
    start: stubs.start,
    end: stubs.end,
    startStub: stubs.startStub,
    endStub: stubs.endStub,
    startDir: dirIndex(sideNormal(p.fromSide)),
    endDir: dirIndex(sideNormal(opposite(p.toSide))),
    obstacles,
    allowOverlap: false,
    margin: 160,
    hug: Math.max(-0.5, Math.min(HUG, runOut - 0.5)),
    home: homeFrame(world.scene, p),
    own: p.own,
  };
  const pts = astar(world, base) ?? astar(world, { ...base, margin: 480 }) ?? astar(world, { ...base, margin: 480, allowOverlap: true });
  if (!pts) return false;
  routes.set(p.idx, pts);
  addRoute(world, p.idx, pts);
  return true;
}

/**
 * Routes every edge, one at a time on the grid the earlier ones leave: the main flow first (it gets
 * the straight lines), bypasses and long connectors later.
 */
function routeAll(plans: EdgePlan[], state: PortState, scene: Scene): Routing {
  const world: RouteWorld = { scene, hSegs: [], vSegs: [], heads: [], tips: [], busKeys: new Map() };
  for (const plan of plans) if (!plan.error) world.busKeys.set(plan.idx, busKeysOf(state, plan));
  const relRank = (p: EdgePlan) => (p.topo?.relation === 'adjacent' ? 0 : p.topo?.relation === 'cross' ? 1 : 2);
  const order = plans
    .filter((p) => !p.error)
    .map((p) => {
      const s = portOf(state, p, 'start');
      const e = portOf(state, p, 'end');
      return { p, rank: relRank(p), len: Math.abs(s.x - e.x) + Math.abs(s.y - e.y) };
    })
    .sort((a, b) => a.rank - b.rank || a.len - b.len || a.p.idx - b.p.idx)
    .map(({ p }) => p);
  const prepared = new Map(order.map((p) => [p.idx, prepareEdge(world, p, state, scene)]));
  const routes = new Map<number, Point[]>();
  for (const p of order) routeEdge(world, routes, p, prepared.get(p.idx)!);
  return { routes, world, order: order.map((p) => p.idx) };
}

/**
 * Rips up two edges and routes them again, `first` before `second`, everything else staying where
 * it is. `state` may carry their ports traded.
 */
function reroutePair(plans: EdgePlan[], state: PortState, scene: Scene, base: Routing, first: number, second: number): Routing {
  const keep = (x: { edge: number }) => x.edge !== first && x.edge !== second;
  const world: RouteWorld = {
    scene,
    hSegs: base.world.hSegs.filter(keep),
    vSegs: base.world.vSegs.filter(keep),
    heads: base.world.heads.filter(keep),
    tips: base.world.tips.filter(keep),
    busKeys: base.world.busKeys,
  };
  const routes = new Map([...base.routes].filter(([i]) => i !== first && i !== second));
  const prepared = [first, second].map((i) => prepareEdge(world, plans[i], state, scene));
  routeEdge(world, routes, plans[first], prepared[0]);
  routeEdge(world, routes, plans[second], prepared[1]);
  // Keep the routing order meaningful for a later swap: `first` now goes where the earlier of the two was
  const order = [...base.order];
  const [ia, ib] = [order.indexOf(first), order.indexOf(second)].sort((x, y) => x - y);
  [order[ia], order[ib]] = [first, second];
  return { routes, world, order };
}

/** The same ports with two groups of one side trading places. */
function withTradedPorts(state: PortState, ga: PortGroup, gb: PortGroup): PortState {
  const na: PortGroup = { ...ga, pos: gb.pos };
  const nb: PortGroup = { ...gb, pos: ga.pos };
  const trade = (g: PortGroup) => (g === ga ? na : g === gb ? nb : g);
  return {
    groups: new Map([...state.groups].map(([k, gs]) => [k, gs.map(trade)])),
    spans: state.spans,
    startGroup: state.startGroup.map(trade),
    endGroup: state.endGroup.map(trade),
  };
}

/** Passing through a framed container that holds neither end: its frame crossed twice. */
const FOREIGN_FRAME_SCORE = 40;

/** Times a polyline crosses the frame of a container that holds neither of its ends. */
function foreignFrameCrossings(pts: Point[], plan: EdgePlan, scene: Scene): number {
  let n = 0;
  scene.frames.forEach((f, k) => {
    if (plan.own.has(scene.frameIds[k])) return;
    for (let i = 0; i + 1 < pts.length; i++) {
      const [p, q] = [pts[i], pts[i + 1]];
      const horiz = Math.abs(p.y - q.y) < 0.05;
      const [c, lo, hi] = horiz ? [p.y, f.y, f.y + f.h] : [p.x, f.x, f.x + f.w];
      if (c <= lo + 0.5 || c >= hi - 0.5) continue;
      const [a0, a1] = horiz ? [Math.min(p.x, q.x), Math.max(p.x, q.x)] : [Math.min(p.y, q.y), Math.max(p.y, q.y)];
      for (const line of horiz ? [f.x, f.x + f.w] : [f.y, f.y + f.h]) if (line > a0 + 0.5 && line < a1 - 0.5) n++;
    }
  });
  return n;
}

/** Parallel runs of two connectors closer than this, over more than PARALLEL_RUN, read as a double line. */
const PARALLEL_NEAR = 2 * EDGE_LANE;
const PARALLEL_RUN = 60;

/** Length over which two polylines run side by side closer than PARALLEL_NEAR (but not on one line). */
function parallelRun(pa: Point[], pb: Point[]): number {
  let total = 0;
  for (let m = 0; m + 1 < pa.length; m++) {
    for (let n = 0; n + 1 < pb.length; n++) {
      const [p, q, r, t] = [pa[m], pa[m + 1], pb[n], pb[n + 1]];
      const pH = Math.abs(p.y - q.y) < 0.05;
      if (pH !== (Math.abs(r.y - t.y) < 0.05)) continue;
      const dist = pH ? Math.abs(p.y - r.y) : Math.abs(p.x - r.x);
      if (dist < MIN_SEPARATION || dist >= PARALLEL_NEAR) continue;
      const ov = pH ? overlap1(p.x, q.x, r.x, t.x) : overlap1(p.y, q.y, r.y, t.y);
      if (ov > PARALLEL_RUN) total += ov;
    }
  }
  return total;
}

/** Bends + crossings + length + passages through unrelated containers: lower is a cleaner drawing. */
function routingScore(routes: Map<number, Point[]>, plans: EdgePlan[], busKeys: Map<number, Set<string>>, scene: Scene): number {
  let score = 0;
  const all = [...routes.entries()];
  for (const [i, pts] of all) score += pathLength(pts) + Math.max(0, pts.length - 2) * 30 + foreignFrameCrossings(pts, plans[i], scene) * FOREIGN_FRAME_SCORE;
  for (let i = 0; i < all.length; i++) {
    for (let j = i + 1; j < all.length; j++) {
      if (busMatesIn(busKeys, all[i][0], all[j][0])) continue;
      score += countCrossings(all[i][1], all[j][1]) * 120;
      // Two connectors running side by side a lane apart read as one double line
      score += parallelRun(all[i][1], all[j][1]);
      // Two connectors on one line read as one: worse than any crossing
      if (sharedStretch(all[i][1], all[j][1])) score += 1000;
    }
  }
  score += (plans.filter((p) => !p.error).length - routes.size) * 100000;
  return score;
}

function countCrossings(a: Point[], b: Point[]): number {
  let n = 0;
  for (let i = 0; i + 1 < a.length; i++) {
    for (let j = 0; j + 1 < b.length; j++) {
      const a1 = a[i];
      const a2 = a[i + 1];
      const b1 = b[j];
      const b2 = b[j + 1];
      const aH = Math.abs(a1.y - a2.y) < 0.05;
      const bH = Math.abs(b1.y - b2.y) < 0.05;
      if (aH === bH) continue;
      const [h1, h2, v1, v2] = aH ? [a1, a2, b1, b2] : [b1, b2, a1, a2];
      if (v1.x > Math.min(h1.x, h2.x) + 0.5 && v1.x < Math.max(h1.x, h2.x) - 0.5 && h1.y > Math.min(v1.y, v2.y) + 0.5 && h1.y < Math.max(v1.y, v2.y) - 0.5) n++;
    }
  }
  return n;
}

/**
 * Ordering keys for each port from a routing pass: connectors that turn toward lower coordinates
 * come first, nearer turns outermost on that end, so neighbours fan out without crossing.
 */
function orderHintsFrom(routes: Map<number, Point[]>, plans: EdgePlan[]): Map<string, number[]> {
  const hints = new Map<string, number[]>();
  for (const plan of plans) {
    const pts = routes.get(plan.idx);
    if (!pts || plan.error) continue;
    for (const end of ['start', 'end'] as const) {
      const seq = end === 'start' ? pts : [...pts].reverse();
      const side = sideOf(plan, end);
      const horizSide = isHorizontalSide(side);
      let t = 0;
      let depth = 0;
      if (seq.length >= 3) {
        const p0 = seq[0];
        const p1 = seq[1];
        const p2 = seq[2];
        depth = Math.abs(p1.x - p0.x) + Math.abs(p1.y - p0.y);
        t = Math.sign(horizSide ? p2.y - p1.y : p2.x - p1.x);
      }
      const key = `${portSideKey(endpointFor(plan, end), side)}|${plan.idx}|${end}`;
      hints.set(key, [t, -t * depth]);
    }
  }
  return hints;
}

/** Pairs of edges (not members of one bus) with parallel segments closer than MIN_SEPARATION. */
/** Edges that may share segments: members of one bus. */
function busMatesIn(busKeys: Map<number, Set<string>>, a: number, b: number): boolean {
  const ka = busKeys.get(a);
  const kb = busKeys.get(b);
  return Boolean(ka && kb && [...ka].some((k) => kb.has(k)));
}

/** The longest stretch where two polylines run on one line (parallel, closer than MIN_SEPARATION). */
function sharedStretch(pa: Point[], pb: Point[]): { at: Point; length: number } | null {
  let worst: { at: Point; length: number } | null = null;
  for (let m = 0; m + 1 < pa.length; m++) {
    for (let n = 0; n + 1 < pb.length; n++) {
      const [p, q, r, t] = [pa[m], pa[m + 1], pb[n], pb[n + 1]];
      const pH = Math.abs(p.y - q.y) < 0.05;
      if (pH !== (Math.abs(r.y - t.y) < 0.05)) continue;
      const dist = pH ? Math.abs(p.y - r.y) : Math.abs(p.x - r.x);
      const ov = pH ? overlap1(p.x, q.x, r.x, t.x) : overlap1(p.y, q.y, r.y, t.y);
      if (dist >= MIN_SEPARATION || ov <= 0.5 || (worst && worst.length >= ov)) continue;
      const lo = pH ? Math.max(Math.min(p.x, q.x), Math.min(r.x, t.x)) : Math.max(Math.min(p.y, q.y), Math.min(r.y, t.y));
      worst = { at: pH ? { x: lo + ov / 2, y: p.y } : { x: p.x, y: lo + ov / 2 }, length: ov };
    }
  }
  return worst;
}

/** Longest run beside a divider that does not yet read as one line with it. */
const DIVIDER_RIDE = 10;

/** Free space a run beside a divider needs on its side: off the divider and off the boxes beyond. */
const DIVIDER_LANE = FRAME_NEAR + EDGE_CLEARANCE;

/**
 * Stretches longer than DIVIDER_RIDE where a connector runs beside a stage divider: closer than
 * FRAME_NEAR to it, or in a gap too narrow to hold a run clear of both the divider and the boxes.
 */
function dividerRides(pts: Point[], scene: Scene): Array<{ at: Point; horiz: boolean }> {
  const out: Array<{ at: Point; horiz: boolean }> = [];
  for (let i = 0; i + 1 < pts.length; i++) {
    const [p, q] = [pts[i], pts[i + 1]];
    const horiz = Math.abs(p.y - q.y) < 0.05;
    for (const [k, d] of scene.dividers.entries()) {
      if (horiz !== (d.h === 0)) continue;
      const dist = horiz ? Math.abs(p.y - d.y) : Math.abs(p.x - d.x);
      const half = scene.dividerHalfGaps[k];
      if (dist >= FRAME_NEAR - 0.05 && !(dist < half && half < DIVIDER_LANE)) continue;
      const lo = horiz ? Math.max(Math.min(p.x, q.x), d.x) : Math.max(Math.min(p.y, q.y), d.y);
      const hi = horiz ? Math.min(Math.max(p.x, q.x), d.x + d.w) : Math.min(Math.max(p.y, q.y), d.y + d.h);
      if (hi - lo <= DIVIDER_RIDE) continue;
      out.push({ at: horiz ? { x: (lo + hi) / 2, y: p.y } : { x: p.x, y: (lo + hi) / 2 }, horiz });
    }
  }
  return out;
}

/** Pairs of edges (not members of one bus) that run on one line somewhere. */
function sharedLines(routes: Map<number, Point[]>, busKeys: Map<number, Set<string>>): Array<{ a: number; b: number; at: Point; length: number }> {
  const out: Array<{ a: number; b: number; at: Point; length: number }> = [];
  const all = [...routes.entries()].sort((x, y) => x[0] - y[0]);
  for (let i = 0; i < all.length; i++) {
    for (let j = i + 1; j < all.length; j++) {
      if (busMatesIn(busKeys, all[i][0], all[j][0])) continue;
      const shared = sharedStretch(all[i][1], all[j][1]);
      if (shared) out.push({ a: all[i][0], b: all[j][0], ...shared });
    }
  }
  return out;
}

/** Crossing pairs re-routed after the two routing passes. */
const MAX_UNCROSS_ATTEMPTS = 8;

/** Alternative sides tried after the two routing passes (each a full routing). */
const MAX_SIDE_FLIPS = 4;

/**
 * Edge ends with an alternative side, those of connectors that cross or share a line with another
 * first, then by connector length, longest first.
 */
function sideFlipCandidates(
  plans: EdgePlan[],
  routes: Map<number, Point[]>,
  busKeys: Map<number, Set<string>>,
): Array<{ idx: number; fromSide?: Side; toSide?: Side }> {
  const tangled = new Set<number>();
  const all = [...routes.entries()];
  for (let i = 0; i < all.length; i++) {
    for (let j = i + 1; j < all.length; j++) {
      if (busMatesIn(busKeys, all[i][0], all[j][0])) continue;
      if (countCrossings(all[i][1], all[j][1]) > 0 || sharedStretch(all[i][1], all[j][1])) {
        tangled.add(all[i][0]);
        tangled.add(all[j][0]);
      }
    }
  }
  const out: Array<{ idx: number; fromSide?: Side; toSide?: Side; rank: number; len: number; k: number }> = [];
  for (const p of plans) {
    const pts = routes.get(p.idx);
    if (p.error || !pts) continue;
    const rank = tangled.has(p.idx) ? 0 : 1;
    const len = pathLength(pts);
    if (p.altFromSide) out.push({ idx: p.idx, fromSide: p.altFromSide, rank, len, k: 0 });
    if (p.altToSide) out.push({ idx: p.idx, toSide: p.altToSide, rank, len, k: 1 });
    if (p.altPair) out.push({ idx: p.idx, ...p.altPair, rank, len, k: 2 });
  }
  out.sort((a, b) => a.rank - b.rank || b.len - a.len || a.idx - b.idx || a.k - b.k);
  return out.map(({ idx, fromSide, toSide }) => ({ idx, fromSide, toSide }));
}

/**
 * Two edges whose connectors cross or run on one line, not yet tried; with their port groups when
 * the two are neighbours on one side. Pairs sharing a side come first: trading ports untangles them
 * best.
 */
function crossingPair(
  state: PortState,
  routes: Map<number, Point[]>,
  busKeys: Map<number, Set<string>>,
  tried: Set<string>,
): { a: number; b: number; key: string; groups: [PortGroup, PortGroup] | null } | null {
  const crosses = (a: number, b: number) => {
    const ra = routes.get(a);
    const rb = routes.get(b);
    if (!ra || !rb || a === b || busMatesIn(busKeys, a, b)) return false;
    return countCrossings(ra, rb) > 0 || sharedStretch(ra, rb) !== null;
  };
  for (const [, groups] of state.groups) {
    const sorted = [...groups].sort((x, y) => x.pos - y.pos);
    for (let i = 0; i + 1 < sorted.length; i++) {
      for (const ma of sorted[i].members) {
        for (const mb of sorted[i + 1].members) {
          const [a, b] = [Math.min(ma.plan.idx, mb.plan.idx), Math.max(ma.plan.idx, mb.plan.idx)];
          const key = `${a}|${b}`;
          if (!tried.has(key) && crosses(a, b)) return { a, b, key, groups: [sorted[i], sorted[i + 1]] };
        }
      }
    }
  }
  const ids = [...routes.keys()].sort((x, y) => x - y);
  for (let i = 0; i < ids.length; i++) {
    for (let j = i + 1; j < ids.length; j++) {
      const key = `${ids[i]}|${ids[j]}`;
      if (!tried.has(key) && crosses(ids[i], ids[j])) return { a: ids[i], b: ids[j], key, groups: null };
    }
  }
  return null;
}

// ── Junctions ──

function commonPrefix(a: Point[], b: Point[]): { point: Point; length: number } {
  let i = 0;
  let j = 0;
  let cur = { ...a[0] };
  let length = 0;
  while (i + 1 < a.length && j + 1 < b.length) {
    const da = { x: Math.sign(a[i + 1].x - a[i].x), y: Math.sign(a[i + 1].y - a[i].y) };
    const db = { x: Math.sign(b[j + 1].x - b[j].x), y: Math.sign(b[j + 1].y - b[j].y) };
    if (da.x !== db.x || da.y !== db.y) break;
    const ra = Math.abs(a[i + 1].x - cur.x) + Math.abs(a[i + 1].y - cur.y);
    const rb = Math.abs(b[j + 1].x - cur.x) + Math.abs(b[j + 1].y - cur.y);
    const step = Math.min(ra, rb);
    cur = { x: cur.x + da.x * step, y: cur.y + da.y * step };
    length += step;
    if (ra - step < 0.05) i++;
    if (rb - step < 0.05) j++;
  }
  return { point: { x: round1(cur.x), y: round1(cur.y) }, length };
}

/**
 * Junction dots of each bus: every point where two members part (fan-out) or meet (fan-in). Each
 * dot is drawn once, by the first member passing through it; every member passing through it gets
 * it as a sharp corner so the trunk reads as a clean T.
 */
function busJunctions(state: PortState, routes: Map<number, Point[]>): { dots: Map<number, Point[]>; sharp: Map<number, Point[]> } {
  const dots = new Map<number, Point[]>();
  const sharp = new Map<number, Point[]>();
  const same = (a: Point, b: Point) => Math.abs(a.x - b.x) < 0.5 && Math.abs(a.y - b.y) < 0.5;
  for (const [, groups] of state.groups) {
    for (const g of groups) {
      if (!g.bus) continue;
      const paths = g.members
        .map((m) => ({ idx: m.plan.idx, pts: routes.get(m.plan.idx) }))
        .filter((p): p is { idx: number; pts: Point[] } => Boolean(p.pts))
        .map((p) => ({ idx: p.idx, pts: g.members[0].end === 'start' ? p.pts : [...p.pts].reverse() }));
      const points: Point[] = [];
      for (let i = 0; i < paths.length; i++) {
        for (let j = i + 1; j < paths.length; j++) {
          const cp = commonPrefix(paths[i].pts, paths[j].pts);
          if (cp.length < 1) continue;
          if (cp.length >= pathLength(paths[i].pts) - 0.5 || cp.length >= pathLength(paths[j].pts) - 0.5) continue;
          if (!points.some((p) => same(p, cp.point))) points.push(cp.point);
        }
      }
      for (const pt of points) {
        let drawn = false;
        for (const p of paths) {
          if (!onPolyline(p.pts, pt)) continue;
          if (!drawn) {
            dots.set(p.idx, [...(dots.get(p.idx) ?? []), pt]);
            drawn = true;
          }
          sharp.set(p.idx, [...(sharp.get(p.idx) ?? []), pt]);
        }
      }
    }
  }
  return { dots, sharp };
}

function onPolyline(pts: Point[], q: Point): boolean {
  for (let i = 0; i + 1 < pts.length; i++) {
    const a = pts[i];
    const b = pts[i + 1];
    if (q.x >= Math.min(a.x, b.x) - 0.5 && q.x <= Math.max(a.x, b.x) + 0.5 && q.y >= Math.min(a.y, b.y) - 0.5 && q.y <= Math.max(a.y, b.y) + 0.5) return true;
  }
  return false;
}

// ── Labels ──

interface LabelObstacles {
  boxes: Rect[];
  frameLines: Rect[];
}

function labelObstacles(layout: SolvedLayout, scene: Scene): LabelObstacles {
  const boxes: Rect[] = [];
  for (const lid of layout.leafIds) if (!layout.nodes.get(lid)!.node.hidden) boxes.push(inflate(layout.nodes.get(lid)!.rect, 2));
  for (const h of scene.hard) boxes.push(h.rect);
  const t = 2.5;
  const frameLines: Rect[] = [];
  for (const f of [...scene.frames, ...scene.marks]) {
    frameLines.push(
      { x: f.x - t, y: f.y - t, w: f.w + 2 * t, h: 2 * t },
      { x: f.x - t, y: f.y + f.h - t, w: f.w + 2 * t, h: 2 * t },
      { x: f.x - t, y: f.y - t, w: 2 * t, h: f.h + 2 * t },
      { x: f.x + f.w - t, y: f.y - t, w: 2 * t, h: f.h + 2 * t },
    );
  }
  return { boxes, frameLines };
}

function polylineHitsRect(pts: Point[], r: Rect, skipSeg = -1): boolean {
  for (let i = 0; i + 1 < pts.length; i++) {
    if (i === skipSeg) continue;
    if (segmentHitsRect(pts[i], pts[i + 1], r, 0)) return true;
  }
  return false;
}

interface LabelCandidate {
  pos: Point;
  rect: Rect;
  score: number;
  /** Weighted count of what it overlaps (0 = clean). */
  conflicts: number;
}

/** A label closer than this to a node its edge does not touch reads as that node's caption. */
const LABEL_FOREIGN_CLEARANCE = 8;

/** Where an edge's label may sit: inside its home frame, off the nodes it does not touch. */
interface LabelBounds {
  home: Rect | null;
  /** Cells of the leaves the edge does not touch. */
  foreign: Rect[];
  /**
   * The `sg` pill a stop-gradient edge carries on its own line (its keep-out box): the label may sit
   * just clear of it, centred over or beside it, instead of needing room on the line beside it.
   */
  pill?: Rect;
  /** Edges that share a bus with this one: a label between them is theirs as much as its own. */
  mates?: Set<number>;
}

/** Distance from a box to an axis-parallel segment (0 when they touch). */
function rectSegDistance(r: Rect, a: Point, b: Point): number {
  const dx = Math.max(0, r.x - Math.max(a.x, b.x), Math.min(a.x, b.x) - (r.x + r.w));
  const dy = Math.max(0, r.y - Math.max(a.y, b.y), Math.min(a.y, b.y) - (r.y + r.h));
  return Math.hypot(dx, dy);
}

function rectPolylineDistance(r: Rect, pts: Point[]): number {
  let d = Infinity;
  for (let i = 0; i + 1 < pts.length; i++) d = Math.min(d, rectSegDistance(r, pts[i], pts[i + 1]));
  return d;
}

function placeLabel(
  pts: Point[],
  box: EdgeLabelBox,
  edgeIdx: number,
  routes: Map<number, Point[]>,
  obs: LabelObstacles,
  placed: Rect[],
  dots: Point[],
  content: Rect,
  bounds: LabelBounds,
): LabelCandidate | null {
  const { w: lw, h: lh } = box;
  const gap = 4;
  // What a label may stick out of without being 'outside': the nodes and every routed connector
  let area = content;
  for (const other of routes.values()) {
    for (const p of other) {
      const x0 = Math.min(area.x, p.x);
      const y0 = Math.min(area.y, p.y);
      area = { x: x0, y: y0, w: Math.max(area.x + area.w, p.x) - x0, h: Math.max(area.y + area.h, p.y) - y0 };
    }
  }
  let best: LabelCandidate | null = null;
  const total = pathLength(pts);
  let walked = 0;
  for (let i = 0; i + 1 < pts.length; i++) {
    const a = pts[i];
    const b = pts[i + 1];
    const segLen = Math.abs(b.x - a.x) + Math.abs(b.y - a.y);
    const horiz = Math.abs(a.y - b.y) < 0.05;
    const segStart = walked;
    walked += segLen;
    if (segLen < 6) continue;
    const isLast = i + 2 === pts.length;
    // Positions along the segment, from its middle outward
    const usable = isLast ? Math.max(0, segLen - ARROW_ZONE) : segLen;
    if (usable < 4) continue;
    const ts: number[] = [];
    const mid = usable / 2;
    for (let k = 0; k <= 40; k++) {
      const off = Math.ceil(k / 2) * 6 * (k % 2 === 0 ? 1 : -1);
      const tt = mid + off;
      if (tt < 0 || tt > usable) continue;
      ts.push(tt);
    }
    const dir = { x: Math.sign(b.x - a.x), y: Math.sign(b.y - a.y) };
    // A lane run outside the nodes (a bypass over them, a loop under them) has its outer side free:
    // its label goes there, away from the connectors and nodes on the inner side
    const outer = horiz
      ? a.y < content.y - 0.5
        ? -1
        : a.y > content.y + content.h + 0.5
          ? 1
          : 0
      : a.x < content.x - 0.5
        ? -1
        : a.x > content.x + content.w + 0.5
          ? 1
          : 0;
    const [above, below] = outer === 1 ? [3, 0] : [0, 3];
    const [left, right] = outer === -1 ? [5, 6] : outer === 1 ? [6, 5] : [5, 5];
    const modes: Array<{ dx: number; dy: number; pref: number; onLine: boolean }> = horiz
      ? [
          { dx: 0, dy: -(lh / 2 + gap), pref: above, onLine: false },
          { dx: 0, dy: lh / 2 + gap, pref: below, onLine: false },
          { dx: 0, dy: -(lh / 2 + 3 * gap), pref: above + 7, onLine: false },
          { dx: 0, dy: lh / 2 + 3 * gap, pref: below + 6, onLine: false },
          { dx: 0, dy: 0, pref: 10, onLine: true },
        ]
      : [
          { dx: lw / 2 + gap + 2, dy: 0, pref: right, onLine: false },
          { dx: -(lw / 2 + gap + 2), dy: 0, pref: left, onLine: false },
          { dx: lw / 2 + 3 * gap + 2, dy: 0, pref: right + 4, onLine: false },
          { dx: -(lw / 2 + 3 * gap + 2), dy: 0, pref: left + 4, onLine: false },
          { dx: 0, dy: 0, pref: 12, onLine: true },
        ];
    // Just clear of the edge's own pill, when the pill sits on this segment
    const pill = bounds.pill;
    const pc = pill ? center(pill) : null;
    const onSeg = pc && (horiz ? Math.abs(pc.y - a.y) < 0.5 && pc.x >= Math.min(a.x, b.x) && pc.x <= Math.max(a.x, b.x) : Math.abs(pc.x - a.x) < 0.5 && pc.y >= Math.min(a.y, b.y) && pc.y <= Math.max(a.y, b.y));
    const ts2 = [...ts];
    if (pill && pc && onSeg) {
      const clear = horiz ? lh / 2 + pill.h / 2 + gap : lw / 2 + pill.w / 2 + gap;
      modes.push(...(horiz ? [{ dx: 0, dy: -clear, pref: 1, onLine: false }, { dx: 0, dy: clear, pref: 4, onLine: false }] : [{ dx: clear, dy: 0, pref: 6, onLine: false }, { dx: -clear, dy: 0, pref: 6, onLine: false }]));
      // Centred over the pill as well as along the segment
      const tp = Math.abs(horiz ? pc.x - a.x : pc.y - a.y);
      if (tp <= usable) ts2.push(tp);
    }
    for (const tt of ts2) {
      const bx = a.x + dir.x * tt;
      const by = a.y + dir.y * tt;
      for (const m of modes) {
        const cx = round1(bx + m.dx);
        const cy = round1(by + m.dy);
        const rect: Rect = { x: cx - lw / 2, y: cy - lh / 2, w: lw, h: lh };
        if (m.onLine) {
          // On its own line only with a clearly visible run on both sides of the box
          const along = horiz ? lw : lh;
          const before = tt - along / 2;
          const after = segLen - tt - along / 2;
          if (before < 14 || after < (isLast ? ARROW_ZONE + 8 : 14)) continue;
        }
        let conflicts = 0;
        for (const r of obs.boxes) if (rectsOverlap(rect, r)) conflicts += 10;
        for (const r of obs.frameLines) if (rectsOverlap(rect, r)) conflicts += 4;
        const padded = inflate(rect, 3);
        for (const [j, other] of routes) {
          if (j === edgeIdx) continue;
          if (polylineHitsRect(other, padded)) conflicts += 6;
        }
        if (polylineHitsRect(pts, inflate(rect, 1.5), m.onLine ? i : -1)) conflicts += 6;
        for (const r of placed) if (rectsOverlap(rect, r)) conflicts += 8;
        for (const d of dots) if (d.x > padded.x && d.x < padded.x + padded.w && d.y > padded.y && d.y < padded.y + padded.h) conflicts += 3;
        // Inside the container holding both ends, and not where it reads as another node's caption
        const h = bounds.home;
        if (h && (rect.x < h.x + 2 || rect.y < h.y + 2 || rect.x + rect.w > h.x + h.w - 2 || rect.y + rect.h > h.y + h.h - 2)) conflicts += 10;
        for (const f of bounds.foreign) if (rectsOverlap(rect, inflate(f, LABEL_FOREIGN_CLEARANCE))) conflicts += 1;
        // Nearer its own connector than any other, or it reads as the other's label
        if (!best || conflicts <= best.conflicts) {
          const own = rectPolylineDistance(rect, pts);
          for (const [j, other] of routes) {
            if (j === edgeIdx || bounds.mates?.has(j)) continue;
            if (rectPolylineDistance(rect, other) <= own + 0.5) {
              conflicts += 2;
              break;
            }
          }
        }
        const along = segStart + tt;
        let score = m.pref + Math.abs(tt - mid) * 0.35 + Math.abs(along / Math.max(1, total) - 0.5) * 10 - Math.min(segLen, 200) * 0.06;
        if (!horiz) score += 4;
        const outerSide = outer !== 0 && (horiz ? Math.sign(m.dy) === outer : Math.sign(m.dx) === outer);
        const outside = outerSide
          ? 0
          : Math.max(0, area.x - rect.x) + Math.max(0, rect.x + rect.w - area.x - area.w) + Math.max(0, area.y - rect.y) + Math.max(0, rect.y + rect.h - area.y - area.h);
        score += outside * 0.4;
        const cand = { pos: { x: cx, y: cy }, rect, score, conflicts };
        if (!best || conflicts < best.conflicts || (conflicts === best.conflicts && score < best.score)) best = cand;
      }
    }
  }
  return best;
}

/** The home frame of an edge and the cells of the leaves it does not touch (its ends and their members). */
function labelBounds(layout: SolvedLayout, plan: EdgePlan): LabelBounds {
  const touched = new Set<string>();
  const mark = (id: string) => {
    touched.add(id);
    for (const c of layout.nodes.get(id)?.childrenIds ?? []) mark(c);
  };
  mark(plan.from.id);
  mark(plan.to.id);
  return {
    home: plan.homeId ? layout.nodes.get(plan.homeId)!.rect : null,
    foreign: layout.leafIds.filter((id) => !touched.has(id) && !layout.nodes.get(id)!.node.hidden).map((id) => layout.nodes.get(id)!.rect),
  };
}

// ── Entry points ──

export function routeEdges(spec: FigureSpec, layout: SolvedLayout): RoutedEdge[] {
  return routeEdgesDetailed(spec, layout).edges;
}

/**
 * Routes every edge. Text the router measures (edge labels, container headers, the text bands of
 * leaves) is measured as it is drawn: in the figure's font profile, scripts at their drawn size and
 * leaf text wrapped at the reflow step layout chose.
 */
export function routeEdgesDetailed(spec: FigureSpec, layout: SolvedLayout, budget?: RoutingBudget): RoutingResult {
  const typesetting = {
    profile: spec.meta.font,
    scriptFloorPx: layout.scale.scriptFloorPx,
    wrapScale: layout.print?.reflow.wrapScale ?? 1,
  };
  const outer = activeBudget;
  activeBudget = budget ?? null;
  try {
    return withTypesetting(typesetting, () => routeFigure(spec, layout));
  } finally {
    activeBudget = outer;
  }
}

function routeFigure(spec: FigureSpec, layout: SolvedLayout): RoutingResult {
  const diagnostics: RoutingDiagnostic[] = [];
  const space: SpaceRequest[] = [];
  if (spec.edges.length === 0) return { edges: [], diagnostics, space };
  const tree = buildTreeIndex(spec.root);
  const scene = buildScene(layout, spec.meta.density);
  const measure: MeasureContext = { density: spec.meta.density, scale: layout.scale };

  const topologies = edgeTopologies(spec.edges, tree);
  let plans: EdgePlan[] = spec.edges.map((edge, idx) => {
    const id = edge.id ?? `edge_${idx}`;
    const plan: EdgePlan = {
      idx,
      id,
      spec: edge,
      from: endpointOf(layout, edge.from, measure),
      to: endpointOf(layout, edge.to, measure),
      topo: topologies[idx],
      fromSide: 'right',
      toSide: 'left',
      homeId: homeOf(tree, layout, edge),
      own: new Set([...(tree.chains.get(edge.from) ?? []), ...(tree.chains.get(edge.to) ?? [])]),
    };
    if (plan.topo?.relation === 'ancestor') {
      const [outer, inner] = isAncestorChain(tree.chains.get(edge.to), edge.from) ? [edge.from, edge.to] : [edge.to, edge.from];
      plan.error = {
        edgeId: id,
        severity: 'hard',
        code: 'edge_to_ancestor',
        message: `Edge "${id}" joins "${inner}" to its own enclosing container "${outer}"; a connector between them would have to cross the container's contents. Connect "${inner}" to a sibling, or attach the edge to the container from outside.`,
      };
      diagnostics.push(plan.error);
      return plan;
    }
    Object.assign(plan, chooseSides(plan, scene, diagnostics));
    return plan;
  });

  spillOverfullSides(plans, scene, layout.scale);

  // Pass 1 with ports ordered by the other end's position; pass 2 with ports ordered by where the
  // first-pass connectors turn. Keep the cleaner of the two.
  const portDiagnosticsAt = diagnostics.length;
  let ports = buildPorts(plans, diagnostics, null, scene, layout.scale);
  let best: Routing = routeAll(plans, ports, scene);
  let score = routingScore(best.routes, plans, best.world.busKeys, scene);
  // Everything below only makes the drawing cleaner: skipped once the routing budget is spent
  let skipped = false;
  const spent = () => {
    if (overBudget()) skipped = true;
    return skipped;
  };
  if (!spent()) {
    const hints = orderHintsFrom(best.routes, plans);
    const pass2Ports = buildPorts(plans, [], hints, scene, layout.scale);
    const pass2 = routeAll(plans, pass2Ports, scene);
    const pass2Score = routingScore(pass2.routes, plans, pass2.world.busKeys, scene);
    if (pass2Score < score - 0.5) {
      ports = pass2Ports;
      best = pass2;
      score = pass2Score;
    }
  }
  // Ends turned off their natural side could have taken the neighbouring side across: try those
  // (ends of crossing connectors first, then the longest connectors) and keep what draws cleaner
  let flipped = false;
  for (const cand of sideFlipCandidates(plans, best.routes, best.world.busKeys).slice(0, MAX_SIDE_FLIPS)) {
    if (spent()) break;
    const trial = plans.map((p) => {
      if (p.idx !== cand.idx) return p;
      const next = { ...p };
      if (cand.fromSide) Object.assign(next, { fromSide: cand.fromSide, altFromSide: undefined });
      if (cand.toSide) Object.assign(next, { toSide: cand.toSide, altToSide: undefined });
      if (cand.fromSide && cand.toSide) next.altPair = undefined;
      return next;
    });
    const trialPorts = buildPorts(trial, [], null, scene, layout.scale);
    const r = routeAll(trial, trialPorts, scene);
    const sc = routingScore(r.routes, trial, r.world.busKeys, scene);
    // A bypass leaves its lane only to run straighter across: with fewer bends than in the lane
    const bends = (pts: Point[] | undefined) => (pts ? pts.length - 2 : Infinity);
    const straighter = !(cand.fromSide && cand.toSide) || bends(r.routes.get(cand.idx)) < bends(best.routes.get(cand.idx));
    if (sc < score - 0.5 && straighter) {
      plans = trial;
      ports = trialPorts;
      best = r;
      score = sc;
      flipped = true;
    }
  }
  if (flipped) {
    // Crowded sides are those of the sides finally used
    const portDiagnostics: RoutingDiagnostic[] = [];
    buildPorts(plans, portDiagnostics, null, scene, layout.scale);
    const kept = diagnostics.filter((d, i) => i < portDiagnosticsAt || d.code !== 'port_crowded');
    diagnostics.length = 0;
    diagnostics.push(...kept.slice(0, portDiagnosticsAt), ...portDiagnostics, ...kept.slice(portDiagnosticsAt));
  }

  // Connectors that still cross each other: rip the pair up and route it again in the other order,
  // with their ports traded (when they are single connectors next to each other on one side), or
  // both; keep what draws cleaner. Lanes are taken greedily, so the edge routed first gets the
  // inner lane; the other order nests the two instead of crossing them.
  const tried = new Set<string>();
  for (let attempt = 0; attempt < MAX_UNCROSS_ATTEMPTS && !spent(); attempt++) {
    const pair = crossingPair(ports, best.routes, best.world.busKeys, tried);
    if (!pair) break;
    tried.add(pair.key);
    const [a, b] = best.order.indexOf(pair.a) < best.order.indexOf(pair.b) ? [pair.a, pair.b] : [pair.b, pair.a];
    const traded = pair.groups && !pair.groups[0].bus && !pair.groups[1].bus ? withTradedPorts(ports, pair.groups[0], pair.groups[1]) : null;
    const tries: Array<[PortState, number, number]> = [[ports, b, a]];
    if (traded) tries.push([traded, a, b], [traded, b, a]);
    for (const [tryPorts, first, second] of tries) {
      const r = reroutePair(plans, tryPorts, scene, best, first, second);
      const sc = routingScore(r.routes, plans, r.world.busKeys, scene);
      if (sc < score - 0.5) {
        ports = tryPorts;
        best = r;
        score = sc;
      }
    }
  }
  const { routes, world } = best;
  if (skipped) {
    diagnostics.push({
      edgeId: '',
      severity: 'soft',
      code: 'routing_budget',
      message: `Routing this figure used up its search budget (${ROUTING_BUDGET_EXPANSIONS} steps); every connector is drawn, but without the passes that untangle crossings and try other sides. Split the figure or reduce the number of edges for a cleaner drawing.`,
    });
  }

  const junctions = busJunctions(ports, routes);
  const allDots = [...junctions.dots.values()].flat();

  // Last line of defence for the own-lane guarantee: whatever two connectors still run on one line
  // (the router found no other way) is reported, with a request for room there
  for (const shared of sharedLines(routes, world.busKeys)) {
    const [a, b] = [plans[shared.a], plans[shared.b]];
    space.push({ at: shared.at, w: 3 * EDGE_LANE, h: 3 * EDGE_LANE });
    diagnostics.push({
      edgeId: b.id,
      severity: 'soft',
      code: 'lane_shared',
      message: `Edges "${a.id}" and "${b.id}" run on one line for ${shared.length.toFixed(1)}px; there was no free lane for both. Widen the gap they pass or give one of them other sides.`,
    });
  }

  // A connector that had to leave the container holding both its ends asks for a lane inside it,
  // between the children and the frame on the side it left by
  const leaving = new Set<number>();
  for (const plan of plans) {
    const pts = routes.get(plan.idx);
    if (!pts || !plan.homeId) continue;
    const f = layout.nodes.get(plan.homeId)!.rect;
    const cells = [plan.from.cell, plan.to.cell];
    const xs = pts.map((p) => p.x);
    const ys = pts.map((p) => p.y);
    const exits: Array<[Side, number, number]> = [
      ['left', f.x - Math.min(...xs), Math.min(...cells.map((c) => c.x)) - f.x],
      ['right', Math.max(...xs) - (f.x + f.w), f.x + f.w - Math.max(...cells.map((c) => c.x + c.w))],
      ['top', f.y - Math.min(...ys), Math.min(...cells.map((c) => c.y)) - f.y],
      ['bottom', Math.max(...ys) - (f.y + f.h), f.y + f.h - Math.max(...cells.map((c) => c.y + c.h))],
    ];
    for (const [side, out, room] of exits) {
      if (out <= 0.5) continue;
      // The arrow's straight run, a lane, and the frame's clearance
      const need = MIN_TERMINAL_RUN + EDGE_LANE + EDGE_FRAME_CLEARANCE;
      const extra = Math.ceil(room < need - 0.5 ? need - room : need / 2);
      const at = { x: side === 'left' ? f.x : side === 'right' ? f.x + f.w : f.x + f.w / 2, y: side === 'top' ? f.y : side === 'bottom' ? f.y + f.h : f.y + f.h / 2 };
      space.push({ at, w: isHorizontalSide(side) ? extra : 0, h: isHorizontalSide(side) ? 0 : extra, pad: { container: plan.homeId, side }, weight: EXIT_REQUEST_WEIGHT });
      leaving.add(plan.idx);
    }
  }

  // A connector left running along a header band, between a container's title and its children,
  // asks for a lane below the header: room to pass over the children with clearance on both sides,
  // and, where the run drops on to its end (or rose from its start) in that container just under
  // the band, room for the arrow's (or the start's) straight run as well
  for (const plan of plans) {
    const pts = routes.get(plan.idx);
    if (!pts) continue;
    const asked = new Set<string>();
    const last = pts.length - 1;
    for (let i = 0; i + 1 < pts.length; i++) {
      const [p, q] = [pts[i], pts[i + 1]];
      if (Math.abs(p.y - q.y) >= 0.05) continue;
      for (const band of scene.bands) {
        const r = band.rect;
        if (asked.has(band.id) || p.y <= r.y + 0.5 || p.y >= r.y + r.h - 0.5) continue;
        if (overlap1(p.x, q.x, r.x, r.w + r.x) <= SHORT_RUN) continue;
        asked.add(band.id);
        const under = (pt: Point) => pt.x > r.x && pt.x < r.x + r.w && pt.y > r.y + r.h - 0.5;
        const below = (pt: Point) => pt.y - (r.y + r.h);
        let lane = 2 * EDGE_CLEARANCE;
        if (i + 1 === last) lane = MIN_TERMINAL_RUN + EDGE_LANE;
        else if (i + 2 === last && under(pts[last])) lane = Math.max(lane, MIN_TERMINAL_RUN + EDGE_LANE - below(pts[last]));
        if (i === 1 && under(pts[0])) lane = Math.max(lane, MIN_START_RUN + EDGE_LANE - below(pts[0]));
        space.push({ at: { x: (p.x + q.x) / 2, y: p.y }, w: 0, h: Math.ceil(lane), pad: { container: band.id, side: 'top', atLeast: true } });
      }
    }
  }

  // A connector left running beside a stage divider asks for a gap wide enough to hold a lane clear
  // of the divider on its far side
  for (const pts of routes.values()) {
    for (const ride of dividerRides(pts, scene)) {
      const need = 2 * DIVIDER_LANE + 4;
      space.push({ at: ride.at, w: ride.horiz ? 0 : need, h: ride.horiz ? need : 0 });
    }
  }

  // Labels last, against the final geometry
  const lobs = labelObstacles(layout, scene);
  const pill = stopgradPill(layout.scale);
  const pills = new Map<number, Rect>();
  for (const plan of plans) {
    const pts = routes.get(plan.idx);
    const sg = plan.spec.kind === 'stopgrad' && pts ? stopgradPillCenter(pts) : null;
    if (!sg) continue;
    const box = inflate({ x: sg.x - pill.w / 2, y: sg.y - pill.h / 2, w: pill.w, h: pill.h }, 2);
    lobs.boxes.push(box);
    pills.set(plan.idx, box);
  }
  const placedLabels: Rect[] = [];
  const result: RoutedEdge[] = [];
  for (const plan of plans) {
    const routed = routes.get(plan.idx);
    const pts = routed && withoutLoops(routed);
    if (plan.error || !pts) {
      if (!plan.error) {
        diagnostics.push({
          edgeId: plan.id,
          severity: 'hard',
          code: 'route_failed',
          message: `Edge "${plan.id}" (${plan.spec.from} → ${plan.spec.to}) has no route that stays clear of other nodes and text; it was not drawn. Move the two nodes closer in the tree or give the edge explicit sides.`,
        });
      }
      result.push({
        id: plan.id,
        spec: plan.spec,
        fromSide: plan.fromSide,
        toSide: plan.toSide,
        start: { x: 0, y: 0 },
        end: { x: 0, y: 0 },
        points: [],
        error: plan.error?.code ?? 'route_failed',
      });
      continue;
    }
    const re: RoutedEdge = {
      id: plan.id,
      spec: plan.spec,
      fromSide: plan.fromSide,
      toSide: plan.toSide,
      start: pts[0],
      end: pts[pts.length - 1],
      points: pts,
    };
    // An arrow squeezed onto a short run asks for a wider gap there, and is reported when the
    // head cannot keep a visible shaft
    {
      const a = pts[pts.length - 2];
      const b = pts[pts.length - 1];
      const run = Math.abs(b.x - a.x) + Math.abs(b.y - a.y);
      const want = pts.length >= 3 ? MIN_TERMINAL_RUN - 1 : ARROW_LENGTH + 6;
      if (run < want) {
        const need = MIN_TERMINAL_RUN + 2 * EDGE_CLEARANCE;
        const horiz = Math.abs(a.y - b.y) < 0.05;
        space.push({ at: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, w: horiz ? need : 0, h: horiz ? 0 : need });
      }
      if (run < ARROW_LENGTH + 5.5) {
        diagnostics.push({
          edgeId: plan.id,
          severity: 'soft',
          code: 'arrow_cramped',
          message: `The arrowhead of edge "${plan.id}" sits on a ${run.toFixed(1)}px run (less than its length plus 6px); there is no room for a longer approach to "${plan.spec.to}". Widen the gap in front of it or choose another side.`,
        });
      }
    }
    const dots = junctions.dots.get(plan.idx);
    if (dots && dots.length > 0) re.junctions = dots;
    const sharp = junctions.sharp.get(plan.idx);
    if (sharp && sharp.length > 0) re.sharpCorners = sharp;
    if (plan.spec.label) {
      let box = edgeLabelBox(plan.spec.label, layout.scale);
      const mates = new Set([...routes.keys()].filter((j) => j !== plan.idx && busMatesIn(world.busKeys, plan.idx, j)));
      const bounds = { ...labelBounds(layout, plan), pill: pills.get(plan.idx), mates };
      let cand = placeLabel(pts, box, plan.idx, routes, lobs, placedLabels, allDots, scene.content, bounds);
      if (cand && cand.conflicts > 0 && box.lines.length === 1) {
        const wrapped = edgeLabelBox(plan.spec.label, layout.scale, true);
        if (wrapped.lines.length === 2) {
          const c2 = placeLabel(pts, wrapped, plan.idx, routes, lobs, placedLabels, allDots, scene.content, bounds);
          if (c2 && c2.conflicts < cand.conflicts) {
            cand = c2;
            box = wrapped;
          }
        }
      }
      if (cand) {
        re.labelPos = cand.pos;
        re.label = box;
        placedLabels.push(inflate(cand.rect, 3));
        // A connector asking for a lane inside its container moves there: room for its label is
        // asked for where it then runs, not where it runs now
        if (cand.conflicts > 0 && !leaving.has(plan.idx)) {
          // Room where the label is, else beside the connector's runs, longest first
          const w = box.w + 2 * EDGE_CLEARANCE;
          const h = box.h + 2 * EDGE_CLEARANCE;
          const runs = pts.slice(1).map((q, i) => ({ at: { x: (pts[i].x + q.x) / 2, y: (pts[i].y + q.y) / 2 }, len: Math.abs(q.x - pts[i].x) + Math.abs(q.y - pts[i].y) }));
          runs.sort((a, b) => b.len - a.len);
          space.push({ at: cand.pos, w, h, alternatives: runs.map((r) => ({ at: r.at, w, h })) });
        }
        if (cand.conflicts > 0) {
          diagnostics.push({
            edgeId: plan.id,
            severity: 'soft',
            code: 'label_crowded',
            message: `Label "${plan.spec.label}" of edge "${plan.id}" has no free spot beside its connector; it overlaps nearby elements. Shorten the label or widen the gap it crosses.`,
          });
        }
      }
    }
    result.push(re);
  }
  return { edges: result, diagnostics, space };
}

function isAncestorChain(chain: string[] | undefined, id: string): boolean {
  return Boolean(chain && chain.includes(id));
}
