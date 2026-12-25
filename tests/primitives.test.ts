import { describe, expect, it } from 'vitest';
import { PALETTES, auditSvg, measureTextWidth, validateFigureSpec, withTypesetting } from '../src/index.js';
import { legendItemWidth, legendRows, resolveLegend } from '../src/compiler/emit/legend.js';
import { areaTint } from '../src/compiler/emit/common.js';
import { GRAY_STEP, lightness, roleSolidFill } from '../src/compiler/palettes.js';
import { balancedWrap, reflowWidth, wrapWords } from '../src/compiler/primitives/shared.js';
import { noteItemMark } from '../src/compiler/primitives/note.js';
import { leafBandText, leafInkDepth } from '../src/compiler/primitives/index.js';
import type { LeafNode } from '../src/spec/schema.js';
import { EQUAL_HEIGHT_FILL, containerHasFrame, levelOf, rowBands } from '../src/compiler/layout/containers.js';
import { containerHeaderLayout } from '../src/compiler/layout/container-header.js';
import type { ContainerNode } from '../src/spec/schema.js';
import {
  type LeafGroup,
  allSpecPaths,
  compileOk,
  inside,
  intersects,
  leafGroups,
  readSpec,
  spec,
} from './primitives-helpers.js';

/** A 4×3 gray PNG as a data URI: an asset image that needs no file. */
const PNG_4X3 = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAQAAAADCAYAAAC09K7GAAAAFUlEQVR4AWM8AQQMSICJAQ0wMaABAJhcAyb4ooqvAAAAAElFTkSuQmCC';

/** Leaf kinds whose geometry this suite owns (equation is typeset elsewhere, and symbol artwork has coordinates of its own). */
const OWNED = (g: LeafGroup) => g.kind !== 'equation' && g.kind !== 'symbol';

function leaf(svg: string, id: string): LeafGroup {
  const g = leafGroups(svg).find((l) => l.id === id);
  if (!g) throw new Error(`no leaf ${id}`);
  return g;
}

describe('primitive ink and measured content', () => {
  const paths = allSpecPaths();

  it('covers the examples and the adversarial fixtures', () => {
    expect(paths.length).toBeGreaterThanOrEqual(40);
  });

  for (const p of paths) {
    it(`${p}: every leaf carries data-a2f-ink equal to its anchor rect, and draws only inside its cell`, () => {
      const res = compileOk(readSpec(p));
      const groups = leafGroups(res.svg);
      expect(groups.length).toBe(res.layout.leafIds.length);
      for (const g of groups) {
        const sn = res.layout.nodes.get(g.id)!;
        const ar = sn.anchorRect;
        expect([g.ink.x, g.ink.y, g.ink.w, g.ink.h]).toEqual([ar.x, ar.y, ar.w, ar.h].map((v) => Math.round(v * 10) / 10));
        if (!OWNED(g)) continue;
        const emblems = g.marks.filter((m) => m.cls === 'a2f-emblem').map((m) => m.box);
        for (const mark of g.marks) {
          if (mark.cls === 'a2f-emblem' || emblems.some((e) => inside(mark.box, e, 1))) continue;
          // Hero shadows sit 3px off the frame; everything else stays in the cell.
          expect(inside(mark.box, sn.rect, 3.5), `${g.id} ${mark.tag} ${mark.text ?? ''} ${JSON.stringify(mark.box)} outside ${JSON.stringify(sn.rect)}`).toBe(true);
        }
      }
    });
  }

  it('measures tensor content from its parameters (8x8 patches, 8 tokens, 8 slices fit their cards)', () => {
    const res = compileOk(
      spec({
        id: 'r',
        kind: 'row',
        children: [
          { id: 'p', kind: 'tensor', label: 'Patches', shape: 'patches', rows: 8, cols: 8, sublabel: '8x8 grid' },
          { id: 't', kind: 'tensor', label: 'Tokens', shape: 'tokens', count: 8 },
          { id: 's', kind: 'tensor', label: 'Slices', shape: 'slices', count: 8 },
        ],
      }),
    );
    for (const id of ['p', 't', 's']) {
      const g = leaf(res.svg, id);
      const frame = g.marks.find((m) => m.cls === 'a2f-shape')!.box;
      for (const m of g.marks) expect(inside(m.box, frame, 0.8), `${id} ${m.tag}`).toBe(true);
    }
    // The sublabel sits under the grid, never over its cells
    const p = leaf(res.svg, 'p');
    const caption = p.marks.find((m) => m.text === '8x8 grid')!.box;
    const cells = p.marks.filter((m) => m.tag === 'rect' && m.cls === '').map((m) => m.box);
    expect(cells.every((c) => c.y + c.h <= caption.y)).toBe(true);
  });

  it('sizes token strips with their tag chips and keeps every chip inside the card', () => {
    const res = compileOk(
      spec({
        id: 'ts',
        kind: 'token_seq',
        label: 'Tokens',
        groups: [
          { count: 2, role: 'primary', tag: 'language' },
          { count: 2, role: 'aux', tag: 'vision' },
          { count: 2, role: 'trainable', tag: 'action' },
        ],
      }),
    );
    const g = leaf(res.svg, 'ts');
    const frame = g.marks.find((m) => m.cls === 'a2f-shape')!.box;
    for (const m of g.marks) expect(inside(m.box, frame, 0.8)).toBe(true);
  });

  it('frameless graphics anchor on their ink, never on their title or caption', () => {
    const kinds = [
      { id: 'g', kind: 'graph', label: 'Graph title', sublabel: 'caption', frameless: true },
      { id: 'f', kind: 'flow_field', label: 'Flow title', sublabel: 'caption', frameless: true },
      { id: 'tr', kind: 'trajectory', label: 'Trajectory title', sublabel: 'caption', frameless: true },
      { id: 'd', kind: 'density', label: 'Density title', sublabel: 'caption', frameless: true },
      { id: 'tk', kind: 'token_seq', label: 'Token title', sublabel: 'caption', frameless: true, groups: [{ count: 3, role: 'primary' }] },
      { id: 'm', kind: 'matrix', label: 'Matrix title', sublabel: 'caption', frameless: true },
      { id: 'c', kind: 'chart_mini', label: 'Chart title', sublabel: 'caption', frameless: true },
      { id: 'v', kind: 'volume3d', label: 'Volume title', sublabel: 'caption' },
    ];
    const res = compileOk(spec({ id: 'grid', kind: 'grid', columns: 4, children: kinds }));
    for (const k of kinds) {
      const g = leaf(res.svg, k.id);
      const title = g.marks.find((m) => m.text === k.label)!.box;
      const caption = g.marks.find((m) => m.text === 'caption')!.box;
      expect(title.y + title.h, `${k.id} title above ink`).toBeLessThanOrEqual(g.ink.y + 0.5);
      expect(caption.y, `${k.id} caption below ink`).toBeGreaterThanOrEqual(g.ink.y + g.ink.h - 0.5);
      // The ink is the drawing itself: its graphic marks reach (close to) every side of it.
      const graphic = g.marks.filter((m) => m.tag !== 'text' && m.cls !== 'a2f-shape').map((m) => m.box);
      const left = Math.min(...graphic.map((b) => b.x));
      const top = Math.min(...graphic.map((b) => b.y));
      expect(Math.abs(left - g.ink.x), `${k.id} left`).toBeLessThan(4);
      expect(top - g.ink.y, `${k.id} top`).toBeLessThan(4);
    }
  });

  it('says what a card draws beside its graphic, so connectors may cross the rest of that band', () => {
    const cards = [
      { id: 'tok', kind: 'token_seq', label: 'Joint Tokens', sublabel: 'one sequence per step', groups: [{ count: 4, role: 'aux' }], attentionArcs: true, frameless: true },
      { id: 'ff', kind: 'flow_field', label: 'Velocity Field', sublabel: 'ODE transport', style: 'ode', frameless: true },
      { id: 'gr', kind: 'graph', label: 'Pocket GNN', sublabel: 'scalar and vector features', badge: 'pretrained', style: 'gnn', frameless: true },
      { id: 'de', kind: 'density', label: 'Energy', sublabel: 'two modes', modes: 2, frameless: true },
      { id: 'tr', kind: 'trajectory', label: 'Action Chunk', sublabel: 'teacher vs student', variant: 'teacher_student', frameless: true },
    ];
    const res = compileOk(spec({ id: 'r', kind: 'row', children: cards }));
    const measure = { density: 'balanced' as const, scale: res.layout.scale };
    for (const c of cards) {
      const sn = res.layout.nodes.get(c.id)!;
      const boxes = leafBandText(sn.node as LeafNode, sn.rect, { ...measure, bands: sn.bands });
      expect(boxes, c.kind).not.toBeNull();
      // Every text line the card draws outside its ink lies in one of the boxes
      const texts = leaf(res.svg, c.id).marks.filter((m) => m.tag === 'text' && !intersects(m.box, sn.anchorRect));
      expect(texts.length, c.kind).toBeGreaterThan(0);
      for (const t of texts) {
        const inflated = boxes!.map((b) => ({ x: b.x - 2, y: b.y - 3, w: b.w + 4, h: b.h + 6 }));
        expect(inflated.some((b) => inside(t.box, b)), `${c.kind} "${t.text}"`).toBe(true);
      }
      // ...and the boxes leave part of the band over a wide graphic free
      const covered = boxes!.filter((b) => b.y + b.h <= sn.anchorRect.y + 0.5).reduce((w, b) => Math.max(w, b.w), 0);
      if (c.kind === 'flow_field' || c.kind === 'trajectory') expect(covered, c.kind).toBeLessThan(sn.anchorRect.w);
      // Under a flow channel only the tick labels are text: the band between them is free
      if (c.kind === 'flow_field') {
        const a = sn.anchorRect;
        const ticks = boxes!.filter((b) => b.y >= a.y + a.h - 0.5 && b.y < a.y + a.h + 20);
        expect(ticks.length, 'tick boxes').toBe(2);
        expect(ticks.reduce((w, b) => w + b.w, 0)).toBeLessThan(a.w / 3);
      }
    }
  });

  it('says how far inside its anchor a frameless plot draws its first ink', () => {
    const res = compileOk(
      spec({
        id: 'r',
        kind: 'row',
        children: [
          { id: 'ff', kind: 'flow_field', label: 'Field', style: 'ode', frameless: true },
          { id: 'de', kind: 'density', label: 'Energy', modes: 2, frameless: true },
          { id: 'gr', kind: 'graph', label: 'GNN', style: 'gnn', frameless: true },
          { id: 'tr', kind: 'trajectory', label: 'Chunk', variant: 'single', frameless: true },
          { id: 'boxed', kind: 'graph', label: 'Framed GNN', style: 'gnn' },
          { id: 'm', kind: 'module', label: 'Module' },
        ],
      }),
    );
    const depth = (id: string, side: 'left' | 'right' | 'top' | 'bottom', at: number) => {
      const sn = res.layout.nodes.get(id)!;
      return leafInkDepth(sn.node as LeafNode, sn.rect, { density: 'balanced', scale: res.layout.scale, bands: sn.bands }, side, at);
    };
    const ar = (id: string) => res.layout.nodes.get(id)!.anchorRect;
    // Flow field: the prior's lobe reaches the anchor at the channel's middle, not near its ends
    const ff = ar('ff');
    expect(depth('ff', 'left', ff.y + ff.h / 2)!).toBeLessThan(2);
    expect(depth('ff', 'left', ff.y + 4)!).toBeGreaterThan(10);
    expect(depth('ff', 'top', ff.x + ff.w / 2)!).toBeLessThan(1);
    // Density: the curve is low at its ends and touches the top at its peak
    const de = ar('de');
    expect(depth('de', 'top', de.x + 3)!).toBeGreaterThan(20);
    expect(Math.min(...[0.6, 0.65, 0.7, 0.75].map((f) => depth('de', 'top', de.x + de.w * f)!))).toBeLessThan(3);
    // Graph: a node disc on the anchor's left edge, open space elsewhere on that side
    const gr = ar('gr');
    const ys = Array.from({ length: Math.floor(gr.h) }, (_, i) => gr.y + i + 0.5);
    const ds = ys.map((y) => depth('gr', 'left', y)!);
    expect(Math.min(...ds)).toBeLessThan(1);
    expect(Math.max(...ds)).toBeGreaterThan(5);
    // Trajectory: its start dot sits on the left edge
    const tr = ar('tr');
    expect(Math.min(...Array.from({ length: Math.floor(tr.h) }, (_, i) => depth('tr', 'left', tr.y + i + 0.5)!))).toBeLessThan(1);
    // A framed card's frame is its ink; a primitive without the hook says nothing
    expect(depth('boxed', 'left', ar('boxed').y + 10)).toBe(0);
    expect(depth('m', 'left', ar('m').y + 10)).toBeNull();
  });

  it('lets a connector enter a frameless plot through its title band beside the title', () => {
    const res = compileOk(
      spec(
        {
          id: 'c',
          kind: 'col',
          children: [
            { id: 'tok', kind: 'token_seq', label: 'Joint Tokens', sublabel: 'one interleaved sequence per step', groups: [{ count: 6, role: 'aux' }], frameless: true },
            { id: 'ff', kind: 'flow_field', label: 'Flow Dynamics', sublabel: 'ODE transport', style: 'ode', frameless: true },
          ],
        },
        { edges: [{ id: 'e', from: 'tok', to: 'ff' }] },
      ),
    );
    expect(res.svg).toMatch(/data-a2f-edge="e"[^>]*data-to-side="top"/);
  });

  it('keeps an op circle at its own size inside a stretching stack and anchors on the circle', () => {
    const res = compileOk(
      spec({
        id: 'st',
        kind: 'stack',
        children: [
          { id: 'mha', kind: 'module', label: 'Multi-Head Self-Attention With A Long Label' },
          { id: 'add', kind: 'op', symbol: '⊕' },
        ],
      }),
    );
    const add = res.layout.nodes.get('add')!;
    const circle = leaf(res.svg, 'add').marks.find((m) => m.tag === 'circle' && m.cls === 'a2f-shape')!.box;
    expect(add.rect.w).toBeLessThan(60);
    expect(add.anchorRect.w).toBeCloseTo(circle.w - 1.5, 0);
    // The module's label wraps to the width its box is drawn at: every line fits inside the frame
    // (at the 8 pt label size the 43-character label takes three lines in a 195 px box)
    const mha = leaf(res.svg, 'mha');
    const frame = res.layout.nodes.get('mha')!.anchorRect;
    const lines = mha.marks.filter((m) => m.tag === 'text');
    for (const l of lines) expect(inside(l.box, frame)).toBe(true);
    expect(lines.length).toBeLessThanOrEqual(3);
  });

  it('honours an explicit align on a stack', () => {
    const res = compileOk(
      spec({
        id: 'st',
        kind: 'stack',
        align: 'center',
        children: [
          { id: 'a', kind: 'module', label: 'A wide module label here' },
          { id: 'b', kind: 'module', label: 'B' },
        ],
      }),
    );
    expect(res.layout.nodes.get('b')!.rect.w).toBeLessThan(res.layout.nodes.get('a')!.rect.w);
  });
});

describe('asset cards', () => {
  it('draws the image at the declared aspect, uncropped by default', () => {
    const res = compileOk(
      spec({
        id: 'col',
        kind: 'col',
        align: 'stretch',
        children: [
          { id: 'wide', kind: 'module', label: 'A very wide module that stretches its column far beyond the asset' },
          { id: 'a', kind: 'asset', label: 'Asset', aspect: '4:3', size: 'sm', src: PNG_4X3 },
        ],
      }),
    );
    const img = /<image [^>]*>/.exec(leaf(res.svg, 'a').body)![0];
    const w = parseFloat(/width="([\d.]+)"/.exec(img)![1]);
    const h = parseFloat(/height="([\d.]+)"/.exec(img)![1]);
    expect(w / h).toBeCloseTo(4 / 3, 2);
    expect(img).toContain('xMidYMid meet');
  });

  it('spans the card with its image, in a card sized by its label and in a stretched column', () => {
    const asset = { id: 'a', kind: 'asset', label: 'RGB Observation o_{t}', sublabel: 'Third-Person View', aspect: '4:3', size: 'sm', src: PNG_4X3 };
    const alone = compileOk(spec({ id: 'r', kind: 'row', children: [asset] }));
    const column = compileOk(
      spec({
        id: 'col',
        kind: 'col',
        align: 'stretch',
        // A row of two modules: wider than one module's preferred wrap width, which the asset's label now shares
        children: [
          {
            id: 'wide',
            kind: 'row',
            children: [
              { id: 'm1', kind: 'module', label: 'Encoder block' },
              { id: 'm2', kind: 'module', label: 'Decoder block' },
            ],
          },
          asset,
        ],
      }),
    );
    for (const res of [alone, column]) {
      const img = /<image [^>]*>/.exec(leaf(res.svg, 'a').body)![0];
      const w = parseFloat(/width="([\d.]+)"/.exec(img)![1]);
      const h = parseFloat(/height="([\d.]+)"/.exec(img)![1]);
      const card = res.layout.nodes.get('a')!.rect;
      // The image fills the card's inner width (7px padding each side) at its aspect ratio
      expect(w).toBeGreaterThanOrEqual(card.w - 14 - 1);
      expect(w / h).toBeCloseTo(4 / 3, 2);
    }
    expect(column.layout.nodes.get('a')!.rect.w).toBeGreaterThan(alone.layout.nodes.get('a')!.rect.w + 50);
  });

  it('draws an image placeholder as a light wash of its role', () => {
    const res = compileOk(spec({ id: 'a', kind: 'asset', label: 'Asset', role: 'primary' }));
    const ph = leaf(res.svg, 'a').marks.find((m) => m.tag === 'rect' && /stroke-dasharray/.test(m.attrs))!;
    const fill = /fill="(#[0-9A-F]{6})"/i.exec(ph.attrs)![1];
    expect(lightness(fill)).toBeGreaterThanOrEqual(90);
  });

  it('crops only when the spec asks for cover', () => {
    const res = compileOk(spec({ id: 'a', kind: 'asset', label: 'Asset', fit: 'cover', src: PNG_4X3 }));
    expect(leaf(res.svg, 'a').body).toContain('xMidYMid slice');
  });

  it('wraps a long sublabel inside the card and re-wraps the label to the stretched width', () => {
    const res = compileOk(
      spec({
        id: 'col',
        kind: 'col',
        align: 'stretch',
        children: [
          { id: 'wide', kind: 'module', label: 'A very wide module that stretches its column well beyond the asset card' },
          {
            id: 'a',
            kind: 'asset',
            label: 'RGB Observation o_{t}',
            sublabel: 'Multi-view RGB-D capture at 30 Hz with calibrated intrinsics',
            size: 'sm',
          },
        ],
      }),
    );
    const g = leaf(res.svg, 'a');
    const frame = g.marks.find((m) => m.cls === 'a2f-shape')!.box;
    const texts = g.marks.filter((m) => m.tag === 'text' && m.text !== '[visual asset]');
    for (const t of texts) expect(inside(t.box, frame)).toBe(true);
    expect(texts.filter((t) => t.text?.startsWith('RGB')).length).toBe(1);
    expect(texts.some((t) => t.text === 'RGB Observation o_{t}' || t.text === 'RGB Observation ot')).toBe(true);
  });

  it('grows a fit asset toward its row height', () => {
    const tall = { id: 'p', kind: 'panel', title: 'Tall', children: [1, 2, 3, 4].map((i) => ({ id: `m${i}`, kind: 'module', label: `Module ${i}` })) };
    const md = compileOk(spec({ id: 'r', kind: 'row', children: [{ id: 'a', kind: 'asset', label: 'A', size: 'md' }, tall] }));
    const fit = compileOk(spec({ id: 'r', kind: 'row', children: [{ id: 'a', kind: 'asset', label: 'A', size: 'fit' }, tall] }));
    const panelH = fit.layout.nodes.get('p')!.rect.h;
    expect(fit.layout.nodes.get('a')!.rect.h).toBeGreaterThan(md.layout.nodes.get('a')!.rect.h);
    expect(fit.layout.nodes.get('a')!.rect.h).toBeGreaterThanOrEqual(panelH * 0.55);
  });
});

describe('badges, icons and card headers', () => {
  it('draws module text badges as tabs fully outside the frame and keeps the frozen emblem on the corner', () => {
    const res = compileOk(
      spec({
        id: 'r',
        kind: 'row',
        children: [
          { id: 'a', kind: 'module', label: 'Acceptance Contract', sublabel: 'SVG Audit' },
          { id: 'b', kind: 'module', label: 'Cross-Family Critic', sublabel: 'Cold Read', badge: 'fresh' },
          { id: 'c', kind: 'module', label: 'Encoder', badge: 'frozen' },
        ],
      }),
    );
    const b = leaf(res.svg, 'b');
    const chip = b.marks.find((m) => m.cls === 'a2f-badge')!.box;
    expect(chip.y + chip.h).toBeLessThanOrEqual(b.ink.y - 2);
    // Peer labels share a baseline although one box carries a tab
    const la = leaf(res.svg, 'a').marks.find((m) => m.text === 'Acceptance Contract')!.box;
    const lb = b.marks.find((m) => m.text === 'Cross-Family Critic')!.box;
    expect(Math.abs(la.y - lb.y)).toBeLessThan(0.6);
    const c = leaf(res.svg, 'c');
    expect(c.body).toContain('a2f-emblem');
    expect(c.body).not.toContain('a2f-badge');
  });

  it('keeps card badges inside the frame, clear of the border and the title', () => {
    const res = compileOk(
      spec({
        id: 'r',
        kind: 'row',
        children: [
          { id: 'g1', kind: 'graph', label: 'SE(3) GNN', badge: 'pretrained on 10M structures' },
          { id: 'f1', kind: 'flow_field', label: 'Flow', badge: 'DDPM' },
          { id: 't1', kind: 'trajectory', label: 'Rollout', badge: 'π' },
        ],
      }),
    );
    for (const id of ['g1', 'f1', 't1']) {
      const g = leaf(res.svg, id);
      const frame = g.marks.find((m) => m.cls === 'a2f-shape')!.box;
      const chip = g.marks.find((m) => m.cls === 'a2f-badge')!.box;
      expect(inside(chip, frame), `${id} chip inside`).toBe(true);
      expect(chip.y - frame.y, `${id} chip off the border`).toBeGreaterThanOrEqual(2);
      for (const t of g.marks.filter((m) => m.tag === 'text')) {
        if (inside(t.box, chip, 0.5)) continue;
        expect(intersects(t.box, chip), `${id} '${t.text}' clear of chip`).toBe(false);
      }
    }
  });

  it('lays out code headers without overlap: icon, title and badge', () => {
    const res = compileOk(
      spec({ id: 'c1', kind: 'code', title: 'Training loop', badge: 'PyTorch pseudo-code', icon: 'chip', lines: ['loss = mse(v, u)'] }),
    );
    const g = leaf(res.svg, 'c1');
    const title = g.marks.find((m) => m.text === 'Training loop')!.box;
    const badge = g.marks.find((m) => m.text === 'PyTorch pseudo-code')!.box;
    expect(intersects(title, badge)).toBe(false);
    const icon = g.marks.filter((m) => m.tag !== 'text' && m.cls !== 'a2f-shape' && m.box.w < 20);
    expect(icon.length).toBeGreaterThan(0);
    for (const i of icon) expect(intersects(i.box, title)).toBe(false);
  });

  it('sets a long header badge on its own line and wraps a long card chip, so neither widens its card', () => {
    const res = compileOk(readSpec('tests/fixtures/probe-card-headers.json'));
    // The whole row now fits its 120 mm target at full size
    expect(res.layout.print!.printScale).toBeGreaterThanOrEqual(0.999);
    for (const id of ['c1', 'e1']) {
      const g = leaf(res.svg, id);
      const texts = g.marks.filter((m) => m.tag === 'text');
      const [title, badge] = [texts[0].box, texts[1].box];
      // Badge under the title, right-aligned, smaller and regular weight
      expect(badge.y, id).toBeGreaterThanOrEqual(title.y + title.h - 2);
      expect(texts[1].attrs, id).not.toContain('font-weight="700"');
      const frame = g.marks.find((m) => m.cls === 'a2f-shape')!.box;
      expect(frame.x + frame.w - (badge.x + badge.w), id).toBeLessThanOrEqual(13);
      expect(frame.w, id).toBeLessThan(260);
    }
    const chip = leaf(res.svg, 'g1').marks.filter((m) => m.cls === 'a2f-badge');
    expect(chip.length).toBe(1);
    const chipTexts = leaf(res.svg, 'g1').marks.filter((m) => m.tag === 'text' && /pretrained|structures/.test(m.text ?? ''));
    expect(chipTexts.length).toBe(2);
    for (const t of chipTexts) expect(inside(t.box, chip[0].box, 1)).toBe(true);
    // One-line headers stay on one line
    const one = compileOk(spec({ id: 'c', kind: 'code', title: 'Loop', badge: 'py', lines: ['x = 1'] }));
    const [t, b] = leaf(one.svg, 'c').marks.filter((m) => m.tag === 'text');
    expect(Math.abs(t.box.y + t.box.h / 2 - (b.box.y + b.box.h / 2))).toBeLessThan(4);
  });

  it('keeps a module label on one line when it is barely wider than its sublabel', () => {
    const res = compileOk(spec({ id: 'geo', kind: 'module', label: 'Geometry Checker C_{geo}', sublabel: 'residual overflow · overlap', role: 'aux' }));
    const lines = leaf(res.svg, 'geo').marks.filter((m) => m.tag === 'text' && !/residual|overflow|overlap/.test(m.text ?? ''));
    expect(lines.length).toBe(1);
  });

  it('keeps the boxes of a row one height when reflow wraps only some of their labels', () => {
    const res = compileOk(readSpec('tests/fixtures/routing-narrow-84mm.json'));
    expect(res.layout.print!.reflow.wrapScale).toBeLessThan(1);
    const hs = ['a', 'b', 'c', 'd', 'e'].map((id) => res.layout.nodes.get(id)!.rect.h);
    expect(Math.max(...hs) - Math.min(...hs)).toBeLessThan(0.5);
    // ...and on one midline
    const mids = ['a', 'b', 'c', 'd', 'e'].map((id) => res.layout.nodes.get(id)!.rect).map((r) => r.y + r.h / 2);
    expect(Math.max(...mids) - Math.min(...mids)).toBeLessThan(0.5);
  });

  it('reserves room for a module icon instead of printing it over the label', () => {
    const res = compileOk(spec({ id: 'buf', kind: 'module', label: 'Replay Buffer D', icon: 'db' }));
    const g = leaf(res.svg, 'buf');
    const label = g.marks.find((m) => m.text === 'Replay Buffer D')!.box;
    const icon = g.marks.filter((m) => m.tag !== 'text' && m.cls !== 'a2f-shape');
    expect(icon.length).toBeGreaterThan(0);
    for (const i of icon) expect(intersects(i.box, label)).toBe(false);
  });

  it('puts title baselines from the font size, with clearance under the frame', () => {
    const res = compileOk(spec({ id: 'm', kind: 'matrix', label: 'Attention', rows: 4, cols: 4 }));
    const g = leaf(res.svg, 'm');
    const frame = g.marks.find((m) => m.cls === 'a2f-shape')!.box;
    const title = g.marks.find((m) => m.text === 'Attention')!.box;
    expect(title.y - frame.y).toBeGreaterThanOrEqual(6);
    const cells = g.marks.filter((m) => m.tag === 'rect' && m.cls === '');
    expect(Math.min(...cells.map((c) => c.box.y)) - (title.y + title.h)).toBeLessThan(12);
  });
});

describe('scientific primitives', () => {
  it('grows the flow channel, token chips and matrix cells with large type, never below their default size', () => {
    const root = {
      id: 'r',
      kind: 'row',
      children: [
        { id: 'ff', kind: 'flow_field', label: 'Field', style: 'meanflow', frameless: true },
        { id: 'tok', kind: 'token_seq', label: 'Tokens', groups: [{ count: 3, role: 'aux', tag: 'z' }], frameless: true },
        { id: 'mx', kind: 'matrix', label: 'Mask', rows: 4, cols: 4, frameless: true },
      ],
    };
    const small = compileOk(spec(root));
    const large = compileOk({ ...spec(root), constraints: { minFontPt: 12 } });
    const h = (res: typeof small, id: string) => res.layout.nodes.get(id)!.anchorRect.h;
    expect([h(small, 'ff'), h(small, 'tok'), h(small, 'mx')]).toEqual([82, 22, 4 * 15 + 3 * 2]);
    const k = large.layout.scale.subFontPx / small.layout.scale.subFontPx;
    expect(k).toBeGreaterThan(1.5);
    expect(h(large, 'ff')).toBeCloseTo(82 * k, -1);
    expect(h(large, 'tok')).toBeCloseTo(22 * k, -1);
    expect(h(large, 'mx')).toBeGreaterThan(4 * 15 * k);
    // The annotation plates stay off the trajectory at the large size
    const report = auditSvg(large.svg, { targetWidthMm: 174, minFontPt: 12 });
    expect(report.issues.filter((i) => i.code === 'text_collision').map((i) => i.message)).toEqual([]);
  });

  it('draws each checklist item with its own mark', () => {
    expect(noteItemMark('✓ dense reward', 'checklist')).toEqual({ mark: 'check', text: 'dense reward' });
    expect(noteItemMark('✗ no curriculum', 'checklist')).toEqual({ mark: 'cross', text: 'no curriculum' });
    expect(noteItemMark('× no curriculum', 'callout')).toEqual({ mark: 'cross', text: 'no curriculum' });
    expect(noteItemMark('plain', 'checklist').mark).toBe('check');
    expect(noteItemMark('plain', 'callout').mark).toBe('none');
    const res = compileOk(spec({ id: 'n', kind: 'note', label: 'Ablation', style: 'checklist', items: ['✓ a', '✘ b', '× c'] }));
    const body = leaf(res.svg, 'n').body;
    expect(body).not.toMatch(/>[✓✗✘×]/);
    expect((body.match(new RegExp(`stroke="${PALETTES.showlab.edgeLoss}"`, 'g')) ?? []).length).toBe(2);
  });

  it('plots negative chart values below a zero line inside the plot area', () => {
    const res = compileOk(
      spec({
        id: 'r',
        kind: 'row',
        children: [
          { id: 'line', kind: 'chart_mini', label: 'Δ FID', chartType: 'line', values: [-0.5, -1.2, -2, -3.1] },
          { id: 'bar', kind: 'chart_mini', label: 'Δ reward', chartType: 'bar', values: [-1, 2, -3, 4] },
          { id: 'zero', kind: 'chart_mini', label: 'flat', chartType: 'bar', values: [0, 0] },
        ],
      }),
    );
    for (const id of ['line', 'bar', 'zero']) {
      const g = leaf(res.svg, id);
      const frame = g.marks.find((m) => m.cls === 'a2f-shape')!.box;
      for (const m of g.marks) expect(inside(m.box, frame, 1), `${id} ${m.tag}`).toBe(true);
    }
    const bar = leaf(res.svg, 'bar');
    const zeroLine = bar.marks.filter((m) => m.tag === 'line').map((m) => m.box).find((b) => b.h < 2)!;
    const bars = bar.marks.filter((m) => m.tag === 'rect' && m.cls === '').map((m) => m.box);
    expect(bars.length).toBe(4);
    expect(bars[0].y).toBeGreaterThanOrEqual(zeroLine.y - 0.5);
    expect(bars[1].y + bars[1].h).toBeLessThanOrEqual(zeroLine.y + zeroLine.h + 0.5);
    expect(bars[2].h).toBeGreaterThan(bars[0].h * 2);
  });

  it('takes flow-field annotations from the spec and keeps their backdrops off the channel frame', () => {
    const res = compileOk(
      spec({
        id: 'r',
        kind: 'row',
        children: [
          { id: 'ode', kind: 'flow_field', label: 'ODE', vectorLabel: 'v_{θ}' },
          { id: 'mf', kind: 'flow_field', label: 'MeanFlow', style: 'meanflow' },
          { id: 'mf2', kind: 'flow_field', label: 'MeanFlow', style: 'meanflow', chordLabel: '', vectorLabel: '' },
        ],
      }),
    );
    const ode = leaf(res.svg, 'ode');
    expect(ode.marks.some((m) => m.text === 'v_{θ}' || m.text === 'vθ')).toBe(true);
    // The default labels are TeX: v and u typeset as math
    const isDefault = (m: { tag: string; text?: string }) => m.tag === 'math' && (m.text === 'u' || m.text === 'v');
    const mf = leaf(res.svg, 'mf');
    expect(mf.marks.some((m) => m.text?.startsWith('u('))).toBe(false);
    expect(mf.marks.filter(isDefault).length).toBe(2);
    expect(leaf(res.svg, 'mf2').marks.filter(isDefault).length).toBe(0);
    for (const g of [ode, mf]) {
      const frameLines = g.marks.filter((m) => m.tag === 'line' && m.box.h < 2 && m.box.w > 100).map((m) => m.box);
      expect(frameLines.length).toBe(2);
      const backdrops = g.marks.filter((m) => m.tag === 'rect' && /fill="#FFFFFF"/.test(m.attrs) && m.cls === '');
      expect(backdrops.length).toBeGreaterThan(0);
      for (const b of backdrops) for (const l of frameLines) expect(intersects(b.box, l)).toBe(false);
    }
  });

  it('places flow-field annotations clear of the marks they would mask', () => {
    // At print scale the labels are large next to the fixed channel; their backdrops must still not
    // cover the trajectory, its arrows and dots, or the time-slice guides
    for (const p of ['examples/teaser-world-policy.spec.json', 'examples/video-world-model.spec.json', 'tests/fixtures/coverage-primitive-variants-b.json']) {
      const res = compileOk(readSpec(p));
      const report = auditSvg(res.svg, { targetWidthMm: res.spec.meta.targetWidthMm ?? 174 });
      expect(report.issues.filter((i) => i.code === 'text_collision' && /white plate/.test(i.message)).map((i) => i.message), p).toEqual([]);
    }
  });

  it('uses one tick vocabulary on the flow-field axis', () => {
    const res = compileOk(
      spec({
        id: 'r',
        kind: 'row',
        children: [
          { id: 'custom', kind: 'flow_field', label: 'A', leftTag: 'p_{0}', rightTag: 'p_{1}', frameless: true },
          { id: 'mf', kind: 'flow_field', label: 'B', style: 'meanflow', frameless: true },
          { id: 'ode', kind: 'flow_field', label: 'C', frameless: true },
        ],
      }),
    );
    const ticks = (id: string) =>
      leaf(res.svg, id)
        .marks.filter((m) => (m.tag === 'text' || m.tag === 'math') && m.box.y > leaf(res.svg, id).ink.y + leaf(res.svg, id).ink.h)
        .map((m) => m.text);
    expect(ticks('custom')).toEqual(['p0', 'p1']);
    // The default ticks are TeX, like the field's $v$ and $u$
    expect(ticks('mf')).toEqual(['0', 'r', 't', '1']);
    expect(leaf(res.svg, 'mf').marks.filter((m) => m.tag === 'math').map((m) => m.text)).toEqual(expect.arrayContaining(['0', 'r', 't', '1']));
    expect(ticks('ode')).toEqual(['0', '1']);
    // Both end tags share one style
    const ends = leaf(res.svg, 'custom').marks.filter((m) => m.text === 'p0' || m.text === 'p1');
    expect(ends[0].attrs.replace(/x="[^"]*"/, '')).toBe(ends[1].attrs.replace(/x="[^"]*"/, ''));
  });
});

describe('row and panel alignment', () => {
  it('gives top-level panels in a row one height and one title baseline', () => {
    const res = compileOk(readSpec('examples/teaser-world-policy.spec.json'));
    const panels = ['panel_inputs', 'panel_dynamics', 'panel_outputs'].map((id) => res.layout.nodes.get(id)!.rect);
    expect(new Set(panels.map((r) => r.y)).size).toBe(1);
    expect(new Set(panels.map((r) => r.h)).size).toBe(1);
  });

  it('aligns the first title baselines of titled peers in a row or grid row', () => {
    const bio = compileOk(readSpec('examples/bio-protein-design.spec.json'));
    const titleY = (svg: string, id: string, text: string) => leaf(svg, id).marks.find((m) => m.text === text)!.box.y;
    expect(titleY(bio.svg, 'egnn_enc', 'SE(3) Pocket GNN')).toBeCloseTo(titleY(bio.svg, 'mol_diff', 'Pocket-Conditioned 3D Flow'), 0);
    const teaser = compileOk(readSpec('examples/teaser-world-policy.spec.json'));
    const firstTitleLine = (id: string) =>
      Math.min(...leaf(teaser.svg, id).marks.filter((m) => m.tag === 'text' && /font-weight="700"/.test(m.attrs)).map((m) => m.box.y));
    const a = firstTitleLine('vel_field');
    const b = firstTitleLine('action_traj');
    expect(a).toBeCloseTo(b, 0);
  });

  it('centers boxes and graphics of a row on one ink midline', () => {
    const res = compileOk(
      spec({
        id: 'r',
        kind: 'row',
        children: [
          { id: 'm', kind: 'module', label: 'Encoder' },
          { id: 'f', kind: 'flow_field', label: 'A long two line title for the flow field primitive', frameless: true, sublabel: 'caption' },
          { id: 'g', kind: 'graph', label: 'Graph', frameless: true },
        ],
      }),
    );
    const mid = (id: string) => {
      const r = res.layout.nodes.get(id)!.anchorRect;
      return r.y + r.h / 2;
    };
    expect(mid('m')).toBeCloseTo(mid('f'), 0);
    expect(mid('g')).toBeCloseTo(mid('f'), 0);
  });

  /** Baseline of a leaf's title: its first line whose text is the given label. */
  const titleBaseline = (svg: string, id: string, label: string): number => {
    const mark = leaf(svg, id).marks.find((m) => m.tag === 'text' && m.text === label);
    if (!mark) throw new Error(`no title ${label} on ${id}`);
    return parseFloat(/\by="([-\d.]+)"/.exec(mark.attrs)![1]);
  };
  const inkMid = (svg: string, id: string) => {
    const ink = leaf(svg, id).ink;
    return ink.y + ink.h / 2;
  };

  // Frameless graphs, one with a chip on its own line over its title, a framed card and a frameless density.
  const mixedRow = spec({
    id: 'r',
    kind: 'row',
    children: [
      { id: 'g1', kind: 'graph', label: 'Encoder graph', frameless: true },
      { id: 'g2', kind: 'graph', label: 'Decoder graph', frameless: true, badge: 'pretrained' },
      { id: 'f1', kind: 'flow_field', label: 'Flow', style: 'ode' },
      { id: 'd1', kind: 'density', label: 'Energy', frameless: true },
    ],
  });

  it('puts the titles of a mixed row on one baseline: chips, frames and frameless graphics alike', () => {
    const res = compileOk(mixedRow);
    const ys = [
      titleBaseline(res.svg, 'g1', 'Encoder graph'),
      titleBaseline(res.svg, 'g2', 'Decoder graph'),
      titleBaseline(res.svg, 'f1', 'Flow'),
      titleBaseline(res.svg, 'd1', 'Energy'),
    ];
    expect(Math.max(...ys) - Math.min(...ys)).toBeLessThanOrEqual(0.5);
    // The chip sits over its own title, the frame starts right above its own.
    const chip = leaf(res.svg, 'g2').marks.find((m) => m.text === 'pretrained')!.box;
    expect(chip.y + chip.h).toBeLessThan(ys[1] - 17 * 0.74);
    const frame = leaf(res.svg, 'f1').ink;
    expect(ys[2] - frame.y).toBeLessThan(30);
  });

  it('centers frameless graphics on the frames of their row, so all ink shares one midline', () => {
    const res = compileOk(mixedRow);
    for (const id of ['g1', 'g2', 'd1']) expect(inkMid(res.svg, id), id).toBeCloseTo(inkMid(res.svg, 'f1'), 0);
  });

  it('hangs a frameless caption under its own graphic beside a taller frameless peer', () => {
    for (const align of ['center', 'stretch'] as const) {
      const res = compileOk(
        spec({
          id: 'r',
          kind: 'row',
          align,
          children: [
            { id: 'g', kind: 'graph', label: 'Pocket GNN', sublabel: 'scalar and vector features', style: 'gnn', frameless: true },
            {
              id: 'f',
              kind: 'flow_field',
              label: '3D Flow',
              sublabel: 'joint atom types and equivariant coordinates over time',
              style: 'consistency',
              frameless: true,
            },
          ],
        }, { edges: [{ from: 'g', to: 'f' }] }),
      );
      const g = leaf(res.svg, 'g');
      const caption = g.marks.find((m) => m.text === 'scalar and vector features')!;
      const baseline = parseFloat(/ y="([\d.]+)"/.exec(caption.attrs)![1]);
      const fs = res.layout.scale.subFontPx;
      // GAP_CAPTION (7px) plus the caption's ascent, with a pixel of rounding
      expect(baseline - (g.ink.y + g.ink.h), align).toBeLessThanOrEqual(7 + 0.74 * fs + 1);
      // The graphics still share one ink midline, so the edge between them runs straight
      expect(inkMid(res.svg, 'g'), align).toBeCloseTo(inkMid(res.svg, 'f'), 0);
    }
  });

  it('aligns titles in every grid row of mixed primitives', () => {
    const raw = readSpec('tests/fixtures/coverage-primitive-variants-b.json') as {
      root: { columns: number; children: Array<{ id: string; kind: string; label?: string }> };
    };
    const res = compileOk(raw);
    const cards = new Set(['graph', 'flow_field', 'trajectory', 'density', 'token_seq', 'tensor', 'matrix', 'chart_mini', 'volume3d']);
    const { columns, children } = raw.root;
    let rows = 0;
    for (let r = 0; r < children.length; r += columns) {
      const titled = children.slice(r, r + columns).filter((c) => cards.has(c.kind) && c.label);
      if (titled.length < 2) continue;
      rows++;
      const ys = titled.map((c) => titleBaseline(res.svg, c.id, c.label!));
      expect(Math.max(...ys) - Math.min(...ys), `row ${r / columns}`).toBeLessThanOrEqual(0.5);
    }
    expect(rows).toBeGreaterThanOrEqual(4);
  });

  it('measures a card a grid widens at its column width (its chip goes inline, its frame hugs the title)', () => {
    const res = compileOk(readSpec('tests/fixtures/coverage-primitive-variants-b.json'));
    const mlp = leaf(res.svg, 'g_mlp');
    const title = titleBaseline(res.svg, 'g_mlp', 'MLP head');
    const chip = mlp.marks.find((m) => m.text === 'θ')!.box;
    expect(chip.y).toBeLessThan(title);
    expect(chip.y + chip.h).toBeGreaterThan(title - 17 * 0.74);
    expect(title - mlp.ink.y).toBeLessThan(32);
  });

  it('keeps frames that their content fills too little of at their own height, tops and titles aligned', () => {
    const res = compileOk(readSpec('tests/fixtures/probe-tensor-shapes.json'));
    const frame = (id: string) => leaf(res.svg, id).ink;
    expect(frame('t').y).toBeCloseTo(frame('p').y, 1);
    expect(frame('s').y).toBeCloseTo(frame('p').y, 1);
    expect(frame('t').h).toBeLessThan(0.6 * frame('p').h);
    expect(titleBaseline(res.svg, 't', 'Tokens')).toBeCloseTo(titleBaseline(res.svg, 'p', 'Patches'), 1);
    // The caption follows the token strip instead of sinking to a shared bottom line.
    const t = leaf(res.svg, 't');
    const caption = t.marks.find((m) => m.text === 'N=8')!.box;
    const strip = Math.max(...t.marks.filter((m) => m.tag === 'rect' && m.cls === '').map((m) => m.box.y + m.box.h));
    expect(caption.y - strip).toBeLessThan(20);
    // The module after the cards centers on the card next to it, so their edge runs straight.
    expect(inkMid(res.svg, 'm')).toBeCloseTo(inkMid(res.svg, 's'), 0);
  });

  it('gives sibling panels one height only when each fills it, else aligns their tops', () => {
    const res = compileOk(readSpec('tests/fixtures/new-user-tokenizer-trapezoid.json'));
    const rect = (id: string) => res.layout.nodes.get(id)!.rect;
    expect(rect('denoise_panel').y).toBe(rect('cond_panel').y);
    expect(rect('dec_panel').y).toBe(rect('cond_panel').y);
    // The two short panels are close enough to share a height; the tall one keeps its own.
    expect(rect('denoise_panel').h).toBe(rect('dec_panel').h);
    expect(rect('dec_panel').h).toBeLessThan(0.6 * rect('cond_panel').h);
  });

  it('centers a box beside panels on the panel next to it', () => {
    const res = compileOk(readSpec('tests/fixtures/routing-container-edges.json'));
    const r = res.layout.nodes.get('enc')!.rect;
    const input = res.layout.nodes.get('inp')!.anchorRect;
    expect(input.y + input.h / 2).toBeCloseTo(r.y + r.h / 2, 0);
  });

  it('leaves no framed container mostly empty in any example or fixture', () => {
    for (const p of allSpecPaths()) {
      const res = compileOk(readSpec(p));
      for (const sn of res.layout.nodes.values()) {
        if (!sn.isContainer || sn.childrenIds.length === 0 || !containerHasFrame(sn.node as ContainerNode)) continue;
        const kids = sn.childrenIds.map((c) => res.layout.nodes.get(c)!.rect);
        const span = Math.max(...kids.map((k) => k.y + k.h)) - Math.min(...kids.map((k) => k.y));
        expect(span / (sn.rect.h - sn.headerHeight), `${p} ${sn.id}`).toBeGreaterThanOrEqual(0.4);
      }
    }
  }, 30_000);

  it('keeps a widened stack centered on its frame despite a repeat pill and residual lanes on one side', () => {
    const res = compileOk(readSpec('tests/fixtures/new-user-tb-stack-pipeline.json'));
    const cx = (id: string) => {
      const r = res.layout.nodes.get(id)!.rect;
      return r.x + r.w / 2;
    };
    const frame = cx('block');
    for (const id of ['mha', 'add1', 'ln1', 'ffn', 'add2', 'ln2', 'pos_add', 'y_out']) expect(cx(id), id).toBeCloseTo(frame, 0);
  });

  it('sets the repeat pill of a row stack in its header band, clear of the flow leaving its last child', () => {
    const res = compileOk(
      spec(
        {
          id: 'root',
          kind: 'row',
          children: [
            { id: 'inp', kind: 'io', label: 'Input' },
            {
              id: 'blk',
              kind: 'stack',
              layout: 'row',
              title: 'Block',
              repeat: '×4',
              children: [
                { id: 'attn', kind: 'module', label: 'Attention' },
                { id: 'mlp', kind: 'module', label: 'MLP' },
              ],
            },
            { id: 'out', kind: 'io', label: 'Output' },
          ],
        },
        { edges: [{ from: 'inp', to: 'attn' }, { from: 'attn', to: 'mlp' }, { id: 'leave', from: 'mlp', to: 'out' }] },
      ),
    );
    const blk = res.layout.nodes.get('blk')!;
    const hl = containerHeaderLayout(blk.node as ContainerNode, blk, res.layout.scale)!;
    const pill = hl.repeat!;
    const kids = ['attn', 'mlp'].map((id) => res.layout.nodes.get(id)!.rect);
    expect(pill.y + pill.h).toBeLessThanOrEqual(Math.min(...kids.map((k) => k.y)));
    expect(pill.x).toBeGreaterThan(hl.title!.x + hl.title!.w);
    // No strip is reserved beside the last child: the frame closes at its padding
    const mlp = res.layout.nodes.get('mlp')!.rect;
    expect(blk.rect.x + blk.rect.w - (mlp.x + mlp.w)).toBeLessThanOrEqual(12.5);
    // The connector leaving the stack runs straight to the next box
    const path = new RegExp('data-a2f-edge="leave"[^>]*>\\s*<path\\sd="([^"]+)"').exec(res.svg)![1];
    expect(path, path).toMatch(/^M [\d.]+ [\d.]+ L [\d.]+ [\d.]+$/);
  });

  it('lines up parallel streams as columns', () => {
    const res = compileOk(readSpec('examples/multimodal-transformer.spec.json'));
    const pairs = [
      ['img_patches', 'text_tokens'],
      ['patch_embed', 'tok_embed'],
      ['vis_enc', 'txt_enc'],
    ];
    for (const [a, b] of pairs) {
      const ra = res.layout.nodes.get(a)!.rect;
      const rb = res.layout.nodes.get(b)!.rect;
      expect(ra.x).toBeCloseTo(rb.x, 0);
      expect(ra.w).toBeCloseTo(rb.w, 0);
    }
  });
});

describe('row bands', () => {
  const card = (top: number, mid: number, bottom: number, head = 9) => ({ h: top + mid + bottom, bands: { top, mid, bottom, head }, titled: true, framed: true });

  it('grows a frame to a taller level only while its content fills enough of it', () => {
    expect(levelOf([120, 300], 100, 80)).toBe(120);
    expect(levelOf([300], 100, 80)).toBe(100);
    expect(levelOf([100 + 80 / EQUAL_HEIGHT_FILL - 80], 100, 80)).toBeCloseTo(100 + 80 / EQUAL_HEIGHT_FILL - 80, 6);
  });

  it('shares one height between well-filled frames and keeps uneven ones at their own', () => {
    const even = rowBands([card(40, 100, 20), card(40, 80, 20)]);
    expect(even.titles!.equal).toBe(true);
    expect(even.tops).toEqual([0, 0]);
    const uneven = rowBands([card(40, 300, 20), card(40, 30, 20)]);
    expect(uneven.titles!.equal).toBe(false);
    expect(uneven.height).toBe(360);
    expect(rowBands([card(40, 300, 20), card(40, 30, 20)], true).titles!.equal).toBe(true);
  });

  it('puts every title under the largest space any peer needs above its title', () => {
    const rb = rowBands([card(40, 100, 20), card(70, 100, 20, 39), { h: 90, bands: { top: 32, mid: 56, bottom: 2, head: 2 }, titled: true }]);
    const g = rb.titles!;
    expect(g.head).toBe(39);
    // Frames start where the framed peer with the most room above its title needs them to.
    expect(g.frameTop).toBe(0);
  });
});

describe('type and stroke scale', () => {
  for (const p of allSpecPaths().filter((f) => f.startsWith('examples/'))) {
    it(`${p}: node text uses at most three sizes and frames one width per emphasis level`, () => {
      const res = compileOk(readSpec(p));
      const sizes = new Set<string>();
      const frames = new Set<string>();
      for (const g of leafGroups(res.svg).filter(OWNED)) {
        for (const m of g.marks) {
          const fs = /font-size="([\d.]+)"/.exec(m.attrs);
          if (m.tag === 'text' && fs) sizes.add(fs[1]);
          const sw = /stroke-width="([\d.]+)"/.exec(m.attrs);
          if (m.cls === 'a2f-shape' && sw && !/stroke="none"/.test(m.attrs)) frames.add(sw[1]);
        }
      }
      expect([...sizes].length, [...sizes].join(',')).toBeLessThanOrEqual(3);
      expect([...frames].length, [...frames].join(',')).toBeLessThanOrEqual(3);
    });
  }
});

describe('theme stroke scale', () => {
  it('draws the inner marks of every primitive on the stroke scale of the theme', () => {
    // Micro icons, like emblems and chips, are glyphs drawn at their own weight: left out
    const raw = JSON.parse(JSON.stringify(readSpec('tests/fixtures/coverage-primitive-variants-b.json'), (k, v) => (k === 'icon' ? undefined : v))) as {
      meta: Record<string, unknown>;
    };
    const widths = (palette: string) => {
      const res = compileOk({ ...raw, meta: { ...raw.meta, palette } });
      return leafGroups(res.svg)
        .filter(OWNED)
        .flatMap((g) => {
          const glyphs = g.marks.filter((m) => m.cls === 'a2f-emblem' || m.cls === 'a2f-badge').map((m) => m.box);
          return g.marks.filter((m) => m.tag !== 'text' && m.tag !== 'math' && !glyphs.some((e) => inside(m.box, e, 1)));
        })
        .map((m) => /stroke-width="([\d.]+)"/.exec(m.attrs))
        .filter((m): m is RegExpExecArray => m !== null)
        .map((m) => parseFloat(m[1]));
    };
    const regular = widths('showlab');
    const thin = widths('austere');
    expect(thin.length).toBe(regular.length);
    const ratio = PALETTES.austere.stroke.frame / PALETTES.showlab.stroke.frame;
    // Every mark is drawn thinner on the austere scale, in proportion (within rounding)
    for (let i = 0; i < thin.length; i++) expect(thin[i], `mark ${i}`).toBeLessThanOrEqual(regular[i] * ratio + 0.11);
  });
});

// ── Palettes ──

function lin(c: number): number {
  const v = c / 255;
  return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
}

function lab(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1), 16);
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map(lin);
  const X = (0.4124 * r + 0.3576 * g + 0.1805 * b) / 0.95047;
  const Y = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  const Z = (0.0193 * r + 0.1192 * g + 0.9505 * b) / 1.08883;
  const f = (t: number) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  return [116 * f(Y) - 16, 500 * (f(X) - f(Y)), 200 * (f(Y) - f(Z))];
}

/** CIEDE2000 color difference. */
function deltaE(h1: string, h2: string): number {
  const [L1, a1, b1] = lab(h1);
  const [L2, a2, b2] = lab(h2);
  const C1 = Math.hypot(a1, b1);
  const C2 = Math.hypot(a2, b2);
  const Cb = (C1 + C2) / 2;
  const G = 0.5 * (1 - Math.sqrt(Cb ** 7 / (Cb ** 7 + 25 ** 7)));
  const a1p = (1 + G) * a1;
  const a2p = (1 + G) * a2;
  const C1p = Math.hypot(a1p, b1);
  const C2p = Math.hypot(a2p, b2);
  const hue = (b: number, a: number) => (b === 0 && a === 0 ? 0 : ((Math.atan2(b, a) * 180) / Math.PI + 360) % 360);
  const h1p = hue(b1, a1p);
  const h2p = hue(b2, a2p);
  let dhp = 0;
  if (C1p * C2p !== 0) {
    dhp = h2p - h1p;
    if (dhp > 180) dhp -= 360;
    else if (dhp < -180) dhp += 360;
  }
  const dLp = L2 - L1;
  const dCp = C2p - C1p;
  const dHp = 2 * Math.sqrt(C1p * C2p) * Math.sin((dhp * Math.PI) / 360);
  const Lbp = (L1 + L2) / 2;
  const Cbp = (C1p + C2p) / 2;
  let hbp = h1p + h2p;
  if (C1p * C2p !== 0) {
    if (Math.abs(h1p - h2p) > 180) hbp += h1p + h2p < 360 ? 360 : -360;
    hbp /= 2;
  }
  const rad = (d: number) => (d * Math.PI) / 180;
  const T = 1 - 0.17 * Math.cos(rad(hbp - 30)) + 0.24 * Math.cos(rad(2 * hbp)) + 0.32 * Math.cos(rad(3 * hbp + 6)) - 0.2 * Math.cos(rad(4 * hbp - 63));
  const dTh = 30 * Math.exp(-(((hbp - 275) / 25) ** 2));
  const Rc = 2 * Math.sqrt(Cbp ** 7 / (Cbp ** 7 + 25 ** 7));
  const Sl = 1 + (0.015 * (Lbp - 50) ** 2) / Math.sqrt(20 + (Lbp - 50) ** 2);
  const Sc = 1 + 0.045 * Cbp;
  const Sh = 1 + 0.015 * Cbp * T;
  const Rt = -Math.sin(rad(2 * dTh)) * Rc;
  return Math.sqrt((dLp / Sl) ** 2 + (dCp / Sc) ** 2 + (dHp / Sh) ** 2 + Rt * (dCp / Sc) * (dHp / Sh));
}

/** Distance of two roles in a grayscale print: border lightness, and fill lightness weighted for its area. */
function grayDistance(a: { stroke: string; fill: string }, b: { stroke: string; fill: string }): number {
  return Math.hypot(lab(a.stroke)[0] - lab(b.stroke)[0], 2.2 * (lab(a.fill)[0] - lab(b.fill)[0]));
}

const CHROMATIC = ['primary', 'trainable', 'frozen', 'aux', 'accent', 'highlight', 'danger'] as const;
const CORE = ['primary', 'trainable', 'frozen', 'aux'] as const;

describe('palettes', () => {
  // focus tells roles apart by nothing but the one accent (tests/guided.test.ts)
  for (const [name, p] of Object.entries(PALETTES).filter(([n]) => n !== 'focus')) {
    it(`${name}: every semantic role has its own hue and its own gray`, () => {
      for (let i = 0; i < CHROMATIC.length; i++) {
        for (let j = i + 1; j < CHROMATIC.length; j++) {
          const a = p.roles[CHROMATIC[i]];
          const b = p.roles[CHROMATIC[j]];
          const pair = `${CHROMATIC[i]}/${CHROMATIC[j]}`;
          expect(deltaE(a.stroke, b.stroke), `${pair} stroke ΔE`).toBeGreaterThanOrEqual(15);
          expect(grayDistance(a, b), `${pair} gray`).toBeGreaterThanOrEqual(7.5);
        }
        for (const gray of ['neutral', 'muted'] as const) {
          expect(deltaE(p.roles[CHROMATIC[i]].stroke, p.roles[gray].stroke), `${CHROMATIC[i]}/${gray}`).toBeGreaterThanOrEqual(10);
        }
      }
      for (let i = 0; i < CORE.length; i++) {
        for (let j = i + 1; j < CORE.length; j++) {
          const a = p.roles[CORE[i]];
          const b = p.roles[CORE[j]];
          expect(grayDistance(a, b), `${CORE[i]}/${CORE[j]} gray`).toBeGreaterThanOrEqual(12);
          // Cards and frameless graphics draw roles as strokes on white: strokes alone must separate,
          // by the step the audit's grayscale check asks of two outlines.
          expect(Math.abs(lab(a.stroke)[0] - lab(b.stroke)[0]), `${CORE[i]}/${CORE[j]} stroke lightness`).toBeGreaterThanOrEqual(GRAY_STEP.outline);
          // Filled boxes and legend swatches must separate by their fills alone too, at both gradient ends.
          expect(Math.abs(lab(a.fill)[0] - lab(b.fill)[0]), `${CORE[i]}/${CORE[j]} fill lightness`).toBeGreaterThanOrEqual(GRAY_STEP.fill);
          const end = (r: typeof a) => lab(r.fillEnd ?? r.fill)[0];
          expect(Math.abs(end(a) - end(b)), `${CORE[i]}/${CORE[j]} fill end lightness`).toBeGreaterThanOrEqual(GRAY_STEP.fill);
        }
      }
    });

    it(`${name}: role text and chips stay legible`, () => {
      const relLum = (hex: string) => {
        const n = parseInt(hex.slice(1), 16);
        const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map(lin);
        return 0.2126 * r + 0.7152 * g + 0.0722 * b;
      };
      const contrast = (x: string, y: string) => {
        const [l1, l2] = [relLum(x), relLum(y)].sort((s, t) => t - s);
        return (l1 + 0.05) / (l2 + 0.05);
      };
      for (const role of CHROMATIC) {
        const rs = p.roles[role];
        expect(contrast(rs.text, rs.fillEnd ?? rs.fill), `${role} text`).toBeGreaterThanOrEqual(7);
        expect(contrast(rs.subtext, rs.fillEnd ?? rs.fill), `${role} subtext`).toBeGreaterThanOrEqual(4.5);
        expect(contrast(rs.badgeText, rs.badgeFill), `${role} chip`).toBeGreaterThanOrEqual(4.5);
        expect(contrast(rs.stroke, '#FFFFFF'), `${role} stroke`).toBeGreaterThanOrEqual(2.8);
      }
    });

    it(`${name}: one stroke scale and one radius scale`, () => {
      const s = p.stroke;
      expect(s.hairline).toBeLessThan(s.thin);
      expect(s.thin).toBeLessThan(s.frame);
      expect(s.frame).toBeLessThan(s.emphasis);
      expect(p.radius.sm).toBeLessThan(p.radius.md);
      expect(p.radius.md).toBeLessThan(p.radius.lg);
    });
  }
});

describe('legend', () => {
  const root = {
    id: 'r',
    kind: 'row',
    children: [
      { id: 'enc', kind: 'trapezoid', label: 'Encoder', role: 'frozen', emphasis: 'solid' },
      { id: 'enc2', kind: 'module', label: 'Encoder 2', role: 'frozen', emphasis: 'solid' },
      { id: 'dit', kind: 'module', label: 'DiT', role: 'trainable' },
      { id: 'goal', kind: 'io', label: 'Goal', role: 'primary', dashed: true },
      { id: 'tok', kind: 'token_seq', label: 'Tokens', groups: [{ count: 3, role: 'aux' }] },
      { id: 'plain', kind: 'module', label: 'Plain' },
    ],
  };
  const edges = [
    { from: 'enc', to: 'enc2' },
    { from: 'goal', to: 'dit', kind: 'cond' },
  ];

  it('derives an automatic legend from the roles and edge kinds the figure uses', () => {
    const v = validateFigureSpec(spec(root, { edges, legend: 'auto' }));
    expect(v.validation.valid).toBe(true);
    const entries = resolveLegend(v.spec!);
    expect(entries.map((e) => e.role ?? e.edgeKind)).toEqual(['primary', 'trainable', 'frozen', 'aux', 'cond']);
  });

  it('draws each swatch the way its nodes are drawn', () => {
    const res = compileOk(spec(root, { edges, legend: 'auto' }));
    const legend = /<g id="layer-legend">([\s\S]*?)<\/g>/.exec(res.svg)![1];
    const swatches = legend.match(/<(rect|line) class="a2f-legend-swatch"[^>]*>/g)!;
    const frozen = PALETTES.showlab.roles.frozen;
    expect(swatches[2]).toContain(`fill="${roleSolidFill(frozen)}"`);
    expect(swatches[2]).not.toContain('stroke=');
    expect(swatches[0]).toContain('stroke-dasharray');
    expect(swatches[3]).toMatch(/width="16"/);
    expect(swatches[4]).toContain('<line');
    // An edge sample ends the way the edge's line does: dashed kinds square, a solid flow round
    expect(swatches[4]).toContain('stroke-linecap="butt"');
  });

  it('wraps a long legend into rows instead of widening the figure', () => {
    const many = ['primary', 'trainable', 'frozen', 'aux', 'accent', 'highlight', 'danger'].map((r) => ({
      label: `A fairly long legend label for ${r}`,
      role: r,
    }));
    const kids = many.map((m, i) => ({ id: `n${i}`, kind: 'module', label: `N${i}`, role: m.role }));
    const res = compileOk(spec({ id: 'r', kind: 'row', children: kids }, { legend: many }));
    const noLegend = compileOk(spec({ id: 'r', kind: 'row', children: kids }));
    expect(res.layout.width).toBe(noLegend.layout.width);
    expect(res.layout.legendRect!.h).toBeGreaterThan(24);
    const legend = /<g id="layer-legend">([\s\S]*?)<\/g>/.exec(res.svg)![1];
    const texts = [...legend.matchAll(/<text x="([\d.]+)" y="([\d.]+)"[^>]*>([^<]*)<\/text>/g)];
    expect(texts.length).toBe(7);
    expect(new Set(texts.map((t) => t[2])).size).toBeGreaterThan(1);
    for (const t of texts) {
      expect(parseFloat(t[1]) + measureTextWidth(t[3], res.layout.scale.subFontPx)).toBeLessThanOrEqual(res.layout.width);
    }
  });

  it('draws a role swatch like its leaves even when panels share the role', () => {
    const v = validateFigureSpec(
      spec(
        { id: 'p', kind: 'panel', title: 'Core', role: 'trainable', children: [{ id: 'm', kind: 'module', label: 'DiT', role: 'trainable', emphasis: 'solid' }] },
        { legend: 'auto' },
      ),
    );
    const res = compileOk(v.spec);
    const legend = /<g id="layer-legend">([\s\S]*?)<\/g>/.exec(res.svg)![1];
    expect(legend).toContain(`fill="${roleSolidFill(PALETTES.showlab.roles.trainable)}"`);
  });

  it('draws tinted panels, attention arcs and matrix cells in the legend as the figure draws them', () => {
    const res = compileOk(
      spec(
        {
          id: 'r',
          kind: 'row',
          children: [
            { id: 'p', kind: 'panel', title: 'Inputs', role: 'primary', frame: 'tinted', children: [{ id: 'm', kind: 'module', label: 'Encoder' }] },
            { id: 'tok', kind: 'token_seq', label: 'Tokens', role: 'accent', attentionArcs: true, frameless: true, groups: [{ count: 4, role: 'aux' }] },
            { id: 'mx', kind: 'matrix', label: 'Mask', role: 'danger', rows: 4, cols: 4, pattern: 'causal', frameless: true },
          ],
        },
        { legend: 'auto' },
      ),
    );
    const legend = /<g id="layer-legend">([\s\S]*?)<\/g>/.exec(res.svg)![1];
    const pal = PALETTES.showlab.roles;
    // The tinted panel: its wash and stroke, in the panel and in its swatch
    expect(res.svg).toContain(`fill="${areaTint(pal.primary)}"`);
    expect(legend).toMatch(new RegExp(`a2f-legend-swatch"[^>]*fill="${areaTint(pal.primary)}" stroke="${pal.primary.stroke}"`));
    // The token strip's arcs, at the strip's opacity
    expect(legend).toMatch(new RegExp(`<path class="a2f-legend-swatch"[^>]*stroke="${pal.accent.stroke}"[^>]*opacity="0.62"`));
    // Matrix cells shaded like the matrix
    expect(legend).toMatch(new RegExp(`<rect class="a2f-legend-swatch"[^>]*fill="${pal.danger.stroke}" fill-opacity="0.40"`));
    // The audit finds every entry drawn in the figure
    const report = auditSvg(res.svg, { targetWidthMm: 174 });
    expect(report.issues.filter((i) => i.code === 'legend_unused_entry' || i.code === 'legend_swatch_mismatch').map((i) => i.message)).toEqual([]);
  });

  it('balances legend rows instead of leaving one entry alone on the last row', () => {
    const entries = Array.from({ length: 7 }, (_, i) => ({ label: `Entry number ${i}`, role: 'primary' as const }));
    const w = legendItemWidth(entries[0], 16);
    const rows = legendRows(entries, 16, 6 * w - 22 + 1);
    expect(rows.length).toBe(2);
    expect(Math.min(...rows.map((r) => r.length))).toBeGreaterThanOrEqual(3);
  });

  it('warns when an explicit legend misses a used role or lists an unused one', () => {
    const v = validateFigureSpec(spec(root, { edges, legend: [{ label: 'Frozen', role: 'frozen' }, { label: 'Danger', role: 'danger' }] }));
    const w = v.validation.warnings.join('\n');
    expect(w).toContain('role "trainable"');
    expect(w).toContain('role "danger"');
    expect(w).toContain('edge kind "cond"');
    expect(w).not.toContain('role "neutral"');
  });
});

describe('text wrapping', () => {
  it('balances wrapped lines instead of leaving an orphan', () => {
    const lines = balancedWrap('Teacher Rollout vs Student Policy and More', 240, 18, false);
    expect(lines.length).toBe(2);
    const widths = lines.map((l) => measureTextWidth(l, 18));
    expect(Math.min(...widths) / Math.max(...widths)).toBeGreaterThan(0.6);
  });

  it('breaks a word only when no box could hold it, never because reflow narrowed the wrap width', () => {
    const w = measureTextWidth('Decoder', 30, { bold: true });
    // Reflow narrows a preferred wrap width; the word still fits the width it narrows, so it stays whole
    const reflowed = withTypesetting({ wrapScale: 0.6 }, () => balancedWrap('VAE Decoder', reflowWidth(w + 10), 30, true));
    expect(reflowed).toEqual(['VAE', 'Decoder']);
    // A word wider than any width the text could get is broken to fit
    const long = withTypesetting({ wrapScale: 0.6 }, () => balancedWrap('SpatiotemporalTransformerBlock', reflowWidth(w + 10), 30, true));
    expect(long.length).toBeGreaterThan(1);
    for (const line of long) expect(measureTextWidth(line, 30, { bold: true })).toBeLessThanOrEqual(reflowWidth(w + 10) / 0.6 + 0.5);
  });

  it('never splits inline math and keeps operators and conjunctions off the wrong line end', () => {
    expect(wrapWords('Dynamics $v_\\theta(z_t, a_t, c)$')).toEqual(['Dynamics', '$v_\\theta(z_t, a_t, c)$']);
    expect(wrapWords('a = b → c & d + e')).toEqual(['a', '= b', '→ c &', 'd +', 'e']);
  });

  it('breaks captions at their list separators, drops the separator there and never starts a line with "&" or "+"', () => {
    const fs = 18.53;
    const cases: Array<[string, number, boolean, string[]]> = [
      ['4-Step ODE Transport · AdaLN Conditioning', 260, false, ['4-Step ODE Transport', 'AdaLN Conditioning']],
      ['Teacher Rollout vs Student Policy · 7-DoF Δpose', 290, false, ['Teacher Rollout vs Student Policy', '7-DoF Δpose']],
      ['2D RoPE · KV-Cached Attention', 200, false, ['2D RoPE', 'KV-Cached Attention']],
      ['Joint Atom Types & Equivariant Coords', 230, false, ['Joint Atom Types &', 'Equivariant Coords']],
      ['Video + Pose + Action Tokens', 220, true, ['Video + Pose +', 'Action Tokens']],
    ];
    for (const [text, w, bold, lines] of cases) expect(balancedWrap(text, w, fs, bold), text).toEqual(lines);
    // At any width, no line starts or ends with a separator and none starts with a conjunction
    for (const [text, , bold] of cases) {
      for (let w = 90; w <= 420; w += 15) {
        for (const l of balancedWrap(text, w, fs, bold)) {
          expect(l, `${text} @${w}`).not.toMatch(/^[·&+]|[·]$/);
        }
      }
    }
    // A segment too wide for any line still wraps word by word, keeping the separator mid-line
    const long = balancedWrap('Instantaneous v vs Average Chord u · ×L AdaLN DiT Blocks', 150, fs, false);
    expect(long.length).toBeGreaterThan(2);
    for (const l of long) expect(l).not.toMatch(/^·|·$/);
  });
});

