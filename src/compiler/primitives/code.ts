import { roleStyle } from '../emit/common.js';
import { emitMicroIcon } from '../emit/icons.js';
import type { LayoutScale, LeafOf, PrimitiveDef } from './index.js';
import {
  LABEL_BOLD,
  CAP_MIDDLE,
  ICON_RADIUS,
  INLINE_ICON_W,
  TEXT_ASCENT,
  blockInkHeight,
  blockWidth,
  cardHeaderLayout,
  emitLeftBlock,
  linesBlock,
  textLine,
  typeScale,
} from './shared.js';

type CodeLeaf = LeafOf<'code'>;

const PAD_X = 12;
const HEADER_PAD_Y = 6;
const HEADER_GAP = 16;
const BODY_PAD_Y = 10;
/** Widest a header runs on one line before its badge moves under the title. */
const HEADER_PREFERRED_W = 240;

/**
 * Header strip: icon and bold title on the left and the regular badge on the right, on one line
 * when the card's width holds both, else the badge on a second line, right-aligned.
 */
function header(leaf: CodeLeaf, scale: LayoutScale, bodyW: number) {
  const ts = typeScale(scale);
  const has = Boolean(leaf.title || leaf.badge);
  const iconW = leaf.icon ? INLINE_ICON_W : 0;
  const hl = cardHeaderLayout({
    title: leaf.title,
    badge: leaf.badge,
    titleFs: ts.title,
    badgeFs: ts.small,
    iconW,
    gap: HEADER_GAP,
    padY: HEADER_PAD_Y,
    bodyW,
    preferredW: HEADER_PREFERRED_W,
  });
  return { has, h: has ? hl.h : 0, minW: has ? hl.minW + 2 * PAD_X : 0, iconW, hl };
}

function body(leaf: CodeLeaf, scale: LayoutScale) {
  return linesBlock(leaf.lines, typeScale(scale).caption, 1.38, { mono: true })!;
}

/** Code card: monospace lines under an optional header strip (icon, title, badge). */
export const codePrimitive: PrimitiveDef<'code'> = {
  kind: 'code',

  measure(leaf, { scale }) {
    const b = body(leaf, scale);
    const hd = header(leaf, scale, blockWidth(b));
    const w = Math.ceil(Math.max(150, blockWidth(b) + 2 * PAD_X, hd.minW));
    const h = Math.ceil(hd.h + BODY_PAD_Y + blockInkHeight(b) + BODY_PAD_Y + 2);
    return { w, h, headerH: hd.h };
  },

  emit(node, sn, { palette, scale }) {
    const { x, y, w, h } = sn.rect;
    const rs = roleStyle(palette, node.role);
    const ts = typeScale(scale);
    const rx = palette.radius.md;
    const parts: string[] = [
      `<rect class="a2f-shape" x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${w.toFixed(1)}" height="${h.toFixed(1)}" rx="${rx}" fill="#F8FAFC" stroke="${rs.stroke}" stroke-width="${palette.stroke.frame}"/>`,
    ];
    const b = body(node, scale);
    const hd = header(node, scale, blockWidth(b));
    if (hd.has) {
      const hb = y + hd.h;
      const hdrD = `M ${(x + rx).toFixed(1)} ${y.toFixed(1)} H ${(x + w - rx).toFixed(1)} Q ${(x + w).toFixed(1)} ${y.toFixed(1)} ${(x + w).toFixed(1)} ${(y + rx).toFixed(1)} V ${hb.toFixed(1)} H ${x.toFixed(1)} V ${(y + rx).toFixed(1)} Q ${x.toFixed(1)} ${y.toFixed(1)} ${(x + rx).toFixed(1)} ${y.toFixed(1)} Z`;
      parts.push(
        `<path d="${hdrD}" fill="${rs.fill}"/>`,
        `<line x1="${x.toFixed(1)}" y1="${hb.toFixed(1)}" x2="${(x + w).toFixed(1)}" y2="${hb.toFixed(1)}" stroke="${rs.stroke}" stroke-width="${palette.stroke.hairline}"/>`,
      );
      const baseline = y + hd.hl.titleBaseline;
      let tx = x + PAD_X;
      if (node.icon) {
        parts.push(emitMicroIcon(node.icon, tx + ICON_RADIUS, baseline - CAP_MIDDLE * ts.title, rs.stroke, ICON_RADIUS));
        tx += hd.iconW;
      }
      if (node.title) parts.push(textLine(tx, baseline, node.title, { fontSize: ts.title, fill: rs.text, bold: LABEL_BOLD }));
      if (node.badge) {
        // The badge is secondary to the title: smaller and regular weight
        parts.push(textLine(x + w - PAD_X, y + hd.hl.badgeBaseline, node.badge, { fontSize: ts.small, fill: rs.subtext, anchor: 'end' }));
      }
    }
    emitLeftBlock(parts, b, x + PAD_X, y + hd.h + BODY_PAD_Y + TEXT_ASCENT * b.fontSize, palette.ink);
    return parts.join('');
  },
};
