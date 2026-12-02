/**
 * Print target resolution: the one place that decides a figure's printed width, minimum font size,
 * venue and palette from the command line, the spec and the project's a2f.config.json.
 *
 * Precedence, highest first:
 *   command line (--width-mm, then --venue)  >  spec (meta.targetWidthMm / constraints.minFontPt,
 *   then meta.venue)  >  a2f.config.json (targetWidthMm / minFontPt, then venue)  >  174 mm / 7 pt.
 *
 * A venue supplies both a width and a minimum font size; an explicit width or minimum font at the
 * same level or a higher one wins over the venue's. The palette follows the same order (--palette >
 * meta.palette > the config's palette); the config's customPalette colours apply only when its own
 * palette is the one in effect. Pure (no Node imports): the browser bundle and
 * compileFigureSpec use it too.
 */
import type { FontProfileId } from './fonts.js';
import { type CustomPaletteOverrides, type PaletteName, VENUE_PRESETS, type VenuePreset, type VenuePresetName } from './palettes.js';

export const DEFAULT_TARGET_WIDTH_MM = 174;
export const DEFAULT_MIN_FONT_PT = 7;

/** Project-wide theme defaults read from `a2f.config.json`. */
export interface ProjectThemeConfig {
  palette?: PaletteName;
  customPalette?: CustomPaletteOverrides;
  venue?: VenuePresetName;
  targetWidthMm?: number;
  density?: 'compact' | 'balanced' | 'detailed';
  minFontPt?: number;
  /** Font profile of every figure and chart in the paper (compiler/fonts.ts). */
  font?: FontProfileId;
}

/** Values given on the command line (or as MCP tool arguments): they override the spec. */
export interface ThemeOverrides {
  venue?: VenuePresetName;
  palette?: PaletteName;
  widthMm?: number;
}

export interface ResolvedPrintTarget {
  targetWidthMm: number;
  /** Where the width came from, e.g. `--venue nature_1col` or `spec meta.targetWidthMm`. */
  widthSource: string;
  minFontPt: number;
  minFontSource: string;
  venue?: VenuePresetName;
  palette?: PaletteName;
}

export interface ResolvedFigureTheme {
  /** A copy of the raw spec with the resolved width, venue, minimum font and theme written in. */
  spec: Record<string, unknown>;
  target: ResolvedPrintTarget;
  warnings: string[];
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function presetOf(name: unknown): VenuePreset | undefined {
  return typeof name === 'string' && Object.hasOwn(VENUE_PRESETS, name) ? VENUE_PRESETS[name as VenuePresetName] : undefined;
}

function finiteNumber(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) ? v : undefined;
}

/**
 * Resolves the print target and theme of a raw (unvalidated) FigureSpec. Returns a copy with the
 * resolved values written in explicitly, so validation defaults never mask them.
 */
export function resolveFigureTheme(
  rawSpec: Record<string, unknown>,
  theme?: ProjectThemeConfig | null,
  cli?: ThemeOverrides,
): ResolvedFigureTheme {
  const next = structuredClone(rawSpec);
  const meta: Record<string, unknown> = isRecord(next.meta) ? next.meta : {};
  next.meta = meta;
  const constraints: Record<string, unknown> | undefined = isRecord(next.constraints) ? next.constraints : undefined;
  const warnings: string[] = [];

  const cliVenue = presetOf(cli?.venue);
  const specVenue = presetOf(meta.venue);
  const themeVenue = presetOf(theme?.venue);

  // Venue: command line > spec > a2f.config.json. An unknown spec venue is left for validation to reject.
  const venueName: VenuePresetName | undefined = cliVenue?.name ?? (meta.venue === undefined ? themeVenue?.name : specVenue?.name);
  const venue = presetOf(venueName);

  // Width.
  let targetWidthMm = DEFAULT_TARGET_WIDTH_MM;
  let widthSource = 'default';
  const cliWidth = finiteNumber(cli?.widthMm);
  const specWidth = finiteNumber(meta.targetWidthMm);
  const themeWidth = finiteNumber(theme?.targetWidthMm);
  if (cliWidth !== undefined) {
    targetWidthMm = cliWidth;
    widthSource = '--width-mm';
  } else if (cliVenue) {
    targetWidthMm = cliVenue.targetWidthMm;
    widthSource = `--venue ${cliVenue.name}`;
  } else if (specWidth !== undefined) {
    targetWidthMm = specWidth;
    widthSource = 'spec meta.targetWidthMm';
  } else if (specVenue) {
    targetWidthMm = specVenue.targetWidthMm;
    widthSource = `spec venue ${specVenue.name}`;
  } else if (themeWidth !== undefined) {
    targetWidthMm = themeWidth;
    widthSource = 'a2f.config.json targetWidthMm';
  } else if (themeVenue && meta.venue === undefined) {
    targetWidthMm = themeVenue.targetWidthMm;
    widthSource = `a2f.config.json venue ${themeVenue.name}`;
  }

  // Minimum print font size.
  let minFontPt = DEFAULT_MIN_FONT_PT;
  let minFontSource = 'default';
  const specMinFont = finiteNumber(constraints?.minFontPt);
  const themeMinFont = finiteNumber(theme?.minFontPt);
  if (cliVenue) {
    minFontPt = cliVenue.minFontPt;
    minFontSource = `--venue ${cliVenue.name}`;
  } else if (specMinFont !== undefined) {
    minFontPt = specMinFont;
    minFontSource = 'spec constraints.minFontPt';
  } else if (specVenue) {
    minFontPt = specVenue.minFontPt;
    minFontSource = `spec venue ${specVenue.name}`;
  } else if (themeMinFont !== undefined) {
    minFontPt = themeMinFont;
    minFontSource = 'a2f.config.json minFontPt';
  } else if (themeVenue && meta.venue === undefined) {
    minFontPt = themeVenue.minFontPt;
    minFontSource = `a2f.config.json venue ${themeVenue.name}`;
  }

  if (venue && cliWidth === undefined && !widthSource.endsWith(` ${venue.name}`) && Math.abs(targetWidthMm - venue.targetWidthMm) > 0.5) {
    warnings.push(
      `Printed width ${targetWidthMm} mm (${widthSource}) differs from the ${venue.name} width (${venue.targetWidthMm} mm); ` +
        `the figure is laid out and audited at ${targetWidthMm} mm. Remove the explicit width to use the venue's.`,
    );
  }

  if (venueName) meta.venue = venueName;
  if (widthSource !== 'default') meta.targetWidthMm = targetWidthMm;
  if (minFontSource !== 'default') {
    next.constraints = { ...(constraints ?? {}), minFontPt };
  }

  const palette = cli?.palette ?? (meta.palette as PaletteName | undefined) ?? theme?.palette;
  if (palette) meta.palette = palette;
  // The config's colour overrides belong to the config's palette: they apply when that palette is
  // the one in effect (nothing on the command line or in the spec chose another), never on top of
  // a palette the spec or --palette picked. The spec's own customPalette still wins key by key.
  const themePaletteInEffect = palette === undefined || palette === theme?.palette;
  if (theme?.customPalette && themePaletteInEffect) {
    meta.customPalette = { ...theme.customPalette, ...(isRecord(meta.customPalette) ? meta.customPalette : {}) };
  }
  if (meta.density === undefined && theme?.density) meta.density = theme.density;
  if (meta.font === undefined && theme?.font) meta.font = theme.font;

  return {
    spec: next,
    target: { targetWidthMm, widthSource, minFontPt, minFontSource, venue: venueName, palette },
    warnings,
  };
}

/**
 * Fills a spec's width and minimum font from its own `meta.venue` when it does not set them
 * explicitly, without warnings. compileFigureSpec runs this, so library and browser callers get the
 * same venue behaviour as the CLI. Non-object input is returned unchanged for validation to reject.
 */
export function applySpecVenueDefaults<T>(rawSpec: T): T {
  if (!isRecord(rawSpec) || !isRecord(rawSpec.meta) || !presetOf(rawSpec.meta.venue)) return rawSpec;
  const constraints = isRecord(rawSpec.constraints) ? rawSpec.constraints : undefined;
  if (rawSpec.meta.targetWidthMm !== undefined && constraints?.minFontPt !== undefined) return rawSpec;
  return resolveFigureTheme(rawSpec).spec as T;
}
