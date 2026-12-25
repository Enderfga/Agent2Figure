import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { collectLatexMacros, expandLatexMacros } from './indexer.js';

/**
 * Looks up every number, and every name, that a figure, chart or poster shows in the paper it is
 * about. A number the paper does not have is the most common thing a language model makes up. Being
 * in the paper does not make a number right for its place, so each one comes with the line it was
 * found on.
 */

export interface PaperLine {
  file: string;
  line: number;
  text: string;
}

/** `differs`: the paper has the digits, but with the opposite sign or without the percent sign. */
export type FactStatus = 'found' | 'rounded' | 'rescaled' | 'differs' | 'missing';

export interface FactCheck {
  kind: 'number' | 'name';
  /** As written in the figure. */
  text: string;
  /** The field it stands in, and its whole text. */
  at: string;
  context: string;
  status: FactStatus;
  /** Where the paper has it, or for a missing number the closest one it has. */
  paper?: PaperLine;
  note?: string;
}

export interface FactReport {
  checked: number;
  /** Small whole numbers, which say too little to look up (step numbers, layer counts drawn). */
  skipped: number;
  facts: FactCheck[];
}

// ── numbers ──

interface Num {
  text: string;
  value: number;
  /** What one step of its last digit is worth: 0.1 for 63.9, 1e5 for 1.2M. */
  grain: number;
  percent: boolean;
  /** A sign written directly before it; `value` is without it. */
  sign: '' | '+' | '-';
  index: number;
}

const SUFFIX: Record<string, number> = { k: 1e3, m: 1e6, b: 1e9 };
const NUMBER =
  /(?:(?<![\w.])|(?<=(?<![A-Za-z_])x))(?:10\s*\^\s*\{?\s*(-?\d+)\s*\}?(?!\w)|(\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?|\.\d+)(?:\s*(?:×|x|\*)\s*10\s*\^?\s*\{?\s*(-?\d+)\s*\}?|e([-+]?\d+))?\s*(%|(?:[kKMB])(?![A-Za-z]))?)/g;

const SUPERSCRIPT = '⁰¹²³⁴⁵⁶⁷⁸⁹';

/** LaTeX and typographic forms of a number brought to plain ones: `9{,}684`, `63.9\%`, `$5\times10^{-5}$`, `10⁻³`. */
function plainNumbers(s: string): string {
  return s
    .replace(/[⁻⁺]?[⁰¹²³⁴⁵⁶⁷⁸⁹]+/g, (m) => `^{${[...m].map((c) => (c === '⁻' ? '-' : c === '⁺' ? '' : SUPERSCRIPT.indexOf(c))).join('')}}`)
    .replace(/\{,\}/g, ',')
    // Thin spaces between groups of three digits; plain ones only where there are several groups
    .replace(/(\d)(?:\\[,;]|[\u2009\u202F\u00A0])(?=\d{3}(?!\d))/g, '$1,')
    .replace(/(?<![\d.,] ?)\d{1,3}(?: \d{3}){2,}(?![\d.,]*\d)/g, (m) => m.replace(/ /g, ','))
    .replace(/\\[,;:!]|~/g, ' ')
    .replace(/\\%/g, '%')
    .replace(/\\(?:times|cdot)(?![A-Za-z])/g, '×')
    .replace(/\\(?:textbf|textit|underline|mathbf|bm|emph|text|mathrm)\s*\{([^{}]*)\}/g, '$1')
    // Whatever other command stands before a number is not part of it: \pm0.47, \sim250
    .replace(/\\[A-Za-z]+\*?/g, ' ')
    .replace(/[−–]/g, '-')
    .replace(/\$/g, '');
}

export function numbersIn(raw: string): Num[] {
  const s = plainNumbers(raw);
  const out: Num[] = [];
  for (const m of s.matchAll(NUMBER)) {
    const digits = m[1] !== undefined ? '1' : m[2].replace(/,/g, '');
    const exp = m[1] ?? m[3] ?? m[4];
    const unit = m[5];
    // Read as one literal: 5 * 10 ** -5 is not 5e-5
    let value = parseFloat(exp ? `${digits}e${parseInt(exp, 10)}` : digits);
    let grain = 10 ** (parseInt(exp ?? '0', 10) - (digits.split('.')[1] ?? '').length);
    if (unit && unit !== '%') {
      value *= SUFFIX[unit.toLowerCase()];
      grain *= SUFFIX[unit.toLowerCase()];
    }
    // A minus or plus is a sign where nothing it could join or subtract from stands before it
    const sign = /(?:^|[\s(|&{:,~])([-+])$/.exec(s.slice(0, m.index))?.[1] as '-' | '+' | undefined;
    out.push({ text: m[0].trim(), value, grain, percent: unit === '%', sign: sign ?? '', index: m.index });
  }
  return out;
}

const close = (a: number, b: number) => Math.abs(a - b) <= 1e-9 * Math.max(Math.abs(a), Math.abs(b));

/** `128,256,512` is a number with separators or a list: the numbers of the list. */
function listed(n: Num): Num[] {
  const parts = n.text.split(',');
  if (parts.length < 2 || !parts.every((p) => /^\d{3}$/.test(p))) return [];
  return parts.map((text, k) => ({ text, value: Number(text), grain: 1, percent: false, sign: '', index: n.index + 4 * k }));
}

// ── reading the paper ──

/** LaTeX source without what is not printed: comments, `\iffalse` parts and all after the document. Lines keep their numbers. */
function printedTex(text: string): string {
  const blank = (m: string) => m.replace(/[^\n]/g, '');
  return text
    .replace(/(^|[^\\])%.*$/gm, '$1')
    .replace(/\\begin\{comment\}[\s\S]*?\\end\{comment\}/g, blank)
    .replace(/\\iffalse\b[\s\S]*?\\(?:fi|else)\b/g, blank)
    .replace(/(\\end\{document\})[\s\S]*$/, (m, end: string) => end + blank(m.slice(end.length)));
}

/** A line without the arguments that hold keys, files and lengths. */
function withoutSettings(line: string): string {
  return line
    .replace(/\\(?:label|[A-Za-z]*ref|[cC]ite[A-Za-z]*\*?(?:\[[^\]]*\])*|url|includegraphics\*?(?:\[[^\]]*\])?|[vh]space\*?|cmidrule(?:\([^)]*\))?|cline|bibliography|input|include)\s*\{[^{}]*\}/g, ' ')
    .replace(/\\href\s*\{[^{}]*\}/g, ' ')
    .replace(/\\\\\s*\[[^\]]*\]/g, ' ')
    .replace(/\d*\.?\d+\s*\\(?:text|line|column|paper)(?:width|height)/g, ' ');
}

function texFiles(file: string, seen: Set<string>): string[] {
  const abs = path.resolve(file);
  if (seen.has(abs) || !fs.existsSync(abs) || !fs.statSync(abs).isFile()) return [];
  seen.add(abs);
  const out = [abs];
  for (const m of printedTex(fs.readFileSync(abs, 'utf-8')).matchAll(/\\(?:(?:input|include|subfile)\s*(?:\{([^}]+)\}|\s([^\s{}\\]+))|(?:sub)?import\*?\s*\{([^}]*)\}\s*\{([^}]+)\})/g)) {
    const named = m[4] !== undefined ? path.join(m[3].trim(), m[4].trim()) : (m[1] ?? m[2]).trim();
    for (const base of [path.dirname(abs), path.dirname([...seen][0])]) {
      for (const name of [named, `${named}.tex`]) out.push(...texFiles(path.resolve(base, name), seen));
    }
  }
  return out;
}

/** Style files beside the paper, which may define its macros. */
function styleFiles(files: string[], texts: string[]): string[] {
  const dir = path.dirname(files[0]);
  const names = texts.flatMap((t) => [...t.matchAll(/\\(?:usepackage|RequirePackage)(?:\[[^\]]*\])?\s*\{([^}]+)\}/g)].flatMap((m) => m[1].split(',')));
  return [...new Set(names.map((n) => path.resolve(dir, `${n.trim()}.sty`)))].filter((f) => fs.existsSync(f) && fs.statSync(f).isFile());
}

/** Every line of the paper, tables, captions and included files too, without comments and with macros expanded. */
export function paperLines(file: string): PaperLine[] {
  const ext = path.extname(file).toLowerCase();
  if (ext === '.pdf') {
    const text = execFileSync('pdftotext', ['-layout', file, '-'], { encoding: 'utf-8', maxBuffer: 1 << 26 });
    return text.split('\f').flatMap((page, p) => page.split('\n').map((t) => ({ file: path.basename(file), line: p + 1, text: t })));
  }
  const files = ext === '.tex' ? texFiles(file, new Set()) : [path.resolve(file)];
  const tex = ext === '.tex';
  const sources = files.map((f) => ({ f, text: tex ? printedTex(fs.readFileSync(f, 'utf-8')) : fs.readFileSync(f, 'utf-8') }));
  const macros = new Map<string, string>();
  if (tex) {
    const styles = styleFiles(files, sources.map((s) => s.text)).map((f) => fs.readFileSync(f, 'utf-8'));
    for (const text of [...styles, ...sources.map((s) => s.text)]) for (const [k, v] of collectLatexMacros(text)) macros.set(k, v);
  }
  return sources.flatMap((s) =>
    s.text.split(/\r?\n/).map((t, i) => {
      const bare = tex ? withoutSettings(t) : t;
      return { file: path.basename(s.f), line: i + 1, text: macros.size && bare.includes('\\') ? expandLatexMacros(bare, macros) : bare };
    }),
  );
}

// ── what a document shows ──

/** Fields that hold names of things in the file, not text a reader sees. */
const HIDDEN = new Set([
  'id', 'kind', 'src', 'from', 'to', 'use', 'class', 'role', 'icon', 'style', 'color', 'strongColor', 'captionColor', 'markerColor', 'fill', 'ink', 'stroke', 'mat', 'palette',
  'font', 'venue', 'density', 'provenance', 'evidence', 'colors', 'type', 'page', 'meta', 'version', 'data', 'widths', 'crop', 'align', 'justify', 'number', '$schema', 'peer', 'prompt',
  'columns', 'constraints', 'spans', 'highlight', 'shade', 'bar', 'captionStyle', 'discColor', 'rule', 'decimals',
]);
/** Numeric fields whose values are drawn. */
const DRAWN = new Set(['values', 'value', 'rows', 'x', 'y', 'data', 'points', 'error', 'errors', 'std']);

export interface ShownText {
  at: string;
  text: string;
}

/** The strings and data values a FigureSpec, ChartSpec or PosterSpec puts in front of a reader. */
export function shownTexts(doc: unknown): ShownText[] {
  const out: ShownText[] = [];
  const isPoster = typeof doc === 'object' && doc !== null && (doc as { kind?: unknown }).kind === 'poster';
  const walk = (v: unknown, at: string, key: string): void => {
    if (typeof v === 'string') out.push({ at, text: v });
    else if (typeof v === 'number') {
      if (DRAWN.has(key)) out.push({ at, text: String(v) });
    } else if (Array.isArray(v)) v.forEach((x, i) => walk(x, `${at}[${i}]`, key));
    else if (typeof v === 'object' && v !== null) {
      for (const [k, x] of Object.entries(v)) {
        // A poster table's headers are text; a figure's `columns` is a count
        if (HIDDEN.has(k) && !(k === 'columns' && Array.isArray(x)) && !(k === 'spans' && Array.isArray(x)) && !(k === 'data' && Array.isArray(x))) continue;
        walk(x, at ? `${at}.${k}` : k, k);
      }
    }
  };
  walk(doc, '', '');
  const title = (doc as { meta?: { title?: unknown } } | null)?.meta?.title;
  if (!isPoster && typeof title === 'string') out.push({ at: 'meta.title', text: title });
  return out;
}

/** The text of an SVG, one entry per `<text>`, and the source of the formulas this compiler drew as outlines. */
export function svgTexts(svg: string): ShownText[] {
  const plain = (s: string) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
  const texts = [...svg.matchAll(/<text\b[^>]*>([\s\S]*?)<\/text>/g)].map((m, i) => ({ at: `text ${i + 1}`, text: plain(m[1].replace(/<[^>]*>/g, '')) }));
  const math = [...svg.matchAll(/\sdata-a2f-tex="([^"]*)"/g)].map((m, i) => ({ at: `formula ${i + 1}`, text: plain(m[1]) }));
  return [...texts, ...math].filter((t) => t.text.trim());
}

// ── checking ──

/** Inline markup, sub- and superscripts, links and ids, none of which state a quantity. */
function readable(s: string): string {
  return s
    .replace(/https?:\/\/\S+|\b(?:www|github|arxiv)\.\S+/gi, ' ')
    .replace(/\barxiv[:\s]*\d{4}\.\d{4,5}/gi, ' ')
    // The venue a poster is shown at, which its paper has no reason to name
    .replace(/\b([A-Z][A-Za-z]*[A-Z])['’ -]?\s?(?:199|20[0-3])\d\b(?!\s+[a-z])/g, '$1')
    .replace(/\{(?:#[0-9A-Fa-f]{6}|[A-Za-z][\w-]*)\|/g, ' ')
    .replace(/[_^]\{[^{}]*\}|[_^]\w/g, (m, at: number, all: string) => (/10\s*$/.test(all.slice(0, at)) ? m : ' '))
    .replace(/\*\*|==/g, ' ');
}

const NAME = /(?<![\\\w])(?:[A-Z][a-z]*[A-Z0-9][\w]*(?:-\w+(?:\.\w+)*)*|[A-Z][a-z]+-(?:\w*\.)*\w*\d\w*(?:\.\w+)*|[a-z]+[A-Z]\w+)(?!\w)/g;

/**
 * Checks what `texts` say against the paper. Whole numbers up to ten without a unit are counted as
 * skipped. `names` also looks up capitalized technical names (models, datasets, modules).
 */
export function checkFacts(texts: ShownText[], paper: PaperLine[], opts?: { names?: boolean }): FactReport {
  const known: Array<Num & { line: PaperLine }> = [];
  for (const line of paper) for (const n of numbersIn(line.text)) for (const k of [n, ...listed(n)]) known.push({ ...k, line });
  const flat = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
  // Names by whole parts, one to five in a row: `LLaMA3` is in "LLaMA-3", `GPT-4` is not in "GPT-4o"
  const words = new Map<string, PaperLine>();
  if (opts?.names) {
    for (const line of paper) {
      const parts = line.text.match(/[A-Za-z0-9]+/g) ?? [];
      for (let a = 0; a < parts.length; a++) {
        let joined = '';
        for (let b = a; b < Math.min(parts.length, a + 5); b++) {
          joined += parts[b].toLowerCase();
          if (!words.has(joined)) words.set(joined, line);
        }
      }
    }
  }

  const facts: FactCheck[] = [];
  let skipped = 0;
  const seen = new Set<string>();
  for (const t of texts) {
    const s = readable(t.text);
    const shown = numbersIn(s).flatMap((n) => (known.some((k) => close(k.value, n.value)) || !listed(n).length ? [n] : listed(n)));
    for (const n of shown) {
      if (!n.sign && !n.percent && n.value <= 10 && /^\d+$/.test(n.text)) {
        skipped++;
        continue;
      }
      const key = `${t.at}|${n.text}|${n.index}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const base = { kind: 'number' as const, text: n.sign + n.text, at: t.at, context: t.text.slice(0, 160) };
      const same = known.filter((k) => close(k.value, n.value));
      // A loss shown as a gain, or 40 layers shown as 40%; a table may well leave out its percent signs
      const signed = same.filter((k) => (n.sign === '-') === (k.sign === '-') || !n.sign);
      const exact = signed.find((k) => k.percent === n.percent) ?? signed.find(() => !n.percent || n.grain < 1);
      if (exact) {
        facts.push({ ...base, status: 'found', paper: exact.line });
        continue;
      }
      if (same.length) {
        const k = signed[0] ?? same[0];
        facts.push({ ...base, status: 'differs', paper: k.line, note: `the paper has ${k.sign}${k.text}` });
        continue;
      }
      const rounded = known.find((k) => k.grain < n.grain * 0.999 && Math.abs(k.value - n.value) <= 0.5 * n.grain * 1.0001);
      if (rounded) {
        facts.push({ ...base, status: 'rounded', paper: rounded.line, note: `the paper says ${rounded.text}` });
        continue;
      }
      const scaled = known.find((k) => (close(k.value, n.value * 100) || close(k.value * 100, n.value)) && (k.percent || n.percent));
      if (scaled) {
        facts.push({ ...base, status: 'rescaled', paper: scaled.line, note: `the paper says ${scaled.text}` });
        continue;
      }
      const near = known.filter((k) => k.grain < 1 || k.value > 10).reduce<(typeof known)[number] | undefined>((a, b) => (!a || Math.abs(b.value - n.value) < Math.abs(a.value - n.value) ? b : a), undefined);
      facts.push({ ...base, status: 'missing', ...(near && Math.abs(near.value - n.value) <= 0.1 * Math.abs(n.value) ? { paper: near.line, note: `closest in the paper: ${near.text}` } : {}) });
    }
    if (!opts?.names) continue;
    for (const m of s.replace(/\$[^$]*\$/g, ' ').matchAll(NAME)) {
      const key = `name|${m[0]}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const f = flat(m[0]);
      // A word set in capitals for looks is not a name
      if (f.length < 2 || /^[A-Z]{6,}$/.test(m[0])) continue;
      const line = words.get(f) ?? words.get(`${f}s`) ?? words.get(f.replace(/s$/, ''));
      facts.push({ kind: 'name', text: m[0], at: t.at, context: t.text.slice(0, 160), status: line ? 'found' : 'missing', ...(line ? { paper: line } : {}) });
    }
  }
  return { checked: facts.length, skipped, facts };
}
