import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  type Diagnostic,
  compileFigureSpec,
  editDistance,
  formatPath,
  loadSpecFile,
  parseSourceText,
  suggest,
  validateFigureSpec,
} from '../src/index.js';

/** Validates JSON text the way the CLI does: positions indexed, problems formatted with file:line:col. */
function check(text: string, file = 'spec.json') {
  const parsed = parseSourceText(text, { file });
  return validateFigureSpec(parsed.value, { locations: parsed.locations, sourceDiagnostics: [...parsed.errors, ...parsed.warnings] }).validation;
}

function byCode(diags: Diagnostic[], code: string): Diagnostic[] {
  return diags.filter((d) => d.code === code);
}

const MISTAKES = `{
  "version": "1.0",
  "meta": { "claim": "probe", "pallete": "semantic" },
  "edge": [],
  "root": {
    "id": "main", "kind": "row",
    "children": [
      { "id": "a", "kind": "modul", "label": "A" },
      { "id": "blk", "kind": "col", "children": [
        { "id": "mha", "kind": "module", "label": "MHA", "role": "trainble", "sublable": "x", "width": 3 },
        { "kind": "io", "label": "no id" }
      ]}
    ]
  },
  "edges": [ { "from": "a", "to": "mah" } ]
}`;

describe('FigureSpec diagnostics', () => {
  it('reports every problem at once, in source order, with path, line, column and a suggestion', () => {
    const v = check(MISTAKES);
    expect(v.valid).toBe(false);
    expect(v.errors).toEqual([
      'spec.json:3:31: meta.pallete: unknown field "pallete"; did you mean "palette"?',
      'spec.json:4:3: edge: unknown field "edge"; did you mean "edges"?',
      'spec.json:8:28: root.children[0].kind [modul "a"]: unknown kind "modul"; did you mean "module"?',
      'spec.json:10:66: root.children[1].children[0].role [module "mha"]: invalid role "trainble"; did you mean "trainable"?',
      'spec.json:10:78: root.children[1].children[0].sublable [module "mha"]: unknown field "sublable" on module; did you mean "sublabel"?',
      'spec.json:10:95: root.children[1].children[0].width [module "mha"]: "width" is a coordinate; FigureSpec is coordinate-free: place nodes with containers (row, col, grid, panel, stack) and relations (edges); the compiler computes every position and size',
      'spec.json:11:9: root.children[1].children[1].id [io without id]: missing required field "id"; expected string',
      'spec.json:15:35: edges[0].to [edge a → mah]: dangling edge: "edge_0" ends at unknown node "mah"; did you mean "mha"?',
    ]);
  });

  it('gives the coordinate-free explanation only for real coordinate keys', () => {
    const v = check(MISTAKES);
    const coord = byCode(v.diagnostics, 'coordinate_key');
    expect(coord.map((d) => formatPath(d.path))).toEqual(['root.children[1].children[0].width']);
    for (const d of byCode(v.diagnostics, 'unknown_field')) expect(d.hint ?? '').not.toContain('coordinate-free');
  });

  it('structures diagnostics for tools: path segments, location, code, hint', () => {
    const d = check(MISTAKES).diagnostics.find((x) => x.code === 'invalid_value')!;
    expect(d.path).toEqual(['root', 'children', 1, 'children', 0, 'role']);
    expect(d.location).toEqual({ file: 'spec.json', line: 10, column: 66 });
    expect(d.hint).toBe('did you mean "trainable"?');
    expect(d.context).toBe('module "mha"');
  });

  it('lists allowed fields when nothing is close, and allowed kinds when the kind is missing', () => {
    const v = check(
      JSON.stringify({ meta: { claim: 'c' }, root: { id: 'r', kind: 'row', children: [{ id: 'a', kind: 'op', symbol: '+', zzzzzz: 1 }, { id: 'b', label: 'x' }] } }),
    );
    const unknown = byCode(v.diagnostics, 'unknown_field')[0];
    expect(unknown.hint).toBe('allowed fields: id, role, icon, detailLevel, provenance, hidden, peer, onAxis, kind, symbol, label, shape, class');
    const missingKind = byCode(v.diagnostics, 'missing_kind')[0];
    expect(missingKind.message).toBe('missing "kind"');
    expect(missingKind.hint).toContain('expected one of: module, io, op');
  });

  it('reports an error deep in the tree at its own path instead of "Invalid input" at the root', () => {
    const deep = {
      meta: { claim: 'c' },
      root: { id: 'r', kind: 'panel', children: [{ id: 'p', kind: 'row', children: [{ id: 'q', kind: 'col', children: [{ id: 'x', kind: 'tensor', label: 'T', shape: 'cube' }] }] }] },
    };
    const v = validateFigureSpec(deep).validation;
    expect(v.errors).toEqual([
      'root.children[0].children[0].children[0].shape [tensor "x"]: invalid shape "cube"; expected one of: patches, tokens, slices',
    ]);
  });

  it('rejects fields that exist only on other container kinds, with a clear message', () => {
    const v = validateFigureSpec({
      meta: { claim: 'c' },
      root: { id: 'r', kind: 'row', layout: 'grid', icon: 'eye', children: [{ id: 'a', kind: 'module', label: 'A' }] },
    }).validation;
    expect(v.errors).toContain('root.layout [row "r"]: unknown field "layout" on row; allowed fields: id, role, detailLevel, provenance, hidden, peer, onAxis, title, subtitle, titleAlign, badge, stepTag, gap, align, frame, repeat, kind, divider, children, class');
    expect(v.errors.some((e) => e.startsWith('root.icon [row "r"]: unknown field "icon" on row'))).toBe(true);
  });

  it('reports JSON syntax errors with their position, and accepts comments and trailing commas', () => {
    const bad = check('{\n  "meta": { "claim": "x" },\n  "root": { "id": "a" "kind": "module" }\n}');
    expect(bad.valid).toBe(false);
    expect(bad.errors[0]).toBe('spec.json:3:23: <spec>: JSON syntax error: expected ","');

    const jsonc = check(`{
      // a comment
      "meta": { "claim": "x", },
      "root": { "id": "a", "kind": "module", "label": "A", /* inline */ },
    }`);
    expect(jsonc.errors).toEqual([]);
    expect(jsonc.valid).toBe(true);
  });

  it('warns about duplicate keys (the last one wins)', () => {
    const v = check('{ "meta": { "claim": "x" }, "root": { "id": "a", "kind": "module", "label": "A", "label": "B" } }');
    expect(v.valid).toBe(true);
    expect(v.warnings[0]).toBe('spec.json:1:82: root.label: duplicate key "label"; the last one wins');
  });

  it('finds duplicate ids and self-loops with the first use named', () => {
    const v = validateFigureSpec({
      meta: { claim: 'c' },
      root: { id: 'r', kind: 'row', children: [{ id: 'a', kind: 'module', label: 'A' }, { id: 'a', kind: 'module', label: 'B' }] },
      edges: [{ from: 'a', to: 'a' }],
    }).validation;
    expect(v.errors).toContain('root.children[1].id [module "a"]: duplicate node id "a"; first used at root.children[0]');
    expect(v.errors).toContain('edges[0].to [edge a → a]: edge "edge_0" is a self-loop on "a"');
  });

  it('carries diagnostics through compileFigureSpec and the CLI loader', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'a2f-diag-'));
    const file = path.join(dir, 'spec.json');
    fs.writeFileSync(file, MISTAKES);
    const loaded = loadSpecFile(file);
    const compiled = compileFigureSpec(loaded.raw, { source: { locations: loaded.locations } });
    expect(compiled.ok).toBe(false);
    if (!compiled.ok) {
      expect(compiled.validation.errors).toHaveLength(8);
      expect(compiled.validation.diagnostics.every((d) => d.location?.file === loaded.displayPath)).toBe(true);
    }
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('suggests with a typo-sized edit distance (transpositions count once)', () => {
    expect(editDistance('sublable', 'sublabel')).toBe(1);
    expect(editDistance('pallete', 'palette')).toBe(2);
    expect(suggest('trainble', ['trainable', 'frozen'])).toBe('trainable');
    expect(suggest('stop', ['stopgrad', 'residual'])).toBe('stopgrad');
    expect(suggest('banana', ['module', 'io'])).toBeUndefined();
  });

  it('suggests a candidate the input starts with, or one holding it after a separator', () => {
    expect(suggest('decoder', ['dec', 'enc', 'x0'])).toBe('dec');
    expect(suggest('mlp', ['b1.mlp', 'b1.attn'])).toBe('b1.mlp');
    // Equally close candidates are not guessed between, and a word inside another is no match.
    expect(suggest('mlp', ['b1.mlp', 'b2.mlp'])).toBeUndefined();
    expect(suggest('arrow', ['narrowing', 'col'])).toBeUndefined();
  });

  it('does not report edges into a component instance that failed to expand', () => {
    const v = check(`{
  "meta": { "claim": "c" },
  "components": { "block": { "node": { "id": "s", "kind": "stack", "children": [
    { "id": "attn", "kind": "module", "label": "Attention" }, { "id": "mlp", "kind": "module", "label": "MLP" } ] } } },
  "root": { "id": "r", "kind": "row", "children": [
    { "use": "block", "id": "b1" },
    { "use": "blok", "id": "bL" } ] },
  "edges": [ { "from": "b1.mlp", "to": "bL.attn" }, { "from": "bL.mlp", "to": "b1.attn" }, { "from": "b1.mlp", "to": "nowhere" } ]
}`);
    expect(v.errors).toEqual([
      'spec.json:7:14: root.children[1].use: unknown component "blok"; did you mean "block"?',
      'spec.json:8:118: edges[2].to [edge b1.mlp → nowhere]: dangling edge: "edge_2" ends at unknown node "nowhere"',
    ]);
  });
});
