#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Command, InvalidArgumentError, Option } from 'commander';
import {
  BUNDLED_FONT_FILES,
  PALETTES,
  VENUE_PRESETS,
  WORKFLOW_ENGINES,
  buildAgent2FigureWorkflowSpec,
  ClawoClient,
  compileFigureSpec,
  exportSvgToVectorPdf,
  findHeadlessBrowser,
  indexEvidenceFromFile,
  listAssetNodes,
  loadProjectThemeConfig,
  probeHeadlessBrowser,
  recordRoundSnapshot,
  renderSvgToPng,
  resolveCliInvocation,
  resolveFigureTheme,
  restoreBestSpec,
  serveWatch,
  validateFigureSpec,
} from '../src/index.js';
import type { ProjectThemeConfig } from '../src/index.js';
import {
  type AuditPrint,
  type AuditReport,
  type CompiledPrintTarget,
  IMAGE_KEY_HINT,
  InputError,
  checkPrefix,
  checkTikzPrefix,
  packageFile,
  prepareAssets,
  readJsonObject,
  readPatchFile,
  readSpecFile,
  runAuditJob,
  runChartJob,
  runCompileJob,
  runPatchJob,
} from '../src/jobs.js';
import { languageReference } from '../src/language-reference.js';
import { buildChartSpecJsonSchema } from '../src/spec/chart-schema.js';
import { buildFigurePatchJsonSchema, buildFigureSpecJsonSchema } from '../src/spec/json-schema.js';
import { packageVersion } from '../src/version.js';
import { registerFactsCommand } from '../src/commands/facts.js';
import { registerPosterCommand } from '../src/commands/poster.js';
import { registerLanguageCommands, writeMinimalTemplate } from '../src/commands/language.js';

const __filename = fileURLToPath(import.meta.url);
const program = new Command();

const VENUE_NAMES = Object.keys(VENUE_PRESETS);
const PALETTE_NAMES = Object.keys(PALETTES);
const DENSITIES = ['compact', 'balanced', 'detailed'];
const PROVIDERS = ['openai', 'gemini', 'none'];

// ─── shared helpers ──────────────────────────────────────────────────────────

/** A user-facing failure: printed as one line, exit code 2 (bad input) unless given. */
class CliError extends Error {
  constructor(
    message: string,
    readonly exitCode = 2,
  ) {
    super(message);
  }
}

/** The one-line message and exit code of a failure. */
function describeError(err: unknown): { message: string; exitCode: number } {
  if (err instanceof CliError) return { message: err.message, exitCode: err.exitCode };
  if (err instanceof InputError) return { message: err.message, exitCode: 2 };
  const e = err as NodeJS.ErrnoException;
  if (e && typeof e.code === 'string' && typeof e.path === 'string') {
    const what = e.code === 'ENOENT' ? 'not found' : e.code === 'EACCES' ? 'permission denied' : e.code === 'EISDIR' ? 'is a directory' : e.code;
    return { message: `${e.path}: ${what}`, exitCode: 2 };
  }
  return { message: e?.message ?? String(err), exitCode: 1 };
}

/** Prints a failure as one line on stderr, or as `{ ok: false, error }` on stdout under --json. */
function reportError(err: unknown, json = false): void {
  const { message, exitCode } = describeError(err);
  if (json) console.log(JSON.stringify({ ok: false, error: message }, null, 2));
  else console.error(`a2f: ${message}`);
  const e = err as Error | undefined;
  if (process.env.A2F_DEBUG && e?.stack && exitCode === 1) console.error(e.stack);
  process.exitCode = exitCode;
}

/** Writes an output file, creating its directory; a failure names the file it could not write. */
function writeOutput(file: string, text: string): void {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text, 'utf-8');
  } catch (err) {
    const e = err as NodeJS.ErrnoException;
    const why = e.code === 'EACCES' || e.code === 'EPERM' ? 'permission denied' : e.code === 'EISDIR' ? 'it is a directory' : e.code === 'ENOTDIR' ? 'a parent is a file' : e.message;
    throw new CliError(`cannot write ${file}: ${why}`);
  }
}

/** Wraps a command action so every failure is one readable line (or JSON) and a non-zero exit code. */
function run<A extends unknown[]>(fn: (...args: A) => void | Promise<void>): (...args: A) => Promise<void> {
  return async (...args: A) => {
    try {
      await fn(...args);
    } catch (err) {
      // Commander passes the command last; its --json asks for a machine-readable failure too.
      const cmd = args[args.length - 1];
      reportError(err, cmd instanceof Command && cmd.opts().json === true);
    }
  };
}

function numberArg(opts: { min?: number; max?: number; integer?: boolean; positive?: boolean }) {
  return (value: string): number => {
    const n = Number(value);
    if (value.trim() === '' || !Number.isFinite(n)) throw new InvalidArgumentError(`expected a number, got "${value}".`);
    if (opts.integer && !Number.isInteger(n)) throw new InvalidArgumentError(`expected a whole number, got "${value}".`);
    if (opts.positive && n <= 0) throw new InvalidArgumentError('must be greater than 0.');
    if (opts.min !== undefined && n < opts.min) throw new InvalidArgumentError(`must be at least ${opts.min}.`);
    if (opts.max !== undefined && n > opts.max) throw new InvalidArgumentError(`must be at most ${opts.max}.`);
    return n;
  };
}

const widthMmArg = numberArg({ min: 50, max: 260 });

/** `140 mm wide, venue neurips, min font 7 pt`, or `46 mm wide (target 174 mm), …` for a figure narrower than its target. */
function describeTarget(t: CompiledPrintTarget): string {
  const width = t.printedWidthMm < t.targetWidthMm - 0.05 ? `${t.printedWidthMm} mm wide (target ${t.targetWidthMm} mm)` : `${t.targetWidthMm} mm wide`;
  return `${width}${t.venue ? `, venue ${t.venue}` : ''}, min font ${t.minFontPt} pt`;
}

/** `174 mm (--venue cvpr)`, with the target when the figure prints narrower than it. */
function describeAuditWidth(p: AuditPrint): string {
  const target = p.targetWidthMm !== undefined && p.targetWidthMm - p.widthMm > 0.05 ? `, target ${p.targetWidthMm} mm` : '';
  return `${p.widthMm} mm (width from ${p.source}${target})`;
}

function loadTheme(dir: string): { config: ProjectThemeConfig; path: string } | null {
  try {
    return loadProjectThemeConfig(dir);
  } catch (err) {
    throw new CliError((err as Error).message);
  }
}

function printAudit(report: AuditReport): void {
  const m = report.metrics;
  console.log(
    `  Audit (${report.passedHard ? 'PASS' : 'FAIL'}): overlap=${m.perShapeOverlap}, dangling=${m.danglingEndpoints}, align=${m.alignmentErrors}, nonOrtho=${m.nonOrthogonalConnectors}, cross=${m.connectorCrossings}, minFont=${m.minEffectiveFontPt ?? '?'}pt${m.minScriptFontPt !== null && m.minScriptFontPt === m.minEffectiveFontPt ? " (a sub- or superscript)" : ""}, AR=${m.aspectRatio}:1`,
  );
  if (report.density) {
    console.log(
      `  Density: occupancy=${(report.density.occupancy * 100).toFixed(0)}%, largestEmpty=${(report.density.largestEmptyFraction * 100).toFixed(0)}%`,
    );
  }
  // Many issues of one kind are one thing to fix: the first few say what it is
  const shown = new Map<string, number>();
  for (const iss of report.issues) {
    const n = (shown.get(iss.code) ?? 0) + 1;
    shown.set(iss.code, n);
    if (iss.severity === 'hard' || n <= 3) console.log(`  [${iss.severity.toUpperCase()}] ${iss.code}: ${iss.message}`);
  }
  for (const [code, n] of shown) {
    const soft = report.issues.filter((i) => i.code === code && i.severity === 'soft').length;
    if (soft > 0 && n > 3) console.log(`  [SOFT] ${code}: and ${n - 3} more of these (all are in the audit file)`);
  }
}

program
  .name('a2f')
  .description('Agent2Figure — evidence-grounded scientific figure compilation & Clawo-powered refinement')
  .version(packageVersion())
  .allowExcessArguments(false)
  .showHelpAfterError('(run with --help for usage)')
  .exitOverride((err) => {
    // Usage errors exit 2; --help and --version exit 0.
    process.exit(err.exitCode === 0 ? 0 : 2);
  });

// ─── compile ─────────────────────────────────────────────────────────────────

program
  .command('compile <spec>')
  .description('Compile a coordinate-free FigureSpec JSON into editable SVG, preview PNGs, and optional vector PDF/PPTX')
  .option('-o, --out-dir <dir>', 'Output directory (default: alongside spec)')
  .option('--prefix <name>', 'Output file prefix (the audit is audit.json for "figure", <prefix>.audit.json otherwise)', 'figure')
  .option('--pdf', 'Export vector PDF via headless Chromium/Chrome')
  .option('--trim', 'Trim dead margins off the exported PDF (needs --pdf, Ghostscript and pikepdf)')
  .option('--pptx', 'Also export native editable PowerPoint (.pptx) via extras/export_pptx.py')
  .option('--tikz', 'Also export LaTeX code: a TikZ picture to \\input in a paper, whose text and math TeX typesets')
  .option('--pptx-groups', 'Enable PowerPoint group nesting (opt-in; macOS QuickLook may clip grouped freeforms)')
  .option('--audit', 'Run external SVG structural + print-scale + density audit')
  .option('--strict', 'Exit 1 on a hard audit violation, an edge the router could not draw, an unresolved asset placeholder, or (with --tikz) a part of the figure exported as an image (implies --audit)')
  .addOption(new Option('--venue <preset>', 'Venue preset: sets the printed width and minimum font, overriding the spec').choices(VENUE_NAMES))
  .addOption(new Option('--palette <name>', 'Override palette').choices(PALETTE_NAMES))
  .option('--width-mm <mm>', 'Printed width in mm (50-260); overrides --venue and the spec', widthMmArg)
  .option('--scale <n>', 'PNG render zoom factor (0-8]', numberArg({ positive: true, max: 8 }), 2)
  .option('--xray', 'Also emit Compiler X-Ray blueprint overlay (<prefix>.xray.svg and <prefix>.xray.png)')
  .addOption(new Option('--embed-assets <mode>', 'How to embed local raster assets in SVG').choices(['inline', 'link']).default('inline'))
  .option('--resolve-assets', 'Generate images for kind="asset" prompts via the image API (OPENAI_API_KEY or GEMINI_API_KEY)')
  .addOption(new Option('--provider <provider>', 'Asset provider (default: whichever API key is set)').choices(PROVIDERS))
  .option('--python <bin>', 'Python interpreter for --pptx / --trim', process.env.A2F_PYTHON || 'python3')
  .option('--alt', 'Also write <prefix>.alt.txt: the generated description, for \\Description{...} or a submission system')
  .option('--json', 'Emit machine-readable JSON summary')
  .action(
    run(async (specFile: string, opts) => {
      const result = await runCompileJob({
        specPath: specFile,
        outDir: opts.outDir,
        prefix: opts.prefix,
        pdf: opts.pdf,
        trim: opts.trim,
        pptx: opts.pptx,
        pptxGroups: opts.pptxGroups,
        tikz: opts.tikz,
        audit: opts.audit,
        strict: opts.strict,
        venue: opts.venue,
        palette: opts.palette,
        widthMm: opts.widthMm,
        scale: opts.scale,
        xray: opts.xray,
        embedAssets: opts.embedAssets,
        resolveAssets: opts.resolveAssets,
        provider: opts.provider,
        python: opts.python,
        alt: opts.alt,
      });
      const { png: _png, ...summary } = result;
      if (opts.json) {
        console.log(JSON.stringify(summary, null, 2));
      } else if (result.errors) {
        console.error(`FigureSpec validation failed: ${path.resolve(specFile)}`);
        for (const e of result.errors) console.error(`  - ${e}`);
      } else {
        console.log(
          `Compiled ${result.stats?.leafNodes} leaves, ${result.stats?.edges} edges -> ${result.canvas?.width}x${result.canvas?.height}px (${result.print ? describeTarget(result.print) : ''})`,
        );
        const labels: Record<string, string> = { svg: 'SVG', png: 'PNG', pdf: 'PDF', pptx: 'PPTX', tikz: 'TikZ', tex: 'TeX', tikzStyle: 'Sty', tikzImages: 'Imgs', xraySvg: 'XRay', altText: 'Alt' };
        for (const [key, label] of Object.entries(labels)) {
          if (result.files[key]) console.log(`  ${(label + ':').padEnd(5)} ${result.files[key]}`);
        }
        if (result.assets?.generated?.length) {
          console.log(`  Assets: generated ${result.assets.generated.length}, reused ${result.assets.reused?.length ?? 0}`);
        }
        for (const w of result.warnings) console.log(`  Warning: ${w}`);
        if (result.audit) {
          printAudit(result.audit);
          if (!result.audit.passedHard && !opts.strict) {
            console.log('  The audit found hard violations; add --strict to make them fail the command.');
          }
        }
        for (const f of result.failures) console.error(`  Error: ${f}`);
      }
      if (!result.ok) process.exitCode = 1;
    }),
  );

// ─── audit ───────────────────────────────────────────────────────────────────

program
  .command('audit <svg>')
  .description('Run the independent SVG auditor (structure, print-size fonts, density) on any SVG file')
  .option('--width-mm <mm>', 'Printed width in mm (default: read from the SVG, else 174)', numberArg({ min: 10, max: 2000 }))
  .option('--min-font-pt <pt>', 'Minimum readable print font size in pt (default: from the SVG metadata, else 7)', numberArg({ min: 1, max: 72 }))
  .option('--density', 'Also render via resvg and run pixel density / empty-region screen')
  .option('--strict', 'Exit 1 if any hard violation is detected')
  .option('--json', 'Output JSON report')
  .action(
    run((svgFile: string, opts) => {
      const absSvg = path.resolve(svgFile);
      const { report, print } = runAuditJob(absSvg, { widthMm: opts.widthMm, minFontPt: opts.minFontPt, density: opts.density });
      if (opts.json) {
        console.log(JSON.stringify(report, null, 2));
      } else {
        const m = report.metrics;
        console.log(`SVG Audit (${report.passedHard ? 'PASS' : 'FAIL'}) — ${absSvg}`);
        console.log(`  Canvas:     ${report.canvas.width}x${report.canvas.height} (${report.counts.shapes} shapes, ${report.counts.connectors} connectors)`);
        console.log(`  Overlap:    ${(m.perShapeOverlap * 100).toFixed(1)}%`);
        console.log(`  Dangling:   ${(m.danglingEndpoints * 100).toFixed(1)}%`);
        console.log(`  Alignment:  ${(m.alignmentErrors * 100).toFixed(1)}%`);
        console.log(`  Non-ortho:  ${(m.nonOrthogonalConnectors * 100).toFixed(1)}%`);
        console.log(`  Crossings:  ${(m.connectorCrossings * 100).toFixed(1)}%`);
        console.log(`  Mean error: ${(m.meanStructuralError * 100).toFixed(2)}%`);
        console.log(
          `  Min font:   ${m.minEffectiveFontPt ?? 'n/a'} pt @ ${describeAuditWidth(print)}; minimum ${print.minFontPt} pt`,
        );
        if (report.density) {
          console.log(
            `  Density:    occupancy=${(report.density.occupancy * 100).toFixed(0)}%, largestEmpty=${(report.density.largestEmptyFraction * 100).toFixed(0)}%`,
          );
        }
        for (const iss of report.issues) {
          console.log(`  [${iss.severity.toUpperCase()}] ${iss.code}: ${iss.message}`);
        }
      }
      if (opts.strict && !report.passedHard) process.exitCode = 1;
    }),
  );

// ─── patch ───────────────────────────────────────────────────────────────────

program
  .command('patch <spec> <patchFile>')
  .description('Apply a typed FigurePatch JSON to FigureSpec, validate, and optionally recompile & audit')
  .option('-o, --out <file>', 'Write patched spec to this file (default: overwrite <spec>)')
  .option('--compile-dir <dir>', 'Recompile patched spec into this output directory')
  .option('--audit', 'Audit after recompiling')
  .option('--strict', 'Exit 1 if the recompiled figure has hard audit violations or an edge the router could not draw')
  .option('--width-mm <mm>', 'Printed width in mm (50-260); overrides --venue and the spec', widthMmArg)
  .addOption(new Option('--venue <preset>', 'Venue preset for the recompile, overriding the spec').choices(VENUE_NAMES))
  .option('--json', 'Output JSON')
  .action(
    run(async (specFile: string, patchFile: string, opts) => {
      const { patch, locations } = readPatchFile(patchFile);
      const result = await runPatchJob({
        specPath: specFile,
        patch,
        patchLocations: locations,
        outPath: opts.out,
        compileDir: opts.compileDir,
        audit: opts.audit,
        strict: opts.strict,
        venue: opts.venue,
        widthMm: opts.widthMm,
      });
      const { png: _png, ...summary } = result;
      if (opts.json) {
        console.log(JSON.stringify(summary, null, 2));
      } else {
        if (result.outPath) console.log(`Patched spec written to ${result.outPath}`);
        if (result.errors) {
          console.error(result.outPath ? 'Recompile failed:' : 'Patch failed:');
          for (const e of result.errors) console.error(`  - ${e}`);
        }
        for (const w of result.warnings) console.log(`  Warning: ${w}`);
        if (result.audit && result.print) {
          console.log(
            `Recompiled & audited (${result.audit.passedHard ? 'PASS' : 'FAIL'}) at ${describeTarget(result.print)}: meanError=${result.audit.metrics.meanStructuralError}, minFont=${result.audit.metrics.minEffectiveFontPt}pt`,
          );
          for (const iss of result.audit.issues) console.log(`  [${iss.severity.toUpperCase()}] ${iss.code}: ${iss.message}`);
        } else if (result.files?.svg) {
          console.log(`Recompiled -> ${result.files.svg}`);
        }
        for (const f of result.failures ?? []) console.error(`  Error: ${f}`);
      }
      if (!result.ok) process.exitCode = 1;
    }),
  );

// ─── index ───────────────────────────────────────────────────────────────────

program
  .command('index <paperFile>')
  .description('Deterministically index evidence units from a LaTeX/Markdown/PDF paper for a target caption')
  .requiredOption('-c, --caption <text>', 'Target figure caption or description')
  .option('-n, --max-units <n>', 'Max top evidence units to keep (1-500)', numberArg({ integer: true, min: 1, max: 500 }), 30)
  .option('-o, --out <file>', 'Write JSON output to file')
  .action(
    run((paperFile: string, opts) => {
      const absPaper = path.resolve(paperFile);
      if (!fs.existsSync(absPaper)) throw new CliError(`paper file not found: ${absPaper}`);
      const indexed = indexEvidenceFromFile(absPaper, opts.caption, opts.maxUnits);
      const json = JSON.stringify(indexed, null, 2);
      if (opts.out) {
        fs.writeFileSync(path.resolve(opts.out), json, 'utf-8');
        console.log(`Indexed ${indexed.units.length} total units (${indexed.topUnits.length} selected) -> ${opts.out}`);
      } else {
        console.log(json);
      }
    }),
  );

// ─── check-review ────────────────────────────────────────────────────────────

program
  .command('check-review <reviewJson>')
  .description('Deterministic gate verifier: checks review.json PASS verdict and optional audit.json hard pass')
  .option('--audit <auditJson>', 'Also require audit.json passedHard === true')
  .action(
    run((reviewJson: string, opts) => {
      const review = readJsonObject(reviewJson, 'review file') as {
        decision?: string;
        overallScore?: number;
        axes?: Record<string, number>;
        defects?: Array<{ severity?: string; issue?: string }>;
      };

      const issues: string[] = [];
      if (review.decision !== 'PASS') {
        issues.push(`Visual review verdict is ${review.decision ?? 'MISSING'} (overall=${review.overallScore ?? '?'})`);
      }
      if (typeof review.overallScore === 'number' && review.overallScore < 82) {
        issues.push(`Overall visual score ${review.overallScore} is below PASS threshold (82)`);
      }
      if (review.axes && typeof review.axes === 'object') {
        for (const [axis, score] of Object.entries(review.axes)) {
          if (typeof score === 'number' && score < 78) {
            issues.push(`Axis "${axis}" scored ${score} (below PASS threshold 78)`);
          }
        }
      }
      const majorDefects = (Array.isArray(review.defects) ? review.defects : []).filter((d) => d?.severity === 'major');
      if (majorDefects.length > 0) {
        issues.push(`${majorDefects.length} major visual defect(s) remaining`);
      }
      if (opts.audit) {
        const audit = readJsonObject(opts.audit, 'audit file') as { passedHard?: boolean };
        if (!audit.passedHard) {
          issues.push('Hard geometry audit did not pass');
        }
      }

      if (issues.length > 0) {
        console.error('Review gate FAILED:');
        for (const i of issues) console.error(`  - ${i}`);
        process.exitCode = 1;
      } else {
        console.log(`Review gate PASSED (overall=${review.overallScore ?? '?'})`);
      }
    }),
  );

// ─── snapshot / restore-best ─────────────────────────────────────────────────

program
  .command('snapshot <workDir>')
  .description('Record a per-round snapshot (spec, SVG, PNG, audit, review) and update run-report.json')
  .action(
    run((workDir: string) => {
      let result: ReturnType<typeof recordRoundSnapshot>;
      try {
        result = recordRoundSnapshot(workDir);
      } catch (err) {
        throw new CliError((err as Error).message);
      }
      const { record, report } = result;
      console.log(
        `Recorded round ${record.round}: passedHard=${record.passedHard}, score=${record.overallScore ?? 'n/a'}, bestRound=${report.bestRound}`,
      );
    }),
  );

program
  .command('restore-best <workDir>')
  .description('Restore the spec.json of the best hard-passing round if a later patch regressed')
  .action(
    run((workDir: string) => {
      let res: ReturnType<typeof restoreBestSpec>;
      try {
        res = restoreBestSpec(workDir);
      } catch (err) {
        throw new CliError((err as Error).message);
      }
      if (res.restored) {
        console.log(`Restored the best round (${res.bestRound}, score=${res.report?.bestScore})`);
      } else if (res.bestRound === null) {
        console.log(`No rounds recorded in ${path.resolve(workDir)} (run-report.json is missing or empty); nothing to restore`);
      } else {
        console.log(`The latest round is already the best (round ${res.bestRound})`);
      }
    }),
  );

// ─── generate (via clawo durable workflow) ───────────────────────────────────

program
  .command('generate')
  .description('Run the full Agent2Figure Spec-Compile-Verify-Repair workflow on Claw Orchestrator (clawo)')
  .requiredOption('-c, --caption <text>', 'Target figure caption or method description')
  .option('-p, --paper <file>', 'Paper source file (.tex, .md, .txt, or .pdf)')
  .option('-o, --out-dir <dir>', 'Working & output directory', './a2f-run')
  .addOption(new Option('--planner <engine>', 'Planner/Patcher engine on clawo').choices([...WORKFLOW_ENGINES]).default('claude'))
  .option('--planner-model <model>', 'Planner model override')
  .addOption(
    new Option('--reviewer <engine>', 'Cross-family visual reviewer engine on clawo (default: agy if planner!=agy else claude)').choices([
      ...WORKFLOW_ENGINES,
    ]),
  )
  .option('--reviewer-model <model>', 'Reviewer model override')
  .addOption(new Option('--palette <name>', 'Color palette (default: a2f.config.json, else showlab)').choices(PALETTE_NAMES))
  .addOption(new Option('--venue <preset>', 'Venue preset: printed width and minimum font').choices(VENUE_NAMES))
  .option('--ref-image <path>', 'Optional reference figure or hand-drawn sketch image for layout/style guidance')
  .addOption(new Option('--density <level>', 'Density preset (default: a2f.config.json, else balanced)').choices(DENSITIES))
  .option('--width-mm <mm>', 'Printed width in mm (50-260; default: --venue, a2f.config.json, else 174)', widthMmArg)
  .option('--max-rounds <n>', 'Max refinement rounds K (1-10)', numberArg({ integer: true, min: 1, max: 10 }), 4)
  .option('--max-budget <usd>', 'Max USD spend cap enforced by clawo', numberArg({ positive: true }))
  .option('--interactive', 'Insert a clawo human_gate after first compiled preview before visual review')
  .option('--explore', 'Parallel clawo fanout: generate 3 distinct layout archetypes first, pick the strongest')
  .option('--hybrid-assets', 'Allow kind="asset" generated visual nodes inside FigureSpec (needs an image API key)')
  .option('--skip-visual-review', 'Skip VLM review and gate only on deterministic geometry compilation')
  .option('--dry-run', 'Print the generated clawo WorkflowSpec JSON without submitting')
  .option('--no-wait', 'Return immediately after starting the clawo workflow')
  .action(
    run(async (opts) => {
      const workDir = path.resolve(opts.outDir);
      const hasImageKey = Boolean(process.env.OPENAI_API_KEY || process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY);
      if (opts.hybridAssets && !hasImageKey && !opts.dryRun) {
        throw new CliError(`--hybrid-assets generates images through an image API: ${IMAGE_KEY_HINT}`);
      }
      if (opts.paper && !fs.existsSync(path.resolve(opts.paper))) throw new CliError(`paper file not found: ${path.resolve(opts.paper)}`);
      if (opts.refImage && !fs.existsSync(path.resolve(opts.refImage))) throw new CliError(`reference image not found: ${path.resolve(opts.refImage)}`);
      fs.mkdirSync(workDir, { recursive: true });

      let evidenceUnits = [] as ReturnType<typeof indexEvidenceFromFile>['topUnits'];
      if (opts.paper) {
        const indexed = indexEvidenceFromFile(path.resolve(opts.paper), opts.caption, 32);
        evidenceUnits = indexed.topUnits;
        fs.writeFileSync(path.join(workDir, 'evidence.json'), JSON.stringify(indexed, null, 2), 'utf-8');
      }

      const theme = loadTheme(workDir);
      const target = resolveFigureTheme({ meta: {} }, theme?.config, { venue: opts.venue, widthMm: opts.widthMm }).target;
      const palette = opts.palette ?? theme?.config.palette ?? 'showlab';
      const density = opts.density ?? theme?.config.density ?? 'balanced';

      const workflowSpec = buildAgent2FigureWorkflowSpec({
        caption: opts.caption,
        evidenceUnits,
        workDir,
        cliBinPath: __filename,
        plannerEngine: opts.planner,
        plannerModel: opts.plannerModel,
        reviewerEngine: opts.reviewer,
        reviewerModel: opts.reviewerModel,
        palette,
        density,
        targetWidthMm: target.targetWidthMm,
        venue: target.venue,
        minFontPt: target.minFontPt,
        maxRounds: opts.maxRounds,
        maxBudgetUsd: opts.maxBudget,
        interactiveGate: Boolean(opts.interactive),
        hybridAssets: Boolean(opts.hybridAssets),
        exploreSkeletons: Boolean(opts.explore),
        skipVisualReview: Boolean(opts.skipVisualReview),
        refImagePath: opts.refImage ? path.resolve(opts.refImage) : undefined,
      });

      fs.writeFileSync(path.join(workDir, 'workflow.json'), JSON.stringify(workflowSpec, null, 2), 'utf-8');

      if (opts.dryRun) {
        console.log(JSON.stringify(workflowSpec, null, 2));
        if (opts.hybridAssets && !hasImageKey) console.error(`Warning: --hybrid-assets needs an image API key to run: ${IMAGE_KEY_HINT}`);
        return;
      }

      const client = new ClawoClient();
      const health = await client.health();
      if (!health.ok) {
        throw new CliError(`Claw Orchestrator server is not reachable: ${health.error}. Start it with: clawo serve &`, 1);
      }

      const started = await client.startWorkflow({ spec: workflowSpec });
      const runId = String(started.runId ?? (started as { id?: string }).id ?? '');
      console.log(`Started Agent2Figure workflow on clawo (v${health.version ?? '?'}): runId=${runId}`);
      console.log(`  WorkDir: ${workDir}`);

      if (!opts.wait) return;

      let lastNode = '';
      const finalStatus = await client.waitForWorkflow(runId, {
        onUpdate: (st) => {
          const cur = `${st.state ?? st.status ?? ''} / ${st.currentNode ?? ''}`;
          if (cur !== lastNode) {
            lastNode = cur;
            console.log(`  [${new Date().toISOString().slice(11, 19)}] ${cur}`);
          }
        },
      });

      console.log(JSON.stringify(finalStatus, null, 2));
      if (finalStatus.state === 'awaiting_human') {
        console.log(`\nWorkflow paused at human_direction_gate. Inspect preview: ${path.join(workDir, 'out', 'figure.png')}`);
        console.log(`Resume with:\n  clawo workflow approve ${runId} --comment "looks good"`);
        console.log(`Or steer before visual review:\n  clawo workflow approve ${runId} --comment "make it wider 2.3:1 and use deep navy palette"`);
        return;
      }
      // Always export the best round's vector SVG/PNG/PDF, even if maxBudgetUsd stopped a later patch round
      const specFile = path.join(workDir, 'spec.json');
      const outSubDir = path.join(workDir, 'out');
      const finalPdf = path.join(outSubDir, 'figure.pdf');
      if (fs.existsSync(specFile) && !fs.existsSync(finalPdf)) {
        const restored = restoreBestSpec(workDir);
        const { raw: specRaw, source } = readSpecFile(specFile);
        const resolved = resolveFigureTheme(specRaw, theme?.config, { venue: target.venue, widthMm: target.targetWidthMm });
        const pre = validateFigureSpec(resolved.spec, source);
        if (pre.validation.valid && pre.spec) {
          const assets = await prepareAssets(pre.spec, { outDir: outSubDir, specDir: workDir, generate: Boolean(opts.hybridAssets) });
          const compiled = compileFigureSpec(assets.spec === pre.spec ? resolved.spec : assets.spec, {
            assetBaseDir: workDir,
            hrefBaseDir: outSubDir,
            source,
          });
          if (compiled.ok) {
            fs.mkdirSync(outSubDir, { recursive: true });
            if (restored.restored || !fs.existsSync(path.join(outSubDir, 'figure.svg'))) {
              fs.writeFileSync(path.join(outSubDir, 'figure.svg'), compiled.svg, 'utf-8');
              fs.writeFileSync(path.join(outSubDir, 'figure.png'), renderSvgToPng(compiled.svg, { scale: 2 }));
              fs.writeFileSync(path.join(outSubDir, 'figure.gray.png'), renderSvgToPng(compiled.svg, { scale: 2, grayscale: true }));
              fs.writeFileSync(path.join(outSubDir, 'figure.cold.png'), renderSvgToPng(compiled.coldSvg, { scale: 2, grayscale: true }));
            }
            const pdf = await exportSvgToVectorPdf(compiled.svg, finalPdf);
            if (pdf.ok) console.log(`Exported the best round's vector figure -> ${finalPdf}`);
            else {
              console.error(`Fallback PDF export failed: ${pdf.error}`);
              process.exitCode = 1;
            }
          }
        }
      }
      if (finalStatus.state !== 'completed') {
        process.exitCode = 1;
      }
    }),
  );

// ─── chart (data charts) ─────────────────────────────────────────────────────

program
  .command('chart <chartSpec>')
  .description('Render a publication-grade data chart from a ChartSpec (vector PDF + SVG + 300 dpi PNG; fields: a2f schema --chart), then audit it')
  .option('-o, --out-dir <dir>', 'Output directory', './out/chart')
  .option('--trim', 'Trim PDF whitespace via extras/trim_pdf.py')
  .option('--min-font-pt <pt>', 'Minimum print font size for the audit (default: a2f.config.json minFontPt, else 7)', numberArg({ min: 1, max: 72 }))
  .option('--strict', 'Exit 1 if the chart audit finds a hard violation')
  .option('--python <bin>', 'Python interpreter', process.env.A2F_PYTHON || 'python3')
  .option('--json', 'Emit machine-readable JSON summary')
  .action(
    run((chartSpec: string, opts) => {
      const result = runChartJob({
        chartSpecPath: chartSpec,
        outDir: opts.outDir,
        trim: opts.trim,
        strict: opts.strict,
        minFontPt: opts.minFontPt,
        python: opts.python,
      });
      if (opts.json) {
        console.log(JSON.stringify(result, null, 2));
      } else if (result.errors) {
        console.error(`ChartSpec validation failed: ${path.resolve(chartSpec)}`);
        for (const e of result.errors) console.error(`  - ${e}`);
      } else {
        if (result.type) console.log(`Rendered ${result.type} chart (${result.palette ?? 'default'} palette)`);
        for (const [k, v] of Object.entries(result.files)) console.log(`  ${k}: ${v}`);
        for (const w of result.warnings) console.log(`  Warning: ${w}`);
        if (result.audit && result.print) {
          const m = result.audit.metrics;
          console.log(
            `  Audit (${result.audit.passedHard ? 'PASS' : 'FAIL'}) at ${describeAuditWidth(result.print)}: ${result.audit.counts.shapes} shapes, minFont=${m.minEffectiveFontPt ?? 'n/a'}pt (minimum ${result.print.minFontPt} pt)`,
          );
          for (const iss of result.audit.issues) console.log(`  [${iss.severity.toUpperCase()}] ${iss.code}: ${iss.message}`);
        }
        for (const f of result.failures) console.error(`  Error: ${f}`);
      }
      if (!result.ok) process.exitCode = 1;
    }),
  );

// ─── watch (live reload workbench) ───────────────────────────────────────────

program
  .command('watch <spec>')
  .description('Start a zero-dependency live-reload preview workbench with CVD, X-Ray, 1:1 print ruler, and provenance hover')
  .option('--port <port>', 'Local port (0 picks a free one)', numberArg({ integer: true, min: 0, max: 65535 }), 4173)
  .option('--width-mm <mm>', 'Printed width in mm (50-260); overrides --venue and the spec', widthMmArg)
  .addOption(new Option('--venue <preset>', 'Venue preset, overriding the spec').choices(VENUE_NAMES))
  .addOption(new Option('--palette <name>', 'Palette override').choices(PALETTE_NAMES))
  .option('--evidence <file>', 'Optional evidence.json path for provenance hover')
  .option('-o, --out-dir <dir>', 'Where a2f compile wrote the figure: its .assets image cache is reused, and --tikz writes there (default: next to the spec)')
  .option('--tikz', 'Also write the LaTeX code of compile --tikz again after every change')
  .option('--prefix <name>', 'Output file prefix for --tikz', 'figure')
  .action(
    run(async (specFile: string, opts) => {
      const absSpec = path.resolve(specFile);
      if (!fs.existsSync(absSpec)) throw new CliError(`spec file not found: ${absSpec}`);
      if (opts.tikz) checkTikzPrefix(opts.prefix);
      else checkPrefix(opts.prefix);
      let handle: Awaited<ReturnType<typeof serveWatch>>;
      try {
        handle = await serveWatch({
          specPath: absSpec,
          port: opts.port,
          widthMm: opts.widthMm,
          venue: opts.venue,
          palette: opts.palette,
          evidencePath: opts.evidence,
          outDir: opts.outDir,
          tikz: opts.tikz,
          prefix: opts.prefix,
        });
      } catch (err) {
        throw new CliError((err as Error).message, 1);
      }
      console.log(`Agent2Figure Watch running at ${handle.url}`);
      console.log(`  Watching: ${absSpec}, its a2f.config.json, evidence.json, component libraries and symbol/asset files`);
      if (opts.tikz) console.log(`  Writing:  ${path.join(path.resolve(opts.outDir ?? path.dirname(absSpec)), `${opts.prefix}.tikz`)}`);
    }),
  );

// ─── steer (one-turn human feedback patch via clawo) ─────────────────────────

program
  .command('steer <target> <feedback>')
  .description('Apply one-turn natural-language steering to a FigureSpec via clawo: <target> is a generate run directory (with spec.json) or a spec file')
  .option('-o, --out-dir <dir>', 'Where to recompile (default: <run dir>/out, or out/ next to the spec file)')
  .addOption(new Option('--engine <engine>', 'Agent engine on clawo').choices([...WORKFLOW_ENGINES]).default('claude'))
  .option('--model <model>', 'Optional model override')
  .option('--width-mm <mm>', 'Printed width in mm (default: the spec, its venue, or a2f.config.json)', widthMmArg)
  .addOption(new Option('--venue <preset>', 'Venue preset for the recompile, overriding the spec').choices(VENUE_NAMES))
  .option('--dry-run', 'Print the one-turn steering workflow without running it')
  .action(
    run(async (targetArg: string, feedback: string, opts) => {
      const abs = path.resolve(targetArg);
      if (!fs.existsSync(abs)) throw new CliError(`not found: ${abs} (pass a generate run directory or a FigureSpec file)`);
      const isDir = fs.statSync(abs).isDirectory();
      const specPath = isDir ? path.join(abs, 'spec.json') : abs;
      if (!fs.existsSync(specPath)) throw new CliError(`no spec.json in ${abs}`);
      // JSON with comments, as compile and patch read it; a syntax error is reported at its line and column.
      readSpecFile(specPath);
      const workDir = path.dirname(specPath);
      const isRunDir = isDir && fs.existsSync(path.join(workDir, 'run-report.json'));
      const patchPath = path.join(workDir, isDir ? 'steer-patch.json' : `${path.basename(specPath, '.json')}.steer-patch.json`);
      const outDir = path.resolve(opts.outDir ?? path.join(workDir, 'out'));
      const invocation = resolveCliInvocation(__filename);
      const targetFlags = [
        ...(opts.widthMm !== undefined ? [`--width-mm ${opts.widthMm}`] : []),
        ...(opts.venue ? [`--venue ${opts.venue}`] : []),
      ].join(' ');
      const wf = {
        name: `a2f-steer-${path.basename(isDir ? workDir : specPath)}`,
        nodes: [
          {
            id: 'steer_patch',
            kind: 'agent',
            engine: opts.engine,
            ...(opts.model ? { model: opts.model } : {}),
            cwd: workDir,
            sandboxMode: 'workspace-write',
            timeoutMs: 180_000,
            prompt: `Apply this human steering request to ${specPath} using typed FigurePatch JSON written to ${patchPath} (run \`${invocation.shellCommand} schema --patch\` for the patch format):\n\nHUMAN FEEDBACK:\n${feedback}\n\nThen run:\n  ${invocation.shellCommand} patch "${specPath}" "${patchPath}" --out "${specPath}" --compile-dir "${outDir}" --audit${targetFlags ? ` ${targetFlags}` : ''}\nReply with the exact ops applied and audit result.`,
          },
          ...(isRunDir
            ? [
                {
                  id: 'snapshot_steer',
                  kind: 'verifier',
                  cwd: workDir,
                  contract: {
                    protectTests: false,
                    checkEnv: 'inherit',
                    fixOnFailureRounds: 0,
                    checks: [
                      {
                        id: 'record_snapshot',
                        required: false,
                        spec: { type: 'command', cmd: invocation.nodeBin, args: [invocation.cliPath, 'snapshot', workDir], timeoutMs: 15_000 },
                      },
                    ],
                  },
                },
              ]
            : []),
        ],
      };
      if (opts.dryRun) {
        console.log(JSON.stringify(wf, null, 2));
        return;
      }
      const client = new ClawoClient();
      const health = await client.health();
      if (!health.ok) {
        throw new CliError(`Claw Orchestrator unreachable (${health.error}). Start with: clawo serve &`, 1);
      }
      const started = await client.startWorkflow({ spec: wf });
      const runId = String(started.runId ?? '');
      console.log(`Started steering turn on clawo: runId=${runId}`);
      const finalStatus = await client.waitForWorkflow(runId);
      console.log(JSON.stringify(finalStatus, null, 2));
      if (finalStatus.state !== 'completed') process.exitCode = 1;
    }),
  );

// ─── doctor (environment self-check) ─────────────────────────────────────────

const DOCTOR_FEATURES: Record<string, string> = {
  pdf: 'vector PDF export (compile --pdf)',
  pptx: 'PowerPoint export (compile --pptx)',
  trim: 'PDF trimming (compile --pdf --trim)',
  chart: 'data charts (a2f chart)',
  'pdf-evidence': 'indexing PDF papers (index / generate --paper x.pdf)',
  generate: 'the clawo workflow (generate, steer)',
  assets: 'image generation (compile --resolve-assets, generate --hybrid-assets)',
};

interface DoctorCheck {
  name: string;
  ok: boolean;
  detail: string;
  /** Features that cannot work without this check passing; empty = always required. */
  features: string[];
  /** Missing but only degrades a feature (reported, never fails the run). */
  advisory?: boolean;
  hint?: string;
}

function probeCommand(bin: string, args: string[], timeoutMs = 15_000): { ok: boolean; output: string } {
  const res = spawnSync(bin, args, { encoding: 'utf-8', timeout: timeoutMs, stdio: ['ignore', 'pipe', 'pipe'] });
  const output = `${res.stdout ?? ''}${res.stderr ?? ''}`.trim();
  return { ok: !res.error && res.status === 0, output };
}

function firstLine(s: string): string {
  return s.split('\n').find((l) => l.trim() !== '')?.trim() ?? '';
}

function whichOnPath(name: string): string | null {
  const dirs = (process.env.PATH ?? '').split(path.delimiter).filter(Boolean);
  const exts = process.platform === 'win32' ? ['.cmd', '.exe', ''] : [''];
  for (const d of dirs) {
    for (const ext of exts) {
      const cand = path.join(d, name + ext);
      try {
        if (fs.statSync(cand).isFile()) return cand;
      } catch {
        // keep looking
      }
    }
  }
  return null;
}

program
  .command('doctor')
  .description('Check the runtime dependencies of each feature; exit 1 if a required one (or one for a --require feature) is missing')
  .option('--python <bin>', 'Python interpreter', process.env.A2F_PYTHON || 'python3')
  .option(
    '--require <features>',
    `Comma-separated features that must work: ${Object.keys(DOCTOR_FEATURES).join(', ')}, or all`,
    (v: string) => {
      const list = v
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      const expanded = list.includes('all') ? Object.keys(DOCTOR_FEATURES) : list;
      for (const f of expanded) {
        if (!DOCTOR_FEATURES[f]) throw new InvalidArgumentError(`unknown feature "${f}" (choose ${Object.keys(DOCTOR_FEATURES).join(', ')}, all).`);
      }
      return expanded;
    },
    [] as string[],
  )
  .option('--json', 'Output JSON')
  .action(
    run(async (opts) => {
      const required = new Set<string>(opts.require as string[]);
      const checks: DoctorCheck[] = [];

      const nodeMajor = Number(process.versions.node.split('.')[0]);
      checks.push({ name: 'Node.js', ok: nodeMajor >= 22, detail: `${process.version} (requires >= 22)`, features: [] });
      const missingFonts = BUNDLED_FONT_FILES.filter((f) => !fs.existsSync(f));
      checks.push({
        name: 'Bundled fonts',
        ok: BUNDLED_FONT_FILES.length > 0 && missingFonts.length === 0,
        detail: missingFonts.length ? `missing ${missingFonts.map((f) => path.basename(f)).join(', ')}` : `${BUNDLED_FONT_FILES.length} files`,
        features: [],
      });
      let themeDetail = '(none; create one with a2f init config)';
      let themeOk = true;
      try {
        const t = loadProjectThemeConfig(process.cwd());
        if (t) themeDetail = t.path;
      } catch (err) {
        themeOk = false;
        themeDetail = (err as Error).message;
      }
      checks.push({ name: 'Theme config', ok: themeOk, detail: themeDetail, features: [] });

      const a2fPath = whichOnPath('a2f');
      checks.push({
        name: 'a2f on PATH',
        ok: Boolean(a2fPath),
        detail: a2fPath ?? 'not found',
        features: [],
        advisory: true,
        hint: 'run `npm link` in the Agent2Figure checkout to install the a2f and a2f-mcp commands',
      });

      const browser = findHeadlessBrowser();
      const envBrowser = process.env.A2F_CHROME_BIN;
      if (!browser) {
        checks.push({
          name: 'Chromium (PDF)',
          ok: false,
          detail: envBrowser ? `A2F_CHROME_BIN=${envBrowser} does not exist, and no other browser was found` : 'not found',
          features: ['pdf', 'trim'],
          hint: 'install Google Chrome or Chromium, or set A2F_CHROME_BIN to a Chrome/Chromium/chrome-headless-shell binary',
        });
      } else {
        const probe = probeHeadlessBrowser(browser);
        checks.push({
          name: 'Chromium (PDF)',
          ok: probe.ok,
          detail: probe.ok ? `${browser}${probe.version ? ` (${probe.version})` : ''}` : `${browser} does not run: ${probe.error}`,
          features: ['pdf', 'trim'],
          hint: 'set A2F_CHROME_BIN to a working Chrome/Chromium binary',
        });
      }

      const py = probeCommand(opts.python, ['--version']);
      checks.push({
        name: 'Python',
        ok: py.ok,
        detail: py.ok ? `${opts.python} (${firstLine(py.output)})` : `${opts.python} not found or not runnable`,
        features: ['pptx', 'trim', 'chart'],
        hint: 'install Python 3, or pass --python / set A2F_PYTHON',
      });
      const pyModule = (mod: string, expr: string) => (py.ok ? probeCommand(opts.python, ['-c', `import ${mod}; print(${expr})`]) : { ok: false, output: '' });
      const mpl = pyModule('matplotlib', 'matplotlib.__version__');
      checks.push({
        name: 'matplotlib',
        ok: mpl.ok,
        detail: mpl.ok ? firstLine(mpl.output) : 'missing',
        features: ['chart'],
        hint: 'pip install matplotlib numpy',
      });
      const pil = pyModule('PIL', 'PIL.__version__');
      checks.push({
        name: 'Pillow',
        ok: pil.ok,
        detail: pil.ok ? firstLine(pil.output) : 'missing (PPTX export of figures with raster assets needs it)',
        features: ['pptx'],
        advisory: true,
        hint: 'pip install Pillow',
      });
      const pike = pyModule('pikepdf', 'pikepdf.__version__');
      checks.push({ name: 'pikepdf', ok: pike.ok, detail: pike.ok ? firstLine(pike.output) : 'missing', features: ['trim'], hint: 'pip install pikepdf' });
      const gsBin = ['gs', 'gswin64c', 'gswin32c'].find((b) => probeCommand(b, ['--version']).ok);
      checks.push({
        name: 'Ghostscript',
        ok: Boolean(gsBin),
        detail: gsBin ? `${gsBin} ${firstLine(probeCommand(gsBin, ['--version']).output)}` : 'missing',
        features: ['trim'],
        hint: 'install Ghostscript (brew install ghostscript / apt install ghostscript)',
      });
      const pdftotext = probeCommand('pdftotext', ['-v']);
      checks.push({
        name: 'pdftotext',
        ok: pdftotext.ok,
        detail: pdftotext.ok ? firstLine(pdftotext.output) : 'missing',
        features: ['pdf-evidence'],
        hint: 'install poppler (brew install poppler / apt install poppler-utils)',
      });
      const clawoHealth = await new ClawoClient().health();
      checks.push({
        name: 'Claw Orchestrator',
        ok: clawoHealth.ok,
        detail: clawoHealth.ok ? `running (v${clawoHealth.version ?? '?'})` : `not reachable (${clawoHealth.error ?? 'unknown error'})`,
        features: ['generate'],
        hint: 'npm i -g @enderfga/claw-orchestrator, then clawo serve &',
      });
      const keys = [
        process.env.OPENAI_API_KEY ? 'OPENAI_API_KEY' : '',
        process.env.GEMINI_API_KEY ? 'GEMINI_API_KEY' : '',
        process.env.GOOGLE_API_KEY ? 'GOOGLE_API_KEY' : '',
      ].filter(Boolean);
      checks.push({
        name: 'Image API key',
        ok: keys.length > 0,
        detail: keys.length ? `${keys.join(', ')} set` : 'none set',
        features: ['assets'],
        hint: IMAGE_KEY_HINT,
      });

      const isRequired = (c: DoctorCheck) => !c.advisory && (c.features.length === 0 || c.features.some((f) => required.has(f)));
      const failedRequired = checks.filter((c) => !c.ok && isRequired(c));
      const featureStatus = Object.entries(DOCTOR_FEATURES).map(([feature, label]) => {
        const blocking = checks.filter((c) => !c.advisory && c.features.includes(feature) && !c.ok);
        return { feature, label, ok: blocking.length === 0, missing: blocking.map((c) => c.name), required: required.has(feature) };
      });

      if (opts.json) {
        console.log(JSON.stringify({ ok: failedRequired.length === 0, checks, features: featureStatus }, null, 2));
      } else {
        console.log(`Agent2Figure ${packageVersion()} doctor`);
        for (const c of checks) {
          const mark = c.ok ? 'ok  ' : isRequired(c) ? 'FAIL' : 'warn';
          console.log(`  [${mark}] ${c.name.padEnd(18)} ${c.detail}`);
          if (!c.ok && c.hint) console.log(`         ${''.padEnd(18)} -> ${c.hint}`);
        }
        console.log('\nFeatures:');
        for (const f of featureStatus) {
          console.log(`  ${f.ok ? 'ready  ' : 'missing'} ${f.label}${f.ok ? '' : ` (needs ${f.missing.join(', ')})`}${f.required ? ' [required]' : ''}`);
        }
        console.log(
          failedRequired.length === 0
            ? '\nSummary: everything required is available.'
            : `\nSummary: ${failedRequired.length} required check(s) failed: ${failedRequired.map((c) => c.name).join(', ')}.`,
        );
      }
      if (failedRequired.length > 0) process.exitCode = 1;
    }),
  );

// ─── schema & init ───────────────────────────────────────────────────────────

program
  .command('schema')
  .description('Print the JSON Schema of FigureSpec (generated from the validator) for IDEs and agents')
  .option('--patch', 'Print the JSON Schema of FigurePatch (typed edit operations) instead')
  .option('--reference', 'Print the full language reference: both schemas, venues, palettes and authoring rules')
  .option('--chart', 'Print the JSON Schema of ChartSpec (a2f chart) instead')
  .option('-o, --out <file>', 'Write the JSON to a file')
  .action(
    run((opts) => {
      if ([opts.patch, opts.reference, opts.chart].filter(Boolean).length > 1) throw new CliError('choose one of --patch, --reference and --chart');
      const what = opts.reference ? 'language reference' : opts.patch ? 'FigurePatch JSON schema' : opts.chart ? 'ChartSpec JSON schema' : 'FigureSpec JSON schema';
      const doc = opts.reference
        ? languageReference()
        : opts.patch
          ? buildFigurePatchJsonSchema()
          : opts.chart
            ? buildChartSpecJsonSchema()
            : buildFigureSpecJsonSchema();
      const txt = JSON.stringify(doc, null, 2);
      if (opts.out) {
        writeOutput(path.resolve(opts.out), txt + '\n');
        console.log(`Wrote ${what} -> ${opts.out}`);
      } else {
        console.log(txt);
      }
    }),
  );

const INIT_TEMPLATES: Record<string, string> = {
  pipeline: 'agent2figure-pipeline.spec.json',
  flow: 'video-world-model.spec.json',
  hybrid: 'teaser-world-policy.spec.json',
  bio: 'bio-protein-design.spec.json',
};

program
  .command('init <template>')
  .description('Scaffold a starter FigureSpec or theme config: minimal | pipeline | flow | hybrid | bio | config')
  .option('-o, --out <file>', 'Destination path')
  .option('-f, --force', 'Overwrite the destination if it exists')
  .action(
    run((template: string, opts) => {
      const known = ['minimal', ...Object.keys(INIT_TEMPLATES), 'config'];
      if (!known.includes(template)) throw new CliError(`unknown template "${template}" (choose ${known.join(' | ')})`);
      const dest = path.resolve(opts.out ?? (template === 'config' ? 'a2f.config.json' : `${template}.spec.json`));
      if (fs.existsSync(dest) && !opts.force) throw new CliError(`${dest} already exists (pass --force to overwrite)`);
      if (template === 'minimal') {
        let written: string[];
        try {
          written = writeMinimalTemplate(dest);
        } catch (err) {
          throw new CliError(`cannot write ${dest}: ${(err as Error).message}`);
        }
        const [specOut, schemaOut] = written;
        console.log(`Scaffolded minimal FigureSpec -> ${specOut} (JSON Schema for editors -> ${schemaOut})`);
        return;
      }
      if (template === 'config') {
        // A built-in palette, whose role colours keep their grayscale ladder; a lab's own colours go
        // in "customPalette" (role -> hex), which applies whenever this palette is the one in effect.
        const cfg = {
          venue: 'cvpr',
          palette: 'showlab',
          density: 'compact',
          minFontPt: 7,
        };
        writeOutput(dest, JSON.stringify(cfg, null, 2) + '\n');
        console.log(`Created paper theme config -> ${dest}`);
        return;
      }
      const src = packageFile(path.join('examples', INIT_TEMPLATES[template]));
      const spec = readJsonObject(src, 'template');
      // Leave the printed width to --venue / meta.venue / a2f.config.json rather than pinning the example's.
      if (spec.meta && typeof spec.meta === 'object') delete (spec.meta as Record<string, unknown>).targetWidthMm;
      writeOutput(dest, JSON.stringify(spec, null, 2) + '\n');
      console.log(`Scaffolded ${template} FigureSpec -> ${dest}`);
      const validated = validateFigureSpec(spec);
      const assetCount = validated.spec ? listAssetNodes(validated.spec).filter((a) => !a.src).length : 0;
      if (assetCount > 0) {
        console.log(
          `  Note: this template has ${assetCount} image asset(s) described only by prompts. Without an image API key they compile to\n` +
            `  "[visual asset]" placeholders (and fail --strict). To generate them: ${IMAGE_KEY_HINT}, then\n` +
            `  a2f compile ${path.basename(dest)} --resolve-assets`,
        );
      }
    }),
  );

// ─── palettes & venues ───────────────────────────────────────────────────────

function printVenues(): void {
  for (const v of Object.values(VENUE_PRESETS)) {
    console.log(`  ${v.name.padEnd(15)} ${String(v.targetWidthMm).padStart(3)} mm, minFont=${v.minFontPt}pt — ${v.label}`);
  }
}

program
  .command('palettes')
  .description('List available publication palettes and venue presets')
  .action(
    run(() => {
      console.log('Palettes:');
      for (const p of Object.values(PALETTES)) {
        console.log(`  ${p.name.padEnd(15)} ${p.description}`);
      }
      console.log('\nVenue Presets (--venue):');
      printVenues();
    }),
  );

program
  .command('venues')
  .description('List venue presets (--venue): printed width and minimum font size')
  .option('--json', 'Output JSON')
  .action(
    run((opts) => {
      if (opts.json) {
        console.log(JSON.stringify(Object.values(VENUE_PRESETS), null, 2));
        return;
      }
      console.log('Venue presets (--venue): printed width and minimum font size');
      printVenues();
    }),
  );

// ─── language: explain, extract, verify ──────────────────────────────────────

registerLanguageCommands(program);
registerPosterCommand(program, run);
registerFactsCommand(program, run);

program.parseAsync().catch(reportError);
