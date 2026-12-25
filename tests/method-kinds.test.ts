import { applyFigurePatch } from '../src/spec/patch.js';
import { usedRolesAndEdges } from '../src/compiler/emit/legend.js';
import { validateFigureSpec } from '../src/spec/validate.js';
import { withoutLoops } from '../src/compiler/router.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PNG } from 'pngjs';
import { describe, expect, it } from 'vitest';
import { PALETTES, auditSvg, compileFigureSpec } from '../src/index.js';

const compile = (spec: unknown) => {
  const c = compileFigureSpec(spec);
  if (!c.ok) throw new Error(c.validation.errors.join('\n'));
  return c;
};

const base = {
  id: 'net',
  kind: 'col',
  children: [
    { id: 'x', kind: 'text', label: 'in' },
    { id: 'f', kind: 'module', label: 'layer' },
    { id: 'add', kind: 'op', symbol: '+' },
    { id: 'y', kind: 'text', label: 'out' },
  ],
};
const edges = [
  { from: 'x', to: 'f' },
  { from: 'f', to: 'add' },
  { from: 'add', to: 'y' },
  { id: 'skip', from: 'x', to: 'add', kind: 'residual', label: 'identity' },
];
const variants = (extra: Record<string, unknown> = {}, cases?: unknown[]) => ({
  meta: { claim: 'c', palette: 'focus' },
  root: { id: 'v', kind: 'variants', base, edges, cases: cases ?? [{ id: 'a', title: 'Plain', hide: ['add'] }, { id: 'b', title: 'Residual' }], ...extra },
});

describe('variants', () => {
  it('keeps every copy in register, whatever the cases change', () => {
    const c = compile(variants({}, [{ id: 'a', title: 'Plain', hide: ['add'], changes: { f: { label: 'a much longer name for this layer' } } }, { id: 'b', title: 'Residual' }]));
    const at = (id: string) => c.layout.nodes.get(id)!.rect;
    const dx = at('v.b.f').x - at('v.a.f').x;
    for (const n of ['x', 'f', 'add', 'y']) {
      const [p, q] = [at(`v.a.${n}`), at(`v.b.${n}`)];
      expect([q.x - p.x, q.y, q.w, q.h].map((v) => Math.round(v * 10) / 10)).toEqual([dx, p.y, p.w, p.h].map((v) => Math.round(v * 10) / 10));
    }
  });

  it('draws nothing for a hidden node and joins up the flow through it, not its side connections', () => {
    const c = compile(variants());
    expect(c.svg).not.toContain('data-a2f-id="v.a.add"');
    expect(c.svg).toContain('data-a2f-id="v.b.add"');
    const ends = c.edges.filter((e) => e.spec.from.startsWith('v.a.')).map((e) => `${e.spec.from}>${e.spec.to}`);
    expect(ends).toEqual(['v.a.x>v.a.f', 'v.a.f>v.a.y']);
    expect(c.edges.find((e) => e.spec.to === 'v.a.y')!.points.length).toBe(2);
  });

  it('gives the accent to what differs, in the focus case only', () => {
    const c = compile(variants());
    expect(c.layout.nodes.get('v.b.add')!.node.role).toBe('accent');
    expect(c.layout.nodes.get('v.b.f')!.node.role).toBeUndefined();
    expect(c.edges.filter((e) => e.spec.role === 'accent').every((e) => e.spec.from.startsWith('v.b.'))).toBe(true);
    const first = compile(variants({ focus: 'a' }, [{ id: 'a', hide: ['add'], changes: { y: { label: 'z' } } }, { id: 'b' }]));
    expect(first.layout.nodes.get('v.a.y')!.node.role).toBe('accent');
    expect(first.layout.nodes.get('v.b.add')!.node.role).toBeUndefined();
  });

  it.each([
    [{ cases: [{ id: 'a' }] }, 'needs 2 to 5 cases'],
    [{ cases: [{ id: 'a', hide: ['ad'] }, { id: 'b' }] }, 'no node "ad" in the base'],
    [{ cases: [{ id: 'a', changes: { f: { kind: 'io' } } }, { id: 'b' }] }, 'a case cannot change "kind"'],
    [{ cases: [{ id: 'a', dropEdges: ['skp'] }, { id: 'b' }] }, 'no edge "skp" in the base'],
    [{ focus: 'z' }, 'focus must name a case'],
  ])('reports %j', (extra, message) => {
    const c = compileFigureSpec(variants(extra));
    expect(c.ok).toBe(false);
    expect(c.validation.errors.join('\n')).toContain(message);
  });
});

describe('onAxis', () => {
  it('keeps the main line of a row straight past a box with an input above it', () => {
    const row = (onAxis: boolean) =>
      compile({
        meta: { claim: 'c', palette: 'focus' },
        root: { id: 'r', kind: 'row', children: [{ id: 'a', kind: 'module', label: 'A' }, { id: 'c', kind: 'col', children: [{ id: 'in', kind: 'text', label: '17' }, { id: 'p', kind: 'module', label: 'P', ...(onAxis ? { onAxis } : {}) }] }, { id: 'b', kind: 'cells', rows: [['', '', '']], spans: [{ from: 0, to: 1, label: 'run' }] }] },
        edges: [{ from: 'a', to: 'p' }, { from: 'p', to: 'b' }, { from: 'in', to: 'p' }],
      }).edges.map((e) => e.points.length);
    expect(row(true)).toEqual([2, 2, 2]);
    expect(Math.max(...row(false))).toBeGreaterThan(2);
  });
});

describe('cells', () => {
  it('draws the contents it is given, and hides what is masked', () => {
    const c = compile({ meta: { claim: 'c' }, root: { id: 't', kind: 'cells', rows: [['the', { text: 'secret', mark: 'masked' }, 3]] } });
    const texts = [...c.svg.matchAll(/<text[^>]*>([^<]*)<\/text>/g)].map((m) => m[1]);
    expect(texts).toEqual(['the', '3']);
  });

  it('reports labels that do not match the rows, and shading without numbers', () => {
    const w = compile({ meta: { claim: 'c' }, root: { id: 't', kind: 'cells', shade: true, rowLabels: ['a'], rows: [['x'], ['y']] } }).validation.warnings.join('\n');
    expect(w).toContain('1 row labels for 2 rows');
    expect(w).toContain('shade colors cells by their number');
  });
});

describe('tables drawn as peers', () => {
  it('line up their columns, so a row can be followed from one to the next', () => {
    const t = (id: string, row: string[]) => ({ id, kind: 'cells', peer: 'mem', rows: [row] });
    const c = compile({ meta: { claim: 'c' }, root: { id: 'r', kind: 'col', children: [t('a', ['Four', 'score']), t('b', ['a', 'considerably'])] } });
    const widths = (id: string) => [...c.svg.split(`data-a2f-id="${id}"`)[1].split('</g>')[0].matchAll(/<rect[^>]*width="([\d.]+)"[^>]*stroke-width/g)].map((m) => m[1]);
    expect(widths('a').length).toBeGreaterThan(1);
    expect(widths('a')).toEqual(widths('b'));
  });
});

describe('the vivid palette', () => {
  it('backs a label with the color it stands on, and colors cells one by one', () => {
    const c = compile({
      meta: { claim: 'c', palette: 'vivid' },
      root: { id: 'p', kind: 'panel', title: 'T', layout: 'row', children: [{ id: 'a', kind: 'cells', rows: [[{ text: 'x', role: 'aux' }, 'y']] }, { id: 'b', kind: 'module', label: 'b' }] },
      edges: [{ from: 'a', to: 'b', label: 'send' }],
    });
    expect(c.svg.split('a2f-edge-label')[1]).toContain(`fill="${PALETTES.vivid.panelFill}"`);
    expect(c.svg).toContain(`fill="${PALETTES.vivid.roles.aux.fill}"`);
  });
});

describe('the focus palette', () => {
  const chroma = (hex: string) => {
    const v = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
    return Math.max(...v) - Math.min(...v);
  };
  it('has color in accent (and its opposite, danger) only', () => {
    for (const [role, rs] of Object.entries(PALETTES.focus.roles)) {
      const colored = ['accent', 'highlight', 'danger'].includes(role);
      for (const c of [rs.fill, rs.stroke, rs.text]) expect(chroma(c) > 0, `${role} ${c}`).toBe(colored);
    }
  });
});

describe('pictures', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'a2f-pic-'));
  fs.writeFileSync(path.join(dir, 'wide.png'), PNG.sync.write(new PNG({ width: 300, height: 100 })));
  const draw = (extra: object) => {
    const c = compileFigureSpec(
      { meta: { claim: 'c', targetWidthMm: 174 }, root: { id: 'r', kind: 'row', children: [{ id: 'p', kind: 'asset', src: 'wide.png', aspect: 'natural', widthMm: 60, frameless: true, ...extra }, { id: 'm', kind: 'module', label: 'Net' }] }, edges: [{ from: 'p', to: 'm' }] },
      { assetBaseDir: dir },
    );
    if (!c.ok) throw new Error(c.validation.errors.join('\n'));
    return { box: c.layout.nodes.get('p')!.anchorRect, c };
  };

  it('keep the shape of the file at the width they are given', () => {
    const { box } = draw({});
    expect(box.w / 7.5).toBeCloseTo(60, 0);
    expect(box.w / box.h).toBeCloseTo(3, 1);
  });

  it('show the part asked for, and take only its room', () => {
    const { box, c } = draw({ crop: [0, 0, 0.5, 1] });
    expect(box.w / box.h).toBeCloseTo(1.5, 1);
    const a = auditSvg(c.svg);
    expect(a.issues.filter((i) => i.severity === 'hard')).toEqual([]);
  });

  it('say so when the file cannot be read', () => {
    expect(draw({ src: 'none.png' }).c.validation.warnings.join()).toContain('drawn at 4:3');
  });
});

describe('what helps a method figure', () => {
  const fig = (children: unknown[], edges: unknown[]) => ({ meta: { claim: 'c' }, root: { id: 'r', kind: 'row', children }, edges });
  const box = (id: string) => ({ id, kind: 'module', label: id });
  const warned = (spec: unknown) => compile(spec).validation.warnings.join('\n');

  it('names an input that no arrow leaves', () => {
    const flow = [{ from: 'a', to: 'b' }, { from: 'b', to: 'c' }];
    expect(warned(fig([box('a'), box('b'), box('c'), { id: 'views', kind: 'tensor', label: 'views' }], flow))).toContain('no arrow reaches or leaves "views"');
    // Reached through its panel, or one picture among many: fine
    expect(warned(fig([box('a'), box('b'), { id: 'p', kind: 'panel', children: [box('c'), box('d')] }], [{ from: 'a', to: 'b' }, { from: 'b', to: 'p' }]))).not.toContain('no arrow');
    expect(warned(fig([box('a'), box('b')], []))).not.toContain('no arrow');
  });

  it('draws a zoom as two lines that take no route', () => {
    const c = compile({ meta: { claim: 'c' }, root: { id: 'r', kind: 'col', children: [box('small'), { id: 'big', kind: 'panel', title: 'Inside', children: [box('x'), box('y')] }] }, edges: [{ from: 'x', to: 'y' }, { from: 'small', to: 'big', kind: 'zoom' }] });
    expect(c.edges.map((e) => e.spec.kind)).toEqual(['flow']);
    expect(c.svg.match(/<g class="a2f-zoom[^>]*>(.*?)<\/g>/)![1].match(/<path/g)).toHaveLength(2);
    expect(auditSvg(c.svg).issues.filter((i) => i.severity === 'hard')).toEqual([]);
  });

  it('marks points on a picture where they are said to be, with the label on top', () => {
    const c = compile(fig([{ id: 'p', kind: 'asset', label: 'Frame', aspect: '1:1', widthMm: 30, frameless: true, labelSide: 'top', tag: '$t_1$', marks: [{ at: [0.25, 0.75], label: 'P' }, { at: [0.9, 0.5], shape: 'box', size: [0.1, 0.2] }] }, box('m')], [{ from: 'p', to: 'm' }]));
    const im = c.layout.nodes.get('p')!.anchorRect;
    const dot = /<g class="a2f-marks[^>]*><circle cx="([\d.]+)" cy="([\d.]+)"/.exec(c.svg)!;
    expect(Number(dot[1])).toBeCloseTo(im.x + im.w * 0.25, 0);
    expect(im.w / 7.5).toBeCloseTo(30, 0);
    expect(im.y - c.layout.nodes.get('p')!.rect.y).toBeGreaterThan(15);
    expect(auditSvg(c.svg).issues.filter((i) => i.severity === 'hard' && i.code !== 'unresolved_asset')).toEqual([]);
  });
});

describe('fixes from the second practice', () => {
  const box = (id: string, more = {}) => ({ id, kind: 'module', label: id, ...more });
  it('cuts a loop out of a path', () => {
    const p = (x: number, y: number) => ({ x, y });
    expect(withoutLoops([p(0, 0), p(50, 0), p(50, 30), p(20, 30), p(20, -20), p(90, -20)])).toEqual([p(0, 0), p(20, 0), p(20, -20), p(90, -20)]);
    const straight = [p(0, 0), p(50, 0), p(50, 30)];
    expect(withoutLoops(straight)).toEqual(straight);
  });

  it('reports a connector that crosses itself', () => {
    const c = compile({ meta: { claim: 'c' }, root: { id: 'r', kind: 'row', children: [box('a'), box('b')] }, edges: [{ from: 'a', to: 'b', id: 'e' }] });
    const d = /(data-a2f-edge="e"[\s\S]*?<path[^>]* d=")([^"]+)"/.exec(c.svg)!;
    const [, x0, y0, x1] = /M ([\d.]+) ([\d.]+).*?([\d.]+) [\d.]+$/.exec(d[2])!.map(Number);
    const m = (x0 + x1) / 2;
    const looped = c.svg.replace(d[2], `M ${x0} ${y0} L ${m + 6} ${y0} L ${m + 6} ${y0 + 12} L ${m - 6} ${y0 + 12} L ${m - 6} ${y0 - 12} L ${m + 10} ${y0 - 12} L ${m + 10} ${y0} L ${x1} ${y0}`);
    expect(auditSvg(looped).issues.map((i) => i.code)).toContain('connector_loop');
    expect(auditSvg(c.svg).issues.map((i) => i.code)).not.toContain('connector_loop');
  });

  it('keeps a formula with a low subscript inside its chip', () => {
    const c = compile({ meta: { claim: 'c' }, root: { id: 'p', kind: 'asset', aspect: '1:1', widthMm: 40, frameless: true, marks: [{ at: [0.2, 0.8], label: '$L_{\\mathrm{depth}}$' }] }, edges: [] });
    expect(auditSvg(c.svg).issues.filter((i) => i.code === 'text_overflow')).toEqual([]);
  });

  it('sizes a module to the width it is given', () => {
    const w = (widthMm?: number) => compile({ meta: { claim: 'c' }, root: { id: 'r', kind: 'row', children: [box('m', { label: 'Mixture of transformers with a long name', ...(widthMm ? { widthMm } : {}) }), box('n')] }, edges: [] }).layout.nodes.get('m')!.rect;
    expect(w(60).w / 7.5).toBeCloseTo(60, 0);
    expect(w(20).w).toBeLessThan(w(60).w);
    expect(w(20).h).toBeGreaterThan(w(60).h);
  });

  it('moves a panel title to the right and a symbol caption to the top', () => {
    const at = (titleAlign?: string) => Number(/<text x="([\d.]+)"[^>]*>Stage</.exec(compile({ meta: { claim: 'c' }, root: { id: 'p', kind: 'panel', title: 'Stage', ...(titleAlign ? { titleAlign } : {}), children: [box('a'), box('b')] }, edges: [] }).svg)![1]);
    expect(at('end')).toBeGreaterThan(at() + 15);
    const sym = (labelSide: string) => compile({ meta: { claim: 'c' }, root: { id: 's', kind: 'symbol', src: 'none.svg', label: 'Robot', labelSide }, edges: [] }).layout.nodes.get('s')!;
    expect(sym('top').anchorRect.y - sym('top').rect.y).toBeGreaterThan(sym('bottom').anchorRect.y - sym('bottom').rect.y + 10);
  });

  it('opens a zoom from the mark it names, and says when there is none', () => {
    const fig = (fromMark: string) => compile({ meta: { claim: 'c' }, root: { id: 'r', kind: 'col', children: [{ id: 'I', kind: 'asset', aspect: '1:1', widthMm: 40, frameless: true, marks: [{ id: 'gaze', at: [0.5, 0.25], shape: 'box', size: [0.2, 0.1] }] }, box('big')] }, edges: [{ from: 'I', to: 'big', kind: 'zoom', fromMark }] });
    const c = fig('gaze');
    const im = c.layout.nodes.get('I')!.anchorRect;
    const start = /a2f-zoom[\s\S]*? d="M ([\d.]+) ([\d.]+)/.exec(c.svg)!;
    expect(Number(start[1])).toBeCloseTo(im.x + im.w * 0.4, 0);
    expect(Number(start[2])).toBeCloseTo(im.y + im.h * 0.3, 0);
    expect(fig('nose').validation.warnings.join()).toContain('no mark with id "nose"');
  });
});

describe('what the review found', () => {
  const box = (id: string, more = {}) => ({ id, kind: 'module', label: id, ...more });
  const png = (w: number, h: number) => `data:image/png;base64,${PNG.sync.write(new PNG({ width: w, height: h })).toString('base64')}`;
  const image = (svg: string) => {
    const m = /<image [^>]*? x="([-\d.]+)" y="([-\d.]+)" width="([\d.]+)" height="([\d.]+)" preserveAspectRatio="(\w+)/.exec(svg)!;
    return { x: +m[1], y: +m[2], w: +m[3], h: +m[4], par: m[5] };
  };
  const clip = (svg: string) => /<clipPath id="clip-p"><rect x="([\d.]+)" y="([\d.]+)" width="([\d.]+)" height="([\d.]+)"/.exec(svg)!.slice(1).map(Number);

  it('crops the part of the image it names, in a box of any shape', () => {
    for (const more of [{ aspect: '4:3' }, { aspect: '3:4' }, { aspect: '1:1', fit: 'cover' }, { aspect: 'natural' }]) {
      const c = compile({ meta: { claim: 'c' }, root: { id: 'p', kind: 'asset', src: png(800, 400), widthMm: 40, crop: [0.25, 0, 0.75, 1], ...more }, edges: [] });
      const im = image(c.svg);
      const [x, , w] = clip(c.svg);
      expect(im.w / im.h).toBeCloseTo(2, 1);
      expect((x - im.x) / im.w).toBeCloseTo(0.25, 1);
      expect(w / im.w).toBeCloseTo(0.5, 1);
    }
    expect(validateFigureSpec({ meta: { claim: 'c' }, root: { id: 'p', kind: 'asset', crop: [0.8, 0, 0.2, 1] }, edges: [] }).validation.errors.join()).toContain('right must be above left');
  });

  it('places marks on the picture, not on the blank beside it', () => {
    const c = compile({ meta: { claim: 'c' }, root: { id: 'p', kind: 'asset', src: png(800, 400), aspect: '1:1', widthMm: 40, marks: [{ at: [0, 0] }] }, edges: [] });
    const [, y, , h] = clip(c.svg);
    expect(Number(/a2f-marks[^>]*><circle cx="[\d.]+" cy="([\d.]+)"/.exec(c.svg)![1])).toBeCloseTo(y + h / 4, 0);
  });

  it('keeps the main arrow when a hidden block has a residual around it', () => {
    const c = compile({ meta: { claim: 'c' }, root: { id: 'r', kind: 'row', children: [box('a'), box('h', { hidden: true }), box('b')] }, edges: [{ from: 'a', to: 'h' }, { from: 'h', to: 'b' }, { from: 'a', to: 'b', kind: 'residual' }] });
    expect(c.edges.map((e) => e.spec.kind).sort()).toEqual(['flow', 'residual']);
  });

  it('knows the members of a group inside variants when it checks arrows', () => {
    const base = { id: 'n', kind: 'row', children: [box('a'), { id: 'f', kind: 'col', children: [box('m'), box('k')] }, box('b')] };
    const c = compile({ meta: { claim: 'c' }, root: { id: 'r', kind: 'row', children: [{ id: 'v', kind: 'variants', base, edges: [{ from: 'a', to: 'f' }, { from: 'f', to: 'b' }], cases: [{ id: 'x', title: 'X' }, { id: 'y', title: 'Y', changes: { b: { label: 'B2' } } }] }] }, edges: [] });
    expect(auditSvg(c.svg).issues.filter((i) => i.severity === 'hard')).toEqual([]);
  });

  it('explains cell roles in an automatic legend, and not those of hidden nodes', () => {
    const c = compile({ meta: { claim: 'c' }, legend: 'auto', root: { id: 'r', kind: 'row', children: [box('z', { role: 'danger', hidden: true }), { id: 'c', kind: 'cells', rows: [[{ text: 'q', role: 'primary' }]] }, box('m', { role: 'accent' })] }, edges: [] });
    expect([...usedRolesAndEdges(c.spec).roles].sort()).toEqual(['accent', 'primary']);
  });

  it('patches the base of a variants node, but does not take it away', () => {
    const spec = { meta: { claim: 'c' }, root: { id: 'r', kind: 'row', children: [{ id: 'v', kind: 'variants', base: { id: 'n', kind: 'row', children: [box('a')] }, cases: [{ id: 'x' }, { id: 'y' }] }] }, edges: [] };
    expect(applyFigurePatch(spec, { ops: [{ op: 'add_node', parentId: 'n', node: box('b') }, { op: 'update_node', id: 'n', patch: { gap: 'lg' } }] }).ok).toBe(true);
    const gone = applyFigurePatch(spec, { ops: [{ op: 'remove_node', id: 'n' }] });
    expect(gone.ok ? '' : gone.errors.join()).toContain('is the base of "v"');
  });

  it('keeps the columns of peer tables in line under long labels', () => {
    const t = (id: string, more: object) => ({ id, kind: 'cells', peer: 'k', rows: [['a', 'b', 'c']], ...more });
    const c = compile({ meta: { claim: 'c' }, root: { id: 'r', kind: 'col', children: [t('s', { rowLabels: ['q'] }), t('l', { rowLabels: ['a long row label'], spans: [{ from: 0, to: 0, label: 'a very long span label' }] })] }, edges: [] });
    expect(c.layout.nodes.get('s')!.anchorRect.w).toBe(c.layout.nodes.get('l')!.anchorRect.w);
  });
});
