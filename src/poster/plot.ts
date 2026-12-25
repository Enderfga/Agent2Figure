import { measureTextWidth } from '../compiler/text-measure.js';
import type { PosterLeaf, PosterTypeStyle } from './schema.js';
import { plainPoster } from './text.js';

type LinesNode = Extract<PosterLeaf, { kind: 'lines' }>;

export interface PlacedPlot {
  /** The plotting area. */
  x: number;
  y: number;
  w: number;
  h: number;
  xTicks: Array<{ at: number; label: string }>;
  yTicks: Array<{ at: number; label: string }>;
  /** Name of each series at the end of its line, moved apart where they would touch. */
  names: Array<{ x: number; y: number; /** Height of the line's end, when the name stands at the edge. */ from?: number; label: string }>;
  px: (x: number) => number;
  py: (y: number) => number;
  /** Labels of the x axis or names that had no room. */
  crowded: string[];
  /** Middle of the x axis label, kept inside the block. */
  xLabelAt: number;
}

/** Round steps (1, 2, 5 times a power of ten) that cover a range in at most `most` ticks. */
export function niceTicks(lo: number, hi: number, most: number): number[] {
  const span = hi - lo;
  if (!(span > 0)) return [lo];
  const raw = span / Math.max(1, most - 1);
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 5, 10].map((m) => m * mag).find((s) => s >= raw * 0.999)!;
  const out: number[] = [];
  for (let i = Math.ceil(lo / step - 1e-9); i * step <= hi + step * 1e-9; i++) out.push(Number((i * step).toPrecision(12)));
  return out;
}

const tickText = (v: number): string => {
  const a = Math.abs(v);
  const f = (d: number, unit: string) => `${Number((v / d).toPrecision(4))}${unit}`;
  return a >= 1e9 ? f(1e9, 'B') : a >= 1e6 ? f(1e6, 'M') : a >= 1e4 ? f(1e3, 'k') : String(Number(v.toPrecision(6))).replace('-', '\u2212');
};

/** Numbers along an axis: short (1.2M) where that says each one exactly, else written out for all. */
function axisLabels(at: number[]): string[] {
  const step = Math.min(...at.slice(1).map((v, i) => Math.abs(v - at[i])), Infinity);
  const short = at.map(tickText);
  const read = (t: string) => parseFloat(t.replace('\u2212', '-')) * (/B$/.test(t) ? 1e9 : /M$/.test(t) ? 1e6 : /k$/.test(t) ? 1e3 : 1);
  const slack = Number.isFinite(step) ? step * 0.01 : Infinity;
  if (short.every((t, i) => Math.abs(read(t) - at[i]) <= slack)) return short;
  return at.map((v) => v.toLocaleString('en-US', { maximumFractionDigits: 10 }).replace('-', '\u2212'));
}

/** Height the parts around the plotting area take: axis numbers and names. */
export function plotChrome(n: LinesNode, st: PosterTypeStyle): { top: number; bottom: number } {
  return { top: st.pt * (n.yLabel ? 1.45 : 0.45), bottom: st.pt * (n.xLabel ? 2.6 : 1.4) };
}

export function layoutPlot(n: LinesNode, st: PosterTypeStyle, r: { x: number; y: number; w: number; h: number }): PlacedPlot {
  const width = (t: string, bold = false) => measureTextWidth(t, st.pt, { bold: bold || st.bold });
  const xs = n.series.flatMap((s) => s.points.map((p) => p[0]));
  const lows = n.series.flatMap((s) => s.points.map((p, i) => p[1] - (s.error?.[i] ?? 0)));
  const highs = n.series.flatMap((s) => s.points.map((p, i) => p[1] + (s.error?.[i] ?? 0)));
  let [x0, x1] = n.xRange ?? [Math.min(...xs), Math.max(...xs)];
  if (x0 === x1) [x0, x1] = n.logX ? [x0 / 10, x1 * 10] : [x0 - 1, x1 + 1];
  const chrome = plotChrome(n, st);
  const h = Math.max(1, r.h - chrome.top - chrome.bottom);
  const most = Math.max(3, Math.min(7, Math.floor(h / (st.pt * 2.1)) + 1));
  let [y0, y1] = n.yRange ?? [Math.min(...lows), Math.max(...highs)];
  if (!n.yRange) {
    if (y0 === y1) [y0, y1] = y0 === 0 ? [0, 1] : [y0 - Math.abs(y0) * 0.1, y1 + Math.abs(y1) * 0.1];
    // Near zero, start there; elsewhere end on round values just outside the data
    if (y0 > 0 && y0 < 0.35 * y1) y0 = 0;
    const t = niceTicks(y0, y1, most);
    const step = t.length > 1 ? t[1] - t[0] : y1 - y0;
    y0 = Math.floor(y0 / step + 1e-9) * step;
    y1 = Math.ceil(y1 / step - 1e-9) * step;
  }
  const marks = niceTicks(y0, y1, most);
  const digits = Math.max(0, ...marks.map((v) => (String(Number(v.toPrecision(6))).split('.')[1] ?? '').length));
  const long = axisLabels(marks);
  const small = marks.every((v) => Math.abs(v) < 1e4);
  const yTicks = marks.map((at, i) => ({ at, label: digits > 0 && small ? at.toFixed(digits).replace('-', '\u2212') : long[i] }));
  const left = Math.max(...yTicks.map((t) => width(t.label))) + st.pt * 0.45;
  const nameW = Math.max(...n.series.map((s) => width(plainPoster(s.name), true)));
  const right = nameW + st.pt * 0.55;
  const area = { x: r.x + left, y: r.y + chrome.top, w: Math.max(1, r.w - left - right), h };
  const u = (v: number) => (n.logX ? Math.log10(Math.max(v, 1e-300)) : v);
  const px = (v: number) => area.x + ((u(v) - u(x0)) / (u(x1) - u(x0))) * area.w;
  const py = (v: number) => area.y + area.h - ((v - y0) / (y1 - y0)) * area.h;

  let ticks: Array<{ at: number; label: string }>;
  if (n.xTicks) ticks = n.xTicks.map((t) => ({ at: t.at, label: plainPoster(t.label) }));
  else if (n.logX) {
    ticks = [];
    for (let e = Math.ceil(Math.log10(Math.max(x0, 1e-300)) - 1e-9); 10 ** e <= x1 * 1.0001; e++) ticks.push({ at: 10 ** e, label: e >= 0 && e < 4 ? String(10 ** e) : `10^{${e}}` });
    if (ticks.length < 2) {
      const own = [...new Set(xs)].sort((a, b) => a - b);
      const text = axisLabels(own);
      ticks = own.map((at, i) => ({ at, label: text[i] }));
    }
  } else {
    // Few distinct x values are the ones measured: label those
    const distinct = [...new Set(xs)].sort((a, b) => a - b);
    const values = distinct.length <= 6 ? distinct : niceTicks(x0, x1, Math.max(3, Math.min(8, Math.floor(area.w / (st.pt * 3.2)))));
    const text = axisLabels(values);
    ticks = values.map((at, i) => ({ at, label: text[i] }));
  }
  ticks = ticks.filter((t) => px(t.at) >= area.x - 1 && px(t.at) <= area.x + area.w + 1);
  const crowded: string[] = [];
  let last = -Infinity;
  ticks = ticks.filter((t) => {
    const half = width(t.label) / 2;
    if (px(t.at) - half < last + st.pt * 0.3) {
      if (n.xTicks) crowded.push(t.label);
      return false;
    }
    last = px(t.at) + half;
    return true;
  });

  // Names stand at the last point of their line, moved apart from top to bottom, then up from the floor
  const gap = st.pt * 1.12;
  const edge = area.x + area.w;
  const all = n.series.map((s, i) => {
    const end = s.points.reduce((a, b) => (b[0] >= a[0] ? b : a));
    return { i, x: px(end[0]), from: py(end[1]), y: py(end[1]), label: plainPoster(s.name) };
  });
  // A line that stops short of the edge has its name beside its last point
  const names = all.filter((m) => m.x > edge - st.pt * 1.2);
  const inside = all.filter((m) => !names.includes(m)).map((m) => ({ i: m.i, x: m.x + st.pt * 0.4, y: m.y, label: m.label }));
  const floor = area.y + area.h + st.pt * 0.3;
  const spread = (list: Array<{ y: number; label: string }>) => {
    list.sort((a, b) => a.y - b.y);
    for (let k = 1; k < list.length; k++) list[k].y = Math.max(list[k].y, list[k - 1].y + gap);
    if (list.length && list[list.length - 1].y > floor) list[list.length - 1].y = floor;
    for (let k = list.length - 2; k >= 0; k--) list[k].y = Math.min(list[k].y, list[k + 1].y - gap);
    if (list.length && list[0].y < r.y) crowded.push(list[0].label);
  };
  spread(names);
  // Names inside the plot are moved apart among those that stand over or under one another
  const rest = [...inside].sort((a, b) => a.x - b.x);
  while (rest.length) {
    const group = [rest.shift()!];
    let end = group[0].x + width(group[0].label, true);
    while (rest.length && rest[0].x < end) {
      const m = rest.shift()!;
      end = Math.max(end, m.x + width(m.label, true));
      group.push(m);
    }
    if (group.length > 1) spread(group);
  }
  // The labels of the axes have the width of the whole block
  for (const t of [n.xLabel, n.yLabel]) if (t && width(plainPoster(t)) > r.w) crowded.push(plainPoster(t));
  const half = n.xLabel ? width(plainPoster(n.xLabel)) / 2 : 0;
  const xLabelAt = Math.max(r.x + half, Math.min(r.x + r.w - half, area.x + area.w / 2));
  const placed = [...names.map((m) => ({ i: m.i, x: edge + st.pt * 0.45, y: m.y, from: m.from, label: m.label })), ...inside].sort((a, b) => a.i - b.i);
  return { ...area, xTicks: ticks, yTicks, names: placed.map(({ i: _i, ...m }) => m), px, py, crowded, xLabelAt };
}
