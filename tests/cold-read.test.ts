import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildColdReadSpec } from '../src/compiler/cold-read.js';
import { compileFigureSpec, emitSvg, routeEdges, solveLayout, validateFigureSpec } from '../src/index.js';

const ROOT = path.resolve(import.meta.dirname, '..');

const SPEC = {
  version: '1.0',
  meta: { claim: 'detail levels', targetWidthMm: 120 },
  root: {
    id: 'r',
    kind: 'row',
    children: [
      { id: 'a', kind: 'module', label: 'Encoder', sublabel: 'frozen ViT', lines: ['patch 16', 'dim 768'] },
      {
        id: 'aux',
        kind: 'panel',
        title: 'Auxiliary heads',
        subtitle: 'debug only',
        detailLevel: 'L3',
        children: [
          { id: 'h1', kind: 'module', label: 'Depth head' },
          { id: 'h2', kind: 'module', label: 'Flow head', detailLevel: 'L1' },
        ],
      },
      { id: 'dbg', kind: 'module', label: 'Debug probe', detailLevel: 'L3' },
      { id: 'core', kind: 'panel', title: 'Core', subtitle: 'kept only when L1', children: [{ id: 'b', kind: 'module', label: 'Decoder', sublabel: 'kept', detailLevel: 'L1' }] },
    ],
  },
  edges: [
    { from: 'a', to: 'dbg' },
    { from: 'dbg', to: 'b', label: 'probe' },
    { from: 'h1', to: 'b' },
    { from: 'a', to: 'b', label: 'latents' },
    { id: 'core_edge', from: 'a', to: 'b', label: 'core', detailLevel: 'L1' },
    { from: 'a', to: 'b', detailLevel: 'L3' },
  ],
};

function parsed() {
  const v = validateFigureSpec(SPEC);
  if (!v.spec) throw new Error(v.validation.errors.join('; '));
  return v.spec;
}

describe('cold-read spec', () => {
  it('removes L3 nodes with everything under them, and every edge that touches them', () => {
    const cold = buildColdReadSpec(parsed());
    const ids = JSON.stringify(cold.root);
    for (const hidden of ['"aux"', '"h1"', '"h2"', '"dbg"']) expect(ids).not.toContain(hidden);
    expect(cold.edges.map((e) => e.id)).toEqual(['edge_3', 'core_edge']);
    expect(validateFigureSpec(cold).validation.valid).toBe(true);
  });

  it('keeps the flow through a removed node as a plain arrow', () => {
    const spec = validateFigureSpec(JSON.parse(fs.readFileSync(path.join(ROOT, 'tests/fixtures/probe-cold-read-detail-levels.json'), 'utf-8'))).spec!;
    const cold = buildColdReadSpec(spec);
    // Encoder -> Debug probe (L3) -> Decoder: the probe goes, the Encoder -> Decoder flow stays.
    expect(cold.edges).toEqual([{ id: 'edge_0_to_b', from: 'a', to: 'b', kind: 'flow', fromSide: 'auto', toSide: 'auto' }]);
    const compiled = compileFigureSpec(spec);
    expect(compiled.ok && compiled.coldSvg).toMatch(/data-a2f-edge="edge_0_to_b"/);
  });

  it('bridges chains of removed nodes once per pair, keeps the incoming kind, and skips loops and nesting', () => {
    const v = validateFigureSpec({
      meta: { claim: 'bridges' },
      root: {
        id: 'r',
        kind: 'row',
        children: [
          { id: 'a', kind: 'module', label: 'A' },
          { id: 'x', kind: 'module', label: 'X', detailLevel: 'L3' },
          { id: 'y', kind: 'module', label: 'Y', detailLevel: 'L3' },
          { id: 'p', kind: 'panel', title: 'P', children: [{ id: 'b', kind: 'module', label: 'B' }, { id: 'z', kind: 'module', label: 'Z', detailLevel: 'L3' }] },
          { id: 'c', kind: 'module', label: 'C' },
        ],
      },
      edges: [
        { from: 'a', to: 'x', kind: 'cond', label: 'into x' },
        { from: 'x', to: 'y' },
        { from: 'y', to: 'c' },
        { from: 'x', to: 'c' },
        { from: 'y', to: 'a' },
        { from: 'p', to: 'y' },
        { from: 'y', to: 'b' },
        { from: 'a', to: 'z', detailLevel: 'L3' },
        { from: 'z', to: 'b' },
      ],
    });
    expect(v.validation.errors).toEqual([]);
    const cold = buildColdReadSpec(v.spec!);
    // a -> x -> y -> c and a -> x -> c give one a -> c (with the incoming kind, no label);
    // a -> x -> y -> a would be a loop; p -> y -> b would join the panel to its own member; the
    // L3 edge a -> z carries no flow, so z -> b gives nothing.
    expect(cold.edges.map((e) => [e.id, e.from, e.to, e.kind, e.label])).toEqual([
      ['edge_0_to_c', 'a', 'c', 'cond', undefined],
      ['edge_0_to_b', 'a', 'b', 'cond', undefined],
      ['edge_5_to_c', 'p', 'c', 'flow', undefined],
      ['edge_5_to_a', 'p', 'a', 'flow', undefined],
    ]);
  });

  it('drops secondary text unless the node or edge is L1', () => {
    const cold = buildColdReadSpec(parsed());
    const [a, core] = (cold.root as { children: Array<Record<string, any>> }).children;
    expect(a.sublabel).toBeUndefined();
    expect(a.lines).toBeUndefined();
    expect(core.subtitle).toBeUndefined();
    expect(core.children[0].sublabel).toBe('kept');
    expect(cold.edges.find((e) => e.id === 'edge_3')?.label).toBeUndefined();
    expect(cold.edges.find((e) => e.id === 'core_edge')?.label).toBe('core');
  });

  it('returns the spec unchanged when everything under the root is L3', () => {
    const all = validateFigureSpec({ ...SPEC, root: { id: 'r', kind: 'row', children: [{ id: 'x', kind: 'module', label: 'X', detailLevel: 'L3' }] }, edges: [] }).spec!;
    expect(buildColdReadSpec(all)).toBe(all);
  });
});

describe('cold-read render', () => {
  it('differs from the full render and draws no edge whose endpoint is gone', () => {
    const c = compileFigureSpec(SPEC);
    expect(c.ok).toBe(true);
    if (!c.ok) return;
    expect(c.coldSvg).not.toContain('Debug probe');
    expect(c.coldSvg).not.toContain('Auxiliary heads');
    expect(c.coldSvg).not.toContain('frozen ViT');
    expect(c.svg).toContain('frozen ViT');
    const edgeIds = [...c.coldSvg.matchAll(/data-a2f-edge="([^"]+)"/g)].map((m) => m[1]);
    expect(edgeIds.sort()).toEqual(['core_edge', 'edge_3']);
    const nodeIds = new Set([...c.coldSvg.matchAll(/data-a2f-id="([^"]+)"/g)].map((m) => m[1]));
    for (const m of c.coldSvg.matchAll(/data-from="([^"]+)" data-to="([^"]+)"/g)) {
      expect(nodeIds.has(m[1]) && nodeIds.has(m[2])).toBe(true);
    }
  });

  it('differs from the grayscale render for every example that has secondary text', () => {
    for (const f of fs.readdirSync(path.join(ROOT, 'examples')).filter((f) => f.endsWith('.spec.json'))) {
      const raw = JSON.parse(fs.readFileSync(path.join(ROOT, 'examples', f), 'utf-8'));
      if (!('root' in raw)) continue;
      const c = compileFigureSpec(raw, { grayscale: true });
      expect(c.ok, f).toBe(true);
      if (!c.ok) continue;
      expect(c.coldSvg.replace(/<style>[\s\S]*?<\/style>/, ''), f).not.toBe(c.graySvg.replace(/<style>[\s\S]*?<\/style>/, ''));
    }
  });

  it('emitSvg hideL3 hides descendants of L3 containers and the edges into them', () => {
    const spec = parsed();
    const layout = solveLayout(spec);
    const edges = routeEdges(spec, layout);
    const svg = emitSvg(spec, layout, edges, { hideL3: true });
    expect(svg).not.toContain('Flow head');
    expect(svg).not.toContain('Depth head');
    expect(svg).not.toContain('>probe<');
  });
});
