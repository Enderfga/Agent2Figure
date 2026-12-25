import { type Diagnostic, type JsonPath, type ResolvedPath, formatPath, suggest } from './errors.js';

/**
 * Reuse in FigureSpec, expanded by a pure spec → spec pass before validation:
 *
 * - `styles`: named field bundles (like `\tikzset`). A node or edge lists them in `class`
 *   (a name or an array of names); fields written on the node itself win, later classes win over
 *   earlier ones.
 * - `components`: parameterized subtrees (like `\newcommand`). `{"use": "name", "id": "enc1",
 *   "with": {...}}` instantiates one: `{{param}}` placeholders in its strings are replaced (a string
 *   that is exactly `"{{param}}"` takes the argument's value, of any JSON type), the template's
 *   root takes the instance id and every other id is prefixed with `enc1.`. A component may carry
 *   its own `edges`; their endpoints and ids are prefixed the same way, so edges anywhere in the
 *   spec can reference `enc1.child`.
 *
 * - `variants`: one drawing repeated, with only the differences written down. Its `base` subtree is
 *   copied once per case; a case hides nodes, changes fields and adds or drops edges. Copies are
 *   named `<id>.<case>.<node id>` and share a `peer` per base node, which layout keeps in register,
 *   and in the `focus` case everything that differs from the other cases takes the accent color.
 *
 * The result carries, for every produced object, where it came from in the author's document, so
 * a validation error inside an instance points at the component template, the style or the
 * argument that produced the value.
 */

export interface ComponentLibrary {
  components?: Record<string, unknown>;
  styles?: Record<string, unknown>;
}

export const MAX_COMPONENT_DEPTH = 8;
/**
 * Nodes the expanded tree may hold. Components nest, so a short spec can multiply (7 levels of 3
 * instances are 3^7 subtrees); expansion stops at the instance that would pass this, long before
 * memory or layout time become a problem. A figure has tens of nodes.
 */
export const MAX_EXPANDED_NODES = 2000;

/** Keys a component instance node accepts; everything else belongs in the component or `with`. */
export const USE_NODE_KEYS = ['id', 'use', 'with', 'class', 'role', 'detailLevel', 'provenance'] as const;
export const VARIANTS_KEYS = ['id', 'kind', 'layout', 'gap', 'base', 'edges', 'cases', 'focus', 'detailLevel', 'provenance'] as const;
export const VARIANT_CASE_KEYS = ['id', 'title', 'note', 'hide', 'changes', 'edges', 'dropEdges'] as const;
/** Fields a case cannot change: they would make it a different drawing, not a variant of one. */
const VARIANT_CHANGE_FORBIDDEN: ReadonlySet<string> = new Set(['id', 'kind', 'children', 'use', 'with', 'class', 'peer']);
const COMPONENT_KEYS = ['node', 'params', 'edges', 'description'] as const;
/** Fields a style cannot give a node or an edge (identity and structure). */
export const NODE_STYLE_FORBIDDEN: ReadonlySet<string> = new Set(['id', 'kind', 'children', 'use', 'with', 'class']);
export const EDGE_STYLE_FORBIDDEN: ReadonlySet<string> = new Set(['id', 'from', 'to', 'class']);
const PARAM_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const DEF_NAME_RE = /^[A-Za-z_][A-Za-z0-9_.-]*$/;
const PLACEHOLDER_RE = /\{\{\s*([A-Za-z_][A-Za-z0-9_]*)\s*\}\}/g;
const WHOLE_PLACEHOLDER_RE = /^\{\{\s*([A-Za-z_][A-Za-z0-9_]*)\s*\}\}$/;

interface Origin {
  path: JsonPath;
  /** Per-key origins of values that did not come from the object's own source. */
  fields?: Map<string, { path: JsonPath; note?: string }>;
  note?: string;
}

export interface ExpandResult {
  /** The expanded spec (fresh objects; the input is not modified). */
  value: unknown;
  errors: Diagnostic[];
  warnings: Diagnostic[];
  /** Maps a path in `value` to the author's document. */
  resolve(path: JsonPath): ResolvedPath;
  /** True when `path` in `value` runs through an instance that failed to expand. */
  isInFailedInstance(path: JsonPath): boolean;
  /** Names of the components and styles the spec actually uses (directly or nested). */
  used: { components: Set<string>; styles: Set<string> };
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function classList(v: unknown): unknown[] {
  return Array.isArray(v) ? v : v === undefined ? [] : [v];
}

interface ParamValue {
  value: unknown;
  path: JsonPath;
  note: string;
}

interface Scope {
  /** Component names being instantiated, outermost first (cycle detection and depth). */
  stack: string[];
  /** Edges produced by instances inside the subtree being expanded. */
  edges: Record<string, unknown>[];
}

export function expandFigureSpec(raw: unknown, library?: ComponentLibrary): ExpandResult {
  const origins = new WeakMap<object, Origin>();
  const failed = new WeakSet<object>();
  const errors: Diagnostic[] = [];
  const warnings: Diagnostic[] = [];
  const reported = new Set<string>();
  const used = { components: new Set<string>(), styles: new Set<string>() };
  /** Nodes produced so far; past MAX_EXPANDED_NODES every further instance fails, reported once. */
  let produced = 0;
  let limitReported = false;

  const error = (path: JsonPath, code: string, message: string, hint?: string, context?: string) => {
    const key = `${formatPath(path)}|${code}|${message}`;
    if (reported.has(key)) return;
    reported.add(key);
    errors.push({ severity: 'error', code, path, message, ...(hint ? { hint } : {}), ...(context ? { context } : {}) });
  };

  const track = <T extends object>(obj: T, origin: Origin): T => {
    origins.set(obj, origin);
    return obj;
  };

  /** Deep copy that records where each copied object came from. */
  const copy = (v: unknown, path: JsonPath): unknown => {
    if (Array.isArray(v)) return track(v.map((x, i) => copy(x, [...path, i])), { path });
    if (isRecord(v)) {
      const out: Record<string, unknown> = {};
      for (const [k, x] of Object.entries(v)) out[k] = copy(x, [...path, k]);
      return track(out, { path });
    }
    return v;
  };

  const resolve = (path: JsonPath): ResolvedPath => {
    let cur: unknown = value;
    let base: JsonPath = [];
    let note: string | undefined;
    let rest: JsonPath = [];
    const o0 = isRecord(cur) || Array.isArray(cur) ? origins.get(cur as object) : undefined;
    if (o0) {
      base = o0.path;
      note = o0.note;
    }
    for (let i = 0; i < path.length; i++) {
      const seg = path[i];
      const holder = isRecord(cur) || Array.isArray(cur) ? origins.get(cur as object) : undefined;
      const field = holder?.fields?.get(String(seg));
      if (field) return { path: [...field.path, ...path.slice(i + 1)], note: field.note ?? note };
      cur = Array.isArray(cur) && typeof seg === 'number' ? cur[seg] : isRecord(cur) ? cur[String(seg)] : undefined;
      rest.push(seg);
      const o = isRecord(cur) || Array.isArray(cur) ? origins.get(cur as object) : undefined;
      if (o) {
        base = o.path;
        rest = [];
        if (o.note) note = o.note;
      }
    }
    return { path: [...base, ...rest], note };
  };

  const isInFailedInstance = (path: JsonPath): boolean => {
    let cur: unknown = value;
    for (let i = 0; i <= path.length; i++) {
      if (isRecord(cur) && failed.has(cur)) return true;
      if (i === path.length) break;
      const seg = path[i];
      cur = Array.isArray(cur) && typeof seg === 'number' ? cur[seg] : isRecord(cur) ? cur[String(seg)] : undefined;
    }
    return false;
  };

  if (!isRecord(raw)) {
    const value = raw;
    return { value, errors, warnings, resolve: (p) => ({ path: p }), isInFailedInstance: () => false, used };
  }

  // ── definitions: library first, the spec's own definitions override ──
  const styles = new Map<string, { def: Record<string, unknown>; path: JsonPath }>();
  const components = new Map<string, { def: Record<string, unknown>; path: JsonPath }>();
  const collect = (
    section: 'styles' | 'components',
    defs: unknown,
    into: Map<string, { def: Record<string, unknown>; path: JsonPath }>,
    fromSpec: boolean,
  ) => {
    if (defs === undefined) return;
    if (!isRecord(defs)) {
      if (fromSpec) error([section], 'invalid_type', `"${section}" must be an object mapping names to definitions`);
      return;
    }
    for (const [name, def] of Object.entries(defs)) {
      const p: JsonPath = [section, name];
      if (!DEF_NAME_RE.test(name)) {
        error(p, 'invalid_name', `invalid ${section === 'styles' ? 'style' : 'component'} name "${name}"`, 'use letters, digits, "_", "-" and "."');
        continue;
      }
      if (!isRecord(def)) {
        error(p, 'invalid_type', `${section === 'styles' ? 'style' : 'component'} "${name}" must be an object`);
        continue;
      }
      into.set(name, { def, path: p });
    }
  };
  collect('styles', library?.styles, styles, false);
  collect('components', library?.components, components, false);
  collect('styles', raw.styles, styles, true);
  collect('components', raw.components, components, true);

  for (const [name, { def, path }] of components) {
    for (const key of Object.keys(def)) {
      if (!(COMPONENT_KEYS as readonly string[]).includes(key)) {
        error([...path, key], 'unknown_field', `unknown field "${key}" in component "${name}"`, hintFor(key, COMPONENT_KEYS));
      }
    }
    if (!isRecord(def.node)) error([...path, 'node'], 'missing_field', `component "${name}" needs a "node" object (its subtree)`);
    if (def.edges !== undefined && !Array.isArray(def.edges)) error([...path, 'edges'], 'invalid_type', 'expected an array of edges');
    if (def.params !== undefined) {
      if (Array.isArray(def.params)) {
        def.params.forEach((p, i) => {
          if (typeof p !== 'string' || !PARAM_NAME_RE.test(p)) {
            error([...path, 'params', i], 'invalid_name', `invalid parameter name ${JSON.stringify(p)}`, 'use [A-Za-z_][A-Za-z0-9_]*');
          }
        });
      } else if (isRecord(def.params)) {
        for (const p of Object.keys(def.params)) {
          if (!PARAM_NAME_RE.test(p)) error([...path, 'params', p], 'invalid_name', `invalid parameter name "${p}"`, 'use [A-Za-z_][A-Za-z0-9_]*');
        }
      } else {
        error([...path, 'params'], 'invalid_type', 'expected a list of parameter names or an object of defaults');
      }
    }
  }

  const styleNames = () => [...styles.keys()];

  /** Applies the classes of `src` (at `path`) onto `out` for keys `out` does not set itself. */
  const applyClasses = (
    out: Record<string, unknown>,
    classes: unknown,
    classPath: JsonPath,
    forbidden: ReadonlySet<string>,
    target: string,
    origin: Origin,
  ) => {
    const list = classList(classes);
    const fromStyles = new Map<string, { value: unknown; path: JsonPath; note: string }>();
    list.forEach((c, i) => {
      const cp = Array.isArray(classes) ? [...classPath, i] : classPath;
      if (typeof c !== 'string' || !c) {
        error(cp, 'invalid_type', 'expected a style name (string)');
        return;
      }
      const st = styles.get(c);
      if (!st) {
        error(cp, 'unknown_style', `unknown style "${c}"`, hintFor(c, styleNames(), 'defined styles') ?? 'define it under "styles"');
        return;
      }
      used.styles.add(c);
      for (const [k, v] of Object.entries(st.def)) {
        if (forbidden.has(k)) {
          error([...st.path, k], 'style_field', `a style cannot set "${k}" on ${target}`);
          continue;
        }
        fromStyles.set(k, { value: v, path: [...st.path, k], note: `from style "${c}"` });
      }
    });
    for (const [k, s] of fromStyles) {
      if (k in out) continue;
      out[k] = copy(s.value, s.path);
      (origin.fields ??= new Map()).set(k, { path: s.path, note: s.note });
    }
  };

  const expandEdge = (edge: unknown, path: JsonPath): unknown => {
    if (!isRecord(edge)) return copy(edge, path);
    const origin: Origin = { path };
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(edge)) {
      if (k === 'class') continue;
      out[k] = copy(v, [...path, k]);
    }
    if ('class' in edge) applyClasses(out, edge.class, [...path, 'class'], EDGE_STYLE_FORBIDDEN, 'an edge', origin);
    return track(out, origin);
  };

  /** Expands a node: classes merged, children expanded, instances replaced. */
  const expandNode = (node: unknown, path: JsonPath, scope: Scope): unknown => {
    if (!isRecord(node)) return copy(node, path);
    if ('use' in node) return instantiate(node, path, scope);
    if (node.kind === 'variants') return expandVariants(node, path, scope);
    produced++;
    const own = origins.get(node);
    const origin: Origin = { path: own?.path ?? path, ...(own?.note ? { note: own.note } : {}) };
    if (own?.fields) origin.fields = new Map(own.fields);
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(node)) {
      if (k === 'class') continue;
      if (k === 'children' && Array.isArray(v)) {
        const kids = v.map((c, i) => expandNode(c, [...origin.path, 'children', i], scope));
        out.children = track(kids, { path: [...origin.path, 'children'] });
      } else {
        out[k] = origins.has(v as object) ? v : copy(v, [...origin.path, k]);
      }
    }
    if ('class' in node) {
      applyClasses(out, node.class, [...origin.path, 'class'], NODE_STYLE_FORBIDDEN, `a node`, origin);
    }
    return track(out, origin);
  };

  /** Replaces `{{param}}` placeholders in a template, recording which argument produced each value. */
  const substitute = (v: unknown, path: JsonPath, params: Map<string, ParamValue>, component: string): unknown => {
    if (typeof v === 'string') return substituteString(v, path, params, component).value;
    if (Array.isArray(v)) {
      const origin: Origin = { path };
      const out = v.map((x, i) => {
        const r = typeof x === 'string' ? substituteString(x, [...path, i], params, component) : undefined;
        if (r?.from) (origin.fields ??= new Map()).set(String(i), r.from);
        return r ? r.value : substitute(x, [...path, i], params, component);
      });
      return track(out, origin);
    }
    if (isRecord(v)) {
      const origin: Origin = { path };
      const out: Record<string, unknown> = {};
      for (const [k, x] of Object.entries(v)) {
        if (typeof x === 'string') {
          const r = substituteString(x, [...path, k], params, component);
          out[k] = r.value;
          if (r.from) (origin.fields ??= new Map()).set(k, r.from);
        } else {
          out[k] = substitute(x, [...path, k], params, component);
        }
      }
      return track(out, origin);
    }
    return v;
  };

  const substituteString = (
    s: string,
    path: JsonPath,
    params: Map<string, ParamValue>,
    component: string,
  ): { value: unknown; from?: { path: JsonPath; note: string } } => {
    if (!s.includes('{{')) return { value: s };
    const whole = WHOLE_PLACEHOLDER_RE.exec(s);
    if (whole) {
      const p = params.get(whole[1]);
      if (p) return { value: copy(p.value, p.path), from: { path: p.path, note: p.note } };
    }
    let from: { path: JsonPath; note: string } | undefined;
    const value = s.replace(PLACEHOLDER_RE, (m, name: string) => {
      const p = params.get(name);
      if (!p) {
        error(path, 'unknown_param', `unknown parameter "${name}" in component "${component}"`, hintFor(name, [...params.keys()], 'parameters'));
        return m;
      }
      if (typeof p.value === 'object' && p.value !== null) {
        error(p.path, 'invalid_type', `argument "${name}" is used inside a string, so it must be a string, number or boolean`);
        return m;
      }
      from ??= { path: p.path, note: p.note };
      return String(p.value);
    });
    return { value };
  };

  /** Renames every id in an expanded instance subtree; returns old id → new id. */
  const renameIds = (root: Record<string, unknown>, instanceId: string): Map<string, string> => {
    const renamed = new Map<string, string>();
    const walk = (n: unknown, isRoot: boolean) => {
      if (!isRecord(n)) return;
      if (typeof n.id === 'string') {
        const next = isRoot ? instanceId : `${instanceId}.${n.id}`;
        renamed.set(n.id, next);
        n.id = next;
      }
      if (Array.isArray(n.children)) for (const c of n.children) walk(c, false);
    };
    walk(root, true);
    return renamed;
  };

  const instantiate = (node: Record<string, unknown>, path: JsonPath, scope: Scope): unknown => {
    const own = origins.get(node);
    const srcPath = own?.path ?? path;
    const fail = (): unknown => {
      const out = copy(node, srcPath) as Record<string, unknown>;
      failed.add(out);
      return out;
    };
    const name = node.use;
    if (typeof name !== 'string' || !name) {
      error([...srcPath, 'use'], 'invalid_type', 'expected a component name (string)');
      return fail();
    }
    const comp = components.get(name);
    if (!comp) {
      error([...srcPath, 'use'], 'unknown_component', `unknown component "${name}"`, hintFor(name, [...components.keys()], 'defined components') ?? 'define it under "components" or in the library named by a2f.config.json');
      return fail();
    }
    used.components.add(name);
    if (typeof node.id !== 'string' || !/^[A-Za-z][A-Za-z0-9_.-]*$/.test(node.id)) {
      error([...srcPath, 'id'], node.id === undefined ? 'missing_field' : 'invalid_value', 'a component instance needs an "id" (letters, digits, "_", "-", ".", starting with a letter); its children get ids "<id>.<child id>"');
      return fail();
    }
    let bad = false;
    for (const key of Object.keys(node)) {
      if (!(USE_NODE_KEYS as readonly string[]).includes(key)) {
        error(
          [...srcPath, key],
          'unknown_field',
          key === 'kind' ? 'a component instance has no "kind": the component defines it' : `unknown field "${key}" on a component instance`,
          key === 'kind'
            ? undefined
            : suggest(key, USE_NODE_KEYS)
              ? `did you mean "${suggest(key, USE_NODE_KEYS)}"?`
              : `pass values through "with" (declared in the component's "params")`,
        );
        bad = true;
      }
    }
    if (scope.stack.includes(name)) {
      error([...srcPath, 'use'], 'component_cycle', `component cycle: ${[...scope.stack, name].join(' → ')}`);
      return fail();
    }
    if (produced >= MAX_EXPANDED_NODES) {
      if (!limitReported) {
        limitReported = true;
        error(
          [...srcPath, 'use'],
          'component_expansion_limit',
          `the expanded figure would have more than ${MAX_EXPANDED_NODES} nodes; expansion stopped at instance "${node.id}" of component "${name}"`,
          'nested components multiply (3 instances per level for 7 levels are 2187 subtrees): use fewer instances or fewer levels',
        );
      }
      return fail();
    }
    if (scope.stack.length >= MAX_COMPONENT_DEPTH) {
      error([...srcPath, 'use'], 'component_depth', `components nest deeper than ${MAX_COMPONENT_DEPTH} levels (${[...scope.stack, name].join(' → ')})`);
      return fail();
    }
    if (!isRecord(comp.def.node)) return fail();

    // Parameters: declared names with defaults (an object) or required names (an array).
    const declared = new Map<string, { required: boolean; default?: unknown; path: JsonPath }>();
    if (Array.isArray(comp.def.params)) {
      comp.def.params.forEach((p, i) => {
        if (typeof p === 'string') declared.set(p, { required: true, path: [...comp.path, 'params', i] });
      });
    } else if (isRecord(comp.def.params)) {
      for (const [p, d] of Object.entries(comp.def.params)) {
        declared.set(p, d === null ? { required: true, path: [...comp.path, 'params', p] } : { required: false, default: d, path: [...comp.path, 'params', p] });
      }
    }
    const args = node.with;
    if (args !== undefined && !isRecord(args)) {
      error([...srcPath, 'with'], 'invalid_type', 'expected an object of argument values');
      return fail();
    }
    const params = new Map<string, ParamValue>();
    for (const [k, v] of Object.entries(args ?? {})) {
      if (!declared.has(k)) {
        error([...srcPath, 'with', k], 'unknown_param', `component "${name}" has no parameter "${k}"`, hintFor(k, [...declared.keys()], 'parameters') ?? 'declare it in the component\'s "params"');
        bad = true;
        continue;
      }
      params.set(k, { value: v, path: [...srcPath, 'with', k], note: `argument "${k}" of instance "${node.id}"` });
    }
    for (const [p, d] of declared) {
      if (params.has(p)) continue;
      if (d.required) {
        error([...srcPath, 'with'], 'missing_param', `instance "${node.id}" of component "${name}" is missing argument "${p}"`);
        bad = true;
      } else {
        params.set(p, { value: d.default, path: d.path, note: `default of parameter "${p}" of component "${name}"` });
      }
    }
    if (bad) return fail();

    const context = `${scope.stack.length ? `${scope.stack[scope.stack.length - 1]} → ` : ''}instance "${node.id}" of component "${name}"`;
    const template = substitute(comp.def.node, [...comp.path, 'node'], params, name) as Record<string, unknown>;
    const tplOrigin = origins.get(template);
    if (tplOrigin) tplOrigin.note = context;
    const inner: Scope = { stack: [...scope.stack, name], edges: [] };
    const expanded = expandNode(template, [...comp.path, 'node'], inner);
    if (!isRecord(expanded) || failed.has(expanded)) return fail();
    let rootOrigin = origins.get(expanded);
    if (!rootOrigin) {
      rootOrigin = { path: [...comp.path, 'node'] };
      origins.set(expanded, rootOrigin);
    }
    rootOrigin.note = context;

    // Fields set on the instance override the template root; the instance's classes come next.
    const instanceFields: Record<string, unknown> = {};
    for (const key of ['role', 'detailLevel', 'provenance'] as const) {
      if (!(key in node)) continue;
      instanceFields[key] = copy(node[key], [...srcPath, key]);
      (rootOrigin.fields ??= new Map()).set(key, { path: [...srcPath, key], note: `set on instance "${node.id}"` });
    }
    if ('class' in node) applyClasses(instanceFields, node.class, [...srcPath, 'class'], NODE_STYLE_FORBIDDEN, 'a node', rootOrigin);
    Object.assign(expanded, instanceFields);

    const renamed = renameIds(expanded, node.id);
    const mapEnd = (v: unknown) => (typeof v === 'string' && renamed.has(v) ? renamed.get(v) : v);

    // The component's own edges, then edges of instances nested inside it.
    const compEdges = Array.isArray(comp.def.edges) ? comp.def.edges : [];
    compEdges.forEach((e, k) => {
      const ePath = [...comp.path, 'edges', k];
      const sub = substitute(e, ePath, params, name);
      const edge = expandEdge(sub, ePath);
      if (!isRecord(edge)) {
        scope.edges.push(edge as Record<string, unknown>);
        return;
      }
      const eo = origins.get(edge);
      if (eo) eo.note = context;
      edge.id = typeof edge.id === 'string' ? `${node.id}.${edge.id}` : `${node.id}.edge_${k}`;
      edge.from = mapEnd(edge.from);
      edge.to = mapEnd(edge.to);
      scope.edges.push(edge);
    });
    for (const edge of inner.edges) {
      edge.id = typeof edge.id === 'string' ? `${node.id}.${edge.id}` : edge.id;
      edge.from = mapEnd(edge.from);
      edge.to = mapEnd(edge.to);
      scope.edges.push(edge);
    }
    return expanded;
  };

  /** Repeats the `base` of a variants node once per case (see the module comment). */
  const expandVariants = (node: Record<string, unknown>, path: JsonPath, scope: Scope): unknown => {
    const src = origins.get(node)?.path ?? path;
    const before = errors.length;
    const fail = (): unknown => {
      const out = copy(node, src) as Record<string, unknown>;
      failed.add(out);
      return out;
    };
    const vid = node.id;
    if (typeof vid !== 'string' || !/^[A-Za-z][A-Za-z0-9_.-]*$/.test(vid)) {
      error([...src, 'id'], vid === undefined ? 'missing_field' : 'invalid_value', 'a variants node needs an "id"; the copies are named "<id>.<case id>.<node id>"');
    }
    for (const key of Object.keys(node)) {
      if (!(VARIANTS_KEYS as readonly string[]).includes(key)) error([...src, key], 'unknown_field', `unknown field "${key}" on a variants node`, hintFor(key, VARIANTS_KEYS));
    }
    if (node.layout !== undefined && node.layout !== 'row' && node.layout !== 'col') error([...src, 'layout'], 'invalid_value', 'layout must be "row" or "col"');
    if (!isRecord(node.base)) error([...src, 'base'], 'missing_field', 'a variants node needs a "base" node: the drawing its cases repeat');
    if (node.edges !== undefined && !Array.isArray(node.edges)) error([...src, 'edges'], 'invalid_type', 'expected an array of edges');
    const cases = Array.isArray(node.cases) ? node.cases : [];
    if (cases.length < 2 || cases.length > 5) error([...src, 'cases'], 'invalid_value', 'a variants node needs 2 to 5 cases');
    const caseIds: string[] = [];
    cases.forEach((c, i) => {
      const cp = [...src, 'cases', i];
      if (!isRecord(c)) return error(cp, 'invalid_type', 'expected an object { id, title, hide?, changes?, edges?, dropEdges? }');
      if (typeof c.id !== 'string' || !/^[A-Za-z][A-Za-z0-9_-]*$/.test(c.id)) error([...cp, 'id'], 'invalid_value', 'a case needs an "id" (a letter, then letters, digits, "_" or "-")');
      else if (caseIds.includes(c.id)) error([...cp, 'id'], 'duplicate_id', `duplicate case id "${c.id}"`);
      else caseIds.push(c.id);
      for (const f of ['title', 'note'] as const) if (c[f] !== undefined && (typeof c[f] !== 'string' || !c[f])) error([...cp, f], 'invalid_type', 'expected text');
      for (const f of ['hide', 'dropEdges'] as const) {
        if (c[f] !== undefined && !(Array.isArray(c[f]) && (c[f] as unknown[]).every((x) => typeof x === 'string'))) error([...cp, f], 'invalid_type', 'expected a list of ids');
      }
      if (c.edges !== undefined && !Array.isArray(c.edges)) error([...cp, 'edges'], 'invalid_type', 'expected an array of edges');
      if (c.changes !== undefined && !isRecord(c.changes)) error([...cp, 'changes'], 'invalid_type', 'expected an object: { "<node id>": { <fields to change> } }');
      for (const key of Object.keys(c)) {
        if (!(VARIANT_CASE_KEYS as readonly string[]).includes(key)) error([...cp, key], 'unknown_field', `unknown field "${key}" in a case`, hintFor(key, VARIANT_CASE_KEYS));
      }
    });
    if (node.focus !== undefined && !caseIds.includes(node.focus as string)) {
      error([...src, 'focus'], 'invalid_value', `focus must name a case`, `cases: ${caseIds.join(', ')}`);
    }
    if (errors.length > before) return fail();

    const specs = cases as Array<Record<string, unknown>>;
    const focus = (node.focus as string | undefined) ?? caseIds[caseIds.length - 1];
    /** Base ids of nodes and edges some case treats differently. */
    const differing = new Set<string>();
    for (const c of specs) {
      for (const id of [...((c.hide as string[]) ?? []), ...((c.dropEdges as string[]) ?? []), ...Object.keys((c.changes as object) ?? {})]) differing.add(id);
    }

    const edgeLists: Record<string, unknown>[][] = [];
    const children = specs.map((c, ci) => {
      const cp = [...src, 'cases', ci];
      const prefix = `${vid as string}.${c.id as string}`;
      const inner: Scope = { stack: scope.stack, edges: [] };
      const body = expandNode(node.base, [...src, 'base'], inner);
      const byId = new Map<string, Record<string, unknown>>();
      const parents = new Map<string, string>();
      const index = (n: unknown, parent?: string) => {
        if (!isRecord(n)) return;
        if (typeof n.id === 'string') {
          if (byId.has(n.id)) error([...src, 'base'], 'duplicate_id', `duplicate node id "${n.id}" in the base of "${vid as string}"`);
          byId.set(n.id, n);
          if (parent !== undefined) parents.set(n.id, parent);
        }
        if (Array.isArray(n.children)) for (const k of n.children) index(k, typeof n.id === 'string' ? n.id : parent);
      };
      index(body);
      const own = (Array.isArray(node.edges) ? node.edges : []).map((e, k) => {
        const edge = expandEdge(e, [...src, 'edges', k]) as Record<string, unknown>;
        if (isRecord(edge)) edge.id ??= `edge_${k}`;
        return edge;
      });
      let edges = [...own, ...inner.edges].filter(isRecord);
      const known = [...byId.keys()];

      (c.hide as string[] | undefined)?.forEach((id, k) => {
        const target = byId.get(id);
        if (!target) return error([...cp, 'hide', k], 'unknown_node', `no node "${id}" in the base`, hintFor(id, known, 'base nodes'));
        const hide = (n: unknown) => {
          if (!isRecord(n)) return;
          n.hidden = true;
          if (Array.isArray(n.children)) n.children.forEach(hide);
        };
        hide(target);
      });
      for (const [id, fields] of Object.entries((c.changes as Record<string, unknown>) ?? {})) {
        const target = byId.get(id);
        const fp = [...cp, 'changes', id];
        if (!target) {
          error(fp, 'unknown_node', `no node "${id}" in the base`, hintFor(id, known, 'base nodes'));
          continue;
        }
        if (!isRecord(fields)) {
          error(fp, 'invalid_type', 'expected an object of fields to change');
          continue;
        }
        const origin = origins.get(target);
        for (const [k, v] of Object.entries(fields)) {
          if (VARIANT_CHANGE_FORBIDDEN.has(k)) {
            error([...fp, k], 'unknown_field', `a case cannot change "${k}"`, 'put every node the cases need in the base and hide it where it does not belong');
            continue;
          }
          target[k] = copy(v, [...fp, k]);
          if (origin) (origin.fields ??= new Map()).set(k, { path: [...fp, k], note: `changed in case "${c.id as string}"` });
        }
      }
      const drop = new Set((c.dropEdges as string[] | undefined) ?? []);
      for (const id of drop) if (!edges.some((e) => e.id === id)) error([...cp, 'dropEdges'], 'unknown_edge', `no edge "${id}" in the base`, hintFor(id, edges.map((e) => String(e.id)), 'base edges'));
      edges = edges.filter((e) => !drop.has(String(e.id)));
      ((c.edges as unknown[] | undefined) ?? []).forEach((e, k) => {
        const edge = expandEdge(e, [...cp, 'edges', k]);
        if (!isRecord(edge)) return;
        edge.id ??= `added_${k}`;
        differing.add(String(edge.id));
        edges.push(edge);
      });
      edges = dropHiddenEnds(edges, (id) => Boolean(byId.get(id)?.hidden));

      if (c.id === focus) {
        const differs = (id: unknown): boolean => typeof id === 'string' && (differing.has(id) || (parents.has(id) && differs(parents.get(id))));
        for (const [id, n] of byId) if (differs(id) && !Array.isArray(n.children)) n.role ??= 'accent';
        for (const e of edges) if (differs(e.id) || differs(e.from) || differs(e.to)) e.role ??= 'accent';
      }

      const renamed = new Map<string, string>();
      for (const [id, n] of byId) {
        renamed.set(id, `${prefix}.${id}`);
        n.id = `${prefix}.${id}`;
        n.peer = `${vid as string}:${id}`;
      }
      for (const e of edges) {
        e.id = `${prefix}.${String(e.id)}`;
        for (const end of ['from', 'to'] as const) if (typeof e[end] === 'string') e[end] = renamed.get(e[end]) ?? e[end];
      }
      edgeLists.push(edges);

      // Every case carries its heading in the same place, or none does
      const titled = specs.some((s) => s.title !== undefined || s.note !== undefined);
      const heading = track(
        {
          id: `${prefix}._title`,
          kind: 'text',
          label: (c.title ?? c.note ?? c.id) as string,
          ...(c.title !== undefined && c.note !== undefined ? { sublabel: c.note } : {}),
          ...(node.layout === 'col' ? { align: 'start' } : {}),
          peer: `${vid as string}:_title`,
          provenance: track({ status: 'derived' }, { path: cp }),
        } as Record<string, unknown>,
        { path: cp },
      );
      const kids = track(titled ? [heading, body] : [body], { path: cp });
      return track({ id: prefix, kind: 'col', gap: 'xs', align: node.layout === 'col' ? 'start' : 'center', peer: `${vid as string}:_case`, children: kids } as Record<string, unknown>, { path: cp });
    });
    produced += children.length * 2;
    if (errors.length > before) return fail();
    for (const list of edgeLists) scope.edges.push(...list);
    return track(
      {
        id: vid,
        kind: node.layout === 'col' ? 'col' : 'row',
        gap: (node.gap as string | undefined) ?? 'lg',
        align: 'start',
        ...(node.detailLevel !== undefined ? { detailLevel: node.detailLevel } : {}),
        ...(node.provenance !== undefined ? { provenance: copy(node.provenance, [...src, 'provenance']) } : {}),
        children: track(children, { path: [...src, 'cases'] }),
      } as Record<string, unknown>,
      { path: src },
    );
  };

  /**
   * Edges without the ones that touch a hidden node. A plain flow that ran through hidden nodes is
   * joined up, so taking a step out of a drawing leaves its line unbroken.
   */
  const dropHiddenEnds = (edges: Record<string, unknown>[], isHidden: (id: string) => boolean): Record<string, unknown>[] => {
    const hid = (v: unknown) => typeof v === 'string' && isHidden(v);
    const plain = (e: Record<string, unknown>) => e.kind === undefined || e.kind === 'flow';
    const kept = edges.filter((e) => !hid(e.from) && !hid(e.to));
    const joined = new Set(kept.filter(plain).map((e) => `${String(e.from)}\u0000${String(e.to)}`));
    const out: Record<string, unknown>[] = [];
    for (const e of edges) {
      if (kept.includes(e)) {
        out.push(e);
        continue;
      }
      if (hid(e.from) || !plain(e)) continue;
      const seen = new Set<unknown>([e.to]);
      const queue: unknown[] = [e.to];
      while (queue.length > 0) {
        const at = queue.shift();
        for (const next of edges) {
          if (next.from !== at || !plain(next) || seen.has(next.to)) continue;
          seen.add(next.to);
          if (hid(next.to)) {
            queue.push(next.to);
            continue;
          }
          const key = `${String(e.from)}\u0000${String(next.to)}`;
          if (joined.has(key) || e.from === next.to) continue;
          joined.add(key);
          const { label: _label, toSide: _toSide, ...rest } = e;
          out.push(track({ ...rest, to: next.to }, { path: origins.get(e)?.path ?? [] }));
        }
      }
    }
    return out;
  };

  // ── the document ──
  const out: Record<string, unknown> = {};
  const scope: Scope = { stack: [], edges: [] };
  for (const [k, v] of Object.entries(raw)) {
    if (k === '$schema' || k === 'styles' || k === 'components') continue;
    if (k === 'root') out.root = expandNode(v, ['root'], scope);
    else if (k === 'edges' && Array.isArray(v)) out.edges = track(v.map((e, i) => expandEdge(e, ['edges', i])), { path: ['edges'] });
    else out[k] = copy(v, [k]);
  }
  if (scope.edges.length > 0) {
    const own = Array.isArray(out.edges) ? (out.edges as unknown[]) : [];
    const merged = track([...own, ...scope.edges], { path: ['edges'] });
    if (!('edges' in out) || Array.isArray(out.edges)) out.edges = merged;
  }
  // Hidden nodes written by hand (variants has already dealt with its own)
  const hiddenIds = new Set<string>();
  const findHidden = (n: unknown, above: boolean) => {
    if (!isRecord(n)) return;
    const h = above || n.hidden === true;
    if (h) n.hidden = true;
    if (h && typeof n.id === 'string') hiddenIds.add(n.id);
    if (Array.isArray(n.children)) for (const c of n.children) findHidden(c, h);
  };
  findHidden(out.root, false);
  if (hiddenIds.size > 0 && Array.isArray(out.edges)) {
    const records = (out.edges as unknown[]).filter(isRecord);
    if (records.some((e) => hiddenIds.has(String(e.from)) || hiddenIds.has(String(e.to)))) {
      // Default ids name edges by position, which dropping some would shift
      (out.edges as unknown[]).forEach((e, i) => isRecord(e) && (e.id ??= `edge_${i}`));
      out.edges = track(dropHiddenEnds(records, (id) => hiddenIds.has(id)), { path: ['edges'] });
    }
  }
  const value: unknown = track(out, { path: [] });
  if ('$schema' in raw && typeof raw.$schema !== 'string') error(['$schema'], 'invalid_type', 'expected a schema URL or path (string)');

  return { value, errors, warnings, resolve, isInFailedInstance, used };
}

/**
 * The spec made self-contained: the library components and styles it uses are added to its own
 * `components` / `styles` (its own definitions win), so it compiles without the library file.
 */
export function withUsedLibrary(raw: unknown, library: ComponentLibrary | undefined, used: ExpandResult['used']): unknown {
  if (!library || !isRecord(raw)) return raw;
  const out: Record<string, unknown> = { ...raw };
  for (const section of ['styles', 'components'] as const) {
    const lib = library[section];
    if (!isRecord(lib)) continue;
    const own = isRecord(raw[section]) ? (raw[section] as Record<string, unknown>) : {};
    const add = [...used[section]].filter((n) => !(n in own) && n in lib).sort();
    if (add.length === 0) continue;
    out[section] = { ...own, ...Object.fromEntries(add.map((n) => [n, lib[n]])) };
  }
  return out;
}

function hintFor(input: string, candidates: readonly string[], noun = 'allowed'): string | undefined {
  const s = suggest(input, candidates);
  if (s) return `did you mean "${s}"?`;
  if (candidates.length === 0) return undefined;
  return `${noun}: ${candidates.join(', ')}`;
}
