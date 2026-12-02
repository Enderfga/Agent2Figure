import { z } from 'zod';

/**
 * Compiler-style diagnostics for FigureSpec: every problem carries the JSON path of the value at
 * fault (`root.children[2].children[0].kind`), a `file:line:column` when the spec came from a file,
 * the node it belongs to, and a did-you-mean suggestion for misspelled kinds, fields and values.
 */

export type JsonPath = (string | number)[];

export interface SourceLocation {
  file?: string;
  line: number;
  column: number;
}

export interface Diagnostic {
  severity: 'error' | 'warning';
  /** Stable machine-readable category, e.g. `unknown_field`, `invalid_value`, `unknown_kind`. */
  code: string;
  /** Path of the offending value in the author's document (after mapping component/style origins). */
  path: JsonPath;
  message: string;
  /** Suggested fix: a did-you-mean or the list of accepted values. */
  hint?: string;
  /** The node the path belongs to, e.g. `module "mha"`, and where its fields came from. */
  context?: string;
  location?: SourceLocation;
}

/** `root.children[2].kind` — dotted keys, bracketed indices; `<spec>` for the document itself. */
export function formatPath(path: JsonPath): string {
  if (path.length === 0) return '<spec>';
  let out = '';
  for (const seg of path) {
    if (typeof seg === 'number') out += `[${seg}]`;
    else if (/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(seg)) out += out ? `.${seg}` : seg;
    else out += `[${JSON.stringify(seg)}]`;
  }
  return out;
}

/** One line per diagnostic: `file:line:col: path [context]: message; hint`. */
export function formatDiagnostic(d: Diagnostic): string {
  const loc = d.location ? `${d.location.file ? `${d.location.file}:` : ''}${d.location.line}:${d.location.column}: ` : '';
  const ctx = d.context ? ` [${d.context}]` : '';
  const hint = d.hint ? `; ${d.hint}` : '';
  return `${loc}${formatPath(d.path)}${ctx}: ${d.message}${hint}`;
}

// ─── did you mean ────────────────────────────────────────────────────────────

/** Optimal-string-alignment edit distance (insertions, deletions, substitutions, transpositions). */
export function editDistance(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;
  const d: number[][] = Array.from({ length: m + 1 }, (_, i) => {
    const row = new Array<number>(n + 1).fill(0);
    row[0] = i;
    return row;
  });
  for (let j = 0; j <= n; j++) d[0][j] = j;
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
      }
    }
  }
  return d[m][n];
}

/**
 * The closest candidate to `input`, if it is close enough to be a plausible typo: case-insensitive
 * edit distance at most 1 for short words, 2 from 5 characters, 3 from 9. Otherwise, from three
 * characters on, a candidate that starts with `input` (`stop` → `stopgrad`), that `input` starts
 * with (`decoder` → `dec`), or that holds `input` after a `.`, `_` or `-` (`mlp` → `b1.mlp`): the
 * closest of them, when no other is as close.
 */
export function suggest(input: string, candidates: readonly string[]): string | undefined {
  const lower = input.toLowerCase();
  if (!lower) return undefined;
  const budget = lower.length >= 9 ? 3 : lower.length >= 5 ? 2 : 1;
  let best: string | undefined;
  let bestD = Infinity;
  for (const c of candidates) {
    if (c === input) continue;
    const d = editDistance(lower, c.toLowerCase());
    if (d < bestD || (d === bestD && best !== undefined && c < best)) {
      best = c;
      bestD = d;
    }
  }
  if (best !== undefined && bestD <= budget) return best;
  if (lower.length < 3) return undefined;
  const relates = (c: string) => {
    const cl = c.toLowerCase();
    if (c === input || cl.length < 3) return false;
    if (cl.startsWith(lower) || lower.startsWith(cl)) return true;
    const at = cl.indexOf(lower);
    return at > 0 && /[._-]/.test(cl[at - 1]);
  };
  const related = candidates
    .filter(relates)
    .map((c) => ({ c, d: editDistance(lower, c.toLowerCase()) }))
    .sort((a, b) => a.d - b.d);
  if (related.length === 1 || (related.length > 1 && related[0].d < related[1].d)) return related[0].c;
  return undefined;
}

/** `did you mean "x"?` or `expected one of: a, b, c` (lists longer than 12 are truncated). */
export function suggestionHint(input: string, candidates: readonly string[], noun = 'one of'): string | undefined {
  const s = suggest(input, candidates);
  if (s) return `did you mean "${s}"?`;
  if (candidates.length === 0) return undefined;
  const shown = candidates.slice(0, 12).join(', ');
  return `expected ${noun}: ${shown}${candidates.length > 12 ? ', …' : ''}`;
}

/**
 * Keys that place things by absolute geometry. Only these get the "FigureSpec is coordinate-free"
 * explanation; any other unknown key is just a misspelling or a field of another kind.
 */
export const COORDINATE_KEYS: ReadonlySet<string> = new Set([
  'x',
  'y',
  'x1',
  'y1',
  'x2',
  'y2',
  'cx',
  'cy',
  'r',
  'rx',
  'ry',
  'width',
  'height',
  'w',
  'h',
  'points',
  'pos',
  'position',
  'coords',
  'coordinates',
  'transform',
  'viewBox',
]);

export const COORDINATE_HINT =
  'FigureSpec is coordinate-free: place nodes with containers (row, col, grid, panel, stack) and relations (edges); the compiler computes every position and size';

// ─── schema navigation ───────────────────────────────────────────────────────

/** A zod issue (zod 4): the path may hold symbols, which no FigureSpec path does. */
export type ZodIssue = z.core.$ZodIssue;

/** The schema that validates what the author writes, through optional, default, lazy and pipe wrappers. */
function unwrap(schema: z.ZodType): z.ZodType {
  let s = schema;
  for (let i = 0; i < 32; i++) {
    if (s instanceof z.ZodOptional || s instanceof z.ZodNullable) s = s.unwrap() as z.ZodType;
    else if (s instanceof z.ZodDefault || s instanceof z.ZodPrefault) s = s.unwrap() as z.ZodType;
    else if (s instanceof z.ZodLazy) s = s.unwrap() as z.ZodType;
    else if (s instanceof z.ZodCatch || s instanceof z.ZodReadonly) s = s.unwrap() as z.ZodType;
    else if (s instanceof z.ZodPipe) s = (s.in instanceof z.ZodTransform ? s.out : s.in) as z.ZodType;
    else break;
  }
  return s;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** The value at `path` inside `root`, or undefined. */
export function valueAt(root: unknown, path: JsonPath): unknown {
  let cur: unknown = root;
  for (const seg of path) {
    if (Array.isArray(cur) && typeof seg === 'number') cur = cur[seg];
    else if (isRecord(cur) && typeof seg === 'string') cur = cur[seg];
    else return undefined;
  }
  return cur;
}

/** The option of a discriminated union whose discriminator accepts `tag`. */
function discriminatedOption(union: z.ZodDiscriminatedUnion, tag: unknown): z.ZodType | undefined {
  const disc = union.def.discriminator;
  return (union.options as readonly z.ZodType[]).find((o) => unwrap(o)._zod.propValues?.[disc]?.has(tag as never));
}

/** Every value the discriminator of a discriminated union accepts, in option order. */
function discriminatorValues(union: z.ZodDiscriminatedUnion): string[] {
  const disc = union.def.discriminator;
  return (union.options as readonly z.ZodType[]).flatMap((o) => [...(unwrap(o)._zod.propValues?.[disc] ?? [])].map(String));
}

/**
 * The schema that validates the value at `path`, following the input to choose discriminated-union
 * branches. Returns undefined where the path leaves the schema.
 */
export function schemaAt(root: z.ZodType, input: unknown, path: JsonPath): z.ZodType | undefined {
  let schema: z.ZodType | undefined = root;
  let value: unknown = input;
  for (let i = 0; i <= path.length; i++) {
    if (!schema) return undefined;
    schema = unwrap(schema);
    if (schema instanceof z.ZodDiscriminatedUnion) {
      const option = isRecord(value) ? discriminatedOption(schema, value[schema.def.discriminator]) : undefined;
      if (!option) return i === path.length ? schema : undefined;
      schema = unwrap(option);
    } else if (schema instanceof z.ZodUnion) {
      const options = schema.options as readonly z.ZodType[];
      const fitting = options.find((o) => unwrap(o).safeParse(value).success) ?? pickUnionOption(options, value);
      schema = fitting ? unwrap(fitting) : undefined;
      if (!schema) return undefined;
      if (schema instanceof z.ZodDiscriminatedUnion) {
        i--;
        continue;
      }
    }
    if (i === path.length) return schema;
    const seg = path[i];
    if (schema instanceof z.ZodObject) {
      if (typeof seg !== 'string') return undefined;
      schema = (schema.shape as Record<string, z.ZodType>)[seg];
    } else if (schema instanceof z.ZodArray) {
      schema = schema.element as z.ZodType;
    } else if (schema instanceof z.ZodRecord) {
      schema = schema.valueType as z.ZodType;
    } else if (schema instanceof z.ZodTuple) {
      schema = typeof seg === 'number' ? (schema.def.items[seg] as z.ZodType | undefined) : undefined;
    } else {
      return undefined;
    }
    value = Array.isArray(value) && typeof seg === 'number' ? value[seg] : isRecord(value) ? value[seg as string] : undefined;
  }
  return schema;
}

/** For an object-like value in a union, the option whose discriminating key it carries. */
function pickUnionOption(options: readonly z.ZodType[], value: unknown): z.ZodType | undefined {
  if (!isRecord(value)) return undefined;
  let best: z.ZodType | undefined;
  let bestScore = -1;
  for (const o of options) {
    const u = unwrap(o);
    let keys: string[] = [];
    if (u instanceof z.ZodDiscriminatedUnion) keys = [u.def.discriminator];
    else if (u instanceof z.ZodObject) keys = Object.keys(u.shape as object);
    const score = keys.filter((k) => k in value).length / Math.max(1, keys.length);
    if (score > bestScore) {
      best = o;
      bestScore = score;
    }
  }
  return best;
}

/** Field names an object schema accepts (empty if `schema` is not an object). */
export function objectKeys(schema: z.ZodType | undefined): string[] {
  if (!schema) return [];
  const u = unwrap(schema);
  return u instanceof z.ZodObject ? Object.keys(u.shape as object) : [];
}

/** Accepted values of an enum or literal schema at `path` (for did-you-mean on values). */
function enumValues(schema: z.ZodType | undefined): string[] {
  if (!schema) return [];
  const u = unwrap(schema);
  if (u instanceof z.ZodEnum) return (u.options as readonly unknown[]).map(String);
  if (u instanceof z.ZodLiteral) return [...(u.values as Set<unknown>)].filter((v): v is string => typeof v === 'string');
  if (u instanceof z.ZodDiscriminatedUnion) return [];
  if (u instanceof z.ZodUnion) return (u.options as readonly z.ZodType[]).flatMap((o) => enumValues(o));
  return [];
}

// ─── zod issues → diagnostics ────────────────────────────────────────────────

/** Where an issue at a path of the validated value lives in the author's document. */
export interface ResolvedPath {
  path: JsonPath;
  /** Where the value came from, when not written in place (a style, a component argument). */
  note?: string;
}

export type PathResolver = (validatedPath: JsonPath) => ResolvedPath;

const identityResolver: PathResolver = (p) => ({ path: p });

/** `module "mha"` for the nearest node (object with a kind or use, and an id) on the path. */
export function nodeContext(input: unknown, path: JsonPath): string | undefined {
  let found: string | undefined;
  let cur: unknown = input;
  for (let i = 0; i <= path.length; i++) {
    if (isRecord(cur)) {
      if (typeof cur.from === 'string' && typeof cur.to === 'string') {
        found = `edge${typeof cur.id === 'string' ? ` "${cur.id}"` : ''} ${cur.from} → ${cur.to}`;
      } else {
        const kind = typeof cur.kind === 'string' ? cur.kind : typeof cur.use === 'string' ? `use ${cur.use}` : undefined;
        const id = typeof cur.id === 'string' ? cur.id : undefined;
        if (kind && id) found = `${kind} "${id}"`;
        else if (kind) found = `${kind} without id`;
      }
    }
    if (i === path.length) break;
    const seg = path[i];
    cur = Array.isArray(cur) && typeof seg === 'number' ? cur[seg] : isRecord(cur) ? cur[seg as string] : undefined;
  }
  return found;
}

function describeValue(v: unknown): string {
  if (typeof v === 'string') return JSON.stringify(v);
  if (v === undefined) return 'nothing';
  if (v === null) return 'null';
  if (Array.isArray(v)) return 'an array';
  if (typeof v === 'object') return 'an object';
  return String(v);
}

/** The type of a value, in the words zod 3 used (`array`, `null`, `float` for a non-integer). */
function receivedType(v: unknown): string {
  if (v === null) return 'null';
  if (Array.isArray(v)) return 'array';
  if (typeof v === 'number' && Number.isNaN(v)) return 'nan';
  return typeof v;
}

/** An issue's path as a JSON path (FigureSpec paths never hold symbols). */
function issuePath(iss: ZodIssue): JsonPath {
  return iss.path.map((k) => (typeof k === 'symbol' ? String(k.description) : k));
}

/** A discriminated union that matched no option (an unknown or missing `kind`, `op`, ...). */
function isDiscriminatorMiss(iss: ZodIssue): iss is z.core.$ZodIssueInvalidUnion & { discriminator: string } {
  return iss.code === 'invalid_union' && iss.errors.length === 0 && typeof iss.discriminator === 'string';
}

/**
 * Picks the branch of a failed plain union that the input was meant for: the fewest issues, where
 * a discriminator that matched no option counts extra (so `{use: …}` is read as an instance and
 * `{kind: "modul"}` as a node with a misspelled kind).
 */
function chooseUnionBranch(branches: ZodIssue[][]): ZodIssue[] {
  let best: ZodIssue[] = [];
  let bestScore = Infinity;
  for (const issues of branches) {
    let score = 0;
    for (const iss of issues) {
      score += isDiscriminatorMiss(iss) ? 1.5 : iss.code === 'unrecognized_keys' ? iss.keys.length : 1;
    }
    if (score < bestScore) {
      best = issues;
      bestScore = score;
    }
  }
  return best;
}

/**
 * Replaces each failed plain union by the issues of its likeliest branch. A branch reports paths
 * relative to the union's value; they are made absolute here.
 */
function flattenIssues(issues: readonly ZodIssue[], base: PropertyKey[] = []): ZodIssue[] {
  const out: ZodIssue[] = [];
  for (const iss of issues) {
    const abs = base.length > 0 ? ({ ...iss, path: [...base, ...iss.path] } as ZodIssue) : iss;
    if (abs.code === 'invalid_union' && abs.errors.length > 0) out.push(...flattenIssues(chooseUnionBranch(abs.errors), abs.path));
    else if (abs.code === 'invalid_key' || abs.code === 'invalid_element') out.push(...flattenIssues(abs.issues, abs.path));
    else out.push(abs);
  }
  return out;
}

/**
 * Turns zod issues for `input` (validated against `rootSchema`) into diagnostics with suggestions.
 * `resolve` maps a path in `input` to the author's document (component and style origins).
 */
export function issuesToDiagnostics(
  issues: readonly ZodIssue[],
  input: unknown,
  rootSchema: z.ZodType,
  resolve: PathResolver = identityResolver,
  opts?: {
    /** Field names the author may also write on nodes and edges (expanded away before validation). */
    authoringFields?: string[];
  },
): Diagnostic[] {
  const out: Diagnostic[] = [];
  const seen = new Set<string>();
  const push = (validatedPath: JsonPath, d: Omit<Diagnostic, 'path' | 'severity'>) => {
    const r = resolve(validatedPath);
    const ctx = nodeContext(input, validatedPath);
    const context = [ctx, r.note].filter(Boolean).join(', ') || undefined;
    const diag: Diagnostic = { severity: 'error', path: r.path, ...d, context };
    const key = `${formatPath(diag.path)}|${diag.code}|${diag.message}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push(diag);
  };
  const missing = (p: JsonPath, hint: string | undefined) => {
    const field = p[p.length - 1];
    push(p, { code: 'missing_field', message: typeof field === 'string' ? `missing required field "${field}"` : 'missing value', ...(hint ? { hint } : {}) });
  };

  for (const iss of flattenIssues(issues)) {
    const p = issuePath(iss);
    const value = valueAt(input, p);
    if (isDiscriminatorMiss(iss)) {
      const field = String(p[p.length - 1] ?? iss.discriminator);
      const parent = schemaAt(rootSchema, input, p.slice(0, -1));
      const listed = (iss as { options?: readonly unknown[] }).options;
      const options = listed ? listed.map(String) : parent instanceof z.ZodDiscriminatedUnion ? discriminatorValues(parent) : [];
      if (value === undefined) {
        push(p, { code: `missing_${field}`, message: `missing "${field}"`, hint: `expected one of: ${options.join(', ')}` });
      } else {
        const s = typeof value === 'string' ? suggest(value, options) : undefined;
        push(p, {
          code: field === 'kind' ? 'unknown_kind' : `unknown_${field}`,
          message: `unknown ${field} ${describeValue(value)}`,
          hint: s ? `did you mean "${s}"?` : `expected one of: ${options.join(', ')}`,
        });
      }
      continue;
    }
    switch (iss.code) {
      case 'unrecognized_keys': {
        const owner0 = valueAt(input, p);
        const isNodeOrEdge = isRecord(owner0) && ('kind' in owner0 || 'from' in owner0);
        const allowed = [...objectKeys(schemaAt(rootSchema, input, p)), ...(isNodeOrEdge ? (opts?.authoringFields ?? []) : [])];
        const owner = nodeContext(input, p);
        for (const key of iss.keys) {
          if (COORDINATE_KEYS.has(key)) {
            push([...p, key], { code: 'coordinate_key', message: `"${key}" is a coordinate`, hint: COORDINATE_HINT });
            continue;
          }
          const s = suggest(key, allowed);
          const ownerKind = owner?.split(' ')[0];
          push([...p, key], {
            code: 'unknown_field',
            message: `unknown field "${key}"${ownerKind ? ` on ${ownerKind}` : ''}`,
            hint: s ? `did you mean "${s}"?` : allowed.length ? `allowed fields: ${allowed.join(', ')}` : undefined,
          });
        }
        break;
      }
      case 'invalid_value': {
        const options = iss.values.map(String);
        if (value === undefined) {
          missing(p, `expected one of: ${options.join(', ')}`);
          break;
        }
        if (unwrap(schemaAt(rootSchema, input, p) ?? z.never()) instanceof z.ZodLiteral) {
          push(p, {
            code: 'invalid_value',
            message: `invalid value ${describeValue(value)}`,
            hint: `expected ${options.map((o) => JSON.stringify(o)).join(' or ')}`,
          });
          break;
        }
        const field = p[p.length - 1];
        push(p, {
          code: 'invalid_value',
          message: `invalid ${typeof field === 'string' ? field : 'value'} ${describeValue(value)}`,
          hint: suggestionHint(String(value), options),
        });
        break;
      }
      case 'invalid_type': {
        if (value === undefined) {
          missing(p, iss.expected ? `expected ${iss.expected}` : undefined);
        } else if (iss.expected === 'int') {
          push(p, { code: 'invalid_type', message: `expected integer, got ${typeof value === 'number' ? 'float' : receivedType(value)}` });
        } else {
          const values = enumValues(schemaAt(rootSchema, input, p));
          push(p, {
            code: 'invalid_type',
            message: `expected ${values.length ? values.map((v) => JSON.stringify(v)).join(' | ') : iss.expected}, got ${receivedType(value)}`,
          });
        }
        break;
      }
      case 'too_small': {
        const what =
          iss.origin === 'array' || iss.origin === 'set'
            ? `needs at least ${iss.minimum} item${Number(iss.minimum) === 1 ? '' : 's'}`
            : iss.origin === 'string'
              ? Number(iss.minimum) <= 1
                ? 'must not be empty'
                : `must be at least ${iss.minimum} characters`
              : `must be ${iss.inclusive ? '≥' : '>'} ${iss.minimum}`;
        push(p, { code: 'too_small', message: `${what} (got ${describeValue(value)})` });
        break;
      }
      case 'too_big': {
        const what =
          iss.origin === 'array' || iss.origin === 'set'
            ? `takes at most ${iss.maximum} item${Number(iss.maximum) === 1 ? '' : 's'}`
            : iss.origin === 'string'
              ? `must be at most ${iss.maximum} characters`
              : `must be ${iss.inclusive ? '≤' : '<'} ${iss.maximum}`;
        push(p, { code: 'too_big', message: `${what} (got ${Array.isArray(value) ? `${value.length} items` : describeValue(value)})` });
        break;
      }
      default:
        push(p, { code: iss.code, message: iss.message });
        break;
    }
  }
  return out;
}

// ─── locations ───────────────────────────────────────────────────────────────

/** Path key used by location indexes. */
export function pathKey(path: JsonPath): string {
  return JSON.stringify(path);
}

/** Positions of values (and of property keys) in source documents, keyed by JSON path. */
export interface LocationIndex {
  /** Where the value at a path starts. */
  values: Map<string, SourceLocation>;
  /** Where the key of the property at a path starts. */
  keys: Map<string, SourceLocation>;
}

export function emptyLocationIndex(): LocationIndex {
  return { values: new Map(), keys: new Map() };
}

/**
 * The best source position for a diagnostic: the key of an unknown field, the value of a bad
 * value, or the nearest enclosing value for something missing.
 */
export function locate(index: LocationIndex | undefined, d: Diagnostic): SourceLocation | undefined {
  if (!index) return undefined;
  const preferKey = d.code === 'unknown_field' || d.code === 'coordinate_key' || d.code === 'unknown_style_field';
  for (let n = d.path.length; n >= 0; n--) {
    const k = pathKey(d.path.slice(0, n));
    if (preferKey && n === d.path.length) {
      const kl = index.keys.get(k);
      if (kl) return kl;
    }
    const vl = index.values.get(k);
    if (vl) return vl;
  }
  return undefined;
}

export function withLocations(diags: Diagnostic[], index: LocationIndex | undefined): Diagnostic[] {
  if (!index) return diags;
  return diags.map((d) => (d.location ? d : { ...d, location: locate(index, d) }));
}
