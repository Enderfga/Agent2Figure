/**
 * Node text measurement: the shared measurement core (text-metrics.ts) fed with the bundled TTFs
 * read from assets/fonts, and the TeX engine (mathjax-full) loaded synchronously on first use.
 * The browser bundle swaps this module for browser-text-measure.ts.
 */

import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import opentype from 'opentype.js';
import { fontFaces } from './fonts.js';
import { MATHJAX_PACKAGE_MODULES, createMathJaxEngine, registerMathEngineLoader } from './math.js';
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

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function resolveFontDir(): string {
  // Works both from src/compiler (tsx) and dist/src/compiler (compiled JS)
  const candidates = [path.resolve(__dirname, '../../assets/fonts'), path.resolve(__dirname, '../../../assets/fonts')];
  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, 'Carlito-Regular.ttf'))) {
      return dir;
    }
  }
  throw new Error(`Bundled fonts not found. Checked: ${candidates.join(', ')}`);
}

export const FONT_DIR = resolveFontDir();

/** Every bundled font file of every profile. */
export const BUNDLED_FONT_FILES = fontFaces()
  .map((f) => path.join(FONT_DIR, f.file))
  .filter((p) => fs.existsSync(p));

/** The font files a figure in `profile` can use (body faces, symbol fallback, mono). */
export function fontFilesForProfile(profile?: string | null): string[] {
  return fontFaces(profile ?? 'carlito')
    .map((f) => path.join(FONT_DIR, f.file))
    .filter((p) => fs.existsSync(p));
}

const loaded = new Map<string, opentype.Font | null>();

setFontSource({
  face(file: string): opentype.Font | null {
    if (!loaded.has(file)) {
      const p = path.join(FONT_DIR, file);
      loaded.set(file, fs.existsSync(p) ? opentype.loadSync(p) : null);
    }
    return loaded.get(file)!;
  },
});

registerMathEngineLoader(() => {
  const req = createRequire(import.meta.url);
  for (const mod of MATHJAX_PACKAGE_MODULES) req(mod);
  return createMathJaxEngine({
    mathjax: req('mathjax-full/js/mathjax.js').mathjax,
    TeX: req('mathjax-full/js/input/tex.js').TeX,
    SVG: req('mathjax-full/js/output/svg.js').SVG,
    liteAdaptor: req('mathjax-full/js/adaptors/liteAdaptor.js').liteAdaptor,
    RegisterHTMLHandler: req('mathjax-full/js/handlers/html.js').RegisterHTMLHandler,
  });
});
