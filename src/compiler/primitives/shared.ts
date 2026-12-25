import type { LeafNode, MicroIcon } from '../../spec/schema.js';
import { MINI_ARROW } from '../emit/edges.js';
import { emitFrozenEmblem, emitMicroIcon } from '../emit/icons.js';
import { esc, formatRichText } from '../emit/text.js';
import type { ComputedTextBlock, Rect } from '../layout.js';
import { round1 } from '../layout/geometry.js';
import { DEFAULT_STROKE, DEFAULT_TYPE_SCALE, type Palette } from '../palettes.js';
import { splitWords } from '../rich-text.js';
import { FONT_FAMILY, MONO_FONT_FAMILY, activeWrapScale, measureLineExtents, measureTextWidth, wrapText } from '../text-measure.js';
import type { LayoutScale } from './index.js';

// ── Type scale ──
//
// Every primitive sizes its text from these few roles, so peer nodes in one figure share one title
// size, one caption size and one small size (ticks, chips, token tags).

export interface TypeScale {
  /** Node titles and box labels (measured bold, drawn regular: see LABEL_BOLD). */
  title: number;
  /** Sublabels, captions, list items and code lines. */
  caption: number;
  /** Tick labels, chips, token tags and placeholder text. */
  small: number;
}

/**
 * Whether leaf labels and card titles are drawn bold. They are not: a figure where every box label
 * is bold reads as a web page, and bold stops marking anything once a whole category of text
 * carries it. Size and colour separate a label from its sublabel; container and figure titles stay
 * bold. Labels are still measured as bold (their blocks keep `bold: true`), so boxes, line breaks
 * and ports are what they were and only the drawn weight changes: regular text sits in a slightly
 * roomier box.
 */
export const LABEL_BOLD = false;

export function typeScale(scale: LayoutScale): TypeScale {
  return { title: scale.baseFontPx, caption: scale.subFontPx, small: scale.badgeFontPx };
}

/**
 * Width of an inner mark (a curve, a node disc, a cell outline) drawn `px` wide on the default
 * stroke scale, on the figure's own scale: a theme with thinner strokes draws its marks thinner too.
 */
export function markStroke(palette: Palette, px: number): number {
  return Math.round(((px * palette.stroke.frame) / DEFAULT_STROKE.frame) * 100) / 100;
}

/** Caption size in px of the default type scale (7 pt at 7.5 px per printed mm). */
const DEFAULT_CAPTION_PX = (DEFAULT_TYPE_SCALE.sublabel * 7.5 * 25.4) / 72;

/**
 * Factor a primitive's fixed geometry (a flow channel's height, token and matrix cells) grows by so
 * it keeps its proportion to text set larger than the default type scale; never below 1.
 */
export function geometryScale(scale: LayoutScale): number {
  return Math.max(1, typeScale(scale).caption / DEFAULT_CAPTION_PX);
}

export const TITLE_LINE_HEIGHT = 1.2;
export const CAPTION_LINE_HEIGHT = 1.22;

/** Glyph extent above the baseline (ascenders, parentheses) as a fraction of the font size. */
export const TEXT_ASCENT = 0.74;
/** Glyph extent below the baseline (descenders) as a fraction of the font size. */
export const TEXT_DESCENT = 0.22;
/** Middle of the capital letters above the baseline, as a fraction of the font size. */
export const CAP_MIDDLE = 0.33;

/** Baseline of a line whose glyphs start at `top`. */
export function baselineBelow(top: number, fontSize: number): number {
  return top + TEXT_ASCENT * fontSize;
}

/**
 * Glyph extent of a block's first line above its baseline: the font's ascent, or more where the
 * line's math (a fraction, a tall operator, a superscript) reaches higher.
 */
export function blockAscent(block: ComputedTextBlock): number {
  const plain = TEXT_ASCENT * block.fontSize;
  if (block.mono || block.lines.length === 0) return plain;
  return Math.max(plain, measureLineExtents(block.lines[0], block.fontSize, { bold: block.bold }).ascent);
}

/** Glyph extent of a block's last line below its baseline (deeper for math and subscripts). */
export function blockDescent(block: ComputedTextBlock): number {
  const plain = TEXT_DESCENT * block.fontSize;
  if (block.mono || block.lines.length === 0) return plain;
  return Math.max(plain, measureLineExtents(block.lines[block.lines.length - 1], block.fontSize, { bold: block.bold }).descent);
}

/** Height of the glyph ink of a text block: ascent of the first line to descent of the last. */
export function blockInkHeight(block: ComputedTextBlock | undefined): number {
  if (!block || block.lines.length === 0) return 0;
  return blockAscent(block) + (block.lines.length - 1) * block.lineHeight + blockDescent(block);
}

/**
 * Baseline-to-baseline distance of a block: `ratio` em, raised where a line's math needs more room
 * so stacked formulas never touch.
 */
function blockLineHeight(lines: string[], fontSize: number, ratio: number, opts?: { bold?: boolean; mono?: boolean }): number {
  let lh = fontSize * ratio;
  if (opts?.mono) return lh;
  for (const line of lines) {
    const e = measureLineExtents(line, fontSize, { bold: opts?.bold });
    if (e.ascent > TEXT_ASCENT * fontSize * 1.05 || e.descent > TEXT_DESCENT * fontSize * 1.05) {
      lh = Math.max(lh, e.ascent + e.descent + fontSize * 0.2);
    }
  }
  return lh;
}

/** Width of the widest line of a block. */
export function blockWidth(block: ComputedTextBlock | undefined): number {
  if (!block) return 0;
  let w = 0;
  for (const line of block.lines) w = Math.max(w, measureTextWidth(line, block.fontSize, { bold: block.bold, mono: block.mono }));
  return w;
}

/** A list separator standing alone (`a · b`): a preferred line break, dropped where the line breaks. */
const LIST_SEPARATOR = /^[·•|;]$/;
/** A conjunction or punctuation standing alone (`a & b`, `a + b`): it ends its line, never starts one. */
const TRAILING_JOINER = /^[&+,:]$/;
/** An operator or dash standing alone (`a = b`, `a → b`): it starts its line, never ends one. */
const LEADING_OPERATOR = /^(?:[-–—=×→←↔/]+|->|<-|=>)$/;

/**
 * One paragraph cut for wrapping: its segments between list separators, each a list of words, and
 * the separator between each pair of segments.
 */
interface WrapParagraph {
  segments: string[][];
  separators: string[];
}

/**
 * A paragraph's words for wrapping, in segments between list separators (`·`, `•`, `|`, `;`).
 * Inline math (`$...$`), script groups (`x_{t k}`) and escapes are never split (the label
 * typesetter's own word split). A conjunction standing alone (`&`, `+`) stays with the word before
 * it and an operator (`=`, `→`) with the word after it, so no line starts with `&` or ends with `=`.
 * With `breakAt`, a plain word too wide for any box the text could get is broken first (after
 * `/ _ - .`, between camelCase humps, else with a hyphen), as the typesetter breaks long words. A
 * word that only exceeds a width narrowed by reflow stays whole: its box grows to hold it instead
 * (`Decoder` never becomes `Deco-der`).
 */
function wrapParagraph(paragraph: string, breakAt?: { maxWidth: number; fontSize: number; bold: boolean }): WrapParagraph {
  let raw = splitWords(paragraph);
  if (breakAt) {
    const { maxWidth, fontSize, bold } = breakAt;
    const unreflowed = maxWidth / activeWrapScale();
    raw = raw.flatMap((w) =>
      isPlainWord(w) && measureTextWidth(w, fontSize, { bold }) > unreflowed ? wrapText(w, maxWidth, fontSize, { bold }) : [w],
    );
  }
  const segments: string[][] = [[]];
  const separators: string[] = [];
  for (let i = 0; i < raw.length; i++) {
    const w = raw[i];
    const seg = segments[segments.length - 1];
    if (LIST_SEPARATOR.test(w) && seg.length > 0 && i + 1 < raw.length) {
      segments.push([]);
      separators.push(w);
    } else if (TRAILING_JOINER.test(w) && seg.length > 0) {
      seg[seg.length - 1] += ` ${w}`;
    } else if ((LEADING_OPERATOR.test(w) || TRAILING_JOINER.test(w) || LIST_SEPARATOR.test(w)) && i + 1 < raw.length) {
      seg.push(`${w} ${raw[i + 1]}`);
      i++;
    } else if (seg.length > 0 && (LEADING_OPERATOR.test(w) || LIST_SEPARATOR.test(w))) {
      seg[seg.length - 1] += ` ${w}`;
    } else {
      seg.push(w);
    }
  }
  return { segments: segments.filter((s) => s.length > 0), separators };
}

/**
 * The units of one paragraph a line may break between (see wrapParagraph); list separators are not
 * units: a line breaks at them and drops them.
 */
export function wrapWords(paragraph: string, breakAt?: { maxWidth: number; fontSize: number; bold: boolean }): string[] {
  return wrapParagraph(paragraph, breakAt).segments.flat();
}

/** A word with no math, script markup or escape: one the typesetter may break between letters. */
const isPlainWord = (w: string) => !/\$|[_^]\{|\\/.test(w);

/**
 * A primitive's preferred wrap width (the widest its text runs before wrapping) at the active reflow
 * step: narrower when layout reflows a figure that does not fit its target width. Only preferred
 * widths shrink; the width a placed box offers its text is a hard limit and is used as it is.
 */
export function reflowWidth(preferred: number): number {
  return preferred * activeWrapScale();
}

/** Lines of a paragraph, and how many of its breaks fall inside a segment rather than at a list separator. */
interface PackedLines {
  lines: string[];
  wordBreaks: number;
}

/**
 * Greedy lines of one paragraph within `maxWidth`, segment by segment: a segment that fits a line
 * is kept whole (the line breaks at the list separator before it, dropping it); only a segment too
 * wide for any line is wrapped word by word.
 */
function packParagraph(p: WrapParagraph, maxWidth: number, fontSize: number, bold: boolean): PackedLines {
  const fits = (s: string) => measureTextWidth(s, fontSize, { bold }) <= maxWidth;
  const lines: string[] = [];
  let wordBreaks = 0;
  let current = '';
  p.segments.forEach((words, si) => {
    const joiner = si > 0 ? ` ${p.separators[si - 1]} ` : '';
    const whole = words.join(' ');
    if (fits(whole)) {
      if (current && fits(current + joiner + whole)) current += joiner + whole;
      else {
        if (current) lines.push(current);
        current = whole;
      }
      return;
    }
    words.forEach((w, wi) => {
      const glue = wi === 0 ? joiner : ' ';
      if (!current) current = w;
      else if (fits(current + glue + w)) current += glue + w;
      else {
        lines.push(current);
        if (wi > 0) wordBreaks++;
        current = w;
      }
    });
  });
  if (current) lines.push(current);
  return { lines, wordBreaks };
}

/** Greedy lines within `maxWidth`; an explicit newline always breaks, and a word wider than `maxWidth` is broken. */
function greedyLines(text: string, maxWidth: number, fontSize: number, bold: boolean): PackedLines {
  const out: PackedLines = { lines: [], wordBreaks: 0 };
  for (const para of text.split('\n')) {
    const packed = packParagraph(wrapParagraph(para.trim(), { maxWidth, fontSize, bold }), maxWidth, fontSize, bold);
    out.lines.push(...packed.lines);
    out.wordBreaks += packed.wordBreaks;
  }
  return out.lines.length > 0 ? out : { lines: [text], wordBreaks: 0 };
}

/**
 * Lines of `text` within `maxWidth`, balanced: as many lines as greedy wrapping needs, at the
 * narrowest width that keeps that count without breaking inside more segments, so a wrapped title or
 * caption never ends in a one-word orphan line under a long first line, and a list (`a · b · c`)
 * breaks at its separators.
 */
export function balancedWrap(text: string, maxWidth: number, fontSize: number, bold = false): string[] {
  const greedy = greedyLines(text, maxWidth, fontSize, bold);
  if (greedy.lines.length < 2) return greedy.lines;
  let lo = Math.max(
    ...text
      .split('\n')
      .flatMap((p) => wrapWords(p.trim(), { maxWidth, fontSize, bold }))
      .map((w) => measureTextWidth(w, fontSize, { bold })),
  );
  let hi = maxWidth;
  if (lo >= hi) return greedy.lines;
  const keeps = (w: number) => {
    const r = greedyLines(text, w, fontSize, bold);
    return r.lines.length <= greedy.lines.length && r.wordBreaks <= greedy.wordBreaks;
  };
  for (let i = 0; i < 14 && hi - lo > 0.5; i++) {
    const mid = (lo + hi) / 2;
    if (keeps(mid)) hi = mid;
    else lo = mid;
  }
  return greedyLines(text, hi, fontSize, bold).lines;
}

/** A text block wrapped (balanced) to `maxWidth`, or undefined without text. */
export function wrapBlock(
  text: string | undefined,
  maxWidth: number,
  fontSize: number,
  lineHeightRatio: number,
  bold = false,
): ComputedTextBlock | undefined {
  if (!text) return undefined;
  const lines = balancedWrap(text, Math.max(1, maxWidth), fontSize, bold);
  return { lines, fontSize, lineHeight: blockLineHeight(lines, fontSize, lineHeightRatio, { bold }), bold };
}

/** A block of given lines (no wrapping), or undefined when empty. */
export function linesBlock(
  lines: string[] | undefined,
  fontSize: number,
  lineHeightRatio: number,
  opts?: { bold?: boolean; mono?: boolean },
): ComputedTextBlock | undefined {
  if (!lines || lines.length === 0) return undefined;
  return { lines, fontSize, lineHeight: blockLineHeight(lines, fontSize, lineHeightRatio, opts), bold: opts?.bold, mono: opts?.mono };
}

// ── Text emission ──
//
// All node text goes through `textLine`, so label rendering (rich text, math) changes in one place.

export interface TextStyle {
  fontSize: number;
  fill: string;
  bold?: boolean;
  weight?: number;
  italic?: boolean;
  anchor?: 'start' | 'middle' | 'end';
  mono?: boolean;
}

export function textLine(x: number, y: number, text: string, style: TextStyle): string {
  const weight = style.weight ?? (style.bold ? 700 : undefined);
  const attrs = [
    style.mono ? `class="mono"` : '',
    `x="${x.toFixed(1)}"`,
    `y="${y.toFixed(1)}"`,
    `font-family="${style.mono ? MONO_FONT_FAMILY : FONT_FAMILY}"`,
    `font-size="${style.fontSize}"`,
    weight ? `font-weight="${weight}"` : '',
    style.italic ? `font-style="italic"` : '',
    `fill="${style.fill}"`,
    style.anchor && style.anchor !== 'start' ? `text-anchor="${style.anchor}"` : '',
  ]
    .filter(Boolean)
    .join(' ');
  return `<text ${attrs}>${style.mono ? esc(text) : formatRichText(text)}</text>`;
}

/** Micro-icon footprint when set inline before a title line: glyph diameter plus a gap. */
export const ICON_RADIUS = 6.5;
export const INLINE_ICON_W = ICON_RADIUS * 2 + 5;

/**
 * Pushes a centered text block, the first baseline at `baseline`. With an icon, the icon sits inline
 * before the first line and the pair is centered together. Returns the baseline after the last line.
 */
export function emitCenteredBlock(
  out: string[],
  block: ComputedTextBlock,
  cx: number,
  baseline: number,
  fill: string,
  icon?: { icon: MicroIcon; color: string },
  strong = false,
): number {
  let ty = baseline;
  block.lines.forEach((line, i) => {
    if (i === 0 && icon) {
      const lineW = measureTextWidth(line, block.fontSize, { bold: block.bold });
      const left = cx - (INLINE_ICON_W + lineW) / 2;
      out.push(emitMicroIcon(icon.icon, left + ICON_RADIUS, ty - CAP_MIDDLE * block.fontSize, icon.color, ICON_RADIUS));
      out.push(textLine(left + INLINE_ICON_W + lineW / 2, ty, line, { fontSize: block.fontSize, fill, bold: block.bold && LABEL_BOLD, anchor: 'middle' }));
    } else {
      out.push(textLine(cx, ty, line, { fontSize: block.fontSize, fill, bold: block.bold && (strong || LABEL_BOLD), anchor: 'middle' }));
    }
    ty += block.lineHeight;
  });
  return ty;
}

/** Pushes a left-aligned text block; returns the baseline after the last line. */
export function emitLeftBlock(out: string[], block: ComputedTextBlock, x: number, baseline: number, fill: string, strong = false): number {
  let ty = baseline;
  for (const line of block.lines) {
    out.push(textLine(x, ty, line, { fontSize: block.fontSize, fill, bold: block.bold && (strong || LABEL_BOLD), mono: block.mono }));
    ty += block.lineHeight;
  }
  return ty;
}

// ── Badges ──

/** A badge that reads "frozen" is drawn as the snowflake emblem, never as a text chip. */
export function isFrozenBadge(badge: string | undefined): boolean {
  return Boolean(badge && badge.trim().toLowerCase() === 'frozen');
}

/** The text-chip badge of a leaf (undefined for no badge or the frozen emblem). */
export function textBadge(badge: string | undefined): string | undefined {
  return badge && !isFrozenBadge(badge) ? badge : undefined;
}

/** Horizontal padding inside a chip, on both sides together. */
const CHIP_PAD_X = 12;
/** Baseline-to-baseline distance of a wrapped chip's lines, in em. */
const CHIP_LINE_HEIGHT = 1.15;

/** Extra height of a chip whose math reaches past the band of a plain line (a subscript with a descender). */
function mathOverhang(lines: string[], fontSize: number): number {
  if (!lines.some((l) => l.includes('$'))) return 0;
  const middle = CAP_MIDDLE * fontSize;
  const reach = Math.max(...lines.map((l) => {
    const e = measureLineExtents(l, fontSize, { bold: true });
    return Math.max(e.descent + middle, e.ascent - middle);
  }));
  return Math.max(0, 2 * (reach + 1.5) - (fontSize + 6));
}

/** A chip's text lines and size: one line, or wrapped (balanced) to fit `maxW` when given. */
export interface ChipLayout {
  lines: string[];
  w: number;
  h: number;
}

export function chipLayout(text: string, fontSize: number, maxW?: number): ChipLayout {
  const oneLine = measureTextWidth(text, fontSize, { bold: true });
  const lines = maxW !== undefined && oneLine + CHIP_PAD_X > maxW ? balancedWrap(text, Math.max(1, maxW - CHIP_PAD_X), fontSize, true) : [text];
  const textW = Math.max(...lines.map((l) => measureTextWidth(l, fontSize, { bold: true })));
  return {
    lines,
    w: Math.ceil(textW + CHIP_PAD_X),
    h: Math.ceil(fontSize + 6 + (lines.length - 1) * CHIP_LINE_HEIGHT * fontSize + mathOverhang(lines, fontSize)),
  };
}

export function chipSize(text: string, fontSize: number): { w: number; h: number } {
  const { w, h } = chipLayout(text, fontSize);
  return { w, h };
}

/**
 * A text chip (class `a2f-badge`) whose top-left corner is (x, y): a pill, or with `maxW` a rounded
 * box of lines wrapped to that width.
 */
export function emitChip(
  text: string,
  x: number,
  y: number,
  fontSize: number,
  colors: { fill: string; stroke?: string; text: string },
  maxW?: number,
): string {
  const { lines, w, h } = chipLayout(text, fontSize, maxW);
  const rx = lines.length === 1 ? h / 2 : (fontSize + 6) / 2;
  const stroke = colors.stroke ? ` stroke="${colors.stroke}" stroke-width="1"` : '';
  const firstBaseline = y + h / 2 - ((lines.length - 1) * CHIP_LINE_HEIGHT * fontSize) / 2 + CAP_MIDDLE * fontSize;
  return (
    `<rect class="a2f-badge" x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${w}" height="${h}" rx="${rx.toFixed(1)}" fill="${colors.fill}"${stroke}/>` +
    lines
      .map((line, i) =>
        textLine(x + w / 2, firstBaseline + i * CHIP_LINE_HEIGHT * fontSize, line, { fontSize, fill: colors.text, bold: true, anchor: 'middle' }),
      )
      .join('')
  );
}

// ── Card headers ──

/**
 * A header strip holding a bold title (with an optional inline icon) and a smaller regular badge.
 * They share one line when it holds both within the width the card offers (its body, or the
 * preferred header width), else the badge takes a second line, right-aligned, so a long badge never
 * widens the card. Offsets are from the top of the strip.
 */
export interface CardHeaderLayout {
  /** The badge sits on its own line under the title. */
  stacked: boolean;
  /** Height of the strip. */
  h: number;
  /** Width the header content needs (without the card's side padding). */
  minW: number;
  titleBaseline: number;
  badgeBaseline: number;
}

export function cardHeaderLayout(opts: {
  title?: string;
  badge?: string;
  titleFs: number;
  badgeFs: number;
  iconW: number;
  /** Space between title and badge on one line. */
  gap: number;
  padY: number;
  /** Width the card's body content needs. */
  bodyW: number;
  /** Widest the header runs on one line before the badge moves under the title. */
  preferredW: number;
}): CardHeaderLayout {
  const titleW = opts.title ? measureTextWidth(opts.title, opts.titleFs, { bold: true }) + opts.iconW : 0;
  const badgeW = opts.badge ? measureTextWidth(opts.badge, opts.badgeFs) : 0;
  const titleExt = opts.title
    ? measureLineExtents(opts.title, opts.titleFs, { bold: true })
    : { ascent: TEXT_ASCENT * opts.titleFs, descent: TEXT_DESCENT * opts.titleFs };
  const badgeExt = opts.badge ? measureLineExtents(opts.badge, opts.badgeFs) : { ascent: 0, descent: 0 };
  const oneLineW = titleW + (opts.title && opts.badge ? opts.gap : 0) + badgeW;
  const stacked = Boolean(opts.title && opts.badge) && oneLineW > Math.max(opts.bodyW, reflowWidth(opts.preferredW));
  const ascent = Math.max(TEXT_ASCENT * opts.titleFs, titleExt.ascent);
  const descent = Math.max(TEXT_DESCENT * opts.titleFs, titleExt.descent);
  const titleBaseline = opts.padY + ascent;
  if (!stacked) {
    // The badge's capitals center on the title's
    return {
      stacked,
      h: Math.ceil(ascent + descent + 2 * opts.padY),
      minW: oneLineW,
      titleBaseline,
      badgeBaseline: titleBaseline - CAP_MIDDLE * opts.titleFs + CAP_MIDDLE * opts.badgeFs,
    };
  }
  const badgeAscent = Math.max(TEXT_ASCENT * opts.badgeFs, badgeExt.ascent);
  const badgeDescent = Math.max(TEXT_DESCENT * opts.badgeFs, badgeExt.descent);
  const badgeBaseline = titleBaseline + descent + 0.25 * opts.badgeFs + badgeAscent;
  return {
    stacked,
    h: Math.ceil(badgeBaseline + badgeDescent + opts.padY),
    minW: Math.max(titleW, badgeW),
    titleBaseline,
    badgeBaseline,
  };
}

/** The frozen emblem pinned on the top-right corner of `ink` (it may overlap only that corner). */
export function cornerEmblem(ink: Rect): string {
  return emitFrozenEmblem(ink.x + ink.w - 12, ink.y, 9.5, 1.4);
}

// ── Anchor-rect helpers ──

export function isFrameless(leaf: LeafNode): boolean {
  return 'frameless' in leaf && Boolean((leaf as { frameless?: boolean }).frameless);
}

/**
 * Port-attachment box of a leaf whose primitive does not compute its ink: the placed rect, inset
 * slightly for a frameless leaf.
 */
export function defaultAnchorRect(leaf: LeafNode, rect: Rect): Rect {
  if (!isFrameless(leaf)) return rect;
  return { x: round1(rect.x + 8), y: rect.y, w: round1(Math.max(48, rect.w - 16)), h: rect.h };
}

/** Rect rounded to the solved-coordinate precision. */
export function roundRect(r: Rect): Rect {
  return { x: round1(r.x), y: round1(r.y), w: round1(r.w), h: round1(r.h) };
}

/** Bounding box of a set of rects. */
export function unionRects(rects: Rect[]): Rect {
  const x0 = Math.min(...rects.map((r) => r.x));
  const y0 = Math.min(...rects.map((r) => r.y));
  const x1 = Math.max(...rects.map((r) => r.x + r.w));
  const y1 = Math.max(...rects.map((r) => r.y + r.h));
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

// ── Shapes ──

/** Invisible `a2f-shape` box on a frameless leaf's ink (the box audits read as the node). */
export function anchorShape(ar: Rect): string {
  return `<rect class="a2f-shape" x="${ar.x.toFixed(1)}" y="${ar.y.toFixed(1)}" width="${ar.w.toFixed(1)}" height="${ar.h.toFixed(1)}" fill="none" stroke="none"/>`;
}

/** Rounded card outlined in `stroke`. */
export function cardShape(rect: Rect, rx: number, stroke: string, strokeWidth: number, fill = '#FFFFFF'): string {
  const { x, y, w, h } = rect;
  return `<rect class="a2f-shape" x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${w.toFixed(1)}" height="${h.toFixed(1)}" rx="${rx}" fill="${fill}" stroke="${stroke}" stroke-width="${strokeWidth}"/>`;
}

/** Accumulates the bounding box of drawn marks (points with an extent around them). */
/**
 * The outline of the mini arrowhead (`ensureArrowMarker(color, 'mini')`) a line from `a` to `b`
 * ends in: the marker placed on `b`, turned along the line.
 */
export function miniArrowHead(a: readonly [number, number], b: readonly [number, number]): Array<[number, number]> {
  const { viewBox, ref, size, outline } = MINI_ARROW;
  const s = Math.min(size[0] / viewBox[0], size[1] / viewBox[1]);
  const len = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
  const cos = (b[0] - a[0]) / len;
  const sin = (b[1] - a[1]) / len;
  return outline.map(([x, y]) => {
    const u = (x - ref[0]) * s;
    const v = (y - ref[1]) * s;
    return [b[0] + cos * u - sin * v, b[1] + sin * u + cos * v];
  });
}

export class InkBox {
  x0 = Infinity;
  y0 = Infinity;
  x1 = -Infinity;
  y1 = -Infinity;

  add(x: number, y: number, r = 0): this {
    this.x0 = Math.min(this.x0, x - r);
    this.y0 = Math.min(this.y0, y - r);
    this.x1 = Math.max(this.x1, x + r);
    this.y1 = Math.max(this.y1, y + r);
    return this;
  }

  rect(): Rect {
    return { x: this.x0, y: this.y0, w: this.x1 - this.x0, h: this.y1 - this.y0 };
  }
}

/** Point on a cubic Bezier at parameter t. */
export function cubicAt(
  p0: [number, number],
  p1: [number, number],
  p2: [number, number],
  p3: [number, number],
  t: number,
): [number, number] {
  const u = 1 - t;
  return [
    u * u * u * p0[0] + 3 * u * u * t * p1[0] + 3 * u * t * t * p2[0] + t * t * t * p3[0],
    u * u * u * p0[1] + 3 * u * u * t * p1[1] + 3 * u * t * t * p2[1] + t * t * t * p3[1],
  ];
}

/** Adds a sampled cubic Bezier (stroke half-width `r`) to an ink box. */
export function addCubic(
  ink: InkBox,
  p0: [number, number],
  p1: [number, number],
  p2: [number, number],
  p3: [number, number],
  r: number,
): void {
  for (let i = 0; i <= 48; i++) {
    const [x, y] = cubicAt(p0, p1, p2, p3, i / 48);
    ink.add(x, y, r);
  }
}

/**
 * A drawn mark as the ink-depth probe sees it: a disc (center and radius, stroke included), or a
 * polyline with half its stroke width.
 */
export type InkMark = { disc: [number, number, number] } | { line: Array<[number, number]>; hw: number };

/** Points along a cubic Bezier (for an ink-depth polyline). */
export function cubicPoints(p0: [number, number], p1: [number, number], p2: [number, number], p3: [number, number], n = 48): Array<[number, number]> {
  return Array.from({ length: n + 1 }, (_, i) => cubicAt(p0, p1, p2, p3, i / n));
}

/** Outline of an ellipse as a closed polyline. */
export function ellipsePoints(cx: number, cy: number, rx: number, ry: number, n = 36): Array<[number, number]> {
  return Array.from({ length: n + 1 }, (_, i) => [cx + rx * Math.cos((2 * Math.PI * i) / n), cy + ry * Math.sin((2 * Math.PI * i) / n)] as [number, number]);
}

/**
 * Distance from one side of `anchor` inward to the first drawn mark on the line across that side at
 * `at` (a y on the left or right side, an x on the top or bottom one). When no mark lies on that
 * line, the anchor's whole extent across it: a connector there would cross the box without meeting
 * ink (0 is kept for ink on the anchor's edge).
 */
export function inkDepthAlong(marks: InkMark[], anchor: Rect, side: 'left' | 'right' | 'top' | 'bottom', at: number): number {
  const horizontal = side === 'left' || side === 'right';
  const across = (p: [number, number]) => (horizontal ? p[1] : p[0]);
  let best = Infinity;
  const probe = (x: number, y: number, r: number) => {
    const d = Math.abs((horizontal ? y : x) - at);
    if (d > r) return;
    const half = Math.sqrt(r * r - d * d);
    const depth =
      side === 'left' ? x - half - anchor.x : side === 'right' ? anchor.x + anchor.w - (x + half) : side === 'top' ? y - half - anchor.y : anchor.y + anchor.h - (y + half);
    best = Math.min(best, depth);
  };
  for (const m of marks) {
    if ('disc' in m) {
      probe(m.disc[0], m.disc[1], m.disc[2]);
      continue;
    }
    // A thin stroke is probed at least 0.75px wide, in steps of half a pixel along each segment
    // (a segment that cannot come within that width of the line is skipped)
    const r = Math.max(0.75, m.hw);
    for (let i = 0; i + 1 < m.line.length; i++) {
      const [a, b] = [m.line[i], m.line[i + 1]];
      if (at < Math.min(across(a), across(b)) - r || at > Math.max(across(a), across(b)) + r) continue;
      const n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 0.5));
      for (let k = 0; k <= n; k++) probe(a[0] + ((b[0] - a[0]) * k) / n, a[1] + ((b[1] - a[1]) * k) / n, r);
    }
  }
  if (best === Infinity) return round1(horizontal ? anchor.w : anchor.h);
  return round1(Math.max(0, best));
}

/** The ink marks of a placed leaf and its anchor, as an ink-depth probe reads them. */
export interface PlacedInk {
  marks: InkMark[];
  anchor: Rect;
}

const placedInkMemo = new WeakMap<object, { rect: Rect; scale: unknown; bands: unknown; wrap: number; value: PlacedInk }>();

/**
 * A placed leaf's ink marks, built once while the leaf keeps its rect, scale, row bands and wrap
 * scale: a connector's port is probed line by line along a side, and every probe reads the same
 * drawing.
 */
export function placedInk(leaf: object, rect: Rect, scale: unknown, bands: unknown, build: () => PlacedInk): PlacedInk {
  const wrap = activeWrapScale();
  const m = placedInkMemo.get(leaf);
  if (m && m.scale === scale && m.bands === bands && m.wrap === wrap && m.rect.x === rect.x && m.rect.y === rect.y && m.rect.w === rect.w && m.rect.h === rect.h) return m.value;
  const value = build();
  placedInkMemo.set(leaf, { rect: { ...rect }, scale, bands, wrap, value });
  return value;
}

/**
 * Maps a drawing made in local coordinates (ink box `local`) onto a placed graphic rect: the local
 * ink lands exactly on `target`. Stretching is horizontal only; the caller widens its drawing by
 * `target.w - local.w` (returned as `extraW`).
 */
export function inkOffset(local: Rect, target: Rect): { dx: number; dy: number; extraW: number } {
  return { dx: target.x - local.x, dy: target.y - local.y, extraW: target.w - local.w };
}

/**
 * Stacks text blocks vertically with `gapBefore` between consecutive present blocks. Returns the
 * total ink height and the first baseline of each block, relative to the top of the stack.
 */
export function stackBlocks(items: Array<{ block?: ComputedTextBlock; gapBefore: number }>): {
  height: number;
  baselines: Array<number | undefined>;
} {
  let y = 0;
  let any = false;
  const baselines: Array<number | undefined> = [];
  for (const it of items) {
    if (!it.block || it.block.lines.length === 0) {
      baselines.push(undefined);
      continue;
    }
    if (any) y += it.gapBefore;
    baselines.push(y + blockAscent(it.block));
    y += blockInkHeight(it.block);
    any = true;
  }
  return { height: y, baselines };
}
