import { z } from 'zod';
import { FONT_PROFILE_IDS } from '../compiler/fonts.js';

/**
 * FigureSpec — Coordinate-free, evidence-grounded intermediate representation.
 *
 * Strictly forbids raw coordinate keys (`x`, `y`, `width`, `height`, `cx`, `cy`, `points`)
 * via `.strict()` schemas so the LLM declares semantic structure and layout relations,
 * while the deterministic compiler solves all absolute positions and orthogonal paths.
 */

export const DetailLevelSchema = z.enum(['L1', 'L2', 'L3']);
export type DetailLevel = z.infer<typeof DetailLevelSchema>;

export const SemanticRoleSchema = z.enum([
  'primary',
  'trainable',
  'frozen',
  'aux',
  'accent',
  'neutral',
  'muted',
  'highlight',
  'danger',
]);

export const PaletteNameSchema = z.enum(['warm_diagram', 'semantic', 'nmi_pastel', 'austere', 'showlab']);
export const VenuePresetSchema = z.enum([
  'neurips',
  'icml',
  'cvpr',
  'aaai',
  'nature_1col',
  'nature_2col',
  'slides_16_9',
]);
/** Typeface of every label (compiler/fonts.ts): Carlito (Calibri metrics), Times or Helvetica/Arial metrics. */
export const FontProfileSchema = z.enum(FONT_PROFILE_IDS);
const HexColorSchema = z.string().regex(/^#[0-9a-fA-F]{3}([0-9a-fA-F]{3})?$/, 'Color must be a hex string like #0F4D92');
export const CustomPaletteSchema = z
  .object({
    primary: HexColorSchema.optional(),
    trainable: HexColorSchema.optional(),
    frozen: HexColorSchema.optional(),
    aux: HexColorSchema.optional(),
    accent: HexColorSchema.optional(),
    highlight: HexColorSchema.optional(),
    danger: HexColorSchema.optional(),
    ink: HexColorSchema.optional(),
    background: HexColorSchema.optional(),
  })
  .strict();

export const MicroIconSchema = z.enum(['frozen', 'flame', 'lock', 'eye', 'robot', 'camera', 'db', 'chip']);
export type MicroIcon = z.infer<typeof MicroIconSchema>;

export const DensityPresetSchema = z.enum(['compact', 'balanced', 'detailed']);
export const GapTokenSchema = z.enum(['xs', 'sm', 'md', 'lg']);
export const AlignTokenSchema = z.enum(['start', 'center', 'end', 'stretch']);
export const PortSideSchema = z.enum(['auto', 'left', 'right', 'top', 'bottom']);
export const EdgeKindSchema = z.enum(['flow', 'residual', 'cond', 'loss', 'control', 'dashed', 'stopgrad', 'ema', 'loop']);

export const ProvenanceSchema = z
  .object({
    status: z.enum(['explicit', 'derived', 'missing']).default('explicit'),
    evidenceIds: z.array(z.string().min(1)).optional(),
    section: z.string().optional(),
    quote: z.string().optional(),
  })
  .strict();

export type Provenance = z.infer<typeof ProvenanceSchema>;

export const EvidenceUnitSchema = z
  .object({
    id: z.string().min(1),
    kind: z.enum(['sentence', 'equation', 'caption', 'table', 'section']).default('sentence'),
    section: z.string().optional(),
    text: z.string().min(1),
  })
  .strict();

export type EvidenceUnit = z.infer<typeof EvidenceUnitSchema>;

const NodeCommonFields = {
  id: z.string().regex(/^[A-Za-z][A-Za-z0-9_.-]*$/, 'Node id must start with a letter and use [A-Za-z0-9_.-]'),
  role: SemanticRoleSchema.optional(),
  icon: MicroIconSchema.optional(),
  detailLevel: DetailLevelSchema.optional(),
  provenance: ProvenanceSchema.optional(),
};

export const LeafNodeSchema = z.discriminatedUnion('kind', [
  z
    .object({
      ...NodeCommonFields,
      kind: z.literal('module'),
      label: z.string().min(1),
      sublabel: z.string().optional(),
      badge: z.string().optional(),
      emphasis: z.enum(['normal', 'hero', 'solid', 'muted']).optional(),
      accentBar: z.boolean().optional(),
      lines: z.array(z.string()).optional(),
    })
    .strict(),

  z
    .object({
      ...NodeCommonFields,
      kind: z.literal('io'),
      label: z.string().min(1),
      sublabel: z.string().optional(),
      badge: z.string().optional(),
      dashed: z.boolean().optional(),
    })
    .strict(),

  z
    .object({
      ...NodeCommonFields,
      kind: z.literal('op'),
      symbol: z.string().min(1),
      label: z.string().optional(),
      shape: z.enum(['circle', 'pill']).optional(),
    })
    .strict(),

  z
    .object({
      ...NodeCommonFields,
      kind: z.literal('tensor'),
      label: z.string().min(1),
      sublabel: z.string().optional(),
      shape: z.enum(['patches', 'tokens', 'slices']).default('patches'),
      rows: z.number().int().min(1).max(8).optional(),
      cols: z.number().int().min(1).max(8).optional(),
      count: z.number().int().min(2).max(8).optional(),
    })
    .strict(),

  z
    .object({
      ...NodeCommonFields,
      kind: z.literal('matrix'),
      label: z.string().min(1),
      sublabel: z.string().optional(),
      rows: z.number().int().min(2).max(8).default(4),
      cols: z.number().int().min(2).max(8).default(4),
      pattern: z.enum(['dense', 'causal', 'diag', 'sparse']).default('dense'),
      frameless: z.boolean().optional(),
    })
    .strict(),

  z
    .object({
      ...NodeCommonFields,
      kind: z.literal('code'),
      title: z.string().optional(),
      badge: z.string().optional(),
      lines: z.array(z.string()).min(1).max(12),
    })
    .strict(),

  z
    .object({
      ...NodeCommonFields,
      kind: z.literal('chart_mini'),
      label: z.string().min(1),
      sublabel: z.string().optional(),
      chartType: z.enum(['bar', 'line', 'flow']).default('bar'),
      values: z.array(z.number()).min(2).max(10).optional(),
      highlightIndex: z.number().int().min(0).optional(),
      frameless: z.boolean().optional(),
    })
    .strict(),

  z
    .object({
      ...NodeCommonFields,
      kind: z.literal('asset'),
      label: z.string().min(1),
      sublabel: z.string().optional(),
      src: z.string().optional(),
      prompt: z.string().optional(),
      aspect: z.enum(['1:1', '4:3', '3:2', '16:9', '3:4']).default('4:3'),
      transparent: z.boolean().optional(),
      /** Image width: sm / md / lg, or `fit` to grow the image to about 60% of its row's height. */
      size: z.enum(['sm', 'md', 'lg', 'fit']).default('md'),
      /** `contain` (default) shows the whole image at the declared aspect; `cover` fills the card and crops. */
      fit: z.enum(['contain', 'cover']).optional(),
      badge: z.string().optional(),
    })
    .strict(),

  z
    .object({
      ...NodeCommonFields,
      kind: z.literal('note'),
      label: z.string().min(1),
      items: z.array(z.string()).optional(),
      style: z.enum(['callout', 'checklist', 'tag']).default('callout'),
    })
    .strict(),

  // ── Rich visual-structural primitives (beyond plain text rectangles) ──

  z
    .object({
      ...NodeCommonFields,
      kind: z.literal('trapezoid'),
      label: z.string().min(1),
      sublabel: z.string().optional(),
      badge: z.string().optional(),
      dir: z.enum(['compress', 'expand']).default('compress'),
      layers: z.number().int().min(1).max(4).default(3),
      variant: z.enum(['stacked', 'funnel']).default('stacked'),
      emphasis: z.enum(['normal', 'solid']).optional(),
    })
    .strict(),

  z
    .object({
      ...NodeCommonFields,
      kind: z.literal('volume3d'),
      label: z.string().min(1),
      sublabel: z.string().optional(),
      style: z.enum(['cube', 'pyramid', 'filmstrip']).default('cube'),
      /** Levels of a pyramid (3 when absent) or frames of a film strip (4 when absent). */
      count: z.number().int().min(2).max(5).optional(),
    })
    .strict(),

  z
    .object({
      ...NodeCommonFields,
      kind: z.literal('graph'),
      label: z.string().min(1),
      sublabel: z.string().optional(),
      badge: z.string().optional(),
      style: z.enum(['gnn', 'mlp', 'molecule']).default('gnn'),
      frameless: z.boolean().optional(),
    })
    .strict(),

  z
    .object({
      ...NodeCommonFields,
      kind: z.literal('flow_field'),
      label: z.string().min(1),
      sublabel: z.string().optional(),
      badge: z.string().optional(),
      style: z.enum(['ode', 'meanflow', 'consistency', 'denoise']).default('ode'),
      leftTag: z.string().optional(),
      rightTag: z.string().optional(),
      midTags: z.array(z.string()).max(3).optional(),
      /** Label of the tangent velocity arrow (ode and meanflow styles); '' hides it. */
      vectorLabel: z.string().optional(),
      /** Label of the average-velocity chord (meanflow style); '' hides it. */
      chordLabel: z.string().optional(),
      frameless: z.boolean().optional(),
    })
    .strict(),

  z
    .object({
      ...NodeCommonFields,
      kind: z.literal('token_seq'),
      label: z.string().min(1),
      sublabel: z.string().optional(),
      groups: z
        .array(
          z
            .object({
              count: z.number().int().min(1).max(6),
              role: SemanticRoleSchema,
              tag: z.string().optional(),
            })
            .strict(),
        )
        .min(1)
        .max(4),
      attentionArcs: z.boolean().default(true),
      frameless: z.boolean().optional(),
    })
    .strict(),

  z
    .object({
      ...NodeCommonFields,
      kind: z.literal('trajectory'),
      label: z.string().min(1),
      sublabel: z.string().optional(),
      badge: z.string().optional(),
      /** Waypoints of a single trajectory (5 when absent). */
      waypoints: z.number().int().min(3).max(8).optional(),
      ribbon: z.boolean().default(true),
      variant: z.enum(['single', 'teacher_student', 'meanflow_chord']).default('single'),
      frameless: z.boolean().optional(),
    })
    .strict(),

  z
    .object({
      ...NodeCommonFields,
      kind: z.literal('density'),
      label: z.string().min(1),
      sublabel: z.string().optional(),
      modes: z.union([z.literal(1), z.literal(2)]).default(2),
      frameless: z.boolean().optional(),
    })
    .strict(),

  z
    .object({
      ...NodeCommonFields,
      kind: z.literal('equation'),
      title: z.string().optional(),
      badge: z.string().optional(),
      lines: z.array(z.string().min(1)).min(1).max(6),
      frameless: z.boolean().optional(),
    })
    .strict(),

  // ── Escape hatch: an external SVG drawing inlined as sanitized vector markup ──

  z
    .object({
      ...NodeCommonFields,
      kind: z.literal('symbol'),
      src: z.string().min(1),
      label: z.string().optional(),
      sublabel: z.string().optional(),
      size: z.enum(['sm', 'md', 'lg']).default('md'),
    })
    .strict(),
]);

export type LeafNode = z.infer<typeof LeafNodeSchema>;

export const CONTAINER_KINDS = ['panel', 'row', 'col', 'grid', 'stack'] as const;
export type ContainerKind = (typeof CONTAINER_KINDS)[number];

export type ContainerNode = {
  id: string;
  kind: ContainerKind;
  title?: string;
  subtitle?: string;
  badge?: string;
  stepTag?: string;
  layout?: 'row' | 'col' | 'grid';
  columns?: number;
  gap?: z.infer<typeof GapTokenSchema>;
  align?: z.infer<typeof AlignTokenSchema>;
  frame?: 'card' | 'dashed' | 'tinted' | 'none';
  divider?: 'none' | 'dashed';
  repeat?: string;
  role?: z.infer<typeof SemanticRoleSchema>;
  detailLevel?: DetailLevel;
  provenance?: Provenance;
  children: LayoutNode[];
};

export type LayoutNode = LeafNode | ContainerNode;

/**
 * Fields every container accepts. A container draws no icon (micro-icons belong to leaves), and
 * `layout` / `columns` / `divider` exist only on the kinds whose geometry reads them.
 */
const ContainerBaseFields = {
  id: NodeCommonFields.id,
  role: NodeCommonFields.role,
  detailLevel: NodeCommonFields.detailLevel,
  provenance: NodeCommonFields.provenance,
  title: z.string().optional(),
  subtitle: z.string().optional(),
  badge: z.string().optional(),
  stepTag: z.string().optional(),
  gap: GapTokenSchema.optional(),
  align: AlignTokenSchema.optional(),
  frame: z.enum(['card', 'dashed', 'tinted', 'none']).optional(),
  repeat: z.string().optional(),
};
const DividerSchema = z.enum(['none', 'dashed']);
const GridColumnsSchema = z.number().int().min(1).max(6);

/**
 * The five container kinds as strict objects over a given child-node schema (the compiled tree
 * uses LayoutNodeSchema; the authoring language also allows component instances).
 */
export function containerSchemas<C extends z.ZodType, X extends z.ZodRawShape>(children: C, extra: X) {
  const kids = z.array(children).min(1);
  return [
    z
      .object({
        ...ContainerBaseFields,
        ...extra,
        kind: z.literal('panel'),
        layout: z.enum(['row', 'col', 'grid']).optional(),
        columns: GridColumnsSchema.optional(),
        divider: DividerSchema.optional(),
        children: kids,
      })
      .strict(),
    z
      .object({ ...ContainerBaseFields, ...extra, kind: z.literal('row'), divider: DividerSchema.optional(), children: kids })
      .strict(),
    z
      .object({ ...ContainerBaseFields, ...extra, kind: z.literal('col'), divider: DividerSchema.optional(), children: kids })
      .strict(),
    z
      .object({ ...ContainerBaseFields, ...extra, kind: z.literal('grid'), columns: GridColumnsSchema.optional(), children: kids })
      .strict(),
    z
      .object({
        ...ContainerBaseFields,
        ...extra,
        kind: z.literal('stack'),
        layout: z.enum(['row', 'col']).optional(),
        divider: DividerSchema.optional(),
        children: kids,
      })
      .strict(),
  ] as const;
}

const ContainerNodeSchemas = containerSchemas(
  z.lazy((): z.ZodType<LayoutNode, unknown> => LayoutNodeSchema),
  {},
);

/**
 * Every node kind in one union discriminated by `kind`, so an error inside any node is reported
 * at its own path (a plain union would collapse it into "Invalid input" at the root).
 */
const LAYOUT_NODE_OPTIONS = [...LeafNodeSchema.options, ...ContainerNodeSchemas] as const;

export const LayoutNodeSchema: z.ZodType<LayoutNode, unknown> = z.discriminatedUnion('kind', LAYOUT_NODE_OPTIONS);

/** The object schema of every node kind, leaves first, in schema order (for references and lints). */
export function layoutNodeOptions(): readonly z.ZodObject[] {
  return LAYOUT_NODE_OPTIONS;
}

export const EdgeSpecSchema = z
  .object({
    id: z.string().optional(),
    from: z.string().min(1),
    to: z.string().min(1),
    label: z.string().optional(),
    kind: EdgeKindSchema.default('flow'),
    fromSide: PortSideSchema.default('auto'),
    toSide: PortSideSchema.default('auto'),
    bidirectional: z.boolean().optional(),
    detailLevel: DetailLevelSchema.optional(),
    provenance: ProvenanceSchema.optional(),
  })
  .strict();

export type EdgeSpec = z.infer<typeof EdgeSpecSchema>;

export const LegendItemSchema = z
  .object({
    label: z.string().min(1),
    role: SemanticRoleSchema.optional(),
    edgeKind: EdgeKindSchema.optional(),
  })
  .strict();

export const FigureSpecSchema = z
  .object({
    version: z.literal('1.0').default('1.0'),
    meta: z
      .object({
        title: z.string().optional(),
        claim: z.string().min(1),
        caption: z.string().optional(),
        targetWidthMm: z.number().min(50).max(260).default(174),
        venue: VenuePresetSchema.optional(),
        density: DensityPresetSchema.default('balanced'),
        palette: PaletteNameSchema.default('showlab'),
        customPalette: CustomPaletteSchema.optional(),
        font: FontProfileSchema.default('carlito'),
        direction: z.enum(['LR', 'TB']).default('LR'),
        negativePaths: z.array(z.string()).optional(),
      })
      .strict(),
    evidence: z.array(EvidenceUnitSchema).optional(),
    root: LayoutNodeSchema,
    edges: z.array(EdgeSpecSchema).default([]),
    /** Legend entries, or `"auto"` to list the roles and edge kinds the figure uses. */
    legend: z.union([z.literal('auto'), z.array(LegendItemSchema)]).optional(),
    constraints: z
      .object({
        minFontPt: z.number().min(5).max(14).default(7),
        forbidOverlap: z.boolean().default(true),
        orthogonalOnly: z.boolean().default(true),
        maxLeafNodes: z.number().int().min(2).max(60).optional(),
      })
      .strict()
      .optional(),
  })
  .strict();

export type FigureSpec = z.infer<typeof FigureSpecSchema>;

export function isContainerNode(node: LayoutNode): node is ContainerNode {
  return (CONTAINER_KINDS as readonly string[]).includes(node.kind);
}
