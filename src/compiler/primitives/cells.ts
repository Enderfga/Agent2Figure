import { type Cell, cellText } from '../../spec/schema.js';
import { roleStyle } from '../emit/common.js';
import type { Rect } from '../layout.js';
import { mixHex } from '../palettes.js';
import { measureTextWidth } from '../text-measure.js';
import { type CardSpec, cardBandText, cardChrome, layoutCard, measureCard } from './card.js';
import type { LayoutScale, LeafOf, PrimitiveDef } from './index.js';
import { CAP_MIDDLE, roundRect, textLine, typeScale } from './shared.js';

type CellsLeaf = LeafOf<'cells'>;

const PAD_X = 7;
const TOKEN_GAP = 5;
const LABEL_GAP = 8;
/** From the cells down to the text of a span: gap, bracket, gap. */
const SPAN_DROP = 14;

interface CellGrid {
  /** Column left edges and widths, measured from the left of the graphic. */
  x: number[];
  w: number[];
  rowH: number;
  gap: number;
  labelW: number;
  width: number;
  height: number;
  colLabelH: number;
  spanH: number;
}

const drawnSpans = (leaf: CellsLeaf, cols: number) => (leaf.spans ?? []).filter((s) => s.from <= s.to && s.to < cols);

const markOf = (c: Cell) => (typeof c === 'object' ? c.mark : undefined);

/** Tables drawn as peers (same `peer`, same number of columns) size their columns together. */
const columnPeers = new WeakMap<object, CellsLeaf[]>();

const columnCount = (leaf: CellsLeaf) => Math.max(...leaf.rows.map((r) => r.length));

/** Registers the cells nodes of a figure whose columns have to line up; called before layout. */
export function shareCellColumns(leaves: CellsLeaf[]): void {
  const groups = new Map<string, CellsLeaf[]>();
  for (const l of leaves) {
    columnPeers.delete(l);
    if (!l.peer) continue;
    const key = `${columnCount(l)} ${l.style} ${l.peer}`;
    groups.set(key, [...(groups.get(key) ?? []), l]);
  }
  for (const g of groups.values()) if (g.length > 1) for (const l of g) columnPeers.set(l, g);
}

/** Column widths follow the widest text of each column; a cell is never narrower than it is tall. */
function grid(leaf: CellsLeaf, scale: LayoutScale): CellGrid {
  const ts = typeScale(scale);
  const rowH = Math.ceil(ts.caption * 1.55);
  const gap = leaf.style === 'tokens' ? TOKEN_GAP : 0;
  const cols = columnCount(leaf);
  const peers = columnPeers.get(leaf) ?? [leaf];
  const w: number[] = [];
  for (let c = 0; c < cols; c++) {
    const texts = peers.flatMap((p) => p.rows.map((r) => (r[c] === undefined ? '' : cellText(r[c]))));
    const head = Math.max(0, ...peers.map((p) => (p.colLabels?.[c] ? measureTextWidth(p.colLabels[c], ts.small) + 6 : 0)));
    // A column of bare slots is narrower: a long plan or buffer stays one strip
    const least = texts.some(Boolean) ? rowH : Math.ceil(rowH * 0.55);
    w.push(Math.ceil(Math.max(least, head, ...texts.map((t) => (t ? measureTextWidth(t, ts.caption) + 2 * PAD_X : 0)))));
  }
  for (const s of peers.flatMap((p) => drawnSpans(p, cols))) {
    const n = s.to - s.from + 1;
    const own = w.slice(s.from, s.to + 1).reduce((a, b) => a + b, 0) + (n - 1) * gap;
    const short = measureTextWidth(s.label, ts.caption) + 10 - own;
    if (short > 0) for (let c = s.from; c <= s.to; c++) w[c] += Math.ceil(short / n);
  }
  const labels = peers.flatMap((p) => p.rowLabels ?? []);
  const labelW = labels.length > 0 ? Math.ceil(Math.max(...labels.map((l) => measureTextWidth(l, ts.caption))) + LABEL_GAP) : 0;
  const x: number[] = [];
  let at = labelW;
  for (const cw of w) {
    x.push(at);
    at += cw + gap;
  }
  return {
    x,
    w,
    rowH,
    gap,
    labelW,
    width: at - gap,
    height: leaf.rows.length * rowH + (leaf.rows.length - 1) * gap,
    spanH: leaf.spans?.length ? Math.ceil(SPAN_DROP + ts.caption * 1.25) : 0,
    colLabelH: leaf.colLabels?.length ? Math.ceil(ts.small * 1.35) : 0,
  };
}

function cardSpec(leaf: CellsLeaf, scale: LayoutScale): CardSpec {
  const g = grid(leaf, scale);
  return {
    framed: false,
    title: leaf.label,
    titleWrapW: Math.max(200, g.width),
    icon: leaf.icon,
    graphicW: g.width,
    graphicH: g.height,
    above: g.colLabelH,
    below: g.spanH,
    caption: leaf.sublabel,
  };
}

/** The cells themselves, without the row labels beside them. */
function inkOf(leaf: CellsLeaf, graphic: Rect, scale: LayoutScale): Rect {
  const g = grid(leaf, scale);
  return { x: graphic.x + g.labelW, y: graphic.y, w: g.width - g.labelW, h: graphic.h };
}

/** Real contents in cells: a token strip, a small table or a matrix, with per-cell marks. */
export const cellsPrimitive: PrimitiveDef<'cells'> = {
  kind: 'cells',

  measure(leaf, { scale, width }) {
    return measureCard(cardSpec(leaf, scale), scale, width);
  },

  anchorRect(leaf, rect, { scale, bands }) {
    return roundRect(inkOf(leaf, layoutCard(cardSpec(leaf, scale), rect, scale, bands).graphic, scale));
  },

  bandText(leaf, rect, { scale, bands }) {
    const boxes = cardBandText(cardSpec(leaf, scale), rect, scale, bands);
    const g = grid(leaf, scale);
    if (g.labelW > 0) {
      const { graphic } = layoutCard(cardSpec(leaf, scale), rect, scale, bands);
      boxes.push(roundRect({ x: graphic.x, y: graphic.y, w: g.labelW, h: graphic.h }));
    }
    return boxes;
  },

  emit(node, sn, { palette, scale }) {
    const rs = roleStyle(palette, node.role);
    const accent = palette.roles.accent;
    const ts = typeScale(scale);
    const layout = layoutCard(cardSpec(node, scale), sn.rect, scale, sn.bands);
    const chrome = cardChrome({ ...layout, ink: inkOf(node, layout.graphic, scale) }, { palette, scale, rs, icon: node.icon });
    const g = grid(node, scale);
    const { x: gx, y: gy } = layout.graphic;
    const numbers = node.shade ? node.rows.flat().filter((c) => cellText(c) !== '').map((c) => Number(cellText(c))).filter(Number.isFinite) : [];
    const [lo, hi] = numbers.length > 0 ? [Math.min(...numbers), Math.max(...numbers)] : [0, 0];
    const base: string[] = [];
    // Marked outlines go on last: a shared border belongs to the marked cell
    const marked: string[] = [];
    const texts: string[] = [];
    node.rows.forEach((row, r) => {
      const y = gy + r * (g.rowH + g.gap);
      if (node.rowLabels?.[r]) {
        texts.push(textLine(gx + g.labelW - LABEL_GAP, y + g.rowH / 2 + CAP_MIDDLE * ts.caption, node.rowLabels[r], { fontSize: ts.caption, fill: rs.text, anchor: 'end' }));
      }
      row.forEach((c, i) => {
        const mark = markOf(c);
        const text = cellText(c);
        const num = Number(text);
        const x = gx + g.x[i];
        const own = typeof c === 'object' && c.role ? roleStyle(palette, c.role) : rs;
        let fill = own.fill;
        let stroke = own.stroke;
        let color = own.text;
        let extra = '';
        if (numbers.length > 0 && text !== '' && Number.isFinite(num)) {
          fill = mixHex(mixHex(own.stroke, '#FFFFFF', 0.97), mixHex(own.stroke, '#FFFFFF', 0.45), hi > lo ? (num - lo) / (hi - lo) : 0.5);
          color = '#000000';
        }
        if (mark === 'focus') {
          if (numbers.length === 0) fill = accent.fill;
          stroke = accent.stroke;
          color = accent.text;
        } else if (mark === 'mute') {
          fill = palette.roles.muted.fill;
          stroke = palette.roles.muted.stroke;
          color = palette.roles.muted.text;
        } else if (mark === 'masked') {
          fill = palette.maskedFill ?? '#BDBDBD';
        } else if (mark === 'empty') {
          fill = palette.background;
          stroke = palette.roles.muted.stroke;
          extra = ' stroke-dasharray="3 2.5"';
        } else if (mark === 'strike') {
          color = palette.roles.muted.text;
        }
        const rx = node.style === 'tokens' ? ` rx="${palette.radius.sm}"` : '';
        (mark === 'focus' ? marked : base).push(
          `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${g.w[i]}" height="${g.rowH}"${rx} fill="${fill}" stroke="${stroke}" stroke-width="${mark === 'focus' ? palette.stroke.frame : palette.stroke.thin}"${extra}/>`,
        );
        if (text && mark !== 'masked') {
          const start = node.align === 'start';
          texts.push(textLine(start ? x + PAD_X : x + g.w[i] / 2, y + g.rowH / 2 + CAP_MIDDLE * ts.caption, text, { fontSize: ts.caption, fill: color, anchor: start ? 'start' : 'middle' }));
        }
        if (mark === 'strike') {
          marked.push(
            `<path class="a2f-decoration" d="M ${(x + 3).toFixed(1)} ${(y + g.rowH - 3).toFixed(1)} L ${(x + g.w[i] - 3).toFixed(1)} ${(y + 3).toFixed(1)}" stroke="${palette.roles.danger.stroke}" stroke-width="${palette.stroke.frame}"/>`,
          );
        }
      });
    });
    node.colLabels?.forEach((l, i) => {
      if (l && g.x[i] !== undefined) texts.push(textLine(gx + g.x[i] + g.w[i] / 2, gy - ts.small * 0.4, l, { fontSize: ts.small, fill: rs.subtext, anchor: 'middle' }));
    });
    for (const s of drawnSpans(node, g.w.length)) {
      // A bracket over cells of one color takes that color
      const roles = new Set(node.rows.flatMap((row) => row.slice(s.from, s.to + 1).map((c) => (typeof c === 'object' ? c.role : undefined))));
      const [shared] = roles.size === 1 ? roles : [undefined];
      const style = s.mark === 'focus' ? accent : s.mark === 'mute' ? palette.roles.muted : shared ? roleStyle(palette, shared) : rs;
      const x0 = gx + g.x[s.from] + 1.5;
      const x1 = gx + g.x[s.to] + g.w[s.to] - 1.5;
      const y = gy + layout.graphic.h + 4;
      marked.push(
        `<path class="a2f-decoration" d="M ${x0.toFixed(1)} ${y.toFixed(1)} V ${(y + 5).toFixed(1)} H ${x1.toFixed(1)} V ${y.toFixed(1)}" fill="none" stroke="${style.stroke}" stroke-width="${palette.stroke.thin}"/>`,
      );
      texts.push(textLine((x0 + x1) / 2, gy + layout.graphic.h + SPAN_DROP + ts.caption * 0.74, s.label, { fontSize: ts.caption, fill: style.text, anchor: 'middle' }));
    }
    return [chrome.before, ...base, ...marked, ...texts, chrome.after].join('');
  },
};
