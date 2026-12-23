import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { STYLE_FILE, STYLE_SOURCE } from '../src/export/tikz/preamble.js';
import { ROOT, hasCommand } from './cli-helpers.js';
import { allSpecPaths, readSpec } from './primitives-helpers.js';
import { row, tempDir, tikzOf } from './tikz-helpers.js';

/** Runs TeX on the exported code. The export itself needs no TeX, so these are skipped without it. */

const hasTex = hasCommand('kpsewhich', ['tikz.sty']);

function typeset(engine: string, dir: string, source: string, style = STYLE_SOURCE): { errors: string[]; log: string } {
  fs.writeFileSync(path.join(dir, STYLE_FILE), style);
  fs.writeFileSync(path.join(dir, `${engine}.tex`), source);
  spawnSync(engine, ['-interaction=nonstopmode', `${engine}.tex`], { cwd: dir, timeout: 280_000, env: { ...process.env, max_print_line: '1000' } });
  const log = fs.readFileSync(path.join(dir, `${engine}.log`), 'latin1');
  return { errors: log.split('\n').filter((l) => /^!|a2f-tikz Warning|Font shape .* undefined/.test(l)), log };
}

// Every engine is listed, installed or not: a test file that defines no tests fails
for (const engine of ['pdflatex', 'lualatex', 'xelatex']) describe.skipIf(!hasTex || !hasCommand(engine, ['--version']))(`the exported code under ${engine}`, () => {
  /** Every example and fixture in one document, laid out in `profile` and typeset as `settings` say. */
  function typesetAll(profile: string | undefined, settings = ''): { errors: string[]; log: string; pages: number } {
    const dir = tempDir('tikz-tex');
    const inputs = allSpecPaths().map((rel, i) => {
      const spec = readSpec(rel) as { meta: Record<string, unknown> };
      const out = tikzOf(profile ? { ...spec, meta: { ...spec.meta, font: profile } } : spec);
      const home = path.join(dir, `f${i}`);
      fs.mkdirSync(path.join(home, 'figure-images'), { recursive: true });
      fs.writeFileSync(path.join(home, 'figure.tikz'), out.tikz);
      for (const image of out.images) fs.writeFileSync(path.join(home, image.path), image.data);
      return `\\typeout{FIGURE ${rel}}\\noindent\\input{f${i}/figure.tikz}\\clearpage`;
    });
    const page = '\\usepackage[paperwidth=60cm,paperheight=150cm,margin=1cm]{geometry}';
    const run = typeset(engine, dir, `\\documentclass{article}${page}\n\\usepackage{a2f-tikz}\n\\begin{document}${settings}\n${inputs.join('\n')}\n\\end{document}\n`);
    return { ...run, pages: inputs.length };
  }
  const pagesOf = (log: string) => Number(/Output written on \S+ \((\d+) pages/.exec(log)?.[1]);

  // A warning of the style file is an error here: it names labels that leave their box
  it.each(['carlito', 'times', 'helvetica'])('compiles every example and fixture in %s, and no label is too wide or made smaller', { timeout: 300_000 }, (profile) => {
    const { errors, log, pages } = typesetAll(profile);
    expect(errors).toEqual([]);
    expect(log).not.toContain('Labels shrunk');
    expect(pagesOf(log)).toBe(pages);
  });

  it('compiles every example and fixture in the fonts of the document', { timeout: 300_000 }, () => {
    const { errors, log, pages } = typesetAll(undefined, '\\atfset{font=document, min size=5}');
    // Only a few labels may stay too wide
    expect(errors.filter((e) => !/Label '[^']+' is/.test(e))).toEqual([]);
    expect(errors.length).toBeLessThan(5);
    expect(pagesOf(log)).toBe(pages);
  });

  describe('a label too wide for its place', () => {
    const figure = (nodes: string, settings = '') => {
      const picture = `\\begin{tikzpicture}[a2f figure=0.13, a2f font=carlito, a2f min size=7]${nodes}\\end{tikzpicture}`;
      const run = typeset(engine, tempDir('tikz-fit'), `\\documentclass{article}\\usepackage{a2f-tikz}\\begin{document}${settings}\\setbox0\\hbox{${picture}}\\typeout{WIDTH \\the\\wd0}\\end{document}`);
      return { ...run, log: run.log.replace(/\n\(a2f-tikz\)\s*/g, ' '), widthBp: Number(/WIDTH ([\d.]+)pt/.exec(run.log)![1]) / 1.00375 };
    };
    const node = (id: string, size: number, room: number, text = 'Causal encoder') => `\\node[a2f text=${size}, a2f label={${id}}{${room}}] at (0,0) {${text}};`;

    it('is made smaller, and the log says so', () => {
      const { errors, log, widthBp } = figure(node('enc/1', 12, 60));
      expect(errors).toEqual([]);
      expect(log).toMatch(/Labels shrunk: 1, smallest scale \d\d%, still too wide: 0/);
      expect(widthBp).toBeGreaterThan(57);
      expect(widthBp).toBeLessThan(60);
    });

    it('stops at the smallest size allowed, and is named', () => {
      const { errors, log } = figure(node('enc/1', 8, 20));
      expect(errors).toHaveLength(1);
      expect(log).toMatch(/Label 'enc\/1' is [\d.]+bp too wide for its place/);
      expect(figure(node('enc/1', 8, 20), '\\atfset{min size=3}').errors).toEqual([]);
      expect(figure(node('enc/1', 8, 20), '\\atfset{min size=3bp}').errors).toEqual([]);
      expect(figure(node('enc/1', 8, 20), '\\atfset{min size=3, min size=}').errors).toHaveLength(1);
    });

    it('is left alone on request', () => {
      const full = figure(node('enc/1', 12, 500)).widthBp;
      expect(figure(node('enc/1', 12, 60), '\\atfset{overflow=warn}')).toMatchObject({ widthBp: full, errors: [expect.any(String)] });
      expect(figure(node('enc/1', 12, 60), '\\atfset{overflow=off}')).toMatchObject({ widthBp: full, errors: [] });
    });

    it('shrinks as a whole: the other lines keep the size of the widest', () => {
      const short = (room: number, text: string) => figure(`\\atflines{${node('a/1', 12, room, text)}\\node[a2f text=12, a2f label={a/2}{500}] at (0,300) {Short line of text, but long};}`).widthBp;
      expect(short(40, 'Causal encoder')).toBeLessThan(short(500, 'Causal encoder') * 0.8);
    });
  });

  describe('a label the document rewrites', () => {
    /** The text of the pages after two runs, and what TeX complained about. */
    const paper = (figure: string, body: string, preamble = '') => {
      const dir = tempDir('tikz-text');
      fs.writeFileSync(path.join(dir, 'figure.tikz'), figure);
      const source = `\\documentclass{article}${preamble}\\usepackage{a2f-tikz}\\begin{document}\\section{One}\\section{Two}\\label{sec:two}${body}\\end{document}`;
      typeset(engine, dir, source);
      const run = typeset(engine, dir, source);
      const read = (args: string[], tool = 'pdftotext') => spawnSync(tool, args, { cwd: dir, encoding: 'utf8' }).stdout ?? '';
      return { ...run, text: hasCommand('pdftotext', ['-v']) ? read(['-layout', `${engine}.pdf`, '-']).replace(/\s+/g, ' ') : null, targets: read(['-dests', `${engine}.pdf`], 'pdfinfo') };
    };
    const { tikz } = tikzOf(row({ id: 'enc', kind: 'module', label: 'Causal video encoder with memory', sublabel: 'old words' }, { id: 'dec.b', kind: 'module', label: 'Decoder $\\ref{sec:two}$' }));

    it('says what the document says, with its references, in the group where it is told', () => {
      const { errors, text } = paper(tikz, '{\\atfrelabel{enc/1.1}{New \\S\\ref{sec:two}}\\atfrelabel{enc/2}{5\\% --- ok}\\input{figure.tikz}}\\clearpage\\input{figure.tikz}');
      expect(errors).toEqual([]);
      if (text === null) return;
      expect(text).toContain('New §2');
      expect(text).toContain('5% — ok');
      expect(text).toContain('Decoder 2');
      expect(text.match(/old words/g)).toHaveLength(1);
    });

    it('is reported when no figure after it uses it, even if one before did', () => {
      const { errors } = paper(tikz, '\\atfrelabel{enc/1.1}{A}\\input{figure.tikz}\\atfrelabel{enc/1.1}{B}');
      expect(errors).toEqual([expect.stringContaining('\\atfrelabel{enc/1.1} changed nothing')]);
    });

    it.skipIf(!hasCommand('kpsewhich', ['beamer.cls']))('is not reported in a beamer frame whose figure shows on one slide of several', () => {
      const dir = tempDir('tikz-beamer');
      fs.writeFileSync(path.join(dir, 'figure.tikz'), tikz);
      const { errors, log } = typeset(engine, dir, '\\documentclass{beamer}\\usepackage{a2f-tikz}\\begin{document}\\begin{frame}\\atfrelabel{enc/1.1}{Slide}\\only<1>{\\resizebox{!}{0.5\\textheight}{\\input{figure.tikz}}}\\only<2>{text}\\end{frame}\\end{document}');
      expect(log).not.toMatch(/^!/m);
      expect(errors.filter((e) => e.includes('changed nothing'))).toEqual([]);
    });

    it('is checked for its width, and a name no figure has is reported', () => {
      const { errors } = paper(tikz, '\\atfrelabel{dec.b/1}{A text that is far too long for its box}\\atfrelabel{dec/9}{x}\\input{figure.tikz}');
      expect(errors).toHaveLength(2);
      expect(errors[0]).toContain("Label 'dec.b/1' is");
      expect(errors[1]).toContain('\\atfrelabel{dec/9}');
    });

    it.skipIf(!hasCommand('kpsewhich', ['hyperref.sty']))('can be linked to by its block', () => {
      // By the ids of the spec, which TikZ's own node names cannot hold
      const linked = tikzOf(row({ id: 'enc', kind: 'module', label: 'Encoder' }, { id: 'dec.b', kind: 'module', label: 'Decoder' }, { id: 'head_2-b', kind: 'module', label: 'Head' })).tikz;
      const { errors, targets, log } = paper(linked, '\\atfset{targets=fig}\\hyperlink{fig:enc}{the encoder}, \\hyperlink{fig:dec.b}{the decoder}, \\hyperlink{fig:head_2-b}{the head}\\input{figure.tikz}', '\\usepackage{hyperref}');
      expect(errors).toEqual([]);
      expect(log).not.toMatch(/referenced but does not exist|unreferenced destination|Missing character/);
      if (targets) for (const name of ['fig:enc', 'fig:dec.b', 'fig:head_2-b']) expect(targets).toContain(`"${name}"`);
    });
  });

  it.skipIf(!hasCommand('kpsewhich', ['hyperref.sty']))('compiles the sample paper of the guide with the example it uses', () => {
    const guide = fs.readFileSync(path.join(ROOT, 'docs/charts-and-exports.md'), 'utf-8');
    const source = /```latex\n(\\documentclass[\s\S]*?)```/.exec(guide)![1];
    const dir = tempDir('tikz-guide');
    fs.mkdirSync(path.join(dir, 'figures'));
    fs.writeFileSync(path.join(dir, 'figures/figure.tikz'), tikzOf(readSpec('examples/video-world-model.spec.json')).tikz);
    typeset(engine, dir, source);
    const { errors, log } = typeset(engine, dir, source);
    expect(errors).toEqual([]);
    expect(log).not.toMatch(/undefined references|LaTeX Warning: (?:Reference|Hyper)|does not exist|has been referenced/);
  });

  it.skipIf(!hasCommand('pdftocairo', ['-v']))('takes colors and line styles from the document, for one figure or all', () => {
    const spec = { ...row({ id: 'enc', kind: 'module', label: 'A', role: 'primary' }, { id: 'dec', kind: 'module', label: 'B', role: 'primary' }) };
    const { tikz } = tikzOf(spec);
    const legend = tikzOf({ ...spec, legend: [{ label: 'Block', role: 'primary' }, { label: 'Flow', edgeKind: 'flow' }] }).tikz;
    const solid = tikzOf(row({ id: 'm', kind: 'module', label: 'S', emphasis: 'solid' }, { id: 'n', kind: 'module', label: 'N' })).tikz;
    const look = (changes: string, preamble = '') => {
      const dir = tempDir('tikz-look');
      fs.writeFileSync(path.join(dir, 'figure.tikz'), tikz);
      fs.writeFileSync(path.join(dir, 'legend.tikz'), legend);
      fs.writeFileSync(path.join(dir, 'solid.tikz'), solid);
      const run = typeset(engine, dir, `\\documentclass{article}${preamble}\\usepackage{a2f-tikz}\\begin{document}${changes}\\end{document}`);
      // Older poppler (22.02) writes paint as style="stroke-width:3;stroke:rgb(0%,0%,0%)", newer as attributes
      const svg = spawnSync('pdftocairo', ['-svg', `${engine}.pdf`, '-'], { cwd: dir, encoding: 'utf8' })
        .stdout.replace(/style="([^"]*)"/g, (_, css: string) => css.split(';').filter(Boolean).map((d) => d.replace(/^\s*([\w-]+)\s*:\s*(.*?)\s*$/, '$1="$2"')).join(' '))
        .replace(/rgb\(([^)]*)\)/g, (_, v: string) => `rgb(${v.split(',').map((x) => x.trim()).join(', ')})`)
        .replace(/stroke-width="([\d.]+)"/g, (_, w) => `stroke-width="${Math.round(w * 100) / 100}"`);
      const count = (what: string) => svg.split(what).length - 1;
      // 3bp and 4bp lines, dashes, and pure red and green
      return { errors: run.errors, wide: count('stroke-width="3"'), wider: count('stroke-width="4"'), dashed: count('stroke-dasharray'), red: count('rgb(100%, 0%, 0%)'), green: count('rgb(0%, 100%, 0%)'), shaded: count('<linearGradient') };
    };
    const plain = look('\\input{figure.tikz}');
    expect(plain).toEqual({ errors: [], wide: 0, wider: 0, dashed: 0, red: 0, green: 0, shaded: 2 });
    const input = '\\input{figure.tikz}';
    // The kind first, then the name; only inside the group
    expect(look(`{\\atfrestyle{every block}{line width=3bp}\\atfrestyle{enc}{line width=4bp, dash pattern=on 2bp off 1bp}${input}}${input}`)).toMatchObject({ errors: [], wide: 1, wider: 1, dashed: 1 });
    expect(look(`\\atfrestyle{e}{draw={rgb,1:red,1}}${input}`)).toMatchObject({ errors: [], red: 2 }); // the arrow and its head
    expect(look(`\\atfrestyle{enc}{fill={rgb,1:green,1}}${input}`)).toMatchObject({ errors: [], green: 1 }); // in place of the gradient
    expect(look(`\\atfrecolor{a2fEdgeDefault}{red}${input}`)).toMatchObject({ errors: [], red: 2 });
    // The text has a name of its own, though it is black as well: here the title, no arrow
    expect(look(`\\atfrecolor{a2fInk}{red}${input}`)).toMatchObject({ errors: [], red: 1 });
    // shade=none leaves a block empty also when it is filled with one color: only the other one is green
    expect(look(`\\atfrestyle{every block}{fill={rgb,1:green,1}}\\atfrestyle{enc}{shade=none}${input}`)).toMatchObject({ errors: [], green: 1 });
    // and so does fill=none, also on a gradient
    expect(look(`\\atfrestyle{every block}{fill=none}\\input{legend.tikz}`)).toMatchObject({ errors: [], shaded: 0 });
    expect(look(`\\atfrestyle{enc}{fill=none}\\input{figure.tikz}`)).toMatchObject({ errors: [], shaded: 1 });
    // A legend entry changes when all it stands for does: here the only arrow, but one of two blocks
    const withLegend = `\\input{legend.tikz}`;
    expect(look(`\\atfrestyle{e}{line width=3bp}\\atfrestyle{enc}{line width=4bp}${withLegend}`)).toMatchObject({ errors: [], wide: 2, wider: 1 });
    expect(look(`\\atfrestyle{dec}{line width=4bp}\\atfrestyle{enc}{line width=4bp}${withLegend}`)).toMatchObject({ errors: [], wider: 3 });
    expect(look(`\\atfrestyle{every module}{line width=3bp}\\atfrestyle{legend/1}{line width=4bp}${withLegend}`)).toMatchObject({ errors: [], wide: 2, wider: 1 });
    // ... and not when one of them has a restyle of its own: the sample would match only some of them
    expect(look(`\\atfrestyle{every module}{line width=3bp}\\atfrestyle{enc}{line width=4bp}${withLegend}`)).toMatchObject({ errors: [], wide: 1, wider: 1 });
    // A block drawn without an outline is restyled by its name and its kind
    expect(look('\\atfrestyle{m}{draw={rgb,1:red,1}}\\input{solid.tikz}')).toMatchObject({ errors: [], red: 1 });
    expect(look('\\atfrestyle{every module}{draw={rgb,1:green,1}}\\input{solid.tikz}')).toMatchObject({ errors: [], green: 2 });
    for (const language of ['turkish', 'french']) {
      if (!hasCommand('kpsewhich', [`${language}.ldf`])) continue;
      expect(look(`\\atfrestyle{e}{draw=red!100!black}\\atfrestyle{every block}{line width=3bp}${input}`, `\\usepackage[T1]{fontenc}\\usepackage[${language}]{babel}`)).toMatchObject({ errors: [], red: 2, wide: 2 });
    }
    expect(look(`\\atfrestyle{every panel}{dashed}\\atfrecolor{a2fNope}{red}${input}`).errors).toHaveLength(2);
  });

  it('prints every character when the fonts of the figure are not installed', () => {
    const dir = tempDir('tikz-nofont');
    const { tikz } = tikzOf(row({ id: 'n', kind: 'module', label: 'a<b> | "q" «x»' }, { id: 'm', kind: 'module', label: 'plain' }));
    fs.writeFileSync(path.join(dir, 'figure.tikz'), tikz);
    const absent = STYLE_SOURCE.replaceAll('Crlt-TLF', 'NoSuchFont').replaceAll('Carlito-Regular.ttf', 'NoSuchFont.ttf');
    const { errors, log } = typeset(engine, dir, '\\documentclass{article}\\usepackage{a2f-tikz}\\begin{document}\\input{figure.tikz}\\end{document}', absent);
    expect(log).not.toMatch(/^!|Missing character/m);
    expect(errors.length).toBeGreaterThan(0); // the warning that names the font
  });

  it.skipIf(!hasCommand('pdftoppm', ['-v']))('keeps the settings of the paper for every picture out of the figure', () => {
    const boxed = row({ id: 'a', kind: 'module', label: '$\\colorbox{yellow}{x} \\fcolorbox{red}{yellow}{y} \\fbox{z}$' }, { id: 'b', kind: 'module', label: 'B' });
    const tikz = tikzOf(readSpec('examples/video-world-model.spec.json')).tikz + tikzOf(boxed).tikz;
    const page = (settings: string) => {
      const dir = tempDir('tikz-picture');
      fs.writeFileSync(path.join(dir, 'figure.tikz'), tikz);
      const { errors } = typeset(engine, dir, `\\documentclass{article}\\usepackage{tikz}${settings}\\usepackage{a2f-tikz}\\pagestyle{empty}\\begin{document}\\noindent\\resizebox{\\textwidth}{!}{\\input{figure.tikz}}\\end{document}`);
      expect(errors).toEqual([]);
      return spawnSync('pdftoppm', ['-r', '60', '-gray', `${engine}.pdf`], { cwd: dir, maxBuffer: 1 << 26 }).stdout as Buffer;
    };
    const paper = '\\setlength\\fboxsep{8pt}\\setlength\\fboxrule{2pt}\\tikzset{every scope/.style={transparency group}, every picture/.style={transform canvas={scale=1.5}, text opacity=0.3, dashed, opacity=0.4, double, line cap=round, thick, text width=3cm, align=center, minimum size=1cm, rounded corners, shorten >=3pt, shorten <=3pt}, every text node part/.style={font=\\Huge}}';
    expect(page(paper).equals(page(''))).toBe(true);
  });

  it('draws a picture or box of the paper inside a label as the paper would', () => {
    const dir = tempDir('tikz-nested');
    fs.writeFileSync(path.join(dir, 'figure.tikz'), tikzOf(row({ id: 'enc', kind: 'module', label: 'Encoder' }, { id: 'dec', kind: 'module', label: 'Decoder' })).tikz);
    const square = (tag: string) => `\\setbox0\\hbox{\\tikz\\draw (0,0) rectangle (0.3,0.3);}\\typeout{${tag} \\the\\wd0}`;
    const { log } = typeset(engine, dir, `\\documentclass{article}\\usepackage{a2f-tikz}\\begin{document}${square('BODY')}\\atfset{overflow=off}\\fboxsep=1.5pt \\atfrelabel{enc/1}{${square('LABEL')}\\typeout{SEP \\the\\fboxsep}E}\\input{figure.tikz}\\end{document}`);
    // and its boxes as the paper sets them
    expect(log).toContain('SEP 1.5pt');
    const [body, label] = ['BODY', 'LABEL'].map((t) => new RegExp(`${t} ([\\d.]+)pt`).exec(log)?.[1]);
    expect(label).toBeDefined();
    expect(label).toBe(body);
  });

  it.skipIf(!hasCommand('pdftoppm', ['-v']))('draws the frame of a box one sees through in its own color', () => {
    const dir = tempDir('tikz-frame');
    const box = '\\atfclearframebox{{red}}{1}{0.25}{[HTML]{0000FF}}{\\textcolor{white}{x}}';
    const { errors } = typeset(engine, dir, `\\documentclass{article}\\usepackage{a2f-tikz}\\pagestyle{empty}\\begin{document}\\fboxrule=2pt ${box} \\tikz\\node{$${box}$};\\end{document}`);
    expect(errors).toEqual([]);
    const ppm = spawnSync('pdftoppm', ['-r', '72', `${engine}.pdf`], { cwd: dir, maxBuffer: 1 << 26 }).stdout as Buffer;
    const start = ppm.indexOf('255\n') + 4;
    let red = 0;
    let black = 0;
    for (let i = start; i + 2 < ppm.length; i += 3) {
      if (ppm[i] > 200 && ppm[i + 1] < 80 && ppm[i + 2] < 80) red++;
      if (ppm[i] < 60 && ppm[i + 1] < 60 && ppm[i + 2] < 60) black++;
    }
    expect(red).toBeGreaterThan(40);
    expect(black).toBe(0);
  });

  it.skipIf(!hasCommand('pdftotext', ['-v']))('takes a # in the text of a change', () => {
    const dir = tempDir('tikz-hash');
    fs.writeFileSync(path.join(dir, 'figure.tikz'), tikzOf(row({ id: 'enc', kind: 'module', label: 'Encoder' })).tikz);
    const { errors } = typeset(engine, dir, '\\documentclass{article}\\usepackage{a2f-tikz}\\begin{document}\\atfrelabel{enc/1}{\\def\\x#1{[#1]}\\x{ok}}\\input{figure.tikz}\\end{document}');
    expect(errors).toEqual([]);
    expect(spawnSync('pdftotext', [`${engine}.pdf`, '-'], { cwd: dir, encoding: 'utf8' }).stdout).toContain('[ok]');
  });

  it.skipIf(!hasCommand('pdftoppm', ['-v']))('sees through colors as the SVG does: an even frame, and the opacity of the label after a color', () => {
    const dir = tempDir('tikz-alpha');
    const frame = '\\atfclearframebox{[HTML]{0000FF}}{0.5}{0.25}{[HTML]{00FF00}}{fr}';
    const squares = '\\rule{1cm}{1cm}\\atftextcolor{0.8}{{black}}{\\rule{1cm}{1cm}}\\rule{1cm}{1cm}';
    const { errors } = typeset(engine, dir, `\\documentclass{article}\\usepackage{a2f-tikz}\\pagestyle{empty}\\begin{document}\\begin{tikzpicture}[a2f figure=0.13]\\node[a2f text=60] at (0,0) {$${frame}$}; \\node[a2f text=60, text=black, text opacity=0.3] at (0,200) {$${squares}$};\\end{tikzpicture}\\end{document}`);
    expect(errors).toEqual([]);
    const ppm = spawnSync('pdftoppm', ['-r', '100', `${engine}.pdf`], { cwd: dir, maxBuffer: 1 << 26 }).stdout as Buffer;
    const [w, h] = ppm.toString('latin1', 0, 30).split(/\s+/).slice(1, 3).map(Number);
    const start = ppm.indexOf('255\n') + 4;
    const at = (x: number, y: number) => [...ppm.subarray(start + 3 * (y * w + x), start + 3 * (y * w + x) + 3)];
    const runs = (cells: number[][]) => cells.map((c) => c.join(',')).filter((c, i, all) => c !== all[i - 1]);
    const ink = (x: number, y: number) => at(x, y).some((v) => v < 250);
    // Down the left rule of the frame: one color all the way, no darker corners
    const blue: [number, number][] = [];
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (at(x, y)[2] > 200 && at(x, y)[0] < 140) blue.push([x, y]);
    const left = Math.min(...blue.map(([x]) => x)) + 1;
    const top = Math.min(...blue.map(([, y]) => y));
    expect(runs(Array.from({ length: h - top }, (_, k) => at(left, top + k))).filter((c) => c !== '255,255,255')).toHaveLength(1);
    // The three squares: the label's 0.3, the color's 0.8, the label's 0.3 again
    const rows = Array.from({ length: h }, (_, y) => y).filter((y) => y > top + 50 && Array.from({ length: w }, (_, x) => x).some((x) => ink(x, y) && at(x, y)[0] === at(x, y)[2]));
    const mid = rows[Math.floor(rows.length / 2)];
    const greys = runs(Array.from({ length: w }, (_, x) => at(x, mid))).filter((c) => c !== '255,255,255');
    expect(greys).toHaveLength(3);
    expect(greys[0]).toBe(greys[2]);
    expect(greys[0]).not.toBe(greys[1]);
  });

  it('leaves the fonts of the document as they were', () => {
    const { tikz } = tikzOf(readSpec('examples/video-world-model.spec.json'));
    const dir = tempDir('tikz-host');
    fs.writeFileSync(path.join(dir, 'figure.tikz'), tikz);
    // At the sizes of the figure's labels too: LuaTeX keeps the spacing of a math font from when it was set up
    const fontSizes = ['\\small', '\\normalsize', '\\fontsize{7.03}{8}\\selectfont', '\\fontsize{10.04}{12}\\selectfont', '\\fontsize{5}{6}\\selectfont'];
    const probe = (k: string) => `\\setbox0\\hbox{${fontSizes.map((z) => `{${z} Text \\textbf{bold} \\textsf{sans} \\texttt{code} $x_{i_j} + \\frac{a}{b}$ \\ldots\\,a: b}`).join(' ')}}\\typeout{PROBE ${k} \\the\\wd0 \\the\\ht0}`;
    const body = ['exported', 'document'].map((f) => `{\\atfset{font=${f}}\\input{figure.tikz}}${probe(f)}`).join('');
    // Against a document with no figure: a document whose first formula comes after a figure sets up its
    // math fonts only then, and LuaTeX copies what is in force at that moment into them
    const alone = typeset(engine, dir, `\\documentclass{article}\\usepackage{a2f-tikz}\\begin{document}${probe('alone')}\\end{document}`);
    const { log } = typeset(engine, dir, `\\documentclass{article}\\usepackage{a2f-tikz}\\begin{document}${body}\\end{document}`);
    const sizes = [...(alone.log + log).matchAll(/PROBE \w+ (.*)/g)].map((m) => m[1]);
    expect(sizes).toHaveLength(3);
    expect(new Set(sizes).size).toBe(1);
  });

  it('spaces formulas as the figure was laid out, whatever the document does', () => {
    // IEEEtran has no \lineskip; theses are double-spaced; others tighten their own formulas
    const changes = '\\linespread{2}\\selectfont\\lineskip=0pt\\lineskiplimit=-5pt\\def\\arraystretch{2}\\arraycolsep=1pt\\thinmuskip=0mu\\medmuskip=0mu\\thickmuskip=0mu\\nulldelimiterspace=5pt\\delimitershortfall=0pt\\delimiterfactor=1000\\scriptspace=3pt\\mathsurround=2pt\\everymath{\\displaystyle}';
    const formula = '$\\begin{aligned} u_t &= \\left(\\frac{a}{b}\\right)\\, v \\\\[0.4em] x &= \\begin{matrix} a & b \\\\ c & d \\end{matrix} \\end{aligned}$ $\\frac{a}{b}$';
    const size = (before: string, font: string) => `{${before}\\atfset{font=${font}}\\sbox0{\\tikz[a2f figure=0.13, a2f font=carlito]\\node[a2f text=8]{${formula}};}\\typeout{SIZE \\the\\wd0 \\the\\ht0 \\the\\dp0}}`;
    for (const font of ['exported', 'document']) {
      const { log, errors } = typeset(engine, tempDir('tikz-spacing'), `\\documentclass{article}\\usepackage{a2f-tikz}\\begin{document}${size('', font)}${size(changes, font)}\\end{document}`);
      expect(errors).toEqual([]);
      const sizes = [...log.matchAll(/SIZE (.*)/g)].map((m) => m[1]);
      expect(sizes).toHaveLength(2);
      expect(sizes[1]).toBe(sizes[0]);
    }
  });

  it('prints dashes and quotes in a document that asks for an 8-bit font, under every engine', () => {
    // As the NeurIPS template does: in LuaLaTeX and XeLaTeX such a font has no character U+2013
    const { tikz } = tikzOf(row({ id: 'n', kind: 'module', label: 'a – b — “c” ‘d’ … ł ő é' }, { id: 'm', kind: 'module', label: 'plain' }));
    const dir = tempDir('tikz-t1');
    fs.writeFileSync(path.join(dir, 'figure.tikz'), tikz);
    const { log, errors } = typeset(engine, dir, '\\documentclass{article}\\usepackage[T1]{fontenc}\\renewcommand\\rmdefault{ptm}\\usepackage{a2f-tikz}\\begin{document}\\atfset{font=document, overflow=warn}\\input{figure.tikz}\\end{document}');
    // A letter that prints the code behind it would be too wide for its label
    expect(errors).toEqual([]);
    expect(log).not.toContain('Missing character');
  });

  it("keeps the document's TikZ settings and input encoding out of the figure, and reads the document's texts as it wrote them", () => {
    const dir = tempDir('tikz-settings');
    fs.writeFileSync(path.join(dir, 'figure.tikz'), tikzOf(readSpec('examples/agent2figure-pipeline.spec.json')).tikz);
    const size = (k: string) => `\\sbox0{\\input{figure.tikz}}\\typeout{SIZE ${k} \\the\\wd0 \\the\\ht0}`;
    const settings = '\\tikzset{font=\\sffamily\\small, every path/.style={draw=red, line width=2pt}, every scope/.style={scale=2}, every rectangle node/.style={draw}}';
    // A paper in Latin-1 (pdfLaTeX only: the other engines read UTF-8), whose own text has an accent
    const latin1 = engine === 'pdflatex' ? '\\usepackage[latin1]{inputenc}' : '';
    fs.writeFileSync(path.join(dir, 'body.tex'), Buffer.from(`${size('plain')}{${settings}${size('changed')}}\\atfrelabel{compiled_check/2}{Résumé}\\input{figure.tikz}\n`, latin1 ? 'latin1' : 'utf8'));
    const { errors, log } = typeset(engine, dir, `\\documentclass{article}\\usepackage[T1]{fontenc}${latin1}\\usepackage{a2f-tikz}\\begin{document}\\atfset{overflow=warn}\\input{body.tex}\\end{document}`);
    expect(errors).toEqual([]);
    const sizes = [...log.matchAll(/SIZE \w+ (.*)/g)].map((m) => m[1]);
    expect(sizes).toHaveLength(2);
    expect(sizes[1]).toBe(sizes[0]);
    if (hasCommand('pdftotext', ['-v'])) {
      const text = spawnSync('pdftotext', [`${engine}.pdf`, '-'], { cwd: dir, encoding: 'utf8' }).stdout;
      expect(text).toContain('Résumé');
      expect(text).toContain('§');
    }
  });

  it('keeps an arrowhead over its line when the document makes the line wider', () => {
    const height = (width: string, change = '') => `{${change}\\sbox0{\\tikz[a2f figure=0.133333, a2f font=carlito]\\draw[line width=${width}, -{a2f}, a2f edge={flow}{e}] (0,0) -- (100,0);}\\typeout{HEIGHT \\the\\dimexpr\\ht0+\\dp0\\relax}}`;
    const { errors, log } = typeset(engine, tempDir('tikz-tip'), `\\documentclass{article}\\usepackage{a2f-tikz}\\begin{document}${height('0.76bp')}${height('0.87bp')}${height('0.76bp', '\\atfrestyle{e}{line width=3bp}')}\\end{document}`);
    expect(errors).toEqual([]);
    const [exported, ownWider, wide] = [...log.matchAll(/HEIGHT ([\d.]+)pt/g)].map((m) => Number(m[1]));
    // The figure's own size: 2 x 2.89 units of 0.1333 mm, also on its own lines a little over 2 units
    expect(exported).toBeCloseTo((2 * 2.89 * 0.133333 * 72.27) / 25.4, 1);
    expect(ownWider).toBe(exported);
    expect(wide).toBeGreaterThan(2 * 3);
  });

  it('typesets formulas that MathJax accepts and LaTeX reads otherwise', () => {
    const labels = [
      '$x_{\\text{train_set}}$', 'Acc $\\text{(in %)}$', '$\\text{a^b & c#d}$', '$\\texttt{max_len}$', '$\\color {navy} x \\fcolorbox{navy}{gold}{y}$',
      '$\\textcolor{ #00f }{z} \\colorbox{nocolor}{w}$', '$\\DeclareMathOperator{\\Tr}{Tr} \\Tr A$', '$\\displaylines{a \\\\ b}$',
      '$\\fbox{f_1} \\colorbox{yellow}{50%} \\fcolorbox{red}{yellow}{f_2} \\textup{f_3}$', '$\\color{rgb(0%,0%,100%)}{u} \\color{hsl(240,100%,50%)}{v}$',
      '$\\text{C:\\Users\\bob} \\texttt{\\n and \\t} \\text{use \\alpha here}$', '$\\DeclareMathOperator{\\Rk}{\\mathrm{Rk}} \\Rk B$',
      '$\\fcolorbox{navy}{yellow}{g} \\fcolorbox{navy}{nocolor}{h}$', '$\\text{for \\(x_1\\) only}$', 'a``b c`d', "$\\text{`q' --r}$",
      '$\\color{ForestGreen}{k} \\color{#0000ff80}{l} \\textcolor{rgba(0,0,255,0.5)}{m} n$', '$\\colorbox{rgba(255,0,0,0.25)}{o_1} \\fcolorbox{red}{rgba(255,0,0,0.25)}{p_2} s$',
      '$\\colorbox{rgba(255,0,0,0.5)}{t ± u} \\text{\\(\\text{v ± w}\\)}$', '$\\boxed{x^2} y$',
    ];
    const lines = ['\\begin{split} a &= b \\\\ &= c \\end{split}', '\\begin{flalign*} a &= b \\end{flalign*}', 'L = a % weight\n + b', '\\begin{align} \\DeclareMathOperator{\\Ls}{Ls} a &= \\Ls(x) \\\\ b &= \\Ls(y) \\end{align}'];
    const { tikz } = tikzOf(row(...labels.map((label, i) => ({ id: `m${i}`, kind: 'module', label })), { id: 'eq', kind: 'equation', title: 'Objective', lines }));
    const dir = tempDir('tikz-formulas');
    fs.writeFileSync(path.join(dir, 'figure.tikz'), tikz);
    const { log } = typeset(engine, dir, '\\documentclass{article}\\usepackage{a2f-tikz}\\begin{document}\\atfset{overflow=warn}\\input{figure.tikz}\\end{document}');
    expect(log.split('\n').filter((l) => l.startsWith('!'))).toEqual([]);
    expect(fs.existsSync(path.join(dir, `${engine}.pdf`))).toBe(true);
    if (hasCommand('pdftotext', ['-v'])) {
      const text = spawnSync('pdftotext', [`${engine}.pdf`, '-'], { cwd: dir, encoding: 'utf8' }).stdout.replace(/\s+/g, ' ');
      for (const shown of ['train_set', '(in %)', 'max_len', 'f_1', '50%', 'f_2', 'f_3', 'klmn', 'o_1', 'p_2 s', 't±u', 'v±w', 'C:\\Users\\bob', '\\n and \\t', 'use \\alpha here', 'for x', ' only', '--r']) expect(text).toContain(shown);
      expect(text).not.toContain('x_1');
      // Backticks stay backticks, as MathJax and the figure's fonts draw them
      expect(text).not.toMatch(/[‘’“”–]/);
    }
  });

  it('sizes the scripts of a figure by its own minimum, whatever figure came before', () => {
    const label = (min: number) => `\\sbox0{\\tikz[a2f figure=0.13, a2f font=carlito, a2f script min=${min}]\\node[a2f text=6]{$x_{a_b}$};}\\typeout{WIDTH \\the\\wd0}`;
    const { log, errors } = typeset(engine, tempDir('tikz-scripts'), `\\documentclass{article}\\usepackage{a2f-tikz}\\begin{document}${[3, 6, 3].map(label).join('')}\\end{document}`);
    expect(errors).toEqual([]);
    const [a, b, c] = [...log.matchAll(/WIDTH ([\d.]+)pt/g)].map((m) => Number(m[1]));
    expect(b).toBeGreaterThan(a);
    expect(c).toBe(a);
  });
});
