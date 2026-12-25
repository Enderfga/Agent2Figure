import { z } from 'zod';
import { AuthoringNodeSchema, FigureSourceSchema } from './authoring.js';
import { FigurePatchSchema } from './patch.js';
import { FIELD_DOCS, KIND_DOCS } from './reference.js';
import { COMPILER_VERSION } from './embed.js';
import { EDGE_STYLE_FORBIDDEN, NODE_STYLE_FORBIDDEN } from './expand.js';
import { ProvenanceSchema } from './schema.js';

/**
 * JSON Schema (draft 2020-12) for FigureSpec and FigurePatch, generated from the zod schemas (the
 * single source of truth) with zod's own `toJSONSchema`: every node kind with its own fields and
 * `additionalProperties: false`, recursion through `$defs.LayoutNode`, enum values, bounds and
 * defaults, and a description on every field. Point a spec's `"$schema"` at the written file for
 * editor autocomplete and inline errors.
 */

type Json = Record<string, unknown>;

function isRecord(v: unknown): v is Json {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function describeProps(schema: unknown, scope: string, shared: boolean): void {
  if (!isRecord(schema) || !isRecord(schema.properties)) return;
  for (const [name, prop] of Object.entries(schema.properties)) {
    if (!isRecord(prop) || typeof prop.description === 'string') continue;
    const doc = FIELD_DOCS[`${scope}.${name}`] ?? (shared ? FIELD_DOCS[`*.${name}`] : undefined);
    if (doc) prop.description = doc;
  }
}

/** Walks a generated schema and adds the reference descriptions to node, edge and meta fields. */
function addDescriptions(node: unknown, parentKey?: string): void {
  if (Array.isArray(node)) {
    for (const x of node) addDescriptions(x, parentKey);
    return;
  }
  if (!isRecord(node)) return;
  const props = isRecord(node.properties) ? node.properties : undefined;
  const kind = props && isRecord(props.kind) && typeof props.kind.const === 'string' ? props.kind.const : undefined;
  if (kind) {
    describeProps(node, kind, true);
    if (typeof node.description !== 'string' && KIND_DOCS[kind]) node.description = KIND_DOCS[kind];
  } else if (props && 'from' in props && 'to' in props) {
    describeProps(node, 'edge', false);
  } else if (props && 'claim' in props && 'palette' in props) {
    describeProps(node, 'meta', false);
  } else if (props && 'minFontPt' in props) {
    describeProps(node, 'constraints', false);
  } else if (props && 'meta' in props && 'root' in props) {
    describeProps(node, 'top', false);
  } else if (props && 'label' in props && 'edgeKind' in props) {
    describeProps(node, 'legend', false);
  }
  for (const [k, v] of Object.entries(node)) addDescriptions(v, k);
}

/**
 * The metadata zod reads while generating: the global registry (where `.describe()` texts live),
 * with the recursive node schema and the shared provenance named so they land in `$defs`.
 */
const naming = Object.create(z.globalRegistry, {
  get: {
    value: (schema: z.core.$ZodType) =>
      schema === AuthoringNodeSchema
        ? { ...z.globalRegistry.get(schema), id: 'LayoutNode' }
        : // Written once: every node and edge takes it
          schema === ProvenanceSchema
          ? { ...z.globalRegistry.get(schema), id: 'Provenance' }
          : z.globalRegistry.get(schema),
  },
}) as typeof z.globalRegistry;

/**
 * A node or edge with `class` may take required fields from its styles (an equation's `lines`,
 * a module's `label`), so those are required only when `class` is absent: `required` keeps the
 * fields no style can give, and `anyOf` asks for the others or for `class`.
 */
function relaxClassFields(node: unknown): void {
  if (Array.isArray(node)) {
    for (const x of node) relaxClassFields(x);
    return;
  }
  if (!isRecord(node)) return;
  if (isRecord(node.properties) && 'class' in node.properties && Array.isArray(node.required)) {
    const fixed = node.required.filter((k) => NODE_STYLE_FORBIDDEN.has(String(k)) || EDGE_STYLE_FORBIDDEN.has(String(k)));
    const fromClass = node.required.filter((k) => !fixed.includes(k));
    if (fromClass.length > 0) {
      node.required = fixed;
      node.anyOf = [{ required: fromClass }, { required: ['class'] }];
    }
  }
  for (const v of Object.values(node)) relaxClassFields(v);
}

function generate(schema: z.ZodType, title: string, description: string): Json {
  // `input`: what an author writes, so fields with defaults are optional.
  const generated = z.toJSONSchema(schema, { io: 'input', unrepresentable: 'any', metadata: naming }) as Json;
  addDescriptions(generated);
  relaxClassFields(generated);
  const { $schema, ...rest } = generated;
  return { $schema, title, description, ...rest };
}

/** JSON Schema of a FigureSpec as written: styles, components, `use` and `class` included. */
export function buildFigureSpecJsonSchema(): Json {
  return generate(
    FigureSourceSchema,
    `Agent2Figure FigureSpec 1.0 (compiler ${COMPILER_VERSION})`,
    'Coordinate-free scientific figure specification. Positions and sizes are never written: containers, edges and relations are compiled into geometry.',
  );
}

/** JSON Schema of a FigurePatch file (`a2f patch`). */
export function buildFigurePatchJsonSchema(): Json {
  return generate(
    FigurePatchSchema,
    'Agent2Figure FigurePatch',
    'Typed edits applied to a FigureSpec with `a2f patch`; the patched spec is validated and recompiled.',
  );
}
