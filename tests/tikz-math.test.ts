import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { ConfigurationHandler } from 'mathjax-full/js/input/tex/Configuration.js';
import { MapHandler } from 'mathjax-full/js/input/tex/MapHandler.js';
import '../src/compiler/text-measure.js';
import { MATHJAX_TEX_PACKAGES, typesetMath } from '../src/compiler/math.js';
import { ARGUMENTS } from '../src/export/tikz/math-commands.js';
import { STYLE_FILE, STYLE_SOURCE } from '../src/export/tikz/preamble.js';
import { inlineMath } from '../src/export/tikz/tex.js';
import { hasCommand } from './cli-helpers.js';
import { tempDir } from './tikz-helpers.js';

/**
 * Every command MathJax reads in the compiler's packages, against what the export writes for LaTeX: the
 * table of arguments agrees with MathJax, and each command either typesets in LaTeX or makes its label an
 * image. A package the compiler adds, or a new MathJax, shows here first.
 */

const typeset = (tex: string) => typesetMath(tex, { display: true });
typeset('x');

/** The names MathJax knows, as commands (without the backslash). */
function mathjaxCommands(): string[] {
  const names = new Set<string>();
  for (const pkg of MATHJAX_TEX_PACKAGES) {
    const handler = ConfigurationHandler.get(pkg)?.handler as { macro: string[]; delimiter: string[] } | undefined;
    for (const map of [...(handler?.macro ?? []), ...(handler?.delimiter ?? [])])
      for (const key of (MapHandler.getMap(map) as unknown as { map?: Map<string, unknown> })?.map?.keys() ?? []) {
        const name = key.replace(/^\\/, '');
        if (/^[A-Za-z]+$/.test(name)) names.add(name);
      }
  }
  return [...names].sort();
}

/** Commands that read a delimiter or a length rather than arguments, or only work inside something else. */
const NOT_ARGUMENTS = /^(?:[bB]igg?[lmr]?|left|right|middle|above|abovewithdelims|atopwithdelims|overwithdelims|buildrel|cr|def|let|hdashline|hline|hfil+|hskip|hspace|kern|mkern|mskip|mspace|moveleft|moveright|raise|lower|rule|Rule|Space|leftroot|uproot|limits|nolimits|root|shoveleft|shoveright|begin|end)$/;

describe('the table of MathJax commands', () => {
  it('has as many arguments for each command as MathJax reads', () => {
    const args = ['{x}', '{y}', '{z}', '{w}', '{u}', '{v}'];
    const wrong: string[] = [];
    for (const name of mathjaxCommands()) {
      if (NOT_ARGUMENTS.test(name) || name === 'genfrac' || name === 'skew') continue;
      let n = 0;
      while (n <= 6 && /Missing argument/.test(typeset(`\\${name}${args.slice(0, n).join('')}`)?.error ?? '')) n++;
      if (n !== (ARGUMENTS[name] ?? 0)) wrong.push(`\\${name}: MathJax reads ${n}, the table says ${ARGUMENTS[name] ?? 0}`);
    }
    expect(wrong).toEqual([]);
  });
});

/** The first form of a command MathJax typesets, from a list of common shapes. */
const SHAPES = ['', '{x}', '{x}{y}', '{x}{y}{z}', '(', ' x', '[3]{x}', '{1em}', ' 1em', '{red}{x}', '{red}{blue}{x}', '{(}{)}{0pt}{0}{a}{b}',
  '{\\L}{\\mathcal{L}}\\L', '{\\sq}[1]{#1^2}\\sq{3}', '\\x=y \\x', '{x}{y}{z}{w}', ' 2pt x', '{abc}{x}', '{x}\\x', '( x \\right)'];
const SKIP = new Set(['begin', 'end', 'right', 'middle', 'require', 'cr', 'over', 'atop', 'above', 'choose', 'brack', 'brace', 'overwithdelims', 'atopwithdelims', 'abovewithdelims']);

/** Forms people write, beyond one per command. */
const COMMON = [
  'L_MSE = x_\\hat{a} + y^\\bar{b} + e^\\frac12 + z_\\sqrt{2} + u_\\operatorname{KL}', "x_\\hat{a}'", 'a \\lt b \\gt c',
  '\\newcommand{\\L}{\\mathcal{L}}\\L(\\theta)', '\\newcommand{\\sq}[1]{#1^2}\\sq{3}', '\\renewcommand{\\sq}[2][1]{#1+#2}\\sq{3}', '\\def\\sq#1{#1^2}\\sq{3}',
  '\\mathbb{1}_{x>0} + \\mathbb{k} + \\mathbb{R}^n + \\mathcal{L}_{\\mathrm{MSE}} + \\mathscr{L} + {\\cal L} + {\\frak g} + \\Bbb R',
  '\\colorbox[HTML]{FFEEAA}{a_b}', '\\begin{pmatrix} a \\\\colon \\end{pmatrix} + \\begin{pmatrix} b \\\\boxed{c} \\end{pmatrix}',
  '\\begin{array}{|l|r|} a & b \\\\ \\hline c & d \\end{array}', '\\sum_{\\begin{subarray}{c} i \\\\ j \\end{subarray}} x',
  '\\kern 10pt x \\mkern 3mu y \\hskip 1em z \\mspace{3mu} w \\kern{2pt} v', '\\framebox{x} \\llap{a} \\rlap{b} \\vcenter{c}',
  "x′ y″ z‴", '\\operatorname*{argmax}_x f', '\\sideset{_a^b}{_c^d}\\sum', '\\xrightarrow[below]{above}',
  // Alphabets around commands, spaces, parameters and scripts; switches inside a text; commands after a row break
  '\\mathbb{k}G + \\Bbb kG + \\mathbb{\\Sigma}x + \\mathcal{\\ell}x + \\mathfrak{\\alpha}b + x^\\mathbb{k}y',
  '\\mathcal{\\hat L} + \\mathbb{\\bar x} + \\mathcal{\\vec F} + {\\cal \\hat L} + {\\cal{L}} + {\\cal {A}} + \\mathcal{\\tilde{L}}_{\\mathrm{KL}} + \\mathcal{\\boldsymbol{A}} + \\mathbb{\\sqrt{2}}',
  '\\newcommand{\\bb}[1]{\\mathbb{#1}} \\bb{R}', '\\def\\fr#1{\\mathfrak{#1}}\\fr{g}', '\\newcommand{\\cc}[1]{\\mathcal{#1}}\\cc{L}',
  '\\text{$\\cal A$ B} + \\text{$\\frak g$ and h} + \\text{if $\\cal L$ holds}', '{\\cal A \\rm B}',
  'x^\\mathbb{R1} + x^\\mathbb{ab} + \\mathbb{1x}^2', '\\begin{matrix} a \\\\text{≤} \\\\mbox{α} \\end{matrix}',
  'x_\\max + x_\\notin + x_\\cdots + x^\\alpha',
  '\\mathbb{\\color{red}R} + \\mathcal{\\textcolor{red}{L}} + {\\cal \\color{red} A} + \\mathcal{\\colorbox{red}{x}}',
  '\\mathbb{\\kern 2pt R} + \\mathbb{\\mkern 3mu R} + \\mathbb{\\mspace{3mu}R} + \\mathbb{\\hskip 1em R} + \\mathbb{\\rule{1em}{2pt}} + \\mathcal{\\hspace{1em}L}',
  '\\mathbb{\\begin{matrix} A \\\\ B \\end{matrix}} + \\mathcal{\\begin{aligned} A &= B \\end{aligned}}', '\\cal \\begin{matrix} A & B \\end{matrix}',
  '\\mathcal{\\label{eq} L} + \\mathbb{\\tag{1} R} + \\mathcal{\\eqref{x}} + \\mathcal{\\fbox{ab}} + \\mathcal{\\framebox{x}}',
  '\\cal \\left( A \\right)', '{\\cal \\left( A \\right) B} + \\mathbb{R}\\cal\\left(A\\right)', 'L_\\rm{total} + x_\\bf v + a_\\cal B c',
  '\\newcommand{\\R}{\\mathbb{R}} x^\\R', '\\def\\x{y} a^\\x', '\\let\\foo\\alpha a^\\foo', '\\newcommand{\\tp}{\\top} W^\\tp',
  '\\renewcommand{\\vec}[1]{\\mathbf{#1}} x_\\vec{a}', '\\DeclareMathOperator{\\Tr}{Tr} x_\\Tr', '\\newcommand{\\s}[1]{\\mathscr{#1}}\\s{L}',
];

/** Formulas: one form of each command MathJax knows, as a display line and inside a bold label, and the common ones. */
function forms(): string[] {
  const out = [...COMMON];
  for (const name of mathjaxCommands()) {
    if (SKIP.has(name)) continue;
    const shape = SHAPES.find((s) => typeset(`\\${name}${s}`)?.error === undefined);
    if (shape === undefined) continue;
    out.push(`\\${name}${shape}`);
    if (shape !== '' && !shape.startsWith(' ')) out.push(`a_\\${name}${shape}`);
  }
  return out;
}

const engine = 'pdflatex';
describe.skipIf(!hasCommand('kpsewhich', ['tikz.sty']) || !hasCommand(engine, ['--version']))('every formula MathJax accepts', () => {
  it('typesets in LaTeX, or makes its label an image', { timeout: 300_000 }, () => {
    const pictures: { formula: string; tex: string }[] = [];
    let images = 0;
    for (const formula of forms()) {
      for (const bold of [false, true]) {
        try {
          pictures.push({ formula, tex: inlineMath(formula, bold, !bold).tex });
        } catch {
          images++;
        }
      }
    }
    // The common forms are written, not drawn as images
    for (const formula of COMMON) expect(pictures.some((p) => p.formula === formula), formula).toBe(true);
    const dir = tempDir('tikz-math');
    fs.writeFileSync(path.join(dir, STYLE_FILE), STYLE_SOURCE);
    const failed: string[] = [];
    // TeX gives up after 100 errors in one run, so a few dozen formulas a run
    for (let start = 0; start < pictures.length; start += 60) {
      const batch = pictures.slice(start, start + 60);
      const head = ['\\documentclass{article}', '\\usepackage{a2f-tikz}', '\\begin{document}'];
      const body = batch.map((p, i) => `\\begin{tikzpicture}[a2f figure=0.35, a2f font=carlito, a2f script min=5, a2f min size=7]\\node[a2f text=10, a2f label={f${start + i}/1}{9999}] {${p.tex}};\\end{tikzpicture}\\par`);
      fs.writeFileSync(path.join(dir, 'math.tex'), [...head, ...body, '\\end{document}', ''].join('\n'));
      spawnSync(engine, ['-interaction=nonstopmode', 'math.tex'], { cwd: dir, timeout: 120_000, env: { ...process.env, max_print_line: '1000' } });
      const log = fs.readFileSync(path.join(dir, 'math.log'), 'latin1');
      for (const m of log.matchAll(/^! (.*)\n(?:.*\n){0,12}?l\.(\d+) /gm)) {
        const p = batch[Number(m[2]) - head.length - 1];
        failed.push(`${p?.formula ?? `line ${m[2]}`}: ${m[1]}`);
      }
      if (!log.includes('Output written')) failed.push(`formulas from ${start}: TeX wrote no PDF`);
    }
    expect([...new Set(failed)]).toEqual([]);
    // Most commands are written as LaTeX; the rest become images, with a warning
    expect(images).toBeLessThan(pictures.length / 4);
  });
});
