import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { checkFacts, numbersIn, paperLines, shownTexts, svgTexts } from '../src/index.js';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'a2f-facts-'));
fs.mkdirSync(path.join(dir, 'tab'));
fs.writeFileSync(
  path.join(dir, 'main.tex'),
  String.raw`\documentclass{article}
\newcommand{\ours}{ViTCache}
\newcommand{\best}{63.9}
\begin{document}
\ours reaches \best\% on 9{,}684 clips. % once 71.2
It uses a learning rate of $5\times10^{-5}$ and 770K steps on LLaMA-3.
\input{tab/main}
\end{document}`,
);
fs.writeFileSync(path.join(dir, 'tab/main.tex'), String.raw`\begin{tabular}{lc} Base & 57.42 \\ \textbf{Ours} & \textbf{.064} \\ \end{tabular}`);
const paper = paperLines(path.join(dir, 'main.tex'));
const status = (text: string, names = false) => checkFacts([{ at: 't', text }], paper, { names }).facts.map((f) => [f.text, f.status]);

describe('numbers', () => {
  it('reads the forms papers and figures write them in', () => {
    const v = (s: string) => numbersIn(s).map((n) => n.value);
    expect(v(String.raw`9{,}684 and 9,684 and \textbf{63.9}\%`)).toEqual([9684, 9684, 63.9]);
    expect(v('$5\\times10^{-5}$, 5e-5')).toEqual([5e-5, 5e-5]);
    expect(v('770K, 1.5M, .064')).toEqual([770000, 1500000, 0.064]);
    expect(v('ViT-L/14 at v1.5')).toEqual([14]);
  });

  it('are found through macros, tables and included files, but not in comments', () => {
    expect(status('63.9% on 9,684 clips')).toEqual([['63.9%', 'found'], ['9,684', 'found']]);
    expect(status('0.064 and 770k')).toEqual([['0.064', 'found'], ['770k', 'found']]);
    expect(status('71.2')).toEqual([['71.2', 'missing']]);
  });

  it('tell a rounded or rescaled number from one that is not there', () => {
    expect(status('57.4, 6.4% and 88.8')).toEqual([['57.4', 'rounded'], ['6.4%', 'rescaled'], ['88.8', 'missing']]);
  });

  it('leave out scripts, links, venue years and small counts', () => {
    expect(status('x_{12} at https://a.b/99 in **ACL 2024**, 3 steps, {accent|bold}, $z^{27}$')).toEqual([]);
  });
});

describe('names', () => {
  it('are looked up without their punctuation, and words in capitals are not names', () => {
    expect(status('ViTCache on LLaMA3 beats GPT-9X. RESULTS', true)).toEqual([['ViTCache', 'found'], ['LLaMA3', 'found'], ['GPT-9X', 'missing']]);
  });
});

describe('what a document shows', () => {
  it('is its labels, cells and data, not its ids, files or colors', () => {
    const at = shownTexts({ kind: 'poster', meta: { claim: 'c 99' }, root: { kind: 'col', id: 'b77', children: [{ kind: 'table', columns: ['A 11'], rows: [['12.5']] }, { kind: 'bars', series: [{ name: 's 13', color: '#123456' }], rows: [{ label: 'l', values: [14.5] }] }] } });
    expect(at.map((t) => t.text)).toEqual(['A 11', '12.5', 's 13', 'l', '14.5']);
    expect(svgTexts('<svg><text x="99">a<tspan>63.9</tspan> &amp; b</text></svg>')).toEqual([{ at: 'text 1', text: 'a63.9 & b' }]);
  });
});

describe('what the review found', () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'a2f-facts2-'));
  fs.mkdirSync(path.join(d, 'sec'));
  fs.writeFileSync(path.join(d, 'my.sty'), String.raw`\newcommand{\bestacc}{93.7}`);
  fs.writeFileSync(path.join(d, 'sec/two.tex'), 'It is 28.28.');
  fs.writeFileSync(path.join(d, 'sec/three.tex'), 'It is 71.77.');
  fs.writeFileSync(
    path.join(d, 'p.tex'),
    String.raw`\usepackage{amsmath,my}
rate 31.1$\pm$0.47 and $\sim$250 demos, 0.37, \bestacc, $10^{-7}$ and $2.5\times10^{-3}$
Scores +2.31 and $-4.42$. 40 layers. 1234567 tokens, 1{,}250 steps.
Batch sizes $k \in \{128,256,512\}$ of ResNet-50 and GPT-4o and ViT-L/14
\begin{comment}
77.77
\end{comment}
\iffalse 33.33 \fi \label{fig:4242} \includegraphics[width=0.48\textwidth]{a} \\[2.75pt]
\input sec/two
\import{sec/}{three}
\end{document}
58.58`,
  );
  const lines = paperLines(path.join(d, 'p.tex'));
  const of = (text: string, names = false) => checkFacts([{ at: 't', text }], lines, { names }).facts.map((f) => [f.text, f.status]);
  const one = (text: string) => of(text)[0]?.[1];

  it('reads numbers behind TeX commands, unicode exponents and bare powers of ten', () => {
    expect(of('31.1 ± 0.47, ~250')).toEqual([['31.1', 'found'], ['0.47', 'found'], ['250', 'found']]);
    expect(of(String.raw`gain $\pm0.77$ and $\approx88.88$`)).toEqual([['0.77', 'missing'], ['88.88', 'missing']]);
    expect([one('2.5×10⁻³'), one('0.0025'), one('2.5×10⁻⁹')]).toEqual(['found', 'found', 'missing']);
    expect([one('$10^{-7}$'), one('$10^{-9}$'), one(String.raw`$5\times10^{-9}$`)]).toEqual(['found', 'missing', 'missing']);
    expect([one('x99.9 faster'), one('MMLU 2048 samples'), one('top-1 1234.56789')]).toEqual(['missing', 'missing', 'missing']);
  });

  it('notices a turned sign and a count shown as a percentage', () => {
    expect([one('+2.31'), one('−2.31'), one('+4.42'), one('−4.42'), one('4.42'), one('40%')]).toEqual(['found', 'differs', 'differs', 'found', 'found', 'differs']);
    expect(of('10–20 of 128-256').map((f) => f[0])).toEqual(['20', '128', '256']);
  });

  it('knows lists, rounded large counts and grouped digits', () => {
    expect([one('128'), one('256'), one('512'), one('1.2M'), one('1.3K'), one('1 234 567')]).toEqual(['found', 'found', 'found', 'rounded', 'rounded', 'found']);
  });

  it('takes no evidence from what is not printed, and follows every way to include a file', () => {
    expect(['77.77', '33.33', '58.58', '4242', '0.48', '2.75'].map(one)).toEqual(Array(6).fill('missing'));
    expect(['28.28', '71.77', '93.7'].map(one)).toEqual(['found', 'found', 'found']);
  });

  it('matches whole names only', () => {
    expect(of('ResNet-50, ResNet-5, GPT-4, GPT-4o, ViT-L', true).filter((f) => /[A-Z]/.test(f[0]))).toEqual([['ResNet-50', 'found'], ['ResNet-5', 'missing'], ['GPT-4', 'missing'], ['GPT-4o', 'found'], ['ViT-L', 'found']]);
  });

  it('includes the points of a curve and the formulas of an SVG', () => {
    expect(shownTexts({ kind: 'poster', root: { kind: 'lines', series: [{ name: 's', color: 'ink', points: [[1, 91.91]], error: [0.61] }] } }).map((t) => t.text)).toEqual(['s', '1', '91.91', '0.61']);
    expect(svgTexts('<g data-a2f-tex="5\\times10^{-9}"/>')).toEqual([{ at: 'formula 1', text: '5\\times10^{-9}' }]);
  });
});
