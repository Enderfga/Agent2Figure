#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import {
  PALETTES,
  VENUE_PRESETS,
  WORKFLOW_ENGINES,
  buildAgent2FigureWorkflowSpec,
  ClawoClient,
  formatDiagnostic,
  indexEvidenceFromFile,
  loadProjectThemeConfig,
  loadSpecFile,
  resolveFigureTheme,
  type ValidateOptions,
  validateFigureSpec,
} from '../src/index.js';
import { IMAGE_KEY_HINT, InputError, defaultPython, packageFile, runAuditJob, runChartJob, runCompileJob, runPatchJob, runPython } from '../src/jobs.js';
import { LANGUAGE_PARTS, UnknownPartError, languageReferencePart } from '../src/language-reference.js';
import { packageVersion } from '../src/version.js';

const __filename = fileURLToPath(import.meta.url);
const cliBinPath = path.join(path.dirname(__filename), 'cli.js');

const VENUES = Object.keys(VENUE_PRESETS) as [keyof typeof VENUE_PRESETS, ...Array<keyof typeof VENUE_PRESETS>];
const PALETTE_NAMES = Object.keys(PALETTES) as [keyof typeof PALETTES, ...Array<keyof typeof PALETTES>];

const INSTRUCTIONS = `Agent2Figure compiles coordinate-free FigureSpec JSON into publication figures (SVG, PNG previews, vector PDF, editable PPTX, LaTeX/TikZ code); the compiler does all geometry.
Typical loop:
1. figure_schema once (part "guide", the default): authoring rules, venues, palettes and every node kind's fields; part "spec", "patch" or "kind:<name>" when you need a full JSON Schema or one kind in detail.
2. Write a FigureSpec file; check it with figure_validate.
3. figure_compile with a venue (or targetWidthMm) and includeImage to look at the result; read audit.issues.
4. Fix with figure_patch (typed operations; pass outPath, or overwrite: true to edit the spec in place), then compile again.
For a LaTeX paper, pass exportTikz to figure_compile: \\input the .tikz file it writes, whose text and math TeX typesets.
Optional: figure_index_evidence to ground the figure in a paper, figure_chart for data charts (figure_schema part "chart" lists their fields), figure_generate/figure_status to run the full multi-agent workflow on a local Claw Orchestrator server.
All file paths must be absolute. Printed width: targetWidthMm, else venue, else the spec, else a2f.config.json, else 174 mm.`;

const server = new McpServer({ name: 'agent2figure', version: packageVersion() }, { instructions: INSTRUCTIONS });

type ToolContent = Array<{ type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string }>;
type ToolResult = { content: ToolContent; isError?: boolean };

const absolutePath = (what: string) =>
  z
    .string()
    .min(1)
    .describe(`Absolute path to ${what}`);

function requireAbsolute(name: string, value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  if (!path.isAbsolute(value)) {
    throw new InputError(`${name} must be an absolute path (got "${value}"); relative paths would resolve against the server's directory ${process.cwd()}`);
  }
  return value;
}

function json(value: unknown, isError = false): ToolResult {
  return { content: [{ type: 'text', text: JSON.stringify(value, null, 2) }], ...(isError ? { isError: true } : {}) };
}

/** Runs a tool body; bad input and unexpected failures come back as one-line tool errors. */
async function guarded(fn: () => Promise<ToolResult> | ToolResult): Promise<ToolResult> {
  try {
    return await fn();
  } catch (err) {
    const message = err instanceof InputError ? err.message : `${(err as Error).message ?? String(err)}`;
    return { content: [{ type: 'text', text: JSON.stringify({ ok: false, error: message }, null, 2) }], isError: true };
  }
}

function withImage(content: ToolContent, png: Buffer | undefined, include: boolean | undefined): ToolContent {
  if (include && png) content.push({ type: 'image', data: png.toString('base64'), mimeType: 'image/png' });
  return content;
}

server.registerTool(
  'figure_schema',
  {
    title: 'FigureSpec language reference',
    description:
      'Returns one part of the Agent2Figure language reference, generated from the validator. The default part "guide" (about 3k tokens) has the authoring rules, venues, palettes and every field of every node kind in compact form: enough to write a spec. Other parts: "spec" (FigureSpec JSON Schema), "patch" (FigurePatch JSON Schema), "kind:<name>" (one node kind in detail), "chart" (ChartSpec JSON Schema for figure_chart).',
    inputSchema: {
      part: z
        .string()
        .min(1)
        .optional()
        .describe(`Which part: ${Object.entries(LANGUAGE_PARTS)
          .map(([k, v]) => `"${k}" = ${v}`)
          .join('; ')}`),
    },
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  },
  async ({ part }) =>
    guarded(() => {
      let value: unknown;
      try {
        value = languageReferencePart(part ?? 'guide');
      } catch (err) {
        if (err instanceof UnknownPartError) throw new InputError(err.message);
        throw err;
      }
      // Compact: the schemas are read by agents, and every byte counts against the host's result cap.
      return { content: [{ type: 'text', text: JSON.stringify(value) }] };
    }),
);

server.registerTool(
  'figure_validate',
  {
    title: 'Validate a FigureSpec',
    description: 'Validates a FigureSpec (a file, or an inline JSON object) without writing anything; returns errors with their JSON paths and warnings.',
    inputSchema: {
      specPath: absolutePath('a FigureSpec JSON file').optional(),
      spec: z.record(z.string(), z.unknown()).optional().describe('Inline FigureSpec object; give this or specPath'),
    },
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  },
  async ({ specPath, spec }) =>
    guarded(() => {
      if ((specPath === undefined) === (spec === undefined)) throw new InputError('pass exactly one of specPath and spec');
      let raw: unknown = spec;
      let warnings: string[] = [];
      let source: ValidateOptions | undefined;
      if (specPath) {
        const abs = requireAbsolute('specPath', specPath)!;
        // JSON with comments, positions for line:column, and the a2f.config.json component library.
        const loaded = loadSpecFile(abs);
        if (loaded.errors.length > 0) {
          return json({ ok: false, errors: loaded.errors.map(formatDiagnostic), warnings: [], diagnostics: loaded.errors }, true);
        }
        raw = loaded.raw;
        source = { locations: loaded.locations, library: loaded.library, sourceDiagnostics: loaded.warnings };
        let theme: ReturnType<typeof loadProjectThemeConfig> = null;
        try {
          theme = loadProjectThemeConfig(path.dirname(abs));
        } catch (err) {
          throw new InputError((err as Error).message);
        }
        if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
          const resolved = resolveFigureTheme(raw as Record<string, unknown>, theme?.config);
          raw = resolved.spec;
          warnings = resolved.warnings;
        }
      }
      const { validation } = validateFigureSpec(raw, source);
      return json(
        {
          ok: validation.valid,
          errors: validation.errors,
          warnings: [...warnings, ...validation.warnings],
          diagnostics: validation.diagnostics,
          stats: validation.stats,
        },
        !validation.valid,
      );
    }),
);

server.registerTool(
  'figure_compile',
  {
    title: 'Compile a FigureSpec',
    description:
      'Compiles a FigureSpec JSON file into editable SVG, 2x PNG previews (color, grayscale, cold-read), optional vector PDF, PPTX and LaTeX/TikZ code, and a structural + print-size audit (audit.json). Writes figure.* into outDir.',
    inputSchema: {
      specPath: absolutePath('the FigureSpec JSON file'),
      outDir: absolutePath('the output directory (default: the spec directory)').optional(),
      exportPdf: z.boolean().optional().describe('Also export a vector PDF with selectable text (needs Chrome or Chromium)'),
      trimPdf: z.boolean().optional().describe('Crop the PDF to its ink (needs exportPdf, Ghostscript and the Python module pikepdf)'),
      exportPptx: z.boolean().optional().describe('Also export an editable PowerPoint file (needs python3)'),
      exportTikz: z
        .boolean()
        .optional()
        .describe('Also export LaTeX code (no TeX needed): figure.tikz to \\input in a paper, figure-standalone.tex to compile it alone, and a2f-tikz.sty, which the paper loads'),
      resolveAssets: z
        .boolean()
        .optional()
        .describe(`Generate images for kind="asset" prompts via an image API (${IMAGE_KEY_HINT}); cached images are reused either way`),
      targetWidthMm: z.number().min(50).max(260).optional().describe('Printed width in mm (50-260); overrides venue and the spec'),
      venue: z.enum(VENUES).optional().describe('Venue preset: sets printed width and minimum font size, overriding the spec'),
      palette: z.enum(PALETTE_NAMES).optional().describe('Palette override'),
      strict: z.boolean().optional().describe('Report ok:false on hard audit violations, on asset placeholders and, with exportTikz, on parts of the figure exported as images (default true)'),
      xray: z.boolean().optional().describe('Also write figure.xray.svg/png showing solved boxes and edge ports'),
      includeImage: z.boolean().optional().describe('Return the color PNG preview inline so you can look at it'),
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  async (args) =>
    guarded(async () => {
      const result = await runCompileJob({
        specPath: requireAbsolute('specPath', args.specPath)!,
        outDir: requireAbsolute('outDir', args.outDir),
        pdf: args.exportPdf,
        trim: args.trimPdf,
        pptx: args.exportPptx,
        tikz: args.exportTikz,
        resolveAssets: args.resolveAssets,
        widthMm: args.targetWidthMm,
        venue: args.venue,
        palette: args.palette,
        audit: true,
        strict: args.strict ?? true,
        xray: args.xray,
      });
      const { png, ...summary } = result;
      // A tool error means the requested files were not produced; audit findings are reported in the result.
      const isError = Boolean(result.errors || result.pdfError || result.trimError || result.pptxError || result.tikzError);
      return { content: withImage([{ type: 'text', text: JSON.stringify(summary, null, 2) }], png, args.includeImage), ...(isError ? { isError: true } : {}) };
    }),
);

server.registerTool(
  'figure_audit',
  {
    title: 'Audit an SVG',
    description:
      'Runs the structural and print-size auditor on an SVG file (overlap, dangling endpoints, alignment, orthogonality, crossings, minimum printed font size). Width and minimum font default to what an Agent2Figure SVG records.',
    inputSchema: {
      svgPath: absolutePath('the SVG file'),
      targetWidthMm: z.number().min(10).max(2000).optional().describe('Printed width in mm (default: from the SVG, else 174)'),
      minFontPt: z.number().min(1).max(72).optional().describe('Minimum readable print font size in pt (default: from the SVG, else 7)'),
      runDensityScreen: z.boolean().optional().describe('Also render the SVG and measure ink occupancy and empty regions (default true)'),
    },
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  },
  async ({ svgPath, targetWidthMm, minFontPt, runDensityScreen }) =>
    guarded(() => {
      const { report } = runAuditJob(requireAbsolute('svgPath', svgPath)!, {
        widthMm: targetWidthMm,
        minFontPt,
        density: runDensityScreen ?? true,
      });
      return json(report);
    }),
);

server.registerTool(
  'figure_patch',
  {
    title: 'Patch a FigureSpec',
    description:
      'Applies typed FigurePatch operations ({"ops": [...]}, see figure_schema) to a FigureSpec, validates, writes the result to outPath (or over the spec when overwrite is true), and recompiles + audits into compileDir.',
    inputSchema: {
      specPath: absolutePath('the FigureSpec JSON file to patch'),
      patch: z.record(z.string(), z.unknown()).describe('FigurePatch object: {"ops": [{"op": "update_node", ...}, ...]}'),
      outPath: absolutePath('where to write the patched spec').optional(),
      overwrite: z.boolean().optional().describe('Write the patched spec over specPath (required when outPath is not given)'),
      compileDir: absolutePath('the directory to recompile into (default: the patched spec directory)').optional(),
      targetWidthMm: z.number().min(50).max(260).optional().describe('Printed width in mm for the recompile; overrides venue and the spec'),
      venue: z.enum(VENUES).optional().describe('Venue preset for the recompile, overriding the spec'),
      includeImage: z.boolean().optional().describe('Return the recompiled color PNG inline'),
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
  },
  async (args) =>
    guarded(async () => {
      const specPath = requireAbsolute('specPath', args.specPath)!;
      const outPath = requireAbsolute('outPath', args.outPath);
      if (!outPath && args.overwrite !== true) {
        throw new InputError('pass outPath to write the patched spec elsewhere, or overwrite: true to replace specPath');
      }
      const target = outPath ?? specPath;
      const result = await runPatchJob({
        specPath,
        patch: args.patch,
        outPath: target,
        compileDir: requireAbsolute('compileDir', args.compileDir) ?? path.dirname(target),
        audit: true,
        venue: args.venue,
        widthMm: args.targetWidthMm,
      });
      const { png, ...summary } = result;
      const ok = result.ok && !result.errors;
      return { content: withImage([{ type: 'text', text: JSON.stringify({ ...summary, ok }, null, 2) }], png, args.includeImage), ...(ok ? {} : { isError: true }) };
    }),
);

server.registerTool(
  'figure_index_evidence',
  {
    title: 'Index paper evidence',
    description:
      'Deterministically extracts section-tagged sentences and equations from a paper (.tex with \\input/\\include, .md, .txt, or .pdf via pdftotext) and ranks them against a target figure caption.',
    inputSchema: {
      paperPath: absolutePath('the paper source file'),
      caption: z.string().min(1).describe('Target figure caption or description used for ranking'),
      maxUnits: z.number().int().min(5).max(80).optional().describe('Number of top-ranked units to return (5-80, default 30)'),
    },
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  },
  async ({ paperPath, caption, maxUnits }) =>
    guarded(() => {
      const abs = requireAbsolute('paperPath', paperPath)!;
      if (!fs.existsSync(abs)) throw new InputError(`paper file not found: ${abs}`);
      return json(indexEvidenceFromFile(abs, caption, maxUnits ?? 30));
    }),
);

server.registerTool(
  'figure_generate',
  {
    title: 'Run the full figure workflow',
    description:
      'Starts the Agent2Figure plan-compile-verify-repair workflow on a local Claw Orchestrator server (clawo serve) with a cross-family visual reviewer. Returns the run id; poll with figure_status. Agents edit files in workDir.',
    inputSchema: {
      caption: z.string().min(1).describe('Target figure caption or method description'),
      workDir: absolutePath('the working directory for spec.json, out/, rounds/'),
      paperPath: absolutePath('the paper source (.tex/.md/.txt/.pdf) to ground the figure in').optional(),
      refImagePath: absolutePath('a reference figure or sketch image').optional(),
      plannerEngine: z.enum(WORKFLOW_ENGINES).optional().describe('Planner/patcher engine (default claude)'),
      plannerModel: z.string().min(1).optional().describe('Planner model override'),
      reviewerEngine: z.enum(WORKFLOW_ENGINES).optional().describe('Reviewer engine (default: agy, or claude when the planner is agy)'),
      reviewerModel: z.string().min(1).optional().describe('Reviewer model override'),
      palette: z.enum(PALETTE_NAMES).optional().describe('Palette (default: a2f.config.json, else showlab)'),
      density: z.enum(['compact', 'balanced', 'detailed']).optional().describe('Density preset (default: a2f.config.json, else balanced)'),
      venue: z.enum(VENUES).optional().describe('Venue preset: printed width and minimum font'),
      targetWidthMm: z.number().min(50).max(260).optional().describe('Printed width in mm (default: venue, a2f.config.json, else 174)'),
      maxRounds: z.number().int().min(1).max(10).optional().describe('Maximum refinement rounds (1-10, default 4)'),
      maxBudgetUsd: z.number().positive().max(1000).optional().describe('Spend cap in USD enforced by clawo'),
      interactiveGate: z.boolean().optional().describe('Pause once for human approval after the first clean compile'),
      exploreSkeletons: z.boolean().optional().describe('Generate three layout archetypes in parallel and pick one'),
      hybridAssets: z.boolean().optional().describe(`Allow generated image assets (${IMAGE_KEY_HINT})`),
      skipVisualReview: z.boolean().optional().describe('Gate only on the deterministic compile and audit'),
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
  },
  async (args) =>
    guarded(async () => {
      const workDir = requireAbsolute('workDir', args.workDir)!;
      const paperPath = requireAbsolute('paperPath', args.paperPath);
      const refImagePath = requireAbsolute('refImagePath', args.refImagePath);
      if (paperPath && !fs.existsSync(paperPath)) throw new InputError(`paper file not found: ${paperPath}`);
      if (refImagePath && !fs.existsSync(refImagePath)) throw new InputError(`reference image not found: ${refImagePath}`);
      if (args.hybridAssets && !(process.env.OPENAI_API_KEY || process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY)) {
        throw new InputError(`hybridAssets generates images through an image API: ${IMAGE_KEY_HINT} in the MCP server's environment`);
      }
      const client = new ClawoClient();
      const health = await client.health();
      if (!health.ok) throw new InputError(`Claw Orchestrator unreachable (${health.error}). Start it with: clawo serve &`);

      fs.mkdirSync(workDir, { recursive: true });
      let evidenceUnits: ReturnType<typeof indexEvidenceFromFile>['topUnits'] = [];
      if (paperPath) {
        const indexed = indexEvidenceFromFile(paperPath, args.caption, 32);
        evidenceUnits = indexed.topUnits;
        fs.writeFileSync(path.join(workDir, 'evidence.json'), JSON.stringify(indexed, null, 2), 'utf-8');
      }
      let theme: ReturnType<typeof loadProjectThemeConfig> = null;
      try {
        theme = loadProjectThemeConfig(workDir);
      } catch (err) {
        throw new InputError((err as Error).message);
      }
      const target = resolveFigureTheme({ meta: {} }, theme?.config, { venue: args.venue, widthMm: args.targetWidthMm }).target;
      const spec = buildAgent2FigureWorkflowSpec({
        caption: args.caption,
        evidenceUnits,
        workDir,
        cliBinPath,
        plannerEngine: args.plannerEngine,
        plannerModel: args.plannerModel,
        reviewerEngine: args.reviewerEngine,
        reviewerModel: args.reviewerModel,
        palette: args.palette ?? theme?.config.palette ?? 'showlab',
        density: args.density ?? theme?.config.density ?? 'balanced',
        targetWidthMm: target.targetWidthMm,
        venue: target.venue,
        minFontPt: target.minFontPt,
        maxRounds: args.maxRounds,
        maxBudgetUsd: args.maxBudgetUsd,
        interactiveGate: args.interactiveGate,
        exploreSkeletons: args.exploreSkeletons,
        hybridAssets: args.hybridAssets,
        skipVisualReview: args.skipVisualReview,
        refImagePath,
      });
      fs.writeFileSync(path.join(workDir, 'workflow.json'), JSON.stringify(spec, null, 2), 'utf-8');
      const started = await client.startWorkflow({ spec });
      return json({ ok: true, workDir, ...started });
    }),
);

server.registerTool(
  'figure_status',
  {
    title: 'Workflow status',
    description: 'Returns the live status of an Agent2Figure workflow run on Claw Orchestrator.',
    inputSchema: { runId: z.string().min(1).describe('Run id returned by figure_generate') },
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
  },
  async ({ runId }) => guarded(async () => json(await new ClawoClient().getWorkflowStatus(runId))),
);

server.registerTool(
  'figure_chart',
  {
    title: 'Render a data chart',
    description:
      'Renders a data chart from a ChartSpec file (fields: figure_schema part "chart") with matplotlib: vector PDF, SVG, 300 dpi PNG and a grayscale preview, then audits the SVG at its printed size. The spec is validated first; errors name the path, line and column. Needs python3 with matplotlib.',
    inputSchema: {
      chartSpecPath: absolutePath('the ChartSpec JSON file'),
      outDir: absolutePath('the output directory'),
      trim: z.boolean().optional().describe('Crop the PDF to its ink (needs Ghostscript and pikepdf; default false)'),
      strict: z.boolean().optional().describe('Report ok:false on hard audit violations'),
      minFontPt: z.number().min(1).max(72).optional().describe('Minimum print font size for the audit (default: a2f.config.json, else 7)'),
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  async (args) =>
    guarded(() => {
      const result = runChartJob({
        chartSpecPath: requireAbsolute('chartSpecPath', args.chartSpecPath)!,
        outDir: requireAbsolute('outDir', args.outDir)!,
        trim: args.trim,
        strict: args.strict,
        minFontPt: args.minFontPt,
      });
      return json(result, !result.ok);
    }),
);

server.registerTool(
  'figure_export_pptx',
  {
    title: 'Export PPTX',
    description: 'Converts a compiled SVG into an editable PowerPoint file with native shapes and text. Needs python3 (Pillow for raster assets).',
    inputSchema: {
      svgPath: absolutePath('the compiled SVG'),
      outPptxPath: absolutePath('the .pptx file to write'),
      groups: z.boolean().optional().describe('Nest shapes in PowerPoint groups (macOS QuickLook may clip grouped freeforms)'),
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  async ({ svgPath, outPptxPath, groups }) =>
    guarded(() => {
      const svg = requireAbsolute('svgPath', svgPath)!;
      const out = requireAbsolute('outPptxPath', outPptxPath)!;
      if (!fs.existsSync(svg)) throw new InputError(`SVG file not found: ${svg}`);
      const res = runPython(defaultPython(), [packageFile('extras/export_pptx.py'), svg, '-o', out, ...(groups ? ['--groups'] : [])]);
      if (!res.ok) return json({ ok: false, error: `PPTX export failed: ${res.error}` }, true);
      return json({ ok: true, pptx: out, log: res.stdout.trim() });
    }),
);

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
