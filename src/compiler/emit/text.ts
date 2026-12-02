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

const RICH_MARKER = 'data-a2f-rich';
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

interface Segment {
  line: RichLine;
  offset: number;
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

function finalizeElement(whole: string, attrStr: string, inner: string): string {
  const attrs = parseAttrs(attrStr);
  const get = (k: string) => attrs.find(([n]) => n === k)?.[1];
  const family = get('font-family') ?? '';
  if (/Mono|monospace/.test(family) || /\bmono\b/.test(get('class') ?? '')) return whole;
  const size = parseFloat(get('font-size') ?? '');
  if (!Number.isFinite(size) || size <= 0) return whole;

  // The element's content: escaped plain text and rich markers, nothing else.
  const parts: { src: string; rich: boolean }[] = [];
  const markerRe = new RegExp(`<tspan ${RICH_MARKER}="([^"]*)">[^<]*</tspan>`, 'g');
  let last = 0;
  for (const m of inner.matchAll(markerRe)) {
    if (m.index! > last) parts.push({ src: inner.slice(last, m.index), rich: false });
    parts.push({ src: unesc(m[1]), rich: true });
    last = m.index! + m[0].length;
  }
  if (last < inner.length) parts.push({ src: inner.slice(last), rich: false });
  if (parts.some((p) => !p.rich && p.src.includes('<'))) return whole;

  const weight = get('font-weight') ?? '400';
  const opts: LayoutOpts = {
    bold: weight === 'bold' || (/^\d+$/.test(weight) && Number(weight) >= 600),
    italic: get('font-style') === 'italic',
  };
  const segments: Segment[] = [];
  let offset = 0;
  for (const p of parts) {
    const src = p.rich ? p.src : unesc(p.src);
    if (!src) continue;
    const line = layoutRichLine(src, size, { ...opts, literal: !p.rich });
    segments.push({ line, offset });
    offset += line.width;
  }
  const needsSymbol = segments.some((s) => s.line.items.some((it) => it.kind === 'text' && it.symbol));
  const needsScripts = segments.some((s) => s.line.items.some((it) => it.kind === 'text' && (it.rise !== 0 || it.sizePx !== size)));
  const positioned = segments.some((s) => s.line.hasMath || s.line.hasStack);
  if (!positioned && !needsSymbol && !needsScripts && !parts.some((p) => p.rich)) return whole;

  if (!positioned) {
    const content = segments.map((s) => runsOf(s.line).map((r) => inlineRun(r, size)).join('')).join('');
    return `<text${attrStr}>${content}</text>`;
  }

  // Math or stacked scripts: every run placed at its own x, left-aligned.
  const total = offset;
  const anchor = get('text-anchor') ?? 'start';
  const x0 = parseFloat(get('x') ?? '0') - (anchor === 'middle' ? total / 2 : anchor === 'end' ? total : 0);
  const baseline = parseFloat(get('y') ?? '0') + (parseFloat(get('dy') ?? '0') || 0);
  const fill = get('fill') ?? '#000000';
  const transform = get('transform');
  const keep = attrs.filter(([k]) => !['x', 'y', 'dx', 'dy', 'text-anchor', 'transform', 'class'].includes(k));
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
