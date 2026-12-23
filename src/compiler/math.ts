/**
 * TeX math: `$…$` inside any label and the lines of `equation` nodes, typeset by MathJax 3 into
 * glyph outlines, so every renderer (resvg, Chrome, PowerPoint) draws the same shapes and layout
 * measures exactly what is drawn.
 *
 * MathJax is loaded only when a figure contains math. Node registers a synchronous loader
 * (text-measure.ts, through createRequire), so compileFigureSpec stays synchronous. The browser
 * bundle loads it as a separate chunk with `loadMathEngine()` (browser-entry.ts) before compiling.
 *
 * All boxes are in em of the math font size: width, height above the baseline (ascent) and depth
 * below it. `body` is the outline markup in MathJax's 1000-units-per-em space, already flipped to
 * SVG's y-down axis, painted with `currentColor`.
 */

import { parseColor } from '../audit/svg-style.js';
import { stripXmlIllegal } from './rich-text.js';

export interface MathBox {
  width: number;
  ascent: number;
  depth: number;
  body: string;
  /** Characters MathJax has no glyph for (drawn as host-font text: a missing-glyph defect). */
  unknownChars: string[];
  /** TeX error message; the box is then empty. */
  error?: string;
  /** Problems that did not stop typesetting (a color value that is not a color). */
  warnings?: string[];
}

export interface MathEngine {
  /**
   * Typesets `tex`. `scriptMin` is the smallest size a sub/superscript may shrink to, in em of the
   * formula (TeX's scriptscript size, half the base, is raised to it); without it, MathJax's own.
   */
  typeset(tex: string, display: boolean, scriptMin?: number): MathBox;
}

let engine: MathEngine | null = null;
let loader: (() => MathEngine) | null = null;
let loadError: string | null = null;

/** Installs a ready engine (the browser bundle after loading its MathJax chunk; tests). */
export function setMathEngine(e: MathEngine | null): void {
  engine = e;
  generation++;
  cache.clear();
}

let generation = 0;

/** Changes whenever the engine does, so layouts measured without it are not reused. */
export function mathEngineGeneration(): number {
  return generation;
}

/** Registers how to create the engine on first use (Node: a synchronous require of mathjax-full). */
export function registerMathEngineLoader(fn: () => MathEngine): void {
  loader = fn;
}

export function mathEngineLoaded(): boolean {
  return engine !== null;
}

function getEngine(): MathEngine | null {
  if (!engine && loader && !loadError) {
    try {
      engine = loader();
      generation++;
    } catch (err) {
      loadError = (err as Error).message;
    }
  }
  return engine;
}

const cache = new Map<string, MathBox | null>();
let missed = false;

/** Records that math was needed without an engine (a layout reused from the cache that needed it). */
export function noteMathMissed(): void {
  missed = true;
}

/** True when math was requested without an engine since the last call (then resets). */
export function takeMathMissed(): boolean {
  const m = missed;
  missed = false;
  return m;
}

/** TeX accent for each combining mark, applied to the base character it follows. */
const COMBINING_TO_TEX: Record<string, string> = {
  '\u0300': '\\grave',
  '\u0301': '\\acute',
  '\u0302': '\\hat',
  '\u0303': '\\tilde',
  '\u0304': '\\bar',
  '\u0305': '\\overline',
  '\u0306': '\\breve',
  '\u0307': '\\dot',
  '\u0308': '\\ddot',
  '\u030A': '\\mathring',
  '\u030C': '\\check',
  '\u0332': '\\underline',
  '\u20D6': '\\overleftarrow',
  '\u20D7': '\\vec',
  '\u20E1': '\\overleftrightarrow',
};

const ACCENT_MARKS = Object.keys(COMBINING_TO_TEX).join('');
const ACCENT_RE = new RegExp(`(\\\\[A-Za-z]+|[^\\s\\\\{}])([${ACCENT_MARKS}]+)`, 'gu');
/** Base characters TeX sets in math: Latin letters, digits and Greek letters. */
const ACCENT_BASE_RE = /^[A-Za-z0-9\u0391-\u03A9\u03B1-\u03C9\u03D1\u03D5\u03D6\u03F1\u03F5]$/u;

const wrapAccents = (base: string, marks: string) => [...marks].reduce((acc, m) => `${COMBINING_TO_TEX[m]}{${acc}}`, base);

/** Unicode combining accents (x̂, ε̃, v⃗) rewritten as TeX accents, which MathJax positions. */
export function texAccentsFromUnicode(tex: string): string {
  return tex.replace(ACCENT_RE, (_m, base: string, marks: string) => wrapAccents(base, marks));
}

/**
 * The TeX of a text cluster that is one base letter and accents TeX can place (`v⃗` → `\vec{v}`),
 * or null when the cluster is anything else.
 */
export function accentClusterTex(cluster: string): string | null {
  const [base, ...marks] = [...cluster];
  if (marks.length === 0 || !ACCENT_BASE_RE.test(base) || !marks.every((m) => m in COMBINING_TO_TEX)) return null;
  return wrapAccents(base, marks.join(''));
}

/**
 * The typeset box of `tex` (display style for equation lines, text style inline), bold with
 * `\boldsymbol` when the surrounding text is bold, its scripts never below `scriptMin` em (the
 * figure's script floor over the formula's size). Null when no engine can be loaded.
 */
export function typesetMath(tex: string, opts: { display?: boolean; bold?: boolean; scriptMin?: number } = {}): MathBox | null {
  const display = Boolean(opts.display);
  const bold = Boolean(opts.bold);
  const scriptMin = opts.scriptMin && opts.scriptMin > 0 ? Math.min(1, Math.round(opts.scriptMin * 1000) / 1000) : undefined;
  const key = `${display ? 'D' : 'T'}${bold ? 'B' : 'N'}${scriptMin ?? ''}:${tex}`;
  if (cache.has(key)) return cache.get(key)!;
  const eng = getEngine();
  if (!eng) {
    missed = true;
    return null;
  }
  // Characters XML cannot hold never reach MathJax, whose output is written into the SVG as is.
  const src = texAccentsFromUnicode(stripXmlIllegal(tex).trim());
  let box: MathBox;
  try {
    box = withSafePaints(eng.typeset(bold ? `\\boldsymbol{${src}}` : src, display, scriptMin));
  } catch (err) {
    box = { width: 0, ascent: 0, depth: 0, body: '', unknownChars: [], error: (err as Error).message };
  }
  if (cache.size > 2000) cache.clear();
  cache.set(key, box);
  return box;
}

/**
 * Paint values a formula may draw with: a color keyword (currentColor, none, red), a hex color, or
 * rgb()/rgba() of numbers. `\color` passes any name through to fill and stroke, so `url(…)` (a
 * fetch when the SVG is rendered) or other text would otherwise reach the SVG.
 */
export const SAFE_PAINT = /^(?:[a-zA-Z]+|#[0-9a-fA-F]{3,8}|rgba?\(\s*[0-9.]+%?(?:\s*,\s*[0-9.]+%?){2,3}\s*\))$/;

/** Whether `v` is a paint a renderer can draw: of the values above, one whose name or digits make a color. */
const isPaint = (v: string) => SAFE_PAINT.test(v) && (/^(?:currentcolor|none|transparent)$/i.test(v) || parseColor(v).rgb !== undefined);

const unescapeAttr = (v: string) =>
  v.replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#39;/g, "'").replace(/&amp;/g, '&');

/**
 * The box with every fill, stroke and color value that is not a plain color replaced (reported in
 * `warnings`): by the text color, or by none for a `\colorbox` background, which would otherwise
 * hide its text. `style` attributes are dropped: MathJax writes CSS there only for `\fcolorbox`'s
 * border, which an SVG group does not draw (the frame is drawn as polygons).
 */
function withSafePaints(box: MathBox): MathBox {
  const rejected = new Map<string, 'text' | 'background'>();
  const body = box.body.replace(/<([a-zA-Z]+)\b([^>]*)>/g, (tag, name: string, attrs: string) => {
    const background = /\sdata-bgcolor="true"/.test(attrs);
    const kept = attrs
      .replace(/\sstyle="[^"]*"/g, '')
      .replace(/\s(fill|stroke|color)="([^"]*)"/g, (whole, attr: string, value: string) => {
        if (isPaint(value)) return whole;
        rejected.set(unescapeAttr(value), background ? 'background' : 'text');
        return ` ${attr}="${background ? 'none' : 'currentColor'}"`;
      });
    return kept === attrs ? tag : `<${name}${kept}>`;
  });
  if (rejected.size === 0) return body === box.body ? box : { ...box, body };
  const warnings = [...rejected].map(
    ([v, use]) =>
      `'${v}' is not a color (use a name such as red, or \\color[rgb]{1,0,0}); ` +
      (use === 'background' ? 'the background is left out' : 'it is drawn in the text color'),
  );
  return { ...box, body, warnings: [...(box.warnings ?? []), ...warnings] };
}

/** Why math cannot be typeset here, or null when it can. */
export function mathUnavailableReason(): string | null {
  if (getEngine()) return null;
  return loadError ?? 'the TeX engine is not loaded (browser: call loadMathEngine() before compiling)';
}

// ── MathJax adapter ──

/** The DOM adaptor MathJax serializes with (liteAdaptor): only its markup output is used. */
export interface MathJaxAdaptor {
  outerHTML(node: unknown): string;
}

/** The root of a formula's internal MathML, as TeX post-filters see it. */
interface MathJaxPostFilterArgs {
  data: { root: { attributes: { set(name: string, value: string): void } } };
}

/** The parts of MathJax's TeX parse options the engine reads and resets between formulas. */
interface MathJaxParseOptions {
  handlers: { retrieve(name: string): unknown };
  packageData: Map<string, unknown>;
  tags: { reset(offset?: number): void };
}

interface MathJaxTexInput {
  postFilters: { add(filter: (args: MathJaxPostFilterArgs) => void, priority?: number): unknown };
  readonly parseOptions: MathJaxParseOptions;
}

interface MathJaxDocument {
  convert(math: string, options: { display: boolean; em: number; ex: number; containerWidth: number }): unknown;
}

/**
 * The parts of mathjax-full 3 the engine uses, passed in so Node and the browser load them their own
 * way. `A` is the adaptor liteAdaptor() returns, which RegisterHTMLHandler takes back.
 */
export interface MathJaxModules<A extends MathJaxAdaptor = MathJaxAdaptor> {
  mathjax: { document(root: string, options: { InputJax: MathJaxTexInput; OutputJax: unknown }): MathJaxDocument };
  TeX: new (options: { packages: string[]; formatError: (jax: unknown, err: Error) => unknown }) => MathJaxTexInput;
  SVG: new (options: { fontCache: 'none' }) => unknown;
  liteAdaptor: () => A;
  RegisterHTMLHandler: (adaptor: A) => unknown;
}

export const MATHJAX_TEX_PACKAGES = ['base', 'ams', 'newcommand', 'boldsymbol', 'color'];

/** Module paths of the TeX packages above, which register themselves when loaded. */
export const MATHJAX_PACKAGE_MODULES = [
  'mathjax-full/js/input/tex/base/BaseConfiguration.js',
  'mathjax-full/js/input/tex/ams/AmsConfiguration.js',
  'mathjax-full/js/input/tex/newcommand/NewcommandConfiguration.js',
  'mathjax-full/js/input/tex/boldsymbol/BoldsymbolConfiguration.js',
  'mathjax-full/js/input/tex/color/ColorConfiguration.js',
];

/**
 * The symbol tables a formula can add to: `\def`, `\newcommand`, `\renewcommand`, `\let`,
 * `\newenvironment` (newcommand) and `\DeclareMathOperator` (ams). MathJax keeps them for the life
 * of the TeX input, so the engine puts them back after every formula.
 */
const DEFINITION_TABLES = ['new-Command', 'new-Delimiter', 'new-Environment', 'ams-declare-ops'];

/** The entries of one of MathJax's symbol tables (a Map inside each table object). */
function tableEntries(table: unknown): Map<unknown, unknown> | null {
  const map = table && typeof table === 'object' ? (table as { map?: unknown }).map : undefined;
  return map instanceof Map ? map : null;
}

/** The colors `\definecolor` has defined (the color package's model). */
function userColors(opts: MathJaxParseOptions): Map<unknown, unknown> | null {
  const data = opts.packageData.get('color');
  const model = data && typeof data === 'object' ? (data as { model?: unknown }).model : undefined;
  const colors = model && typeof model === 'object' ? (model as { userColors?: unknown }).userColors : undefined;
  return colors instanceof Map ? colors : null;
}

/**
 * A restore point for everything a formula can define: macros, environments, delimiters, operators,
 * colors and equation labels. Calling the returned function puts them back as they were.
 */
function definitionRestorePoint(opts: MathJaxParseOptions): () => void {
  const maps = DEFINITION_TABLES.map((name) => {
    const entries = tableEntries(opts.handlers.retrieve(name));
    if (!entries) throw new Error(`MathJax has no '${name}' table: the TeX packages did not load as expected`);
    return entries;
  });
  const colors = userColors(opts);
  if (!colors) throw new Error('MathJax has no color model: the TeX packages did not load as expected');
  maps.push(colors);
  const saved = maps.map((m) => [...m]);
  return () => {
    maps.forEach((m, i) => {
      m.clear();
      for (const [k, v] of saved[i]) m.set(k, v);
    });
    opts.tags.reset();
  };
}

/** MathJax's dashed and dotted rules. Their look, like that of the lines inside an array and of a frame all around it, is in a style sheet the figure does not carry. */
const RULE_STYLES: Record<string, string> = {
  dashed: 'stroke-dasharray="140"',
  dotted: 'stroke-linecap="round" stroke-dasharray="0,140"',
};

/**
 * Formulas with stroked shapes (the frames of `\fbox` and `\boxed`, the rules of an array) get their
 * stroke from a group around them, so that a `\color` inside still sets its own. Glyphs are filled only.
 */
function withStrokes(body: string): string {
  if (!/<line\b|<rect\b[^>]*\s(?:fill="none"|data-frame=)/.test(body)) return body;
  const ruled = body.replace(/<(?:line|rect)\b[^>]*\sdata-(?:line|frame)="[^"]*"[^>]*>/g, (tag) => {
    const looks = [
      ...(/\sfill=/.test(tag) ? [] : ['fill="none"']),
      ...(/\sstroke-width=/.test(tag) ? [] : ['stroke-width="67"']),
      ...[...tag.matchAll(/\sclass="mjx-(dashed|dotted)"/g)].map((m) => RULE_STYLES[m[1]]),
    ];
    return tag.replace(/\s(?:class|data-line|data-frame)="[^"]*"/g, '').replace(/^<\w+/, (open) => [open, ...looks].join(' '));
  });
  return `<g stroke="currentColor" stroke-width="0">${ruled}</g>`;
}

function attr(tag: string, name: string): string | null {
  const m = tag.match(new RegExp(`\\s${name}="([^"]*)"`));
  return m ? m[1] : null;
}

/**
 * A MathEngine over MathJax 3's TeX input and SVG output (fontCache none: outlines inline, no <use>).
 * Each formula is typeset on its own: definitions it makes (`\def`, `\newcommand`, `\definecolor`,
 * `\label`) are gone before the next one, so the same TeX always gives the same drawing.
 */
export function createMathJaxEngine<A extends MathJaxAdaptor>(mods: MathJaxModules<A>): MathEngine {
  const adaptor = mods.liteAdaptor();
  mods.RegisterHTMLHandler(adaptor);
  const tex = new mods.TeX({
    packages: MATHJAX_TEX_PACKAGES,
    formatError: (_jax: unknown, err: Error) => {
      throw err;
    },
  });
  // The smallest script size of the formula being typeset, set on its root before MathJax passes the
  // root's attributes down (FilterUtil.setInherited runs at priority -5), so nested scripts inherit it.
  let scriptMin: number | undefined;
  tex.postFilters.add(({ data }) => {
    if (scriptMin !== undefined) data.root.attributes.set('scriptminsize', `${scriptMin}em`);
  }, -10);
  const svg = new mods.SVG({ fontCache: 'none' });
  const doc = mods.mathjax.document('', { InputJax: tex, OutputJax: svg });
  const restoreDefinitions = definitionRestorePoint(tex.parseOptions);

  return {
    typeset(source: string, display: boolean, min?: number): MathBox {
      scriptMin = min;
      let html: string;
      try {
        html = adaptor.outerHTML(doc.convert(source, { display, em: 16, ex: 8, containerWidth: 1280 }));
      } finally {
        restoreDefinitions();
      }
      const svgOpen = html.match(/<svg\b[^>]*>/);
      if (!svgOpen) throw new Error('MathJax produced no SVG');
      const vb = (attr(svgOpen[0], 'viewBox') ?? '0 0 0 0').split(/\s+/).map(Number);
      const [, minY, w, h] = vb;
      const inner = html.slice(html.indexOf(svgOpen[0]) + svgOpen[0].length, html.lastIndexOf('</svg>'));
      const unknownChars = [...inner.matchAll(/<text\b[^>]*>([^<]*)<\/text>/g)].flatMap((m) => [...m[1]]);
      const body = inner
        .replace(/\s(?:data-mml-node|data-c|data-mjx-[a-z-]+|data-latex|data-semantic-[a-z-]+)="[^"]*"/g, '')
        .replace(/\sstroke-width="0"/g, '')
        .replace(/\sstroke="currentColor"/g, '');
      return { width: w / 1000, ascent: -minY / 1000, depth: (h + minY) / 1000, body: withStrokes(body), unknownChars };
    },
  };
}
