import fs from 'node:fs';
import path from 'node:path';
import { type ProjectThemeConfig, type ThemeOverrides, resolveFigureTheme } from './compiler/figure-theme.js';
import { FONT_PROFILE_IDS } from './compiler/fonts.js';
import { PALETTES, VENUE_PRESETS } from './compiler/palettes.js';
import { z } from 'zod';
import { FigureSpec, FigureSpecSchema } from './spec/schema.js';

export type { ProjectThemeConfig, ResolvedFigureTheme, ResolvedPrintTarget, ThemeOverrides } from './compiler/figure-theme.js';
export { DEFAULT_MIN_FONT_PT, DEFAULT_TARGET_WIDTH_MM, applySpecVenueDefaults, resolveFigureTheme } from './compiler/figure-theme.js';

export const THEME_CONFIG_FILE = 'a2f.config.json';

/**
 * Searches upward from `startDir` for an `a2f.config.json` paper/institution theme file.
 * Keeps all diagrams and data charts in a paper visually cohesive.
 * Throws when the file exists but is not valid JSON or names an unknown venue or palette.
 */
export function loadProjectThemeConfig(startDir: string): { config: ProjectThemeConfig; path: string } | null {
  let cur = path.resolve(startDir);
  for (let i = 0; i < 8; i++) {
    const cand = path.join(cur, THEME_CONFIG_FILE);
    if (fs.existsSync(cand) && fs.statSync(cand).isFile()) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(fs.readFileSync(cand, 'utf-8'));
      } catch (err) {
        throw new Error(`Invalid JSON in ${cand}: ${(err as Error).message}`);
      }
      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
        throw new Error(`${cand} must contain a JSON object`);
      }
      const config = parsed as ProjectThemeConfig;
      if (config.venue !== undefined && !Object.hasOwn(VENUE_PRESETS, config.venue)) {
        throw new Error(`${cand}: unknown venue "${config.venue}" (choose ${Object.keys(VENUE_PRESETS).join(', ')})`);
      }
      if (config.palette !== undefined && !Object.hasOwn(PALETTES, config.palette)) {
        throw new Error(`${cand}: unknown palette "${config.palette}" (choose ${Object.keys(PALETTES).join(', ')})`);
      }
      if (config.font !== undefined && !(FONT_PROFILE_IDS as readonly string[]).includes(config.font)) {
        throw new Error(`${cand}: unknown font "${config.font}" (choose ${FONT_PROFILE_IDS.join(', ')})`);
      }
      return { config, path: cand };
    }
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  return null;
}

/**
 * Merges venue presets, `a2f.config.json` and command-line overrides onto a raw FigureSpec.
 * The command line wins over the spec, and the spec over the config file (see resolveFigureTheme).
 */
export function applyThemeConfigToRawSpec(
  rawSpec: Record<string, unknown>,
  theme?: ProjectThemeConfig | null,
  cliOverrides?: ThemeOverrides,
): Record<string, unknown> {
  return resolveFigureTheme(rawSpec, theme, cliOverrides).spec;
}

export function resolveSpecMinFontPt(spec: FigureSpec): number {
  if (spec.constraints?.minFontPt !== undefined) return spec.constraints.minFontPt;
  if (spec.meta.venue && VENUE_PRESETS[spec.meta.venue]) {
    return VENUE_PRESETS[spec.meta.venue].minFontPt;
  }
  return 7;
}

export interface SvgPrintTarget {
  /** The width the SVG prints at: its root's physical width, else the recorded target width. */
  widthMm?: number;
  /** Where `widthMm` was read from. */
  source?: string;
  /**
   * The width the figure was laid out for (`data-a2f-target-width-mm`, else the metadata, else the
   * physical width). An Agent2Figure figure narrower than its target prints at its own width.
   */
  targetWidthMm?: number;
  minFontPt?: number;
  venue?: string;
}

const MM_PER_UNIT: Record<string, number> = { mm: 1, cm: 10, in: 25.4, pt: 25.4 / 72 };

/**
 * Reads the print size an SVG carries: the root's physical `width="…mm"` (any of mm, cm, in, pt)
 * is the printed width; `data-a2f-target-width-mm` and the `a2f-meta` metadata block record the
 * target width (and the metadata the venue and minimum font size). Returns empty fields for SVGs
 * with none of them.
 */
export function readSvgPrintTarget(svg: string): SvgPrintTarget {
  const out: SvgPrintTarget = {};
  const root = svg.match(/<svg\b[^>]*>/)?.[0] ?? '';
  const meta = svg.match(/<metadata[^>]*id="a2f-meta"[^>]*>([\s\S]*?)<\/metadata>/)?.[1];
  let metaJson: Record<string, unknown> | undefined;
  if (meta) {
    try {
      const decoded = meta
        .replace(/&quot;/g, '"')
        .replace(/&#39;/g, "'")
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&amp;/g, '&');
      metaJson = JSON.parse(decoded) as Record<string, unknown>;
    } catch {
      metaJson = undefined;
    }
  }

  const attrWidth = parseFloat(root.match(/\sdata-a2f-target-width-mm="([0-9.]+)"/)?.[1] ?? '');
  const phys = root.match(/\swidth="([0-9.]+)(mm|cm|in|pt)"/);
  const physMm = phys ? Math.round(parseFloat(phys[1]) * MM_PER_UNIT[phys[2]] * 100) / 100 : NaN;
  const metaWidth = typeof metaJson?.targetWidthMm === 'number' ? metaJson.targetWidthMm : NaN;
  if (physMm > 0) {
    out.widthMm = physMm;
    out.source = 'SVG root width';
  } else if (attrWidth > 0) {
    out.widthMm = attrWidth;
    out.source = 'SVG data-a2f-target-width-mm';
  } else if (metaWidth > 0) {
    out.widthMm = metaWidth;
    out.source = 'SVG a2f-meta';
  }
  const target = [attrWidth, metaWidth, physMm].find((w) => w > 0);
  if (target !== undefined) out.targetWidthMm = target;
  if (typeof metaJson?.minFontPt === 'number') out.minFontPt = metaJson.minFontPt;
  if (typeof metaJson?.venue === 'string') out.venue = metaJson.venue;
  if (out.minFontPt === undefined && out.venue && Object.hasOwn(VENUE_PRESETS, out.venue)) {
    out.minFontPt = VENUE_PRESETS[out.venue as keyof typeof VENUE_PRESETS].minFontPt;
  }
  return out;
}

/** Meta fields validation fills with a default when a spec leaves them out (read from the schema). */
const DEFAULTED_META_FIELDS = Object.entries(FigureSpecSchema.shape.meta.shape)
  .filter(([, field]) => field instanceof z.ZodDefault)
  .map(([key]) => key);

function metaKeysSetByPatch(patch: unknown): Set<string> {
  const keys = new Set<string>();
  const ops = (patch as { ops?: unknown })?.ops;
  if (!Array.isArray(ops)) return keys;
  for (const op of ops) {
    const o = op as { op?: unknown; patch?: unknown };
    if (o?.op === 'update_meta' && o.patch && typeof o.patch === 'object') {
      for (const k of Object.keys(o.patch)) keys.add(k);
    }
  }
  return keys;
}

/**
 * Prepares a patched spec for writing back. A patch is applied to the validated spec, where
 * validation has filled in defaults (width 174, palette, density, direction, constraint values);
 * writing those back would pin them and permanently override a venue or a2f.config.json theme.
 * This removes every such field that the original file did not set and the patch did not set.
 * A patch that changes meta.venue without setting a width also drops the old explicit width, so
 * the new venue's width applies. Returns notes describing what was dropped for that reason.
 */
export function prepareSpecForWriteBack(
  patched: FigureSpec,
  original: Record<string, unknown>,
  patch: unknown,
): { spec: Record<string, unknown>; notes: string[] } {
  const out = structuredClone(patched) as unknown as Record<string, unknown>;
  const notes: string[] = [];
  const meta = out.meta as Record<string, unknown>;
  const origMeta =
    original.meta && typeof original.meta === 'object' && !Array.isArray(original.meta) ? (original.meta as Record<string, unknown>) : {};
  const setByPatch = metaKeysSetByPatch(patch);

  for (const key of DEFAULTED_META_FIELDS) {
    if (!(key in origMeta) && !setByPatch.has(key)) delete meta[key];
  }
  if (
    setByPatch.has('venue') &&
    !setByPatch.has('targetWidthMm') &&
    origMeta.targetWidthMm !== undefined &&
    meta.venue !== origMeta.venue &&
    typeof meta.venue === 'string' &&
    Object.hasOwn(VENUE_PRESETS, meta.venue)
  ) {
    delete meta.targetWidthMm;
    const venue = VENUE_PRESETS[meta.venue as keyof typeof VENUE_PRESETS];
    notes.push(
      `The patch changed meta.venue to ${venue.name}; removed meta.targetWidthMm (${String(origMeta.targetWidthMm)} mm) so the venue width (${venue.targetWidthMm} mm) applies.`,
    );
  }

  if (out.constraints && typeof out.constraints === 'object') {
    const origConstraints =
      original.constraints && typeof original.constraints === 'object' ? (original.constraints as Record<string, unknown>) : undefined;
    if (!origConstraints) {
      delete out.constraints;
    } else {
      const c = out.constraints as Record<string, unknown>;
      for (const k of Object.keys(c)) if (!(k in origConstraints)) delete c[k];
    }
  }
  if (original.version === undefined) delete out.version;
  return { spec: out, notes };
}
