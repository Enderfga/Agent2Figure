import { renderAssetHref } from '../emit/assets.js';
import { areaTint, roleStyle } from '../emit/common.js';
import type { Rect } from '../layout.js';
import type { IntrinsicSize, LayoutScale, LeafOf, PrimitiveDef } from './index.js';
import {
  CAPTION_LINE_HEIGHT,
  CAP_MIDDLE,
  INLINE_ICON_W,
  blockWidth,
  cardShape,
  chipSize,
  cornerEmblem,
  emitCenteredBlock,
  emitChip,
  isFrozenBadge,
  stackBlocks,
  textBadge,
  textLine,
  typeScale,
  wrapBlock,
  reflowWidth,
} from './shared.js';

type AssetLeaf = LeafOf<'asset'>;

const PAD = 7;
const PAD_BOTTOM = 9;
const TEXT_PAD = 8;
const IMAGE_GAP = 8;

export function aspectRatio(aspect: AssetLeaf['aspect']): number {
  switch (aspect) {
    case '1:1':
      return 1;
    case '4:3':
      return 4 / 3;
    case '3:2':
      return 3 / 2;
    case '16:9':
      return 16 / 9;
    case '3:4':
      return 3 / 4;
  }
}

/** Width of the image at the asset's declared size (`fit` starts from md; its row grows it). */
export function assetBaseWidth(size: AssetLeaf['size']): number {
  return size === 'sm' ? 108 : size === 'lg' ? 196 : 144;
}

/** Widest a `fit` image grows. */
export const FIT_MAX_IMAGE_W = 320;

/** Preferred wrap widths of the label and the caption, as cards use them. */
const LABEL_WRAP = 195;
const CAPTION_WRAP = 240;

/**
 * The label and caption stack, the label wrapped at `labelW` and the caption at `captionW` or the
 * label's width, whichever is wider, and the chip band above the image.
 */
function textStack(leaf: AssetLeaf, scale: LayoutScale, labelW: number, captionW: number) {
  const ts = typeScale(scale);
  const iconW = leaf.icon ? INLINE_ICON_W : 0;
  const label = wrapBlock(leaf.label, labelW - iconW, ts.title, 1.2, true)!;
  const caption = wrapBlock(leaf.sublabel, Math.max(captionW, blockWidth(label) + iconW), ts.caption, CAPTION_LINE_HEIGHT);
  const stack = stackBlocks([
    { block: label, gapBefore: 0 },
    { block: caption, gapBefore: 4 },
  ]);
  const chipText = textBadge(leaf.badge);
  const chip = chipText ? chipSize(chipText, ts.small) : undefined;
  return { label, caption, stack, iconW, chipText, chip, chipBand: chip ? chip.h + 5 : 0 };
}

interface AssetLayout {
  image: Rect;
  text: ReturnType<typeof textStack>;
  textTop: number;
}

/**
 * Image box at the declared aspect ratio (or filling the card when the spec asks to crop), then the
 * label and caption, re-wrapped to the card's final width; the group is centered vertically.
 */
function layoutAsset(leaf: AssetLeaf, rect: Rect, scale: LayoutScale): AssetLayout {
  const ar = aspectRatio(leaf.aspect);
  const textW = rect.w - 2 * TEXT_PAD;
  const text = textStack(leaf, scale, textW, textW);
  const innerW = rect.w - 2 * PAD;
  const top = rect.y + PAD + text.chipBand;
  const availH = rect.h - PAD - text.chipBand - IMAGE_GAP - text.stack.height - PAD_BOTTOM;
  let imgW: number;
  let imgH: number;
  if (leaf.fit === 'cover') {
    imgW = innerW;
    imgH = Math.max(24, availH);
  } else {
    imgH = Math.max(24, Math.min(availH, innerW / ar));
    imgW = imgH * ar;
  }
  const groupH = imgH + IMAGE_GAP + text.stack.height;
  const gy = top + Math.max(0, (rect.y + rect.h - PAD_BOTTOM - top - groupH) / 2);
  return {
    image: { x: rect.x + (rect.w - imgW) / 2, y: gy, w: imgW, h: imgH },
    text,
    textTop: gy + imgH + IMAGE_GAP,
  };
}

/**
 * Size of an asset card with its image `imgW` wide at the declared aspect ratio, its label wrapped
 * at `labelW` and its caption at `captionW`.
 */
function assetCardSize(leaf: AssetLeaf, scale: LayoutScale, imgW: number, labelW: number, captionW: number): IntrinsicSize {
  const imgH = Math.round(imgW / aspectRatio(leaf.aspect));
  const t = textStack(leaf, scale, labelW, captionW);
  const w = Math.ceil(
    Math.max(
      imgW + 2 * PAD,
      blockWidth(t.label) + t.iconW + 2 * TEXT_PAD,
      blockWidth(t.caption) + 2 * TEXT_PAD,
      t.chip ? t.chip.w + 2 * PAD : 0,
    ),
  );
  const h = Math.ceil(PAD + t.chipBand + imgH + IMAGE_GAP + t.stack.height + PAD_BOTTOM);
  return { w, h, headerH: 0 };
}

/**
 * Size of an asset card whose image is at least `imgW` wide: the image spans the card's text
 * column, so a label or caption wider than the image never leaves bands of empty card beside it.
 */
export function measureAssetAt(leaf: AssetLeaf, scale: LayoutScale, imgW: number): IntrinsicSize {
  return assetCardAt(leaf, scale, imgW).size;
}

/** {@link measureAssetAt}, with the width its image is drawn at (at least `imgW`: it spans the text column). */
function assetCardAt(leaf: AssetLeaf, scale: LayoutScale, imgW: number): { size: IntrinsicSize; imageW: number } {
  // Wrapped like a card: the label at its preferred width (or the image's), the caption wider still.
  const labelW = Math.max(imgW, reflowWidth(LABEL_WRAP));
  const captionW = Math.max(imgW, reflowWidth(CAPTION_WRAP));
  const t = textStack(leaf, scale, labelW, captionW);
  // The image grows to the measured text blocks, never to the preferred wrap widths themselves.
  const column = Math.max(blockWidth(t.label) + t.iconW + 2 * (TEXT_PAD - PAD), blockWidth(t.caption) + 2 * (TEXT_PAD - PAD), t.chip?.w ?? 0);
  const imageW = Math.max(imgW, column);
  return { size: assetCardSize(leaf, scale, imageW, labelW, captionW), imageW };
}

/** Size of an asset card placed `width` wide: its image fills the card at its aspect ratio, as layoutAsset draws it. */
export function measureAssetAtWidth(leaf: AssetLeaf, scale: LayoutScale, width: number): IntrinsicSize {
  const textW = width - 2 * TEXT_PAD;
  return assetCardSize(leaf, scale, width - 2 * PAD, textW, textW);
}

/**
 * Size of a `fit` asset card that is about `targetH` tall: the image grows (at its aspect ratio,
 * between md and FIT_MAX_IMAGE_W wide) to take what the label and caption leave. The text overhead
 * is measured on the card as drawn, whose image spans the text column (wider than md under a long
 * label), and measured again at the chosen width, where the label may wrap into fewer lines.
 */
export function measureAssetForHeight(leaf: AssetLeaf, scale: LayoutScale, targetH: number): IntrinsicSize {
  const ar = aspectRatio(leaf.aspect);
  let imgW = assetBaseWidth('md');
  let card = assetCardAt(leaf, scale, imgW);
  for (let i = 0; i < 3; i++) {
    const overhead = card.size.h - Math.round(card.imageW / ar);
    const next = Math.round(Math.max(assetBaseWidth('md'), Math.min(FIT_MAX_IMAGE_W, (targetH - overhead) * ar)));
    if (next === imgW) break;
    imgW = next;
    card = assetCardAt(leaf, scale, imgW);
  }
  return card.size;
}

/** Image asset card: an embedded raster or vector image (or its placeholder), its label and caption. */
export const assetPrimitive: PrimitiveDef<'asset'> = {
  kind: 'asset',

  measure(leaf, { scale, width }): IntrinsicSize {
    const own = measureAssetAt(leaf, scale, assetBaseWidth(leaf.size));
    // Placed wider (a stretched column or grid cell): the image grows with the card
    return width !== undefined && width > own.w ? measureAssetAtWidth(leaf, scale, width) : own;
  },

  emit(node, sn, { palette, scale, defs, opts }) {
    const { x, y, w } = sn.rect;
    const rs = roleStyle(palette, node.role);
    const ts = typeScale(scale);
    const parts: string[] = [];
    const { image, text, textTop } = layoutAsset(node, sn.rect, scale);
    const clipId = `clip-${node.id.replace(/[^A-Za-z0-9_-]/g, '_')}`;
    const r = palette.radius.sm + 2;
    const box = `x="${image.x.toFixed(1)}" y="${image.y.toFixed(1)}" width="${image.w.toFixed(1)}" height="${image.h.toFixed(1)}"`;

    parts.push(cardShape(sn.rect, palette.radius.md, rs.stroke, palette.stroke.frame));

    const href = node.src ? renderAssetHref(node.src, opts) : null;
    if (href) {
      defs.push(`<clipPath id="${clipId}"><rect ${box} rx="${r}"/></clipPath>`);
      const par = node.fit === 'cover' ? 'xMidYMid slice' : 'xMidYMid meet';
      parts.push(
        `<image href="${href}" ${box} preserveAspectRatio="${par}" clip-path="url(#${clipId})"/>`,
        `<rect ${box} rx="${r}" fill="none" stroke="${rs.stroke}" stroke-width="${palette.stroke.hairline}" opacity="0.5"/>`,
      );
    } else {
      // Placeholder until the asset is generated
      parts.push(
        `<rect ${box} rx="${r}" fill="${areaTint(rs)}" stroke="${rs.stroke}" stroke-width="${palette.stroke.thin}" stroke-dasharray="4 3"/>`,
        textLine(image.x + image.w / 2, image.y + image.h / 2 + CAP_MIDDLE * ts.small, '[visual asset]', {
          fontSize: ts.small,
          fill: rs.subtext,
          anchor: 'middle',
        }),
      );
    }

    const [lb, cb] = text.stack.baselines;
    emitCenteredBlock(parts, text.label, x + w / 2, textTop + lb!, rs.text, node.icon ? { icon: node.icon, color: rs.stroke } : undefined);
    if (text.caption && cb !== undefined) emitCenteredBlock(parts, text.caption, x + w / 2, textTop + cb, rs.subtext);

    if (isFrozenBadge(node.badge)) {
      parts.push(cornerEmblem(sn.rect));
    } else if (text.chipText && text.chip) {
      parts.push(emitChip(text.chipText, x + w - PAD - text.chip.w, y + PAD - 2, ts.small, { fill: rs.badgeFill, text: rs.badgeText }));
    }
    return parts.join('');
  },
};
