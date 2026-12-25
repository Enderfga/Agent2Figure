import type { Rect } from '../compiler/layout.js';
import { measureTextWidth } from '../compiler/text-measure.js';
import { POSTER_TYPE, type PosterCol, type PosterLeaf, type PosterNode, type PosterRow, type PosterSpec, type PosterTypeStyle } from './schema.js';
import type { PosterArt } from './sources.js';
import { type PlacedPlot, layoutPlot, plotChrome } from './plot.js';
import { type Paragraph, hasStrong, plainPoster, setParagraph } from './text.js';

/** The page is laid out in points, so a font size is what prints. */
export const PT_PER_MM = 72 / 25.4;

type Leaf<K extends PosterLeaf['kind']> = Extract<PosterLeaf, { kind: K }>;

export interface PlacedTable {
  columns: Array<{ x: number; w: number }>;
  rows: Array<{ y: number; h: number; cells: Paragraph[] }>;
  groupsH: number;
}

export interface PlacedBars {
  labelW: number;
  valueW: number;
  barH: number;
  rowH: number;
  legendH: number;
  legend: Array<{ x: number; y: number }>;
  max: number;
}

export interface Placed {
  path: string;
  node: PosterNode;
  rect: Rect;
  /** Color text inherits here, and the fill it sits on. */
  ink: string;
  ground: string;
  style?: PosterTypeStyle;
  para?: Paragraph;
  indent?: number;
  bullets?: { indent: number; items: Array<{ y: number; para: Paragraph }> };
  art?: { rect: Rect; art: PosterArt; mat?: Rect };
  table?: PlacedTable;
  bars?: PlacedBars;
  plot?: PlacedPlot;
}

export interface PosterProblem {
  code: string;
  severity: 'hard' | 'warn';
  path: string;
  message: string;
  hint?: string;
}

export interface PosterLayout {
  width: number;
  height: number;
  placed: Placed[];
  problems: PosterProblem[];
}

/**
 * Heights a node can take: `min` with its figures at their smallest, `max` with them at full size,
 * and `loose` with the space between blocks opened as well. Text does not stretch.
 */
interface Range {
  min: number;
  max: number;
  loose: number;
}

/**
 * How far gaps may open to fill a page, as a multiple of the set gap. Gaps between sections open
 * well before the ones inside a section, so a heading stays with its text.
 */
const GAP_STRETCH = { page: 1.9, section: 1.15 };
const LIST_GAP = 0.42;
const FIG_CAPTION_GAP = 0.45;
const CELL_PAD_Y = 0.36;
const CELL_PAD_X = 0.45;
const BAR_ROW_GAP = 0.8;

export function resolveColor(spec: PosterSpec, colors: Record<string, string>, ref: string | undefined, fallback: string): string {
  if (!ref) return fallback;
  return /^#[0-9A-Fa-f]{6}$/.test(ref) ? ref : (colors[ref] ?? fallback);
}

export function solvePoster(spec: PosterSpec, colors: Record<string, string>, arts: Map<PosterNode, PosterArt>): PosterLayout {
  const problems: PosterProblem[] = [];
  const placed: Placed[] = [];
  const mm = (v: number) => v * PT_PER_MM;
  const color = (ref: string | undefined, fallback: string) => resolveColor(spec, colors, ref, fallback);
  const styleOf = (name: string | undefined, fallback: string): PosterTypeStyle =>
    spec.type[name ?? fallback] ?? POSTER_TYPE[name ?? fallback] ?? spec.type[fallback] ?? POSTER_TYPE[fallback];
  const gapOf = (n: PosterRow | PosterCol) => mm(n.gapMm ?? spec.page.gapMm);
  const padOf = (n: PosterCol): { t: number; r: number; b: number; l: number } => {
    const p = n.padMm ?? 0;
    const [t, r, b, l] = Array.isArray(p) ? (p.length === 4 ? p : [p[0], p[1], p[0], p[1]]) : [p, p, p, p];
    return { t: mm(t), r: mm(r), b: mm(b), l: mm(l) };
  };

  /** The nearest heading above a node, so a message can be found on the page. */
  const under = (n: PosterNode): string => {
    if (n.id) return ` ("${n.id}")`;
    const first = (c: PosterNode): string | undefined =>
      c.kind === 'heading' ? c.text : c.kind === 'text' ? c.text.slice(0, 40) : c.kind === 'col' || c.kind === 'row' ? c.children.map(first).find(Boolean) : undefined;
    const t = first(n);
    return t ? ` (under "${plainPoster(t)}")` : '';
  };
  const hasFigure = (n: PosterNode): boolean => n.kind === 'figure' || n.kind === 'bars' || n.kind === 'lines' || ((n.kind === 'col' || n.kind === 'row') && n.children.some(hasFigure));

  // ── measuring ──
  const pageCols = new Set<PosterNode>();
  const findPage = (n: PosterNode): void => {
    if (n.kind !== 'col' && n.kind !== 'row') return;
    // A column that only holds other blocks separates sections; one with text of its own is a section
    if (n.kind === 'col' && !n.children.some((c) => c.kind === 'heading') && n.children.filter((c) => c.kind === 'col' || c.kind === 'row').length > n.children.length / 2) pageCols.add(n);
    n.children.forEach(findPage);
  };
  findPage(spec.root);
  const stretchOf = (n: PosterCol) => (pageCols.has(n) ? GAP_STRETCH.page : GAP_STRETCH.section);
  const paras = new Map<string, Paragraph>();
  const ids = new Map<object, number>();
  const idOf = (n: object) => ids.get(n) ?? (ids.set(n, ids.size), ids.size - 1);
  const para = (text: string, w: number, st: PosterTypeStyle) => {
    const key = `${w.toFixed(2)}|${JSON.stringify(st)}|${text}`;
    let p = paras.get(key);
    if (!p) paras.set(key, (p = setParagraph(text, w, st)));
    return p;
  };

  /** A heading: its text after the disc of its number, over an optional rule. */
  function headingOf(n: Leaf<'heading'>, w: number) {
    const st = styleOf(n.style, 'heading');
    const indent = n.number ? st.pt * 1.02 : 0;
    const p = para(n.text, w - indent, st);
    return { st, indent, p, height: p.height + (n.rule ? st.pt * 0.2 : 0) };
  }

  function listOf(n: Leaf<'bullets'>, w: number) {
    const st = styleOf(n.style, 'body');
    const indent = st.pt * (n.marker === 'number' ? 1.15 : 0.85);
    let y = 0;
    const items = n.items.map((t) => {
      const p = para(t, w - indent, st);
      const at = y;
      y += p.height + st.pt * LIST_GAP;
      return { y: at, para: p };
    });
    return { indent, items, height: y - st.pt * LIST_GAP };
  }

  function tableOf(n: Leaf<'table'>, w: number) {
    const st = styleOf(n.style, 'body');
    const cols = n.columns.length;
    const grid = [n.columns, ...n.rows];
    const natural = (c: number, words: boolean) =>
      Math.max(
        ...grid.map((r, ri) => {
          const text = r[c] ?? '';
          const parts = words ? text.split(/\s+/) : text.split('\n');
          return Math.max(...parts.map((t) => measureTextWidth(plainPoster(t), st.pt, { bold: ri === 0 || hasStrong(text) || st.bold })));
        }),
      ) + 2 * CELL_PAD_X * st.pt;
    const want = n.columns.map((_, c) => natural(c, false));
    const need = n.columns.map((_, c) => natural(c, true));
    const sum = (a: number[]) => a.reduce((x, y) => x + y, 0);
    let widths: number[];
    if (sum(want) <= w) {
      // Spare width goes between the columns, not into the first one
      const extra = (w - sum(want)) / cols;
      widths = want.map((x) => x + extra);
    } else {
      const room = Math.max(0, w - sum(need));
      const wish = sum(want) - sum(need);
      widths = need.map((x, c) => x + (wish > 0 ? (room * (want[c] - need[c])) / wish : 0));
    }
    let x = 0;
    const columns = widths.map((cw) => {
      const at = x;
      x += cw;
      return { x: at, w: cw };
    });
    const groupsH = n.groups?.length ? st.pt * 1.5 : 0;
    let y = groupsH;
    const rows = grid.map((r, ri) => {
      const cells = n.columns.map((_, c) =>
        para(r[c] || ' ', Math.max(1, widths[c] - 2 * CELL_PAD_X * st.pt + 0.5), { ...st, bold: ri === 0 || st.bold, lineHeight: 1.12 }),
      );
      const h = Math.max(...cells.map((p) => p.height)) + 2 * CELL_PAD_Y * st.pt;
      const at = y;
      y += h;
      return { y: at, h, cells };
    });
    return { columns, rows, groupsH, height: y, width: x };
  }

  /** Bars thicken from `BAR_MIN` to `BAR_MAX` em to fill the height they are given. */
  function barsOf(n: Leaf<'bars'>, w: number, h?: number) {
    const st = styleOf(n.style, 'body');
    const width = (t: string, bold = false) => measureTextWidth(t, st.pt, { bold: bold || st.bold });
    const labelW = Math.max(...n.rows.map((r) => width(plainPoster(r.label), hasStrong(r.label)))) + st.pt * 0.6;
    const max = (n.max ?? Math.max(...n.rows.flatMap((r) => r.values), n.reference?.value ?? 0)) || 1;
    const valueW = Math.max(...n.rows.flatMap((r) => r.values.map((v) => width(v.toFixed(n.decimals), true)))) + st.pt * 0.35;
    const legend: PlacedBars['legend'] = [];
    let legendH = 0;
    if (n.legend) {
      let x = 0;
      let y = 0;
      for (const s of n.series) {
        const iw = st.pt * 0.95 + width(plainPoster(s.name));
        if (x > 0 && x + iw > w) {
          x = 0;
          y += st.pt * 1.3;
        }
        legend.push({ x, y });
        x += iw + st.pt * 1.1;
      }
      legendH = y + st.pt * 1.7;
    }
    if (n.reference) legendH += st.pt * 1.15;
    const k = n.series.length;
    // A row is its bars and a gap of `ROW_GAP` bars
    const unit = k + (k > 1 ? BAR_ROW_GAP : 0.7);
    const at = (em: number) => legendH + n.rows.length * unit * em * st.pt - (unit - k) * em * st.pt;
    const lo = k > 1 ? 0.92 : 1;
    const hi = k > 2 ? 1.5 : 2.1;
    const em = h === undefined ? lo : Math.max(lo, Math.min(hi, (h - legendH) / ((n.rows.length * unit - (unit - k)) * st.pt)));
    return { min: at(lo), full: at(hi), bars: { labelW, valueW, barH: em * st.pt, rowH: unit * em * st.pt, legendH, legend, max } as PlacedBars };
  }

  /** Full size of a figure in a column, before the page shrinks it. */
  function figureOf(n: Leaf<'figure'>, w: number) {
    const art = arts.get(n);
    const crop = n.crop ?? [0, 0, 1, 1];
    const aspect = art ? (art.w * (crop[2] - crop[0])) / (art.h * (crop[3] - crop[1])) : 1.6;
    const pad = n.mat ? mm(n.matPadMm ?? 5) : 0;
    const st = styleOf(n.captionStyle, 'caption');
    const cap = n.caption ? para(n.caption, w, st) : null;
    const capH = cap ? cap.height + st.pt * FIG_CAPTION_GAP : 0;
    let artW = Math.max(0, w - 2 * pad);
    if (n.maxHeightMm) artW = Math.max(0, Math.min(artW, (mm(n.maxHeightMm) - 2 * pad) * aspect));
    return { aspect, pad, cap, capH, st, artW, full: artW / aspect + 2 * pad + capH, least: (artW * n.minScale) / aspect + 2 * pad + capH };
  }

  const ranges = new Map<string, Range>();
  function range(n: PosterNode, w: number): Range {
    const key = `${idOf(n)}|${w.toFixed(2)}`;
    let r = ranges.get(key);
    if (r) return r;
    r = measure(n, w);
    if (n.heightMm !== undefined) r = { min: mm(n.heightMm), max: mm(n.heightMm), loose: mm(n.heightMm) };
    ranges.set(key, r);
    return r;
  }
  const fixed = (h: number): Range => ({ min: h, max: h, loose: h });

  function measure(n: PosterNode, w: number): Range {
    switch (n.kind) {
      case 'text': {
        const st = styleOf(n.style, 'body');
        const least = para(n.text, w, st).height;
        const most = st.growTo && st.growTo > st.pt ? para(n.text, w, { ...st, pt: st.growTo }).height : least;
        return { min: least, max: least, loose: Math.max(least, most) };
      }
      case 'heading':
        return fixed(headingOf(n, w).height);
      case 'bullets':
        return fixed(listOf(n, w).height);
      case 'table':
        return fixed(tableOf(n, w).height);
      case 'bars': {
        const b = barsOf(n, w);
        // Figures take the page's slack first; bars thicken only with what is left
        return { min: b.min, max: b.min, loose: b.full };
      }
      case 'lines': {
        const st = styleOf(n.style, 'body');
        const c = plotChrome(n, st);
        const [lo, hi] = [Math.min(...n.shape), Math.max(...n.shape)];
        return { min: w * lo + c.top + c.bottom, max: w * lo + c.top + c.bottom, loose: w * hi + c.top + c.bottom };
      }
      case 'qr':
        return fixed(mm(n.sizeMm));
      case 'rule':
        return fixed(mm(n.thicknessMm));
      case 'figure': {
        const f = figureOf(n, w);
        return { min: f.least, max: f.full, loose: f.full };
      }
      case 'row': {
        const rs = rowWidths(n, w).map((cw, i) => range(n.children[i], cw));
        return { min: Math.max(...rs.map((r) => r.min)), max: Math.max(...rs.map((r) => r.max)), loose: Math.max(...rs.map((r) => r.loose)) };
      }
      case 'col': {
        const pad = padOf(n);
        const barW = n.bar?.side === 'left' ? mm(n.bar.mm) : 0;
        const barH = n.bar && n.bar.side !== 'left' ? mm(n.bar.mm) : 0;
        const rs = n.children.map((c) => range(c, w - pad.l - pad.r - barW));
        const gaps = gapOf(n) * (rs.length - 1);
        const sum = (k: keyof Range) => rs.reduce((a, r) => a + r[k], 0);
        const chrome = pad.t + pad.b + barH;
        return { min: sum('min') + gaps + chrome, max: sum('max') + gaps + chrome, loose: sum('loose') + gaps * stretchOf(n) + chrome };
      }
    }
  }

  const splits = new Map<string, number[]>();
  function rowWidths(n: PosterRow, w: number): number[] {
    const k = n.children.length;
    const avail = w - gapOf(n) * (k - 1);
    if (n.widths === 'justify') {
      // One height h for all: the widths a_i h + 2 p_i add up to the row
      const fs = n.children.map((c) => figureOf(c as Leaf<'figure'>, avail));
      const h = (avail - fs.reduce((a, f) => a + 2 * f.pad, 0)) / fs.reduce((a, f) => a + f.aspect, 0);
      return fs.map((f) => f.aspect * h + 2 * f.pad);
    }
    if (n.widths !== 'balance') {
      const ws = n.widths ?? new Array<number>(k).fill(1);
      const exact = ws.map((x) => (typeof x === 'string' ? mm(parseFloat(x)) : 0));
      const left = Math.max(0, avail - exact.reduce((a, b) => a + b, 0));
      const total = ws.reduce<number>((a, x) => a + (typeof x === 'number' ? x : 0), 0);
      return ws.map((x, i) => (typeof x === 'number' ? (left * x) / total : exact[i]));
    }
    const key = `${idOf(n)}|${w.toFixed(2)}`;
    const hit = splits.get(key);
    if (hit) return hit;
    let best = new Array<number>(k).fill(avail / k);
    let bestCost = Infinity;
    const tryFractions = (fr: number[]) => {
      const cw = fr.map((f) => f * avail);
      const rs = n.children.map((c, i) => range(c, cw[i]));
      const lo = Math.max(...rs.map((r) => r.min));
      // Height by which columns cannot reach the tallest one, then a mild pull to equal widths
      const cost = rs.reduce((a, r) => a + Math.max(0, lo - r.loose), 0) + (Math.max(...rs.map((r) => r.max)) - Math.min(...rs.map((r) => r.max))) * 0.2 + lo * 0.05;
      if (cost < bestCost) {
        bestCost = cost;
        best = cw;
      }
    };
    if (k === 2) for (let f = 0.32; f <= 0.681; f += 0.01) tryFractions([f, 1 - f]);
    else if (k === 3) for (let a = 0.22; a <= 0.5; a += 0.02) for (let b = 0.22; b <= 0.5 && 1 - a - b >= 0.2; b += 0.02) tryFractions([a, b, 1 - a - b]);
    splits.set(key, best);
    return best;
  }

  // ── placing ──
  function place(n: PosterNode, r: Rect, path: string, ink: string, ground: string): void {
    const at: Placed = { path, node: n, rect: r, ink, ground };
    placed.push(at);
    // A set height smaller than the content would print over what follows (columns report their own)
    if (n.heightMm !== undefined && n.kind !== 'col') {
      const over = measure(n, r.w).min - r.h;
      if (over > 1) problems.push({ code: 'overflow', severity: 'hard', path, message: `the content${under(n)} is ${Math.ceil(over / PT_PER_MM)} mm taller than its heightMm`, hint: 'raise or remove heightMm' });
    }
    const wide = n.kind === 'qr' ? n.sizeMm : n.kind === 'rule' ? (n.widthMm ?? 0) : 0;
    if (mm(wide) > r.w + 1) problems.push({ code: 'too_wide', severity: 'hard', path, message: `${wide} mm wide, but its column is ${Math.floor(r.w / PT_PER_MM)} mm`, hint: 'widen the column or make it smaller' });
    switch (n.kind) {
      case 'text':
        at.style = styleOf(n.style, 'body');
        // Text allowed to grow takes the largest size that still fits the height it was given
        for (let pt = at.style.growTo ?? 0; pt > at.style.pt; pt -= 0.5) {
          const bigger = { ...at.style, pt };
          const p = para(n.text, r.w, bigger);
          if (p.height <= r.h + 0.5 && !p.tooWide) {
            at.style = bigger;
            break;
          }
        }
        at.para = para(n.text, r.w, at.style);
        if (at.para.tooWide) tooWide(path, at.para.tooWide);
        return;
      case 'heading': {
        const h = headingOf(n, r.w);
        at.style = h.st;
        at.para = h.p;
        at.indent = h.indent;
        if (h.p.tooWide) tooWide(path, h.p.tooWide);
        return;
      }
      case 'bullets': {
        at.style = styleOf(n.style, 'body');
        const l = listOf(n, r.w);
        at.bullets = l;
        for (const it of l.items) if (it.para.tooWide) tooWide(path, it.para.tooWide);
        return;
      }
      case 'table': {
        at.style = styleOf(n.style, 'body');
        const t = tableOf(n, r.w);
        at.table = t;
        for (const g of n.groups ?? []) {
          const span = t.columns[g.to].x + t.columns[g.to].w - t.columns[g.from].x;
          if (measureTextWidth(plainPoster(g.label), at.style.pt, { bold: true }) > span) tooWide(path, plainPoster(g.label));
        }
        if (t.width > r.w + 0.5) {
          problems.push({
            code: 'table_too_wide',
            severity: 'hard',
            path,
            message: `the table needs ${Math.ceil(t.width / PT_PER_MM)} mm but its column is ${Math.floor(r.w / PT_PER_MM)} mm wide`,
            hint: 'drop a column, shorten headers, or give this column more weight',
          });
        }
        return;
      }
      case 'bars': {
        at.style = styleOf(n.style, 'body');
        at.bars = barsOf(n, r.w, r.h).bars;
        {
          const st = at.style;
          const b = at.bars;
          const w = (t: string) => measureTextWidth(plainPoster(t), st.pt, { bold: st.bold });
          for (const s of n.legend ? n.series : []) if (w(s.name) + st.pt * 0.95 > r.w) tooWide(path, plainPoster(s.name));
          if (n.reference) {
            const x = b.labelW + (n.reference.value / b.max) * (r.w - b.labelW - b.valueW);
            if (x - w(n.reference.label) / 2 < 0 || x + w(n.reference.label) / 2 > r.w) tooWide(path, plainPoster(n.reference.label));
          }
        }
        if (r.w - at.bars.labelW - at.bars.valueW < r.w * 0.25) tooWide(path, n.rows.map((q) => q.label).sort((a, b) => b.length - a.length)[0]);
        return;
      }
      case 'lines': {
        at.style = styleOf(n.style, 'body');
        const plot = layoutPlot(n, at.style, r);
        at.plot = plot;
        for (const label of plot.crowded) tooWide(path, label);
        if (plot.w < r.w * 0.45) tooWide(path, plot.names.map((x) => x.label).sort((a, b) => b.length - a.length)[0]);
        return;
      }
      case 'figure': {
        const art = arts.get(n);
        const f = figureOf(n, r.w);
        at.style = f.st;
        const artH = Math.max(0, Math.min(f.artW / f.aspect, r.h - f.capH - 2 * f.pad));
        if (artH < mm(3)) {
          problems.push({ code: 'no_room', severity: 'hard', path, message: 'there is no room left for this figure after its caption and mat', hint: 'give it more height, or drop maxHeightMm, matPadMm or the caption' });
          return;
        }
        const artW = artH * f.aspect;
        const slack = Math.max(0, r.h - f.capH - 2 * f.pad - artH);
        const x = n.align === 'left' ? r.x + f.pad : n.align === 'right' ? r.x + r.w - artW - f.pad : r.x + (r.w - artW) / 2;
        const rect = { x, y: r.y + f.pad + slack / 2, w: artW, h: artH };
        if (art) at.art = { art, rect, mat: n.mat ? { x: rect.x - f.pad, y: rect.y - f.pad, w: rect.w + 2 * f.pad, h: rect.h + 2 * f.pad } : undefined };
        if (f.cap) at.para = f.cap;
        return;
      }
      case 'row': {
        const ws = rowWidths(n, r.w);
        const used = ws.reduce((a, b) => a + b, 0) + gapOf(n) * (ws.length - 1);
        if (used > r.w + 1 || ws.some((v) => v < 1)) {
          problems.push({ code: 'too_wide', severity: 'hard', path, message: `the widths of this row${under(n)} do not fit its ${Math.floor(r.w / PT_PER_MM)} mm: ${ws.map((v) => `${Math.round(v / PT_PER_MM)} mm`).join(', ')}`, hint: 'make the exact widths smaller, or use weights' });
        }
        let x = r.x;
        if (n.widths === 'justify') {
          // Drawn lower than its full height, each figure gets narrower: the gaps take up the difference
          const fs = n.children.map((c, i) => figureOf(c as Leaf<'figure'>, ws[i]));
          const real = fs.map((f, i) => Math.min(ws[i], (r.h - 2 * f.pad) * f.aspect + 2 * f.pad));
          const gap = real.length > 1 ? (r.w - real.reduce((a, b) => a + b, 0)) / (real.length - 1) : 0;
          n.children.forEach((c, i) => {
            place(c, { x, y: r.y, w: real[i], h: r.h }, `${path}.children[${i}]`, ink, ground);
            x += real[i] + gap;
          });
          return;
        }
        n.children.forEach((c, i) => {
          const need = range(c, ws[i]);
          // Columns share the row's height; a leaf keeps its own and sits where `align` says
          const stretch = c.kind === 'col' || c.kind === 'row' || c.kind === 'figure' || c.kind === 'bars' || c.kind === 'lines';
          const h = stretch && !(n.align && need.loose < r.h) ? r.h : Math.min(r.h, need.loose);
          const y = r.y + (n.align === 'middle' ? (r.h - h) / 2 : n.align === 'bottom' ? r.h - h : 0);
          place(c, { x, y, w: ws[i], h }, `${path}.children[${i}]`, ink, ground);
          x += ws[i] + gapOf(n);
        });
        return;
      }
      case 'col':
        placeCol(n, r, path, ink, ground);
    }
  }

  function tooWide(path: string, word: string): void {
    problems.push({ code: 'word_too_wide', severity: 'hard', path, message: `"${word}" is wider than its space`, hint: 'widen the column, use a smaller style, or break the word' });
  }

  function placeCol(n: PosterCol, r: Rect, path: string, inkIn: string, groundIn: string): void {
    const ink = color(n.ink, inkIn);
    const ground = color(n.fill, groundIn);
    const pad = padOf(n);
    const bar = n.bar ? mm(n.bar.mm) : 0;
    const left = n.bar?.side === 'left' ? bar : 0;
    const top = n.bar?.side === 'top' ? bar : 0;
    const bottom = n.bar?.side === 'bottom' ? bar : 0;
    const w = r.w - pad.l - pad.r - left;
    const H = r.h - pad.t - pad.b - top - bottom;
    const rs = n.children.map((c) => range(c, w));
    const gap = gapOf(n);
    const k = rs.length;
    const sum = (key: keyof Range) => rs.reduce((a, q) => a + q[key], 0);
    const [lo, hi, loose] = [sum('min') + gap * (k - 1), sum('max') + gap * (k - 1), sum('loose') + gap * stretchOf(n) * (k - 1)];
    let heights: number[];
    let g = gap;
    let spare = 0;
    if (H <= hi) {
      const t = hi > lo ? Math.max(0, (H - lo) / (hi - lo)) : 0;
      heights = rs.map((q) => q.min + (q.max - q.min) * t);
      if (H < lo - 0.75) {
        problems.push({
          code: 'overflow',
          severity: 'hard',
          path,
          message: `the content${under(n)} is ${Math.ceil((lo - H) / PT_PER_MM)} mm taller than its space, with every figure at its smallest`,
          hint: 'cut text, remove a block, or move one to another column',
        });
      }
    } else {
      const t = loose > hi ? Math.min(1, (H - hi) / (loose - hi)) : 0;
      heights = rs.map((q) => q.max + (q.loose - q.max) * t);
      g = gap * (1 + (stretchOf(n) - 1) * t);
      spare = Math.max(0, H - loose);
      const spareMm = spare / PT_PER_MM;
      if (spareMm > 12 && n.justify !== 'middle' && n.justify !== 'spread') {
        problems.push({
          code: 'underfill',
          severity: spareMm > 40 ? 'hard' : 'warn',
          path,
          message: `${Math.round(spareMm)} mm of this column${under(n)} stay empty at the bottom`,
          hint: hasFigure(n)
            ? 'its figures are at full size: give the column more width, move a block here, or shorten the column beside it, which sets the height'
            : 'it has no figure to fill the space: move a block here, make it narrower, or shorten the column beside it, which sets the height',
        });
      }
    }
    let y = r.y + pad.t + top;
    if (spare > 0 && n.justify === 'middle') y += spare / 2;
    if (spare > 0 && n.justify === 'spread' && k > 1) g += spare / (k - 1);
    n.children.forEach((c, i) => {
      place(c, { x: r.x + pad.l + left, y, w, h: heights[i] }, `${path}.children[${i}]`, ink, ground);
      y += heights[i] + g;
    });
  }

  const W = mm(spec.page.widthMm);
  const Hp = mm(spec.page.heightMm);
  const m = mm(spec.page.marginMm);
  place(spec.root, { x: m, y: m, w: W - 2 * m, h: Hp - 2 * m }, 'root', colors.ink, colors.background);
  if (spec.root.kind !== 'col') {
    const need = range(spec.root, W - 2 * m);
    if (need.min > Hp - 2 * m + 0.75) problems.push({ code: 'overflow', severity: 'hard', path: 'root', message: 'the content is taller than the page' });
  }
  return { width: W, height: Hp, placed, problems };
}
