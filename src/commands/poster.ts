import fs from 'node:fs';
import path from 'node:path';
import type { Command } from 'commander';
import { exportPptx, readSpecFile } from '../jobs.js';
import { factsOf, printFacts } from './facts.js';
import { compilePoster } from '../poster/index.js';
import { exportSvgToVectorPdf, renderSvgToPng } from '../render/renderer.js';

/** `a2f poster`: a page of fixed size (A0 portrait by default) from a coordinate-free PosterSpec. */
export function registerPosterCommand(program: Command, run: <A extends unknown[]>(fn: (...args: A) => void | Promise<void>) => (...args: A) => Promise<void>): void {
  program
    .command('poster <spec>')
    .description('Lay out a conference poster of exact paper size from a PosterSpec JSON: SVG, PNG preview, and optional print PDF')
    .option('-o, --out-dir <dir>', 'Output directory (default: alongside spec)')
    .option('--prefix <name>', 'Output file prefix', 'poster')
    .option('--pdf', 'Export the print PDF via headless Chromium/Chrome')
    .option('--pptx', 'Also export an editable PowerPoint page')
    .option('--paper <file>', 'Also look up every number on the poster in this paper (.tex, .md, .txt or .pdf)')
    .option('--preview-px <n>', 'Width of the PNG preview in pixels', (v) => Math.max(200, Math.min(8000, Number(v) || 1600)), 1600)
    .option('--strict', 'Exit 1 when a print check fails or, with --paper, a number is not in the paper')
    .option('--python <bin>', 'Python interpreter for --pptx', process.env.A2F_PYTHON || 'python3')
    .option('--json', 'Emit machine-readable JSON summary')
    .action(
      run(async (file: string, opts) => {
        const abs = path.resolve(file);
        const result = compilePoster(readSpecFile(abs).raw, { baseDir: path.dirname(abs) });
        if (!result.ok) {
          if (opts.json) console.log(JSON.stringify({ ok: false, errors: result.errors }, null, 2));
          else {
            console.error(`PosterSpec validation failed: ${abs}`);
            for (const e of result.errors) console.error(`  - ${e}`);
          }
          process.exitCode = 1;
          return;
        }
        const outDir = path.resolve(opts.outDir ?? path.dirname(abs));
        fs.mkdirSync(outDir, { recursive: true });
        const at = (ext: string) => path.join(outDir, `${opts.prefix}.${ext}`);
        const files: Record<string, string> = { svg: at('svg'), png: at('png') };
        const failures: string[] = [];
        const warnings: string[] = [];
        fs.writeFileSync(files.svg, result.svg);
        fs.writeFileSync(files.png, renderSvgToPng(result.svg, { scale: opts.previewPx / result.layout.width }));
        if (opts.pdf) {
          const pdf = await exportSvgToVectorPdf(result.svg, at('pdf'), 120_000);
          if (pdf.ok) files.pdf = pdf.pdfPath;
          else failures.push(`PDF export failed: ${pdf.error}`);
        }
        if (opts.pptx) {
          const r = exportPptx(opts.python, files.svg, at('pptx'));
          if (r.ok) {
            files.pptx = at('pptx');
            warnings.push(...r.warnings);
          }
          else failures.push(`PPTX export failed: ${r.error}`);
        }
        const facts = opts.paper ? factsOf(abs, opts.paper, true) : undefined;
        const hard = result.problems.filter((p) => p.severity === 'hard');
        const invented = facts?.facts.some((f) => f.kind === 'number' && f.status === 'missing') ?? false;
        const ok = failures.length === 0 && !(opts.strict && (hard.length > 0 || invented));
        if (opts.json) console.log(JSON.stringify({ ok, files, stats: result.stats, problems: result.problems, ...(facts ? { facts } : {}), warnings, failures }, null, 2));
        else {
          const { widthMm, heightMm } = result.spec.page;
          console.log(`Poster ${widthMm} x ${heightMm} mm, ${result.stats.words} words, figures ${Math.round(result.stats.figureShare * 100)}% of the page${result.stats.largest ? `, largest section "${result.stats.largest.name}" ${Math.round(result.stats.largest.share * 100)}%` : ''}`);
          for (const [k, v] of Object.entries(files)) console.log(`  ${`${k.toUpperCase()}:`.padEnd(5)} ${v}`);
          for (const p of result.problems) console.log(`  ${p.severity === 'hard' ? 'FAIL' : 'warn'} ${p.code} (${p.path}): ${p.message}${p.hint ? `; ${p.hint}` : ''}`);
          if (!hard.length) console.log('  Print checks passed');
          if (facts) printFacts(facts, false);
          for (const w of warnings) console.log(`  Warning: ${w}`);
          for (const f of failures) console.error(`  Error: ${f}`);
        }
        if (!ok) process.exitCode = 1;
      }),
    );
}
