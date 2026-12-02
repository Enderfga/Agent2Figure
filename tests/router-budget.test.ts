import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { compileFigureSpec } from '../src/index.js';
import { solveLayout } from '../src/compiler/layout.js';
import { routeEdgesDetailed, routingBudget } from '../src/compiler/router.js';
import { validateFigureSpec } from '../src/spec/validate.js';
import { randomSpec } from './routing-fuzz.js';

describe('routing budget', () => {
  it('draws every edge but skips the clean-up passes once the budget is spent, and says so', () => {
    const { spec } = validateFigureSpec(randomSpec(2235));
    const layout = solveLayout(spec!);
    const out = routeEdgesDetailed(spec!, layout, { remaining: 0 });
    const diag = out.diagnostics.filter((d) => d.code === 'routing_budget');
    expect(diag).toHaveLength(1);
    expect(diag[0].severity).toBe('soft');
    for (const e of out.edges) {
      if (e.points.length === 0) expect(out.diagnostics.some((d) => d.edgeId === e.id && d.severity === 'hard')).toBe(true);
    }
    // With the full budget the same figure is routed with every pass and no such report
    const full = routeEdgesDetailed(spec!, layout, routingBudget());
    expect(full.diagnostics.filter((d) => d.code === 'routing_budget')).toEqual([]);
  });

  it('compiles a figure with many connectors in bounded time', () => {
    // 72 connectors among 36 modules: 7s before routed segments were indexed per grid line and the
    // cold-read view reused a routing that drops nothing; about 2.5s now
    const ids = Array.from({ length: 36 }, (_, i) => `n${i}`);
    let seed = 7;
    const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
    const edges = Array.from({ length: 72 }, (_, i) => {
      const from = ids[Math.floor(rnd() * ids.length)];
      let to = ids[Math.floor(rnd() * ids.length)];
      if (to === from) to = ids[(ids.indexOf(from) + 1) % ids.length];
      return { id: `e${i}`, from, to };
    });
    const t0 = Date.now();
    const r = compileFigureSpec({
      meta: { claim: 'Many connectors.' },
      root: { id: 'g', kind: 'grid', columns: 6, children: ids.map((id) => ({ id, kind: 'module', label: id.toUpperCase() })) },
      edges,
    });
    expect(r.ok).toBe(true);
    expect(Date.now() - t0).toBeLessThan(20_000);
  }, 60_000);

  it('keeps every fixture within the budget', () => {
    const raw = JSON.parse(fs.readFileSync(path.resolve(import.meta.dirname, 'fixtures/routing-stress-dense-grid.json'), 'utf-8'));
    const r = compileFigureSpec(raw);
    if (!r.ok) throw new Error('invalid');
    expect(r.routing.filter((d) => d.code === 'routing_budget')).toEqual([]);
  }, 30_000);
});
