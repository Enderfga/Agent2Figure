import { parseRich, type ScriptStep } from '../compiler/rich-text.js';

/**
 * Labels as plain text, for alternative text: what a screen reader reads (`<title>`, `<desc>`)
 * and what an author pastes into `\Description{...}` or a submission form.
 *
 * Labels are parsed by the compiler's own rich-text parser (rich-text.ts), so `$` pairs, `\$`
 * escapes and nested legacy scripts mean here what they mean in the drawing:
 *
 * - `unicode`: math is spelled in Unicode (`$\mathbb{R}^{N \times d}$` → `ℝ^(N × d)`), scripts are
 *   `x_t` or `x_(t,z0)`; text keeps its literal dollars (`$5 vs $10`, `\$3` → `$3`).
 * - `tex`: math stays `$…$` TeX as written, and legacy scripts become TeX math (`x_{t_{k}}` →
 *   `$x_{t_{k}}$`), so a LaTeX document can take the text as it is.
 */

export type MathStyle = 'unicode' | 'tex';

const GREEK: Record<string, string> = {
  alpha: 'α',
  beta: 'β',
  gamma: 'γ',
  delta: 'δ',
  epsilon: 'ε',
  varepsilon: 'ε',
  zeta: 'ζ',
  eta: 'η',
  theta: 'θ',
  vartheta: 'ϑ',
  iota: 'ι',
  kappa: 'κ',
  lambda: 'λ',
  mu: 'μ',
  nu: 'ν',
  xi: 'ξ',
  omicron: 'ο',
  pi: 'π',
  varpi: 'ϖ',
  rho: 'ρ',
  varrho: 'ϱ',
  sigma: 'σ',
  varsigma: 'ς',
  tau: 'τ',
  upsilon: 'υ',
  phi: 'φ',
  varphi: 'φ',
  chi: 'χ',
  psi: 'ψ',
  omega: 'ω',
  Gamma: 'Γ',
  Delta: 'Δ',
  Theta: 'Θ',
  Lambda: 'Λ',
  Xi: 'Ξ',
  Pi: 'Π',
  Sigma: 'Σ',
  Upsilon: 'Υ',
  Phi: 'Φ',
  Psi: 'Ψ',
  Omega: 'Ω',
};

const SYMBOLS: Record<string, string> = {
  times: '×',
  cdot: '·',
  cdots: '⋯',
  ldots: '…',
  dots: '…',
  vdots: '⋮',
  ddots: '⋱',
  in: '∈',
  notin: '∉',
  ni: '∋',
  nabla: '∇',
  partial: '∂',
  sum: '∑',
  prod: '∏',
  int: '∫',
  oint: '∮',
  infty: '∞',
  approx: '≈',
  sim: '∼',
  simeq: '≃',
  cong: '≅',
  equiv: '≡',
  propto: '∝',
  le: '≤',
  leq: '≤',
  ge: '≥',
  geq: '≥',
  ll: '≪',
  gg: '≫',
  ne: '≠',
  neq: '≠',
  pm: '±',
  mp: '∓',
  div: '÷',
  ast: '∗',
  star: '⋆',
  circ: '∘',
  bullet: '•',
  oplus: '⊕',
  ominus: '⊖',
  otimes: '⊗',
  odot: '⊙',
  to: '→',
  rightarrow: '→',
  leftarrow: '←',
  gets: '←',
  leftrightarrow: '↔',
  Rightarrow: '⇒',
  Leftarrow: '⇐',
  Leftrightarrow: '⇔',
  implies: '⇒',
  iff: '⇔',
  mapsto: '↦',
  uparrow: '↑',
  downarrow: '↓',
  forall: '∀',
  exists: '∃',
  neg: '¬',
  lnot: '¬',
  land: '∧',
  wedge: '∧',
  lor: '∨',
  vee: '∨',
  cap: '∩',
  cup: '∪',
  subset: '⊂',
  subseteq: '⊆',
  supset: '⊃',
  supseteq: '⊇',
  setminus: '∖',
  emptyset: '∅',
  varnothing: '∅',
  top: '⊤',
  bot: '⊥',
  perp: '⊥',
  parallel: '∥',
  mid: '|',
  vert: '|',
  lvert: '|',
  rvert: '|',
  Vert: '‖',
  lVert: '‖',
  rVert: '‖',
  langle: '⟨',
  rangle: '⟩',
  lceil: '⌈',
  rceil: '⌉',
  lfloor: '⌊',
  rfloor: '⌋',
  lbrace: '{',
  rbrace: '}',
  ell: 'ℓ',
  hbar: 'ℏ',
  Re: 'ℜ',
  Im: 'ℑ',
  aleph: 'ℵ',
  prime: '′',
  dagger: '†',
  triangleq: '≜',
  triangle: '△',
  square: '□',
  checkmark: '✓',
  degree: '°',
  colon: ':',
  quad: ' ',
  qquad: ' ',
};

/** Commands drawn as their argument (fonts, `\text`, operator names). */
const PASS_THROUGH = new Set([
  'text',
  'textrm',
  'textbf',
  'textit',
  'textsf',
  'texttt',
  'textnormal',
  'emph',
  'mbox',
  'mathrm',
  'mathbf',
  'mathit',
  'mathsf',
  'mathtt',
  'mathnormal',
  'boldsymbol',
  'bm',
  'pmb',
  'operatorname',
  'mathfrak',
  'underline',
  'overbrace',
  'underbrace',
  'boxed',
]);

/** Commands with no reading of their own (sizes, styles, spacing). */
const SILENT = new Set([
  'left',
  'right',
  'big',
  'Big',
  'bigg',
  'Bigg',
  'bigl',
  'bigr',
  'Bigl',
  'Bigr',
  'biggl',
  'biggr',
  'Biggl',
  'Biggr',
  'middle',
  'displaystyle',
  'textstyle',
  'scriptstyle',
  'scriptscriptstyle',
  'limits',
  'nolimits',
  'nonumber',
  'notag',
]);

/** Combining marks of accents, placed after the accented base. */
const ACCENTS: Record<string, string> = Object.fromEntries(
  Object.entries({
    hat: 0x302,
    widehat: 0x302,
    tilde: 0x303,
    widetilde: 0x303,
    bar: 0x304,
    overline: 0x305,
    dot: 0x307,
    ddot: 0x308,
    vec: 0x20d7,
    overrightarrow: 0x20d7,
    check: 0x30c,
    breve: 0x306,
    acute: 0x301,
    grave: 0x300,
  }).map(([k, code]) => [k, String.fromCharCode(code)]),
);
/** Combining long solidus overlay: `\not=` reads as `=` struck through. */
const NOT_MARK = String.fromCharCode(0x338);

const OPERATOR_NAMES = new Set([
  'log',
  'ln',
  'exp',
  'sin',
  'cos',
  'tan',
  'max',
  'min',
  'sup',
  'inf',
  'arg',
  'argmax',
  'argmin',
  'lim',
  'det',
  'dim',
  'ker',
  'deg',
  'gcd',
  'Pr',
  'tanh',
  'sigmoid',
  'softmax',
]);

const DOUBLE_STRUCK: Record<string, string> = { C: 'ℂ', H: 'ℍ', N: 'ℕ', P: 'ℙ', Q: 'ℚ', R: 'ℝ', Z: 'ℤ' };
const SCRIPT: Record<string, string> = { B: 'ℬ', E: 'ℰ', F: 'ℱ', H: 'ℋ', I: 'ℐ', L: 'ℒ', M: 'ℳ', R: 'ℛ', e: 'ℯ', g: 'ℊ', o: 'ℴ' };

/** A letter in a mathematical alphabet (`\mathbb`, `\mathcal`), or the letter itself. */
function alphabet(ch: string, kind: 'bb' | 'cal'): string {
  const table = kind === 'bb' ? DOUBLE_STRUCK : SCRIPT;
  if (table[ch]) return table[ch];
  const code = ch.codePointAt(0)!;
  const upper = code >= 65 && code <= 90;
  const lower = code >= 97 && code <= 122;
  if (!upper && !lower) return ch;
  const base = kind === 'bb' ? 0x1d538 : 0x1d49c;
  return String.fromCodePoint(base + (upper ? code - 65 : 26 + code - 97));
}

/** A script that reads unambiguously without brackets: one letter or number, or one word. */
function simpleScript(s: string): boolean {
  return /^(?:[\p{L}\p{N}]+|[\p{L}\p{N}][′'*]*|.)$/u.test(s);
}

function script(step: ScriptStep, content: string): string {
  const c = content.trim();
  return `${step === 'sub' ? '_' : '^'}${simpleScript(c) ? c : `(${c})`}`;
}

/** Reads TeX math as Unicode text. Unknown commands read as their name. */
export function texToUnicode(tex: string): string {
  let i = 0;
  const peekSpace = () => {
    while (i < tex.length && /\s/.test(tex[i])) i++;
  };
  /** One argument: a group's content or one token. */
  const argument = (): string => {
    peekSpace();
    if (tex[i] === '{') {
      i++;
      return sequence('}');
    }
    return token();
  };
  /** A group's raw text (for `\text{…}`, where spaces count). */
  const rawGroup = (): string => {
    peekSpace();
    if (tex[i] !== '{') return token();
    let depth = 0;
    const start = i + 1;
    for (; i < tex.length; i++) {
      if (tex[i] === '\\') {
        i++;
        continue;
      }
      if (tex[i] === '{') depth++;
      else if (tex[i] === '}' && --depth === 0) break;
    }
    const out = tex.slice(start, i);
    i++;
    return out.replace(/\\([{}$%&#_ ])/g, '$1');
  };
  const command = (): string => {
    // i is at the backslash
    i++;
    if (i >= tex.length) return '';
    const c = tex[i];
    if (!/[A-Za-z]/.test(c)) {
      i++;
      if (c === '|') return '‖';
      // Spacing reads as one space (a negative space as none), as does a line break.
      if (c === '!') return '';
      if (',;:>'.includes(c)) return ' ';
      if (c === ' ' || c === '\\') return ' ';
      return c; // \{ \} \$ \% \& \# \_
    }
    let name = '';
    while (i < tex.length && /[A-Za-z]/.test(tex[i])) name += tex[i++];
    if (tex[i] === '*') i++;
    if (SILENT.has(name)) {
      // \left. and \right. are invisible delimiters
      if ((name === 'left' || name === 'right' || name === 'middle') && tex[i] === '.') i++;
      return '';
    }
    if (GREEK[name]) return GREEK[name];
    if (SYMBOLS[name]) return SYMBOLS[name];
    if (OPERATOR_NAMES.has(name)) return name;
    if (name === 'mathbb' || name === 'mathcal' || name === 'mathscr') {
      const arg = argument();
      return [...arg].map((ch) => alphabet(ch, name === 'mathbb' ? 'bb' : 'cal')).join('');
    }
    if (name === 'text' || name === 'textrm' || name === 'mbox' || name === 'textnormal' || name === 'textit' || name === 'textbf' || name === 'texttt' || name === 'textsf' || name === 'emph') {
      return rawGroup();
    }
    if (PASS_THROUGH.has(name)) return argument();
    if (ACCENTS[name]) {
      const arg = argument();
      return [...arg].length === 1 ? arg + ACCENTS[name] : `${arg}${ACCENTS[name]}`;
    }
    if (name === 'frac' || name === 'dfrac' || name === 'tfrac' || name === 'cfrac') {
      const num = argument().trim();
      const den = argument().trim();
      const wrap = (s: string) => (simpleScript(s) ? s : `(${s})`);
      return `${wrap(num)}/${wrap(den)} `;
    }
    if (name === 'sqrt') {
      peekSpace();
      let index = '';
      if (tex[i] === '[') {
        const end = tex.indexOf(']', i);
        index = end > i ? tex.slice(i + 1, end) : '';
        i = end > i ? end + 1 : i + 1;
      }
      const arg = argument().trim();
      const root = index === '3' ? '∛' : index === '4' ? '∜' : index ? `${index}√` : '√';
      return `${root}${simpleScript(arg) ? arg : `(${arg})`}`;
    }
    if (name === 'color' || name === 'textcolor') {
      rawGroup();
      return name === 'textcolor' ? argument() : '';
    }
    if (name === 'not') return `${token()}${NOT_MARK}`;
    return name;
  };
  const token = (): string => {
    peekSpace();
    if (i >= tex.length) return '';
    const c = tex[i];
    if (c === '\\') return command();
    if (c === '{') {
      i++;
      return sequence('}');
    }
    i++;
    if (c === '~') return ' ';
    if (c === "'") return '′';
    return c;
  };
  /** Text up to `end` (or the end of input), with scripts and spacing read. */
  const sequence = (end?: string): string => {
    let out = '';
    while (i < tex.length) {
      const c = tex[i];
      if (end && c === end) {
        i++;
        return out;
      }
      if (c === '_' || c === '^') {
        i++;
        out += script(c === '_' ? 'sub' : 'sup', argument());
        continue;
      }
      if (/\s/.test(c)) {
        if (!out.endsWith(' ')) out += ' ';
        i++;
        continue;
      }
      if (c === '}') {
        i++;
        continue;
      }
      out += token();
    }
    return out;
  };
  return sequence()
    .replace(/\s+/g, ' ')
    .replace(/\s+([,;.!?)\]])/g, '$1')
    .replace(/([([])\s+/g, '$1')
    .trim();
}

/** The label as plain text (see the module comment for the two styles). */
export function richToPlain(label: string, style: MathStyle = 'unicode'): string {
  // A stack of open script groups; [0] is the text outside any script.
  const stack: Array<{ step?: ScriptStep; text: string }> = [{ text: '' }];
  const close = () => {
    const g = stack.pop()!;
    const parent = stack[stack.length - 1];
    if (style === 'unicode') {
      parent.text += script(g.step!, g.text);
      return;
    }
    const tex = `${g.step === 'sub' ? '_' : '^'}{${g.text}}`;
    if (stack.length > 1) {
      parent.text += tex;
      return;
    }
    // A script on the outermost text: its base and the script become one formula, which joins a
    // formula ending right before the base (`$x$_{t}`, `u_{θ}(z_{t}`, a second script).
    const base = /[^\s$]*$/.exec(parent.text)![0];
    const before = parent.text.slice(0, parent.text.length - base.length);
    parent.text = /\$[^$]*\$$/.test(before) ? `${before.slice(0, -1)}${base}${tex}$` : `${before}$${base}${tex}$`;
  };
  const enter = (path: ScriptStep[]) => {
    let common = 0;
    while (common < path.length && common + 1 < stack.length && stack[common + 1].step === path[common]) common++;
    while (stack.length - 1 > common) close();
    for (let k = common; k < path.length; k++) stack.push({ step: path[k], text: '' });
  };
  for (const p of parseRich(label)) {
    if (p.kind === 'math') {
      enter([]);
      stack[0].text += style === 'tex' ? `$${p.tex}$` : texToUnicode(p.tex);
    } else if (p.kind === 'stack') {
      enter(p.path);
      const top = stack[stack.length - 1];
      if (style === 'unicode') top.text += script('sub', p.sub) + script('sup', p.sup);
      else {
        stack.push({ step: 'sub', text: p.sub });
        close();
        if (stack.length === 1) {
          // `$base_{sub}$` → `$base_{sub}^{sup}$`
          stack[0].text = `${stack[0].text.slice(0, -1)}^{${p.sup}}$`;
        } else top.text += `^{${p.sup}}`;
      }
    } else {
      enter(p.path);
      stack[stack.length - 1].text += p.text;
    }
  }
  while (stack.length > 1) close();
  return stack[0].text.replace(/\s+/g, ' ').trim();
}

/** An equation line as plain text: display TeX (or text with inline math when it holds `$`). */
export function equationToPlain(line: string, style: MathStyle = 'unicode'): string {
  if (line.includes('$')) return richToPlain(line, style);
  return style === 'tex' ? `$${line.trim()}$` : texToUnicode(line);
}
