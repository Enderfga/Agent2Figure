/**
 * Sanitizes an SVG document for inlining into a figure (the `symbol` primitive). The file is parsed
 * with the auditor's strict XML parser and rebuilt from an allowlist: drawing elements only, no
 * scripts, foreignObject, animation or event handlers, and no reference that leaves the file.
 *
 * Every attribute value, `style` declaration and `<style>` rule goes through one CSS tokenizer
 * (escapes decoded, quotes respected) and is kept only when each function in it is a non-fetching
 * one (colours, transforms, filters, shapes, math) or `url(#id)` naming an element the file itself
 * keeps. `href`s are fragments to such elements (or inline raster images). A `<use>` that would
 * expand itself (its target is itself, an ancestor, or reaches it through other `<use>`s) loses its
 * reference, and a drawing that expands to too many elements, or whose entity declarations expand
 * too far, is refused. Ids are prefixed per node with an injective encoding, so two symbols never
 * share an id and no symbol can name an id of the figure.
 *
 * The drawn bounds of the result (its ink: stroked or non-white filled shapes and images, transforms
 * applied) are measured once here, so the primitive can attach edges to what is drawn.
 */
import { entityExpansionBudget, parseXml, type XmlElement, type XmlNode } from '../audit/svg-dom.js';
import { type Box, type Mat, type Pt, IDENTITY, apply, boxOfPoints, ellipsePoints, matScale, mul, parsePathD, parseTransform, rectPoints, translate, unionBox } from '../audit/svg-geometry.js';
import { type ComputedStyle, ROOT_STYLE, StyleSheet, chroma, computeStyle, grayLevel, parseColor, parseLength, resolvePaintServer } from '../audit/svg-style.js';

export interface SanitizedSvg {
  viewBox: [number, number, number, number];
  /** Presentation attributes of the source root, for the wrapping group. */
  rootAttrs: string;
  /** Sanitized inner markup with ids prefixed. */
  body: string;
  /** What was removed, for diagnostics. */
  removed: string[];
  /** Bounds of the drawn ink in viewBox units, or null when nothing measurable is drawn. */
  ink: [number, number, number, number] | null;
}

/** Most elements a drawing may render once every `<use>` is expanded. */
export const MAX_EXPANDED_ELEMENTS = 100_000;
/** Deepest element nesting a drawing may have (the rebuilt tree is walked recursively). */
const MAX_NESTING = 256;
/** Deepest the rebuilt tree is walked with every `<use>` expanded (nesting plus use hops). */
const MAX_WALK_DEPTH = 1024;
/** Most rule-to-element checks spent folding a `<style>` sheet into inline styles. */
const MAX_STYLE_WORK = 5_000_000;
/** Distinct removals listed before the rest is summarized as "more". */
const MAX_NOTES = 16;

const ALLOWED_ELEMENTS = new Set([
  'svg',
  'g',
  'defs',
  'symbol',
  'use',
  'path',
  'rect',
  'circle',
  'ellipse',
  'line',
  'polyline',
  'polygon',
  'text',
  'tspan',
  'textPath',
  'linearGradient',
  'radialGradient',
  'stop',
  'clipPath',
  'mask',
  'pattern',
  'marker',
  'image',
  'filter',
  'feGaussianBlur',
  'feOffset',
  'feBlend',
  'feColorMatrix',
  'feComposite',
  'feFlood',
  'feMerge',
  'feMergeNode',
  'feMorphology',
  'feDropShadow',
]);
/** Elements whose children are kept while the element itself is dropped. */
const UNWRAPPED_ELEMENTS = new Set(['a', 'switch']);
/** Silently dropped (no visual content). */
const QUIET_ELEMENTS = new Set(['title', 'desc', 'metadata', 'style']);
/** Root attributes the wrapping group does not take (the drawing box is set by the primitive). */
const ROOT_SKIP_ATTRS = new Set(['width', 'height', 'viewBox', 'preserveAspectRatio', 'x', 'y', 'version', 'baseProfile', 'id', 'class', 'style', 'overflow', 'enable-background']);
/** Elements whose `href` is a reference the browser follows (all others may not carry one). */
const HREF_ELEMENTS = new Set(['use', 'image', 'linearGradient', 'radialGradient', 'pattern', 'filter', 'textPath']);
/** Elements that are only drawn through a reference, never where they stand. */
const NOT_RENDERED = new Set(['defs', 'clipPath', 'mask', 'marker', 'pattern', 'symbol', 'linearGradient', 'radialGradient', 'stop', 'filter']);
const SHAPES = new Set(['rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon', 'path', 'image']);
const RASTER_DATA_URI = /^data:image\/(png|jpe?g|gif|webp);base64,[A-Za-z0-9+/=\s]+$/i;

/** CSS functions that never fetch anything: colours, transforms, filter functions, basic shapes, math. */
const SAFE_FUNCTIONS = new Set([
  'rgb',
  'rgba',
  'hsl',
  'hsla',
  'hwb',
  'lab',
  'lch',
  'oklab',
  'oklch',
  'color',
  'color-mix',
  'matrix',
  'matrix3d',
  'translate',
  'translatex',
  'translatey',
  'translatez',
  'translate3d',
  'scale',
  'scalex',
  'scaley',
  'scalez',
  'scale3d',
  'rotate',
  'rotatex',
  'rotatey',
  'rotatez',
  'rotate3d',
  'skew',
  'skewx',
  'skewy',
  'perspective',
  'blur',
  'brightness',
  'contrast',
  'drop-shadow',
  'grayscale',
  'hue-rotate',
  'invert',
  'opacity',
  'saturate',
  'sepia',
  'inset',
  'circle',
  'ellipse',
  'polygon',
  'path',
  'rect',
  'xywh',
  'calc',
  'min',
  'max',
  'clamp',
]);

// ─── ids ─────────────────────────────────────────────────────────────────────

/**
 * An injective encoding of any string into `[A-Za-z0-9_]`: letters and digits stay, `_` becomes
 * `__`, `.` `_d`, `-` `_h`, anything else `_x` and six hex digits. It never produces `-`, so
 * `prefix-encoded` splits back at the first `-` after the prefix.
 */
export function encodeIdPart(s: string): string {
  let out = '';
  for (const ch of s) {
    if (/^[A-Za-z0-9]$/.test(ch)) out += ch;
    else if (ch === '_') out += '__';
    else if (ch === '.') out += '_d';
    else if (ch === '-') out += '_h';
    else out += `_x${ch.codePointAt(0)!.toString(16).padStart(6, '0')}`;
  }
  return out;
}

// ─── CSS tokens ──────────────────────────────────────────────────────────────

type TokenType =
  | 'ws'
  | 'ident'
  | 'function'
  | 'at'
  | 'hash'
  | 'string'
  | 'url'
  | 'num'
  | 'delim'
  | 'colon'
  | 'semicolon'
  | 'comma'
  | '('
  | ')'
  | '['
  | ']'
  | '{'
  | '}'
  | 'cdo'
  | 'cdc'
  | 'bad';

interface Token {
  type: TokenType;
  /** Name (escapes decoded) of an ident, function, at-keyword or hash; content of a string or url. */
  value: string;
  start: number;
  end: number;
}

const SINGLE_CHAR_TOKENS: Record<string, TokenType | undefined> = {
  '(': '(',
  ')': ')',
  '[': '[',
  ']': ']',
  '{': '{',
  '}': '}',
  ',': 'comma',
  ':': 'colon',
  ';': 'semicolon',
};

const isWs = (c: string | undefined) => c === ' ' || c === '\t' || c === '\n';
const isDigit = (c: string | undefined) => c !== undefined && c >= '0' && c <= '9';
const isHex = (c: string | undefined) => c !== undefined && /^[0-9A-Fa-f]$/.test(c);
const isNameStart = (c: string | undefined) => c !== undefined && (/^[A-Za-z_]$/.test(c) || c.charCodeAt(0) >= 0x80);
const isName = (c: string | undefined) => isNameStart(c) || isDigit(c) || c === '-';
const asciiLower = (s: string) => s.replace(/[A-Z]/g, (c) => c.toLowerCase());

/**
 * Tokenizes CSS as the CSS Syntax spec does for everything that decides what a browser fetches:
 * comments, strings, escapes (in names, strings and urls), `url(` with and without quotes, function
 * names, numbers and dimensions. Anything malformed (a bad string or url, an escape or string cut off
 * at the end) becomes a `bad` token, which no check accepts.
 */
function tokenizeCss(input: string): { text: string; tokens: Token[] } {
  const text = input.replace(/\r\n?|\f/g, '\n').replace(/\0/g, '�');
  const n = text.length;
  const tokens: Token[] = [];
  let i = 0;

  const validEscape = (k: number) => text[k] === '\\' && text[k + 1] !== '\n';
  /** Decodes the escape whose backslash is at `k`; `bad` when the input ends right after it. */
  const escape = (k: number): { ch: string; next: number; bad: boolean } => {
    let j = k + 1;
    if (j >= n) return { ch: '�', next: j, bad: true };
    if (isHex(text[j])) {
      let hex = '';
      while (j < n && hex.length < 6 && isHex(text[j])) hex += text[j++];
      if (isWs(text[j])) j++;
      const cp = parseInt(hex, 16);
      const ok = cp > 0 && cp <= 0x10ffff && !(cp >= 0xd800 && cp <= 0xdfff);
      return { ch: ok ? String.fromCodePoint(cp) : '�', next: j, bad: false };
    }
    const cp = text.codePointAt(j)!;
    const ch = String.fromCodePoint(cp);
    return { ch, next: j + ch.length, bad: false };
  };
  const startsIdent = (k: number) => {
    const c = text[k];
    if (c === '-') return isNameStart(text[k + 1]) || text[k + 1] === '-' || validEscape(k + 1);
    if (isNameStart(c)) return true;
    return validEscape(k);
  };
  const startsNumber = (k: number) => {
    const c = text[k];
    if (c === '+' || c === '-') return isDigit(text[k + 1]) || (text[k + 1] === '.' && isDigit(text[k + 2]));
    if (c === '.') return isDigit(text[k + 1]);
    return isDigit(c);
  };
  const name = (k: number): { value: string; next: number; bad: boolean } => {
    let value = '';
    let bad = false;
    while (k < n) {
      if (isName(text[k])) {
        const cp = text.codePointAt(k)!;
        const ch = String.fromCodePoint(cp);
        value += ch;
        k += ch.length;
      } else if (validEscape(k)) {
        const e = escape(k);
        value += e.ch;
        bad ||= e.bad;
        k = e.next;
      } else {
        break;
      }
    }
    return { value, next: k, bad };
  };
  const push = (type: TokenType, start: number, end: number, value = '') => tokens.push({ type, value, start, end });

  const consumeString = (start: number) => {
    const q = text[start];
    let k = start + 1;
    let value = '';
    while (k < n) {
      const c = text[k];
      if (c === q) {
        push('string', start, k + 1, value);
        return k + 1;
      }
      if (c === '\n') {
        push('bad', start, k);
        return k;
      }
      if (c === '\\') {
        if (k + 1 >= n) break;
        if (text[k + 1] === '\n') {
          k += 2;
          continue;
        }
        const e = escape(k);
        value += e.ch;
        k = e.next;
        continue;
      }
      value += c;
      k++;
    }
    // A string cut off by the end of the value would swallow whatever is written after it.
    push('bad', start, n);
    return n;
  };

  const consumeUrl = (start: number, k: number) => {
    // `k` is just past `url(`; leading whitespace is already skipped.
    let value = '';
    while (k < n) {
      const c = text[k];
      if (c === ')') {
        push('url', start, k + 1, value);
        return k + 1;
      }
      if (isWs(c)) {
        while (isWs(text[k])) k++;
        if (text[k] === ')') {
          push('url', start, k + 1, value);
          return k + 1;
        }
        break;
      }
      if (c === '"' || c === "'" || c === '(' || /[\u0000-\u0008\u000b\u000e-\u001f\u007f]/.test(c)) break;
      if (c === '\\') {
        if (!validEscape(k)) break;
        const e = escape(k);
        if (e.bad) break;
        value += e.ch;
        k = e.next;
        continue;
      }
      value += c;
      k++;
    }
    // Bad url: the remnants up to the closing parenthesis belong to it.
    while (k < n && text[k] !== ')') k = validEscape(k) ? escape(k).next : k + 1;
    const end = Math.min(n, k + 1);
    push('bad', start, end);
    return end;
  };

  const consumeIdentLike = (start: number) => {
    const nm = name(start);
    let k = nm.next;
    if (nm.bad) {
      push('bad', start, k);
      return k;
    }
    if (asciiLower(nm.value) === 'url' && text[k] === '(') {
      let j = k + 1;
      while (isWs(text[j]) && isWs(text[j + 1])) j++;
      if (text[j] === '"' || text[j] === "'" || (isWs(text[j]) && (text[j + 1] === '"' || text[j + 1] === "'"))) {
        push('function', start, k + 1, 'url');
        return k + 1;
      }
      while (isWs(text[j])) j++;
      return consumeUrl(start, j);
    }
    if (text[k] === '(') {
      push('function', start, k + 1, asciiLower(nm.value));
      return k + 1;
    }
    push('ident', start, k, nm.value);
    return k;
  };

  const consumeNumeric = (start: number) => {
    let k = start;
    if (text[k] === '+' || text[k] === '-') k++;
    while (isDigit(text[k])) k++;
    if (text[k] === '.' && isDigit(text[k + 1])) {
      k++;
      while (isDigit(text[k])) k++;
    }
    if ((text[k] === 'e' || text[k] === 'E') && (isDigit(text[k + 1]) || ((text[k + 1] === '+' || text[k + 1] === '-') && isDigit(text[k + 2])))) {
      k += 2;
      while (isDigit(text[k])) k++;
    }
    if (startsIdent(k)) {
      const unit = name(k);
      if (unit.bad) {
        push('bad', start, unit.next);
        return unit.next;
      }
      k = unit.next;
    } else if (text[k] === '%') {
      k++;
    }
    push('num', start, k);
    return k;
  };

  while (i < n) {
    const c = text[i];
    if (c === '/' && text[i + 1] === '*') {
      const end = text.indexOf('*/', i + 2);
      i = end < 0 ? n : end + 2;
      continue;
    }
    if (isWs(c)) {
      const s = i;
      while (isWs(text[i])) i++;
      push('ws', s, i);
      continue;
    }
    if (c === '"' || c === "'") {
      i = consumeString(i);
      continue;
    }
    if (c === '#') {
      if (isName(text[i + 1]) || validEscape(i + 1)) {
        const nm = name(i + 1);
        push(nm.bad ? 'bad' : 'hash', i, nm.next, nm.value);
        i = nm.next;
      } else {
        push('delim', i, i + 1, c);
        i++;
      }
      continue;
    }
    const single = SINGLE_CHAR_TOKENS[c];
    if (single) {
      push(single, i, i + 1, c);
      i++;
      continue;
    }
    if (startsNumber(i)) {
      i = consumeNumeric(i);
      continue;
    }
    if (c === '-' && text[i + 1] === '-' && text[i + 2] === '>') {
      push('cdc', i, i + 3);
      i += 3;
      continue;
    }
    if (c === '<' && text.startsWith('!--', i + 1)) {
      push('cdo', i, i + 4);
      i += 4;
      continue;
    }
    if (c === '@' && startsIdent(i + 1)) {
      const nm = name(i + 1);
      push(nm.bad ? 'bad' : 'at', i, nm.next, nm.value);
      i = nm.next;
      continue;
    }
    if (startsIdent(i)) {
      i = consumeIdentLike(i);
      continue;
    }
    if (c === '\\') {
      // A backslash that starts no escape (before a newline, or at the very end).
      push('bad', i, i + 1);
      i++;
      continue;
    }
    const cp = text.codePointAt(i)!;
    const ch = String.fromCodePoint(cp);
    push('delim', i, i + ch.length, ch);
    i += ch.length;
  }
  return { text, tokens };
}

/** A checked CSS value: the source text with every `url(#id)` rewritten to the renamed id. */
type CheckedValue = { ok: true; text: string } | { ok: false; reason: string };

/**
 * Checks a run of tokens as a CSS value: every function must be a non-fetching one or `url(#id)`
 * naming an id the file keeps, brackets must balance, and nothing may be malformed.
 */
function checkTokens(text: string, tokens: Token[], ids: Map<string, string>): CheckedValue {
  const close: string[] = [];
  const refs: Array<{ start: number; end: number; id: string }> = [];
  const target = (raw: string, start: number, end: number): string | null => {
    const v = raw.trim();
    if (!v.startsWith('#')) return 'external references';
    const id = v.slice(1);
    const renamed = ids.get(id);
    if (renamed === undefined) return `references to ids the file does not define (#${id})`;
    refs.push({ start, end, id: renamed });
    return null;
  };
  for (let k = 0; k < tokens.length; k++) {
    const t = tokens[k];
    switch (t.type) {
      case 'bad':
      case 'at':
      case 'cdo':
      case 'cdc':
      case '{':
      case '}':
        return { ok: false, reason: 'malformed CSS' };
      case 'url': {
        const why = target(t.value, t.start, t.end);
        if (why) return { ok: false, reason: why };
        break;
      }
      case 'function': {
        if (t.value === 'url') {
          let j = k + 1;
          while (tokens[j]?.type === 'ws') j++;
          const str = tokens[j];
          j++;
          while (tokens[j]?.type === 'ws') j++;
          const end = tokens[j];
          if (str?.type !== 'string' || end?.type !== ')') return { ok: false, reason: 'malformed CSS' };
          const why = target(str.value, t.start, end.end);
          if (why) return { ok: false, reason: why };
          k = j;
          break;
        }
        if (!SAFE_FUNCTIONS.has(t.value)) return { ok: false, reason: `CSS function ${t.value}()` };
        close.push(')');
        break;
      }
      case '(':
        close.push(')');
        break;
      case '[':
        close.push(']');
        break;
      case ')':
      case ']':
        if (close.pop() !== t.type) return { ok: false, reason: 'malformed CSS' };
        break;
      default:
        break;
    }
  }
  if (close.length > 0) return { ok: false, reason: 'malformed CSS' };
  // Rewrite the references; everything else is kept byte for byte.
  const first = tokens.find((t) => t.type !== 'ws');
  if (!first) return { ok: true, text: '' };
  const last = [...tokens].reverse().find((t) => t.type !== 'ws')!;
  let out = '';
  let pos = first.start;
  for (const r of refs) {
    out += text.slice(pos, r.start) + `url(#${r.id})`;
    pos = r.end;
  }
  out += text.slice(pos, last.end);
  return { ok: true, text: out };
}

/** Checks an attribute value (presentation attributes are parsed as CSS values). */
function checkValue(value: string, ids: Map<string, string>): CheckedValue {
  const { text, tokens } = tokenizeCss(value);
  return checkTokens(text, tokens, ids);
}

interface Declaration {
  name: string;
  tokens: Token[];
}

/** Splits a declaration block's tokens at top-level semicolons into `name: value` declarations. */
function declarations(tokens: Token[]): { decls: Declaration[]; malformed: boolean } {
  const decls: Declaration[] = [];
  let malformed = false;
  let depth = 0;
  let cur: Token[] = [];
  const flush = () => {
    const body = cur;
    cur = [];
    let k = 0;
    while (body[k]?.type === 'ws') k++;
    if (k >= body.length) return;
    const nameTok = body[k];
    k++;
    while (body[k]?.type === 'ws') k++;
    // Property names are plain identifiers; anything an escape turns into punctuation is refused.
    if (nameTok.type !== 'ident' || body[k]?.type !== 'colon' || !/^-?[A-Za-z][A-Za-z0-9-]*$/.test(nameTok.value)) {
      malformed = true;
      return;
    }
    decls.push({ name: asciiLower(nameTok.value), tokens: body.slice(k + 1) });
  };
  for (const t of tokens) {
    if (t.type === '(' || t.type === '[' || t.type === '{' || t.type === 'function') depth++;
    else if ((t.type === ')' || t.type === ']' || t.type === '}') && depth > 0) depth--;
    if (t.type === 'semicolon' && depth === 0) flush();
    else cur.push(t);
  }
  flush();
  return { decls, malformed };
}

interface CssRule {
  tag?: string;
  cls?: string;
  id?: string;
  specificity: number;
  order: number;
  decls: Declaration[];
  text: string;
}

/** Simple rules of a stylesheet (`tag`, `.class`, `#id` and their combinations); everything else is noted and dropped. */
function parseStylesheet(css: string, note: (what: string) => void): CssRule[] {
  const { text, tokens } = tokenizeCss(css);
  const rules: CssRule[] = [];
  let order = 0;
  let k = 0;
  /** Index just past the block that opens at `from` (a `{`), or tokens.length when it never closes. */
  const skipBlock = (from: number) => {
    const closers: TokenType[] = [];
    for (let j = from; j < tokens.length; j++) {
      const t = tokens[j].type;
      if (t === '{') closers.push('}');
      else if (t === '(' || t === 'function') closers.push(')');
      else if (t === '[') closers.push(']');
      else if (t === closers[closers.length - 1]) {
        closers.pop();
        if (closers.length === 0) return j + 1;
      }
    }
    return tokens.length;
  };
  while (k < tokens.length) {
    const t = tokens[k];
    if (t.type === 'ws' || t.type === 'cdo' || t.type === 'cdc') {
      k++;
      continue;
    }
    if (t.type === 'at') {
      note(`CSS at-rule @${t.value}`);
      let j = k + 1;
      while (j < tokens.length && tokens[j].type !== 'semicolon' && tokens[j].type !== '{') j++;
      k = j < tokens.length && tokens[j].type === '{' ? skipBlock(j) : j + 1;
      continue;
    }
    // A qualified rule: the prelude up to `{`, then its block.
    let j = k;
    while (j < tokens.length && tokens[j].type !== '{') j++;
    if (j >= tokens.length) break;
    const prelude = tokens.slice(k, j);
    const end = skipBlock(j);
    const block = tokens.slice(j + 1, end - 1 >= j + 1 && tokens[end - 1]?.type === '}' ? end - 1 : end);
    k = end;
    const { decls, malformed } = declarations(block);
    if (malformed) note('malformed CSS');
    let selectorText = '';
    let selectorOk = true;
    for (const p of prelude) {
      if (p.type === 'ident') selectorText += p.value;
      else if (p.type === 'hash') selectorText += `#${p.value}`;
      else if (p.type === 'delim') selectorText += p.value;
      else if (p.type === 'comma') selectorText += ',';
      else if (p.type === 'ws') selectorText += ' ';
      else if (p.type === 'colon') selectorText += ':';
      else selectorOk = false;
    }
    if (!selectorOk) {
      note(`CSS selector "${text.slice(prelude[0]?.start ?? 0, prelude[prelude.length - 1]?.end ?? 0).trim()}"`);
      continue;
    }
    for (const sel of selectorText.split(',').map((s) => s.trim())) {
      const sm = /^([A-Za-z][\w-]*)?(?:\.([\w-]+))?(?:#([\w-]+))?$/.exec(sel);
      if (!sm || (!sm[1] && !sm[2] && !sm[3])) {
        note(`CSS selector "${sel}"`);
        continue;
      }
      const specificity = (sm[3] ? 100 : 0) + (sm[2] ? 10 : 0) + (sm[1] ? 1 : 0);
      rules.push({ tag: sm[1], cls: sm[2], id: sm[3], specificity, order: order++, decls, text });
    }
  }
  return rules;
}

// ─── the sanitizer ───────────────────────────────────────────────────────────

/** The sanitized drawing, or why the file cannot be inlined. */
export type SanitizeResult = { ok: true; art: SanitizedSvg } | { ok: false; error: string };

function escAttr(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function escText(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function parseNumber(v: string | undefined): number | undefined {
  if (v === undefined) return undefined;
  const m = /^\s*([0-9.]+(?:e[+-]?\d+)?)\s*(px)?\s*$/i.exec(v);
  return m ? Number(m[1]) : undefined;
}

function newElement(name: string, parent: XmlElement | null): XmlElement {
  return { type: 'element', name, attrs: {}, children: [], parent, order: 0 };
}

/**
 * Sanitizes an SVG document for inlining. `idPrefix` is prepended to every id (and to every
 * reference to one) so several symbols, or the same file twice, never collide with each other or
 * with the figure's own ids. Null when the text is not a well-formed SVG document (see
 * sanitizeSvgDocument for the reason).
 */
export function sanitizeSvg(text: string, idPrefix: string): SanitizedSvg | null {
  const r = sanitizeSvgDocument(text, idPrefix);
  return r.ok ? r.art : null;
}

export function sanitizeSvgDocument(text: string, idPrefix: string): SanitizeResult {
  // The parser refuses a document whose entities expand past its budget, as they expand.
  const parsed = parseXml(text);
  if (parsed.tooLarge) return { ok: false, error: `its entity declarations expand to more than ${entityExpansionBudget(text.length)} characters` };
  if (!parsed.root) return { ok: false, error: `it is not well-formed XML (${parsed.error ?? 'no element'})` };
  const src = parsed.root;
  if (src.name !== 'svg') return { ok: false, error: `it is not an SVG document (the root element is <${src.name}>)` };
  if (nestingDepth(src) > MAX_NESTING) return { ok: false, error: `its elements nest more than ${MAX_NESTING} levels deep` };

  const removed: string[] = [];
  const noted = new Set<string>();
  const note = (what: string) => {
    if (noted.has(what) || noted.size > MAX_NOTES) return;
    noted.add(what);
    removed.push(noted.size > MAX_NOTES ? 'more' : what);
  };

  // 1. Structure: which source elements are kept, and the ids they keep (first one per id).
  const kept: XmlElement[] = [];
  const keptSet = new Set<XmlElement>();
  const ids = new Map<string, string>();
  const keepTree = (el: XmlElement) => {
    for (const c of el.children) {
      if (c.type !== 'element') continue;
      if (QUIET_ELEMENTS.has(c.name)) continue;
      if (UNWRAPPED_ELEMENTS.has(c.name)) {
        note(`<${c.name}> wrapper`);
        keepTree(c);
        continue;
      }
      if (!ALLOWED_ELEMENTS.has(c.name)) {
        note(`<${c.name}>`);
        continue;
      }
      kept.push(c);
      keptSet.add(c);
      const id = c.attrs.id;
      if (id && !ids.has(id)) ids.set(id, `${idPrefix}-${encodeIdPart(id)}`);
      keepTree(c);
    }
  };
  keepTree(src);
  const elementById = new Map<string, XmlElement>();
  for (const el of kept) {
    const id = el.attrs.id;
    if (id && !elementById.has(id)) elementById.set(id, el);
  }

  // 2. `<style>` rules (anywhere in the file) fold into inline styles.
  const css: string[] = [];
  const collectCss = (el: XmlElement) => {
    if (el.name === 'style') css.push(el.children.map((c) => (c.type === 'text' ? c.text : '')).join(''));
    for (const c of el.children) if (c.type === 'element') collectCss(c);
  };
  collectCss(src);
  const rules = parseStylesheet(css.join('\n'), note);

  // 3. References: the element each `href` names, and the `<use>`s that would expand themselves.
  const hrefOf = (el: XmlElement): { key: string; value: string } | null => {
    const keys = Object.keys(el.attrs).filter((k) => asciiLower(k.slice(k.indexOf(':') + 1)) === 'href');
    if (keys.length === 0) return null;
    const key = keys.includes('href') ? 'href' : keys[0];
    return { key, value: el.attrs[key] };
  };
  const useTarget = new Map<XmlElement, XmlElement>();
  for (const el of kept) {
    if (el.name !== 'use') continue;
    const h = hrefOf(el)?.value.trim();
    const t = h?.startsWith('#') ? elementById.get(h.slice(1)) : undefined;
    if (t) useTarget.set(el, t);
  }
  const cyclic = cyclicUses(kept, keptSet, useTarget);

  // 4. The output tree.
  /** The declarations that survive the checks, as `[property, value]` with references renamed. */
  const checkedDecls = (decls: Declaration[], text: string): Array<[string, string]> => {
    const out: Array<[string, string]> = [];
    for (const d of decls) {
      if (d.name.startsWith('--')) {
        note('CSS custom properties');
        continue;
      }
      const checked = checkTokens(text, d.tokens, ids);
      if (!checked.ok) note(checked.reason);
      else if (checked.text) out.push([d.name, checked.text]);
    }
    return out;
  };
  // Each rule is checked once, and indexed under its most selective part (id, else class, else tag).
  const ruleDecls = new Map<CssRule, Array<[string, string]>>();
  const ruleIndex = new Map<string, CssRule[]>();
  for (const r of rules) {
    ruleDecls.set(r, checkedDecls(r.decls, r.text));
    const key = r.id !== undefined ? `#${r.id}` : r.cls !== undefined ? `.${r.cls}` : r.tag!;
    const list = ruleIndex.get(key);
    if (list) list.push(r);
    else ruleIndex.set(key, [r]);
  }
  let styleWork = 0;
  const styleOf = (el: XmlElement, classes: string[], ownStyle: string | undefined): string => {
    const out = new Map<string, string>();
    const fold = (decls: Array<[string, string]>) => {
      for (const [k, v] of decls) {
        out.delete(k);
        out.set(k, v);
      }
    };
    if (ruleIndex.size > 0 && styleWork <= MAX_STYLE_WORK) {
      const candidates = [
        ...(el.attrs.id !== undefined ? (ruleIndex.get(`#${el.attrs.id}`) ?? []) : []),
        ...[...new Set(classes)].flatMap((c) => ruleIndex.get(`.${c}`) ?? []),
        ...(ruleIndex.get(el.name) ?? []),
      ];
      styleWork += candidates.length + 1;
      const matched = candidates
        .filter((r) => (!r.tag || r.tag === el.name) && (!r.cls || classes.includes(r.cls)) && (!r.id || r.id === el.attrs.id))
        .sort((a, b) => a.specificity - b.specificity || a.order - b.order);
      for (const r of matched) fold(ruleDecls.get(r)!);
    }
    if (ownStyle) {
      const { text: t, tokens } = tokenizeCss(ownStyle);
      const { decls, malformed } = declarations(tokens);
      if (malformed) note('malformed CSS');
      fold(checkedDecls(decls, t));
    }
    return [...out].map(([k, v]) => `${k}:${v}`).join(';');
  };

  /** Copies the attributes the browser may see; false when the element should not be drawn at all. */
  const copyAttrs = (from: XmlElement, to: XmlElement, isRoot: boolean): boolean => {
    let classes: string[] = [];
    let ownStyle: string | undefined;
    const href = hrefOf(from);
    for (const [key, value] of Object.entries(from.attrs)) {
      const lower = asciiLower(key);
      const local = lower.slice(lower.indexOf(':') + 1);
      if (!/^[A-Za-z_][\w.-]*(?::[A-Za-z_][\w.-]*)?$/.test(key)) {
        note('malformed attributes');
        continue;
      }
      if (/^on/.test(local)) {
        note('event handler attributes');
        continue;
      }
      if (local === 'href') continue; // below
      if (key === 'class') {
        classes = value.split(/\s+/).filter(Boolean);
        continue;
      }
      if (key === 'style') {
        ownStyle = value;
        continue;
      }
      if (key === 'id') {
        if (!isRoot && ids.get(value) !== undefined && elementById.get(value) === from) to.attrs.id = ids.get(value)!;
        continue;
      }
      if (key === 'xmlns' || lower.startsWith('xmlns:')) continue;
      if (key.includes(':') && key !== 'xml:space') {
        note(`namespaced attribute ${key}`);
        continue;
      }
      // A case variant of style/class/id/href means nothing to an XML parser but would be read
      // as the real one where the figure is parsed as HTML; data-* would pose as the figure's own.
      if (lower === 'style' || lower === 'class' || lower === 'id' || lower.startsWith('data-')) continue;
      if (isRoot && ROOT_SKIP_ATTRS.has(key)) continue;
      const checked = checkValue(value, ids);
      if (!checked.ok) {
        note(checked.reason);
        continue;
      }
      to.attrs[key] = checked.text;
    }
    // A use or image without a usable reference draws nothing; it stays only to keep an id others name.
    const drawsByReference = (from.name === 'use' || from.name === 'image') && to.attrs.id === undefined;
    if (href && !isRoot) {
      const v = href.value.trim();
      let ok = false;
      if (!HREF_ELEMENTS.has(from.name)) {
        note('links');
      } else if (v.startsWith('#')) {
        const id = v.slice(1);
        if (!ids.has(id)) note(`references to ids the file does not define (#${id})`);
        else if (cyclic.has(from)) note(`<use> elements that would draw themselves (#${id})`);
        else {
          to.attrs.href = `#${ids.get(id)!}`;
          ok = true;
        }
      } else if (from.name === 'image' && RASTER_DATA_URI.test(v)) {
        to.attrs.href = v.replace(/\s+/g, '');
        ok = true;
      } else {
        note('external references');
      }
      if (!ok && drawsByReference) return false;
    } else if (drawsByReference && !isRoot) {
      return false;
    }
    const style = styleOf(from, classes, ownStyle);
    if (style) to.attrs.style = style;
    return true;
  };

  const root = newElement('g', null);
  copyAttrs(src, root, true);
  const build = (from: XmlElement, parent: XmlElement) => {
    for (const c of from.children) {
      if (c.type === 'text') {
        if (parent.name === 'text' || parent.name === 'tspan' || parent.name === 'textPath') parent.children.push({ type: 'text', text: c.text, parent });
        continue;
      }
      if (!keptSet.has(c)) {
        if (UNWRAPPED_ELEMENTS.has(c.name)) build(c, parent);
        continue;
      }
      const el = newElement(c.name, parent);
      if (!copyAttrs(c, el, false)) continue;
      parent.children.push(c.name === 'svg' ? withOuterEffects(el) : el);
      build(c, el);
    }
  };
  build(src, root);
  if (styleWork > MAX_STYLE_WORK) return { ok: false, error: 'its <style> rules match too many elements to be folded into inline styles' };

  // 5. Expansion size: the elements a renderer draws once every `<use>` is expanded.
  const outById = new Map<string, XmlElement>();
  const indexIds = (el: XmlElement) => {
    if (el.attrs.id && !outById.has(el.attrs.id)) outById.set(el.attrs.id, el);
    for (const c of el.children) if (c.type === 'element') indexIds(c);
  };
  indexIds(root);
  const expanded = expandedCount(root, outById);
  if (expanded > MAX_EXPANDED_ELEMENTS) return { ok: false, error: `its <use> references expand it to more than ${MAX_EXPANDED_ELEMENTS} elements` };

  // 6. The drawing box: its viewBox, else width and height.
  let viewBox: [number, number, number, number] | undefined;
  const vb = src.attrs.viewBox?.trim().split(/[\s,]+/).map(Number);
  if (vb && vb.length === 4 && vb.every(Number.isFinite) && vb[2] > 0 && vb[3] > 0) viewBox = [vb[0], vb[1], vb[2], vb[3]];
  if (!viewBox) {
    const w = parseNumber(src.attrs.width);
    const h = parseNumber(src.attrs.height);
    viewBox = w && h ? [0, 0, w, h] : [0, 0, 100, 100];
  }

  const body: string[] = [];
  for (const c of root.children) serialize(c, body);
  const rootAttrs = Object.entries(root.attrs)
    .map(([k, v]) => `${k}="${escAttr(v)}"`)
    .join(' ');
  return { ok: true, art: { viewBox, rootAttrs, body: body.join(''), removed, ink: drawnInk(root, outById, viewBox) } };
}

/** Depth of the deepest element below `root` (iterative: the input may nest arbitrarily deep). */
function nestingDepth(root: XmlElement): number {
  let max = 0;
  const stack: Array<[XmlElement, number]> = [[root, 0]];
  while (stack.length > 0) {
    const [el, d] = stack.pop()!;
    if (d > max) max = d;
    for (const c of el.children) if (c.type === 'element') stack.push([c, d + 1]);
  }
  return max;
}

/** Effects resvg applies twice when a nested `<svg>` carries them. */
const DOUBLED_EFFECTS = new Set(['opacity', 'transform', 'mask', 'filter']);
/** What moves with them, to keep the order in which effects apply and the origin of the transform. */
const OUTER_EFFECTS = new Set([...DOUBLED_EFFECTS, 'transform-origin', 'transform-box', 'clip-path', 'mix-blend-mode', 'isolation']);

/**
 * A nested `<svg>` with its effects on a group around it, which draws the same in every renderer. The
 * group takes the id too, so a `<use>` of the drawing keeps them. An `<svg>` without such effects comes
 * back as it is.
 */
function withOuterEffects(el: XmlElement): XmlElement {
  // The style is the sanitizer's own: `name:value` pairs, whose values may hold a `;` only in quotes
  const style = (el.attrs.style?.match(/(?:"[^"]*"|'[^']*'|[^;"'])+/g) ?? []).map((d) => ({ name: d.slice(0, d.indexOf(':')).trim().toLowerCase(), text: d }));
  if (![...Object.keys(el.attrs), ...style.map((d) => d.name)].some((k) => DOUBLED_EFFECTS.has(k))) return el;
  const group = newElement('g', el.parent);
  for (const key of Object.keys(el.attrs)) {
    if (key !== 'id' && !OUTER_EFFECTS.has(key)) continue;
    group.attrs[key] = el.attrs[key];
    delete el.attrs[key];
  }
  const outer = style.filter((d) => OUTER_EFFECTS.has(d.name));
  if (outer.length > 0) {
    group.attrs.style = outer.map((d) => d.text).join(';');
    const inner = style.filter((d) => !OUTER_EFFECTS.has(d.name));
    if (inner.length > 0) el.attrs.style = inner.map((d) => d.text).join(';');
    else delete el.attrs.style;
  }
  el.parent = group;
  group.children.push(el);
  return group;
}

function serialize(n: XmlNode, out: string[]): void {
  if (n.type === 'text') {
    out.push(escText(n.text));
    return;
  }
  const attrs = Object.entries(n.attrs)
    .map(([k, v]) => ` ${k}="${escAttr(v)}"`)
    .join('');
  if (n.children.length === 0) {
    out.push(`<${n.name}${attrs}/>`);
    return;
  }
  out.push(`<${n.name}${attrs}>`);
  for (const c of n.children) serialize(c, out);
  out.push(`</${n.name}>`);
}

/**
 * The `<use>` elements that would expand themselves: in the graph of kept elements (parent to child,
 * use to its target) a use is on a cycle exactly when its target reaches back to it, i.e. both lie
 * in one strongly connected component (Tarjan, iterative).
 */
function cyclicUses(kept: XmlElement[], keptSet: Set<XmlElement>, useTarget: Map<XmlElement, XmlElement>): Set<XmlElement> {
  const out = new Set<XmlElement>();
  if (useTarget.size === 0) return out;
  // Children through unwrapped wrappers (an <a> or <switch> passes its children up).
  const keptChildren = (el: XmlElement): XmlElement[] => {
    const res: XmlElement[] = [];
    const visit = (e: XmlElement) => {
      for (const c of e.children) {
        if (c.type !== 'element') continue;
        if (keptSet.has(c)) res.push(c);
        else if (UNWRAPPED_ELEMENTS.has(c.name)) visit(c);
      }
    };
    visit(el);
    return res;
  };
  const succ = (el: XmlElement): XmlElement[] => {
    const s = keptChildren(el);
    const t = useTarget.get(el);
    if (t) s.push(t);
    return s;
  };
  const index = new Map<XmlElement, number>();
  const low = new Map<XmlElement, number>();
  const onStack = new Set<XmlElement>();
  const stack: XmlElement[] = [];
  let counter = 0;
  for (const start of kept) {
    if (index.has(start)) continue;
    const work: Array<{ el: XmlElement; next: XmlElement[]; i: number }> = [];
    const open = (el: XmlElement) => {
      index.set(el, counter);
      low.set(el, counter);
      counter++;
      stack.push(el);
      onStack.add(el);
      work.push({ el, next: succ(el), i: 0 });
    };
    open(start);
    while (work.length > 0) {
      const frame = work[work.length - 1];
      if (frame.i < frame.next.length) {
        const w = frame.next[frame.i++];
        if (!index.has(w)) open(w);
        else if (onStack.has(w)) low.set(frame.el, Math.min(low.get(frame.el)!, index.get(w)!));
        continue;
      }
      work.pop();
      if (work.length > 0) {
        const parent = work[work.length - 1].el;
        low.set(parent, Math.min(low.get(parent)!, low.get(frame.el)!));
      }
      if (low.get(frame.el) === index.get(frame.el)) {
        const component = new Set<XmlElement>();
        let w: XmlElement;
        do {
          w = stack.pop()!;
          onStack.delete(w);
          component.add(w);
        } while (w !== frame.el);
        for (const el of component) {
          const t = useTarget.get(el);
          if (t && (t === el || component.has(t))) out.add(el);
        }
      }
    }
  }
  return out;
}

/** Elements drawn once every `<use>` is expanded (the output tree has no cycles left). */
function expandedCount(root: XmlElement, byId: Map<string, XmlElement>): number {
  const memo = new Map<XmlElement, number>();
  const count = (el: XmlElement, depth: number): number => {
    const cached = memo.get(el);
    if (cached !== undefined) return cached;
    if (depth > MAX_WALK_DEPTH) return Infinity;
    let total = 1;
    for (const c of el.children) if (c.type === 'element') total += count(c, depth + 1);
    if (el.name === 'use') {
      const t = el.attrs.href?.startsWith('#') ? byId.get(el.attrs.href.slice(1)) : undefined;
      if (t) total += count(t, depth + 1);
    }
    memo.set(el, total);
    return total;
  };
  return count(root, 0);
}

/**
 * Bounds of what the drawing paints, in viewBox units: the paint box (shape plus half its stroke)
 * of every shape with a visible stroke, a fill that is not near-white, or an image — the same notion
 * of ink the auditor measures. Text is not ink. Null when nothing measurable is drawn.
 */
function drawnInk(root: XmlElement, byId: Map<string, XmlElement>, viewBox: [number, number, number, number]): [number, number, number, number] | null {
  const sheet = new StyleSheet([]);
  let ink: Box | null = null;
  let steps = 0;
  const paint = (v: string | undefined) => {
    const p = parseColor(v);
    if (p.kind === 'none') return null;
    if (p.server) return resolvePaintServer(p.server, byId, sheet) ?? { r: 128, g: 128, b: 128 };
    return p.rgb && p.alpha > 0 ? p.rgb : null;
  };
  const len = (el: XmlElement, k: string, base: number) => parseLength(el.attrs[k], 16, base) ?? 0;
  const addShape = (el: XmlElement, m: Mat, st: ComputedStyle) => {
    if (st.props.visibility === 'hidden' || st.props.visibility === 'collapse' || st.opacity <= 0.05) return;
    let pts: Pt[] = [];
    let closed = true;
    const [, , vw, vh] = viewBox;
    switch (el.name) {
      case 'rect':
      case 'image': {
        const w = len(el, 'width', vw);
        const h = len(el, 'height', vh);
        if (!(w > 0 && h > 0)) return;
        pts = rectPoints(len(el, 'x', vw), len(el, 'y', vh), w, h, 0, 0);
        break;
      }
      case 'circle': {
        const r = len(el, 'r', Math.hypot(vw, vh) / Math.SQRT2);
        if (!(r > 0)) return;
        pts = ellipsePoints(len(el, 'cx', vw), len(el, 'cy', vh), r, r);
        break;
      }
      case 'ellipse': {
        const rx = len(el, 'rx', vw);
        const ry = len(el, 'ry', vh);
        if (!(rx > 0 && ry > 0)) return;
        pts = ellipsePoints(len(el, 'cx', vw), len(el, 'cy', vh), rx, ry);
        break;
      }
      case 'line':
        pts = [
          { x: len(el, 'x1', vw), y: len(el, 'y1', vh) },
          { x: len(el, 'x2', vw), y: len(el, 'y2', vh) },
        ];
        closed = false;
        break;
      case 'polyline':
      case 'polygon': {
        const nums = (el.attrs.points?.match(/[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/g) ?? []).map(Number);
        for (let k = 0; k + 1 < nums.length; k += 2) pts.push({ x: nums[k], y: nums[k + 1] });
        closed = el.name === 'polygon';
        break;
      }
      case 'path': {
        if (!el.attrs.d) return;
        const subpaths = parsePathD(el.attrs.d).subpaths;
        pts = subpaths.flatMap((s) => s.points);
        closed = subpaths.length > 0 && subpaths.every((s) => s.closed);
        break;
      }
    }
    const box = boxOfPoints(pts.map((p) => apply(m, p)));
    if (!box) return;
    if (el.name === 'image') {
      ink = unionBox(ink, box);
      return;
    }
    const fill = paint(st.props.fill);
    const stroke = paint(st.props.stroke);
    const fo = parseFloat(st.props['fill-opacity'] ?? '1');
    const so = parseFloat(st.props['stroke-opacity'] ?? '1');
    const sw = parseLength(st.props['stroke-width'], st.fontSize, 0) ?? 1;
    const strokeInk = Boolean(stroke) && sw > 0 && (Number.isFinite(so) ? so : 1) > 0.05;
    const fillInk = Boolean(fill) && (closed || el.name === 'path' || el.name === 'polyline') && (Number.isFinite(fo) ? fo : 1) > 0.05 && !(grayLevel(fill!) > 247 && chroma(fill!) < 4);
    if (!strokeInk && !fillInk) return;
    const half = strokeInk ? (sw * matScale(m)) / 2 : 0;
    ink = unionBox(ink, { x: box.x - half, y: box.y - half, w: box.w + 2 * half, h: box.h + 2 * half });
  };
  const walk = (el: XmlElement, ctm: Mat, parent: ComputedStyle, depth: number) => {
    if (++steps > MAX_EXPANDED_ELEMENTS || depth > MAX_WALK_DEPTH) return;
    if (NOT_RENDERED.has(el.name)) return;
    const st = computeStyle(el, parent, sheet);
    if (!st.display) return;
    let m = mul(ctm, parseTransform(el.attrs.transform));
    switch (el.name) {
      case 'svg': {
        // A nested viewport: its viewBox maps into x, y, width, height and clips there.
        const [, , vw, vh] = viewBox;
        const x = len(el, 'x', vw);
        const y = len(el, 'y', vh);
        const w = parseLength(el.attrs.width, 16, vw) ?? vw;
        const h = parseLength(el.attrs.height, 16, vh) ?? vh;
        const clip = boxOfPoints(rectPoints(x, y, w, h, 0, 0).map((p) => apply(m, p)));
        const inner = el.attrs.viewBox?.trim().split(/[\s,]+/).map(Number);
        m = mul(m, translate(x, y));
        if (inner && inner.length === 4 && inner.every(Number.isFinite) && inner[2] > 0 && inner[3] > 0) {
          const s = Math.min(w / inner[2], h / inner[3]);
          m = mul(m, [s, 0, 0, s, (w - inner[2] * s) / 2 - inner[0] * s, (h - inner[3] * s) / 2 - inner[1] * s]);
        }
        const before: Box | null = ink;
        ink = null;
        for (const c of el.children) if (c.type === 'element') walk(c, m, st, depth + 1);
        const inside: Box | null = ink && clip ? intersect(ink, clip) : ink;
        ink = unionBox(before, inside);
        return;
      }
      case 'g':
        for (const c of el.children) if (c.type === 'element') walk(c, m, st, depth + 1);
        return;
      case 'use': {
        const t = el.attrs.href?.startsWith('#') ? byId.get(el.attrs.href.slice(1)) : undefined;
        if (!t) return;
        const [, , vw, vh] = viewBox;
        const mm = mul(m, translate(len(el, 'x', vw), len(el, 'y', vh)));
        walk(t.name === 'symbol' ? { ...t, name: 'g' } : t, mm, st, depth + 1);
        return;
      }
      default:
        if (SHAPES.has(el.name)) addShape(el, m, st);
    }
  };
  walk(root, IDENTITY, ROOT_STYLE, 0);
  if (steps > MAX_EXPANDED_ELEMENTS) return null;
  const box = ink as Box | null;
  if (!box || !(box.w >= 0 && box.h >= 0) || ![box.x, box.y, box.w, box.h].every(Number.isFinite)) return null;
  return [box.x, box.y, box.w, box.h];
}

function intersect(a: Box, b: Box): Box | null {
  const x0 = Math.max(a.x, b.x);
  const y0 = Math.max(a.y, b.y);
  const x1 = Math.min(a.x + a.w, b.x + b.w);
  const y1 = Math.min(a.y + a.h, b.y + b.h);
  return x1 >= x0 && y1 >= y0 ? { x: x0, y: y0, w: x1 - x0, h: y1 - y0 } : null;
}
