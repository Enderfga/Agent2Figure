import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { EvidenceUnit } from '../spec/schema.js';

export interface IndexedEvidence {
  sourcePath: string;
  units: EvidenceUnit[];
  topUnits: EvidenceUnit[];
}

/** Commands whose argument is not prose: dropped together with their argument. */
const DROP_WITH_ARG = [
  'cite', 'citep', 'citet', 'citealp', 'citeauthor', 'citeyear', 'ref', 'eqref', 'autoref', 'cref', 'Cref', 'pageref',
  'label', 'url', 'vspace', 'hspace', 'vspace\\*', 'hspace\\*', 'usepackage', 'documentclass', 'bibliographystyle',
  'bibliography', 'author', 'affil', 'affiliation', 'email', 'thanks', 'date', 'includegraphics', 'input', 'include',
];
/** Formatting commands whose argument is prose: replaced by the argument. */
const KEEP_ARG = [
  'textbf', 'textit', 'emph', 'texttt', 'textsc', 'textsf', 'textrm', 'textup', 'underline', 'mbox', 'text',
  'mathrm', 'mathbf', 'mathit', 'paragraph', 'subparagraph', 'footnote', 'title',
];
const DROP_BARE = ['maketitle', 'centering', 'noindent', 'newpage', 'clearpage', 'small', 'footnotesize', 'xspace', 'item', 'appendix', 'medskip', 'bigskip', 'smallskip'];

function cleanLatexText(raw: string): string {
  return raw
    .replace(/(^|[^\\])%.*$/gm, '$1') // strip comments
    .replace(/\\begin\{(figure|table|algorithm|tikzpicture|lstlisting)\*?\}[\s\S]*?\\end\{\1\*?\}/g, '')
    .replace(new RegExp(`\\\\(?:${DROP_WITH_ARG.join('|')})(?:\\[[^\\]]*\\])?\\{[^}]*\\}`, 'g'), '')
    .replace(new RegExp(`\\\\(?:${KEEP_ARG.join('|')})\\{([^}]*)\\}`, 'g'), '$1')
    .replace(new RegExp(`\\\\(?:${DROP_BARE.join('|')})\\b(\\{\\})?`, 'g'), '')
    .replace(/\\(begin|end)\{[^}]*\}/g, '')
    .replace(/~/g, ' ')
    .replace(/\\([%&#_$])/g, '$1')
    .replace(/\\\\/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/ ([.,;:!?)])/g, '$1') // space left where a citation or reference was removed
    .trim();
}

/**
 * Argument-free macros from \newcommand / \renewcommand / \providecommand / \def, e.g.
 * `\newcommand{\method}{FlowNav}`. Macros with arguments are left alone.
 */
export function collectLatexMacros(text: string): Map<string, string> {
  const macros = new Map<string, string>();
  const re = /\\(?:(?:re|provide)?newcommand\*?\s*\{?\\([A-Za-z]+)\}?(\s*\[\d\])?|def\s*\\([A-Za-z]+)(#\d)?)\s*\{/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    const name = m[1] ?? m[3];
    const hasArgs = Boolean(m[2] ?? m[4]);
    // Read the balanced {...} body that starts at the regex's final brace.
    let depth = 1;
    let i = re.lastIndex;
    const start = i;
    while (i < text.length && depth > 0) {
      if (text[i] === '\\') i++;
      else if (text[i] === '{') depth++;
      else if (text[i] === '}') depth--;
      i++;
    }
    if (depth !== 0) break;
    if (!hasArgs) macros.set(name, text.slice(start, i - 1).replace(/\\xspace\b/g, '').trim());
    re.lastIndex = i;
  }
  return macros;
}

/** Expands argument-free macros (a few passes, for macros defined in terms of others). */
export function expandLatexMacros(text: string, macros: Map<string, string>): string {
  if (macros.size === 0) return text;
  const names = [...macros.keys()].sort((a, b) => b.length - a.length).map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const re = new RegExp(`\\\\(${names.join('|')})(?![A-Za-z])(\\{\\})?`, 'g');
  let out = text;
  for (let pass = 0; pass < 4; pass++) {
    const next = out.replace(re, (_m, name: string) => macros.get(name) ?? '');
    if (next === out) break;
    out = next;
  }
  return out;
}

/**
 * The body of a LaTeX document: macros from the whole file are expanded, then everything before
 * \begin{document} (class, packages, macro definitions, title block) and after \end{document} is
 * dropped. Text without \begin{document} (an \input fragment, Markdown) is returned expanded.
 */
export function latexBody(text: string): string {
  const macros = collectLatexMacros(text);
  const begin = text.search(/\\begin\{document\}/);
  let body = begin >= 0 ? text.slice(begin).replace(/^\\begin\{document\}/, '') : text;
  const end = body.search(/\\end\{document\}/);
  if (end >= 0) body = body.slice(0, end);
  // Macro definitions inside the body are not prose either.
  body = body.replace(/^\s*\\(?:(?:re|provide)?newcommand|def)\b.*$/gm, '');
  // Floats are not running text (and may contain blank lines); keep only their captions, each on a
  // line of its own that the indexer turns into a caption unit.
  body = body.replace(/\\begin\{(figure|table|algorithm)\*?\}[\s\S]*?\\end\{\1\*?\}/g, (env) => {
    const caption = braceArgument(env, env.indexOf('\\caption'));
    return caption ? `\n\n${CAPTION_MARK}${caption.replace(/\s+/g, ' ')}\n\n` : '\n';
  });
  return expandLatexMacros(body, macros);
}

const CAPTION_MARK = '\u0000caption:';

/** The balanced {...} argument of the command starting at `at` (skipping an optional [...] argument). */
function braceArgument(text: string, at: number): string | null {
  if (at < 0) return null;
  let i = text.indexOf('{', at);
  const bracket = text.indexOf('[', at);
  if (bracket >= 0 && bracket < i) {
    const close = text.indexOf(']', bracket);
    if (close < 0) return null;
    i = text.indexOf('{', close);
  }
  if (i < 0) return null;
  let depth = 0;
  for (let j = i; j < text.length; j++) {
    if (text[j] === '\\') {
      j++;
      continue;
    }
    if (text[j] === '{') depth++;
    else if (text[j] === '}' && --depth === 0) return text.slice(i + 1, j);
  }
  return null;
}

function expandLatexIncludes(text: string, baseDir: string, visited: Set<string>, depth = 0): string {
  if (depth > 8) return text;
  return text.replace(/\\(?:input|include)\{([^}]+)\}/g, (full, target: string) => {
    const clean = target.trim();
    const candidates = [
      path.resolve(baseDir, clean),
      path.resolve(baseDir, `${clean}.tex`),
    ];
    for (const cand of candidates) {
      if (fs.existsSync(cand) && fs.statSync(cand).isFile() && !visited.has(cand)) {
        visited.add(cand);
        const child = fs.readFileSync(cand, 'utf-8');
        return '\n' + expandLatexIncludes(child, path.dirname(cand), visited, depth + 1) + '\n';
      }
    }
    return full;
  });
}

function readSourceText(inputPath: string): string {
  const ext = path.extname(inputPath).toLowerCase();
  if (ext === '.pdf') {
    try {
      return execFileSync('pdftotext', [inputPath, '-'], { encoding: 'utf-8', maxBuffer: 20 * 1024 * 1024 });
    } catch (err) {
      throw new Error(`Failed to extract text from PDF via pdftotext: ${(err as Error).message}`);
    }
  }
  const abs = path.resolve(inputPath);
  const raw = fs.readFileSync(abs, 'utf-8');
  if (ext === '.tex') {
    return latexBody(expandLatexIncludes(raw, path.dirname(abs), new Set([abs])));
  }
  return raw;
}

function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 3);
}

/**
 * Deterministic paper evidence indexer (`IndexEvidence(X)` in Algorithm 1).
 * Parses LaTeX / Markdown / PDF text into section-tagged evidence units and retrieves
 * the most relevant units for a target caption or query.
 */
export function indexEvidenceFromFile(inputPath: string, query: string, maxTopUnits = 30): IndexedEvidence {
  const raw = readSourceText(inputPath);
  return indexEvidenceFromText(raw, query, inputPath, maxTopUnits);
}

export function indexEvidenceFromText(
  rawText: string,
  query: string,
  sourcePath = '<inline>',
  maxTopUnits = 30,
): IndexedEvidence {
  const units: EvidenceUnit[] = [];
  // Text before the first heading belongs to no section. It keeps the 'Overview' label, but the label
  // is not a heading of the paper, so ranking ignores it: no section bonus and no section tokens. A
  // real heading of the same name (\subsection{Overview}, ## Overview) is ranked like any heading.
  const UNTITLED_LABEL = 'Overview';
  let currentSection = UNTITLED_LABEL;
  let underHeading = false;
  const untitled = new Set<EvidenceUnit>();
  let beforeAbstract: { section: string; underHeading: boolean } | null = null;
  let counter = 1;
  const addUnit = (unit: EvidenceUnit) => {
    units.push(unit);
    if (!underHeading) untitled.add(unit);
  };
  // A raw .tex string passed in directly may still carry its preamble.
  if (/\\begin\{document\}/.test(rawText)) rawText = latexBody(rawText);

  // Walk lines to track section headings, extract equations in-section, and extract clean sentences
  const lines = rawText.split(/\r?\n/);
  let paraBuf: string[] = [];
  let inEqEnv: string | null = null;
  let eqBuf: string[] = [];

  const flushParagraph = () => {
    if (paraBuf.length === 0) return;
    const cleaned = cleanLatexText(paraBuf.join(' '));
    paraBuf = [];
    if (cleaned.length < 20) return;
    const sentences = cleaned.split(/(?<=[.!?])\s+(?=[A-Z0-9])/);
    for (const s of sentences) {
      const trimmed = s.trim();
      if (trimmed.length >= 25) {
        addUnit({
          id: `u_${counter++}`,
          kind: 'sentence',
          section: currentSection,
          text: trimmed.slice(0, 420),
        });
      }
    }
  };

  for (const line of lines) {
    if (inEqEnv) {
      const endRe = new RegExp(`\\\\end\\{${inEqEnv}\\*?\\}`);
      const endMatch = line.match(endRe);
      if (endMatch) {
        eqBuf.push(line.slice(0, endMatch.index));
        const eq = eqBuf.join(' ').replace(/\s+/g, ' ').trim();
        if (eq.length >= 4) {
          addUnit({
            id: `eq_${counter++}`,
            kind: 'equation',
            section: currentSection,
            text: eq.slice(0, 320),
          });
        }
        inEqEnv = null;
        eqBuf = [];
      } else {
        eqBuf.push(line);
      }
      continue;
    }

    const eqStart = line.match(/\\begin\{(equation|align|gather)\*?\}(.*)$/);
    if (eqStart) {
      flushParagraph();
      const envName = eqStart[1];
      const rest = eqStart[2] ?? '';
      const sameLineEnd = rest.match(new RegExp(`\\\\end\\{${envName}\\*?\\}`));
      if (sameLineEnd) {
        const eq = rest.slice(0, sameLineEnd.index).replace(/\s+/g, ' ').trim();
        if (eq.length >= 4) {
          addUnit({
            id: `eq_${counter++}`,
            kind: 'equation',
            section: currentSection,
            text: eq.slice(0, 320),
          });
        }
      } else {
        inEqEnv = envName;
        eqBuf = [rest];
      }
      continue;
    }

    if (line.startsWith(CAPTION_MARK)) {
      flushParagraph();
      const caption = cleanLatexText(line.slice(CAPTION_MARK.length));
      if (caption.length >= 10) {
        addUnit({ id: `cap_${counter++}`, kind: 'caption', section: currentSection, text: caption.slice(0, 420) });
      }
      continue;
    }
    if (/\\begin\{abstract\}/.test(line)) {
      flushParagraph();
      beforeAbstract = { section: currentSection, underHeading };
      currentSection = 'Abstract';
      underHeading = true;
      const rest = line.replace(/^.*\\begin\{abstract\}/, '');
      if (rest.trim()) paraBuf.push(rest);
      continue;
    }
    if (/\\end\{abstract\}/.test(line)) {
      const before = line.replace(/\\end\{abstract\}.*$/, '');
      if (before.trim()) paraBuf.push(before);
      flushParagraph();
      if (beforeAbstract) {
        currentSection = beforeAbstract.section;
        underHeading = beforeAbstract.underHeading;
      }
      beforeAbstract = null;
      continue;
    }

    const texSec = line.match(/\\(?:sub)*section\*?\{([^}]+)\}/);
    const mdSec = line.match(/^#{1,4}\s+(.+)$/);
    if (texSec) {
      flushParagraph();
      currentSection = texSec[1].trim();
      underHeading = true;
      continue;
    }
    if (mdSec) {
      flushParagraph();
      currentSection = mdSec[1].trim();
      underHeading = true;
      continue;
    }
    if (line.trim() === '') {
      flushParagraph();
    } else {
      paraBuf.push(line);
    }
  }
  flushParagraph();

  // Rank by deterministic token overlap + method/architecture section bonus
  const queryTokens = new Set(tokenize(query));
  const scored = units.map((u, idx) => {
    const heading = untitled.has(u) ? '' : (u.section ?? '');
    const uTokens = tokenize(u.text + ' ' + heading);
    let overlap = 0;
    for (const t of uTokens) {
      if (queryTokens.has(t)) overlap++;
    }
    const secBoost = /method|approach|architecture|framework|model|overview|pipeline|system/i.test(heading) ? 2 : 0;
    const eqBoost = u.kind === 'equation' ? 1 : 0;
    return { u, idx, score: overlap * 3 + secBoost + eqBoost };
  });

  scored.sort((a, b) => b.score - a.score || a.idx - b.idx);
  const topUnits = scored
    .slice(0, maxTopUnits)
    .sort((a, b) => a.idx - b.idx)
    .map((x) => x.u);

  return { sourcePath, units, topUnits };
}
