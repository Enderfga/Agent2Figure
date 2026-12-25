import { z } from 'zod';
import {
  AuthoringContainerShellSchema,
  AuthoringEdgeSchema,
  AuthoringNodeSchema,
} from './authoring.js';
import {
  type Diagnostic,
  type JsonPath,
  type LocationIndex,
  formatDiagnostic,
  formatPath,
  issuesToDiagnostics,
  suggest,
  withLocations,
} from './errors.js';
import { type ComponentLibrary, expandFigureSpec } from './expand.js';
import { FigureSpecSchema, type FigureSpec, LegendItemSchema } from './schema.js';
import { validateFigureSpec } from './validate.js';

/**
 * Typed spec-level patch operations.
 * Refinement edits FigureSpec declaratively and recompiles — never editing raw SVG coordinates.
 *
 * Patches apply to the spec as written: component instances (`use` nodes), `class` and `styles`
 * stay in the output. Nodes generated inside an instance are edited through the instance (`with`)
 * or the component definition. Edges without an id are addressed `edge_<index>` by their position
 * in the spec before the patch, for every op of the patch; when a patch changes edges, those ids
 * are written into the result so later patches address the same edges.
 */

/** Meta fields a patch may set: all optional, and none with a default (a patch writes only what it names). */
const MetaPatchSchema = z
  .object(
    Object.fromEntries(
      Object.entries(FigureSpecSchema.shape.meta.shape).map(([k, v]) => [k, (v instanceof z.ZodDefault ? v.unwrap() : v).optional()]),
    ),
  )
  .strict();

export const PatchOpSchema = z.discriminatedUnion('op', [
  z
    .object({
      op: z.literal('update_meta'),
      patch: MetaPatchSchema,
    })
    .strict(),

  z
    .object({
      op: z.literal('update_node'),
      id: z.string().min(1),
      patch: z.record(z.string(), z.unknown()).describe('Fields to set; null removes an optional field'),
    })
    .strict(),

  z
    .object({
      op: z.literal('add_node'),
      parentId: z.string().min(1),
      index: z.number().int().min(0).optional(),
      node: AuthoringNodeSchema,
    })
    .strict(),

  z
    .object({
      op: z.literal('remove_node'),
      id: z.string().min(1),
    })
    .strict(),

  z
    .object({
      op: z.literal('move_node'),
      id: z.string().min(1),
      newParentId: z.string().min(1),
      index: z.number().int().min(0).optional(),
    })
    .strict(),

  z
    .object({
      op: z.literal('wrap_nodes'),
      nodeIds: z.array(z.string().min(1)).min(1),
      container: AuthoringContainerShellSchema,
    })
    .strict(),

  z
    .object({
      op: z.literal('replace_node'),
      id: z.string().min(1),
      node: z
        .record(z.string(), z.unknown())
        .describe('The new node; its id defaults to the replaced id, and edges to the old id follow it'),
    })
    .strict(),

  z
    .object({
      op: z.literal('unwrap_container'),
      id: z.string().min(1),
    })
    .strict(),

  z
    .object({
      op: z.literal('reorder_children'),
      parentId: z.string().min(1),
      order: z.array(z.string().min(1)).min(1),
    })
    .strict(),

  z
    .object({
      op: z.literal('add_edge'),
      edge: AuthoringEdgeSchema,
    })
    .strict(),

  z
    .object({
      op: z.literal('update_edge'),
      id: z.string().min(1),
      patch: z.record(z.string(), z.unknown()).describe('Fields to set; null removes an optional field'),
    })
    .strict(),

  z
    .object({
      op: z.literal('remove_edge'),
      id: z.string().min(1),
    })
    .strict(),

  z
    .object({
      op: z.literal('set_legend'),
      legend: z.union([z.literal('auto'), z.array(LegendItemSchema)]),
    })
    .strict(),
]);

export type PatchOp = z.infer<typeof PatchOpSchema>;

export const FigurePatchSchema = z
  .object({
    rationale: z.string().optional(),
    ops: z.array(PatchOpSchema).min(1),
  })
  .strict();

export type FigurePatch = z.infer<typeof FigurePatchSchema>;

/**
 * The schema patches are parsed with: as FigurePatchSchema, except that a new node is checked
 * against the node schema only when it has no `class` — a style may supply its required fields
 * (an equation's `lines`), which only the validation of the patched, expanded spec can see.
 */
const PatchRuntimeSchema = z
  .object({
    rationale: z.string().optional(),
    ops: z
      .array(
        z.discriminatedUnion('op', [
          ...PatchOpSchema.options.filter((o) => o.shape.op.value !== 'add_node'),
          z.object({ op: z.literal('add_node'), parentId: z.string().min(1), index: z.number().int().min(0).optional(), node: z.record(z.string(), z.unknown()) }).strict(),
        ] as unknown as [z.ZodObject, ...z.ZodObject[]]),
      )
      .min(1),
  })
  .strict();

/** Schema problems of a node a patch inserts (`at`: its path in the patch); none when a class may fill it in. */
function checkInsertedNode(node: unknown, at: (string | number)[]): Diagnostic[] {
  if (typeof node === 'object' && node !== null && 'class' in node) return [];
  const checked = AuthoringNodeSchema.safeParse(node);
  return checked.success ? [] : issuesToDiagnostics(checked.error.issues, node, AuthoringNodeSchema).map((d) => ({ ...d, path: [...at, ...d.path] }));
}

type RawNode = Record<string, unknown>;
type RawEdge = Record<string, unknown>;

const EDGE_OPS = new Set(['add_edge', 'update_edge', 'remove_edge', 'remove_node', 'unwrap_container', 'replace_node']);

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function childrenOf(n: RawNode): RawNode[] | null {
  return Array.isArray(n.children) ? (n.children as RawNode[]) : null;
}

function isContainer(n: RawNode): boolean {
  return Array.isArray(n.children);
}

function findNodeWithParent(
  current: RawNode,
  targetId: string,
  parent: RawNode | null = null,
  index = -1,
): { node: RawNode; parent: RawNode | null; index: number; /** The node is the base of this variants node. */ baseOf?: RawNode } | null {
  if (current.id === targetId) return { node: current, parent, index };
  const kids = childrenOf(current);
  if (kids) {
    for (let i = 0; i < kids.length; i++) {
      if (!isRecord(kids[i])) continue;
      const found = findNodeWithParent(kids[i], targetId, current, i);
      if (found) return found;
    }
  }
  // Nodes inside the base of a variants node change in every case
  if (current.kind === 'variants' && isRecord(current.base)) {
    const found = findNodeWithParent(current.base, targetId);
    if (found) return found.node === current.base ? { ...found, baseOf: current } : found;
  }
  return null;
}

/** Ids written in the subtree, and the prefixes of ids generated by instances in it. */
function collectIds(node: RawNode, ids: Set<string>, instancePrefixes: Set<string>): void {
  if (typeof node.id === 'string') {
    ids.add(node.id);
    if ('use' in node) instancePrefixes.add(`${node.id}.`);
  }
  for (const c of childrenOf(node) ?? []) if (isRecord(c)) collectIds(c, ids, instancePrefixes);
}

function allIds(root: RawNode): string[] {
  const ids = new Set<string>();
  collectIds(root, ids, new Set());
  return [...ids];
}

function referencesRemoved(endpoint: unknown, ids: Set<string>, prefixes: Set<string>): boolean {
  if (typeof endpoint !== 'string') return false;
  if (ids.has(endpoint)) return true;
  for (const p of prefixes) if (endpoint.startsWith(p)) return true;
  return false;
}

function applyFieldPatch(target: Record<string, unknown>, patch: Record<string, unknown>): void {
  for (const [k, v] of Object.entries(patch)) {
    if (v === null) delete target[k];
    else target[k] = structuredClone(v);
  }
}

export type PatchResult =
  | {
      ok: true;
      /** The patched spec, validated and expanded (what the compiler lays out). */
      spec: FigureSpec;
      /** The patched spec as written: instances, classes and styles kept. Write this back. */
      source: Record<string, unknown>;
      warnings: string[];
    }
  | { ok: false; errors: string[]; diagnostics: Diagnostic[] };

export interface PatchOptions {
  /** Component library of the spec (a2f.config.json). */
  library?: ComponentLibrary;
  /** Positions in the patch file, for `file:line:col` in patch errors. */
  patchLocations?: LocationIndex;
}

/**
 * Applies a FigurePatch to a spec as written and validates the result. `spec` may be the raw
 * source (with instances and classes) or an already validated FigureSpec.
 */
export function applyFigurePatch(spec: unknown, rawPatch: unknown, opts?: PatchOptions): PatchResult {
  const fail = (diagnostics: Diagnostic[]): PatchResult => {
    const located = withLocations(diagnostics, opts?.patchLocations);
    return { ok: false, errors: located.map(formatDiagnostic), diagnostics: located };
  };

  const parsedRuntime = PatchRuntimeSchema.safeParse(rawPatch);
  if (!parsedRuntime.success) {
    return fail(issuesToDiagnostics(parsedRuntime.error.issues, rawPatch, FigurePatchSchema));
  }
  const parsed = parsedRuntime as unknown as { data: FigurePatch };
  const inserted = parsed.data.ops.flatMap((op, i) => (op.op === 'add_node' ? checkInsertedNode(op.node, ['ops', i, 'node']) : []));
  if (inserted.length > 0) return fail(inserted);
  if (!isRecord(spec) || !isRecord(spec.root)) {
    return fail([{ severity: 'error', code: 'invalid_spec', path: [], message: 'the spec to patch has no root node' }]);
  }

  const next = structuredClone(spec) as Record<string, unknown> & { root: RawNode; edges?: RawEdge[] };
  if (next.edges !== undefined && !Array.isArray(next.edges)) {
    return fail([{ severity: 'error', code: 'invalid_spec', path: ['edges'], message: 'the spec\'s "edges" is not an array' }]);
  }
  const ops = parsed.data.ops;
  // Nodes and edges are inserted as the patch wrote them (the parsed copies carry schema defaults).
  const rawOps = (rawPatch as { ops: Record<string, unknown>[] }).ops;
  const rawOp = (i: number, field: string): unknown => rawOps[i][field];

  // Stable edge ids: unnamed edges are edge_<index in the spec before the patch> for every op.
  const edgeKey = new WeakMap<RawEdge, string>();
  const edges = (next.edges ?? []) as RawEdge[];
  edges.forEach((e, i) => {
    if (isRecord(e)) edgeKey.set(e, typeof e.id === 'string' ? e.id : `edge_${i}`);
  });
  const touchesEdges = ops.some((op) => EDGE_OPS.has(op.op));
  const edgeIdOf = (e: RawEdge) => edgeKey.get(e) ?? (typeof e.id === 'string' ? e.id : '');
  const freshEdgeId = () => {
    const used = new Set(edges.map(edgeIdOf));
    let n = edges.length;
    while (used.has(`edge_${n}`)) n++;
    return `edge_${n}`;
  };

  // Ids that exist only after expansion (inside component instances) cannot be patched in place.
  const expandedIds = new Set<string>();
  const expanded = expandFigureSpec(spec, opts?.library).value;
  if (isRecord(expanded) && isRecord(expanded.root)) collectIds(expanded.root as RawNode, expandedIds, new Set());

  // Where the values the ops write came from in the patch, so a problem the validation of the
  // patched spec finds in them is reported at the op (and its line in the patch file).
  const objectOrigin = new WeakMap<object, JsonPath>();
  const fieldOrigin = new WeakMap<object, Map<string, JsonPath>>();
  const fromOp = (obj: object, origin: JsonPath) => objectOrigin.set(obj, origin);
  const fieldsFromOp = (obj: object, fields: Record<string, unknown>, origin: JsonPath) => {
    const m = fieldOrigin.get(obj) ?? new Map<string, JsonPath>();
    for (const [k, v] of Object.entries(fields)) {
      if (v === null) m.delete(k);
      else m.set(k, [...origin, k]);
    }
    fieldOrigin.set(obj, m);
  };

  const diagnostics: Diagnostic[] = [];
  const err = (i: number, field: string, message: string, hint?: string) =>
    diagnostics.push({ severity: 'error', code: 'patch_op', path: ['ops', i, field], message, ...(hint ? { hint } : {}) });

  const notFound = (i: number, field: string, id: string, what: string) => {
    const instance = [...expandedIds].includes(id)
      ? allIds(next.root).find((iid) => id.startsWith(`${iid}.`) && findNodeWithParent(next.root, iid)?.node.use !== undefined)
      : undefined;
    if (instance) {
      const inst = findNodeWithParent(next.root, instance)!.node;
      err(
        i,
        field,
        `${what} "${id}" is generated by component instance "${instance}" (use "${String(inst.use)}")`,
        `edit the instance's "with" arguments, or the component "${String(inst.use)}" itself`,
      );
      return;
    }
    if (what === 'edge' && /"variants"/.test(JSON.stringify(next.root))) {
      err(i, field, `edge "${id}" not found`, 'an edge written inside a variants node is changed with update_node on that node (its "edges")');
      return;
    }
    const s = suggest(id, allIds(next.root));
    err(i, field, `${what} "${id}" not found`, s ? `did you mean "${s}"?` : undefined);
  };

  ops.forEach((op, i) => {
    switch (op.op) {
      case 'update_meta': {
        const meta = isRecord(next.meta) ? next.meta : (next.meta = {});
        const fields = structuredClone(rawOp(i, 'patch')) as Record<string, unknown>;
        Object.assign(meta, fields);
        fieldsFromOp(meta, fields, ['ops', i, 'patch']);
        break;
      }
      case 'update_node': {
        const hit = findNodeWithParent(next.root, op.id);
        if (!hit) return notFound(i, 'id', op.id, 'node');
        if ('id' in op.patch) return err(i, 'patch', 'update_node cannot change "id"', 'use replace_node, which keeps the node\'s edges');
        applyFieldPatch(hit.node, op.patch);
        fieldsFromOp(hit.node, op.patch, ['ops', i, 'patch']);
        break;
      }
      case 'add_node': {
        const parentHit = findNodeWithParent(next.root, op.parentId);
        if (!parentHit) return notFound(i, 'parentId', op.parentId, 'container');
        const kids = childrenOf(parentHit.node);
        if (!kids) return err(i, 'parentId', `"${op.parentId}" is not a container`);
        const idx = op.index === undefined ? kids.length : Math.min(op.index, kids.length);
        const added = structuredClone(rawOp(i, 'node')) as RawNode;
        fromOp(added, ['ops', i, 'node']);
        kids.splice(idx, 0, added);
        break;
      }
      case 'remove_node': {
        const hit = findNodeWithParent(next.root, op.id);
        if (!hit) return notFound(i, 'id', op.id, 'node');
        if (!hit.parent) return err(i, 'id', hit.baseOf ? `"${op.id}" is the base of "${String(hit.baseOf.id)}"; remove that node instead` : 'cannot remove the root node');
        const ids = new Set<string>();
        const prefixes = new Set<string>();
        collectIds(hit.node, ids, prefixes);
        childrenOf(hit.parent)!.splice(hit.index, 1);
        // Edges to the removed nodes (and to nodes their instances generate) go with them.
        for (let k = edges.length - 1; k >= 0; k--) {
          const e = edges[k];
          if (isRecord(e) && (referencesRemoved(e.from, ids, prefixes) || referencesRemoved(e.to, ids, prefixes))) edges.splice(k, 1);
        }
        break;
      }
      case 'move_node': {
        const hit = findNodeWithParent(next.root, op.id);
        if (!hit) return notFound(i, 'id', op.id, 'node');
        if (!hit.parent) return err(i, 'id', hit.baseOf ? `"${op.id}" is the base of "${String(hit.baseOf.id)}"; move that node instead` : 'cannot move the root node');
        const dest = findNodeWithParent(next.root, op.newParentId);
        if (!dest) return notFound(i, 'newParentId', op.newParentId, 'container');
        const destKids = childrenOf(dest.node);
        if (!destKids) return err(i, 'newParentId', `"${op.newParentId}" is not a container`);
        const subtree = new Set<string>();
        collectIds(hit.node, subtree, new Set());
        if (subtree.has(op.newParentId)) {
          return err(i, 'newParentId', `cannot move "${op.id}" into itself or its descendant "${op.newParentId}"`);
        }
        const [moved] = childrenOf(hit.parent)!.splice(hit.index, 1);
        const idx = op.index === undefined ? destKids.length : Math.min(op.index, destKids.length);
        destKids.splice(idx, 0, moved);
        break;
      }
      case 'replace_node': {
        const hit = findNodeWithParent(next.root, op.id);
        if (!hit) return notFound(i, 'id', op.id, 'node');
        const replacement = { ...structuredClone(op.node), id: typeof op.node.id === 'string' ? op.node.id : op.id } as RawNode;
        const problems = checkInsertedNode(replacement, ['ops', i, 'node']);
        if (problems.length > 0) {
          diagnostics.push(...problems);
          return;
        }
        fromOp(replacement, ['ops', i, 'node']);
        if (hit.baseOf) hit.baseOf.base = replacement;
        else if (!hit.parent) next.root = replacement;
        else childrenOf(hit.parent)![hit.index] = replacement;
        // Edges keep pointing at the replaced node under its new id.
        const newId = replacement.id as string;
        if (newId !== op.id) {
          for (const e of edges) {
            if (!isRecord(e)) continue;
            if (e.from === op.id) e.from = newId;
            if (e.to === op.id) e.to = newId;
          }
        }
        break;
      }
      case 'unwrap_container': {
        const hit = findNodeWithParent(next.root, op.id);
        if (!hit) return notFound(i, 'id', op.id, 'container');
        if (!hit.parent) return err(i, 'id', hit.baseOf ? `"${op.id}" is the base of "${String(hit.baseOf.id)}"` : 'cannot unwrap the root container');
        if ('use' in hit.node) return err(i, 'id', `"${op.id}" is a component instance; replace it instead`);
        const kids = childrenOf(hit.node);
        if (!kids) return err(i, 'id', `"${op.id}" is not a container`);
        childrenOf(hit.parent)!.splice(hit.index, 1, ...kids);
        for (let k = edges.length - 1; k >= 0; k--) {
          const e = edges[k];
          if (isRecord(e) && (e.from === op.id || e.to === op.id)) edges.splice(k, 1);
        }
        break;
      }
      case 'reorder_children': {
        const hit = findNodeWithParent(next.root, op.parentId);
        if (!hit) return notFound(i, 'parentId', op.parentId, 'container');
        const kids = childrenOf(hit.node);
        if (!kids) return err(i, 'parentId', `"${op.parentId}" is not a container`);
        const byId = new Map(kids.map((c) => [c.id, c]));
        const reordered: RawNode[] = [];
        const seen = new Set<unknown>();
        op.order.forEach((cid, k) => {
          const child = byId.get(cid);
          if (!child) {
            const s = suggest(cid, kids.map((c) => String(c.id)));
            diagnostics.push({
              severity: 'error',
              code: 'patch_op',
              path: ['ops', i, 'order', k],
              message: `"${cid}" is not a child of "${op.parentId}"`,
              ...(s ? { hint: `did you mean "${s}"?` } : {}),
            });
            return;
          }
          if (!seen.has(cid)) {
            reordered.push(child);
            seen.add(cid);
          }
        });
        for (const child of kids) if (!seen.has(child.id)) reordered.push(child);
        hit.node.children = reordered;
        break;
      }
      case 'wrap_nodes': {
        const firstHit = findNodeWithParent(next.root, op.nodeIds[0]);
        if (!firstHit) return notFound(i, 'nodeIds', op.nodeIds[0], 'node');
        if (!firstHit.parent) return err(i, 'nodeIds', firstHit.baseOf ? `"${op.nodeIds[0]}" is the base of "${String(firstHit.baseOf.id)}"; wrap nodes inside it, or that node` : 'cannot wrap the root node');
        const parent = firstHit.parent;
        const kids = childrenOf(parent)!;
        const targetSet = new Set(op.nodeIds);
        const indices: number[] = [];
        const picked: RawNode[] = [];
        kids.forEach((c, k) => {
          if (targetSet.has(c.id as string)) {
            indices.push(k);
            picked.push(c);
          }
        });
        if (picked.length !== op.nodeIds.length) {
          return err(i, 'nodeIds', `all nodeIds must be direct children of "${String(parent.id)}"`);
        }
        for (let k = indices.length - 1; k >= 0; k--) kids.splice(indices[k], 1);
        const shell = { ...(structuredClone(rawOp(i, 'container')) as RawNode), children: picked };
        // The wrapper's own fields come from the op; its children keep their own origin.
        fieldsFromOp(shell, Object.fromEntries(Object.keys(shell).filter((k) => k !== 'children').map((k) => [k, true])), ['ops', i, 'container']);
        kids.splice(indices[0], 0, shell);
        break;
      }
      case 'add_edge': {
        const edge = structuredClone(rawOp(i, 'edge')) as RawEdge;
        if (typeof edge.id !== 'string') edge.id = freshEdgeId();
        fromOp(edge, ['ops', i, 'edge']);
        edgeKey.set(edge, edge.id as string);
        edges.push(edge);
        break;
      }
      case 'update_edge': {
        const e = edges.find((x) => isRecord(x) && edgeIdOf(x) === op.id);
        if (!e) {
          const s = suggest(op.id, edges.map(edgeIdOf));
          return err(i, 'id', `edge "${op.id}" not found`, s ? `did you mean "${s}"?` : undefined);
        }
        if ('id' in op.patch) return err(i, 'patch', 'update_edge cannot change "id"', 'remove the edge and add a new one');
        applyFieldPatch(e, op.patch);
        fieldsFromOp(e, op.patch, ['ops', i, 'patch']);
        break;
      }
      case 'remove_edge': {
        const k = edges.findIndex((x) => isRecord(x) && edgeIdOf(x) === op.id);
        if (k < 0) {
          const s = suggest(op.id, edges.map(edgeIdOf));
          return err(i, 'id', `edge "${op.id}" not found`, s ? `did you mean "${s}"?` : undefined);
        }
        edges.splice(k, 1);
        break;
      }
      case 'set_legend': {
        next.legend = structuredClone(op.legend);
        if (typeof next.legend === 'object' && next.legend !== null) fromOp(next.legend, ['ops', i, 'legend']);
        break;
      }
    }
  });

  if (diagnostics.length > 0) return fail(diagnostics);

  if (next.edges !== undefined || edges.length > 0) {
    if (touchesEdges) {
      for (const e of edges) if (isRecord(e) && typeof e.id !== 'string') e.id = edgeIdOf(e);
    }
    next.edges = edges;
  }

  const validated = validateFigureSpec(next, { library: opts?.library });
  if (!validated.validation.valid || !validated.spec) {
    /** The op that wrote the value at `path` of the patched spec, as a path in the patch. */
    const opPath = (path: JsonPath): JsonPath | undefined => {
      let cur: unknown = next;
      let found: JsonPath | undefined;
      for (let k = 0; k < path.length; k++) {
        if (typeof cur !== 'object' || cur === null) break;
        const field = fieldOrigin.get(cur)?.get(String(path[k]));
        if (field) found = [...field, ...path.slice(k + 1)];
        cur = (cur as Record<string | number, unknown>)[path[k]];
        const obj = typeof cur === 'object' && cur !== null ? objectOrigin.get(cur) : undefined;
        if (obj) found = [...obj, ...path.slice(k + 1)];
      }
      return found;
    };
    const mapped = validated.validation.diagnostics.map((d) => {
      const p = d.location ? undefined : opPath(d.path);
      return p ? { ...d, path: p, context: [d.context, `patched spec at ${formatPath(d.path)}`].filter(Boolean).join(', ') } : d;
    });
    const located = withLocations(mapped, opts?.patchLocations)
      .map((d, k) => ({ d, k }))
      .sort((x, y) => (x.d.location?.line ?? Infinity) - (y.d.location?.line ?? Infinity) || (x.d.location?.column ?? 0) - (y.d.location?.column ?? 0) || x.k - y.k)
      .map((x) => x.d);
    const errors = located.filter((d) => d.severity === 'error');
    return { ok: false, errors: errors.map(formatDiagnostic), diagnostics: located };
  }
  return { ok: true, spec: validated.spec, source: next, warnings: validated.validation.warnings };
}
