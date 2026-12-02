import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { auditSvg, type CompileResult, compileFigureSpec, getPalette, placeOrdered, type RoutedEdge, simplifyOrthogonal } from '../src/index.js';
import { trapezoidOutline } from '../src/compiler/primitives/trapezoid.js';
import { ARROW_LENGTH, edgeLabelBox } from '../src/compiler/edge-geometry.js';
import { edgeStroke, roundedOrthogonalD } from '../src/compiler/emit/edges.js';
import { containerTextBoxes, routeEdgesDetailed } from '../src/compiler/router.js';
import { solveLayout } from '../src/compiler/layout.js';
import { validateFigureSpec } from '../src/spec/validate.js';
import { hooks, labelRect, routingViolations } from './routing-check.js';
import { randomSpec } from './routing-fuzz.js';

const ROOT = path.resolve(import.meta.dirname, '..');
const FIXTURES = path.join(ROOT, 'tests/fixtures');
const EXAMPLES = path.join(ROOT, 'examples');

function compile(spec: unknown): CompileResult {
  const r = compileFigureSpec(spec);
  if (!r.ok) throw new Error(`invalid spec: ${r.validation.errors.join('; ')}`);
  return r;
}

function fixture(name: string): unknown {
  return JSON.parse(fs.readFileSync(path.join(FIXTURES, `${name}.json`), 'utf-8'));
}

function edge(r: CompileResult, id: string): RoutedEdge {
  const e = r.edges.find((x) => x.id === id);
  if (!e) throw new Error(`no edge ${id}`);
  return e;
}

const meta = { claim: 'Routing regression.' };

/** Points where a horizontal run of one connector crosses a vertical run of the other. */
function crossings(a: RoutedEdge, b: RoutedEdge): number {
  let n = 0;
  for (let i = 0; i + 1 < a.points.length; i++) {
    for (let j = 0; j + 1 < b.points.length; j++) {
      const [p, q, s, t] = [a.points[i], a.points[i + 1], b.points[j], b.points[j + 1]];
      const pH = Math.abs(p.y - q.y) < 0.05;
      if (pH === (Math.abs(s.y - t.y) < 0.05)) continue;
      const [h1, h2, v1, v2] = pH ? [p, q, s, t] : [s, t, p, q];
      if (v1.x > Math.min(h1.x, h2.x) + 0.5 && v1.x < Math.max(h1.x, h2.x) - 0.5 && h1.y > Math.min(v1.y, v2.y) + 0.5 && h1.y < Math.max(v1.y, v2.y) - 0.5) n++;
    }
  }
  return n;
}

// ── Every fixture and example ──

describe('routing guarantees on every fixture and example', () => {
  const files = [
    ...fs.readdirSync(FIXTURES).filter((f) => f.endsWith('.json')).map((f) => path.join(FIXTURES, f)),
    ...fs
      .readdirSync(EXAMPLES)
      .filter((f) => f.endsWith('.spec.json'))
      .map((f) => path.join(EXAMPLES, f)),
  ];
  for (const file of files) {
    const raw = JSON.parse(fs.readFileSync(file, 'utf-8')) as Record<string, unknown>;
    if (!('root' in raw)) continue;
    it(path.basename(file), () => {
      const r = compile(raw);
      expect(routingViolations(r)).toEqual([]);
      // No connector doubles back on itself in a hook
      expect(hooks(r)).toEqual([]);
      // Every edge is drawn unless a hard diagnostic says why not
      for (const e of r.edges) {
        if (e.points.length === 0) expect(r.routing.some((d) => d.edgeId === e.id && d.severity === 'hard')).toBe(true);
      }
    });
  }
});

// ── Specific behaviours ──

describe('router', () => {
  it('routes a residual in a compact stack around the middle block, not through it', () => {
    const spec = {
      meta: { ...meta, density: 'compact' },
      root: {
        id: 'blk',
        kind: 'stack',
        children: [
          { id: 'ln', kind: 'module', label: 'LayerNorm' },
          { id: 'attn', kind: 'module', label: 'Multi-head attention' },
          { id: 'add', kind: 'op', symbol: '+' },
        ],
      },
      edges: [
        { id: 'e1', from: 'ln', to: 'attn' },
        { id: 'e2', from: 'attn', to: 'add' },
        { id: 'skip', from: 'ln', to: 'add', kind: 'residual' },
      ],
    };
    const r = compile(spec);
    expect(routingViolations(r)).toEqual([]);
    const skip = edge(r, 'skip');
    const attn = r.layout.nodes.get('attn')!.rect;
    const blk = r.layout.nodes.get('blk')!.rect;
    // Bypass lane beside the block, inside the stack frame
    const lane = skip.points.find((p, i) => i > 0 && i < skip.points.length - 1 && (p.x < attn.x || p.x > attn.x + attn.w));
    expect(lane).toBeDefined();
    for (const p of skip.points) {
      expect(p.x).toBeGreaterThan(blk.x);
      expect(p.x).toBeLessThan(blk.x + blk.w);
    }
  });

  it('gives connected siblings a gap with a visible shaft', () => {
    const r = compile({
      meta: { ...meta, density: 'compact' },
      root: {
        id: 'r',
        kind: 'row',
        gap: 'xs',
        children: [
          { id: 'a', kind: 'module', label: 'A' },
          { id: 'b', kind: 'module', label: 'B' },
        ],
      },
      edges: [{ from: 'a', to: 'b' }],
    });
    const e = r.edges[0];
    expect(e.points).toHaveLength(2);
    expect(Math.abs(e.end.x - e.start.x)).toBeGreaterThanOrEqual(ARROW_LENGTH + 12);
  });

  it('puts interleaved bypasses in a row on opposite sides so they do not cross', () => {
    const r = compile(fixture('routing-skip-connections'));
    const ac = r.edges.find((e) => e.spec.from === 'a' && e.spec.to === 'c')!;
    const bd = r.edges.find((e) => e.spec.from === 'b' && e.spec.to === 'd')!;
    expect(new Set([ac.fromSide, bd.fromSide])).toEqual(new Set(['top', 'bottom']));
    expect(routingViolations(r)).toEqual([]);
  });

  it('routes feedback loops under the row and grows the canvas to fit them and their labels', () => {
    const r = compile(fixture('routing-back-edges'));
    const loop = r.edges.find((e) => e.spec.kind === 'loop')!;
    expect(loop.fromSide).toBe('bottom');
    expect(loop.toSide).toBe('bottom');
    const lr = labelRect(loop)!;
    expect(lr.y + lr.h).toBeLessThanOrEqual(r.layout.height - r.layout.margin.y + 0.5);
    const maxY = Math.max(...loop.points.map((p) => p.y));
    expect(maxY).toBeGreaterThan(r.layout.contentRect.y + r.layout.contentRect.h);
    expect(routingViolations(r)).toEqual([]);
  });

  it('grows the canvas around bypass lanes without touching the title or the legend', () => {
    const spec = {
      meta: { ...meta, title: 'Skip connections over a row' },
      root: {
        id: 'r',
        kind: 'row',
        children: [
          { id: 'a', kind: 'module', label: 'Embed' },
          { id: 'b', kind: 'module', label: 'Attention' },
          { id: 'c', kind: 'module', label: 'MLP' },
        ],
      },
      edges: [
        { from: 'a', to: 'b' },
        { from: 'b', to: 'c' },
        { from: 'a', to: 'c', kind: 'residual', label: 'skip' },
        { from: 'c', to: 'a', kind: 'loop', label: 'next step' },
      ],
      legend: [
        { label: 'residual', edgeKind: 'residual' },
        { label: 'loop', edgeKind: 'loop' },
      ],
    };
    const r = compile(spec);
    expect(routingViolations(r)).toEqual([]);
    const skip = r.edges.find((e) => e.spec.kind === 'residual')!;
    const loop = r.edges.find((e) => e.spec.kind === 'loop')!;
    expect(skip.fromSide).toBe('top');
    expect(loop.fromSide).toBe('bottom');
  });

  it('keeps the main chain straight when the source also carries back-edges', () => {
    const r = compile(fixture('routing-back-edges'));
    for (const e of r.edges.filter((x) => x.spec.kind === 'flow')) expect(e.points).toHaveLength(2);
  });

  it('places labels of parallel edges between one pair clear of the other edges', () => {
    const r = compile(fixture('routing-same-pair-multi-edge'));
    expect(routingViolations(r)).toEqual([]);
    expect(r.routing.filter((d) => d.code === 'label_crowded')).toEqual([]);
  });

  it('merges a fan-in that overflows a side into one bus with junction dots', () => {
    const r = compile(fixture('routing-fanin'));
    const ends = new Set(r.edges.map((e) => `${e.end.x},${e.end.y}`));
    expect(ends.size).toBe(1);
    expect(r.edges.flatMap((e) => e.junctions ?? []).length).toBeGreaterThanOrEqual(2);
    expect(r.svg).toContain('class="a2f-junction"');
  });

  it('merges a fan-out into one bus leaving a single port', () => {
    const r = compile(fixture('routing-fanout'));
    const starts = new Set(r.edges.map((e) => `${e.start.x},${e.start.y}`));
    expect(starts.size).toBe(1);
    expect(r.edges.flatMap((e) => e.junctions ?? []).length).toBeGreaterThanOrEqual(1);
  });

  it('never crosses a panel title and leaves vertically between rows', () => {
    const r = compile(fixture('routing-cross-panel-header'));
    expect(routingViolations(r)).toEqual([]);
    // Beta sits above-right of Gamma in the next row: the connector leaves Beta downward. Gamma's
    // top lies right under its panel title: the panel opens a lane below its header, and the
    // connector reaches Gamma through it in two bends, without running along the header band.
    const b1c1 = r.edges.find((e) => e.spec.from === 'b1' && e.spec.to === 'c1')!;
    expect(b1c1.fromSide).toBe('bottom');
    expect(b1c1.points.length - 2).toBeLessThanOrEqual(2);
  });

  it('takes a bypass straight across a panel in between rather than along its header band', () => {
    // The environment's store edge skips the agent panel: it used to hook under three panel titles
    const r = compile(fixture('new-user-equation-tensor-panels'));
    const store = edge(r, 'store');
    expect(store.points.length - 2).toBeLessThanOrEqual(2);
    expect(routingViolations(r)).toEqual([]);
  });

  it('routes around a titled panel instead of through its title', () => {
    const r = compile({
      meta,
      root: {
        id: 'c',
        kind: 'col',
        children: [
          { id: 'p1', kind: 'panel', title: 'Stage 1', children: [{ id: 'x', kind: 'module', label: 'X' }] },
          {
            id: 'p2',
            kind: 'panel',
            title: 'Stage 2: Long-horizon policy decoding',
            children: [{ id: 'w', kind: 'module', label: 'W' }],
          },
        ],
      },
      edges: [{ from: 'x', to: 'w' }],
    });
    expect(routingViolations(r)).toEqual([]);
  });

  it('attaches container edges to the frame and keeps them outside the container', () => {
    const r = compile(fixture('routing-container-edges'));
    expect(routingViolations(r)).toEqual([]);
    const enc = r.layout.nodes.get('enc')!.rect;
    const inEnc = edge(r, 'edge_0');
    expect(inEnc.end.x).toBeCloseTo(enc.x, 1);
  });

  it('rejects an edge between a node and its own container at validation', () => {
    expect(routingViolations(compile(fixture('routing-away-edges')))).toEqual([]);
    const spec = fixture('routing-away-edges') as { edges: Array<Record<string, unknown>> };
    spec.edges.push({ from: 'c2', to: 'P' });
    const r = compileFigureSpec(spec);
    expect(r.ok).toBe(false);
    const d = r.validation.diagnostics.find((x) => x.code === 'edge_to_ancestor')!;
    expect(d.path).toEqual(['edges', spec.edges.length - 1, 'to']);
    expect(d.message).toMatch(/joins "c2" to its own enclosing container "P"/);
    // The router itself still refuses such an edge (callers that skip validation).
    const valid = validateFigureSpec(fixture('routing-away-edges')).spec!;
    valid.edges.push({ ...valid.edges[0], id: 'bad', from: 'c2', to: 'P', fromSide: 'auto', toSide: 'auto', label: undefined });
    const routed = routeEdgesDetailed(valid, solveLayout(valid));
    expect(routed.edges.find((e) => e.id === 'bad')!.points).toEqual([]);
    expect(routed.diagnostics.some((x) => x.edgeId === 'bad' && x.code === 'edge_to_ancestor' && x.severity === 'hard')).toBe(true);
  });

  it('wraps long labels to two lines and widens the gap past the old 108px cap', () => {
    const r = compile(fixture('routing-long-edge-labels'));
    expect(routingViolations(r)).toEqual([]);
    const long = r.edges.find((e) => (e.spec.label ?? '').length > 40)!;
    expect(long.label!.lines).toHaveLength(2);
    expect(Math.abs(long.end.x - long.start.x)).toBeGreaterThan(Math.max(108, long.label!.w));
  });

  it('lands op ports on the circle, not on its bounding box', () => {
    const r = compile(fixture('routing-arrow-pileup'));
    const hub = r.layout.nodes.get('hub')!.anchorRect;
    const cx = hub.x + hub.w / 2;
    const cy = hub.y + hub.h / 2;
    const rad = Math.min(hub.w, hub.h) / 2;
    for (const e of r.edges) {
      const p = e.spec.to === 'hub' ? e.end : e.start;
      expect(Math.abs(Math.hypot(p.x - cx, p.y - cy) - rad)).toBeLessThan(0.6);
    }
  });

  it('attaches beside a badge tab when the band above the box has room clear of it', () => {
    // The DiT's badge is a tab at the right end above its frame: the connector from the tokenizer
    // drops straight into the frame left of the tab instead of detouring to a side
    const raw = JSON.parse(fs.readFileSync(path.join(EXAMPLES, 'hybrid-robot-worldmodel.spec.json'), 'utf-8'));
    const r = compile(raw);
    const e3 = edge(r, 'e3');
    expect(e3.toSide).toBe('top');
    expect(e3.points).toHaveLength(2);
    // The node's markup runs to the next node; its sublabel's TeX is a nested group of its own.
    const start = r.svg.indexOf('data-a2f-id="flow_dit"');
    const node = r.svg.slice(start, r.svg.indexOf('data-a2f-id="', start + 1));
    const tab = /<rect class="a2f-badge" x="([\d.]+)" y="([\d.]+)" width="([\d.]+)" height="([\d.]+)"/.exec(node)!.slice(1, 5).map(Number);
    expect(e3.end.x).toBeLessThan(tab[0] - 4);
    // A tab leaving no room beside it still keeps the connector out of the band
    const narrow = compile({
      meta,
      root: { id: 'c', kind: 'col', children: [{ id: 'a', kind: 'module', label: 'Encoder' }, { id: 'b', kind: 'module', label: 'DiT', badge: 'trainable' }] },
      edges: [{ id: 'e', from: 'a', to: 'b' }],
    });
    expect(edge(narrow, 'e').toSide).not.toBe('top');
    expect(routingViolations(narrow)).toEqual([]);
  });

  it('lands funnel ports on its slanted edges and within its short side', () => {
    // Top and bottom of a trapezoid slant toward the short side: a port on the bounding box would
    // stop short of the drawn outline. The short side covers only part of the box's height.
    const r = compile({
      meta,
      root: {
        id: 'root',
        kind: 'row',
        children: [
          {
            id: 'c',
            kind: 'col',
            children: [
              { id: 'in', kind: 'module', label: 'Pixels' },
              { id: 'enc', kind: 'trapezoid', label: 'Encoder', dir: 'compress' },
            ],
          },
          {
            id: 'heads',
            kind: 'col',
            children: [
              { id: 'h1', kind: 'module', label: 'Head 1' },
              { id: 'h2', kind: 'module', label: 'Head 2' },
              { id: 'h3', kind: 'module', label: 'Head 3' },
            ],
          },
        ],
      },
      edges: [
        { id: 'down', from: 'in', to: 'enc', fromSide: 'bottom', toSide: 'top' },
        { id: 'o1', from: 'enc', to: 'h1', kind: 'cond' },
        { id: 'o2', from: 'enc', to: 'h2', kind: 'loss' },
        { id: 'o3', from: 'enc', to: 'h3', kind: 'control' },
      ],
    });
    const ink = r.layout.nodes.get('enc')!.anchorRect;
    const o = trapezoidOutline({ id: 'enc', kind: 'trapezoid', label: 'Encoder', dir: 'compress' } as never, ink);
    const down = edge(r, 'down');
    const f = (down.end.x - o.x0) / (o.x1 - o.x0);
    expect(down.end.y).toBeCloseTo(o.yL0 + (o.yR0 - o.yL0) * f, 0);
    expect(down.end.y).toBeGreaterThan(ink.y + 1);
    for (const id of ['o1', 'o2', 'o3']) {
      const e = edge(r, id);
      expect(e.fromSide, id).toBe('right');
      expect(e.start.y, id).toBeGreaterThanOrEqual(o.yR0 - 0.05);
      expect(e.start.y, id).toBeLessThanOrEqual(o.yR1 + 0.05);
    }
    expect(auditSvg(r.svg).metrics.danglingEndpoints).toBe(0);
    expect(routingViolations(r)).toEqual([]);

    // A badge tab centered above the funnel: an approach from the top lands beside it, on the slant
    const tabbed = compile({
      meta,
      root: {
        id: 'c',
        kind: 'col',
        children: [
          { id: 'a', kind: 'module', label: 'DiT' },
          { id: 't', kind: 'trapezoid', label: 'Dec', dir: 'expand', badge: 'VAE' },
        ],
      },
      edges: [{ id: 'e', from: 'a', to: 't', toSide: 'top' }],
    });
    const e = edge(tabbed, 'e');
    expect(e.toSide).toBe('top');
    expect(tabbed.routing.filter((d) => d.code === 'side_overridden')).toEqual([]);
    const report = auditSvg(tabbed.svg);
    expect(report.metrics.danglingEndpoints).toBe(0);
    expect(report.issues.filter((i) => i.severity === 'hard')).toEqual([]);
    expect(routingViolations(tabbed)).toEqual([]);
  });

  it('snaps a lone straight connector to the target center when the source span covers it', () => {
    const r = compile({
      meta,
      root: {
        id: 'c',
        kind: 'col',
        children: [
          { id: 'wide', kind: 'module', label: 'A wide module with a long label' },
          { id: 'small', kind: 'module', label: 'S' },
        ],
      },
      edges: [{ from: 'wide', to: 'small' }],
    });
    const e = r.edges[0];
    const s = r.layout.nodes.get('small')!.anchorRect;
    expect(e.points).toHaveLength(2);
    expect(e.start.x).toBeCloseTo(s.x + s.w / 2, 1);
  });

  it('is deterministic', () => {
    const spec = fixture('routing-stress-dense-grid');
    expect(compile(spec).svg).toBe(compile(spec).svg);
  }, 30_000);

  it('enters a port from above the lane instead of hooking back under the arrowhead', () => {
    // The replay buffer's top is reached past a panel title; the connector used to run under the
    // arrow's stub, turn up 10px, step 4px and come back down onto the arrowhead
    const r = compile(fixture('new-user-equation-tensor-panels'));
    const store = edge(r, 'store');
    expect(hooks(r, 2 * 12)).toEqual([]);
    const [a, b] = store.points.slice(-2);
    expect(Math.abs(b.y - a.y) + Math.abs(b.x - a.x)).toBeGreaterThanOrEqual(ARROW_LENGTH + 6);
  });

  it('keeps facing ports on different nodes off one line', () => {
    // Two nodes facing one gap had ports at the same height; their reserved runs overlapped and the
    // two connectors drew one line with arrowheads pointing apart
    for (const seed of [132, 161]) {
      const r = compile(randomSpec(seed));
      expect(routingViolations(r).filter((v) => v.includes('share a line'))).toEqual([]);
    }
  });

  it('reports every pair of connectors left on one line', () => {
    // Twelve connectors of different kinds between a module and an operator, more than fit around
    // the operator: each pair left sharing a stretch is named in a lane_shared diagnostic, and every
    // lane_shared names a pair that really shares a line
    const kinds = ['flow', 'residual', 'cond', 'loss', 'control', 'dashed', 'stopgrad', 'ema', 'loop'] as const;
    const r = compile({
      meta: { ...meta, density: 'compact' },
      root: { id: 'n0', kind: 'panel', title: 'Stage', layout: 'col', children: [{ id: 'n1', kind: 'module', label: 'M1' }, { id: 'n2', kind: 'op', symbol: '⊙' }] },
      edges: Array.from({ length: 12 }, (_, i) => ({ id: `e${i}`, from: i % 2 ? 'n2' : 'n1', to: i % 2 ? 'n1' : 'n2', kind: kinds[i % kinds.length] })),
    });
    const near = (a: RoutedEdge, b: RoutedEdge) => {
      for (let i = 0; i + 1 < a.points.length; i++) {
        for (let j = 0; j + 1 < b.points.length; j++) {
          const [p, q, s, t] = [a.points[i], a.points[i + 1], b.points[j], b.points[j + 1]];
          const pH = Math.abs(p.y - q.y) < 0.05;
          if (pH !== Math.abs(s.y - t.y) < 0.05) continue;
          const dist = pH ? Math.abs(p.y - s.y) : Math.abs(p.x - s.x);
          const lo = pH ? Math.max(Math.min(p.x, q.x), Math.min(s.x, t.x)) : Math.max(Math.min(p.y, q.y), Math.min(s.y, t.y));
          const hi = pH ? Math.min(Math.max(p.x, q.x), Math.max(s.x, t.x)) : Math.min(Math.max(p.y, q.y), Math.max(s.y, t.y));
          if (dist < 5 && hi - lo > 0.5) return true;
        }
      }
      return false;
    };
    const reported = r.routing.filter((d) => d.code === 'lane_shared');
    expect(reported.length).toBeGreaterThan(0);
    for (const d of reported) {
      const [a, b] = [...d.message.matchAll(/"(e\d+)"/g)].map((m) => edge(r, m[1]));
      expect(near(a, b)).toBe(true);
    }
    const drawn = r.edges.filter((e) => e.points.length >= 2);
    for (let i = 0; i < drawn.length; i++) {
      for (let j = i + 1; j < drawn.length; j++) {
        if (drawn[i].start.x === drawn[j].start.x && drawn[i].start.y === drawn[j].start.y) continue; // bus mates
        if (drawn[i].end.x === drawn[j].end.x && drawn[i].end.y === drawn[j].end.y) continue;
        if (!near(drawn[i], drawn[j])) continue;
        expect(reported.some((d) => d.message.includes(`"${drawn[i].id}"`) && d.message.includes(`"${drawn[j].id}"`))).toBe(true);
      }
    }
  });

  it('untangles two connectors on one side by trading their ports or their lanes', () => {
    const r = compile(fixture('routing-deep-nest-tb'));
    const [x1y1, y0x1] = [edge(r, 'edge_1'), edge(r, 'edge_2')];
    expect(crossings(x1y1, y0x1)).toBe(0);
  });

  it('takes the other free side of a node rather than run a lane beside another connector', () => {
    // Deep X1's bottom faces Deep X2, so its connector to Deep Y1 leaves sideways. Leaving left, it
    // ran 8px beside the connector from Shallow Y0 into Deep X1's left side for 150px, which reads
    // as one double line; leaving right it crosses the deep link once, cleanly.
    const r = compile(fixture('routing-deep-nest-tb'));
    expect(edge(r, 'edge_1').fromSide).toBe('right');
    const [x1y1, y0x1] = [edge(r, 'edge_1'), edge(r, 'edge_2')];
    for (let i = 0; i + 1 < x1y1.points.length; i++) {
      for (let j = 0; j + 1 < y0x1.points.length; j++) {
        const [p, q, s, t] = [x1y1.points[i], x1y1.points[i + 1], y0x1.points[j], y0x1.points[j + 1]];
        if (Math.abs(p.x - q.x) > 0.05 || Math.abs(s.x - t.x) > 0.05 || Math.abs(p.x - s.x) >= 16) continue;
        const ov = Math.min(Math.max(p.y, q.y), Math.max(s.y, t.y)) - Math.max(Math.min(p.y, q.y), Math.min(s.y, t.y));
        expect(ov).toBeLessThan(60);
      }
    }
    expect(routingViolations(r)).toEqual([]);
  });

  it('moves an explicit side off the node\'s own text and says so', () => {
    // A badge tab above a narrow box leaves no room beside it: an approach from the top would cut it
    const spec = {
      meta,
      root: {
        id: 'r',
        kind: 'col',
        children: [
          { id: 'a', kind: 'module', label: 'Source' },
          { id: 'b', kind: 'module', label: 'DiT', badge: 'trainable stage', role: 'trainable' },
        ],
      },
      edges: [
        { id: 'e1', from: 'a', to: 'b', toSide: 'top' },
        { id: 'e2', from: 'a', to: 'b' },
      ],
    };
    const r = compile(spec);
    const b = r.layout.nodes.get('b')!;
    expect(b.anchorRect.y - b.rect.y).toBeGreaterThan(10);
    const e1 = edge(r, 'e1');
    expect(e1.toSide).not.toBe('top');
    expect(r.routing.some((d) => d.code === 'side_overridden' && d.edgeId === 'e1')).toBe(true);
    // Neither connector enters the band above the ink
    const band = { x: b.rect.x, y: b.rect.y, w: b.rect.w, h: b.anchorRect.y - b.rect.y };
    for (const e of r.edges) {
      for (let i = 0; i + 1 < e.points.length; i++) {
        const [p, q] = [e.points[i], e.points[i + 1]];
        const inside = Math.max(p.x, q.x) > band.x + 0.5 && Math.min(p.x, q.x) < band.x + band.w - 0.5 && Math.max(p.y, q.y) > band.y + 0.5 && Math.min(p.y, q.y) < band.y + band.h - 0.5;
        expect(inside).toBe(false);
      }
    }
    expect(routingViolations(r)).toEqual([]);
  });

  it('honours explicit sides against an ink anchor inset from the cell (title above, caption below)', () => {
    // Frameless graphics keep their title above and their caption below the ink, so their anchor is
    // inset from the cell; an explicit top or bottom side then moves to a side without text
    const res = validateFigureSpec({
      meta,
      root: {
        id: 'r',
        kind: 'row',
        children: [
          // Captions wider than the graphs, so no approach passes beside them
          { id: 'a', kind: 'graph', label: 'Encoder graph', sublabel: 'message passing over residues', frameless: true },
          { id: 'b', kind: 'graph', label: 'Decoder graph', sublabel: 'readout of node features', frameless: true },
        ],
      },
      edges: [
        { id: 'top', from: 'a', to: 'b', toSide: 'top' },
        { id: 'bottom', from: 'a', to: 'b', fromSide: 'bottom', toSide: 'bottom' },
      ],
    });
    const spec = res.spec!;
    const layout = solveLayout(spec);
    for (const id of ['a', 'b']) {
      const sn = layout.nodes.get(id)!;
      expect(sn.anchorRect.y - sn.rect.y, id).toBeGreaterThan(10);
      expect(sn.rect.y + sn.rect.h - (sn.anchorRect.y + sn.anchorRect.h), id).toBeGreaterThan(10);
    }
    const out = routeEdgesDetailed(spec, layout);
    const byId = new Map(out.edges.map((e) => [e.id, e]));
    expect(byId.get('top')!.toSide).not.toBe('top');
    expect(byId.get('bottom')!.fromSide).not.toBe('bottom');
    expect(byId.get('bottom')!.toSide).not.toBe('bottom');
    expect(out.diagnostics.filter((d) => d.code === 'side_overridden').map((d) => d.edgeId).sort()).toEqual(['bottom', 'bottom', 'top']);
    for (const e of out.edges) {
      expect(e.points.length).toBeGreaterThanOrEqual(2);
      for (const id of ['a', 'b']) {
        const sn = layout.nodes.get(id)!;
        const bands = [
          { y0: sn.rect.y, y1: sn.anchorRect.y },
          { y0: sn.anchorRect.y + sn.anchorRect.h, y1: sn.rect.y + sn.rect.h },
        ];
        for (let i = 0; i + 1 < e.points.length; i++) {
          const [p, q] = [e.points[i], e.points[i + 1]];
          for (const { y0, y1 } of bands) {
            const inside = Math.max(p.x, q.x) > sn.rect.x + 0.5 && Math.min(p.x, q.x) < sn.rect.x + sn.rect.w - 0.5 && Math.max(p.y, q.y) > y0 + 0.5 && Math.min(p.y, q.y) < y1 - 0.5;
            expect(inside).toBe(false);
          }
        }
      }
    }
  });
});

describe('connectors inside a framed container', () => {
  it('keeps a connector between two members of a panel, and its label, inside the panel', () => {
    // Both ends attach on their right sides, next to the panel's frame: the panel opens a lane
    // between its children and its frame instead of the connector leaving and coming back in, and
    // the label stays clear of the output card beside the panel
    const r = compile(JSON.parse(fs.readFileSync(path.join(EXAMPLES, 'bio-protein-design.spec.json'), 'utf-8')));
    const panel = r.layout.nodes.get('panel_equiv')!.rect;
    const b4 = edge(r, 'b4');
    for (const p of b4.points) expect(p.x).toBeLessThanOrEqual(panel.x + panel.w);
    const lr = labelRect(b4)!;
    expect(lr.x + lr.w).toBeLessThanOrEqual(panel.x + panel.w);
    const out = r.layout.nodes.get('ligand_asset')!.rect;
    expect(out.x - (lr.x + lr.w)).toBeGreaterThanOrEqual(8);
    expect(routingViolations(r)).toEqual([]);
  });

  it('opens the lane on the side the connector left by', () => {
    const r = compile({
      meta,
      root: {
        id: 'p',
        kind: 'panel',
        title: 'Panel',
        layout: 'col',
        children: [
          { id: 'a', kind: 'module', label: 'Top' },
          { id: 'b', kind: 'module', label: 'Bottom' },
        ],
      },
      edges: [{ id: 'loop', from: 'b', to: 'a', fromSide: 'right', toSide: 'right' }],
    });
    const p = r.layout.nodes.get('p')!;
    const loop = edge(r, 'loop');
    expect(Math.max(...loop.points.map((q) => q.x))).toBeLessThan(p.rect.x + p.rect.w);
    // The lane holds the arrow's run and keeps clear of the frame
    expect(p.rect.x + p.rect.w - Math.max(...loop.points.map((q) => q.x))).toBeGreaterThanOrEqual(10 - 0.05);
    expect(routingViolations(r)).toEqual([]);
  });
});

describe('elbow ports', () => {
  it('puts an L-shaped connector\'s port where its straight run clears the text in its way', () => {
    // Out sits above the dashed panel; its connector into Aux head's right side would come down
    // through the panel's title at the column of the arrow's run, so it used to step aside
    // beside the x2 pill. Its port moves to the clear column instead: one bend.
    const r = compile(fixture('coverage-container-variants'));
    const both = edge(r, 'e2');
    expect(both.points).toHaveLength(3);
    expect(routingViolations(r)).toEqual([]);
  });
});

describe('routing diagnostics', () => {
  it('reports a crowded side once, naming its connectors, and names the edge in the warning', () => {
    // Three connectors of different kinds asked onto the left side of a token strip, which holds two
    const r = compile({
      meta,
      root: {
        id: 'r',
        kind: 'row',
        children: [
          { id: 'c', kind: 'col', children: ['a', 'b', 'd'].map((id) => ({ id, kind: 'module', label: id.toUpperCase() })) },
          { id: 'tok', kind: 'token_seq', label: 'Tokens', groups: [{ count: 4, role: 'aux' }], frameless: true },
        ],
      },
      edges: [
        { id: 't1', from: 'a', to: 'tok', kind: 'flow', toSide: 'left' },
        { id: 't2', from: 'b', to: 'tok', kind: 'cond', toSide: 'left' },
        { id: 't3', from: 'd', to: 'tok', kind: 'control', toSide: 'left' },
      ],
    });
    const crowded = r.routing.filter((d) => d.code === 'port_crowded');
    expect(crowded).toHaveLength(1);
    // It names the connectors it carries, the one it is filed under among them
    const named = [...crowded[0].message.matchAll(/"(t\d+)"/g)].map((m) => m[1]);
    expect(named.length).toBeGreaterThanOrEqual(2);
    expect(named).toContain(crowded[0].edgeId);
    const warnings = r.validation.warnings.filter((w) => w.includes('port_crowded'));
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain(`[${crowded[0].edgeId}]`);
  });

  it('keeps a port a full pitch from a neighbour pulled onto a straight line beside it', () => {
    // The TD target arrives straight from the target network; the gradient leaving the same side of
    // the loss card was left 15.6px above it, close enough to read as one double line, and the
    // router crossed the copy connector rather than run the gradient beside it
    const r = compile(fixture('new-user-equation-tensor-panels'));
    const [grad, tgt, copy] = [edge(r, 'grad'), edge(r, 'tgt'), edge(r, 'copy')];
    expect(grad.fromSide).toBe('left');
    expect(tgt.toSide).toBe('left');
    expect(Math.abs(tgt.end.y - grad.start.y)).toBeGreaterThanOrEqual(16 - 0.05);
    expect(crossings(grad, copy)).toBe(0);
  });

  it('lets two ports on a short side nearer its corners rather than crowd them', () => {
    // The robot figure's token strip's left side (22px) takes the encoder's arrow and the connector
    // down to the flow field: with the usual corner margins the two ports sat 11px apart, one
    // connector seeming to leave from the other's arrowhead
    const r = compile(fixture('visual-hybrid-robot-placeholders'));
    expect(r.routing.filter((d) => d.code === 'port_crowded')).toEqual([]);
    const [t3, t5] = [edge(r, 't3'), edge(r, 't5')];
    expect(t3.toSide).toBe('left');
    expect(t5.fromSide).toBe('left');
    expect(Math.abs(t5.start.y - t3.end.y)).toBeGreaterThanOrEqual(12);
    const strip = r.layout.nodes.get('tok_seq')!.anchorRect;
    for (const y of [t3.end.y, t5.start.y]) expect(y >= strip.y + 2 && y <= strip.y + strip.h - 2).toBe(true);
  });
});

describe('label association', () => {
  it('puts the label of a bypass over the nodes outside it, nearer its own connector than any other', () => {
    // Three connectors between one pair: the one bypassing over the top used to have its label
    // under its lane, next to the straight connector's label and just above that connector
    const r = compile(fixture('routing-same-pair-multi-edge'));
    const arch = edge(r, 'edge_0');
    const top = Math.min(...arch.points.map((p) => p.y));
    const lr = labelRect(arch)!;
    expect(lr.y + lr.h).toBeLessThanOrEqual(top);
    expect(routingViolations(r).filter((v) => v.includes('as near edge'))).toEqual([]);
  });
});

describe('stop-gradient labels', () => {
  it('lifts a stop-gradient label clear of its pill instead of widening the gap for both', () => {
    const r = compile({
      meta,
      root: {
        id: 'row',
        kind: 'row',
        children: [
          { id: 'a', kind: 'module', label: 'Online network' },
          { id: 'b', kind: 'module', label: 'Target network' },
        ],
      },
      edges: [{ id: 'sg', from: 'a', to: 'b', kind: 'stopgrad', label: 'stopgrad' }],
    });
    const [a, b] = [r.layout.nodes.get('a')!.rect, r.layout.nodes.get('b')!.rect];
    expect(b.x - (a.x + a.w)).toBeLessThan(100);
    const e = edge(r, 'sg');
    expect(e.points).toHaveLength(2);
    // Above the line, clear of the pill centred on it
    const lr = labelRect(e)!;
    expect(lr.y + lr.h).toBeLessThan(e.start.y - 11);
    expect(r.routing.filter((d) => d.code === 'label_crowded')).toEqual([]);
    expect(routingViolations(r)).toEqual([]);
  });
});

describe('stage dividers', () => {
  it('crosses a divider freely but does not run beside it, widening a gap too narrow for that', () => {
    // The connector reaches the right side of the first stage from above: it comes down the gap the
    // divider splits, which must hold a run clear of both the divider and the second stage
    const r = compile({
      meta,
      root: {
        id: 'root',
        kind: 'col',
        children: [
          { id: 'src', kind: 'module', label: 'Source of the signal' },
          {
            id: 'stages',
            kind: 'row',
            divider: 'dashed',
            gap: 'sm',
            children: [
              { id: 'a', kind: 'module', label: 'Stage A', sublabel: 'first' },
              { id: 'b', kind: 'module', label: 'Stage B', sublabel: 'second' },
            ],
          },
        ],
      },
      edges: [
        { id: 'in', from: 'src', to: 'a', toSide: 'right' },
        { id: 'next', from: 'a', to: 'b' },
      ],
    });
    expect(routingViolations(r)).toEqual([]);
    const [a, b] = [r.layout.nodes.get('a')!.rect, r.layout.nodes.get('b')!.rect];
    const divider = (a.x + a.w + b.x) / 2;
    const run = edge(r, 'in').points.find((p, i, pts) => i > 0 && Math.abs(pts[i - 1].x - p.x) < 0.05 && p.y > a.y);
    expect(run).toBeDefined();
    expect(Math.abs(run!.x - divider)).toBeGreaterThanOrEqual(10 - 0.05);
    expect(b.x - run!.x).toBeGreaterThanOrEqual(8 - 0.05);
  });
});

describe('stacks laid out as a row', () => {
  const straightAcross = (e: RoutedEdge) => {
    expect([e.fromSide, e.toSide]).toEqual(['right', 'left']);
    expect(e.points).toHaveLength(2);
  };

  it('joins side-by-side members of a row stack straight across, inside its frame', () => {
    const r = compile(fixture('routing-row-stack'));
    straightAcross(edge(r, 'attn_add'));
    straightAcross(edge(r, 'add_mlp'));
    const blk = r.layout.nodes.get('blk')!.rect;
    for (const id of ['attn_add', 'add_mlp']) {
      for (const p of edge(r, id).points) {
        expect(p.y).toBeGreaterThan(blk.y);
        expect(p.y).toBeLessThan(blk.y + blk.h);
      }
    }
  });

  it('joins the members of a stack transposed into a row by a top-to-bottom figure side by side', () => {
    // meta.direction TB turns the row root into a column and its column stack into a row stack
    const r = compile({
      meta: { ...meta, direction: 'TB' },
      root: {
        id: 'root',
        kind: 'row',
        children: [
          { id: 'inp', kind: 'io', label: 'Input' },
          {
            id: 'blk',
            kind: 'stack',
            title: 'Block',
            children: [
              { id: 'attn', kind: 'module', label: 'Attention' },
              { id: 'mlp', kind: 'module', label: 'MLP' },
            ],
          },
          { id: 'out', kind: 'io', label: 'Output' },
        ],
      },
      edges: [
        { id: 'in', from: 'inp', to: 'attn' },
        { id: 'mid', from: 'attn', to: 'mlp' },
        { id: 'out', from: 'mlp', to: 'out' },
      ],
    });
    straightAcross(edge(r, 'mid'));
    expect(routingViolations(r)).toEqual([]);
  });
});

describe('container header geometry', () => {
  it('keeps connectors out of exactly the header text and pills the emitter draws', () => {
    // A stack laid out as a row puts its repeat pill at the top of its strip, and a frameless column
    // with dividers draws its title: both must match the boxes the router avoids
    const r = compile({
      meta,
      root: {
        id: 'root',
        kind: 'col',
        children: [
          {
            id: 'blocks',
            kind: 'stack',
            layout: 'row',
            repeat: '×N',
            title: 'Blocks',
            stepTag: 'a',
            subtitle: 'shared weights',
            badge: 'frozen',
            children: [
              { id: 's1', kind: 'module', label: 'Attention' },
              { id: 's2', kind: 'module', label: 'MLP' },
            ],
          },
          {
            id: 'stages',
            kind: 'col',
            frame: 'none',
            divider: 'dashed',
            title: 'Stages',
            children: [
              { id: 'c1', kind: 'module', label: 'Encode' },
              { id: 'c2', kind: 'module', label: 'Decode' },
            ],
          },
        ],
      },
      edges: [
        { id: 'e1', from: 's1', to: 's2' },
        { id: 'e2', from: 's2', to: 'c1' },
        { id: 'e3', from: 'c1', to: 'c2' },
      ],
    });
    const inside = (bx: { x: number; y: number; w: number; h: number }, x: number, y: number) =>
      x >= bx.x - 0.05 && x <= bx.x + bx.w + 0.05 && y >= bx.y - 0.05 && y <= bx.y + bx.h + 0.05;
    for (const id of ['blocks', 'stages']) {
      const sn = r.layout.nodes.get(id)!;
      const boxes = containerTextBoxes(sn, r.layout.scale);
      const group = new RegExp(`<g class="a2f-container[^"]*"[^>]*data-a2f-id="${id}">(.*?)</g>`).exec(r.svg)![1];
      const texts = [...group.matchAll(/<text x="([\d.]+)" y="([\d.]+)"/g)].map((m) => [Number(m[1]), Number(m[2])]);
      const pills = [...group.matchAll(/<rect x="([\d.]+)" y="([\d.]+)" width="([\d.]+)" height="([\d.]+)" rx="[\d.]+" fill="[^"]*"(?: stroke="[^"]*" stroke-width="[\d.]+")?\/>/g)]
        .map((m) => m.slice(1, 5).map(Number))
        .filter(([, , w, h]) => w < sn.rect.w - 1 && h < sn.rect.h - 1);
      expect(texts.length, id).toBeGreaterThan(0);
      for (const [x, y] of texts) expect(boxes.some((b) => inside(b, x, y)), `${id} text at ${x},${y}`).toBe(true);
      for (const [x, y, w, h] of pills) {
        expect(boxes.some((b) => inside(b, x, y) && inside(b, x + w, y + h)), `${id} pill at ${x},${y}`).toBe(true);
      }
    }
    expect(routingViolations(r)).toEqual([]);
  });
});

describe('router helpers', () => {
  it('placeOrdered keeps order and pitch and stays near the desired coordinates', () => {
    expect(placeOrdered([50], 0, 100, 16)).toEqual([50]);
    const p = placeOrdered([50, 50, 50], 0, 100, 16);
    expect(p[1] - p[0]).toBeCloseTo(16);
    expect(p[2] - p[1]).toBeCloseTo(16);
    expect(p[1]).toBeCloseTo(50);
    const q = placeOrdered([0, 5], 10, 100, 16);
    expect(q[0]).toBeGreaterThanOrEqual(10);
    expect(q[1] - q[0]).toBeGreaterThanOrEqual(16 - 1e-9);
  });

  it('simplifyOrthogonal merges straight runs but keeps a reversal', () => {
    expect(simplifyOrthogonal([{ x: 0, y: 0 }, { x: 5, y: 0 }, { x: 10, y: 0 }])).toEqual([{ x: 0, y: 0 }, { x: 10, y: 0 }]);
    expect(simplifyOrthogonal([{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 4, y: 0 }])).toHaveLength(3);
  });

  it('keeps the arrowhead on a straight run when the last segment is short', () => {
    const d = roundedOrthogonalD([{ x: 0, y: 0 }, { x: 0, y: 40 }, { x: 16, y: 40 }], 6, ARROW_LENGTH + 6);
    // The rounded corner ends at least ARROW_LENGTH + 6 before the end point
    const m = d.match(/Q [\d.]+ [\d.]+ ([\d.]+) ([\d.]+)/)!;
    expect(16 - Number(m[1])).toBeGreaterThanOrEqual(ARROW_LENGTH + 6 - 0.05);
  });

  it('edge labels wrap to at most two lines', () => {
    const scale = { edgeFontPx: 14.5 };
    expect(edgeLabelBox('x', scale).lines).toHaveLength(1);
    const long = edgeLabelBox('latent tokens after vector quantization and masking for every frame', scale);
    expect(long.lines).toHaveLength(2);
    // Subscript groups are never split
    expect(edgeLabelBox('z_{t minus one} goes to the next denoising step', scale).lines.join(' ')).toContain('z_{t minus one}');
  });

  it('gives every edge kind a distinct stroke, told apart by its dash pattern alone in grayscale', () => {
    const kinds = ['flow', 'residual', 'cond', 'loss', 'control', 'dashed', 'stopgrad', 'ema', 'loop'] as const;
    for (const name of ['warm_diagram', 'semantic', 'nmi_pastel', 'austere', 'showlab'] as const) {
      const palette = getPalette(name);
      const styles = kinds.map((k) => ({ k, ...edgeStroke(palette, k) }));
      for (let i = 0; i < styles.length; i++) {
        for (let j = i + 1; j < styles.length; j++) {
          const a = styles[i];
          const b = styles[j];
          expect(`${a.color}|${a.dash}`, `${a.k} vs ${b.k} in ${name}`).not.toBe(`${b.color}|${b.dash}`);
        }
      }
    }
    // In grayscale only the dash pattern is left: every pair of kinds must differ in structure
    // (number of dashes and gaps) or by at least half again in some dash or gap length
    const pattern = (k: (typeof kinds)[number]) => (/stroke-dasharray="([^"]*)"/.exec(edgeStroke(getPalette('warm_diagram'), k).dash)?.[1] ?? '').split(' ').filter(Boolean).map(Number);
    for (let i = 0; i < kinds.length; i++) {
      for (let j = i + 1; j < kinds.length; j++) {
        const [a, b] = [pattern(kinds[i]), pattern(kinds[j])];
        const distinct = a.length !== b.length || a.some((v, n) => Math.max(v, b[n]) / Math.min(v, b[n]) >= 1.5 - 1e-9);
        expect(distinct, `${kinds[i]} [${a.join(' ')}] vs ${kinds[j]} [${b.join(' ')}]`).toBe(true);
      }
    }
  });
});
