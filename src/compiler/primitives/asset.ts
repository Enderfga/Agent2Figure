import { jpegTraits, rasterPixelSize, readAssetDataUri, readAssetFile } from '../../assets/image-file.js';
import { type FigureSpec, type LayoutNode, isContainerNode } from '../../spec/schema.js';
import { renderAssetHref } from '../emit/assets.js';
import { areaTint, roleStyle } from '../emit/common.js';
import type { Rect } from '../layout.js';
import { PX_PER_MM } from '../layout/geometry.js';
import type { Palette } from '../palettes.js';
import type { IntrinsicSize, LayoutScale, LeafOf, PrimitiveDef } from './index.js';
import {
  CAPTION_LINE_HEIGHT,
  anchorShape,
  CAP_MIDDLE,
  INLINE_ICON_W,
  blockWidth,
  cardShape,
  chipSize,
  cornerEmblem,
  emitCenteredBlock,
  emitChip,
  isFrozenBadge,
  roundRect,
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

/** Space around the image: a bare picture without a card or a label has none. */
const bare = (leaf: AssetLeaf) => Boolean(leaf.frameless && !leaf.label && !leaf.sublabel);
const padOf = (leaf: AssetLeaf) => (bare(leaf) ? 0 : PAD);
const belowOf = (leaf: AssetLeaf) => (bare(leaf) ? 0 : PAD_BOTTOM);
const gapOf = (leaf: AssetLeaf) => (leaf.label || leaf.sublabel ? IMAGE_GAP : 0);

/** Shape of what is shown of the image file (after `crop`), attached to the compile's copy of the node before layout. */
const NATURAL: unique symbol = Symbol('a2f.assetShape');
type ShapedAsset = AssetLeaf & { [NATURAL]?: number };

/** Width over height of an SVG document's viewBox (or its width and height). */
export function svgShape(text: string): number | null {
  const root = /<svg\b[^>]*>/.exec(text)?.[0] ?? '';
  const vb = /\sviewBox\s*=\s*["']([^"']+)["']/.exec(root)?.[1].trim().split(/[\s,]+/).map(Number);
  if (vb?.length === 4 && vb[2] > 0 && vb[3] > 0) return vb[2] / vb[3];
  const [w, h] = ['width', 'height'].map((k) => parseFloat(new RegExp(`\\s${k}\\s*=\\s*["']([^"']+)`).exec(root)?.[1] ?? ''));
  return w > 0 && h > 0 ? w / h : null;
}

/**
 * Reads the shape of every image whose drawing depends on it (`natural` aspect, `crop`, `marks`),
 * before layout measures it. Relative paths are resolved against `baseDir`; an image that cannot be
 * read keeps the 4:3 box of its placeholder.
 */
export function resolveAssetShapes(spec: FigureSpec, baseDir?: string, confineTo?: string): { spec: FigureSpec; warnings: string[] } {
  const warnings: string[] = [];
  let changed = false;
  const visit = (n: LayoutNode): LayoutNode => {
    if (isContainerNode(n)) {
      const children = n.children.map(visit);
      return children.some((c, i) => c !== n.children[i]) ? { ...n, children } : n;
    }
    if (n.kind !== 'asset' || !n.src || /^https?:/i.test(n.src)) return n;
    const read = n.src.startsWith('data:') ? readAssetDataUri(n.src) : readAssetFile(n.src, { baseDir, confineTo });
    const file = 'file' in read ? read.file : 'data' in read ? read : null;
    const name = JSON.stringify(n.src.slice(0, 80));
    if (file?.type === 'svg' && /<image\b/.test(new TextDecoder().decode(file.data))) {
      warnings.push(`asset "${n.id}": the picture inside ${name} is not drawn in the PNG; use kind "symbol" for an SVG that holds a picture, or the picture itself`);
    }
    if (file?.type === 'webp') warnings.push(`asset "${n.id}": a WebP image is not drawn in the PNG preview or by TeX; save ${name} as PNG or JPEG`);
    if (file?.type === 'jpeg' && jpegTraits(file.data).orientation > 1) {
      warnings.push(`asset "${n.id}": ${name} is stored rotated (EXIF orientation), which comes out differently in PNG and PDF; open it and save an upright copy`);
    }
    if (n.aspect !== 'natural' && !n.crop && !n.marks) return n;
    const px = file ? (file.type === 'svg' ? null : rasterPixelSize(file.data, file.type)) : null;
    const shape = px ? px.width / px.height : file?.type === 'svg' ? svgShape(new TextDecoder().decode(file.data)) : null;
    if (!shape) {
      if (n.aspect === 'natural') warnings.push(`asset "${n.id}": the shape of ${name} could not be read; drawn at 4:3`);
      return n;
    }
    changed = true;
    const [l, t, r, b] = n.crop ?? [0, 0, 1, 1];
    const shaped: ShapedAsset = { ...n, [NATURAL]: (shape * (r - l)) / (b - t) };
    return shaped;
  };
  const root = visit(spec.root);
  return { spec: changed ? { ...spec, root } : spec, warnings };
}

/**
 * Where what is shown of the picture lies: inside its box, or around it when it covers the box. The
 * box itself when the shape of the file is not known.
 */
function pictureRect(leaf: AssetLeaf, box: Rect): Rect {
  const shape = (leaf as ShapedAsset)[NATURAL];
  if (!shape || leaf.aspect === 'natural') return box;
  const wider = shape > box.w / box.h;
  const w = wider === covers(leaf) ? box.h * shape : box.w;
  const h = w / shape;
  return { x: box.x + (box.w - w) / 2, y: box.y + (box.h - h) / 2, w, h };
}

/** Patches are cut from the box, so the image has to fill it. */
const covers = (leaf: AssetLeaf) => leaf.fit === 'cover' || Boolean(leaf.patches);

/** The part of the box a reader sees the picture in, which marks are placed on. */
const shownRect = (leaf: AssetLeaf, box: Rect) => (covers(leaf) ? box : pictureRect(leaf, box));

export function aspectRatio(leaf: AssetLeaf): number {
  switch (leaf.aspect) {
    case 'natural':
      return Math.min(8, Math.max(0.125, (leaf as ShapedAsset)[NATURAL] ?? 4 / 3));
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
function imageWidth(leaf: AssetLeaf): number {
  return leaf.widthMm !== undefined ? leaf.widthMm * PX_PER_MM : assetBaseWidth(leaf.size);
}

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
  const label = wrapBlock(leaf.label, labelW - iconW, ts.title, 1.2, true);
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
  const ar = aspectRatio(leaf);
  const textW = rect.w - 2 * TEXT_PAD;
  const text = textStack(leaf, scale, textW, textW);
  const innerW = rect.w - 2 * padOf(leaf);
  const top = rect.y + padOf(leaf) + text.chipBand;
  const availH = rect.h - padOf(leaf) - text.chipBand - gapOf(leaf) - text.stack.height - belowOf(leaf);
  let imgW: number;
  let imgH: number;
  if (leaf.fit === 'cover') {
    imgW = innerW;
    imgH = Math.max(24, availH);
  } else {
    const most = leaf.widthMm !== undefined ? Math.min(innerW, leaf.widthMm * PX_PER_MM) : innerW;
    imgH = Math.max(Math.min(24, most / ar), Math.min(availH, most / ar));
    imgW = imgH * ar;
  }
  const groupH = imgH + gapOf(leaf) + text.stack.height;
  const gy = top + Math.max(0, (rect.y + rect.h - belowOf(leaf) - top - groupH) / 2);
  const above = leaf.labelSide === 'top' ? text.stack.height + gapOf(leaf) : 0;
  return {
    image: { x: rect.x + (rect.w - imgW) / 2, y: gy + above, w: imgW, h: imgH },
    text,
    textTop: above ? gy : gy + imgH + gapOf(leaf),
  };
}

/**
 * Size of an asset card with its image `imgW` wide at the declared aspect ratio, its label wrapped
 * at `labelW` and its caption at `captionW`.
 */
function assetCardSize(leaf: AssetLeaf, scale: LayoutScale, imgW: number, labelW: number, captionW: number): IntrinsicSize {
  const imgH = Math.round(imgW / aspectRatio(leaf));
  const t = textStack(leaf, scale, labelW, captionW);
  const w = Math.ceil(
    Math.max(
      imgW + 2 * padOf(leaf),
      blockWidth(t.label) + t.iconW + 2 * TEXT_PAD,
      blockWidth(t.caption) + 2 * TEXT_PAD,
      t.chip ? t.chip.w + 2 * padOf(leaf) : 0,
    ),
  );
  const h = Math.ceil(padOf(leaf) + t.chipBand + imgH + gapOf(leaf) + t.stack.height + belowOf(leaf));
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
  const column = Math.max(blockWidth(t.label) + t.iconW + 2 * (TEXT_PAD - padOf(leaf)), blockWidth(t.caption) + 2 * (TEXT_PAD - padOf(leaf)), t.chip?.w ?? 0);
  // A width in mm is what it prints at, whatever the label needs
  const imageW = leaf.widthMm !== undefined ? imgW : Math.max(imgW, column);
  return { size: assetCardSize(leaf, scale, imageW, labelW, captionW), imageW };
}

/** Size of an asset card placed `width` wide: its image fills the card at its aspect ratio, as layoutAsset draws it. */
export function measureAssetAtWidth(leaf: AssetLeaf, scale: LayoutScale, width: number): IntrinsicSize {
  const textW = width - 2 * TEXT_PAD;
  return assetCardSize(leaf, scale, width - 2 * padOf(leaf), textW, textW);
}

/**
 * Size of a `fit` asset card that is about `targetH` tall: the image grows (at its aspect ratio,
 * between md and FIT_MAX_IMAGE_W wide) to take what the label and caption leave. The text overhead
 * is measured on the card as drawn, whose image spans the text column (wider than md under a long
 * label), and measured again at the chosen width, where the label may wrap into fewer lines.
 */
export function measureAssetForHeight(leaf: AssetLeaf, scale: LayoutScale, targetH: number): IntrinsicSize {
  const ar = aspectRatio(leaf);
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

/** Patch cuts (white gaps), covered patches and outlined patches, drawn over the image they belong to. */
function patchOverlay(leaf: AssetLeaf, image: Rect, palette: Palette): string {
  const { rows, cols } = leaf.patches!;
  const pw = image.w / cols;
  const ph = image.h / rows;
  const gap = Math.max(1, Math.min(3, Math.min(pw, ph) * 0.07));
  const n = rows * cols;
  const box = (i: number, inset: number) =>
    `x="${(image.x + (i % cols) * pw + inset).toFixed(1)}" y="${(image.y + Math.floor(i / cols) * ph + inset).toFixed(1)}" width="${(pw - 2 * inset).toFixed(1)}" height="${(ph - 2 * inset).toFixed(1)}"`;
  const out: string[] = [];
  for (const i of new Set(leaf.maskedPatches ?? [])) if (i < n) out.push(`<rect ${box(i, 0)} fill="#BDBDBD"/>`);
  let cuts = '';
  for (let c = 1; c < cols; c++) cuts += `M ${(image.x + c * pw).toFixed(1)} ${image.y.toFixed(1)} V ${(image.y + image.h).toFixed(1)} `;
  for (let r = 1; r < rows; r++) cuts += `M ${image.x.toFixed(1)} ${(image.y + r * ph).toFixed(1)} H ${(image.x + image.w).toFixed(1)} `;
  if (cuts) out.push(`<path d="${cuts.trim()}" fill="none" stroke="${palette.background}" stroke-width="${gap.toFixed(1)}"/>`);
  for (const i of new Set(leaf.focusPatches ?? [])) {
    if (i < n) out.push(`<rect ${box(i, 0)} fill="none" stroke="${palette.roles.accent.stroke}" stroke-width="${palette.stroke.emphasis}"/>`);
  }
  return `<g class="a2f-patches">${out.join('')}</g>`;
}

/** The box of one mark (by its id) in a placed asset: where a zoom edge opens from. */
export function assetMarkRect(leaf: AssetLeaf, rect: Rect, scale: LayoutScale, id: string): Rect | undefined {
  const m = leaf.marks?.find((k) => k.id === id);
  if (!m) return undefined;
  const image = shownRect(leaf, layoutAsset(leaf, rect, scale).image);
  const w = m.shape === 'dot' ? 0 : (m.size?.[0] ?? 0.12) * image.w;
  const h = m.shape === 'box' ? (m.size?.[1] ?? 0.12) * image.h : w;
  return { x: image.x + m.at[0] * image.w - w / 2, y: image.y + m.at[1] * image.h - h / 2, w, h };
}

/** Points, rings and boxes over the image, each with its label beside it, and the corner tag. */
function markOverlay(leaf: AssetLeaf, image: Rect, palette: Palette, small: number): string {
  const out: string[] = [];
  const halo = `stroke="#FFFFFF" stroke-width="${(palette.stroke.thin * 2.2).toFixed(1)}"`;
  for (const m of leaf.marks ?? []) {
    const rs = roleStyle(palette, m.role ?? 'accent');
    const [x, y] = [image.x + m.at[0] * image.w, image.y + m.at[1] * image.h];
    let reach = small * 0.32;
    if (m.shape === 'dot') {
      out.push(`<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${reach.toFixed(1)}" fill="${rs.stroke}" ${halo}/>`);
    } else {
      const w = (m.size?.[0] ?? 0.12) * image.w;
      const h = m.shape === 'ring' ? w : (m.size?.[1] ?? 0.12) * image.h;
      reach = w / 2;
      const shape =
        m.shape === 'ring'
          ? `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${(w / 2).toFixed(1)}"`
          : `<rect x="${(x - w / 2).toFixed(1)}" y="${(y - h / 2).toFixed(1)}" width="${w.toFixed(1)}" height="${h.toFixed(1)}"`;
      out.push(`${shape} fill="none" stroke="#FFFFFF" stroke-width="${(palette.stroke.emphasis * 1.9).toFixed(1)}"/>`, `${shape} fill="none" stroke="${rs.stroke}" stroke-width="${palette.stroke.emphasis}"/>`);
    }
    if (m.label) {
      // On the side with room, on a chip so that it reads over any picture
      const chip = chipSize(m.label, small);
      const left = m.labelSide ? m.labelSide === 'left' : x + reach + 3 + chip.w > image.x + image.w;
      const cx = left ? x - reach - 3 - chip.w : x + reach + 3;
      const cy = Math.max(image.y + 1, Math.min(image.y + image.h - chip.h - 1, y - chip.h / 2));
      out.push(emitChip(m.label, Math.max(image.x + 1, cx), cy, small, { fill: '#FFFFFF', text: rs.text }));
    }
  }
  if (leaf.tag) {
    const rs = roleStyle(palette, leaf.role);
    out.push(emitChip(leaf.tag, image.x + 3, image.y + 3, small, { fill: leaf.role ? rs.stroke : '#FFFFFF', text: leaf.role ? '#FFFFFF' : palette.ink }));
  }
  return `<g class="a2f-marks a2f-decoration">${out.join('')}</g>`;
}

/** Image asset card: an embedded raster or vector image (or its placeholder), its label and caption. */
export const assetPrimitive: PrimitiveDef<'asset'> = {
  kind: 'asset',

  measure(leaf, { scale, width }): IntrinsicSize {
    const own = measureAssetAt(leaf, scale, imageWidth(leaf));
    // Placed wider (a stretched column or grid cell): the image grows with the card
    return width !== undefined && width > own.w ? measureAssetAtWidth(leaf, scale, width) : own;
  },

  anchorRect(leaf, rect, { scale }) {
    return leaf.frameless ? roundRect(layoutAsset(leaf, rect, scale).image) : rect;
  },

  emit(node, sn, { palette, scale, defs, opts }) {
    const { x, y, w } = sn.rect;
    const rs = roleStyle(palette, node.role);
    const ts = typeScale(scale);
    const parts: string[] = [];
    const { image, text, textTop } = layoutAsset(node, sn.rect, scale);
    const clipId = `clip-${node.id.replace(/[^A-Za-z0-9_-]/g, '_')}`;
    const plain = Boolean(node.frameless && node.aspect === 'natural');
    const r = plain ? 0 : palette.radius.sm + 2;
    const box = `x="${image.x.toFixed(1)}" y="${image.y.toFixed(1)}" width="${image.w.toFixed(1)}" height="${image.h.toFixed(1)}"`;

    parts.push(node.frameless ? anchorShape(image) : cardShape(sn.rect, palette.radius.md, rs.stroke, palette.stroke.frame));

    // Enough pixels for 300 dpi at the printed size
    const [cl, ct, cr, cb] = node.crop ?? [0, 0, 1, 1];
    // A crop draws the whole image larger, with what is shown of it as the window
    const part = node.crop ? pictureRect(node, image) : image;
    const full = { w: part.w / (cr - cl), h: part.h / (cb - ct) };
    const minPx = Math.ceil(((Math.max(full.w, full.h) / PX_PER_MM) / 25.4) * 300);
    const href = node.src ? renderAssetHref(node.src, { ...opts, minPx }) : null;
    if (href) {
      const window = node.crop ? shownRect(node, image) : image;
      const windowBox = window === image ? box : `x="${window.x.toFixed(1)}" y="${window.y.toFixed(1)}" width="${window.w.toFixed(1)}" height="${window.h.toFixed(1)}"`;
      defs.push(`<clipPath id="${clipId}"><rect ${windowBox} rx="${r}"/></clipPath>`);
      const par = covers(node) ? 'xMidYMid slice' : 'xMidYMid meet';
      const placed = node.crop
        ? `x="${(part.x - cl * full.w).toFixed(1)}" y="${(part.y - ct * full.h).toFixed(1)}" width="${full.w.toFixed(1)}" height="${full.h.toFixed(1)}" preserveAspectRatio="${(node as ShapedAsset)[NATURAL] ? 'none' : par}"`
        : `${box} preserveAspectRatio="${par}"`;
      parts.push(
        `<image href="${href}" ${placed} clip-path="url(#${clipId})"/>`,
        // A bare picture at its own shape is shown as it is: a render on white gets no box around it
        ...(plain && !node.role ? [] : [`<rect ${box} rx="${r}" fill="none" stroke="${rs.stroke}" stroke-width="${node.role && plain ? palette.stroke.emphasis : palette.stroke.hairline}"${plain ? '' : ' opacity="0.5"'}/>`]),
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

    if (node.patches) parts.push(patchOverlay(node, image, palette));
    if (node.marks?.length || node.tag) parts.push(markOverlay(node, href ? shownRect(node, image) : image, palette, ts.small));

    const [lb, captionBase] = text.stack.baselines;
    if (text.label && lb !== undefined) emitCenteredBlock(parts, text.label, x + w / 2, textTop + lb, rs.text, node.icon ? { icon: node.icon, color: rs.stroke } : undefined);
    if (text.caption && captionBase !== undefined) emitCenteredBlock(parts, text.caption, x + w / 2, textTop + captionBase, rs.subtext);

    if (isFrozenBadge(node.badge)) {
      parts.push(cornerEmblem(sn.rect));
    } else if (text.chipText && text.chip) {
      parts.push(emitChip(text.chipText, x + w - PAD - text.chip.w, y + PAD - 2, ts.small, { fill: rs.badgeFill, text: rs.badgeText }));
    }
    return parts.join('');
  },
};
