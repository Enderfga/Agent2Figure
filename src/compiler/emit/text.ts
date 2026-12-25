import type { ComputedTextBlock } from '../layout.js';
import type { MathBox } from '../math.js';
import { normalizeText, stripXmlIllegal } from '../rich-text.js';
import { FONT_FAMILY, type LayoutOpts, type RichLine, SYMBOL_FONT_FAMILY, layoutRichLine } from '../text-measure.js';

/**
 * Escapes a string for use as SVG text content or an attribute value. Characters XML cannot hold
 * (control characters, unpaired surrogates) are dropped, so the document always parses.
 */
export function esc(s: string): string {
  return stripXmlIllegal(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function unesc(s: string): string {
  return s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#(\d+);/g, (_m, d: string) => String.fromCodePoint(Number(d)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, h: string) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&amp;/g, '&');
}

/** Attribute carrying the source of a rich label until finalizeText resolves it. */
export const RICH_MARKER = 'data-a2f-rich';
const hasMarkup = (s: string) => s.includes('$') || s.includes('_{') || s.includes('^{');

/**
 * Content of a `<text>` element for a rich label (`$…$` math, `x_{t}` / `R^{d}` scripts). Plain text
 * comes back escaped and typographically normalized. Rich text comes back as a marker carrying the
 * source, which finalizeText() resolves once the enclosing element's font size is known: scripts
 * become tspans with absolute sizes and baseline offsets, math becomes outlined `a2f-math` groups.
 */
export function formatRichText(text: string): string {
  if (!hasMarkup(text)) return esc(normalizeText(text));
  return `<tspan ${RICH_MARKER}="${esc(text)}">${esc(normalizeText(text))}</tspan>`;
}

/**
 * Pushes one bold, horizontally centered `<text>` per line of `block`, the first on baseline `y`,
 * each next one a line height lower. Returns the baseline that follows the last line.
 */
export function emitCenteredBoldLines(out: string[], block: ComputedTextBlock, cx: number, y: number, fill: string): number {
  let ty = y;
  for (const line of block.lines) {
    out.push(
      `<text x="${cx.toFixed(1)}" y="${ty.toFixed(1)}" font-family="${FONT_FAMILY}" font-size="${block.fontSize}" font-weight="700" fill="${fill}" text-anchor="middle">${formatRichText(line)}</text>`,
    );
    ty += block.lineHeight;
  }
  return ty;
}

const f2 = (v: number) => String(Math.round(v * 100) / 100);

/**
 * An outlined TeX box at pen position (x, baseline): `<g class="a2f-math">` with the TeX source in
 * `data-a2f-tex`, `aria-label` and `<title>`, and its ink box in `data-a2f-bbox` (user units).
 */
export function emitMathGroup(
  box: MathBox,
  tex: string,
  x: number,
  baseline: number,
  sizePx: number,
  fill: string,
  extraAttrs = '',
): string {
  const w = box.width * sizePx;
  const top = baseline - box.ascent * sizePx;
  const h = (box.ascent + box.depth) * sizePx;
  const s = sizePx / 1000;
  return (
    `<g class="a2f-math" data-a2f-tex="${esc(tex)}" data-a2f-bbox="${f2(x)} ${f2(top)} ${f2(w)} ${f2(h)}" ` +
    `role="img" aria-label="${esc(tex)}" fill="${fill}"${extraAttrs} transform="translate(${f2(x)} ${f2(baseline)}) scale(${Number(s.toFixed(6))})">` +
    `<title>${esc(tex)}</title>${box.body.replace(/currentColor/g, fill)}</g>`
  );
}

// ── Finalize pass ──

function parseAttrs(attrStr: string): [string, string][] {
  return [...attrStr.matchAll(/([\w:-]+)="([^"]*)"/g)].map((m) => [m[1], m[2]]);
}

const attrsToString = (attrs: [string, string][]) => attrs.map(([k, v]) => ` ${k}="${v}"`).join('');

/** One stretch of a `<text>` element's content, unescaped: literal text, or a rich source (formatRichText). */
export interface TextPart {
  src: string;
  rich: boolean;
}

/** A laid-out stretch of a label and its pen offset from the start of the line. */
export interface TextSegment {
  line: RichLine;
  offset: number;
}

/** A `<text>` element as drawn: where its line sits, how it is set, and its laid-out content. */
export interface TextElement {
  x: number;
  baseline: number;
  anchor: string;
  sizePx: number;
  bold: boolean;
  italic: boolean;
  fill: string;
  segments: TextSegment[];
  /** Advance width of the whole line. */
  width: number;
}

/**
 * Reads one line of label text: its attributes and its content, laid out in the face that draws it.
 * Every output format goes through this, so they agree on what a label says and how wide it is.
 * Null for text that is not set as a label (monospace, or no font size): it is drawn as written.
 */
export function parseTextElement(get: (attr: string) => string | undefined, parts: TextPart[]): TextElement | null {
  const family = get('font-family') ?? '';
  if (/Mono|monospace/.test(family) || /\bmono\b/.test(get('class') ?? '')) return null;
  const sizePx = parseFloat(get('font-size') ?? '');
  if (!Number.isFinite(sizePx) || sizePx <= 0) return null;
  const weight = get('font-weight') ?? '400';
  const bold = weight === 'bold' || (/^\d+$/.test(weight) && Number(weight) >= 600);
  const italic = get('font-style') === 'italic';
  const segments: TextSegment[] = [];
  let width = 0;
  for (const p of parts) {
    if (!p.src) continue;
    const line = layoutRichLine(p.src, sizePx, { bold, italic, literal: !p.rich });
    segments.push({ line, offset: width });
    width += line.width;
  }
  return {
    x: parseFloat(get('x') ?? '0'),
    baseline: parseFloat(get('y') ?? '0') + (parseFloat(get('dy') ?? '0') || 0),
    anchor: get('text-anchor') ?? 'start',
    sizePx,
    bold,
    italic,
    fill: get('fill') ?? '#000000',
    segments,
    width,
  };
}

/** Joins consecutive body-face items of the same size and rise into one run. */
function runsOf(line: RichLine): { text: string; size: number; rise: number; symbol: boolean }[] {
  const out: { text: string; size: number; rise: number; symbol: boolean }[] = [];
  for (const it of line.items) {
    if (it.kind !== 'text') continue;
    const last = out[out.length - 1];
    if (last && last.size === it.sizePx && last.rise === it.rise && last.symbol === it.symbol) last.text += it.text;
    else out.push({ text: it.text, size: it.sizePx, rise: it.rise, symbol: it.symbol });
  }
  return out;
}

function inlineRun(r: { text: string; size: number; rise: number; symbol: boolean }, baseSize: number): string {
  const attrs: string[] = [];
  if (r.size !== baseSize) attrs.push(`font-size="${f2(r.size)}"`);
  if (r.rise !== 0) attrs.push(`baseline-shift="${f2(r.rise)}"`);
  if (r.symbol) attrs.push(`font-family="${SYMBOL_FONT_FAMILY}"`);
  if (r.rise !== 0 || r.size < baseSize) attrs.push('data-a2f-script="1"');
  return attrs.length === 0 ? esc(r.text) : `<tspan ${attrs.join(' ')}>${esc(r.text)}</tspan>`;
}

/** The content of a `<text>` element: escaped plain text and rich markers; null when it holds anything else. */
function textParts(inner: string): TextPart[] | null {
  const parts: TextPart[] = [];
  const plain = (escaped: string): boolean => {
    if (escaped.includes('<')) return false;
    if (escaped) parts.push({ src: unesc(escaped), rich: false });
    return true;
  };
  const markerRe = new RegExp(`<tspan ${RICH_MARKER}="([^"]*)">[^<]*</tspan>`, 'g');
  let last = 0;
  for (const m of inner.matchAll(markerRe)) {
    if (!plain(inner.slice(last, m.index))) return null;
    parts.push({ src: unesc(m[1]), rich: true });
    last = m.index! + m[0].length;
  }
  return plain(inner.slice(last)) ? parts : null;
}

/** Letter pairs the bundled Carlito joins into one glyph. */
const LIGATURE = /f[bfhijklt]|t[fit]/;

function finalizeElement(whole: string, attrStr: string, inner: string): string {
  const attrs = parseAttrs(attrStr);
  const get = (k: string) => attrs.find(([n]) => n === k)?.[1];
  const parts = textParts(inner);
  const el = parts && parseTextElement(get, parts);
  if (!parts || !el) return whole;
  const { sizePx: size, segments } = el;
  const opts: LayoutOpts = { bold: el.bold, italic: el.italic };
  const needsSymbol = segments.some((s) => s.line.items.some((it) => it.kind === 'text' && it.symbol));
  const needsScripts = segments.some((s) => s.line.items.some((it) => it.kind === 'text' && (it.rise !== 0 || it.sizePx !== size)));
  // resvg drops a whole <text> that mixes two faces when one of its body runs forms a ligature: such
  // runs are placed one by one instead
  // (Only text this compiler wrote, whose position and anchor are all its own: a label in someone's
  // artwork may take them from a group or a style.)
  const ours = get('style') === undefined && unesc(get('font-family') ?? '') === unesc(FONT_FAMILY);
  const ligature = needsSymbol && ours && segments.some((s) => s.line.items.some((it) => it.kind === 'text' && !it.symbol && LIGATURE.test(it.text)));
  const positioned = ligature || segments.some((s) => s.line.hasMath || s.line.hasStack);
  if (!positioned && !needsSymbol && !needsScripts && !parts.some((p) => p.rich)) return whole;

  if (!positioned) {
    const content = segments.map((s) => runsOf(s.line).map((r) => inlineRun(r, size)).join('')).join('');
    return `<text${attrStr}>${content}</text>`;
  }

  // Math, stacked scripts, or symbols beside ligatures: every run placed at its own x, left-aligned.
  const { width: total, anchor, baseline, fill } = el;
  const x0 = el.x - (anchor === 'middle' ? total / 2 : anchor === 'end' ? total : 0);
  const transform = get('transform');
  const keep = attrs.filter(([k]) => !['x', 'y', 'dx', 'dy', 'text-anchor', 'transform', 'class', 'textLength', 'lengthAdjust'].includes(k));
  const opacityAttrs = attrsToString(attrs.filter(([k]) => k === 'opacity' || k === 'fill-opacity'));
  const out: string[] = [];
  for (const seg of segments) {
    for (const it of seg.line.items) {
      const x = x0 + seg.offset + it.x;
      if (it.kind === 'math') {
        out.push(emitMathGroup(it.box, it.tex, x, baseline - it.rise, it.sizePx, fill, opacityAttrs));
        continue;
      }
      const lead = it.text.match(/^\s*/)![0];
      const text = it.text.trim();
      if (!text) continue;
      const leadW = lead ? layoutRichLine(lead, it.sizePx, { ...opts, literal: true }).width : 0;
      const own = keep
        .filter(([k]) => k !== 'font-size')
        .concat([['font-size', f2(it.sizePx)]], it.rise !== 0 || it.sizePx < size ? [['data-a2f-script', '1']] : []);
      // The symbol face goes on a tspan: a `text { font-family }` style rule would override it on <text>.
      const content = it.symbol ? `<tspan font-family="${SYMBOL_FONT_FAMILY}">${esc(text)}</tspan>` : esc(text);
      out.push(`<text x="${f2(x + leadW)}" y="${f2(baseline - it.rise)}"${attrsToString(own)}>${content}</text>`);
    }
  }
  const cls = get('class');
  return `<g class="a2f-rich${cls ? ` ${cls}` : ''}"${transform ? ` transform="${transform}"` : ''}>${out.join('')}</g>`;
}

/**
 * Resolves every `<text>` of an SVG document against the font it is set in: rich markers from
 * formatRichText become absolute-size script tspans or positioned math groups, and characters the
 * body face lacks are wrapped in the symbol face. Monospace text is left as written.
 */
export function finalizeText(svg: string): string {
  return svg.replace(/<text\b([^>]*)>([\s\S]*?)<\/text>/g, finalizeElement);
}
