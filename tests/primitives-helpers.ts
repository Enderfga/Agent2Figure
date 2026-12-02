/**
 * Test helpers for primitive geometry: compile a spec, split the SVG into leaf groups and estimate
 * the bounding box of every mark a leaf draws, independently of the compiler's own rects.
 */
import fs from 'node:fs';
import path from 'node:path';
import { compileFigureSpec, measureTextWidth } from '../src/index.js';

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Mark {
  tag: string;
  cls: string;
  box: Box;
  text?: string;
  attrs: string;
}

export interface LeafGroup {
  id: string;
  kind: string;
  ink: Box;
  body: string;
  marks: Mark[];
}

export const ROOT = path.resolve(import.meta.dirname, '..');

export function compileOk(raw: unknown) {
  const res = compileFigureSpec(raw);
  if (!res.ok) throw new Error(`spec failed validation: ${res.validation.errors.join('; ')}`);
  return res;
}

export function readSpec(rel: string): unknown {
  return JSON.parse(fs.readFileSync(path.join(ROOT, rel), 'utf-8'));
}

/** Every example and fixture FigureSpec (data chart specs for `a2f chart` have no root and are skipped). */
export function allSpecPaths(): string[] {
  const out: string[] = [];
  for (const dir of ['examples', 'tests/fixtures']) {
    for (const f of fs.readdirSync(path.join(ROOT, dir)).sort()) {
      if (!f.endsWith('.json')) continue;
      const raw = JSON.parse(fs.readFileSync(path.join(ROOT, dir, f), 'utf-8')) as Record<string, unknown>;
      if ('root' in raw) out.push(`${dir}/${f}`);
    }
  }
  return out;
}

function attr(tag: string, name: string): string | undefined {
  const m = new RegExp(`\\s${name}="([^"]*)"`).exec(tag);
  return m ? m[1] : undefined;
}

function num(tag: string, name: string, dflt = 0): number {
  const v = attr(tag, name);
  return v === undefined ? dflt : parseFloat(v);
}

function decode(s: string): string {
  return s
    .replace(/<[^>]+>/g, '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&');
}

/** Points along a path: its vertices, and its Bezier segments sampled (so the box is the curve's own extent). */
function pathPoints(d: string): Array<[number, number]> {
  const tokens = d.match(/[MLHVCQAZmlhvcqaz]|-?\d*\.?\d+(?:e-?\d+)?/g) ?? [];
  const pts: Array<[number, number]> = [];
  let cmd = 'M';
  let cx = 0;
  let cy = 0;
  let i = 0;
  const next = () => parseFloat(tokens[i++]);
  while (i < tokens.length) {
    if (/[A-Za-z]/.test(tokens[i])) {
      cmd = tokens[i++];
      if (cmd === 'Z' || cmd === 'z') continue;
    }
    if (cmd === 'H') {
      cx = next();
    } else if (cmd === 'V') {
      cy = next();
    } else if (cmd === 'A') {
      for (let k = 0; k < 5; k++) next();
      cx = next();
      cy = next();
    } else if (cmd === 'C' || cmd === 'Q') {
      const ctrl: Array<[number, number]> = [[cx, cy]];
      for (let k = 0; k < (cmd === 'C' ? 3 : 2); k++) ctrl.push([next(), next()]);
      for (let s = 1; s <= 24; s++) pts.push(bezierAt(ctrl, s / 24));
      [cx, cy] = ctrl[ctrl.length - 1];
      continue;
    } else {
      cx = next();
      cy = next();
    }
    pts.push([cx, cy]);
  }
  return pts;
}

/** Point at parameter t on a Bezier curve given by its control points (de Casteljau). */
function bezierAt(ctrl: Array<[number, number]>, t: number): [number, number] {
  let p = ctrl;
  while (p.length > 1) p = p.slice(1).map((q, k) => [p[k][0] + (q[0] - p[k][0]) * t, p[k][1] + (q[1] - p[k][1]) * t] as [number, number]);
  return p[0];
}

function boxOf(points: Array<[number, number]>, pad = 0): Box {
  const xs = points.map((p) => p[0]);
  const ys = points.map((p) => p[1]);
  const x0 = Math.min(...xs) - pad;
  const y0 = Math.min(...ys) - pad;
  return { x: x0, y: y0, w: Math.max(...xs) + pad - x0, h: Math.max(...ys) + pad - y0 };
}

/**
 * Typeset TeX groups (`<g class="a2f-math">`) of a body: each becomes one mark with the box its
 * `data-a2f-bbox` records (its glyph paths are in scaled local units), and is cut out of the body.
 */
function extractMath(body: string): { rest: string; marks: Mark[] } {
  const marks: Mark[] = [];
  let rest = '';
  let at = 0;
  const startRe = /<g class="a2f-math"([^>]*)>/g;
  let m: RegExpExecArray | null;
  while ((m = startRe.exec(body)) !== null) {
    let depth = 1;
    const tagRe = /<g\b[^>]*?(\/?)>|<\/g>/g;
    tagRe.lastIndex = m.index + m[0].length;
    let end = body.length;
    let t: RegExpExecArray | null;
    while ((t = tagRe.exec(body)) !== null) {
      if (t[0] === '</g>') depth--;
      else if (t[1] !== '/') depth++;
      if (depth === 0) {
        end = t.index + t[0].length;
        break;
      }
    }
    const [x, y, w, h] = (attr(m[1], 'data-a2f-bbox') ?? '0 0 0 0').split(' ').map(Number);
    marks.push({ tag: 'math', cls: 'a2f-math', box: { x, y, w, h }, text: decode(attr(m[1], 'data-a2f-tex') ?? ''), attrs: m[1] });
    rest += body.slice(at, m.index);
    at = end;
    startRe.lastIndex = end;
  }
  return { rest: rest + body.slice(at), marks };
}

/** Marks of one leaf group body with estimated boxes (text measured with the bundled font). */
export function parseMarks(fullBody: string): Mark[] {
  const { rest: body, marks } = extractMath(fullBody);
  const re = /<text\b([^>]*)>([\s\S]*?)<\/text>|<(rect|circle|ellipse|line|polygon|path|image)\b([^>]*?)\/?>/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(body)) !== null) {
    const tag = m[3] ?? 'text';
    const attrs = m[3] ? m[4] : m[1];
    const inner = m[3] ? undefined : m[2];
    const sw = num(attrs, 'stroke-width', 0) / 2;
    const cls = attr(attrs, 'class') ?? '';
    let box: Box | null = null;
    if (tag === 'rect' || tag === 'image') {
      box = { x: num(attrs, 'x') - sw, y: num(attrs, 'y') - sw, w: num(attrs, 'width') + 2 * sw, h: num(attrs, 'height') + 2 * sw };
    } else if (tag === 'circle') {
      const r = num(attrs, 'r') + sw;
      box = { x: num(attrs, 'cx') - r, y: num(attrs, 'cy') - r, w: 2 * r, h: 2 * r };
    } else if (tag === 'ellipse') {
      const rx = num(attrs, 'rx') + sw;
      const ry = num(attrs, 'ry') + sw;
      box = { x: num(attrs, 'cx') - rx, y: num(attrs, 'cy') - ry, w: 2 * rx, h: 2 * ry };
    } else if (tag === 'line') {
      box = boxOf([[num(attrs, 'x1'), num(attrs, 'y1')], [num(attrs, 'x2'), num(attrs, 'y2')]], sw);
    } else if (tag === 'polygon') {
      const pts = (attr(attrs, 'points') ?? '').trim().split(/\s+/).map((p) => p.split(',').map(Number) as [number, number]);
      box = boxOf(pts, sw);
    } else if (tag === 'path') {
      const pts = pathPoints(attr(attrs, 'd') ?? '');
      if (pts.length > 0) box = boxOf(pts, sw);
    } else if (tag === 'text') {
      const text = decode(inner ?? '');
      const fs = num(attrs, 'font-size', 16);
      const bold = Number(attr(attrs, 'font-weight') ?? 400) >= 600;
      const mono = (attr(attrs, 'class') ?? '').includes('mono');
      const w = measureTextWidth(text, fs, { bold, mono });
      const anchor = attr(attrs, 'text-anchor') ?? 'start';
      const x = num(attrs, 'x');
      const x0 = anchor === 'middle' ? x - w / 2 : anchor === 'end' ? x - w : x;
      box = { x: x0, y: num(attrs, 'y') - 0.74 * fs, w, h: 0.96 * fs };
      marks.push({ tag, cls, box, text, attrs });
      continue;
    }
    if (box) marks.push({ tag, cls, box, attrs });
  }
  return marks;
}

/** The leaf groups of an emitted SVG, with their `data-a2f-ink` and parsed marks. */
export function leafGroups(svg: string): LeafGroup[] {
  const out: LeafGroup[] = [];
  const startRe = /<g class="a2f-node[^"]*"([^>]*)>/g;
  let m: RegExpExecArray | null;
  while ((m = startRe.exec(svg)) !== null) {
    // Find the matching </g>, counting nested groups
    let depth = 1;
    const tagRe = /<g\b[^>]*?(\/?)>|<\/g>/g;
    tagRe.lastIndex = m.index + m[0].length;
    let end = -1;
    let t: RegExpExecArray | null;
    while ((t = tagRe.exec(svg)) !== null) {
      if (t[0] === '</g>') depth--;
      else if (t[1] !== '/') depth++;
      if (depth === 0) {
        end = t.index;
        break;
      }
    }
    const attrs = m[1];
    const body = svg.slice(m.index + m[0].length, end);
    const ink = (attr(attrs, 'data-a2f-ink') ?? '0 0 0 0').split(' ').map(Number);
    out.push({
      id: attr(attrs, 'data-a2f-id') ?? '',
      kind: attr(attrs, 'data-a2f-kind') ?? '',
      ink: { x: ink[0], y: ink[1], w: ink[2], h: ink[3] },
      body,
      marks: parseMarks(body),
    });
  }
  return out;
}

export function inside(inner: Box, outer: Box, tol = 0): boolean {
  return (
    inner.x >= outer.x - tol &&
    inner.y >= outer.y - tol &&
    inner.x + inner.w <= outer.x + outer.w + tol &&
    inner.y + inner.h <= outer.y + outer.h + tol
  );
}

export function intersects(a: Box, b: Box, tol = 0): boolean {
  return a.x < b.x + b.w - tol && b.x < a.x + a.w - tol && a.y < b.y + b.h - tol && b.y < a.y + a.h - tol;
}

/** A minimal valid spec around a root node. */
export function spec(
  root: unknown,
  opts: { edges?: unknown[]; legend?: unknown; meta?: Record<string, unknown> } = {},
): Record<string, unknown> {
  return {
    version: '1.0',
    meta: { claim: 'test', ...(opts.meta ?? {}) },
    root,
    edges: opts.edges ?? [],
    ...(opts.legend !== undefined ? { legend: opts.legend } : {}),
  };
}
