/**
 * Public report types of the SVG auditor and the context every check receives.
 */
import type { Scene, SceneNode, SceneContainer, SceneText } from './svg-scene.js';
import type { Box } from './svg-geometry.js';

export interface AuditOptions {
  /** Printed width in mm. When omitted, the root element's physical width is used, else 174 mm. */
  targetWidthMm?: number;
  minFontPt?: number;
  /** How far (root user units) an arrow tip may stop from the painted ink of its endpoint. */
  endpointTolerancePx?: number;
  overlapTolerancePx?: number;
  alignmentBandPx?: number;
  alignmentTolerancePx?: number;
  runDensityScreen?: boolean;
}

export type AuditCode =
  // input
  | 'not_svg'
  | 'invalid_canvas'
  | 'nothing_to_audit'
  | 'scene_too_complex'
  // shapes and connectors
  | 'shape_overlap'
  | 'badge_overlap'
  | 'emblem_overlap'
  | 'dangling_endpoint'
  | 'edge_not_drawn'
  | 'endpoint_gap'
  | 'connector_through_shape'
  | 'connector_through_text'
  | 'connector_overlap'
  | 'connector_detour'
  | 'connector_loop'
  | 'connector_crossing'
  | 'non_orthogonal_connector'
  | 'canvas_overflow'
  // edge labels
  | 'label_collision'
  | 'label_on_connector'
  | 'label_on_border'
  // text
  | 'text_overflow'
  | 'text_collision'
  | 'unrendered_markup'
  | 'unresolved_asset'
  | 'missing_glyph'
  | 'small_font'
  // composition and style (soft)
  | 'alignment_error'
  | 'edge_misaligned'
  | 'title_baseline_misaligned'
  | 'legend_missing_entry'
  | 'legend_unused_entry'
  | 'legend_swatch_mismatch'
  | 'legend_ambiguous'
  | 'grayscale_ambiguous'
  | 'ink_annotation_mismatch'
  | 'low_occupancy'
  | 'large_empty_region'
  | 'unbalanced_whitespace'
  | 'tinted_background'
  | 'awkward_aspect_ratio'
  | 'gray_ink'
  | 'bold_overuse';

export interface AuditIssue {
  code: AuditCode;
  severity: 'hard' | 'soft';
  /**
   * The element to fix: a node, container or edge id (`data-a2f-id` / `data-a2f-edge` in
   * Agent2Figure SVGs, the element id or `<tag>_<n>` elsewhere), `legend`, `meta.title`, or
   * `figure` for issues of the whole canvas.
   */
  elementId: string;
  /** Other elements involved (the node an edge crosses, the second of a pair, ...). */
  relatedIds?: string[];
  /** Where the defect is, in SVG user units: [x, y, w, h]. */
  region?: [number, number, number, number];
  message: string;
  patchHint: string;
}

export interface DensityReport {
  occupancy: number;
  largestEmptyFraction: number;
  largestEmptyXPct: [number, number];
  largestEmptyYPct: [number, number];
  tintedBackground: boolean;
  /** Fraction of coarse (24×24) cells of the ink box with almost no ink. */
  blankCellFraction: number;
}

export interface SvgAuditReport {
  passedHard: boolean;
  /** `a2f` when the SVG carries Agent2Figure structure classes, `generic` otherwise. */
  mode: 'a2f' | 'generic';
  canvas: { width: number; height: number };
  /** Printed width the font sizes were evaluated at, and where it came from. */
  print: { widthMm: number; source: 'option' | 'svg' | 'default' };
  counts: {
    shapes: number;
    containers: number;
    connectors: number;
    texts: number;
    labels: number;
    badges: number;
  };
  metrics: {
    perShapeOverlap: number;
    danglingEndpoints: number;
    alignmentErrors: number;
    nonOrthogonalConnectors: number;
    connectorCrossings: number;
    meanStructuralError: number;
    canvasOverflows: number;
    labelCollisions: number;
    /** Fraction of connectors that pass through a shape. */
    connectorsThroughShapes: number;
    /** Connector pairs that share a collinear stretch. */
    connectorOverlaps: number;
    textOverflows: number;
    textCollisions: number;
    /** Smallest printed size of any text run, sub- and superscripts and math included. */
    minEffectiveFontPt: number | null;
    /** Smallest printed size of a sub- or superscript run. */
    minScriptFontPt: number | null;
    aspectRatio: number;
  };
  density?: DensityReport;
  issues: AuditIssue[];
}

export interface CheckContext {
  scene: Scene;
  opts: Required<Pick<AuditOptions, 'minFontPt' | 'endpointTolerancePx' | 'overlapTolerancePx' | 'alignmentBandPx' | 'alignmentTolerancePx'>>;
  widthMm: number;
  ptPerUnit: number;
  /**
   * Scale of the built-in geometric tolerances, in user units per tolerance unit. 1 for
   * Agent2Figure output and px-based SVGs; smaller when one user unit is physically coarse
   * (an Inkscape document in mm), so a 1-unit tolerance never means a whole millimetre.
   */
  u: number;
  issues: AuditIssue[];
  /** Node and container lookup by id. */
  nodeById: Map<string, SceneNode>;
  containerById: Map<string, SceneContainer>;
  /** Geometric parent container of each node and container (null at top level). */
  parentOf: Map<SceneNode | SceneContainer, SceneContainer | null>;
  /** Owner id used in issues for a text. */
  ownerOf: (t: SceneText) => string;
  push: (issue: AuditIssue) => void;
}

export function region(b: Box | null | undefined): [number, number, number, number] | undefined {
  if (!b) return undefined;
  const r = (v: number) => Math.round(v * 10) / 10;
  return [r(b.x), r(b.y), r(b.w), r(b.h)];
}

export function snippet(s: string, n = 40): string {
  const t = s.replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
}
