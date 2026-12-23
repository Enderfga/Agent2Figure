#!/usr/bin/env node
/**
 * One report page on the LaTeX export: every example and fixture as Agent2Figure draws it and as
 * LaTeX typesets it, how much they differ, and how many labels fit when a paper changes the font.
 * Needs pdflatex, pdftoppm and pdftocairo.
 *
 *   npm run build
 *   node scripts/tikz-evidence.mjs --out-dir <dir> [--case <text>] [--compat <results.json>] [--facts <facts.json>]
 *
 * `--compat` adds the table of document classes that scripts/tikz-compat.mjs wrote. `--facts` adds
 * what was checked by hand, as [{"title": "...", "text": "..."}]. The page is index.html with its
 * pictures in img/; it holds no paths of this machine.
 */
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Resvg } from '@resvg/resvg-js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CLI = path.join(ROOT, 'dist/bin/cli.js');
const WIDTH = 1400;

const args = process.argv.slice(2);
const opts = {};
for (let i = 0; i < args.length; i += 2) {
  const key = args[i].replace(/^--/, '');
  if (!['out-dir', 'case', 'compat', 'facts'].includes(key) || args[i + 1] === undefined) opts.bad = true;
  else opts[key] = args[i + 1];
}
if (opts.bad || !opts['out-dir']) {
  console.error('usage: node scripts/tikz-evidence.mjs --out-dir <dir> [--case <text>] [--compat <results.json>] [--facts <facts.json>]');
  process.exit(2);
}
const out = path.resolve(opts['out-dir']);
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'tikz-evidence-'));
fs.mkdirSync(path.join(out, 'img'), { recursive: true });

const run = (cmd, argv, options = {}) =>
  new Promise((resolve) => {
    const child = spawn(cmd, argv, { env: { ...process.env, max_print_line: '1000' }, ...options, stdio: 'ignore' });
    child.on('error', () => resolve(-1));
    child.on('close', resolve);
  });

async function inParallel(items, job) {
  const queue = [...items.entries()];
  const results = [];
  await Promise.all(
    Array.from({ length: 8 }, async () => {
      for (let next = queue.shift(); next; next = queue.shift()) results[next[0]] = await job(next[1]);
    }),
  );
  return results;
}

/** Examples, and fixtures that are figure specs. */
const specs = ['examples', 'tests/fixtures']
  .flatMap((dir) => fs.readdirSync(path.join(ROOT, dir)).map((f) => `${dir}/${f}`))
  .filter((f) => f.endsWith('.json') && f.includes(opts.case ?? ''))
  .filter((f) => JSON.parse(fs.readFileSync(path.join(ROOT, f), 'utf8')).root);
const nameOf = (spec) => path.basename(spec).replace(/(\.spec)?\.json$/, '');
/** Exports every figure to `folder`, laid out in another font if one is named. */
async function exportAll(folder, font) {
  const source = path.join(work, `specs-${folder}`);
  for (const dir of ['examples', 'tests/fixtures']) fs.cpSync(path.join(ROOT, dir), path.join(source, dir), { recursive: true });
  await inParallel(specs, async (file) => {
    const copy = path.join(source, file);
    const spec = JSON.parse(fs.readFileSync(copy, 'utf8'));
    if (font) fs.writeFileSync(copy, JSON.stringify({ ...spec, meta: { ...spec.meta, font } }));
    const dir = path.join(work, folder, nameOf(file));
    await run(process.execPath, [CLI, 'compile', copy, '--out-dir', dir, '--prefix', 'figure', '--tikz']);
    if (!fs.existsSync(path.join(dir, 'figure.tikz'))) throw new Error(`${file} was not exported`);
  });
}

/** Mean colors of the blocks of 8 by 8 pixels: what the eye sees of small text from a distance. */
function blocks(pixels, width, height, channels, start = 0) {
  const [w, h] = [Math.floor(width / 8), Math.floor(height / 8)];
  const sums = new Float64Array(w * h * 3);
  for (let y = 0; y < h * 8; y++)
    for (let x = 0; x < w * 8; x++) for (let c = 0; c < 3; c++) sums[((y >> 3) * w + (x >> 3)) * 3 + c] += pixels[start + (y * width + x) * channels + c];
  return sums.map((s) => s / 64);
}

async function compare(spec) {
  const name = nameOf(spec);
  const dir = path.join(work, 'default', name);
  await run('pdflatex', ['-interaction=nonstopmode', 'figure-standalone.tex'], { cwd: dir });
  const png = fs.readFileSync(path.join(dir, 'figure.png'));
  const [w, h] = [png.readUInt32BE(16), png.readUInt32BE(20)];
  const width = Math.min(WIDTH, w);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><image width="${w}" height="${h}" href="data:image/png;base64,${png.toString('base64')}"/></svg>`;
  const original = new Resvg(svg, { background: '#fff', fitTo: { mode: 'width', value: width } }).render();
  fs.writeFileSync(path.join(out, 'img', `${name}-original.png`), original.asPng());
  const size = ['-r', '300', '-scale-to-x', String(original.width), '-scale-to-y', String(original.height), '-singlefile', 'figure-standalone.pdf'];
  await run('pdftocairo', ['-png', ...size, path.join(out, 'img', `${name}-latex`)], { cwd: dir });
  await run('pdftoppm', [...size, 'figure'], { cwd: dir });
  const ppm = fs.readFileSync(path.join(dir, 'figure.ppm'));
  const a = blocks(original.pixels, original.width, original.height, 4);
  const b = blocks(ppm, original.width, original.height, 3, ppm.length - original.width * original.height * 3);
  let changed = 0;
  for (let i = 0; i < a.length; i += 3) if (Math.max(Math.abs(a[i] - b[i]), Math.abs(a[i + 1] - b[i + 1]), Math.abs(a[i + 2] - b[i + 2])) > 255 * 0.1) changed++;
  const tikz = fs.readFileSync(path.join(dir, 'figure.tikz'), 'utf8');
  const log = fs.readFileSync(path.join(dir, 'figure-standalone.log'), 'latin1');
  return {
    name,
    width: original.width,
    height: original.height,
    changed: (300 * changed) / a.length,
    labels: (tikz.match(/a2f label=/g) ?? []).length,
    lines: tikz.split('\n').length,
    problems: (log.match(/^!.*|Missing character.*|a2f-tikz Warning.*|Labels shrunk.*/gm) ?? []).length,
  };
}

const FITS = [
  { folder: 'default', made: 'Carlito (default)', paper: 'as exported', head: '', font: 'exported' },
  { folder: 'default', made: 'Carlito (default)', paper: 'Computer Modern', head: '', font: 'document' },
  { folder: 'default', made: 'Carlito (default)', paper: 'Times (newtx)', head: '\\usepackage{newtxtext,newtxmath}', font: 'document' },
  { folder: 'default', made: 'Carlito (default)', paper: 'Helvetica', head: '\\usepackage[scaled]{helvet}', font: 'document sans' },
  { folder: 'times', made: 'Times', paper: 'Times (newtx)', head: '\\usepackage{newtxtext,newtxmath}', font: 'document' },
  { folder: 'times', made: 'Times', paper: 'Computer Modern', head: '', font: 'document' },
  { folder: 'helvetica', made: 'Helvetica', paper: 'Helvetica', head: '\\usepackage[scaled]{helvet}', font: 'document sans' },
];

/** All figures in one paper with other fonts: how many labels are made smaller, and how many stay too wide. */
async function fit({ folder, made, paper, head, font }) {
  const dir = fs.mkdtempSync(path.join(work, 'fit-'));
  const names = specs.map(nameOf);
  fs.copyFileSync(path.join(work, folder, names[0], 'a2f-tikz.sty'), path.join(dir, 'a2f-tikz.sty'));
  const inputs = names.map((n) => `\\noindent\\input{../${folder}/${n}/figure.tikz}\\clearpage`).join('\n');
  fs.writeFileSync(
    path.join(dir, 'paper.tex'),
    `\\documentclass{article}\\usepackage[paperwidth=60cm,paperheight=150cm,margin=1cm]{geometry}${head}\\usepackage{a2f-tikz}\\begin{document}\\atfset{font=${font}, min size=6}\n${inputs}\n\\end{document}`,
  );
  await run('pdflatex', ['-interaction=nonstopmode', 'paper.tex'], { cwd: dir });
  const log = fs.readFileSync(path.join(dir, 'paper.log'), 'latin1').replace(/\n\(a2f-tikz\)\s*/g, ' ');
  const sums = [...log.matchAll(/Labels shrunk: (\d+), smallest scale (\d+)%, still too wide: (\d+)/g)].map((m) => m.slice(1).map(Number));
  return {
    made,
    paper,
    errors: (log.match(/^!/gm) ?? []).length,
    shrunk: sums.reduce((n, s) => n + s[0], 0),
    smallest: Math.min(100, ...sums.filter((s) => s[0]).map((s) => s[1])),
    tooWide: sums.reduce((n, s) => n + s[2], 0),
  };
}

await exportAll('default');
const cases = await inParallel(specs, compare);
let fits = [];
if (!opts.case) {
  await exportAll('times', 'times');
  await exportAll('helvetica', 'helvetica');
  fits = await inParallel(FITS, fit);
}
const read = (file) => (file ? JSON.parse(fs.readFileSync(file, 'utf8')) : []);
const compat = read(opts.compat).map(({ className, situation, engine, status, figures, followsPaper }) => ({ className, situation, engine, status, compared: Object.keys(figures ?? {}).length, followsPaper: followsPaper?.length ?? 0 }));
const { version } = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const tex = /pdfTeX \S+ \(([^)]+)\)/.exec(spawnSync('pdflatex', ['--version'], { encoding: 'utf8' }).stdout)?.[1] ?? 'TeX';
const data = JSON.stringify({ version, tex, cases, fits, compat, facts: read(opts.facts) }).replace(/</g, '\\u003c');
fs.writeFileSync(path.join(out, 'report.json'), data);
fs.writeFileSync(path.join(out, 'index.html'), fs.readFileSync(path.join(ROOT, 'scripts/tikz-evidence.html'), 'utf8').replace('"DATA"', () => data));
fs.rmSync(work, { recursive: true, force: true });
const sorted = cases.map((c) => c.changed).sort((a, b) => a - b);
console.log(`${cases.length} figures, changed blocks: median ${sorted[sorted.length >> 1].toFixed(2)}%, largest ${sorted.at(-1).toFixed(2)}%; figures with problems in the log: ${cases.filter((c) => c.problems).length}`);
for (const f of fits) console.log(`${f.made} -> ${f.paper}: errors ${f.errors}, smaller ${f.shrunk} (to ${f.smallest}%), too wide ${f.tooWide}`);
