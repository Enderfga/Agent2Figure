import { type ContainerNode, type LayoutNode, type LeafNode, isContainerNode } from '../../spec/schema.js';
import type { Rect, SolvedNode } from '../layout.js';
import { type IntrinsicSize, type MeasureContext, leafAnchorRect, measureLeaf } from '../primitives/index.js';
import { activeWrapScale, withTypesetting } from '../text-measure.js';
import type { BandHint } from '../primitives/card.js';
import {
  type RowBands,
  type TitleGroup,
  containerHasFrame,
  effectiveContainerLayout,
  panelHeight,
  rowBands,
  titledHeight,
} from './containers.js';
import { round1 } from './geometry.js';

/** What placement reads from a layout pass: measured sizes and the pass's container metrics. */
export interface PlacementContext {
  sizes: Map<string, IntrinsicSize>;
  /** Density and font scale of the pass, for primitives computing their ink. */
  measure: MeasureContext;
  /** Padding and header band, with header heights equalized across sibling panels. */
  padding(c: ContainerNode): { px: number; py: number; headerH: number };
  /** Gaps between consecutive children of a row or column, widened for edge labels. */
  gaps(c: ContainerNode): number[];
  /** Gap between a grid's rows and gap between its columns. */
  gridGap(c: ContainerNode): { row: number; col: number };
  /** Width reserved on the right for a repeat pill (0 without one). */
  repeatWidth(c: ContainerNode): number;
  /** Extra space reserved inside each side for connector bypass lanes (none by default). */
  lanes?(c: ContainerNode): { top: number; right: number; bottom: number; left: number };
}

/** Solved nodes in preorder (parents before children), and the leaf subset in the same order. */
export interface Placement {
  nodes: Map<string, SolvedNode>;
  orderedIds: string[];
  leafIds: string[];
}

/**
 * Places a node tree top-down: each node gets at least its intrinsic size (more when its parent
 * stretches it), containers distribute children along their row, column or grid tracks, and
 * leaves get their anchor rect (the ink of their primary graphic) from their primitive.
 */
export function placeTree(ctx: PlacementContext, root: LayoutNode, x: number, y: number, w: number, h: number): Placement {
  const out: Placement = { nodes: new Map<string, SolvedNode>(), orderedIds: [], leafIds: [] };
  placeNode(ctx, out, root, x, y, w, h, null, 0);
  return out;
}

/** The align of a container: explicit, else `stretch` for a stack and `center` for the rest. */
export function containerAlign(node: ContainerNode): NonNullable<ContainerNode['align']> {
  return node.align ?? (node.kind === 'stack' ? 'stretch' : 'center');
}

/** Whether a row (or grid row) with this align lines its children up on one ink midline. */
export function alignsOnMidline(align: NonNullable<ContainerNode['align']>): boolean {
  return align === 'center' || align === 'stretch';
}

function isRigid(ctx: PlacementContext, child: LayoutNode): boolean {
  return !isContainerNode(child) && Boolean(ctx.sizes.get(child.id)!.rigid);
}

/**
 * Bands of one row (or grid row) of children, from their measured sizes. A `stretch` row gives its
 * titled leaves and its framed containers one height each, however unevenly filled.
 */
export function bandsOfChildren(
  sizes: Map<string, IntrinsicSize>,
  children: LayoutNode[],
  align: NonNullable<ContainerNode['align']> = 'center',
): RowBands {
  return rowBands(
    children.map((c) => {
      const s = sizes.get(c.id)!;
      if (isContainerNode(c)) return containerHasFrame(c) ? { h: s.h, panelBody: s.bodyH ?? s.h } : { h: s.h, bands: s.bands };
      return { h: s.h, bands: s.bands, titled: s.titled, framed: s.framed };
    }),
    align === 'stretch',
  );
}

/** What a titled leaf's card reads from its row's title group. */
function titleHint(g: TitleGroup): BandHint {
  return { head: g.head, frameTop: g.frameTop, top: g.top, bottom: g.bottom, equal: g.equal, inkMid: g.inkMid };
}

/**
 * Vertical placement of the `index`-th child in a row band of height `bandH` starting at `top`. On a
 * midline row each child takes its place from the row's bands (see rowBands): framed containers and
 * titled leaves as their groups say, one shared height or their own heights hanging from one top
 * line, every other child centered by its ink. A `start` or `end` row lines children up at that edge.
 */
function placeInRowBand(
  ctx: PlacementContext,
  child: LayoutNode,
  index: number,
  align: NonNullable<ContainerNode['align']>,
  rb: RowBands,
  top: number,
  bandH: number,
  stretchContainers: boolean,
): { y: number; h: number; bands?: BandHint } {
  const cs = ctx.sizes.get(child.id)!;
  const midline = alignsOnMidline(align);
  const y = top + (bandH - rb.height) / 2 + rb.tops[index];
  if (isContainerNode(child)) {
    const panels = containerHasFrame(child) ? rb.panels : undefined;
    if (panels && midline) {
      if (!panels.equal) return { y, h: panelHeight(panels.levels, { h: cs.h, panelBody: cs.bodyH }) };
      // Grid cells fill their row; framed siblings in a row share one height on the midline.
      return stretchContainers ? { y: top, h: bandH } : { y, h: panels.h };
    }
    if (stretchContainers || align === 'stretch') return { y: top, h: bandH };
  }
  const titles = !isContainerNode(child) && cs.titled && cs.bands ? rb.titles : undefined;
  if (titles && midline) {
    if (align === 'stretch' && !isRigid(ctx, child)) return { y: top, h: bandH, bands: titleHint(titles) };
    const h = titles.equal ? titles.h : titledHeight(titles, cs.bands!, Boolean(cs.framed));
    return { y, h, bands: titleHint(titles) };
  }
  if (align === 'stretch' && !isRigid(ctx, child)) return { y: top, h: bandH };
  if (!midline) return { y: align === 'end' ? top + bandH - cs.h : top, h: cs.h };
  return { y, h: cs.h };
}

const isTextBox = (n: LayoutNode): n is LeafNode => !isContainerNode(n) && (n.kind === 'module' || n.kind === 'io');

/**
 * Frame height the text boxes of a centered row share when reflow wrapped some of their labels and
 * not others: boxes that are one height at the preferred wrap widths stay one height (the tallest)
 * when reflow narrows them, instead of one box growing a line taller than its peers. Null when the
 * row has no such boxes.
 */
function reflowedBoxHeight(ctx: PlacementContext, children: LayoutNode[]): number | null {
  if (activeWrapScale() >= 1) return null;
  const boxes = children.filter(isTextBox);
  if (boxes.length < 2) return null;
  const frameH = (s: IntrinsicSize) => s.h - s.headerH;
  const now = boxes.map((b) => frameH(ctx.sizes.get(b.id)!));
  if (Math.max(...now) - Math.min(...now) < 0.5) return null;
  const preferred = withTypesetting({ wrapScale: 1 }, () => boxes.map((b) => frameH(measureLeaf(b, ctx.measure))));
  return Math.max(...preferred) - Math.min(...preferred) < 0.5 ? Math.max(...now) : null;
}

function placeNode(
  ctx: PlacementContext,
  out: Placement,
  node: LayoutNode,
  x: number,
  y: number,
  availW: number,
  availH: number,
  parentId: string | null,
  depth: number,
  bands?: BandHint,
): void {
  const intrinsic = ctx.sizes.get(node.id)!;
  const isCont = isContainerNode(node);

  // Use assigned size (allows stretch alignment) while preserving at least intrinsic size
  const w = Math.max(intrinsic.w, availW);
  const h = Math.max(intrinsic.h, availH);

  if (!isCont) {
    const rect: Rect = { x: round1(x), y: round1(y), w: round1(w), h: round1(h) };
    const anchorRect = leafAnchorRect(node, rect, { ...ctx.measure, intrinsic, bands });
    out.nodes.set(node.id, {
      id: node.id,
      node,
      parentId,
      depth,
      rect,
      anchorRect,
      innerRect: rect,
      isContainer: false,
      labelBlock: intrinsic.labelBlock,
      sublabelBlock: intrinsic.sublabelBlock,
      extraLinesBlock: intrinsic.extraLinesBlock,
      headerHeight: intrinsic.headerH,
      childrenIds: [],
      bands,
    });
    out.orderedIds.push(node.id);
    out.leafIds.push(node.id);
    return;
  }

  const { px, py, headerH } = ctx.padding(node);
  const mode = effectiveContainerLayout(node);
  const repeatExtraW = ctx.repeatWidth(node);

  const lanes = ctx.lanes?.(node) ?? { top: 0, right: 0, bottom: 0, left: 0 };

  const innerRect: Rect = {
    x: round1(x + px + lanes.left),
    y: round1(y + py + headerH + lanes.top),
    w: round1(w - px * 2 - repeatExtraW - lanes.left - lanes.right),
    h: round1(h - py * 2 - headerH - lanes.top - lanes.bottom),
  };

  const solved: SolvedNode = {
    id: node.id,
    node,
    parentId,
    depth,
    rect: { x: round1(x), y: round1(y), w: round1(w), h: round1(h) },
    anchorRect: { x: round1(x), y: round1(y), w: round1(w), h: round1(h) },
    innerRect,
    isContainer: true,
    headerHeight: headerH,
    childrenIds: node.children.map((c) => c.id),
  };
  out.nodes.set(node.id, solved);
  out.orderedIds.push(node.id);

  const align = containerAlign(node);

  // Content centers on the frame, not on the inner rect: a reserve on one side only (a repeat pill,
  // bypass lanes) shifts it just by what the frame's slack cannot absorb, so a widened stack keeps
  // its spine on its own center line.
  const frameCentered = (bw: number): number => {
    const lo = innerRect.x;
    const hi = innerRect.x + innerRect.w - bw;
    return hi <= lo ? lo : Math.min(hi, Math.max(lo, x + (w - bw) / 2));
  };

  if (mode === 'row') {
    const gaps = ctx.gaps(node);
    const totalIntrinsicW =
      node.children.reduce((acc, c) => acc + ctx.sizes.get(c.id)!.w, 0) + gaps.reduce((a, b) => a + b, 0);
    const rb = bandsOfChildren(ctx.sizes, node.children, align);
    const boxH = align === 'center' ? reflowedBoxHeight(ctx, node.children) : null;
    let cx = frameCentered(totalIntrinsicW);
    for (let i = 0; i < node.children.length; i++) {
      const child = node.children[i];
      const cs = ctx.sizes.get(child.id)!;
      const v = placeInRowBand(ctx, child, i, align, rb, innerRect.y, innerRect.h, false);
      if (boxH !== null && isTextBox(child)) {
        // Grown about its own middle, so it stays on the row's ink midline
        const grow = boxH - (cs.h - cs.headerH);
        v.y -= grow / 2;
        v.h += grow;
      }
      placeNode(ctx, out, child, cx, v.y, cs.w, v.h, node.id, depth + 1, v.bands);
      cx += cs.w + (gaps[i] ?? 0);
    }
  } else if (mode === 'col') {
    const gaps = ctx.gaps(node);
    const totalIntrinsicH =
      node.children.reduce((acc, c) => acc + ctx.sizes.get(c.id)!.h, 0) + gaps.reduce((a, b) => a + b, 0);
    let cy = innerRect.y + Math.max(0, (innerRect.h - totalIntrinsicH) / 2);
    // The column is one block as wide as its widest child, centered on the frame; stretched
    // children fill a band centered with it, as wide as the reserves on both sides allow
    const reserve = Math.max(innerRect.x - x, x + w - (innerRect.x + innerRect.w));
    const widest = Math.max(0, ...node.children.map((c) => ctx.sizes.get(c.id)!.w));
    const blockX = frameCentered(widest);
    const stretchW = Math.min(innerRect.w, Math.max(widest, w - 2 * reserve));
    for (let i = 0; i < node.children.length; i++) {
      const child = node.children[i];
      const cs = ctx.sizes.get(child.id)!;
      const shouldStretch =
        (align === 'stretch' && !isRigid(ctx, child)) || (isContainerNode(child) && containerHasFrame(child));
      const childW = shouldStretch ? stretchW : cs.w;
      let cx = shouldStretch ? frameCentered(stretchW) : blockX + (widest - childW) / 2;
      if (!shouldStretch) {
        if (align === 'end') cx = innerRect.x + innerRect.w - childW;
        else if (align === 'start') cx = innerRect.x;
      }
      placeNode(ctx, out, child, cx, cy, childW, cs.h, node.id, depth + 1);
      cy += cs.h + (gaps[i] ?? 0);
    }
  } else {
    // grid
    const gap = ctx.gridGap(node);
    const cols = Math.min(node.columns ?? 2, node.children.length);
    const colWidths = intrinsic.gridColWidths!;
    const rowHeights = intrinsic.gridRowHeights!;
    const totalGridW = colWidths.reduce((a, b) => a + b, 0) + gap.col * Math.max(0, cols - 1);
    const startX = frameCentered(totalGridW);

    // Compute cumulative track offsets
    const colX: number[] = [];
    let ax = startX;
    for (let c = 0; c < cols; c++) {
      colX.push(ax);
      ax += colWidths[c] + gap.col;
    }
    const rowY: number[] = [];
    let ay = innerRect.y;
    for (let r = 0; r < rowHeights.length; r++) {
      rowY.push(ay);
      ay += rowHeights[r] + gap.row;
    }

    for (let r = 0; r < rowHeights.length; r++) {
      const rowChildren = node.children.slice(r * cols, r * cols + cols);
      const rb = bandsOfChildren(ctx.sizes, rowChildren, align);
      rowChildren.forEach((child, c) => {
        const cs = ctx.sizes.get(child.id)!;
        const cellW = colWidths[c];
        // Titled cards fill their column, so cards stacked in one grid column share a width.
        const titled = !isContainerNode(child) && Boolean(cs.titled && cs.bands);
        const stretchW = (align === 'stretch' && !isRigid(ctx, child)) || isContainerNode(child) || titled;
        const cw = stretchW ? cellW : cs.w;
        const v = placeInRowBand(ctx, child, c, align, rb, rowY[r], rowHeights[r], true);
        placeNode(ctx, out, child, colX[c] + (cellW - cw) / 2, v.y, cw, v.h, node.id, depth + 1, v.bands);
      });
    }
  }
}
