import type { ContainerNode } from '../../spec/schema.js';
import type { SolvedLayout, SolvedNode } from '../layout.js';
import { containerHeaderLayout, pillBaseline } from '../layout/container-header.js';
import type { Palette } from '../palettes.js';
import { FONT_FAMILY } from '../text-measure.js';
import { areaTint, provenanceAttrs, roleStyle } from './common.js';
import { esc, formatRichText } from './text.js';

/** Fill of a container's box. */
export function containerFill(node: ContainerNode, palette: Palette): string {
  if (node.frame === 'tinted' && node.role) return areaTint(roleStyle(palette, node.role));
  return node.frame === 'dashed' || node.kind === 'stack' ? '#FFFFFF' : palette.panelFill;
}

/**
 * Emits a container's frame (card, dashed or tinted box, stacked repeat cards), its dashed stage
 * dividers, its header band (step tag, title, subtitle, badge) and its repeat pill, as one group.
 * Returns null when the container draws nothing (unframed and without dividers).
 */
export function emitContainer(
  node: ContainerNode,
  sn: SolvedNode,
  layout: SolvedLayout,
  palette: Palette,
  dCls: string,
): string | null {
  const scale = layout.scale;
  const { x, y, w, h } = sn.rect;
  const childRects = sn.childrenIds.map((cid) => layout.nodes.get(cid)?.rect).filter((r): r is NonNullable<typeof r> => Boolean(r));
  const hl = containerHeaderLayout(node, sn, scale, childRects);
  if (!hl) return null;
  const { framed, pillY, pillH } = hl;

  const rs = node.role ? roleStyle(palette, node.role) : null;
  const fill = containerFill(node, palette);
  const stroke = node.frame === 'dashed' ? (rs ? rs.stroke : '#CBD5E1') : rs ? rs.stroke : palette.panelStroke;
  const strokeOpacity = node.frame === 'dashed' && rs ? 'stroke-opacity="0.58"' : '';
  const dash = node.frame === 'dashed' ? 'stroke-dasharray="6 4"' : '';
  const sw = node.kind === 'stack' ? palette.stroke.frame : palette.stroke.container;
  const rx = node.kind === 'stack' ? palette.radius.md : palette.radius.lg;

  const parts: string[] = [];

  if (framed) {
    // Repeat stack visual depth (pure vector offset cards, no raster filter)
    if (hl.depthCard) {
      const d = hl.depthCard;
      parts.push(
        `<rect x="${d.x.toFixed(1)}" y="${d.y.toFixed(1)}" width="${d.w.toFixed(1)}" height="${d.h.toFixed(1)}" rx="${rx}" fill="#FFFFFF" stroke="${stroke}" stroke-width="${palette.stroke.thin}" opacity="0.55"/>`,
      );
    }

    parts.push(
      `<rect class="a2f-container-box" x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${w.toFixed(1)}" height="${h.toFixed(1)}" rx="${rx}" ` +
        `fill="${fill}" stroke="${stroke}" ${strokeOpacity} stroke-width="${sw}" ${dash}/>`,
    );
  }

  // Optional dashed stage dividers between children: vertical in a row, horizontal in a column
  for (const d of hl.dividerLines) {
    parts.push(
      `<line x1="${d.x1.toFixed(1)}" y1="${d.y1.toFixed(1)}" x2="${d.x2.toFixed(1)}" y2="${d.y2.toFixed(1)}" stroke="#CBD5E1" stroke-width="${palette.stroke.thin}" stroke-dasharray="5 4"/>`,
    );
  }

  // Header band with optional stepTag (e.g. "a"), title, subtitle, and right-aligned badge
  const pillText = pillBaseline(pillY, pillH);
  if (hl.stepTag) {
    const tag = hl.stepTag;
    const tagFill = rs ? rs.badgeFill : palette.ink;
    parts.push(
      `<rect x="${tag.x.toFixed(1)}" y="${tag.y.toFixed(1)}" width="${tag.w.toFixed(1)}" height="${tag.h}" rx="${palette.radius.sm}" fill="${tagFill}"/>`,
      `<text x="${(tag.x + tag.w / 2).toFixed(1)}" y="${pillText.toFixed(1)}" font-family="${FONT_FAMILY}" font-size="${scale.badgeFontPx}" font-weight="700" fill="#FFFFFF" text-anchor="middle">${esc(node.stepTag!)}</text>`,
    );
  }

  if (hl.title) {
    parts.push(
      `<text x="${hl.title.x.toFixed(1)}" y="${hl.title.baseline.toFixed(1)}" font-family="${FONT_FAMILY}" font-size="${hl.title.fontPx}" font-weight="700" fill="${rs ? rs.text : palette.ink}">${formatRichText(node.title!)}</text>`,
    );
  }

  if (hl.subtitle) {
    parts.push(
      `<text x="${hl.subtitle.x.toFixed(1)}" y="${hl.subtitle.baseline.toFixed(1)}" font-family="${FONT_FAMILY}" font-size="${hl.subtitle.fontPx}" fill="${palette.subInk}">${formatRichText(node.subtitle!)}</text>`,
    );
  }

  if (hl.badge) {
    const b = hl.badge;
    const bFill = rs ? rs.fillEnd ?? rs.fill : palette.panelHeaderFill;
    const bStroke = rs ? rs.stroke : palette.panelStroke;
    parts.push(
      `<rect x="${b.x.toFixed(1)}" y="${b.y.toFixed(1)}" width="${b.w.toFixed(1)}" height="${b.h}" rx="${palette.radius.sm}" fill="${bFill}" stroke="${bStroke}" stroke-width="${palette.stroke.hairline}"/>`,
      `<text x="${(b.x + b.w / 2).toFixed(1)}" y="${pillText.toFixed(1)}" font-family="${FONT_FAMILY}" font-size="${scale.badgeFontPx}" font-weight="700" fill="${rs ? rs.text : palette.subInk}" text-anchor="middle">${esc(node.badge!)}</text>`,
    );
  }

  // Repeat indicator pill on the right of a stack (e.g., "×N")
  if (hl.repeat) {
    const r = hl.repeat;
    parts.push(
      `<rect x="${r.x.toFixed(1)}" y="${r.y.toFixed(1)}" width="${r.w.toFixed(1)}" height="${r.h}" rx="${palette.radius.sm}" fill="${rs ? rs.fill : palette.panelHeaderFill}" stroke="${stroke}" stroke-width="${palette.stroke.thin}"/>`,
      `<text x="${(r.x + r.w / 2).toFixed(1)}" y="${(r.y + r.h / 2 + r.fontPx * 0.34).toFixed(1)}" font-family="${FONT_FAMILY}" font-size="${r.fontPx}" font-weight="700" fill="${rs ? rs.text : palette.ink}" text-anchor="middle">${esc(node.repeat!)}</text>`,
    );
  }

  return `<g class="a2f-container ${dCls}" data-a2f-kind="${node.kind}" ${provenanceAttrs(node)}>${parts.join('')}</g>`;
}
