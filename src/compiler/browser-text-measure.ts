/**
 * Browser text measurement: the same measurement core as Node (text-metrics.ts), fed with fonts
 * fetched over HTTP. scripts/build-browser.mjs swaps every import of text-measure.ts for this file.
 *
 * Call `await loadBrowserFonts(baseUrl, profile)` before compiling: until the faces are parsed,
 * widths are estimates and every compile reports that in its warnings. TeX math needs
 * `await loadMathEngine()` from the bundle entry (a separate chunk, fetched only on demand).
 */

import opentype from 'opentype.js';
import { fontFaces } from './fonts.js';
import { setFontSource } from './text-metrics.js';

export {
  FONT_FAMILY,
  MONO_FONT_FAMILY,
  SYMBOL_FONT_FAMILY,
  activeFontProfile,
  activeWrapScale,
  drainTypesetWarnings,
  findUnsupportedGlyphs,
  layoutRichLine,
  measureLineExtents,
  measureMultiline,
  measureTextWidth,
  splitByFace,
  textClusters,
  withTypesetting,
  wrapText,
} from './text-metrics.js';
export type {
  FaceSegment,
  LayoutOpts,
  LineDiagnostics,
  MeasureOpts,
  RichLine,
  RichMathItem,
  RichTextItem,
} from './text-metrics.js';

export const FONT_DIR = '';
export const BUNDLED_FONT_FILES: string[] = [];
export function fontFilesForProfile(_profile?: string | null): string[] {
  return [];
}

const faces = new Map<string, opentype.Font>();

setFontSource({ face: (file) => faces.get(file) ?? null });

/** Installs one parsed face under its registry file name (e.g. `Carlito-Bold.ttf`). */
export function setBrowserFontFace(file: string, font: opentype.Font | null): void {
  if (font) faces.set(file, font);
  else faces.delete(file);
  setFontSource({ face: (f) => faces.get(f) ?? null });
}

/** Carlito Regular and Bold parsed by the caller (kept for existing integrations). */
export function setBrowserFonts(regular: opentype.Font | null, bold: opentype.Font | null): void {
  setBrowserFontFace('Carlito-Regular.ttf', regular);
  setBrowserFontFace('Carlito-Bold.ttf', bold);
}

/**
 * Fetches and parses every face a figure in `profile` uses (body family, symbol fallback, mono)
 * from `baseUrl`, which serves the files of assets/fonts. Without a profile, every profile's faces.
 * Resolves false when any file fails to load.
 */
export async function loadBrowserFonts(baseUrl: string, profile?: string | null): Promise<boolean> {
  const cleanBase = baseUrl.replace(/\/+$/, '');
  const files = [...new Set(fontFaces(profile).map((f) => f.file))].filter((f) => !faces.has(f));
  try {
    const results = await Promise.all(
      files.map(async (file) => {
        const res = await fetch(`${cleanBase}/${file}`);
        if (!res.ok) return false;
        faces.set(file, opentype.parse(await res.arrayBuffer()));
        return true;
      }),
    );
    setFontSource({ face: (f) => faces.get(f) ?? null });
    return results.every(Boolean);
  } catch {
    return false;
  }
}

/** The Carlito profile's faces (kept for existing integrations; same as loadBrowserFonts(baseUrl, 'carlito')). */
export function loadBrowserCarlitoFonts(baseUrl: string): Promise<boolean> {
  return loadBrowserFonts(baseUrl, 'carlito');
}
