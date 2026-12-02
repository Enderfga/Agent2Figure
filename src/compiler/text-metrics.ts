/**
 * Glyph-exact text measurement shared by Node (text-measure.ts) and the browser bundle
 * (browser-text-measure.ts); the two differ only in how font files reach the FontSource.
 *
 * A label is parsed once (rich-text.ts) into text runs, scripts and inline math, and laid out by
 * layoutRichLine(): each text run is measured in the face that draws it (the profile's body face,
 * or the bundled symbol face for characters the body lacks), scripts at their own size, math with
 * the TeX engine. The emitter (emit/text.ts) places runs from the same layout, so measured and drawn
 * widths agree by construction.
 *
 * The typesetting context (font profile, script size floor, wrap scale) is set for the duration of a
 * compile with withTypesetting(); compiles are synchronous, so one module-level context is safe.
 */

import type opentype from 'opentype.js';
import {
  type Diagnostic,
  type JsonPath,
  type LocationIndex,
  type PathResolver,
  formatDiagnostic,
  nodeContext,
  withLocations,
} from '../spec/errors.js';
import {
  DEFAULT_FONT_PROFILE,
  type FontProfileId,
  MONO_FAMILY_STACK,
  MONO_FONT,
  SYMBOL_FONT,
  isFontProfileId,
  profileFamilyStack,
  resolveFontProfile,
} from './fonts.js';
import {
  type MathBox,
  accentClusterTex,
  mathEngineGeneration,
  mathUnavailableReason,
  noteMathMissed,
  typesetMath,
} from './math.js';
import { shapeGlyphs } from './shape-glyphs.js';
import { type RichPiece, SCRIPT_SHIFT, normalizeText, parseRich, scriptSizeFactor, splitWords, stripXmlIllegal } from './rich-text.js';

export interface MeasureOpts {
  bold?: boolean;
  italic?: boolean;
  mono?: boolean;
  /** Font profile id; defaults to the profile of the figure being compiled. */
  font?: string;
}

/** Where parsed fonts come from: a file name of the registry to a font, or null when not loaded. */
export interface FontSource {
  face(file: string): opentype.Font | null;
}

let source: FontSource = { face: () => null };

export function setFontSource(s: FontSource): void {
  source = s;
  layoutCache.clear();
}

// ── Typesetting context ──

interface TypesetContext {
  profile: FontProfileId;
  /** Smallest script size in px (5 pt at the figure's type scale); 0 = no floor. */
  scriptFloorPx: number;
  /** Factor applied to every wrap width (print-scale reflow). */
  wrapScale: number;
}

let ctx: TypesetContext = { profile: DEFAULT_FONT_PROFILE, scriptFloorPx: 0, wrapScale: 1 };

/** The SVG font-family of labels in the active profile (a live binding: re-read on every use). */
export let FONT_FAMILY = profileFamilyStack(DEFAULT_FONT_PROFILE);
export const MONO_FONT_FAMILY = MONO_FAMILY_STACK;
export const SYMBOL_FONT_FAMILY = `'${SYMBOL_FONT.family}'`;

/** Runs `fn` with the given typesetting settings, restoring the previous ones afterwards. */
export function withTypesetting<T>(settings: Partial<Omit<TypesetContext, 'profile'>> & { profile?: string | null }, fn: () => T): T {
  const prev = ctx;
  const prevFamily = FONT_FAMILY;
  const profile = settings.profile === undefined ? ctx.profile : resolveFontProfile(settings.profile).id;
  ctx = {
    profile,
    scriptFloorPx: settings.scriptFloorPx ?? ctx.scriptFloorPx,
    wrapScale: settings.wrapScale ?? ctx.wrapScale,
  };
  FONT_FAMILY = profileFamilyStack(profile);
  try {
    return fn();
  } finally {
    ctx = prev;
    FONT_FAMILY = prevFamily;
  }
}

export function activeFontProfile(): FontProfileId {
  return ctx.profile;
}

/** Factor the active reflow step applies to wrap widths (1 outside reflow). */
export function activeWrapScale(): number {
  return ctx.wrapScale;
}

// ── Diagnostics ──

/** One typesetting problem, with the TeX it is about (as written in the label) when there is one. */
export interface TypesetMessage {
  text: string;
  /** Source of the formula (`$…$` as written, or an equation line), found again in the spec to locate the message. */
  tex?: string;
  /** `tex` is a whole field (an equation line), not part of a label. */
  whole?: boolean;
}

/** Typesetting problems of one laid-out line, kept with it so a cached line reports them again. */
export interface LineDiagnostics {
  /** Font profile the line was set in. */
  profile: FontProfileId;
  messages: TypesetMessage[];
  /** Characters neither the body face nor the symbol face has. */
  missing: string[];
  /** Math was needed but no TeX engine was loaded. */
  mathMissed: boolean;
}

/** Messages of the current compile by text, each with the TeX it is about, if any. */
const warnings = new Map<string, TypesetMessage>();
const missingChars = new Map<FontProfileId, Set<string>>();

const FONTS_NOT_LOADED = 'Font files are not loaded; text widths are approximate. Load the fonts before compiling.';

/** Adds a line's problems to the ones the current compile reports. */
function report(d: LineDiagnostics): void {
  for (const m of d.messages) if (!warnings.get(m.text)?.tex) warnings.set(m.text, m);
  if (d.missing.length > 0) {
    const set = missingChars.get(d.profile) ?? new Set<string>();
    for (const ch of d.missing) set.add(ch);
    missingChars.set(d.profile, set);
  }
  if (d.mathMissed) noteMathMissed();
}

/** The spec a compile typeset, so a warning about a formula can name the field that holds it. */
export interface TypesetWarningSource {
  /** The spec with styles and components expanded (validateFigureSpec's input to the schema). */
  spec: unknown;
  /** Maps a path in `spec` to the author's document: where a component or style field came from. */
  resolve?: PathResolver;
  /** Source positions of the author's document, for `file:line:col`. */
  locations?: LocationIndex;
}

/** Top-level parts of a spec that are not drawn as they are written (definitions, evidence). */
const UNDRAWN_KEYS = new Set(['components', 'styles', 'evidence', 'provenance', 'claim']);

/** Paths of the string values of `spec` that contain `needle`, or equal it (`whole`); definitions and evidence skipped. */
function pathsContaining(spec: unknown, needle: string, whole: boolean): JsonPath[] {
  const out: JsonPath[] = [];
  const walk = (v: unknown, path: JsonPath): void => {
    if (typeof v === 'string') {
      if (whole ? v === needle : v.includes(needle)) out.push(path);
    } else if (Array.isArray(v)) {
      v.forEach((item, i) => walk(item, [...path, i]));
    } else if (v && typeof v === 'object') {
      for (const [k, item] of Object.entries(v)) if (!UNDRAWN_KEYS.has(k)) walk(item, [...path, k]);
    }
  };
  walk(spec, []);
  return out;
}

/**
 * `message` once for every field of the spec that holds `tex`, located like a validation warning
 * (`file:line:col: path [node]: message`). Empty when no field holds it (text the compiler wrote).
 */
function locateMessage(message: string, tex: string, whole: boolean, where: TypesetWarningSource): string[] {
  const out = new Set<string>();
  for (const path of pathsContaining(where.spec, tex, whole)) {
    const r = where.resolve ? where.resolve(path) : { path };
    const context = [nodeContext(where.spec, path), r.note].filter(Boolean).join(', ') || undefined;
    const d: Diagnostic = { severity: 'warning', code: 'tex', path: r.path, message, context };
    out.add(formatDiagnostic(withLocations([d], where.locations)[0]));
  }
  return [...out];
}

/**
 * Typesetting problems met since the last call (TeX errors, missing glyphs, engine or fonts not
 * loaded). Given the spec that was compiled (`where`, read only when a message is about a formula),
 * each message about a formula names every field that holds it, as validation warnings do.
 */
export function drainTypesetWarnings(where?: () => TypesetWarningSource): string[] {
  const out: string[] = [];
  let source: TypesetWarningSource | undefined;
  for (const [text, { tex, whole }] of warnings) {
    if (tex !== undefined && where) {
      source ??= where();
      const located = locateMessage(text, tex, Boolean(whole), source);
      if (located.length > 0) {
        out.push(...located);
        continue;
      }
    }
    out.push(text);
  }
  for (const [profile, chars] of missingChars) {
    const list = [...chars].map((ch) => `${ch} (U+${ch.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')})`);
    out.push(
      `No bundled font of the '${profile}' font profile has ${list.join(', ')}: these characters print in a host font ` +
        `or as missing-glyph boxes. Replace them, write them as $…$ TeX, or choose a profile that has them.`,
    );
  }
  warnings.clear();
  missingChars.clear();
  return out;
}

// ── Faces ──

function profileOf(opts?: MeasureOpts): FontProfileId {
  return opts?.font && isFontProfileId(opts.font) ? opts.font : ctx.profile;
}

function bodyFace(profile: FontProfileId, bold: boolean, italic: boolean): opentype.Font | null {
  const faces = resolveFontProfile(profile).body.faces;
  const want = faces.find((f) => f.weight === (bold ? 700 : 400) && f.style === (italic ? 'italic' : 'normal'));
  const exact = want ? source.face(want.file) : null;
  if (exact) return exact;
  // Fall back to upright, then regular, while a face is still loading (browser).
  const upright = faces.find((f) => f.weight === (bold ? 700 : 400) && f.style === 'normal');
  return (upright && source.face(upright.file)) || source.face(faces[0].file);
}

function symbolFace(bold: boolean): opentype.Font | null {
  return source.face(SYMBOL_FONT.faces[bold ? 1 : 0].file) ?? source.face(SYMBOL_FONT.faces[0].file);
}

function hasGlyph(font: opentype.Font | null, ch: string): boolean {
  return Boolean(font) && font!.charToGlyphIndex(ch) > 0;
}

/** Characters that never need a glyph of their own (spaces, joiners, variation selectors). */
const isInvisible = (ch: string) => ch <= ' ' || /[\u200B-\u200D\u2060\uFE00-\uFE0F\uFEFF]/u.test(ch);

/**
 * A base character with the combining marks that follow it. Renderers shape a cluster in one font,
 * so a cluster is never split between faces.
 */
export function textClusters(text: string): string[] {
  return text.match(/\P{M}\p{M}*|\p{M}+/gu) ?? [];
}

/** True when `font` has every visible character of `cluster`. */
function drawsWhole(font: opentype.Font | null, cluster: string): boolean {
  return [...cluster].every((ch) => isInvisible(ch) || hasGlyph(font, ch));
}

/**
 * The face that draws a cluster: the body face when it has all of it, else the symbol face when
 * that has all of it. Otherwise the face of the base character, and the characters it lacks are
 * missing (reported, never drawn from a second font).
 */
function clusterFace(cluster: string, body: opentype.Font | null, sym: opentype.Font | null): { symbol: boolean; missing: string[] } {
  if (!body || drawsWhole(body, cluster)) return { symbol: false, missing: [] };
  if (drawsWhole(sym, cluster)) return { symbol: true, missing: [] };
  const base = [...cluster][0];
  const symbol = !hasGlyph(body, base) && hasGlyph(sym, base);
  const face = symbol ? sym : body;
  return { symbol, missing: [...cluster].filter((ch) => !isInvisible(ch) && !hasGlyph(face, ch)) };
}

export interface FaceSegment {
  text: string;
  /** Drawn in the symbol face (else the profile's body face). */
  symbol: boolean;
  /** Characters of the segment its face lacks. */
  missing: string[];
}

/**
 * Splits a text run into consecutive segments drawn by the body face or the symbol face, cluster
 * by cluster. A character neither face can draw stays with its cluster's face and is listed in
 * `missing` (and reported by findUnsupportedGlyphs).
 */
export function splitByFace(text: string, opts?: MeasureOpts): FaceSegment[] {
  const body = bodyFace(profileOf(opts), Boolean(opts?.bold), Boolean(opts?.italic));
  const sym = symbolFace(Boolean(opts?.bold));
  const segs: FaceSegment[] = [];
  for (const cl of textClusters(text)) {
    const { symbol, missing } = clusterFace(cl, body, sym);
    const prev = segs[segs.length - 1];
    if (prev && prev.symbol === symbol) {
      prev.text += cl;
      prev.missing.push(...missing);
    } else {
      segs.push({ text: cl, symbol, missing: [...missing] });
    }
  }
  return segs;
}

/** Advance width of `text` set in one font at `sizePx`, kerning included (as resvg and Chrome shape it). */
function fontRunWidth(font: opentype.Font | null, text: string, sizePx: number): number {
  // No face loaded yet (browser before loadBrowserFonts): an average advance; callers report it.
  if (!font) return [...text].length * sizePx * 0.5;
  const scale = sizePx / font.unitsPerEm;
  const glyphs = shapeGlyphs(font, text);
  let width = 0;
  for (let i = 0; i < glyphs.length; i++) {
    const g = glyphs[i];
    width += (g.advanceWidth ?? font.unitsPerEm * 0.5) * scale;
    if (i + 1 < glyphs.length) width += font.getKerningValue(g, glyphs[i + 1]) * scale;
  }
  return width;
}

/** Width of monospace text, as drawn: without the characters escaping drops (esc in emit/text.ts). */
function monoWidth(raw: string, sizePx: number): number {
  const text = stripXmlIllegal(raw);
  const font = source.face(MONO_FONT.faces[0].file);
  if (font) return fontRunWidth(font, text, sizePx);
  warnings.set(FONTS_NOT_LOADED, { text: FONTS_NOT_LOADED });
  return [...text].length * sizePx * 0.61;
}

// ── Rich line layout ──

export interface RichTextItem {
  kind: 'text';
  text: string;
  /** Pen position from the line start, in px. */
  x: number;
  width: number;
  sizePx: number;
  /** Baseline offset in px, positive up. */
  rise: number;
  symbol: boolean;
}

export interface RichMathItem {
  kind: 'math';
  /** The TeX typeset (an accent cluster's TeX for `v⃗`). */
  tex: string;
  x: number;
  width: number;
  sizePx: number;
  /** Baseline offset in px, positive up (math inside a script). */
  rise: number;
  box: MathBox;
}

export interface RichLine {
  width: number;
  /** Ink extent above / below the baseline, in px. */
  ascent: number;
  descent: number;
  items: (RichTextItem | RichMathItem)[];
  hasMath: boolean;
  /** Some items share an x (stacked sub/superscripts), so they cannot be one SVG text flow. */
  hasStack: boolean;
  diagnostics: LineDiagnostics;
}

/** Text ascent / descent used for line boxes, in em of the run (cap height plus accents, descenders). */
const TEXT_ASCENT = 0.75;
const TEXT_DESCENT = 0.22;

function levelSize(basePx: number, level: number): number {
  if (level <= 0) return basePx;
  return Math.min(basePx, Math.max(basePx * scriptSizeFactor(level), ctx.scriptFloorPx));
}

/** Size and baseline rise of a script path below a base size. */
function scriptMetrics(basePx: number, path: string[], stack?: 'sub' | 'sup'): { sizePx: number; rise: number } {
  let rise = 0;
  let parent = basePx;
  for (let i = 0; i < path.length; i++) {
    rise += (path[i] === 'sup' ? SCRIPT_SHIFT.sup : SCRIPT_SHIFT.sub) * parent;
    parent = levelSize(basePx, i + 1);
  }
  if (stack) {
    rise += (stack === 'sup' ? SCRIPT_SHIFT.stackSup : SCRIPT_SHIFT.stackSub) * parent;
    parent = levelSize(basePx, path.length + 1);
  }
  return { sizePx: parent, rise };
}

const layoutCache = new Map<string, RichLine>();

export interface LayoutOpts extends MeasureOpts {
  /** Typeset inline math in display style (equation lines). */
  display?: boolean;
  /** Treat the text as literal (no `$`, `_{}` or `^{}` markup), only normalized. */
  literal?: boolean;
  /**
   * The whole text is one TeX formula (an equation line). If it cannot be typeset, its normalized
   * source is set as literal text, exactly as a `<text>` holding that source is laid out.
   */
  tex?: boolean;
  /**
   * The line as the author wrote it, named in diagnostics of a `tex` line typeset from a rewritten
   * form of it (an equation line with its operator names set as TeX operators).
   */
  source?: string;
}

/**
 * Lays out one line of rich label text at `sizePx`: every run with its pen position, size and rise.
 * Text the TeX engine cannot set (an error, no engine) falls back to its source as text, measured
 * as drawn. The line's typesetting problems are reported on every call, cached or not.
 */
export function layoutRichLine(src: string, sizePx: number, opts?: LayoutOpts): RichLine {
  const bold = Boolean(opts?.bold);
  const italic = Boolean(opts?.italic);
  const profile = profileOf(opts);
  const mode = opts?.tex ? `t${opts.source !== undefined ? `${opts.source.length}:${opts.source}` : ''}` : opts?.literal ? 'l' : 'r';
  const key = `${profile}|${bold ? 1 : 0}${italic ? 1 : 0}${opts?.display ? 1 : 0}${mode}|${sizePx}|${ctx.scriptFloorPx}|${mathEngineGeneration()}|${src}`;
  const hit = layoutCache.get(key);
  if (hit) {
    report(hit.diagnostics);
    return hit;
  }

  const fopts: MeasureOpts = { bold, italic, font: profile };
  const body = bodyFace(profile, bold, italic);
  const sym = symbolFace(bold);
  const diagnostics: LineDiagnostics = { profile, messages: [], missing: [], mathMissed: false };
  const note = (text: string, tex?: string, whole?: boolean) => {
    if (!diagnostics.messages.some((m) => m.text === text)) diagnostics.messages.push({ text, tex, whole });
  };
  const items: (RichTextItem | RichMathItem)[] = [];
  // An equation line's box is the formula's own; text lines hold at least a text line box.
  let ascent = opts?.tex ? 0 : sizePx * TEXT_ASCENT;
  let descent = opts?.tex ? 0 : sizePx * TEXT_DESCENT;
  let hasMath = false;
  let hasStack = false;

  // Text in the faces that draw it, starting at pen position `at`; returns its advance.
  const pushFaces = (text: string, at: number, size: number, rise: number): number => {
    let w = 0;
    for (const seg of splitByFace(text, fopts)) {
      const font = seg.symbol ? sym : body;
      if (!body || !sym) note(FONTS_NOT_LOADED);
      for (const ch of seg.missing) if (!diagnostics.missing.includes(ch)) diagnostics.missing.push(ch);
      const sw = fontRunWidth(font, seg.text, size);
      items.push({ kind: 'text', text: seg.text, x: at + w, width: sw, sizePx: size, rise, symbol: seg.symbol });
      w += sw;
    }
    ascent = Math.max(ascent, rise + size * TEXT_ASCENT);
    descent = Math.max(descent, -rise + size * TEXT_DESCENT);
    return w;
  };

  // TeX at `size`, raised by `rise`. When it cannot be typeset, `fallback` lays out its source instead.
  const pushMath = (
    tex: string,
    display: boolean,
    label: string,
    whole: boolean,
    at: number,
    size: number,
    rise: number,
    fallback: () => number,
  ): number => {
    // Scripts inside the formula never print below the figure's script floor
    const scriptMin = ctx.scriptFloorPx > 0 ? ctx.scriptFloorPx / size : undefined;
    const box = typesetMath(tex, { display, bold, scriptMin });
    if (!box) {
      diagnostics.mathMissed = true;
      note(`TeX math ${label} is drawn as plain text: ${mathUnavailableReason()}`, label, whole);
      return fallback();
    }
    if (box.error) {
      note(`TeX error in ${label}: ${box.error}. The source is drawn as plain text.`, label, whole);
      return fallback();
    }
    if (box.unknownChars.length > 0) {
      note(`TeX math ${label} uses characters the math font lacks: ${box.unknownChars.join(' ')}`, label, whole);
    }
    for (const w of box.warnings ?? []) note(`TeX math ${label}: ${w}`, label, whole);
    hasMath = true;
    const w = box.width * size;
    items.push({ kind: 'math', tex, x: at, width: w, sizePx: size, rise, box });
    ascent = Math.max(ascent, rise + box.ascent * size);
    descent = Math.max(descent, -rise + box.depth * size);
    return w;
  };

  // A text run. A letter with accents the body face cannot draw with it (v⃗, and x̂ in Carlito) is
  // typeset as TeX, which places the accent itself, instead of being split between two fonts.
  const pushRun = (text: string, at: number, size: number, rise: number): number => {
    let w = 0;
    let buf = '';
    const flush = () => {
      if (buf) w += pushFaces(buf, at + w, size, rise);
      buf = '';
    };
    for (const cl of textClusters(text)) {
      const tex = cl.length > 1 && body && !drawsWhole(body, cl) ? accentClusterTex(cl) : null;
      if (!tex) {
        buf += cl;
        continue;
      }
      flush();
      const x0 = at + w;
      // An accented letter is set in text style wherever it occurs, so every layout of it agrees.
      w += pushMath(tex, false, cl, false, x0, size, rise, () => pushFaces(cl, x0, size, rise));
    }
    flush();
    return w;
  };

  let x = 0;
  const pieces: RichPiece[] = opts?.tex
    ? [{ kind: 'math', tex: src }]
    : opts?.literal
      ? [{ kind: 'text', text: normalizeText(src), path: [] }]
      : parseRich(src);
  for (const p of pieces) {
    if (p.kind === 'text') {
      const { sizePx: size, rise } = scriptMetrics(sizePx, p.path);
      x += pushRun(p.text, x, size, rise);
    } else if (p.kind === 'stack') {
      hasStack = true;
      const sub = scriptMetrics(sizePx, p.path, 'sub');
      const sup = scriptMetrics(sizePx, p.path, 'sup');
      const wSub = pushRun(p.sub, x, sub.sizePx, sub.rise);
      const wSup = pushRun(p.sup, x, sup.sizePx, sup.rise);
      x += Math.max(wSub, wSup);
    } else {
      // Inline math falls back to `$…$` as written; an equation line to its normalized source.
      const fallbackText = opts?.tex ? normalizeText(src) : `$${p.tex}$`;
      const x0 = x;
      const label = opts?.tex ? (opts.source ?? p.tex) : `$${p.tex}$`;
      x += pushMath(p.tex, Boolean(opts?.display), label, Boolean(opts?.tex), x0, sizePx, 0, () => pushRun(fallbackText, x0, sizePx, 0));
    }
  }

  const line: RichLine = { width: x, ascent, descent, items, hasMath, hasStack, diagnostics };
  if (layoutCache.size > 20000) layoutCache.clear();
  layoutCache.set(key, line);
  report(diagnostics);
  return line;
}

// ── Public measurement API ──

/**
 * Width in px of one line of label text at `fontSize`, as drawn: rich markup resolved, scripts at
 * script size, math typeset, symbols in the fallback face.
 */
export function measureTextWidth(text: string, fontSize: number, opts?: MeasureOpts): number {
  if (!text) return 0;
  if (opts?.mono) return Math.ceil(monoWidth(text, fontSize) * 10) / 10;
  return Math.ceil(layoutRichLine(text, fontSize, opts).width * 10) / 10;
}

/** Vertical extent of one line: what a line box must hold above and below the baseline. */
export function measureLineExtents(text: string, fontSize: number, opts?: MeasureOpts): { ascent: number; descent: number } {
  if (!text || opts?.mono) return { ascent: fontSize * TEXT_ASCENT, descent: fontSize * TEXT_DESCENT };
  const l = layoutRichLine(text, fontSize, opts);
  return { ascent: l.ascent, descent: l.descent };
}

interface Word {
  text: string;
  /** Joins this word to the previous one on a line: a space, or nothing inside a broken word. */
  joiner: string;
}

/** A word with no math and no script markup, which may be broken between characters. */
const isPlainWord = (w: string) => !/\$|[_^]\{|\\/.test(w);

/**
 * Breaks a plain word wider than `maxWidth`: after `/ _ - .` or between camelCase humps first, else
 * between letters with a hyphen.
 */
function breakLongWord(word: string, maxWidth: number, fontSize: number, opts?: MeasureOpts): Word[] {
  const pieces: { text: string; hyphenated: boolean }[] = [];
  for (const seg of word.split(/(?<=[/_\-.])|(?<=[a-z])(?=[A-Z])/).filter(Boolean)) {
    if (measureTextWidth(seg, fontSize, opts) <= maxWidth) {
      pieces.push({ text: seg, hyphenated: false });
      continue;
    }
    let cur = '';
    // Between clusters: a letter never loses its accent at a break.
    for (const ch of textClusters(seg)) {
      if (cur && measureTextWidth(`${cur}${ch}-`, fontSize, opts) > maxWidth) {
        pieces.push({ text: `${cur}-`, hyphenated: true });
        cur = '';
      }
      cur += ch;
    }
    if (cur) pieces.push({ text: cur, hyphenated: false });
  }
  // Re-join neighbouring pieces that still fit on one line together.
  const out: { text: string; hyphenated: boolean }[] = [];
  for (const p of pieces) {
    const last = out[out.length - 1];
    if (last && !last.hyphenated && measureTextWidth(last.text + p.text, fontSize, opts) <= maxWidth) {
      last.text += p.text;
      last.hyphenated = p.hyphenated;
    } else {
      out.push({ ...p });
    }
  }
  return out.map((p, i) => ({ text: p.text, joiner: i === 0 ? ' ' : '' }));
}

/**
 * Greedy word wrapping into lines no wider than `maxWidth` (times the active wrap scale). Math and
 * scripts never break; a plain word wider than `maxWidth` itself is broken (breakLongWord). With
 * `maxLines`, the last kept line ends in an ellipsis.
 */
export function wrapText(
  text: string,
  maxWidth: number,
  fontSize: number,
  opts?: MeasureOpts & { maxLines?: number },
): string[] {
  const limit = maxWidth * ctx.wrapScale;
  const lines: string[] = [];

  for (const para of text.split('\n')) {
    const words: Word[] = [];
    for (const w of splitWords(para)) {
      if (isPlainWord(w) && measureTextWidth(w, fontSize, opts) > maxWidth) words.push(...breakLongWord(w, maxWidth, fontSize, opts));
      else words.push({ text: w, joiner: ' ' });
    }
    if (words.length === 0) continue;

    let current = words[0].text;
    for (let i = 1; i < words.length; i++) {
      const candidate = `${current}${words[i].joiner}${words[i].text}`;
      if (measureTextWidth(candidate, fontSize, opts) <= limit) {
        current = candidate;
      } else {
        lines.push(current);
        current = words[i].text;
      }
    }
    lines.push(current);
  }

  if (lines.length === 0) return [text];
  if (opts?.maxLines && lines.length > opts.maxLines) {
    const kept = lines.slice(0, opts.maxLines);
    kept[kept.length - 1] = `${kept[kept.length - 1].replace(/[\s.,;:]+$/, '')}…`;
    return kept;
  }
  return lines;
}

/**
 * Characters of `text` that no font draws as it is laid out: neither the profile's body face nor
 * the symbol fallback has them (a combining mark counts only in its base's face), and characters
 * inside `$…$` or of TeX-set accents the math font lacks. With `mono`, the monospace face's gaps.
 */
export function findUnsupportedGlyphs(text: string, opts?: MeasureOpts): string[] {
  const missing = new Set<string>();
  if (opts?.mono) {
    const mono = source.face(MONO_FONT.faces[0].file);
    if (!mono) return [];
    for (const ch of text) if (!isInvisible(ch) && !hasGlyph(mono, ch)) missing.add(ch);
    return Array.from(missing);
  }
  const bold = Boolean(opts?.bold);
  const body = bodyFace(profileOf(opts), bold, Boolean(opts?.italic));
  const sym = symbolFace(bold);
  if (!body) return [];
  const mathGaps = (box: MathBox | null) => {
    for (const ch of box?.unknownChars ?? []) missing.add(ch);
  };
  const checkRun = (run: string) => {
    for (const cl of textClusters(run)) {
      // Set as TeX by layoutRichLine when the body face cannot draw the accented letter whole.
      const tex = cl.length > 1 && !drawsWhole(body, cl) ? accentClusterTex(cl) : null;
      const box = tex ? typesetMath(tex, { bold }) : null;
      if (box && !box.error) mathGaps(box);
      else for (const ch of clusterFace(cl, body, sym).missing) missing.add(ch);
    }
  };
  for (const p of parseRich(text)) {
    if (p.kind === 'math') mathGaps(typesetMath(p.tex, { bold }));
    else if (p.kind === 'stack') {
      checkRun(p.sub);
      checkRun(p.sup);
    } else checkRun(p.text);
  }
  return Array.from(missing);
}

/**
 * Size of a block of lines: the widest line, and a uniform line height of `lineHeightRatio` em,
 * raised where a line's math needs more room.
 */
export function measureMultiline(
  lines: string[],
  fontSize: number,
  lineHeightRatio = 1.28,
  opts?: MeasureOpts,
): { width: number; height: number; lineHeight: number } {
  let lineHeight = fontSize * lineHeightRatio;
  let width = 0;
  for (const line of lines) {
    width = Math.max(width, measureTextWidth(line, fontSize, opts));
    if (!opts?.mono && line) {
      const l = layoutRichLine(line, fontSize, opts);
      if (l.hasMath) lineHeight = Math.max(lineHeight, l.ascent + l.descent + fontSize * 0.2);
    }
  }
  return { width, height: lines.length * lineHeight, lineHeight };
}
