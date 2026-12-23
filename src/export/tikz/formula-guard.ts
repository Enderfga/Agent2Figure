/**
 * What of a formula may reach the .tikz file. A spec can come from anywhere, and a LaTeX command can read
 * or write files, while MathJax reports only the commands it comes to: not those in the body of an unused
 * `\def`, nor in the argument of `\ref`. So the commands a formula defines get a private name, which means
 * nothing to LaTeX before or outside the definition, and the finished LaTeX holds no command but those,
 * MathJax's and the export's own. A label with any other becomes an image.
 */

import { ConfigurationHandler } from 'mathjax-full/js/input/tex/Configuration.js';
import { MapHandler } from 'mathjax-full/js/input/tex/MapHandler.js';
import { MATHJAX_TEX_PACKAGES, typesetMath } from '../../compiler/math.js';
import { OWN, commandName, tokenEnd } from './math-commands.js';

/** The argument of a `\ref` that is a label name and nothing else. */
export const LABEL_NAME = String.raw`\s*\{[^\\{}#$%&~^]*\}`;
const LABEL_ARGUMENT = new RegExp(`^${LABEL_NAME}`);

interface Names {
  commands: Set<string>;
  environments: Set<string>;
}
let names: Names | null = null;

/** The commands (without the backslash) and environments of the MathJax packages the compiler loads. */
function mathjaxNames(): Names {
  if (names) return names;
  // MathJax fills its tables when the engine loads, with the first formula
  typesetMath('x');
  const keys = (kinds: string[]) =>
    MATHJAX_TEX_PACKAGES.flatMap((pkg) => kinds.flatMap((kind) => (ConfigurationHandler.get(pkg)?.handler as Record<string, string[]> | undefined)?.[kind] ?? []))
      .flatMap((table) => [...((MapHandler.getMap(table) as { map?: Map<string, unknown> } | undefined)?.map?.keys() ?? [])]);
  const found = { commands: new Set(keys(['macro', 'delimiter']).map((k) => k.replace(/^\\/, ''))), environments: new Set(keys(['environment'])) };
  if (found.commands.size > 0) names = found;
  return found;
}

/** Commands the export has already rewritten, by their usual meaning, when a formula's own get their names. */
const REWRITTEN = /^(?:text(?:rm|bf|it|sf|tt|normal|up|color)?|[mh]box|f(?:rame)?box|f?colorbox|color|displaylines|DeclareMathOperator)$/;
/** Commands that make definitions and groups, which this file follows by their usual meaning. */
const STRUCTURE = /^(?:def|let|(?:re)?newcommand|begin|end|left|right)$/;
/** Environments the export takes away, so that they are no group in LaTeX. */
const NO_GROUP = /^\s*\{(?:equation|displaymath|math)\*?\}/;

/**
 * A formula with the commands it defines under private names. MathJax keeps a definition to the end of the
 * formula and LaTeX to the end of the group or cell, so one used after that cannot be written.
 */
export function ownCommands(s: string): string {
  const known = mathjaxNames().commands;
  // Where each definition names its command (true: in braces), and what a \let copies
  const targets = new Map<number, boolean>();
  const copied = new Set<number>();
  /** From where on a name has the formula's meaning. */
  const from = new Map<string, number>();
  for (let i = 0; i < s.length; i = tokenEnd(s, i)) {
    const definition = s[i] === '\\' ? /^\\(def|let|newcommand|renewcommand)(?![A-Za-z])\s*(\{?)\s*(?=\\)/.exec(s.slice(i)) : null;
    if (!definition) continue;
    const at = i + definition[0].length;
    const name = commandName(s, at);
    if (!name || REWRITTEN.test(name) || STRUCTURE.test(name)) throw new Error(`a formula that defines ${s.slice(at, tokenEnd(s, at))}`);
    targets.set(at, definition[2] !== '');
    let start = at;
    if (definition[1] === 'let') {
      const end = tokenEnd(s, at);
      start = end + /^\s*=?\s*/.exec(s.slice(end))![0].length;
      const original = commandName(s, start);
      if (original && STRUCTURE.test(original)) throw new Error(`a formula that gives \\${original} another name`);
      copied.add(start++);
    }
    if (!from.has(name)) from.set(name, start);
  }
  if (targets.size === 0) return s;

  let out = '';
  /** The open groups, each with the commands defined in it. */
  const groups: { cells: boolean; names: string[] }[] = [];
  const gone = new Set<string>();
  const forget = (list: string[] = []) => list.splice(0).forEach((n) => gone.add(n));
  for (let i = 0, end = 0; i < s.length; i = end) {
    end = tokenEnd(s, i);
    const token = s.slice(i, end);
    const name = commandName(s, i);
    const environment = (name === 'begin' || name === 'end') && !NO_GROUP.test(s.slice(end));
    if (token === '{' || name === 'left' || (name === 'begin' && environment)) groups.push({ cells: name === 'begin', names: [] });
    else if (token === '}' || name === 'right' || (name === 'end' && environment)) forget(groups.pop()?.names);
    else if (/^(?:&|\\\\|\\cr)$/.test(token) && groups[groups.length - 1]?.cells) forget(groups[groups.length - 1].names);
    const start = name === null ? undefined : from.get(name);
    if (name === null || start === undefined) {
      out += token;
      continue;
    }
    const braced = targets.get(i);
    if (braced !== undefined) {
      gone.delete(name);
      groups[groups.length - (braced ? 2 : 1)]?.names.push(name);
    } else if (known.has(name) && i < start) {
      if (!copied.has(i)) throw new Error(`a formula that uses \\${name} and then redefines it`);
      out += token;
      continue;
    } else if (gone.has(name)) throw new Error(`a formula that uses \\${name} outside the group that defines it`);
    out += `\\${OWN}${name}`;
  }
  return out;
}

/** What the finished LaTeX of a formula holds that it may not, or null. `written`: the export's own commands. */
export function forbidden(tex: string, written: ReadonlySet<string>): string | null {
  const { commands, environments } = mathjaxNames();
  for (const m of tex.matchAll(/\\([A-Za-z]+|[^]|$)|%|\^\^/gu)) {
    const name = m[1];
    // `^^5c` is a backslash to TeX, and what follows a `%` is not there
    if (name === undefined) return m[0];
    if (!commands.has(name) && !written.has(name) && !name.startsWith(OWN)) return `\\${name}`;
    const rest = tex.slice(m.index + m[0].length);
    if (name === 'begin' || name === 'end') {
      // \begin{input} is \input
      const environment = /^\s*\{([A-Za-z]+\*?)\}/.exec(rest)?.[1];
      if (!environment || !environments.has(environment)) return `\\${name}{${environment ?? '…'}}`;
    }
    if ((name === 'ref' || name === 'eqref') && !LABEL_ARGUMENT.test(rest)) return `a \\${name} to something other than a label name`;
  }
  return null;
}
