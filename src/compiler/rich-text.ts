/**
 * Rich label text: the one parser measurement and emission share.
 *
 * - `$…$` is inline TeX (typeset by math.ts). A `$` opens math only when the next character is not
 *   a space, and closes it only when the previous character is not a space and the next is not a
 *   digit, so prices like "$5 vs $10" stay text. `\$` is a literal dollar sign.
 * - Outside math, `x_{t}` and `R^{d}` are sub- and superscripts; braces are matched, so scripts nest
 *   (`x_{t_{k}}`). `x_{i}^{2}` stacks both scripts on the same base, as TeX does. Unbalanced
 *   markup stays literal text, and so does a text run with a TeX command (`\mathbf{x}_{t}` outside
 *   `$…$` is drawn as written, not half typeset).
 * - Text runs are normalized: NFC, whitespace collapsed (as SVG renders it), presentation-form
 *   ligatures (`ﬃ`, pasted from PDFs) spelled out as letters the font ligates itself, `--` → en dash,
 *   `---` → em dash, numeric ranges `1-4` → `1–4`, a hyphen before a number at the start of a term
 *   → minus sign (`-0.5` → `−0.5`), and `×` between operands gets a thin space on each side.
 */

export type ScriptStep = 'sub' | 'sup';

export type RichPiece =
  | { kind: 'text'; text: string; path: ScriptStep[] }
  | { kind: 'math'; tex: string }
  | { kind: 'stack'; sub: string; sup: string; path: ScriptStep[] };

/** Size of a script level relative to the base: TeX's text / script / scriptscript ratios. */
export function scriptSizeFactor(level: number): number {
  return level <= 0 ? 1 : level === 1 ? 0.7 : 0.5;
}

/** Baseline offsets, in units of the parent run's size (positive = up). */
export const SCRIPT_SHIFT = { sub: -0.16, sup: 0.36, stackSub: -0.22, stackSup: 0.4 } as const;

const THIN = ' ';

/**
 * Characters an XML document cannot contain: C0 controls other than tab, line feed and carriage
 * return (a TeX command written with one backslash in JSON, `"\beta"`, starts with U+0008),
 * unpaired surrogates, and the noncharacters U+FFFE and U+FFFF.
 */
const XML_ILLEGAL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;

/** `s` without the characters an XML document cannot contain, so the SVG it is written into stays well-formed. */
export function stripXmlIllegal(s: string): string {
  return s.replace(XML_ILLEGAL, '');
}

/** Typographic normalization of a text run (never applied to math or monospace text). */
export function normalizeText(t: string): string {
  let s = stripXmlIllegal(t)
    .normalize('NFC')
    .replace(/\s+/g, ' ')
    .replace(/[\uFB00-\uFB06]/g, (lig) => lig.normalize('NFKC'));
  if (!/[-×]/.test(s)) return s;
  s = s.replace(/---/g, '—').replace(/--/g, '–');
  // Numeric ranges, not dates or identifiers: 1-4, 0.5-1.0 (x86-64 and 2026-12-01 stay as written).
  s = s.replace(/(^|[^\p{L}\p{N}_.\-–])(\d+(?:\.\d+)?)-(\d+(?:\.\d+)?)(?![\p{L}\p{N}_.\-])/gu, '$1$2–$3');
  // A hyphen opening a negative number: -0.5, (-1, 1), = -3.
  s = s.replace(/(^|[\s([{=,:;<>±–])-(?=\d)/g, '$1−');
  // Multiplication between operands: t×h, T × H, 8×8 all become thin-spaced.
  s = s.replace(/([\p{L}\p{N})\]}′'])\s*×\s*(?=[\p{L}\p{N}([{])/gu, `$1${THIN}×${THIN}`);
  return s;
}

/** Index of the `}` matching the `{` at `open`, or -1. */
function matchBrace(s: string, open: number): number {
  let depth = 0;
  for (let i = open; i < s.length; i++) {
    const c = s[i];
    if (c === '\\') {
      i++;
      continue;
    }
    if (c === '{') depth++;
    else if (c === '}') {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

/** Index of the `$` closing inline math opened at `open`, or -1. */
export function findMathClose(s: string, open: number): number {
  const next = s[open + 1];
  if (next === undefined || /\s/.test(next) || next === '$') return -1;
  for (let j = open + 1; j < s.length; j++) {
    const c = s[j];
    if (c === '\\') {
      j++;
      continue;
    }
    if (c === '$') {
      if (/\s/.test(s[j - 1]) || /\d/.test(s[j + 1] ?? '')) continue;
      return j;
    }
  }
  return -1;
}

const hasMarkup = (s: string) => s.includes('$') || s.includes('_{') || s.includes('^{');

function isSimpleScript(s: string): boolean {
  return !hasMarkup(s) && !s.includes('{') && !s.includes('}');
}

/**
 * A label split into inline math (`$…$`) and the text runs between, left to right. Script braces
 * are skipped whole, so a `$` inside `x_{…}` stays part of the script, as the parser treats it.
 */
function splitMath(s: string): { text: string; math: boolean }[] {
  const segs: { text: string; math: boolean }[] = [];
  let start = 0;
  for (let i = 0; i < s.length; ) {
    const ch = s[i];
    if (ch === '\\' && s[i + 1] === '$') {
      i += 2;
      continue;
    }
    if (ch === '$') {
      const close = findMathClose(s, i);
      if (close > 0) {
        if (i > start) segs.push({ text: s.slice(start, i), math: false });
        segs.push({ text: s.slice(i + 1, close), math: true });
        i = close + 1;
        start = i;
        continue;
      }
    }
    if ((ch === '_' || ch === '^') && s[i + 1] === '{') {
      const end = matchBrace(s, i + 1);
      if (end > 0) {
        i = end + 1;
        continue;
      }
    }
    i++;
  }
  if (start < s.length) segs.push({ text: s.slice(start), math: false });
  return segs;
}

/**
 * A TeX control word (`\mathbf`, `\sum_i`). Outside `$…$` it is not interpreted, so a text run that
 * has one is drawn as written: turning its `_{…}` into real scripts would set `\mathbf{x}` beside a
 * typeset subscript, half TeX and half source.
 */
const CONTROL_WORD = /\\[A-Za-z]/;

/** Text (no math) into pieces: `\$` as a dollar sign, and `_{…}` / `^{…}` as scripts when `scripts`. */
function parseInto(s: string, path: ScriptStep[], out: RichPiece[], scripts: boolean): void {
  let buf = '';
  const flush = () => {
    if (buf) out.push({ kind: 'text', text: normalizeText(buf), path });
    buf = '';
  };
  for (let i = 0; i < s.length; ) {
    const ch = s[i];
    if (ch === '\\' && s[i + 1] === '$') {
      buf += '$';
      i += 2;
      continue;
    }
    if (scripts && (ch === '_' || ch === '^') && s[i + 1] === '{') {
      const end = matchBrace(s, i + 1);
      if (end > 0) {
        const content = s.slice(i + 2, end);
        const other = ch === '_' ? '^' : '_';
        if (s[end + 1] === other && s[end + 2] === '{') {
          const end2 = matchBrace(s, end + 2);
          const content2 = end2 > 0 ? s.slice(end + 3, end2) : '';
          if (end2 > 0 && isSimpleScript(content) && isSimpleScript(content2) && content && content2) {
            flush();
            const [sub, sup] = ch === '_' ? [content, content2] : [content2, content];
            out.push({ kind: 'stack', sub: normalizeText(sub), sup: normalizeText(sup), path });
            i = end2 + 1;
            continue;
          }
        }
        flush();
        parseInto(content, [...path, ch === '_' ? 'sub' : 'sup'], out, true);
        i = end + 1;
        continue;
      }
    }
    buf += ch;
    i++;
  }
  flush();
}

const parseCache = new Map<string, RichPiece[]>();

/** Pieces of a rich label, left to right. */
export function parseRich(src: string): RichPiece[] {
  const hit = parseCache.get(src);
  if (hit) return hit;
  const out: RichPiece[] = [];
  if (!hasMarkup(src) && !src.includes('\\$')) {
    if (src) out.push({ kind: 'text', text: normalizeText(src), path: [] });
  } else {
    for (const seg of splitMath(src)) {
      if (seg.math) out.push({ kind: 'math', tex: seg.text });
      else parseInto(seg.text, [], out, !CONTROL_WORD.test(seg.text));
    }
  }
  if (parseCache.size > 5000) parseCache.clear();
  parseCache.set(src, out);
  return out;
}

/** True when the label has inline TeX. */
export function hasInlineMath(src: string): boolean {
  return parseRich(src).some((p) => p.kind === 'math');
}

/**
 * Breakable words of a label: split at spaces outside `$…$` and outside script braces, so math and
 * scripts never break across lines.
 */
export function splitWords(src: string): string[] {
  const words: string[] = [];
  let cur = '';
  let depth = 0;
  let inMath = false;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (c === '\\') {
      cur += c + (src[i + 1] ?? '');
      i++;
      continue;
    }
    if (c === '$' && depth === 0) {
      if (!inMath && findMathClose(src, i) > 0) inMath = true;
      else if (inMath) inMath = false;
    } else if (!inMath && c === '{' && (src[i - 1] === '_' || src[i - 1] === '^' || depth > 0)) depth++;
    else if (!inMath && c === '}' && depth > 0) depth--;
    if (/\s/.test(c) && depth === 0 && !inMath) {
      if (cur) words.push(cur);
      cur = '';
      continue;
    }
    cur += c;
  }
  if (cur) words.push(cur);
  return words;
}
