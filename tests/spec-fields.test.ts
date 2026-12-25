import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { describe, expect, it } from 'vitest';
import { CONTAINER_KIND_ORDER, compileFigureSpec, layoutNodeOptions, loadSpecFile, parseSourceText, validateFigureSpec } from '../src/index.js';
import { MINIMAL_SPEC_TEXT } from '../src/commands/language.js';

/**
 * No field is silently ignored: every optional field of every leaf kind is compiled with each of
 * its values, and a value that leaves the drawing unchanged must be reported by a warning
 * (lint.ts), while a value that changes the drawing must not be. When a primitive learns to draw a
 * field, this test fails until the warning for it is removed, and the other way round.
 */

/** What the figure draws: the SVG without the embedded source, title and description. */
function drawing(svg: string): string {
  return svg
    .replace(/<title id="a2f-title">[\s\S]*?<\/title>/, '')
    .replace(/<desc id="a2f-desc">[\s\S]*?<\/desc>/, '')
    .replace(/<metadata id="a2f-[a-z]+"[^>]*>[^<]*<\/metadata>/g, '');
}

function unwrap(s: z.ZodType): { inner: z.ZodType; dflt?: unknown } {
  let cur = s;
  let dflt: unknown;
  for (;;) {
    if (cur instanceof z.ZodOptional) cur = cur.unwrap() as z.ZodType;
    else if (cur instanceof z.ZodDefault) {
      dflt = cur.def.defaultValue;
      cur = cur.unwrap() as z.ZodType;
    } else return { inner: cur, dflt };
  }
}

function samples(s: z.ZodType, field: string): unknown[] {
  const { inner, dflt } = unwrap(s);
  let vals: unknown[] = [];
  if (inner instanceof z.ZodEnum) vals = inner.options as unknown[];
  // an optional boolean without a default is false when absent
  else if (inner instanceof z.ZodBoolean) vals = dflt === undefined ? [true] : [true, false];
  else if (inner instanceof z.ZodUnion) vals = (inner.options as readonly z.ZodType[]).flatMap((o) => samples(o, field));
  else if (inner instanceof z.ZodLiteral) vals = [...(inner.values as Set<unknown>)];
  else if (inner instanceof z.ZodNumber) {
    // zod states no bound as ±Infinity (an integer's as the safe-integer range)
    const bound = (v: number | null, fallback: number) => (v === null || !Number.isFinite(v) || Math.abs(v) >= Number.MAX_SAFE_INTEGER ? fallback : v);
    const min = bound(inner.minValue, 0);
    const max = bound(inner.maxValue, 10);
    vals = [min, Math.round((min + max) / 2), max];
  } else if (inner instanceof z.ZodString) vals = ['Sample text'];
  else if (inner instanceof z.ZodArray) {
    const el = unwrap(inner.element as z.ZodType).inner;
    if (el instanceof z.ZodString) vals = [['line one', 'line two']];
    if (el instanceof z.ZodNumber) vals = [el.isInt ? [3, 1, 4, 5] : [3, 1, 4, 1.5, 5]];
  }
  return [...new Set(vals)].filter((v) => v !== dflt);
}

const REQUIRED: Record<string, Record<string, unknown>> = {
  module: { label: 'Module' },
  io: { label: 'Input' },
  op: { symbol: '+' },
  tensor: { label: 'Tensor' },
  matrix: { label: 'Matrix' },
  code: { lines: ['x = f(y)'] },
  chart_mini: { label: 'Chart' },
  asset: { label: 'Asset' },
  text: { label: 'Words' },
  cells: { rows: [['a', 1], ['b', 2]] },
  note: { label: 'Note' },
  trapezoid: { label: 'Encoder' },
  volume3d: { label: 'Volume' },
  graph: { label: 'Graph' },
  flow_field: { label: 'Flow' },
  token_seq: { label: 'Tokens', groups: [{ count: 3, role: 'primary' }] },
  trajectory: { label: 'Trajectory' },
  density: { label: 'Density' },
  equation: { lines: ['a = b'] },
  symbol: { src: 'data:image/svg+xml,%3Csvg%20viewBox%3D%220%200%2010%2010%22%3E%3Ccircle%20cx%3D%225%22%20cy%3D%225%22%20r%3D%224%22%2F%3E%3C%2Fsvg%3E' },
};

/** Variants that switch which fields a primitive draws. */
const VARIANTS: Record<string, Record<string, unknown>[]> = {
  asset: [{ patches: { rows: 4, cols: 4 } }],
  tensor: [{ shape: 'tokens' }, { shape: 'slices' }],
  chart_mini: [{ chartType: 'line' }],
  code: [{ title: 'Title' }],
  volume3d: [{ style: 'pyramid' }],
  trajectory: [{ variant: 'teacher_student' }],
  flow_field: [{ style: 'meanflow' }, { style: 'consistency' }],
};

/** Values that are no-ops by design, not omissions: inputs of other stages, or the implicit default. */
const BY_DESIGN = new Set([
  'asset.prompt', // image-generation prompt for --resolve-assets
  'asset.transparent', // image-generation option
  'asset.aspect=natural', // the 4:3 of the placeholder until there is a file to measure
  'asset.src', // a file that does not exist draws the same placeholder
  'symbol.src',
  'op.shape=circle', // a one- or two-character symbol is a circle already
  'module.emphasis=normal', // the default look
  'trapezoid.emphasis=normal',
  'text.align=center', // the default
  'text.widthMm', // wraps only words that are longer
  'asset.labelSide=bottom', // the default
  'cells.align=center',
  'asset.fit=contain', // the default: the whole image at its declared aspect
  'asset.size=fit', // starts at md and grows only in a row taller than the asset card
  'chart_mini.chartType=flow', // draws as "line" and is reported; compared with "line" below
]);

function figure(node: Record<string, unknown>) {
  return {
    meta: { claim: 'field probe' },
    root: { id: 'main', kind: 'row', children: [{ id: 'a', kind: 'module', label: 'A' }, node, { id: 'b', kind: 'module', label: 'B' }] },
    edges: [{ from: 'a', to: 't' }, { from: 't', to: 'b' }],
  };
}

describe('every field changes the drawing or is reported', () => {
  for (const option of layoutNodeOptions()) {
    const kind = (option.shape.kind as z.ZodLiteral<string>).value;
    if (CONTAINER_KIND_ORDER.includes(kind)) continue;
    for (const variant of [{}, ...(VARIANTS[kind] ?? [])]) {
      it(`${kind}${Object.keys(variant).length ? ` ${JSON.stringify(variant)}` : ''}`, () => {
        const node = (extra: Record<string, unknown>) => ({ id: 't', kind, ...REQUIRED[kind], ...variant, ...extra });
        const base = compileFigureSpec(figure(node({})));
        expect(base.ok).toBe(true);
        if (!base.ok) return;
        const mismatches: string[] = [];
        for (const [field, schema] of Object.entries(option.shape as Record<string, z.ZodType>)) {
          if (['id', 'kind', 'provenance', 'detailLevel'].includes(field) || field in variant || field in REQUIRED[kind]) continue;
          for (const value of samples(schema, field)) {
            if (field === 'role' && value === 'neutral') continue;
            const key = `${kind}.${field}`;
            // `peer` sizes a node with the others of its name; alone it changes nothing
            if (field === 'peer') continue;
            if (BY_DESIGN.has(key) || BY_DESIGN.has(`${key}=${String(value)}`)) continue;
            const c = compileFigureSpec(figure(node({ [field]: value })));
            if (!c.ok) {
              mismatches.push(`${key}=${JSON.stringify(value)} does not validate: ${c.validation.errors[0]}`);
              continue;
            }
            const unchanged = drawing(c.svg) === drawing(base.svg) && drawing(c.coldSvg) === drawing(base.coldSvg);
            const warned = c.validation.diagnostics.some((d) => d.code === 'ignored_field' && d.path[d.path.length - 1] === field);
            if (unchanged && !warned) mismatches.push(`${key}=${JSON.stringify(value)} draws nothing and is not reported`);
            if (!unchanged && warned) mismatches.push(`${key}=${JSON.stringify(value)} is drawn but reported as ignored`);
          }
        }
        expect(mismatches).toEqual([]);
      });
    }
  }
});

describe('a field is reported only when the author set it', () => {
  const warnings = (node: Record<string, unknown>) => {
    const c = compileFigureSpec(figure({ id: 't', ...node }));
    if (!c.ok) throw new Error(c.validation.errors.join('\n'));
    return c.validation.diagnostics.filter((d) => d.code === 'ignored_field').map((d) => d.path.at(-1));
  };

  it('a cube without count, and a teacher-student trajectory without waypoints, warn about nothing', () => {
    expect(warnings({ kind: 'volume3d', label: 'Latent' })).toEqual([]);
    expect(warnings({ kind: 'trajectory', label: 'T', variant: 'teacher_student' })).toEqual([]);
  });

  it('the same nodes warn when the field is written, even with the value absence means', () => {
    expect(warnings({ kind: 'volume3d', label: 'Latent', count: 3 })).toEqual(['count']);
    expect(warnings({ kind: 'trajectory', label: 'T', variant: 'teacher_student', waypoints: 5 })).toEqual(['waypoints']);
  });

  it('lints a spec the schema already parsed (defaults filled in) the same way', () => {
    const c = compileFigureSpec(figure({ id: 't', kind: 'volume3d', label: 'Latent' }));
    expect(c.ok).toBe(true);
    if (!c.ok) return;
    const again = compileFigureSpec(c.spec);
    expect(again.ok && again.validation.warnings).toEqual([]);
  });

  it('a film strip without count draws four frames, a pyramid three levels', () => {
    const svg = (node: Record<string, unknown>) => {
      const c = compileFigureSpec(figure({ id: 't', kind: 'volume3d', label: 'V', ...node }));
      if (!c.ok) throw new Error(c.validation.errors.join('\n'));
      return drawing(c.svg);
    };
    expect(svg({ style: 'filmstrip' })).toBe(svg({ style: 'filmstrip', count: 4 }));
    expect(svg({ style: 'pyramid' })).toBe(svg({ style: 'pyramid', count: 3 }));
  });
});

describe('the examples and init templates', () => {
  const dir = path.resolve(import.meta.dirname, '../examples');
  const specs = fs.readdirSync(dir).filter((f) => f.endsWith('.spec.json') && !/chart/.test(f));

  it.each(specs)('%s validates without a warning', (f) => {
    const loaded = loadSpecFile(path.join(dir, f));
    const v = validateFigureSpec(loaded.raw, { locations: loaded.locations }).validation;
    expect(v.valid).toBe(true);
    expect(v.warnings).toEqual([]);
  });

  it('the minimal template validates without a warning', () => {
    expect(validateFigureSpec(parseSourceText(MINIMAL_SPEC_TEXT).value).validation.warnings).toEqual([]);
  });
});

describe('values that duplicate another value are reported', () => {
  it('chartType "flow" draws exactly like "line"', () => {
    const chart = (chartType: string) => ({ id: 't', kind: 'chart_mini', label: 'C', chartType, values: [1, 3, 2, 4] });
    const flow = compileFigureSpec(figure(chart('flow')));
    const line = compileFigureSpec(figure(chart('line')));
    expect(flow.ok && line.ok).toBe(true);
    if (!flow.ok || !line.ok) return;
    expect(drawing(flow.svg)).toBe(drawing(line.svg));
    expect(flow.validation.warnings[0]).toContain('chartType "flow" draws the same as "line"');
  });

  it('a highlightIndex past the values is reported (no value is marked)', () => {
    const c = compileFigureSpec(figure({ id: 't', kind: 'chart_mini', label: 'C', values: [1, 2, 3], highlightIndex: 3 }));
    expect(c.ok && c.validation.warnings[0]).toBe(
      'root.children[1].highlightIndex [chart_mini "t"]: highlightIndex 3 is past the last of 3 values, so no value is marked; use 0–2',
    );
  });
});

describe('container fields that would not be drawn are reported', () => {
  const kids = [{ id: 'c1', kind: 'module', label: 'C1' }, { id: 'c2', kind: 'module', label: 'Longer child two' }];
  const compile = (container: Record<string, unknown>) => {
    const c = compileFigureSpec({ meta: { claim: 'c' }, root: { id: 'r', children: kids, ...container } });
    if (!c.ok) throw new Error(c.validation.errors.join('\n'));
    return c;
  };
  const warned = (c: ReturnType<typeof compile>, field: string) => c.validation.diagnostics.some((d) => d.code === 'ignored_field' && d.path.at(-1) === field);

  it.each([
    [{ kind: 'row' }, { subtitle: 'Sub' }],
    [{ kind: 'col' }, { role: 'trainable' }],
    [{ kind: 'panel', title: 'P' }, { frame: 'tinted' }],
    [{ kind: 'panel', title: 'P' }, { columns: 2 }],
    [{ kind: 'panel', title: 'P', layout: 'grid' }, { divider: 'dashed' }],
  ])('%j with %j draws the same and warns', (container, extra) => {
    const base = compile(container);
    const c = compile({ ...container, ...extra });
    expect(drawing(c.svg)).toBe(drawing(base.svg));
    expect(warned(c, Object.keys(extra)[0])).toBe(true);
  });

  it.each([
    [{ kind: 'row', title: 'T' }, { subtitle: 'Sub' }],
    [{ kind: 'col', frame: 'card' }, { role: 'trainable' }],
    [{ kind: 'panel', title: 'P', role: 'aux' }, { frame: 'tinted' }],
    [{ kind: 'panel', title: 'P', layout: 'grid' }, { columns: 1 }],
    [{ kind: 'col' }, { divider: 'dashed' }],
    [{ kind: 'stack' }, { divider: 'dashed' }],
    [{ kind: 'stack' }, { layout: 'row' }],
  ])('%j with %j is drawn and not reported', (container, extra) => {
    const base = compile(container);
    const c = compile({ ...container, ...extra });
    expect(drawing(c.svg)).not.toBe(drawing(base.svg));
    expect(warned(c, Object.keys(extra)[0])).toBe(false);
  });

  it('reports constraints the compiler always enforces', () => {
    const c = compileFigureSpec({ meta: { claim: 'c' }, root: { id: 'a', kind: 'module', label: 'A' }, constraints: { forbidOverlap: false, orthogonalOnly: false } });
    expect(c.ok && c.validation.warnings).toEqual([
      'constraints.forbidOverlap: has no effect: the compiler never lets nodes overlap',
      'constraints.orthogonalOnly: has no effect: the compiler routes every edge orthogonally',
    ]);
  });
});
