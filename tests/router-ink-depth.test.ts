import { describe, expect, it, vi } from 'vitest';

// A primitive reporting where its ink starts behind a side (PrimitiveDef.inkDepth): the graph's
// first node lies 12px inside its box on the left side
vi.mock('../src/compiler/primitives/index.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/compiler/primitives/index.js')>();
  return {
    ...actual,
    leafInkDepth: (...args: Parameters<typeof actual.leafInkDepth>) => (args[0].kind === 'graph' && args[3] === 'left' ? 12 : actual.leafInkDepth(...args)),
  };
});

const { compileFigureSpec } = await import('../src/index.js');
const { MIN_TERMINAL_RUN } = await import('../src/compiler/edge-geometry.js');

describe('connectors to frameless plots', () => {
  it('end on the ink a primitive reports behind its box side, with the arrow on a straight run', () => {
    const r = compileFigureSpec({
      meta: { claim: 'Ink depth.' },
      root: {
        id: 'row',
        kind: 'row',
        children: [
          { id: 'enc', kind: 'module', label: 'Encoder' },
          { id: 'g', kind: 'graph', label: 'Scene graph' },
        ],
      },
      edges: [{ id: 'in', from: 'enc', to: 'g' }],
    });
    if (!r.ok) throw new Error('invalid spec');
    const e = r.edges.find((x) => x.id === 'in')!;
    const ink = r.layout.nodes.get('g')!.anchorRect;
    expect(e.toSide).toBe('left');
    expect(e.end.x).toBeCloseTo(ink.x + 12, 1);
    const [a, b] = e.points.slice(-2);
    expect(Math.abs(b.x - a.x) + Math.abs(b.y - a.y)).toBeGreaterThanOrEqual(MIN_TERMINAL_RUN - 0.5);
  });
});
