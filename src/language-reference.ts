import { DEFAULT_MIN_FONT_PT, DEFAULT_TARGET_WIDTH_MM } from './compiler/figure-theme.js';
import { PALETTES, VENUE_PRESETS } from './compiler/palettes.js';
import { buildChartSpecJsonSchema } from './spec/chart-schema.js';
import { suggest } from './spec/errors.js';
import { buildFigurePatchJsonSchema, buildFigureSpecJsonSchema } from './spec/json-schema.js';
import { type FieldInfo, KIND_DOCS, explainKind, kindFields, nodeKinds } from './spec/reference.js';
import { FIGURESPEC_GUIDE } from './workflow/prompts.js';

export interface LanguageReference {
  figureSpec: Record<string, unknown>;
  figurePatch: Record<string, unknown>;
  venues: Array<{ name: string; label: string; targetWidthMm: number; minFontPt: number }>;
  palettes: Array<{ name: string; description: string }>;
  rules: string[];
}

function venues(): LanguageReference['venues'] {
  return Object.values(VENUE_PRESETS).map((v) => ({ name: v.name, label: v.label, targetWidthMm: v.targetWidthMm, minFontPt: v.minFontPt }));
}

function palettes(): LanguageReference['palettes'] {
  return Object.values(PALETTES).map((p) => ({ name: p.name, description: p.description }));
}

function rules(): string[] {
  return [
    'Declare structure, never coordinates: containers (panel, row, col, grid, stack) hold leaf nodes; the compiler measures text and places everything.',
    'Node ids start with a letter and are unique; edges connect node ids (leaves or containers) with from/to. An edge may not join a node to a container that holds it.',
    `Printed width: --width-mm, then --venue on the command line, then meta.targetWidthMm, then meta.venue, then a2f.config.json, then ${DEFAULT_TARGET_WIDTH_MM} mm. Minimum font: the command-line venue, then constraints.minFontPt, then meta.venue, then a2f.config.json, then ${DEFAULT_MIN_FONT_PT} pt.`,
    'Palette: --palette, then meta.palette, then a2f.config.json, then showlab; the config file\'s customPalette colours apply only while its own palette is in effect.',
    'detailLevel L1/L2/L3: the cold-read preview drops L3 nodes (with their children) and secondary text (sublabels, module lines, container subtitles, edge labels, note items) unless the node or edge is L1; the flow through a dropped node is kept as a plain arrow.',
    'kind "asset" nodes need an image: a src path, or a prompt resolved with --resolve-assets and OPENAI_API_KEY or GEMINI_API_KEY. Unresolved assets render as placeholders and fail --strict.',
    'Edit an existing spec with typed patch operations (figurePatch) rather than rewriting it.',
    'Reuse: "styles" are named field bundles a node or edge takes with "class"; "components" are parameterized subtrees instantiated with {"use": name, "id": ..., "with": {...}}, their nodes named "<id>.<child id>".',
    'meta.direction "TB" gives the figure a vertical main axis: a root row (or grid) is transposed, rows becoming columns; a root col is laid out as written.',
    'Drawings the node kinds cannot express: kind "symbol" inlines a local SVG file (sanitized, aspect ratio kept).',
    'Math: write TeX as $...$ in any label; in JSON every TeX backslash is written twice ("$\\\\beta$").',
  ];
}

/** Where the node schema lives when a document leaves it out (the patch part, the full reference). */
const NODE_SCHEMA_POINTER =
  'A FigureSpec node. Its schema is $defs.LayoutNode of the FigureSpec schema (figure_schema part "spec", `a2f schema`); one kind\'s fields: part "kind:<name>" (`a2f explain <kind>`).';

/**
 * The FigurePatch schema with the node schema replaced by a pointer to the FigureSpec schema, which
 * holds the same definition: an agent reading both does not read the node kinds twice.
 */
export function figurePatchSchemaWithoutNodes(): Record<string, unknown> {
  const schema = buildFigurePatchJsonSchema();
  const defs = schema.$defs as Record<string, unknown> | undefined;
  if (defs && 'LayoutNode' in defs) schema.$defs = { ...defs, LayoutNode: { type: 'object', description: NODE_SCHEMA_POINTER } };
  return schema;
}

/** Everything an agent needs to author a valid FigureSpec and patch it, in one JSON object. */
export function languageReference(): LanguageReference {
  return {
    figureSpec: buildFigureSpecJsonSchema(),
    figurePatch: figurePatchSchemaWithoutNodes(),
    venues: venues(),
    palettes: palettes(),
    rules: rules(),
  };
}

/** The parts `figure_schema` serves, each small enough for one tool result. */
export const LANGUAGE_PARTS: Record<string, string> = {
  guide: 'Authoring rules, venues, palettes, and the compact FigureSpec language: every field of every node kind (default)',
  spec: 'JSON Schema of FigureSpec (draft 2020-12), with a description on every field',
  patch: 'JSON Schema of FigurePatch, the typed edit operations of figure_patch (node schemas point to part "spec")',
  'kind:<name>': 'One node kind: what it is for and its fields with types, defaults and descriptions (a2f explain)',
  chart: 'JSON Schema of ChartSpec, the data charts of figure_chart (a2f schema --chart)',
};

export interface LanguageGuide {
  parts: Record<string, string>;
  rules: string[];
  venues: LanguageReference['venues'];
  palettes: LanguageReference['palettes'];
  /** Node kinds, containers first; `language` says what each is for and lists its fields. */
  kinds: string[];
  /** The FigureSpec language in the planner's compact notation, generated from the schema. */
  language: string;
}

/** The default part: rules, venues, palettes, kinds and the compact language (about 3k tokens). */
export function languageGuide(): LanguageGuide {
  return {
    parts: LANGUAGE_PARTS,
    rules: rules(),
    venues: venues(),
    palettes: palettes(),
    kinds: nodeKinds(),
    language: FIGURESPEC_GUIDE,
  };
}

export interface KindReference {
  kind: string;
  description: string;
  fields: FieldInfo[];
  /** The same table as `a2f explain <kind>` prints. */
  text: string;
}

/** Thrown for a part or kind name that does not exist; the message lists the valid ones. */
export class UnknownPartError extends Error {}

/** One part of the language reference: "guide" (default), "spec", "patch", "chart" or "kind:<name>". */
export function languageReferencePart(part = 'guide'): unknown {
  if (part === 'guide') return languageGuide();
  if (part === 'spec') return buildFigureSpecJsonSchema();
  if (part === 'patch') return figurePatchSchemaWithoutNodes();
  if (part === 'chart') return buildChartSpecJsonSchema();
  const kindMatch = part.match(/^kind:(.*)$/);
  if (kindMatch) {
    const kind = kindMatch[1].trim();
    const fields = kindFields(kind);
    if (!fields) {
      const s = suggest(kind, nodeKinds());
      throw new UnknownPartError(`unknown node kind "${kind}"${s ? `; did you mean "${s}"?` : ''} (kinds: ${nodeKinds().join(', ')})`);
    }
    return { kind, description: KIND_DOCS[kind] ?? '', fields, text: explainKind(kind)! } satisfies KindReference;
  }
  const names = Object.keys(LANGUAGE_PARTS).filter((p) => !p.includes('<'));
  const s = suggest(part, names);
  throw new UnknownPartError(`unknown part "${part}"${s ? `; did you mean "${s}"?` : ''} (choose ${[...names, 'kind:<name>'].join(', ')})`);
}
