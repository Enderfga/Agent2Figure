#!/usr/bin/env node
/**
 * Puts exported figures into papers of many document classes and checks both ways: the figure must
 * look as it does alone, and the paper must look as it does without the figure. Needs TeX and pdftoppm.
 *
 *   npm run build
 *   node scripts/tikz-compat.mjs --out-dir <dir> [--templates <dir>] [--only <text>] [--jobs 8]
 *
 * Each cell is a class, a situation (a language, hyperref, ...) and an engine. Its paper is typeset
 * twice, with and without the figures. A combination that fails without them is the class's own
 * problem and counts as "not applicable"; otherwise every message the figures add is a failure.
 * Figures stand in floats; the same boxes are then printed alone, past the page hooks of the class,
 * on pages as large as they are, so a pixel comparison does not depend on where they stood.
 * `--templates` is a directory with one folder per class that TeX Live does not have (neurips_2026,
 * icml2027, svjour3). Each is visible to its own papers only, since some bring copies of packages.
 * Finished cells are kept in the output directory and skipped when their sources have not changed.
 */
import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CLI = path.join(ROOT, 'dist/bin/cli.js');
const ENGINES = ['pdflatex', 'lualatex', 'xelatex'];
const DPI = 150;

/** Chosen for what they draw: plain text, formulas, special characters, code, pictures, symbols. */
const FIGURES = {
  narrow: 'tests/fixtures/routing-narrow-84mm.json',
  wide: 'examples/video-world-model.spec.json',
  glyphs: 'tests/fixtures/new-user-glyph-coverage.json',
  code: 'tests/fixtures/visual-live-code-pipeline.json',
  photo: 'tests/fixtures/coverage-images-artwork.json',
  symbols: 'tests/fixtures/probe-op-symbols.json',
};

const TITLE = '\\title{A test}\\author{A. Author}';
const CLASSES = {
  article: { head: '\\documentclass{article}' },
  IEEEtran: { head: '\\documentclass[conference]{IEEEtran}' },
  acmart: { head: '\\documentclass[sigconf,nonacm]{acmart}', start: `${TITLE}\\affiliation{\\institution{A}\\country{B}}\\maketitle` },
  // Ships one more page at the end of the document
  'revtex4-2': { head: '\\documentclass[aps,prl,twocolumn]{revtex4-2}', pagesAfter: 1 },
  elsarticle: { head: '\\documentclass[final,5p,twocolumn]{elsarticle}' },
  llncs: { head: '\\documentclass{llncs}' },
  scrartcl: { head: '\\documentclass{scrartcl}' },
  memoir: { head: '\\documentclass{memoir}', spacing: '\\DoubleSpacing' },
  beamer: { head: '\\documentclass{beamer}', slides: true },
  neurips_2026: {
    template: true,
    head: '\\documentclass{article}\\usepackage{neurips_2026}\\usepackage[T1]{fontenc}\\usepackage{hyperref,url,booktabs,amsfonts,nicefrac,microtype,xcolor}',
    start: `${TITLE}\\maketitle`,
  },
  icml2027: {
    template: true,
    head: '\\documentclass{article}\\usepackage{microtype,graphicx,subcaption,booktabs,hyperref}\\newcommand{\\theHalgorithm}{\\arabic{algorithm}}\\usepackage{icml2027}\\usepackage{amsmath,amssymb,mathtools,amsthm}',
    tail: '\\usepackage[capitalize,noabbrev]{cleveref}\\icmltitlerunning{A test}',
    start:
      '\\twocolumn[\\icmltitle{A test}\\begin{icmlauthorlist}\\icmlauthor{A. Author}{x}\\end{icmlauthorlist}\\icmlaffiliation{x}{A place}\\icmlcorrespondingauthor{A. Author}{a@example.com}\\icmlkeywords{test}\\vskip 0.3in]\\printAffiliationsAndNotice{}',
  },
  svjour3: {
    template: true,
    head: '\\RequirePackage{fix-cm}\\documentclass[twocolumn]{svjour3}\\smartqed',
    start: `${TITLE}\\institute{A place}\\date{Received: date}\\maketitle`,
  },
};

const SITUATIONS = {
  plain: {},
  french: { head: '\\usepackage[french]{babel}' },
  german: { head: '\\usepackage[ngerman]{babel}' },
  spanish: { head: '\\usepackage[spanish]{babel}' },
  hyperref: { head: '\\usepackage{hyperref}', settings: '\\atfset{targets=fig}' },
  spacing: { head: '\\usepackage{setspace}\\doublespacing', spacing: true },
  subcaption: { head: '\\usepackage{subcaption}', subfigures: true },
  // Runs TeX from TeX, so only with the classes of TeX Live
  external: { head: '\\usepackage{tikz}\\usetikzlibrary{external}\\tikzexternalize', shell: true, installedOnly: true },
};

const PROBE =
  '{\\footnotesize Text \\textbf{bold} \\textit{it} $x_i^2+\\sum_k \\mathbf{y}$} Normal \\textbf{b} \\textsf{sans \\textbf{b}} \\texttt{tt "<>"} $\\alpha_{i_j}: 0{,}5, b$ 50\\,\\% \\ldots\\ ``q\'\' \\ref{sec:a} {\\large L $\\int f$} {\\Huge H}';

/**
 * Prints a box alone, on a page of its size, with the primitive that skips the page hooks: classes put
 * logos and line numbers there. Only pgf's own hook runs, which names the shadings and opacities used.
 */
const ALONE = String.raw`\makeatletter
\ifdefined\pagewidth\let\tpw\pagewidth\let\tph\pageheight\else\let\tpw\pdfpagewidth\let\tph\pdfpageheight\fi
\@ifundefined{pgfutil@abb}{\newbox\pgfutil@abb\let\pgfutil@abe\@empty\let\pgfutil@abc\@empty}{}
\newcommand\alone[1]{\begingroup\tpw=\dimexpr\wd#1+2bp\relax\tph=\dimexpr\ht#1+\dp#1+2bp\relax
  \hoffset=-1in \voffset=-1in
  \csname tex_shipout:D\endcsname\vbox{\kern1bp\hbox{\hbox to\z@{\pgfutil@abe\unhbox\pgfutil@abb\pgfutil@abc\global\let\pgfutil@abc\@empty\hss}\kern1bp\box#1}}\endgroup}
\makeatother`;

/**
 * The math of a paper, in the situations of a figure. Fonts and symbols that a class chooses (italic
 * capital Greek and bold vectors at Springer, sans serif in beamer) are meant to appear in the figures
 * too, so where this sample looks different than in article, figures with formulas may as well.
 */
const MATH = '\\fontsize{10}{12}\\selectfont\\mathsurround0pt \\thinmuskip3mu \\medmuskip4mu \\thickmuskip5mu $x_i\\alpha\\Gamma\\Delta\\Sigma\\vec v\\mathbf{x}\\mathcal{L}\\mathbb{R}\\mathrm{d}=+\\sum\\int\\neq\\varnothing\\hbar\\boldsymbol{\\theta}(1,2)$';

const input = (name, figures) => (figures ? `\\input{figs/${name}/figure.tikz}` : '\\rule{2cm}{1cm}');
const save = (name, figures) => `\\global\\setbox\\csname box${name}\\endcsname\\hbox{${input(name, figures)}}\\copy\\csname box${name}\\endcsname`;

/** The paper of one cell, with the figures or with a black box in the place of each. */
function paper(cls, situation, figures) {
  const { slides } = cls;
  const names = Object.keys(FIGURES);
  const float = (content, caption, star = '') =>
    slides
      ? `\\begin{frame}\\begin{figure}${content}\\caption{${caption}}\\end{figure}\\end{frame}`
      : `\\begin{figure${star}}[tp]\\centering ${content}\\caption{${caption}}\\end{figure${star}}\\clearpage`;
  const pair = situation.subfigures
    ? `\\begin{subfigure}{.4\\linewidth}${save('glyphs', figures)}\\caption{One}\\end{subfigure}\\begin{subfigure}{.4\\linewidth}${save('symbols', figures)}\\caption{Two}\\end{subfigure}`
    : `${save('glyphs', figures)} ${save('symbols', figures)}`;
  // Without the figures the paper loads the packages that the style file brings, since amsmath spaces
  // formulas its own way in any paper: compared is what the style file and the figures do themselves
  const style = figures ? '\\usepackage{a2f-tikz}' : '\\usepackage{tikz,amsmath}\\makeatletter\\@ifundefined{triangleq}{\\RequirePackage{amssymb}}{}\\@ifundefined{ding}{\\RequirePackage{pifont}}{}\\makeatother';
  return [
    cls.head,
    // memoir does what setspace does, and refuses it
    situation.spacing && cls.spacing ? cls.spacing : (situation.head ?? ''),
    style,
    cls.tail ?? '',
    ALONE,
    names.map((n) => `\\expandafter\\newsavebox\\csname box${n}\\endcsname`).join(''),
    '\\newsavebox\\boxprobe\\newsavebox\\boxmath',
    '\\begin{document}',
    figures ? (situation.settings ?? '') : '',
    cls.start ?? '',
    slides ? '' : '\\section{A section}\\label{sec:a}Some text.',
    float(save('narrow', figures), 'In a column'),
    float(save('wide', figures), 'Across the page', '*'),
    float(pair, 'Two figures'),
    float(`\\resizebox{\\columnwidth}{!}{${save('code', figures)}}`, 'Scaled to the column'),
    float(save('photo', figures), 'With pictures'),
    // In the fonts of the paper no reference exists: what counts is that it compiles
    figures ? `\\typeout{DOCFONT}{\\atfset{font=document, min size=5}${float(input('wide', true), 'In the fonts of the paper')}}\\typeout{ENDDOCFONT}` : float('\\rule{2cm}{1cm}', 'In the fonts of the paper'),
    slides ? '\\begin{frame}\\label{sec:a}' : '',
    `\\global\\setbox\\boxprobe\\vbox{\\hsize10cm \\noindent ${PROBE}\\par ${PROBE}}\\copy\\boxprobe`,
    `\\global\\setbox\\boxmath\\hbox{${MATH}}`,
    slides ? '\\end{frame}' : '\\clearpage',
    '\\alone\\boxmath\\alone\\boxprobe',
    figures ? names.map((n) => `\\expandafter\\alone\\csname box${n}\\endcsname`).join('\n') : '',
    '\\end{document}',
  ].join('\n');
}

/** The figures in the plainest paper. As in the others, each is on an ordinary page before it is alone. */
function reference() {
  const names = Object.keys(FIGURES);
  return [
    '\\documentclass{article}\\usepackage{a2f-tikz}',
    ALONE,
    names.map((n) => `\\expandafter\\newsavebox\\csname box${n}\\endcsname`).join(''),
    '\\newsavebox\\boxmath\\begin{document}',
    ...names.map((n) => `${save(n, true)}\\clearpage`),
    `\\setbox\\boxmath\\hbox{${MATH}}\\alone\\boxmath`,
    ...names.map((n) => `\\expandafter\\alone\\csname box${n}\\endcsname`),
    '\\end{document}',
  ].join('\n');
}

const run = (cmd, args, options) =>
  new Promise((resolve) => {
    const child = spawn(cmd, args, { ...options, stdio: 'ignore' });
    const timer = setTimeout(() => child.kill('SIGKILL'), options.timeout ?? 600_000);
    child.on('error', () => resolve(-1));
    child.on('close', (code) => (clearTimeout(timer), resolve(code)));
  });

/** Typesets `source` twice in `dir`: its complaints, its log, and the last `alone` pages as pictures. */
async function typeset(dir, engine, source, { work, texInputs, shell, alone, pagesAfter = 0 }) {
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  fs.symlinkSync(path.join(work, 'figs'), path.join(dir, 'figs'));
  fs.copyFileSync(path.join(work, 'figs/narrow/a2f-tikz.sty'), path.join(dir, 'a2f-tikz.sty'));
  fs.writeFileSync(path.join(dir, 'paper.tex'), source);
  const env = { ...process.env, max_print_line: '1000', ...(texInputs ? { TEXINPUTS: `.:${texInputs}:` } : {}) };
  for (let i = 0; i < 2; i++) await run(engine, ['-interaction=nonstopmode', ...(shell ? ['-shell-escape'] : []), 'paper.tex'], { cwd: dir, env });
  const logFile = path.join(dir, 'paper.log');
  const log = fs.existsSync(logFile) ? fs.readFileSync(logFile, 'latin1').replace(/\n\(a2f-tikz\)\s*/g, ' ') : '! no log';
  const pages = Number(/Output written on \S+ \((\d+) pages?/.exec(log)?.[1] ?? 0);
  const inPaperFonts = /\nDOCFONT[^]*?\nENDDOCFONT/g;
  const tooWide = (log.match(inPaperFonts)?.join('') ?? '').match(/Label '[^']+' is/g)?.length ?? 0;
  const strict = log.replace(inPaperFonts, (part) => part.replace(/^.*a2f-tikz Warning: Label .*$/gm, '').replace(/Labels shrunk/g, ''));
  const complaints = [...new Set(strict.split('\n').filter((l) => /^!|^.*Missing character|Font shape .* undefined|a2f-tikz Warning|Labels shrunk|Undefined control|multiply.defined/i.test(l)))];
  if (!pages) complaints.push('! no pages');
  const pictures = [];
  const last = pages - pagesAfter;
  if (last >= alone) {
    await run('pdftoppm', ['-r', String(DPI), '-f', String(last - alone + 1), '-l', String(last), 'paper.pdf', 'page'], { cwd: dir });
    for (const f of fs.readdirSync(dir).filter((n) => n.endsWith('.ppm')).sort((a, b) => a.localeCompare(b, 'en', { numeric: true }))) pictures.push(fs.readFileSync(path.join(dir, f)));
    for (const f of fs.readdirSync(dir).filter((n) => n.endsWith('.ppm'))) fs.rmSync(path.join(dir, f));
  }
  return { complaints, pictures, tooWide };
}

/** Pixels that differ, or -1 if the sizes do. Both are raw PPM files, so equal sizes have equal headers. */
function differing(a, b) {
  if (!a || !b || a.length !== b.length || !a.subarray(0, 20).equals(b.subarray(0, 20))) return -1;
  let n = 0;
  for (let i = a.length - 3; i >= 15; i -= 3) if (a[i] !== b[i] || a[i + 1] !== b[i + 1] || a[i + 2] !== b[i + 2]) n++;
  return n;
}

/**
 * Whether two pictures are the same but for shifts far smaller than a pixel: the mean color of each
 * block of 8 by 8 pixels, about the size of a letter, hardly changes. A letter more or less does more.
 */
function looksSame(a, b) {
  const header = /^P6\s+(\d+)\s+(\d+)\s+255\s/.exec(a.subarray(0, 40).toString('latin1'));
  const [width, height] = [Number(header[1]), Number(header[2])];
  for (let top = 0; top < height; top += 8)
    for (let left = 0; left < width; left += 8) {
      const change = [0, 0, 0];
      for (let y = top; y < Math.min(top + 8, height); y++)
        for (let x = left; x < Math.min(left + 8, width); x++) for (let c = 0; c < 3; c++) change[c] += a[header[0].length + (y * width + x) * 3 + c] - b[header[0].length + (y * width + x) * 3 + c];
      if (change.some((sum) => Math.abs(sum) / 64 > 24)) return false;
    }
  return true;
}

/**
 * XeLaTeX's PDF writer rounds the place of a letter by what came before in the file, and a figure that
 * went through a PDF of its own (external) is placed by rounded numbers. Everything else must be equal.
 */
const same = (pixels, a, b, rounded) => pixels === 0 || (rounded && pixels > 0 && looksSame(a, b));

function options() {
  const out = { jobs: '8', only: '' };
  const args = process.argv.slice(2);
  for (let i = 0; i < args.length; i += 2) {
    const key = args[i].replace(/^--/, '');
    if (!['out-dir', 'templates', 'only', 'jobs'].includes(key) || args[i + 1] === undefined) {
      console.error('usage: node scripts/tikz-compat.mjs --out-dir <dir> [--templates <dir>] [--only <text>] [--jobs <n>]');
      process.exit(2);
    }
    out[key] = args[i + 1];
  }
  if (!out['out-dir']) {
    console.error('tikz-compat: --out-dir is required');
    process.exit(2);
  }
  return out;
}

const opts = options();
const work = path.resolve(opts['out-dir']);
const templates = opts.templates && path.resolve(opts.templates);
fs.mkdirSync(path.join(work, 'cells'), { recursive: true });

const hash = crypto.createHash('sha256').update(fs.readFileSync(fileURLToPath(import.meta.url)));
const hasMath = {};
for (const [name, spec] of Object.entries(FIGURES)) {
  const dir = path.join(work, 'figs', name);
  const done = spawnSync(process.execPath, [CLI, 'compile', path.join(ROOT, spec), '--out-dir', dir, '--prefix', 'figure', '--tikz'], { encoding: 'utf8' });
  if (!fs.existsSync(path.join(dir, 'figure.tikz'))) throw new Error(`cannot export ${spec}:\n${done.stdout}${done.stderr}`);
  const tikz = fs.readFileSync(path.join(dir, 'figure.tikz'), 'utf8');
  hasMath[name] = /\$/.test(tikz.replace(/^\s*%.*$/gm, ''));
  hash.update(tikz).update(fs.readFileSync(path.join(dir, 'a2f-tikz.sty')));
}
const version = hash.digest('hex');

const engines = ENGINES.filter((e) => !spawnSync(e, ['--version']).error);
const references = {};
for (const engine of engines) {
  const ref = await typeset(path.join(work, 'reference', engine), engine, reference(), { work, alone: Object.keys(FIGURES).length + 1 });
  if (ref.complaints.length || ref.pictures.length !== Object.keys(FIGURES).length + 1) throw new Error(`the figures alone fail under ${engine}: ${ref.complaints.join('; ')}`);
  references[engine] = ref.pictures;
}

const cells = [];
for (const [className, cls] of Object.entries(CLASSES))
  for (const [situationName, situation] of Object.entries(SITUATIONS))
    for (const engine of engines) {
      const id = `${className}-${situationName}-${engine}`;
      if (!id.includes(opts.only) || (cls.template && situation.installedOnly)) continue;
      const texInputs = cls.template ? templates && path.join(templates, className) : undefined;
      if (cls.template && !(texInputs && fs.existsSync(texInputs))) continue;
      cells.push({ id, className, cls, situationName, situation, engine, texInputs });
    }

async function check({ id, className, cls, situationName, situation, engine, texInputs }) {
  const file = path.join(work, 'cells', `${id}.json`);
  if (fs.existsSync(file)) {
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (saved.version === version) return saved;
  }
  const shared = { work, texInputs, shell: situation.shell, pagesAfter: cls.pagesAfter };
  const names = Object.keys(FIGURES);
  const without = await typeset(path.join(work, 'papers', id, 'without'), engine, paper(cls, situation, false), { ...shared, alone: 2 });
  const broken = without.complaints.filter((c) => c.startsWith('!'));
  const result = { version, id, className, situation: situationName, engine };
  if (broken.length) Object.assign(result, { status: 'not applicable', complaints: broken });
  else {
    const withFigures = await typeset(path.join(work, 'papers', id, 'with'), engine, paper(cls, situation, true), { ...shared, alone: names.length + 2 });
    const complaints = withFigures.complaints.filter((c) => !without.complaints.includes(c));
    const figures = Object.fromEntries(names.map((n, i) => [n, differing(withFigures.pictures[i + 2], references[engine][i + 1])]));
    const textPixels = differing(withFigures.pictures[1], without.pictures[1]);
    const ownMath = differing(without.pictures[0], references[engine][0]) !== 0;
    const textSame = same(textPixels, withFigures.pictures[1], without.pictures[1], engine === 'xelatex');
    // Only the look of formulas may follow the paper: the size of the figure stays
    const followsPaper = names.filter((n) => ownMath && hasMath[n] && figures[n] > 0);
    const changed = names.filter((n, i) => !same(figures[n], withFigures.pictures[i + 2], references[engine][i + 1], situation.shell) && !followsPaper.includes(n));
    Object.assign(result, { status: complaints.length || !textSame || changed.length ? 'failed' : 'passed', complaints, textPixels, figures, ownMath, followsPaper, tooWideInPaperFonts: withFigures.tooWide });
  }
  fs.writeFileSync(file, JSON.stringify(result, null, 1));
  return result;
}

const results = [];
const queue = [...cells];
await Promise.all(
  Array.from({ length: Number(opts.jobs) }, async () => {
    for (let cell = queue.shift(); cell; cell = queue.shift()) {
      const r = await check(cell);
      results.push(r);
      if (r.status === 'failed') console.log(`FAILED ${r.id}: text ${r.textPixels}, figures ${JSON.stringify(r.figures)}, ${r.complaints.slice(0, 3).join(' | ').slice(0, 400)}`);
    }
  }),
);
results.sort((a, b) => a.id.localeCompare(b.id));
fs.writeFileSync(path.join(work, 'results.json'), JSON.stringify(results, null, 1));
for (const r of results.filter((x) => x.status === 'not applicable')) console.log(`not applicable ${r.id}: ${r.complaints[0]}`);
const count = (s) => results.filter((r) => r.status === s).length;
console.log(`${results.length} cells: ${count('passed')} passed, ${count('failed')} failed, ${count('not applicable')} not applicable`);
process.exitCode = count('failed') ? 1 : 0;
