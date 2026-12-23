/**
 * SVG path data as TikZ paths. Curves stay curves (the auditor's parsePathD flattens them), and every
 * transform is applied to the points, so the TikZ source holds plain coordinates of the figure.
 */

import { type Mat, type Pt, apply } from '../../audit/svg-geometry.js';
import { num } from './tex.js';

export type Segment =
  | { op: 'M' | 'L'; p: Pt }
  | { op: 'C'; c1: Pt; c2: Pt; p: Pt }
  | { op: 'Z' };

const ARGS: Record<string, number> = { M: 2, L: 2, H: 1, V: 1, C: 6, S: 4, Q: 4, T: 2, A: 7, Z: 0 };
const NUMBER = /[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/y;

/** The numbers of one path command. Arc flags are single digits that may touch what follows (`a5 5 0 016 6`). */
function readArgs(s: string, arc: boolean): number[] {
  const out: number[] = [];
  for (let i = 0; i < s.length; ) {
    if (/[\s,]/.test(s[i])) {
      i++;
      continue;
    }
    if (arc && (out.length % 7 === 3 || out.length % 7 === 4)) {
      if (s[i] !== '0' && s[i] !== '1') throw new Error(`bad arc flag in path data "${s}"`);
      out.push(Number(s[i++]));
      continue;
    }
    NUMBER.lastIndex = i;
    const m = NUMBER.exec(s);
    if (!m) throw new Error(`bad number in path data "${s}"`);
    out.push(parseFloat(m[0]));
    i = NUMBER.lastIndex;
  }
  return out;
}

/** Path data as absolute moves, lines and cubic curves. Throws on data no SVG renderer would draw whole. */
export function parsePath(d: string): Segment[] {
  const out: Segment[] = [];
  let cur: Pt = { x: 0, y: 0 };
  let start: Pt = cur;
  // Last control point, for the smooth commands S and T
  let cubic: Pt | null = null;
  let quad: Pt | null = null;
  if (/[^\s,\d.eE+\-MmLlHhVvCcSsQqTtAaZz]/.test(d)) throw new Error(`unknown command in path data "${d.slice(0, 40)}"`);
  for (const [, letter, rest] of d.matchAll(/([MmLlHhVvCcSsQqTtAaZz])([^MmLlHhVvCcSsQqTtAaZz]*)/g)) {
    const rel = letter !== letter.toUpperCase();
    let cmd = letter.toUpperCase();
    const n = ARGS[cmd];
    const args = readArgs(rest, cmd === 'A');
    if (n === 0 ? args.length > 0 : args.length === 0 || args.length % n !== 0) {
      throw new Error(`wrong number of values for "${letter}" in path data`);
    }
    for (let k = 0; k === 0 || k < args.length; k += n) {
      const a = args.slice(k, k + n);
      const from = cur;
      const at = (i: number): Pt => (rel ? { x: from.x + a[i], y: from.y + a[i + 1] } : { x: a[i], y: a[i + 1] });
      const mirror = (c: Pt | null): Pt => (c ? { x: 2 * from.x - c.x, y: 2 * from.y - c.y } : from);
      let nextCubic: Pt | null = null;
      let nextQuad: Pt | null = null;
      const quadTo = (q: Pt, p: Pt) => {
        out.push({ op: 'C', c1: lerp(from, q, 2 / 3), c2: lerp(p, q, 2 / 3), p });
        nextQuad = q;
        cur = p;
      };
      switch (cmd) {
        case 'M':
          cur = at(0);
          start = cur;
          out.push({ op: 'M', p: cur });
          cmd = 'L'; // further pairs after a move are lines
          break;
        case 'L':
          cur = at(0);
          out.push({ op: 'L', p: cur });
          break;
        case 'H':
          cur = { x: rel ? from.x + a[0] : a[0], y: from.y };
          out.push({ op: 'L', p: cur });
          break;
        case 'V':
          cur = { x: from.x, y: rel ? from.y + a[0] : a[0] };
          out.push({ op: 'L', p: cur });
          break;
        case 'C':
        case 'S': {
          const i = cmd === 'C' ? 2 : 0;
          const c1 = cmd === 'C' ? at(0) : mirror(cubic);
          const c2 = at(i);
          cur = at(i + 2);
          out.push({ op: 'C', c1, c2, p: cur });
          nextCubic = c2;
          break;
        }
        case 'Q':
          quadTo(at(0), at(2));
          break;
        case 'T':
          quadTo(mirror(quad), at(0));
          break;
        case 'A': {
          const p = at(5);
          out.push(...arcToCubics(from, p, a[0], a[1], a[2], a[3] === 1, a[4] === 1));
          cur = p;
          break;
        }
        default:
          out.push({ op: 'Z' });
          cur = start;
      }
      cubic = nextCubic;
      quad = nextQuad;
      if (n === 0) break;
    }
  }
  return out;
}

const lerp = (a: Pt, b: Pt, t: number): Pt => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });

/** An elliptical arc as cubic curves of at most a quarter turn (SVG 1.1, appendix F.6). */
function arcToCubics(from: Pt, to: Pt, rx0: number, ry0: number, rotation: number, large: boolean, sweep: boolean): Segment[] {
  let rx = Math.abs(rx0);
  let ry = Math.abs(ry0);
  if (from.x === to.x && from.y === to.y) return [];
  if (rx === 0 || ry === 0) return [{ op: 'L', p: to }];
  const phi = (rotation * Math.PI) / 180;
  const cos = Math.cos(phi);
  const sin = Math.sin(phi);
  const dx = (from.x - to.x) / 2;
  const dy = (from.y - to.y) / 2;
  const x1 = cos * dx + sin * dy;
  const y1 = -sin * dx + cos * dy;
  const grow = Math.sqrt((x1 * x1) / (rx * rx) + (y1 * y1) / (ry * ry));
  if (grow > 1) {
    rx *= grow;
    ry *= grow;
  }
  const den = rx * rx * y1 * y1 + ry * ry * x1 * x1;
  const k = (large === sweep ? -1 : 1) * Math.sqrt(Math.max(0, (rx * rx * ry * ry - den) / den));
  const cxp = (k * rx * y1) / ry;
  const cyp = (-k * ry * x1) / rx;
  const a0 = Math.atan2((y1 - cyp) / ry, (x1 - cxp) / rx);
  let sweepAngle = Math.atan2((-y1 - cyp) / ry, (-x1 - cxp) / rx) - a0;
  if (sweep && sweepAngle < 0) sweepAngle += 2 * Math.PI;
  if (!sweep && sweepAngle > 0) sweepAngle -= 2 * Math.PI;
  const cx = cos * cxp - sin * cyp + (from.x + to.x) / 2;
  const cy = sin * cxp + cos * cyp + (from.y + to.y) / 2;
  const at = (ux: number, uy: number): Pt => ({ x: cx + cos * rx * ux - sin * ry * uy, y: cy + sin * rx * ux + cos * ry * uy });
  const n = Math.max(1, Math.ceil(Math.abs(sweepAngle) / (Math.PI / 2) - 1e-6));
  const step = sweepAngle / n;
  const t = (4 / 3) * Math.tan(step / 4);
  const out: Segment[] = [];
  for (let i = 0; i < n; i++) {
    const a = a0 + i * step;
    const b = a + step;
    out.push({
      op: 'C',
      c1: at(Math.cos(a) - t * Math.sin(a), Math.sin(a) + t * Math.cos(a)),
      c2: at(Math.cos(b) + t * Math.sin(b), Math.sin(b) - t * Math.cos(b)),
      p: i === n - 1 ? to : at(Math.cos(b), Math.sin(b)),
    });
  }
  return out;
}

export function transformPath(segs: Segment[], m: Mat): Segment[] {
  return segs.map((s) => {
    if (s.op === 'Z') return s;
    if (s.op === 'C') return { op: 'C', c1: apply(m, s.c1), c2: apply(m, s.c2), p: apply(m, s.p) };
    return { op: s.op, p: apply(m, s.p) };
  });
}

/** A path as polylines, one for each piece; curves in 32 steps. */
export function flattenPath(segs: Segment[]): Pt[][] {
  const out: Pt[][] = [];
  let line: Pt[] = [];
  for (const s of segs) {
    if (s.op === 'M') out.push((line = [s.p]));
    else if (s.op === 'Z') {
      const start = line[0];
      line.push(start);
      out.push((line = [start]));
    } else {
      if (s.op === 'C') {
        const from = line[line.length - 1];
        for (let i = 1; i < 32; i++) {
          const t = i / 32;
          const [a, b, c, d] = [(1 - t) ** 3, 3 * t * (1 - t) ** 2, 3 * t * t * (1 - t), t ** 3];
          line.push({ x: a * from.x + b * s.c1.x + c * s.c2.x + d * s.p.x, y: a * from.y + b * s.c1.y + c * s.c2.y + d * s.p.y });
        }
      }
      line.push(s.p);
    }
  }
  return out.filter((l) => l.length > 1);
}

/** Corners of the box a path fills, curves included. */
export function pathBounds(segs: Segment[]): [Pt, Pt] {
  const pts = flattenPath(segs).flat();
  const xs = pts.map((p) => p.x);
  const ys = pts.map((p) => p.y);
  return [{ x: Math.min(...xs), y: Math.min(...ys) }, { x: Math.max(...xs), y: Math.max(...ys) }];
}

export const coord = (p: Pt) => `(${num(p.x)},${num(p.y)})`;

/** Segments in TikZ syntax, without the final semicolon. */
export function tikzPath(segs: Segment[]): string {
  return segs
    .map((s) => {
      switch (s.op) {
        case 'M':
          return coord(s.p);
        case 'L':
          return `-- ${coord(s.p)}`;
        case 'C':
          return `.. controls ${coord(s.c1)} and ${coord(s.c2)} .. ${coord(s.p)}`;
        default:
          return '-- cycle';
      }
    })
    .join(' ');
}
