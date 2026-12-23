/**
 * The compiler's drawing as TikZ commands, in paint order. Geometry is copied as it stands (the
 * figure's coordinates, y pointing down, are the picture's own); labels and formulas go back to their
 * source and are typeset by TeX. A part that holds something TikZ cannot draw (a node, a connector,
 * the artwork of a symbol) becomes an image in its place.
 */

import type { XmlElement } from '../../audit/svg-dom.js';
import { classList } from '../../audit/svg-dom.js';
import { type Mat, type Pt, IDENTITY, apply, matScale, mul, parseTransform, translate } from '../../audit/svg-geometry.js';
import { type Paint, parseColor, parseLength, rgbHex } from '../../audit/svg-style.js';
import { RICH_MARKER, type TextPart, parseTextElement } from '../../compiler/emit/text.js';
import type { Rect } from '../../compiler/layout.js';
import { typesetMath } from '../../compiler/math.js';
import { operatorWords } from '../../compiler/primitives/equation.js';
import { SILENT, unsupported } from './grammar.js';
import type { FigureImages } from './images.js';
import { type Segment, coord, flattenPath, parsePath, pathBounds, tikzPath, transformPath } from './paths.js';
import { type PlacedLine, roomOf } from './room.js';
import { inlineMath, monoTex, num, texLine } from './tex.js';

export interface SceneContext {
  /** Every element of the drawing by id (gradients, markers). */
  byId: Map<string, XmlElement>;
  canvas: { width: number; height: number };
  /** Printed points (1/72 inch) per drawing unit. */
  pxToBp: number;
  /** Names for colors of the palette, by `#RRGGBB`. */
  colorNames: Map<string, string>;
  /** The names arrows and their labels look in first: an arrow can have the color of the text. */
  edgeColorNames: Map<string, string>;
  /** Where connectors meet each node or container, by id. */
  boxes: Map<string, Rect>;
  /** What the swatches of the legend stand for, in order: the outlines of these nodes, or edges of one kind. */
  legend: { nodes: string[]; edgeKind?: string }[];
  images: FigureImages;
}

/** A label or formula as written, with the width the compiler gave it (for checks of the fit). */
export interface SceneText {
  tex: string;
  sizeBp: number;
  widthBp: number;
  kind: 'text' | 'math' | 'mono';
  owner: string;
  /** Its name in warnings and for \atfrelabel: its node, the number of the label in it and, if it wraps, of the line. */
  id: string;
}

export interface Scene {
  body: string[];
  /** `\definecolor` and shading declarations the body uses. */
  definitions: string[];
  /** Options of each connector kind, as TikZ styles (`a2f flow`). */
  styles: string[];
  texts: SceneText[];
  /** Parts drawn as images, and parts left out, with the reason. */
  problems: string[];
}

/** Properties that pass from a group to what it holds. */
const INHERITED = [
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
  // Only foreign artwork has these
  'stroke-dashoffset',
  'color',
  'visibility',
  'clip-rule',
] as const;
type Style = Partial<Record<(typeof INHERITED)[number], string>>;

interface Scope {
  style: Style;
  mat: Mat;
  /** Id of the node, container or edge being drawn. */
  owner: string;
  indent: string;
  /** Inside a part that is drawn whole, or not at all. */
  inPart: boolean;
  /** Inside foreign artwork. */
  art: boolean;
  /** Part of an arrow: its line, or its label. */
  edge: boolean;
}

type Gradient = { vertical: boolean; stops: { at: number; color: string }[] };

/** The compiler's arrowheads, by outline and reference point, and the tip of a2f-tikz.sty for each. */
const TIPS: Record<string, string> = {
  'M 0 0.6 L 9.5 4 L 0 7.4 L 2.2 4 Z|8.8|4|8.5|7': 'a2f',
  'M 10 0.6 L 0.5 4 L 10 7.4 L 7.8 4 Z|1.2|4|8.5|7': 'a2f',
  'M 0 0.5 L 7.4 3 L 0 5.5 L 1.7 3 Z|6.8|3|6.2|5': 'a2f small',
};

/** Opacity from which a shape counts as an edge that labels keep away from. */
const EDGE_OPACITY = 0.3;

/** How far, in drawing units, the outline of a node may be from the box the layout gave it. */
const FRAME_TOLERANCE = 1.5;

/** How much wider TeX may find a label that fills its place, in printed points. */
const SLACK_BP = 0.4;

/** Steps of color in a gradient outline: each is under half a point high on the curves that have one. */
const RAMP_STEPS = 24;

/** Longest TikZ source foreign artwork may take: a more detailed drawing would slow every run of TeX. */
const MAX_ART_SOURCE = 200_000;
/** TeX stops at lengths over 5.7 m: no shape may reach this many drawing units from the figure's corner. */
const FARTHEST = 20_000;

const elements = (el: XmlElement): XmlElement[] => el.children.filter((c): c is XmlElement => c.type === 'element');
const url = (v: string | undefined) => v?.match(/^url\(\s*['"]?#([^'")]+)['"]?\s*\)/)?.[1];
const value = (v: string | undefined, fallback = 0): number => {
  if (v === undefined) return fallback;
  const n = /^\s*[-+.\d]+(?:e[-+]?\d+)?\s*$/i.test(v) ? Number(v) : /\d(?:px|pt|pc|mm|cm|in)\s*$/.test(v) ? parseLength(v) : null;
  if (n === null || !Number.isFinite(n)) throw new Error(`the length "${v}"`);
  return n;
};
/** A color, or the absence of one. Anything else (a color function the parser does not know) is an error. */
const color = (v: string | undefined): Paint => {
  const c = parseColor(v);
  if (c.kind === 'none' && v && !/^\s*(?:none|transparent)\s*$/i.test(v)) throw new Error(`the color "${v}"`);
  return c;
};
/** An element of foreign artwork with the declarations of its `style` among its attributes, which they outrank. */
const styled = (el: XmlElement): XmlElement => {
  const attrs: Record<string, string> = {};
  for (const [k, v] of Object.entries(el.attrs)) if (k !== 'style') attrs[k] = v;
  for (const d of (el.attrs.style ?? '').split(';')) {
    const i = d.indexOf(':');
    if (i > 0) attrs[d.slice(0, i).trim().toLowerCase()] = d.slice(i + 1).replace(/!\s*important/i, '').trim();
  }
  for (const k of INHERITED) if (attrs[k] === 'inherit') delete attrs[k];
  return { ...el, attrs };
};
const near = (a: number, b: number) => Math.abs(a - b) < 0.01;
/** A count as letters for a TeX command name: A to Z, then AA, AB and on. */
const letters = (n: number): string => (n < 26 ? '' : letters(Math.floor(n / 26) - 1)) + String.fromCharCode(65 + (n % 26));
/** An id as a name TikZ takes. */
const plainName = (id: string) => id.replace(/[^A-Za-z0-9_-]+/g, '-');
/** An id as the name of a label in TeX: node ids as they are, edge ids without what TeX reads as commands. */
const labelName = (id: string) => id.replace(/[^\p{L}\p{N}_.: +-]+/gu, '-').trim();
/**
 * Owners of labels and outlines that are not blocks. Their keys hold a character no id can, so a block
 * called `legend`, or an arrow with the id of a block, keeps a name of its own.
 */
const FIGURE = '\u0000figure';
const LEGEND = '\u0000legend';
const edgeOwner = (id: string) => `\u0000edge ${id}`;
/** An owner as the paper and messages name it: the id of its block or arrow, `figure` or `legend`. */
const ownerId = (owner: string) => (owner.startsWith('\u0000') ? owner.slice(1).replace(/^edge /, '') : owner);
/** A part of the figure that belongs to no block, for messages: the title, the legend. */
const whose = (owner: string, el: XmlElement) => {
  if (owner && owner !== FIGURE) return owner.startsWith('\u0000edge ') ? `the arrow ${ownerId(owner)}` : ownerId(owner);
  const layer = /^layer-([a-z-]+)$/.exec(el.attrs.id ?? '')?.[1];
  if (layer) return `a part of the figure (the ${layer.replace(/-/g, ' ')})`;
  const words = textOf(el).replace(/\s+/g, ' ').trim();
  return words ? `a part of the figure (the text "${words.length > 40 ? `${words.slice(0, 39)}…` : words}")` : 'a part of the figure';
};
const textOf = (el: XmlElement): string => el.children.map((c) => (c.type === 'text' ? c.text : textOf(c))).join('');
/** The name, with a number when it is taken. */
const unused = (name: string, taken: Set<string>): string => {
  let free = name;
  for (let i = 2; taken.has(free); i++) free = `${name}-${i}`;
  return free;
};
const upright = (m: Mat) => m[1] === 0 && m[2] === 0;
/** True when a transform keeps shapes similar: only then is an outline as wide everywhere. */
const keepsShape = (m: Mat) => {
  const tolerance = 1e-3 * (m[0] ** 2 + m[1] ** 2);
  return Math.abs(m[0] ** 2 + m[1] ** 2 - m[2] ** 2 - m[3] ** 2) <= tolerance && Math.abs(m[0] * m[2] + m[1] * m[3]) <= tolerance;
};
const points = (v: string): Pt[] => {
  const n = v.trim().split(/[\s,]+/).map((s) => value(s));
  return Array.from({ length: Math.floor(n.length / 2) }, (_, i) => ({ x: n[2 * i], y: n[2 * i + 1] }));
};

/** A shape in TikZ's path syntax, the box it fills, and the options the shape itself needs. */
interface Outline {
  path: string;
  box: [Pt, Pt];
  extra: string[];
  /** The outline as polylines; without them, its `box` is the outline. */
  lines?: Pt[][];
}

const boxLine = ([a, b]: [Pt, Pt]): Pt[] => [a, { x: b.x, y: a.y }, b, { x: a.x, y: b.y }, a];
const ring = (c: Pt, rx: number, ry: number): Pt[] =>
  Array.from({ length: 49 }, (_, i) => ({ x: c.x + rx * Math.cos((i * Math.PI) / 24), y: c.y + ry * Math.sin((i * Math.PI) / 24) }));

/** The outline, if TeX can reach that far. */
function within(o: Outline): Outline {
  if (o.box.some((p) => !(Math.abs(p.x) < FARTHEST && Math.abs(p.y) < FARTHEST))) throw new Error('a shape far outside the figure');
  return o;
}

export function drawScene(root: XmlElement, ctx: SceneContext): Scene {
  const body: string[] = [];
  const texts: (Omit<SceneText, 'id'> & { at: PlacedLine; indent: string; style: string; options: string[]; line: number })[] = [];
  /** Every outline drawn, for the room around the labels. */
  const outlines: Pt[][] = [];
  const problems: string[] = [];
  /** The hex color behind each name in use. */
  const colors = new Map<string, string>();
  const shadings = new Map<string, { name: string; source: string }>();
  const ramps = new Map<string, string>();
  const edgeStyles = new Map<string, string>();
  const nodeNames = new Set<string>();
  const bp = (px: number) => `${num(px * ctx.pxToBp)}bp`;

  // ── Colors and gradients ──

  const colorName = (hex: string, sc: Pick<Scope, 'art' | 'edge'>): string => {
    if (hex === '#FFFFFF') return 'white';
    // The palettes' ink is black: the paper can recolor it, but not the black of foreign artwork with it
    const named = hex === '#000000' && sc.art ? undefined : ((sc.edge ? ctx.edgeColorNames.get(hex) : undefined) ?? ctx.colorNames.get(hex));
    if (!named && hex === '#000000') return 'black';
    const name = named ?? `a2f${hex.slice(1)}`;
    colors.set(name, hex);
    return name;
  };

  const gradient = (id: string): Gradient => {
    const el = ctx.byId.get(id);
    const a = el?.attrs ?? {};
    if (el?.name !== 'linearGradient' || (a.gradientUnits ?? 'objectBoundingBox') !== 'objectBoundingBox' || a.gradientTransform || a.spreadMethod || a.href || a['xlink:href']) {
      throw new Error(`the paint of type <${el?.name ?? 'none'}>`);
    }
    const share = (v: string | undefined, fallback: number) => (v?.trim().endsWith('%') ? value(v.trim().slice(0, -1)) / 100 : value(v, fallback));
    const [x1, y1, x2, y2] = ['x1', 'y1', 'x2', 'y2'].map((k) => share(a[k], k === 'x2' ? 1 : 0));
    const vertical = x1 === x2 && y1 === 0 && y2 === 1;
    if (!vertical && !(y1 === y2 && x1 === 0 && x2 === 1)) throw new Error('a slanted gradient');
    const stops = elements(el).map((stop) => {
      const s = styled(stop).attrs;
      const c = color(s['stop-color'] ?? 'black');
      if (!c.rgb || value(s['stop-opacity'], 1) !== 1 || c.alpha !== 1) throw new Error('a see-through gradient');
      return { at: share(s.offset, 0), color: rgbHex(c.rgb) };
    });
    if (stops.length === 0) throw new Error('an empty gradient');
    return { vertical, stops };
  };

  /** A gradient with more than two stops, as a PGF shading: its middle 50 of 100 bp cover the shape. */
  const shading = (g: Gradient, sc: Scope): string => {
    const spec = g.vertical ? [...g.stops].reverse().map((s) => ({ ...s, at: 1 - s.at })) : g.stops;
    const all = [{ at: -0.5, color: spec[0].color }, ...spec, { at: 1.5, color: spec[spec.length - 1].color }];
    const source = all.map((s) => `color(${num(25 + 50 * s.at)}bp)=(${colorName(s.color, sc)})`).join('; ');
    let known = shadings.get(source);
    if (!known) {
      const name = `a2f shade ${shadings.size + 1}`;
      const kind = g.vertical ? 'vertical' : 'horizontal';
      known = { name, source: `\\pgfdeclare${kind}shading{${name}}{100bp}{${source}}` };
      shadings.set(source, known);
    }
    return known.name;
  };

  /** A gradient as steps of color, for an outline: the name of the macro that lists them. */
  const ramp = (g: Gradient, sc: Scope): string => {
    const steps: string[] = [];
    for (let i = 0; i < RAMP_STEPS; i++) {
      const at = (i + 0.5) / RAMP_STEPS;
      // Past the last stop, its color
      const next = g.stops.findIndex((s) => s.at >= at);
      const k = Math.max(1, next < 0 ? g.stops.length - 1 : next);
      const [a, b] = [g.stops[k - 1], g.stops[k] ?? g.stops[k - 1]];
      const share = b.at > a.at ? Math.max(0, Math.min(1, (at - a.at) / (b.at - a.at))) : 0;
      steps.push(`${num(i / RAMP_STEPS, 3)}/${colorName(b.color, sc)}!${num(share * 100, 0)}!${colorName(a.color, sc)}`);
    }
    const source = `{${steps.join(', ')}}`;
    let name = ramps.get(source);
    if (!name) {
      name = `\\atframp${letters(ramps.size)}`;
      ramps.set(source, name);
    }
    return name;
  };

  /** The kind of each node drawn so far. */
  const kinds = new Map<string, string>();
  /** The name of a node or an edge for the commands of the paper. */
  const names = new Map<string, string>();
  const nameOf = (owner: string) => {
    if (!names.has(owner)) {
      const base = labelName(ownerId(owner)) || 'edge';
      const taken = new Set(names.values());
      // `every module` and its kin name all the blocks or arrows of a kind
      if (base.startsWith('every ')) taken.add(base);
      names.set(owner, unused(base, taken));
    }
    return names.get(owner)!;
  };
  // Blocks keep the ids of the spec, which their link targets and changes go by; then come the figure's
  // own names, and an arrow takes what is left
  for (const owner of [...ctx.boxes.keys(), FIGURE, LEGEND]) nameOf(owner);

  /** The outlines and arrows the paper can restyle: node id or edge kind, and the kind and name they go by. */
  const restylable: { of: string; kind: string; name: string }[] = [];

  /**
   * A swatch changes with what it stands for: with every block or arrow, with its kind if it stands for
   * one kind only, and with single ones if all of those it stands for change alike.
   */
  let swatches = -1;
  let labelsBefore = -1;
  const swatch = (): string => {
    // An entry may have several swatch shapes; its label follows them
    if (labelsBefore !== texts.length) swatches++;
    labelsBefore = texts.length;
    const entry = ctx.legend[swatches];
    const matching = restylable.filter((r) => (entry?.edgeKind ? r.of === `edge ${entry.edgeKind}` : entry?.nodes.includes(r.of)));
    // A block may have two shapes the paper restyles: its fill and its outline
    const things = matching.filter((r, i) => matching.findIndex((o) => o.name === r.name) === i);
    const kinds = new Set(things.map((t) => t.kind));
    const every = [...(things.length > 0 ? [entry.edgeKind ? 'edge' : 'block'] : []), ...(kinds.size === 1 ? kinds : [])].map((k) => `every ${k}`);
    return `a2f legend={${every.join(',')}}{${things.map((t) => t.name).join(',')}}{${nameOf(LEGEND)}/${texts.filter((t) => t.owner === LEGEND).length + 1}}`;
  };

  /** Is this shape the outline of its node? Then the paper can restyle it by the name of the node. */
  const framed = (el: XmlElement, sc: Scope, [a, b]: [Pt, Pt]): boolean => {
    if (sc.art) return false;
    if (classList(el).includes('a2f-container-box')) return true;
    const r = ctx.boxes.get(sc.owner);
    if (!r) return false;
    const off = [Math.min(a.x, b.x) - r.x, Math.min(a.y, b.y) - r.y, Math.max(a.x, b.x) - r.x - r.w, Math.max(a.y, b.y) - r.y - r.h];
    return off.every((d) => Math.abs(d) < FRAME_TOLERANCE);
  };

  // ── Painting shapes ──

  const opacityOf = (v: string | undefined) => Math.max(0, Math.min(1, value(v, 1)));

  /** Draws `path`, which lies in `box`, with the paint of `el`; `extra` are options the shape itself needs. */
  const paint = (el: XmlElement, sc: Scope, { path, box, extra, lines }: Outline): void => {
    const style = { ...sc.style, ...pick(el) };
    if (style.visibility === 'hidden' || style.visibility === 'collapse') return;
    for (const k of ['fill', 'stroke'] as const) if (style[k]?.toLowerCase() === 'currentcolor') style[k] = style.color ?? 'black';
    const own = opacityOf(el.attrs.opacity);
    const options: string[] = [];
    let fill: 'none' | 'color' | 'shade' = 'none';
    const fillAlpha = { v: opacityOf(style['fill-opacity']) };
    const strokeAlpha = { v: opacityOf(style['stroke-opacity']) };

    const fillServer = el.name === 'line' ? undefined : url(style.fill);
    if (fillServer) {
      const g = gradient(fillServer);
      if (!upright(sc.mat) || sc.mat[0] <= 0 || sc.mat[3] <= 0) throw new Error('a gradient that is turned or mirrored');
      const last = g.stops[g.stops.length - 1];
      if (g.stops.every((s) => s.color === last.color)) {
        fill = 'color';
        options.push(`fill=${colorName(last.color, sc)}`);
      } else {
        fill = 'shade';
        const [a, b] = g.vertical ? ['top', 'bottom'] : ['left', 'right'];
        if (g.stops.length === 2 && g.stops[0].at === 0 && last.at === 1) {
          options.push(`${a} color=${colorName(g.stops[0].color, sc)}`, `${b} color=${colorName(last.color, sc)}`);
        } else options.push(`shading=${shading(g, sc)}`);
      }
    } else if (el.name !== 'line') {
      const c = color(style.fill ?? 'black');
      if (c.rgb && c.alpha > 0 && fillAlpha.v > 0) {
        fill = 'color';
        fillAlpha.v *= c.alpha;
        options.push(`fill=${colorName(rgbHex(c.rgb), sc)}`);
      }
    }
    if (fill !== 'none' && style['fill-rule'] === 'evenodd') options.push('even odd rule');

    const width = value(style['stroke-width'], 1) * matScale(sc.mat);
    let stroke = false;
    const strokeServer = url(style.stroke);
    let strokeHex: string | null = null;
    let graded: Gradient | null = null;
    const fillOptions = options.length;
    if (strokeServer) {
      graded = gradient(strokeServer);
      // As for a fill: the SVG grades along the box of the shape in its own coordinates
      if (!upright(sc.mat) || sc.mat[0] <= 0 || sc.mat[3] <= 0) throw new Error('a gradient that is turned or mirrored');
      strokeHex = graded.stops[0].color;
    } else {
      const c = color(style.stroke ?? 'none');
      if (c.rgb && c.alpha > 0 && strokeAlpha.v > 0) {
        strokeHex = rgbHex(c.rgb);
        strokeAlpha.v *= c.alpha;
      }
    }
    if (strokeHex && width > 0) {
      if (!keepsShape(sc.mat)) throw new Error('an outline stretched in one direction');
      stroke = true;
      // The legend shows a kind of arrow as a line, and a role as a shape
      const line = { ...sc, edge: sc.edge || (el.name === 'line' && classList(el).includes('a2f-legend-swatch')) };
      options.push(`draw=${colorName(strokeHex, line)}`, `line width=${bp(width)}`);
      const dash = style['stroke-dasharray'];
      if (dash && dash !== 'none') {
        const list = dash.trim().split(/[\s,]+/).map((s) => value(s) * matScale(sc.mat));
        const full = list.length % 2 ? [...list, ...list] : list;
        options.push(`dash pattern=${full.map((v, i) => `${i % 2 ? 'off' : 'on'} ${bp(v)}`).join(' ')}`);
        const phase = value(style['stroke-dashoffset']) * matScale(sc.mat);
        if (phase) options.push(`dash phase=${bp(phase)}`);
      }
      // As resvg reads them: a value it does not know (ROUND, arcs) is the default, and a miter limit
      // under 1 is 1. TikZ stops at a miter limit under 1 or one that is no number.
      const cap = style['stroke-linecap'];
      if (cap === 'round' || cap === 'square') options.push(`line cap=${cap === 'square' ? 'rect' : cap}`);
      const join = style['stroke-linejoin'];
      if (join === 'round' || join === 'bevel') options.push(`line join=${join}`);
      const limit = Number(style['stroke-miterlimit']);
      if (style['stroke-miterlimit']?.trim() && Number.isFinite(limit)) options.push(`miter limit=${num(Math.max(1, limit), 3)}`);
    }
    const start = sc.art ? null : tip(el.attrs['marker-start'], strokeHex);
    const end = sc.art ? null : tip(el.attrs['marker-end'], strokeHex);
    const arrow = start || end ? `${start ? `{${start}}` : ''}-${end ? `{${end}}` : ''}` : '';
    if (fill === 'none' && !stroke) return;
    // A label may lie over a shadow or a faint stripe: only what reads as an edge is in its way
    if (own * Math.max(fill === 'none' ? 0 : fillAlpha.v, stroke ? strokeAlpha.v : 0) >= EDGE_OPACITY) outlines.push(...(lines ?? [boxLine(box)]));

    // A see-through element with a fill and an outline (or a head) is see-through as a whole: without a
    // group its parts would show through each other.
    const layers = (fill === 'none' ? 0 : 1) + (stroke ? 1 : 0) + (arrow ? 1 : 0);
    const grouped = own < 1 && layers > 1;
    if (!grouped) {
      fillAlpha.v *= own;
      strokeAlpha.v *= own;
    }
    if (fill !== 'none' && fillAlpha.v < 1) options.push(`fill opacity=${num(fillAlpha.v, 3)}`);
    if (stroke && strokeAlpha.v < 1) options.push(`draw opacity=${num(strokeAlpha.v, 3)}`);
    if (graded && stroke) {
      // The box of a straight line along an axis has no width or height, so the SVG paints no gradient on it
      if (box[1].x - box[0].x < 1e-9 || box[1].y - box[0].y < 1e-9) {
        if (fill !== 'none') body.push(`${sc.indent}${command([...options.slice(0, fillOptions), ...extra], fill, false)} ${path};`);
        return;
      }
      if (arrow || fillAlpha.v < 1) throw new Error('a gradient outline with an arrowhead or a see-through fill');
      if (grouped) body.push(`${sc.indent}\\begin{scope}[transparency group, opacity=${num(own, 3)}]`);
      if (fill !== 'none') body.push(`${sc.indent}${command([...options.slice(0, fillOptions), ...extra], fill, false)} ${path};`);
      // The outline is painted in overlapping clipped passes: see-through as a whole, not in each pass
      const outline = [...options.slice(fillOptions + 1).filter((o) => !o.startsWith('draw opacity=')), ...extra].join(', ');
      const clear = strokeAlpha.v < 1;
      if (clear) body.push(`${sc.indent}\\begin{scope}[transparency group, opacity=${num(strokeAlpha.v, 3)}]`);
      body.push(`${sc.indent}\\atfgraded${graded.vertical ? 'down' : 'right'}{${ramp(graded, sc)}}{${num(box[0].x - width)},${num(box[0].y - width)}}{${num(box[1].x + width)},${num(box[1].y + width)}}{${outline}}{${path}}`);
      if (clear) body.push(`${sc.indent}\\end{scope}`);
      if (grouped) body.push(`${sc.indent}\\end{scope}`);
      return;
    }

    let opts = [...options, ...extra];
    const edge = el.parent?.attrs['data-a2f-edge-kind'];
    if (edge && el.name === 'path' && !sc.art) {
      const source = opts.join(', ');
      if (!edgeStyles.has(edge)) edgeStyles.set(edge, source);
      if (edgeStyles.get(edge) === source) opts = [`a2f ${edge}`];
    }
    if (arrow) opts.push(arrow);
    const handle = (what: 'edge' | 'frame', kind: string) => {
      const name = nameOf(sc.owner);
      opts.push(`a2f ${what}={${kind}}{${name}}`);
      restylable.push({ of: what === 'edge' ? `edge ${kind}` : sc.owner, kind, name });
    };
    if (edge && el.name === 'path' && !sc.art) handle('edge', edge);
    else if (!sc.art && classList(el).includes('a2f-legend-swatch')) opts.push(swatch());
    // A block drawn without an outline (a solid module) is restyled by its fill shape
    else if ((stroke || fill !== 'none') && framed(el, sc, box)) handle('frame', kinds.get(sc.owner) ?? 'block');
    if (grouped) body.push(`${sc.indent}\\begin{scope}[transparency group, opacity=${num(own, 3)}]`);
    body.push(`${sc.indent}${grouped ? '  ' : ''}${command(opts, fill, stroke)} ${path};`);
    if (grouped) body.push(`${sc.indent}\\end{scope}`);
  };

  /** The tip for a marker, whose fill must be the color of its line: TikZ draws both in one. */
  const tip = (marker: string | undefined, stroke: string | null): string | null => {
    if (!marker || marker === 'none') return null;
    const id = url(marker);
    const el = id ? ctx.byId.get(id) : undefined;
    const outline = el ? elements(el)[0] : undefined;
    const a = el?.attrs ?? {};
    const name = TIPS[[outline?.attrs.d, a.refX, a.refY, a.markerWidth, a.markerHeight].join('|')];
    const fill = parseColor(outline?.attrs.fill);
    if (!name || a.orient !== 'auto' || a.markerUnits !== 'userSpaceOnUse') throw new Error(`the marker ${marker}`);
    if (!fill.rgb || rgbHex(fill.rgb) !== stroke) throw new Error(`the marker ${marker} on a line of another color`);
    return name;
  };

  // ── Shapes ──

  const polygon = (pts: Pt[], closed: boolean): Segment[] => [
    ...pts.map((p, i): Segment => ({ op: i === 0 ? 'M' : 'L', p })),
    ...(closed ? [{ op: 'Z' } as Segment] : []),
  ];

  /** A rectangle or ellipse as curves, for a transform TikZ's own shapes cannot follow. */
  const curved = (x: number, y: number, w: number, h: number, rx: number, ry: number): Segment[] => {
    const arc = (dx: number, dy: number) => `a ${rx} ${ry} 0 0 1 ${dx} ${dy}`;
    return parsePath(`M ${x + rx} ${y} h ${w - 2 * rx} ${arc(rx, ry)} v ${h - 2 * ry} ${arc(-rx, ry)} h ${2 * rx - w} ${arc(-rx, -ry)} v ${2 * ry - h} ${arc(rx, -ry)} Z`);
  };

  /** Where a shape lies, as TikZ draws it; null for a shape without a size. */
  const outline = (el: XmlElement, mat: Mat): Outline | null => {
    const a = el.attrs;
    const placed = (segs: Segment[]): Outline | null => {
      if (segs.length === 0) return null;
      const t = transformPath(segs, mat);
      return within({ path: tikzPath(t), box: pathBounds(t), extra: [], lines: flattenPath(t) });
    };
    switch (el.name) {
      case 'rect': {
        const [x, y, w, h] = [value(a.x), value(a.y), value(a.width), value(a.height)];
        if (w <= 0 || h <= 0) return null;
        const rx = Math.min(value(a.rx ?? a.ry), w / 2);
        const ry = Math.min(value(a.ry ?? a.rx), h / 2);
        const round = rx > 0 && ry > 0;
        // TikZ rounds a corner with one radius: near enough when the two differ by a pixel
        const even = Math.abs(rx - ry) * matScale(mat) <= 1;
        if (round && (!upright(mat) || !keepsShape(mat) || !even)) return placed(curved(x, y, w, h, rx, ry));
        if (!upright(mat)) return placed(polygon([{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }], true));
        const corners: [Pt, Pt] = [apply(mat, { x, y }), apply(mat, { x: x + w, y: y + h })];
        return within({ path: corners.map(coord).join(' rectangle '), box: corners, extra: round ? [`rounded corners=${bp(Math.min(rx, ry) * matScale(mat))}`] : [] });
      }
      case 'circle':
      case 'ellipse': {
        const [w, h] = [value(a.r ?? a.rx ?? a.ry), value(a.r ?? a.ry ?? a.rx)];
        if (w <= 0 || h <= 0) return null;
        const [cx, cy] = [value(a.cx), value(a.cy)];
        if (!upright(mat)) return placed(curved(cx - w, cy - h, 2 * w, 2 * h, w, h));
        const [rx, ry] = [w * Math.abs(mat[0]), h * Math.abs(mat[3])];
        const c = apply(mat, { x: cx, y: cy });
        const radii = num(rx) === num(ry) ? `circle[radius=${num(rx)}]` : `circle[x radius=${num(rx)}, y radius=${num(ry)}]`;
        return within({ path: `${coord(c)} ${radii}`, box: [{ x: c.x - rx, y: c.y - ry }, { x: c.x + rx, y: c.y + ry }], extra: [], lines: [ring(c, rx, ry)] });
      }
      case 'line':
        return placed(polygon([{ x: value(a.x1), y: value(a.y1) }, { x: value(a.x2), y: value(a.y2) }], false));
      case 'polyline':
      case 'polygon':
        return placed(polygon(points(a.points ?? ''), el.name === 'polygon'));
      default:
        return placed(parsePath(a.d ?? ''));
    }
  };

  const shape = (el: XmlElement, sc: Scope): void => {
    const mat = mul(sc.mat, parseTransform(el.attrs.transform));
    const at = outline(el, mat);
    if (at) paint(el, { ...sc, mat }, at);
  };

  // ── Clipping, images and foreign artwork ──

  const scope = (sc: Scope, open: string, inside: (sc: Scope) => void, first?: string, clip?: [Pt, Pt]): void => {
    const before = outlines.length;
    body.push(`${sc.indent}\\begin{scope}${open}`);
    const inner = { ...sc, indent: `${sc.indent}  ` };
    if (first) body.push(inner.indent + first);
    inside(inner);
    if (clip) {
      const [xs, ys] = [clip.map((p) => p.x), clip.map((p) => p.y)];
      const held = (v: number, by: number[]) => Math.max(Math.min(...by), Math.min(Math.max(...by), v));
      for (let i = before; i < outlines.length; i++) outlines[i] = outlines[i].map((p) => ({ x: held(p.x, xs), y: held(p.y, ys) }));
    }
    body.push(`${sc.indent}\\end{scope}`);
  };

  const clipTo = ({ path, extra }: Outline, evenOdd = false): string => {
    const options = [...(evenOdd ? ['even odd rule'] : []), ...extra];
    return `\\clip${options.length ? `[${options.join(', ')}]` : ''} ${path};`;
  };

  /** Draws what `el` holds inside its `clip-path`, if it has one. */
  const clipped = (el: XmlElement, sc: Scope, inside: (sc: Scope) => void): void => {
    const ref = el.attrs['clip-path'];
    if (!ref || ref === 'none') return inside(sc);
    const clip = ctx.byId.get(url(ref) ?? '');
    const shapes = clip ? elements(clip).map(styled).filter((c) => !SILENT.has(c.name)) : [];
    const a = clip ? styled(clip).attrs : {};
    if (shapes.length !== 1 || ['g', 'use', 'text', 'svg', 'image'].includes(shapes[0].name) || a['clip-path'] || (a.clipPathUnits ?? 'userSpaceOnUse') !== 'userSpaceOnUse') {
      throw new Error('a clip path that is not one shape');
    }
    const mat = [el.attrs.transform, a.transform, shapes[0].attrs.transform].reduce((m, t) => mul(m, parseTransform(t)), sc.mat);
    const at = outline(shapes[0], mat);
    if (at) scope(sc, '', inside, clipTo(at, (shapes[0].attrs['clip-rule'] ?? a['clip-rule']) === 'evenodd'), at.box);
  };

  /** How a drawing of size `own` fills a box: its scale, centered as both SVG and the compiler place it. */
  const fitted = (el: XmlElement, box: Rect, own: { w: number; h: number }): { w: number; h: number; covers: boolean } => {
    const [align, how = 'meet'] = (el.attrs.preserveAspectRatio ?? 'xMidYMid').trim().split(/\s+/);
    if (align === 'none') return { w: box.w, h: box.h, covers: false };
    if (align !== 'xMidYMid') throw new Error(`the alignment ${align}`);
    const k = (how === 'slice' ? Math.max : Math.min)(box.w / own.w, box.h / own.h);
    return { w: own.w * k, h: own.h * k, covers: how === 'slice' };
  };

  const boxOf = (el: XmlElement): Rect => ({ x: value(el.attrs.x), y: value(el.attrs.y), w: value(el.attrs.width), h: value(el.attrs.height) });
  const frame = (b: Rect, mat: Mat) => outline({ ...root, name: 'rect', attrs: { x: `${b.x}`, y: `${b.y}`, width: `${b.w}`, height: `${b.h}` } }, mat)!;

  const imageNode = (sc: Scope, file: string, at: Rect, options: string[] = []) => {
    const center = { x: at.x + at.w / 2, y: at.y + at.h / 2 };
    outlines.push(boxLine([{ x: at.x, y: at.y }, { x: at.x + at.w, y: at.y + at.h }]));
    body.push(`${sc.indent}\\node[${['a2f node', ...options].join(', ')}] at ${coord(center)} {\\atfimage[width=${bp(at.w)}, height=${bp(at.h)}]{${file}}};`);
  };

  const picture = (el: XmlElement, sc: Scope): void => {
    const mat = mul(sc.mat, parseTransform(el.attrs.transform));
    const href = el.attrs.href ?? el.attrs['xlink:href'];
    if (!href?.startsWith('data:')) throw new Error('an image that is not part of the drawing');
    if (!upright(mat) || mat[0] <= 0 || mat[3] <= 0) throw new Error('an image that is turned or mirrored');
    const box = boxOf(el);
    if (box.w <= 0 || box.h <= 0) return;
    const file = ctx.images.picture(href, sc.owner, box.w * mat[0]);
    if (!file) {
      problems.push(`${sc.owner}: its picture is left out: ${href.slice(5, href.indexOf(';'))} cannot be read here; convert it to PNG or JPEG`);
      return;
    }
    const fit = fitted(el, box, { w: file.width, h: file.height });
    const a = apply(mat, { x: box.x + (box.w - fit.w) / 2, y: box.y + (box.h - fit.h) / 2 });
    const opacity = opacityOf(el.attrs.opacity);
    const place = (inner: Scope) => imageNode(inner, file.path, { ...a, w: fit.w * mat[0], h: fit.h * mat[3] }, opacity < 1 ? [`opacity=${num(opacity, 3)}`] : []);
    if (fit.covers && !el.attrs['clip-path']) scope(sc, '', place, clipTo(frame(box, mat)), frame(box, mat).box);
    else place(sc);
  };

  /** A drawing inside the drawing, in its own coordinates (`viewBox`) and cut at its own edges. */
  const viewport = (el: XmlElement, sc: Scope, box: Rect): void => {
    if (box.w <= 0 || box.h <= 0) return;
    const view = el.attrs.viewBox?.trim().split(/[\s,]+/).map((v) => value(v)) ?? [0, 0, box.w, box.h];
    const [vx, vy, vw, vh] = view;
    if (view.length !== 4 || vw <= 0 || vh <= 0) return;
    const fit = fitted(el, box, { w: vw, h: vh });
    const [kx, ky] = [fit.w / vw, fit.h / vh];
    const mat = mul(sc.mat, [kx, 0, 0, ky, box.x + (box.w - fit.w) / 2 - vx * kx, box.y + (box.h - fit.h) / 2 - vy * ky]);
    const inside = (inner: Scope) => {
      for (const child of elements(el)) draw(child, { ...inner, mat });
    };
    if (/^(?:visible|auto)$/.test(el.attrs.overflow ?? 'hidden')) inside(sc);
    else scope(sc, '', inside, clipTo(frame(box, sc.mat)), frame(box, sc.mat).box);
  };

  const use = (el: XmlElement, sc: Scope): void => {
    const target = ctx.byId.get((el.attrs.href ?? el.attrs['xlink:href'] ?? '').replace(/^#/, ''));
    if (!target) return;
    const mat = mul(mul(sc.mat, parseTransform(el.attrs.transform)), translate(value(el.attrs.x), value(el.attrs.y)));
    faded(el, { ...sc, mat, style: { ...sc.style, ...pick(el) } }, (inner) => {
      if (target.name !== 'symbol') return draw(target, inner);
      const own = styled(target);
      const [w, h] = [el.attrs.width ?? own.attrs.width, el.attrs.height ?? own.attrs.height];
      if (w === undefined || h === undefined) throw new Error('a <symbol> without a size');
      viewport(own, { ...inner, style: { ...inner.style, ...pick(own) } }, { x: 0, y: 0, w: value(w), h: value(h) });
    });
  };

  /** Draws the inside of a group, as one see-through layer when the group is see-through. */
  const faded = (el: XmlElement, sc: Scope, inside: (sc: Scope) => void): void => {
    const opacity = opacityOf(el.attrs.opacity);
    if (opacity < 1) scope(sc, `[transparency group, opacity=${num(opacity, 3)}]`, inside);
    else inside(sc);
  };

  // ── Text ──

  /** Places a label. Its command is written at the end, when the room around it is known. */
  const label = (sc: Scope, kind: SceneText['kind'], tex: string, at: PlacedLine, look: string[]) => {
    const home = kind === 'mono' ? 'start' : 'middle';
    const sizeBp = at.size * ctx.pxToBp;
    texts.push({
      tex,
      sizeBp,
      widthBp: at.width * ctx.pxToBp,
      kind,
      owner: sc.owner || FIGURE,
      at,
      indent: sc.indent,
      style: `a2f ${kind === 'mono' ? 'mono' : 'text'}=${num(sizeBp)}`,
      options: [...(at.anchor === home ? [] : [`anchor=${ANCHORS[at.anchor]}`]), ...look],
      line: body.push('') - 1,
    });
  };

  /** Writes the labels into their places in `body`; lines of one label go in one \atflines, to keep one size. */
  const writeLabels = (): SceneText[] => {
    const rooms = roomOf(texts.map((t) => t.at), outlines, ctx.canvas, SLACK_BP / ctx.pxToBp);
    const count = new Map<string, number>();
    const sameLabel = (i: number) => {
      const [a, b] = [texts[i - 1], texts[i]];
      if (!a || !b || b.line !== a.line + 1 || a.owner !== b.owner || a.style !== b.style || `${a.options}` !== `${b.options}`) return false;
      const step = b.at.baseline - a.at.baseline;
      return near(a.at.x, b.at.x) && step > 0 && step < 2 * a.at.size;
    };
    let part = 0;
    return texts.map(({ at, indent, style, options, line, ...t }, i) => {
      const [first, last] = [!sameLabel(i) && sameLabel(i + 1), sameLabel(i) && !sameLabel(i + 1)];
      if (!sameLabel(i)) {
        count.set(t.owner, (count.get(t.owner) ?? 0) + 1);
        part = 0;
      }
      // Lines count within their label, so one that wraps anew never passes its name on to another label
      const id = `${nameOf(t.owner)}/${count.get(t.owner)}${first || sameLabel(i) ? `.${++part}` : ''}`;
      const inner = first || sameLabel(i) ? `${indent}  ` : indent;
      const node = `${inner}\\node[${[style, `a2f label={${id}}{${num(rooms[i] * ctx.pxToBp)}}`, ...options].join(', ')}] at (${num(at.x)},${num(at.baseline)}) {${t.tex}};`;
      body[line] = `${first ? `${indent}\\atflines{\n` : ''}${node}${last ? `\n${indent}}` : ''}`;
      return { ...t, owner: ownerId(t.owner), id };
    });
  };

  const unmapped = (chars: string[]) => {
    const list = [...new Set(chars)].map((ch) => `"${ch}" (U+${ch.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')})`);
    if (list.length > 0) throw new Error(`${list.join(', ')}, which pdfLaTeX has no letter for`);
  };

  const textColor = (el: XmlElement, sc: Scope): string[] => {
    const c = color(el.attrs.fill ?? sc.style.fill ?? 'black');
    if (!c.rgb) return [];
    const alpha = c.alpha * opacityOf(el.attrs['fill-opacity'] ?? sc.style['fill-opacity']) * opacityOf(el.attrs.opacity);
    return [`text=${colorName(rgbHex(c.rgb), sc)}`, ...(alpha < 1 ? [`text opacity=${num(alpha, 3)}`] : [])];
  };

  const ANCHORS = { start: 'base west', middle: 'base', end: 'base east' } as const;

  const text = (el: XmlElement, sc: Scope): void => {
    if (sc.art) throw new Error('text inside artwork');
    if (sc.mat !== IDENTITY) throw new Error('text inside a transform');
    const parts: TextPart[] = el.children.map((c) => {
      if (c.type === 'text') return { src: c.text, rich: false };
      if (c.name !== 'tspan' || c.attrs[RICH_MARKER] === undefined) throw new Error(`<${c.name}> inside a label`);
      return { src: c.attrs[RICH_MARKER], rich: true };
    });
    const look = textColor(el, sc);
    const parsed = parseTextElement((k) => el.attrs[k], parts);
    if (!parsed) {
      const raw = parts.map((p) => p.src).join('');
      if (!raw.trim()) return;
      const size = value(el.attrs['font-size']);
      const anchor = (el.attrs['text-anchor'] ?? 'start') as keyof typeof ANCHORS;
      const m = monoTex(raw, el.attrs['xml:space'] === 'preserve');
      unmapped(m.unmapped);
      label(sc, 'mono', m.tex, { x: value(el.attrs.x), baseline: value(el.attrs.y), width: [...m.drawn].length * 0.602 * size, size, anchor }, look);
      return;
    }
    const { line, unmapped: missing } = texLine(parsed, ctx.pxToBp);
    unmapped(missing);
    if (line) label(sc, 'text', line.tex, { x: line.x, baseline: line.baseline, width: line.widthPx, size: parsed.sizePx, anchor: line.anchor }, [...(line.font ? [`font=${line.font}`] : []), ...look]);
  };

  /** A display formula: the outlines MathJax drew are left out, and its source is typeset in their place. */
  const formula = (el: XmlElement, sc: Scope): void => {
    const [x, , w] = (el.attrs['data-a2f-bbox'] ?? '').split(' ').map((s) => value(s));
    const mat = mul(sc.mat, parseTransform(el.attrs.transform));
    const source = el.attrs['data-a2f-tex'];
    if (source === undefined || w === undefined) throw new Error('a formula without its source');
    // Operator names as the compiler drew them: only when the line still typesets that way (equation.ts)
    const words = operatorWords(source);
    const m = inlineMath(words !== source && !typesetMath(words, { display: true })?.error ? words : source, false, true);
    unmapped(m.unmapped);
    label(sc, 'math', m.tex, { x: x + w / 2, baseline: mat[5], width: w, size: matScale(mat) * 1000, anchor: 'middle' }, textColor(el, sc));
  };

  // ── Groups ──

  const nodeName = (id: string): string => {
    const name = unused(plainName(id), nodeNames);
    nodeNames.add(name);
    return name;
  };

  const group = (el: XmlElement, sc: Scope): void => {
    if (!sc.art && classList(el).includes('a2f-math')) return formula(el, sc);
    const mat = el.attrs.transform ? mul(sc.mat, parseTransform(el.attrs.transform)) : sc.mat;
    faded(el, { ...sc, mat, style: { ...sc.style, ...pick(el) } }, (inner) => {
      for (const child of elements(el)) draw(child, inner);
    });
  };

  const element = (el: XmlElement, sc: Scope): void => {
    const unknown = unsupported(el, sc.art);
    if (unknown) throw new Error(unknown);
    clipped(el, sc, (inner) => {
      if (el.name === 'g') group(el, inner);
      else if (el.name === 'text') text(el, inner);
      else if (el.name === 'image') picture(el, inner);
      else if (el.name === 'use') use(el, inner);
      else if (el.name === 'svg') {
        // The sanitizer puts it on a group around the <svg>: one here would be lost
        if (el.attrs.transform) throw new Error('an inner <svg> with a transform');
        const before = body.length;
        // Inside artwork an <svg> takes its parent's paint, as any group does; the artwork's own starts afresh
        const style = { ...(inner.art ? inner.style : {}), ...pick(styled(el)) };
        faded(el, inner, (sc) => viewport(el, { ...sc, art: true, style }, boxOf(el)));
        if (!inner.art && body.slice(before).reduce((n, l) => n + l.length, 0) > MAX_ART_SOURCE) throw new Error('artwork this detailed');
      } else shape(el, inner);
    });
  };

  /** A point to come back to when a part turns out not to be drawable. */
  const bookmark = () => {
    const lists = [body, texts, outlines, restylable].map((l) => [l as unknown[], l.length] as const);
    const counts = [swatches, labelsBefore];
    const maps = [colors, shadings, ramps, edgeStyles].map((m) => [m, m.size] as const);
    const files = ctx.images.files.length;
    return () => {
      for (const [l, n] of lists) l.length = n;
      [swatches, labelsBefore] = counts;
      for (const [m, n] of maps) for (const k of [...m.keys()].slice(n)) m.delete(k);
      ctx.images.rollback(files);
    };
  };

  /** Draws one part of the figure; if it holds something TikZ cannot draw, puts an image in its place. */
  const part = (el: XmlElement, sc: Scope): void => {
    const undo = bookmark();
    try {
      element(el, { ...sc, inPart: true });
    } catch (e) {
      undo();
      const why = `the TikZ export cannot draw ${(e as Error).message}`;
      const who = whose(sc.owner, el);
      let shot: ReturnType<FigureImages['snapshot']> = null;
      try {
        shot = ctx.images.snapshot(el, sc, ownerId(sc.owner) || 'part');
      } catch (err) {
        problems.push(`${who}: left out: ${why}, and no image could be made of it (${(err as Error).message})`);
        return;
      }
      if (!shot) return;
      problems.push(`${who}: ${el.name === 'svg' ? 'its artwork is' : 'drawn as'} an image: ${why}`);
      body.push(`${sc.indent}% An image: ${why.replace(/\s+/g, ' ')}`);
      imageNode(sc, shot.path, shot.box);
    }
  };

  const draw = (source: XmlElement, sc: Scope): void => {
    if (SILENT.has(source.name)) return;
    if (sc.art) {
      const el = styled(source);
      if (el.attrs.display !== 'none') element(el, sc);
      return;
    }
    const el = source;
    // The artwork of a symbol is a part of its own, so that its caption stays text
    if (sc.inPart) return el.name === 'svg' ? part(el, sc) : element(el, sc);
    const a = el.attrs;
    const id = a['data-a2f-id'];
    const edgeId = a['data-a2f-edge'] ?? a['data-for-edge'];
    const owner = id ?? (edgeId === undefined ? (a.id === 'layer-legend' ? LEGEND : sc.owner) : edgeOwner(edgeId));
    // A layer is not drawn as a whole: each thing in it is a part
    if (el.name === 'g' && owner === sc.owner && !unsupported(el)) return group(el, sc);
    const note = (s: string) => body.push('', `${sc.indent}% ${s.replace(/\s+/g, ' ')}`);
    if (id && a['data-a2f-kind']) kinds.set(id, a['data-a2f-kind']);
    if (id) note(`${id} (${a['data-a2f-kind'] ?? 'node'})`);
    else if (a['data-a2f-edge']) note(`${a['data-from']} -> ${a['data-to']} (${a['data-a2f-edge-kind']})`);
    else if (a['data-for-edge']) note(`label of ${a['data-for-edge']}`);
    else if (owner === LEGEND) note('legend');
    part(el, { ...sc, owner, edge: id === undefined && edgeId !== undefined });
    const box = id ? ctx.boxes.get(id) : undefined;
    if (id && box) {
      body.push(`${sc.indent}\\node[a2f box={${num(box.w * ctx.pxToBp)}}{${num(box.h * ctx.pxToBp)}}{${nameOf(id)}}] (${nodeName(id)}) at ${coord({ x: box.x + box.w / 2, y: box.y + box.h / 2 })} {};`);
    }
  };

  for (const el of elements(root)) {
    // The page is white already: a white background would only cover what is behind the figure
    const a = el.attrs;
    const page = el.name === 'rect' && el.parent === root && value(a.width) === ctx.canvas.width && value(a.height) === ctx.canvas.height;
    if (page && parseColor(a.fill).rgb && rgbHex(parseColor(a.fill).rgb!) === '#FFFFFF') continue;
    draw(el, { style: {}, mat: IDENTITY, owner: '', indent: '  ', inPart: false, art: false, edge: false });
  }
  const labels = writeLabels();
  return {
    body,
    definitions: [
      ...[...colors].map(([name, hex]) => `\\atfcolor{${name}}{${hex.slice(1)}}`),
      ...[...shadings.values()].map((s) => s.source),
      ...[...ramps].map(([source, name]) => `\\def${name}${source}`),
    ],
    styles: [...edgeStyles].map(([kind, source]) => `a2f ${kind}/.style={${source}}`),
    texts: labels,
    problems,
  };
}

function pick(el: XmlElement): Style {
  const out: Style = {};
  for (const k of INHERITED) if (el.attrs[k] !== undefined) out[k] = el.attrs[k];
  return out;
}

/** The shortest TikZ command for a set of options: `\fill[red]` rather than `\path[fill=red]`. */
function command(opts: string[], fill: 'none' | 'color' | 'shade', stroke: boolean): string {
  const named = opts[0]?.startsWith('a2f ');
  const name = named ? 'draw' : fill === 'shade' ? (stroke ? 'shadedraw' : 'shade') : fill === 'none' ? 'draw' : stroke ? 'filldraw' : 'fill';
  const short = !named && name === 'fill' ? opts.map((o) => o.replace(/^fill=/, '')) : !named && name === 'draw' ? opts.map((o) => o.replace(/^draw=/, '')) : opts;
  return `\\${name}[${short.join(', ')}]`;
}
