import { PNG } from 'pngjs';
import { ALIGNMENT_BAND_PX, ALIGNMENT_TOLERANCE_PX } from '../compiler/layout/geometry.js';
import { renderSvgToPng } from '../render/renderer.js';
import {
  region,
  type AuditIssue,
  type AuditOptions,
  type CheckContext,
  type DensityReport,
  type SvgAuditReport,
} from './audit-types.js';
import {
  checkCanvasOverflow,
  checkConnectorOverlap,
  checkConnectorsThroughShapes,
  checkConnectorsThroughText,
  checkCrossingsAndOrthogonality,
  checkDetours,
  checkEndpoints,
  checkShapeOverlap,
  checkUndrawnEdges,
  resolveEndpoints,
} from './checks-geometry.js';
import { checkAlignment, checkBoldText, checkGrayscale, checkInkAnnotations, checkInkColor, checkLegend, checkRowBalance, checkTitleBaselines } from './checks-style.js';
import { checkBadges, checkGlyphsAndFonts, checkLabels, checkMarkupAndAssets, checkTexts } from './checks-text.js';
import { parseXml } from './svg-dom.js';
import { contains, type Box } from './svg-geometry.js';
import { buildScene, type Scene, type SceneContainer, type SceneNode, type SceneText } from './svg-scene.js';

export type { AuditCode, AuditIssue, AuditOptions, DensityReport, SvgAuditReport } from './audit-types.js';

interface InkMask {
  width: number;
  height: number;
  data: Buffer;
}

function readPng(pngBuf: Buffer): InkMask {
  const png = PNG.sync.read(pngBuf);
  return { width: png.width, height: png.height, data: png.data };
}

function isInkPx(m: InkMask, x: number, y: number): boolean {
  const idx = (y * m.width + x) * 4;
  const r = m.data[idx];
  const g = m.data[idx + 1];
  const b = m.data[idx + 2];
  const minC = Math.min(r, g, b);
  const maxC = Math.max(r, g, b);
  return minC < 245 || maxC - minC > 10;
}

function computeDensity(m: InkMask): DensityReport {
  const { width, height } = m;
  const k = Math.min(8, width, height);
  let cornerWhite = 0;
  let cornerTotal = 0;
  for (const [ox, oy] of [
    [0, 0],
    [width - k, 0],
    [0, height - k],
    [width - k, height - k],
  ]) {
    for (let y = oy; y < oy + k; y++) {
      for (let x = ox; x < ox + k; x++) {
        cornerTotal++;
        if (!isInkPx(m, x, y)) cornerWhite++;
      }
    }
  }
  const tintedBackground = cornerWhite / Math.max(1, cornerTotal) < 0.5;

  let x0 = width;
  let y0 = height;
  let x1 = 0;
  let y1 = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (isInkPx(m, x, y)) {
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
    }
  }
  if (x1 <= x0 || y1 <= y0) {
    return { occupancy: 0, largestEmptyFraction: 1, largestEmptyXPct: [0, 100], largestEmptyYPct: [0, 100], tintedBackground, blankCellFraction: 1 };
  }
  const bw = x1 - x0 + 1;
  const bh = y1 - y0 + 1;
  const cellInk = (cols: number, rows: number): number[][] => {
    const out: number[][] = [];
    for (let r = 0; r < rows; r++) {
      const ry0 = y0 + Math.round((r * bh) / rows);
      const ry1 = y0 + Math.round(((r + 1) * bh) / rows);
      const row: number[] = [];
      for (let c = 0; c < cols; c++) {
        const cx0 = x0 + Math.round((c * bw) / cols);
        const cx1 = x0 + Math.round(((c + 1) * bw) / cols);
        let ink = 0;
        let pix = 0;
        for (let y = ry0; y < ry1; y++) {
          for (let x = cx0; x < cx1; x++) {
            pix++;
            if (isInkPx(m, x, y)) ink++;
          }
        }
        row.push(pix > 0 ? ink / pix : 0);
      }
      out.push(row);
    }
    return out;
  };

  const COLS = 32;
  const ROWS = Math.max(6, Math.round((COLS * bh) / bw));
  const frac = cellInk(COLS, ROWS);
  const occ = frac.map((row) => row.map((f) => f >= 0.04));
  const occupiedCells = occ.reduce((a, row) => a + row.filter(Boolean).length, 0);

  // largest all-empty rectangle (histogram stack)
  const heights = new Array<number>(COLS).fill(0);
  let best = { area: 0, r0: 0, c0: 0, nr: 0, nc: 0 };
  for (let r = 0; r < ROWS; r++) {
    for (let c = 0; c < COLS; c++) heights[c] = occ[r][c] ? 0 : heights[c] + 1;
    const stack: Array<{ start: number; h: number }> = [];
    for (let c = 0; c <= COLS; c++) {
      const h = c < COLS ? heights[c] : 0;
      let start = c;
      while (stack.length > 0 && stack[stack.length - 1].h > h) {
        const top = stack.pop()!;
        const area = top.h * (c - top.start);
        if (area > best.area) best = { area, r0: r - top.h + 1, c0: top.start, nr: top.h, nc: c - top.start };
        start = top.start;
      }
      if (stack.length === 0 || stack[stack.length - 1].h < h) stack.push({ start, h });
    }
  }

  // distributed whitespace: coarse cells with almost no ink
  const coarse = cellInk(24, 24);
  const blankCells = coarse.reduce((a, row) => a + row.filter((f) => f < 0.002).length, 0);

  const totalCells = ROWS * COLS;
  return {
    occupancy: round3(occupiedCells / totalCells),
    largestEmptyFraction: round3(best.area / totalCells),
    largestEmptyXPct: [Math.round((100 * best.c0) / COLS), Math.round((100 * (best.c0 + best.nc)) / COLS)],
    largestEmptyYPct: [Math.round((100 * best.r0) / ROWS), Math.round((100 * (best.r0 + best.nr)) / ROWS)],
    tintedBackground,
    blankCellFraction: round3(blankCells / (24 * 24)),
  };
}

function emptyReport(issue: AuditIssue, canvas = { width: 0, height: 0 }, widthMm = 174, source: 'option' | 'svg' | 'default' = 'default'): SvgAuditReport {
  return {
    passedHard: false,
    mode: 'generic',
    canvas,
    print: { widthMm, source },
    counts: { shapes: 0, containers: 0, connectors: 0, texts: 0, labels: 0, badges: 0 },
    metrics: {
      perShapeOverlap: 0,
      danglingEndpoints: 0,
      alignmentErrors: 0,
      nonOrthogonalConnectors: 0,
      connectorCrossings: 0,
      meanStructuralError: 0,
      canvasOverflows: 0,
      labelCollisions: 0,
      connectorsThroughShapes: 0,
      connectorOverlaps: 0,
      textOverflows: 0,
      textCollisions: 0,
      minEffectiveFontPt: null,
      minScriptFontPt: null,
      aspectRatio: 0,
    },
    issues: [issue],
  };
}

function tooComplexIssue(message: string): AuditIssue {
  return {
    code: 'scene_too_complex',
    severity: 'hard',
    elementId: 'figure',
    message: `${message}; the auditor stops there, so nothing in it was checked`,
    patchHint:
      'Flatten the drawing: replace nested <use> references (a <use> of a group that itself uses others multiplies) and nested <!ENTITY> declarations with the elements they stand for, and check that no <use> refers to its own ancestor.',
  };
}

function geometricParents(scene: Scene): Map<SceneNode | SceneContainer, SceneContainer | null> {
  const parentOf = new Map<SceneNode | SceneContainer, SceneContainer | null>();
  const conts = scene.containers.filter((k) => k.box);
  const area = (b: Box) => b.w * b.h;
  const smallestAround = (b: Box, self?: SceneContainer): SceneContainer | null => {
    let best: SceneContainer | null = null;
    for (const k of conts) {
      if (k === self) continue;
      if (!contains(k.box!, b, 0.5)) continue;
      if (self && area(k.box!) <= area(self.box!)) continue;
      if (!best || area(k.box!) < area(best.box!)) best = k;
    }
    return best;
  };
  for (const n of scene.nodes) parentOf.set(n, n.ink ? smallestAround(n.ink) : null);
  for (const k of scene.containers) parentOf.set(k, k.box ? smallestAround(k.box, k) : null);
  return parentOf;
}

/**
 * Independent external SVG auditor. It parses the SVG itself (any exporter: Agent2Figure,
 * matplotlib, Inkscape, draw.io, …), computes every element's ink from what is drawn, and checks
 * geometry (overlap, connector endpoints, connectors through shapes and text, collinear overlap),
 * text (overflow, collisions, leaked markup, glyph coverage, printed size), the badge/emblem
 * overlap rule, legend fidelity and grayscale separability. It never reads the compiler's state.
 */
export function auditSvg(svg: string, opts?: AuditOptions): SvgAuditReport {
  const minFontPt = opts?.minFontPt ?? 7;
  const parsed = parseXml(svg);
  if (parsed.tooLarge) return emptyReport(tooComplexIssue(parsed.error ?? 'The SVG is too large to read'));
  if (!parsed.root) {
    const what = svg.trim().length === 0 ? 'The file is empty' : `Not an XML document: ${parsed.error}`;
    return emptyReport({
      code: 'not_svg',
      severity: 'hard',
      elementId: 'figure',
      message: what,
      patchHint: 'Pass an SVG file (the compiled figure.svg), not a PNG/PDF or a truncated file.',
    });
  }
  // A plain drawing (the focus palette) is meant to be mostly paper: fill and proportions are not graded
  const plainLook = parsed.root.attrs['data-a2f-look'] === 'plain';
  const scene = buildScene(parsed.root, parsed.byId);
  if (scene.tooComplex) return emptyReport(tooComplexIssue(scene.error ?? 'The SVG expands to too many elements'));
  if (!scene.ok) {
    const isSvg = parsed.root.name === 'svg';
    return emptyReport({
      code: isSvg ? 'invalid_canvas' : 'not_svg',
      severity: 'hard',
      elementId: 'figure',
      message: scene.error ?? 'Unreadable SVG',
      patchHint: isSvg ? 'Give the root <svg> a valid viewBox (or width and height).' : 'Pass an SVG document whose root element is <svg>.',
    });
  }

  const widthSource: 'option' | 'svg' | 'default' = opts?.targetWidthMm !== undefined ? 'option' : scene.physicalWidthMm ? 'svg' : 'default';
  const widthMm = opts?.targetWidthMm ?? scene.physicalWidthMm ?? 174;
  const canvasW = scene.canvas.w;
  const canvasH = scene.canvas.h;
  const issues: AuditIssue[] = [];

  const nodeById = new Map(scene.nodes.map((n) => [n.id, n]));
  const containerById = new Map(scene.containers.map((k) => [k.id, k]));
  let topOfContent = Infinity;
  for (const n of scene.nodes) if (n.ink) topOfContent = Math.min(topOfContent, n.ink.y);
  for (const k of scene.containers) if (k.box) topOfContent = Math.min(topOfContent, k.box.y);
  const ownerOf = (t: SceneText): string => {
    const nid = t.ctx.node?.attrs['data-a2f-id'];
    if (nid) return nid;
    for (const b of [...scene.badges, ...scene.emblems]) if (b.texts.includes(t)) return b.hostId;
    if (t.ctx.label) return t.ctx.label.attrs['data-for-edge'] ?? 'edge';
    if (t.ctx.edge) return t.ctx.edge.attrs['data-a2f-edge'] ?? 'edge';
    const cid = t.ctx.container?.attrs['data-a2f-id'];
    if (cid) return cid;
    if (t.ctx.legend) return 'legend';
    const n = scene.nodes.find((x) => x.texts.includes(t));
    if (n) return n.id;
    const k = scene.containers.find((x) => x.texts.includes(t));
    if (k) return k.id;
    if (t.el.attrs.id) return t.el.attrs.id;
    // the figure title is the only free text Agent2Figure draws, above everything else
    if (scene.isA2f && t.box.y + t.box.h <= topOfContent + 0.5) return 'meta.title';
    return scene.isA2f ? 'figure' : t.id;
  };
  // Tolerances are calibrated for user units of at most ~0.4 mm (Agent2Figure, CSS px, pt)
  const mmPerUnit = widthMm / Math.max(1e-9, canvasW);
  const u = mmPerUnit > 0.42 ? 0.42 / mmPerUnit : 1;
  const ctx: CheckContext = {
    scene,
    opts: {
      minFontPt,
      endpointTolerancePx: opts?.endpointTolerancePx ?? 1.0 * u,
      overlapTolerancePx: opts?.overlapTolerancePx ?? 1.0 * u,
      alignmentBandPx: opts?.alignmentBandPx ?? ALIGNMENT_BAND_PX * u,
      alignmentTolerancePx: opts?.alignmentTolerancePx ?? ALIGNMENT_TOLERANCE_PX * u,
    },
    widthMm,
    ptPerUnit: mmPerUnit * (72 / 25.4),
    u,
    issues,
    nodeById,
    containerById,
    parentOf: geometricParents(scene),
    ownerOf,
    push: (i) => issues.push(i),
  };

  const drawnSomething = scene.items.some((it) => it.ink) || scene.texts.length > 0;
  if (!drawnSomething) {
    issues.push({
      code: 'nothing_to_audit',
      severity: 'hard',
      elementId: 'figure',
      message: `The SVG (${canvasW}×${canvasH}) draws no visible shape, line, image or text`,
      patchHint: 'Check that the right file was passed and that its content is not hidden (display:none, empty groups, missing <use> targets).',
    });
  }

  // geometry
  const overlapping = checkShapeOverlap(ctx);
  const ends = resolveEndpoints(ctx);
  const { dangling, total: totalEndpoints } = checkEndpoints(ctx, ends);
  checkUndrawnEdges(ctx);
  const through = checkConnectorsThroughShapes(ctx, ends);
  checkConnectorsThroughText(ctx, through);
  const overlapPairs = checkConnectorOverlap(ctx, ends);
  const { crossing, nonOrtho } = checkCrossingsAndOrthogonality(ctx);
  checkDetours(ctx);
  const canvasOverflows = checkCanvasOverflow(ctx);
  // labels, badges, text
  const labelCollisions = checkLabels(ctx);
  checkBadges(ctx);
  const { overflows: textOverflows, collisions: textCollisions } = checkTexts(ctx);
  checkMarkupAndAssets(ctx);
  const { minPt, minScriptPt } = checkGlyphsAndFonts(ctx);
  // composition and style
  const misaligned = checkAlignment(ctx);
  checkTitleBaselines(ctx);
  checkLegend(ctx);
  checkGrayscale(ctx);
  checkInkAnnotations(ctx);
  checkRowBalance(ctx);
  checkInkColor(ctx);
  checkBoldText(ctx);

  // pixel density screen
  let density: DensityReport | undefined;
  if (opts?.runDensityScreen && drawnSomething) {
    const pngBuf = renderSvgToPng(svg, { scale: 1 });
    const mask = readPng(pngBuf);
    density = computeDensity(mask);
    if (density.tintedBackground) {
      issues.push({
        code: 'tinted_background',
        severity: 'soft',
        elementId: 'figure',
        message: 'Background appears tinted rather than flat white.',
        patchHint: 'Use a white page background; tint panels instead of the canvas.',
      });
    } else if (!plainLook) {
      if (density.occupancy < 0.45) {
        issues.push({
          code: 'low_occupancy',
          severity: 'soft',
          elementId: 'figure',
          message: `Low visual occupancy (${(density.occupancy * 100).toFixed(0)}%); content may look sparse at print scale.`,
          patchHint: 'Tighten container gaps or use a more compact grid layout.',
        });
      }
      if (density.largestEmptyFraction > 0.16) {
        issues.push({
          code: 'large_empty_region',
          severity: 'soft',
          elementId: 'figure',
          message: `Large empty region (${(density.largestEmptyFraction * 100).toFixed(0)}% of ink box at x=${density.largestEmptyXPct[0]}–${density.largestEmptyXPct[1]}%, y=${density.largestEmptyYPct[0]}–${density.largestEmptyYPct[1]}%).`,
          patchHint: 'Balance panel heights/widths or fill/remove unbalanced whitespace.',
        });
      }
      if (density.blankCellFraction > 0.38) {
        issues.push({
          code: 'unbalanced_whitespace',
          severity: 'soft',
          elementId: 'figure',
          message: `${(density.blankCellFraction * 100).toFixed(0)}% of the figure area is blank, spread over many gaps rather than one region.`,
          patchHint: 'Let small elements grow to fill their row (larger asset size, equal row heights) or reduce the gaps between panels.',
        });
      }
    }
  }

  const aspectRatio = canvasH > 0 ? canvasW / canvasH : 1;
  if (!plainLook && widthMm >= 140 && aspectRatio < 1.65) {
    issues.push({
      code: 'awkward_aspect_ratio',
      severity: 'soft',
      elementId: 'figure',
      message: `Double-column figure has tall/squarish aspect ratio ${aspectRatio.toFixed(2)}:1 (${canvasW}×${canvasH}); top-venue panoramic method figures typically read best at 1.9–3.2:1.`,
      patchHint: 'Flow stages horizontally left-to-right (use row containers and shallower vertical stacks) instead of stacking 3+ tall modules vertically inside a panel.',
    });
  } else if (aspectRatio > 5.2) {
    issues.push({
      code: 'awkward_aspect_ratio',
      severity: 'soft',
      elementId: 'figure',
      message: `Figure aspect ratio ${aspectRatio.toFixed(2)}:1 (${canvasW}×${canvasH}) is excessively thin.`,
      patchHint: 'Group modules into 2 balanced rows or compact panels.',
    });
  }

  const leafCount = scene.nodes.length;
  const connCount = scene.connectors.length;
  const perShapeOverlap = leafCount > 0 ? overlapping.size / leafCount : 0;
  const danglingEndpoints = totalEndpoints > 0 ? dangling / totalEndpoints : 0;
  const alignmentErrors = leafCount > 0 ? misaligned.size / leafCount : 0;
  const nonOrthogonalConnectors = connCount > 0 ? nonOrtho / connCount : 0;
  const connectorCrossings = connCount > 0 ? crossing / connCount : 0;
  const meanStructuralError = (perShapeOverlap + danglingEndpoints + alignmentErrors + nonOrthogonalConnectors + connectorCrossings) / 5;

  return {
    passedHard: issues.every((i) => i.severity !== 'hard'),
    mode: scene.isA2f ? 'a2f' : 'generic',
    canvas: { width: canvasW, height: canvasH },
    print: { widthMm: round2(widthMm), source: widthSource },
    counts: {
      shapes: leafCount,
      containers: scene.containers.length,
      connectors: connCount,
      texts: scene.texts.length,
      labels: scene.labels.length,
      badges: scene.badges.length + scene.emblems.length,
    },
    metrics: {
      perShapeOverlap: round3(perShapeOverlap),
      danglingEndpoints: round3(danglingEndpoints),
      alignmentErrors: round3(alignmentErrors),
      nonOrthogonalConnectors: round3(nonOrthogonalConnectors),
      connectorCrossings: round3(connectorCrossings),
      meanStructuralError: round3(meanStructuralError),
      canvasOverflows,
      labelCollisions,
      connectorsThroughShapes: connCount > 0 ? round3(through.size / connCount) : 0,
      connectorOverlaps: overlapPairs,
      textOverflows,
      textCollisions,
      minEffectiveFontPt: minPt === null ? null : round2(minPt),
      minScriptFontPt: minScriptPt === null ? null : round2(minScriptPt),
      aspectRatio: round2(aspectRatio),
    },
    density,
    issues,
  };
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}
