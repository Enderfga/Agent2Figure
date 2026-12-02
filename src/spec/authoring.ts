import { z } from 'zod';
import {
  DetailLevelSchema,
  EdgeSpecSchema,
  FigureSpecSchema,
  LeafNodeSchema,
  ProvenanceSchema,
  SemanticRoleSchema,
  containerSchemas,
} from './schema.js';

/**
 * The FigureSpec language as written, before expandFigureSpec: every node and edge may name
 * styles in `class`, a node may be a component instance (`use`), and the document may define
 * `styles`, `components` and a `$schema` for editors. This is what `a2f schema` exports for IDE
 * autocomplete and what patch operations accept; the compiler validates the expanded tree against
 * FigureSpecSchema.
 */

const NAME_RE = /^[A-Za-z][A-Za-z0-9_.-]*$/;

export const ClassRefSchema = z
  .union([z.string().min(1), z.array(z.string().min(1)).min(1)])
  .describe('Style name(s) from `styles` whose fields this node or edge takes (fields written here win; later names win over earlier ones)');

const classField = { class: ClassRefSchema.optional() };

export const UseNodeSchema = z
  .object({
    id: z
      .string()
      .regex(NAME_RE, 'Node id must start with a letter and use [A-Za-z0-9_.-]')
      .describe('Instance id: the component root takes it, other nodes of the component become "<id>.<their id>"'),
    use: z.string().min(1).describe('Name of the component to instantiate'),
    with: z.record(z.string(), z.unknown()).optional().describe('Arguments for the component parameters'),
    class: ClassRefSchema.optional(),
    role: SemanticRoleSchema.optional(),
    detailLevel: DetailLevelSchema.optional(),
    provenance: ProvenanceSchema.optional(),
  })
  .strict()
  .describe('A component instance');

type KindOptions = [z.ZodObject, ...z.ZodObject[]];

export const AuthoringNodeSchema: z.ZodType = z.lazy(() =>
  z.union([
    z.discriminatedUnion('kind', [
      ...LeafNodeSchema.options.map((o) => o.extend(classField)),
      ...containerSchemas(AuthoringNodeSchema, classField),
    ] as unknown as KindOptions),
    UseNodeSchema,
  ]),
);

/** A container without its children (wrap_nodes supplies them). */
export const AuthoringContainerShellSchema = z.discriminatedUnion(
  'kind',
  (containerSchemas(AuthoringNodeSchema, classField) as readonly z.ZodObject[]).map((o) => o.omit({ children: true })) as unknown as KindOptions,
);

export const AuthoringEdgeSchema = EdgeSpecSchema.extend(classField);

export const StyleSchema = z
  .record(z.string(), z.unknown())
  .describe('Named bundle of node or edge fields (like \\tikzset), applied through `class`');

export const ComponentSchema = z
  .object({
    description: z.string().optional(),
    params: z
      .union([z.array(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/)), z.record(z.string(), z.unknown())])
      .optional()
      .describe('Parameter names (all required), or an object of defaults (null = required); use them as {{name}} in the template'),
    node: z.record(z.string(), z.unknown()).describe('The subtree; its root takes the instance id'),
    edges: z
      .array(z.record(z.string(), z.unknown()))
      .optional()
      .describe('Edges inside the component; endpoints name template ids and are prefixed per instance'),
  })
  .strict()
  .describe('A parameterized subtree (like \\newcommand), instantiated with {"use": name, "id": ..., "with": {...}}');

export const FigureSourceSchema = FigureSpecSchema.extend({
  $schema: z.string().optional().describe('JSON Schema for editors, e.g. the file written by `a2f schema`'),
  styles: z.record(z.string().regex(NAME_RE), StyleSchema).optional(),
  components: z.record(z.string().regex(NAME_RE), ComponentSchema).optional(),
  root: AuthoringNodeSchema,
  edges: z.array(AuthoringEdgeSchema).default([]),
});
