/**
 * Browser bundle entry (scripts/build-browser.mjs). Fonts and the TeX engine are fetched on demand:
 * `compileFigureSpecAsync` loads the faces of the spec's font profile and, when the figure has math,
 * the MathJax chunk, then compiles. `compileFigureSpec` stays synchronous for callers that loaded
 * both themselves (`loadBrowserFonts`, `loadMathEngine`).
 */

import type { EmitSvgOptions } from './svg-emit.js';
import { type CompileError, type CompileResult, compileFigureSpec } from './index.js';
import { mathEngineLoaded, setMathEngine, takeMathMissed } from './math.js';
import { loadBrowserFonts } from './browser-text-measure.js';

export { compileFigureSpec } from './index.js';
export { validateFigureSpec } from '../spec/validate.js';
export { PALETTES, VENUE_PRESETS, getPalette, deriveRoleStyle } from './palettes.js';
export { loadBrowserCarlitoFonts, loadBrowserFonts, setBrowserFontFace, setBrowserFonts } from './browser-text-measure.js';
export { FONT_PROFILES, FONT_PROFILE_IDS, fontFaceCss, fontFaces } from './fonts.js';

/** Loads the TeX engine chunk (once). */
export async function loadMathEngine(): Promise<void> {
  if (mathEngineLoaded()) return;
  const { createBrowserMathEngine } = await import('./math-browser.js');
  setMathEngine(createBrowserMathEngine());
}

/** True when a raw spec has inline `$…$` math or equation nodes, which need the TeX engine. */
export function specNeedsMath(rawSpec: unknown): boolean {
  const json = JSON.stringify(rawSpec ?? null);
  return /"kind":"equation"/.test(json) || /\$[^$\s][^$]*\$/.test(json);
}

/**
 * Loads what a spec needs (the fonts of its profile from `fontBaseUrl`, the TeX engine if it has
 * math) and compiles it. Resolves the compile result; font load failures surface as warnings.
 */
export async function compileFigureSpecAsync(
  rawSpec: unknown,
  opts: EmitSvgOptions & { fontBaseUrl: string },
): Promise<CompileResult | CompileError> {
  const profile = (rawSpec as { meta?: { font?: string } } | null)?.meta?.font ?? 'carlito';
  await loadBrowserFonts(opts.fontBaseUrl, profile);
  if (specNeedsMath(rawSpec)) await loadMathEngine();
  const { fontBaseUrl: _ignored, ...emitOpts } = opts;
  takeMathMissed();
  const result = compileFigureSpec(rawSpec, emitOpts);
  // Primitives can draw math of their own (flow-field vector labels): load the engine and recompile.
  if (!takeMathMissed()) return result;
  await loadMathEngine();
  return compileFigureSpec(rawSpec, emitOpts);
}
