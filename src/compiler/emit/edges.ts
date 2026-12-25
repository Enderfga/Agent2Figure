import type { SolvedLayout } from '../layout.js';
import type { Palette } from '../palettes.js';
import type { Point, RoutedEdge } from '../router.js';
import { ARROW_LENGTH, edgeLabelBaselines, edgeLabelBox, stopgradPill, stopgradPillCenter } from '../edge-geometry.js';
import { FONT_FAMILY } from '../text-measure.js';
import { detailClass, roleStyle } from './common.js';
import { esc, formatRichText } from './text.js';

export type ArrowMarkerVariant = 'end' | 'start' | 'mini';

/** Returns the id of a `<marker>` arrowhead in `color`, adding its definition to `defs` on first use. */
export type ArrowMarkerFactory = (color: string, variant: ArrowMarkerVariant) => string;

export interface EdgeStroke {
  color: string;
  /** `stroke-dasharray="…"` attribute, or '' for a solid line. */
  dash: string;
  width: number;
  /** Dashed kinds use butt caps so the pattern keeps its proportions; solid lines are rounded. */
  linecap: 'round' | 'butt';
}

/**
 * Stroke of each edge kind. Every kind has its own dash structure (dash length and gap, dash-dot,
 * dots, paired dashes), so kinds stay distinct in grayscale, where color no longer tells them apart:
 * flow solid · dashed sparse dash 4/6 · cond dash 6/4 · loop dash-dot · residual long dash ·
 * ema dots · loss short dash · control dash-dot-dot · stopgrad paired dashes (plus its sg pill).
 */
export function edgeStroke(palette: Palette, kind: RoutedEdge['spec']['kind']): EdgeStroke {
  const dashed = (color: string, pattern: string, width: number): EdgeStroke => ({
    color,
    dash: `stroke-dasharray="${pattern}"`,
    width,
    linecap: 'butt',
  });
  switch (kind) {
    case 'cond':
      return dashed(palette.edgeCond, '6 4', 1.8);
    case 'loop':
      return dashed(palette.edgeCond, '10 3 2 3', 1.8);
    case 'residual':
      if (palette.flat) return { color: palette.edgeResidual, dash: '', width: 1.8, linecap: 'round' };
      return dashed(palette.edgeResidual, '11 4', 1.8);
    case 'ema':
      return dashed(palette.edgeResidual, '1.6 3', 2.0);
    case 'loss':
      return dashed(palette.edgeLoss, '3 3', 1.8);
    case 'control':
      return dashed(palette.edgeControl, '8 3 2 3 2 3', 1.6);
    case 'stopgrad':
      return dashed(palette.edgeControl, '3.5 2 3.5 7', 1.8);
    case 'dashed':
      return dashed(palette.edgeDefault, '4 6', 1.6);
    case 'flow':
    default:
      return { color: palette.edgeDefault, dash: '', width: 2.0, linecap: 'round' };
  }
}

/**
 * The small arrowhead primitives draw inside their graphics (variant `mini`): its viewBox, the
 * reference point placed on the line's end, its size in user units and its outline.
 */
export const MINI_ARROW = {
  viewBox: [8, 6],
  ref: [6.8, 3],
  size: [6.2, 5],
  outline: [
    [0, 0.5],
    [7.4, 3],
    [0, 5.5],
    [1.7, 3],
  ],
} as const;

/**
 * Per-color arrowhead markers (Illustrator-safe: one marker per color instead of `context-stroke`),
 * defined once each in `defs` in first-use order.
 */
export function createArrowMarkerFactory(defs: string[]): ArrowMarkerFactory {
  const markerCache = new Set<string>();
  return (color: string, variant: ArrowMarkerVariant): string => {
    const cleanHex = color.replace(/[^A-Za-z0-9]/g, '').toLowerCase() || 'ink';
    const id = `a2f-arrow-${variant}-${cleanHex}`;
    if (!markerCache.has(id)) {
      markerCache.add(id);
      if (variant === 'end') {
        defs.push(
          `<marker id="${id}" viewBox="0 0 10 8" refX="8.8" refY="4" markerWidth="8.5" markerHeight="7" markerUnits="userSpaceOnUse" orient="auto">` +
            `<path d="M 0 0.6 L 9.5 4 L 0 7.4 L 2.2 4 Z" fill="${color}"/>` +
            `</marker>`,
        );
      } else if (variant === 'start') {
        defs.push(
          `<marker id="${id}" viewBox="0 0 10 8" refX="1.2" refY="4" markerWidth="8.5" markerHeight="7" markerUnits="userSpaceOnUse" orient="auto">` +
            `<path d="M 10 0.6 L 0.5 4 L 10 7.4 L 7.8 4 Z" fill="${color}"/>` +
            `</marker>`,
        );
      } else {
        const { viewBox, ref, size, outline } = MINI_ARROW;
        defs.push(
          `<marker id="${id}" viewBox="0 0 ${viewBox[0]} ${viewBox[1]}" refX="${ref[0]}" refY="${ref[1]}" markerWidth="${size[0]}" markerHeight="${size[1]}" markerUnits="userSpaceOnUse" orient="auto">` +
            `<path d="M ${outline.map((p) => p.join(' ')).join(' L ')} Z" fill="${color}"/>` +
            `</marker>`,
        );
      }
    }
    return id;
  };
}

/**
 * Converts a strictly orthogonal polyline into a rounded-corner SVG path (r=6px). The corner next
 * to an arrowhead shrinks (or stays sharp) so the head always sits on `protectEnd` px of straight
 * line; `protectStart` does the same for a start arrowhead.
 */
export function roundedOrthogonalD(pts: Point[], radius = 6, protectEnd = 0, protectStart = 0, sharp: Point[] = []): string {
  if (pts.length === 0) return '';
  if (pts.length <= 2) {
    return 'M ' + pts.map((p) => `${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(' L ');
  }
  const cmds: string[] = [`M ${pts[0].x.toFixed(1)} ${pts[0].y.toFixed(1)}`];
  for (let i = 1; i < pts.length - 1; i++) {
    const p0 = pts[i - 1];
    const p1 = pts[i];
    const p2 = pts[i + 1];
    const d1 = Math.hypot(p1.x - p0.x, p1.y - p0.y);
    const d2 = Math.hypot(p2.x - p1.x, p2.y - p1.y);
    let r = Math.min(radius, d1 * 0.42, d2 * 0.42);
    if (i === pts.length - 2 && protectEnd > 0) r = Math.min(r, d2 - protectEnd);
    if (i === 1 && protectStart > 0) r = Math.min(r, d1 - protectStart);
    if (sharp.some((q) => Math.abs(q.x - p1.x) < 0.5 && Math.abs(q.y - p1.y) < 0.5)) r = 0;
    if (r < 1.2) {
      cmds.push(`L ${p1.x.toFixed(1)} ${p1.y.toFixed(1)}`);
      continue;
    }
    const bx = p1.x - ((p1.x - p0.x) / d1) * r;
    const by = p1.y - ((p1.y - p0.y) / d1) * r;
    const ax = p1.x + ((p2.x - p1.x) / d2) * r;
    const ay = p1.y + ((p2.y - p1.y) / d2) * r;
    cmds.push(`L ${bx.toFixed(1)} ${by.toFixed(1)} Q ${p1.x.toFixed(1)} ${p1.y.toFixed(1)} ${ax.toFixed(1)} ${ay.toFixed(1)}`);
  }
  const last = pts[pts.length - 1];
  cmds.push(`L ${last.x.toFixed(1)} ${last.y.toFixed(1)}`);
  return cmds.join(' ');
}

/** Straight run kept in front of an arrowhead: the head and 6px of visible shaft. */
const HEAD_RUN = ARROW_LENGTH + 6;

/**
 * Emits routed orthogonal connectors (rounded bends, per-color markers, bus junction dots,
 * stop-gradient adornments) and their labels, as the contents of the edge and edge-label layers.
 * An edge the router could not draw is emitted as an empty group carrying `data-a2f-route-error`.
 */
export function emitEdges(
  edges: RoutedEdge[],
  palette: Palette,
  scale: SolvedLayout['scale'],
  ensureArrowMarker: ArrowMarkerFactory,
  hideL3: boolean | undefined,
  /** Color of the ground under a point: what a label's backing is filled with. White when unset. */
  groundAt?: (p: Point) => string,
): { edgeParts: string[]; edgeLabelParts: string[] } {
  const edgeParts: string[] = [];
  const edgeLabelParts: string[] = [];
  for (const re of edges) {
    const dCls = detailClass(re.spec.detailLevel);
    if (hideL3 && dCls === 'l3') continue;

    const groupAttrs =
      `class="a2f-edge ${dCls}" data-a2f-edge="${esc(re.id)}" data-a2f-edge-kind="${re.spec.kind}" data-from="${esc(re.spec.from)}" data-to="${esc(re.spec.to)}" ` +
      `data-from-side="${re.fromSide}" data-to-side="${re.toSide}"`;
    const pts = re.points;
    if (re.error || pts.length < 2) {
      edgeParts.push(`<g ${groupAttrs} data-a2f-route-error="${esc(re.error ?? 'route_failed')}"></g>`);
      continue;
    }

    const kindStroke = edgeStroke(palette, re.spec.kind);
    const st = re.spec.role ? { ...kindStroke, color: roleStyle(palette, re.spec.role).stroke } : kindStroke;
    const d = roundedOrthogonalD(pts, 6, HEAD_RUN, re.spec.bidirectional ? HEAD_RUN : 0, re.sharpCorners);
    const endMarker = ensureArrowMarker(st.color, 'end');
    const markerStart = re.spec.bidirectional ? ` marker-start="url(#${ensureArrowMarker(st.color, 'start')})"` : '';

    let extraEdgeMark = '';
    for (const j of re.junctions ?? []) {
      extraEdgeMark += `<circle class="a2f-junction" cx="${j.x.toFixed(1)}" cy="${j.y.toFixed(1)}" r="3.2" fill="${st.color}"/>`;
    }
    const sg = re.spec.kind === 'stopgrad' ? stopgradPillCenter(pts) : null;
    if (sg) {
      // The pill is sized from the small type token, so the label prints at the figure's small size.
      const { w, h, fontPx } = stopgradPill(scale);
      extraEdgeMark +=
        `<rect x="${(sg.x - w / 2).toFixed(1)}" y="${(sg.y - h / 2).toFixed(1)}" width="${w}" height="${h}" rx="3.5" fill="#64748B"/>` +
        `<text x="${sg.x.toFixed(1)}" y="${(sg.y + fontPx * 0.34).toFixed(1)}" font-family="${FONT_FAMILY}" font-size="${fontPx}" font-weight="700" fill="#FFFFFF" text-anchor="middle">sg</text>`;
    }

    edgeParts.push(
      `<g ${groupAttrs}>` +
        `<path d="${d}" fill="none" stroke="${st.color}" stroke-width="${st.width}" ${st.dash} ` +
        `stroke-linecap="${st.linecap}" stroke-linejoin="round" marker-end="url(#${endMarker})"${markerStart}/>` +
        extraEdgeMark +
        `</g>`,
    );

    if (re.spec.label && re.labelPos) {
      const box = re.label ?? edgeLabelBox(re.spec.label, scale);
      const lx = re.labelPos.x;
      const ly = re.labelPos.y;
      const baselines = edgeLabelBaselines(box, ly);
      const lines = box.lines
        .map(
          (line, i) =>
            `<text x="${lx.toFixed(1)}" y="${baselines[i].toFixed(1)}" font-family="${FONT_FAMILY}" ` +
            `font-size="${box.fontPx}" font-weight="400" fill="${palette.flat && re.spec.role ? roleStyle(palette, re.spec.role).subtext : st.color}" text-anchor="middle">${formatRichText(line)}</text>`,
        )
        .join('');
      edgeLabelParts.push(
        `<g class="a2f-edge-label ${dCls}" data-for-edge="${esc(re.id)}">` +
          `<rect x="${(lx - box.w / 2).toFixed(1)}" y="${(ly - box.h / 2).toFixed(1)}" width="${box.w.toFixed(1)}" height="${box.h.toFixed(1)}" rx="3.5" fill="${groundAt?.(re.labelPos) ?? '#FFFFFF'}" fill-opacity="0.95"/>` +
          lines +
          `</g>`,
      );
    }
  }
  return { edgeParts, edgeLabelParts };
}
