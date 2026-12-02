import { roleStyle } from '../emit/common.js';
import { type CardSpec, cardBandText, cardChrome, layoutCard, measureCard } from './card.js';
import type { LeafOf, PrimitiveDef } from './index.js';
import { roundRect, markStroke } from './shared.js';

type ChartLeaf = LeafOf<'chart_mini'>;

const PLOT_H = 52;
/** Schematic values drawn when the spec gives none (the card is then an icon of a chart). */
const PLACEHOLDER_VALUES = [0.35, 0.55, 0.48, 0.86];

function cardSpec(leaf: ChartLeaf): CardSpec {
  const n = (leaf.values ?? PLACEHOLDER_VALUES).length;
  return {
    framed: !leaf.frameless,
    title: leaf.label,
    titleWrapW: 220,
    icon: leaf.icon,
    graphicW: Math.max(124, n * 16 + 14),
    graphicH: PLOT_H,
    stretchX: true,
    caption: leaf.sublabel,
  };
}

/**
 * Value-to-y mapping over a range that always includes zero, so negative values plot below the zero
 * line and an all-equal series still has a finite scale.
 */
export function chartScale(values: number[], top: number, height: number): { y: (v: number) => number; zeroY: number } {
  const finite = values.filter((v) => Number.isFinite(v));
  let lo = Math.min(0, ...finite);
  let hi = Math.max(0, ...finite);
  if (hi - lo < 1e-9) {
    hi = lo + 1;
  }
  const pad = 3;
  const y = (v: number) => top + pad + ((height - 2 * pad) * (hi - v)) / (hi - lo);
  return { y, zeroY: y(0) };
}

/** Mini chart: a small bar or line plot with a zero baseline and a left axis. */
export const chartMiniPrimitive: PrimitiveDef<'chart_mini'> = {
  kind: 'chart_mini',

  measure(leaf, { scale, width }) {
    return measureCard(cardSpec(leaf), scale, width);
  },

  anchorRect(leaf, rect, { scale, bands }) {
    return roundRect(layoutCard(cardSpec(leaf), rect, scale, bands).ink);
  },

  bandText(leaf, rect, { scale, bands }) {
    return cardBandText(cardSpec(leaf), rect, scale, bands);
  },

  emit(node, sn, { palette, scale }) {
    const rs = roleStyle(palette, node.role);
    const layout = layoutCard(cardSpec(node), sn.rect, scale, sn.bands);
    const chrome = cardChrome(layout, { palette, scale, rs, icon: node.icon });
    const parts: string[] = [chrome.before];
    const { x: px0, y: py0, w: pw, h: ph } = layout.graphic;
    const vals = (node.values ?? PLACEHOLDER_VALUES).map((v) => (Number.isFinite(v) ? v : 0));
    const { y, zeroY } = chartScale(vals, py0, ph);
    const axis = palette.subInk;

    parts.push(
      `<line x1="${px0.toFixed(1)}" y1="${py0.toFixed(1)}" x2="${px0.toFixed(1)}" y2="${(py0 + ph).toFixed(1)}" stroke="${axis}" stroke-width="${palette.stroke.thin}"/>`,
      `<line x1="${px0.toFixed(1)}" y1="${zeroY.toFixed(1)}" x2="${(px0 + pw).toFixed(1)}" y2="${zeroY.toFixed(1)}" stroke="${axis}" stroke-width="${palette.stroke.thin}"/>`,
    );

    const hiIdx = node.highlightIndex ?? vals.length - 1;
    if (node.chartType === 'bar') {
      const slot = (pw - 8) / vals.length;
      const bw = Math.max(3, slot - 5);
      vals.forEach((v, i) => {
        const vy = y(v);
        const top = Math.min(vy, zeroY);
        const bh = Math.max(1.5, Math.abs(zeroY - vy));
        const bx = px0 + 6 + i * slot;
        const isHi = i === hiIdx;
        parts.push(
          `<rect x="${bx.toFixed(1)}" y="${(vy < zeroY ? top : zeroY).toFixed(1)}" width="${bw.toFixed(1)}" height="${bh.toFixed(1)}" rx="1.5" fill="${isHi ? rs.stroke : rs.fillEnd ?? rs.fill}" stroke="${rs.stroke}" stroke-width="${palette.stroke.hairline}"/>`,
        );
      });
    } else {
      const pts = vals.map((v, i) => `${(px0 + 6 + ((pw - 12) * i) / Math.max(1, vals.length - 1)).toFixed(1)} ${y(v).toFixed(1)}`);
      parts.push(
        `<path d="M ${pts.join(' L ')}" fill="none" stroke="${rs.stroke}" stroke-width="${markStroke(palette, 2)}" stroke-linecap="round" stroke-linejoin="round"/>`,
      );
      // Like a bar chart, an index past the last value marks nothing (validation warns about it).
      if (hiIdx < pts.length) {
        const [hx, hy] = pts[hiIdx].split(' ').map(Number);
        parts.push(`<circle cx="${hx.toFixed(1)}" cy="${hy.toFixed(1)}" r="3" fill="${rs.stroke}"/>`);
      }
    }

    parts.push(chrome.after);
    return parts.join('');
  },
};
