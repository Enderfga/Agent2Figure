/**
 * Geometry checks: shape overlap, connector endpoints against drawn ink, connectors through shapes
 * and text, collinear connector overlap, crossings, orthogonality and canvas overflow.
 */
import { region, snippet, type CheckContext } from './audit-types.js';
import {
  boxCorners,
  clipSegToBox,
  collinearOverlap,
  contains,
  convexPolygonOverlapsBox,
  distToOutline,
  fmtBox,
  inset,
  overlap,
  pointInBox,
  pointInPolygon,
  segLength,
  segmentsProperlyCross,
  unionBox,
  type Box,
  type Pt,
} from './svg-geometry.js';
import type { DrawnItem, SceneConnector, SceneContainer, SceneNode, SceneText } from './svg-scene.js';
import { deltaE } from './svg-style.js';

/** Distance from `p` to the painted ink of `it` (0 on the stroke or inside a stroke-less fill). */
export function paintedDist(it: DrawnItem, p: Pt): number {
  let d = Infinity;
  for (const sp of it.subpaths) d = Math.min(d, distToOutline(p, sp.points, sp.closed));
  const stroked = it.stroke && it.strokeAlpha > 0.05 && it.strokeWidth > 0;
  const filledInk = it.closed && it.fill && it.fillAlpha > 0.05;
  if ((filledInk && !stroked) || it.tag === 'image') {
    for (const sp of it.subpaths) if (sp.closed && pointInPolygon(p, sp.points)) return 0;
  }
  if (stroked) d = Math.max(0, d - it.strokeWidth / 2);
  return d;
}

/** Whether `p` lies inside the fill of a closed item (ink fill or an opaque white card). */
function insideFilled(it: DrawnItem, p: Pt): boolean {
  if (!it.closed) return false;
  if (!(it.fill && it.fillAlpha > 0.05) && it.tag !== 'image') return false;
  for (const sp of it.subpaths) if (sp.closed && pointInPolygon(p, sp.points)) return true;
  return false;
}

/** Whether any outline of `it` passes through box `b`. */
export function outlineEntersBox(it: DrawnItem, b: Box): boolean {
  if (b.w <= 0 || b.h <= 0) return false;
  for (const sp of it.subpaths) {
    const n = sp.closed ? sp.points.length : sp.points.length - 1;
    for (let i = 0; i < n; i++) {
      if (clipSegToBox(sp.points[i], sp.points[(i + 1) % sp.points.length], b).len > 0.01) return true;
    }
    if (sp.points.length === 1 && pointInBox(sp.points[0], b)) return true;
  }
  return false;
}

/** Painted extent of an item (geometry grown by half the stroke). */
export function paintedBox(it: DrawnItem): Box {
  return it.paint;
}

export interface EndpointInfo {
  tip: Pt;
  /** Resolved target. */
  node?: SceneNode;
  container?: SceneContainer;
  /** Distance from the tip to the target's painted ink (Infinity when there is no ink). */
  dist: number;
  /** Declared id that does not exist in the SVG. */
  missingId?: string;
  /**
   * The declared endpoint when it draws nothing of its own (a frameless container) and the tip was
   * resolved to the drawn node or framed container it touches (`node` / `container`).
   */
  group?: string;
  /** For generic connectors: nothing within reach. */
  unattached?: boolean;
}

function inkDist(items: DrawnItem[], p: Pt): number {
  let d = Infinity;
  for (const it of items) d = Math.min(d, paintedDist(it, p));
  return d;
}

/**
 * The member of frameless container `group` an endpoint attaches to. Agent2Figure emits no outline
 * for a frameless container (no element at all, or a group holding only its title) and attaches its
 * edges to the ink of a member: a node (its outline, or the bounding box of a frameless graphic) or
 * a framed container below it. Members are read from the source the SVG embeds; without one nothing
 * attaches and the endpoint stays undrawn. Null when the tip touches no member.
 */
function attachedMember(ctx: CheckContext, tip: Pt, group: string): EndpointInfo | null {
  const isMember = ctx.scene.memberOf;
  if (!isMember) return null;
  const tol = ctx.opts.endpointTolerancePx;
  let best: EndpointInfo | null = null;
  for (const n of ctx.scene.nodes) {
    if (n.generic || !n.coreInk || !isMember(group, n.id)) continue;
    const d = inkDist(n.coreItems, tip);
    const onBox = !outlineOf(n) && distToOutline(tip, boxCorners(n.coreInk), true) <= Math.max(tol, INK_BOX_SLACK * ctx.u);
    if (d > tol && !onBox) continue;
    if (!best || d < best.dist) best = { tip, node: n, dist: d };
  }
  for (const k of ctx.scene.containers) {
    if (!k.frame || !isMember(group, k.id)) continue;
    const d = inkDist([k.frame], tip);
    if (d <= tol && (!best || d < best.dist)) best = { tip, container: k, dist: d };
  }
  return best;
}

export function resolveEndpoints(ctx: CheckContext): Map<SceneConnector, { start: EndpointInfo; end: EndpointInfo }> {
  const out = new Map<SceneConnector, { start: EndpointInfo; end: EndpointInfo }>();
  const tol = ctx.opts.endpointTolerancePx;
  const { scene } = ctx;
  const resolve = (c: SceneConnector, which: 'start' | 'end'): EndpointInfo => {
    const tip = which === 'end' ? c.tipEnd : c.tipStart;
    const id = which === 'end' ? c.to : c.from;
    if (!c.generic && id !== undefined) {
      const node = ctx.nodeById.get(id);
      if (node) return { tip, node, dist: inkDist(node.coreItems, tip) };
      const cont = ctx.containerById.get(id);
      if (cont?.frame) return { tip, container: cont, dist: inkDist([cont.frame], tip) };
      // a frameless container: attached when the tip meets the drawing of a node (one of its members)
      const member = attachedMember(ctx, tip, id);
      if (member) return { ...member, group: id };
      return cont ? { tip, container: cont, dist: Infinity } : { tip, missingId: id, dist: Infinity };
    }
    // generic: the nearest node (preferred) or container
    let best: EndpointInfo = { tip, dist: Infinity, unattached: true };
    for (const n of scene.nodes) {
      const d = inkDist(n.coreItems, tip);
      if (d < best.dist) best = { tip, node: n, dist: d };
    }
    for (const k of scene.containers) {
      if (!k.frame) continue;
      const d = inkDist([k.frame], tip);
      if (d < best.dist - 0.5) best = { tip, container: k, dist: d };
    }
    if (best.dist > tol) best.unattached = true;
    else best.unattached = false;
    return best;
  };
  for (const c of scene.connectors) out.set(c, { start: resolve(c, 'start'), end: resolve(c, 'end') });
  return out;
}

export function checkShapeOverlap(ctx: CheckContext): Set<string> {
  const overlapping = new Set<string>();
  const leaves = ctx.scene.nodes.filter((n) => n.ink);
  const tol = ctx.opts.overlapTolerancePx;
  for (let i = 0; i < leaves.length; i++) {
    for (let j = i + 1; j < leaves.length; j++) {
      const A = leaves[i];
      const B = leaves[j];
      const { ox, oy } = overlap(A.ink!, B.ink!);
      if (!(ox > tol && oy > tol)) continue;
      if (A.generic && B.generic) {
        // translucent overlapping shapes (Venn diagrams, highlight regions) are deliberate
        const translucent = (n: SceneNode) => n.frame !== null && n.frame.fillAlpha > 0.05 && n.frame.fillAlpha < 0.85;
        if (translucent(A) || translucent(B)) continue;
      }
      overlapping.add(A.id);
      overlapping.add(B.id);
      const ov: Box = { x: Math.max(A.ink!.x, B.ink!.x), y: Math.max(A.ink!.y, B.ink!.y), w: ox, h: oy };
      ctx.push({
        code: 'shape_overlap',
        severity: 'hard',
        elementId: A.id,
        relatedIds: [B.id],
        region: region(ov),
        message: `Drawn ink of "${A.id}" and "${B.id}" overlaps by ${ox.toFixed(1)}×${oy.toFixed(1)}px`,
        patchHint: `Give "${A.id}" and "${B.id}" more room: increase the gap of their container, or move one of them to another row/column.`,
      });
    }
  }
  return overlapping;
}

/** How far (in units of u) a tip may sit off the bounding box of a frameless graphic and still meet it. */
const INK_BOX_SLACK = 2;
/** A gap (in units of u) between a tip and the drawn strokes of a frameless graphic worth a soft note. */
const NEAR_MISS = 3;

/**
 * The outline an endpoint of an Agent2Figure node has to touch: its visible frame, or else a closed,
 * stroked shape of its graphic that spans the whole graphic (the polygon of a trapezoid drawn over
 * an invisible anchor box). Null for sparse graphics — graphs, molecules, curves, scatters.
 */
function outlineOf(n: SceneNode): DrawnItem | null {
  if (n.frame) return n.frame;
  if (!n.coreInk) return null;
  const ink = n.coreInk;
  return (
    n.coreItems.find(
      (it) => it.closed && !it.faint && it.stroke !== null && it.strokeAlpha > 0.05 && it.strokeWidth > 0 && it.paint.w >= 0.9 * ink.w && it.paint.h >= 0.9 * ink.h,
    ) ?? null
  );
}

type Side = 'top' | 'right' | 'bottom' | 'left';

function sideMidpoints(b: Box): Record<Side, Pt> {
  return {
    top: { x: b.x + b.w / 2, y: b.y },
    right: { x: b.x + b.w, y: b.y + b.h / 2 },
    bottom: { x: b.x + b.w / 2, y: b.y + b.h },
    left: { x: b.x, y: b.y + b.h / 2 },
  };
}

function nearestSide(p: Pt, b: Box): Side {
  const d: Record<Side, number> = { top: Math.abs(p.y - b.y), right: Math.abs(p.x - (b.x + b.w)), bottom: Math.abs(p.y - (b.y + b.h)), left: Math.abs(p.x - b.x) };
  return (Object.keys(d) as Side[]).reduce((a, k) => (d[k] < d[a] ? k : a), 'top');
}

/**
 * The patch hint for an endpoint that misses the frame of an Agent2Figure node, by where the tip is:
 * inside the shape (the line overshoots), on its bounding box but off a round or slanted outline (the
 * port was not projected onto the outline), or outside the box (the port sits on a stretched layout slot).
 */
function framedEndpointHint(ctx: CheckContext, n: SceneNode, frame: DrawnItem, edgeId: string, p: Pt, which: 'start' | 'end'): string {
  const tol = ctx.opts.endpointTolerancePx;
  const sideKey = which === 'end' ? 'toSide' : 'fromSide';
  const fb = frame.box;
  if (frame.subpaths.some((sp) => sp.closed && pointInPolygon(p, sp.points))) {
    return `Compiler issue: the ${which} of edge "${edgeId}" overshoots into "${n.id}" instead of stopping on its outline.`;
  }
  // on (or inside) the frame's bounding box but outside the shape: the outline does not fill its box
  if (pointInBox(p, fb, tol + frame.strokeWidth / 2)) {
    const shape = frame.tag === 'circle' || frame.tag === 'ellipse' ? 'round' : frame.tag === 'rect' ? 'rounded' : 'slanted or curved';
    const side = nearestSide(p, fb);
    const mids = sideMidpoints(fb);
    const touching = (Object.keys(mids) as Side[]).filter((k) => paintedDist(frame, mids[k]) <= tol);
    if (touching.includes(side)) {
      // only the middle of this side touches the outline: the port was moved along the side
      const reach = tol + frame.strokeWidth / 2;
      const sharing = ctx.scene.connectors.flatMap((k) => [k.tipStart, k.tipEnd]).filter((t) => pointInBox(t, fb, reach) && nearestSide(t, fb) === side).length;
      const fix = `ports on ${shape} shapes have to be projected onto the outline`;
      return sharing > 1
        ? `Compiler issue: ${sharing} ports are spread along the ${side} side of the ${shape} frame of "${n.id}" and sit on its bounding box, off the outline; ${fix}. In the spec, give edge "${edgeId}" another ${sideKey} so fewer edges share the ${side} side of "${n.id}".`
        : `Compiler issue: the port of "${n.id}" sits off the middle of the ${side} side of its ${shape} frame, on its bounding box rather than its outline; ${fix}.`;
    }
    const straight = touching.length > 0 ? `set ${sideKey} of edge "${edgeId}" to ${touching.map((k) => `"${k}"`).join(' or ')}, where the outline meets its box` : `give "${n.id}" a rectangular shape`;
    return (
      `Compiler issue: the ${side} side of "${n.id}" is slanted, so a port on its bounding box stops short of the outline; ports on ${shape} shapes have to be projected onto the outline. ` +
      `In the spec, ${straight}.`
    );
  }
  return `The port of "${n.id}" sits on its layout slot, not on its frame: set align:"center" on the container of "${n.id}" (so it is not stretched), or choose another ${sideKey} for edge "${edgeId}".`;
}

export function checkEndpoints(
  ctx: CheckContext,
  ends: Map<SceneConnector, { start: EndpointInfo; end: EndpointInfo }>,
): { dangling: number; total: number } {
  const tol = ctx.opts.endpointTolerancePx;
  let dangling = 0;
  let total = 0;
  for (const [c, e] of ends) {
    for (const which of ['start', 'end'] as const) {
      total++;
      const info = e[which];
      const p = info.tip;
      const pos = `(${p.x.toFixed(1)}, ${p.y.toFixed(1)})`;
      const word = which === 'end' ? 'end' : 'start';
      if (c.points.length < 2) {
        dangling++;
        ctx.push({
          code: 'dangling_endpoint',
          severity: 'hard',
          elementId: c.id,
          message: `Connector "${c.id}" has fewer than two points`,
          patchHint: `Check that edge "${c.id}" joins two different nodes.`,
        });
        break;
      }
      if (info.missingId !== undefined) {
        dangling++;
        ctx.push({
          code: 'dangling_endpoint',
          severity: 'hard',
          elementId: c.id,
          relatedIds: [info.missingId],
          region: region({ x: p.x - 2, y: p.y - 2, w: 4, h: 4 }),
          message: `Connector "${c.id}" ${word} refers to "${info.missingId}", which has no drawn element in the SVG (a missing node, or a container that draws no frame), and its tip ${pos} touches none of the nodes drawn inside it`,
          patchHint: `Point edge "${c.id}" at a node that is drawn; if "${info.missingId}" is a container, give it a frame (frame:"solid") or target one of its children.`,
        });
        continue;
      }
      if (info.dist <= tol) continue;
      const sideKey = which === 'end' ? 'toSide' : 'fromSide';
      if (info.node && !info.node.generic && info.node.coreInk && !outlineOf(info.node)) {
        // A frameless graphic (graph, molecule, curve, scatter) has no outline: its port sits on
        // the bounding box of what it draws (the anchor contract). A tip on that box attaches;
        // a visible gap to the nearest stroke is only a near miss.
        const n = info.node;
        const toBox = distToOutline(p, boxCorners(n.coreInk!), true);
        if (toBox <= Math.max(tol, INK_BOX_SLACK * ctx.u)) {
          if (info.dist > NEAR_MISS * ctx.u) {
            ctx.push({
              code: 'endpoint_gap',
              severity: 'soft',
              elementId: c.id,
              relatedIds: [n.id],
              region: region({ x: p.x - 2, y: p.y - 2, w: 4, h: 4 }),
              message: `Connector "${c.id}" ${word} ${pos} meets the bounding box of frameless "${n.id}" (${fmtBox(n.coreInk!)}) where nothing is drawn: its nearest stroke is ${info.dist.toFixed(1)}px away`,
              patchHint: `"${n.id}" has no frame, so the ${word} of "${c.id}" stops on the edge of its graphic's box. Choose the ${sideKey} of "${c.id}" where the graphic reaches its edge, or remove frameless:true from "${n.id}" so the arrow meets a drawn card.`,
            });
          }
          continue;
        }
      }
      // Words with no box around them: the connector ends at the edge of their place on the page
      const words = info.node?.kind === 'text' ? info.node.declaredInk : null;
      if (words && pointInBox(p, words, 1.5) && !pointInBox(p, words, -1.5)) continue;
      dangling++;
      if (info.node) {
        const n = info.node;
        const insideInk = n.coreInk ? pointInBox(p, n.coreInk, 0) : false;
        const where = insideInk ? 'inside' : 'outside';
        const dist = Number.isFinite(info.dist) ? `${info.dist.toFixed(1)}px` : 'far';
        let hint: string;
        const outline = n.generic ? null : outlineOf(n);
        if (outline) hint = framedEndpointHint(ctx, n, outline, c.id, p, which);
        else if (!n.generic) {
          hint = `"${n.id}" is frameless and the ${word} of "${c.id}" lands in its blank or caption area instead of its graphic: choose the ${sideKey} that faces the graphic, or remove frameless:true from "${n.id}" so it draws a card.`;
        } else {
          hint = `Move the ${word} of "${c.id}" onto the outline of "${n.id}".`;
        }
        ctx.push({
          code: 'dangling_endpoint',
          severity: 'hard',
          elementId: c.id,
          relatedIds: [n.id],
          region: region({ x: p.x - 2, y: p.y - 2, w: 4, h: 4 }),
          message: `Connector "${c.id}" ${word} ${pos} stops ${dist} from the drawn ink of "${n.id}" (${where} its ink box ${n.coreInk ? fmtBox(n.coreInk) : 'none'})`,
          patchHint: hint,
        });
      } else if (info.container) {
        const k = info.container;
        ctx.push({
          code: 'dangling_endpoint',
          severity: 'hard',
          elementId: c.id,
          relatedIds: [k.id],
          region: region({ x: p.x - 2, y: p.y - 2, w: 4, h: 4 }),
          message: k.frame
            ? `Connector "${c.id}" ${word} ${pos} stops ${info.dist.toFixed(1)}px from the frame of container "${k.id}"`
            : `Connector "${c.id}" ${word} ${pos} targets container "${k.id}", which draws no frame, and touches none of the nodes drawn inside it`,
          patchHint: k.frame
            ? `Choose another ${which === 'end' ? 'toSide' : 'fromSide'} for edge "${c.id}" so it meets the frame of "${k.id}".`
            : `Point edge "${c.id}" at a child of "${k.id}", or give "${k.id}" a frame (frame:"solid").`,
        });
      } else {
        ctx.push({
          code: 'dangling_endpoint',
          severity: 'hard',
          elementId: c.id,
          region: region({ x: p.x - 2, y: p.y - 2, w: 4, h: 4 }),
          message: `Connector "${c.id}" ${word} ${pos} does not touch any shape`,
          patchHint: `Extend or move the ${word} of "${c.id}" onto the shape it points at.`,
        });
      }
    }
  }
  return { dangling, total };
}

/**
 * Agent2Figure edges that draw no connector: the router marks an edge it could not route with
 * `data-a2f-route-error` and leaves its group empty. A figure missing one of its declared edges is
 * wrong whatever else it draws, so this is a hard failure.
 */
export function checkUndrawnEdges(ctx: CheckContext): number {
  for (const e of ctx.scene.undrawnEdges) {
    const ends = e.from !== undefined && e.to !== undefined ? ` (${e.from} → ${e.to})` : '';
    const related = [e.from, e.to].filter((x): x is string => x !== undefined);
    let why: string;
    let hint: string;
    if (e.routeError === 'edge_to_ancestor') {
      why = 'it joins a node to a container that encloses it, which no connector can do without crossing the container';
      hint = `Connect the inner node of edge "${e.id}" to a sibling inside the container, or attach the edge to the container from a node outside it.`;
    } else if (e.routeError === 'route_failed') {
      why = 'the router found no route clear of the other nodes and text';
      hint = `Move "${e.from ?? 'its source'}" and "${e.to ?? 'its target'}" closer together in the tree, or give edge "${e.id}" explicit fromSide/toSide.`;
    } else if (e.routeError !== null) {
      why = `the compiler reports "${e.routeError}"`;
      hint = `Fix the route of edge "${e.id}" (see the compiler's warning for "${e.routeError}"), or remove the edge.`;
    } else {
      why = 'its group holds no connector path';
      hint = `Compiler issue: edge "${e.id}" was emitted as an empty group; check that "${e.from ?? '?'}" and "${e.to ?? '?'}" are two different drawn nodes.`;
    }
    ctx.push({
      code: 'edge_not_drawn',
      severity: 'hard',
      elementId: e.id,
      relatedIds: related.length > 0 ? related : undefined,
      message: e.drawn
        ? `Edge "${e.id}"${ends} is drawn, but the compiler marks it as unroutable: ${why}`
        : `Edge "${e.id}"${ends} is not drawn: ${why}`,
      patchHint: hint,
    });
  }
  return ctx.scene.undrawnEdges.length;
}

function segments(points: Pt[]): Array<[Pt, Pt]> {
  const out: Array<[Pt, Pt]> = [];
  for (let i = 0; i + 1 < points.length; i++) out.push([points[i], points[i + 1]]);
  return out;
}

function grow(b: Box, d: number): Box {
  return { x: b.x - d, y: b.y - d, w: b.w + 2 * d, h: b.h + 2 * d };
}

/**
 * Samples the final approach a→b (b = the tip) and reports where it runs inside the filled ink
 * or across a stroke of the endpoint's own drawing, apart from the last 2.5px at the tip.
 */
function approachHitsInk(n: SceneNode, a: Pt, b: Pt, u: number): Pt | null {
  const len = segLength(a, b);
  const steps = Math.floor(len - 2.5 * u);
  for (let k = 0; k <= steps; k++) {
    const t = len > 0 ? k / len : 0;
    const s = { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
    for (const it of n.inkItems) {
      if (insideFilled(it, s)) {
        // inside a fill but not near its outline: the line runs through the shape
        let d = Infinity;
        for (const sp of it.subpaths) d = Math.min(d, distToOutline(s, sp.points, sp.closed));
        if (d > Math.max(1.5 * u, it.strokeWidth)) return s;
      } else if (it.stroke && it.strokeAlpha > 0.05 && paintedDist(it, s) === 0) {
        return s;
      }
    }
  }
  return null;
}

export function checkConnectorsThroughShapes(
  ctx: CheckContext,
  ends: Map<SceneConnector, { start: EndpointInfo; end: EndpointInfo }>,
): Map<SceneConnector, Set<SceneNode>> {
  const through = new Map<SceneConnector, Set<SceneNode>>();
  const leaves = ctx.scene.nodes.filter((n) => n.ink);
  for (const c of ctx.scene.connectors) {
    const e = ends.get(c)!;
    const segs = segments(c.points);
    if (segs.length === 0) continue;
    const hits = new Set<SceneNode>();
    for (const n of leaves) {
      const R = inset(n.ink!, 1.5 * ctx.u);
      if (R.w <= 0 || R.h <= 0) continue;
      const isStart = e.start.node === n;
      const isEnd = e.end.node === n;
      let total = 0;
      let worst: { len: number; p: Pt; q: Pt } | null = null;
      let approachHit: Pt | null = null;
      const G = grow(n.ink!, 1);
      segs.forEach(([a0, b0], i) => {
        let a = a0;
        let b = b0;
        if (isEnd && i === segs.length - 1) {
          const cl = clipSegToBox(a, b, G);
          if (cl.len > 0 && segLength(cl.q, b) < 0.05) {
            approachHit = approachHit ?? approachHitsInk(n, cl.p, b, ctx.u);
            b = cl.p;
          }
        }
        if (isStart && i === 0) {
          const cl = clipSegToBox(a, b, G);
          if (cl.len > 0 && segLength(cl.p, a) < 0.05) {
            approachHit = approachHit ?? approachHitsInk(n, cl.q, a, ctx.u);
            a = cl.q;
          }
        }
        if (segLength(a, b) < 1e-6) return;
        const cl = clipSegToBox(a, b, R);
        total += cl.len;
        if (cl.len > 0 && (!worst || cl.len > worst.len)) worst = cl;
      });
      const own = isStart || isEnd;
      if (total > 1.0 * ctx.u || approachHit) {
        hits.add(n);
        const w = worst as { len: number; p: Pt; q: Pt } | null;
        const at = w ? `(${w.p.x.toFixed(1)}, ${w.p.y.toFixed(1)})→(${w.q.x.toFixed(1)}, ${w.q.y.toFixed(1)})` : '';
        const ah = approachHit as Pt | null;
        ctx.push({
          code: 'connector_through_shape',
          severity: 'hard',
          elementId: c.id,
          relatedIds: [n.id],
          region: region(w ? unionBox({ x: w.p.x, y: w.p.y, w: 0, h: 0 }, { x: w.q.x, y: w.q.y, w: 0, h: 0 }) : ah ? { x: ah.x - 1, y: ah.y - 1, w: 2, h: 2 } : n.ink),
          message: own
            ? `Connector "${c.id}" runs back through its own ${isEnd ? 'target' : 'source'} "${n.id}"${total > 1 ? ` for ${total.toFixed(1)}px ${at}` : ` before its arrow tip`}`
            : `Connector "${c.id}" passes through "${n.id}" for ${total.toFixed(1)}px ${at}`,
          patchHint: own
            ? `Make edge "${c.id}" leave/enter "${n.id}" on the side facing its other end (set fromSide/toSide), so the route does not double back through the node.`
            : `Edge "${c.id}" must route around "${n.id}": reorder the nodes so the endpoints are adjacent, choose fromSide/toSide that face each other, or widen the gap around "${n.id}".`,
        });
      }
    }
    if (hits.size > 0) through.set(c, hits);
  }
  return through;
}

function textOwnerNode(ctx: CheckContext, t: SceneText): SceneNode | undefined {
  const id = t.ctx.node?.attrs['data-a2f-id'];
  if (id) return ctx.nodeById.get(id);
  return ctx.scene.nodes.find((n) => n.texts.includes(t));
}

function claimedByBadge(ctx: CheckContext, t: SceneText): boolean {
  return ctx.scene.badges.some((b) => b.texts.includes(t)) || ctx.scene.emblems.some((b) => b.texts.includes(t));
}

export function checkConnectorsThroughText(ctx: CheckContext, through: Map<SceneConnector, Set<SceneNode>>): void {
  const { scene } = ctx;
  const mathEls = new Set(scene.texts.filter((t) => t.isMath).map((t) => t.el));
  for (const c of scene.connectors) {
    const segs = segments(c.points);
    const passed = through.get(c);
    for (const t of scene.texts) {
      if (t.ctx.label) continue; // edge labels: label_on_connector
      if (claimedByBadge(ctx, t)) continue; // badges: badge_overlap
      if (!t.isMath && t.ctx.math && mathEls.has(t.ctx.math)) continue; // covered by its math group
      if (!c.generic && t.ctx.edge && t.ctx.edge === c.item.ctx.edge) continue;
      const owner = textOwnerNode(ctx, t);
      if (owner && passed?.has(owner)) continue;
      const R = inset(t.box, 0.5 * ctx.u);
      if (R.w <= 0 || R.h <= 0) continue;
      if (c.generic && !owner) {
        // an inline label on its own line, knocked out by an opaque plate drawn over the line
        const cpt = { x: t.box.x + t.box.w / 2, y: t.box.y + t.box.h / 2 };
        let dmin = Infinity;
        for (const [a, b] of segs) dmin = Math.min(dmin, distToOutline(cpt, [a, b], false));
        const plated = scene.items.some((it) => it.opaqueFill && it.closed && it.idx > c.item.idx && it.idx < t.idx && contains(it.box, t.box, 0.5));
        if (dmin < 3 * ctx.u && plated) continue;
      }
      let len = 0;
      for (const [a, b] of segs) len += clipSegToBox(a, b, R).len;
      const headHit = (c.headEnd && convexPolygonOverlapsBox(c.headEnd, R)) || (c.headStart && convexPolygonOverlapsBox(c.headStart, R));
      if (len <= 0.5 * ctx.u && !headHit) continue;
      const ownerId = ctx.ownerOf(t);
      const isHeader = Boolean(t.ctx.container) && !t.ctx.node;
      ctx.push({
        code: 'connector_through_text',
        severity: 'hard',
        elementId: c.id,
        relatedIds: [ownerId],
        region: region(t.box),
        message: `Connector "${c.id}" ${len > 0.5 * ctx.u ? 'crosses' : 'points its arrowhead into'} the text "${snippet(t.content)}" of "${ownerId}"`,
        patchHint: isHeader
          ? `Edge "${c.id}" crosses the header of "${ownerId}": route it below the header band (change fromSide/toSide or the order of the nodes) or move the title of "${ownerId}".`
          : `Edge "${c.id}" must not cross the text of "${ownerId}": attach it on a side away from that text (fromSide/toSide), or move the endpoints so the route clears it.`,
      });
    }
  }
}

function sameStyle(a: SceneConnector, b: SceneConnector): boolean {
  const colorSame = a.stroke && b.stroke ? deltaE(a.stroke, b.stroke) < 3 : a.stroke === b.stroke;
  return colorSame && (a.dash ?? '') === (b.dash ?? '');
}

/** SAT test between two convex polygons. */
function convexPolygonsOverlap(p: Pt[], q: Pt[]): boolean {
  const axesOf = (poly: Pt[]) => poly.map((a, i) => {
    const b = poly[(i + 1) % poly.length];
    return { x: -(b.y - a.y), y: b.x - a.x };
  });
  for (const ax of [...axesOf(p), ...axesOf(q)]) {
    const len = Math.hypot(ax.x, ax.y);
    if (len < 1e-9) continue;
    const proj = (poly: Pt[]) => {
      let lo = Infinity;
      let hi = -Infinity;
      for (const v of poly) {
        const s = (v.x * ax.x + v.y * ax.y) / len;
        lo = Math.min(lo, s);
        hi = Math.max(hi, s);
      }
      return [lo, hi];
    };
    const [a0, a1] = proj(p);
    const [b0, b1] = proj(q);
    if (a1 <= b0 + 0.5 || b1 <= a0 + 0.5) return false;
  }
  return true;
}

export function checkConnectorOverlap(
  ctx: CheckContext,
  ends: Map<SceneConnector, { start: EndpointInfo; end: EndpointInfo }>,
): number {
  const cs = ctx.scene.connectors;
  let pairs = 0;
  const endKey = (info: EndpointInfo) => info.node?.id ?? info.container?.id ?? `${info.tip.x.toFixed(0)},${info.tip.y.toFixed(0)}`;
  for (let i = 0; i < cs.length; i++) {
    for (let j = i + 1; j < cs.length; j++) {
      const A = cs[i];
      const B = cs[j];
      const ea = ends.get(A)!;
      const eb = ends.get(B)!;
      const bundle =
        sameStyle(A, B) && (endKey(ea.end) === endKey(eb.end) || endKey(ea.start) === endKey(eb.start));
      const gap = Math.max(1.5 * ctx.u, (A.item.strokeWidth + B.item.strokeWidth) / 2);
      let total = 0;
      let where: Box | null = null;
      for (const [a1, a2] of segments(A.points)) {
        for (const [b1, b2] of segments(B.points)) {
          const l = collinearOverlap(a1, a2, b1, b2, gap);
          if (l > 0.5 * ctx.u) {
            total += l;
            where = unionBox(where, unionBox({ x: a1.x, y: a1.y, w: 0, h: 0 }, { x: a2.x, y: a2.y, w: 0, h: 0 }));
          }
        }
      }
      let headsOverlap = false;
      for (const ha of [A.headEnd, A.headStart]) {
        for (const hb of [B.headEnd, B.headStart]) {
          if (!ha || !hb) continue;
          if (convexPolygonsOverlap(ha, hb)) {
            const same = bundle && Math.hypot(A.tipEnd.x - B.tipEnd.x, A.tipEnd.y - B.tipEnd.y) < 1;
            if (!same) headsOverlap = true;
          }
        }
      }
      if (!bundle && total > 6 * ctx.u) {
        pairs++;
        const hard = total > 20 * ctx.u;
        ctx.push({
          code: 'connector_overlap',
          severity: hard ? 'hard' : 'soft',
          elementId: A.id,
          relatedIds: [B.id],
          region: region(where),
          message: `Connectors "${A.id}" and "${B.id}" run on top of each other for ${total.toFixed(1)}px`,
          patchHint: `Separate "${A.id}" and "${B.id}": give them different fromSide/toSide, or spread their endpoints so they do not share a channel.`,
        });
      } else if (headsOverlap) {
        pairs++;
        ctx.push({
          code: 'connector_overlap',
          severity: 'hard',
          elementId: A.id,
          relatedIds: [B.id],
          region: region(A.headEnd ? unionBox(null, { x: A.tipEnd.x - 4, y: A.tipEnd.y - 4, w: 8, h: 8 }) : null),
          message: `Arrowheads of "${A.id}" and "${B.id}" overlap`,
          patchHint: `Spread the ports of "${A.id}" and "${B.id}" on their shared node, or attach one of them on another side.`,
        });
      }
    }
  }
  return pairs;
}

/**
 * Connectors that go a long way round between two things that are close: usually a title, a label
 * under a picture or a badge is in the way of the direct path.
 */
export function checkDetours(ctx: CheckContext): void {
  if (!ctx.scene.isA2f) return;
  for (const c of ctx.scene.connectors) {
    const segs = segments(c.points);
    if (!c.curved && segs.some(([a, b], i) => segs.slice(i + 2).some(([p, q]) => segmentsProperlyCross(a, b, p, q)))) {
      ctx.push({
        code: 'connector_loop',
        severity: 'hard',
        elementId: c.id,
        message: `Connector "${c.id}" crosses itself on its way from "${c.from}" to "${c.to}"`,
        patchHint: 'Set fromSide and toSide of the edge, or give its two nodes more room.',
      });
      continue;
    }
    const kind = c.item.ctx.edge?.attrs['data-a2f-edge-kind'];
    if (c.curved || c.points.length < 5 || kind === 'loop' || kind === 'residual' || kind === 'ema') continue;
    const [a, b] = [c.points[0], c.points[c.points.length - 1]];
    const direct = Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
    const length = segments(c.points).reduce((sum, [p, q]) => sum + Math.abs(p.x - q.x) + Math.abs(p.y - q.y), 0);
    if (length < 2 * direct + 90) continue;
    ctx.push({
      code: 'connector_detour',
      severity: 'soft',
      elementId: c.id,
      message: `Connector "${c.id}" goes a long way round from "${c.from}" to "${c.to}" (${Math.round(length)}px for ${Math.round(direct)}px)`,
      patchHint: 'Something stands in its direct path, often a panel title or the label under a picture: set fromSide/toSide, put the label on top (labelSide), shorten the title, or move one of the two nodes.',
    });
  }
}

export function checkCrossingsAndOrthogonality(ctx: CheckContext): { crossing: number; nonOrtho: number } {
  const cs = ctx.scene.connectors;
  const crossingEdges = new Set<string>();
  for (let i = 0; i < cs.length; i++) {
    for (let j = i + 1; j < cs.length; j++) {
      const A = cs[i];
      const B = cs[j];
      let crossed = false;
      for (const [a1, a2] of segments(A.points)) {
        for (const [b1, b2] of segments(B.points)) {
          if (segmentsProperlyCross(a1, a2, b1, b2)) {
            crossed = true;
            break;
          }
        }
        if (crossed) break;
      }
      if (crossed) {
        crossingEdges.add(A.id);
        crossingEdges.add(B.id);
        ctx.push({
          code: 'connector_crossing',
          severity: 'soft',
          elementId: A.id,
          relatedIds: [B.id],
          message: `Connector "${A.id}" crosses "${B.id}"`,
          patchHint: `Reorder sibling nodes or adjust fromSide/toSide on "${A.id}" or "${B.id}" to remove the crossing.`,
        });
      }
    }
  }
  let nonOrtho = 0;
  for (const c of cs) {
    let bad: [Pt, Pt] | null = null;
    for (const [a, b] of segments(c.points)) {
      if (Math.abs(b.x - a.x) > 0.5 * ctx.u && Math.abs(b.y - a.y) > 0.5 * ctx.u) {
        bad = [a, b];
        break;
      }
    }
    if (!bad) continue;
    nonOrtho++;
    ctx.push({
      code: 'non_orthogonal_connector',
      severity: c.generic ? 'soft' : 'hard',
      elementId: c.id,
      region: region(unionBox({ x: bad[0].x, y: bad[0].y, w: 0, h: 0 }, { x: bad[1].x, y: bad[1].y, w: 0, h: 0 })),
      message: `Connector "${c.id}" has a ${c.curved ? 'curved' : 'diagonal'} segment (${bad[0].x.toFixed(1)}, ${bad[0].y.toFixed(1)})→(${bad[1].x.toFixed(1)}, ${bad[1].y.toFixed(1)})`,
      patchHint: c.generic
        ? `Draw "${c.id}" with horizontal and vertical segments only if the figure uses orthogonal routing elsewhere.`
        : `Edge "${c.id}" was not routed orthogonally: choose fromSide/toSide that face each other.`,
    });
  }
  return { crossing: crossingEdges.size, nonOrtho };
}

export function checkCanvasOverflow(ctx: CheckContext): number {
  const cv = ctx.scene.canvas;
  let count = 0;
  const outside = (b: Box) => b.x < cv.x - 0.5 || b.y < cv.y - 0.5 || b.x + b.w > cv.x + cv.w + 0.5 || b.y + b.h > cv.y + cv.h + 0.5;
  const report = (id: string, what: string, b: Box) => {
    count++;
    ctx.push({
      code: 'canvas_overflow',
      severity: 'hard',
      elementId: id,
      region: region(b),
      message: `${what} "${id}" extends beyond the canvas (${cv.w.toFixed(0)}×${cv.h.toFixed(0)}): ${fmtBox(b)}`,
      patchHint: `Keep "${id}" inside the figure: the canvas must grow to include it, or the element must move inward.`,
    });
  };
  for (const n of ctx.scene.nodes) {
    let b: Box | null = null;
    for (const it of n.inkItems) b = unionBox(b, paintedBox(it));
    if (b && outside(b)) report(n.id, 'Node', b);
  }
  for (const k of ctx.scene.containers) if (k.frame && outside(paintedBox(k.frame))) report(k.id, 'Container', paintedBox(k.frame));
  for (const c of ctx.scene.connectors) {
    let b: Box | null = null;
    for (const p of c.points) b = unionBox(b, { x: p.x, y: p.y, w: 0, h: 0 });
    for (const h of [c.headEnd, c.headStart]) if (h) for (const p of h) b = unionBox(b, { x: p.x, y: p.y, w: 0, h: 0 });
    if (b && outside(b)) report(c.id, 'Connector', b);
  }
  for (const l of ctx.scene.labels) if (outside(l.box)) report(l.edgeId, 'Label of edge', l.box);
  for (const bd of [...ctx.scene.badges, ...ctx.scene.emblems]) if (outside(bd.box)) report(bd.hostId, bd.kind === 'emblem' ? 'Emblem of' : 'Badge of', bd.box);
  return count;
}
