import { describe, expect, it } from 'vitest';
import { applyFigurePatch, parseSourceText } from '../src/index.js';
import { rewriteJsonText } from '../src/spec/jsonc-write.js';

const BASE = {
  meta: { claim: 'chain with a skip' },
  root: {
    id: 'r',
    kind: 'row',
    children: ['a', 'b', 'c', 'd'].map((id) => ({ id, kind: 'module', label: id.toUpperCase() })),
  },
  edges: [
    { from: 'a', to: 'b' },
    { from: 'b', to: 'c' },
    { from: 'c', to: 'd' },
    { from: 'a', to: 'd', kind: 'residual' },
  ],
};

function edgesOf(result: ReturnType<typeof applyFigurePatch>): string[] {
  if (!result.ok) throw new Error(result.errors.join('\n'));
  return (result.source.edges as { id?: string; from: string; to: string }[]).map((e) => `${e.id}:${e.from}->${e.to}`);
}

describe('patch errors', () => {
  it('a problem in a value an op wrote is reported at the op, at its line in the patch file', () => {
    const text = `{ "ops": [
  { "op": "update_node", "id": "a",
    "patch": { "lable": "x", "role": "trainble" } },
  { "op": "update_edge", "id": "edge_0", "patch": { "kind": "cnd" } }
] }`;
    const parsed = parseSourceText(text, { file: 'p.json' });
    const r = applyFigurePatch(BASE, parsed.value, { patchLocations: parsed.locations });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.errors).toEqual([
      'p.json:3:16: ops[0].patch.lable [module "a", patched spec at root.children[0].lable]: unknown field "lable" on module; did you mean "label"?',
      'p.json:3:38: ops[0].patch.role [module "a", patched spec at root.children[0].role]: invalid role "trainble"; did you mean "trainable"?',
      'p.json:4:61: ops[1].patch.kind [edge "edge_0" a → b, patched spec at edges[0].kind]: invalid kind "cnd"; did you mean "cond"?',
    ]);
  });

  it('a problem a wrapped container causes is reported at the op that added it', () => {
    const text = '{ "ops": [ { "op": "wrap_nodes", "nodeIds": ["b", "c"], "container": { "id": "a", "kind": "panel" } } ] }';
    const parsed = parseSourceText(text, { file: 'p.json' });
    const r = applyFigurePatch(BASE, parsed.value, { patchLocations: parsed.locations });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors[0]).toMatch(/^p\.json:1:\d+: ops\[0\]\.container\.id .*duplicate node id "a"/);
  });
});

describe('patch semantics', () => {
  it('addresses unnamed edges by their index before the patch, for every op of the patch', () => {
    const r = applyFigurePatch(BASE, {
      ops: [
        { op: 'remove_edge', id: 'edge_1' },
        { op: 'remove_edge', id: 'edge_2' },
      ],
    });
    // b->c and c->d go; the residual a->d (edge_3) stays.
    expect(edgesOf(r)).toEqual(['edge_0:a->b', 'edge_3:a->d']);
  });

  it('writes the stable ids into the result so the next patch addresses the same edges', () => {
    const first = applyFigurePatch(BASE, { ops: [{ op: 'remove_edge', id: 'edge_0' }] });
    expect(edgesOf(first)).toEqual(['edge_1:b->c', 'edge_2:c->d', 'edge_3:a->d']);
    const second = applyFigurePatch(first.ok ? first.source : {}, { ops: [{ op: 'update_edge', id: 'edge_3', patch: { label: 'skip' } }] });
    expect(second.ok && (second.source.edges as { id: string; label?: string }[]).find((e) => e.id === 'edge_3')?.label).toBe('skip');
  });

  it('leaves edges without ids alone when the patch does not touch edges', () => {
    const r = applyFigurePatch(BASE, { ops: [{ op: 'update_node', id: 'a', patch: { sublabel: 'input' } }] });
    expect(r.ok && (r.source.edges as Record<string, unknown>[]).every((e) => !('id' in e))).toBe(true);
  });

  it('gives an added edge a fresh id', () => {
    const r = applyFigurePatch(BASE, { ops: [{ op: 'add_edge', edge: { from: 'b', to: 'd' } }] });
    expect(edgesOf(r)).toEqual(['edge_0:a->b', 'edge_1:b->c', 'edge_2:c->d', 'edge_3:a->d', 'edge_4:b->d']);
    // added as written: no schema defaults are written into the spec
    expect(r.ok && (r.source.edges as Record<string, unknown>[])[4]).toEqual({ from: 'b', to: 'd', id: 'edge_4' });
  });

  it('replace_node keeps the edges: they follow the new id', () => {
    const r = applyFigurePatch(BASE, { ops: [{ op: 'replace_node', id: 'b', node: { id: 'b_new', kind: 'io', label: 'B2' } }] });
    expect(edgesOf(r)).toEqual(['edge_0:a->b_new', 'edge_1:b_new->c', 'edge_2:c->d', 'edge_3:a->d']);
    const keepId = applyFigurePatch(BASE, { ops: [{ op: 'replace_node', id: 'c', node: { kind: 'op', symbol: '⊕' } }] });
    expect(keepId.ok && (keepId.spec.root as { children: { id: string; kind: string }[] }).children[2]).toMatchObject({ id: 'c', kind: 'op' });
  });

  it('refuses to change an id through update_node', () => {
    const r = applyFigurePatch(BASE, { ops: [{ op: 'update_node', id: 'a', patch: { id: 'z' } }] });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors[0]).toBe('ops[0].patch: update_node cannot change "id"; use replace_node, which keeps the node\'s edges');
  });

  it('reports a misspelled op, id or field with a suggestion and the patch file position', () => {
    const text = '{\n  "ops": [\n    { "op": "update_nod", "id": "a", "patch": {} },\n    { "op": "remove_edge", "id": "edge_9" }\n  ]\n}';
    const parsed = parseSourceText(text, { file: 'p.json' });
    const r = applyFigurePatch(BASE, parsed.value, { patchLocations: parsed.locations });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors[0]).toBe('p.json:3:13: ops[0].op: unknown op "update_nod"; did you mean "update_node"?');

    const r2 = applyFigurePatch(BASE, { ops: [{ op: 'remove_node', id: 'bb' }, { op: 'remove_edge', id: 'edge_9' }] });
    expect(r2.ok).toBe(false);
    if (!r2.ok) {
      expect(r2.errors).toEqual(['ops[0].id: node "bb" not found; did you mean "b"?', 'ops[1].id: edge "edge_9" not found; did you mean "edge_0"?']);
    }
  });

  it('validates nodes added by a patch at their path in the patch', () => {
    const r = applyFigurePatch(BASE, { ops: [{ op: 'add_node', parentId: 'r', node: { id: 'e', kind: 'module', lable: 'E' } }] });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors).toContain('ops[0].node.lable [module "e"]: unknown field "lable" on module; did you mean "label"?');
  });

  it('patches the spec as written: instances and classes stay, generated nodes are edited through the instance', () => {
    const src = {
      meta: { claim: 'c' },
      styles: { hot: { role: 'trainable' } },
      components: { blk: { params: ['t'], node: { id: 'b', kind: 'panel', title: '{{t}}', children: [{ id: 'm', kind: 'module', label: 'M' }] } } },
      root: { id: 'r', kind: 'row', children: [{ use: 'blk', id: 'one', with: { t: 'One' } }, { id: 'x', kind: 'module', label: 'X', class: 'hot' }] },
      edges: [{ from: 'x', to: 'one.m' }],
    };
    const ok = applyFigurePatch(src, { ops: [{ op: 'update_node', id: 'one', patch: { with: { t: 'First' } } }] });
    expect(ok.ok).toBe(true);
    if (ok.ok) {
      expect((ok.source.root as { children: Record<string, unknown>[] }).children[0]).toEqual({ use: 'blk', id: 'one', with: { t: 'First' } });
      expect((ok.source.root as { children: Record<string, unknown>[] }).children[1].class).toBe('hot');
      expect(ok.source.components).toEqual(src.components);
      expect((ok.spec.root as { children: { title?: string }[] }).children[0].title).toBe('First');
    }
    const inside = applyFigurePatch(src, { ops: [{ op: 'update_node', id: 'one.m', patch: { label: 'N' } }] });
    expect(inside.ok).toBe(false);
    if (!inside.ok) {
      expect(inside.errors[0]).toBe(
        'ops[0].id: node "one.m" is generated by component instance "one" (use "blk"); edit the instance\'s "with" arguments, or the component "blk" itself',
      );
    }
    // removing an instance removes edges to the nodes it generated
    const removed = applyFigurePatch(src, { ops: [{ op: 'remove_node', id: 'one' }] });
    expect(removed.ok && removed.source.edges).toEqual([]);
  });

  it('update_meta takes meta fields only', () => {
    const r = applyFigurePatch(BASE, { ops: [{ op: 'update_meta', patch: { direction: 'TB', pallete: 'showlab' } }] });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors[0]).toBe('ops[0].patch.pallete: unknown field "pallete"; did you mean "palette"?');
    const ok = applyFigurePatch(BASE, { ops: [{ op: 'update_meta', patch: { direction: 'TB' } }] });
    expect(ok.ok && ok.source.meta).toEqual({ claim: 'chain with a skip', direction: 'TB' });
  });
});

describe('writing a patched spec back', () => {
  const TEXT = `{
  // my first figure
  "meta": { "claim": "A maps to B." },
  "root": { "id": "r", "kind": "row", "children": [
    { "id": "a", "kind": "module", "label": "A" }, // the input
    /* the model */ { "id": "b", "kind": "module", "label": "B" }
  ] },
  "edges": [ { "from": "a", "to": "b" } ] // one edge
}
`;

  it('keeps comments and untouched formatting, and holds exactly the patched value', () => {
    const r = applyFigurePatch(parseSourceText(TEXT).value, {
      ops: [
        { op: 'update_node', id: 'a', patch: { label: 'Input A' } },
        { op: 'add_node', parentId: 'r', node: { id: 'c', kind: 'module', label: 'C' } },
        { op: 'add_edge', edge: { from: 'b', to: 'c' } },
        { op: 'update_meta', patch: { title: 'T' } },
      ],
    });
    if (!r.ok) throw new Error(r.errors.join('\n'));
    const out = rewriteJsonText(TEXT, r.source);
    for (const comment of ['// my first figure', '// the input', '/* the model */', '// one edge']) expect(out).toContain(comment);
    expect(out).toContain('"label": "Input A"');
    expect(parseSourceText(out).value).toEqual(r.source);
  });

  it('removes and reorders without touching the comments of the elements that stay', () => {
    const r = applyFigurePatch(parseSourceText(TEXT).value, { ops: [{ op: 'remove_node', id: 'a' }] });
    if (!r.ok) throw new Error(r.errors.join('\n'));
    const out = rewriteJsonText(TEXT, r.source);
    expect(out).toContain('/* the model */ { "id": "b", "kind": "module", "label": "B" }');
    expect(out).not.toContain('"A"');
    expect(parseSourceText(out).value).toEqual(r.source);
  });
});

describe('a2f patch on a file', () => {
  it('writes the change into the file without dropping its comments', async () => {
    const { runPatchJob } = await import('../src/jobs.js');
    const fs = await import('node:fs');
    const os = await import('node:os');
    const path = await import('node:path');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'a2f-patch-'));
    const file = path.join(dir, 'spec.json');
    fs.writeFileSync(file, '{\n  // my first figure\n  "meta": { "claim": "c" },\n  "root": { "id": "a", "kind": "module", "label": "A" } // the only node\n}\n');
    const r = await runPatchJob({ specPath: file, patch: { ops: [{ op: 'update_node', id: 'a', patch: { label: 'B' } }] } });
    expect(r.ok, (r.errors ?? []).join('\n')).toBe(true);
    const text = fs.readFileSync(file, 'utf-8');
    expect(text).toContain('// my first figure');
    expect(text).toContain('"label": "B" } // the only node');
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

describe('nodes a patch inserts', () => {
  const spec = { meta: { claim: 'c' }, styles: { eq: { lines: ['E = mc^2'] } }, root: { id: 'r', kind: 'row', children: [{ id: 'a', kind: 'module', label: 'A' }] } };

  it('may take required fields from their class (add_node, replace_node)', () => {
    expect(applyFigurePatch(spec, { ops: [{ op: 'add_node', parentId: 'r', node: { id: 'e', kind: 'equation', class: 'eq' } }] }).ok).toBe(true);
    expect(applyFigurePatch(spec, { ops: [{ op: 'replace_node', id: 'a', node: { id: 'e', kind: 'equation', class: 'eq' } }] }).ok).toBe(true);
  });

  it('still need them without a class, or when the class does not supply them', () => {
    const missing = applyFigurePatch(spec, { ops: [{ op: 'add_node', parentId: 'r', node: { id: 'e', kind: 'equation' } }] });
    expect(missing.ok || missing.errors).toEqual(['ops[0].node.lines [equation "e"]: missing required field "lines"; expected array']);
    const styled = { ...spec, styles: { eq: { role: 'accent' } } };
    const unsupplied = applyFigurePatch(styled, { ops: [{ op: 'add_node', parentId: 'r', node: { id: 'e', kind: 'equation', class: 'eq' } }] });
    expect(unsupplied.ok || unsupplied.errors[0]).toMatch(/^ops\[0\]\.node\.lines .*missing required field "lines"/);
  });
});
