import { roleStyle } from '../emit/common.js';
import { type CardSpec, cardBandText, cardChrome, layoutCard, measureCard } from './card.js';
import type { LeafOf, PrimitiveDef } from './index.js';
import { roundRect } from './shared.js';

type TensorLeaf = LeafOf<'tensor'>;

const CELL = 16;
const CELL_GAP = 3;
const TOKEN_W = 19;
const TOKEN_H = 22;
const TOKEN_GAP = 5;
const SLICE_W = 44;
const SLICE_H = 42;
const SLICE_DX = 6;
const SLICE_DY = 3.5;

/** Size of the drawn graphic, computed from the same parameters the drawing uses. */
export function tensorGraphicSize(leaf: TensorLeaf): { w: number; h: number } {
  if (leaf.shape === 'tokens') {
    const n = leaf.count ?? 4;
    return { w: n * TOKEN_W + (n - 1) * TOKEN_GAP, h: TOKEN_H };
  }
  if (leaf.shape === 'slices') {
    const n = leaf.count ?? 4;
    return { w: SLICE_W + (n - 1) * SLICE_DX, h: SLICE_H + (n - 1) * SLICE_DY };
  }
  const rows = leaf.rows ?? 3;
  const cols = leaf.cols ?? 3;
  return { w: cols * CELL + (cols - 1) * CELL_GAP, h: rows * CELL + (rows - 1) * CELL_GAP };
}

function cardSpec(leaf: TensorLeaf): CardSpec {
  const g = tensorGraphicSize(leaf);
  return {
    framed: true,
    title: leaf.label,
    titleWrapW: 200,
    icon: leaf.icon,
    graphicW: g.w,
    graphicH: g.h,
    caption: leaf.sublabel,
  };
}

/** Tensor card: a labelled patch grid, token strip or stacked slices. */
export const tensorPrimitive: PrimitiveDef<'tensor'> = {
  kind: 'tensor',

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
    const { x: gx, y: gy } = layout.graphic;
    const thin = palette.stroke.thin;
    const r = palette.radius.sm;
    if (node.shape === 'tokens') {
      const n = node.count ?? 4;
      for (let i = 0; i < n; i++) {
        parts.push(
          `<rect x="${(gx + i * (TOKEN_W + TOKEN_GAP)).toFixed(1)}" y="${gy.toFixed(1)}" width="${TOKEN_W}" height="${TOKEN_H}" rx="${r}" fill="${rs.fill}" stroke="${rs.stroke}" stroke-width="${thin}"/>`,
        );
      }
    } else if (node.shape === 'slices') {
      const n = node.count ?? 4;
      for (let i = n - 1; i >= 0; i--) {
        parts.push(
          `<rect x="${(gx + i * SLICE_DX).toFixed(1)}" y="${(gy + i * SLICE_DY).toFixed(1)}" width="${SLICE_W}" height="${SLICE_H}" rx="${r}" fill="${i === 0 ? rs.fillEnd ?? rs.fill : '#FFFFFF'}" stroke="${rs.stroke}" stroke-width="${thin}"/>`,
        );
      }
    } else {
      const rows = node.rows ?? 3;
      const cols = node.cols ?? 3;
      for (let rr = 0; rr < rows; rr++) {
        for (let c = 0; c < cols; c++) {
          const op = 0.45 + 0.5 * ((rr + c) / Math.max(1, rows + cols - 2));
          parts.push(
            `<rect x="${(gx + c * (CELL + CELL_GAP)).toFixed(1)}" y="${(gy + rr * (CELL + CELL_GAP)).toFixed(1)}" width="${CELL}" height="${CELL}" rx="${Math.min(r, 2.5)}" fill="${rs.fill}" fill-opacity="${op.toFixed(2)}" stroke="${rs.stroke}" stroke-width="${thin}"/>`,
          );
        }
      }
    }
    parts.push(chrome.after);
    return parts.join('');
  },
};
