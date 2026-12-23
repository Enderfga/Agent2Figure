/**
 * Unicode characters as LaTeX. A label may hold any character its fonts draw, but pdfLaTeX's 8-bit
 * text fonts only have Latin letters and common punctuation. Those stay as they are in the source
 * (readable, and every engine takes UTF-8); Greek, arrows, operators and letterlike symbols become
 * math commands, which every engine draws the same way.
 */

/** `command character…` per line: each character after the command is written as that command. */
const MATH_TABLE = String.raw`
\alpha α|\beta β|\gamma γ|\delta δ|\varepsilon ε|\epsilon ϵ|\zeta ζ|\eta η|\theta θ|\vartheta ϑ|\iota ι|\kappa κ|\varkappa ϰ
\lambda λ|\mu μµ|\nu ν|\xi ξ|o ο|\pi π|\varpi ϖ|\rho ρ|\varrho ϱ|\sigma σ|\varsigma ς|\tau τ|\upsilon υ|\varphi φ|\phi ϕ|\chi χ|\psi ψ|\omega ω
\Gamma Γ|\Delta Δ∆|\Theta Θ|\Lambda Λ|\Xi Ξ|\Pi Π|\Sigma Σ|\Upsilon Υ|\Phi Φ|\Psi Ψ|\Omega ΩΩ
\mathrm{A} Α|\mathrm{B} Β|\mathrm{E} Ε|\mathrm{Z} Ζ|\mathrm{H} Η|\mathrm{I} Ι|\mathrm{K} Κ|\mathrm{M} Μ|\mathrm{N} Ν|\mathrm{O} Ο|\mathrm{P} Ρ|\mathrm{T} Τ|\mathrm{X} Χ
\leftarrow ←⟵|\rightarrow →⟶➔➜➝➞|\leftrightarrow ↔⟷|\uparrow ↑|\downarrow ↓|\updownarrow ↕|\nearrow ↗|\searrow ↘|\swarrow ↙|\nwarrow ↖
\Leftarrow ⇐⟸|\Rightarrow ⇒⟹|\Leftrightarrow ⇔⟺|\Uparrow ⇑|\Downarrow ⇓|\Updownarrow ⇕|\mapsto ↦⟼|\hookrightarrow ↪|\hookleftarrow ↩
\nrightarrow ↛|\nleftarrow ↚|\leadsto ↝⇝|\twoheadrightarrow ↠|\twoheadleftarrow ↞|\rightarrowtail ↣|\leftarrowtail ↢|\looparrowright ↬|\looparrowleft ↫
\circlearrowleft ↺⟲|\circlearrowright ↻⟳|\curvearrowleft ↶|\curvearrowright ↷|\rightleftarrows ⇄|\leftrightarrows ⇆|\rightrightarrows ⇉|\leftleftarrows ⇇|\upuparrows ⇈|\downdownarrows ⇊
\rightleftharpoons ⇌|\leftrightharpoons ⇋|\rightharpoonup ⇀|\rightharpoondown ⇁|\leftharpoonup ↼|\leftharpoondown ↽|\nRightarrow ⇏|\nLeftarrow ⇍|\nLeftrightarrow ⇎|\Lsh ↰|\Rsh ↱
\forall ∀|\exists ∃|\nexists ∄|\varnothing ∅⌀|\in ∈∊|\notin ∉|\ni ∋∍|\subset ⊂|\supset ⊃|\subseteq ⊆|\supseteq ⊇|\nsubseteq ⊈|\nsupseteq ⊉|\subsetneq ⊊|\supsetneq ⊋|\sqsubseteq ⊑|\sqsupseteq ⊒|\sqsubset ⊏|\sqsupset ⊐
\cap ∩|\cup ∪|\uplus ⊎|\sqcap ⊓|\sqcup ⊔|\setminus ∖|\wedge ∧|\vee ∨|\neg ¬|\bigwedge ⋀|\bigvee ⋁|\bigcap ⋂|\bigcup ⋃|\complement ∁
\sum ∑|\prod ∏|\coprod ∐|\int ∫|\iint ∬|\iiint ∭|\oint ∮|\surd √|\partial ∂|\nabla ∇|\infty ∞|\propto ∝
\pm ±|\mp ∓|\times ×|\div ÷|\cdot ·⋅∙|\ast ∗|\star ⋆|\circ ∘|\bullet •|\oplus ⊕|\ominus ⊖|\otimes ⊗|\oslash ⊘|\odot ⊙|\circledcirc ⊚|\circledast ⊛|\circleddash ⊝|\boxplus ⊞|\boxminus ⊟|\boxtimes ⊠|\boxdot ⊡
\dagger †|\ddagger ‡|\amalg ⨿|\ltimes ⋉|\rtimes ⋊|\bowtie ⋈|\wr ≀|\diamond ⋄|- −
\leq ≤|\geq ≥|\leqslant ⩽|\geqslant ⩾|\leqq ≦|\geqq ≧|\ll ≪|\gg ≫|\lll ⋘|\ggg ⋙|\nleq ≰|\ngeq ≱|\nless ≮|\ngtr ≯|\lesssim ≲|\gtrsim ≳|\lessgtr ≶|\gtrless ≷|\lessapprox ⪅|\gtrapprox ⪆|\prec ≺|\succ ≻|\preceq ≼⪯|\succeq ≽⪰
\neq ≠|\equiv ≡|\not\equiv ≢|\approx ≈|\not\approx ≉|\sim ∼|\nsim ≁|\simeq ≃|\cong ≅|\ncong ≇|\asymp ≍|\doteq ≐|\triangleq ≜|\approxeq ≊|\eqsim ≂|\circeq ≗|\bumpeq ≏|\mathrel{:=} ≔
\perp ⊥|\top ⊤|\vdash ⊢|\dashv ⊣|\models ⊨⊧|\Vdash ⊩|\Vvdash ⊪|\nvdash ⊬|\nvDash ⊭|\parallel ∥|\nparallel ∦|\mid ∣|\nmid ∤|\Vert ‖
\therefore ∴|\because ∵|\angle ∠|\measuredangle ∡|\sphericalangle ∢|\triangle △▵|\bigtriangledown ▽|\triangledown ▿|\square □◻▫|\blacksquare ■◼▪|\lozenge ◊|\blacklozenge ⧫
\blacktriangle ▲▴|\blacktriangledown ▼▾|\vartriangleright ⊳▷▹|\vartriangleleft ⊲◁◃|\blacktriangleright ▶▸►|\blacktriangleleft ◀◂◄|\trianglelefteq ⊴|\trianglerighteq ⊵|\bigcirc ◯|\bigstar ★
\langle ⟨⟨|\rangle ⟩|\lceil ⌈|\rceil ⌉|\lfloor ⌊|\rfloor ⌋|\cdots ⋯|\vdots ⋮|\ddots ⋱
\prime ′|\prime\prime ″|\prime\prime\prime ‴|\backprime ‵
\mathbb{C} ℂ|\mathbb{H} ℍ|\mathbb{N} ℕ|\mathbb{P} ℙ|\mathbb{Q} ℚ|\mathbb{R} ℝ|\mathbb{Z} ℤ|\mathcal{B} ℬ|\mathcal{E} ℰ|\mathcal{F} ℱ|\mathcal{H} ℋ|\mathcal{I} ℐ|\mathcal{L} ℒ|\mathcal{M} ℳ|\mathcal{R} ℛ
\mathfrak{C} ℭ|\mathfrak{H} ℌ|\mathfrak{Z} ℨ|\Im ℑ|\Re ℜ|\ell ℓ|\wp ℘|\hbar ℏ|h ℎ|\aleph ℵ|\beth ℶ|\gimel ℷ|\daleth ℸ|\mho ℧|\Finv Ⅎ
\clubsuit ♣|\diamondsuit ♦♢|\heartsuit ♥♡|\spadesuit ♠|\flat ♭|\natural ♮|\sharp ♯|\checkmark ✓
`;

const MATH = new Map<string, string>();
for (const entry of MATH_TABLE.split(/[|\n]/)) {
  const at = entry.lastIndexOf(' ');
  if (at <= 0) continue;
  for (const ch of entry.slice(at + 1)) MATH.set(ch, entry.slice(0, at));
}

/** Text dingbats, numbered as in the `pifont` package. */
const DING: Record<string, number> = { '✔': 52, '✕': 53, '✖': 54, '✗': 55, '✘': 56, '●': 108, '❍': 109, '◆': 117, '❖': 118 };
for (let i = 0; i < 10; i++) {
  DING[String.fromCodePoint(0x2460 + i)] = 172 + i;
  DING[String.fromCodePoint(0x2776 + i)] = 182 + i;
  DING[String.fromCodePoint(0x2780 + i)] = 192 + i;
  DING[String.fromCodePoint(0x278a + i)] = 202 + i;
}

const SUPERSCRIPTS = new Map([...'⁰⁴⁵⁶⁷⁸⁹⁺⁻⁼⁽⁾ⁿⁱ'].map((c, i) => [c, '0456789+-=()ni'[i]]));
const SUBSCRIPTS = new Map([...'₀₁₂₃₄₅₆₇₈₉₊₋₌₍₎ₐₑₒₓₕₖₗₘₙₚₛₜᵢⱼᵣᵤᵥ'].map((c, i) => [c, '0123456789+-=()aeoxhklmnpstijruv'[i]]));

/** The mathematical alphabets of U+1D400…: first character, letters covered, and their command. */
const ALPHABETS: [number, string, string][] = [
  [0x1d400, 'AZaz', '\\mathbf'],
  [0x1d434, 'AZaz', ''],
  [0x1d468, 'AZaz', '\\boldsymbol'],
  [0x1d49c, 'AZ', '\\mathcal'],
  [0x1d504, 'AZaz', '\\mathfrak'],
  [0x1d538, 'AZ', '\\mathbb'],
  [0x1d5a0, 'AZaz', '\\mathsf'],
  [0x1d670, 'AZaz', '\\mathtt'],
];

/** A mathematical-alphabet letter (`𝒩`, `𝔼`) as its font command. */
function alphabetLetter(ch: string): string | null {
  const cp = ch.codePointAt(0)!;
  // Double-struck small letters and digits, which amssymb lacks: as math-commands.ts writes \mathbb{k}
  const small = cp >= 0x1d552 && cp <= 0x1d56b ? String.fromCharCode(97 + cp - 0x1d552) : cp >= 0x1d7d8 && cp <= 0x1d7e1 ? String(cp - 0x1d7d8) : null;
  if (small) return small === 'k' ? '\\Bbbk' : small === '1' || small === 'h' ? `\\atfds{${small}}` : `\\atfbbold{${small}}`;
  for (const [start, ranges, command] of ALPHABETS) {
    const i = cp - start;
    if (i < 0 || i >= ranges.length * 13) continue;
    const letter = String.fromCharCode(i < 26 ? 65 + i : 97 + i - 26);
    return command ? `${command}{${letter}}` : letter;
  }
  return null;
}

/** The math-mode TeX of a character beyond ASCII, or null when there is none. */
export function mathCommand(ch: string): string | null {
  const direct = MATH.get(ch) ?? alphabetLetter(ch);
  if (direct) return direct;
  const sup = SUPERSCRIPTS.get(ch);
  if (sup) return `{}^{${sup}}`;
  const sub = SUBSCRIPTS.get(ch);
  return sub ? `{}_{${sub}}` : null;
}

/** Primes, which math mode raises only as a superscript. */
const PRIMES = /^[\u2032-\u2035]$/;

/** Text accents (`\^{z}`) for combining marks, for letters the text fonts have no single glyph for. */
const TEXT_ACCENTS: Record<string, string> = {
  '\u0300': '\\`',
  '\u0301': "\\'",
  '\u0302': '\\^',
  '\u0303': '\\~',
  '\u0304': '\\=',
  '\u0306': '\\u',
  '\u0307': '\\.',
  '\u0308': '\\"',
  '\u030A': '\\r',
  '\u030B': '\\H',
  '\u030C': '\\v',
  '\u0323': '\\d',
  '\u0327': '\\c',
  '\u0328': '\\k',
  '\u0331': '\\b',
};

/** The marks drawn under their letter. */
const BELOW = /[\u0323-\u0331]/;

/** Math accents for the same marks, for letters that are math commands (`ε` + U+0303 is `\tilde{\varepsilon}`). */
const MATH_ACCENTS: Record<string, string> = {
  '̀': '\\grave',
  '́': '\\acute',
  '̂': '\\hat',
  '̃': '\\tilde',
  '̄': '\\bar',
  '̅': '\\bar',
  '̆': '\\breve',
  '̇': '\\dot',
  '̈': '\\ddot',
  '̊': '\\mathring',
  '̌': '\\check',
  '⃗': '\\vec',
};

/**
 * Characters the Latin text encodings (T1 and TS1) draw in every engine, written as they are.
 * `·` and `×` are among them, so the commonest separators stay readable.
 */
const TEXT_CHARS = /^[\u00A1-\u00AC\u00AE-\u00B4\u00B6-\u00D6\u00D7-\u00FF\u0100-\u0107\u010A-\u0111\u0112-\u0115\u0116-\u011B\u011E-\u011F\u0130\u0131\u0139-\u013E\u0141-\u0144\u0147-\u0148\u014A\u014B\u0150-\u0155\u0158-\u015B\u015E-\u0165\u016E-\u0171\u0178-\u017E\u0218-\u021B\u2013\u2014\u2018-\u201A\u201C-\u201E\u2020-\u2022\u2026\u2030\u2039\u203A\u20AC\u2122]$/;

/** Text-mode TeX of characters that need a command of their own. */
const TEXT_COMMANDS: Record<string, string> = {
  '\\': '\\textbackslash{}',
  '{': '\\{',
  '}': '\\}',
  $: '\\$',
  '&': '\\&',
  '#': '\\#',
  '%': '\\%',
  _: '\\_',
  '^': '\\textasciicircum{}',
  '~': '\\textasciitilde{}',
  '"': '\\textquotedbl{}',
  '`': '\\atfgrave{}',
  // Straight, as the figure's fonts draw it: a plain ' is a curly quote in TeX
  "'": '\\textquotesingle{}',
  '\u013F': 'L\u00B7',
  '\u0140': 'l\u00B7',
  '\u02C6': '\\atfhat{}',
  '\u02DC': '\\atftilde{}',
  '\u00A0': '~',
  '\u2002': '\\enspace{}',
  '\u2003': '\\quad{}',
  '\u2009': '\\,',
  '\u200A': '\\,',
  '\u202F': '\\,',
  '\u2010': '-',
  '\u2011': '-',
};

/** The commands the tables above write (without the backslash), for the check of a finished formula. */
export const CHARACTER_COMMANDS: ReadonlySet<string> = new Set(
  [...MATH.values(), ...ALPHABETS.map(([, , command]) => command), ...[TEXT_ACCENTS, MATH_ACCENTS, TEXT_COMMANDS].flatMap((t) => Object.values(t)), '\\Bbbk\\atfds\\atfbbold\\ding\\boldsymbol\\kern']
    .flatMap((tex) => [...tex.matchAll(/\\([A-Za-z]+|.)/g)].map((m) => m[1])),
);

/** Invisible characters: they have no width and no ink. */
const INVISIBLE = /^[\u00AD\u200B-\u200F\u2060\uFE00-\uFE0F\uFEFF]$/;

/** Pairs a TeX text font would join into another character (`--` into a dash, `<<` into a guillemet). */
const TEX_LIGATURE = /(?<=-)(?=-)|(?<=<)(?=<)|(?<=>)(?=>)|(?<=,)(?=,)|(?<=')(?=')|(?<=[?!])(?=`)/g;

export interface TexText {
  tex: string;
  /** Characters with no LaTeX form that every engine draws; they are left as they are. */
  unmapped: string[];
}

export interface TexTextOptions {
  bold?: boolean;
  /** Wraps a character drawn from another font (math, dingbats): monospace text keeps its columns with it. */
  foreign?: (tex: string) => string;
}

/** Literal text as LaTeX text-mode source. */
export function escapeTexText(text: string, opts: TexTextOptions = {}): TexText {
  const foreign = opts.foreign ?? ((tex: string) => tex);
  const unmapped: string[] = [];
  const math = (m: string) => foreign(opts.bold ? `$\\boldsymbol{${m}}$` : `$${m}$`);
  const one = (ch: string): string | null => {
    const command = TEXT_COMMANDS[ch];
    if (command !== undefined) return command;
    if ((ch >= ' ' && ch <= '~') || TEXT_CHARS.test(ch)) return ch;
    if (INVISIBLE.test(ch)) return '';
    const m = mathCommand(ch);
    // A prime in text sits raised, as the figure's fonts draw it; TeX's \prime alone is a large slash
    if (m && PRIMES.test(ch)) return math(`{}^{${m}}`);
    if (m) return math(m);
    if (DING[ch] !== undefined) return foreign(`\\ding{${DING[ch]}}`);
    return null;
  };
  let tex = '';
  for (const cluster of text.replace(TEX_LIGATURE, '\u0000').match(/\P{M}\p{M}*|\p{M}+/gu) ?? []) {
    const composed = cluster.normalize('NFC');
    const [base, ...marks] = [...cluster.normalize('NFD')];
    const letter = marks.length > 0 && marks.every((k) => k in MATH_ACCENTS) ? (mathCommand(base) ?? (/[A-Za-z]/.test(base) && !marks.every((k) => k in TEXT_ACCENTS) ? base : null)) : null;
    if (letter) {
      tex += math(marks.reduce((acc, k) => `${MATH_ACCENTS[k]}{${acc}}`, letter));
      continue;
    }
    const drawn = [...composed].length === 1 && TEXT_CHARS.test(composed);
    if (!drawn && marks.length > 0 && /[A-Za-z]/.test(base) && marks.every((k) => k in TEXT_ACCENTS)) {
      // TeX sets an accent on a single character, but a mark below under anything: those go outside
      marks.sort((a, b) => Number(BELOW.test(a)) - Number(BELOW.test(b)));
      tex += marks.reduce((acc, k) => `${TEXT_ACCENTS[k]}{${acc}}`, base);
      continue;
    }
    for (const ch of [...composed].length === 1 ? [composed] : [...cluster]) {
      if (ch === '\u0000') {
        // LuaTeX forms a ligature across an empty group
        tex += '{\\kern0pt}';
        continue;
      }
      const out = one(ch);
      if (out === null) unmapped.push(ch);
      // `$a$$b$` reads as display math; an empty group keeps the two formulas apart
      if (out?.startsWith('$') && tex.endsWith('$') && !tex.endsWith('\\$')) tex += '{}';
      tex += out ?? ch;
    }
  }
  return { tex, unmapped };
}
