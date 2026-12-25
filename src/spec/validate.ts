import {
  type Diagnostic,
  type JsonPath,
  type LocationIndex,
  formatDiagnostic,
  formatPath,
  issuesToDiagnostics,
  nodeContext,
  suggest,
  withLocations,
} from './errors.js';
import { type ComponentLibrary, expandFigureSpec, withUsedLibrary } from './expand.js';
import { lintFigureSpec, styleFieldNames } from './lint.js';
import { type FigureSpec, FigureSpecSchema, type LayoutNode, isContainerNode } from './schema.js';
import { stringEscapeDiagnostics } from './tex-lint.js';

export interface SemanticValidationResult {
  valid: boolean;
  /** One line per error: `file:line:col: path [node]: message; hint`. */
  errors: string[];
  warnings: string[];
  /** The same problems, structured (path, location, code, hint) for tools and agents. */
  diagnostics: Diagnostic[];
  stats: {
    totalNodes: number;
    leafNodes: number;
    containers: number;
    edges: number;
    provenanceExplicit: number;
    provenanceDerived: number;
    provenanceMissing: number;
  };
}

export interface ValidateOptions {
  /** Positions of the spec's values, from parseSourceText / loadSpecFile, for `file:line:col`. */
  locations?: LocationIndex;
  /** Components and styles from a library file (the spec's own definitions win). */
  library?: ComponentLibrary;
  /** Diagnostics found while reading the source (syntax errors, duplicate keys). */
  sourceDiagnostics?: Diagnostic[];
}

/** Diagnostics in source order (file, line, column); unlocated ones keep their order at the end. */
function sortByLocation(diags: Diagnostic[]): Diagnostic[] {
  return diags
    .map((d, i) => ({ d, i }))
    .sort((a, b) => {
      const la = a.d.location;
      const lb = b.d.location;
      if (la && lb) {
        if ((la.file ?? '') !== (lb.file ?? '')) return (la.file ?? '') < (lb.file ?? '') ? -1 : 1;
        return la.line - lb.line || la.column - lb.column || a.i - b.i;
      }
      if (la) return -1;
      if (lb) return 1;
      return a.i - b.i;
    })
    .map((x) => x.d);
}

const EMPTY_STATS: SemanticValidationResult['stats'] = {
  totalNodes: 0,
  leafNodes: 0,
  containers: 0,
  edges: 0,
  provenanceExplicit: 0,
  provenanceDerived: 0,
  provenanceMissing: 0,
};

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function finish(
  diagnostics: Diagnostic[],
  opts: ValidateOptions | undefined,
  stats: SemanticValidationResult['stats'],
): SemanticValidationResult {
  const located = sortByLocation(withLocations(diagnostics, opts?.locations));
  const errs = located.filter((d) => d.severity === 'error');
  const warns = located.filter((d) => d.severity === 'warning');
  return {
    valid: errs.length === 0,
    errors: errs.map(formatDiagnostic),
    warnings: warns.map(formatDiagnostic),
    diagnostics: located,
    stats,
  };
}

/**
 * Validates a FigureSpec as written: styles and components are expanded first (expandFigureSpec),
 * then the expanded tree is checked against the schema and for semantic problems (duplicate ids,
 * dangling edges, fields the compiler would not draw). All problems are reported at once, each with
 * the path and (given `opts.locations`) the line and column where the author can fix it.
 */
export function validateFigureSpec(
  raw: unknown,
  opts?: ValidateOptions,
): {
  spec?: FigureSpec;
  validation: SemanticValidationResult;
  /** `raw` plus the library components and styles it uses: a spec that compiles on its own. */
  sourceSpec?: unknown;
} {
  const diagnostics: Diagnostic[] = [...(opts?.sourceDiagnostics ?? [])];
  if (diagnostics.some((d) => d.severity === 'error')) {
    return { validation: finish(diagnostics, opts, EMPTY_STATS) };
  }

  const expanded = expandFigureSpec(raw, opts?.library);
  diagnostics.push(...expanded.errors, ...expanded.warnings);
  diagnostics.push(...checkStyleFields(raw, opts?.library));

  const at = (path: JsonPath, d: Omit<Diagnostic, 'path' | 'context'>, ctxPath: JsonPath = path): Diagnostic => {
    const r = expanded.resolve(path);
    const context = [nodeContext(expanded.value, ctxPath), r.note].filter(Boolean).join(', ') || undefined;
    return { ...d, path: r.path, context };
  };

  // Ids and edge endpoints are checked on the expanded tree as written, so they are reported
  // together with schema errors elsewhere in the spec.
  diagnostics.push(...checkReferences(expanded.value, at, (p) => expanded.isInFailedInstance(p)));
  // TeX commands whose backslash JSON read as an escape (`"\beta"`), and undrawable control characters.
  diagnostics.push(...stringEscapeDiagnostics(expanded.value, at));

  const parsed = FigureSpecSchema.safeParse(expanded.value);
  if (!parsed.success) {
    const issues = parsed.error.issues.filter((iss) => !expanded.isInFailedInstance(iss.path.filter((k): k is string | number => typeof k !== 'symbol')));
    diagnostics.push(...issuesToDiagnostics(issues, expanded.value, FigureSpecSchema, expanded.resolve, { authoringFields: ['class'] }));
    return { validation: finish(diagnostics, opts, EMPTY_STATS) };
  }
  if (diagnostics.some((d) => d.severity === 'error')) {
    return { validation: finish(diagnostics, opts, EMPTY_STATS) };
  }

  const spec = parsed.data;
  const evidenceIds = new Set((spec.evidence ?? []).map((e) => e.id));

  let totalNodes = 0;
  let leafNodes = 0;
  let light = 0;
  let containers = 0;
  let provenanceExplicit = 0;
  let provenanceDerived = 0;
  let provenanceMissing = 0;

  function walk(node: LayoutNode, path: JsonPath): void {
    totalNodes++;
    if (isContainerNode(node)) {
      containers++;
      node.children.forEach((child, i) => walk(child, [...path, 'children', i]));
      return;
    }
    leafNodes++;
    // Words, bare pictures and spacers do not make a figure busy the way boxes do
    if (node.hidden || node.kind === 'text' || node.kind === 'op' || (node.kind === 'asset' && node.frameless && !node.label)) light++;
    if (node.kind === 'note' || node.kind === 'op') return;
    if (!node.provenance) {
      provenanceMissing++;
    } else if (node.provenance.status === 'explicit') {
      provenanceExplicit++;
    } else if (node.provenance.status === 'derived') {
      provenanceDerived++;
    } else {
      provenanceMissing++;
    }
    if (node.provenance?.evidenceIds && evidenceIds.size > 0) {
      node.provenance.evidenceIds.forEach((eid, i) => {
        if (!evidenceIds.has(eid)) {
          diagnostics.push(
            at([...path, 'provenance', 'evidenceIds', i], {
              severity: 'warning',
              code: 'unknown_evidence',
              message: `unknown evidence id "${eid}"`,
              hint: hintOrUndefined(eid, [...evidenceIds]),
            }),
          );
        }
      });
    }
  }

  walk(spec.root, ['root']);

  const densityBudget: Record<FigureSpec['meta']['density'], number> = {
    compact: 20,
    balanced: 24,
    detailed: 36,
  };
  const maxLeaves = spec.constraints?.maxLeafNodes ?? densityBudget[spec.meta.density];
  if (leafNodes - light > maxLeaves) {
    diagnostics.push(
      at(['root'], {
        severity: 'warning',
        code: 'too_many_leaves',
        message: `the figure has ${leafNodes - light} drawn parts, exceeding the ${spec.meta.density} budget (${maxLeaves})`,
        hint: 'merge parts that always go together, or raise constraints.maxLeafNodes if every one is needed',
      }),
    );
  }

  if (spec.evidence && spec.evidence.length > 0 && provenanceMissing > 0) {
    diagnostics.push(
      at(['root'], {
        severity: 'warning',
        code: 'missing_provenance',
        message: `${provenanceMissing} non-decorative leaf node(s) lack provenance links to paper evidence`,
      }),
    );
  }

  diagnostics.push(...lintFigureSpec(spec, at));

  return {
    spec,
    sourceSpec: withUsedLibrary(raw, opts?.library, expanded.used),
    validation: finish(diagnostics, opts, {
      totalNodes,
      leafNodes,
      containers,
      edges: spec.edges.length,
      provenanceExplicit,
      provenanceDerived,
      provenanceMissing,
    }),
  };
}

type At = (path: JsonPath, d: Omit<Diagnostic, 'path' | 'context'>, ctxPath?: JsonPath) => Diagnostic;

/**
 * Duplicate node ids, duplicate edge ids, dangling endpoints, self-loops and edges between a node
 * and a container that holds it, on the unvalidated tree. An edge into a component instance that
 * failed to expand (already reported) is not reported again.
 */
function checkReferences(doc: unknown, at: At, inFailedInstance: (path: JsonPath) => boolean): Diagnostic[] {
  const out: Diagnostic[] = [];
  if (!isRecord(doc)) return out;
  const firstPath = new Map<string, JsonPath>();
  const failedInstances: string[] = [];
  /** The ids of the containers around each node, outermost first. */
  const enclosing = new Map<string, string[]>();
  const visit = (n: unknown, path: JsonPath, around: string[]) => {
    if (!isRecord(n)) return;
    const id = typeof n.id === 'string' ? n.id : undefined;
    if (id !== undefined && 'use' in n && inFailedInstance(path)) failedInstances.push(id);
    if (id !== undefined) {
      const prev = firstPath.get(id);
      if (prev) {
        out.push(at([...path, 'id'], { severity: 'error', code: 'duplicate_id', message: `duplicate node id "${id}"`, hint: `first used at ${formatPath(prev)}` }));
      } else {
        firstPath.set(id, path);
        enclosing.set(id, around);
      }
    }
    // A duplicate id names its first node, so only that one encloses what is below it
    const inner = id !== undefined && firstPath.get(id) === path ? [...around, id] : around;
    if (Array.isArray(n.children)) n.children.forEach((c, i) => visit(c, [...path, 'children', i], inner));
  };
  visit(doc.root, ['root'], []);
  if (!Array.isArray(doc.edges)) return out;

  const ids = [...firstPath.keys()];
  const edgeIds = new Set<string>();
  doc.edges.forEach((edge: unknown, idx: number) => {
    if (!isRecord(edge)) return;
    const ePath: JsonPath = ['edges', idx];
    const eid = typeof edge.id === 'string' ? edge.id : `edge_${idx}`;
    if (edgeIds.has(eid)) {
      out.push(at([...ePath, 'id'], { severity: 'error', code: 'duplicate_edge_id', message: `duplicate edge id "${eid}"` }, ePath));
    }
    edgeIds.add(eid);
    for (const end of ['from', 'to'] as const) {
      const ref = edge[end];
      if (typeof ref !== 'string' || firstPath.has(ref)) continue;
      if (failedInstances.some((id) => ref.startsWith(`${id}.`))) continue;
      out.push(
        at(
          [...ePath, end],
          {
            severity: 'error',
            code: 'dangling_edge',
            message: `dangling edge: "${eid}" ${end === 'from' ? 'starts at' : 'ends at'} unknown node "${ref}"`,
            hint:
              hintOrUndefined(ref, ids) ??
              (ids.some((id) => id.endsWith(`.${ref}`)) ? `nodes inside a component instance are named "<instance id>.${ref}"` : undefined),
          },
          ePath,
        ),
      );
    }
    if (typeof edge.from === 'string' && edge.from === edge.to) {
      out.push(at([...ePath, 'to'], { severity: 'error', code: 'self_loop', message: `edge "${eid}" is a self-loop on "${edge.from}"` }, ePath));
    } else if (typeof edge.from === 'string' && typeof edge.to === 'string') {
      // A connector from a node to a container around it would have to cross the container's own
      // contents and frame: the router cannot draw it.
      const outerEnd = enclosing.get(edge.to)?.includes(edge.from) ? 'from' : enclosing.get(edge.from)?.includes(edge.to) ? 'to' : undefined;
      if (outerEnd) {
        const outer = edge[outerEnd] as string;
        const inner = edge[outerEnd === 'from' ? 'to' : 'from'] as string;
        out.push(
          at(
            [...ePath, outerEnd],
            {
              severity: 'error',
              code: 'edge_to_ancestor',
              message: `edge "${eid}" joins "${inner}" to its own enclosing container "${outer}"; a connector between them would have to cross the container's contents`,
              hint: `connect "${inner}" to a sibling inside "${outer}", or attach the edge to "${outer}" from a node outside it`,
            },
            ePath,
          ),
        );
      }
    }
  });
  return out;
}

function hintOrUndefined(input: string, candidates: string[]): string | undefined {
  const s = suggest(input, candidates);
  return s ? `did you mean "${s}"?` : undefined;
}

/** Style fields must be fields some node kind or edges accept. */
function checkStyleFields(raw: unknown, library?: ComponentLibrary): Diagnostic[] {
  const out: Diagnostic[] = [];
  const known = styleFieldNames();
  const scan = (defs: unknown) => {
    if (!isRecord(defs)) return;
    for (const [name, def] of Object.entries(defs)) {
      if (!isRecord(def)) continue;
      for (const key of Object.keys(def)) {
        if (known.includes(key)) continue;
        const s = suggest(key, known);
        out.push({
          severity: 'error',
          code: 'unknown_style_field',
          path: ['styles', name, key],
          message: `style "${name}" sets unknown field "${key}"`,
          hint: s ? `did you mean "${s}"?` : 'a style holds fields of nodes or edges (role, emphasis, frame, kind of an edge, …)',
        });
      }
    }
  };
  const own = isRecord(raw) ? raw.styles : undefined;
  if (isRecord(library?.styles)) {
    const ownNames = isRecord(own) ? new Set(Object.keys(own)) : new Set<string>();
    scan(Object.fromEntries(Object.entries(library!.styles!).filter(([n]) => !ownNames.has(n))));
  }
  scan(own);
  return out;
}
