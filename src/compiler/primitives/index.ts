/**
 * Primitive registry: every leaf kind of the FigureSpec schema maps to one PrimitiveDef that measures
 * its intrinsic size (layout), places its port-attachment box (anchorRect) and draws it (SVG emit).
 * layout.ts and svg-emit.ts dispatch through this map; adding a leaf kind means adding its schema
 * entry and one file here.
 */

import type { FigureSpec, LeafNode } from '../../spec/schema.js';
import type { Bands } from '../layout/containers.js';
import { provenanceAttrs } from '../emit/common.js';
import type { Side } from '../edge-geometry.js';
import type { ArrowMarkerFactory } from '../emit/edges.js';
import type { ComputedTextBlock, Rect, SolvedLayout, SolvedNode } from '../layout.js';
import type { Palette } from '../palettes.js';
import type { EmitSvgOptions } from '../svg-emit.js';
import { assetPrimitive } from './asset.js';
import type { BandHint } from './card.js';
import { cellsPrimitive } from './cells.js';
import { chartMiniPrimitive } from './chart_mini.js';
import { codePrimitive } from './code.js';
import { densityPrimitive } from './density.js';
import { equationPrimitive } from './equation.js';
import { flowFieldPrimitive } from './flow_field.js';
import { graphPrimitive } from './graph.js';
import { ioPrimitive } from './io.js';
import { matrixPrimitive } from './matrix.js';
import { modulePrimitive } from './module.js';
import { notePrimitive } from './note.js';
import { opPrimitive } from './op.js';
import { defaultAnchorRect } from './shared.js';
import { symbolPrimitive } from './symbol.js';
import { tensorPrimitive } from './tensor.js';
import { textPrimitive } from './text.js';
import { tokenSeqPrimitive } from './token_seq.js';
import { trajectoryPrimitive } from './trajectory.js';
import { trapezoidPrimitive } from './trapezoid.js';
import { volume3dPrimitive } from './volume3d.js';

export type LeafKind = LeafNode['kind'];
export type LeafOf<K extends LeafKind> = Extract<LeafNode, { kind: K }>;
export type LayoutScale = SolvedLayout['scale'];

/** Size a node needs before stretching, with the text blocks measured for it. */
export interface IntrinsicSize {
  w: number;
  h: number;
  headerH: number;
  labelBlock?: ComputedTextBlock;
  sublabelBlock?: ComputedTextBlock;
  extraLinesBlock?: ComputedTextBlock;
  gridColWidths?: number[];
  gridRowHeights?: number[];
  /** A container's content height inside its header and padding. */
  bodyH?: number;
  /**
   * Vertical bands of the leaf: the space above its visible ink (title, chip, tab), the ink itself,
   * and the space below it (ticks, caption). Rows align leaves on their ink midline; a leaf without
   * bands is all ink.
   */
  bands?: Bands;
  /** The leaf has a title band; titled leaves of one row share a title baseline (see rowBands). */
  titled?: boolean;
  /** A titled card drawn in a frame (its frame, not its graphic, is its ink). */
  framed?: boolean;
  /** Fixed-size leaf (an op circle): parents center it instead of stretching it. */
  rigid?: boolean;
}

/** What a primitive's measure step may read: the figure density and the solved font scale. */
export interface MeasureContext {
  density: FigureSpec['meta']['density'];
  scale: LayoutScale;
  /** Width the parent will place the leaf at, when it widens it (a grid column, parallel rows). */
  width?: number;
}

/** What a primitive's emit step may read or append to. */
export interface EmitContext {
  palette: Palette;
  scale: LayoutScale;
  density: FigureSpec['meta']['density'];
  /** The figure's `<defs>`: primitives append clip paths here, in emission order. */
  defs: string[];
  /** Arrowhead markers, defined in `defs` on first use. */
  ensureArrowMarker: ArrowMarkerFactory;
  opts?: EmitSvgOptions;
}

/** What a primitive's anchor step may read: the measure context, the leaf's size and its row bands. */
export interface AnchorContext extends MeasureContext {
  intrinsic: IntrinsicSize;
  bands?: BandHint;
}

/** What a primitive's band-text step may read: the measure context and the leaf's row bands. */
export interface BandTextContext extends MeasureContext {
  bands?: BandHint;
}

export interface PrimitiveDef<K extends LeafKind> {
  kind: K;
  /** Intrinsic size and measured text blocks of the leaf. */
  measure(leaf: LeafOf<K>, ctx: MeasureContext): IntrinsicSize;
  /**
   * The visible ink of the leaf's primary graphic in its placed rect (frame, polygon, plot area,
   * token strip...), never its own title, caption or tick text. Edges attach to it. Defaults to the
   * rect itself, inset slightly for frameless leaves (defaultAnchorRect).
   */
  anchorRect?(leaf: LeafOf<K>, rect: Rect, ctx: AnchorContext): Rect;
  /**
   * Boxes of everything the leaf draws in its rect outside its anchor rect (a badge tab, a title, a
   * caption). A connector may attach on a side whose band holds them as long as its approach passes
   * clear of these boxes. Without it the whole band beside the anchor rect counts as text.
   */
  bandText?(leaf: LeafOf<K>, rect: Rect, ctx: BandTextContext): Rect[];
  /**
   * For a leaf whose ink does not fill its anchor rect (a frameless plot): the distance from the
   * anchor's `side` inward to the first drawn ink on the line across that side at `at` (a y on the
   * left or right side, an x on the top or bottom one); 0 where ink lies on the anchor rect, and the
   * anchor's whole extent across that side where nothing is drawn on the line. A connector ending
   * there may run on to the ink. Without it the anchor rect is the ink.
   */
  inkDepth?(leaf: LeafOf<K>, rect: Rect, ctx: BandTextContext, side: Side, at: number): number;
  /** The leaf's SVG markup; the caller wraps it in the node group carrying id and provenance. */
  emit(node: LeafOf<K>, sn: SolvedNode, ctx: EmitContext): string;
}

const PRIMITIVES: { readonly [K in LeafKind]: PrimitiveDef<K> } = {
  module: modulePrimitive,
  io: ioPrimitive,
  op: opPrimitive,
  tensor: tensorPrimitive,
  matrix: matrixPrimitive,
  code: codePrimitive,
  chart_mini: chartMiniPrimitive,
  asset: assetPrimitive,
  text: textPrimitive,
  cells: cellsPrimitive,
  note: notePrimitive,
  trapezoid: trapezoidPrimitive,
  volume3d: volume3dPrimitive,
  graph: graphPrimitive,
  flow_field: flowFieldPrimitive,
  token_seq: tokenSeqPrimitive,
  trajectory: trajectoryPrimitive,
  density: densityPrimitive,
  equation: equationPrimitive,
  symbol: symbolPrimitive,
};

/**
 * A primitive of any kind, as the dispatcher sees it: the registry guarantees each def only ever
 * receives leaves of its own kind (method parameters are checked bivariantly, so every
 * PrimitiveDef<K> is one of these).
 */
interface AnyPrimitiveDef {
  kind: LeafKind;
  measure(leaf: LeafNode, ctx: MeasureContext): IntrinsicSize;
  anchorRect?(leaf: LeafNode, rect: Rect, ctx: AnchorContext): Rect;
  bandText?(leaf: LeafNode, rect: Rect, ctx: BandTextContext): Rect[];
  inkDepth?(leaf: LeafNode, rect: Rect, ctx: BandTextContext, side: Side, at: number): number;
  emit(node: LeafNode, sn: SolvedNode, ctx: EmitContext): string;
}

function primitiveFor(kind: LeafKind): AnyPrimitiveDef {
  return PRIMITIVES[kind];
}

export function measureLeaf(leaf: LeafNode, ctx: MeasureContext): IntrinsicSize {
  return primitiveFor(leaf.kind).measure(leaf, ctx);
}

export function leafAnchorRect(leaf: LeafNode, rect: Rect, ctx: AnchorContext): Rect {
  const def = primitiveFor(leaf.kind);
  return def.anchorRect ? def.anchorRect(leaf, rect, ctx) : defaultAnchorRect(leaf, rect);
}

/** What a placed leaf draws outside its anchor rect, or null when its primitive does not say (see PrimitiveDef.bandText). */
export function leafBandText(leaf: LeafNode, rect: Rect, ctx: BandTextContext): Rect[] | null {
  const def = primitiveFor(leaf.kind);
  return def.bandText ? def.bandText(leaf, rect, ctx) : null;
}

/**
 * How far inside a placed leaf's anchor rect its ink starts on the line across `side` at `at`, or
 * null when its primitive does not say (see PrimitiveDef.inkDepth): then the anchor rect is the ink.
 */
export function leafInkDepth(leaf: LeafNode, rect: Rect, ctx: BandTextContext, side: Side, at: number): number | null {
  const def = primitiveFor(leaf.kind);
  if (!def.inkDepth) return null;
  const d = def.inkDepth(leaf, rect, ctx, side, at);
  return Number.isFinite(d) ? Math.max(0, d) : 0;
}

/**
 * A leaf's markup wrapped in its node group (detail-level class, kind, id, provenance attributes,
 * and `data-a2f-ink`: the leaf's anchor rect, the visible ink of its primary graphic).
 */
export function emitLeaf(node: LeafNode, sn: SolvedNode, ctx: EmitContext, dCls: string): string {
  const inner = primitiveFor(node.kind).emit(node, sn, ctx);
  const ar = sn.anchorRect;
  const ink = `${ar.x.toFixed(1)} ${ar.y.toFixed(1)} ${ar.w.toFixed(1)} ${ar.h.toFixed(1)}`;
  return `<g class="a2f-node ${dCls}" data-a2f-kind="${node.kind}" ${provenanceAttrs(node)} data-a2f-ink="${ink}">${inner}</g>`;
}
