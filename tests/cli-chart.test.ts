import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { beforeAll, describe, expect, it } from 'vitest';
import { GRAY_STEP, lightness } from '../src/compiler/palettes.js';
import { formatDiagnostic } from '../src/spec/errors.js';
import { buildChartSpecJsonSchema, chartReferenceMarkdown, validateChartSpec } from '../src/spec/chart-schema.js';
import { ROOT, ensureBuilt, hasCommand, runCli, tmpDir } from './cli-helpers.js';

/**
 * ChartSpec: the schema `a2f chart` validates against before Python runs, its JSON Schema, and the
 * field tables in docs/charts-and-exports.md.
 *
 * Regenerate the docs tables after a schema change with: UPDATE_DOCS=1 npx vitest run tests/cli-chart.test.ts
 */

const DOC = path.join(ROOT, 'docs/charts-and-exports.md');
const BEGIN = /<!-- BEGIN GENERATED: chart reference[^>]*-->\n/;
const END = '<!-- END GENERATED: chart reference -->';
const EXAMPLES = ['examples/ablation-chart.spec.json', 'examples/multipanel-eval-chart.spec.json'];

function errorsOf(spec: unknown): string[] {
  return validateChartSpec(spec).diagnostics.map(formatDiagnostic);
}

beforeAll(() => ensureBuilt(), 240_000);

describe('ChartSpec schema', () => {
  it('accepts the example charts, a bar chart without a type and every kind', () => {
    for (const f of EXAMPLES) expect(errorsOf(JSON.parse(fs.readFileSync(path.join(ROOT, f), 'utf-8'))), f).toEqual([]);
    expect(errorsOf({ labels: ['a', 'b'], values: [1, 2] })).toEqual([]);
    const kinds = [
      { type: 'horizontal_bar', labels: ['a'], values: [1], errors: [0.1] },
      { type: 'stacked_bar', groups: ['g1', 'g2'], series: [{ name: 's', values: [1, 2] }] },
      { type: 'line', x: [1, 2], series: [{ name: 's', values: [1, 2], std: [0.1, 0.2] }], xticks: [1, 2], xticklabels: ['one', 'two'] },
      { type: 'scaling_law', x: [1, 10], series: [{ name: 's', values: [3, 2] }] },
      { type: 'ablation', labels: ['a', 'b'], values: [2, 1], color: '#123456' },
      { type: 'heatmap', values: [[1, 2], [3, 4]], xlabels: ['c1', 'c2'], ylabels: ['r1', 'r2'] },
      { type: 'scatter_pareto', points: [{ name: 'ours', x: 1, y: 2, hero: true, offset: [4, -6] }] },
      { type: 'composite', ncols: 2, widthRatios: [1, 2], panels: [{ type: 'bar', tag: 'x', labels: ['a'], values: [1] }, { type: 'line', x: [1], series: [{ name: 's', values: [1] }] }] },
    ];
    for (const k of kinds) expect(errorsOf(k), k.type).toEqual([]);
  });

  it('names wrong fields, kinds and values with a did-you-mean instead of failing in Python', () => {
    expect(errorsOf({ type: 'line', x: [1, 2, 3], series: [{ name: 'a', y: [1, 2, 3] }] })).toEqual([
      'series[0].values: missing required field "values"; expected array',
      'series[0].y: unknown field "y"; allowed fields: name, values, color, std, linestyle',
    ]);
    expect(errorsOf({ type: 'bar', series: [] }).join('\n')).toMatch(/labels: missing required field "labels"[\s\S]*series: unknown field "series"/);
    expect(errorsOf({ type: 'barr', labels: ['a'], values: [1] })).toEqual(['type: unknown type "barr"; did you mean "bar"?']);
    expect(errorsOf({ type: 'grouped_bar', groups: ['a'], series: [{ name: 's', values: [1] }], legendloc: 'x' })).toEqual([
      'legendloc: unknown field "legendloc"; did you mean "legendLoc"?',
    ]);
    expect(errorsOf({ labels: ['a'], values: [1], palette: 'warm' })[0]).toMatch(/palette: invalid palette "warm"/);
    // Figure settings belong at the top level, not in a panel.
    expect(errorsOf({ type: 'composite', panels: [{ type: 'bar', labels: ['a'], values: [1], palette: 'semantic' }] })[0]).toMatch(/^panels\[0\]\.palette: unknown field "palette"/);
  });

  it('checks that data lengths agree', () => {
    expect(errorsOf({ labels: ['a', 'b'], values: [1] })).toEqual(['values: values has 1 item for 2 labels; give one value per label']);
    expect(errorsOf({ labels: ['a'], values: [1], highlightIndices: [3] })).toEqual(['highlightIndices[0]: index 3 is past the last bar (1 labels)']);
    expect(errorsOf({ type: 'grouped_bar', groups: ['a', 'b'], series: [{ name: 'ours', values: [1] }] })).toEqual([
      'series[0].values: series[0] ("ours").values has 1 item for 2 groups',
    ]);
    expect(errorsOf({ type: 'heatmap', values: [[1, 2], [3]] })).toEqual(['values[1]: row 1 has 1 values, row 0 has 2']);
    expect(errorsOf({ type: 'composite', ncols: 2, widthRatios: [1], panels: [{ labels: ['a'], values: [1, 2] }, { labels: ['b'], values: [1] }] })).toEqual([
      'panels[0].values: values has 2 items for 1 labels; give one value per label',
      'widthRatios: widthRatios has 1 item for 2 columns',
    ]);
  });

  it('generates a JSON Schema that accepts the examples and rejects unknown fields', () => {
    const ajv = new Ajv2020({ strict: false });
    const validate = ajv.compile(buildChartSpecJsonSchema());
    for (const f of EXAMPLES) expect(validate(JSON.parse(fs.readFileSync(path.join(ROOT, f), 'utf-8'))), f).toBe(true);
    expect(validate({ type: 'bar', labels: ['a'], values: [1], bogus: 1 })).toBe(false);
  });

  it('keeps the generated field tables of docs/charts-and-exports.md current', () => {
    const doc = fs.readFileSync(DOC, 'utf-8');
    const m = BEGIN.exec(doc);
    expect(m, 'docs/charts-and-exports.md lost its GENERATED markers').toBeTruthy();
    const start = m!.index + m![0].length;
    const end = doc.indexOf(END, start);
    const generated = `${chartReferenceMarkdown()}\n`;
    if (process.env.UPDATE_DOCS) {
      fs.writeFileSync(DOC, doc.slice(0, start) + generated + doc.slice(end));
      return;
    }
    expect(doc.slice(start, end)).toBe(generated);
  });
});

describe('a2f chart and a2f schema --chart', () => {
  it('rejects an invalid chart spec with located errors and renders nothing', () => {
    const dir = tmpDir('chart-bad');
    const spec = path.join(dir, 'bad.chart.json');
    fs.writeFileSync(spec, JSON.stringify({ type: 'line', x: [1, 2], series: [{ name: 'a', y: [1, 2] }] }, null, 2));
    const r = runCli(['chart', spec, '-o', path.join(dir, 'out')]);
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/bad\.chart\.json:\d+:\d+: series\[0\]\.values: missing required field "values"/);
    expect(r.stderr).not.toMatch(/KeyError|Traceback/);
    expect(fs.existsSync(path.join(dir, 'out'))).toBe(false);
    const j = JSON.parse(runCli(['chart', spec, '-o', path.join(dir, 'out'), '--json']).stdout);
    expect(j.ok).toBe(false);
    expect(j.diagnostics[0]).toMatchObject({ path: ['series', 0, 'values'], code: 'missing_field' });
  });

  it('prints the ChartSpec JSON Schema', () => {
    const r = runCli(['schema', '--chart']);
    expect(r.status).toBe(0);
    expect(JSON.parse(r.stdout).title).toBe('Agent2Figure ChartSpec');
    expect(runCli(['schema', '--chart', '--patch']).status).toBe(2);
  });
});

const PYTHON = process.env.A2F_PYTHON || 'python3';
const HAS_MATPLOTLIB = hasCommand(PYTHON, ['-c', 'import matplotlib, numpy']);

/** The SVG root width in pt, and the y of every <text> by its content. */
function readChartSvg(file: string): { widthPt: number; textY: (text: string) => number[] } {
  const svg = fs.readFileSync(file, 'utf-8');
  const widthPt = Number(/<svg[^>]*\swidth="([0-9.]+)pt"/.exec(svg)![1]);
  const textY = (text: string) => [...svg.matchAll(/<text[^>]*\sy="([0-9.]+)"[^>]*>([^<]*)<\/text>/g)].filter((m) => m[2] === text).map((m) => Number(m[1]));
  return { widthPt, textY };
}

const MM_TO_PT = 72 / 25.4;

describe.skipIf(!HAS_MATPLOTLIB)('chart rendering', () => {
  it('prints a chart at its target width and keeps a grouped-bar legend above the plot, under the title', () => {
    const out = tmpDir('chart-abl');
    const r = runCli(['chart', path.join(ROOT, 'examples/ablation-chart.spec.json'), '-o', out, '--json'], { timeoutMs: 180_000 });
    expect(r.status, r.stderr).toBe(0);
    const { widthPt, textY } = readChartSvg(path.join(out, 'ablation_chart.svg'));
    expect(widthPt).toBeCloseTo(140 * MM_TO_PT, 1);
    const svg = fs.readFileSync(path.join(out, 'ablation_chart.svg'), 'utf-8');
    const axesTop = Math.min(...[...(/<g id="patch_2">\s*<path d="([^"]+)"/.exec(svg)![1].matchAll(/[ML] [0-9.]+ ([0-9.]+)/g))].map((m) => Number(m[1])));
    const legendBaseline = textY('Direct SVG Coords')[0];
    const titleBaseline = textY('Structural Error Rates Across Pipeline Stages (Lower is Better)')[0];
    expect(legendBaseline).toBeLessThan(axesTop);
    // The title's baseline sits above the legend's text (7.3 pt) with room for its descenders.
    expect(titleBaseline).toBeLessThan(legendBaseline - 7.3);
  }, 240_000);

  it('puts the panel letters of a composite on one baseline and prints it at its target width', () => {
    const out = tmpDir('chart-mp');
    const r = runCli(['chart', path.join(ROOT, 'examples/multipanel-eval-chart.spec.json'), '-o', out, '--json'], { timeoutMs: 180_000 });
    expect(r.status, r.stderr).toBe(0);
    const result = JSON.parse(r.stdout);
    // Each title may run past its plot up to the next panel's tag, so none is shrunk or wrapped.
    expect(result.warnings).toEqual([]);
    const { widthPt, textY } = readChartSvg(path.join(out, 'multipanel_eval.svg'));
    expect(widthPt).toBeCloseTo(174 * MM_TO_PT, 1);
    const tags = ['a', 'b', 'c'].map((t) => textY(t));
    for (const ys of tags) expect(ys).toHaveLength(1);
    expect(new Set(tags.map((ys) => ys[0].toFixed(2))).size).toBe(1);
    // Every title is one line, on the tags' baseline.
    const titles = ['PaperBananaBench (Same Judge, ↑)', 'External SVG Audit Error (↓)', 'Mean Structural Error (↓)'].map((t) => textY(t));
    for (const ys of titles) expect(ys).toHaveLength(1);
    for (const ys of titles) expect(ys[0]).toBeCloseTo(tags[0][0], 1);
    expect(result.audit.issues.filter((i: { code: string }) => i.code === 'grayscale_ambiguous')).toEqual([]);
  }, 240_000);

  it('ladders every palette\'s series colours apart in grayscale, custom colours included', () => {
    const script = [
      'import json, sys',
      `sys.path.insert(0, ${JSON.stringify(path.join(ROOT, 'extras/chart'))})`,
      'import chart_style as cs',
      'out = {k: cs.resolve_chart_colors(k) for k in ["semantic", "warm_diagram", "nmi_pastel", "austere", "showlab"]}',
      // Two custom colours at the same gray level, as a2f.config.json once scaffolded them.
      'out["custom"] = cs.resolve_chart_colors("showlab", {"primary": "#3B7EC2", "trainable": "#D95B5B"})',
      'print(json.dumps({k: [c for c in v] for k, v in out.items()}))',
    ].join('\n');
    const res = spawnSync(PYTHON, ['-c', script], { encoding: 'utf-8' });
    expect(res.status, res.stderr).toBe(0);
    const palettes = JSON.parse(res.stdout) as Record<string, string[]>;
    for (const [name, colors] of Object.entries(palettes)) {
      // Apart in lightness as the audit measures it, by the step it asks of two lines; the range
      // (17-90 L* at 7.5 apart) holds ten colours, and every palette has at most six. (Rec. 709
      // luma once laddered austere's maroon and dark gray 3.3 L* apart.)
      for (let i = 0; i < colors.length; i++) {
        for (let j = i + 1; j < colors.length; j++) {
          expect(Math.abs(lightness(colors[i]) - lightness(colors[j])), `${name}: ${colors[i]} / ${colors[j]}`).toBeGreaterThanOrEqual(GRAY_STEP.outline - 0.1);
        }
      }
    }
    // Hues are kept: the first colour of a palette is never changed, and a moved one keeps its hue.
    expect(palettes.showlab[0]).toBe('#3B7EC2');
    expect(palettes.custom[0]).toBe('#D95B5B');
    expect(palettes.custom[1]).not.toBe('#3B7EC2');
  });
});
