import jsonc from 'jsonc-parser';
import type { JSONPath, Node as JsonNode, ParseError } from 'jsonc-parser';

/**
 * Writing an edited spec back into its file as edits to the text, so comments, key order and the
 * formatting of everything the edit did not touch survive (`a2f patch` on a hand-written JSONC
 * spec). Objects are compared key by key and arrays element by element, nodes matched by `id` and
 * edges by their endpoints, so adding a node or an edge does not rewrite its siblings. New values
 * take the layout of their neighbours: a one-line object or array stays on one line.
 */

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function sameValue(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** One line: `{ "id": "c", "label": "C" }`, `[1, 2]`. */
function compact(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(compact).join(', ')}]`;
  if (isRecord(v)) {
    const body = Object.entries(v).map(([k, x]) => `${JSON.stringify(k)}: ${compact(x)}`);
    return body.length ? `{ ${body.join(', ')} }` : '{}';
  }
  return JSON.stringify(v);
}

/** Over several lines, every line after the first starting with `indent`. */
function expanded(v: unknown, indent: string, unit: string): string {
  return JSON.stringify(v, null, unit).replace(/\n/g, `\n${indent}`);
}

/** Edge identity: a node's id, an edge's endpoints, else the value itself (with an occurrence count). */
function elementKeys(items: unknown[]): string[] {
  const seen = new Map<string, number>();
  return items.map((it) => {
    let key: string;
    if (isRecord(it) && typeof it.from === 'string' && typeof it.to === 'string') key = `edge:${it.from}->${it.to}`;
    else if (isRecord(it) && typeof it.id === 'string') key = `id:${it.id}`;
    else key = `value:${JSON.stringify(it)}`;
    const n = seen.get(key) ?? 0;
    seen.set(key, n + 1);
    return `${key}#${n}`;
  });
}

/** Index pairs of a longest common subsequence of two key lists. */
function commonSubsequence(a: string[], b: string[]): Array<[number, number]> {
  const len: number[][] = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) len[i][j] = a[i] === b[j] ? len[i + 1][j + 1] + 1 : Math.max(len[i + 1][j], len[i][j + 1]);
  }
  const out: Array<[number, number]> = [];
  for (let i = 0, j = 0; i < a.length && j < b.length; ) {
    if (a[i] === b[j]) {
      out.push([i, j]);
      i++;
      j++;
    } else if (len[i + 1][j] >= len[i][j + 1]) i++;
    else j++;
  }
  return out;
}

/** `text` (a JSON or JSONC document) edited so that it holds `value`. */
export function rewriteJsonText(text: string, value: unknown): string {
  const errors: ParseError[] = [];
  const first = jsonc.parseTree(text, errors, { allowTrailingComma: true, disallowComments: false });
  if (!first || errors.length > 0) return `${JSON.stringify(value, null, 2)}\n`;
  const unit = /\n(\t|[ ]+)\S/.exec(text)?.[1] ?? '  ';
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  let out = text;

  const tree = () => jsonc.parseTree(out, undefined, { allowTrailingComma: true, disallowComments: false })!;
  const nodeAt = (path: JSONPath) => jsonc.findNodeAtLocation(tree(), path)!;
  const splice = (start: number, end: number, insert: string) => {
    out = out.slice(0, start) + insert + out.slice(end);
  };
  const lineStart = (offset: number) => out.lastIndexOf('\n', offset - 1) + 1;
  const indentOf = (offset: number) => /^[ \t]*/.exec(out.slice(lineStart(offset)))![0];
  const multiline = (n: JsonNode) => out.slice(n.offset, n.offset + n.length).includes('\n');

  /** Removes a property or an array element (`n`, inside `parent`) with its comma and its line comment. */
  const remove = (parent: JsonNode, n: JsonNode) => {
    const siblings = parent.children!;
    const k = siblings.indexOf(n);
    let start = n.offset;
    let end = n.offset + n.length;
    if (siblings.length === 1) {
      // The only one: the brackets close up.
      splice(parent.offset + 1, parent.offset + parent.length - 1, '');
      return;
    }
    if (k < siblings.length - 1) {
      // Up to the comma after it, and a comment ending that line.
      const comma = out.indexOf(',', end);
      end = comma + 1;
      const rest = /^[ \t]*(\/\/[^\n]*|\/\*[^\n]*?\*\/)?[ \t]*/.exec(out.slice(end))!;
      end += rest[0].length;
    } else if (k > 0) {
      // The last one takes the comma after its predecessor.
      const prev = siblings[k - 1];
      start = out.indexOf(',', prev.offset + prev.length);
      const rest = /^[ \t]*(\/\/[^\n]*)?/.exec(out.slice(end))!;
      end += rest[0].length;
    }
    // A line left empty (but for a comment before the element) goes with it.
    const ls = lineStart(start);
    if (k < siblings.length - 1 && out[end] === '\n' && /^[ \t]*(\/\*[^\n]*?\*\/[ \t]*)*$/.test(out.slice(ls, start))) {
      start = ls;
      end += 1;
    }
    splice(start, end, '');
  };

  /** Inserts `item` (a `"key": value` property or an element) at position `k` of `parent`. */
  const insert = (parent: JsonNode, k: number, item: (indent: string, oneLine: boolean) => string) => {
    const siblings = parent.children ?? [];
    const oneLine = !multiline(parent);
    if (siblings.length === 0) {
      const inner = parent.offset + 1;
      const close = parent.offset + parent.length - 1;
      if (oneLine) splice(inner, close, ` ${item('', true)} `);
      else {
        const indent = indentOf(parent.offset);
        splice(inner, close, `${eol}${indent}${unit}${item(indent + unit, false)}${eol}${indent}`);
      }
      return;
    }
    const r = Math.min(k, siblings.length - 1);
    const ref = siblings[r];
    // Siblings share a line unless a line break separates the reference from what precedes it.
    const before = r > 0 ? siblings[r - 1].offset + siblings[r - 1].length : parent.offset + 1;
    const sameLine = oneLine || !out.slice(before, ref.offset).includes('\n');
    const elementOneLine = !multiline(ref);
    if (sameLine) {
      // Siblings share a line: `, item` after the predecessor (or `item, ` before the first).
      if (k >= siblings.length) splice(ref.offset + ref.length, ref.offset + ref.length, `, ${item('', true)}`);
      else splice(ref.offset, ref.offset, `${item('', true)}, `);
      return;
    }
    const indent = indentOf(ref.offset);
    const text = item(indent, elementOneLine);
    if (k >= siblings.length) splice(ref.offset + ref.length, ref.offset + ref.length, `,${eol}${indent}${text}`);
    else splice(ref.offset, ref.offset, `${text},${eol}${indent}`);
  };

  const render = (v: unknown, indent: string, oneLine: boolean) => (oneLine ? compact(v) : expanded(v, indent, unit));

  const diff = (path: JSONPath, a: unknown, b: unknown): void => {
    if (sameValue(a, b)) return;
    if (isRecord(a) && isRecord(b)) {
      for (const k of Object.keys(a)) {
        if (k in b) continue;
        const obj = nodeAt(path);
        remove(obj, jsonc.findNodeAtLocation(obj, [k])!.parent!);
      }
      for (const [k, v] of Object.entries(b)) {
        if (k in a) diff([...path, k], a[k], v);
        else {
          const obj = nodeAt(path);
          insert(obj, obj.children?.length ?? 0, (indent, oneLine) => `${JSON.stringify(k)}: ${render(v, indent, oneLine)}`);
        }
      }
      return;
    }
    if (Array.isArray(a) && Array.isArray(b)) {
      const pairs = commonSubsequence(elementKeys(a), elementKeys(b));
      const keptOld = new Set(pairs.map(([i]) => i));
      const keptNew = new Set(pairs.map(([, j]) => j));
      // Remove from the end so earlier indices stay valid, then insert at the final positions in
      // order: every element before an insertion point is already in place.
      for (let i = a.length - 1; i >= 0; i--) {
        if (keptOld.has(i)) continue;
        const arr = nodeAt(path);
        remove(arr, arr.children![i]);
      }
      for (let j = 0; j < b.length; j++) {
        if (keptNew.has(j)) continue;
        insert(nodeAt(path), j, (indent, oneLine) => render(b[j], indent, oneLine));
      }
      for (const [i, j] of pairs) diff([...path, j], a[i], b[j]);
      return;
    }
    const n = nodeAt(path);
    splice(n.offset, n.offset + n.length, render(b, indentOf(n.offset), !multiline(n)));
  };

  diff([], jsonc.getNodeValue(first), value);
  return out.endsWith('\n') ? out : `${out}\n`;
}
