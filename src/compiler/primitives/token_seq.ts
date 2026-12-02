import { roleStyle } from '../emit/common.js';
import { measureTextWidth } from '../text-measure.js';
import { type CardSpec, cardBandText, cardChrome, layoutCard, measureCard } from './card.js';
import type { LayoutScale, LeafOf, PrimitiveDef } from './index.js';
import { CAP_MIDDLE, geometryScale, roundRect, textLine, typeScale } from './shared.js';

type TokenLeaf = LeafOf<'token_seq'>;

const CHIP_H = 22;
const CHIP_W = 18;
const CHIP_GAP = 4;
const GROUP_GAP = 9;
/** Height reserved above the chips for the attention arcs (the highest arc peaks ~10.5px up). */
const ARC_SPACE = 14;
/** Opacity of the attention arcs (the legend draws its arc swatch the same way). */
export const ARC_OPACITY = 0.62;

/** Chip, gap and arc metrics, grown with large type so the strip keeps its proportion to its text. */
function metrics(scale: LayoutScale) {
  const k = geometryScale(scale);
  return { chipH: Math.round(CHIP_H * k), chipW: Math.round(CHIP_W * k), arcSpace: Math.round(ARC_SPACE * k), k };
}

/** Width of every chip: the first chip of a tagged group fits its tag. */
function chipWidths(leaf: TokenLeaf, scale: LayoutScale): number[] {
  const tagFs = typeScale(scale).small;
  const { chipW } = metrics(scale);
  const widths: number[] = [];
  for (const grp of leaf.groups) {
    const firstW = grp.tag ? Math.max(chipW, Math.ceil(measureTextWidth(grp.tag, tagFs, { bold: true }) + 10)) : chipW;
    for (let k = 0; k < grp.count; k++) widths.push(k === 0 ? firstW : chipW);
  }
  return widths;
}

function stripWidth(leaf: TokenLeaf, widths: number[]): number {
  return widths.reduce((a, b) => a + b, 0) + Math.max(0, widths.length - 1) * CHIP_GAP + Math.max(0, leaf.groups.length - 1) * (GROUP_GAP - CHIP_GAP);
}

function cardSpec(leaf: TokenLeaf, scale: LayoutScale): CardSpec {
  const m = metrics(scale);
  return {
    framed: !leaf.frameless,
    title: leaf.label,
    titleWrapW: 220,
    icon: leaf.icon,
    graphicW: Math.ceil(stripWidth(leaf, chipWidths(leaf, scale))),
    graphicH: m.chipH,
    above: leaf.attentionArcs ? m.arcSpace : 0,
    caption: leaf.sublabel,
  };
}

/** Token sequence: role-colored token chips in groups, with optional attention arcs above them. */
export const tokenSeqPrimitive: PrimitiveDef<'token_seq'> = {
  kind: 'token_seq',

  measure(leaf, { scale, width }) {
    return measureCard(cardSpec(leaf, scale), scale, width);
  },

  anchorRect(leaf, rect, { scale, bands }) {
    return roundRect(layoutCard(cardSpec(leaf, scale), rect, scale, bands).ink);
  },

  bandText(leaf, rect, { scale, bands }) {
    return cardBandText(cardSpec(leaf, scale), rect, scale, bands);
  },

  emit(node, sn, { palette, scale }) {
    const rs = roleStyle(palette, node.role);
    const layout = layoutCard(cardSpec(node, scale), sn.rect, scale, sn.bands);
    const chrome = cardChrome(layout, { palette, scale, rs, icon: node.icon });
    const parts: string[] = [chrome.before];
    const g = layout.graphic;
    const widths = chipWidths(node, scale);
    const tagFs = typeScale(scale).small;
    const { chipH, k: grow } = metrics(scale);
    const tokY = g.y;
    let tx = g.x + (g.w - stripWidth(node, widths)) / 2;
    const centers: number[] = [];
    let idx = 0;
    node.groups.forEach((grp, gi) => {
      const grs = roleStyle(palette, grp.role);
      for (let k = 0; k < grp.count; k++) {
        const cw = widths[idx++];
        centers.push(tx + cw / 2);
        parts.push(
          `<rect x="${tx.toFixed(1)}" y="${tokY.toFixed(1)}" width="${cw}" height="${chipH}" rx="${palette.radius.sm}" fill="${grs.fill}" stroke="${grs.stroke}" stroke-width="${palette.stroke.thin}"/>`,
        );
        if (grp.tag && k === 0) {
          parts.push(textLine(tx + cw / 2, tokY + chipH / 2 + CAP_MIDDLE * tagFs, grp.tag, { fontSize: tagFs, fill: grs.text, bold: true, anchor: 'middle' }));
        }
        tx += cw + CHIP_GAP;
      }
      if (gi + 1 < node.groups.length) tx += GROUP_GAP - CHIP_GAP;
    });

    // The arcs are decoration (class a2f-decoration): the strip's outline is its chip row, which
    // layout aligns and edges attach to, so the audit leaves the arcs out of that outline.
    if (node.attentionArcs && centers.length >= 3) {
      const last = centers.length - 1;
      const arcPairs: Array<[number, number, number]> = [
        [0, last, 20],
        [1, Math.max(2, last - 1), 14],
        [0, Math.floor(last / 2), 12],
        [Math.floor(last / 2), last, 13],
      ];
      for (const [i, j, baseLift] of arcPairs) {
        if (i >= j || j >= centers.length) continue;
        const mx = (centers[i] + centers[j]) / 2;
        const lift = baseLift * grow;
        parts.push(
          `<path class="a2f-decoration" d="M ${centers[i].toFixed(1)} ${(tokY - 1).toFixed(1)} Q ${mx.toFixed(1)} ${(tokY - lift).toFixed(1)} ${centers[j].toFixed(1)} ${(tokY - 1).toFixed(1)}" fill="none" stroke="${rs.stroke}" stroke-width="${palette.stroke.thin}" opacity="${ARC_OPACITY}"/>`,
        );
      }
    }

    parts.push(chrome.after);
    return parts.join('');
  },
};
