/**
 * The file-producing operations behind `a2f compile`, `patch`, `audit` and `chart`, shared by the
 * CLI and the MCP server so both resolve widths, assets, exports and exit status the same way.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { readAssetDataUri } from './assets/image-file.js';
import { PX_PER_MM } from './compiler/layout/geometry.js';
import { svgShape } from './compiler/primitives/asset.js';
import { type AssetProvider, type ResolvedAssetsSummary, findPlaceholderAssets, listAssetNodes, resolveSpecAssets } from './assets/provider.js';
import { type SvgAuditReport, auditSvg } from './audit/svg-audit.js';
import type { ResolvedPrintTarget } from './compiler/figure-theme.js';
import { type CompileResult, compileFigureSpec } from './compiler/index.js';
import type { RoutingDiagnostic } from './compiler/router.js';
import type { PaletteName, VenuePresetName } from './compiler/palettes.js';
import { STYLE_FILE, WROTE_IMAGE, exportTikz, standaloneName, tikzPrefixProblem } from './export/tikz/index.js';
import { exportSvgToVectorPdf, renderSvgToPng, toGrayscalePng, toSquintPng } from './render/renderer.js';
import { type Diagnostic, type LocationIndex, formatDiagnostic } from './spec/errors.js';
import { loadSpecFile } from './spec/load.js';
import { validateChartSpec } from './spec/chart-schema.js';
import { applyFigurePatch } from './spec/patch.js';
import type { FigureSpec } from './spec/schema.js';
import { parseSourceText } from './spec/source.js';
import { rewriteJsonText } from './spec/jsonc-write.js';
import { type ValidateOptions, validateFigureSpec } from './spec/validate.js';
import { loadProjectThemeConfig, prepareSpecForWriteBack, readSvgPrintTarget, resolveFigureTheme, resolveSpecMinFontPt } from './theme-config.js';

/** Bad input from the caller (missing file, invalid JSON, conflicting options): not a compile failure. */
export class InputError extends Error {}

export const IMAGE_KEY_HINT = 'set OPENAI_API_KEY, or GEMINI_API_KEY / GOOGLE_API_KEY';

const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url));

/** Path of a file shipped in the package (extras/, examples/), from src/ under tsx or dist/src/ after a build. */
export function packageFile(relPath: string): string {
  const candidates = [path.resolve(MODULE_DIR, '..', relPath), path.resolve(MODULE_DIR, '..', '..', relPath)];
  return candidates.find((c) => fs.existsSync(c)) ?? candidates[0];
}

export function readJsonFile(file: string, what: string): unknown {
  const abs = path.resolve(file);
  let text: string;
  try {
    text = fs.readFileSync(abs, 'utf-8');
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') throw new InputError(`${what} not found: ${abs}`);
    if (code === 'EISDIR') throw new InputError(`${what} is a directory, expected a JSON file: ${abs}`);
    throw new InputError(`cannot read ${what} ${abs}: ${(err as Error).message}`);
  }
  try {
    return JSON.parse(text);
  } catch (err) {
    throw new InputError(`${what} is not valid JSON: ${abs}: ${(err as Error).message}`);
  }
}

export function readJsonObject(file: string, what: string): Record<string, unknown> {
  const v = readJsonFile(file, what);
  if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new InputError(`${what} must contain a JSON object: ${path.resolve(file)}`);
  return v as Record<string, unknown>;
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function checkReadable(abs: string, what: string): void {
  if (!fs.existsSync(abs)) throw new InputError(`${what} not found: ${abs}`);
  if (fs.statSync(abs).isDirectory()) throw new InputError(`${what} is a directory, expected a JSON file: ${abs}`);
}

/**
 * A FigureSpec file as written (JSON with comments), with what diagnostics need: the position of
 * every value, and the component library its a2f.config.json names.
 */
export function readSpecFile(file: string): { raw: Record<string, unknown>; source: ValidateOptions } {
  const abs = path.resolve(file);
  checkReadable(abs, 'spec file');
  const loaded = loadSpecFile(abs);
  if (loaded.errors.length > 0) {
    const syntax = loaded.errors.some((e) => e.code === 'syntax');
    throw new InputError(`spec file ${syntax ? 'is not valid JSON' : 'cannot be read'}: ${abs}\n${loaded.errors.map((e) => `  - ${formatDiagnostic(e)}`).join('\n')}`);
  }
  if (!isObject(loaded.raw)) throw new InputError(`spec file must contain a JSON object: ${abs}`);
  return { raw: loaded.raw, source: { locations: loaded.locations, library: loaded.library, sourceDiagnostics: loaded.warnings } };
}

/** A FigurePatch file (JSON with comments) and the position of every value, for patch errors. */
export function readPatchFile(file: string): { patch: unknown; locations: LocationIndex } {
  const abs = path.resolve(file);
  checkReadable(abs, 'patch file');
  const parsed = parseSourceText(fs.readFileSync(abs, 'utf-8'), { file: path.relative(process.cwd(), abs) || abs });
  if (parsed.errors.length > 0) {
    throw new InputError(`patch file is not valid JSON: ${abs}\n${parsed.errors.map((e) => `  - ${formatDiagnostic(e)}`).join('\n')}`);
  }
  return { patch: parsed.value, locations: parsed.locations };
}

function loadTheme(dir: string) {
  try {
    return loadProjectThemeConfig(dir);
  } catch (err) {
    throw new InputError((err as Error).message);
  }
}

const PIP_NAMES: Record<string, string> = { PIL: 'Pillow', yaml: 'PyYAML' };

/** One line explaining why a Python helper failed: a missing module with its pip name, or the last output line. */
export function summarizePythonFailure(output: string): string {
  const mod = output.match(/No module named '([^']+)'/);
  if (mod) {
    const top = mod[1].split('.')[0];
    return `Python module ${top} is missing (pip install ${PIP_NAMES[top] ?? top})`;
  }
  const lines = output
    .trim()
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  return lines[lines.length - 1] ?? 'no error output';
}

export function runPython(python: string, args: string[]): { ok: true; stdout: string; stderr: string } | { ok: false; error: string } {
  const res = spawnSync(python, args, { encoding: 'utf-8', maxBuffer: 64 * 1024 * 1024 });
  if (res.error) {
    const code = (res.error as NodeJS.ErrnoException).code;
    return {
      ok: false,
      error: code === 'ENOENT' ? `Python interpreter not found: ${python} (pass --python or set A2F_PYTHON)` : res.error.message,
    };
  }
  if (res.status !== 0) return { ok: false, error: summarizePythonFailure(`${res.stderr ?? ''}\n${res.stdout ?? ''}`) };
  return { ok: true, stdout: res.stdout ?? '', stderr: res.stderr ?? '' };
}

/** An SVG's pictures that are drawings themselves, as pixels: PowerPoint shapes cannot hold them. */
function withDrawingsAsPixels(svg: string): string {
  return svg.replace(/<image\b[^>]*?\shref="(data:image\/svg\+xml[^"]*)"[^>]*>/g, (tag, uri: string) => {
    const read = readAssetDataUri(uri.replace(/&amp;/g, '&'));
    if ('error' in read) return tag;
    const text = new TextDecoder().decode(read.data);
    const box = /\swidth="([\d.]+)"/.exec(tag);
    const shape = svgShape(text);
    if (!shape || !box) return tag;
    const w = Math.min(3000, Math.ceil(Number(box[1]) * 3));
    const h = Math.max(1, Math.round(w / shape));
    const page = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><image href="${uri}" width="${w}" height="${h}"/></svg>`;
    return tag.replace(uri, `data:image/png;base64,${renderSvgToPng(page, { scale: 1 }).toString('base64')}`);
  });
}

/** Runs the PowerPoint exporter on an SVG file; `warnings` says what of it PowerPoint could not take. */
export function exportPptx(python: string, svgPath: string, out: string, groups = false): { ok: true; log: string; warnings: string[] } | { ok: false; error: string } {
  const svg = fs.readFileSync(svgPath, 'utf-8');
  const ready = svg.includes('data:image/svg+xml') ? withDrawingsAsPixels(svg) : svg;
  // Beside the original, so that linked pictures are still found
  const input = ready === svg ? svgPath : path.join(path.dirname(svgPath), `.${path.basename(svgPath, '.svg')}-${process.pid}-pptx.svg`);
  try {
    if (input !== svgPath) fs.writeFileSync(input, ready);
    const res = runPython(python, [packageFile('extras/export_pptx.py'), input, '-o', out, ...(groups ? ['--groups'] : [])]);
    if (!res.ok) return res;
    const warnings = [...res.stderr.matchAll(/not exported faithfully: (.+)/g)].map((m) => `PPTX: ${m[1].replace(/\s+/g, ' ')}`);
    return { ok: true, log: res.stdout.trim(), warnings };
  } finally {
    if (input !== svgPath) fs.rmSync(input, { force: true });
  }
}

export function defaultPython(): string {
  return process.env.A2F_PYTHON || 'python3';
}

/** Asset resolution for a compile: reuse `src` files and the `.assets` cache; generate only when asked. */
export async function prepareAssets(
  spec: FigureSpec,
  opts: { outDir: string; specDir: string; generate: boolean; provider?: AssetProvider },
): Promise<{ spec: FigureSpec; summary?: ResolvedAssetsSummary }> {
  if (listAssetNodes(spec).length === 0) return { spec };
  const res = await resolveSpecAssets(spec, {
    provider: opts.provider,
    cacheDir: path.join(opts.outDir, '.assets'),
    baseDir: opts.specDir,
    generate: opts.generate,
  });
  return { spec: res.spec, summary: res.summary };
}

/**
 * The asset nodes a compiled spec draws as placeholders and why: the reason asset resolution gave
 * for a `src` it could not use (a refused file, a failed download), else the compiled spec's own.
 * `generatable`: the node has a prompt, so `--resolve-assets` can give it an image.
 */
export function placeholderReasons(
  spec: FigureSpec,
  specDir: string,
  summary?: Pick<ResolvedAssetsSummary, 'failed'>,
): Array<{ nodeId: string; reason: string; generatable: boolean }> {
  const prompts = new Set(listAssetNodes(spec).filter((a) => a.prompt).map((a) => a.id));
  return findPlaceholderAssets(spec, specDir).map((p) => ({
    nodeId: p.nodeId,
    reason: summary?.failed.find((x) => x.nodeId === p.nodeId)?.reason ?? p.reason,
    generatable: prompts.has(p.nodeId),
  }));
}

/**
 * Edges the router could not draw (`route_failed`, `edge_to_ancestor`): hard routing diagnostics,
 * one line each. `--strict` fails on them as it fails on hard audit violations.
 */
export function hardRoutingProblems(routing: readonly RoutingDiagnostic[]): string[] {
  return routing.filter((d) => d.severity === 'hard').map((d) => `edge "${d.edgeId}" was not drawn (${d.code})`);
}

/**
 * The print size an audit ran at, in one shape wherever a report is returned or written (compile,
 * patch, audit and chart; CLI, MCP and audit.json).
 */
export interface AuditPrint {
  /** The width the figure prints at, in mm; font sizes are measured at this width. */
  widthMm: number;
  /** Where that width came from: `--width-mm`, `spec venue neurips`, `SVG root width`, … */
  source: string;
  minFontPt: number;
  /** The width the figure was laid out for, when known; a figure narrower than it prints at its own width. */
  targetWidthMm?: number;
}

/** An audit report with its print size stated as {@link AuditPrint}. */
export type AuditReport = Omit<SvgAuditReport, 'print'> & { print: AuditPrint };

function auditAt(svg: string, print: AuditPrint, density: boolean): AuditReport {
  const report = auditSvg(svg, { targetWidthMm: print.widthMm, minFontPt: print.minFontPt, runDensityScreen: density });
  return { ...report, print };
}

/** A compiled figure's resolved target and the width it actually prints at: its root's physical width. */
export type CompiledPrintTarget = ResolvedPrintTarget & { printedWidthMm: number };

function compiledPrint(svg: string, spec: FigureSpec, resolved: ResolvedPrintTarget): { target: CompiledPrintTarget; audit: AuditPrint } {
  const targetWidthMm = spec.meta.targetWidthMm;
  const minFontPt = resolveSpecMinFontPt(spec);
  const root = readSvgPrintTarget(svg).widthMm;
  // A figure narrower than its target prints at its own width (at most the target).
  const narrower = root !== undefined && root < targetWidthMm - 0.05;
  const printedWidthMm = narrower ? root : targetWidthMm;
  return {
    target: { ...resolved, targetWidthMm, minFontPt, printedWidthMm },
    audit: {
      widthMm: printedWidthMm,
      source: narrower ? `content width (target from ${resolved.widthSource})` : resolved.widthSource,
      minFontPt,
      targetWidthMm,
    },
  };
}

export function auditFileName(prefix: string): string {
  return prefix === 'figure' ? 'audit.json' : `${prefix}.audit.json`;
}

/** A prefix names files in the output directory; it cannot lead out of it. */
export function checkPrefix(prefix: string): void {
  if (/[\\/]/.test(prefix) || prefix === '') throw new InputError(`the output prefix is a file name prefix, not a path: "${prefix}"`);
}

/** A prefix for the LaTeX export, which also names files that LaTeX reads. */
export function checkTikzPrefix(prefix: string): void {
  const problem = tikzPrefixProblem(prefix);
  if (problem) throw new InputError(problem);
}

/**
 * Writes the LaTeX export of a figure compiled with `interchange: true`. A file that already says the
 * same is left alone: `a2f watch` often writes into a folder it watches, and latexmk looks at file
 * times. The picture comes last, so the rest is in place when something waiting for it wakes up.
 */
export function writeTikz(compiled: CompileResult, outDir: string, prefix: string): { files: Record<string, string>; warnings: string[] } {
  const folder = path.join(outDir, `${prefix}-images`);
  const before = writtenImages(outDir, prefix);
  // Files in the folder that no export wrote, such as the spec's own pictures: the images take other names
  const found = fs.statSync(folder, { throwIfNoEntry: false })?.isDirectory() ? fs.readdirSync(folder).map((f) => `${prefix}-images/${f}`) : [];
  const tikz = exportTikz(compiled, { prefix, avoid: found.filter((f) => !before.includes(f)) });
  const write = (name: string, data: string | Uint8Array): string => {
    const file = path.join(outDir, name);
    const bytes = Buffer.from(data);
    try {
      if (fs.readFileSync(file).equals(bytes)) return file;
    } catch {
      // new or unreadable: written below, where an error names the file
    }
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, bytes);
    return file;
  };
  if (tikz.images.length > 0 && fs.existsSync(folder) && !fs.statSync(folder).isDirectory()) {
    throw new Error(`cannot write the figure's images: ${folder} is a file, not a folder`);
  }
  for (const image of tikz.images) write(image.path, image.data);
  // Pictures the earlier export wrote (its .tikz names them) that this one no longer uses. Nothing else
  // in the folder is touched, and nothing behind a link to another folder.
  // A disk that ignores case holds Photo.png and photo.png as one file: compared by the file itself
  const fileId = (name: string) => {
    const st = fs.statSync(path.join(outDir, name), { throwIfNoEntry: false });
    return st ? `${st.dev}:${st.ino}` : null;
  };
  const used = new Set(tikz.images.map((i) => fileId(i.path)));
  if (before.length > 0 && fs.lstatSync(folder, { throwIfNoEntry: false })?.isDirectory()) {
    for (const name of before) {
      const id = fileId(name);
      if (id && !used.has(id)) fs.rmSync(path.join(outDir, name), { force: true });
    }
    if (fs.readdirSync(folder).length === 0) fs.rmdirSync(folder);
  }
  const tikzStyle = write(STYLE_FILE, tikz.style);
  const tex = write(standaloneName(prefix), tikz.standalone);
  return {
    files: {
      tikz: write(`${prefix}.tikz`, tikz.tikz),
      tex,
      tikzStyle,
      ...(tikz.images.length > 0 ? { tikzImages: path.join(outDir, `${prefix}-images`) } : {}),
    },
    warnings: tikz.warnings.map((w) => `TikZ export: ${w}`),
  };
}

/** The images the `<prefix>.tikz` already in `outDir` places from `<prefix>-images/`: ones an export wrote. */
function writtenImages(outDir: string, prefix: string): string[] {
  let old: string;
  try {
    old = fs.readFileSync(path.join(outDir, `${prefix}.tikz`), 'utf8');
  } catch {
    return [];
  }
  const folder = `${prefix}-images/`;
  // Only the header the export writes, which no text of the spec reaches: it ends where the code begins
  const lines = old.split(/\r?\n/);
  const code = lines.findIndex((l) => !l.startsWith('%'));
  const header = code < 0 ? lines : lines.slice(0, code);
  return header
    .filter((l) => l.startsWith(WROTE_IMAGE))
    .map((l) => l.slice(WROTE_IMAGE.length))
    .filter((f) => f.startsWith(folder) && /^[A-Za-z0-9_-]+\.[a-z]+$/.test(f.slice(folder.length)));
}

// ─── compile ─────────────────────────────────────────────────────────────────

export interface CompileJobOptions {
  specPath: string;
  outDir?: string;
  prefix?: string;
  pdf?: boolean;
  trim?: boolean;
  pptx?: boolean;
  pptxGroups?: boolean;
  /** Also write the figure as LaTeX: `<prefix>.tikz`, a document that holds it, `a2f-tikz.sty`, and its images. */
  tikz?: boolean;
  /** Run the audit (always on with strict). */
  audit?: boolean;
  /** Fail on hard audit violations, edges the router could not draw, and asset placeholders. */
  strict?: boolean;
  venue?: VenuePresetName;
  palette?: PaletteName;
  widthMm?: number;
  scale?: number;
  xray?: boolean;
  embedAssets?: 'inline' | 'link';
  resolveAssets?: boolean;
  provider?: AssetProvider;
  python?: string;
  /** Also write `<prefix>.alt.txt`, the generated description of the figure. */
  alt?: boolean;
}

export interface CompileJobResult {
  ok: boolean;
  /** Present when the spec did not validate; nothing else was produced. */
  errors?: string[];
  /** The same problems, structured (path, line, column, code, hint). */
  diagnostics?: Diagnostic[];
  canvas?: { width: number; height: number };
  print?: CompiledPrintTarget;
  stats?: ReturnType<typeof validateFigureSpec>['validation']['stats'];
  warnings: string[];
  failures: string[];
  files: Record<string, string>;
  pdfError?: string;
  trimError?: string;
  pptxError?: string;
  tikzError?: string;
  assets?: Partial<ResolvedAssetsSummary> & { placeholders: Array<{ nodeId: string; reason: string }> };
  audit?: AuditReport;
  /** The color preview PNG, for callers that return it inline. */
  png?: Buffer;
}

export async function runCompileJob(opts: CompileJobOptions): Promise<CompileJobResult> {
  if (opts.trim && !opts.pdf) throw new InputError('--trim crops the exported PDF: add --pdf, or drop --trim');
  const prefix = opts.prefix ?? 'figure';
  if (opts.tikz) checkTikzPrefix(prefix);
  else checkPrefix(prefix);
  const absSpec = path.resolve(opts.specPath);
  const specDir = path.dirname(absSpec);
  const { raw, source } = readSpecFile(absSpec);
  const theme = loadTheme(specDir);
  const resolved = resolveFigureTheme(raw, theme?.config, { venue: opts.venue, palette: opts.palette, widthMm: opts.widthMm });
  const outDir = path.resolve(opts.outDir ?? specDir);
  const failures: string[] = [];
  const warnings: string[] = [...resolved.warnings];

  const pre = validateFigureSpec(resolved.spec, source);
  if (!pre.validation.valid || !pre.spec) {
    return {
      ok: false,
      errors: pre.validation.errors,
      diagnostics: pre.validation.diagnostics,
      warnings: pre.validation.warnings,
      failures: ['FigureSpec validation failed'],
      files: {},
    };
  }
  fs.mkdirSync(outDir, { recursive: true });

  const assets = await prepareAssets(pre.spec, { outDir, specDir, generate: Boolean(opts.resolveAssets), provider: opts.provider });
  const emitOpts = { assetBaseDir: specDir, hrefBaseDir: outDir, embedAssets: opts.embedAssets ?? 'inline', source } as const;
  // The spec as written is compiled (and embedded in the SVG) unless resolved assets changed it.
  const input = assets.spec === pre.spec ? resolved.spec : assets.spec;
  const compiled = compileFigureSpec(input, { ...emitOpts, interchange: opts.tikz });
  if (!compiled.ok) {
    return {
      ok: false,
      errors: compiled.validation.errors,
      diagnostics: compiled.validation.diagnostics,
      warnings,
      failures: ['FigureSpec validation failed'],
      files: {},
    };
  }
  warnings.push(...compiled.validation.warnings);

  const placeholders = placeholderReasons(compiled.spec, specDir, assets.summary);
  if (placeholders.length > 0) {
    if (opts.resolveAssets) {
      const skipped = assets.summary?.skipped ?? [];
      for (const p of placeholders) {
        const reason = skipped.find((x) => x.nodeId === p.nodeId)?.reason ?? p.reason;
        failures.push(`asset "${p.nodeId}" ${p.generatable ? 'was not generated' : 'is unresolved'}: ${reason}`);
      }
    } else {
      for (const p of placeholders) {
        // Only an image that has a prompt can be generated; a bad file or URL needs a fix in the spec.
        const hint = p.generatable ? `; compile with --resolve-assets (${IMAGE_KEY_HINT}) to generate it` : '';
        warnings.push(`asset "${p.nodeId}" is drawn as a placeholder (${p.reason})${hint}`);
      }
      if (opts.strict) failures.push(`${placeholders.length} asset placeholder(s) in the figure (--strict)`);
    }
  }

  const scale = opts.scale ?? 2;
  const files: Record<string, string> = {
    svg: path.join(outDir, `${prefix}.svg`),
    png: path.join(outDir, `${prefix}.png`),
    grayPng: path.join(outDir, `${prefix}.gray.png`),
    coldPng: path.join(outDir, `${prefix}.cold.png`),
    squintPng: path.join(outDir, `${prefix}.squint.png`),
  };
  const png = renderSvgToPng(compiled.svg, { scale });
  fs.writeFileSync(files.svg, compiled.svg, 'utf-8');
  fs.writeFileSync(files.png, png);
  fs.writeFileSync(files.grayPng, renderSvgToPng(compiled.svg, { scale, grayscale: true }));
  fs.writeFileSync(files.coldPng, renderSvgToPng(compiled.coldSvg, { scale, grayscale: true }));
  fs.writeFileSync(files.squintPng, toSquintPng(renderSvgToPng(compiled.svg, { scale: 1 }), PX_PER_MM));
  if (opts.alt) {
    files.altText = path.join(outDir, `${prefix}.alt.txt`);
    fs.writeFileSync(files.altText, `${compiled.altText}\n`, 'utf-8');
  }

  if (opts.xray) {
    const xrayCompiled = compileFigureSpec(input, { ...emitOpts, xray: true });
    if (xrayCompiled.ok) {
      files.xraySvg = path.join(outDir, `${prefix}.xray.svg`);
      files.xrayPng = path.join(outDir, `${prefix}.xray.png`);
      fs.writeFileSync(files.xraySvg, xrayCompiled.svg, 'utf-8');
      fs.writeFileSync(files.xrayPng, renderSvgToPng(xrayCompiled.svg, { scale }));
    }
  }

  const python = opts.python ?? defaultPython();
  let pdfError: string | undefined;
  let trimError: string | undefined;
  if (opts.pdf) {
    const pdfPath = path.join(outDir, `${prefix}.pdf`);
    const pdf = await exportSvgToVectorPdf(compiled.svg, pdfPath);
    if (pdf.ok) {
      files.pdf = pdf.pdfPath;
      if (opts.trim) {
        const trimmed = runPython(python, [packageFile('extras/trim_pdf.py'), '--pad', '2', pdfPath]);
        if (!trimmed.ok) {
          trimError = trimmed.error;
          failures.push(`PDF trim failed: ${trimmed.error}`);
        }
      }
    } else {
      pdfError = pdf.error;
      failures.push(`PDF export failed: ${pdf.error}`);
    }
  }

  let pptxError: string | undefined;
  if (opts.pptx) {
    const pptxPath = path.join(outDir, `${prefix}.pptx`);
    if (fs.existsSync(pptxPath)) fs.unlinkSync(pptxPath);
    const exported = exportPptx(python, files.svg, pptxPath, opts.pptxGroups);
    if (exported.ok) warnings.push(...exported.warnings);
    if (exported.ok && fs.existsSync(pptxPath)) files.pptx = pptxPath;
    else {
      pptxError = exported.ok ? `${pptxPath} was not written` : exported.error;
      failures.push(`PPTX export failed: ${pptxError}`);
    }
  }

  let tikzError: string | undefined;
  if (opts.tikz) {
    try {
      const tikz = writeTikz(compiled, outDir, prefix);
      Object.assign(files, tikz.files);
      warnings.push(...tikz.warnings);
      if (opts.strict) failures.push(...tikz.warnings.map((w) => `${w} (--strict)`));
    } catch (e) {
      tikzError = (e as Error).message;
      failures.push(`TikZ export failed: ${tikzError}`);
    }
  }

  const { target: print, audit: auditPrint } = compiledPrint(compiled.svg, compiled.spec, resolved.target);
  let audit: AuditReport | undefined;
  if (opts.audit || opts.strict) {
    audit = auditAt(compiled.svg, auditPrint, true);
    files.audit = path.join(outDir, auditFileName(prefix));
    fs.writeFileSync(files.audit, JSON.stringify(audit, null, 2), 'utf-8');
    if (opts.strict && !audit.passedHard) failures.push('hard audit violations (--strict)');
  }
  if (opts.strict) for (const p of hardRoutingProblems(compiled.routing)) failures.push(`${p} (--strict)`);

  return {
    ok: failures.length === 0,
    canvas: { width: compiled.layout.width, height: compiled.layout.height },
    print,
    stats: compiled.validation.stats,
    warnings,
    failures,
    files,
    ...(pdfError ? { pdfError } : {}),
    ...(trimError ? { trimError } : {}),
    ...(pptxError ? { pptxError } : {}),
    ...(tikzError ? { tikzError } : {}),
    ...(assets.summary || placeholders.length > 0 ? { assets: { ...(assets.summary ?? {}), placeholders: placeholders.map(({ nodeId, reason }) => ({ nodeId, reason })) } } : {}),
    ...(audit ? { audit } : {}),
    png,
  };
}

// ─── patch ───────────────────────────────────────────────────────────────────

export interface PatchJobOptions {
  specPath: string;
  /** The FigurePatch object (already parsed). */
  patch: unknown;
  /** Positions in the patch file, so patch errors name its line and column. */
  patchLocations?: LocationIndex;
  /** Where to write the patched spec (default: specPath). */
  outPath?: string;
  compileDir?: string;
  audit?: boolean;
  strict?: boolean;
  venue?: VenuePresetName;
  widthMm?: number;
}

export interface PatchJobResult {
  ok: boolean;
  errors?: string[];
  outPath?: string;
  warnings: string[];
  /** Why a recompile under --strict failed (hard audit violations, edges not drawn). */
  failures?: string[];
  print?: CompiledPrintTarget;
  files?: Record<string, string>;
  audit?: AuditReport;
  png?: Buffer;
}

export async function runPatchJob(opts: PatchJobOptions): Promise<PatchJobResult> {
  if ((opts.audit || opts.strict) && !opts.compileDir) throw new InputError('auditing a patch needs a compile directory (--compile-dir)');
  const absSpec = path.resolve(opts.specPath);
  const { raw: specRaw, source } = readSpecFile(absSpec);
  const validated = validateFigureSpec(specRaw, source);
  if (!validated.validation.valid || !validated.spec) {
    return { ok: false, errors: validated.validation.errors.map((e) => `base spec: ${e}`), warnings: [] };
  }
  // The patch applies to the spec as written: component instances, classes and styles stay.
  const patched = applyFigurePatch(specRaw, opts.patch, { library: source.library, patchLocations: opts.patchLocations });
  if (!patched.ok) return { ok: false, errors: patched.errors, warnings: [] };

  const writeBack = prepareSpecForWriteBack(patched.source as FigureSpec, specRaw, opts.patch);
  const outPath = path.resolve(opts.outPath ?? absSpec);
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  // Written as edits to the spec's own text, so its comments and formatting survive.
  fs.writeFileSync(outPath, rewriteJsonText(fs.readFileSync(absSpec, 'utf-8'), writeBack.spec), 'utf-8');
  const warnings = [...writeBack.notes, ...patched.warnings];
  if (!opts.compileDir) return { ok: true, outPath, warnings };

  const outDir = path.resolve(opts.compileDir);
  const specDir = path.dirname(outPath);
  fs.mkdirSync(outDir, { recursive: true });
  const theme = loadTheme(specDir);
  const resolved = resolveFigureTheme(writeBack.spec, theme?.config, { venue: opts.venue, widthMm: opts.widthMm });
  warnings.push(...resolved.warnings);
  const library = { library: source.library };
  const pre = validateFigureSpec(resolved.spec, library);
  if (!pre.validation.valid || !pre.spec) return { ok: false, outPath, errors: pre.validation.errors, warnings };
  const assets = await prepareAssets(pre.spec, { outDir, specDir, generate: false });
  const input = assets.spec === pre.spec ? resolved.spec : assets.spec;
  const compiled = compileFigureSpec(input, { assetBaseDir: specDir, hrefBaseDir: outDir, source: library });
  if (!compiled.ok) return { ok: false, outPath, errors: compiled.validation.errors, warnings };
  warnings.push(...compiled.validation.warnings);
  for (const p of placeholderReasons(compiled.spec, specDir, assets.summary)) {
    warnings.push(`asset "${p.nodeId}" is drawn as a placeholder (${p.reason})`);
  }
  const { target: print, audit: auditPrint } = compiledPrint(compiled.svg, compiled.spec, resolved.target);
  const files: Record<string, string> = {
    svg: path.join(outDir, 'figure.svg'),
    png: path.join(outDir, 'figure.png'),
    grayPng: path.join(outDir, 'figure.gray.png'),
    coldPng: path.join(outDir, 'figure.cold.png'),
    squintPng: path.join(outDir, 'figure.squint.png'),
  };
  const png = renderSvgToPng(compiled.svg, { scale: 2 });
  fs.writeFileSync(files.svg, compiled.svg, 'utf-8');
  fs.writeFileSync(files.png, png);
  fs.writeFileSync(files.grayPng, renderSvgToPng(compiled.svg, { scale: 2, grayscale: true }));
  fs.writeFileSync(files.coldPng, renderSvgToPng(compiled.coldSvg, { scale: 2, grayscale: true }));
  fs.writeFileSync(files.squintPng, toSquintPng(renderSvgToPng(compiled.svg, { scale: 1 }), PX_PER_MM));
  let audit: AuditReport | undefined;
  if (opts.audit || opts.strict) {
    audit = auditAt(compiled.svg, auditPrint, true);
    files.audit = path.join(outDir, 'audit.json');
    fs.writeFileSync(files.audit, JSON.stringify(audit, null, 2), 'utf-8');
  }
  const failures: string[] = [];
  if (opts.strict) {
    if (audit && !audit.passedHard) failures.push('hard audit violations (--strict)');
    for (const p of hardRoutingProblems(compiled.routing)) failures.push(`${p} (--strict)`);
  }
  return { ok: failures.length === 0, outPath, warnings, failures, print, files, ...(audit ? { audit } : {}), png };
}

// ─── audit ───────────────────────────────────────────────────────────────────

export interface AuditJobResult {
  report: AuditReport;
  /** The same as `report.print`. */
  print: AuditPrint;
}

/**
 * Audits an SVG file at its print size: an explicit width, else the width the SVG prints at (its
 * root's physical width, else the target an Agent2Figure SVG records), else 174 mm.
 */
export function runAuditJob(svgPath: string, opts: { widthMm?: number; minFontPt?: number; density?: boolean }): AuditJobResult {
  const absSvg = path.resolve(svgPath);
  let svg: string;
  try {
    svg = fs.readFileSync(absSvg, 'utf-8');
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    throw new InputError(code === 'ENOENT' ? `SVG file not found: ${absSvg}` : `cannot read ${absSvg}: ${(err as Error).message}`);
  }
  if (!/<svg[\s>]/.test(svg)) throw new InputError(`not an SVG file (no <svg> element): ${absSvg}`);
  const embedded = readSvgPrintTarget(svg);
  const print: AuditPrint = {
    widthMm: opts.widthMm ?? embedded.widthMm ?? 174,
    source: opts.widthMm !== undefined ? 'explicit width' : (embedded.source ?? 'default'),
    minFontPt: opts.minFontPt ?? embedded.minFontPt ?? 7,
    ...(embedded.targetWidthMm !== undefined ? { targetWidthMm: embedded.targetWidthMm } : {}),
  };
  const report = auditAt(svg, print, Boolean(opts.density));
  return { report, print };
}

// ─── chart ───────────────────────────────────────────────────────────────────

export interface ChartJobOptions {
  chartSpecPath: string;
  outDir: string;
  trim?: boolean;
  strict?: boolean;
  minFontPt?: number;
  python?: string;
}

export interface ChartJobResult {
  ok: boolean;
  /** Present when the chart spec did not validate; nothing was rendered. */
  errors?: string[];
  /** The same problems, structured (path, line, column, code, hint). */
  diagnostics?: Diagnostic[];
  type?: string;
  palette?: string;
  files: Record<string, string>;
  warnings: string[];
  failures: string[];
  qa?: unknown;
  print?: AuditPrint;
  audit?: AuditReport;
  /** Why --trim could not crop the PDF (the untrimmed PDF is still written). */
  trimError?: string;
}

interface ChartRendererResult {
  files?: Record<string, string>;
  palette?: string;
  type?: string;
  qa?: unknown;
  warnings?: string[];
  trimError?: string;
}

/**
 * The renderer's result: a JSON object on the last non-empty line of its stdout (anything a helper
 * it runs prints comes before it), or the whole output as one JSON document.
 */
export function parseRendererResult(stdout: string): ChartRendererResult | null {
  const lines = stdout.split('\n').filter((l) => l.trim() !== '');
  for (const text of [lines[lines.length - 1] ?? '', stdout]) {
    try {
      const v = JSON.parse(text) as unknown;
      if (isObject(v)) return v as ChartRendererResult;
    } catch {
      // try the next form
    }
  }
  return null;
}

/** Renders a data chart with extras/chart/render_chart.py, writes a grayscale preview and audits the SVG. */
export function runChartJob(opts: ChartJobOptions): ChartJobResult {
  const absSpec = path.resolve(opts.chartSpecPath);
  // Plain JSON, as the Python renderer reads it; checked against the ChartSpec schema first so a
  // wrong field is a located error instead of a Python traceback.
  const raw = readJsonObject(absSpec, 'chart spec');
  const { locations } = parseSourceText(fs.readFileSync(absSpec, 'utf-8'), { file: path.relative(process.cwd(), absSpec) || absSpec });
  const checked = validateChartSpec(raw, locations);
  if (!checked.valid) {
    return {
      ok: false,
      errors: checked.diagnostics.map(formatDiagnostic),
      diagnostics: checked.diagnostics,
      files: {},
      warnings: [],
      failures: ['ChartSpec validation failed'],
    };
  }
  const outDir = path.resolve(opts.outDir);
  const args = [packageFile('extras/chart/render_chart.py'), absSpec, '--out-dir', outDir, ...(opts.trim ? ['--trim'] : [])];
  const rendered = runPython(opts.python ?? defaultPython(), args);
  if (!rendered.ok) return { ok: false, files: {}, warnings: [], failures: [`chart rendering failed: ${rendered.error}`] };
  const result = parseRendererResult(rendered.stdout);
  if (!result) {
    return { ok: false, files: {}, warnings: [], failures: [`the chart renderer printed unexpected output: ${rendered.stdout.trim().slice(0, 300)}`] };
  }
  const failures: string[] = [];
  const warnings: string[] = [...(result.warnings ?? [])];
  const files: Record<string, string> = { ...(result.files ?? {}) };
  if (result.trimError) failures.push(`PDF trim failed: ${result.trimError}`);

  if (files.png && fs.existsSync(files.png)) {
    files.grayPng = files.png.replace(/\.png$/i, '.gray.png');
    fs.writeFileSync(files.grayPng, toGrayscalePng(fs.readFileSync(files.png)));
  }

  let audit: AuditReport | undefined;
  let print: AuditPrint | undefined;
  if (files.svg && fs.existsSync(files.svg)) {
    const theme = loadTheme(path.dirname(absSpec));
    const audited = runAuditJob(files.svg, { minFontPt: opts.minFontPt ?? theme?.config.minFontPt, density: true });
    audit = audited.report;
    print = audited.print;
    files.audit = path.join(path.dirname(files.svg), `${path.basename(files.svg, '.svg')}.audit.json`);
    fs.writeFileSync(files.audit, JSON.stringify(audit, null, 2), 'utf-8');
    if (opts.strict && !audit.passedHard) failures.push('hard audit violations (--strict)');
  } else {
    failures.push('the chart renderer did not write an SVG to audit');
  }
  return {
    ok: failures.length === 0,
    type: result.type,
    palette: result.palette,
    files,
    warnings,
    failures,
    ...(result.qa ? { qa: result.qa } : {}),
    ...(result.trimError ? { trimError: result.trimError } : {}),
    ...(print ? { print } : {}),
    ...(audit ? { audit } : {}),
  };
}
