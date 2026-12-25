/**
 * Where a container draws its header band (step tag, title, subtitle, badge), its repeat pill, the
 * depth card of a repeated stack and its stage dividers. The emitter draws from this geometry and
 * the router keeps connectors and labels off the same marks, so the two cannot drift apart.
 */

import type { ContainerNode } from '../../spec/schema.js';
import type { Rect, SolvedLayout, SolvedNode } from '../layout.js';
import { measureLineExtents, measureTextWidth } from '../text-measure.js';
import { containerHasFrame, effectiveContainerLayout } from './containers.js';

/** One line of header text: left end and baseline, font size, measured width and vertical extent. */
export interface HeaderText {
  x: number;
  baseline: number;
  fontPx: number;
  w: number;
  /** Glyph extent above and below the baseline (math can reach past the font's own). */
  ascent: number;
  descent: number;
}

function headerText(text: string, x: number, baseline: number, fontPx: number, bold: boolean): HeaderText {
  const ext = measureLineExtents(text, fontPx, { bold });
  return { x, baseline, fontPx, w: measureTextWidth(text, fontPx, { bold }), ascent: ext.ascent, descent: ext.descent };
}

export interface ContainerHeaderLayout {
  framed: boolean;
  mode: 'row' | 'col' | 'grid';
  /** Dashed stage dividers between the children (a row or column with two or more children). */
  dividers: boolean;
  /** Top and height of the header's pill row (step tag, title line, badge). */
  pillY: number;
  pillH: number;
  stepTag?: Rect;
  title?: HeaderText;
  subtitle?: HeaderText;
  badge?: Rect;
  /** The repeat pill ("×N") and its font size. */
  repeat?: Rect & { fontPx: number };
  /** The offset card drawn behind a repeated stack, showing depth. */
  depthCard?: Rect;
  /** The dashed stage dividers between the children (when their rects are given). */
  dividerLines: Array<{ x1: number; y1: number; x2: number; y2: number }>;
}

/** Baseline of text in a pill of height `pillH` whose top is `pillY`. */
export function pillBaseline(pillY: number, pillH: number): number {
  return pillY + pillH * 0.72;
}

/**
 * The header geometry of a placed container, or null when it draws nothing (no frame and no
 * dividers). Header text is drawn only when the container draws a frame or dividers. Divider lines
 * are placed between `childRects`, the rects of its children in order.
 */
export function containerHeaderLayout(
  node: ContainerNode,
  sn: Pick<SolvedNode, 'rect' | 'innerRect' | 'childrenIds'>,
  scale: SolvedLayout['scale'],
  childRects: Rect[] = [],
): ContainerHeaderLayout | null {
  const framed = containerHasFrame(node);
  const mode = effectiveContainerLayout(node);
  const dividers = node.divider === 'dashed' && mode !== 'grid' && sn.childrenIds.length >= 2;
  if (!framed && !dividers) return null;

  const { x, y, w, h } = sn.rect;
  const pillH = Math.ceil(scale.badgeFontPx + 5);
  const pillY = y + 8;
  const out: ContainerHeaderLayout = { framed, mode, dividers, pillY, pillH, dividerLines: [] };
  if (framed && node.kind === 'stack' && node.repeat) out.depthCard = { x: x + 5, y: y + 5, w, h };
  if (dividers) {
    // Vertical in a row, horizontal in a column, midway between neighbouring children
    const inner = sn.innerRect;
    for (let i = 0; i + 1 < childRects.length; i++) {
      const [a, b] = [childRects[i], childRects[i + 1]];
      if (mode === 'row') {
        const mx = (a.x + a.w + b.x) / 2;
        out.dividerLines.push({ x1: mx, y1: inner.y + 4, x2: mx, y2: inner.y + inner.h - 4 });
      } else {
        const my = (a.y + a.h + b.y) / 2;
        out.dividerLines.push({ x1: inner.x + 4, y1: my, x2: inner.x + inner.w - 4, y2: my });
      }
    }
  }

  if (node.title || node.stepTag || node.badge) {
    let tx = x + 14;
    if (node.stepTag) {
      const tagW = Math.max(22, measureTextWidth(node.stepTag, scale.badgeFontPx, { bold: true }) + 12);
      out.stepTag = { x: tx, y: pillY, w: tagW, h: pillH };
      tx += tagW + 8;
    }
    if (node.title) out.title = headerText(node.title, tx, pillBaseline(pillY, pillH), scale.titleFontPx, true);
    if (node.subtitle) {
      const fontPx = scale.subFontPx;
      out.subtitle = headerText(node.subtitle, x + 14, pillY + pillH + fontPx + 3, fontPx, false);
    }
    if (node.titleAlign === 'end') {
      // The whole title group moves; a badge keeps the corner
      const room = node.badge ? measureTextWidth(node.badge, scale.badgeFontPx, { bold: true }) + 14 + 18 : 14;
      const line = (out.title ? out.title.x + out.title.w : tx - 8) - (x + 14);
      const shift = Math.max(0, x + w - room - line - (x + 14));
      if (out.stepTag) out.stepTag.x += shift;
      if (out.title) out.title.x += shift;
      if (out.subtitle) out.subtitle.x = Math.max(x + 14, x + w - 14 - out.subtitle.w);
    }
    if (node.badge) {
      const bw = measureTextWidth(node.badge, scale.badgeFontPx, { bold: true }) + 14;
      out.badge = { x: x + w - bw - 10, y: pillY, w: bw, h: pillH };
    }
  }

  if (node.repeat) {
    const fontPx = scale.badgeFontPx;
    const rw = measureTextWidth(node.repeat, fontPx, { bold: true }) + 10;
    if (mode === 'row') {
      // A row's flow enters and leaves through its sides at mid-height: the pill sits in the header
      // band, right-aligned (left of a badge), like the header's other pills.
      const right = out.badge ? out.badge.x - 6 : x + w - 10;
      out.repeat = { x: right - rw, y: pillY, w: rw, h: pillH, fontPx };
    } else {
      // Mid-height in the strip reserved on the right of a column stack
      const rh = Math.max(22, Math.ceil(fontPx + 6));
      out.repeat = { x: x + w - rw - 6, y: y + h / 2 - rh / 2, w: rw, h: rh, fontPx };
    }
  }
  return out;
}

/** The boxes a container's header text and pills cover (empty when it draws no header). */
export function containerHeaderBoxes(hl: ContainerHeaderLayout | null): Rect[] {
  if (!hl) return [];
  const boxes: Rect[] = [];
  if (hl.stepTag) boxes.push(hl.stepTag);
  for (const t of [hl.title, hl.subtitle]) {
    if (t) {
      const top = t.baseline - Math.max(t.fontPx * 0.85, t.ascent);
      boxes.push({ x: t.x, y: top, w: t.w, h: t.baseline + Math.max(t.fontPx * 0.25, t.descent) - top });
    }
  }
  if (hl.badge) boxes.push(hl.badge);
  if (hl.repeat) boxes.push({ x: hl.repeat.x, y: hl.repeat.y, w: hl.repeat.w, h: hl.repeat.h });
  return boxes;
}
