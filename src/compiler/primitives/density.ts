import { roleStyle } from '../emit/common.js';
import { type CardLayout, type CardSpec, cardBandText, cardChrome, layoutCard, measureCard } from './card.js';
import type { LeafOf, PrimitiveDef } from './index.js';
import { inkDepthAlong, placedInk, roundRect, markStroke } from './shared.js';

type DensityLeaf = LeafOf<'density'>;

/** Peak height of the curve above its baseline. */
const AMP = 36;
const GRAPHIC_H = AMP + 3;

function densityAt(modes: DensityLeaf['modes'], u: number): number {
  if (modes === 1) return Math.exp(-Math.pow((u - 0.5) / 0.18, 2));
  return 0.65 * Math.exp(-Math.pow((u - 0.3) / 0.13, 2)) + 1.0 * Math.exp(-Math.pow((u - 0.7) / 0.14, 2));
}

function cardSpec(leaf: DensityLeaf): CardSpec {
  return {
    framed: !leaf.frameless,
    title: leaf.label,
    titleWrapW: 220,
    icon: leaf.icon,
    graphicW: 130,
    graphicH: GRAPHIC_H,
    stretchX: true,
    caption: leaf.sublabel,
  };
}

/** The curve's points and its baseline in a card layout: the curve spans the graphic box, on a baseline 1px above its bottom. */
function curveOf(leaf: DensityLeaf, layout: CardLayout): { pts: Array<[number, number]>; baseY: number; x0: number; x1: number } {
  const g = layout.graphic;
  const baseY = g.y + g.h - 1;
  const samples = 28;
  const pts: Array<[number, number]> = [];
  for (let i = 0; i <= samples; i++) {
    const u = i / samples;
    pts.push([g.x + u * g.w, baseY - densityAt(leaf.modes, u) * AMP]);
  }
  return { pts, baseY, x0: g.x, x1: g.x + g.w };
}

/** Density: a shaded one- or two-mode probability curve. */
export const densityPrimitive: PrimitiveDef<'density'> = {
  kind: 'density',

  measure(leaf, { scale, width }) {
    return measureCard(cardSpec(leaf), scale, width);
  },

  anchorRect(leaf, rect, { scale, bands }) {
    return roundRect(layoutCard(cardSpec(leaf), rect, scale, bands).ink);
  },

  bandText(leaf, rect, { scale, bands }) {
    return cardBandText(cardSpec(leaf), rect, scale, bands);
  },

  inkDepth(leaf, rect, { scale, bands }, side, at) {
    if (!leaf.frameless) return 0;
    const { marks, anchor } = placedInk(leaf, rect, scale, bands, () => {
      const layout = layoutCard(cardSpec(leaf), rect, scale, bands);
      const c = curveOf(leaf, layout);
      const baseline: Array<[number, number]> = [
        [c.x0, c.baseY],
        [c.x1, c.baseY],
      ];
      return { marks: [{ line: c.pts, hw: 1 }, { line: baseline, hw: 0.5 }], anchor: roundRect(layout.ink) };
    });
    return inkDepthAlong(marks, anchor, side, at);
  },

  emit(node, sn, { palette, scale }) {
    const rs = roleStyle(palette, node.role);
    const layout = layoutCard(cardSpec(node), sn.rect, scale, sn.bands);
    const chrome = cardChrome(layout, { palette, scale, rs, icon: node.icon });
    const c = curveOf(node, layout);
    const px0 = c.x0;
    const pw = c.x1 - c.x0;
    const baseY = c.baseY;
    const lineD = 'M ' + c.pts.map(([x, y]) => `${x.toFixed(1)} ${y.toFixed(1)}`).join(' L ');
    const areaD = `${lineD} L ${(px0 + pw).toFixed(1)} ${baseY.toFixed(1)} L ${px0.toFixed(1)} ${baseY.toFixed(1)} Z`;
    return (
      chrome.before +
      `<path d="${areaD}" fill="${rs.fillEnd ?? rs.fill}" opacity="0.82"/>` +
      `<path d="${lineD}" fill="none" stroke="${rs.stroke}" stroke-width="${markStroke(palette, 2)}" stroke-linecap="round"/>` +
      `<line x1="${px0.toFixed(1)}" y1="${baseY.toFixed(1)}" x2="${(px0 + pw).toFixed(1)}" y2="${baseY.toFixed(1)}" stroke="${palette.subInk}" stroke-width="${markStroke(palette, 1)}"/>` +
      chrome.after
    );
  },
};
