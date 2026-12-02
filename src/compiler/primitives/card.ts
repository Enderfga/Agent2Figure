/**
 * Card geometry shared by the titled graphic primitives (graph, flow_field, trajectory, density,
 * token_seq, tensor, matrix, chart_mini, volume3d): an optional badge chip, a centered bold title
 * with an optional inline icon, the graphic, optional annotation bands above/below it, and a
 * wrapped caption.
 *
 * One function measures the card and the same function lays it out in its placed rect, so the size
 * layout reserves is exactly what emit draws. Text is re-wrapped to the final width (a stretched card
 * never keeps a narrow wrap), the title is top-aligned, the caption bottom-aligned and the graphic
 * centered between them, so peer cards in a row share title baselines and graphic centers.
 */

import type { MicroIcon } from '../../spec/schema.js';
import type { ComputedTextBlock, Rect } from '../layout.js';
import type { Palette, RoleStyle } from '../palettes.js';
import type { IntrinsicSize, LayoutScale } from './index.js';
import {
  anchorShape,
  cardShape,
  cornerEmblem,
  emitCenteredBlock,
  emitChip,
  CAPTION_LINE_HEIGHT,
  CAP_MIDDLE,
  INLINE_ICON_W,
  TEXT_ASCENT,
  TITLE_LINE_HEIGHT,
  blockAscent,
  blockDescent,
  blockInkHeight,
  blockWidth,
  chipLayout,
  roundRect,
  typeScale,
  wrapBlock,
  reflowWidth,
} from './shared.js';

export interface CardSpec {
  /** Draws a card frame; a frameless card's ink is its graphic alone. */
  framed: boolean;
  title?: string;
  /** Widest the title may run before wrapping, at its intrinsic size. */
  titleWrapW: number;
  icon?: MicroIcon;
  /**
   * Text badge, drawn as a chip beside the title when it fits, else in a band above it, wrapped to
   * the card's preferred width (CHIP_WRAP_W, or the graphic's) so a long badge never widens the card.
   */
  chip?: string;
  /** Intrinsic size of the graphic's visible ink. */
  graphicW: number;
  graphicH: number;
  /** The graphic widens with the card instead of staying centered at its intrinsic width. */
  stretchX?: boolean;
  /** Annotation space between the title and the ink (outside the ink, e.g. attention arcs). */
  above?: number;
  /** Annotation space under the ink (outside the ink, e.g. tick labels). */
  below?: number;
  caption?: string;
  /** Widest the caption may run before wrapping, at its intrinsic size. */
  captionWrapW?: number;
  minW?: number;
}

/**
 * How a titled leaf lines up with the titled leaves of its row (a row's TitleGroup, see rowBands).
 * Offsets are from the top of the leaf's rect.
 */
export interface BandHint {
  /** Top of the title's first line, shared by the row. */
  head: number;
  /** Top of a frame, shared by the row's framed cards. */
  frameTop: number;
  /** With `equal`: where the shared graphic band starts, and the space kept under it. */
  top: number;
  bottom: number;
  /** Peers share one height: graphic centered in the shared band, caption on the shared bottom line. */
  equal: boolean;
  /** Where a frameless graphic centers among framed peers (never above its place under its title). */
  inkMid?: number;
}

export interface PlacedBlock {
  block: ComputedTextBlock;
  cx: number;
  /** Baseline of the first line. */
  baseline: number;
}

export interface CardLayout {
  frame: Rect | null;
  title?: PlacedBlock;
  chip?: { text: string; x: number; y: number; maxW: number };
  /** Box of the graphic: the ink for frameless cards, the area the graphic draws in for framed ones. */
  graphic: Rect;
  caption?: PlacedBlock;
  /** Visible ink: the frame of a framed card, the graphic of a frameless one. */
  ink: Rect;
}

interface CardMetrics {
  padX: number;
  padTop: number;
  padBottom: number;
}

const GAP_TITLE = 8;
const GAP_CAPTION = 7;
const CHIP_GAP = 8;
/** Widest a card's chip runs before it wraps (unless the graphic is wider). */
const CHIP_WRAP_W = 195;

/** Width a card's chip wraps at. */
function chipMaxW(spec: CardSpec): number {
  return Math.max(spec.graphicW, reflowWidth(CHIP_WRAP_W));
}

function metrics(framed: boolean): CardMetrics {
  return framed ? { padX: 12, padTop: 9, padBottom: 9 } : { padX: 3, padTop: 2, padBottom: 2 };
}

interface Stack {
  title?: ComputedTextBlock;
  caption?: ComputedTextBlock;
  chipInline: boolean;
  chipBand: number;
  padTop: number;
  top: number;
  bottom: number;
}

/** Vertical bands of a card whose text is wrapped for an inner width of `innerW`. */
function stack(spec: CardSpec, scale: LayoutScale, titleWrapW: number, captionWrapW: number, innerW: number): Stack {
  const ts = typeScale(scale);
  const m = metrics(spec.framed);
  const iconW = spec.icon ? INLINE_ICON_W : 0;
  const title = wrapBlock(spec.title, titleWrapW - iconW, ts.title, TITLE_LINE_HEIGHT, true);
  const caption = wrapBlock(spec.caption, captionWrapW, ts.caption, CAPTION_LINE_HEIGHT);

  let chipInline = false;
  let chipBand = 0;
  let padTop = m.padTop;
  if (spec.chip) {
    const chip = chipLayout(spec.chip, ts.small, chipMaxW(spec));
    const firstW = title ? blockWidth({ ...title, lines: [title.lines[0]] }) + iconW : 0;
    chipInline = Boolean(title) && chip.lines.length === 1 && innerW >= firstW + 2 * (chip.w + CHIP_GAP);
    if (chipInline) {
      // The chip is centered on the first line's capitals and may reach above the glyphs.
      const overshoot = chip.h / 2 - (TEXT_ASCENT - CAP_MIDDLE) * ts.title;
      padTop = Math.max(m.padTop, overshoot + 3);
    } else {
      chipBand = chip.h + 6;
    }
  }
  const titleH = blockInkHeight(title);
  const top = padTop + chipBand + (titleH > 0 ? titleH + GAP_TITLE : 0) + (spec.above ?? 0);
  const captionH = blockInkHeight(caption);
  const bottom = (spec.below ?? 0) + (captionH > 0 ? GAP_CAPTION + captionH : 0) + m.padBottom;
  return { title, caption, chipInline, chipBand, padTop, top, bottom };
}

/**
 * Size of a card at its intrinsic width, or at `width` when its parent will place it wider: text is
 * then wrapped, and a chip set inline or on its own line, exactly as `layoutCard` will at that width.
 */
export function measureCard(spec: CardSpec, scale: LayoutScale, width?: number): IntrinsicSize {
  const ts = typeScale(scale);
  const m = metrics(spec.framed);
  const iconW = spec.icon ? INLINE_ICON_W : 0;
  const titleWrapW = reflowWidth(spec.titleWrapW);
  const titleBlock = wrapBlock(spec.title, titleWrapW - iconW, ts.title, TITLE_LINE_HEIGHT, true);
  const titleW = titleBlock ? blockWidth(titleBlock) + iconW : 0;
  const captionWrapW = spec.captionWrapW !== undefined ? reflowWidth(spec.captionWrapW) : Math.max(spec.graphicW, titleW, reflowWidth(280));
  const captionW = blockWidth(wrapBlock(spec.caption, captionWrapW, ts.caption, CAPTION_LINE_HEIGHT));

  let w = Math.max(spec.minW ?? 0, spec.graphicW + 2 * m.padX, titleW + 2 * m.padX, captionW + 2 * m.padX);
  w = Math.ceil(w);
  let s = stack(spec, scale, titleWrapW, captionWrapW, w - 2 * m.padX);
  if (spec.chip && !s.chipInline) {
    // A chip on its own band only needs the card to be as wide as the chip.
    w = Math.ceil(Math.max(w, chipLayout(spec.chip, ts.small, chipMaxW(spec)).w + 2 * m.padX));
    s = stack(spec, scale, titleWrapW, captionWrapW, w - 2 * m.padX);
  }
  if (width !== undefined && width > w) {
    w = width;
    const innerW = w - 2 * m.padX;
    s = stack(spec, scale, Math.max(titleWrapW, innerW), innerW, innerW);
  }
  const h = Math.ceil(s.top + spec.graphicH + s.bottom);
  return {
    w,
    h,
    headerH: s.top,
    bands: { top: s.top, mid: spec.graphicH, bottom: h - s.top - spec.graphicH, head: s.padTop + s.chipBand },
    titled: Boolean(spec.title),
    framed: spec.framed,
  };
}

/**
 * Lays a card out in its placed rect. Without a hint the card is centered vertically in the rect.
 * With its row's hint the title starts at the row's shared title line (a chip on its own line sits
 * just above it) and a frame at the row's shared frame top; then either the graphic is centered in
 * the shared graphic band with a frame's caption on the shared bottom line (`equal`; a frameless
 * caption still hangs under its own graphic), or the graphic follows the title and the caption the
 * graphic, and the frame closes right under them.
 */
export function layoutCard(spec: CardSpec, rect: Rect, scale: LayoutScale, hint?: BandHint): CardLayout {
  const ts = typeScale(scale);
  const m = metrics(spec.framed);
  const innerW = rect.w - 2 * m.padX;
  const s = stack(spec, scale, Math.max(reflowWidth(spec.titleWrapW), innerW), innerW, innerW);
  const ownHead = s.padTop + s.chipBand;
  const head = hint ? Math.max(hint.head, ownHead) : ownHead;
  const titleToGraphic = s.top - ownHead;

  let vy: number;
  let gy: number;
  let contentBottom: number;
  if (hint && !hint.equal) {
    // Hanging from the title line at its own height, or a peer's when the row gave it one.
    vy = rect.y;
    let top = head + titleToGraphic;
    if (!spec.framed && hint.inkMid !== undefined) top = Math.max(top, hint.inkMid - spec.graphicH / 2);
    const contentH = Math.max(rect.h, top + spec.graphicH + s.bottom);
    gy = vy + top + (contentH - top - s.bottom - spec.graphicH) / 2;
    contentBottom = vy + contentH;
  } else {
    const top = hint ? Math.max(hint.top, head + titleToGraphic) : s.top;
    const bottom = hint ? Math.max(hint.bottom, s.bottom) : s.bottom;
    const contentH = hint ? Math.max(rect.h, top + spec.graphicH + bottom) : top + spec.graphicH + bottom;
    vy = rect.y + (rect.h - contentH) / 2;
    gy = vy + top + (contentH - top - bottom - spec.graphicH) / 2;
    // A frame closes on the shared bottom line; a frameless caption hangs under its own graphic.
    contentBottom = spec.framed ? vy + contentH : gy + spec.graphicH + s.bottom;
    if (hint?.inkMid !== undefined && !spec.framed) {
      // A frameless graphic among framed peers centers on their frames, its caption right under it.
      const own = vy + head + titleToGraphic;
      gy = Math.min(Math.max(own, vy + hint.inkMid - spec.graphicH / 2), vy + contentH - s.bottom - spec.graphicH);
      contentBottom = gy + spec.graphicH + s.bottom;
    }
  }

  const gw = spec.stretchX ? Math.max(spec.graphicW, innerW) : spec.graphicW;
  const gx = spec.stretchX ? rect.x + (rect.w - gw) / 2 : rect.x + (rect.w - spec.graphicW) / 2;
  const graphic: Rect = { x: gx, y: gy, w: gw, h: spec.graphicH };

  const titleTop = vy + head;
  let frame: Rect | null = null;
  if (spec.framed && hint) {
    const frameY = Math.min(vy + hint.frameTop, titleTop - ownHead);
    frame = { x: rect.x, y: frameY, w: rect.w, h: contentBottom - frameY };
  } else if (spec.framed) {
    frame = rect;
  }

  const cx = rect.x + rect.w / 2;
  let title: PlacedBlock | undefined;
  if (s.title) {
    title = { block: s.title, cx, baseline: titleTop + blockAscent(s.title) };
  }

  let chip: CardLayout['chip'];
  if (spec.chip) {
    const maxW = chipMaxW(spec);
    const size = chipLayout(spec.chip, ts.small, maxW);
    if (s.chipInline && title) {
      chip = { text: spec.chip, x: rect.x + rect.w - m.padX - size.w, y: title.baseline - CAP_MIDDLE * ts.title - size.h / 2, maxW };
    } else {
      const x = spec.framed ? rect.x + rect.w - m.padX - size.w : cx - size.w / 2;
      chip = { text: spec.chip, x, y: titleTop - s.chipBand, maxW };
    }
  }

  let caption: PlacedBlock | undefined;
  if (s.caption) {
    const lastBaseline = contentBottom - m.padBottom - blockDescent(s.caption);
    caption = { block: s.caption, cx, baseline: lastBaseline - (s.caption.lines.length - 1) * s.caption.lineHeight };
  }

  return {
    frame,
    title,
    chip,
    graphic,
    caption,
    ink: frame ?? graphic,
  };
}

/**
 * Boxes of what a card draws around its graphic: its title, chip and caption, and the annotation
 * bands above and below the graphic (attention arcs, tick labels; `annotations` gives exact boxes
 * for them), from the layout emit draws. A connector may cross the band beside a frameless graphic
 * wherever it stays clear of these.
 */
export function cardBandText(spec: CardSpec, rect: Rect, scale: LayoutScale, hint?: BandHint, annotations?: (layout: CardLayout) => Rect[]): Rect[] {
  const layout = layoutCard(spec, rect, scale, hint);
  const boxes: Rect[] = [];
  const block = (p: PlacedBlock | undefined, extraW: number) => {
    if (!p) return;
    const w = blockWidth(p.block) + extraW;
    boxes.push({ x: p.cx - w / 2, y: p.baseline - blockAscent(p.block), w, h: blockInkHeight(p.block) });
  };
  block(layout.title, spec.icon ? INLINE_ICON_W : 0);
  block(layout.caption, 0);
  if (layout.chip) {
    const size = chipLayout(layout.chip.text, typeScale(scale).small, layout.chip.maxW);
    boxes.push({ x: layout.chip.x, y: layout.chip.y, w: size.w, h: size.h });
  }
  // The annotation bands: the primitive's own boxes for what it draws there, else the whole band
  const g = layout.graphic;
  if (annotations) boxes.push(...annotations(layout));
  else {
    if (spec.above) boxes.push({ x: g.x, y: g.y - spec.above, w: g.w, h: spec.above });
    if (spec.below) boxes.push({ x: g.x, y: g.y + g.h, w: g.w, h: spec.below });
  }
  return boxes.map(roundRect);
}

/**
 * The parts every card draws around its graphic: the frame (or, frameless, the invisible
 * `a2f-shape` on the ink) before it, and the title, chip, caption and frozen emblem after it.
 */
export function cardChrome(
  layout: CardLayout,
  opts: {
    palette: Palette;
    scale: LayoutScale;
    rs: RoleStyle;
    icon?: MicroIcon;
    frozen?: boolean;
    frameFill?: string;
  },
): { before: string; after: string } {
  const { palette, rs } = opts;
  const before = layout.frame
    ? cardShape(layout.frame, palette.radius.md, rs.stroke, palette.stroke.frame, opts.frameFill)
    : anchorShape(layout.ink);
  const after: string[] = [];
  if (layout.title) {
    emitCenteredBlock(
      after,
      layout.title.block,
      layout.title.cx,
      layout.title.baseline,
      rs.text,
      opts.icon ? { icon: opts.icon, color: rs.stroke } : undefined,
    );
  }
  if (layout.chip) {
    after.push(
      emitChip(layout.chip.text, layout.chip.x, layout.chip.y, opts.scale.badgeFontPx, { fill: rs.badgeFill, text: rs.badgeText }, layout.chip.maxW),
    );
  }
  if (layout.caption) emitCenteredBlock(after, layout.caption.block, layout.caption.cx, layout.caption.baseline, rs.subtext);
  if (opts.frozen) after.push(cornerEmblem(layout.ink));
  return { before, after: after.join('') };
}
