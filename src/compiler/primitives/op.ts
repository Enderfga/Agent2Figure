import { roleStyle } from '../emit/common.js';
import type { Rect } from '../layout.js';
import { round1 } from '../layout/geometry.js';
import { measureTextWidth } from '../text-measure.js';
import type { LeafOf, PrimitiveDef } from './index.js';
import { CAP_MIDDLE, textLine, markStroke } from './shared.js';

const VECTOR_SYMBOLS = new Set(['+', '⊕', '×', '⊗', '⊙', '·']);

function isPill(leaf: LeafOf<'op'>): boolean {
  const sym = leaf.symbol.trim();
  return leaf.shape === 'pill' || (!VECTOR_SYMBOLS.has(sym) && sym.length > 2);
}

/** The drawn shape at its own size (a circle's bounding square, or the pill), centered in the placed rect. */
function opShape(rect: Rect, size: { w: number; h: number }): Rect {
  const w = Math.min(rect.w, size.w);
  const h = Math.min(rect.h, size.h);
  return { x: round1(rect.x + (rect.w - w) / 2), y: round1(rect.y + (rect.h - h) / 2), w, h };
}

function opSize(leaf: LeafOf<'op'>, baseFontPx: number): { w: number; h: number } {
  const symW = measureTextWidth(leaf.symbol, baseFontPx, { bold: true });
  if (isPill(leaf)) return { w: Math.max(48, Math.ceil(symW + 22)), h: 34 };
  const d = Math.max(36, Math.ceil(symW + 18));
  return { w: d, h: d };
}

/**
 * Operator node: a circle with a pure-vector ⊕ ⊗ ⊙ + × glyph, or a pill for longer symbols. It
 * keeps its size: parents center it rather than stretch it.
 */
export const opPrimitive: PrimitiveDef<'op'> = {
  kind: 'op',

  measure(leaf, { scale }) {
    const { w, h } = opSize(leaf, scale.baseFontPx);
    return { w, h, headerH: 0, rigid: true };
  },

  anchorRect(leaf, rect, { scale }) {
    return opShape(rect, opSize(leaf, scale.baseFontPx));
  },

  emit(node, sn, { palette, scale }) {
    const rs = roleStyle(palette, node.role);
    const parts: string[] = [];
    const shape = opShape(sn.rect, opSize(node, scale.baseFontPx));
    const cx = shape.x + shape.w / 2;
    const cy = shape.y + shape.h / 2;
    const rad = Math.min(shape.w, shape.h) / 2;
    const sym = node.symbol.trim();
    const sw = palette.stroke.frame;
    if (isPill(node)) {
      parts.push(
        `<rect class="a2f-shape" x="${shape.x.toFixed(1)}" y="${shape.y.toFixed(1)}" width="${shape.w.toFixed(1)}" height="${shape.h.toFixed(1)}" rx="${(shape.h / 2).toFixed(1)}" fill="${rs.fill}" stroke="${rs.stroke}" stroke-width="${sw}"/>`,
      );
    } else {
      parts.push(
        `<circle class="a2f-shape" cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="${rad.toFixed(1)}" fill="${rs.fill}" stroke="${rs.stroke}" stroke-width="${sw}"/>`,
      );
    }
    if (sym === '+' || sym === '⊕') {
      const arm = rad * 0.48;
      parts.push(
        `<path d="M ${(cx - arm).toFixed(1)} ${cy.toFixed(1)} H ${(cx + arm).toFixed(1)} M ${cx.toFixed(1)} ${(cy - arm).toFixed(1)} V ${(cy + arm).toFixed(1)}" stroke="${rs.text}" stroke-width="${markStroke(palette, 2.1)}" stroke-linecap="round"/>`,
      );
    } else if (sym === '×' || sym === '⊗') {
      const arm = rad * 0.4;
      parts.push(
        `<path d="M ${(cx - arm).toFixed(1)} ${(cy - arm).toFixed(1)} L ${(cx + arm).toFixed(1)} ${(cy + arm).toFixed(1)} M ${(cx + arm).toFixed(1)} ${(cy - arm).toFixed(1)} L ${(cx - arm).toFixed(1)} ${(cy + arm).toFixed(1)}" stroke="${rs.text}" stroke-width="${markStroke(palette, 2.1)}" stroke-linecap="round"/>`,
      );
    } else if (sym === '⊙' || sym === '·') {
      parts.push(`<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="3.2" fill="${rs.text}"/>`);
    } else {
      parts.push(textLine(cx, cy + CAP_MIDDLE * scale.baseFontPx, node.symbol, { fontSize: scale.baseFontPx, fill: rs.text, bold: true, anchor: 'middle' }));
    }
    return parts.join('');
  },
};
