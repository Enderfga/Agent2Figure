import jsonc from 'jsonc-parser';
import type { Node as JsonNode, ParseError } from 'jsonc-parser';
import { type Diagnostic, type JsonPath, type LocationIndex, type SourceLocation, emptyLocationIndex, pathKey } from './errors.js';

/**
 * Position-aware reading of FigureSpec documents. Specs are JSON; comments and trailing commas are
 * accepted (JSONC), so hand-written specs can be annotated. Every value and property key is
 * indexed by its JSON path so validation errors can point at `file:line:column`.
 */

export interface ParsedSource {
  /** The parsed value (undefined when the text has syntax errors). */
  value: unknown;
  locations: LocationIndex;
  errors: Diagnostic[];
  warnings: Diagnostic[];
}

const PARSE_ERROR_TEXT: Record<string, string> = {
  InvalidSymbol: 'invalid symbol',
  InvalidNumberFormat: 'invalid number',
  PropertyNameExpected: 'expected a property name in double quotes',
  ValueExpected: 'expected a value',
  ColonExpected: 'expected ":"',
  CommaExpected: 'expected ","',
  CloseBraceExpected: 'expected "}"',
  CloseBracketExpected: 'expected "]"',
  EndOfFileExpected: 'unexpected content after the end of the document',
  InvalidCommentToken: 'invalid comment',
  UnexpectedEndOfComment: 'unterminated comment',
  UnexpectedEndOfString: 'unterminated string',
  UnexpectedEndOfNumber: 'unterminated number',
  InvalidUnicode: 'invalid unicode escape',
  InvalidEscapeCharacter: 'invalid escape character',
  InvalidCharacter: 'invalid character',
};

function lineStarts(text: string): number[] {
  const starts = [0];
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) === 10) starts.push(i + 1);
  }
  return starts;
}

function makeLocator(text: string, file?: string): (offset: number) => SourceLocation {
  const starts = lineStarts(text);
  return (offset: number) => {
    let lo = 0;
    let hi = starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (starts[mid] <= offset) lo = mid;
      else hi = mid - 1;
    }
    return { ...(file ? { file } : {}), line: lo + 1, column: offset - starts[lo] + 1 };
  };
}

/**
 * The backslashes in the string token at `offset` that start no JSON escape (`\e`, `\m`, `\%`).
 * Almost always a TeX command written with one backslash, so the hint names it doubled.
 */
function invalidEscapes(text: string, offset: number, length: number): Array<{ offset: number; message: string; hint: string }> {
  const out: Array<{ offset: number; message: string; hint: string }> = [];
  const end = Math.min(text.length, offset + Math.max(length, 1));
  for (let i = text[offset] === '"' ? offset + 1 : offset; i < end; i++) {
    const c = text[i];
    if (c === '"' || c === '\n') break;
    if (c !== '\\') continue;
    const next = text[i + 1];
    if (next !== undefined && '"\\/bfnrtu'.includes(next)) {
      i++;
      continue;
    }
    const word = /^[A-Za-z]+/.exec(text.slice(i + 1))?.[0];
    const shown = word ?? next ?? '';
    out.push({
      offset: i,
      message: `JSON syntax error: "\\${shown}" is not a JSON escape`,
      hint: `every ${word ? 'TeX ' : ''}backslash is written twice in JSON: write "\\\\${shown}"`,
    });
  }
  return out;
}

/**
 * Parses a JSON(C) document and indexes the position of every value and key. `basePath` prefixes
 * every indexed path (a component library is indexed under the spec's `components` / `styles`).
 */
export function parseSourceText(text: string, opts?: { file?: string; basePath?: JsonPath }): ParsedSource {
  const file = opts?.file;
  const at = makeLocator(text, file);
  const parseErrors: ParseError[] = [];
  const tree = jsonc.parseTree(text, parseErrors, { allowTrailingComma: true, disallowComments: false });
  const locations = emptyLocationIndex();
  const errors: Diagnostic[] = parseErrors.flatMap((e): Diagnostic[] => {
    const code = jsonc.printParseErrorCode(e.error);
    if (code === 'InvalidEscapeCharacter') {
      const bad = invalidEscapes(text, e.offset, e.length);
      if (bad.length > 0) return bad.map((b) => ({ severity: 'error', code: 'syntax', path: [], ...b, location: at(b.offset) }));
    }
    return [{ severity: 'error', code: 'syntax', path: [], message: `JSON syntax error: ${PARSE_ERROR_TEXT[code] ?? code}`, location: at(e.offset) }];
  });
  const warnings: Diagnostic[] = [];
  if (!tree) {
    if (errors.length === 0) {
      errors.push({ severity: 'error', code: 'syntax', path: [], message: 'empty document', location: at(0) });
    }
    return { value: undefined, locations, errors, warnings };
  }

  const base = opts?.basePath ?? [];
  const index = (node: JsonNode, path: JsonPath): void => {
    locations.values.set(pathKey([...base, ...path]), at(node.offset));
    if (node.type === 'object') {
      const seen = new Map<string, number>();
      for (const prop of node.children ?? []) {
        const [keyNode, valueNode] = prop.children ?? [];
        if (!keyNode) continue;
        const key = String(keyNode.value);
        const keyPath = [...path, key];
        if (seen.has(key)) {
          warnings.push({
            severity: 'warning',
            code: 'duplicate_key',
            path: [...base, ...keyPath],
            message: `duplicate key "${key}"; the last one wins`,
            location: at(keyNode.offset),
          });
        }
        seen.set(key, keyNode.offset);
        locations.keys.set(pathKey([...base, ...keyPath]), at(keyNode.offset));
        if (valueNode) index(valueNode, keyPath);
      }
    } else if (node.type === 'array') {
      (node.children ?? []).forEach((child, i) => index(child, [...path, i]));
    }
  };
  index(tree, []);

  return { value: errors.length > 0 ? undefined : jsonc.getNodeValue(tree), locations, errors, warnings };
}

/** Merges `extra` into `into` (entries already in `into` win). */
export function mergeLocationIndex(into: LocationIndex, extra: LocationIndex): void {
  for (const [k, v] of extra.values) if (!into.values.has(k)) into.values.set(k, v);
  for (const [k, v] of extra.keys) if (!into.keys.has(k)) into.keys.set(k, v);
}
