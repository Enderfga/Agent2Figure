/**
 * Fonts for the SVG auditor. Every font file bundled with the package is registered under its
 * family name, so text is measured (advance and glyph ink) and glyph coverage is checked against
 * the font the text actually asks for: `DejaVu Sans Mono` for code, Carlito for the default
 * profile, and any other bundled profile by name. Families that are not bundled are measured with
 * Carlito scaled by a width factor of their metric class, and reported as estimates.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import opentype from 'opentype.js';
import { shapeGlyphs } from '../compiler/shape-glyphs.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function resolveFontDir(): string | null {
  // src/audit (tsx) and dist/src/audit (compiled) both sit two or three levels below assets/
  for (const dir of [path.resolve(__dirname, '../../assets/fonts'), path.resolve(__dirname, '../../../assets/fonts')]) {
    if (fs.existsSync(dir)) return dir;
  }
  return null;
}

interface FontFace {
  font: opentype.Font;
  family: string;
  bold: boolean;
  italic: boolean;
  mono: boolean;
  file: string;
}

let faces: FontFace[] | null = null;

function loadFaces(): FontFace[] {
  if (faces) return faces;
  faces = [];
  const dir = resolveFontDir();
  if (!dir) return faces;
  for (const f of fs.readdirSync(dir).sort()) {
    if (!/\.(ttf|otf)$/i.test(f)) continue;
    try {
      const font = opentype.loadSync(path.join(dir, f));
      const names = font.names as unknown as Record<string, Record<string, string> | undefined>;
      const fam = names.preferredFamily?.en ?? names.fontFamily?.en ?? f.replace(/[-_].*$/, '');
      const sub = (names.preferredSubfamily?.en ?? names.fontSubfamily?.en ?? '').toLowerCase();
      const os2 = (font.tables as unknown as { os2?: { usWeightClass?: number } }).os2;
      const bold = /bold|black|heavy/.test(sub) || (os2?.usWeightClass ?? 400) >= 600;
      const italic = /italic|oblique/.test(sub);
      const post = (font.tables as unknown as { post?: { isFixedPitch?: number } }).post;
      faces.push({ font, family: fam, bold, italic, mono: Boolean(post?.isFixedPitch) || /mono/i.test(fam), file: f });
    } catch {
      // unreadable font file: skip it
    }
  }
  return faces;
}

export interface ResolvedFont {
  face: FontFace | null;
  /** Family name the text asked for first. */
  requested: string;
  /** True when the requested family (or a generic that maps to it) is bundled. */
  bundled: boolean;
  /** Advance-width multiplier applied when the family is not bundled. */
  widthFactor: number;
}

const GENERIC_MONO = /^(monospace|ui-monospace|sfmono-regular|menlo|consolas|courier|courier new|dejavu sans mono)$/i;

/** Width of common non-bundled families relative to Carlito (average advance on Latin text). */
function widthFactorFor(family: string): number {
  const f = family.toLowerCase();
  if (/dejavu sans|verdana|bitstream vera|tahoma/.test(f)) return 1.18;
  if (/arial|helvetica|liberation sans|arimo|nimbus sans|sans-serif|roboto|open sans|segoe/.test(f)) return 1.08;
  if (/times|termes|stix|liberation serif|tinos|georgia|serif|latin modern|cmu|computer modern|libertin/.test(f)) return 1.0;
  return 1.0;
}

function splitFamilies(ff: string | undefined): string[] {
  if (!ff) return [];
  return ff
    .split(',')
    .map((s) => s.trim().replace(/^['"]|['"]$/g, ''))
    .filter(Boolean);
}

function pickFace(cands: FontFace[], bold: boolean, italic: boolean): FontFace | null {
  if (cands.length === 0) return null;
  return (
    cands.find((c) => c.bold === bold && c.italic === italic) ??
    cands.find((c) => c.bold === bold) ??
    cands.find((c) => c.italic === italic) ??
    cands[0]
  );
}

const resolveCache = new Map<string, ResolvedFont>();

/** The bundled face a text with this family list, weight and style renders with. */
export function resolveFont(fontFamily: string | undefined, bold: boolean, italic: boolean): ResolvedFont {
  const key = `${fontFamily}|${bold}|${italic}`;
  const hit = resolveCache.get(key);
  if (hit) return hit;
  const all = loadFaces();
  const fams = splitFamilies(fontFamily);
  const requested = fams[0] ?? 'Carlito';
  let result: ResolvedFont | null = null;
  for (const fam of fams) {
    const lc = fam.toLowerCase();
    let cands = all.filter((f) => f.family.toLowerCase() === lc);
    if (cands.length === 0 && lc === 'calibri') cands = all.filter((f) => f.family.toLowerCase() === 'carlito');
    if (cands.length === 0 && GENERIC_MONO.test(fam)) cands = all.filter((f) => f.mono);
    if (cands.length > 0) {
      result = { face: pickFace(cands, bold, italic), requested, bundled: true, widthFactor: 1 };
      break;
    }
  }
  if (!result) {
    const carlito = all.filter((f) => f.family.toLowerCase() === 'carlito');
    const fallback = carlito.length > 0 ? carlito : all.filter((f) => !f.mono);
    result = { face: pickFace(fallback, bold, italic), requested, bundled: fams.length === 0, widthFactor: widthFactorFor(requested) };
  }
  resolveCache.set(key, result);
  return result;
}

export interface RunMetrics {
  advance: number;
  /** Glyph ink above the baseline (positive, px). */
  ascent: number;
  /** Glyph ink below the baseline (positive, px). */
  descent: number;
  /** Ink extent along the advance, relative to the pen start. */
  inkLeft: number;
  inkRight: number;
}

const glyphBoxCache = new WeakMap<opentype.Font, Map<number, { x1: number; x2: number; y1: number; y2: number } | null>>();

function glyphBox(font: opentype.Font, g: opentype.Glyph): { x1: number; x2: number; y1: number; y2: number } | null {
  let m = glyphBoxCache.get(font);
  if (!m) {
    m = new Map();
    glyphBoxCache.set(font, m);
  }
  const idx = g.index;
  if (m.has(idx)) return m.get(idx) ?? null;
  let box: { x1: number; x2: number; y1: number; y2: number } | null = null;
  try {
    const bb = g.getBoundingBox();
    if (Number.isFinite(bb.x1) && bb.x2 > bb.x1) box = { x1: bb.x1, x2: bb.x2, y1: bb.y1, y2: bb.y2 };
  } catch {
    box = null;
  }
  m.set(idx, box);
  return box;
}

/** Advance and glyph ink of `text` at `sizePx`, measured with the resolved font. */
export function measureRun(text: string, sizePx: number, rf: ResolvedFont): RunMetrics {
  const face = rf.face;
  if (!face || !text) {
    const adv = text.length * sizePx * 0.5 * rf.widthFactor;
    return { advance: adv, ascent: sizePx * 0.7, descent: sizePx * 0.2, inkLeft: 0, inkRight: adv };
  }
  const font = face.font;
  const scale = sizePx / font.unitsPerEm;
  const glyphs = shapeGlyphs(font, text);
  let pen = 0;
  let asc = 0;
  let desc = 0;
  let inkL = Infinity;
  let inkR = -Infinity;
  for (let i = 0; i < glyphs.length; i++) {
    const g = glyphs[i];
    const bb = glyphBox(font, g);
    if (bb) {
      asc = Math.max(asc, bb.y2 * scale);
      desc = Math.max(desc, -bb.y1 * scale);
      inkL = Math.min(inkL, pen + bb.x1 * scale * rf.widthFactor);
      inkR = Math.max(inkR, pen + bb.x2 * scale * rf.widthFactor);
    }
    pen += (g.advanceWidth ?? font.unitsPerEm * 0.5) * scale * rf.widthFactor;
    if (i + 1 < glyphs.length) pen += font.getKerningValue(g, glyphs[i + 1]) * scale * rf.widthFactor;
  }
  if (!Number.isFinite(inkL)) {
    inkL = 0;
    inkR = 0;
  }
  return { advance: pen, ascent: asc, descent: desc, inkLeft: inkL, inkRight: inkR };
}

/**
 * The face a static renderer draws `text` with. resvg (the preview renderer, with only the bundled
 * fonts loaded) does not fall back glyph by glyph: when the requested face lacks a character, the
 * whole run is drawn with a bundled face that has them all, so it is measured with that face.
 */
export function renderFont(text: string, rf: ResolvedFont): ResolvedFont {
  if (!rf.face || missingGlyphs(text, rf).length === 0) return rf;
  const all = loadFaces();
  const covers = (f: FontFace) => {
    for (const ch of text) {
      if (ch <= ' ' || ch === '\u00A0') continue;
      const g = f.font.charToGlyph(ch);
      if (!g || g.index === 0) return false;
    }
    return true;
  };
  const cands = all.filter((f) => f !== rf.face && covers(f));
  const face = pickFace(cands, rf.face.bold, rf.face.italic);
  return face ? { face, requested: rf.requested, bundled: true, widthFactor: 1 } : rf;
}

/** Characters of `text` the resolved face has no glyph for. */
export function missingGlyphs(text: string, rf: ResolvedFont): string[] {
  const face = rf.face;
  if (!face) return [];
  const missing = new Set<string>();
  for (const ch of text) {
    if (ch <= ' ' || ch === ' ') continue;
    const g = face.font.charToGlyph(ch);
    if (!g || g.index === 0) missing.add(ch);
  }
  return Array.from(missing);
}

/** Family name of the face (for messages). */
export function faceName(rf: ResolvedFont): string {
  if (!rf.face) return 'no bundled font';
  const style = rf.face.bold && rf.face.italic ? ' Bold Italic' : rf.face.bold ? ' Bold' : rf.face.italic ? ' Italic' : '';
  return `${rf.face.family}${style}`;
}
