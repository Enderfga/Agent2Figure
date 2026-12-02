import fs from 'node:fs';
import path from 'node:path';
import { loadProjectThemeConfig } from '../theme-config.js';
import { type Diagnostic, type LocationIndex, emptyLocationIndex, pathKey } from './errors.js';
import type { ComponentLibrary } from './expand.js';
import { parseSourceText } from './source.js';

/**
 * Reading a FigureSpec file the way every CLI entry point does: JSON(C) with positions, plus the
 * component/style library an `a2f.config.json` may point at (`"components": "lib.json"` or a list
 * of files, each `{ "components": {...}, "styles": {...} }`, relative to the config file).
 */

export interface LoadedSpec {
  /** The spec as written (undefined when it could not be read or parsed). */
  raw: unknown;
  /** Name shown in diagnostics: relative to the working directory when inside it. */
  displayPath: string;
  locations: LocationIndex;
  library?: ComponentLibrary;
  errors: Diagnostic[];
  warnings: Diagnostic[];
}

export function displayPathFor(file: string): string {
  const abs = path.resolve(file);
  const rel = path.relative(process.cwd(), abs);
  return rel && !rel.startsWith('..') && !path.isAbsolute(rel) ? rel : abs;
}

function readText(file: string, displayPath: string): { text?: string; error?: Diagnostic } {
  try {
    return { text: fs.readFileSync(file, 'utf-8') };
  } catch (err) {
    const e = err as NodeJS.ErrnoException;
    return {
      error: {
        severity: 'error',
        code: 'read_error',
        path: [],
        message: e.code === 'ENOENT' ? `cannot read ${displayPath}: no such file` : `cannot read ${displayPath}: ${e.message}`,
        location: { file: displayPath, line: 1, column: 1 },
      },
    };
  }
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** Library files named by an `a2f.config.json` (its `components` field), resolved against its directory. */
export function libraryFilesFromConfig(config: unknown, configPath: string): string[] {
  if (!isRecord(config)) return [];
  const ref = config.components;
  const list = typeof ref === 'string' ? [ref] : Array.isArray(ref) ? ref.filter((r): r is string => typeof r === 'string') : [];
  return list.map((f) => path.resolve(path.dirname(configPath), f));
}

/**
 * Loads component libraries. Later files override earlier ones; positions are indexed under
 * `components.<name>` / `styles.<name>` like definitions written in the spec itself.
 */
export function loadComponentLibrary(files: string[]): {
  library?: ComponentLibrary;
  locations: LocationIndex;
  errors: Diagnostic[];
  warnings: Diagnostic[];
} {
  const locations = emptyLocationIndex();
  const errors: Diagnostic[] = [];
  const warnings: Diagnostic[] = [];
  if (files.length === 0) return { locations, errors, warnings };
  const library: ComponentLibrary = { components: {}, styles: {} };
  for (const file of files) {
    const shown = displayPathFor(file);
    const { text, error } = readText(file, shown);
    if (error) {
      errors.push({ ...error, message: `component library: ${error.message}` });
      continue;
    }
    const parsed = parseSourceText(text!, { file: shown });
    errors.push(...parsed.errors);
    warnings.push(...parsed.warnings);
    if (parsed.errors.length > 0) continue;
    const doc = parsed.value;
    if (!isRecord(doc)) {
      errors.push({
        severity: 'error',
        code: 'library_shape',
        path: [],
        message: 'a component library must be an object with "components" and/or "styles"',
        location: { file: shown, line: 1, column: 1 },
      });
      continue;
    }
    for (const key of Object.keys(doc)) {
      if (key !== 'components' && key !== 'styles' && key !== '$schema') {
        warnings.push({
          severity: 'warning',
          code: 'library_shape',
          path: [key],
          message: `component library: "${key}" is ignored; a library holds only "components" and "styles"`,
          location: parsed.locations.keys.get(pathKey([key])),
        });
      }
    }
    for (const section of ['components', 'styles'] as const) {
      const defs = doc[section];
      if (defs === undefined) continue;
      if (!isRecord(defs)) {
        errors.push({
          severity: 'error',
          code: 'library_shape',
          path: [section],
          message: `"${section}" must be an object mapping names to definitions`,
          location: parsed.locations.values.get(pathKey([section])),
        });
        continue;
      }
      for (const [name, def] of Object.entries(defs)) {
        library[section]![name] = def;
        // A later file replaces the whole definition, positions included.
        const prefix = pathKey([section, name]).slice(0, -1);
        for (const map of [locations.values, locations.keys]) {
          for (const k of [...map.keys()]) if (k === pathKey([section, name]) || k.startsWith(`${prefix},`)) map.delete(k);
        }
        for (const [k, v] of parsed.locations.values) {
          if (k === pathKey([section, name]) || k.startsWith(`${prefix},`)) locations.values.set(k, v);
        }
        for (const [k, v] of parsed.locations.keys) {
          if (k === pathKey([section, name]) || k.startsWith(`${prefix},`)) locations.keys.set(k, v);
        }
      }
    }
  }
  return { library, locations, errors, warnings };
}

/**
 * Reads and parses a spec file and the component library of the nearest `a2f.config.json`.
 * Library positions are added to the spec's location index for definitions the spec does not
 * override.
 */
export function loadSpecFile(file: string, opts?: { configDir?: string }): LoadedSpec {
  const abs = path.resolve(file);
  const displayPath = displayPathFor(abs);
  const { text, error } = readText(abs, displayPath);
  if (error) {
    return { raw: undefined, displayPath, locations: emptyLocationIndex(), errors: [error], warnings: [] };
  }
  const parsed = parseSourceText(text!, { file: displayPath });
  const result: LoadedSpec = {
    raw: parsed.value,
    displayPath,
    locations: parsed.locations,
    errors: parsed.errors,
    warnings: parsed.warnings,
  };

  // A config file that cannot be read is an error of this spec's build, reported like the others.
  let theme: ReturnType<typeof loadProjectThemeConfig> = null;
  try {
    theme = loadProjectThemeConfig(opts?.configDir ?? path.dirname(abs));
  } catch (err) {
    result.errors.push({ severity: 'error', code: 'config_error', path: [], message: (err as Error).message });
  }
  if (theme) {
    const files = libraryFilesFromConfig(theme.config, theme.path);
    const lib = loadComponentLibrary(files);
    result.errors.push(...lib.errors);
    result.warnings.push(...lib.warnings);
    if (lib.library) {
      result.library = lib.library;
      const own = isRecord(parsed.value) ? parsed.value : {};
      for (const [k, v] of lib.locations.values) {
        const [section, name] = JSON.parse(k) as [string, string];
        if (isRecord(own[section]) && name in (own[section] as Record<string, unknown>)) continue;
        if (!result.locations.values.has(k)) result.locations.values.set(k, v);
      }
      for (const [k, v] of lib.locations.keys) {
        const [section, name] = JSON.parse(k) as [string, string];
        if (isRecord(own[section]) && name in (own[section] as Record<string, unknown>)) continue;
        if (!result.locations.keys.has(k)) result.locations.keys.set(k, v);
      }
    }
  }
  return result;
}
