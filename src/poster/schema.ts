import { z } from 'zod';
import { FONT_PROFILE_IDS } from '../compiler/fonts.js';

/**
 * PosterSpec: a page of fixed size filled by rows and columns of text, figures and tables. Like a
 * FigureSpec it holds no coordinates: widths come from column weights, heights from the content,
 * and figures take up the slack so that the page is exactly full.
 */

const Hex = z.string().regex(/^#[0-9A-Fa-f]{6}$/, 'expected a #RRGGBB color');
/** A name from `colors`, or a hex value. */
const ColorRef = z.string().min(1);
const Mm = z.number().min(0).max(3000);

const common = {
  id: z.string().min(1).optional(),
  /** Exact height, instead of the one the content and the page decide. */
  heightMm: Mm.optional(),
};

const textual = {
  /** A name from `type`. */
  style: z.string().min(1).optional(),
  color: ColorRef.optional(),
  /** Color of `**bold**` spans (default: the text's own). */
  strongColor: ColorRef.optional(),
};

const TextNode = z
  .object({
    ...common,
    ...textual,
    kind: z.literal('text'),
    /** Paragraph text: `$math$`, `**bold**`, `==highlight==`, `{color|text}`, and "\n" for a forced break. */
    text: z.string().min(1),
    align: z.enum(['left', 'center', 'right']).default('left'),
  })
  .strict();

const HeadingNode = z
  .object({
    ...common,
    kind: z.literal('heading'),
    text: z.string().min(1),
    /** Section number, drawn in a disc before the text. */
    number: z.string().min(1).max(2).optional(),
    style: z.string().min(1).optional(),
    color: ColorRef.optional(),
    discColor: ColorRef.optional(),
    /** Color of the line under the heading. */
    rule: ColorRef.optional(),
  })
  .strict();

const BulletsNode = z
  .object({
    ...common,
    ...textual,
    kind: z.literal('bullets'),
    items: z.array(z.string().min(1)).min(1).max(8),
    marker: z.enum(['square', 'dash', 'number']).default('square'),
    markerColor: ColorRef.optional(),
  })
  .strict();

const FigureNode = z
  .object({
    ...common,
    kind: z.literal('figure'),
    /** An SVG, PDF, PNG, JPEG or WebP file, or a FigureSpec (.json) compiled in place. */
    src: z.string().min(1),
    /** Part of the source to show, as fractions of its width and height: [left, top, right, bottom]. */
    crop: z.tuple([z.number().min(0).max(1), z.number().min(0).max(1), z.number().min(0).max(1), z.number().min(0).max(1)]).optional(),
    caption: z.string().min(1).optional(),
    captionStyle: z.string().min(1).optional(),
    captionColor: ColorRef.optional(),
    captionAlign: z.enum(['left', 'center', 'right']).optional(),
    /** Smallest size the page may shrink it to, as a fraction of its full size. */
    minScale: z.number().min(0.2).max(1).default(0.75),
    maxHeightMm: z.number().min(5).max(3000).optional(),
    align: z.enum(['left', 'center', 'right']).default('center'),
    /** Mat behind the drawing, for a figure with a white ground on a colored block. */
    mat: ColorRef.optional(),
    matPadMm: Mm.optional(),
    /** Shown for its overall look (a wall of examples): its labels need not be readable. */
    thumbnail: z.boolean().default(false),
  })
  .strict();

const TableNode = z
  .object({
    ...common,
    ...textual,
    kind: z.literal('table'),
    columns: z.array(z.string()).min(2).max(10),
    rows: z.array(z.array(z.string())).min(1).max(20),
    /** Rows (0-based) drawn on the highlight color. */
    highlight: z.array(z.number().int().min(0)).default([]),
    highlightFill: ColorRef.optional(),
    highlightColor: ColorRef.optional(),
    align: z.array(z.enum(['left', 'center', 'right'])).optional(),
    ruleColor: ColorRef.optional(),
    /** Fills behind whole columns (0-based), to set some systems apart. */
    shade: z.array(z.object({ column: z.number().int().min(0), fill: ColorRef }).strict()).optional(),
    /** Labels over spans of columns (0-based, both ends included), above the header row. */
    groups: z.array(z.object({ label: z.string().min(1), from: z.number().int().min(0), to: z.number().int().min(0) }).strict()).optional(),
    /** A hairline between rows. */
    rowLines: z.boolean().default(false),
  })
  .strict();

const BarsNode = z
  .object({
    ...common,
    style: textual.style,
    color: textual.color,
    kind: z.literal('bars'),
    /** One bar per series in every row, in this order. */
    series: z.array(z.object({ name: z.string().min(1), color: ColorRef }).strict()).min(1).max(6),
    rows: z.array(z.object({ label: z.string().min(1), values: z.array(z.number().min(0)), /** Color of this row's bars, to pick one system out. */ color: ColorRef.optional() }).strict()).min(1).max(12),
    /** Series (0-based) whose values are bold: ours, wherever it stands. */
    emphasis: z.number().int().min(0).optional(),
    /** Value at the full width (default: the largest one). Bars always start at zero. */
    max: z.number().positive().optional(),
    decimals: z.number().int().min(0).max(4).default(1),
    /** A reference value marked across all rows. */
    reference: z.object({ value: z.number().positive(), label: z.string().min(1) }).strict().optional(),
    legend: z.boolean().default(true),
  })
  .strict();

const LinesNode = z
  .object({
    ...common,
    style: textual.style,
    color: textual.color,
    kind: z.literal('lines'),
    series: z
      .array(
        z
          .object({
            name: z.string().min(1),
            color: ColorRef,
            /** [x, y] pairs, in the units of the axes. */
            points: z.array(z.tuple([z.number(), z.number()])).min(1).max(400),
            /** Half-width of a band around each point (an error or a spread), one per point. */
            error: z.array(z.number().min(0)).optional(),
            dashed: z.boolean().optional(),
            /** Points only, as in a scatter plot. */
            scatter: z.boolean().optional(),
          })
          .strict(),
      )
      .min(1)
      .max(8),
    xLabel: z.string().min(1).optional(),
    yLabel: z.string().min(1).optional(),
    /** Ends of the axes; the y axis starts at zero only when told to or when the data is near it. */
    xRange: z.tuple([z.number(), z.number()]).optional(),
    yRange: z.tuple([z.number(), z.number()]).optional(),
    logX: z.boolean().default(false),
    /** Named places on the x axis, instead of numbers. */
    xTicks: z.array(z.object({ at: z.number(), label: z.string().min(1) }).strict()).min(1).max(12).optional(),
    /** Height over width of the plot: how far it may be flattened or raised to fill the page. */
    shape: z.tuple([z.number().min(0.15).max(2), z.number().min(0.15).max(2)]).default([0.42, 0.62]),
  })
  .strict();

const QrNode = z
  .object({ ...common, kind: z.literal('qr'), data: z.string().min(1).max(210), sizeMm: z.number().min(20).max(400).default(50), color: ColorRef.optional(), align: z.enum(['left', 'center', 'right']).default('left') })
  .strict();

const RuleNode = z.object({ ...common, kind: z.literal('rule'), color: ColorRef.optional(), thicknessMm: Mm.default(0.8), widthMm: Mm.optional() }).strict();

const LEAVES = [TextNode, HeadingNode, BulletsNode, FigureNode, TableNode, BarsNode, LinesNode, QrNode, RuleNode] as const;
export type PosterLeaf = z.infer<(typeof LEAVES)[number]>;

export interface PosterRow {
  kind: 'row';
  id?: string;
  heightMm?: number;
  gapMm?: number;
  /**
   * Relative widths of the children, or exact ones such as "60mm"; "balance" to pick the split at which they need the same height;
   * or "justify" to give figures of any shape one height, flush with both ends of the row.
   */
  widths?: Array<number | `${number}mm`> | 'balance' | 'justify';
  align?: 'top' | 'middle' | 'bottom';
  children: PosterNode[];
}

export interface PosterCol {
  kind: 'col';
  id?: string;
  heightMm?: number;
  gapMm?: number;
  /** Inner padding: one value, [vertical, horizontal], or [top, right, bottom, left]. */
  padMm?: number | [number, number] | [number, number, number, number];
  fill?: string;
  /** Default text color inside. */
  ink?: string;
  stroke?: string;
  strokeMm?: number;
  dashed?: boolean;
  radiusMm?: number;
  /** A heavy line along one side. */
  bar?: { side: 'top' | 'left' | 'bottom'; color: string; mm: number };
  /** Extends the fill through the page margin on every side that touches it. */
  bleed?: boolean;
  /** Where content sits when the block is taller than it. */
  justify?: 'top' | 'middle' | 'spread';
  children: PosterNode[];
}

export type PosterNode = PosterLeaf | PosterRow | PosterCol;

const Children = z.lazy((): z.ZodType<PosterNode[], unknown> => z.array(PosterNodeSchema).min(1));

const RowNode = z
  .object({
    ...common,
    kind: z.literal('row'),
    gapMm: Mm.optional(),
    widths: z.union([z.array(z.union([z.number().positive(), z.templateLiteral([z.number().positive(), 'mm'])])), z.literal('balance'), z.literal('justify')]).optional(),
    align: z.enum(['top', 'middle', 'bottom']).optional(),
    children: Children,
  })
  .strict();

const ColNode = z
  .object({
    ...common,
    kind: z.literal('col'),
    gapMm: Mm.optional(),
    padMm: z.union([Mm, z.tuple([Mm, Mm]), z.tuple([Mm, Mm, Mm, Mm])]).optional(),
    fill: ColorRef.optional(),
    ink: ColorRef.optional(),
    stroke: ColorRef.optional(),
    strokeMm: Mm.optional(),
    dashed: z.boolean().optional(),
    radiusMm: Mm.optional(),
    bar: z.object({ side: z.enum(['top', 'left', 'bottom']), color: ColorRef, mm: Mm }).strict().optional(),
    bleed: z.boolean().optional(),
    justify: z.enum(['top', 'middle', 'spread']).optional(),
    children: Children,
  })
  .strict();

export const PosterNodeSchema: z.ZodType<PosterNode, unknown> = z.discriminatedUnion('kind', [...LEAVES, RowNode, ColNode]) as never;

const TypeStyle = z
  .object({
    pt: z.number().min(8).max(500),
    bold: z.boolean().optional(),
    italic: z.boolean().optional(),
    lineHeight: z.number().min(0.85).max(2).optional(),
    /** Break lines to even widths (titles), rather than filling each line. */
    balance: z.boolean().optional(),
    /** Largest size the text may grow to, to fill height its column has left over. */
    growTo: z.number().min(8).max(500).optional(),
    /** For big numbers: no room kept below the baseline, where digits have nothing. */
    digits: z.boolean().optional(),
  })
  .strict();
export type PosterTypeStyle = z.infer<typeof TypeStyle>;

/** Printed sizes that read from about two metres at A0. */
export const POSTER_TYPE: Record<string, PosterTypeStyle> = {
  title: { pt: 96, bold: true, lineHeight: 1.05, balance: true },
  authors: { pt: 38, lineHeight: 1.25 },
  heading: { pt: 54, bold: true, lineHeight: 1.08, balance: true },
  lead: { pt: 42, lineHeight: 1.2 },
  body: { pt: 32, lineHeight: 1.28 },
  caption: { pt: 26, lineHeight: 1.22 },
  small: { pt: 24, lineHeight: 1.2 },
};

export const POSTER_COLORS: Record<string, string> = {
  background: '#FFFFFF',
  ink: '#16181D',
  muted: '#4B5563',
  mark: '#FFEFA8',
  accent: '#B3261E',
};

export const PosterSpecSchema = z
  .object({
    kind: z.literal('poster'),
    version: z.literal('1.0').default('1.0'),
    meta: z
      .object({
        title: z.string().min(1),
        claim: z.string().min(1),
        font: z.enum(FONT_PROFILE_IDS).default('carlito'),
      })
      .strict(),
    page: z
      .object({
        widthMm: z.number().min(200).max(2500).default(841),
        heightMm: z.number().min(200).max(2500).default(1189),
        marginMm: z.number().min(0).max(120).default(28),
        gapMm: z.number().min(0).max(120).default(14),
      })
      .strict()
      .default({ widthMm: 841, heightMm: 1189, marginMm: 28, gapMm: 14 }),
    colors: z.record(z.string(), Hex).default({}),
    type: z.record(z.string(), TypeStyle).default({}),
    root: PosterNodeSchema,
  })
  .strict();

export type PosterSpec = z.infer<typeof PosterSpecSchema>;
