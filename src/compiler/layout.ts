import {
  ContainerNode,
  FigureSpec,
  LayoutNode,
  LeafNode,
  isContainerNode,
} from '../spec/schema.js';
import { shareCellColumns } from './primitives/cells.js';
import { LEGEND_ROW_H, legendRowWidths, resolveLegend } from './emit/legend.js';
import { containerHasFrame, containerPadding, effectiveContainerLayout, resolveGap } from './layout/containers.js';
import { PX_PER_MM, ALIGNMENT_BAND_PX, ALIGNMENT_TOLERANCE_PX, round1 } from './layout/geometry.js';
import { alignsOnMidline, bandsOfChildren, containerAlign, placeTree } from './layout/place.js';
import { DEFAULT_TYPE_SCALE, type TypeScaleTokens, VENUE_PRESETS } from './palettes.js';
import { measureAssetForHeight } from './primitives/asset.js';
import type { BandHint } from './primitives/card.js';
import { type IntrinsicSize, type LeafOf, type MeasureContext, leafAnchorRect, measureLeaf } from './primitives/index.js';
import {
  EDGE_CLEARANCE,
  EDGE_FRAME_CLEARANCE,
  EDGE_LANE,
  MIN_BEND_GAP,
  MIN_CONNECTED_GAP,
  MIN_TERMINAL_RUN,
  type Side,
  buildTreeIndex,
  edgeLabelBox,
  edgeTopologies,
  gridColumns,
} from './edge-geometry.js';
import { measureTextWidth, withTypesetting } from './text-measure.js';

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface ComputedTextBlock {
  lines: string[];
  fontSize: number;
  lineHeight: number;
  bold?: boolean;
  mono?: boolean;
}

export interface SolvedNode {
  id: string;
  node: LayoutNode;
  parentId: string | null;
  depth: number;
  rect: Rect;
  anchorRect: Rect; // tight visible ink box for frameless/sloped port attachment
  innerRect: Rect; // content area inside container header & padding
  isContainer: boolean;
  labelBlock?: ComputedTextBlock;
  sublabelBlock?: ComputedTextBlock;
  extraLinesBlock?: ComputedTextBlock;
  headerHeight: number;
  childrenIds: string[];
  /** How a titled leaf lines up with the titled leaves of its row (see rowBands). */
  bands?: BandHint;
}

export interface SolvedLayout {
  width: number;
  height: number;
  /** Blank margin kept between the canvas edge and any drawn element. */
  margin: { x: number; y: number };
  contentRect: Rect;
  legendRect: Rect | null;
  titleRect: Rect | null;
  nodes: Map<string, SolvedNode>;
  orderedIds: string[]; // preorder traversal (parents before children)
  leafIds: string[];
  /**
   * Font sizes in px, from the type scale (PrintScale.tokensPt): titleFontPx = title,
   * baseFontPx = label, subFontPx = sublabel, edgeFontPx = badgeFontPx = small.
   */
  scale: {
    baseFontPx: number;
    subFontPx: number;
    titleFontPx: number;
    edgeFontPx: number;
    badgeFontPx: number;
    /** Smallest sub/superscript size (5 pt). */
    scriptFloorPx: number;
    /** Layout px per typographic point when the canvas spans the target width. */
    pxPerPt: number;
  };
  print: PrintScale;
  /** Print-scale problems: content that could not fit the target width at the type scale. */
  warnings: string[];
}

/**
 * How the figure maps to paper. Geometry is laid out at PX_PER_MM: the target width holds
 * `budgetPx` px, and fonts are the type-scale tokens converted at that density. The canvas is as
 * wide as the content needs: narrower content prints narrower than the target, at its natural size
 * (`widthMm`); a canvas wider than the budget (content that does not fit even after reflow) is
 * printed at the target width, scaled by `printScale`.
 */
export interface PrintScale {
  /** The widest the figure may print (the column or page width it is made for). */
  targetWidthMm: number;
  /** Width the figure prints at: the canvas at PX_PER_MM, at most the target width. The root <svg>'s physical width. */
  widthMm: number;
  minFontPt: number;
  budgetPx: number;
  /** Type scale in pt at the target width (venue tokens, raised to minFontPt). */
  tokensPt: TypeScaleTokens;
  /** Wrap-width and gap factors of the reflow step that was used (1 = no reflow). */
  reflow: { wrapScale: number; gapScale: number };
  /** Width the content needs at the type scale, in mm. */
  contentWidthMm: number;
  /** budgetPx / canvas width: 1 when the content fits, below 1 when the figure prints shrunk. */
  printScale: number;
  /** Smallest text size as printed, in pt, and the smallest script size. */
  effectiveMinPt: number;
  effectiveScriptPt: number;
}

export { PX_PER_MM };
const PT_PER_MM = 72 / 25.4;
/** Sub/superscripts never print smaller than this (TeX's scriptscript size at a 7 pt base). */
export const SCRIPT_FLOOR_PT = 5;
/**
 * Reflow steps tried in order until the content fits the target width: narrower text wrapping and
 * tighter gaps first, then a tighter type scale that keeps the size hierarchy (see
 * tightenTypeScale), and last, for content that fits no other way, every level down to the
 * smallest size (`flat`; weight alone then tells title and label from the rest).
 */
const REFLOW_STEPS = [
  { wrapScale: 1, gapScale: 1, typeTighten: 0, flat: false },
  { wrapScale: 0.85, gapScale: 0.8, typeTighten: 0, flat: false },
  { wrapScale: 0.85, gapScale: 0.8, typeTighten: 0.5, flat: false },
  { wrapScale: 0.72, gapScale: 0.65, typeTighten: 1, flat: false },
  { wrapScale: 0.6, gapScale: 0.55, typeTighten: 1, flat: false },
  { wrapScale: 0.6, gapScale: 0.55, typeTighten: 1, flat: true },
] as const;

/** Steps of the size hierarchy a tighter type scale keeps: title over label, label over sublabel. */
const TITLE_OVER_LABEL_PT = 1;
const LABEL_OVER_SUBLABEL_PT = 0.5;

/**
 * The type scale moved `tighten` (0–1) of the way toward its smallest token, never below it. Small
 * and sublabel text go first and all the way; labels stay half a point above sublabels and titles a
 * point above labels (titles move at most half their distance), so the size hierarchy survives. No
 * token grows: where the venue's own scale has two levels equal, they stay equal and weight tells
 * them apart. `flat` drops the hierarchy: labels go to the smallest size too, titles halfway.
 */
function tightenTypeScale(t: TypeScaleTokens, tighten: number, flat = false): TypeScaleTokens {
  const min = Math.min(t.title, t.label, t.sublabel, t.small);
  const quarter = (v: number) => Math.round(v * 4) / 4;
  const toward = (v: number, f: number) => quarter(v - (v - min) * f);
  const small = toward(t.small, tighten);
  const sublabel = toward(t.sublabel, tighten);
  const label = flat ? toward(t.label, tighten) : Math.max(toward(t.label, tighten), Math.min(t.label, sublabel + LABEL_OVER_SUBLABEL_PT));
  const titleToward = toward(t.title, Math.min(tighten, 0.5));
  const title = flat ? titleToward : Math.max(titleToward, Math.min(t.title, label + TITLE_OVER_LABEL_PT));
  return { title, label, sublabel, small };
}

/** Target width, minimum font size and type scale of a figure (spec, then venue preset, then defaults). */
export function resolvePrintTarget(spec: FigureSpec): { targetWidthMm: number; minFontPt: number; tokensPt: TypeScaleTokens } {
  const venue = spec.meta.venue ? VENUE_PRESETS[spec.meta.venue] : undefined;
  const targetWidthMm = spec.meta.targetWidthMm ?? venue?.targetWidthMm ?? 174;
  const minFontPt = spec.constraints?.minFontPt ?? venue?.minFontPt ?? 7;
  const base = venue?.type ?? DEFAULT_TYPE_SCALE;
  const smallest = Math.min(base.title, base.label, base.sublabel, base.small);
  const k = Math.max(1, minFontPt / smallest);
  const tokensPt: TypeScaleTokens = {
    title: base.title * k,
    label: base.label * k,
    sublabel: base.sublabel * k,
    small: base.small * k,
  };
  return { targetWidthMm, minFontPt, tokensPt };
}

/**
 * Gap widths requested after routing: container id → gap key → minimum width. Keys are child
 * indices for rows and columns, GRID_ROW_GAP + r / GRID_COL_GAP + c for grids.
 */
export type GapHints = Map<string, Map<number, number>>;

/**
 * Room requested after routing: gap widths, extra lane space inside framed containers' sides, and
 * width the content must leave free within the target width for connectors routed beside it.
 */
export interface LayoutHints {
  gaps: GapHints;
  sides: Map<string, Record<Side, number>>;
  edgeOverflowPx?: number;
}

export function emptyLayoutHints(): LayoutHints {
  return { gaps: new Map(), sides: new Map() };
}

const GRID_ROW_GAP = 10_000;
const GRID_COL_GAP = 20_000;

export function solveLayout(spec: FigureSpec, hints?: LayoutHints): SolvedLayout {
  return withTypesetting({ profile: spec.meta.font }, () => solveAtPrintScale(spec, hints));
}

function cellsLeaves(n: LayoutNode): Array<Extract<LeafNode, { kind: 'cells' }>> {
  if (isContainerNode(n)) return n.children.flatMap(cellsLeaves);
  return n.kind === 'cells' ? [n] : [];
}

/**
 * Lays the figure out at a fixed type scale. Fonts never grow or shrink with the content: when the
 * content is wider than the target width allows, the layout is reflowed (narrower text wrapping,
 * tighter gaps) and only if it still does not fit is the canvas widened, which prints everything
 * smaller; the resulting sizes are reported in `print` and `warnings`.
 */
function solveAtPrintScale(spec: FigureSpec, hints?: LayoutHints): SolvedLayout {
  shareCellColumns(cellsLeaves(spec.root));
  const { targetWidthMm, minFontPt, tokensPt: baseTokens } = resolvePrintTarget(spec);
  const pxPerPt = PX_PER_MM / PT_PER_MM;
  const budgetPx = Math.round(targetWidthMm * PX_PER_MM);
  // Rounded up, so a size never prints below its token.
  const px = (pt: number) => Math.ceil(pt * pxPerPt * 100 - 1e-9) / 100;
  const scriptFloorPx = px(SCRIPT_FLOOR_PT);

  interface Attempt {
    layout: SolvedLayout;
    needW: number;
    tokensPt: TypeScaleTokens;
    step: (typeof REFLOW_STEPS)[number];
    /** Smallest text as printed, the quantity the steps maximize. */
    minPt: number;
  }
  let chosen: Attempt | null = null;
  for (const step of REFLOW_STEPS) {
    const tokensPt = tightenTypeScale(baseTokens, step.typeTighten, step.flat);
    const scale: SolvedLayout['scale'] = {
      titleFontPx: px(tokensPt.title),
      baseFontPx: px(tokensPt.label),
      subFontPx: px(tokensPt.sublabel),
      edgeFontPx: px(tokensPt.small),
      badgeFontPx: px(tokensPt.small),
      scriptFloorPx,
      pxPerPt,
    };
    const { layout, needW } = withTypesetting({ wrapScale: step.wrapScale, scriptFloorPx }, () =>
      solveLayoutPass(spec, scale, step.gapScale, budgetPx, hints),
    );
    const minTok = Math.min(tokensPt.title, tokensPt.label, tokensPt.sublabel, tokensPt.small);
    const attempt: Attempt = { layout, needW, tokensPt, step, minPt: minTok * Math.min(1, budgetPx / needW) };
    // A step that fits ends the search; otherwise a later, more aggressive step must gain at least
    // 1% of printed size to be preferred over an earlier one. Room routing asked to keep free for
    // connectors beside the content counts against the fit.
    const fits = needW + (hints?.edgeOverflowPx ?? 0) <= budgetPx;
    if (fits || !chosen || attempt.minPt > chosen.minPt * 1.01) chosen = attempt;
    if (fits) break;
  }
  const { layout, needW, tokensPt, step } = chosen!;
  layout.print = {
    targetWidthMm,
    widthMm: targetWidthMm,
    minFontPt,
    budgetPx,
    tokensPt,
    reflow: { wrapScale: step.wrapScale, gapScale: step.gapScale },
    contentWidthMm: Math.round((needW / PX_PER_MM) * 10) / 10,
    printScale: 1,
    effectiveMinPt: 0,
    effectiveScriptPt: 0,
  };
  updatePrintScale(layout);
  return layout;
}

/**
 * Records how the canvas prints: its printed width (the canvas at PX_PER_MM, at most the target
 * width), the print scale, the smallest text and script sizes as printed, and a warning when it
 * prints smaller than its type scale. Call it again whenever the canvas width changes after layout
 * (connectors routed outside the content widen it, which can print everything smaller).
 */
export function updatePrintScale(layout: SolvedLayout): void {
  const p = layout.print;
  const printScale = Math.min(1, p.budgetPx / layout.width);
  if (layout.width > p.budgetPx) p.contentWidthMm = Math.max(p.contentWidthMm, Math.round((layout.width / PX_PER_MM) * 10) / 10);
  const t = p.tokensPt;
  const smallestPt = Math.min(t.small, t.sublabel, t.label, t.title);
  const scriptPt = Math.min(smallestPt, Math.max(smallestPt * 0.7, SCRIPT_FLOOR_PT));
  p.printScale = Math.round(printScale * 1000) / 1000;
  p.widthMm = Math.min(p.targetWidthMm, Math.round((layout.width / PX_PER_MM) * 100) / 100);
  p.effectiveMinPt = Math.round(smallestPt * printScale * 100) / 100;
  p.effectiveScriptPt = Math.round(scriptPt * printScale * 100) / 100;
  layout.warnings = [];
  if (printScale < 1) {
    layout.warnings.push(
      `Content needs ${p.contentWidthMm} mm at the type scale but the target width is ${p.targetWidthMm} mm, even after ` +
        `reflowing text, gaps and the type scale: the figure prints at ${Math.round(printScale * 100)}%, smallest text ` +
        `${p.effectiveMinPt} pt (minimum ${p.minFontPt} pt), scripts ${p.effectiveScriptPt} pt. ` +
        `Split the widest row into a grid or two rows, shorten labels, or raise meta.targetWidthMm.`,
    );
  }
}

interface LayoutPass {
  layout: SolvedLayout;
  /** Canvas width the content needs (content, title and legend with margins): the canvas width. */
  needW: number;
}

function solveLayoutPass(
  spec: FigureSpec,
  scale: SolvedLayout['scale'],
  gapScale: number,
  budgetPx: number,
  hints?: LayoutHints,
): LayoutPass {
  const density = spec.meta.density;

  // Pre-compute equalized header heights for sibling framed panels inside horizontal rows
  const equalizedHeaderH = new Map<string, number>();
  function equalizeRowHeaders(node: LayoutNode): void {
    if (!isContainerNode(node)) return;
    if (effectiveContainerLayout(node) === 'row') {
      const framedChildren = node.children.filter((c): c is ContainerNode => isContainerNode(c) && containerHasFrame(c));
      if (framedChildren.length >= 2) {
        const maxH = Math.max(...framedChildren.map((c) => containerPadding(c, density, scale).headerH));
        if (maxH > 0) {
          for (const fc of framedChildren) {
            const ownH = containerPadding(fc, density, scale).headerH;
            if (ownH > 0 && ownH < maxH) {
              equalizedHeaderH.set(fc.id, maxH);
            }
          }
        }
      }
    }
    for (const c of node.children) equalizeRowHeaders(c);
  }
  equalizeRowHeaders(spec.root);

  function resolvedContainerPadding(c: ContainerNode): { px: number; py: number; headerH: number } {
    const base = containerPadding(c, density, scale);
    const eq = equalizedHeaderH.get(c.id);
    return eq !== undefined ? { ...base, headerH: eq } : base;
  }

  // Width a container header needs: step tag, title and badge side by side, or the subtitle
  function headerMinWidth(c: ContainerNode): number {
    let headerMinW = 0;
    if (c.title) headerMinW += measureTextWidth(c.title, scale.titleFontPx, { bold: true });
    if (c.stepTag) headerMinW += measureTextWidth(c.stepTag, scale.badgeFontPx, { bold: true }) + 22;
    if (c.badge) headerMinW += measureTextWidth(c.badge, scale.badgeFontPx, { bold: true }) + 26;
    // A row stack sets its repeat pill in the header band
    if (c.repeat && effectiveContainerLayout(c) === 'row') headerMinW += measureTextWidth(c.repeat, scale.badgeFontPx, { bold: true }) + 22;
    if (c.subtitle) headerMinW = Math.max(headerMinW, measureTextWidth(c.subtitle, scale.subFontPx));
    return headerMinW;
  }

  // Width reserved on a container's right edge for its repeat pill (e.g. "×N"); a row stack's pill
  // is in its header band instead
  function repeatPillWidth(c: ContainerNode): number {
    return c.repeat && effectiveContainerLayout(c) !== 'row' ? measureTextWidth(c.repeat, scale.badgeFontPx, { bold: true }) + 20 : 0;
  }

  const sizes = new Map<string, IntrinsicSize>();
  const measureCtx: MeasureContext = { density, scale };

  /**
   * Size of a container from the current sizes of its children. Rows and grid rows that align on
   * an ink midline need the height of their aligned bands, which can exceed the tallest child.
   * `lanesOf` adds the room reserved inside its sides for connector bypass lanes (none when omitted).
   */
  function containerSize(
    node: ContainerNode,
    gapsOf: (c: ContainerNode) => number[],
    gridGapOf: (c: ContainerNode) => { row: number; col: number },
    lanesOf?: (c: ContainerNode) => Record<Side, number>,
  ): IntrinsicSize {
    const childSizes = node.children.map((c) => sizes.get(c.id)!);
    const { px, py, headerH } = resolvedContainerPadding(node);
    const mode = effectiveContainerLayout(node);
    const align = containerAlign(node);
    const midline = alignsOnMidline(align);

    let contentW = 0;
    let contentH = 0;
    let gridColWidths: number[] | undefined;
    let gridRowHeights: number[] | undefined;

    if (mode === 'row') {
      contentW = childSizes.reduce((acc, c) => acc + c.w, 0) + gapsOf(node).reduce((a, b) => a + b, 0);
      contentH = midline ? bandsOfChildren(sizes, node.children, align).height : Math.max(...childSizes.map((c) => c.h), 0);
    } else if (mode === 'col') {
      contentW = Math.max(...childSizes.map((c) => c.w), 0);
      contentH = childSizes.reduce((acc, c) => acc + c.h, 0) + gapsOf(node).reduce((a, b) => a + b, 0);
    } else {
      const gap = gridGapOf(node);
      const cols = Math.min(node.columns ?? 2, childSizes.length);
      const rows = Math.ceil(childSizes.length / cols);
      gridColWidths = new Array<number>(cols).fill(0);
      gridRowHeights = new Array<number>(rows).fill(0);
      for (let i = 0; i < childSizes.length; i++) {
        gridColWidths[i % cols] = Math.max(gridColWidths[i % cols], childSizes[i].w);
      }
      for (let r = 0; r < rows; r++) {
        const rowChildren = node.children.slice(r * cols, r * cols + cols);
        gridRowHeights[r] = midline
          ? bandsOfChildren(sizes, rowChildren, align).height
          : Math.max(...rowChildren.map((c) => sizes.get(c.id)!.h));
      }
      contentW = gridColWidths.reduce((a, b) => a + b, 0) + gap.col * Math.max(0, cols - 1);
      contentH = gridRowHeights.reduce((a, b) => a + b, 0) + gap.row * Math.max(0, rows - 1);
    }

    // A column lined up on one of its members: what stands above and below it is not its ink
    let axis: IntrinsicSize['bands'];
    const on = mode === 'col' && !containerHasFrame(node) ? node.children.findIndex((c) => c.onAxis) : -1;
    if (on >= 0) {
      const gaps = gapsOf(node);
      const above = childSizes.slice(0, on).reduce((acc, c, i) => acc + c.h + gaps[i], 0);
      const own = childSizes[on].bands ?? { top: 0, mid: childSizes[on].h, bottom: 0 };
      const top = headerH + (lanesOf?.(node).top ?? 0) + above + own.top;
      axis = { top, mid: own.mid, bottom: Math.max(0, headerH + contentH - top - own.mid) };
    }

    const lanes = lanesOf?.(node);
    const laneW = lanes ? lanes.left + lanes.right : 0;
    const laneH = lanes ? lanes.top + lanes.bottom : 0;
    return {
      w: Math.ceil(Math.max(contentW, headerMinWidth(node)) + px * 2 + repeatPillWidth(node) + laneW),
      h: Math.ceil(headerH + contentH + py * 2 + laneH),
      headerH,
      gridColWidths,
      gridRowHeights,
      // Bypass lanes carry drawn connectors, so they count as filled body
      bodyH: contentH + laneH,
      ...(axis ? { bands: axis } : {}),
    };
  }

  /** Grows `size: "fit"` assets of a row to about 60% of the height of their siblings. */
  function fitAssetsToRow(node: ContainerNode): void {
    if (effectiveContainerLayout(node) !== 'row') return;
    const fits = node.children.filter((c): c is LeafOf<'asset'> => c.kind === 'asset' && c.size === 'fit' && c.widthMm === undefined);
    if (fits.length === 0) return;
    const others = node.children.filter((c) => !fits.includes(c as LeafOf<'asset'>));
    if (others.length === 0) return;
    const rowH = bandsOfChildren(sizes, others, containerAlign(node)).height;
    for (const a of fits) sizes.set(a.id, measureAssetForHeight(a, scale, rowH * 0.6));
  }

  /** Widens the assets of a stretched column to the column's width, so their images grow with their cards. */
  function fitAssetsToColumn(node: ContainerNode): void {
    if (effectiveContainerLayout(node) !== 'col' || containerAlign(node) !== 'stretch') return;
    const colW = Math.ceil(Math.max(headerMinWidth(node), ...node.children.map((c) => sizes.get(c.id)!.w)));
    for (const c of node.children) if (c.kind === 'asset' && sizes.get(c.id)!.w < colW) widen(c, colW);
  }

  /**
   * Gives a node the width its parent will place it at. A leaf is measured again at that width, so
   * its bands match what it will draw there (a card's title wraps less, its chip may go inline).
   */
  function widen(node: LayoutNode, w: number): void {
    const cur = sizes.get(node.id)!;
    if (isContainerNode(node)) {
      sizes.set(node.id, { ...cur, w });
      return;
    }
    const m = measureLeaf(node, { ...measureCtx, width: w });
    sizes.set(node.id, { ...m, w: Math.max(m.w, w) });
  }

  /** Measures the leaves a grid stretches to its column width (titled cards, and every leaf under `stretch`) at that width. */
  function widenGridLeaves(node: ContainerNode): void {
    if (effectiveContainerLayout(node) !== 'grid') return;
    const cols = Math.min(node.columns ?? 2, node.children.length);
    const colW = new Array<number>(cols).fill(0);
    node.children.forEach((c, i) => (colW[i % cols] = Math.max(colW[i % cols], sizes.get(c.id)!.w)));
    const stretch = containerAlign(node) === 'stretch';
    node.children.forEach((c, i) => {
      const s = sizes.get(c.id)!;
      if (isContainerNode(c) || s.w >= colW[i % cols] || !(s.titled || (stretch && !s.rigid))) return;
      widen(c, colW[i % cols]);
    });
  }

  /**
   * A container's gap token, tightened by the reflow step. Only the whitespace part shrinks: every
   * need connectors and their labels add below (gapNeed, side lanes, router hints) is a floor that
   * no reflow step goes under.
   */
  const tokenGap = (c: ContainerNode): number => Math.round(resolveGap(density, c.gap, c.kind) * gapScale);
  const baseGaps = (c: ContainerNode): number[] => new Array<number>(Math.max(0, c.children.length - 1)).fill(tokenGap(c));
  const baseGridGap = (c: ContainerNode): { row: number; col: number } => {
    const g = tokenGap(c);
    return { row: g, col: g };
  };

  const peerSizes = peerLeafSizes(spec.root, (leaf, width) => measureLeaf(leaf, { ...measureCtx, width }));

  function measureNode(node: LayoutNode): IntrinsicSize {
    if (!isContainerNode(node)) {
      const m = peerSizes.get(node.id) ?? measureLeaf(node, measureCtx);
      sizes.set(node.id, m);
      return m;
    }
    for (const c of node.children) measureNode(c);
    fitAssetsToRow(node);
    fitAssetsToColumn(node);
    widenGridLeaves(node);
    equalizeParallelColumns(node, sizes, (c) => containerSize(c, baseGaps, baseGridGap), widen);
    const res = containerSize(node, baseGaps, baseGridGap);
    sizes.set(node.id, res);
    return res;
  }

  const rootIntrinsic = measureNode(spec.root);

  // Edge-aware spacing. Every edge is classified by where it sits in the tree (edgeTopology, the same
  // relation the router reads): connectors between neighbouring tracks widen the gap they cross so
  // it holds a visible shaft, one lane per connector and the connector's label; bypass lanes
  // (skips and feedback loops) widen the container side they run along.
  const tree = buildTreeIndex(spec.root);
  // Gap keys: row/col containers use the child index i (gap between children i and i+1); grids use
  // GRID_ROW_GAP + r (between rows r and r+1) and GRID_COL_GAP + c, and size all their row gaps
  // alike and all their column gaps alike.
  const gapNeed = new Map<string, Map<number, number>>(); // container -> gap key -> min width
  // What runs through each stretch of a gap: connectors share lanes and label room only where they
  // pass the same stretch. In a row or column gap, connectors whose ends overlap across the gap pass
  // one stretch; a grid's column gap c has one stretch per grid row, its row gap r one per grid
  // column. ANY_CHANNEL marks a connector whose stretch is not known in advance (it counts toward
  // every stretch of the gap).
  const gapChannels = new Map<string, Map<number, Map<number, { lanes: number; labels: number; labelW: number }>>>();
  const ANY_CHANNEL = -1;
  const useChannel = (cid: string, gi: number, ch: number, labelExtent: number | null) => {
    if (!gapChannels.has(cid)) gapChannels.set(cid, new Map());
    const gaps = gapChannels.get(cid)!;
    if (!gaps.has(gi)) gaps.set(gi, new Map());
    const chans = gaps.get(gi)!;
    const c = chans.get(ch) ?? { lanes: 0, labels: 0, labelW: 0 };
    c.lanes++;
    if (labelExtent !== null) {
      c.labels++;
      c.labelW = Math.max(c.labelW, labelExtent);
    }
    chans.set(ch, c);
  };
  const sideLanes = new Map<string, Record<Side, { n: number; labelH: number }>>();
  const bump = (m: Map<string, Map<number, number>>, cid: string, gi: number, v: number) => {
    if (!m.has(cid)) m.set(cid, new Map());
    const g = m.get(cid)!;
    g.set(gi, Math.max(g.get(gi) ?? 0, v));
  };
  const addSideLane = (cid: string, side: Side, labelH: number) => {
    if (!sideLanes.has(cid)) {
      sideLanes.set(cid, {
        top: { n: 0, labelH: 0 },
        right: { n: 0, labelH: 0 },
        bottom: { n: 0, labelH: 0 },
        left: { n: 0, labelH: 0 },
      });
    }
    const s = sideLanes.get(cid)![side];
    s.n++;
    s.labelH = Math.max(s.labelH, labelH);
  };

  /**
   * Where a node sits inside `lca` along `axis`, from the measured sizes before placement: its extent
   * from the start of the LCA's box. Children are taken as centred across their container's axis,
   * as rows and columns place them by default. Null when `id` is not inside `lca`.
   */
  function spanIn(lca: ContainerNode, id: string, axis: 'x' | 'y'): { lo: number; hi: number } | null {
    const chain = tree.chains.get(id) ?? [];
    let i = chain.indexOf(lca.id);
    if (i < 0) return null;
    let node: LayoutNode = lca;
    let off = 0;
    const extent = (n: LayoutNode) => (axis === 'y' ? sizes.get(n.id)!.h : sizes.get(n.id)!.w);
    while (node.id !== id) {
      if (!isContainerNode(node)) return null;
      const k = node.children.findIndex((c) => c.id === chain[i + 1]);
      if (k < 0) return null;
      const { px, py, headerH } = resolvedContainerPadding(node);
      const start = axis === 'y' ? py + headerH : px;
      const inner = extent(node) - (axis === 'y' ? 2 * py + headerH : 2 * px);
      const mode = effectiveContainerLayout(node);
      const kids: LayoutNode[] = node.children;
      const child: LayoutNode = kids[k];
      if ((mode === 'col' && axis === 'y') || (mode === 'row' && axis === 'x')) {
        off += start + kids.slice(0, k).reduce((acc: number, c: LayoutNode) => acc + extent(c), 0) + k * tokenGap(node);
      } else if (mode === 'grid') {
        const cols = gridColumns(node);
        const track = axis === 'y' ? Math.floor(k / cols) : k % cols;
        const inTrack = (t: number) => kids.filter((_: LayoutNode, j: number) => (axis === 'y' ? Math.floor(j / cols) : j % cols) === t);
        let before = 0;
        for (let t = 0; t < track; t++) before += Math.max(...inTrack(t).map(extent)) + tokenGap(node);
        off += start + before + (Math.max(...inTrack(track).map(extent)) - extent(child)) / 2;
      } else {
        off += start + Math.max(0, inner - extent(child)) / 2;
      }
      node = child;
      i++;
    }
    return { lo: off, hi: off + extent(node) };
  }

  /**
   * True when a sibling stands in front of `side` of node `id` inside the LCA's child holding it: a
   * connector leaving or entering that side has to pass it, so it turns onto another side.
   */
  function shielded(lca: ContainerNode, id: string, side: Side): boolean {
    const chain = tree.chains.get(id) ?? [];
    const start = chain.indexOf(lca.id);
    if (start < 0) return false;
    for (let i = start + 1; i + 1 < chain.length; i++) {
      const n = tree.nodes.get(chain[i]);
      if (!n || !isContainerNode(n)) return false;
      const k = n.children.findIndex((c) => c.id === chain[i + 1]);
      const mode = effectiveContainerLayout(n);
      const cols = mode === 'grid' ? gridColumns(n) : 1;
      const rows = mode === 'grid' ? Math.ceil(n.children.length / cols) : 1;
      if (side === 'left' || side === 'right') {
        const [pos, count] = mode === 'row' ? [k, n.children.length] : mode === 'grid' ? [k % cols, cols] : [0, 1];
        if (side === 'left' ? pos > 0 : pos < count - 1) return true;
      } else {
        const [pos, count] = mode === 'col' ? [k, n.children.length] : mode === 'grid' ? [Math.floor(k / cols), rows] : [0, 1];
        if (side === 'top' ? pos > 0 : pos < count - 1) return true;
      }
    }
    return false;
  }

  // Connectors between neighbouring children of a row or column, collected per gap with the stretch
  // of the gap they pass (the hull of their two ends across it); channels are assigned once all are in
  const lineConnectors = new Map<string, { cid: string; gi: number; items: Array<{ span: { lo: number; hi: number } | null; label: number | null }> }>();

  const topologies = edgeTopologies(spec.edges, tree);
  for (const [ei, edge] of spec.edges.entries()) {
    const topo = topologies[ei];
    if (!topo || topo.relation === 'ancestor' || !topo.lcaId) continue;
    const lca = tree.nodes.get(topo.lcaId);
    if (!lca || !isContainerNode(lca)) continue;
    const label = edge.label ? edgeLabelBox(edge.label, scale) : null;
    const isGrid = topo.mode === 'grid';
    if (topo.relation === 'adjacent' || topo.relation === 'cross') {
      const gi = !isGrid
        ? Math.min(topo.idxA, topo.idxB)
        : topo.relation === 'adjacent' && topo.axis === 'h'
          ? GRID_COL_GAP + Math.min(topo.colA, topo.colB)
          : GRID_ROW_GAP + Math.min(topo.rowA, topo.rowB);
      let need = MIN_CONNECTED_GAP;
      // Only ends that face each other across the gap (sides automatic or the facing pair, neither
      // behind a sibling on that side) draw their runs, and so their label, in the gap; a connector
      // that has to turn into another side of a node beyond the gap has its label elsewhere, and
      // the router asks for room if that is crowded.
      const fs: Side = topo.axis === 'h' ? (topo.forward ? 'right' : 'left') : topo.forward ? 'bottom' : 'top';
      const ts: Side = fs === 'right' ? 'left' : fs === 'left' ? 'right' : fs === 'bottom' ? 'top' : 'bottom';
      const sidesFace = (edge.fromSide === 'auto' || edge.fromSide === fs) && (edge.toSide === 'auto' || edge.toSide === ts);
      const facing = topo.relation === 'cross' || (sidesFace && !shielded(lca, edge.from, fs) && !shielded(lca, edge.to, ts));
      if (label && facing) {
        // Across a gap between columns the label sits beside or above a horizontal run; between
        // rows it sits beside the vertical run, inside the gap's height.
        if (topo.axis === 'h') {
          need = Math.max(need, label.w + 2 * EDGE_CLEARANCE);
        } else {
          // Beside a vertical run the label needs half the container's width; when it is wider,
          // it sits on its own line instead, with a visible run above it and the arrow below it.
          const halfW = (sizes.get(lca.id)?.w ?? 0) / 2 - EDGE_CLEARANCE;
          const beside = label.w + EDGE_CLEARANCE <= halfW;
          need = Math.max(need, beside ? label.h + 2 * EDGE_CLEARANCE : label.h + MIN_TERMINAL_RUN + 2 * EDGE_CLEARANCE + 14);
        }
        if (isGrid) need = Math.max(need, label.h + 2 * EDGE_CLEARANCE + EDGE_LANE);
      }
      bump(gapNeed, lca.id, gi, Math.ceil(need));
      const labelExtent = label && facing ? (topo.axis === 'h' ? label.w : label.h) : null;
      if (!isGrid) {
        // A row or column connector passes its gap where its two ends lie across it
        const across = topo.axis === 'h' ? 'y' : 'x';
        const sa = spanIn(lca, edge.from, across);
        const sb = spanIn(lca, edge.to, across);
        const key = `${lca.id}|${gi}`;
        if (!lineConnectors.has(key)) lineConnectors.set(key, { cid: lca.id, gi, items: [] });
        lineConnectors.get(key)!.items.push({ span: sa && sb ? { lo: Math.min(sa.lo, sb.lo), hi: Math.max(sa.hi, sb.hi) } : null, label: labelExtent });
        continue;
      }
      // A grid connector passes its gap in its own row (across a column gap) or column (across a
      // row gap); one joining different rows and columns may pass anywhere
      const channel = topo.rowA === topo.rowB ? topo.rowA : topo.colA === topo.colB ? topo.colA : ANY_CHANNEL;
      useChannel(lca.id, gi, channel, labelExtent);
      continue;
    }
    // Bypass lane: inside a grid it runs in the gap next to the row/column unless that row/column
    // is on the grid's outer edge; otherwise it runs along the LCA's own side.
    if (!topo.laneSide) continue;
    const side = topo.laneSide;
    if (isGrid) {
      const lastRow = Math.ceil(lca.children.length / gridColumns(lca)) - 1;
      const lastCol = gridColumns(lca) - 1;
      const outer =
        (side === 'top' && topo.rowA === 0) ||
        (side === 'bottom' && topo.rowA === lastRow) ||
        (side === 'left' && topo.colA === 0) ||
        (side === 'right' && topo.colA === lastCol);
      if (!outer) {
        const gi =
          side === 'top'
            ? GRID_ROW_GAP + topo.rowA - 1
            : side === 'bottom'
              ? GRID_ROW_GAP + topo.rowA
              : side === 'left'
                ? GRID_COL_GAP + topo.colA - 1
                : GRID_COL_GAP + topo.colA;
        // The lane runs along the gap past several stretches of it
        useChannel(lca.id, gi, ANY_CHANNEL, null);
        if (label) bump(gapNeed, lca.id, gi, Math.ceil(label.h + 2 * EDGE_CLEARANCE + EDGE_LANE));
        continue;
      }
    }
    addSideLane(lca.id, side, label ? label.h : 0);
  }

  // Connectors whose stretches of a gap overlap share a channel; the others pass it apart
  for (const { cid, gi, items } of lineConnectors.values()) {
    const known = items.filter((it) => it.span).sort((a, b) => a.span!.lo - b.span!.lo);
    let channel = -1;
    let reach = -Infinity;
    for (const it of known) {
      if (it.span!.lo >= reach) channel++;
      reach = Math.max(reach, it.span!.hi);
      useChannel(cid, gi, channel, it.label);
    }
    for (const it of items) if (!it.span) useChannel(cid, gi, ANY_CHANNEL, it.label);
  }

  // Room the router asked for after a first routing (labels without a free spot, cramped arrows)
  for (const [cid, m] of hints?.gaps ?? []) for (const [k, v] of m) bump(gapNeed, cid, k, Math.ceil(v));

  // Gap widths: one lane per connector through the busiest stretch; when several labeled connectors
  // pass the same stretch, one label may have to sit on its own line, which needs a visible run on
  // both sides of it.
  for (const [cid, gaps] of gapChannels) {
    for (const [gi, chans] of gaps) {
      const none = { lanes: 0, labels: 0, labelW: 0 };
      const any = chans.get(ANY_CHANNEL) ?? none;
      const stretches = [...chans].filter(([ch]) => ch !== ANY_CHANNEL).map(([, c]) => c);
      for (const c of stretches.length > 0 ? stretches : [none]) {
        const lanes = c.lanes + any.lanes;
        const labels = c.labels + any.labels;
        bump(gapNeed, cid, gi, (lanes + 1) * EDGE_LANE);
        if (labels >= 2) {
          // Room for a label on its own line, with a visible run before it and the arrow after it
          bump(gapNeed, cid, gi, Math.ceil(Math.max(c.labelW, any.labelW) + 2 * MIN_TERMINAL_RUN + 2 * EDGE_CLEARANCE));
        }
      }
    }
  }

  // Side lanes: the arrow's straight run out of the children's side, a lane per bypass, room for the
  // widest label beside the outermost lane, and clearance to the frame. Existing padding counts
  // toward it. The root needs no reservation when it draws no frame: the canvas grows around lanes
  // outside the content.
  const laneReserve = new Map<string, Record<Side, number>>();
  for (const [cid, sides] of sideLanes) {
    const c = tree.nodes.get(cid);
    if (!c || !isContainerNode(c)) continue;
    if (cid === spec.root.id && !containerHasFrame(c)) continue;
    const { px, py } = containerHasFrame(c) ? resolvedContainerPadding(c) : { px: 0, py: 0 };
    const res: Record<Side, number> = { top: 0, right: 0, bottom: 0, left: 0 };
    for (const side of ['top', 'right', 'bottom', 'left'] as const) {
      const s = sides[side];
      if (s.n === 0) continue;
      const needed = MIN_TERMINAL_RUN + EDGE_FRAME_CLEARANCE + (s.n - 1) * EDGE_LANE + (s.labelH > 0 ? s.labelH + 4 : 0);
      const existing = side === 'left' || side === 'right' ? px : py;
      res[side] = Math.max(0, Math.ceil(needed - existing));
    }
    laneReserve.set(cid, res);
  }
  for (const [cid, extra] of hints?.sides ?? []) {
    const res = laneReserve.get(cid) ?? { top: 0, right: 0, bottom: 0, left: 0 };
    for (const side of ['top', 'right', 'bottom', 'left'] as const) res[side] += Math.ceil(extra[side]);
    laneReserve.set(cid, res);
  }
  // Repeated drawings reserve the same room, whichever of them needs it, so they stay in register
  for (const group of peerContainers(spec.root)) {
    const gaps = new Map<number, number>();
    const lanes: Record<Side, number> = { top: 0, right: 0, bottom: 0, left: 0 };
    for (const c of group) {
      for (const [k, v] of gapNeed.get(c.id) ?? []) gaps.set(k, Math.max(gaps.get(k) ?? 0, v));
      const own = laneReserve.get(c.id);
      if (own) for (const side of ['top', 'right', 'bottom', 'left'] as const) lanes[side] = Math.max(lanes[side], own[side]);
    }
    // Room on both sides, so the drawing stays centered under its heading
    lanes.left = lanes.right = Math.max(lanes.left, lanes.right);
    for (const c of group) {
      if (gaps.size > 0) gapNeed.set(c.id, new Map(gaps));
      if (Object.values(lanes).some((v) => v > 0)) laneReserve.set(c.id, { ...lanes });
    }
  }
  const NO_LANES: Record<Side, number> = { top: 0, right: 0, bottom: 0, left: 0 };
  function lanesFor(c: ContainerNode): Record<Side, number> {
    return laneReserve.get(c.id) ?? NO_LANES;
  }

  /** A gap a connector crosses: reflow tightens it only down to the room a bend needs (or its token). */
  const connectorFloor = (c: ContainerNode): number => Math.min(resolveGap(density, c.gap, c.kind), MIN_BEND_GAP);

  function getGapsForContainer(c: ContainerNode): number[] {
    const base = tokenGap(c);
    const count = Math.max(0, c.children.length - 1);
    const gaps = new Array<number>(count).fill(base);
    const gMap = gapNeed.get(c.id);
    if (!gMap) return gaps;
    for (let i = 0; i < count; i++) {
      const need = gMap.get(i);
      if (need !== undefined) gaps[i] = Math.max(base, connectorFloor(c), need);
    }
    return gaps;
  }

  /** A grid's gap between rows and its gap between columns, each the widest any such gap needs. */
  function getGridGap(c: ContainerNode): { row: number; col: number } {
    const base = tokenGap(c);
    const gap = { row: base, col: base };
    for (const [k, v] of gapNeed.get(c.id) ?? []) {
      if (k >= GRID_COL_GAP) gap.col = Math.max(gap.col, connectorFloor(c), v);
      else if (k >= GRID_ROW_GAP) gap.row = Math.max(gap.row, connectorFloor(c), v);
    }
    return gap;
  }

  function measureNodeWithOverrides(node: LayoutNode): IntrinsicSize {
    if (!isContainerNode(node)) return sizes.get(node.id)!;
    for (const c of node.children) measureNodeWithOverrides(c);
    equalizeParallelColumns(node, sizes, (c) => containerSize(c, getGapsForContainer, getGridGap, lanesFor), widen);
    const res = containerSize(node, getGapsForContainer, getGridGap, lanesFor);
    sizes.set(node.id, res);
    return res;
  }

  const finalRootIntrinsic = gapNeed.size > 0 || laneReserve.size > 0 ? measureNodeWithOverrides(spec.root) : rootIntrinsic;

  // The side margins are whitespace (trimmed from PDFs anyway), so reflow tightens them with the gaps.
  const canvasMarginX = Math.max(8, Math.round((density === 'compact' ? 20 : 26) * gapScale));
  const canvasMarginY = density === 'compact' ? 20 : 24;

  // Optional top figure title band (ensure canvasW always accommodates the full title without clipping)
  let titleH = 0;
  let titleNeedW = 0;
  let titleRect: Rect | null = null;
  if (spec.meta.title) {
    titleH = 34;
    titleNeedW = Math.ceil(measureTextWidth(spec.meta.title, scale.titleFontPx, { bold: true }) + canvasMarginX * 2 + 16);
  }

  // The canvas is as wide as the body (content and title) needs, never padded to the target width:
  // a small diagram prints at its natural size instead of centered on a mostly blank page. The
  // legend footer wraps into as many rows as it needs within the body's width, so it never widens
  // the figure (one item wider than the body still fits).
  const legendEntries = resolveLegend(spec);
  const bodyNeedW = Math.max(finalRootIntrinsic.w + canvasMarginX * 2, titleNeedW);
  const legendRows = legendEntries.length > 0 ? legendRowWidths(legendEntries, scale.subFontPx, bodyNeedW - canvasMarginX * 2) : [];
  const legendH = legendRows.length > 0 ? 10 + LEGEND_ROW_H * legendRows.length : 0;
  const legendNeedW = legendRows.length > 0 ? Math.ceil(Math.max(...legendRows) + canvasMarginX * 2) : 0;

  // Width the figure needs: what reflow tries to bring within the budget.
  const needW = Math.max(bodyNeedW, legendNeedW);
  const canvasW = Math.ceil(needW);
  const contentX = Math.round((canvasW - finalRootIntrinsic.w) / 2);
  const contentY = canvasMarginY + titleH;

  if (spec.meta.title) {
    titleRect = { x: canvasMarginX, y: canvasMarginY, w: canvasW - canvasMarginX * 2, h: 26 };
  }

  const { nodes, orderedIds, leafIds } = placeTree(
    {
      sizes,
      measure: measureCtx,
      padding: resolvedContainerPadding,
      gaps: getGapsForContainer,
      gridGap: getGridGap,
      repeatWidth: repeatPillWidth,
      lanes: lanesFor,
    },
    spec.root,
    contentX,
    contentY,
    finalRootIntrinsic.w,
    finalRootIntrinsic.h,
  );

  // Obstacle-free alignment micro-snap: eliminate 1..12px cross-branch horizontal/vertical ink drift
  // (ALIGNMENT_TOLERANCE_PX..ALIGNMENT_BAND_PX, the range the audit reports as almost aligned).
  // A snap may not pull a node closer to a node it is connected to than the gap kept for the
  // connector's shaft.
  const links = new Map<string, string[]>();
  for (const e of spec.edges) {
    links.set(e.from, [...(links.get(e.from) ?? []), e.to]);
    links.set(e.to, [...(links.get(e.to) ?? []), e.from]);
  }
  snapNearAlignments(
    nodes,
    // Nodes held in register with their peers are not nudged one by one
    leafIds.filter((id) => !nodes.get(id)!.node.peer),
    (sn) => leafAnchorRect(sn.node as LeafNode, sn.rect, { ...measureCtx, intrinsic: sizes.get(sn.id)!, bands: sn.bands }),
    links,
  );

  const legendRect: Rect | null =
    legendH > 0
      ? {
          x: canvasMarginX,
          y: round1(contentY + finalRootIntrinsic.h + 14),
          w: round1(canvasW - canvasMarginX * 2),
          h: LEGEND_ROW_H * legendRows.length,
        }
      : null;

  const canvasH = Math.ceil(contentY + finalRootIntrinsic.h + (legendH > 0 ? legendH + 10 : 0) + canvasMarginY);

  const layout: SolvedLayout = {
    width: canvasW,
    height: canvasH,
    margin: { x: canvasMarginX, y: canvasMarginY },
    contentRect: { x: contentX, y: contentY, w: finalRootIntrinsic.w, h: finalRootIntrinsic.h },
    legendRect,
    titleRect,
    nodes,
    orderedIds,
    leafIds,
    scale,
    // Filled in by solveAtPrintScale once the reflow step is chosen.
    print: undefined as unknown as PrintScale,
    warnings: [],
  };
  return { layout, needW };
}

/**
 * One size for every group of leaves that name the same `peer`: the widest member's width, and the
 * largest of each vertical band at that width, so titles, graphics and captions sit at the same
 * place in every repetition.
 */
function peerLeafSizes(root: LayoutNode, measure: (leaf: LeafNode, width?: number) => IntrinsicSize): Map<string, IntrinsicSize> {
  const groups = new Map<string, LeafNode[]>();
  const walk = (n: LayoutNode): void => {
    if (isContainerNode(n)) n.children.forEach(walk);
    else if (n.peer) groups.set(n.peer, [...(groups.get(n.peer) ?? []), n]);
  };
  walk(root);
  const out = new Map<string, IntrinsicSize>();
  for (const leaves of groups.values()) {
    const w = Math.max(...leaves.map((l) => measure(l).w));
    const sized = leaves.map((l) => {
      const m = measure(l, w);
      return { ...m, w: Math.max(w, m.w) };
    });
    const h = Math.max(...sized.map((s) => s.h));
    const sameKind = leaves.every((l) => l.kind === leaves[0].kind) && sized.every((s) => s.bands);
    const band = (k: 'top' | 'mid' | 'bottom' | 'head') => Math.max(...sized.map((s) => s.bands![k] ?? 0));
    leaves.forEach((l, i) => {
      const s = sized[i];
      if (sameKind) {
        const bands = { top: band('top'), mid: band('mid'), bottom: band('bottom'), ...(s.bands!.head !== undefined ? { head: band('head') } : {}) };
        out.set(l.id, { ...s, bands, h: Math.max(h, bands.top + bands.mid + bands.bottom) });
      } else {
        out.set(l.id, { ...s, bands: undefined, titled: false, h });
      }
    });
  }
  return out;
}

/** The containers that repeat one another (same `peer`), group by group. */
function peerContainers(root: LayoutNode): ContainerNode[][] {
  const groups = new Map<string, ContainerNode[]>();
  const walk = (n: LayoutNode): void => {
    if (!isContainerNode(n)) return;
    if (n.peer) groups.set(n.peer, [...(groups.get(n.peer) ?? []), n]);
    n.children.forEach(walk);
  };
  walk(root);
  return [...groups.values()].filter((g) => g.length > 1);
}

/**
 * Parallel streams line up as columns: when a column stacks two or more rows with the same number
 * of children of the same kinds (two encoder streams, say), the i-th child of every such row takes
 * the widest i-th width, so their edges align across the rows. `remeasure` recomputes a row from
 * its children's current sizes; `widen` gives a child a new width.
 */
function equalizeParallelColumns(
  node: ContainerNode,
  sizes: Map<string, IntrinsicSize>,
  remeasure: (c: ContainerNode) => IntrinsicSize,
  widen: (child: LayoutNode, w: number) => void,
): void {
  if (effectiveContainerLayout(node) !== 'col') return;
  const groups = new Map<string, ContainerNode[]>();
  for (const child of node.children) {
    if (!isContainerNode(child) || effectiveContainerLayout(child) !== 'row' || child.children.length < 2) continue;
    const sig = child.children.map((c) => (isContainerNode(c) ? 'container' : c.kind)).join('|');
    if (!groups.has(sig)) groups.set(sig, []);
    groups.get(sig)!.push(child);
  }
  for (const rows of groups.values()) {
    if (rows.length < 2) continue;
    const n = rows[0].children.length;
    for (let i = 0; i < n; i++) {
      const maxW = Math.max(...rows.map((r) => sizes.get(r.children[i].id)!.w));
      for (const r of rows) if (sizes.get(r.children[i].id)!.w < maxW) widen(r.children[i], maxW);
    }
    for (const r of rows) sizes.set(r.id, remeasure(r));
  }
}

/** Whether a node's position along an axis is fixed by siblings it is aligned with. */
function pinnedBySiblings(nodes: Map<string, SolvedNode>, node: SolvedNode, axis: 'x' | 'y'): boolean {
  const parent = node.parentId ? nodes.get(node.parentId) : undefined;
  if (!parent || !isContainerNode(parent.node) || parent.childrenIds.length < 2) return false;
  const mode = effectiveContainerLayout(parent.node);
  if (mode === 'grid') return true;
  // Row siblings share an ink midline (y); column siblings share a center line (x).
  return axis === 'y' ? mode === 'row' : mode === 'col';
}

/**
 * What moves when a leaf snaps along an axis: the leaf alone, or, when it is aligned with its
 * siblings on that axis, all of them together (climbing through unframed containers, never moving a
 * frame). Returns the ids to shift and the rect they must stay inside, or null when nothing can move.
 */
function snapUnit(nodes: Map<string, SolvedNode>, leaf: SolvedNode, axis: 'x' | 'y'): { ids: string[]; bound: Rect } | null {
  let cur = leaf;
  for (;;) {
    const parent = cur.parentId ? nodes.get(cur.parentId) : undefined;
    if (!parent) return null;
    if (!pinnedBySiblings(nodes, cur, axis)) return { ids: [cur.id], bound: parent.innerRect };
    if (effectiveContainerLayout(parent.node as ContainerNode) === 'grid') return null;
    if (containerHasFrame(parent.node as ContainerNode)) return { ids: [...parent.childrenIds], bound: parent.innerRect };
    cur = parent;
  }
}

function subtreeIds(nodes: Map<string, SolvedNode>, id: string, out: string[] = []): string[] {
  out.push(id);
  for (const c of nodes.get(id)!.childrenIds) subtreeIds(nodes, c, out);
  return out;
}

/** Free space asked for: a box of w×h around a point. */
interface SpaceAsk {
  at: { x: number; y: number };
  w: number;
  h: number;
}

/**
 * Turns the router's requests for free space ("a box of w×h around this point") into gap widths:
 * each request goes to the deepest container whose gap between two child tracks contains the
 * point, as the gap's width along its axis; a point inside a framed container's padding widens that
 * side, and a request naming a container and side (`pad`) adds its room there. A request outside
 * every gap and padding tries its `alternatives` in turn, and is dropped when none lands.
 */
export function gapHintsFrom(
  layout: SolvedLayout,
  requests: Array<SpaceAsk & { pad?: { container: string; side: Side; atLeast?: boolean }; alternatives?: SpaceAsk[] }>,
  into?: LayoutHints,
): LayoutHints {
  const out = into ?? emptyLayoutHints();
  const hints = out.gaps;
  // Side room asked for by name adds to what earlier rounds gave (the largest addition per side
  // wins), or, asked for as a lane of a size, is at least that
  const sidesBefore = new Map([...out.sides].map(([k, v]) => [k, { ...v }]));
  for (const req of requests) {
    if (req.pad) {
      const { container, side, atLeast } = req.pad;
      const add = side === 'left' || side === 'right' ? req.w : req.h;
      const base = atLeast ? 0 : (sidesBefore.get(container)?.[side] ?? 0);
      const cur = out.sides.get(container) ?? { top: 0, right: 0, bottom: 0, left: 0 };
      cur[side] = Math.max(cur[side], base + add);
      out.sides.set(container, cur);
      continue;
    }
    // The first of the request's places that lies in a gap or a frame's padding gets the room
    for (const ask of [req, ...(req.alternatives ?? [])]) if (placeAsk(ask)) break;
  }
  return out;

  function placeAsk(req: SpaceAsk): boolean {
    let best: { depth: number; cid: string; key: number; need: number } | null = null;
    for (const id of layout.orderedIds) {
      const sn = layout.nodes.get(id)!;
      if (!sn.isContainer || !isContainerNode(sn.node) || sn.childrenIds.length < 2) continue;
      const r = sn.rect;
      if (req.at.x < r.x - 2 || req.at.x > r.x + r.w + 2 || req.at.y < r.y - 2 || req.at.y > r.y + r.h + 2) continue;
      const kids = sn.childrenIds.map((c) => layout.nodes.get(c)!.rect);
      const mode = effectiveContainerLayout(sn.node);
      // A gap already as wide as asked is crowded by something else in it: grow it by half again
      const found = (key: number, need: number, current: number) => {
        const want = current >= need - 0.5 ? current + need / 2 : need;
        if (need > 0 && (!best || sn.depth > best.depth)) best = { depth: sn.depth, cid: id, key, need: want };
      };
      if (mode === 'row' || mode === 'col') {
        for (let i = 0; i + 1 < kids.length; i++) {
          const a = kids[i];
          const b = kids[i + 1];
          if (mode === 'row' && req.at.x >= a.x + a.w - 0.5 && req.at.x <= b.x + 0.5) found(i, req.w, b.x - (a.x + a.w));
          if (mode === 'col' && req.at.y >= a.y + a.h - 0.5 && req.at.y <= b.y + 0.5) found(i, req.h, b.y - (a.y + a.h));
        }
      } else {
        const cols = gridColumns(sn.node);
        const rows = Math.ceil(kids.length / cols);
        const colRight = (c: number) => Math.max(...kids.filter((_, i) => i % cols === c).map((k) => k.x + k.w));
        const colLeft = (c: number) => Math.min(...kids.filter((_, i) => i % cols === c).map((k) => k.x));
        const rowBottom = (rr: number) => Math.max(...kids.filter((_, i) => Math.floor(i / cols) === rr).map((k) => k.y + k.h));
        const rowTop = (rr: number) => Math.min(...kids.filter((_, i) => Math.floor(i / cols) === rr).map((k) => k.y));
        for (let c = 0; c + 1 < cols; c++) {
          if (req.at.x >= colRight(c) - 0.5 && req.at.x <= colLeft(c + 1) + 0.5) found(GRID_COL_GAP + c, req.w, colLeft(c + 1) - colRight(c));
        }
        for (let rr = 0; rr + 1 < rows; rr++) {
          if (req.at.y >= rowBottom(rr) - 0.5 && req.at.y <= rowTop(rr + 1) + 0.5) found(GRID_ROW_GAP + rr, req.h, rowTop(rr + 1) - rowBottom(rr));
        }
      }
    }
    if (best) {
      const { cid, key, need } = best as { cid: string; key: number; need: number };
      if (!hints.has(cid)) hints.set(cid, new Map());
      const m = hints.get(cid)!;
      m.set(key, Math.max(m.get(key) ?? 0, need));
      return true;
    }
    // Not between tracks: inside the padding of the deepest framed container, along the side the
    // point is nearest to
    let pad: { depth: number; cid: string; side: Side; need: number } | null = null;
    for (const id of layout.orderedIds) {
      const sn = layout.nodes.get(id)!;
      if (!sn.isContainer || !isContainerNode(sn.node) || !containerHasFrame(sn.node)) continue;
      const r = sn.rect;
      const ir = sn.innerRect;
      const { x, y } = req.at;
      if (x < r.x || x > r.x + r.w || y < r.y || y > r.y + r.h) continue;
      if (x >= ir.x && x <= ir.x + ir.w && y >= ir.y && y <= ir.y + ir.h) continue;
      const d: Array<[Side, number]> = [
        ['left', ir.x - x],
        ['right', x - (ir.x + ir.w)],
        ['top', ir.y - y],
        ['bottom', y - (ir.y + ir.h)],
      ];
      const [side] = d.reduce((a, b) => (b[1] > a[1] ? b : a));
      const need = side === 'left' || side === 'right' ? req.w : req.h;
      if (need > 0 && (!pad || sn.depth > pad.depth)) pad = { depth: sn.depth, cid: id, side, need };
    }
    if (!pad) return false;
    const cur = out.sides.get(pad.cid) ?? { top: 0, right: 0, bottom: 0, left: 0 };
    cur[pad.side] = Math.max(cur[pad.side], pad.need);
    out.sides.set(pad.cid, cur);
    return true;
  }
}

/** Ink centers this close (beyond ALIGNMENT_TOLERANCE_PX) in another branch read as almost aligned: they are snapped or set apart. */
const SNAP_BAND = ALIGNMENT_BAND_PX;

/** Separation of two boxes along the axis they are apart on (negative when they overlap). */
function separation(a: Rect, b: Rect): number {
  return Math.max(b.x - (a.x + a.w), a.x - (b.x + b.w), b.y - (a.y + a.h), a.y - (b.y + b.h));
}

/**
 * Snaps leaves whose ink centers drift 1..12px (beyond ALIGNMENT_TOLERANCE_PX, within SNAP_BAND)
 * from a leaf in another branch onto the same line.
 * A leaf aligned with its own row or column siblings moves together with them, so the alignment it
 * already has is kept. A move must stay inside the parent, collide with no other leaf, and never
 * bring a moved node closer to a node it is connected to than the gap kept for the connector's
 * shaft (nor closer than it already was). When the leaf with the smaller ink cannot move, the other
 * one is tried. A leaf with no room inside its parent moves with the unframed containers around it
 * instead (a column of inputs shifts within its row), never inside a frame and only as long as
 * nothing inside them is lined up with a leaf outside, which the shift would break. A pair that
 * cannot be lined up either way is set clearly apart instead (more than SNAP_BAND), when one of
 * them can move that far under the same rules without coming near another line. `reanchor`
 * recomputes a moved leaf's ink;
 * `links` lists each node's edge partners.
 */
function snapNearAlignments(
  nodes: Map<string, SolvedNode>,
  leafIds: string[],
  reanchor: (sn: SolvedNode) => Rect,
  links: Map<string, string[]>,
): void {
  const leaves = leafIds.map((id) => nodes.get(id)!).filter(Boolean);

  /** True when shifting `moved` by (dx, dy) squeezes a connector to a node that stays put. */
  const squeezesLink = (moved: Set<string>, dx: number, dy: number): boolean => {
    for (const id of moved) {
      const from = nodes.get(id)!.rect;
      const cand: Rect = { ...from, x: from.x + dx, y: from.y + dy };
      for (const other of links.get(id) ?? []) {
        if (moved.has(other)) continue;
        const o = nodes.get(other);
        if (!o) continue;
        const before = separation(from, o.rect);
        if (separation(cand, o.rect) < Math.min(before, MIN_CONNECTED_GAP) - 0.05) return true;
      }
    }
    return false;
  };

  /** True when a leaf in `moved` shares a center, top or bottom (left or right) line with a leaf outside it. */
  const linedUp = (moved: Set<string>, axis: 'x' | 'y'): boolean => {
    const lines = (r: Rect) => (axis === 'y' ? [r.y, r.y + r.h / 2, r.y + r.h] : [r.x, r.x + r.w / 2, r.x + r.w]);
    for (const id of moved) {
      const a = nodes.get(id)!;
      if (a.isContainer) continue;
      for (const b of leaves) {
        if (moved.has(b.id)) continue;
        // Only leaves side by side across the axis line up on it
        const apart = axis === 'y' ? a.rect.x + a.rect.w < b.rect.x - 4 || b.rect.x + b.rect.w < a.rect.x - 4 : a.rect.y + a.rect.h < b.rect.y - 4 || b.rect.y + b.rect.h < a.rect.y - 4;
        if (!apart) continue;
        const la = lines(a.anchorRect);
        const lb = lines(b.anchorRect);
        if (la.some((v, k) => Math.abs(v - lb[k]) <= ALIGNMENT_TOLERANCE_PX)) return true;
      }
    }
    return false;
  };

  /** True when shifting the leaves in `moved` by `delta` puts one of them near (not on) a line of a leaf outside. */
  const driftsNear = (moved: Set<string>, axis: 'x' | 'y', delta: number): boolean => {
    for (const id of moved) {
      const a = nodes.get(id)!;
      if (a.isContainer) continue;
      for (const b of leaves) {
        if (moved.has(b.id)) continue;
        const apart = axis === 'y' ? a.rect.x + a.rect.w < b.rect.x - 4 || b.rect.x + b.rect.w < a.rect.x - 4 : a.rect.y + a.rect.h < b.rect.y - 4 || b.rect.y + b.rect.h < a.rect.y - 4;
        if (!apart) continue;
        const ca = axis === 'y' ? a.anchorRect.y + a.anchorRect.h / 2 + delta : a.anchorRect.x + a.anchorRect.w / 2 + delta;
        const cb = axis === 'y' ? b.anchorRect.y + b.anchorRect.h / 2 : b.anchorRect.x + b.anchorRect.w / 2;
        const d = Math.abs(ca - cb);
        if (d > ALIGNMENT_TOLERANCE_PX && d <= SNAP_BAND) return true;
      }
    }
    return false;
  };

  /**
   * Sets `mover` apart from a leaf whose center line lies `d` away (signed, mover minus other) so
   * the two no longer read as almost aligned.
   */
  const trySeparate = (mover: SolvedNode, axis: 'x' | 'y', d: number): boolean => {
    const unit = snapUnit(nodes, mover, axis);
    if (!unit) return false;
    const delta = round1(Math.sign(d) * (SNAP_BAND + 0.5 - Math.abs(d)));
    const moved = new Set(unit.ids.flatMap((id) => subtreeIds(nodes, id)));
    if (linedUp(moved, axis) || driftsNear(moved, axis, delta)) return false;
    return moveUnit(unit, axis, delta);
  };

  const tryMove = (mover: SolvedNode, axis: 'x' | 'y', delta: number): boolean => {
    const unit = snapUnit(nodes, mover, axis);
    if (!unit) return false;
    if (moveUnit(unit, axis, delta)) return true;
    // No room inside the parent: shift the unframed containers around the unit instead, within
    // an unframed parent (inside a frame the shift would show as the content sitting off-centre)
    let up = unit.ids.length > 0 ? nodes.get(nodes.get(unit.ids[0])!.parentId ?? '') : undefined;
    while (up && up.parentId && isContainerNode(up.node) && !containerHasFrame(up.node) && effectiveContainerLayout(up.node) !== 'grid') {
      const parent = nodes.get(up.parentId)!;
      if (!isContainerNode(parent.node) || containerHasFrame(parent.node) || effectiveContainerLayout(parent.node) === 'grid') break;
      const lifted = { ids: [up.id], bound: parent.innerRect };
      const moved = new Set(subtreeIds(nodes, up.id));
      if (!linedUp(moved, axis) && moveUnit(lifted, axis, delta)) return true;
      up = parent;
    }
    return false;
  };

  const moveUnit = (unit: { ids: string[]; bound: Rect }, axis: 'x' | 'y', delta: number): boolean => {
    const dx = axis === 'x' ? delta : 0;
    const dy = axis === 'y' ? delta : 0;
    for (const id of unit.ids) {
      const r = nodes.get(id)!.rect;
      const inside =
        axis === 'y'
          ? r.y + dy >= unit.bound.y - 1 && r.y + r.h + dy <= unit.bound.y + unit.bound.h + 1
          : r.x + dx >= unit.bound.x - 1 && r.x + r.w + dx <= unit.bound.x + unit.bound.w + 1;
      if (!inside) return false;
    }
    const moved = new Set(unit.ids.flatMap((id) => subtreeIds(nodes, id)));
    for (const id of moved) {
      const sn = nodes.get(id)!;
      if (sn.isContainer) continue;
      const cand: Rect = { ...sn.rect, x: sn.rect.x + dx, y: sn.rect.y + dy };
      for (const other of leaves) {
        if (moved.has(other.id)) continue;
        const ox = Math.min(cand.x + cand.w, other.rect.x + other.rect.w) - Math.max(cand.x, other.rect.x);
        const oy = Math.min(cand.y + cand.h, other.rect.y + other.rect.h) - Math.max(cand.y, other.rect.y);
        if (ox > -6 && oy > -6) return false;
      }
    }
    if (squeezesLink(moved, dx, dy)) return false;
    const shift = (r: Rect): Rect => ({ x: round1(r.x + dx), y: round1(r.y + dy), w: r.w, h: r.h });
    for (const id of moved) {
      const sn = nodes.get(id)!;
      sn.rect = shift(sn.rect);
      sn.innerRect = sn.isContainer ? shift(sn.innerRect) : sn.rect;
      sn.anchorRect = sn.isContainer ? shift(sn.anchorRect) : reanchor(sn);
    }
    return true;
  };

  for (let pass = 0; pass < 2; pass++) {
    for (let i = 0; i < leaves.length; i++) {
      for (let j = i + 1; j < leaves.length; j++) {
        const a = leaves[i];
        const b = leaves[j];
        // Horizontal band snap (disjoint in X, ink centers close in y)
        const disjointX = a.rect.x + a.rect.w < b.rect.x - 4 || b.rect.x + b.rect.w < a.rect.x - 4;
        if (disjointX) {
          const dcy = a.anchorRect.y + a.anchorRect.h / 2 - (b.anchorRect.y + b.anchorRect.h / 2);
          if (Math.abs(dcy) > ALIGNMENT_TOLERANCE_PX && Math.abs(dcy) <= SNAP_BAND) {
            // Move the leaf with the smaller ink onto the other's line; when it cannot move, move
            // the other; when neither can, set one of them clearly apart
            const [first, second] = a.anchorRect.h <= b.anchorRect.h ? [a, b] : [b, a];
            const off = (m: SolvedNode) => (m === a ? dcy : -dcy);
            if (!tryMove(first, 'y', round1(-off(first))) && !tryMove(second, 'y', round1(-off(second))) && !trySeparate(first, 'y', off(first))) trySeparate(second, 'y', off(second));
          }
        }
        // Vertical column snap (disjoint in Y, ink centers close in x)
        const disjointY = a.rect.y + a.rect.h < b.rect.y - 4 || b.rect.y + b.rect.h < a.rect.y - 4;
        if (disjointY) {
          const dcx = a.anchorRect.x + a.anchorRect.w / 2 - (b.anchorRect.x + b.anchorRect.w / 2);
          if (Math.abs(dcx) > ALIGNMENT_TOLERANCE_PX && Math.abs(dcx) <= SNAP_BAND) {
            const [first, second] = a.anchorRect.w <= b.anchorRect.w ? [a, b] : [b, a];
            const off = (m: SolvedNode) => (m === a ? dcx : -dcx);
            if (!tryMove(first, 'x', round1(-off(first))) && !tryMove(second, 'x', round1(-off(second))) && !trySeparate(first, 'x', off(first))) trySeparate(second, 'x', off(second));
          }
        }
      }
    }
  }
}
