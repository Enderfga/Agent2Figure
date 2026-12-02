import { roleStyle } from '../emit/common.js';
import { emitFrozenEmblem } from '../emit/icons.js';
import type { Rect } from '../layout.js';
import { round1 } from '../layout/geometry.js';
import { roleSolidFill } from '../palettes.js';
import type { LayoutScale, LeafOf, PrimitiveDef } from './index.js';
import {
  CAPTION_LINE_HEIGHT,
  INLINE_ICON_W,
  anchorShape,
  blockWidth,
  chipSize,
  emitCenteredBlock,
  emitChip,
  isFrozenBadge,
  stackBlocks,
  textBadge,
  typeScale,
  wrapBlock,
  reflowWidth,
  markStroke,
} from './shared.js';

type TrapezoidLeaf = LeafOf<'trapezoid'>;

const TEXT_PAD_X = 14;
const LABEL_WRAP = 112;
/** The polygon starts 2px inside the funnel box on its tall side. */
const POLY_INSET = 2;

function trapContent(leaf: TrapezoidLeaf, scale: LayoutScale, textW: number) {
  const ts = typeScale(scale);
  const iconW = leaf.icon ? INLINE_ICON_W : 0;
  const wrapW = reflowWidth(LABEL_WRAP);
  const label = wrapBlock(leaf.label, Math.max(wrapW, textW) - iconW, ts.title, 1.18, true)!;
  const sub = wrapBlock(leaf.sublabel, Math.max(wrapW + 18, textW), ts.caption, CAPTION_LINE_HEIGHT);
  const stack = stackBlocks([
    { block: label, gapBefore: 0 },
    { block: sub, gapBefore: 4 },
  ]);
  const chipText = textBadge(leaf.badge);
  const chip = chipText ? chipSize(chipText, ts.small) : undefined;
  // A text badge is a tab fully above the funnel, never on its outline.
  const tab = chip ? chip.h + 7 : 0;
  return { label, sub, stack, iconW, chipText, chip, tab };
}

/** The funnel box inside the placed rect (below the badge tab). */
function funnelBox(rect: Rect, tab: number): Rect {
  return { x: rect.x, y: rect.y + tab, w: rect.w, h: Math.max(40, rect.h - tab) };
}

/** Corners of a funnel polygon: its left side runs from yL0 to yL1 at x0, its right side from yR0 to yR1 at x1. */
export interface FunnelOutline {
  x0: number;
  x1: number;
  yL0: number;
  yL1: number;
  yR0: number;
  yR1: number;
}

/** The polygon drawn in a funnel box: tall on the input side, tapered on the other. */
function funnelOutline(dir: TrapezoidLeaf['dir'], fb: Rect): FunnelOutline {
  const taper = Math.min(22, fb.h * 0.22);
  const top = fb.y + POLY_INSET;
  const bot = fb.y + fb.h - POLY_INSET;
  const compress = dir === 'compress';
  return {
    x0: fb.x,
    x1: fb.x + fb.w,
    yL0: compress ? top : fb.y + taper,
    yL1: compress ? bot : fb.y + fb.h - taper,
    yR0: compress ? fb.y + taper : top,
    yR1: compress ? fb.y + fb.h - taper : bot,
  };
}

/**
 * The polygon of a placed trapezoid, from its anchor rect (the polygon's bounding box). Connector
 * ports land on it: on a slanted top or bottom edge, and within the short side's height.
 */
export function trapezoidOutline(leaf: TrapezoidLeaf, ink: Rect): FunnelOutline {
  return funnelOutline(leaf.dir, { x: ink.x, y: ink.y - POLY_INSET, w: ink.w, h: ink.h + 2 * POLY_INSET });
}

/** Trapezoid: a compressing or expanding encoder/decoder funnel with stacked feature slabs. */
export const trapezoidPrimitive: PrimitiveDef<'trapezoid'> = {
  kind: 'trapezoid',

  measure(leaf, { scale }) {
    const c = trapContent(leaf, scale, 0);
    const w = Math.ceil(Math.max(114, blockWidth(c.label) + c.iconW + 2 * TEXT_PAD_X, blockWidth(c.sub) + 2 * TEXT_PAD_X, c.chip?.w ?? 0));
    const funnelH = Math.max(108, Math.ceil(c.stack.height + 64));
    const h = c.tab + funnelH;
    return {
      w,
      h,
      headerH: c.tab,
      bands: { top: c.tab + POLY_INSET, mid: funnelH - 2 * POLY_INSET, bottom: POLY_INSET },
    };
  },

  // The polygon's bounding box: edges attach to the funnel, never to the badge tab above it.
  anchorRect(leaf, rect, { scale }) {
    const fb = funnelBox(rect, trapContent(leaf, scale, rect.w - 2 * TEXT_PAD_X).tab);
    return { x: fb.x, y: round1(fb.y + POLY_INSET), w: fb.w, h: round1(fb.h - 2 * POLY_INSET) };
  },

  // Outside the funnel it draws only its badge tab, centered above it.
  bandText(leaf, rect, { scale }) {
    const c = trapContent(leaf, scale, rect.w - 2 * TEXT_PAD_X);
    if (isFrozenBadge(leaf.badge) || !c.chipText || !c.chip) return [];
    return [{ x: rect.x + (rect.w - c.chip.w) / 2, y: rect.y, w: c.chip.w, h: c.chip.h }];
  },

  emit(node, sn, { palette, scale }) {
    const { x, w } = sn.rect;
    const rs = roleStyle(palette, node.role);
    const roleKey = node.role ?? 'neutral';
    const parts: string[] = [];
    const c = trapContent(node, scale, w - 2 * TEXT_PAD_X);
    const fb = funnelBox(sn.rect, c.tab);
    const py = fb.y;
    const ph = fb.h;
    parts.push(anchorShape(sn.anchorRect));
    const isSolid = node.emphasis === 'solid';
    const top = py + POLY_INSET;
    const { yL0, yL1, yR0, yR1 } = funnelOutline(node.dir, fb);
    const pts = `${x.toFixed(1)},${yL0.toFixed(1)} ${(x + w).toFixed(1)},${yR0.toFixed(1)} ${(x + w).toFixed(1)},${yR1.toFixed(1)} ${x.toFixed(1)},${yL1.toFixed(1)}`;
    const bPts = `${(x + 2.5).toFixed(1)},${(yL0 + 3).toFixed(1)} ${(x + w + 2.5).toFixed(1)},${(yR0 + 3).toFixed(1)} ${(x + w + 2.5).toFixed(1)},${(yR1 + 3).toFixed(1)} ${(x + 2.5).toFixed(1)},${(yL1 + 3).toFixed(1)}`;
    parts.push(`<polygon points="${bPts}" fill="${rs.stroke}" opacity="${isSolid ? 0.18 : 0.11}"/>`);
    parts.push(
      `<polygon points="${pts}" fill="${isSolid ? roleSolidFill(rs) : `url(#grad-h-${roleKey})`}" stroke="${isSolid ? roleSolidFill(rs) : rs.stroke}" stroke-width="${palette.stroke.frame}" stroke-linejoin="round"/>`,
    );

    // Feature-map slabs (stacked) or stage dividers (funnel) inside the outline
    const stages = node.layers ?? 3;
    if (node.variant !== 'funnel') {
      const slabPadX = 11;
      const availW = Math.max(24, w - slabPadX * 2);
      const slabW = Math.max(8, (availW - (stages - 1) * 7) / stages);
      for (let i = 0; i < stages; i++) {
        const sx = x + slabPadX + i * (slabW + 7);
        const frac = (sx + slabW / 2 - x) / w;
        const topY = yL0 + (yR0 - yL0) * frac + 6;
        const botY = yL1 + (yR1 - yL1) * frac - 6;
        const sh = Math.max(18, botY - topY);
        const op = isSolid ? 0.14 + 0.04 * i : 0.12 + 0.05 * (node.dir === 'compress' ? i : stages - 1 - i);
        parts.push(
          `<rect x="${sx.toFixed(1)}" y="${topY.toFixed(1)}" width="${slabW.toFixed(1)}" height="${sh.toFixed(1)}" rx="3.5" fill="${isSolid ? '#FFFFFF' : rs.stroke}" fill-opacity="${op.toFixed(2)}" stroke="${isSolid ? '#FFFFFF' : rs.stroke}" stroke-opacity="${isSolid ? 0.28 : 0.25}" stroke-width="${markStroke(palette, 0.8)}"/>`,
        );
      }
    } else {
      for (let i = 1; i < stages; i++) {
        const t = i / stages;
        const lx = x + w * t;
        parts.push(
          `<line x1="${lx.toFixed(1)}" y1="${(yL0 + (yR0 - yL0) * t + 4).toFixed(1)}" x2="${lx.toFixed(1)}" y2="${(yL1 + (yR1 - yL1) * t - 4).toFixed(1)}" stroke="${isSolid ? '#FFFFFF' : rs.stroke}" stroke-width="${palette.stroke.hairline}" opacity="0.28" stroke-dasharray="3 3"/>`,
        );
      }
    }

    const stackTop = py + (ph - c.stack.height) / 2;
    const [lb, sb] = c.stack.baselines;
    const textFill = isSolid ? '#FFFFFF' : rs.text;
    emitCenteredBlock(parts, c.label, x + w / 2, stackTop + lb!, textFill, node.icon ? { icon: node.icon, color: isSolid ? '#FFFFFF' : rs.stroke } : undefined);
    if (c.sub && sb !== undefined) emitCenteredBlock(parts, c.sub, x + w / 2, stackTop + sb, isSolid ? '#F1F5F9' : rs.subtext);

    if (isFrozenBadge(node.badge)) {
      // Snowflake pinned on the funnel's tall top corner
      parts.push(emitFrozenEmblem(node.dir === 'compress' ? x + 12 : x + w - 12, top + 3, 10.5, 1.5));
    } else if (c.chipText && c.chip) {
      parts.push(
        emitChip(c.chipText, x + (w - c.chip.w) / 2, sn.rect.y, scale.badgeFontPx, {
          fill: isSolid ? rs.fill : rs.badgeFill,
          stroke: isSolid ? rs.stroke : undefined,
          text: isSolid ? rs.text : rs.badgeText,
        }),
      );
    }
    return parts.join('');
  },
};
