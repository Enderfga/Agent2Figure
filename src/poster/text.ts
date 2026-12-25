import { findMathClose } from '../compiler/rich-text.js';
import { layoutRichLine, measureTextWidth } from '../compiler/text-measure.js';
import { TEXT_ASCENT, TEXT_DESCENT } from '../compiler/primitives/shared.js';
import type { PosterTypeStyle } from './schema.js';

/** A stretch of one weight, placed from the start of its line. */
export interface Run {
  text: string;
  bold: boolean;
  strong: boolean;
  /** Color name or hex of a `{color|…}` span. */
  color?: string;
  /** Set on a highlighted `==…==` span. */
  mark?: boolean;
  x: number;
  w: number;
}
export interface Line {
  runs: Run[];
  w: number;
}
export interface Paragraph {
  lines: Line[];
  size: number;
  lineHeight: number;
  /** First baseline, from the top of the block. */
  ascent: number;
  height: number;
  /** Widest word when it does not fit the width. */
  tooWide?: string;
}

interface Piece {
  text: string;
  strong: boolean;
  color?: string;
  mark?: boolean;
}
interface Word {
  pieces: Piece[];
  w: number;
}

const COLOR_OPEN = /^\{(#[0-9A-Fa-f]{6}|[A-Za-z][\w-]*)\|/;

/**
 * Splits text into paragraphs of words of styled pieces: `**bold**`, `==highlight==` and
 * `{color|text}` may cover part of a word or run over several, and nest. A marker opens only when it
 * is followed by a character and closed later on, so `a == b` and `x**2` stay as written; `\*`, `\=`,
 * `\{` and `\$` are the characters themselves. Math is kept whole.
 */
function parseInline(text: string): Piece[][][] {
  const paras: Piece[][][] = [[[]]];
  let strong = false;
  let mark = false;
  /** Open color spans, each with the plain braces open inside it. */
  const colors: Array<{ color: string; depth: number }> = [];
  let buf = '';
  const words = () => paras[paras.length - 1];
  const flush = () => {
    const color = colors[colors.length - 1]?.color;
    if (buf) words()[words().length - 1].push({ text: buf, strong, ...(color ? { color } : {}), ...(mark ? { mark: true } : {}) });
    buf = '';
  };
  const toggles = (sign: string, i: number, open: boolean): boolean => {
    if (!text.startsWith(sign, i)) return false;
    if (open) return !/\s/.test(text[i - 1] ?? ' ');
    if (/\s/.test(text[i + 2] ?? ' ')) return false;
    for (let j = text.indexOf(sign, i + 2); j > 0; j = text.indexOf(sign, j + 1)) if (j > i + 2 && !/\s/.test(text[j - 1]) && text[j - 1] !== '\\') return true;
    return false;
  };
  for (let i = 0; i < text.length; ) {
    const c = text[i];
    const top = colors[colors.length - 1];
    const math = c === '$' ? findMathClose(text, i) : -1;
    const colorOpen = c === '{' ? COLOR_OPEN.exec(text.slice(i)) : null;
    if (c === '\\' && /[*={}]/.test(text[i + 1] ?? '')) {
      buf += text[i + 1];
      i += 2;
    } else if (c === '\\' && text[i + 1] === '$') {
      buf += '\\$';
      i += 2;
    } else if (math > 0) {
      buf += text.slice(i, math + 1);
      i = math + 1;
    } else if (c === '$') {
      buf += '\\$';
      i++;
    } else if (/\s/.test(c)) {
      flush();
      if (c === '\n') paras.push([[]]);
      else if (words()[words().length - 1].length) words().push([]);
      i++;
    } else if (toggles('**', i, strong)) {
      flush();
      strong = !strong;
      i += 2;
    } else if (toggles('==', i, mark)) {
      flush();
      mark = !mark;
      i += 2;
    } else if (colorOpen) {
      flush();
      colors.push({ color: colorOpen[1], depth: 0 });
      i += colorOpen[0].length;
    } else if (top && c === '}' && top.depth === 0) {
      flush();
      colors.pop();
      i++;
    } else {
      if (top && c === '{') top.depth++;
      if (top && c === '}') top.depth--;
      buf += c;
      i++;
    }
  }
  flush();
  return paras.map((ws) => ws.filter((w) => w.length > 0));
}

/** The colors named by `{color|…}` spans of a text. */
export function inlineColors(text: string): string[] {
  return [...new Set(parseInline(text).flat(2).flatMap((p) => (p.color ? [p.color] : [])))];
}

/** Whether any of a text is bold or highlighted. */
export const hasStrong = (text: string): boolean => parseInline(text).flat(2).some((p) => p.strong);
export const hasMark = (text: string): boolean => parseInline(text).flat(2).some((p) => p.mark);

/** Text without its inline markup (its math and scripts stay). */
export function plainPoster(text: string): string {
  return parseInline(text)
    .map((ws) => ws.map((w) => w.map((p) => p.text).join('')).join(' '))
    .join('\n');
}

const sameLook = (a: Piece, b: Piece) => a.strong === b.strong && a.color === b.color && a.mark === b.mark;

function pieceWidth(p: Piece, size: number, style: PosterTypeStyle): number {
  return measureTextWidth(p.text, size, { bold: style.bold || p.strong, italic: style.italic });
}

/**
 * Breaks words into lines by least squared slack over the whole paragraph (not greedily), so a
 * paragraph has no ragged hole and does not end in a single short word. `balance` counts the last
 * line like any other.
 */
function breakLines(words: Word[], width: number, space: number, balance: boolean): Word[][] {
  const n = words.length;
  const best = new Array<number>(n + 1).fill(Infinity);
  const from = new Array<number>(n + 1).fill(0);
  best[0] = 0;
  for (let end = 1; end <= n; end++) {
    let w = -space;
    for (let start = end - 1; start >= 0; start--) {
      w += words[start].w + space;
      if (w > width && start < end - 1) break;
      const slack = Math.max(0, width - w) / width;
      const last = end === n;
      // Every line costs a little, so a paragraph never takes one more line than it needs
      let cost = best[start] + 1 + (last && !balance ? (w < width * 0.15 && start > 0 ? 0.03 : 0) : slack * slack);
      if (w > width) cost += 100;
      if (cost < best[end]) {
        best[end] = cost;
        from[end] = start;
      }
    }
  }
  const out: Word[][] = [];
  for (let end = n; end > 0; end = from[end]) out.unshift(words.slice(from[end], end));
  return out;
}

export function setParagraph(text: string, width: number, style: PosterTypeStyle): Paragraph {
  const size = style.pt;
  const opts = { bold: style.bold, italic: style.italic };
  const space = measureTextWidth('n n', size, opts) - 2 * measureTextWidth('n', size, opts);
  const lines: Line[] = [];
  let tooWide: string | undefined;
  let lineHeight = size * (style.lineHeight ?? 1.25);
  let ascent = size * TEXT_ASCENT;
  for (const para of parseInline(text)) {
    const words: Word[] = para.map((pieces) => ({ pieces, w: pieces.reduce((acc, p) => acc + pieceWidth(p, size, style), 0) }));
    for (const w of words) if (w.w > width + 0.01) tooWide ??= w.pieces.map((p) => p.text).join('');
    for (const line of breakLines(words, width, space, style.balance ?? false)) {
      const runs: Run[] = [];
      line.forEach((word, wi) => {
        word.pieces.forEach((p, pi) => {
          const prev = runs[runs.length - 1];
          const gap = wi > 0 && pi === 0 ? ' ' : '';
          if (prev && sameLook(prev, p)) prev.text += gap + p.text;
          else runs.push({ ...p, bold: Boolean(style.bold || p.strong), x: gap ? 1 : 0, w: 0 });
        });
      });
      let x = 0;
      for (const r of runs) {
        x += r.x ? space : 0;
        r.x = x;
        r.w = measureTextWidth(r.text, size, { bold: r.bold, italic: style.italic });
        x += r.w;
        const l = layoutRichLine(r.text, size, { bold: r.bold, italic: style.italic });
        if (l.hasMath) {
          lineHeight = Math.max(lineHeight, l.ascent + l.descent + size * 0.12);
          if (lines.length === 0) ascent = Math.max(ascent, l.ascent);
        }
      }
      lines.push({ runs, w: x });
    }
  }
  return { lines, size, lineHeight, ascent, height: ascent + (lines.length - 1) * lineHeight + size * (style.digits ? 0.04 : TEXT_DESCENT), tooWide };
}

export function wordCount(text: string): number {
  return plainPoster(text).split(/\s+/).filter(Boolean).length;
}

