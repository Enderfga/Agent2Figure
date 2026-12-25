import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { applyDirection, compileFigureSpec, generateAltText, transposeGridOrder, validateFigureSpec, type FigureSpec } from '../src/index.js';

const ROOT = path.resolve(import.meta.dirname, '..');

function spec(raw: unknown): FigureSpec {
  const v = validateFigureSpec(raw);
  if (!v.spec) throw new Error(v.validation.errors.join('\n'));
  return v.spec;
}

/** The drawing alone: without the accessible title and description and without any metadata element. */
function drawingOnly(svg: string): string {
  return svg
    .replace(' role="img" aria-labelledby="a2f-title a2f-desc"', '')
    .replace(/<title id="a2f-title">[\s\S]*?<\/title>\n<desc id="a2f-desc">[\s\S]*?<\/desc>\n/, '')
    .replace(/<metadata id="a2f-[a-z]+"[^>]*>[^<]*<\/metadata>\n/g, '');
}

describe('meta.direction', () => {
  it('returns the very same spec object for LR', () => {
    const s = spec({ meta: { claim: 'c' }, root: { id: 'r', kind: 'row', children: [{ id: 'a', kind: 'module', label: 'A' }] } });
    expect(applyDirection(s)).toBe(s);
  });

  it('keeps every left-to-right example and fixture drawing byte-identical to its golden', () => {
    const files = [
      ...fs.readdirSync(path.join(ROOT, 'examples')).filter((f) => f.endsWith('.spec.json')).map((f) => ['examples', f, `example-${f.replace(/\.spec\.json$/, '')}`]),
      ...fs.readdirSync(path.join(ROOT, 'tests/fixtures')).map((f) => ['tests/fixtures', f, f.replace(/\.json$/, '')]),
    ];
    let checked = 0;
    for (const [dir, f, name] of files) {
      if (!f.endsWith('.json')) continue;
      const raw = JSON.parse(fs.readFileSync(path.join(ROOT, dir, f), 'utf-8')) as { root?: unknown; meta?: { direction?: string } };
      if (!raw.root || raw.meta?.direction === 'TB') continue;
      const golden = path.join(ROOT, 'tests/golden', `${name}.svg`);
      if (!fs.existsSync(golden)) continue;
      const compiled = compileFigureSpec(raw);
      expect(compiled.ok, name).toBe(true);
      if (compiled.ok) expect(drawingOnly(compiled.svg), name).toBe(drawingOnly(fs.readFileSync(golden, 'utf-8')));
      checked++;
    }
    expect(checked).toBeGreaterThan(40);
  });

  it('transposes rows and columns, panel and stack layouts, and explicit ports', () => {
    const s = spec({
      meta: { claim: 'c', direction: 'TB' },
      root: {
        id: 'r',
        kind: 'row',
        children: [
          { id: 'c', kind: 'col', children: [{ id: 'a', kind: 'module', label: 'A' }] },
          { id: 'p', kind: 'panel', title: 'P', children: [{ id: 'b', kind: 'module', label: 'B' }] },
          { id: 's', kind: 'stack', children: [{ id: 'd', kind: 'module', label: 'D' }] },
          { id: 'q', kind: 'panel', layout: 'row', title: 'Q', children: [{ id: 'e', kind: 'module', label: 'E' }] },
        ],
      },
      edges: [
        { from: 'a', to: 'b', fromSide: 'right', toSide: 'left' },
        { from: 'b', to: 'd', fromSide: 'bottom', toSide: 'top' },
        { from: 'd', to: 'e' },
      ],
    });
    const t = applyDirection(s);
    const root = t.root as { kind: string; children: { kind: string; layout?: string }[] };
    expect(root.kind).toBe('col');
    expect(root.children.map((c) => [c.kind, c.layout])).toEqual([
      ['row', undefined],
      ['panel', 'row'],
      ['stack', 'row'],
      ['panel', 'col'],
    ]);
    expect(t.edges.map((e) => [e.fromSide, e.toSide])).toEqual([
      ['bottom', 'top'],
      ['right', 'left'],
      ['auto', 'auto'],
    ]);
    expect(t.edges[2]).toBe(s.edges[2]);
  });

  it('transposes grids: (row r, column c) moves to (row c, column r)', () => {
    expect(transposeGridOrder([0, 1, 2, 3, 4, 5], 3)).toEqual({ children: [0, 3, 1, 4, 2, 5], columns: 2 });
    expect(transposeGridOrder([0, 1, 2, 3, 4], 3)).toEqual({ children: [0, 3, 1, 4, 2], columns: 2 });
    expect(transposeGridOrder([0, 1, 2], 1)).toEqual({ children: [0, 1, 2], columns: 3 });
    const s = spec({
      meta: { claim: 'c', direction: 'TB' },
      root: { id: 'g', kind: 'grid', columns: 3, children: ['a', 'b', 'c', 'd', 'e', 'f'].map((id) => ({ id, kind: 'module', label: id })) },
    });
    const g = applyDirection(s).root as { columns?: number; children: { id: string }[] };
    expect(g.columns).toBe(2);
    expect(g.children.map((c) => c.id)).toEqual(['a', 'd', 'b', 'e', 'c', 'f']);
  });

  it('keeps every child of a grid with empty cells in its transposed cell', () => {
    // A B C / D _ _ transposed is A D / B _ / C _ (C must not move into the empty cell next to B).
    for (const [columns, ids, expected] of [
      [3, ['a', 'b', 'c', 'd'], [['a', 'd'], ['b'], ['c']]],
      [4, ['a', 'b', 'c', 'd', 'e', 'f'], [['a', 'e'], ['b', 'f'], ['c'], ['d']]],
    ] as const) {
      for (const root of [
        { id: 'g', kind: 'grid', columns },
        { id: 'g', kind: 'panel', layout: 'grid', title: 'Grid', columns },
      ]) {
        const compiled = compileFigureSpec({
          meta: { claim: 'c', direction: 'TB' },
          root: { ...root, children: ids.map((id) => ({ id, kind: 'module', label: id.toUpperCase() })) },
        });
        expect(compiled.ok).toBe(true);
        if (!compiled.ok) return;
        const rect = (id: string) => compiled.layout.nodes.get(id)!.rect;
        // Rows of the drawing, top to bottom, each left to right.
        const rows = [...ids]
          .sort((p, q) => rect(p).y - rect(q).y || rect(p).x - rect(q).x)
          .reduce<string[][]>((acc, id) => {
            const last = acc.at(-1);
            if (last && Math.abs(rect(last[0]).y - rect(id).y) < 1) last.push(id);
            else acc.push([id]);
            return acc;
          }, []);
        expect(rows).toEqual(expected);
        // Old rows are columns: the cells of one keep one x.
        expect(new Set(expected.map((r) => Math.round(rect(r[0]).x))).size).toBe(1);
        expect(generateAltText(applyDirection(compiled.spec))).not.toContain('reads left to right');
      }
    }
  });

  it('lays a row out top to bottom with vertical edges', () => {
    const compiled = compileFigureSpec({
      meta: { claim: 'c', direction: 'TB' },
      root: { id: 'r', kind: 'row', children: ['a', 'b', 'c'].map((id) => ({ id, kind: 'module', label: id })) },
      edges: [{ from: 'a', to: 'b' }, { from: 'b', to: 'c' }],
    });
    expect(compiled.ok).toBe(true);
    if (!compiled.ok) return;
    const [a, b, c] = ['a', 'b', 'c'].map((id) => compiled.layout.nodes.get(id)!.rect);
    expect(a.y + a.h).toBeLessThanOrEqual(b.y);
    expect(b.y + b.h).toBeLessThanOrEqual(c.y);
    expect(Math.abs(a.x + a.w / 2 - (b.x + b.w / 2))).toBeLessThan(1);
    expect(compiled.edges.map((e) => [e.fromSide, e.toSide])).toEqual([
      ['bottom', 'top'],
      ['bottom', 'top'],
    ]);
    expect(compiled.layout.contentRect.h).toBeGreaterThan(compiled.layout.contentRect.w);
  });

  it('keeps a tree whose root already runs top to bottom as written', () => {
    const leaves = ['a', 'b', 'c'].map((id) => ({ id, kind: 'module', label: id }));
    for (const root of [
      { id: 'main', kind: 'col', children: leaves },
      { id: 'main', kind: 'stack', children: leaves },
      { id: 'main', kind: 'panel', title: 'P', children: [{ id: 'inner', kind: 'row', children: leaves }] },
    ]) {
      const s = spec({ meta: { claim: 'c', direction: 'TB' }, root, edges: [{ from: 'a', to: 'b', fromSide: 'right', toSide: 'left' }] });
      expect(applyDirection(s), root.kind).toBe(s);
      // and no warning: "TB" is what the tree already does
      expect(validateFigureSpec({ meta: { claim: 'c', direction: 'TB' }, root }).validation.warnings, root.kind).toEqual([]);
    }
    const compiled = compileFigureSpec({
      meta: { claim: 'c', direction: 'TB' },
      root: { id: 'main', kind: 'col', children: leaves },
      edges: [{ from: 'a', to: 'b' }, { from: 'b', to: 'c' }],
    });
    expect(compiled.ok).toBe(true);
    if (!compiled.ok) return;
    const [a, b, c] = ['a', 'b', 'c'].map((id) => compiled.layout.nodes.get(id)!.rect);
    expect(a.y + a.h).toBeLessThanOrEqual(b.y);
    expect(b.y + b.h).toBeLessThanOrEqual(c.y);
  });

  it('transposes a grid root (filled row by row) and a row-layout panel or stack root', () => {
    const leaves = ['a', 'b', 'c', 'd'].map((id) => ({ id, kind: 'module', label: id }));
    const grid = applyDirection(spec({ meta: { claim: 'c', direction: 'TB' }, root: { id: 'g', kind: 'grid', columns: 4, children: leaves } }));
    expect((grid.root as { columns?: number }).columns).toBe(1);
    const panel = applyDirection(spec({ meta: { claim: 'c', direction: 'TB' }, root: { id: 'p', kind: 'panel', layout: 'row', title: 'P', children: leaves } }));
    expect((panel.root as { layout?: string }).layout).toBe('col');
    const stack = applyDirection(spec({ meta: { claim: 'c', direction: 'TB' }, root: { id: 's', kind: 'stack', layout: 'row', children: leaves } }));
    expect((stack.root as { layout?: string }).layout).toBe('col');
    const leaf = spec({ meta: { claim: 'c', direction: 'TB' }, root: leaves[0] });
    expect(applyDirection(leaf)).toBe(leaf);
  });

  it('lays out every TB fixture with its root running top to bottom', () => {
    const dir = path.join(ROOT, 'tests/fixtures');
    let checked = 0;
    for (const f of fs.readdirSync(dir)) {
      if (!f.endsWith('.json')) continue;
      const raw = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf-8')) as { meta?: { direction?: string } };
      if (raw.meta?.direction !== 'TB') continue;
      const compiled = compileFigureSpec(raw);
      expect(compiled.ok, f).toBe(true);
      if (!compiled.ok) continue;
      const root = compiled.layout.nodes.get(compiled.layout.orderedIds[0])!;
      const kids = root.childrenIds.map((id) => compiled.layout.nodes.get(id)!.rect);
      for (let i = 0; i + 1 < kids.length; i++) expect(kids[i].y + kids[i].h, f).toBeLessThanOrEqual(kids[i + 1].y);
      expect(compiled.altText, f).toContain('The diagram reads top to bottom.');
      checked++;
    }
    expect(checked).toBeGreaterThanOrEqual(5);
  });

  it('draws dividers in columns as well as rows', () => {
    const compiled = compileFigureSpec({
      meta: { claim: 'c' },
      root: { id: 'p', kind: 'panel', title: 'P', divider: 'dashed', children: [{ id: 'a', kind: 'module', label: 'A' }, { id: 'b', kind: 'module', label: 'B' }] },
    });
    expect(compiled.ok).toBe(true);
    if (!compiled.ok) return;
    const a = compiled.layout.nodes.get('a')!.rect;
    const b = compiled.layout.nodes.get('b')!.rect;
    const my = ((a.y + a.h + b.y) / 2).toFixed(1);
    expect(compiled.svg).toMatch(new RegExp(`<line x1="[\\d.]+" y1="${my}" x2="[\\d.]+" y2="${my}" stroke="#CBD5E1"[^>]*stroke-dasharray="5 4"/>`));
  });
});
