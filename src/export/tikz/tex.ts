/**
 * Labels and formulas as LaTeX source. A label arrives laid out (parseTextElement, shared with the
 * SVG writer), so what it says, which parts are math and how its scripts sit are decided in one
 * place; this file only spells that out in TeX. Positions come from the drawing, widths from TeX.
 */

import { COLORS as MATHJAX_COLORS } from 'mathjax-full/js/input/tex/color/ColorConstants.js';
import { parseColor, rgbHex } from '../../audit/svg-style.js';
import type { TextElement } from '../../compiler/emit/text.js';
import { SAFE_PAINT, texAccentsFromUnicode } from '../../compiler/math.js';
import { SCRIPT_SHIFT, stripXmlIllegal } from '../../compiler/rich-text.js';
import type { RichMathItem, RichTextItem } from '../../compiler/text-measure.js';
import { LABEL_NAME, forbidden, ownCommands } from './formula-guard.js';
import { GUARD, bracedScripts, commandPattern, groupEnd, mathAlphabets, tokenEnd, unwritable } from './math-commands.js';
import { CHARACTER_COMMANDS, escapeTexText, mathCommand } from './unicode.js';

/** A length or size for TeX source: at most two decimals, no trailing zeros. */
export function num(v: number, decimals = 2): string {
  // Only zeros after a decimal point go: 70 stays 70
  const s = decimals > 0 ? v.toFixed(decimals).replace(/\.?0+$/, '') : v.toFixed(0);
  return s === '-0' || s === '' ? '0' : s;
}

/** xcolor's base names that mean the same color in CSS, which MathJax follows. Its cyan, magenta and yellow are CMYK ones. */
const SHARED_COLORS = new Set(['black', 'white', 'red', 'blue']);

/** Display environments that only work outside `$…$`, and the form of each that works inside. */
const INNER_ENVIRONMENTS: Record<string, string> = {
  align: 'aligned',
  'align*': 'aligned',
  alignat: 'alignedat',
  'alignat*': 'alignedat',
  gather: 'gathered',
  'gather*': 'gathered',
  multline: 'gathered',
  'multline*': 'gathered',
  eqnarray: 'aligned',
  'eqnarray*': 'aligned',
  flalign: 'aligned',
  'flalign*': 'aligned',
  // Allowed only inside another display environment, which the export takes away
  split: 'aligned',
};

/** Commands whose last argument is text, not math, and how many color arguments come before it. */
const TEXT_ARGUMENTS: Record<string, number> = {
  text: 0, textrm: 0, textbf: 0, textit: 0, textsf: 0, texttt: 0, textnormal: 0, textup: 0, mbox: 0, hbox: 0, fbox: 0, framebox: 0,
  colorbox: 1,
  fcolorbox: 2,
};

/** Where a text argument opens, once colors are xcolor's. */
const COLOR = String.raw`\{(?:\[HTML\])?\{[^{}]*\}\}`;
const TEXT_ARGUMENT = new RegExp(
  // Not the second backslash of a row break: \\text there is the letters t, e, x, t
  String.raw`(?<=(?:^|[^\\])(?:\\\\)*)\\(?:(?:text|textrm|textbf|textit|textsf|texttt|textnormal|textup|mbox|hbox|atffbox)|colorbox(?:\[HTML\])?\{[^{}]*\}|fcolorbox(?:\[HTML\])?\{[^{}]*\}(?:\[HTML\])?\{[^{}]*\}` +
    String.raw`|atfclearbox\{[\d.]+\}${COLOR}|atfclearframebox${COLOR}\{[\d.]+\}\{[\d.]+\}${COLOR})\s*$`,
);

/** The commands this file and math-commands.ts write that MathJax does not have, with those for characters. */
const WRITTEN: ReadonlySet<string> = new Set([
  ...CHARACTER_COMMANDS,
  'atfnewcommand', 'atfboxed', 'atffbox', 'atfllap', 'atfrlap', 'atfvcenter', 'atfopacity', 'atftextcolor', 'atfclearbox', 'atfclearframebox',
]);

/**
 * A formula MathJax typeset, as source LaTeX typesets the same way inside `$…$`: Unicode letters and
 * operators as commands, CSS colors as xcolor ones, and the inner form of display environments.
 */
export function mathSource(tex: string): { tex: string; unmapped: string[] } {
  const unmapped: string[] = [];
  let seeThrough = false;
  const source = ownCommands(operatorsFirst(displayLines(textArgumentsAndComments(texAccentsFromUnicode(stripXmlIllegal(tex).normalize('NFC').trim())))));
  const src = bracedScripts(mathAlphabets(writable(source)))
    .replace(/\s+/g, ' ')
    .replace(new RegExp(`${GUARD}\\\\(begin|end)\\{(equation|displaymath|math)\\*?\\}`, 'g'), '')
    .replace(new RegExp(`${GUARD}\\\\(begin|end)\\{([a-z]+\\*?)\\}`, 'g'), (all, cmd: string, env: string) =>
      INNER_ENVIRONMENTS[env] ? `\\${cmd}{${INNER_ENVIRONMENTS[env]}}` : all,
    )
    // MathJax reads a point as a tenth of the font size, TeX as a fixed length
    .replace(new RegExp(`(\\\\\\\\\\s*\\[|${GUARD}\\\\hspace\\*?\\{)\\s*(-?[\\d.]+)\\s*pt\\s*(?=[\\]}])`, 'g'), (_all, open: string, n: string) => `${open}${num(Number(n) / 10, 3)}em`)
    // As wide as MathJax sets it; amsmath's has another space on each side
    .replace(commandPattern('colon'), '\\mathpunct{:}')
    .replace(new RegExp(`${GUARD}\\\\(?:(?:label|tag\\*?)\\{[^{}]*\\}|(?:nonumber|notag)(?![A-Za-z]))`, 'g'), '')
    // With MathJax's padding and line
    .replace(commandPattern('fbox|framebox|boxed'), (_all, cmd: string) => (cmd === 'boxed' ? '\\atfboxed' : '\\atffbox'))
    .replace(new RegExp(`${GUARD}\\\\begin\\{(array|subarray)\\}\\s*\\{((?:[^{}]|\\{[^{}]*\\})*)\\}`, 'g'), (_all, env: string, spec: string) => {
      if (spec.includes(':')) throw new Error('an array with dashed rules');
      // A subarray has no rules in LaTeX; MathJax draws a double one as one
      return `\\begin{${env}}{${env === 'array' ? spec.replace(/\|[\s|]*\|/g, '|') : spec.replace(/\|/g, '')}}`;
    })
    .replace(new RegExp(`${GUARD}\\\\hline(?:\\s*\\\\hline)+(?![A-Za-z])`, 'g'), '\\hline')
    // MathJax sets what these hold as math, in the style around them; LaTeX's take text
    .replace(commandPattern('llap|rlap|vcenter'), (_all, cmd: string) => `\\atf${cmd}`)
    .replace(new RegExp(`${GUARD}\\\\(?:fcolorbox\\s*\\{([^{}]*)\\}\\s*\\{([^{}]*)\\}|(color|textcolor|colorbox)\\s*\\{([^{}]*)\\})`, 'g'), (_all, f: string | undefined, b: string, cmd: string, value: string) => {
      if (f !== undefined) {
        const frame = colorArgument(f, tex) ?? { arg: '{.}', alpha: 1 };
        // A background that is no color is left out, as with \colorbox below
        const back = colorArgument(b, tex) ?? { arg: '{white}', alpha: 0 };
        if (frame.alpha < 1 || back.alpha < 1 || seeThrough) {
          seeThrough ||= frame.alpha < 1 || back.alpha < 1;
          return `\\atfclearframebox{${frame.arg}}{${num(frame.alpha, 3)}}{${num(back.alpha, 3)}}{${back.arg}}`;
        }
        // xcolor reads the background in the frame's model unless it has one of its own
        if (frame.arg.startsWith('[') && !back.arg.startsWith('[')) return `\\definecolor{atfframe}${frame.arg.replace('[HTML]', '{HTML}')}\\fcolorbox{atfframe}${back.arg}`;
        return `\\fcolorbox${frame.arg}${back.arg}`;
      }
      const color = colorArgument(value, tex);
      // As the compiler: text in what is no color takes the text color, and such a background is left out
      if (color === null) return cmd === 'colorbox' ? '\\mbox' : `\\${cmd}{.}`;
      // After a color one sees through, an opaque one sets its opacity back
      if (color.alpha >= 1 && !seeThrough) return `\\${cmd}${color.arg}`;
      seeThrough ||= color.alpha < 1;
      const alpha = num(color.alpha, 3);
      if (cmd === 'color') return `\\atfopacity{${alpha}}\\color${color.arg}`;
      return cmd === 'textcolor' ? `\\atftextcolor{${alpha}}{${color.arg}}` : `\\atfclearbox{${alpha}}{${color.arg}}`;
    });
  let out = '';
  // For each open brace: does it hold text, and is a formula open in that text?
  const groups: { text: boolean; math: boolean }[] = [];
  const chars = [...src];
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i];
    const group = groups[groups.length - 1];
    const text = group?.text ?? false;
    if (ch === '\\') {
      if (text && (chars[i + 1] === '(' || chars[i + 1] === ')')) group.math = chars[i + 1] === '(';
      out += ch + (chars[++i] ?? '');
      continue;
    }
    const inText = text && !group.math;
    if (ch === '{') groups.push({ text: inText || TEXT_ARGUMENT.test(out), math: false });
    else if (ch === '}') groups.pop();
    else if (ch === '$' && text) group.math = !group.math;
    if (ch <= '~') {
      out += ch;
      continue;
    }
    if (inText) {
      const t = escapeTexText(ch);
      unmapped.push(...t.unmapped);
      out += t.tex;
      continue;
    }
    // MathJax draws this one as the narrow slashed zero; the figure's text fonts draw a circle
    const command = ch === '∅' ? '\\emptyset' : (mathCommand(ch) ?? plainInMath(ch));
    if (command === null) unmapped.push(ch);
    out += command ?? ch;
    // A command name ends at the first non-letter: keep a following letter out of it
    if (command && /\\[A-Za-z]+$/.test(command) && /[A-Za-z]/.test(chars[i + 1] ?? '')) out += ' ';
  }
  const no = forbidden(out, WRITTEN);
  if (no) throw new Error(`a formula with ${no}, which MathJax does not check and LaTeX might act on`);
  return { tex: out.trim(), unmapped: [...new Set(unmapped)] };
}

/** MathJax's sizes, for a length: a point is a tenth of the font size, a math unit an eighteenth. */
const EM: Record<string, number> = { em: 1, pt: 0.1, mu: 1 / 18 };

/**
 * A formula in the commands LaTeX reads as MathJax does. `\newcommand` and `\renewcommand` define a
 * command for this formula alone, as in MathJax, whatever LaTeX already has under that name. A command
 * LaTeX lacks or reads otherwise makes the label an image (the caller catches the error).
 */
function writable(src: string): string {
  const s = src
    .replace(commandPattern('(?:re)?newcommand'), (all, _cmd: string, at: number) => {
      if (!/^\s*(?:\{\s*\\[A-Za-z]+\s*\}|\\[A-Za-z]+)/.test(src.slice(at + all.length)))
        throw new Error(`a formula whose ${all} does not name a command`);
      return '\\atfnewcommand';
    })
    .replace(commandPattern('lt|gt'), (_all, cmd: string) => (cmd === 'lt' ? '<' : '>'))
    // Lengths as MathJax reads them, without its braces; a math kern or skip in math units
    .replace(
      new RegExp(`${GUARD}\\\\(kern|hskip|mkern|mskip|mspace)\\s*(\\{)?\\s*(-?[\\d.]+)\\s*(em|pt|mu|ex)\\s*(\\})?`, 'g'),
      (all, cmd: string, open: string | undefined, n: string, unit: string, close: string | undefined) => {
        // No length is no length in any unit: text in a formula has {\kern0pt} between characters
        if (Number(n) === 0) return all;
        const math = cmd !== 'kern' && cmd !== 'hskip';
        const length = unit === 'ex' && !math ? `${n}ex` : math ? `${num((unit === 'ex' ? 0.43 : EM[unit]) * 18 * Number(n), 3)}mu` : `${num(EM[unit] * Number(n), 3)}em`;
        const rest = open && !close ? '{' : !open && close ? '}' : '';
        return cmd === 'mspace' ? `\\mspace{${length}}${rest}` : `\\${cmd}${length} ${rest}`;
      },
    );
  const bad = commandPattern('DeclareMathOperator').test(s) ? '\\DeclareMathOperator without a command name' : unwritable(s);
  if (bad) throw new Error(`a formula with ${bad}, which LaTeX lacks or reads in another way`);
  return s;
}

/** Spaces, dashes and Latin letters beyond ASCII, inside math. */
function plainInMath(ch: string): string | null {
  if (/\s/.test(ch)) return '\\,';
  if (ch === '–' || ch === '—') return '\\text{' + ch + '}';
  if (ch === '…') return '\\ldots';
  const t = escapeTexText(ch);
  return t.unmapped.length === 0 ? `\\text{${t.tex}}` : null;
}

/**
 * A color of `\color` and its kin as xcolor reads it, with its opacity, or null for a value the compiler
 * does not draw (and reports). Names resolve as MathJax resolves them: the formula's own, then the dvips
 * names of its color package (ForestGreen), then CSS ones.
 */
function colorArgument(value: string, formula: string): { arg: string; alpha: number } | null {
  if (formula.includes(`\\definecolor{${value}}`)) return { arg: `{${value}}`, alpha: 1 };
  const dvips = MATHJAX_COLORS.get(value);
  if (dvips) return { arg: `[HTML]{${dvips.slice(1).toUpperCase()}}`, alpha: 1 };
  if (SHARED_COLORS.has(value)) return { arg: `{${value}}`, alpha: 1 };
  if (!SAFE_PAINT.test(value)) return null;
  const c = parseColor(value);
  return c.rgb ? { arg: `[HTML]{${rgbHex(c.rgb).slice(1).toUpperCase()}}`, alpha: c.alpha } : null;
}

/**
 * TeX comments taken out, and the argument of `\text` and its kin as LaTeX text that says what MathJax
 * draws there. A color argument stays as it is: a CSS color may hold `%`.
 */
function textArgumentsAndComments(src: string): string {
  let out = '';
  let i = 0;
  // The end of the brace group that comes next, after any spaces, or -1. MathJax also takes a single
  // token for an argument of \text and its kin: \colorbox[HTML]{…} has the color [ and the text H.
  const nextGroup = (from: number, token: boolean) => {
    const at = from + (/^\s*/.exec(src.slice(from))?.[0].length ?? 0);
    if (src[at] === '{') return { at, end: groupEnd(src, at), single: false };
    const single = token && at < src.length && src[at] !== '}' && src[at] !== '%';
    return { at, end: single ? tokenEnd(src, at) : -1, single };
  };
  while (i < src.length) {
    const ch = src[i];
    if (ch === '%') {
      // Up to and with the end of the line, as TeX reads it
      while (i < src.length && src[i] !== '\n') i++;
      continue;
    }
    if (ch !== '\\') {
      out += ch;
      i++;
      continue;
    }
    const name = /^[A-Za-z]+/.exec(src.slice(i + 1))?.[0];
    if (!name) {
      out += src.slice(i, i + 2);
      i += 2;
      continue;
    }
    out += `\\${name}`;
    i += 1 + name.length;
    const text = TEXT_ARGUMENTS[name] !== undefined;
    const colors = TEXT_ARGUMENTS[name] ?? (name === 'color' || name === 'textcolor' ? 1 : 0);
    let complete = true;
    for (let n = 0; n < colors && complete; n++) {
      const { at, end, single } = nextGroup(i, text && name !== 'framebox');
      complete = end > 0;
      if (complete) {
        out += single ? `{${src.slice(at, end)}}` : src.slice(i, end);
        i = end;
      }
    }
    if (!complete || !text) continue;
    // MathJax's \framebox reads [width] first: such a one is left to make the label an image
    if (name === 'framebox' && /^\s*\[/.test(src.slice(i))) continue;
    const { at, end, single } = nextGroup(i, true);
    if (end < 0) continue;
    out += `${single ? '' : src.slice(i, at)}{${textArgument(single ? src.slice(at, end) : src.slice(at + 1, end - 1))}}`;
    i = end;
  }
  return out;
}

/**
 * A text argument as MathJax reads it (ParseUtil.internalMath): `$…$` and `\(…\)` are math, `\ref` and
 * `\eqref` refer, `\$ \{ \} \\` are the character, and everything else is drawn as it is, backslashes and
 * braces too.
 */
function textArgument(text: string): string {
  let out = '';
  let run = '';
  const flush = () => {
    out += escapeTexText(run).tex;
    run = '';
  };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const inline = ch === '\\' && text[i + 1] === '(';
    if (ch === '$' || inline) {
      // The math ends at the first `$` or `\)` outside its braces
      let depth = 0;
      let end = -1;
      for (let k = i + (inline ? 2 : 1); k < text.length && end < 0; k++) {
        if (text[k] === '\\') {
          if (inline && text[k + 1] === ')' && depth === 0) end = k;
          k++;
        } else if (text[k] === '{') depth++;
        else if (text[k] === '}') depth--;
        else if (!inline && text[k] === '$' && depth === 0) end = k;
      }
      if (end < 0) {
        run += text.slice(i);
        break;
      }
      flush();
      const math = textArgumentsAndComments(text.slice(i + (inline ? 2 : 1), end));
      out += inline ? `\\(${math}\\)` : `$${math}$`;
      i = end + (inline ? 1 : 0);
      continue;
    }
    if (ch === '\\') {
      const ref = /^(?:eq)?ref\s*\{[^{}]*\}/.exec(text.slice(i + 1))?.[0];
      if (ref) {
        flush();
        out += `\\${ref}`;
        i += ref.length;
        continue;
      }
      if (/[${}\\]/.test(text[i + 1] ?? '')) {
        run += text[++i];
        continue;
      }
    }
    run += ch;
  }
  flush();
  return out;
}

/**
 * `\DeclareMathOperator`, which only the preamble allows, as a definition at the start of the formula:
 * local to the label, and in force in every cell of an `aligned` after it.
 */
function operatorsFirst(src: string): string {
  const definitions: string[] = [];
  let rest = '';
  let last = 0;
  const declaration = new RegExp(String.raw`${GUARD}\\DeclareMathOperator(\*?)\s*(?:\{\s*(\\[A-Za-z]+)\s*\}|(\\[A-Za-z]+))\s*(?=\{)`, 'g');
  for (let m = declaration.exec(src); m; m = declaration.exec(src)) {
    const open = declaration.lastIndex;
    const end = groupEnd(src, open);
    if (end < 0) break;
    definitions.push(`\\def${m[2] ?? m[3]}{\\operatorname${m[1]}{${src.slice(open + 1, end - 1)}}}`);
    rest += src.slice(last, m.index);
    last = end;
    declaration.lastIndex = end;
  }
  return definitions.join('') + rest + src.slice(last);
}

/** `\displaylines{…}`, which needs display math, as the `gathered` it draws like. */
function displayLines(src: string): string {
  let s = src;
  const start = new RegExp(String.raw`${GUARD}\\displaylines\s*\{`);
  for (let at = s.search(start); at >= 0; at = s.search(start)) {
    const open = s.indexOf('{', at);
    const end = groupEnd(s, open);
    if (end < 0) break;
    // In braces, so that it stays one sub- or superscript
    s = `${s.slice(0, at)}{\\begin{gathered}${s.slice(open + 1, end - 1)}\\end{gathered}}${s.slice(end)}`;
  }
  return s;
}

/** A math item of a label, or a display formula, as `$…$`. */
export function inlineMath(tex: string, bold: boolean, display = false): { tex: string; unmapped: string[] } {
  const m = mathSource(tex);
  const body = bold ? `\\boldsymbol{${m.tex}}` : m.tex;
  return { tex: `$${display ? '\\displaystyle ' : ''}${body}$`, unmapped: m.unmapped };
}

/** A cross-reference that stands alone in a `$…$` of the spec. */
const REFERENCE = new RegExp(String.raw`^\s*\\(?:eq)?ref${LABEL_NAME}\s*$`);

/** One TeX node: where its line starts (or is centred, or ends), and what it says. */
export interface TexLine {
  x: number;
  baseline: number;
  anchor: 'start' | 'middle' | 'end';
  tex: string;
  /** Commands for its weight and slant, an option of the node: a text the paper puts in its place keeps them. */
  font: string;
  /** Width the compiler gave the line, in px. */
  widthPx: number;
}

const near = (a: number, b: number) => Math.abs(a - b) < 0.01;

/**
 * A label line as TeX: one node held by its own anchor, so a centred label stays centred whatever TeX
 * makes of its width. Null for a label that says nothing.
 */
export function texLine(el: TextElement, pxToBp: number): { line: TexLine | null; unmapped: string[] } {
  const unmapped: string[] = [];
  const item = (it: RichTextItem | RichMathItem): string => {
    switch (it.kind) {
      case 'text': {
        const t = escapeTexText(it.text, { bold: el.bold });
        unmapped.push(...t.unmapped);
        return script(t.tex, it, el.sizePx, pxToBp);
      }
      case 'math': {
        // The number of a section or an equation takes the font of the label, not that of math
        if (REFERENCE.test(it.tex)) return script(it.tex.trim(), it, el.sizePx, pxToBp);
        const m = inlineMath(it.tex, el.bold);
        unmapped.push(...m.unmapped);
        return script(m.tex, it, el.sizePx, pxToBp);
      }
      default: {
        const unknown: never = it;
        throw new Error(`the TikZ export has no rule for the label item ${JSON.stringify(unknown)}`);
      }
    }
  };
  const lineOf = (items: (RichTextItem | RichMathItem)[]): string => {
    let tex = '';
    for (let i = 0; i < items.length; ) {
      const stack = stackAt(items, i);
      const run = (from: number, to: number) => items.slice(from, to).map(item).join('');
      tex += stack ? `\\atfstack{${run(stack.top, stack.end)}}{${run(i, stack.top)}}` : item(items[i]);
      i = stack ? stack.end : i + 1;
    }
    return tex;
  };
  const tex = el.segments.map((s) => lineOf(joinRuns(s.line.items))).join('').trim();
  if (!tex) return { line: null, unmapped };
  const anchor = el.anchor === 'middle' || el.anchor === 'end' ? el.anchor : 'start';
  const font = `${el.bold ? '\\bfseries' : ''}${el.italic ? '\\itshape' : ''}`;
  return { line: { x: el.x, baseline: el.baseline, anchor, tex, font, widthPx: el.width }, unmapped };
}

/** Scripts above each other from item `i` on: the subscript, then from `top` the superscript, which goes back to the same pen position. */
function stackAt(items: readonly (RichTextItem | RichMathItem)[], i: number): { top: number; end: number } | null {
  if (items[i].rise >= 0) return null;
  const top = items.findIndex((it, k) => k > i && near(it.x, items[i].x));
  if (top < 0 || items[top].rise <= 0) return null;
  let end = top + 1;
  while (end < items.length && near(items[end].rise, items[top].rise)) end++;
  return { top, end };
}

/**
 * Text runs split only because a character comes from the symbol font, joined again: TeX picks its own
 * fonts, and an accent must meet its letter (`x` + U+0302) to become `\^{x}`.
 */
function joinRuns(items: readonly (RichTextItem | RichMathItem)[]): (RichTextItem | RichMathItem)[] {
  const out: (RichTextItem | RichMathItem)[] = [];
  for (const it of items) {
    const last = out[out.length - 1];
    if (it.kind === 'text' && last?.kind === 'text' && near(last.rise, it.rise) && near(last.sizePx, it.sizePx)) {
      out[out.length - 1] = { ...last, text: last.text + it.text, width: it.x + it.width - last.x };
    } else out.push(it);
  }
  return out;
}

/** An item that is smaller or off the baseline: a sub- or superscript written outside math. */
function script(tex: string, it: { rise: number; sizePx: number }, basePx: number, pxToBp: number): string {
  if (it.rise === 0 && near(it.sizePx, basePx)) return tex;
  const size = num(it.sizePx * pxToBp);
  if (near(it.rise, SCRIPT_SHIFT.sub * basePx)) return `\\atfsub{${size}}{${tex}}`;
  if (near(it.rise, SCRIPT_SHIFT.sup * basePx)) return `\\atfsup{${size}}{${tex}}`;
  return `\\atfscript{${num(it.rise * pxToBp)}}{${size}}{${tex}}`;
}

/** Monospace text; characters of other fonts are held to one column. Runs of spaces are kept only where the SVG keeps them. */
export function monoTex(text: string, keepSpaces = false): { tex: string; drawn: string; unmapped: string[] } {
  const drawn = keepSpaces ? text : text.replace(/\s+/g, ' ').trim();
  const t = escapeTexText(drawn, { foreign: (tex) => `\\atfcell{${tex}}` });
  const tex = t.tex.replace(/ {2,}|^ | $/g, (s) => '~'.repeat(s.length));
  return { tex, drawn, unmapped: t.unmapped };
}
