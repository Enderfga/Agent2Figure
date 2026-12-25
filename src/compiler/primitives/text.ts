import { roleStyle } from '../emit/common.js';
import { PX_PER_MM } from '../layout/geometry.js';
import type { LayoutScale, LeafOf, PrimitiveDef } from './index.js';
import { CAPTION_LINE_HEIGHT, anchorShape, blockWidth, emitCenteredBlock, emitLeftBlock, reflowWidth, stackBlocks, typeScale, wrapBlock } from './shared.js';

type TextLeaf = LeafOf<'text'>;

const WRAP = 230;
const PAD = 3;

function content(leaf: TextLeaf, scale: LayoutScale, innerW: number) {
  const ts = typeScale(scale);
  const wrapW = leaf.widthMm !== undefined ? leaf.widthMm * PX_PER_MM : Math.max(reflowWidth(WRAP), innerW);
  const label = wrapBlock(leaf.label, wrapW, ts.title, 1.22, true)!;
  const sub = wrapBlock(leaf.sublabel, wrapW, ts.caption, CAPTION_LINE_HEIGHT);
  const stack = stackBlocks([
    { block: label, gapBefore: 0 },
    { block: sub, gapBefore: 4 },
  ]);
  return { label, sub, stack };
}

/** Words set straight on the page, centered in their place: the label, and a smaller second part. */
export const textPrimitive: PrimitiveDef<'text'> = {
  kind: 'text',

  measure(leaf, { scale, width }) {
    const c = content(leaf, scale, width === undefined ? 0 : width - 2 * PAD);
    const w = Math.ceil(Math.max(blockWidth(c.label), blockWidth(c.sub)) + 2 * PAD);
    return { w: Math.max(w, width ?? 0), h: Math.ceil(c.stack.height + 2 * PAD), headerH: 0 };
  },

  emit(node, sn, { palette, scale }) {
    const rs = roleStyle(palette, node.role);
    const c = content(node, scale, sn.rect.w - 2 * PAD);
    const { x, y, w, h } = sn.rect;
    const top = y + (h - c.stack.height) / 2;
    const [lb, sb] = c.stack.baselines;
    const parts = [anchorShape(sn.anchorRect)];
    if (node.align === 'start') {
      emitLeftBlock(parts, c.label, x + PAD, top + lb!, rs.text, node.strong);
      if (c.sub && sb !== undefined) emitLeftBlock(parts, c.sub, x + PAD, top + sb, rs.subtext);
    } else {
      emitCenteredBlock(parts, c.label, x + w / 2, top + lb!, rs.text, undefined, node.strong);
      if (c.sub && sb !== undefined) emitCenteredBlock(parts, c.sub, x + w / 2, top + sb, rs.subtext);
    }
    return parts.join('');
  },
};
