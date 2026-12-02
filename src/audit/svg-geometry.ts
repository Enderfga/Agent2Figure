/**
 * Geometry for the SVG auditor: affine transforms, path flattening and the intersection and
 * distance tests the checks are built on. Everything works on plain points in the root user
 * space (viewBox units) after the element's full transform has been applied.
 */

export interface Pt {
  x: number;
  y: number;
}

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Affine matrix [a b c d e f]: x' = a·x + c·y + e, y' = b·x + d·y + f. */
export type Mat = [number, number, number, number, number, number];

export const IDENTITY: Mat = [1, 0, 0, 1, 0, 0];

export function mul(m: Mat, n: Mat): Mat {
  return [
    m[0] * n[0] + m[2] * n[1],
    m[1] * n[0] + m[3] * n[1],
    m[0] * n[2] + m[2] * n[3],
    m[1] * n[2] + m[3] * n[3],
    m[0] * n[4] + m[2] * n[5] + m[4],
    m[1] * n[4] + m[3] * n[5] + m[5],
  ];
}

export function apply(m: Mat, p: Pt): Pt {
  return { x: m[0] * p.x + m[2] * p.y + m[4], y: m[1] * p.x + m[3] * p.y + m[5] };
}

/** Uniform length scale of a matrix (geometric mean of its axis scales). */
export function matScale(m: Mat): number {
  return Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2]));
}

export function translate(x: number, y: number): Mat {
  return [1, 0, 0, 1, x, y];
}

function numList(s: string): number[] {
  const out: number[] = [];
  const re = /[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(s)) !== null) out.push(parseFloat(m[0]));
  return out;
}

/** Parses an SVG `transform` attribute (matrix, translate, scale, rotate, skewX, skewY). */
export function parseTransform(s: string | undefined): Mat {
  if (!s) return IDENTITY;
  let m: Mat = IDENTITY;
  const re = /(matrix|translate|scale|rotate|skewX|skewY)\s*\(([^)]*)\)/g;
  let t: RegExpExecArray | null;
  while ((t = re.exec(s)) !== null) {
    const v = numList(t[2]);
    let n: Mat = IDENTITY;
    switch (t[1]) {
      case 'matrix':
        if (v.length >= 6) n = [v[0], v[1], v[2], v[3], v[4], v[5]];
        break;
      case 'translate':
        n = [1, 0, 0, 1, v[0] ?? 0, v[1] ?? 0];
        break;
      case 'scale':
        n = [v[0] ?? 1, 0, 0, v[1] ?? v[0] ?? 1, 0, 0];
        break;
      case 'rotate': {
        const a = ((v[0] ?? 0) * Math.PI) / 180;
        const r: Mat = [Math.cos(a), Math.sin(a), -Math.sin(a), Math.cos(a), 0, 0];
        if (v.length >= 3) n = mul(mul(translate(v[1], v[2]), r), translate(-v[1], -v[2]));
        else n = r;
        break;
      }
      case 'skewX':
        n = [1, 0, Math.tan(((v[0] ?? 0) * Math.PI) / 180), 1, 0, 0];
        break;
      case 'skewY':
        n = [1, Math.tan(((v[0] ?? 0) * Math.PI) / 180), 0, 1, 0, 0];
        break;
    }
    m = mul(m, n);
  }
  return m;
}

/** One flattened subpath: its points in drawing order and whether it was closed. */
export interface Subpath {
  points: Pt[];
  closed: boolean;
}

export interface ParsedPath {
  subpaths: Subpath[];
  /** True when the path contains curve or arc commands that were not plain rounded corners. */
  curved: boolean;
}

const CURVE_STEPS = 10;

function isAxisAligned(a: Pt, b: Pt): boolean {
  return Math.abs(a.x - b.x) < 0.25 || Math.abs(a.y - b.y) < 0.25;
}

function arcToPoints(p0: Pt, rx: number, ry: number, phiDeg: number, largeArc: boolean, sweep: boolean, p1: Pt): Pt[] {
  // SVG implementation notes F.6.5: endpoint to center parameterization
  if (rx === 0 || ry === 0) return [p1];
  rx = Math.abs(rx);
  ry = Math.abs(ry);
  const phi = (phiDeg * Math.PI) / 180;
  const cos = Math.cos(phi);
  const sin = Math.sin(phi);
  const dx = (p0.x - p1.x) / 2;
  const dy = (p0.y - p1.y) / 2;
  const x1p = cos * dx + sin * dy;
  const y1p = -sin * dx + cos * dy;
  const lambda = (x1p * x1p) / (rx * rx) + (y1p * y1p) / (ry * ry);
  if (lambda > 1) {
    rx *= Math.sqrt(lambda);
    ry *= Math.sqrt(lambda);
  }
  const num = rx * rx * ry * ry - rx * rx * y1p * y1p - ry * ry * x1p * x1p;
  const den = rx * rx * y1p * y1p + ry * ry * x1p * x1p;
  let coef = den === 0 ? 0 : Math.sqrt(Math.max(0, num / den));
  if (largeArc === sweep) coef = -coef;
  const cxp = (coef * rx * y1p) / ry;
  const cyp = (-coef * ry * x1p) / rx;
  const cx = cos * cxp - sin * cyp + (p0.x + p1.x) / 2;
  const cy = sin * cxp + cos * cyp + (p0.y + p1.y) / 2;
  const ang = (ux: number, uy: number, vx: number, vy: number) => {
    const a = Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy);
    return a;
  };
  const th1 = ang(1, 0, (x1p - cxp) / rx, (y1p - cyp) / ry);
  let dth = ang((x1p - cxp) / rx, (y1p - cyp) / ry, (-x1p - cxp) / rx, (-y1p - cyp) / ry);
  if (!sweep && dth > 0) dth -= 2 * Math.PI;
  else if (sweep && dth < 0) dth += 2 * Math.PI;
  const steps = Math.max(4, Math.ceil((Math.abs(dth) / (Math.PI / 2)) * 6));
  const pts: Pt[] = [];
  for (let k = 1; k <= steps; k++) {
    const t = th1 + (dth * k) / steps;
    const ex = rx * Math.cos(t);
    const ey = ry * Math.sin(t);
    pts.push({ x: cos * ex - sin * ey + cx, y: sin * ex + cos * ey + cy });
  }
  return pts;
}

/**
 * Flattens an SVG path `d` into polylines; curves and arcs are sampled. With `collapseCorners`
 * (connectors), a quadratic or cubic segment whose control points sit on the two legs of an
 * orthogonal corner — the rounded bend of an orthogonal connector — collapses to the sharp corner
 * point, so a rounded orthogonal route still reads as orthogonal.
 */
export function parsePathD(d: string, collapseCorners = false): ParsedPath {
  const tokens = d.match(/[MLHVCSQTAZmlhvcsqtaz]|[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/g) ?? [];
  const subpaths: Subpath[] = [];
  let cur: Subpath | null = null;
  let curved = false;
  let i = 0;
  let cmd = '';
  let cx = 0;
  let cy = 0;
  let sx = 0;
  let sy = 0;
  let lastCtrl: Pt | null = null;
  let lastCmd = '';
  const isNum = (t: string | undefined) => t !== undefined && !/^[A-Za-z]$/.test(t);
  const num = () => parseFloat(tokens[i++]);

  const startSub = (x: number, y: number) => {
    cur = { points: [{ x, y }], closed: false };
    subpaths.push(cur);
  };
  const lineTo = (x: number, y: number) => {
    if (!cur) startSub(cx, cy);
    cur!.points.push({ x, y });
  };
  const curveTo = (ctrls: Pt[], end: Pt) => {
    const p0 = { x: cx, y: cy };
    // Rounded orthogonal corner: one shared corner point on both legs
    const corner = collapseCorners && ctrls.length === 1 ? ctrls[0] : null;
    if (corner && isAxisAligned(p0, corner) && isAxisAligned(corner, end) && !(isAxisAligned(p0, end))) {
      const prev = cur?.points[cur.points.length - 1];
      if (prev && Math.hypot(prev.x - p0.x, prev.y - p0.y) < 1e-6 && cur!.points.length >= 2) {
        // replace the curve start with the sharp corner so the leg reaches the corner
        cur!.points[cur!.points.length - 1] = corner;
      } else {
        lineTo(corner.x, corner.y);
      }
      lineTo(end.x, end.y);
      return;
    }
    if (collapseCorners && ctrls.length === 2 && isAxisAligned(p0, ctrls[0]) && isAxisAligned(ctrls[1], end)) {
      // Cubic rounded corner: legs meet where the two control tangents intersect
      const h0 = Math.abs(p0.y - ctrls[0].y) < 0.25;
      const h1 = Math.abs(ctrls[1].y - end.y) < 0.25;
      if (h0 !== h1) {
        const c = h0 ? { x: end.x, y: p0.y } : { x: p0.x, y: end.y };
        lineTo(c.x, c.y);
        lineTo(end.x, end.y);
        return;
      }
    }
    curved = true;
    for (let k = 1; k <= CURVE_STEPS; k++) {
      const t = k / CURVE_STEPS;
      const u = 1 - t;
      let x: number;
      let y: number;
      if (ctrls.length === 1) {
        x = u * u * p0.x + 2 * u * t * ctrls[0].x + t * t * end.x;
        y = u * u * p0.y + 2 * u * t * ctrls[0].y + t * t * end.y;
      } else {
        x = u * u * u * p0.x + 3 * u * u * t * ctrls[0].x + 3 * u * t * t * ctrls[1].x + t * t * t * end.x;
        y = u * u * u * p0.y + 3 * u * u * t * ctrls[0].y + 3 * u * t * t * ctrls[1].y + t * t * t * end.y;
      }
      lineTo(x, y);
    }
  };

  while (i < tokens.length) {
    if (/^[A-Za-z]$/.test(tokens[i])) {
      cmd = tokens[i++];
    } else if (!cmd) {
      i++;
      continue;
    }
    const rel = cmd === cmd.toLowerCase();
    const C = cmd.toUpperCase();
    if (C === 'Z') {
      if (cur) {
        (cur as Subpath).closed = true;
        cx = sx;
        cy = sy;
      }
      cur = null;
      lastCtrl = null;
      lastCmd = 'Z';
      continue;
    }
    if (!isNum(tokens[i])) {
      // command without enough arguments
      i++;
      continue;
    }
    switch (C) {
      case 'M': {
        let x = num();
        let y = num();
        if (rel) {
          x += cx;
          y += cy;
        }
        cx = x;
        cy = y;
        sx = x;
        sy = y;
        startSub(x, y);
        cmd = rel ? 'l' : 'L';
        lastCtrl = null;
        break;
      }
      case 'L': {
        let x = num();
        let y = num();
        if (rel) {
          x += cx;
          y += cy;
        }
        lineTo(x, y);
        cx = x;
        cy = y;
        lastCtrl = null;
        break;
      }
      case 'H': {
        let x = num();
        if (rel) x += cx;
        lineTo(x, cy);
        cx = x;
        lastCtrl = null;
        break;
      }
      case 'V': {
        let y = num();
        if (rel) y += cy;
        lineTo(cx, y);
        cy = y;
        lastCtrl = null;
        break;
      }
      case 'C':
      case 'S': {
        let c1: Pt;
        if (C === 'C') {
          c1 = { x: num(), y: num() };
          if (rel) c1 = { x: c1.x + cx, y: c1.y + cy };
        } else {
          c1 = lastCtrl && (lastCmd === 'C' || lastCmd === 'S') ? { x: 2 * cx - lastCtrl.x, y: 2 * cy - lastCtrl.y } : { x: cx, y: cy };
        }
        let c2 = { x: num(), y: num() };
        let e = { x: num(), y: num() };
        if (rel) {
          c2 = { x: c2.x + cx, y: c2.y + cy };
          e = { x: e.x + cx, y: e.y + cy };
        }
        curveTo([c1, c2], e);
        cx = e.x;
        cy = e.y;
        lastCtrl = c2;
        break;
      }
      case 'Q':
      case 'T': {
        let c1: Pt;
        if (C === 'Q') {
          c1 = { x: num(), y: num() };
          if (rel) c1 = { x: c1.x + cx, y: c1.y + cy };
        } else {
          c1 = lastCtrl && (lastCmd === 'Q' || lastCmd === 'T') ? { x: 2 * cx - lastCtrl.x, y: 2 * cy - lastCtrl.y } : { x: cx, y: cy };
        }
        let e = { x: num(), y: num() };
        if (rel) e = { x: e.x + cx, y: e.y + cy };
        curveTo([c1], e);
        cx = e.x;
        cy = e.y;
        lastCtrl = c1;
        break;
      }
      case 'A': {
        const rx = num();
        const ry = num();
        const rot = num();
        // flags may be written without separators ("0 01 ...") — tokens already split numbers
        const large = num() !== 0;
        const sweep = num() !== 0;
        let e = { x: num(), y: num() };
        if (rel) e = { x: e.x + cx, y: e.y + cy };
        const pts = arcToPoints({ x: cx, y: cy }, rx, ry, rot, large, sweep, e);
        if (pts.length > 1) curved = true;
        for (const p of pts) lineTo(p.x, p.y);
        cx = e.x;
        cy = e.y;
        lastCtrl = null;
        break;
      }
      default:
        i++;
    }
    lastCmd = C;
  }
  return { subpaths: subpaths.filter((s) => s.points.length > 0), curved };
}

// ── Boxes ──

export function boxOfPoints(pts: Pt[]): Box | null {
  if (pts.length === 0) return null;
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const p of pts) {
    if (p.x < x0) x0 = p.x;
    if (p.y < y0) y0 = p.y;
    if (p.x > x1) x1 = p.x;
    if (p.y > y1) y1 = p.y;
  }
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

export function unionBox(a: Box | null, b: Box | null): Box | null {
  if (!a) return b;
  if (!b) return a;
  const x0 = Math.min(a.x, b.x);
  const y0 = Math.min(a.y, b.y);
  const x1 = Math.max(a.x + a.w, b.x + b.w);
  const y1 = Math.max(a.y + a.h, b.y + b.h);
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

export function inset(b: Box, d: number): Box {
  return { x: b.x + d, y: b.y + d, w: Math.max(0, b.w - 2 * d), h: Math.max(0, b.h - 2 * d) };
}

/** Overlap extents (width, height) of two boxes; both positive only when the boxes overlap. */
export function overlap(a: Box, b: Box): { ox: number; oy: number } {
  return {
    ox: Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x),
    oy: Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y),
  };
}

export function boxesOverlap(a: Box, b: Box, tol = 0): boolean {
  const { ox, oy } = overlap(a, b);
  return ox > tol && oy > tol;
}

export function contains(outer: Box, inner: Box, tol = 0): boolean {
  return (
    inner.x >= outer.x - tol &&
    inner.y >= outer.y - tol &&
    inner.x + inner.w <= outer.x + outer.w + tol &&
    inner.y + inner.h <= outer.y + outer.h + tol
  );
}

export function pointInBox(p: Pt, b: Box, tol = 0): boolean {
  return p.x >= b.x - tol && p.x <= b.x + b.w + tol && p.y >= b.y - tol && p.y <= b.y + b.h + tol;
}

export function boxCorners(b: Box): Pt[] {
  return [
    { x: b.x, y: b.y },
    { x: b.x + b.w, y: b.y },
    { x: b.x + b.w, y: b.y + b.h },
    { x: b.x, y: b.y + b.h },
  ];
}

export function fmtBox(b: Box): string {
  return `${b.x.toFixed(1)},${b.y.toFixed(1)} ${b.w.toFixed(1)}×${b.h.toFixed(1)}`;
}

// ── Segments ──

export function segLength(a: Pt, b: Pt): number {
  return Math.hypot(b.x - a.x, b.y - a.y);
}

export function distPointSeg(p: Pt, a: Pt, b: Pt): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const l2 = dx * dx + dy * dy;
  if (l2 < 1e-12) return Math.hypot(p.x - a.x, p.y - a.y);
  let t = ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

/**
 * Length of the part of segment a→b that lies inside box `r` (Liang–Barsky clipping), with the
 * clipped sub-segment. Zero when they do not intersect.
 */
export function clipSegToBox(a: Pt, b: Pt, r: Box): { len: number; p: Pt; q: Pt } {
  let t0 = 0;
  let t1 = 1;
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const checks: Array<[number, number]> = [
    [-dx, a.x - r.x],
    [dx, r.x + r.w - a.x],
    [-dy, a.y - r.y],
    [dy, r.y + r.h - a.y],
  ];
  for (const [p, q] of checks) {
    if (Math.abs(p) < 1e-12) {
      if (q < 0) return { len: 0, p: a, q: a };
    } else {
      const t = q / p;
      if (p < 0) {
        if (t > t1) return { len: 0, p: a, q: a };
        if (t > t0) t0 = t;
      } else {
        if (t < t0) return { len: 0, p: a, q: a };
        if (t < t1) t1 = t;
      }
    }
  }
  if (t1 < t0) return { len: 0, p: a, q: a };
  const p = { x: a.x + t0 * dx, y: a.y + t0 * dy };
  const q = { x: a.x + t1 * dx, y: a.y + t1 * dy };
  return { len: segLength(p, q), p, q };
}

/** Proper interior crossing of two segments (shared endpoints and collinear overlaps excluded). */
export function segmentsProperlyCross(a1: Pt, a2: Pt, b1: Pt, b2: Pt): boolean {
  const orient = (p: Pt, q: Pt, r: Pt) => (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x);
  const d1 = orient(a1, a2, b1);
  const d2 = orient(a1, a2, b2);
  const d3 = orient(b1, b2, a1);
  const d4 = orient(b1, b2, a2);
  return ((d1 > 1e-3 && d2 < -1e-3) || (d1 < -1e-3 && d2 > 1e-3)) && ((d3 > 1e-3 && d4 < -1e-3) || (d3 < -1e-3 && d4 > 1e-3));
}

/** Whether two segments touch or cross at all (including endpoints and collinear overlap). */
export function segmentsIntersect(a1: Pt, a2: Pt, b1: Pt, b2: Pt): boolean {
  if (segmentsProperlyCross(a1, a2, b1, b2)) return true;
  const eps = 1e-6;
  return (
    distPointSeg(a1, b1, b2) < eps ||
    distPointSeg(a2, b1, b2) < eps ||
    distPointSeg(b1, a1, a2) < eps ||
    distPointSeg(b2, a1, a2) < eps
  );
}

/**
 * Length over which two segments run along each other: they must be parallel (angle below ~3°)
 * and no farther apart than `maxGap`. Returns 0 otherwise.
 */
export function collinearOverlap(a1: Pt, a2: Pt, b1: Pt, b2: Pt, maxGap: number): number {
  const la = segLength(a1, a2);
  const lb = segLength(b1, b2);
  if (la < 1e-6 || lb < 1e-6) return 0;
  const ux = (a2.x - a1.x) / la;
  const uy = (a2.y - a1.y) / la;
  const vx = (b2.x - b1.x) / lb;
  const vy = (b2.y - b1.y) / lb;
  if (Math.abs(ux * vy - uy * vx) > 0.05) return 0;
  // perpendicular distance of b's endpoints from line a
  const perp = (p: Pt) => Math.abs((p.x - a1.x) * uy - (p.y - a1.y) * ux);
  if (perp(b1) > maxGap || perp(b2) > maxGap) return 0;
  const proj = (p: Pt) => (p.x - a1.x) * ux + (p.y - a1.y) * uy;
  const s0 = Math.min(proj(b1), proj(b2));
  const s1 = Math.max(proj(b1), proj(b2));
  return Math.max(0, Math.min(la, s1) - Math.max(0, s0));
}

// ── Polygons ──

export function pointInPolygon(p: Pt, poly: Pt[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i];
    const b = poly[j];
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

/** Distance from `p` to the outline of a polyline (closed when `closed`). */
export function distToOutline(p: Pt, pts: Pt[], closed: boolean): number {
  if (pts.length === 1) return Math.hypot(p.x - pts[0].x, p.y - pts[0].y);
  let best = Infinity;
  const n = closed ? pts.length : pts.length - 1;
  for (let i = 0; i < n; i++) {
    const d = distPointSeg(p, pts[i], pts[(i + 1) % pts.length]);
    if (d < best) best = d;
  }
  return best;
}

/** Whether any segment of the polyline passes through the interior of box `r`. */
export function polylineEntersBox(pts: Pt[], closed: boolean, r: Box): boolean {
  const n = closed ? pts.length : pts.length - 1;
  for (let i = 0; i < n; i++) {
    if (clipSegToBox(pts[i], pts[(i + 1) % pts.length], r).len > 0.01) return true;
  }
  return false;
}

/** Convex hull (Andrew's monotone chain). */
export function convexHull(points: Pt[]): Pt[] {
  const pts = [...points].sort((a, b) => a.x - b.x || a.y - b.y);
  if (pts.length <= 2) return pts;
  const cross = (o: Pt, a: Pt, b: Pt) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
  const lower: Pt[] = [];
  for (const p of pts) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) lower.pop();
    lower.push(p);
  }
  const upper: Pt[] = [];
  for (let i = pts.length - 1; i >= 0; i--) {
    const p = pts[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) upper.pop();
    upper.push(p);
  }
  upper.pop();
  lower.pop();
  return lower.concat(upper);
}

/** Separating-axis test between a convex polygon and a box (touching does not count). */
export function convexPolygonOverlapsBox(poly: Pt[], r: Box): boolean {
  if (poly.length === 0) return false;
  const rc = boxCorners(r);
  const axes: Pt[] = [
    { x: 1, y: 0 },
    { x: 0, y: 1 },
  ];
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    axes.push({ x: -(b.y - a.y), y: b.x - a.x });
  }
  for (const ax of axes) {
    const len = Math.hypot(ax.x, ax.y);
    if (len < 1e-9) continue;
    let p0 = Infinity;
    let p1 = -Infinity;
    for (const p of poly) {
      const v = (p.x * ax.x + p.y * ax.y) / len;
      p0 = Math.min(p0, v);
      p1 = Math.max(p1, v);
    }
    let r0 = Infinity;
    let r1 = -Infinity;
    for (const p of rc) {
      const v = (p.x * ax.x + p.y * ax.y) / len;
      r0 = Math.min(r0, v);
      r1 = Math.max(r1, v);
    }
    if (p1 <= r0 + 1e-6 || r1 <= p0 + 1e-6) return false;
  }
  return true;
}

/** Points of an ellipse outline (transformed later), `n` samples. */
export function ellipsePoints(cx: number, cy: number, rx: number, ry: number, n = 48): Pt[] {
  const pts: Pt[] = [];
  for (let k = 0; k < n; k++) {
    const t = (2 * Math.PI * k) / n;
    pts.push({ x: cx + rx * Math.cos(t), y: cy + ry * Math.sin(t) });
  }
  return pts;
}

/** Outline of a (rounded) rectangle. */
export function rectPoints(x: number, y: number, w: number, h: number, rx: number, ry: number): Pt[] {
  rx = Math.max(0, Math.min(rx, w / 2));
  ry = Math.max(0, Math.min(ry, h / 2));
  if (rx < 0.5 || ry < 0.5) {
    return [
      { x, y },
      { x: x + w, y },
      { x: x + w, y: y + h },
      { x, y: y + h },
    ];
  }
  const pts: Pt[] = [];
  const corner = (ccx: number, ccy: number, a0: number) => {
    for (let k = 0; k <= 4; k++) {
      const t = a0 + (Math.PI / 2) * (k / 4);
      pts.push({ x: ccx + rx * Math.cos(t), y: ccy + ry * Math.sin(t) });
    }
  };
  corner(x + w - rx, y + ry, -Math.PI / 2);
  corner(x + w - rx, y + h - ry, 0);
  corner(x + rx, y + h - ry, Math.PI / 2);
  corner(x + rx, y + ry, Math.PI);
  return pts;
}
