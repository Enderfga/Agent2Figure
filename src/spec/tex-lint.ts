import { parseRich } from '../compiler/rich-text.js';
import type { Diagnostic, JsonPath } from './errors.js';
import { formatPath } from './errors.js';
import { type FigureSpec, type LayoutNode, isContainerNode } from './schema.js';

/**
 * Checks of the strings a figure draws, for TeX written in a way the compiler cannot set:
 *
 * - A TeX command written with one backslash in JSON: `"\beta"` is the JSON escape `\b` (a
 *   backspace) followed by `eta`, `"\frac"` a form feed and `rac`, `"\theta"` a tab and `heta`.
 *   The control characters cannot be drawn (a backspace or form feed is not even allowed in XML)
 *   and the label silently loses its command, so they are errors at the string's path, with the
 *   string as it should be written (`"$\\beta$"`).
 * - TeX outside `$…$` (`\frac{d}{dt} x`, `x_t`, `y^2`, `Q_{θ^-}`): drawn as the characters
 *   themselves, so it is a warning with the string wrapped in `$…$`.
 */

type At = (path: JsonPath, d: Omit<Diagnostic, 'path' | 'context'>, ctxPath?: JsonPath) => Diagnostic;

/** JSON escapes that turn the backslash of a TeX command into a control character. */
const ESCAPE_LETTER: Record<string, string> = { '\b': 'b', '\f': 'f', '\t': 't', '\n': 'n', '\r': 'r' };
const CONTROL_NAME: Record<string, string> = {
  '\b': 'backspace',
  '\f': 'form feed',
  '\t': 'tab',
  '\n': 'line break',
  '\r': 'carriage return',
};

/** Control characters no label can hold: everything below U+0020 except tab, line feed and carriage return. */
// eslint-disable-next-line no-control-regex
const FORBIDDEN_CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F]/;

/**
 * TeX commands whose first letter is a JSON escape that keeps a drawable-looking character (tab,
 * line feed, carriage return). Outside math, one of these right after such a character is taken as
 * a lost backslash (`"Policy \theta"`); other words after a line break are a line break.
 */
const TNR_COMMANDS = new Set([
  'tau',
  'theta',
  'times',
  'tilde',
  'text',
  'textbf',
  'textit',
  'textrm',
  'textsf',
  'texttt',
  'tfrac',
  'top',
  'to',
  'triangle',
  'triangleq',
  'nabla',
  'nu',
  'neq',
  'neg',
  'not',
  'notin',
  'ne',
  'ni',
  'newline',
  'nleq',
  'ngeq',
  'nmid',
  'rho',
  'right',
  'rightarrow',
  'rangle',
  'rm',
  'rceil',
  'rfloor',
  'rvert',
  'rVert',
]);

function isLetter(c: string | undefined): boolean {
  return c !== undefined && /[A-Za-z]/.test(c);
}

function hex(c: string): string {
  return `U+${c.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')}`;
}

/** Ranges of `s` inside `$…$` pairs as written (any unescaped `$` opens and the next one closes). */
function looseMathRanges(s: string): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  let open = -1;
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '\\') {
      i++;
      continue;
    }
    if (s[i] !== '$') continue;
    if (open < 0) open = i;
    else {
      out.push([open + 1, i]);
      open = -1;
    }
  }
  return out;
}

interface EscapeFinding {
  index: number;
  /** The TeX command the escape most likely was (`\beta`), when it reads as one. */
  command?: string;
  severity: 'error' | 'warning';
}

/**
 * Control characters in `s` that are a lost TeX backslash or cannot be drawn at all. `display` is
 * true for strings that are TeX as a whole (equation lines).
 */
export function findEscapeProblems(s: string, display = false): EscapeFinding[] {
  const out: EscapeFinding[] = [];
  let ranges: Array<[number, number]> | undefined;
  const inMath = (i: number) => display || (ranges ??= looseMathRanges(s)).some(([a, b]) => i >= a && i < b);
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c >= ' ' || c === undefined) continue;
    const letter = ESCAPE_LETTER[c];
    const tail = /^[A-Za-z]*/.exec(s.slice(i + 1))![0];
    const command = letter && tail ? `\\${letter}${tail}` : undefined;
    if (FORBIDDEN_CONTROL.test(c)) {
      out.push({ index: i, command, severity: 'error' });
      continue;
    }
    // Tab, line feed, carriage return: a lost backslash only when a TeX command name follows.
    if (!isLetter(s[i + 1])) continue;
    if (inMath(i)) out.push({ index: i, command, severity: 'error' });
    else if (TNR_COMMANDS.has(`${letter}${tail}`)) out.push({ index: i, command, severity: 'warning' });
  }
  return out;
}

/** `s` with the backslash of each finding restored, written as a JSON string. */
function restoredJson(s: string, findings: EscapeFinding[]): string {
  const at = new Map(findings.filter((f) => f.command).map((f) => [f.index, f]));
  let out = '';
  for (let i = 0; i < s.length; i++) {
    const f = at.get(i);
    if (f) out += `\\${ESCAPE_LETTER[s[i]]}`;
    else if (findings.some((g) => g.index === i)) continue;
    else out += s[i];
  }
  return JSON.stringify(out);
}

/** The diagnostic for the escape problems of one string, or undefined. */
export function escapeDiagnostic(s: string, display = false): Omit<Diagnostic, 'path' | 'context'> | undefined {
  const findings = findEscapeProblems(s, display);
  if (findings.length === 0) return undefined;
  const severity = findings.some((f) => f.severity === 'error') ? 'error' : 'warning';
  const commands = findings.filter((f) => f.command);
  if (commands.length > 0) {
    const names = [...new Set(commands.map((f) => f.command!))];
    const escapes = [...new Set(commands.map((f) => `"\\${ESCAPE_LETTER[s[f.index]]}" is a ${CONTROL_NAME[s[f.index]]}`))];
    const others = findings.filter((f) => !f.command).map((f) => hex(s[f.index]));
    return {
      severity,
      code: 'tex_escape',
      message:
        `${names.join(', ')} ${names.length > 1 ? 'were read as JSON escapes' : 'was read as a JSON escape'} (${escapes.join(', ')}), not TeX` +
        (others.length ? `; the string also holds control character ${others.join(', ')}` : ''),
      hint: `every TeX backslash is written twice in JSON: write ${restoredJson(s, findings)}`,
    };
  }
  const chars = [...new Set(findings.map((f) => hex(s[f.index])))];
  return {
    severity,
    code: 'control_character',
    message: `the string holds control character${chars.length > 1 ? 's' : ''} ${chars.join(', ')}, which cannot be drawn`,
    hint: `remove ${chars.length > 1 ? 'them' : 'it'}: ${restoredJson(s, findings)}`,
  };
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/**
 * Lost TeX backslashes and undrawable control characters in every string of the (expanded,
 * unvalidated) spec. A string that several component instances share is reported once.
 */
export function stringEscapeDiagnostics(doc: unknown, at: At): Diagnostic[] {
  const out: Diagnostic[] = [];
  const seen = new Set<string>();
  const visit = (v: unknown, path: JsonPath, display: boolean) => {
    if (typeof v === 'string') {
      const d = escapeDiagnostic(v, display);
      if (!d) return;
      const diag = at(path, d);
      const key = `${formatPath(diag.path)}|${diag.code}`;
      if (seen.has(key)) return;
      seen.add(key);
      out.push(diag);
    } else if (Array.isArray(v)) {
      v.forEach((x, i) => visit(x, [...path, i], display));
    } else if (isRecord(v)) {
      for (const [k, x] of Object.entries(v)) visit(x, [...path, k], k === 'lines' && v.kind === 'equation');
    }
  };
  visit(doc, [], false);
  return out;
}

// ─── TeX outside $…$ ─────────────────────────────────────────────────────────

const WINDOWS_PATH = /(?<![^\s"'([])[A-Za-z]:\\[^\s"')\]]*/g;

/** Markup in a run of text (outside math) that the compiler draws as its own characters. */
const OUTSIDE_MATH_PATTERNS: Array<{ re: RegExp; what: string }> = [
  { re: /\\[A-Za-z]+/, what: 'TeX command' },
  { re: /\\[^A-Za-z\s$]/, what: 'TeX control symbol' },
  { re: /(?:^|[^A-Za-z0-9])[A-Za-z]_[A-Za-z0-9](?![A-Za-z0-9])/, what: 'bare subscript' },
  { re: /\^[-+*(0-9A-Za-z\p{Script=Greek}]/u, what: 'bare superscript' },
];

/** The first piece of markup outside `$…$` in a rich label, described, or undefined. */
export function texOutsideMath(label: string): string | undefined {
  for (const p of parseRich(label)) {
    if (p.kind === 'math') continue;
    const runs = p.kind === 'stack' ? [p.sub, p.sup] : [p.text];
    for (const run of runs) {
      const text = run.replace(WINDOWS_PATH, ' ');
      for (const { re, what } of OUTSIDE_MATH_PATTERNS) {
        const m = re.exec(text);
        if (m) {
          const found = m[0].replace(/^[^\\A-Za-z_^]/, '');
          // `x^{…}` inside a legacy script group is a nested group; `^` there is an unbraced one.
          return p.kind === 'text' && p.path.length > 0 && /[_^]/.test(found)
            ? `unbraced script "${found}" inside a script group`
            : `${what} "${found}"`;
        }
      }
    }
  }
  return undefined;
}

/** True for a word (no spaces) that holds TeX markup. */
function isTexWord(w: string): boolean {
  const text = w.replace(WINDOWS_PATH, ' ');
  return /[_^]\{/.test(text) || OUTSIDE_MATH_PATTERNS.some(({ re }) => re.test(text));
}

/** A word that joins a formula next to it: operators, single letters, numbers, brackets. */
function joinsFormula(w: string): boolean {
  return /^[-+=×·*/<>≤≥≈∼~|:,.()[\]0-9]+$/.test(w) || /^[([]?[A-Za-z\p{Script=Greek}][′'’]*[)\],.:]*$/u.test(w);
}

/** Words of a label at brace depth 0 (a formula's braces may hold spaces), with their separators. */
function wordsOf(s: string): string[] {
  const out: string[] = [];
  let cur = '';
  let depth = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '\\' && i + 1 < s.length) {
      cur += c + s[i + 1];
      i++;
      continue;
    }
    if (c === '{') depth++;
    else if (c === '}' && depth > 0) depth--;
    if (/\s/.test(c) && depth === 0) {
      if (cur) out.push(cur);
      out.push(c);
      cur = '';
      continue;
    }
    cur += c;
  }
  if (cur) out.push(cur);
  return out;
}

function balanced(s: string, open: string, close: string): boolean {
  let d = 0;
  for (const c of s) {
    if (c === open) d++;
    else if (c === close && --d < 0) return false;
  }
  return d === 0;
}

/**
 * The label with its TeX wrapped in `$…$`: each run of words holding markup (with the operators,
 * single letters and brackets between them) becomes one formula; prose and punctuation stay
 * outside. `Policy \theta` → `Policy $\theta$`, `x_t + y^2` → `$x_t + y^2$`.
 */
export function wrapTexInMath(label: string): string {
  // Text already in $…$ stays as it is: only the runs between formulas are wrapped.
  let out = '';
  let i = 0;
  for (const [a, b] of looseMathRanges(label)) {
    out += wrapRun(label.slice(i, a - 1)) + label.slice(a - 1, b + 1);
    i = b + 1;
  }
  return out + wrapRun(label.slice(i));
}

const OPERATOR_WORD = /^[-+=×·*/<>≤≥≈∼~|:,.;]+$/;

/** The words of `text` holding TeX wrapped in `$…$`, with the formula words next to them. */
function wrapRun(text: string): string {
  const tokens = wordsOf(text);
  const words = tokens.map((t, idx) => ({ t, idx })).filter((x) => !/^\s$/.test(x.t));
  const tex = words.map((w) => isTexWord(w.t));
  const joins = words.map((w) => joinsFormula(w.t));
  const out = [...tokens];
  let k = 0;
  while (k < words.length) {
    if (!tex[k]) {
      k++;
      continue;
    }
    // Grow over formula words (variables, operators, numbers); never start or end on an operator.
    let a = k;
    while (a > 0 && joins[a - 1] && !tex[a - 1]) a--;
    let b = k;
    while (b + 1 < words.length && (tex[b + 1] || joins[b + 1])) b++;
    while (b > k && OPERATOR_WORD.test(words[b].t)) b--;
    while (a < k && OPERATOR_WORD.test(words[a].t)) a++;
    const span = tokens.slice(words[a].idx, words[b].idx + 1).join('');
    let first = words[a].t;
    let last = words[b].t;
    let lead = '';
    let trail = '';
    // Prose glued on by a hyphen (`\epsilon-Prediction`) and closing punctuation stay outside.
    const hyphenTail = /-[A-Za-z]{3,}[A-Za-z-]*[,.:;]?$/.exec(last);
    const punct = /[,.:;]+$/.exec(last);
    const closer = /[)\]]+$/.exec(last);
    if (hyphenTail && !isTexWord(hyphenTail[0])) trail = hyphenTail[0];
    else if (punct) trail = punct[0];
    else if (closer && !balanced(span, '(', ')')) trail = closer[0];
    last = last.slice(0, last.length - trail.length);
    if (a === b) first = last;
    const opener = /^[([]+/.exec(first);
    if (opener && !balanced(span.slice(0, span.length - trail.length), '(', ')')) {
      lead = opener[0];
      first = first.slice(lead.length);
      if (a === b) last = first;
    }
    if (a === b) out[words[a].idx] = `${lead}$${first}$${trail}`;
    else {
      out[words[a].idx] = `${lead}$${first}`;
      out[words[b].idx] = `${last}$${trail}`;
    }
    k = b + 1;
  }
  return out.join('');
}

interface LabelField {
  path: JsonPath;
  text: string;
}

/** The strings a figure draws as rich text (code lines are monospace, equation lines are TeX). */
export function richLabelFields(spec: FigureSpec): LabelField[] {
  const out: LabelField[] = [];
  const add = (path: JsonPath, v: unknown) => {
    if (typeof v === 'string' && v) out.push({ path, text: v });
  };
  const addList = (path: JsonPath, v: unknown) => {
    if (Array.isArray(v)) v.forEach((x, i) => add([...path, i], x));
  };
  if (spec.meta.title) add(['meta', 'title'], spec.meta.title);
  const walk = (n: LayoutNode, p: JsonPath) => {
    const r = n as Record<string, unknown>;
    for (const f of ['label', 'sublabel', 'title', 'subtitle', 'badge', 'stepTag', 'repeat', 'leftTag', 'rightTag', 'vectorLabel', 'chordLabel']) {
      add([...p, f], r[f]);
    }
    if (n.kind === 'op') add([...p, 'symbol'], n.symbol);
    if (n.kind === 'module') addList([...p, 'lines'], n.lines);
    if (n.kind === 'note') addList([...p, 'items'], n.items);
    if (n.kind === 'asset') {
      add([...p, 'tag'], n.tag);
      n.marks?.forEach((m, i) => add([...p, 'marks', i, 'label'], m.label));
    }
    if (n.kind === 'cells') {
      addList([...p, 'rowLabels'], n.rowLabels);
      addList([...p, 'colLabels'], n.colLabels);
      n.spans?.forEach((s, i) => add([...p, 'spans', i, 'label'], s.label));
      n.rows.forEach((r, i) => r.forEach((c, j) => (typeof c === 'object' ? add([...p, 'rows', i, j, 'text'], c.text) : add([...p, 'rows', i, j], c))));
    }
    if (n.kind === 'flow_field') addList([...p, 'midTags'], n.midTags);
    if (n.kind === 'token_seq') n.groups.forEach((g, i) => add([...p, 'groups', i, 'tag'], g.tag));
    if (isContainerNode(n)) n.children.forEach((c, i) => walk(c, [...p, 'children', i]));
  };
  walk(spec.root, ['root']);
  spec.edges.forEach((e, i) => add(['edges', i, 'label'], e.label));
  if (Array.isArray(spec.legend)) spec.legend.forEach((it, i) => add(['legend', i, 'label'], it.label));
  return out;
}

/** Warnings for TeX outside `$…$` in drawn strings, each with the string wrapped in math. */
export function texOutsideMathDiagnostics(spec: FigureSpec, at: At): Diagnostic[] {
  const out: Diagnostic[] = [];
  for (const { path, text } of richLabelFields(spec)) {
    // Control characters are reported by stringEscapeDiagnostics.
    if (/[\u0000-\u001F]/.test(text)) continue;
    const found = texOutsideMath(text);
    if (!found) continue;
    const fixed = wrapTexInMath(text);
    out.push(
      at(
        path,
        {
          severity: 'warning',
          code: 'tex_outside_math',
          message: `${found} outside $…$ is drawn as written, not typeset`,
          hint: fixed !== text ? `write the math between $…$: ${JSON.stringify(fixed)}` : 'write the math between $…$',
        },
        path.slice(0, -1),
      ),
    );
  }
  return out;
}
