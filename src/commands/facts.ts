import fs from 'node:fs';
import path from 'node:path';
import type { Command } from 'commander';
import { type FactReport, type ShownText, checkFacts, paperLines, shownTexts, svgTexts } from '../evidence/facts.js';
import { InputError, readSpecFile } from '../jobs.js';

/** What a file shows, and what the specs and drawings it takes in show. */
function textsOf(file: string, seen: Set<string>): ShownText[] {
  const abs = path.resolve(file);
  if (seen.has(abs)) return [];
  seen.add(abs);
  if (path.extname(abs).toLowerCase() === '.svg') return svgTexts(fs.readFileSync(abs, 'utf-8'));
  const raw: unknown = readSpecFile(abs).raw;
  const inner: ShownText[] = [];
  const walk = (v: unknown): void => {
    if (Array.isArray(v)) v.forEach(walk);
    else if (typeof v === 'object' && v !== null) {
      const src = (v as { src?: unknown }).src;
      if (typeof src === 'string' && /\.(?:json|svg)$/i.test(src)) {
        const f = path.resolve(path.dirname(abs), src);
        if (fs.existsSync(f) && fs.statSync(f).isFile()) inner.push(...textsOf(f, seen).map((t) => ({ ...t, at: `${path.basename(f)}: ${t.at}` })));
      }
      Object.values(v).forEach(walk);
    }
  };
  walk(raw);
  return [...shownTexts(raw), ...inner];
}

/** Checks a spec or SVG against a paper; shared by the command and `a2f poster --paper`. */
export function factsOf(file: string, paper: string, names: boolean): FactReport {
  for (const [f, what] of [[file, 'file'], [paper, 'paper file']] as const) if (!fs.existsSync(f) || !fs.statSync(f).isFile()) throw new InputError(`${what} not found: ${path.resolve(f)}`);
  return checkFacts(textsOf(file, new Set()), paperLines(paper), { names });
}

export function printFacts(r: FactReport, all: boolean): void {
  const missing = r.facts.filter((f) => f.status === 'missing');
  console.log(`Checked ${r.checked} numbers and names against the paper: ${missing.length} not in it${r.skipped ? ` (${r.skipped} small whole numbers not looked up)` : ''}`);
  for (const f of r.facts) {
    if (f.status === 'found' && !all) continue;
    const tag = { missing: 'MISSING', rounded: 'rounded', rescaled: 'rescaled', differs: 'DIFFERS', found: 'ok' }[f.status];
    const where = f.paper ? ` [${f.paper.file}:${f.paper.line}${all && f.status === 'found' ? ` "${f.paper.text.trim().slice(0, 90)}"` : ''}]` : '';
    console.log(`  ${tag.padEnd(8)} ${f.text}  in "${f.context.replace(/\s+/g, ' ').slice(0, 90)}" (${f.at})${f.note ? `; ${f.note}` : ''}${where}`);
  }
}

export function registerFactsCommand(program: Command, run: <A extends unknown[]>(fn: (...args: A) => void | Promise<void>) => (...args: A) => Promise<void>): void {
  program
    .command('check-facts <file>')
    .description('Look up every number (and technical name) a FigureSpec, ChartSpec, PosterSpec or SVG shows in the paper it is about')
    .requiredOption('--paper <file>', 'The paper: its main .tex (included files are followed), .md, .txt or .pdf')
    .option('--no-names', 'Check numbers only')
    .option('--all', 'Also list what was found, with the line of the paper it is on')
    .option('--strict', 'Exit 1 when a number is not in the paper')
    .option('--json', 'Emit machine-readable JSON')
    .action(
      run((file: string, opts) => {
        const r = factsOf(file, opts.paper, opts.names);
        if (opts.json) console.log(JSON.stringify(r, null, 2));
        else printFacts(r, opts.all);
        if (opts.strict && r.facts.some((f) => f.kind === 'number' && f.status === 'missing')) process.exitCode = 1;
      }),
    );
}
