import { roleStyle } from '../emit/common.js';
import type { Rect, SolvedNode } from '../layout.js';
import { roleSolidFill } from '../palettes.js';
import { PX_PER_MM, round1 } from '../layout/geometry.js';
import type { EmitContext, IntrinsicSize, LayoutScale, LeafOf, MeasureContext } from './index.js';
import {
  CAPTION_LINE_HEIGHT,
  INLINE_ICON_W,
  blockWidth,
  chipSize,
  cornerEmblem,
  emitCenteredBlock,
  emitChip,
  isFrozenBadge,
  linesBlock,
  stackBlocks,
  textBadge,
  typeScale,
  wrapBlock,
  reflowWidth,
} from './shared.js';

/** The rounded text boxes: `module` (emphasis, accent bar, extra lines) and `io` (optionally dashed). */
export type TextBoxLeaf = LeafOf<'module'> | LeafOf<'io'>;

const CHIP_INSET = 8;
const TAB_GAP = 4;

interface BoxMetrics {
  padX: number;
  padY: number;
  maxTextW: number;
}

function boxMetrics(density: MeasureContext['density']): BoxMetrics {
  return density === 'compact' ? { padX: 14, padY: 10, maxTextW: 165 } : { padX: 18, padY: 12, maxTextW: 195 };
}

/** The width a spec asks for, in pixels. */
const fixedWidth = (leaf: TextBoxLeaf) => (leaf.kind === 'module' && leaf.widthMm !== undefined ? Math.round(leaf.widthMm * PX_PER_MM) : undefined);

/** The text stack of a box wrapped for an inner width, and the band its chip reserves on top. */
function boxContent(leaf: TextBoxLeaf, scale: LayoutScale, m: BoxMetrics, placedW: number) {
  const ts = typeScale(scale);
  const fixed = fixedWidth(leaf);
  const innerW = fixed !== undefined ? Math.max(placedW, fixed - 2 * m.padX) : placedW;
  const iconW = leaf.icon ? INLINE_ICON_W : 0;
  const maxTextW = fixed !== undefined ? 0 : reflowWidth(m.maxTextW);
  const sub = wrapBlock(leaf.sublabel, fixed !== undefined ? innerW : Math.max(maxTextW + 16, innerW), ts.caption, CAPTION_LINE_HEIGHT);
  const extra = leaf.kind === 'module' ? linesBlock(leaf.lines, ts.caption, 1.25) : undefined;
  // The label may run as wide as the box its sublabel and lines already make (and 3% wider, which
  // widens the box only that much), so a label a hair wider than its sublabel never wraps
  const contentW = Math.max(blockWidth(sub), blockWidth(extra)) * 1.03;
  const label = wrapBlock(leaf.label, Math.max(maxTextW, innerW, contentW) - iconW, ts.title, 1.24, true)!;
  const stack = stackBlocks([
    { block: label, gapBefore: 0 },
    { block: sub, gapBefore: 5 },
    { block: extra, gapBefore: 7 },
  ]);
  const chipText = textBadge(leaf.badge);
  const chip = chipText ? chipSize(chipText, ts.small) : undefined;
  // A text badge is a tab fully above the box (never on its outline), so labels of peer boxes stay aligned.
  const tab = chip ? chip.h + TAB_GAP : 0;
  return { label, sub, extra, stack, chipText, chip, tab, iconW };
}

/** The box's frame: the placed rect below its badge tab. */
function frameRect(rect: Rect, tab: number): Rect {
  return { x: rect.x, y: round1(rect.y + tab), w: rect.w, h: round1(rect.h - tab) };
}

export function measureTextBox(leaf: TextBoxLeaf, ctx: MeasureContext): IntrinsicSize {
  const m = boxMetrics(ctx.density);
  const c = boxContent(leaf, ctx.scale, m, 0);
  const contentW = Math.max(blockWidth(c.label) + c.iconW, blockWidth(c.sub), blockWidth(c.extra));
  const w = Math.max(fixedWidth(leaf) ?? 92, Math.ceil(contentW + m.padX * 2), c.chip ? Math.ceil(c.chip.w + 2 * CHIP_INSET) : 0);
  const frameH = Math.max(44, Math.ceil(c.stack.height + 2 * m.padY));
  return { w, h: c.tab + frameH, headerH: c.tab, bands: { top: c.tab, mid: frameH, bottom: 0 } };
}

/** The frame is the ink of a text box; a badge tab above it is not. */
export function textBoxAnchor(leaf: TextBoxLeaf, rect: Rect, ctx: MeasureContext): Rect {
  return frameRect(rect, boxContent(leaf, ctx.scale, boxMetrics(ctx.density), 0).tab);
}

/** A text box draws nothing outside its frame but its badge tab, at the right end above it. */
export function textBoxBandText(leaf: TextBoxLeaf, rect: Rect, ctx: MeasureContext): Rect[] {
  const c = boxContent(leaf, ctx.scale, boxMetrics(ctx.density), 0);
  if (!c.chipText || !c.chip) return [];
  return [{ x: rect.x + rect.w - CHIP_INSET - c.chip.w, y: rect.y, w: c.chip.w, h: c.chip.h }];
}

export function emitTextBox(node: TextBoxLeaf, sn: SolvedNode, ctx: EmitContext): string {
  const { palette, scale } = ctx;
  const rs = roleStyle(palette, node.role);
  const roleKey = node.role ?? 'neutral';
  const parts: string[] = [];
  const m = boxMetrics(ctx.density);
  const c = boxContent(node, scale, m, sn.rect.w - 2 * m.padX);
  const frame = frameRect(sn.rect, c.tab);
  const { x, y, w, h } = frame;

  const isSolid = node.kind === 'module' && node.emphasis === 'solid';
  const isHero = node.kind === 'module' && (node.emphasis === 'hero' || isSolid);
  const sw = isSolid ? 0 : isHero ? palette.stroke.emphasis : palette.stroke.frame;
  const dash = node.kind === 'io' && node.dashed ? 'stroke-dasharray="5 3.5"' : '';
  const rx = palette.radius.md;

  if (isHero && !palette.flat) {
    parts.push(
      `<rect x="${(x + 2.5).toFixed(1)}" y="${(y + 3).toFixed(1)}" width="${w.toFixed(1)}" height="${h.toFixed(1)}" rx="${rx}" fill="${rs.stroke}" opacity="${isSolid ? 0.18 : 0.14}"/>`,
    );
  }

  parts.push(
    `<rect class="a2f-shape" x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${w.toFixed(1)}" height="${h.toFixed(1)}" rx="${rx}" ` +
      `fill="${isSolid ? roleSolidFill(rs) : `url(#grad-${roleKey})`}" stroke="${isSolid ? 'none' : rs.stroke}" stroke-width="${sw}" ${dash}/>`,
  );

  if (node.kind === 'module' && node.accentBar && !isSolid) {
    parts.push(`<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="5" height="${h.toFixed(1)}" rx="2.5" fill="${rs.stroke}"/>`);
  }

  const labelFill = isSolid ? '#FFFFFF' : rs.text;
  const subFill = isSolid ? '#F1F5F9' : rs.subtext;

  const top = y + (h - c.stack.height) / 2;
  const cx = x + w / 2;
  const [lb, sb, eb] = c.stack.baselines;
  emitCenteredBlock(parts, c.label, cx, top + lb!, labelFill, node.icon ? { icon: node.icon, color: isSolid ? '#FFFFFF' : rs.stroke } : undefined);
  if (c.sub && sb !== undefined) emitCenteredBlock(parts, c.sub, cx, top + sb, subFill);
  if (c.extra && eb !== undefined) emitCenteredBlock(parts, c.extra, cx, top + eb, subFill);

  if (isFrozenBadge(node.badge)) {
    parts.push(cornerEmblem(frame));
  } else if (c.chipText && c.chip) {
    parts.push(
      emitChip(c.chipText, x + w - CHIP_INSET - c.chip.w, sn.rect.y, scale.badgeFontPx, {
        fill: isSolid ? rs.fill : rs.badgeFill,
        text: isSolid ? rs.text : rs.badgeText,
      }),
    );
  }

  return parts.join('');
}
