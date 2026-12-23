import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { PNG } from 'pngjs';
import { TIKZ_STYLE_FILE, compileFigureSpec, exportTikz } from '../src/index.js';
import { runCompileJob } from '../src/jobs.js';
import { parsePath, pathBounds, tikzPath } from '../src/export/tikz/paths.js';
import { roomOf } from '../src/export/tikz/room.js';
import { inlineMath, mathSource, num } from '../src/export/tikz/tex.js';
import { escapeTexText } from '../src/export/tikz/unicode.js';
import { ROOT } from './cli-helpers.js';
import { row, svgUri, tempDir, tikzOf } from './tikz-helpers.js';

const module = (id: string, label: string, more = {}) => ({ id, kind: 'module', label, ...more });
const symbol = (inner: string) => row({ id: 's', kind: 'symbol', label: 'Art', src: svgUri(inner) });
const line = (tikz: string, text: string) => tikz.split('\n').find((l) => l.includes(text)) ?? '';

describe('exportTikz', () => {
  const photo = `data:image/png;base64,${PNG.sync.write(new PNG({ width: 4, height: 3 })).toString('base64')}`;

  it('turns a compiled figure into the files to write, named after a prefix', () => {
    const compiled = compileFigureSpec(row(module('a', 'A'), { id: 'p', kind: 'asset', src: photo, label: 'P' }), { interchange: true });
    if (!compiled.ok) throw new Error(compiled.validation.errors.join('; '));
    const out = exportTikz(compiled, { prefix: 'arch' });
    expect(out.standalone).toContain('\\input{arch.tikz}');
    expect(out.images.map((i) => i.path)).toEqual(['arch-images/p.png']);
    expect(out.tikz).toContain('arch-images/p');
    expect(out.style).toContain(`\\ProvidesPackage{${TIKZ_STYLE_FILE.replace('.sty', '')}}`);
    expect(exportTikz(compiled).standalone).toContain('\\input{figure.tikz}');
  });

  it('says what is missing for a figure compiled without the drawing it reads', () => {
    const compiled = compileFigureSpec(row(module('a', 'A')));
    if (!compiled.ok) throw new Error(compiled.validation.errors.join('; '));
    expect(() => exportTikz(compiled)).toThrow(/interchange: true/);
  });
});

describe('TikZ paths', () => {
  it('keeps lines, curves and relative commands', () => {
    expect(tikzPath(parsePath('M1 2 l3 0 v4 H1 z'))).toBe('(1,2) -- (4,2) -- (4,6) -- (1,6) -- cycle');
    expect(tikzPath(parsePath('M0 0 C1 1 2 1 3 0 s2 -1 3 0'))).toBe('(0,0) .. controls (1,1) and (2,1) .. (3,0) .. controls (4,-1) and (5,-1) .. (6,0)');
  });

  it('raises quadratic curves to cubic ones', () => {
    expect(tikzPath(parsePath('M0 0 Q3 3 6 0'))).toBe('(0,0) .. controls (2,2) and (4,2) .. (6,0)');
  });

  it('draws arcs as curves that stay on the ellipse, with flags that touch the next number', () => {
    const [a, b] = pathBounds(parsePath('M0 5a5 5 0 0110 0'));
    expect(a.x).toBeCloseTo(0, 2);
    expect(a.y).toBeCloseTo(0, 2);
    expect(b.x).toBeCloseTo(10, 2);
    expect(b.y).toBeCloseTo(5, 2);
  });

  it('refuses path data it cannot read whole', () => {
    expect(() => parsePath('M0 0 L1')).toThrow();
    expect(() => parsePath('M0 0 X1 1')).toThrow();
  });
});

describe('TeX source of labels', () => {
  it('escapes the characters TeX reads as commands', () => {
    expect(escapeTexText('50% of $A & B_1 #2 {x}', { bold: false }).tex).toBe('50\\% of \\$A \\& B\\_1 \\#2 \\{x\\}');
  });

  it('writes whole numbers whole, and decimals without trailing zeros', () => {
    expect([num(70, 0), num(100, 0), num(0.5, 0), num(-0.001), num(1.5), num(2.0), num(10)]).toEqual(['70', '100', '1', '0', '1.5', '2', '10']);
  });

  it('keeps the characters of a text argument in a formula as MathJax draws them, and drops comments outside it', () => {
    expect(mathSource('x_{\\text{train_set}}').tex).toBe('x_{\\text{train\\_set}}');
    expect(mathSource('\\text{a^b & c#d ~e}').tex).toBe('\\text{a\\textasciicircum{}b \\& c\\#d \\textasciitilde{}e}');
    expect(mathSource('\\text{100%} + \\mbox{a_b}').tex).toBe('\\text{100\\%} + \\mbox{a\\_b}');
    expect(mathSource('\\text{for $x_1$} y').tex).toBe('\\text{for $x_1$} y');
    expect(mathSource('a + b % a note\n+ c').tex).toBe('a + b + c');
    expect(mathSource('50\\% x').tex).toBe('50\\% x');
  });

  it('reads a text argument as MathJax does: backslashes and braces as they are, math and references as such', () => {
    const cases: [string, string][] = [
      ['\\fbox{a_b} \\textup{c_d}', '\\atffbox{a\\_b} \\textup{c\\_d}'],
      ['\\boxed{x_1}', '\\atfboxed{x_1}'],
      ['\\colorbox{yellow}{50%} \\fcolorbox{red}{yellow}{a_b}', '\\colorbox[HTML]{FFFF00}{50\\%} \\fcolorbox{red}[HTML]{FFFF00}{a\\_b}'],
      ['\\text{C:\\Users\\bob}', '\\text{C:\\textbackslash{}Users\\textbackslash{}bob}'],
      ['\\text{a{b}c \\{d\\} \\$5 x\\\\y}', '\\text{a\\{b\\}c \\{d\\} \\$5 x\\textbackslash{}y}'],
      ['\\text{for \\(x_1\\) and $y_2$, \\ref{s}}', '\\text{for \\(x_1\\) and $y_2$, \\ref{s}}'],
      ["\\text{`a' --b}", '\\text{\\atfgrave{}a\\textquotesingle{} -{\\kern0pt}-b}'],
    ];
    for (const [tex, out] of cases) expect(mathSource(tex).tex).toBe(out);
  });

  it('gives display environments, \\displaylines and \\DeclareMathOperator a form that works inside $…$', () => {
    expect(mathSource('\\begin{equation}\\begin{split} a &= b \\\\ &= c \\end{split}\\end{equation}').tex).toBe('\\begin{aligned} a &= b \\\\ &= c \\end{aligned}');
    expect(mathSource('\\begin{flalign*} a &= b \\end{flalign*}').tex).toBe('\\begin{aligned} a &= b \\end{aligned}');
    expect(mathSource('\\displaylines{a = {b} \\\\ c}').tex).toBe('{\\begin{gathered}a = {b} \\\\ c\\end{gathered}}');
    expect(mathSource('\\DeclareMathOperator{\\Tr}{Tr} \\Tr A').tex).toBe('\\def\\atfownTr{\\operatorname{Tr}} \\atfownTr A');
    expect(mathSource('\\DeclareMathOperator*\\argmax{arg\\,max}').tex).toBe('\\def\\atfownargmax{\\operatorname*{arg\\,max}}');
    // Before the formula, so that every cell has it; a name may hold braces
    expect(mathSource('\\begin{align} \\DeclareMathOperator{\\Ls}{\\mathrm{Ls}} a &= \\Ls x \\\\ b &= \\Ls y \\end{align}').tex).toBe('\\def\\atfownLs{\\operatorname{\\mathrm{Ls}}}\\begin{aligned} a &= \\atfownLs x \\\\ b &= \\atfownLs y \\end{aligned}');
  });

  it('writes colors as xcolor reads them, and a value the compiler does not draw in the text color', () => {
    expect(mathSource('\\color {navy} x').tex).toBe('\\color[HTML]{000080} x');
    expect(mathSource('\\fcolorbox{navy}{gold}{x}').tex).toBe('\\fcolorbox[HTML]{000080}[HTML]{FFD700}{x}');
    expect(mathSource('\\color{red} x \\textcolor{ #00f }{y}').tex).toBe('\\color{red} x \\textcolor{.}{y}');
    expect(mathSource('\\colorbox{nocolor}{x}').tex).toBe('\\mbox{x}');
    expect(mathSource('\\fcolorbox{red}{nocolor}{x}').tex).toBe('\\atfclearframebox{{red}}{1}{0}{{white}}{x}');
    // A CSS color may hold %, which is no comment there
    expect(mathSource('\\color{rgb(0%,0%,100%)}{u} \\color{hsl(240,100%,50%)}{v}').tex).toBe('\\color[HTML]{0000FF}{u} \\color{.}{v}');
    // Names as MathJax reads them: the dvips ones of its color package first
    expect(mathSource('\\color{ForestGreen}{x} \\color{Red}{y} \\color{red}{z}').tex).toBe('\\color[HTML]{009B55}{x} \\color[HTML]{ED1B23}{y} \\color{red}{z}');
    // Colors one sees through stay so
    expect(mathSource('\\color{#0000ff80}{u} \\textcolor{rgba(0,0,255,0.5)}{v} \\colorbox{rgba(255,0,0,0.25)}{w} \\fcolorbox{red}{rgba(255,0,0,0.25)}{q}').tex).toBe(
      '\\atfopacity{0.502}\\color[HTML]{0000FF}{u} \\atftextcolor{0.5}{[HTML]{0000FF}}{v} \\atfclearbox{0.25}{[HTML]{FF0000}}{w} \\atfclearframebox{{red}}{1}{0.25}{[HTML]{FF0000}}{q}',
    );
    // After one, opaque colors set the opacity back; a frame keeps its own
    expect(mathSource('\\color{rgba(0,0,255,0.25)} a \\textcolor{red}{b} \\color{red} c \\colorbox{yellow}{d} \\fcolorbox{rgba(255,0,0,0.3)}{yellow}{e}').tex).toBe(
      '\\atfopacity{0.25}\\color[HTML]{0000FF} a \\atftextcolor{1}{{red}}{b} \\atfopacity{1}\\color{red} c \\atfclearbox{1}{[HTML]{FFFF00}}{d} \\atfclearframebox{[HTML]{FF0000}}{0.3}{1}{[HTML]{FFFF00}}{e}',
    );
    expect(mathSource('\\textcolor{red}{a} \\colorbox{yellow}{b}').tex).toBe('\\textcolor{red}{a} \\colorbox[HTML]{FFFF00}{b}');
    // Their text is text, also in a formula in text
    for (const f of ['\\colorbox{rgba(255,0,0,0.5)}{a ± b}', '\\fcolorbox{red}{rgba(255,0,0,0.5)}{a × b}', '\\text{\\(\\text{a ± b}\\)}']) {
      expect(mathSource(f).tex).not.toMatch(/\\pm|\\times/);
    }
    // A model given for the frame would hold for the background too
    expect(mathSource('\\fcolorbox{navy}{white}{x} \\fcolorbox{red}{navy}{y}').tex).toBe('\\definecolor{atfframe}{HTML}{000080}\\fcolorbox{atfframe}{white}{x} \\fcolorbox{red}[HTML]{000080}{y}');
  });

  it('writes the empty set as each font draws it: narrow in a formula, a circle in text', () => {
    expect(mathSource('z_t, ∅').tex ?? mathSource('z_t, ∅')).toContain('\\emptyset');
    expect(inlineMath('∅', false, true).tex).toContain('\\emptyset');
    expect(escapeTexText('∅', { bold: false }).tex).toContain('\\varnothing');
  });

  it('anchors each line where the compiler does, in the units of the drawing', () => {
    const { tikz, compiled } = tikzOf(row(module('a', 'Encoder'), module('b', 'Decoder $x_t$')));
    const unit = compiled.layout.print.widthMm / compiled.layout.width;
    expect(Number(/a2f figure=([\d.]+)/.exec(tikz)![1])).toBeCloseTo(unit, 5);
    const b = compiled.layout.nodes.get('a')!.rect;
    const [, x] = /at \(([\d.]+),/.exec(line(tikz, 'Encoder}') || line(tikz, 'Encoder'))!;
    expect(Number(x)).toBeCloseTo(b.x + b.w / 2, 0);
    // Titles are bold, and so are their formulas; the labels of blocks are not
    expect(line(tikz, 'Decoder')).toContain('{Decoder $x_t$}');
    const titled = tikzOf(row({ id: 'p', kind: 'panel', title: 'Stage $x_t$', children: [module('c', 'C')] })).tikz;
    expect(line(titled, 'Stage')).toContain('{Stage $\\boldsymbol{x_t}$}');
  });

  it('names colors of the palette and gives every block a node to draw to', () => {
    const { tikz } = tikzOf(row(module('enc.a', 'A', { role: 'primary' }), module('b', 'B')));
    expect(tikz).toMatch(/\\atfcolor\{a2fPrimaryStroke\}\{[0-9A-F]{6}\}/);
    // TikZ node names hold no dots; the link target keeps the id, as the paper's commands do
    expect(tikz).toMatch(/\\node\[a2f box=\{[\d.]+\}\{[\d.]+\}\{enc\.a\}\] \(enc-a\)/);
    expect(tikz).toContain('% enc.a -> b (flow)');
  });
});

describe('names for the paper', () => {
  it('of blocks are their ids, then come those of the figure, and an arrow takes what is left', () => {
    const spec = row(module('legend', 'L'), module('figure', 'F'), module('figure-2', 'G'), module('a', 'A'));
    spec.edges = [{ id: 'a', from: 'legend', to: 'a', label: 'go' } as never, { id: '', from: 'figure', to: 'a' } as never, { id: 'every module', from: 'a', to: 'figure-2', label: 'em' } as never];
    const { tikz, texts } = tikzOf(spec);
    expect(line(tikz, '{T}')).toContain('a2f label={figure-3/1}');
    expect(line(tikz, '{L}')).toContain('a2f label={legend/1}');
    expect(line(tikz, '{F}')).toContain('a2f label={figure/1}');
    expect(line(tikz, '{G}')).toContain('a2f label={figure-2/1}');
    expect(tikz).toContain('a2f box={');
    expect(tikz).toMatch(/a2f frame=\{module\}\{figure\}/);
    // `every module` names all modules
    expect(tikz).toContain('a2f edge={flow}{every module-2}');
    expect(line(tikz, '{A}')).toContain('a2f label={a/1}');
    expect(line(tikz, '{go}')).toContain('a2f label={a-2/1}');
    expect(tikz).toContain('a2f edge={flow}{a-2}');
    expect(texts.map((t) => t.id)).not.toContain('figure/2');
  });

  it('stand on the outline of each block and on each arrow, once', () => {
    const { tikz } = tikzOf({ ...row(module('a.b', 'A'), { id: 'p', kind: 'panel', title: 'P', children: [module('c', 'C')] }) });
    expect([...tikz.matchAll(/a2f (?:frame|edge)=\S+?(?=[\],])/g)].map((m) => m[0]).sort()).toEqual(['a2f edge={flow}{e}', 'a2f frame={module}{a.b}', 'a2f frame={module}{c}', 'a2f frame={panel}{p}']);
    expect(tikz).toMatch(/\\atfcolor\{a2fInk\}\{[0-9A-F]{6}\}/);
  });

  it('of colors tell the text from the arrows, which are both black', () => {
    const edges = [{ id: 'e', from: 'n', to: 'm', label: 'go' }];
    const spec = { ...row(module('n', 'N', { role: 'primary' }), module('m', 'M', { role: 'primary' })), edges };
    const { tikz } = tikzOf({ ...spec, legend: [{ label: 'Flow', edgeKind: 'flow' as const }, { label: 'Block', role: 'primary' as const }] });
    expect(tikz).toContain('\\atfcolor{a2fInk}{000000}');
    expect(tikz).toContain('\\atfcolor{a2fEdgeDefault}{000000}');
    expect(line(tikz, '{T}')).toContain('text=a2fInk]');
    expect(line(tikz, 'a2f flow/.style')).toContain('draw=a2fEdgeDefault,');
    // The label of an arrow and its sample in the legend go with the arrow
    expect(line(tikz, '{go}')).toContain('text=a2fEdgeDefault]');
    expect(line(tikz, 'every flow}')).toContain('[a2fEdgeDefault,');
    expect(tikz).not.toMatch(/[=[{]black\b/);
  });

  it('of colors leave black artwork alone', () => {
    const { tikz } = tikzOf(symbol('<rect x="4" y="4" width="30" height="30" fill="#000" stroke="black" stroke-width="3"/>'));
    expect(tikz).toMatch(/\\filldraw\[fill=black, draw=black/);
  });

  it('stand on each sample of the legend too, with what the sample stands for', () => {
    const spec = row(module('n', 'N', { role: 'primary' }), { id: 't', kind: 'tensor', label: 'T', role: 'primary' }, module('x', 'X', { role: 'aux' }));
    const { tikz } = tikzOf({ ...spec, legend: 'auto', edges: [{ id: 'e', from: 'n', to: 't', kind: 'residual' }, { id: 'f', from: 't', to: 'x', kind: 'residual' }] });
    expect([...tikz.matchAll(/a2f legend=(.*?)\]/g)].map((m) => m[1])).toEqual([
      '{every block}{n,t}{legend/1}', // of two kinds
      '{every block,every module}{x}{legend/2}',
      '{every edge,every residual}{e,f}{legend/3}',
    ]);
  });
});

describe('labels', () => {
  const box = (x0: number, y0: number, x1: number, y1: number) => [
    { x: x0, y: y0 },
    { x: x1, y: y0 },
    { x: x1, y: y1 },
    { x: x0, y: y1 },
    { x: x0, y: y0 },
  ];
  const at = (x: number, width: number, anchor: 'start' | 'middle' | 'end' = 'middle') => ({ x, baseline: 50, width, size: 10, anchor });

  it('know how wide they may become around their anchor', () => {
    const frame = box(20, 30, 120, 70);
    expect(roomOf([at(70, 40)], [frame], { width: 200 }, 0)).toEqual([100]);
    expect(roomOf([at(50, 40)], [frame], { width: 200 }, 0)).toEqual([60]); // off center: the nearer side counts twice
    expect(roomOf([at(30, 40, 'start')], [frame], { width: 200 }, 0)).toEqual([90]);
    expect(roomOf([at(110, 40, 'end')], [frame], { width: 200 }, 0)).toEqual([90]);
    expect(roomOf([at(70, 40)], [], { width: 200 }, 0)).toEqual([140]); // the page
    expect(roomOf([at(70, 40)], [box(20, 60, 120, 70)], { width: 200 }, 0)).toEqual([140]); // a shape below it
  });

  it('share the space between them, and follow slanted sides', () => {
    expect(roomOf([at(50, 40), at(110, 40)], [], { width: 200 }, 0)).toEqual([60, 60]);
    const [room] = roomOf([at(50, 20)], [[{ x: 0, y: 100 }, { x: 40, y: 0 }, { x: 60, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }]], { width: 100 }, 0);
    expect(room).toBeGreaterThan(45);
    expect(room).toBeLessThan(57); // the width at the top of the letters
  });

  it('always have room for what the compiler made of them', () => {
    expect(roomOf([at(70, 99)], [box(30, 30, 110, 70)], { width: 200 }, 1)[0]).toBeGreaterThanOrEqual(100);
  });

  it('carry a name and their room, and lines of one label stay together', () => {
    const { tikz, texts } = tikzOf(row(module('enc', 'Causal video encoder with memory', { sublabel: 'x' })));
    expect(texts.filter((t) => t.owner === 'enc').map((t) => t.id)).toEqual(texts.filter((t) => t.owner === 'enc').map((_, i) => ['enc/1.1', 'enc/1.2', 'enc/2'][i]));
    expect(tikz).toMatch(/\\atflines\{\n\s+\\node\[[^\n]*a2f label=\{enc\/1\.1\}\{[\d.]+\}[^\n]*\n\s+\\node\[[^\n]*\{enc\/1\.2\}/);
    expect(tikz).toContain('a2f min size=7,');
  });

  const roomIn = (tikz: string, id: string) => Number(new RegExp(`a2f label=\\{${id}\\}\\{([\\d.]+)\\}`).exec(tikz)![1]);

  it('are not held back by shadows and faint stripes, only by edges', () => {
    const spec = row(module('n', 'Encoder'), module('m', 'Decoder'));
    const { drawing, compiled } = tikzOf(spec);
    const { x, y, h } = compiled.layout.nodes.get('n')!.rect;
    // A bar down the side of the node, drawn before everything else
    const over = (opacity: number) => (svg: string) => svg.replace(/<text/, `<rect x="${x + 2}" y="${y}" width="2" height="${h}" fill="#334455" fill-opacity="${opacity}"/><text`);
    expect(over(1)(drawing)).not.toBe(drawing);
    const plain = roomIn(tikzOf(spec).tikz, 'n/1');
    expect(roomIn(tikzOf(spec, over(0.15)).tikz, 'n/1')).toBe(plain);
    expect(roomIn(tikzOf(spec, over(1)).tikz, 'n/1')).toBeLessThan(plain);
  });

  it('are not held back by artwork that is clipped away', () => {
    const caption = (inner: string) => roomIn(tikzOf(row(module('a', 'Left'), { id: 'sym', kind: 'symbol', label: 'Caption text', src: svgUri(inner) })).tikz, 'sym/1');
    expect(caption('<rect x="-5" y="-60" width="50" height="200" fill="#884455"/>')).toBe(caption('<rect x="0" y="0" width="40" height="40" fill="#884455"/>'));
  });

  it('have names of their own when ids differ only in what TeX cannot read', () => {
    const edges = ['a{b', 'a}b'].map((id) => ({ id, from: 'n', to: 'm', label: 'z' }));
    const { texts } = tikzOf({ ...row(module('n', 'One'), module('m', 'Two')), edges });
    expect(texts.map((t) => t.id)).toEqual(expect.arrayContaining(['a-b/1', 'a-b-2/1']));
  });

  it('never pass their name on to another label when one wraps anew', () => {
    const names = (label: string) => tikzOf(row(module('enc', label, { sublabel: 'small' }))).texts.filter((t) => t.owner === 'enc').map((t) => [t.id, t.tex]);
    expect(names('Encoder')).toEqual([['enc/1', 'Encoder'], ['enc/2', 'small']]);
    expect(names('Causal video encoder with memory').map(([id]) => id)).toEqual(['enc/1.1', 'enc/1.2', 'enc/2']);
  });

  it('keep the ids of nodes as their names, and say their weight outside the text', () => {
    const { tikz } = tikzOf(row({ id: 'enc.v_1', kind: 'panel', title: 'Encoder', children: [module('n', 'small')] }, module('m', 'x')));
    expect(line(tikz, '{Encoder}')).toMatch(/a2f label=\{enc\.v_1\/1\}\{[\d.]+\}, .*font=\\bfseries, .*\{Encoder\};$/);
    expect(line(tikz, '{small}')).not.toContain('font=');
    const edges = [{ id: 'a {b} \\c', from: 'n', to: 'm', label: 'z' }];
    expect(tikzOf({ ...row(module('n', 'x'), module('m', 'y')), edges }).texts.map((t) => t.id)).toContain('a -b- -c/1');
  });

  it('write a reference of the spec as text, so that it takes the font of the label', () => {
    const { tikz } = tikzOf(row(module('n', 'Encoder $\\ref{sec:a_b}$ and $\\eqref{eq:1}$', { sublabel: '$x_{\\ref{q}}$' }), module('m', 'y')));
    expect(tikz).toContain('\\ref{sec:a_b}');
    expect(tikz).not.toMatch(/\$[^$]*\\(?:eq)?ref\{(?:sec|eq):/);
    expect(tikz).toContain('$x_{\\ref{q}}$');
  });

  it('keep a superscript over a subscript in one piece', () => {
    expect(line(tikzOf(row(module('q', 'Q_{i}^{2} value'))).tikz, 'atfstack')).toMatch(/Q\\atfstack\{[^}]*\}\{[^}]*\}\{2\}\}\{[^}]*\}\{[^}]*\}\{i\}\} value/);
  });

  it('do not join characters into others, in LuaTeX either', () => {
    expect(escapeTexText('a--b').tex).toBe('a-{\\kern0pt}-b');
  });
});

describe('images', () => {
  const photo = (w: number, h: number) => {
    const png = new PNG({ width: w, height: h });
    png.data.fill(200);
    return `data:image/png;base64,${PNG.sync.write(png).toString('base64')}`;
  };
  const size = (tikz: string) => /\\atfimage\[width=([\d.]+)bp, height=([\d.]+)bp\]/.exec(tikz)!.slice(1).map(Number);

  it('places a photo at its own proportions inside the rounded frame, whole or cropped', () => {
    for (const fit of ['contain', 'cover']) {
      const out = tikzOf(row({ id: 'p', kind: 'asset', label: 'P', src: photo(40, 10), aspect: '1:1', fit }));
      expect(out.warnings).toEqual([]);
      expect(out.images.map((i) => i.path)).toEqual(['figure-images/p.png']);
      const [w, h] = size(out.tikz);
      expect(w / h).toBeCloseTo(4, 1);
      expect(out.tikz).toMatch(/\\clip\[rounded corners=/);
      const frame = /\\clip\[[^\]]*\] \(([\d.]+),([\d.]+)\) rectangle \(([\d.]+),([\d.]+)\)/.exec(out.tikz)!.slice(1).map(Number);
      const pxToBp = ((out.compiled.layout.print.widthMm / out.compiled.layout.width) * 72) / 25.4;
      const [fw, fh] = [(frame[2] - frame[0]) * pxToBp, (frame[3] - frame[1]) * pxToBp];
      expect(fit === 'contain' ? w : h).toBeCloseTo(fit === 'contain' ? fw : fh, 1);
    }
  });

  it('writes an image used twice once', () => {
    const asset = (id: string) => ({ id, kind: 'asset', label: id, src: photo(8, 8) });
    const out = tikzOf(row(asset('a'), asset('b')));
    expect(out.images).toHaveLength(1);
    expect(out.tikz.match(/\{figure-images\/a\.png\}/g)).toHaveLength(2);
  });

  it('keeps the proportions of an SVG photo, however its size is written', () => {
    const source = `data:image/svg+xml,${encodeURIComponent("<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 30 10'><rect width='30' height='10' fill='red'/></svg>")}`;
    const [w, h] = size(tikzOf(row({ id: 'p', kind: 'asset', label: 'P', src: source })).tikz);
    expect(w / h).toBeCloseTo(3, 1);
  });

  it('reports a photo in a format nothing here can read', () => {
    // A WebP header without a readable picture
    const webp = Buffer.alloc(40);
    webp.write('RIFF', 0, 'latin1');
    webp.write('WEBPVP8X', 8, 'latin1');
    const out = tikzOf(row({ id: 'p', kind: 'asset', label: 'P', src: `data:image/webp;base64,${webp.toString('base64')}` }));
    expect(out.warnings).toEqual([expect.stringMatching(/^p: its picture is left out: image\/webp/)]);
    expect(out.images).toEqual([]);
  });

  it('are written beside the figure', async () => {
    const dir = tempDir('tikz');
    const res = await runCompileJob({ specPath: path.join(ROOT, 'tests/fixtures/coverage-images-artwork.json'), outDir: dir, tikz: true, prefix: 'fig' });
    expect(res.ok).toBe(true);
    const used = [...fs.readFileSync(path.join(dir, 'fig.tikz'), 'utf-8').matchAll(/\\atfimage\[[^\]]*\]\{([^}]*)\}/g)].map((m) => m[1]);
    expect(used).toHaveLength(3);
    for (const f of used) expect(fs.existsSync(path.join(dir, f))).toBe(true);
  });

  it('take the place of those an earlier export wrote, without leaving any behind', async () => {
    const dir = tempDir('tikz-again');
    const spec = path.join(dir, 'spec.json');
    const fixture = JSON.parse(fs.readFileSync(path.join(ROOT, 'tests/fixtures/coverage-images-artwork.json'), 'utf-8'));
    fs.writeFileSync(spec, JSON.stringify(fixture));
    await runCompileJob({ specPath: spec, outDir: dir, tikz: true });
    expect(fs.readdirSync(path.join(dir, 'figure-images')).length).toBeGreaterThan(1);
    // Another figure, without photos, in the same place
    fs.writeFileSync(spec, JSON.stringify(row(module('a', 'A'), module('b', 'B'))));
    const res = await runCompileJob({ specPath: spec, outDir: dir, tikz: true });
    expect(res.ok).toBe(true);
    expect(fs.existsSync(path.join(dir, 'figure-images'))).toBe(false);
    expect(fs.existsSync(path.join(dir, 'figure-standalone.tex'))).toBe(true);
    expect(fs.existsSync(path.join(dir, 'figure.tex'))).toBe(false);
  });

  it('leave alone what no export wrote: the pictures of the spec, other files, a linked folder', async () => {
    const fixture = fs.readFileSync(path.join(ROOT, 'tests/fixtures/coverage-images-artwork.json'), 'utf-8');
    const jpeg = /"(data:image\/jpeg;base64,([^"]*))"/.exec(fixture)!;
    const plain = JSON.stringify(row(module('a', 'A'), module('b', 'B')));
    const run = async (dir: string, spec: string) => {
      fs.writeFileSync(path.join(dir, 'spec.json'), spec);
      expect((await runCompileJob({ specPath: path.join(dir, 'spec.json'), outDir: dir, tikz: true })).ok).toBe(true);
    };
    const dir = tempDir('tikz-keep');
    fs.mkdirSync(path.join(dir, 'figure-images'));
    fs.writeFileSync(path.join(dir, 'figure-images', 'photo.jpg'), Buffer.from(jpeg[2], 'base64'));
    fs.writeFileSync(path.join(dir, 'figure-images', 'notes.txt'), 'mine');
    // Its block is called photo too, so the export would name its own copy photo.jpg
    const ownPhoto = fixture.replace(jpeg[1], 'figure-images/photo.jpg').replace('"id": "jpeg"', '"id": "photo"');
    await run(dir, ownPhoto);
    await run(dir, ownPhoto);
    await run(dir, plain);
    expect(fs.readdirSync(path.join(dir, 'figure-images')).sort()).toEqual(['notes.txt', 'photo.jpg']);
    // Text of the spec in the code, or a picture of the user's own placed in the file by hand, is not a
    // picture the export wrote
    fs.writeFileSync(path.join(dir, 'figure-images', 'mine.pdf'), 'mine');
    const named = { ...row(module('a', 'A'), module('b', 'B')), edges: [{ id: '\\atfimage[]{figure-images/mine.pdf}', from: 'a', to: 'b', label: 'go' }] };
    await run(dir, JSON.stringify(named));
    fs.appendFileSync(path.join(dir, 'figure.tikz'), '\\node[a2f node] at (1,1) {\\atfimage[width=1bp, height=1bp]{figure-images/notes.txt}};\n');
    await run(dir, JSON.stringify(named));
    expect(fs.readdirSync(path.join(dir, 'figure-images')).sort()).toEqual(['mine.pdf', 'notes.txt', 'photo.jpg']);
    // A file whose lines end in CRLF, as git or an editor may write it
    const crlf = tempDir('tikz-crlf');
    await run(crlf, fixture);
    const written = fs.readdirSync(path.join(crlf, 'figure-images')).sort();
    fs.writeFileSync(path.join(crlf, 'figure.tikz'), fs.readFileSync(path.join(crlf, 'figure.tikz'), 'utf-8').replace(/\n/g, '\r\n'));
    await run(crlf, fixture);
    expect(fs.readdirSync(path.join(crlf, 'figure-images')).sort()).toEqual(written);
    // Only the case of a block's id changes: on a disk that ignores case (macOS, Windows) the picture is
    // the one already there, and stays
    const cased = tempDir('tikz-case');
    await run(cased, fixture.replace('"id": "jpeg"', '"id": "Jpeg"'));
    await run(cased, fixture);
    const placed = /\{(figure-images\/jpeg[^}]*)\}/i.exec(fs.readFileSync(path.join(cased, 'figure.tikz'), 'utf-8'))![1];
    expect(fs.existsSync(path.join(cased, placed))).toBe(true);
    // Pictures written into a linked folder stay there
    const linked = tempDir('tikz-linked');
    fs.writeFileSync(path.join(linked, 'keep.png'), 'x');
    const out = tempDir('tikz-link');
    fs.symlinkSync(linked, path.join(out, 'figure-images'), 'dir');
    await run(out, fixture);
    await run(out, plain);
    expect(fs.existsSync(path.join(linked, 'keep.png'))).toBe(true);
    // A file where the folder would be: a figure without pictures does not need it
    const file = tempDir('tikz-file');
    fs.writeFileSync(path.join(file, 'figure-images'), 'mine');
    await run(file, plain);
    expect(fs.readFileSync(path.join(file, 'figure-images'), 'utf-8')).toBe('mine');
  });

  it('refuse a prefix that cannot name LaTeX files, before anything is written', async () => {
    for (const prefix of ['50%fig', 'fig#1', 'a{b', 'a"b', ' a', 'a ', 'a  b', 'x^^41', 'a~b']) {
      const dir = tempDir('tikz-prefix');
      await expect(runCompileJob({ specPath: path.join(ROOT, 'examples/video-world-model.spec.json'), outDir: dir, tikz: true, prefix })).rejects.toThrow(/cannot name LaTeX files/);
      expect(fs.readdirSync(dir)).toEqual([]);
    }
    // Other exports keep taking it
    const dir = tempDir('tikz-prefix');
    expect((await runCompileJob({ specPath: path.join(ROOT, 'examples/video-world-model.spec.json'), outDir: dir, prefix: 'fig#1' })).ok).toBe(true);
  });
});

describe('artwork of a symbol', () => {
  it('is drawn with transforms, styles, clips and <use> resolved', () => {
    const out = tikzOf(
      symbol(
        '<defs><clipPath id="c"><circle cx="20" cy="20" r="9"/></clipPath><path id="p" d="M0 0H4V4Z"/></defs>' +
          '<g style="fill:#112233;-inkscape-font-specification:x"><rect width="10" height="10" clip-path="url(#c)"/><use href="#p" x="5"/></g><rect style="display:none" width="9" height="9" fill="#ABCDEF"/>',
      ),
    );
    expect(out.warnings).toEqual([]);
    expect(out.images).toEqual([]);
    expect(out.tikz.match(/\\fill\[a2f112233\]/g)).toHaveLength(2);
    expect(out.tikz).toMatch(/\\clip \([\d.,]+\) circle/);
    expect(out.tikz).not.toContain('ABCDEF');
  });

  it('leaves out a gradient outline on a straight line along an axis, which the SVG does not paint', () => {
    const gradient = '<defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ff0000"/><stop offset="1" stop-color="#0000ff"/></linearGradient></defs>';
    const out = tikzOf(symbol(`${gradient}<path d="M20 2 L20 38" fill="none" stroke="url(#g)" stroke-width="4"/><path d="M2 2 L30 30" fill="none" stroke="url(#g)" stroke-width="4"/>`));
    expect(out.warnings).toEqual([]);
    expect(out.tikz.match(/\\atfgraded/g)).toHaveLength(1);
  });

  it('keeps a shape with a gradient outline see-through as a whole', () => {
    const gradient = '<defs><linearGradient id="g"><stop offset="0" stop-color="#ff0000"/><stop offset="1" stop-color="#0000ff"/></linearGradient></defs>';
    const out = tikzOf(symbol(`${gradient}<rect x="4" y="4" width="30" height="30" fill="#00AA00" stroke="url(#g)" stroke-width="3" opacity="0.25"/>`));
    expect(out.warnings).toEqual([]);
    expect(out.tikz).toMatch(/\\begin\{scope\}\[transparency group, opacity=0\.25\]\n.*\n.*\\atfgradedright.*\n\s*\\end\{scope\}/);
  });

  it.each([
    ['a radial gradient', '<defs><radialGradient id="g"><stop offset="0" stop-color="red"/><stop offset="1" stop-color="blue"/></radialGradient></defs><circle cx="20" cy="20" r="9" fill="url(#g)"/>'],
    ['text', '<text x="5" y="20" font-size="9">A</text>'],
    ['a filter', '<defs><filter id="f"><feGaussianBlur stdDeviation="2"/></filter></defs><rect width="20" height="20" filter="url(#f)"/>'],
    ['a color nobody knows', '<rect width="20" height="20" fill="lch(50% 20 30)"/><rect y="25" width="20" height="9"/>'],
    ['a gradient outline that is turned', '<defs><linearGradient id="g"><stop offset="0" stop-color="red"/><stop offset="1" stop-color="blue"/></linearGradient></defs><line x1="10" y1="10" x2="40" y2="40" stroke="url(#g)" stroke-width="6" transform="rotate(-45 10 10)"/>'],
    ['an outline stretched one way', '<circle cx="9" cy="9" r="6" stroke="red" transform="scale(2 1)"/>'],
    ['arrowheads of its own', '<defs><marker id="m" markerWidth="6" markerHeight="6" refX="3" refY="3" orient="auto"><path d="M0 0L6 3L0 6z" fill="red"/></marker></defs><line x1="2" y1="20" x2="30" y2="20" stroke="red" marker-end="url(#m)"/>'],
  ])('becomes an image when it holds %s, and its caption stays text', (_, inner) => {
    const out = tikzOf(symbol(inner));
    expect(out.warnings).toEqual([expect.stringMatching(/^s: its artwork is an image: the TikZ export cannot draw /)]);
    expect(out.images.map((i) => i.path)).toEqual(['figure-images/s.png']);
    expect(line(out.tikz, 'Art}') || line(out.tikz, '{\\bfseries Art')).toContain('a2f text');
    const png = PNG.sync.read(Buffer.from(out.images[0].data));
    expect(Math.max(png.width, png.height)).toBeGreaterThan(50);
  });

  it('takes the color of the last stop of a gradient past it, and leaves the holes of a shaded shape open', () => {
    const out = tikzOf(
      symbol(
        '<defs><linearGradient id="g"><stop offset="0" stop-color="#FF0000"/><stop offset="0.6" stop-color="#0000FF"/></linearGradient>' +
          '<linearGradient id="h"><stop offset="0" stop-color="#00FF00"/><stop offset="1" stop-color="#FFFF00"/></linearGradient></defs>' +
          '<path d="M2 5L38 7" fill="none" stroke="url(#g)" stroke-width="3"/><path d="M2 10H38V38H2Z M12 18H28V30H12Z" fill="url(#h)" fill-rule="evenodd"/>',
      ),
    );
    expect(out.warnings).toEqual([]);
    const steps = /\\def\\atframpA\{([^}]*)\}/.exec(out.tikz)?.[1].split(', ') ?? [];
    expect(steps.length).toBeGreaterThan(10);
    // Before 0.6 a blend of both; after it, blue alone
    expect(steps.filter((s) => Number(s.split('/')[0]) > 0.6).every((s) => s.endsWith('a2f0000FF!100!a2fFF0000'))).toBe(true);
    expect(line(out.tikz, 'left color=a2f00FF00')).toContain('even odd rule');
  });
});

describe('a part drawn as an image', () => {
  it('names what it is when it belongs to no block', () => {
    const spec = row(module('a', 'A'), module('b', 'B'));
    spec.meta.title = 'Ѯ title';
    const out = tikzOf(spec);
    expect(out.warnings).toEqual([expect.stringMatching(/^a part of the figure \(the text "Ѯ title"\): drawn as an image/)]);
  });
});

describe('formulas MathJax and LaTeX read differently', () => {
  const math = (tex: string) => mathSource(tex).tex;

  it('brace a command and its arguments that stand as a sub- or superscript', () => {
    expect(math('x_\\hat{a} + e^\\frac12 + z_\\sqrt[3]{2} + u^\\mathrm d')).toBe('x_{\\hat{a}} + e^{\\frac12} + z_{\\sqrt[3]{2}} + u^{\\mathrm d}');
    expect(math('x_\\frac{a_\\hat{b}}{c}')).toBe('x_{\\frac{a_{\\hat{b}}}{c}}');
    expect(math('x_\\max + y_\\notin + z^\\alpha')).toBe('x_{\\max} + y_{\\notin} + z^{\\alpha}');
    // A command the formula defines is braced when it stands for one item, as MathJax expands it
    expect(math('\\newcommand{\\R}{\\mathbb{R}} x^\\R + \\newcommand{\\vv}[1]{\\boldsymbol{#1}} y_\\vv{a}')).toBe(
      '\\atfnewcommand{\\atfownR}{\\mathbb{R}} x^{\\atfownR} + \\atfnewcommand{\\atfownvv}[1]{\\boldsymbol{#1}} y_{\\atfownvv{a}}',
    );
    expect(math('\\begin{matrix} a \\\\text{≤} \\end{matrix}')).toBe('\\begin{matrix} a \\\\text{\\leq} \\end{matrix}');
    expect(math('\\text{a_\\hat b}')).not.toContain('{\\hat');
    expect(math('\\operatorname*{argmax}_x f')).toBe('\\operatorname*{argmax}_x f');
  });

  it('write operator names as the compiler drew them, braced as scripts', () => {
    const { tikz } = tikzOf(row({ id: 'eq', kind: 'equation', lines: ['L_MSE = x_max + D_KL'] }));
    expect(line(tikz, 'eq/1')).toContain('L_{\\operatorname{MSE}} = x_{\\operatorname*{max}} + D_{\\operatorname{KL}}');
  });

  it('define a command for the formula alone, whatever LaTeX has under that name', () => {
    expect(math('\\newcommand{\\L}{\\mathcal{L}}\\L')).toBe('\\atfnewcommand{\\atfownL}{\\mathcal{L}}\\atfownL');
    expect(math('\\renewcommand\\sq[1]{#1^2}\\sq{3}')).toBe('\\atfnewcommand\\atfownsq[1]{#1^2}\\atfownsq{3}');
    expect(() => math('\\newcommand{x}{y}')).toThrow(/does not name a command/);
  });

  it("spell out MathJax's own names and lengths", () => {
    expect(math('a \\lt b \\gt c')).toBe('a < b > c');
    expect(math('\\kern{2pt}x \\mkern{1em}y \\hskip 1em z \\mspace{3mu}w')).toBe('\\kern0.2em x \\mkern18mu y \\hskip1em z \\mspace{3mu}w');
    expect(math('\\llap{a}\\vcenter{b}')).toBe('\\atfllap{a}\\atfvcenter{b}');
  });

  it('read a box with a color model as MathJax does: the bracket is its color, the next letter its text', () => {
    expect(math('\\colorbox[HTML]{FFEEAA}{a_b}')).toBe('\\mbox{H}TML]{FFEEAA}{a_b}');
  });

  it('leave a command after a row break alone', () => {
    expect(math('\\begin{pmatrix} a \\\\colon \\end{pmatrix} + \\begin{pmatrix} b \\\\boxed{c} \\\\fbox{d} \\\\color{red} e \\end{pmatrix}')).toBe(
      '\\begin{pmatrix} a \\\\colon \\end{pmatrix} + \\begin{pmatrix} b \\\\boxed{c} \\\\fbox{d} \\\\color{red} e \\end{pmatrix}',
    );
  });

  it('keep the frames of boxes and the rules of an array, a double one as one', () => {
    expect(math('\\framebox{x}')).toBe('\\atffbox{x}');
    expect(math('\\begin{array}{|l|r|} a & b \\\\ \\hline c & d \\end{array}')).toBe('\\begin{array}{|l|r|} a & b \\\\ \\hline c & d \\end{array}');
    expect(math('\\begin{array}{||l||r} \\hline\\hline a & b \\end{array}')).toBe('\\begin{array}{|l|r} \\hline a & b \\end{array}');
  });

  it('draw each letter of a math alphabet in a font that has it, or the formula as an image', () => {
    expect(math('\\mathbb{1}_{x} + \\mathbb{k}G + \\mathbb{Rn2} + \\Bbb R')).toBe('\\mathbb{{\\atfds{1}}}_{x} + \\mathbb{{\\Bbbk}}G + \\mathbb{R{\\atfbbold{n}}{\\atfbbold{2}}} + \\mathbb{R}');
    expect(math('\\mathcal{La\\Gamma} + {\\cal L} + {\\frak g\\Gamma}')).toBe('\\mathcal{L{\\mathnormal{a}}{\\mathit{\\Gamma}}} + {\\mathcal{ L}} + {\\mathfrak{ g{\\mathrm{\\Gamma}}}}');
    // The argument stays whole: spaces, commands and their arguments, parameters of a definition
    expect(math('\\mathcal{\\hat L} + \\mathbb{\\Sigma}x + x^\\mathbb{R1} + \\mathcal{\\boldsymbol{A}}')).toBe(
      '\\mathcal{\\hat L} + \\mathbb{{\\mathbf{\\Sigma}}}x + x^{\\mathbb{R{\\atfds{1}}}} + \\mathcal{\\boldsymbol{A}}',
    );
    // Colors, lengths, names and labels inside are not letters to draw in the alphabet
    expect(math('\\mathbb{\\color{red}R \\kern 2pt S} + \\mathcal{\\textcolor{red}{x}} + \\mathbb{\\begin{array}{cc} a & B \\end{array}}')).toBe(
      '\\mathbb{\\color{red}R \\kern0.2em S} + \\mathcal{\\textcolor{red}{{\\mathnormal{x}}}} + \\mathbb{\\begin{array}{cc} {\\atfbbold{a}} & B \\end{array}}',
    );
    // A switch keeps a \\left … \\right inside its range, and as a script takes only what follows
    expect(math('\\cal \\left( A \\right) B')).toBe('\\mathcal{ \\left( A \\right) B}');
    expect(math('L_\\rm{total} + x_\\bf v + a_\\cal B c')).toBe('L_{\\rm{total}} + x_{\\bf v} + a_{\\mathcal{ B}} c');
    // MathJax draws the letters of a text in the alphabet, which LaTeX cannot
    expect(() => math('\\mathbb{\\text{ab}}')).toThrow(/text with letters in a math alphabet/);
    expect(math('\\newcommand{\\cc}[1]{\\mathcal{#1}}\\cc{L}')).toBe('\\atfnewcommand{\\atfowncc}[1]{\\mathcal{#1}}\\atfowncc{L}');
    // A switch ends where the formula does, inside a text
    expect(math('\\text{if $\\cal L$ holds}')).toBe('\\text{if $\\mathcal{ L}$ holds}');
    expect(() => math('\\mathscr{a}')).toThrow(/\\mathscr\{a\}/);
    expect(() => math('\\mathcal{0}')).toThrow(/"0" in \\mathcal/);
    expect(math('𝟙 + 𝕜 + 𝕒')).toBe('\\atfds{1} + \\Bbbk + \\atfbbold{a}');
  });

  it.each([
    ['\\oldstyle 12', /\\oldstyle/],
    ['\\symbf{x}', /\\symbf/],
    ['\\matrix{a & b \\cr c & d}', /\\matrix/],
    ['\\begin{array} a & b \\end{array}', /array without its column argument/],
    ['\\begin{gather} a & b \\end{gather}', /gather with &/],
    ['\\mathchoice[3]{x}', /mathchoice/],
    ['\\sideset{x}{y}{z}', /sideset/],
    ['\\begin{array}{c:c} a & b \\end{array}', /dashed rules/],
    ['\\begin{array}{c} a \\\\ \\hdashline b \\end{array}', /\\hdashline/],
    ['x_\\big( y', /\\big as a sub/],
    ['x_\\pmod{2}', /\\pmod as a sub/],
    ['\\framebox[2em]{x}', /framebox with a width/],
    ['x^\\iff', /\\iff as a sub/],
    ['\\newcommand{\\sq}[1]{#1^2} x_\\sq{a}', /\\sq as a sub/],
  ])('make a label an image when it holds what LaTeX lacks: %s', (tex, why) => {
    expect(() => math(tex)).toThrow(why);
  });

  it('write the commands a formula defines under private names, with the meaning MathJax gives them', () => {
    expect(math('\\let\\old\\vec \\renewcommand{\\vec}[1]{\\old{#1}} \\vec{x}')).toBe('\\let\\atfownold\\vec \\atfnewcommand{\\atfownvec}[1]{\\atfownold{#1}} \\atfownvec{x}');
    expect(math('\\let\\epsilon=\\varepsilon \\epsilon ϵ')).toBe('\\let\\atfownepsilon=\\varepsilon \\atfownepsilon \\epsilon');
    expect(math('{\\def\\x{a}\\x}')).toBe('{\\def\\atfownx{a}\\atfownx}');
    expect(math('\\begin{equation}\\newcommand{\\x}{a}\\x\\end{equation}')).toBe('\\atfnewcommand{\\atfownx}{a}\\atfownx');
    // LaTeX forgets a definition at the end of its group or cell, MathJax does not
    expect(() => math('{\\def\\x{a}}\\x')).toThrow(/\\x outside the group/);
    expect(() => math('\\begin{aligned}\\def\\x{a}\\x & \\x\\end{aligned}')).toThrow(/\\x outside the group/);
    expect(() => math('\\left(\\def\\x{a}\\right)\\x')).toThrow(/\\x outside the group/);
    expect(() => math('\\vec{a} \\renewcommand{\\vec}[1]{\\mathbf{#1}} \\vec{b}')).toThrow(/uses \\vec and then redefines it/);
    expect(() => math('\\def\\text#1{#1}\\text{x}')).toThrow(/defines \\text/);
    expect(() => math('\\def\\def#1{#1}\\def{x}')).toThrow(/defines \\def/);
    expect(() => math('\\let\\d\\def \\d\\x{a}\\x')).toThrow(/gives \\def another name/);
  });

  // MathJax accepts each of these, and LaTeX would read the file
  it.each([
    '$x\\ref{\\csname @@input\\endcsname secret.txt }$',
    '$x\\text{\\ref{\\csname @@input\\endcsname secret.txt }}$',
    '$\\def\\atfopacity#1{\\input{secret.txt}}\\color{rgba(1,2,3,0.5)}x$',
    '$\\ref{\\input{secret.txt}}$',
    '$x\\eqref{\\input{secret.txt}}$',
    '$\\ref{^^5cinput secret.txt }$',
    '$\\newcommand{\\atfopacity}[1]{\\input{secret.txt}}\\color{rgba(1,2,3,0.5)}x$',
    '$\\DeclareMathOperator{\\atfopacity}{\\input{secret.txt}}\\color{rgba(1,2,3,0.5)}x$',
    '$\\def\\ldots{\\input{secret.txt}}x…$',
    '$\\def\\ldots{^^5cinput{secret.txt}}x…$',
    '$\\def\\ldots{\\begin{input}{secret.txt}\\end{input}}x…$',
    '$\\let\\ldots\\input x$',
    // The halves of a command, joined when what stands between them is taken out
    '$x\\in\\label{q}put{secret.txt}$',
    // Defined for MathJax, but not where LaTeX comes to it
    '${\\def\\input#1{#1}}\\input{secret.txt}$',
  ])('never let a label run a LaTeX command that MathJax does not have: %s', (label) => {
    const out = tikzOf(row(module('a', label), module('b', 'B')));
    expect(out.warnings).toEqual([expect.stringMatching(/^a: drawn as an image: /)]);
    expect(out.tikz.replace(/^\s*%.*$/gm, '')).not.toMatch(/secret|\\input|\\csname|\^\^/);
  });

  it('give a definition no meaning outside the label, even in a formula that hides it from MathJax', () => {
    const { tikz } = tikzOf(row(module('a', '$\\def\\g#1#2#3{}\\g\\def\\input{}\\def\\ldots{\\input{secret.txt}}x…$')));
    expect(tikz).toContain('$\\def\\atfowng#1#2#3{}\\atfowng\\def\\atfowninput{}\\def\\atfownldots{\\atfowninput{secret.txt}}x\\ldots$');
  });

  it('turn the label into an image with a warning that names the command', () => {
    const out = tikzOf(row(module('a', 'Old $\\oldstyle 12$')));
    expect(out.warnings).toEqual([expect.stringMatching(/^a: drawn as an image: .*\\oldstyle/)]);
    expect(out.images).toHaveLength(1);
  });
});

describe('characters of a label', () => {
  it('set a prime raised, as the fonts of the figure draw it', () => {
    expect(escapeTexText('x′ y″').tex).toBe('x$\\atfmath{{}^{\\prime}}$ y$\\atfmath{{}^{\\prime\\prime}}$'.replace(/\$\\atfmath\{(.*?)\}\$/g, '$$$1$$'));
  });

  it('take two combining marks a formula has accents for', () => {
    for (const s of ['a\u0302\u20d7', 'p\u0307\u20d7']) expect(escapeTexText(s).unmapped).toEqual([]);
  });
});

describe('outlines of artwork', () => {
  it('keep only line caps, joins and miter limits TikZ reads, as resvg draws the others', () => {
    const shape = (attrs: string) => tikzOf(symbol(`<path d="M2 30 L20 5 L38 30" fill="none" stroke="red" stroke-width="3" ${attrs}/>`));
    for (const [attrs, written, left] of [
      ['stroke-miterlimit="0"', 'miter limit=1', null],
      ['stroke-miterlimit="none"', null, 'miter limit'],
      ['stroke-linecap="ROUND" stroke-linejoin="arcs"', null, 'line cap'],
      ['stroke-linecap="round" stroke-linejoin="bevel"', 'line join=bevel', null],
    ] as const) {
      const out = shape(attrs);
      expect(out.warnings).toEqual([]);
      if (written) expect(out.tikz).toContain(written);
      if (left) expect(out.tikz).not.toContain(left);
      expect(out.tikz).not.toContain('line join=arcs');
    }
  });

  it('have a name for every gradient, however many', () => {
    const stops = (i: number) => `<stop offset="0" stop-color="#${(i * 9).toString(16).padStart(2, '0')}0000"/><stop offset="1" stop-color="#0000ff"/>`;
    const defs = Array.from({ length: 28 }, (_, i) => `<linearGradient id="g${i}">${stops(i)}</linearGradient>`).join('');
    const paths = Array.from({ length: 28 }, (_, i) => `<path d="M${i} 2 L${i + 9} 38" fill="none" stroke="url(#g${i})" stroke-width="1"/>`).join('');
    const out = tikzOf(symbol(`<defs>${defs}</defs>${paths}`));
    expect(out.warnings).toEqual([]);
    expect(out.tikz).toContain('\\def\\atframpAB{');
    expect(out.tikz).not.toMatch(/\\atframp[^A-Z]/);
  });

  it('keep a gradient outline see-through once, not in each of its passes', () => {
    const gradient = '<defs><linearGradient id="g"><stop offset="0" stop-color="#ff0000"/><stop offset="1" stop-color="#0000ff"/></linearGradient></defs>';
    const out = tikzOf(symbol(`${gradient}<path d="M2 2 L38 30" fill="none" stroke="url(#g)" stroke-width="4" stroke-opacity="0.25"/>`));
    expect(out.warnings).toEqual([]);
    expect(out.tikz).toMatch(/\\begin\{scope\}\[transparency group, opacity=0\.25\]\n\s*\\atfgradedright\{[^}]*\}\{[^}]*\}\{[^}]*\}\{(?![^}]*opacity)[^}]*\}/);
  });

  it('take the paint, opacity and transform of an inner <svg>', () => {
    const inner = (more: string) => `<svg x="10" y="10" width="20" height="20" viewBox="0 0 100 100" fill="#D95F02" opacity="0.3"${more}><rect x="10" y="10" width="80" height="80"/></svg>`;
    const out = tikzOf(symbol(inner('')));
    expect(out.warnings).toEqual([]);
    expect(out.tikz).toMatch(/transparency group, opacity=0\.3/);
    expect(out.tikz).toMatch(/\\fill\[a2fD95F02\]/);
    // Moved by as much, once, however it is written
    const moved = tikzOf(symbol(inner(' transform="translate(5 0)"')));
    expect(moved.warnings).toEqual([]);
    expect(moved.tikz).toBe(tikzOf(symbol(`<g transform="translate(5 0)">${inner('')}</g>`)).tikz);
    expect(moved.tikz).not.toBe(out.tikz);
  });
});

describe('restyling from the paper', () => {
  it('reaches a block drawn without an outline', () => {
    const { tikz } = tikzOf(row(module('m', 'Solid', { emphasis: 'solid' }), module('n', 'N')));
    expect(line(tikz, 'a2f frame={module}{m}')).toMatch(/^\s*\\fill/);
  });

  it('lists in a legend entry only the blocks drawn as TikZ', () => {
    const spec = { ...row(module('m_ok', 'OK', { role: 'primary' }), module('m_bad', 'Ѯ', { role: 'primary' })), legend: [{ label: 'Primary', role: 'primary' }] };
    const out = tikzOf(spec);
    expect(out.warnings).toEqual([expect.stringMatching(/^m_bad: drawn as an image/)]);
    expect(out.tikz).toMatch(/a2f legend=\{[^}]*\}\{m_ok\}\{legend\/1\}/);
  });
});

describe('pictures of the spec', () => {
  it('are rendered for each size they are shown at, whatever the order', () => {
    const art = svgUri('<circle cx="20" cy="20" r="15" fill="red"/>');
    const pngWidth = (order: number[]) => {
      const sizes = ['sm', 'lg'];
      const out = tikzOf(row(...order.map((i) => ({ id: `a${i}`, kind: 'asset', src: art, label: 'P', size: sizes[i] }))));
      return out.images.map((im) => PNG.sync.read(Buffer.from(im.data)).width).sort((a, b) => a - b);
    };
    expect(pngWidth([0, 1])).toEqual(pngWidth([1, 0]));
    expect(new Set(pngWidth([0, 1])).size).toBe(2);
  });
});

describe('exportTikz on a failed compile', () => {
  it('says so instead of failing inside', () => {
    expect(() => exportTikz({ ok: false } as never)).toThrow(/needs a figure that compiled/);
  });
});
