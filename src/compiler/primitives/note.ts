import { roleStyle } from '../emit/common.js';
import type { LayoutScale, LeafOf, PrimitiveDef } from './index.js';
import { CAP_MIDDLE, blockWidth, emitLeftBlock, linesBlock, stackBlocks, textLine, typeScale, wrapBlock, reflowWidth, markStroke } from './shared.js';

type NoteLeaf = LeafOf<'note'>;

const PAD_X = 12;
const PAD_Y = 10;
const MARK_W = 16;
const MAX_LABEL_W = 210;

export type NoteMark = 'check' | 'cross' | 'none';

/**
 * The mark of a note item: its own leading ✓ ✔ ☑ or ✗ ✘ × ✕ decides; an unmarked item of a
 * checklist gets a check, of any other style no mark. Returns the item text without its mark.
 */
export function noteItemMark(item: string, style: NoteLeaf['style']): { mark: NoteMark; text: string } {
  const trimmed = item.trim();
  const m = /^([✓✔☑✗✘×✕])\s*/.exec(trimmed);
  if (m) {
    const mark: NoteMark = '✓✔☑'.includes(m[1]) ? 'check' : 'cross';
    return { mark, text: trimmed.slice(m[0].length) };
  }
  return { mark: style === 'checklist' ? 'check' : 'none', text: trimmed };
}

function noteContent(leaf: NoteLeaf, scale: LayoutScale, labelW: number) {
  const ts = typeScale(scale);
  const label = wrapBlock(leaf.label, labelW, ts.title, 1.22, true)!;
  const items = (leaf.items ?? []).map((it) => noteItemMark(it, leaf.style));
  const anyMark = items.some((it) => it.mark !== 'none');
  const itemBlock = linesBlock(
    items.map((it) => it.text),
    ts.caption,
    1.32,
  );
  const stack = stackBlocks([
    { block: label, gapBefore: 0 },
    { block: itemBlock, gapBefore: 6 },
  ]);
  return { label, items, itemBlock, stack, markW: anyMark ? MARK_W : 0 };
}

/** Note: a callout, checklist or tag with optional items (✓ / ✗ marks drawn as vectors). */
export const notePrimitive: PrimitiveDef<'note'> = {
  kind: 'note',

  measure(leaf, { scale }) {
    const c = noteContent(leaf, scale, reflowWidth(MAX_LABEL_W));
    const w = Math.max(100, Math.ceil(Math.max(blockWidth(c.label), blockWidth(c.itemBlock) + c.markW) + 2 * PAD_X));
    const h = Math.ceil(c.stack.height + 2 * PAD_Y);
    return { w, h, headerH: 0 };
  },

  emit(node, sn, { palette, scale }) {
    const { x, y, w, h } = sn.rect;
    const rs = roleStyle(palette, node.role);
    const c = noteContent(node, scale, Math.max(reflowWidth(MAX_LABEL_W), w - 2 * PAD_X));
    const dash = node.style === 'callout' ? ' stroke-dasharray="4 3"' : '';
    const parts: string[] = [
      `<rect class="a2f-shape" x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${w.toFixed(1)}" height="${h.toFixed(1)}" rx="${palette.radius.md}" fill="${rs.fill}" stroke="${rs.stroke}" stroke-width="${palette.stroke.thin}"${dash}/>`,
    ];
    const top = y + (h - c.stack.height) / 2;
    const [lb, ib] = c.stack.baselines;
    emitLeftBlock(parts, c.label, x + PAD_X, top + lb!, rs.text);
    if (c.itemBlock && ib !== undefined) {
      const fs = c.itemBlock.fontSize;
      c.items.forEach((it, i) => {
        const base = top + ib + i * c.itemBlock!.lineHeight;
        const ix = x + PAD_X;
        const iy = base - CAP_MIDDLE * fs;
        if (it.mark === 'check') {
          parts.push(
            `<path d="M ${ix.toFixed(1)} ${(iy + 0.5).toFixed(1)} L ${(ix + 3.2).toFixed(1)} ${(iy + 3.8).toFixed(1)} L ${(ix + 9.2).toFixed(1)} ${(iy - 3.6).toFixed(1)}" fill="none" stroke="${rs.stroke}" stroke-width="${markStroke(palette, 1.8)}" stroke-linecap="round" stroke-linejoin="round"/>`,
          );
        } else if (it.mark === 'cross') {
          parts.push(
            `<path d="M ${(ix + 1).toFixed(1)} ${(iy - 3.5).toFixed(1)} L ${(ix + 8).toFixed(1)} ${(iy + 3.5).toFixed(1)} M ${(ix + 8).toFixed(1)} ${(iy - 3.5).toFixed(1)} L ${(ix + 1).toFixed(1)} ${(iy + 3.5).toFixed(1)}" fill="none" stroke="${palette.edgeLoss}" stroke-width="${markStroke(palette, 1.8)}" stroke-linecap="round"/>`,
          );
        }
        parts.push(textLine(ix + c.markW, base, it.text, { fontSize: fs, fill: rs.subtext }));
      });
    }
    return parts.join('');
  },
};

