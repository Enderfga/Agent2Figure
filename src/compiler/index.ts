import { generateAltText } from '../spec/alt-text.js';
import { applyDirection } from '../spec/direction.js';
import { portableSourceSpec } from '../spec/embed.js';
import { expandFigureSpec } from '../spec/expand.js';
import { FigureSpec } from '../spec/schema.js';
import { SemanticValidationResult, ValidateOptions, validateFigureSpec } from '../spec/validate.js';
import { buildColdReadSpec } from './cold-read.js';
import { ARROW_LENGTH, stopgradPill, stopgradPillCenter } from './edge-geometry.js';
import { applySpecVenueDefaults } from './figure-theme.js';
import { resolveAssetShapes } from './primitives/asset.js';
import { resolveSymbolSources } from './primitives/symbol.js';
import { Rect, SolvedLayout, emptyLayoutHints, gapHintsFrom, solveLayout, updatePrintScale } from './layout.js';
import { RoutedEdge, RoutingBudget, RoutingDiagnostic, RoutingResult, routeEdgesDetailed, routingBudget } from './router.js';
import { EmitSvgOptions, emitInterchangeSvg, emitSvg } from './svg-emit.js';
import { drainTypesetWarnings, withTypesetting } from './text-measure.js';

export interface CompileResult {
  ok: true;
  spec: FigureSpec;
  validation: SemanticValidationResult;
  layout: SolvedLayout;
  edges: RoutedEdge[];
  /** Routing problems: `hard` ones mean an edge was not drawn (see each message). */
  routing: RoutingDiagnostic[];
  svg: string;
  coldSvg: string;
  graySvg: string;
  /** The drawing with its labels' sources, for exporters (only with `interchange`; see emitInterchangeSvg). */
  interchangeSvg?: string;
  /** Deterministic alternative text with math as `$…$` TeX (the SVG `<desc>` reads it in Unicode). */
  altText: string;
}

export interface CompileError {
  ok: false;
  validation: SemanticValidationResult;
}

export interface CompileOptions extends EmitSvgOptions {
  /** Where the spec came from: source positions for diagnostics and the component library. */
  source?: ValidateOptions;
  /** Also return `interchangeSvg`. The other SVGs are the same with or without it. */
  interchange?: boolean;
}

/**
 * Validates (after expanding styles and components), applies `meta.direction`, lays out, routes and
 * emits. The main SVG embeds the spec it was compiled from, made self-contained with any library
 * components and styles it uses, so the figure can be extracted and verified later.
 */
export function compileFigureSpec(rawSpec: unknown, opts?: CompileOptions): CompileResult | CompileError {
  const { source, interchange, ...emitOpts } = opts ?? {};
  const { confineTo } = emitOpts;
  // A spec's own meta.venue sets its width and minimum font unless it states them explicitly.
  const { spec, validation, sourceSpec } = validateFigureSpec(applySpecVenueDefaults(rawSpec), source);
  if (!validation.valid || !spec) {
    return { ok: false, validation };
  }

  // Symbol files are read relative to the spec (layout measures their aspect ratio).
  const symbols = resolveSymbolSources(spec, emitOpts.assetBaseDir, { confineTo });
  validation.warnings.push(...symbols.warnings);
  const shapes = resolveAssetShapes(symbols.spec, emitOpts.assetBaseDir, confineTo);
  validation.warnings.push(...shapes.warnings);
  const laidOut = applyDirection(shapes.spec);
  const altText = generateAltText(laidOut, { math: 'tex' });
  const description = generateAltText(laidOut);
  const embedded = portableSourceSpec(sourceSpec, emitOpts.assetBaseDir);
  // Layout, routing and emission all measure text in the figure's font profile.
  drainTypesetWarnings();
  const { layout, routing, svg, coldSvg, graySvg, interchangeSvg } = withTypesetting({ profile: laidOut.meta.font }, () => {
    // One routing budget for the whole compile, the cold-read view included
    const budget = routingBudget();
    const { layout, routing } = layoutAndRoute(laidOut, budget);
    const { edges } = routing;
    const assetUriCache = new Map<string, string>();
    const sharedOpts: EmitSvgOptions = { ...emitOpts, assetUriCache, description };
    const svg = emitSvg(laidOut, layout, edges, { ...sharedOpts, includeMetadata: true, sourceSpec: embedded });
    // The cold-read view drops L3 nodes, their edges and secondary text, and is laid out on its own.
    const coldSpec = buildColdReadSpec(laidOut);
    // A cold view that drops nothing is the figure itself: its layout and routing are reused
    const cold = coldSpec === laidOut || sameFigure(coldSpec, laidOut) ? { layout, routing } : layoutAndRoute(coldSpec, budget);
    // Its description is of what it draws: no L3 parts, no secondary text.
    const coldDescription = coldSpec === laidOut ? description : generateAltText(coldSpec);
    const coldSvg = emitSvg(coldSpec, cold.layout, cold.routing.edges, {
      ...sharedOpts,
      description: coldDescription,
      hideL3: true,
      includeMetadata: false,
    });
    const graySvg = emitOpts.grayscale ? emitSvg(laidOut, layout, edges, { ...sharedOpts, grayscale: true, includeMetadata: false }) : svg;
    const interchangeSvg = interchange ? emitInterchangeSvg(laidOut, layout, edges, sharedOpts) : undefined;
    return { layout, routing, svg, coldSvg, graySvg, interchangeSvg };
  });
  const { edges, diagnostics } = routing;
  // Print-scale overflow, typesetting problems (TeX errors, missing glyphs, fonts not loaded) and
  // routing problems of the main view surface as warnings.
  const routedValidation: SemanticValidationResult = {
    ...validation,
    warnings: [
      ...validation.warnings,
      ...layout.warnings,
      // A message about a formula names the fields that hold it, located in the author's document.
      ...drainTypesetWarnings(() => {
        const expanded = expandFigureSpec(rawSpec, source?.library);
        return { spec: expanded.value, resolve: expanded.resolve, locations: source?.locations };
      }),
      ...diagnostics.map((d) => `routing (${d.severity}) ${d.code}${d.edgeId ? ` [${d.edgeId}]` : ''}: ${d.message}`),
    ],
  };

  return {
    ok: true,
    spec,
    validation: routedValidation,
    layout,
    edges,
    routing: diagnostics,
    svg,
    coldSvg,
    graySvg,
    ...(interchangeSvg !== undefined ? { interchangeSvg } : {}),
    altText,
  };
}

/**
 * Lays out and routes a spec. When the router reports a crowded label or a cramped arrow, the gaps
 * it names are widened and the figure is routed again (a fixed number of rounds, and none once the
 * compile's routing budget is spent, so compilation stays bounded); the canvas then grows to fit
 * connectors routed outside the content.
 */
function layoutAndRoute(whole: FigureSpec, budget: RoutingBudget): { layout: SolvedLayout; routing: RoutingResult } {
  // A zoom is a pair of lines between two boxes, drawn as it falls: it takes no room and no route
  const spec = whole.edges.some((e) => e.kind === 'zoom') ? { ...whole, edges: whole.edges.filter((e) => e.kind !== 'zoom') } : whole;
  let layout = solveLayout(spec);
  let routing = routeEdgesDetailed(spec, layout, budget);
  const hints = emptyLayoutHints();
  const snapshot = () => JSON.stringify([[...hints.gaps].map(([k, m]) => [k, [...m]]), [...hints.sides]]);
  for (let round = 0; round < MAX_SPACE_ROUNDS && routing.space.length > 0 && budget.remaining > 0; round++) {
    const before = snapshot();
    gapHintsFrom(layout, routing.space, hints);
    if (snapshot() === before) break;
    const nextLayout = solveLayout(spec, hints);
    const next = routeEdgesDetailed(spec, nextLayout, budget);
    // Keep the new drawing only if it is no worse
    if (routingBadness(next) > routingBadness(routing)) break;
    layout = nextLayout;
    routing = next;
  }
  const contentFits = layout.width <= layout.print.budgetPx;
  fitCanvasToEdges(layout, routing.edges);
  // Connectors routed past the side of content that fit the target width would print the whole
  // figure smaller: lay it out again with that much less width (on both sides, as content is
  // centred) and keep the result when it fits and draws no worse
  for (let round = 0; round < MAX_OVERFLOW_ROUNDS && contentFits && layout.width > layout.print.budgetPx && budget.remaining > 0; round++) {
    hints.edgeOverflowPx = Math.max((hints.edgeOverflowPx ?? 0) + 1, 2 * Math.ceil(edgeExcursion(layout, routing.edges)));
    const nextLayout = solveLayout(spec, hints);
    const next = routeEdgesDetailed(spec, nextLayout, budget);
    if (routingBadness(next) > routingBadness(routing)) break;
    fitCanvasToEdges(nextLayout, next.edges);
    if (nextLayout.width >= layout.width) break;
    layout = nextLayout;
    routing = next;
  }
  // A canvas widened for connectors prints smaller at the target width
  updatePrintScale(layout);
  return { layout, routing };
}

/**
 * How far connector ink reaches past the content on its wider side, beyond the side margin it may
 * use (0 when it stays within the margins).
 */
function edgeExcursion(layout: SolvedLayout, edges: RoutedEdge[]): number {
  const ink = edgeInkBounds(edges, layout.scale);
  if (!ink) return 0;
  const c = layout.contentRect;
  const reach = Math.max(c.x - ink.x, ink.x + ink.w - (c.x + c.w));
  return Math.max(0, reach - (layout.margin.x - Math.min(layout.margin.x, EDGE_CANVAS_INSET)));
}

/** Layouts tried with less width when connectors widen a canvas whose content fit. */
const MAX_OVERFLOW_ROUNDS = 2;

/** Free canvas a connector keeps from the canvas's left and right edges (it may use the margin). */
const EDGE_CANVAS_INSET = 2;

/** Two specs that lay out and route the same: equal trees and edges (edges compared with their ids filled in). */
function sameFigure(a: FigureSpec, b: FigureSpec): boolean {
  const edges = (s: FigureSpec) => JSON.stringify(s.edges.map((e, i) => ({ ...e, id: e.id ?? `edge_${i}` })));
  return JSON.stringify(a.root) === JSON.stringify(b.root) && edges(a) === edges(b);
}

/** Edges not drawn weigh more than any number of requests for space, each weighed by what it lacks. */
function routingBadness(r: RoutingResult): number {
  return r.diagnostics.filter((d) => d.severity === 'hard').length * 1000 + r.space.reduce((acc, s) => acc + (s.weight ?? 1), 0);
}

/** Layout rounds spent widening gaps for crowded labels and cramped arrows. */
const MAX_SPACE_ROUNDS = 3;

/** Space layout leaves between the content and the legend band. */
const LEGEND_GAP = 14;

/** Extent of everything the edge layers draw: lines (with stroke and arrowheads), dots and labels. */
function edgeInkBounds(edges: RoutedEdge[], scale: SolvedLayout['scale']): Rect | null {
  const pill = stopgradPill(scale);
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  const add = (x: number, y: number, pad: number) => {
    x0 = Math.min(x0, x - pad);
    y0 = Math.min(y0, y - pad);
    x1 = Math.max(x1, x + pad);
    y1 = Math.max(y1, y + pad);
  };
  for (const e of edges) {
    for (const p of e.points) add(p.x, p.y, ARROW_LENGTH / 2);
    for (const j of e.junctions ?? []) add(j.x, j.y, 4);
    const sg = e.spec.kind === 'stopgrad' ? stopgradPillCenter(e.points) : null;
    if (sg) add(sg.x, sg.y, pill.w / 2);
    if (e.labelPos && e.label) {
      add(e.labelPos.x - e.label.w / 2, e.labelPos.y - e.label.h / 2, 0);
      add(e.labelPos.x + e.label.w / 2, e.labelPos.y + e.label.h / 2, 0);
    }
  }
  return Number.isFinite(x0) ? { x: x0, y: y0, w: x1 - x0, h: y1 - y0 } : null;
}

/**
 * Grows the canvas so routed connectors and their labels stay on it and keep the title band and
 * the legend band clear: they may use the side margins (all but EDGE_CANVAS_INSET of them); content
 * and edges shift right/down when ink reaches past that or above the content top, the legend moves
 * below the lowest ink, and the canvas widens or deepens to fit. Bypass lanes and feedback loops
 * routed outside the content box rely on this.
 */
export function fitCanvasToEdges(layout: SolvedLayout, edges: RoutedEdge[]): void {
  const ink = edgeInkBounds(edges, layout.scale);
  if (!ink) return;
  const { margin } = layout;
  // Connector ink may use the side margins, all but a hairline of them
  const inset = Math.min(margin.x, EDGE_CANVAS_INSET);
  const dx = Math.max(0, Math.ceil(inset - ink.x));
  const dy = Math.max(0, Math.ceil(layout.contentRect.y - ink.y));
  if (dx > 0 || dy > 0) translateDrawing(layout, edges, dx, dy);
  const right = ink.x + ink.w + dx;
  const bottom = ink.y + ink.h + dy;
  const grow = Math.max(0, Math.ceil(right - (layout.width - inset)));
  if (grow > 0) {
    layout.width += grow;
    if (layout.titleRect) layout.titleRect.w = layout.width - 2 * layout.titleRect.x;
    if (layout.legendRect) layout.legendRect.w = layout.width - 2 * layout.legendRect.x;
  }
  // The legend band starts LEGEND_GAP below the content; edge ink must end above it
  const bottomLimit = layout.legendRect ? layout.legendRect.y - LEGEND_GAP : layout.height - margin.y;
  const deepen = Math.max(0, Math.ceil(bottom - bottomLimit));
  if (deepen > 0) {
    if (layout.legendRect) layout.legendRect.y += deepen;
    layout.height += deepen;
  }
}

function translateDrawing(layout: SolvedLayout, edges: RoutedEdge[], dx: number, dy: number): void {
  const mv = (r: Rect) => {
    r.x += dx;
    r.y += dy;
  };
  for (const sn of layout.nodes.values()) {
    sn.rect = { ...sn.rect, x: sn.rect.x + dx, y: sn.rect.y + dy };
    sn.anchorRect = { ...sn.anchorRect, x: sn.anchorRect.x + dx, y: sn.anchorRect.y + dy };
    sn.innerRect = { ...sn.innerRect, x: sn.innerRect.x + dx, y: sn.innerRect.y + dy };
  }
  mv(layout.contentRect);
  if (layout.legendRect) layout.legendRect.y += dy;
  for (const e of edges) {
    e.points = e.points.map((p) => ({ x: p.x + dx, y: p.y + dy }));
    if (e.points.length > 0) {
      e.start = e.points[0];
      e.end = e.points[e.points.length - 1];
    }
    if (e.labelPos) e.labelPos = { x: e.labelPos.x + dx, y: e.labelPos.y + dy };
    if (e.junctions) e.junctions = e.junctions.map((p) => ({ x: p.x + dx, y: p.y + dy }));
    if (e.sharpCorners) e.sharpCorners = e.sharpCorners.map((p) => ({ x: p.x + dx, y: p.y + dy }));
  }
  layout.width += dx;
  layout.height += dy;
  if (layout.titleRect) layout.titleRect.w = layout.width - 2 * layout.titleRect.x;
  if (layout.legendRect) layout.legendRect.w = layout.width - 2 * layout.legendRect.x;
}
