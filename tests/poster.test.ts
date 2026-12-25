import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { PNG } from 'pngjs';
import { compilePoster, qrMatrix } from '../src/poster/index.js';
import { setParagraph } from '../src/poster/text.js';
import { PT_PER_MM } from '../src/poster/layout.js';
import { renderSvgToPng } from '../src/render/renderer.js';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'a2f-poster-'));
fs.writeFileSync(path.join(dir, 'pic.png'), PNG.sync.write(new PNG({ width: 400, height: 200 })));
fs.writeFileSync(
  path.join(dir, 'art.svg'),
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 100"><defs><linearGradient id="g"><stop offset="0" stop-color="#f00"/></linearGradient></defs><rect width="200" height="100" fill="url(#g)"/><text x="10" y="50" font-size="10">label</text></svg>',
);
const poster = (children: unknown[], extra: object = {}) => ({ kind: 'poster', meta: { title: 'T', claim: 'C' }, root: { kind: 'col', children }, ...extra });
const ok = (raw: unknown) => {
  const r = compilePoster(raw, { baseDir: dir });
  if (!r.ok) throw new Error(r.errors.join('\n'));
  return r;
};
const codes = (r: ReturnType<typeof ok>) => r.problems.map((p) => p.code);
const errorsOf = (raw: unknown) => {
  const r = compilePoster(raw, { baseDir: dir });
  return r.ok ? [] : r.errors;
};

describe('poster page', () => {
  it('has the exact paper size whatever it holds', () => {
    for (const n of [1, 60]) {
      const r = ok(poster(Array.from({ length: n }, () => ({ kind: 'text', text: 'Some words on a page '.repeat(12) }))));
      expect(r.svg).toMatch(/width="841mm" height="1189mm"/);
      expect(r.layout.width / PT_PER_MM).toBeCloseTo(841);
    }
  });

  it('reports a page that is too full and one that is too empty', () => {
    const text = { kind: 'text', text: 'Some words on a page '.repeat(40) };
    expect(codes(ok(poster(Array.from({ length: 30 }, () => text))))).toContain('overflow');
    expect(codes(ok(poster([text])))).toContain('underfill');
  });

  it('shrinks figures until the page is exactly full', () => {
    const fig = { kind: 'figure', src: 'art.svg', minScale: 0.4 };
    const r = ok(poster([fig, fig, fig, fig]));
    expect(codes(r)).not.toContain('overflow');
    expect(codes(r)).not.toContain('underfill');
    const figs = r.layout.placed.filter((p) => p.node.kind === 'figure');
    const last = figs[figs.length - 1].rect;
    expect(last.y + last.h).toBeCloseTo(r.layout.height - 28 * PT_PER_MM, 0);
    for (const f of figs) expect(f.art!.rect.w / f.art!.rect.h).toBeCloseTo(2, 3);
  });

  it('balances column widths so that both columns need the same height', () => {
    const long = { kind: 'text', text: 'Some words on a page '.repeat(60) };
    const short = { kind: 'text', text: 'Some words on a page '.repeat(35) };
    const row = (widths?: string) => ({ kind: 'row', widths, children: [{ kind: 'col', children: [long] }, { kind: 'col', children: [short] }] });
    const spread = (widths?: string) => {
      const hs = ok(poster([row(widths)])).layout.placed.filter((p) => p.node.kind === 'text').map((p) => p.para!.height);
      return Math.abs(hs[0] - hs[1]);
    };
    expect(spread('balance')).toBeLessThan(spread() / 2);
  });

  it('gives justified figures one height, flush with both ends of the row', () => {
    const fig = (crop?: number[], more = {}) => ({ kind: 'figure', src: 'art.svg', crop, thumbnail: true, ...more });
    for (const heightMm of [undefined, 60]) {
      const r = ok(poster([{ kind: 'row', widths: 'justify', heightMm, children: [fig(), fig([0, 0, 0.5, 1], { mat: '#EEEEEE' }), fig([0, 0, 1, 0.7])] }]));
      const figs = r.layout.placed.filter((p) => p.node.kind === 'figure');
      const outer = figs.map((f) => f.art!.mat ?? f.art!.rect);
      expect(outer[0].x).toBeCloseTo(28 * PT_PER_MM, 0);
      expect(outer[2].x + outer[2].w).toBeCloseTo(r.layout.width - 28 * PT_PER_MM, 0);
      for (const f of outer.slice(0, 1)) expect(outer[2].h).toBeCloseTo(f.h, 0);
    }
  });

  it('bleeds a fill to the paper edge but keeps its text in the margin', () => {
    const r = ok(poster([{ kind: 'col', bleed: true, fill: '#112233', ink: '#FFFFFF', children: [{ kind: 'text', text: 'Hi' }] }]));
    expect(r.svg).toMatch(/<rect x="0" y="0" width="2383.9" [^>]*fill="#112233"/);
    expect(r.layout.placed.find((p) => p.node.kind === 'text')!.rect.x).toBeCloseTo(28 * PT_PER_MM);
  });
});

describe('the example poster', () => {
  it('passes every print check', () => {
    const file = path.resolve('examples/poster/agent2figure.poster.json');
    const r = compilePoster(JSON.parse(fs.readFileSync(file, 'utf-8')), { baseDir: path.dirname(file) });
    // PDF figures need poppler, which a machine may not have
    if (!r.ok) return expect(r.errors.every((e) => e.includes('poppler'))).toBe(true);
    expect(r.problems.filter((p) => p.severity === 'hard')).toEqual([]);
  });
});

describe('poster checks', () => {
  it('flags small text, weak contrast, low resolution and small figure labels', () => {
    const r = ok(
      poster([
        { kind: 'text', style: 'tiny', text: 'fine print' },
        { kind: 'text', color: '#BBBBBB', text: 'pale' },
        { kind: 'figure', src: 'pic.png' },
        { kind: 'row', children: [{ kind: 'figure', src: 'art.svg' }, { kind: 'text', text: 'x' }, { kind: 'text', text: 'x' }, { kind: 'text', text: 'x' }, { kind: 'text', text: 'x' }, { kind: 'text', text: 'x' }, { kind: 'text', text: 'x' }, { kind: 'text', text: 'x' }] },
      ], { type: { tiny: { pt: 14 } } }),
    );
    expect(codes(r)).toEqual(expect.arrayContaining(['text_too_small', 'low_contrast', 'low_resolution', 'figure_text_small']));
  });

  it('names unknown colors, styles, files and uneven tables', () => {
    const errs = errorsOf(
      poster([
        { kind: 'text', text: 'a', color: 'nope' },
        { kind: 'text', text: 'a', style: 'nope' },
        { kind: 'figure', src: 'missing.svg' },
        { kind: 'table', columns: ['a', 'b'], rows: [['1']] },
      ]),
    ).join('\n');
    for (const s of ['unknown color "nope"', 'unknown type style "nope"', 'file not found', '1 cells for 2 columns']) expect(errs).toContain(s);
    expect(errorsOf({ kind: 'poster', meta: { title: 'T', claim: 'C' }, root: { kind: 'text', text: 'a', x: 3 } }).join()).toMatch(/x/);
  });

  it('gives two copies of one drawing separate ids', () => {
    const fig = { kind: 'figure', src: 'art.svg' };
    const ids = [...ok(poster([fig, fig])).svg.matchAll(/ id="([^"]+)"/g)].map((m) => m[1]);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('draws bars from zero in proportion to their values, and refuses a cut-off scale', () => {
    const bars = { kind: 'bars', series: [{ name: 'A', color: 'muted' }, { name: 'B', color: 'accent' }], rows: [{ label: 'x', values: [10, 40] }, { label: 'y', values: [20, 80] }], decimals: 0 };
    const svg = ok(poster([bars])).svg;
    const g = svg.slice(svg.indexOf('data-a2f-poster="root.children[0]"'));
    const rects = [...g.matchAll(/<rect x="([\d.]+)" y="[\d.]+" width="([\d.]+)"/g)].slice(2).map((m) => [Number(m[1]), Number(m[2])]);
    expect(new Set(rects.map((r) => r[0])).size).toBe(1);
    rects.forEach((r, i) => expect(r[1] / rects[3][1]).toBeCloseTo([10, 40, 20, 80][i] / 80, 2));
    expect(errorsOf(poster([{ ...bars, max: 50 }])).join()).toContain('below the largest value');
    expect(errorsOf(poster([{ ...bars, rows: [{ label: 'x', values: [1] }] }])).join()).toContain('1 values for 2 series');
  });

  it('renders', () => {
    const png = PNG.sync.read(renderSvgToPng(ok(poster([{ kind: 'text', text: 'Hello' }, { kind: 'qr', data: 'https://example.com' }])).svg, { scale: 0.2 }));
    expect(Math.round((1000 * png.height) / png.width)).toBeCloseTo((1000 * 1189) / 841, -1);
  });
});

describe('poster text', () => {
  const st = { pt: 32, lineHeight: 1.25 };
  it('never exceeds the width, keeps every word, and does not leave one word alone', () => {
    const text = 'The planner writes a program and the compiler solves every coordinate so that nothing overlaps and lines end on edges';
    for (let w = 220; w < 900; w += 37) {
      const p = setParagraph(text, w, st);
      for (const l of p.lines) expect(l.w).toBeLessThanOrEqual(w + 0.5);
      expect(p.lines.map((l) => l.runs.map((r) => r.text).join(' ')).join(' ')).toBe(text);
    }
  });
  it('sets bold spans that start inside a word or cross lines', () => {
    const p = setParagraph('plain (**bold words that run on**) end', 200, st);
    const strong = p.lines.flatMap((l) => l.runs).filter((r) => r.strong).map((r) => r.text).join(' ');
    expect(strong).toBe('bold words that run on');
    expect(p.lines.flatMap((l) => l.runs).some((r) => r.text.includes('*'))).toBe(false);
  });
});

describe('what would print wrong is reported or refused', () => {
  const hard = (nodes: unknown[], extra: object = {}) => ok(poster(nodes, extra)).problems.filter((p) => p.severity === 'hard').map((p) => p.code);
  const long = { kind: 'text', text: 'Some words on a page '.repeat(12) };

  it('heights and widths the content does not fit', () => {
    expect(hard([{ ...long, heightMm: 10 }])).toContain('overflow');
    expect(hard([{ kind: 'row', heightMm: 15, children: [long, long] }])).toContain('overflow');
    expect(hard([{ kind: 'row', widths: ['500mm', '500mm'], children: [long, long] }])).toContain('too_wide');
    expect(hard([{ kind: 'row', widths: ['785mm', 1], gapMm: 0, children: [long, long] }])).toContain('too_wide');
    expect(hard([{ kind: 'row', widths: ['30mm', 1], children: [{ kind: 'qr', data: 'x', sizeMm: 80 }, long] }])).toContain('too_wide');
    expect(hard([{ kind: 'figure', src: 'art.svg', mat: 'accent', matPadMm: 20, maxHeightMm: 30 }])).toContain('no_room');
  });

  it('labels that run off their chart or table', () => {
    const name = 'a very long series name '.repeat(12);
    expect(hard([{ kind: 'bars', series: [{ name, color: 'accent' }], rows: [{ label: 'x', values: [1] }] }])).toContain('word_too_wide');
    expect(hard([{ kind: 'table', columns: ['a', 'b', 'c'], rows: [['1', '2', '3']], groups: [{ label: name, from: 1, to: 2 }] }])).toContain('word_too_wide');
  });

  it('bars that are all zero, prototype names as colors, and short hex colors', () => {
    expect(ok(poster([{ kind: 'bars', series: [{ name: 's', color: 'accent' }], rows: [{ label: 'x', values: [0] }] }])).svg).not.toContain('NaN');
    expect(errorsOf(poster([{ kind: 'text', text: 'a', color: 'constructor' }])).join()).toContain('unknown color');
    expect(errorsOf(poster([{ kind: 'bars', series: [{ name: 's', color: 'accent' }], rows: [{ label: 'x', values: [1], color: '#222' }] }])).join()).toContain('unknown color');
  });

  it('a photo stored rotated, and sources that are not files', () => {
    // SOI, APP1 "Exif" with orientation 6, then a frame header of 20 x 10
    const exif = [0xff, 0xe1, 0, 34, 0x45, 0x78, 0x69, 0x66, 0, 0, 0x4d, 0x4d, 0, 42, 0, 0, 0, 8, 0, 1, 1, 0x12, 0, 3, 0, 0, 0, 1, 0, 6, 0, 0, 0, 0, 0, 0];
    const sof = [0xff, 0xc0, 0, 17, 8, 0, 10, 0, 20, 3, 1, 0x11, 0, 2, 0x11, 0, 3, 0x11, 0, 0xff, 0xd9];
    fs.writeFileSync(path.join(dir, 'rot.jpg'), Buffer.from([0xff, 0xd8, ...exif, ...sof]));
    expect(errorsOf(poster([{ kind: 'figure', src: 'rot.jpg' }])).join()).toContain('rotated');
    fs.mkdirSync(path.join(dir, 'd.svg'), { recursive: true });
    expect(errorsOf(poster([{ kind: 'figure', src: 'd.svg' }])).join()).toContain('not a regular file');
  });
});

describe('symbols beside ligatures', () => {
  it('draws the whole line in the PNG', () => {
    const ink = (text: string) => {
      const png = PNG.sync.read(renderSvgToPng(ok(poster([{ kind: 'text', text }])).svg, { scale: 0.5 }));
      let n = 0;
      for (let i = 0; i < png.data.length; i += 4) if (png.data[i] < 128) n++;
      return n;
    };
    for (const word of ['Garrett', 'final', 'attention', 'shift']) {
      expect(ink(`${word}^{⋆} ✓`)).toBeGreaterThan(ink(word));
    }
    const mixed = ok(poster([{ kind: 'text', text: '**attention ✓ final** and plain' }])).svg;
    expect(mixed.match(/<text [^>]*>[^<]*attention/)![0]).not.toContain('textLength');
  });
});

describe('line charts', () => {
  const chart = (extra: object, series: unknown[]) => ({ kind: 'lines', series, ...extra });
  const plotOf = (node: unknown) => ok(poster([node])).layout.placed.find((p) => p.plot)!.plot!;

  it('puts points where their values are, on round ticks', () => {
    const g = plotOf(chart({}, [{ name: 'a', color: 'accent', points: [[0, 12], [10, 97]] }]));
    expect(g.yTicks.map((t) => t.label)).toEqual(['0', '20', '40', '60', '80', '100']);
    expect((g.py(12) - g.py(97)) / (g.py(0) - g.py(100))).toBeCloseTo(0.85);
    expect(g.px(10)).toBeCloseTo(g.x + g.w);
  });

  it('starts a narrow range near its data, with one number of decimals', () => {
    const g = plotOf(chart({}, [{ name: 'a', color: 'accent', points: [[0, 0.841], [1, 0.925]] }]));
    expect(g.yTicks[0].at).toBeGreaterThan(0.8);
    expect(new Set(g.yTicks.map((t) => t.label.split('.')[1].length)).size).toBe(1);
  });

  it('keeps names apart, and beside a line that ends early', () => {
    const g = plotOf(chart({}, [{ name: 'a', color: 'accent', points: [[0, 1], [10, 50]] }, { name: 'b', color: 'ink', points: [[0, 1], [10, 50.5]] }, { name: 'c', color: 'muted', points: [[3, 20]], scatter: true }]));
    expect(Math.abs(g.names[0].y - g.names[1].y)).toBeGreaterThan(32);
    expect(g.names[2].x).toBeLessThan(g.x + g.w * 0.5);
  });

  it('refuses what it could only draw wrong', () => {
    const e = (extra: object, points: unknown = [[0, 1], [5, 2]]) => errorsOf(poster([chart(extra, [{ name: 'a', color: 'accent', points, error: [1] }])])).join();
    expect(e({ logX: true })).toMatch(/above zero.*|1 values for 2 points/);
    expect(e({ yRange: [0, 1.5] })).toContain('outside the given ranges');
    expect(ok(poster([chart({}, [{ name: 'flat', color: 'accent', points: [[1, 0]] }])])).svg).not.toMatch(/NaN|Infinity/);
  });
});

describe('poster inline markup', () => {
  it('leaves prose with markers in it as written, and takes escapes', () => {
    const st = { pt: 32, lineHeight: 1.25 };
    const all = (t: string) => setParagraph(t, 9000, st).lines[0].runs;
    for (const t of ['if a == b then c == d', 'x**2 and more', 'an open **bold', 'a {b} c']) expect(all(t).map((r) => r.text)).toEqual([t]);
    expect(all('costs $5 per run and **bold words** then $10').find((r) => r.strong)!.text).toBe('bold words');
    expect(all('\\*\\*x\\*\\* \\{a|b\\}').map((r) => r.text)).toEqual(['**x** {a|b}']);
    expect(all('{accent|a {muted|b} c}').map((r) => [r.text, r.color])).toEqual([['a', 'accent'], ['b', 'muted'], ['c', 'accent']]);
  });

  it('colors and highlights spans across words, and leaves math and scripts alone', () => {
    const st = { pt: 32, lineHeight: 1.25 };
    const runs = setParagraph('a {accent|red two^{1} words}, ==marked **both**== $x_{a}$ end', 2000, st).lines[0].runs;
    expect(runs.filter((r) => r.color === 'accent').map((r) => r.text)).toEqual(['red two^{1} words']);
    expect(runs.filter((r) => r.mark).map((r) => r.text)).toEqual(['marked', 'both']);
    expect(runs.map((r) => r.text).join(' ')).toContain('$x_{a}$ end');
    expect(errorsOf(poster([{ kind: 'text', text: 'a {nope|b}' }])).join()).toContain('unknown color "nope"');
  });

  it('takes exact widths, colors one bar row, and groups table columns', () => {
    const r = ok(
      poster([
        { kind: 'row', widths: ['60mm', 1], gapMm: 10, children: [{ kind: 'text', text: 'a' }, { kind: 'text', text: 'b' }] },
        { kind: 'bars', legend: false, series: [{ name: 'x', color: 'muted' }], rows: [{ label: 'base', values: [1] }, { label: '**ours**', values: [2], color: '#17756B' }] },
        { kind: 'table', columns: ['m', 'a', 'b'], rows: [['x', '1', '2']], groups: [{ label: 'Task', from: 1, to: 2 }] },
      ]),
    );
    const [a, b] = r.layout.placed.filter((p) => p.node.kind === 'text').map((p) => p.rect);
    expect(a.w / PT_PER_MM).toBeCloseTo(60);
    expect((b.x - a.x) / PT_PER_MM).toBeCloseTo(70);
    expect(r.svg).toContain('fill="#17756B"');
    expect(r.svg).toMatch(/>ours<[^]*>Task</);
    expect(r.svg).not.toContain('**');
    expect(errorsOf(poster([{ kind: 'table', columns: ['a', 'b'], rows: [['1', '2']], groups: [{ label: 'g', from: 1, to: 3 }] }])).join()).toContain('spans columns 1 to 3');
  });

  it('grows text up to its limit into spare height, and not on a full page', () => {
    const spec = (n: number) => poster([{ kind: 'text', style: 'big', text: 'A quote' }, ...Array.from({ length: n }, () => ({ kind: 'text', text: 'Some words on a page '.repeat(40) }))], { type: { big: { pt: 40, growTo: 120 } } });
    const size = (n: number) => ok(spec(n)).layout.placed.find((p) => p.node.kind === 'text')!.style!.pt;
    expect(size(1)).toBe(120);
    expect(size(30)).toBeLessThanOrEqual(40.5);
  });

  it('says when no section stands out', () => {
    const sec = (t: string, heightMm: number) => ({ kind: 'col', heightMm, justify: 'spread', children: [{ kind: 'heading', text: t }, { kind: 'text', text: 'x' }] });
    expect(codes(ok(poster([sec('a', 250), sec('b', 250), sec('c', 250), sec('d', 250)])))).toContain('nothing_dominates');
    const r = ok(poster([sec('a', 480), sec('b', 200), sec('c', 180), sec('d', 180)]));
    expect(codes(r)).not.toContain('nothing_dominates');
    expect(r.stats.largest!.name).toBe('a');
  });

  it('draws numbered headings, shaded columns and dashed frames', () => {
    const r = ok(
      poster([
        { kind: 'heading', number: '3', text: 'Results', rule: 'ink' },
        { kind: 'col', stroke: 'accent', dashed: true, padMm: 5, children: [{ kind: 'table', columns: ['a', 'b'], rows: [['x', '1'], ['y', '2']], shade: [{ column: 1, fill: '#EEF4FF' }], rowLines: true }] },
      ]),
    );
    expect(r.svg).toMatch(/<circle [^>]*\/>.*>3</s);
    expect(r.svg).toContain('stroke-dasharray');
    expect(r.svg).toContain('fill="#EEF4FF"');
    expect(codes(r)).not.toContain('low_contrast');
  });
});

describe('qr', () => {
  it('has the size its version calls for and refuses data that does not fit', () => {
    expect(qrMatrix('A2F')).toHaveLength(21);
    expect(qrMatrix('w'.repeat(210))).toHaveLength(57);
    expect(() => qrMatrix('w'.repeat(214))).toThrow(/too long/);
  });
});

describe('line charts, edge cases', () => {
  const plot = (more: object, series: object[] = [{ name: 'Ours', color: '#17756B', points: [[0, 1], [5, 3]] }]) =>
    compilePoster({ kind: 'poster', meta: { title: 't', claim: 'c' }, page: { widthMm: 400, heightMm: 300 }, root: { kind: 'col', children: [{ kind: 'lines', series, ...more }] } }, { baseDir: '.' });
  const errors = (r: ReturnType<typeof plot>) => (r.ok ? '' : r.errors.join());
  const s = (name: string, points: number[][], more = {}) => ({ name, color: '#17756B', points, ...more });

  it('labels a narrow range of large values with different numbers', () => {
    const r = plot({}, [s('Big', [[0, 1000000], [5, 1000100]])]);
    expect(r.ok && r.svg).toContain('1,000,020');
    expect(r.ok && r.svg).not.toContain('>1M<');
  });

  it('refuses a band, a tick or a log axis that does not fit', () => {
    expect(errors(plot({ yRange: [45, 62] }, [s('a', [[0, 50], [1, 60]], { error: [15, 15] })]))).toContain('leaves yRange');
    expect(errors(plot({ xTicks: [{ at: 9, label: 'out' }] }))).toContain('outside the axis');
    expect(errors(plot({ logX: true, xRange: [0, 100] }, [s('a', [[1, 3], [100, 5]])]))).toContain('above zero');
  });

  it('keeps apart the names of lines that end inside the plot', () => {
    const r = plot({ xRange: [0, 10] }, [s('Aa', [[0, 1], [5, 3]]), s('Bb', [[0, 1], [5, 2.98]]), s('Cc', [[0, 1], [5, 2.96]])]);
    const ys = ['Aa', 'Bb', 'Cc'].map((n) => Number(new RegExp(`<text[^>]* y="([\\d.]+)"[^>]*>${n}<`).exec(r.ok ? r.svg : '')![1]));
    expect(ys[1] - ys[0]).toBeGreaterThan(15);
    expect(ys[2] - ys[1]).toBeGreaterThan(15);
  });
});
