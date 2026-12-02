/**
 * Geometric checker of the routing guarantees, measured on a compiled result: orthogonal segments,
 * no segment through a node (bar an endpoint's own approach), none into an endpoint container or
 * across header text, the arrowhead on a straight run, no line shared by two edges (bus mates
 * excepted), labels clear of nodes, text, frames, edges, other labels and the title/legend bands,
 * and everything inside the canvas.
 */

import {
  type CompileResult,
  compileFigureSpec,
  containerTextBoxes,
  type Point,
  type Rect,
  type RoutedEdge,
} from '../src/index.js';
import { ARROW_LENGTH, EDGE_FRAME_CLEARANCE, MIN_CONNECTED_GAP, MIN_TERMINAL_RUN, buildTreeIndex, edgeTopologies } from '../src/compiler/edge-geometry.js';
import { containerHeaderLayout } from '../src/compiler/layout/container-header.js';
import { containerHasFrame, containerPadding } from '../src/compiler/layout/containers.js';
import { isContainerNode } from '../src/spec/schema.js';
import { randomSpec } from './routing-fuzz.js';

// ── Geometry checker: the routing guarantees, measured on the compiled result ──

function segs(pts: Point[]): Array<[Point, Point]> {
  const out: Array<[Point, Point]> = [];
  for (let i = 0; i + 1 < pts.length; i++) out.push([pts[i], pts[i + 1]]);
  return out;
}

/** Segment passes through the open interior of r (shrunk by eps). */
function hits(a: Point, b: Point, r: Rect, eps = 1): boolean {
  const x0 = r.x + eps;
  const x1 = r.x + r.w - eps;
  const y0 = r.y + eps;
  const y1 = r.y + r.h - eps;
  if (x0 >= x1 || y0 >= y1) return false;
  if (Math.abs(a.x - b.x) < 0.05) return a.x > x0 && a.x < x1 && Math.max(a.y, b.y) > y0 && Math.min(a.y, b.y) < y1;
  return a.y > y0 && a.y < y1 && Math.max(a.x, b.x) > x0 && Math.min(a.x, b.x) < x1;
}

function overlapLen(a0: number, a1: number, b0: number, b1: number): number {
  return Math.min(Math.max(a0, a1), Math.max(b0, b1)) - Math.max(Math.min(a0, a1), Math.min(b0, b1));
}

function rectsOverlap(a: Rect, b: Rect, eps = 0.5): boolean {
  return a.x < b.x + b.w - eps && a.x + a.w > b.x + eps && a.y < b.y + b.h - eps && a.y + a.h > b.y + eps;
}

function rectSegDistance(r: Rect, a: Point, b: Point): number {
  const dx = Math.max(0, r.x - Math.max(a.x, b.x), Math.min(a.x, b.x) - (r.x + r.w));
  const dy = Math.max(0, r.y - Math.max(a.y, b.y), Math.min(a.y, b.y) - (r.y + r.h));
  return Math.hypot(dx, dy);
}

export function labelRect(e: RoutedEdge): Rect | null {
  if (!e.labelPos || !e.label) return null;
  return { x: e.labelPos.x - e.label.w / 2, y: e.labelPos.y - e.label.h / 2, w: e.label.w, h: e.label.h };
}

/** Edges that share a bus port (same node, same side, same end) and may share a trunk. */
function busMates(a: RoutedEdge, b: RoutedEdge): boolean {
  return (
    (a.spec.from === b.spec.from && a.fromSide === b.fromSide && pointsEqual(a.start, b.start)) ||
    (a.spec.to === b.spec.to && a.toSide === b.toSide && pointsEqual(a.end, b.end))
  );
}

function pointsEqual(a: Point, b: Point): boolean {
  return Math.abs(a.x - b.x) < 0.05 && Math.abs(a.y - b.y) < 0.05;
}

/**
 * Hooks: an interior run shorter than `min` between two turns in opposite directions (the line
 * doubles back on itself, typically right before an arrowhead).
 */
export function hooks(r: CompileResult, min = 8): string[] {
  const out: string[] = [];
  for (const e of r.edges) {
    const p = e.points;
    for (let i = 1; i + 2 < p.length; i++) {
      const len = Math.abs(p[i + 1].x - p[i].x) + Math.abs(p[i + 1].y - p[i].y);
      const d0 = { x: Math.sign(p[i].x - p[i - 1].x), y: Math.sign(p[i].y - p[i - 1].y) };
      const d2 = { x: Math.sign(p[i + 2].x - p[i + 1].x), y: Math.sign(p[i + 2].y - p[i + 1].y) };
      if (len < min && d0.x === -d2.x && d0.y === -d2.y) out.push(`${e.id}: ${len.toFixed(1)}px hook at segment ${i}`);
    }
  }
  return out;
}

export function routingViolations(r: CompileResult): string[] {
  const v: string[] = [];
  const { layout } = r;
  const drawn = r.edges.filter((e) => e.points.length >= 2);
  const textBoxes: Array<{ owner: string; rect: Rect }> = [];
  for (const id of layout.orderedIds) {
    const sn = layout.nodes.get(id)!;
    for (const b of containerTextBoxes(sn, layout.scale)) textBoxes.push({ owner: id, rect: b });
  }
  const frames = layout.orderedIds
    .map((id) => layout.nodes.get(id)!)
    .filter((sn) => sn.isContainer && isContainerNode(sn.node) && containerHasFrame(sn.node))
    .map((sn) => sn.rect);
  // Other lines containers draw: stage dividers and the depth card behind a repeated stack
  // Header bands: a framed container's padding and header above its children (reserved lanes excluded)
  const headerBands: Array<{ id: string; rect: Rect }> = [];
  for (const id of layout.orderedIds) {
    const sn = layout.nodes.get(id)!;
    if (!sn.isContainer || !isContainerNode(sn.node) || !containerHasFrame(sn.node) || sn.headerHeight <= 0) continue;
    const { py } = containerPadding(sn.node, r.spec.meta.density, layout.scale);
    headerBands.push({ id, rect: { ...sn.rect, h: Math.min(sn.rect.h, py + sn.headerHeight) } });
  }
  const marks: Rect[] = [];
  const dividers: Rect[] = [];
  for (const id of layout.orderedIds) {
    const sn = layout.nodes.get(id)!;
    if (!sn.isContainer || !isContainerNode(sn.node)) continue;
    const hl = containerHeaderLayout(sn.node, sn, layout.scale, sn.childrenIds.map((c) => layout.nodes.get(c)!.rect));
    if (hl?.depthCard) marks.push(hl.depthCard);
    for (const d of hl?.dividerLines ?? []) {
      const line = { x: Math.min(d.x1, d.x2), y: Math.min(d.y1, d.y2), w: Math.abs(d.x2 - d.x1), h: Math.abs(d.y2 - d.y1) };
      marks.push(line);
      dividers.push(line);
    }
  }

  for (const e of drawn) {
    const ss = segs(e.points);
    // Orthogonal
    for (const [a, b] of ss) if (Math.abs(a.x - b.x) > 0.05 && Math.abs(a.y - b.y) > 0.05) v.push(`${e.id}: diagonal segment`);
    // Through nodes: only the first segment may cross the source's own cell, the last the target's
    for (const lid of layout.leafIds) {
      const cell = layout.nodes.get(lid)!.rect;
      ss.forEach(([a, b], i) => {
        const own = (lid === e.spec.from && i === 0) || (lid === e.spec.to && i === ss.length - 1);
        if (!own && hits(a, b, cell)) v.push(`${e.id}: segment ${i} passes through node "${lid}"`);
      });
    }
    // Not along a node's outline: a segment parallel to a cell side, on it or within 1.5px outside
    // it, reads as part of the box. An endpoint's own approach is perpendicular, so never flagged.
    for (const lid of layout.leafIds) {
      const cell = layout.nodes.get(lid)!.rect;
      ss.forEach(([a, b], i) => {
        const horiz = Math.abs(a.y - b.y) < 0.05;
        const c = horiz ? a.y : a.x;
        const [lo, hi] = horiz ? [cell.y, cell.y + cell.h] : [cell.x, cell.x + cell.w];
        const ov = horiz ? overlapLen(a.x, b.x, cell.x, cell.x + cell.w) : overlapLen(a.y, b.y, cell.y, cell.y + cell.h);
        const gap = c < lo ? lo - c : c > hi ? c - hi : 0;
        const onOrOutside = c <= lo + 0.05 || c >= hi - 0.05;
        if (ov > 1 && onOrOutside && gap < 1.5) v.push(`${e.id}: segment ${i} runs along the outline of "${lid}"`);
      });
    }
    // Container endpoints: the connector stays outside the container
    for (const cid of [e.spec.from, e.spec.to]) {
      const sn = layout.nodes.get(cid)!;
      if (!sn.isContainer || !isContainerNode(sn.node) || !containerHasFrame(sn.node)) continue;
      ss.forEach(([a, b], i) => {
        if (hits(a, b, sn.rect)) v.push(`${e.id}: segment ${i} enters its endpoint container "${cid}"`);
      });
    }
    // Header text
    for (const t of textBoxes) {
      ss.forEach(([a, b], i) => {
        if (hits(a, b, t.rect)) v.push(`${e.id}: segment ${i} crosses header text of "${t.owner}"`);
      });
    }
    // Not along a stage divider: a parallel run closer than the frame clearance reads as one line
    for (const d of dividers) {
      ss.forEach(([a, b], i) => {
        const horiz = Math.abs(a.y - b.y) < 0.05;
        if (horiz !== (d.h === 0)) return;
        const dist = horiz ? Math.abs(a.y - d.y) : Math.abs(a.x - d.x);
        const ov = horiz ? overlapLen(a.x, b.x, d.x, d.x + d.w) : overlapLen(a.y, b.y, d.y, d.y + d.h);
        if (dist < EDGE_FRAME_CLEARANCE - 0.05 && ov > 10) v.push(`${e.id}: segment ${i} runs ${dist.toFixed(1)}px beside a divider for ${ov.toFixed(1)}px`);
      });
    }
    // Not along a header band, between a container's header text and its children
    for (const b of headerBands) {
      ss.forEach(([a, c], i) => {
        if (Math.abs(a.y - c.y) >= 0.05 || a.y <= b.rect.y + 0.5 || a.y >= b.rect.y + b.rect.h - 0.5) return;
        const ov = overlapLen(a.x, c.x, b.rect.x, b.rect.x + b.rect.w);
        if (ov > 12) v.push(`${e.id}: segment ${i} runs ${ov.toFixed(1)}px along the header band of "${b.id}"`);
      });
    }
    // The arrowhead sits on a straight run
    const [la, lb] = ss[ss.length - 1];
    const last = Math.abs(lb.x - la.x) + Math.abs(lb.y - la.y);
    const need = ss.length === 1 ? ARROW_LENGTH + 6 : MIN_TERMINAL_RUN - 8;
    if (last < need - 0.5) v.push(`${e.id}: terminal run ${last.toFixed(1)} < ${need}`);
  }

  // A connector between two members of a framed container stays inside that container's frame
  const tree = buildTreeIndex(r.spec.root);
  for (const e of drawn) {
    const ca = tree.chains.get(e.spec.from) ?? [];
    const cb = tree.chains.get(e.spec.to) ?? [];
    let enclosing: Rect | null = null;
    let enclosingId = '';
    for (let i = 0; i < Math.min(ca.length, cb.length) && ca[i] === cb[i]; i++) {
      if (ca[i] === e.spec.from || ca[i] === e.spec.to) break;
      const sn = layout.nodes.get(ca[i]);
      if (sn && sn.isContainer && isContainerNode(sn.node) && containerHasFrame(sn.node)) {
        enclosing = sn.rect;
        enclosingId = ca[i];
      }
    }
    if (!enclosing) continue;
    const f = enclosing;
    if (e.points.some((p) => p.x < f.x - 0.5 || p.x > f.x + f.w + 0.5 || p.y < f.y - 0.5 || p.y > f.y + f.h + 0.5)) {
      v.push(`${e.id}: leaves the frame of "${enclosingId}", which holds both its ends`);
    }
    const lr = labelRect(e);
    if (lr && (lr.x < f.x || lr.y < f.y || lr.x + lr.w > f.x + f.w || lr.y + lr.h > f.y + f.h)) {
      v.push(`label of ${e.id} leaves the frame of "${enclosingId}", which holds both its ends`);
    }
  }

  // A connector between neighbouring tracks keeps a visible shaft: at least the connected-sibling gap
  const topos = edgeTopologies(r.spec.edges, tree);
  r.edges.forEach((e, i) => {
    if (e.points.length < 2 || topos[i]?.relation !== 'adjacent') return;
    let len = 0;
    for (const [a, b] of segs(e.points)) len += Math.abs(b.x - a.x) + Math.abs(b.y - a.y);
    if (len < MIN_CONNECTED_GAP - 0.5) v.push(`${e.id}: connector between neighbours is only ${len.toFixed(1)}px long`);
  });

  // No shared collinear segments between different edges (bus mates excepted)
  for (let i = 0; i < drawn.length; i++) {
    for (let j = i + 1; j < drawn.length; j++) {
      const a = drawn[i];
      const b = drawn[j];
      if (busMates(a, b)) continue;
      for (const [p, q] of segs(a.points)) {
        for (const [s, t] of segs(b.points)) {
          const pH = Math.abs(p.y - q.y) < 0.05;
          const sH = Math.abs(s.y - t.y) < 0.05;
          if (pH !== sH) continue;
          const dist = pH ? Math.abs(p.y - s.y) : Math.abs(p.x - s.x);
          const ov = pH ? overlapLen(p.x, q.x, s.x, t.x) : overlapLen(p.y, q.y, s.y, t.y);
          if (dist < 4 && ov > 1) v.push(`${a.id} and ${b.id} share a line for ${ov.toFixed(1)}px`);
        }
      }
    }
  }

  // Labels: clear of nodes, header text, frame lines, other edges and other labels
  const labels = drawn.map((e) => ({ e, r: labelRect(e) })).filter((x): x is { e: RoutedEdge; r: Rect } => x.r !== null);
  for (const { e, r: lr } of labels) {
    for (const lid of layout.leafIds) if (rectsOverlap(lr, layout.nodes.get(lid)!.rect)) v.push(`label of ${e.id} overlaps node "${lid}"`);
    for (const t of textBoxes) if (rectsOverlap(lr, t.rect)) v.push(`label of ${e.id} overlaps header text of "${t.owner}"`);
    for (const f of frames) {
      const lines: Rect[] = [
        { x: f.x, y: f.y - 1, w: f.w, h: 2 },
        { x: f.x, y: f.y + f.h - 1, w: f.w, h: 2 },
        { x: f.x - 1, y: f.y, w: 2, h: f.h },
        { x: f.x + f.w - 1, y: f.y, w: 2, h: f.h },
      ];
      if (lines.some((l) => rectsOverlap(lr, l, 0))) v.push(`label of ${e.id} sits on a frame line`);
    }
    for (const m of marks) {
      const lines: Rect[] = [
        { x: m.x, y: m.y - 1, w: m.w, h: 2 },
        { x: m.x, y: m.y + m.h - 1, w: m.w, h: 2 },
        { x: m.x - 1, y: m.y, w: 2, h: m.h },
        { x: m.x + m.w - 1, y: m.y, w: 2, h: m.h },
      ];
      if (lines.some((l) => rectsOverlap(lr, l, 0))) v.push(`label of ${e.id} sits on a divider or depth card`);
    }
    for (const o of drawn) {
      if (o === e) continue;
      for (const [a, b] of segs(o.points)) if (hits(a, b, lr, 0)) v.push(`label of ${e.id} sits on edge ${o.id}`);
    }
    for (const o of labels) if (o.e !== e && rectsOverlap(lr, o.r)) v.push(`labels of ${e.id} and ${o.e.id} overlap`);
    // Nearer its own connector than any other (bus mates excepted), or it reads as the other's label
    const own = Math.min(...segs(e.points).map(([a, b]) => rectSegDistance(lr, a, b)));
    for (const o of drawn) {
      if (o === e || busMates(o, e)) continue;
      const d = Math.min(...segs(o.points).map(([a, b]) => rectSegDistance(lr, a, b)));
      if (d <= own) v.push(`label of ${e.id} is as near edge ${o.id} (${d.toFixed(1)}px) as its own connector (${own.toFixed(1)}px)`);
    }
    // Inside the canvas
    if (lr.x < 0 || lr.y < 0 || lr.x + lr.w > layout.width || lr.y + lr.h > layout.height) v.push(`label of ${e.id} leaves the canvas`);
  }
  for (const e of drawn) {
    for (const p of e.points) {
      if (p.x < 0 || p.y < 0 || p.x > layout.width || p.y > layout.height) v.push(`${e.id} leaves the canvas`);
    }
  }
  // Title and legend bands stay clear of edges and labels
  const bands: Array<[string, Rect]> = [];
  if (layout.titleRect) bands.push(['title', layout.titleRect]);
  if (layout.legendRect) bands.push(['legend', { ...layout.legendRect, y: layout.legendRect.y - 5, h: layout.legendRect.h + 5 }]);
  for (const [name, band] of bands) {
    for (const e of drawn) {
      if (segs(e.points).some(([a, b]) => hits(a, b, band, 0))) v.push(`${e.id} crosses the ${name} band`);
      const lr = labelRect(e);
      if (lr && rectsOverlap(lr, band)) v.push(`label of ${e.id} overlaps the ${name} band`);
    }
  }
  return [...new Set(v)];
}


/**
 * Routing guarantees broken on random specs (routing-fuzz.ts). Random nested specs with random edges
 * are far denser than real figures. The geometric guarantees (no connector through a node, text or
 * its own container, none along a node outline, no shared line, orthogonal, on the canvas) must
 * hold on every one; a label or arrow the router could not give room to must at least be reported
 * (label_crowded / arrow_cramped), never left silent. With forced sides a cramped arrow is the
 * author's choice.
 */
export function fuzzFailures(seeds: number[], forcedSides: boolean): string[] {
  const failures: string[] = [];
  for (const seed of seeds) {
    const r = compileFigureSpec(randomSpec(seed, { forcedSides }));
    if (!r.ok) continue;
    const diag = (id: string, code: string) => r.routing.some((d) => d.edgeId === id && d.code === code);
    for (const v of routingViolations(r)) {
      const label = /^labels? of (\S+)/.exec(v);
      if (label && (diag(label[1], 'label_crowded') || /labels of (\S+) and (\S+)/.test(v))) {
        const m = /labels of (\S+) and (\S+)/.exec(v);
        if (!m || diag(m[1], 'label_crowded') || diag(m[2], 'label_crowded')) continue;
      }
      const arrow = /^(\S+): terminal run/.exec(v);
      if (arrow && (diag(arrow[1], 'arrow_cramped') || forcedSides)) continue;
      // Running along a header band is weighed against crossings and detours: in specs this dense a
      // band run can be the cleaner choice (fixtures and examples are held to it strictly)
      if (/runs [\d.]+px along the header band/.test(v)) continue;
      failures.push(`seed ${seed}: ${v}`);
    }
    for (const e of r.edges) {
      if (e.points.length === 0 && !r.routing.some((d) => d.edgeId === e.id && d.severity === 'hard')) failures.push(`seed ${seed}: ${e.id} dropped silently`);
    }
  }
  return failures;
}

export const seedRange = (from: number, n: number): number[] => Array.from({ length: n }, (_, i) => from + i);
