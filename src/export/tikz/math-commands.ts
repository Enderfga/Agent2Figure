/**
 * MathJax and LaTeX read some formulas differently. This file holds what the TikZ export knows about
 * MathJax's commands (packages base, ams, newcommand, boldsymbol and color, as the compiler loads them):
 * how many arguments each takes, which ones LaTeX lacks, and which letters each math alphabet has in
 * LaTeX's fonts. tests/tikz-math.test.ts checks the tables against MathJax itself.
 */

/** The start of the private names of the commands a formula defines (formula-guard.ts): `\\R` is written `\\atfownR`. */
export const OWN = 'atfown';

/** Mandatory arguments of the commands that take any, as MathJax reads them. */
export const ARGUMENTS: Record<string, number> = {
  Bbb: 1, DeclareMathOperator: 2, acute: 1, array: 1, bar: 1, binom: 2, boldsymbol: 1, boxed: 1, breve: 1,
  cases: 1, cfrac: 2, check: 1, color: 1, colorbox: 2, dbinom: 2, ddddot: 1, dddot: 1, ddot: 1, definecolor: 3,
  dfrac: 2, displaylines: 1, dot: 1, eqalign: 1, eqalignno: 1, eqref: 1, fbox: 1, fcolorbox: 3, frac: 2,
  framebox: 1, genfrac: 6, grave: 1, hat: 1, hbox: 1, hphantom: 1, label: 1, leqalignno: 1, llap: 1, mathbb: 1,
  mathbf: 1, mathbfcal: 1, mathbffrak: 1, mathbfit: 1, mathbfscr: 1, mathbfsf: 1, mathbfsfit: 1, mathbfsfup: 1,
  mathbfup: 1, mathbin: 1, mathcal: 1, mathchoice: 4, mathclose: 1, mathfrak: 1, mathinner: 1, mathit: 1,
  mathnormal: 1, mathop: 1, mathopen: 1, mathord: 1, mathpunct: 1, mathrel: 1, mathring: 1, mathrm: 1,
  mathscr: 1, mathsf: 1, mathsfit: 1, mathsfup: 1, mathtt: 1, mathup: 1, matrix: 1, mbox: 1, mmlToken: 2,
  mod: 1, newcommand: 2, newenvironment: 3, operatorname: 1, overbrace: 1, overleftarrow: 1,
  overleftrightarrow: 1, overline: 1, overparen: 1, overrightarrow: 1, overset: 2, overunderset: 3, phantom: 1,
  pmatrix: 1, pmb: 1, pmod: 1, pod: 1, ref: 1, renewcommand: 2, renewenvironment: 3, rlap: 1, sideset: 3,
  skew: 3, smash: 1, sqrt: 1, stackbin: 2, stackrel: 2, substack: 1, symbb: 1, symbf: 1, symbfcal: 1,
  symbffrak: 1, symbfit: 1, symbfscr: 1, symbfsf: 1, symbfsfit: 1, symbfsfup: 1, symbfup: 1, symcal: 1,
  symfrak: 1, symit: 1, symnormal: 1, symrm: 1, symscr: 1, symsf: 1, symsfit: 1, symsfup: 1, symtt: 1,
  symup: 1, tag: 1, tbinom: 2, text: 1, textbf: 1, textcolor: 2, textit: 1, textnormal: 1, textrm: 1,
  textsf: 1, texttt: 1, textup: 1, tfrac: 2, tilde: 1, underbrace: 1, underleftarrow: 1,
  underleftrightarrow: 1, underline: 1, underparen: 1, underrightarrow: 1, underset: 2, vcenter: 1, vec: 1,
  vphantom: 1, widehat: 1, widetilde: 1, xleftarrow: 1, xrightarrow: 1,
};

/** Commands that read `[…]` before their arguments (MathJax's GetBrackets). */
export const BRACKETS = new Set([
  'cfrac', 'color', 'framebox', 'mmlToken', 'newcommand', 'newenvironment', 'renewcommand', 'renewenvironment',
  'rule', 'smash', 'sqrt', 'textcolor', 'xleftarrow', 'xrightarrow',
]);

/**
 * Commands MathJax knows that LaTeX lacks, or reads in another way, and the export does not translate.
 * A label that uses one becomes an image, with a warning that names it.
 */
export const UNWRITABLE = new Set([
  // Not in LaTeX, or only with unicode-math
  'Rule', 'Space', 'Tiny', 'divsymbol', 'notChar', 'oldstyle', 'omicron', 'overparen', 'underparen', 'mmlToken',
  'stackbin', 'mathup', 'mathbfup', 'mathbfit', 'mathsfup', 'mathsfit', 'mathbfsf', 'mathbfsfup', 'mathbfsfit',
  'mathbfcal', 'mathbffrak', 'mathbfscr', 'symbb', 'symbf', 'symbfcal', 'symbffrak', 'symbfit', 'symbfscr',
  'symbfsf', 'symbfsfit', 'symbfsfup', 'symbfup', 'symcal', 'symfrak', 'symit', 'symnormal', 'symrm', 'symscr',
  'symsf', 'symsfit', 'symsfup', 'symtt', 'symup',
  // Plain TeX forms that amsmath forbids, and boxes TeX moves only in its own syntax
  'eqalign', 'eqalignno', 'leqalignno', 'cases', 'matrix', 'pmatrix', 'array', 'moveleft', 'moveright', 'raise', 'lower',
  // Text-mode logos
  'LaTeX', 'TeX',
  // Dashed rules, which take a package
  'hdashline',
  // Environments a formula cannot open inside `$…$`
  'newenvironment', 'renewenvironment',
]);

/** Environments that only work in a display of their own, or that MathJax reads without their column argument. */
export const UNWRITABLE_ENVIRONMENTS = new Set(['xalignat', 'xalignat*', 'xxalignat']);

/** Commands that cannot stand as a sub- or superscript without braces, and that the export does not brace. */
const NOT_A_SCRIPT = /^(?:[bB]igg?[lmr]?|left|right|middle|kern|mkern|hskip|mskip|hspace|mspace|raise|lower|def|let|newcommand|renewcommand|rule|limits|nolimits)$/;
/**
 * Commands MathJax expands as macros, so that an unbraced script takes only the first token of what they
 * stand for: braces would change the picture. Found by comparing `a^\cmd{x}` with `a^{\cmd{x}}`.
 */
const EXPANDED = new Set(['fcolorbox', 'mod', 'pmb', 'pmod', 'pod', 'LaTeX', 'TeX', 'idotsint', 'iff', 'impliedby', 'implies']);

/** Old-style font switches: as an unbraced script, MathJax sets the next argument in the font (`L_\\rm{total}`). */
const SWITCHES = /^(?:rm|bf|it|sf|tt|mit|cal|frak|scr|bbFont)$/;

/** Is `s` one item a script would take whole: one token, one group, or one command with its arguments? */
function oneItem(s: string): boolean {
  const t = s.trim();
  if (!t) return false;
  const name = t[0] === '\\' ? commandName(t, 0) : null;
  const end = name ? commandEnd(t, 0, name) : argumentEnd(t, 0);
  return end === t.length;
}

/**
 * Commands the formula defines itself, with how a script reads them: MathJax expands them first, so an
 * unbraced script takes the first item of what they stand for. When that is all they stand for, braces
 * draw the same (`{ arguments, optional }`); when not, null, and the label becomes an image.
 */
function definedHere(s: string): Map<string, { args: number; optional: boolean } | null> {
  const names = new Map<string, { args: number; optional: boolean } | null>();
  const head = /\\(atfnewcommand|newcommand|renewcommand|def|let)\s*\{?\s*\\([A-Za-z]+)\s*\}?/g;
  for (let m = head.exec(s); m; m = head.exec(s)) {
    let at = head.lastIndex;
    if (m[1] === 'let') {
      names.set(m[2], { args: 0, optional: false });
      continue;
    }
    let args = 0;
    let optional = false;
    if (m[1] === 'def') {
      const params = /^(?:#\d)*/.exec(s.slice(at))![0];
      args = params.length / 2;
      at += params.length;
    } else {
      const count = /^\s*\[(\d)\]/.exec(s.slice(at));
      if (count) {
        args = Number(count[1]);
        at += count[0].length;
        optional = s[skipSpaces(s, at)] === '[';
        if (optional) at = bracketsEnd(s, at);
      }
    }
    const open = skipSpaces(s, at);
    const end = s[open] === '{' ? groupEnd(s, open) : -1;
    names.set(m[2], end > 0 && oneItem(s.slice(open + 1, end - 1)) ? { args: optional ? args - 1 : args, optional } : null);
  }
  return names;
}

/** A command name that starts at `s[at]` (the backslash), or null for a control symbol like `\{`. */
export function commandName(s: string, at: number): string | null {
  return /^\\([A-Za-z]+)/.exec(s.slice(at))?.[1] ?? null;
}

/** Past the spaces from `i`. */
function skipSpaces(s: string, i: number): number {
  while (i < s.length && /\s/.test(s[i])) i++;
  return i;
}

/** Past the token at `i`: a command with its name, a control symbol, or one character. */
export function tokenEnd(s: string, i: number): number {
  if (s[i] !== '\\') return i + [...s.slice(i, i + 2)][0].length;
  const name = commandName(s, i);
  return name ? i + 1 + name.length : i + 2;
}

/** Past the brace group that opens at `s[open]`, or -1. */
export function groupEnd(s: string, open: number): number {
  let depth = 0;
  for (let k = open; k < s.length; k++) {
    if (s[k] === '\\') k++;
    else if (s[k] === '{') depth++;
    else if (s[k] === '}' && --depth === 0) return k + 1;
  }
  return -1;
}

/** Past one argument as TeX reads it: a brace group, or one token. -1 when there is none. */
export function argumentEnd(s: string, from: number): number {
  const i = skipSpaces(s, from);
  if (i >= s.length || s[i] === '}') return -1;
  return s[i] === '{' ? groupEnd(s, i) : tokenEnd(s, i);
}

/** Past `[…]` options from `from`, as many as follow, or `from` when none does. */
function bracketsEnd(s: string, from: number, most = Infinity): number {
  let end = from;
  for (let i = skipSpaces(s, end), n = 0; s[i] === '[' && n < most; i = skipSpaces(s, end), n++) {
    let depth = 0;
    let k = i + 1;
    for (; k < s.length && !(s[k] === ']' && depth === 0); k++) {
      if (s[k] === '\\') k++;
      else if (s[k] === '{') depth++;
      else if (s[k] === '}') depth--;
    }
    if (k >= s.length) return end;
    end = k + 1;
  }
  return end;
}

/** Past a command that starts at `at` with all it reads, or -1 if an argument is missing. */
export function commandEnd(s: string, at: number, name: string): number {
  let end = at + 1 + name.length;
  if (name === 'operatorname' && s[end] === '*') end++;
  if (BRACKETS.has(name)) end = bracketsEnd(s, end);
  for (let n = ARGUMENTS[name] ?? 0; n > 0; n--) {
    end = argumentEnd(s, end);
    if (end < 0) return -1;
  }
  return end;
}

/**
 * A command with arguments as a sub- or superscript, braced: MathJax takes `x_\hat{a}` and `e^\frac12`,
 * LaTeX stops at them. Text arguments are already LaTeX text here, with their `_` escaped.
 */
export function bracedScripts(s: string, defined = definedHere(s)): string {
  let out = '';
  for (let i = 0; i < s.length; ) {
    if (s[i] === '\\') {
      const end = tokenEnd(s, i);
      out += s.slice(i, end);
      i = end;
      continue;
    }
    if (s[i] !== '_' && s[i] !== '^') {
      out += s[i++];
      continue;
    }
    const at = skipSpaces(s, i + 1);
    const name = s[at] === '\\' ? commandName(s, at) : null;
    if (!name) {
      out += s[i++];
      continue;
    }
    const own = defined.get(name);
    if (NOT_A_SCRIPT.test(name) || EXPANDED.has(name) || own === null) throw new Error(`\\${name.startsWith(OWN) ? name.slice(OWN.length) : name} as a sub- or superscript without braces`);
    // A command without arguments is braced too: many are macros in LaTeX (\max, \notin, \cdots)
    let end = own ? bracketsEnd(s, at + 1 + name.length, own.optional ? 1 : 0) : SWITCHES.test(name) ? argumentEnd(s, at + 1 + name.length) : commandEnd(s, at, name);
    for (let n = own?.args ?? 0; n > 0 && end > 0; n--) end = argumentEnd(s, end);
    if (end < 0) {
      out += s[i++];
      continue;
    }
    out += `${s[i]}{${bracedScripts(s.slice(at, end), defined)}}`;
    i = end;
  }
  return out;
}

/** Capital Greek letters: LaTeX takes them from the alphabet's font, which has other shapes in their place. */
const CAPITAL_GREEK = /^(?:Gamma|Delta|Theta|Lambda|Xi|Pi|Sigma|Upsilon|Phi|Psi|Omega)$/;

/**
 * Inside each alphabet, what LaTeX's font lacks, as MathJax draws it: a command for a letter or digit
 * (null: no font here has it, so the label becomes an image), and the font for capital Greek.
 * LaTeX's fonts have capitals only for \mathbb, \mathcal and \mathscr, and other symbols in the other slots.
 */
const ALPHABET_LETTERS: Record<string, { letter: (c: string) => string | null; greek: string }> = {
  mathbb: {
    letter: (c) => (/[A-Z]/.test(c) ? c : c === 'k' ? '\\Bbbk' : c === '1' || c === 'h' ? `\\atfds{${c}}` : `\\atfbbold{${c}}`),
    greek: '\\mathbf',
  },
  // MathJax draws small letters from its italic font, as plain math letters
  mathcal: { letter: (c) => (/[A-Z]/.test(c) ? c : /[a-z]/.test(c) ? `\\mathnormal{${c}}` : null), greek: '\\mathit' },
  mathfrak: { letter: (c) => c, greek: '\\mathrm' },
};

/**
 * Inside an alphabet, commands whose arguments are not letters to draw in it, with how many there are:
 * colors, names, labels, lengths, box text, and other alphabets. They are copied as they are. Of
 * \\textcolor only the color is: its second argument is math in the alphabet.
 */
const VERBATIM: Record<string, number> = {
  color: 1, textcolor: 1, colorbox: 2, fcolorbox: 3, definecolor: 3, label: 1, tag: 1, ref: 1, eqref: 1, end: 1,
  hspace: 1, mspace: 1, rule: 2, fbox: 1, framebox: 1, operatorname: 1,
  mathrm: 1, mathit: 1, mathbf: 1, mathsf: 1, mathtt: 1, mathnormal: 1, mathbb: 1, mathcal: 1, mathscr: 1, mathfrak: 1,
};
/** Text commands: MathJax draws their letters in the alphabet around them too, which LaTeX's text cannot. */
const TEXT_COMMANDS = /^(?:text|textrm|textbf|textit|textsf|texttt|textnormal|textup|mbox|hbox)$/;
/** A length after \\kern and its kin, with any stretch. */
const LENGTH = /^\s*-?[\d.]+\s*(?:pt|em|ex|mu|cm|mm|in|bp|pc|dd|cc|sp|px)(?:\s*(?:plus|minus)\s*-?[\d.]+\s*(?:fil+|pt|em|ex|mu))*/;

/** Past a command whose arguments an alphabet leaves alone, or -1 if its arguments are math. */
function verbatimEnd(body: string, at: number, name: string): number {
  let end = at + 1 + name.length;
  if (TEXT_COMMANDS.test(name)) {
    const arg = argumentEnd(body, end);
    if (arg > 0 && /[A-Za-z0-9]/.test(body.slice(end, arg))) throw new Error(`text with letters in a math alphabet, which MathJax draws in the alphabet and LaTeX cannot`);
    return arg;
  }
  if (/^(?:kern|mkern|hskip|mskip)$/.test(name)) return end + (LENGTH.exec(body.slice(end))?.[0].length ?? 0);
  if (name === 'begin') {
    end = argumentEnd(body, end);
    // The column argument of an array or alignment, which holds letters too
    const env = body.slice(at, end);
    return /\{(?:array|subarray|alignat\*?|alignedat)\}/.test(env) && body[skipSpaces(body, end)] === '{' ? argumentEnd(body, end) : end;
  }
  if (VERBATIM[name] === undefined) return -1;
  end = bracketsEnd(body, end);
  for (let n = VERBATIM[name]; n > 0 && end > 0; n--) end = argumentEnd(body, end);
  return end;
}

/** The argument of an alphabet, kept whole, with each letter its font lacks drawn as MathJax draws it. */
function alphabetBody(alphabet: string, body: string): string {
  // \mathscr comes from rsfs, as text: it holds capitals and nothing else
  if (alphabet === 'mathscr') {
    if (!/^[\sA-Z{}]*$/.test(body.replace(/#\d/g, ''))) throw new Error(`\\mathscr{${body}}, of which LaTeX's script font has only the capitals`);
    return body;
  }
  const { letter, greek } = ALPHABET_LETTERS[alphabet];
  let out = '';
  for (let i = 0; i < body.length; ) {
    const c = body[i];
    if (c === '\\') {
      const name = commandName(body, i);
      const end = name ? verbatimEnd(body, i, name) : -1;
      if (name && end > 0) {
        out += body.slice(i, end);
        i = end;
      } else if (name && CAPITAL_GREEK.test(name)) {
        out += `{${greek}{\\${name}}}`;
        i += 1 + name.length;
      } else {
        const next = tokenEnd(body, i);
        out += body.slice(i, next);
        i = next;
      }
    } else if (c === '#') {
      // A parameter of a definition in the formula
      out += body.slice(i, i + 2);
      i += 2;
    } else if (/[A-Za-z0-9]/.test(c)) {
      const tex = letter(c);
      if (tex === null) throw new Error(`"${c}" in \\${alphabet}, which LaTeX's fonts do not have`);
      // In braces: the letter may be the unbraced argument of a command before it (\bar x)
      out += tex === c ? c : `{${tex}}`;
      i++;
    } else {
      out += c;
      i++;
    }
  }
  return out;
}

/** Alphabet commands and old-style switches, as the alphabet each sets. */
const ALPHABET_COMMANDS: Record<string, string> = { mathbb: 'mathbb', Bbb: 'mathbb', mathcal: 'mathcal', mathscr: 'mathscr', mathfrak: 'mathfrak' };
const ALPHABET_SWITCHES: Record<string, string> = { bbFont: 'mathbb', cal: 'mathcal', scr: 'mathscr', frak: 'mathfrak' };

/** Where a font switch stops reading: the end of its group, cell, row or formula. */
function switchEnd(s: string, from: number): number {
  let depth = 0;
  // \\left … \\right and \\begin … \\end that open inside the switch's range stay inside it
  let pairs = 0;
  for (let k = from; k < s.length; k++) {
    if (s[k] === '\\') {
      const name = commandName(s, k);
      if (name === 'left' || name === 'begin') pairs++;
      else if ((name === 'right' || name === 'end') && pairs > 0) pairs--;
      else if (depth === 0 && pairs === 0 && (s[k + 1] === '\\' || s[k + 1] === ')' || /^(?:end|right|middle|cr)$/.test(name ?? ''))) return k;
      k = tokenEnd(s, k) - 1;
    } else if (s[k] === '{') depth++;
    else if (s[k] === '}') {
      if (depth === 0) return k;
      depth--;
    } else if ((s[k] === '&' || s[k] === '$') && depth === 0 && pairs === 0) return k;
  }
  return s.length;
}

/**
 * `\mathbb`, `\mathcal`, `\mathscr` and `\mathfrak` (and MathJax's `\Bbb`, `{\cal …}`, `{\frak …}`, `{\scr …}`,
 * `{\bbFont …}`) as LaTeX's fonts draw them. The argument stays one argument, so a script keeps it whole.
 */
export function mathAlphabets(s: string): string {
  let out = '';
  for (let i = 0; i < s.length; ) {
    if (s[i] !== '\\') {
      out += s[i++];
      continue;
    }
    const name = commandName(s, i);
    const alphabet = name ? (ALPHABET_COMMANDS[name] ?? ALPHABET_SWITCHES[name]) : undefined;
    if (!name || !alphabet) {
      const end = tokenEnd(s, i);
      out += s.slice(i, end);
      i = end;
      continue;
    }
    const start = i + 1 + name.length;
    if (ALPHABET_SWITCHES[name]) {
      // As an unbraced script, MathJax sets only the next argument in the font
      const script = /(?:^|[^\\])[_^]\s*$/.test(out);
      const end = script ? argumentEnd(s, start) : switchEnd(s, start);
      if (end < 0) throw new Error(`\\${name} as a sub- or superscript with nothing after it`);
      out += `\\${alphabet}{${alphabetBody(alphabet, mathAlphabets(s.slice(start, end)))}}`;
      i = end;
      continue;
    }
    const end = argumentEnd(s, start);
    if (end < 0) {
      out += s.slice(i, start);
      i = start;
      continue;
    }
    const at = skipSpaces(s, start);
    const arg = s[at] === '{' ? s.slice(at + 1, end - 1) : s.slice(at, end);
    out += `\\${alphabet}{${alphabetBody(alphabet, mathAlphabets(arg))}}`;
    i = end;
  }
  return out;
}

/** Before a command: an even number of backslashes, so that the second one of a row break `\\` is not taken for one. */
export const GUARD = String.raw`(?<=(?:^|[^\\])(?:\\\\)*)`;

/** A pattern for a command, not taking the second backslash of a row break `\\` for its own. */
export function commandPattern(names: string, flags = 'g'): RegExp {
  return new RegExp(String.raw`${GUARD}\\(${names})(?![A-Za-z])`, flags);
}

/** Does the environment that starts at `from` hold an `&` of its own, outside braces and inner environments? */
function alignsInside(s: string, from: number): boolean {
  let braces = 0;
  let inner = 0;
  for (let k = from; k < s.length; k++) {
    if (s[k] === '\\') {
      const cmd = commandName(s, k);
      if (cmd === 'begin') inner++;
      else if (cmd === 'end') {
        if (inner === 0) return false;
        inner--;
      }
      k = tokenEnd(s, k) - 1;
    } else if (s[k] === '{') braces++;
    else if (s[k] === '}') braces--;
    else if (s[k] === '&' && braces === 0 && inner === 0) return true;
  }
  return false;
}

/** The first command or environment in a formula the export cannot write, or null. */
export function unwritable(s: string): string | null {
  const command = commandPattern('[A-Za-z]+');
  for (let m = command.exec(s); m; m = command.exec(s)) {
    if (UNWRITABLE.has(m[1])) return `\\${m[1]}`;
    const after = command.lastIndex;
    if (m[1] === 'framebox' && s[skipSpaces(s, after)] === '[') return '\\framebox with a width';
    // TeX's \mathchoice takes its four arguments in braces only
    if (m[1] === 'mathchoice') {
      let end = after;
      for (let n = 0; n < 4 && end > 0; n++) end = s[skipSpaces(s, end)] === '{' ? argumentEnd(s, end) : -1;
      if (end < 0) return '\\mathchoice without its four braced arguments';
    }
    // \sideset sets scripts on a large operator, which comes as its third argument
    if (m[1] === 'sideset') {
      const second = argumentEnd(s, argumentEnd(s, after));
      const third = second < 0 ? -1 : skipSpaces(s, second);
      if (third < 0 || s[third] !== '\\') return '\\sideset on something other than an operator';
    }
    if (m[1] === 'begin') {
      const env = /^\s*\{([^{}]*)\}/.exec(s.slice(command.lastIndex));
      if (env && UNWRITABLE_ENVIRONMENTS.has(env[1])) return `the environment ${env[1]}`;
      // A gather has one column; MathJax takes `&` there, LaTeX stops
      if (env && /^(?:gather\*?|gathered|multline\*?)$/.test(env[1]) && alignsInside(s, command.lastIndex + env[0].length))
        return `the environment ${env[1]} with & in it`;
      // MathJax reads an array or subarray without its column argument; LaTeX does not
      if (env && /^(?:array|subarray)$/.test(env[1]) && s[skipSpaces(s, command.lastIndex + env[0].length)] !== '{')
        return `the environment ${env[1]} without its column argument`;
    }
  }
  return null;
}
