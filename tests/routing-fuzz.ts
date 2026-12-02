/**
 * Seeded random FigureSpecs for routing regression: nested rows, columns, stacks, grids and titled
 * panels with modules and operators, joined by random edges of every kind.
 */

export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const KINDS = ['flow', 'residual', 'cond', 'loss', 'control', 'dashed', 'stopgrad', 'ema', 'loop'] as const;
const LABELS = ['x', 'h_{t}', 'tokens', 'cross-attn', 'update weights', 'latent tokens after quantization'];
const SIDES = ['left', 'right', 'top', 'bottom'] as const;

export function randomSpec(seed: number, opts: { forcedSides?: boolean } = {}): Record<string, unknown> {
  const rnd = mulberry32(seed);
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rnd() * xs.length)];
  let n = 0;
  const leaves: string[] = [];
  const containers: string[] = [];
  const around = new Map<string, string[]>();
  const node = (depth: number, chain: string[] = []): Record<string, unknown> => {
    const id = `n${n++}`;
    around.set(id, chain);
    if (depth >= 3 || (depth > 0 && rnd() < 0.55)) {
      leaves.push(id);
      return rnd() < 0.2 ? { id, kind: 'op', symbol: pick(['+', '×', '⊙']) } : { id, kind: 'module', label: `M${id.slice(1)}`, ...(rnd() < 0.3 ? { sublabel: 'detail' } : {}) };
    }
    const kind = pick(['row', 'col', 'stack', 'panel', 'grid'] as const);
    const count = 2 + Math.floor(rnd() * 3);
    const children = Array.from({ length: count }, () => node(depth + 1, [...chain, id]));
    containers.push(id);
    const c: Record<string, unknown> = { id, kind, children };
    if (kind === 'panel') {
      c.title = pick(['Stage', 'Encoder block with a long title', 'Policy']);
      c.layout = pick(['row', 'col']);
    }
    if (kind === 'grid') c.columns = 2;
    if (kind === 'stack' && rnd() < 0.5) c.repeat = '×N';
    if (rnd() < 0.3) c.gap = 'xs';
    return c;
  };
  const root = node(0);
  const edges: Array<Record<string, unknown>> = [];
  const count = 2 + Math.floor(rnd() * 7);
  const ends = [...leaves, ...(rnd() < 0.3 ? containers.slice(1) : [])];
  for (let i = 0; i < count && ends.length >= 2; i++) {
    const from = pick(ends);
    let to = pick(ends);
    if (to === from) to = ends[(ends.indexOf(from) + 1) % ends.length];
    const e: Record<string, unknown> = { id: `e${i}`, from, to, kind: pick(KINDS) };
    if (rnd() < 0.3) e.label = pick(LABELS);
    if (opts.forcedSides && rnd() < 0.4) {
      e.fromSide = pick(SIDES);
      if (rnd() < 0.5) e.toSide = pick(SIDES);
    }
    edges.push(e);
  }
  // An edge between a node and a container around it is a validation error; dropping it after the
  // draw keeps every other edge of the seed as it was.
  const encloses = (a: string, b: string) => around.get(b)!.includes(a);
  const drawable = edges.filter((e) => !encloses(e.from as string, e.to as string) && !encloses(e.to as string, e.from as string));
  return { meta: { claim: 'Random routing case.', density: pick(['compact', 'balanced']) }, root, edges: drawable };
}
