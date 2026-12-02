/**
 * Style resolution for the SVG auditor: presentation attributes, `style` attributes, `<style>`
 * sheets with simple selectors, inheritance, colors (including gradient paint servers) and font
 * sizes in any CSS unit. Exporters disagree on where they put styling — a2f writes presentation
 * attributes, matplotlib writes `style="font-size: 7.8px"`, Inkscape writes everything into `style`
 * — so every property is read through the same cascade.
 */
import { classList, textContent, type XmlElement } from './svg-dom.js';

export interface Rgb {
  r: number;
  g: number;
  b: number;
}

// ── CSS sheet ──

interface SimpleSelector {
  tag?: string;
  id?: string;
  classes: string[];
}

interface CssRule {
  /** Compound selectors from outermost ancestor to the subject (descendant combinator only). */
  chain: SimpleSelector[];
  specificity: number;
  order: number;
  decls: Record<string, string>;
}

function parseDecls(s: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of s.split(';')) {
    const i = part.indexOf(':');
    if (i < 0) continue;
    const k = part.slice(0, i).trim().toLowerCase();
    let v = part.slice(i + 1).trim();
    v = v.replace(/\s*!important\s*$/i, '');
    if (k) out[k] = v;
  }
  return expandShorthands(out);
}

/** Expands the `font` shorthand into its longhands (only those not set explicitly). */
function expandShorthands(d: Record<string, string>): Record<string, string> {
  const font = d.font;
  if (font) {
    // [style] [variant] [weight] size[/line-height] family
    const m = font.match(/^(.*?)((?:[\d.]+)(?:px|pt|pc|mm|cm|in|em|rem|%)|xx-small|x-small|small|medium|large|x-large|xx-large)(?:\s*\/\s*\S+)?\s+(.+)$/);
    if (m) {
      const pre = m[1].trim().split(/\s+/).filter(Boolean);
      if (!d['font-size']) d['font-size'] = m[2];
      if (!d['font-family']) d['font-family'] = m[3];
      for (const tok of pre) {
        if (/^(italic|oblique)$/i.test(tok) && !d['font-style']) d['font-style'] = tok;
        else if (/^(bold|bolder|lighter|[1-9]00)$/i.test(tok) && !d['font-weight']) d['font-weight'] = tok;
      }
    }
  }
  return d;
}

function parseSimpleSelector(s: string): SimpleSelector | null {
  if (s === '*') return { classes: [] };
  const m = s.match(/^([A-Za-z][\w-]*)?((?:[.#][\w-]+)*)$/);
  if (!m) return null;
  const sel: SimpleSelector = { classes: [] };
  if (m[1]) sel.tag = m[1];
  const rest = m[2] ?? '';
  const parts = rest.match(/[.#][\w-]+/g) ?? [];
  for (const p of parts) {
    if (p[0] === '.') sel.classes.push(p.slice(1));
    else sel.id = p.slice(1);
  }
  return sel;
}

export class StyleSheet {
  private rules: CssRule[] = [];

  constructor(cssTexts: string[]) {
    let order = 0;
    for (const raw of cssTexts) {
      const css = raw.replace(/\/\*[\s\S]*?\*\//g, '');
      const ruleRe = /([^{}@]+)\{([^{}]*)\}/g;
      let m: RegExpExecArray | null;
      while ((m = ruleRe.exec(css)) !== null) {
        const decls = parseDecls(m[2]);
        for (const selText of m[1].split(',')) {
          const parts = selText.trim().split(/\s+/).filter(Boolean);
          if (parts.length === 0) continue;
          const chain: SimpleSelector[] = [];
          let ok = true;
          for (const p of parts) {
            const sel = parseSimpleSelector(p);
            if (!sel) {
              ok = false;
              break;
            }
            chain.push(sel);
          }
          if (!ok) continue;
          let spec = 0;
          for (const sel of chain) spec += (sel.id ? 100 : 0) + sel.classes.length * 10 + (sel.tag ? 1 : 0);
          this.rules.push({ chain, specificity: spec, order: order++, decls });
        }
      }
    }
    this.rules.sort((a, b) => a.specificity - b.specificity || a.order - b.order);
  }

  get empty(): boolean {
    return this.rules.length === 0;
  }

  /** Declarations that apply to `el`, lowest priority first. */
  match(el: XmlElement): Record<string, string> {
    const out: Record<string, string> = {};
    for (const r of this.rules) {
      if (matchChain(el, r.chain)) Object.assign(out, r.decls);
    }
    return out;
  }
}

function matchSimple(el: XmlElement, sel: SimpleSelector): boolean {
  if (sel.tag && sel.tag !== el.name) return false;
  if (sel.id && el.attrs.id !== sel.id) return false;
  if (sel.classes.length > 0) {
    const cl = classList(el);
    for (const c of sel.classes) if (!cl.includes(c)) return false;
  }
  return true;
}

function matchChain(el: XmlElement, chain: SimpleSelector[]): boolean {
  if (!matchSimple(el, chain[chain.length - 1])) return false;
  let k = chain.length - 2;
  let anc = el.parent;
  while (k >= 0 && anc) {
    if (matchSimple(anc, chain[k])) k--;
    anc = anc.parent;
  }
  return k < 0;
}

export function collectStyleSheets(root: XmlElement): StyleSheet {
  const texts: string[] = [];
  const walk = (el: XmlElement) => {
    if (el.name === 'style') texts.push(textContent(el));
    for (const c of el.children) if (c.type === 'element') walk(c);
  };
  walk(root);
  return new StyleSheet(texts);
}

/** Properties the auditor reads; the inherited ones flow from parent to child. */
const INHERITED = new Set([
  'fill',
  'fill-opacity',
  'stroke',
  'stroke-width',
  'stroke-opacity',
  'stroke-dasharray',
  'font-size',
  'font-family',
  'font-weight',
  'font-style',
  'text-anchor',
  'visibility',
  'marker-start',
  'marker-mid',
  'marker-end',
  'dominant-baseline',
  'color',
  'white-space',
]);

const STYLE_PROPS = [
  ...INHERITED,
  'opacity',
  'display',
  'baseline-shift',
  'stop-color',
  'stop-opacity',
  'marker',
];

/** Declared (specified) values for one element: presentation attributes < CSS rules < style attribute. */
export function declaredStyle(el: XmlElement, sheet: StyleSheet): Record<string, string> {
  const out: Record<string, string> = {};
  for (const p of STYLE_PROPS) {
    const v = el.attrs[p];
    if (v !== undefined) out[p] = v.trim();
  }
  if (!sheet.empty) Object.assign(out, sheet.match(el));
  if (el.attrs.style) Object.assign(out, parseDecls(el.attrs.style));
  if (out.marker) {
    for (const k of ['marker-start', 'marker-mid', 'marker-end']) if (!out[k]) out[k] = out.marker;
  }
  return out;
}

export interface ComputedStyle {
  props: Record<string, string>;
  /** Font size in the element's own user units. */
  fontSize: number;
  /** Product of `opacity` down the tree. */
  opacity: number;
  display: boolean;
}

export const ROOT_STYLE: ComputedStyle = {
  props: { fill: 'black', stroke: 'none', 'stroke-width': '1', 'font-weight': 'normal', 'font-style': 'normal', 'text-anchor': 'start', visibility: 'visible' },
  fontSize: 16,
  opacity: 1,
  display: true,
};

const FONT_KEYWORDS: Record<string, number> = {
  'xx-small': 9,
  'x-small': 10,
  small: 13,
  medium: 16,
  large: 18,
  'x-large': 24,
  'xx-large': 32,
};

/** Converts a CSS length to user units (px). `percentBase` resolves `%`, `emBase` resolves `em`. */
export function parseLength(v: string | undefined, emBase = 16, percentBase = 0): number | null {
  if (v === undefined) return null;
  const m = v.trim().match(/^([-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?)\s*(px|pt|pc|mm|cm|in|em|rem|ex|%)?$/);
  if (!m) return null;
  const n = parseFloat(m[1]);
  switch (m[2]) {
    case undefined:
    case 'px':
      return n;
    case 'pt':
      return (n * 96) / 72;
    case 'pc':
      return n * 16;
    case 'mm':
      return (n * 96) / 25.4;
    case 'cm':
      return (n * 96) / 2.54;
    case 'in':
      return n * 96;
    case 'em':
    case 'rem':
      return n * emBase;
    case 'ex':
      return n * emBase * 0.5;
    case '%':
      return (n / 100) * percentBase;
  }
  return null;
}

export function computeStyle(el: XmlElement, parent: ComputedStyle, sheet: StyleSheet): ComputedStyle {
  const decl = declaredStyle(el, sheet);
  const props: Record<string, string> = {};
  for (const k of INHERITED) {
    const v = decl[k];
    props[k] = v !== undefined && v !== 'inherit' ? v : parent.props[k];
  }
  for (const k of ['baseline-shift', 'stop-color', 'stop-opacity']) {
    if (decl[k] !== undefined) props[k] = decl[k];
  }
  let fontSize = parent.fontSize;
  const fsDecl = decl['font-size'];
  if (fsDecl !== undefined && fsDecl !== 'inherit') {
    const kw = FONT_KEYWORDS[fsDecl];
    if (kw) fontSize = kw;
    else if (fsDecl === 'smaller') fontSize = parent.fontSize / 1.2;
    else if (fsDecl === 'larger') fontSize = parent.fontSize * 1.2;
    else {
      const px = parseLength(fsDecl, parent.fontSize, parent.fontSize);
      if (px !== null && px > 0) fontSize = px;
    }
  }
  const op = decl.opacity !== undefined ? parseFloat(decl.opacity) : 1;
  return {
    props,
    fontSize,
    opacity: parent.opacity * (Number.isFinite(op) ? Math.max(0, Math.min(1, op)) : 1),
    display: parent.display && decl.display !== 'none',
  };
}

// ── Colors ──

const NAMED: Record<string, string> = {
  black: '#000000',
  white: '#ffffff',
  red: '#ff0000',
  green: '#008000',
  blue: '#0000ff',
  yellow: '#ffff00',
  orange: '#ffa500',
  purple: '#800080',
  gray: '#808080',
  grey: '#808080',
  silver: '#c0c0c0',
  lightgray: '#d3d3d3',
  lightgrey: '#d3d3d3',
  darkgray: '#a9a9a9',
  darkgrey: '#a9a9a9',
  dimgray: '#696969',
  navy: '#000080',
  teal: '#008080',
  maroon: '#800000',
  olive: '#808000',
  lime: '#00ff00',
  aqua: '#00ffff',
  cyan: '#00ffff',
  magenta: '#ff00ff',
  fuchsia: '#ff00ff',
  brown: '#a52a2a',
  pink: '#ffc0cb',
  gold: '#ffd700',
  steelblue: '#4682b4',
  crimson: '#dc143c',
  darkblue: '#00008b',
  darkred: '#8b0000',
  darkgreen: '#006400',
  whitesmoke: '#f5f5f5',
  gainsboro: '#dcdcdc',
};

export interface Paint {
  kind: 'none' | 'color';
  rgb?: Rgb;
  /** Alpha from the color itself (rgba / #rrggbbaa / transparent). */
  alpha: number;
  /** Paint server id when the paint was `url(#id)`. */
  server?: string;
}

export function parseColor(v: string | undefined): Paint {
  if (!v) return { kind: 'none', alpha: 0 };
  const s = v.trim().toLowerCase();
  if (s === 'none' || s === 'transparent') return { kind: 'none', alpha: 0 };
  let hex = NAMED[s] ?? s;
  if (hex.startsWith('#')) {
    hex = hex.slice(1);
    if (hex.length === 3 || hex.length === 4) hex = hex.split('').map((c) => c + c).join('');
    if (hex.length === 6 || hex.length === 8) {
      const r = parseInt(hex.slice(0, 2), 16);
      const g = parseInt(hex.slice(2, 4), 16);
      const b = parseInt(hex.slice(4, 6), 16);
      const a = hex.length === 8 ? parseInt(hex.slice(6, 8), 16) / 255 : 1;
      if ([r, g, b].every(Number.isFinite)) return { kind: 'color', rgb: { r, g, b }, alpha: a };
    }
    return { kind: 'none', alpha: 0 };
  }
  const m = s.match(/^rgba?\(([^)]*)\)$/);
  if (m) {
    const parts = m[1].split(/[\s,/]+/).filter(Boolean);
    const ch = (p: string) => (p.endsWith('%') ? (parseFloat(p) / 100) * 255 : parseFloat(p));
    const r = ch(parts[0] ?? '0');
    const g = ch(parts[1] ?? '0');
    const b = ch(parts[2] ?? '0');
    let a = 1;
    if (parts[3] !== undefined) a = parts[3].endsWith('%') ? parseFloat(parts[3]) / 100 : parseFloat(parts[3]);
    if ([r, g, b, a].every(Number.isFinite)) return { kind: 'color', rgb: { r, g, b }, alpha: a };
  }
  const u = s.match(/^url\(\s*['"]?#([^'")]+)['"]?\s*\)/);
  if (u) return { kind: 'color', alpha: 1, server: u[1] };
  return { kind: 'none', alpha: 0 };
}

/** Resolves a gradient or pattern reference to the average of its stop colors. */
export function resolvePaintServer(id: string, byId: Map<string, XmlElement>, sheet: StyleSheet, depth = 0): Rgb | null {
  const el = byId.get(id);
  if (!el || depth > 4) return null;
  const stops: Rgb[] = [];
  for (const c of el.children) {
    if (c.type !== 'element' || c.name !== 'stop') continue;
    const d = declaredStyle(c, sheet);
    const p = parseColor(d['stop-color'] ?? 'black');
    if (p.rgb) stops.push(p.rgb);
  }
  if (stops.length === 0) {
    const href = el.attrs.href ?? el.attrs['xlink:href'];
    if (href?.startsWith('#')) return resolvePaintServer(href.slice(1), byId, sheet, depth + 1);
    return null;
  }
  const n = stops.length;
  return {
    r: stops.reduce((a, s) => a + s.r, 0) / n,
    g: stops.reduce((a, s) => a + s.g, 0) / n,
    b: stops.reduce((a, s) => a + s.b, 0) / n,
  };
}

export function rgbHex(c: Rgb): string {
  const h = (v: number) => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, '0');
  return `#${h(c.r)}${h(c.g)}${h(c.b)}`.toUpperCase();
}

/** Rec. 709 luma of the gamma-encoded values, on 0–255: a quick light or dark reading (near-white fills, solid or pale swatches). Grayscale separation is measured in L* (toLab). */
export function grayLevel(c: Rgb): number {
  return 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;
}

function srgbToLinear(v: number): number {
  const s = v / 255;
  return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
}

/** CIE L*a*b* (D65). */
export function toLab(c: Rgb): { L: number; a: number; b: number } {
  const r = srgbToLinear(c.r);
  const g = srgbToLinear(c.g);
  const b = srgbToLinear(c.b);
  const X = (0.4124 * r + 0.3576 * g + 0.1805 * b) / 0.95047;
  const Y = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  const Z = (0.0193 * r + 0.1192 * g + 0.9505 * b) / 1.08883;
  const f = (t: number) => (t > 216 / 24389 ? Math.cbrt(t) : (24389 / 27 * t + 16) / 116);
  const fx = f(X);
  const fy = f(Y);
  const fz = f(Z);
  return { L: 116 * fy - 16, a: 500 * (fx - fy), b: 200 * (fy - fz) };
}

/** CIE76 color difference (ΔE*ab); adequate for "same color or not" decisions. */
export function deltaE(c1: Rgb, c2: Rgb): number {
  const a = toLab(c1);
  const b = toLab(c2);
  return Math.hypot(a.L - b.L, a.a - b.a, a.b - b.b);
}

/** Chroma in Lab: low values are grays, which never need a legend entry. */
export function chroma(c: Rgb): number {
  const l = toLab(c);
  return Math.hypot(l.a, l.b);
}

/** Alpha-composite `c` with opacity `a` over white. */
export function overWhite(c: Rgb, a: number): Rgb {
  return { r: c.r * a + 255 * (1 - a), g: c.g * a + 255 * (1 - a), b: c.b * a + 255 * (1 - a) };
}
