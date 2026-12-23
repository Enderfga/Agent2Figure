/**
 * LaTeX export (`a2f compile --tikz`): the figure as a `tikzpicture` whose labels and formulas TeX
 * typesets, ready to `\input` into a paper. Nothing here runs TeX.
 */

import { parseXml } from '../../audit/svg-dom.js';
import { type LegendEntry, resolveLegend } from '../../compiler/emit/legend.js';
import type { CompileResult } from '../../compiler/index.js';
import type { SolvedLayout } from '../../compiler/layout.js';
import { type Palette, getPalette } from '../../compiler/palettes.js';
import { withTypesetting } from '../../compiler/text-measure.js';
import { packageVersion } from '../../version.js';
import { GRAMMAR_VERSION } from './grammar.js';
import { FigureImages, type ImageFile } from './images.js';
import { STYLE_FILE, STYLE_SOURCE, STYLE_VERSION, standaloneSource } from './preamble.js';
import { type SceneText, drawScene } from './scene.js';
import { num } from './tex.js';

export type { ImageFile } from './images.js';
export { STYLE_FILE } from './preamble.js';
export type { SceneText } from './scene.js';

export interface TikzOptions {
  /**
   * What the files are named after (default "figure"): `<prefix>.tikz`, which the standalone document
   * inputs, and the folder `<prefix>-images` beside it.
   */
  prefix?: string;
  /** Files beside the figure (`<prefix>-images/photo.jpg`) that its images must not be named as: they are someone else's. */
  avoid?: readonly string[];
}

export interface TikzExport {
  /** The `tikzpicture` alone, for `\input` in a paper. */
  tikz: string;
  /** A document that holds only the figure. */
  standalone: string;
  /** `a2f-tikz.sty`, the same for every figure. */
  style: string;
  /** Image files the figure uses, by path from the folder of the `tikzpicture`. */
  images: ImageFile[];
  /** Labels and formulas as written, with the widths the compiler gave them. */
  texts: SceneText[];
  /** What is an image instead of TikZ code, or left out. */
  warnings: string[];
}

/**
 * What is wrong with `prefix` as the start of the names of LaTeX files, or null. `\input{…}` and
 * `\includegraphics{…}` take the names as they are: `%` and `#` end or break them, a brace unbalances them,
 * and a double quote stands for one that has no end.
 */
export function tikzPrefixProblem(prefix: string): string | null {
  if (prefix === '' || /[\\/]/.test(prefix)) return `the output prefix is a file name prefix, not a path: "${prefix}"`;
  if (/[%#{}"]/.test(prefix)) return `the output prefix "${prefix}" cannot name LaTeX files: leave out % # { } "`;
  // TeX reads ^^41 as A, and a ~ typed on its command line as a space
  if (/\^\^|~/.test(prefix)) return `the output prefix "${prefix}" cannot name LaTeX files: leave out ^^ and ~`;
  // TeX drops a space at the start and the end of a name, and reads two in a row as one
  if (/^\s|\s$|\s\s|[^\S ]/.test(prefix)) return `the output prefix "${prefix}" cannot name LaTeX files: no space at its start or end, nor two in a row`;
  return null;
}

/** The document that holds only the figure. Not `<prefix>.tex`: TeX would write `<prefix>.pdf`, which `--pdf` writes too. */
export const standaloneName = (prefix: string) => `${prefix}-standalone.tex`;

/** Exports a figure compiled with `interchange: true`. Writes no files: the result holds their contents. */
export function exportTikz(compiled: CompileResult, { prefix = 'figure', avoid = [] }: TikzOptions = {}): TikzExport {
  const problem = tikzPrefixProblem(prefix);
  if (problem) throw new Error(problem);
  // A failed compile is typed apart, but JavaScript callers can pass one
  if ((compiled as { ok: boolean }).ok !== true) throw new Error('exportTikz needs a figure that compiled: this result has errors');
  const { layout, interchangeSvg } = compiled;
  const { font, palette, customPalette } = compiled.spec.meta;
  const imageFolder = `${prefix}-images`;
  if (interchangeSvg === undefined) throw new Error('exportTikz needs a figure compiled with { interchange: true }');
  const { root, byId, error } = parseXml(interchangeSvg);
  if (!root) throw new Error(`the drawing is not readable: ${error}`);
  const unitMm = layout.print.widthMm / layout.width;
  const pxToBp = (unitMm * 72) / 25.4;
  const canvas = { width: layout.width, height: layout.height };
  const images = new FigureImages(root, { folder: imageFolder, canvas, pxToBp, font, avoid });
  const colors = getPalette(palette, customPalette);
  const settings = { profile: font, scriptFloorPx: layout.scale.scriptFloorPx, wrapScale: layout.print.reflow.wrapScale };
  const scene = withTypesetting(settings, () =>
    drawScene(root, {
      byId,
      canvas,
      pxToBp,
      colorNames: paletteNames(colors, PALETTE_COLORS, colors.roles),
      edgeColorNames: paletteNames(colors, EDGE_COLORS, {}),
      boxes: new Map([...layout.nodes].map(([id, n]) => [id, n.anchorRect])),
      legend: resolveLegend(compiled.spec).filter((e) => e.role ?? e.edgeKind).map((e) => ({ nodes: e.role ? drawnIn(layout, e.role) : [], edgeKind: e.role ? undefined : e.edgeKind })),
      images,
    }),
  );
  const options = [
    `a2f figure=${num(unitMm, 6)}`,
    `a2f font=${font}`,
    `a2f script min=${num(layout.scale.scriptFloorPx * pxToBp)}`,
    `a2f min size=${num(layout.print.minFontPt)}`,
    ...scene.styles,
  ];
  const tikz = [
    `% Written by Agent2Figure ${packageVersion()} (TikZ export ${GRAMMAR_VERSION}). Prints ${num(layout.print.widthMm)} mm wide.`,
    `% Needs \\usepackage{a2f-tikz} in the preamble (${STYLE_FILE}, written beside this file).`,
    ...(images.files.length > 0 ? [`% Needs the folder ${imageFolder}/ beside this file. LaTeX before October 2020 looks only in \\graphicspath.`] : []),
    // The next export removes these, and only these, once it no longer needs them
    ...images.files.map((f) => `${WROTE_IMAGE}${f.path}`),
    `\\atfrequire{${STYLE_VERSION}}%`,
    '\\begin{tikzpicture}[',
    ...options.map((o) => `  ${o},`),
    ']',
    ...scene.definitions.map((d) => `  ${d}`),
    `  \\useasboundingbox (0,0) rectangle (${num(layout.width)},${num(layout.height)});`,
    ...scene.body,
    '\\end{tikzpicture}%',
    '',
  ].join('\n');
  return {
    tikz,
    standalone: standaloneSource(`${prefix}.tikz`),
    style: STYLE_SOURCE,
    images: images.files,
    texts: scene.texts,
    warnings: scene.problems,
  };
}

/** Starts a header line of `<prefix>.tikz` naming an image the export wrote. */
export const WROTE_IMAGE = '% Wrote the image ';

/** The nodes a legend entry for `role` describes, as its swatch does: containers only where no leaf has the role. */
function drawnIn(layout: SolvedLayout, role: LegendEntry['role']): string[] {
  const all = [...layout.nodes.values()].filter((n) => n.node.role === role);
  const leaves = all.filter((n) => !n.isContainer);
  return (leaves.length > 0 ? leaves : all).map((n) => n.id);
}

const capital = (s: string) => s[0].toUpperCase() + s.slice(1);

const EDGE_COLORS = ['edgeDefault', 'edgeCond', 'edgeResidual', 'edgeLoss', 'edgeControl'] as const;
const PALETTE_COLORS = ['ink', 'subInk', 'panelFill', 'panelStroke', 'panelHeaderFill', ...EDGE_COLORS, 'background'] as const;

/** Readable names for the colors a palette defines; the first of `keys`, then the first role, that has a color names it. */
function paletteNames(palette: Palette, keys: readonly (typeof PALETTE_COLORS)[number][], roles: Partial<Palette['roles']>): Map<string, string> {
  const names = new Map<string, string>();
  const add = (hex: string | undefined, name: string) => {
    if (hex && /^#[0-9a-f]{6}$/i.test(hex) && !names.has(hex.toUpperCase())) names.set(hex.toUpperCase(), name);
  };
  for (const k of keys) add(palette[k], `a2f${capital(k)}`);
  for (const [role, s] of Object.entries(roles)) {
    for (const k of ['fill', 'fillEnd', 'stroke', 'text', 'subtext', 'badgeFill', 'badgeText', 'solidFill'] as const) add(s[k], `a2f${capital(role)}${capital(k)}`);
  }
  return names;
}
