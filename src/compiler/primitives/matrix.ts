import { roleStyle } from '../emit/common.js';
import { type CardSpec, cardBandText, cardChrome, layoutCard, measureCard } from './card.js';
import type { LayoutScale, LeafOf, PrimitiveDef } from './index.js';
import { geometryScale, roundRect } from './shared.js';

type MatrixLeaf = LeafOf<'matrix'>;

const CELL = 15;
const CELL_GAP = 2;

/** Side of a matrix cell: it grows with large type, never below CELL. */
function cellSize(scale: LayoutScale): number {
  return Math.round(CELL * geometryScale(scale));
}

function cardSpec(leaf: MatrixLeaf, scale: LayoutScale): CardSpec {
  const cell = cellSize(scale);
  return {
    framed: !leaf.frameless,
    title: leaf.label,
    titleWrapW: 200,
    icon: leaf.icon,
    graphicW: leaf.cols * cell + (leaf.cols - 1) * CELL_GAP,
    graphicH: leaf.rows * cell + (leaf.rows - 1) * CELL_GAP,
    caption: leaf.sublabel,
  };
}

/** Opacity of the cell at row r, column c of a matrix with this pattern. */
export function matrixIntensity(pattern: MatrixLeaf['pattern'], r: number, c: number): number {
  if (pattern === 'diag') return r === c ? 0.92 : 0.14;
  if (pattern === 'causal') return c <= r ? 0.4 + 0.5 * (c / Math.max(1, r)) : 0.08;
  if (pattern === 'sparse') return (r * 3 + c) % 4 === 0 ? 0.85 : 0.12;
  return 0.22 + 0.65 * (((r * 7 + c * 11) % 9) / 8);
}

/** Matrix card: a cell grid shaded by a dense, causal, diagonal or sparse pattern. */
export const matrixPrimitive: PrimitiveDef<'matrix'> = {
  kind: 'matrix',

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
    const { x: sx, y: sy } = layout.graphic;
    const cell = cellSize(scale);
    for (let r = 0; r < node.rows; r++) {
      for (let c = 0; c < node.cols; c++) {
        parts.push(
          `<rect x="${(sx + c * (cell + CELL_GAP)).toFixed(1)}" y="${(sy + r * (cell + CELL_GAP)).toFixed(1)}" width="${cell}" height="${cell}" rx="2" fill="${rs.stroke}" fill-opacity="${matrixIntensity(node.pattern, r, c).toFixed(2)}"/>`,
        );
      }
    }
    parts.push(chrome.after);
    return parts.join('');
  },
};
