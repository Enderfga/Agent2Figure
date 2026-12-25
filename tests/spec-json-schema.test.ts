import fs from 'node:fs';
import path from 'node:path';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { describe, expect, it } from 'vitest';
import { buildFigurePatchJsonSchema, buildFigureSpecJsonSchema, validateFigureSpec } from '../src/index.js';

const ROOT = path.resolve(import.meta.dirname, '..');
const ajv = new Ajv2020({ allErrors: true, strict: false });
const validateSpec = ajv.compile(buildFigureSpecJsonSchema());
const validatePatch = ajv.compile(buildFigurePatchJsonSchema());

function specs(): [string, unknown][] {
  const out: [string, unknown][] = [];
  for (const dir of ['examples', 'tests/fixtures']) {
    for (const f of fs.readdirSync(path.join(ROOT, dir)).sort()) {
      if (!f.endsWith('.json')) continue;
      const raw = JSON.parse(fs.readFileSync(path.join(ROOT, dir, f), 'utf-8')) as Record<string, unknown>;
      if ('root' in raw) out.push([`${dir}/${f}`, raw]);
    }
  }
  return out;
}

describe('JSON Schema generated from the compiler schema', () => {
  it('accepts every example and fixture the compiler accepts', () => {
    for (const [name, raw] of specs()) {
      expect(validateFigureSpec(raw).validation.valid, name).toBe(true);
      expect(validateSpec(raw), `${name}: ${JSON.stringify(validateSpec.errors?.slice(0, 2))}`).toBe(true);
    }
  });

  it('rejects what the compiler rejects: misspelled kinds, fields and values, coordinates', () => {
    const base = () => ({ meta: { claim: 'c' }, root: { id: 'a', kind: 'module', label: 'A' } as Record<string, unknown> });
    const cases: [string, (s: ReturnType<typeof base>) => void][] = [
      ['kind', (s) => (s.root.kind = 'modul')],
      ['field', (s) => (s.root.sublable = 'x')],
      ['enum', (s) => (s.root.role = 'trainble')],
      ['coordinate', (s) => (s.root.x = 10)],
      ['hex color', (s) => ((s.meta as Record<string, unknown>).customPalette = { primary: '#12345' })],
      ['container field on a leaf', (s) => (s.root.columns = 2)],
      ['row with a layout', (s) => Object.assign(s.root, { kind: 'row', layout: 'grid', children: [{ id: 'b', kind: 'io', label: 'B' }], label: undefined })],
    ];
    for (const [what, mutate] of cases) {
      const s = base();
      mutate(s);
      const clean = JSON.parse(JSON.stringify(s));
      expect(validateFigureSpec(clean).validation.valid, what).toBe(false);
      expect(validateSpec(clean), what).toBe(false);
    }
  });

  it('describes the authoring language: $schema, styles, components, use and class', () => {
    const spec = {
      $schema: './figurespec.schema.json',
      meta: { claim: 'c' },
      styles: { hot: { role: 'trainable' }, skip: { kind: 'residual' } },
      components: { blk: { params: ['t'], node: { id: 'b', kind: 'module', label: '{{t}}' } } },
      root: { id: 'r', kind: 'row', children: [{ use: 'blk', id: 'one', with: { t: 'One' } }, { id: 'x', kind: 'io', label: 'X', class: 'hot' }] },
      edges: [{ from: 'x', to: 'one', class: 'skip' }],
    };
    expect(validateSpec(spec), JSON.stringify(validateSpec.errors?.slice(0, 3))).toBe(true);
    expect(validateFigureSpec(spec).validation.valid).toBe(true);
    expect(validateSpec({ ...spec, root: { use: 'blk', id: 'one', kind: 'module' } })).toBe(false);
  });

  it('documents every field and marks defaulted fields optional', () => {
    const schema = buildFigureSpecJsonSchema() as { $schema: string; $defs: Record<string, unknown>; required: string[]; properties: Record<string, unknown> };
    expect(schema.$schema).toBe('https://json-schema.org/draft/2020-12/schema');
    const text = JSON.stringify(schema);
    expect(text).toContain('"description":"Port side on the source (auto picks by geometry)"');
    expect(text).toContain('"description":"Escape hatch: an SVG file inlined as sanitized vector art, aspect ratio kept"');
    expect(schema.required).toEqual(['meta', 'root']);
    // the node tree recurses through one named definition
    expect(Object.keys(schema.$defs)).toEqual(['LayoutNode', 'Provenance']);
    expect(schema.properties.root).toMatchObject({ $ref: '#/$defs/LayoutNode' });
  });

  it('describes patch files', () => {
    expect(validatePatch({ ops: [{ op: 'update_node', id: 'x', patch: { label: 'y' } }] })).toBe(true);
    expect(validatePatch({ ops: [{ op: 'replace_node', id: 'x', node: { kind: 'io', label: 'y' } }] })).toBe(true);
    expect(validatePatch({ ops: [{ op: 'update_nod', id: 'x' }] })).toBe(false);
    expect(validatePatch({ ops: [{ op: 'update_meta', patch: { pallete: 'x' } }] })).toBe(false);
  });
});

describe('fields a class can supply', () => {
  it('are required only when the node has no class', () => {
    const withClass = {
      meta: { claim: 'Class supplies a required field.' },
      styles: { eq: { lines: ['E = mc^2'] }, named: { label: 'Named by its style' } },
      root: {
        id: 'main',
        kind: 'row',
        children: [
          { id: 'e1', kind: 'equation', class: 'eq' },
          { id: 'm', kind: 'module', class: 'named' },
        ],
      },
      edges: [{ from: 'm', to: 'e1' }],
    };
    expect(validateFigureSpec(withClass).validation.valid).toBe(true);
    expect(validateSpec(withClass), JSON.stringify(validateSpec.errors?.slice(0, 2))).toBe(true);
    const noClass = { meta: { claim: 'c' }, root: { id: 'm', kind: 'module' } };
    expect(validateSpec(noClass)).toBe(false);
    // id and kind can never come from a style.
    expect(validateSpec({ meta: { claim: 'c' }, styles: { s: { label: 'L' } }, root: { kind: 'module', class: 's' } })).toBe(false);
  });
});
