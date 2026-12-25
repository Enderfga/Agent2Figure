/**
 * SVG emission: one pass over the solved layout and routed edges. Leaves are drawn by their
 * primitive (primitives/), containers, edges and the legend by emit/; this file owns the document:
 * defs (markers, gradients, clip paths), the layer order, the X-ray overlay, style and metadata.
 */

import { generateAltText, plainText } from '../spec/alt-text.js';
import { sourceMetadataElement, specDirAttribute } from '../spec/embed.js';
import { type FigureSpec, type LayoutNode, isContainerNode } from '../spec/schema.js';
import { detailClass } from './emit/common.js';
import { containerFill, emitContainer } from './emit/containers.js';
import { createArrowMarkerFactory, emitEdges } from './emit/edges.js';
import { emitLegend } from './emit/legend.js';
import { esc, finalizeText, formatRichText } from './emit/text.js';
import type { SolvedLayout } from './layout.js';
import { containerHasFrame } from './layout/containers.js';
import { getPalette, printGrayFilter } from './palettes.js';
import { assetMarkRect } from './primitives/asset.js';
import { type EmitContext, emitLeaf } from './primitives/index.js';
import type { RoutedEdge } from './router.js';
import { FONT_FAMILY, MONO_FONT_FAMILY, withTypesetting } from './text-measure.js';

export interface EmitSvgOptions {
  /** Directory that relative asset `src` paths are resolved against (the spec's directory). */
  assetBaseDir?: string;
  /** Directory the SVG is written to: `embedAssets: 'link'` hrefs are relative to it (default assetBaseDir). */
  hrefBaseDir?: string;
  embedAssets?: 'inline' | 'link';
  /** Read asset and symbol files only from inside this directory (for specs that are not the user's own). */
  confineTo?: string;
  assetUriCache?: Map<string, string>;
  hideL3?: boolean;
  grayscale?: boolean;
  xray?: boolean;
  includeMetadata?: boolean;
  /**
   * The spec as written (styles and components unexpanded), embedded gzip+base64 in
   * `<metadata id="a2f-source">` when `includeMetadata` is set, so `a2f extract` can recover it.
   */
  sourceSpec?: unknown;
  /** Text for the root `<desc>`; defaults to generateAltText(spec). */
  description?: string;
}

function collectHiddenIds(root: LayoutNode): Set<string> {
  const hidden = new Set<string>();
  const walk = (node: LayoutNode, underL3: boolean): void => {
    const isHidden = underL3 || node.detailLevel === 'L3';
    if (isHidden) hidden.add(node.id);
    if (isContainerNode(node)) for (const c of node.children) walk(c, isHidden);
  };
  walk(root, false);
  return hidden;
}

/** Primitives wrap their text again as they draw it, at the reflow step layout chose. */
const typesettingOf = (spec: FigureSpec, layout: SolvedLayout) => ({
  profile: spec.meta.font,
  scriptFloorPx: layout.scale.scriptFloorPx,
  wrapScale: layout.print.reflow.wrapScale,
});

export function emitSvg(spec: FigureSpec, layout: SolvedLayout, edges: RoutedEdge[], opts?: EmitSvgOptions): string {
  return withTypesetting(typesettingOf(spec, layout), () => finalizeText(emitDocument(spec, layout, edges, opts)));
}

/**
 * The drawing as exporters to other formats read it: emitSvg's document before finalizeText, so every
 * label still carries its source (`data-a2f-rich`) and can be typeset again by another program. Its
 * images are always inline.
 */
export function emitInterchangeSvg(spec: FigureSpec, layout: SolvedLayout, edges: RoutedEdge[], opts?: EmitSvgOptions): string {
  const plain: EmitSvgOptions = { ...opts, embedAssets: 'inline', hideL3: false, grayscale: false, xray: false, includeMetadata: false };
  return withTypesetting(typesettingOf(spec, layout), () => emitDocument(spec, layout, edges, plain));
}

/** Draws the document; the text of its labels is still to be resolved (finalizeText). */
function emitDocument(spec: FigureSpec, layout: SolvedLayout, edges: RoutedEdge[], opts?: EmitSvgOptions): string {
  const palette = getPalette(spec.meta.palette, spec.meta.customPalette);
  const { width: W, height: H, scale } = layout;

  const defs: string[] = [];
  const ensureArrowMarker = createArrowMarkerFactory(defs);

  // Smooth plasma-inspired vertical gradient for probability density marginals (p_0 / p_1)
  defs.push(
    `<linearGradient id="a2f-density-grad" x1="0" y1="0" x2="0" y2="1">` +
      `<stop offset="0%" stop-color="#3B2878"/>` +
      `<stop offset="28%" stop-color="#9E2A5B"/>` +
      `<stop offset="52%" stop-color="#E5863B"/>` +
      `<stop offset="76%" stop-color="#9E2A5B"/>` +
      `<stop offset="100%" stop-color="#3B2878"/>` +
      `</linearGradient>`,
  );

  // Subtle vertical and horizontal role gradients (native vector linearGradient — clean in PDF and resvg)
  for (const [roleName, rs] of Object.entries(palette.roles)) {
    defs.push(
      `<linearGradient id="grad-${roleName}" x1="0" y1="0" x2="0" y2="1">` +
        `<stop offset="0%" stop-color="${rs.fill}"/>` +
        `<stop offset="100%" stop-color="${rs.fillEnd ?? rs.fill}"/>` +
        `</linearGradient>`,
      `<linearGradient id="grad-h-${roleName}" x1="0" y1="0" x2="1" y2="0">` +
        `<stop offset="0%" stop-color="${rs.fill}"/>` +
        `<stop offset="100%" stop-color="${rs.fillEnd ?? rs.fill}"/>` +
        `</linearGradient>`,
    );
  }

  // The grayscale view: every pixel as the gray a print shows (luminance), as figure.gray.png does
  if (opts?.grayscale) defs.push(printGrayFilter('a2f-print-gray'));

  const panelParts: string[] = [];
  const nodeParts: string[] = [];

  const leafCtx: EmitContext = { palette, scale, density: spec.meta.density, defs, ensureArrowMarker, opts };

  // Optional title
  if (spec.meta.title && layout.titleRect) {
    const tr = layout.titleRect;
    panelParts.push(
      `<text x="${(tr.x + tr.w / 2).toFixed(1)}" y="${(tr.y + 18).toFixed(1)}" ` +
        `font-family="${FONT_FAMILY}" font-size="${scale.titleFontPx}" font-weight="700" ` +
        `fill="${palette.ink}" text-anchor="middle">${formatRichText(spec.meta.title)}</text>`,
    );
  }

  // hideL3: an L3 node hides everything under it, and edges touching a hidden node are dropped.
  const hidden = opts?.hideL3 ? collectHiddenIds(spec.root) : new Set<string>();

  // Emit containers (panels / stacks) and leaf nodes
  for (const id of layout.orderedIds) {
    const sn = layout.nodes.get(id)!;
    const node = sn.node;
    const dCls = detailClass(node.detailLevel);
    if (hidden.has(id) || node.hidden) continue;

    if (isContainerNode(node)) {
      const container = emitContainer(node, sn, layout, palette, dCls);
      if (container !== null) panelParts.push(container);
    } else {
      nodeParts.push(emitLeaf(node, sn, leafCtx, dCls));
    }
  }

  // The innermost framed container under a point gives the ground its color
  const groundAt = (p: { x: number; y: number }): string => {
    let fill = palette.background;
    for (const id of layout.orderedIds) {
      const { node, rect: r } = layout.nodes.get(id)!;
      if (!isContainerNode(node) || node.hidden || hidden.has(id) || !containerHasFrame(node)) continue;
      if (p.x >= r.x && p.x <= r.x + r.w && p.y >= r.y && p.y <= r.y + r.h) fill = containerFill(node, palette);
    }
    return fill;
  };
  const visibleEdges = hidden.size > 0 ? edges.filter((e) => !hidden.has(e.spec.from) && !hidden.has(e.spec.to)) : edges;
  const { edgeParts, edgeLabelParts } = emitEdges(visibleEdges, palette, scale, ensureArrowMarker, opts?.hideL3, palette.flat ? groundAt : undefined);

  // Zoom: two thin lines open from a box to the panel that shows it enlarged
  for (const e of spec.edges) {
    const [a, b] = [layout.nodes.get(e.from), layout.nodes.get(e.to)];
    if (e.kind !== 'zoom' || !a || !b || hidden.has(e.from) || hidden.has(e.to)) continue;
    const mark = e.fromMark !== undefined && a.node.kind === 'asset' ? assetMarkRect(a.node, a.rect, layout.scale, e.fromMark) : undefined;
    const [p, q] = [mark ?? a.anchorRect, b.anchorRect];
    const lines =
      q.y >= p.y + p.h - 1 || q.y + q.h <= p.y + 1
        ? [[p.x, q.x], [p.x + p.w, q.x + q.w]].map(([x1, x2]) => (q.y > p.y ? [x1, p.y + p.h, x2, q.y] : [x1, p.y, x2, q.y + q.h]))
        : [[p.y, q.y], [p.y + p.h, q.y + q.h]].map(([y1, y2]) => (q.x > p.x ? [p.x + p.w, y1, q.x, y2] : [p.x, y1, q.x + q.w, y2]));
    // From a mark the lines cross the picture, so they go over it, with a light edge
    (mark ? nodeParts : panelParts).push(
      `<g class="a2f-zoom a2f-decoration">${lines
        .map(([x1, y1, x2, y2]) => `${mark ? `<path class="a2f-decoration" d="M ${x1.toFixed(1)} ${y1.toFixed(1)} L ${x2.toFixed(1)} ${y2.toFixed(1)}" fill="none" stroke="#FFFFFF" stroke-width="${(palette.stroke.hairline * 3).toFixed(1)}"/>` : ''}<path class="a2f-decoration" d="M ${x1.toFixed(1)} ${y1.toFixed(1)} L ${x2.toFixed(1)} ${y2.toFixed(1)}" fill="none" stroke="${palette.edgeControl}" stroke-width="${palette.stroke.hairline}" stroke-dasharray="4 3"/>`)
        .join('')}</g>`,
    );
  }

  const legendParts = emitLegend(spec, layout, palette);

  const styleBlock = [
    `<style>`,
    `  text { font-family: ${FONT_FAMILY}; }`,
    `  .mono { font-family: ${MONO_FONT_FAMILY}; }`,
    opts?.hideL3 ? `  .l3 { display: none; }` : '',
    opts?.grayscale ? `  svg { filter: url(#a2f-print-gray); }` : '',
    `</style>`,
  ]
    .filter(Boolean)
    .join('\n');

  const metaJson = opts?.includeMetadata
    ? `<metadata id="a2f-meta">${esc(
        JSON.stringify({
          version: spec.version,
          claim: spec.meta.claim,
          targetWidthMm: layout.print.targetWidthMm,
          ...(spec.meta.venue ? { venue: spec.meta.venue } : {}),
          minFontPt: layout.print.minFontPt,
          font: spec.meta.font,
          palette: spec.meta.palette,
          canvas: { width: W, height: H },
          print: layout.print,
        }),
      )}</metadata>`
    : '';
  // Output options that change the bytes are recorded so `a2f verify` can recompile the same way.
  const outputOptions: Record<string, unknown> = {
    ...(opts?.embedAssets === 'link' ? { embedAssets: 'link' } : {}),
    ...(opts?.xray ? { xray: true } : {}),
    ...(opts?.grayscale ? { grayscale: true } : {}),
  };
  const sourceAttrs = {
    ...(Object.keys(outputOptions).length > 0 ? { 'data-a2f-options': JSON.stringify(outputOptions) } : {}),
    ...specDirAttribute(opts?.assetBaseDir, opts?.hrefBaseDir),
  };
  const sourceMeta =
    opts?.includeMetadata && opts.sourceSpec !== undefined
      ? sourceMetadataElement(opts.sourceSpec, Object.keys(sourceAttrs).length > 0 ? sourceAttrs : undefined)
      : '';

  // Accessible name and description: role="img" with <title> (figure title, else the claim) and
  // <desc> (the generated alt text).
  const a11yTitle = plainText(spec.meta.title ?? spec.meta.claim);
  const a11yDesc = opts?.description ?? generateAltText(spec);
  const a11yAttrs = ` role="img" aria-labelledby="a2f-title a2f-desc"`;
  const a11y = `<title id="a2f-title">${esc(a11yTitle)}</title>\n<desc id="a2f-desc">${esc(a11yDesc)}</desc>`;

  // Optional Compiler X-Ray / Blueprint Overlay (shows solved bboxes, anchor ports, and §section provenance)
  const xrayParts: string[] = [];
  if (opts?.xray) {
    for (const lid of layout.leafIds) {
      const sn = layout.nodes.get(lid)!;
      const ar = sn.anchorRect;
      const tag = `${sn.id}${sn.node.provenance?.section ? ` · ${sn.node.provenance.section}` : ''}`;
      const tagW = Math.max(32, tag.length * 5.8 + 8);
      const tagY = Math.max(2, ar.y - 13);
      xrayParts.push(
        `<rect x="${ar.x.toFixed(1)}" y="${ar.y.toFixed(1)}" width="${ar.w.toFixed(1)}" height="${ar.h.toFixed(1)}" fill="#0EA5E9" fill-opacity="0.06" stroke="#0284C7" stroke-width="1.1" stroke-dasharray="3 2.5"/>`,
        `<rect x="${ar.x.toFixed(1)}" y="${tagY.toFixed(1)}" width="${tagW.toFixed(1)}" height="12.5" rx="3" fill="#FFFFFF" fill-opacity="0.94" stroke="#0284C7" stroke-width="0.8"/>`,
        `<text x="${(ar.x + 4).toFixed(1)}" y="${(tagY + 9.2).toFixed(1)}" font-family="${MONO_FONT_FAMILY}" font-size="8.8" fill="#0369A1">${esc(tag)}</text>`,
      );
    }
    for (const re of edges) {
      xrayParts.push(
        `<circle cx="${re.start.x.toFixed(1)}" cy="${re.start.y.toFixed(1)}" r="3.2" fill="#E11D48"/>`,
        `<circle cx="${re.end.x.toFixed(1)}" cy="${re.end.y.toFixed(1)}" r="3.2" fill="#059669"/>`,
      );
    }
  }

  // Physical size: the width the figure prints at (the canvas at its natural size, at most the
  // target width), so the SVG, the PDF page and the PPTX slide are all 1:1 at print size and font
  // sizes in pt are what the paper shows. The target it was made for is recorded beside it.
  const widthMm = layout.print.widthMm;
  const heightMm = Math.round(((widthMm * H) / W) * 100) / 100;
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${widthMm}mm" height="${heightMm}mm" ` +
      `data-a2f-target-width-mm="${layout.print.targetWidthMm}" data-a2f-font="${spec.meta.font}"${palette.flat ? ' data-a2f-look="plain"' : ''}${a11yAttrs}>`,
    a11y,
    metaJson,
    sourceMeta,
    `<defs>${defs.join('')}</defs>`,
    styleBlock,
    `<rect x="0" y="0" width="${W}" height="${H}" fill="${palette.background}"/>`,
    `<g id="layer-panels">${panelParts.join('\n')}</g>`,
    `<g id="layer-nodes">${nodeParts.join('\n')}</g>`,
    `<g id="layer-edges">${edgeParts.join('\n')}</g>`,
    `<g id="layer-edge-labels">${edgeLabelParts.join('\n')}</g>`,
    legendParts.length > 0 ? `<g id="layer-legend">${legendParts.join('\n')}</g>` : '',
    xrayParts.length > 0 ? `<g id="layer-xray">${xrayParts.join('\n')}</g>` : '',
    `</svg>`,
  ]
    .filter(Boolean)
    .join('\n');
}
