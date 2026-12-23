/**
 * Every SVG element and attribute the TikZ export knows how to draw. The compiler's drawing is checked
 * against this table, so a feature added to a primitive later is reported by name, never dropped in
 * silence: the part that uses it becomes an image. To support a new one: add it here, handle it in
 * scene.ts, cover it with a fixture, and raise GRAMMAR_VERSION.
 */

import type { XmlElement } from '../../audit/svg-dom.js';

export const GRAMMAR_VERSION = 2;

const PAINT = [
  'fill',
  'fill-opacity',
  'fill-rule',
  'stroke',
  'stroke-width',
  'stroke-opacity',
  'stroke-dasharray',
  'stroke-linecap',
  'stroke-linejoin',
  'stroke-miterlimit',
  'opacity',
  'transform',
];
const MARKERS = ['marker-start', 'marker-end'];
const BOX = ['x', 'y', 'width', 'height'];

/** Attributes each element may have. Elements missing here cannot be drawn. */
export const GRAMMAR: Record<string, readonly string[]> = {
  g: PAINT,
  rect: [...PAINT, ...BOX, 'rx', 'ry'],
  circle: [...PAINT, 'cx', 'cy', 'r'],
  ellipse: [...PAINT, 'cx', 'cy', 'rx', 'ry'],
  line: [...PAINT, ...MARKERS, 'x1', 'y1', 'x2', 'y2'],
  polyline: [...PAINT, ...MARKERS, 'points'],
  polygon: [...PAINT, 'points'],
  path: [...PAINT, ...MARKERS, 'd'],
  text: ['x', 'y', 'fill', 'fill-opacity', 'opacity', 'text-anchor', 'font-family', 'font-size', 'font-weight', 'font-style', 'xml:space'],
  image: [...BOX, 'href', 'preserveAspectRatio', 'clip-path', 'opacity', 'transform'],
  // The drawing of a `symbol` node; what it holds is foreign artwork (below)
  svg: [...BOX, 'viewBox', 'preserveAspectRatio', 'overflow'],
};

/** What foreign artwork may hold besides: drawing programs write more than the compiler does. */
const ART_ELEMENTS: Record<string, readonly string[]> = {
  ...GRAMMAR,
  // Only the compiler's own markers have a TikZ tip; artwork brings markers of its own
  line: GRAMMAR.line.filter((a) => !MARKERS.includes(a)),
  polyline: GRAMMAR.polyline.filter((a) => !MARKERS.includes(a)),
  path: GRAMMAR.path.filter((a) => !MARKERS.includes(a)),
  use: [...PAINT, ...BOX, 'href', 'xlink:href'],
  image: [...GRAMMAR.image, 'xlink:href'],
};
const ART_PAINT = [...PAINT, 'color', 'display', 'visibility', 'clip-path', 'clip-rule', 'stroke-dashoffset'];
/** Properties that say nothing as long as they have this value. */
const ART_NEUTRAL: Record<string, RegExp> = {
  filter: /^none$/,
  mask: /^none$/,
  marker: /^none$/,
  'marker-start': /^none$/,
  'marker-mid': /^none$/,
  'marker-end': /^none$/,
  'mix-blend-mode': /^normal$/,
  isolation: /^auto$/,
  'vector-effect': /^none$/,
  'paint-order': /^(?:normal|(?:markers )?fill(?: markers)?(?: stroke)?(?: markers)?)$/,
  'color-interpolation': /^(?:auto|srgb)$/i,
};
/** Properties that shapes do not read: those of text, of gradient stops, and hints to a renderer. */
const ART_INERT =
  /^(?:font|text|letter|word|writing|line|white|direction|unicode|glyph|kerning|baseline|dominant|alignment|shape|image|stop|solid|flood|lighting|enable|cursor|pointer|overflow|inline)(?:-|$)|^-|^color-(?:rendering|profile|interpolation-filters)$|^(?:version|baseProfile|label|xml:space|block-progression)$/;

/** Elements that draw nothing where they stand: descriptions, and definitions used by reference. */
export const SILENT = new Set([
  'defs',
  'style',
  'title',
  'desc',
  'metadata',
  'clipPath',
  'mask',
  'marker',
  'pattern',
  'symbol',
  'linearGradient',
  'radialGradient',
  'filter',
]);

/** Attributes that describe an element and do not change how it looks. */
const DESCRIPTIVE = /^(?:data-|aria-|xmlns)|^(?:id|class|role)$/;

/** Names the first thing about `el` itself (not its children) the export cannot draw, or null. */
export function unsupported(el: XmlElement, art = false): string | null {
  const known = (art ? ART_ELEMENTS : GRAMMAR)[el.name];
  if (!known) return `<${el.name}>`;
  for (const [name, v] of Object.entries(el.attrs)) {
    if (DESCRIPTIVE.test(name) || known.includes(name)) continue;
    if (art && (ART_PAINT.includes(name) || ART_INERT.test(name) || ART_NEUTRAL[name]?.test(v.trim()))) continue;
    return `<${el.name} ${name}>`;
  }
  return null;
}
