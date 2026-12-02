import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { collectLatexMacros, expandLatexMacros, indexEvidenceFromFile, indexEvidenceFromText } from '../src/index.js';

const PAPER = String.raw`\documentclass[10pt,twocolumn]{article}
\usepackage{amsmath,amssymb}
\usepackage[pagebackref,breaklinks,colorlinks]{hyperref}
\newcommand{\method}{FlowNav}
\newcommand{\enc}{frozen ViT\xspace}
\newcommand{\vect}[1]{\mathbf{#1}}
\title{\method: Flow Navigation}
\author{Anon}
\begin{document}
\maketitle
\begin{abstract}
We propose \method{}, a navigation policy built on a \enc encoder and a flow-matching head.
\end{abstract}
\section{Introduction}
Navigation needs long horizons. Prior work uses diffusion policies with many steps.

\section{Method}
Our encoder is a \enc that maps RGB frames to tokens~\cite{dosovitskiy2021}.
\begin{figure}[t]
\centering
\includegraphics[width=\linewidth]{fig1.pdf}

\caption{Overview of \method: the \enc feeds a flow-matching action head.}
\label{fig:overview}
\end{figure}
A flow-matching head predicts actions in four steps (Sec.~\ref{sec:exp}).
\end{document}
Trailing notes after the document end.
`;

describe('evidence indexer on a LaTeX paper', () => {
  it('skips the preamble and anything after \\end{document}', () => {
    const r = indexEvidenceFromText(PAPER, 'frozen ViT encoder');
    const all = r.units.map((u) => u.text).join('\n');
    expect(all).not.toMatch(/documentclass|usepackage|newcommand|\\title|\\author|maketitle|Trailing notes/);
    expect(r.topUnits.every((u) => !u.text.includes('\\'))).toBe(true);
  });

  it('expands argument-free macros and keeps macros with arguments as written', () => {
    const r = indexEvidenceFromText(PAPER, 'frozen ViT encoder');
    expect(r.units[0]).toMatchObject({ section: 'Abstract', text: 'We propose FlowNav, a navigation policy built on a frozen ViT encoder and a flow-matching head.' });
    expect(r.units.find((u) => u.section === 'Method')?.text).toBe('Our encoder is a frozen ViT that maps RGB frames to tokens.');
    const macros = collectLatexMacros(PAPER);
    expect([...macros.entries()]).toEqual([
      ['method', 'FlowNav'],
      ['enc', 'frozen ViT'],
    ]);
    expect(expandLatexMacros(String.raw`\method{} and \methods`, macros)).toBe(String.raw`FlowNav and \methods`);
  });

  it('turns figure captions into caption units and drops the rest of the float', () => {
    const r = indexEvidenceFromText(PAPER, 'overview');
    const captions = r.units.filter((u) => u.kind === 'caption');
    expect(captions.map((u) => u.text)).toEqual(['Overview of FlowNav: the frozen ViT feeds a flow-matching action head.']);
    expect(r.units.some((u) => /includegraphics|fig1\.pdf|centering/.test(u.text))).toBe(false);
    expect(r.units.some((u) => u.text.startsWith('A flow-matching head predicts actions in four steps (Sec.).'))).toBe(true);
  });

  it('gives text before the first heading no section bonus', () => {
    const md = 'Intro text that mentions nothing relevant at all here.\n\n# Results\nA sentence about tables and numbers only.\n';
    const r = indexEvidenceFromText(md, 'unrelated query words', '<md>', 1);
    // Equal scores: document order decides, not a bonus for the unnamed first section.
    expect(r.topUnits[0].text).toMatch(/^Intro text/);
    const scored = indexEvidenceFromText('Preamble-free text about an encoder module here.\n\n# Method\nThe encoder module is described here too.\n', 'encoder module', '<md>', 1);
    expect(scored.topUnits[0].section).toBe('Method');
    // The unnamed first section's label is not a heading: a query word that matches it scores nothing
    // (otherwise 'overview' would lift the first sentence to a tie it wins on document order).
    const labelled = indexEvidenceFromText('An encoder sentence before any heading appears.\n\n# Results\nAn encoder module sentence in the results.\n', 'overview encoder module', '<md>', 1);
    expect(labelled.topUnits[0].section).toBe('Results');
  });

  it('ranks a real Overview heading like any method heading', () => {
    const tex = String.raw`\documentclass{article}
\newcommand{\method}{FlowNav}
\begin{document}
\section{Introduction}
We study robots that navigate kitchens with a planner.

\section{Related Work}
A planner encoder waypoints baseline from prior work exists.

\section{Method}
\subsection{Overview}
The encoder feeds a planner that emits waypoints.

\end{document}
`;
    const r = indexEvidenceFromText(tex, 'encoder planner waypoints', '<tex>', 1);
    expect(r.topUnits.map((u) => `${u.section} | ${u.text}`)).toEqual(['Overview | The encoder feeds a planner that emits waypoints.']);
    const md = indexEvidenceFromText('# Related Work\nA planner encoder baseline exists.\n\n## Overview\nThe encoder feeds a planner.\n', 'encoder planner', '<md>', 1);
    expect(md.topUnits[0].section).toBe('Overview');
  });

  it('restores the unnamed section after an abstract that precedes every heading', () => {
    const tex = String.raw`\begin{document}
\begin{abstract}
An abstract sentence about an encoder.
\end{abstract}
A teaser sentence about an encoder after the abstract.

\section{Results}
A results sentence about an encoder.
\end{document}
`;
    const r = indexEvidenceFromText(tex, 'overview encoder', '<tex>', 3);
    expect(r.units.map((u) => u.section)).toEqual(['Abstract', 'Overview', 'Results']);
    // Equal scores everywhere: the untitled teaser sentence gets no bonus and no tokens from its label.
    const top = indexEvidenceFromText(tex, 'overview encoder', '<tex>', 1);
    expect(top.topUnits[0].section).toBe('Abstract');
  });

  it('follows \\input from a main file and still drops the preamble', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'a2f-index-'));
    try {
      fs.mkdirSync(path.join(dir, 'sections'));
      fs.writeFileSync(path.join(dir, 'sections', 'method.tex'), String.raw`\section{Method}` + '\nThe \\method planner writes a coordinate-free specification.\n');
      fs.writeFileSync(
        path.join(dir, 'main.tex'),
        String.raw`\documentclass{article}\newcommand{\method}{Agent2Figure}` + '\n\\begin{document}\n\\input{sections/method}\n\\end{document}\n',
      );
      const r = indexEvidenceFromFile(path.join(dir, 'main.tex'), 'planner specification');
      expect(r.units.map((u) => u.text)).toEqual(['The Agent2Figure planner writes a coordinate-free specification.']);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
