import { describe, expect, it } from 'vitest';
import { LEGEND_ROW_H, legendItemWidth } from '../src/compiler/emit/legend.js';
import { PX_PER_MM, compileFigureSpec, svgPhysicalSizeMm, wrapSvgAsStandaloneHtml } from '../src/index.js';

function spec(meta: Record<string, unknown>, root: unknown, extra: Record<string, unknown> = {}): unknown {
  return { version: '1.0', meta: { claim: 'print scale test', ...meta }, root, edges: [], ...extra };
}

function compileOk(raw: unknown) {
  const r = compileFigureSpec(raw);
  if (!r.ok) throw new Error(r.validation.errors.join('; '));
  return r;
}

const row = (n: number, label = (i: number) => `Stage ${i}`) => ({
  id: 'row',
  kind: 'row',
  children: Array.from({ length: n }, (_, i) => ({ id: `n${i}`, kind: 'module', label: label(i) })),
});

const rootAttrs = (svg: string) => svg.match(/<svg\b[^>]*>/)![0];

describe('printed width', () => {
  it('prints a figure narrower than its target at its natural size, not padded to the target', () => {
    const r = compileOk(spec({}, row(3)));
    const { layout } = r;
    // The canvas is the content plus its margins: no blank band on either side.
    expect(layout.contentRect.x).toBe(layout.margin.x);
    expect(layout.width).toBe(Math.ceil(layout.contentRect.w + 2 * layout.margin.x));
    expect(layout.width).toBeLessThan(174 * PX_PER_MM * 0.6);
    expect(layout.print.printScale).toBe(1);
    expect(layout.print.widthMm).toBeCloseTo(layout.width / PX_PER_MM, 2);
    const root = rootAttrs(r.svg);
    expect(root).toContain(`width="${layout.print.widthMm}mm"`);
    expect(root).toContain('data-a2f-target-width-mm="174"');
    expect(svgPhysicalSizeMm(r.svg).heightMm).toBeCloseTo((layout.print.widthMm * layout.height) / layout.width, 1);
    // The PDF page is the printed size.
    expect(wrapSvgAsStandaloneHtml(r.svg).widthMm).toBeCloseTo(layout.print.widthMm, 2);
  });

  it('keeps fonts at their point sizes whatever the target width', () => {
    const narrow = compileOk(spec({ targetWidthMm: 84 }, row(2)));
    const wide = compileOk(spec({ targetWidthMm: 174 }, row(2)));
    expect(wide.layout.scale).toEqual(narrow.layout.scale);
    expect(wide.layout.width).toBe(narrow.layout.width);
    expect(wide.svg.replace(/data-a2f-target-width-mm="\d+"/, '').replace(/<metadata[\s\S]*?<\/metadata>/g, '')).toBe(
      narrow.svg.replace(/data-a2f-target-width-mm="\d+"/, '').replace(/<metadata[\s\S]*?<\/metadata>/g, ''),
    );
  });

  it('prints content wider than the target at the target width, scaled down', () => {
    const r = compileOk(spec({ targetWidthMm: 120 }, row(14, (i) => `Stage number ${i}`)));
    expect(r.layout.width).toBeGreaterThan(120 * PX_PER_MM);
    expect(r.layout.print.widthMm).toBe(120);
    expect(r.layout.print.printScale).toBeLessThan(1);
    expect(rootAttrs(r.svg)).toContain('width="120mm"');
  });

  it('wraps the legend within the width of the content instead of widening the figure', () => {
    const legend = ['Trainable encoder', 'Frozen backbone', 'Auxiliary loss head', 'Data flow path'].map((label, i) => ({
      label,
      role: ['trainable', 'frozen', 'aux', 'primary'][i],
    }));
    const r = compileOk(spec({}, row(2), { legend }));
    const { layout } = r;
    const oneRow = legend.reduce((w, e) => w + legendItemWidth(e as never, layout.scale.subFontPx), 0);
    expect(oneRow).toBeGreaterThan(layout.contentRect.w);
    // The canvas is the content's, and the legend band spans it, in more than one row.
    expect(layout.width).toBe(Math.ceil(layout.contentRect.w + 2 * layout.margin.x));
    expect(layout.legendRect!.w).toBeCloseTo(layout.width - 2 * layout.margin.x, 1);
    expect(layout.legendRect!.h).toBeGreaterThan(LEGEND_ROW_H);
    // The rule above the legend runs across the content width.
    const rule = r.svg.match(/<g id="layer-legend"><line x1="([\d.]+)" y1="[\d.]+" x2="([\d.]+)"/)!;
    expect(Number(rule[1])).toBeCloseTo(layout.contentRect.x, 0);
    expect(Number(rule[2])).toBeCloseTo(layout.contentRect.x + layout.contentRect.w, 0);
  });

  it('widens the canvas for a title longer than the content, with the content centered under it', () => {
    const r = compileOk(spec({ title: 'A figure title that is much longer than the two small boxes below it' }, row(2)));
    const { layout } = r;
    expect(layout.width).toBeGreaterThan(layout.contentRect.w + 2 * layout.margin.x + 20);
    expect(layout.contentRect.x + layout.contentRect.w / 2).toBeCloseTo(layout.width / 2, 0);
    expect(layout.print.widthMm).toBeLessThan(174);
  });
});

describe('type scale under reflow', () => {
  const stages = (n: number) => ({
    id: 'row',
    kind: 'row',
    children: Array.from({ length: n }, (_, i) => ({ id: `n${i}`, kind: 'module', label: `Stage number ${i}`, sublabel: 'sub' })),
  });

  it('tightens small text first and keeps title over label over sublabel while that fits', () => {
    const r = compileOk(spec({ targetWidthMm: 120 }, stages(6)));
    const t = r.layout.print.tokensPt;
    expect(r.layout.print.printScale).toBe(1);
    expect(r.layout.print.reflow.wrapScale).toBeLessThan(1);
    expect(t).toEqual({ title: 8.5, label: 7.5, sublabel: 7, small: 7 });
    expect(r.layout.scale.titleFontPx).toBeGreaterThan(r.layout.scale.baseFontPx);
    expect(r.layout.scale.baseFontPx).toBeGreaterThan(r.layout.scale.subFontPx);
  });

  it('never raises a token, so levels a venue sets equal stay equal', () => {
    // Nature: title 7, label 7, sublabel 6, small 6.
    const r = compileOk(spec({ venue: 'nature_2col', targetWidthMm: 70 }, stages(3)));
    expect(r.layout.print.printScale).toBe(1);
    expect(r.layout.print.tokensPt).toEqual({ title: 7, label: 6.5, sublabel: 6, small: 6 });
  });

  it('gives up the hierarchy only for content that fits no other way', () => {
    const r = compileOk(spec({ targetWidthMm: 120 }, stages(9)));
    expect(r.layout.print.printScale).toBeLessThan(1);
    expect(r.layout.print.tokensPt).toEqual({ title: 8, label: 7, sublabel: 7, small: 7 });
  });
});
