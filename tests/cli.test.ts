import fs from 'node:fs';
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import type { AuditReport, ChartJobResult, CompileJobResult, PatchJobResult } from '../src/jobs.js';
import { ROOT, ensureBuilt, hasCommand, runCli, tmpDir } from './cli-helpers.js';

/**
 * Integration tests of the built CLI (dist/bin/cli.js): exit codes, option validation, print
 * target resolution, exports, assets and the auxiliary commands. Each test spawns the CLI.
 */

const EXAMPLE = path.join(ROOT, 'examples/video-world-model.spec.json');
const NO_IMAGE_KEYS = { OPENAI_API_KEY: undefined, GEMINI_API_KEY: undefined, GOOGLE_API_KEY: undefined };
const POSIX = process.platform !== 'win32';

function json<T>(text: string): T {
  return JSON.parse(text) as T;
}

/** What `compile --json` and `patch --json` print: the job result without the inline PNG. */
type CompileJson = Omit<CompileJobResult, 'png'>;
type PatchJson = Omit<PatchJobResult, 'png'>;
/** The parts of a FigureSpec file these tests read and edit. */
interface SpecJson {
  meta: { targetWidthMm?: number; [key: string]: unknown };
  root: { children: Array<{ label?: string }> };
  edges: Array<{ from: string; to: string }>;
}
interface SchemaJson {
  title: string;
  properties: Record<string, unknown>;
  $defs: Record<string, unknown>;
}
interface ReferenceJson {
  venues: Array<{ name: string }>;
  rules: unknown[];
}
interface DoctorJson {
  ok: boolean;
  checks: Array<{ name: string; ok: boolean }>;
  features: Array<{ feature: string }>;
}
interface WorkflowJson {
  maxNodeVisits: number;
  nodes: Array<{ id: string; prompt?: string; contract?: { checks: Array<{ spec: { args: string[] } }> } }>;
}

/** One-line errors: no Node stack frames. */
function expectNoStack(text: string): void {
  expect(text).not.toMatch(/\n\s+at .+:\d+:\d+/);
}

beforeAll(() => ensureBuilt(), 240_000);

describe('a2f compile', () => {
  it('compiles an example and reports the resolved print target', () => {
    const out = tmpDir('compile');
    const r = runCli(['compile', EXAMPLE, '--out-dir', out, '--audit', '--json']);
    expect(r.status).toBe(0);
    const s = json<CompileJson>(r.stdout);
    expect(s.ok).toBe(true);
    expect(s.print).toMatchObject({ targetWidthMm: 174, minFontPt: 7 });
    for (const f of ['svg', 'png', 'grayPng', 'coldPng', 'squintPng', 'audit']) expect(fs.existsSync(s.files[f])).toBe(true);
    expect(path.basename(s.files.audit)).toBe('audit.json');
  });

  it('lets --venue override the width a spec states, and --width-mm override the venue', () => {
    const out = tmpDir('venue');
    const venue = json<CompileJson>(runCli(['compile', EXAMPLE, '--out-dir', out, '--venue', 'nature_1col', '--json']).stdout);
    expect(venue.print).toMatchObject({ targetWidthMm: 89, minFontPt: 6, venue: 'nature_1col' });
    const svg = fs.readFileSync(venue.files.svg, 'utf-8');
    expect(svg).toContain('targetWidthMm&quot;:89');
    expect(svg).toContain('minFontPt&quot;:6');

    const width = json<CompileJson>(runCli(['compile', EXAMPLE, '--out-dir', out, '--venue', 'nature_1col', '--width-mm', '120', '--json']).stdout);
    expect(width.print).toMatchObject({ targetWidthMm: 120, minFontPt: 6, venue: 'nature_1col', widthSource: '--width-mm' });
  });

  it('applies the venue from a2f.config.json, and the spec beats the config', () => {
    const dir = tmpDir('theme');
    fs.writeFileSync(path.join(dir, 'a2f.config.json'), JSON.stringify({ venue: 'nature_1col', palette: 'showlab' }));
    const spec = json<SpecJson>(fs.readFileSync(EXAMPLE, 'utf-8'));
    delete spec.meta.targetWidthMm;
    fs.writeFileSync(path.join(dir, 'a.spec.json'), JSON.stringify(spec));
    const fromConfig = json<CompileJson>(runCli(['compile', path.join(dir, 'a.spec.json'), '--json']).stdout);
    expect(fromConfig.print).toMatchObject({ targetWidthMm: 89, minFontPt: 6, venue: 'nature_1col' });

    spec.meta.targetWidthMm = 150;
    fs.writeFileSync(path.join(dir, 'b.spec.json'), JSON.stringify(spec));
    const fromSpec = json<CompileJson>(runCli(['compile', path.join(dir, 'b.spec.json'), '--json']).stdout);
    expect(fromSpec.print?.targetWidthMm).toBe(150);
    expect(fromSpec.warnings.join('\n')).toMatch(/150 mm .* differs from the nature_1col width \(89 mm\)/);
  });

  it('exits 1 under --strict exactly when the audit has hard violations', () => {
    const out = tmpDir('strict');
    const r = runCli(['compile', EXAMPLE, '--out-dir', out, '--strict', '--width-mm', '50', '--json']);
    const s = json<CompileJson>(r.stdout);
    expect(s.ok).toBe(s.audit?.passedHard);
    expect(r.status).toBe(s.audit?.passedHard ? 0 : 1);
    if (!s.audit?.passedHard) expect(s.failures).toContain('hard audit violations (--strict)');
  });

  it('rejects bad usage with exit 2 and a one-line message', () => {
    const cases: string[][] = [
      ['compile', EXAMPLE, '--trim'],
      ['compile', EXAMPLE, EXAMPLE],
      ['compile', EXAMPLE, '--venue', 'bogus'],
      ['compile', EXAMPLE, '--width-mm', 'abc'],
      ['compile', EXAMPLE, '--width-mm', '20'],
      ['compile', EXAMPLE, '--embed-assets', 'zip'],
      ['compile', 'does-not-exist.spec.json'],
    ];
    for (const args of cases) {
      const r = runCli(args);
      expect(r.status, args.join(' ')).toBe(2);
      expect(r.stderr.trim().length).toBeGreaterThan(0);
      expectNoStack(r.stderr);
    }
  });

  it('reports an invalid spec with exit 1', () => {
    const dir = tmpDir('invalid');
    const file = path.join(dir, 'bad.spec.json');
    fs.writeFileSync(file, JSON.stringify({ version: '1.0', meta: { claim: 'x' }, root: { id: 'a', kind: 'module' } }));
    const r = runCli(['compile', file]);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('FigureSpec validation failed');
    const bad = path.join(dir, 'broken.json');
    fs.writeFileSync(bad, '{bad');
    const r2 = runCli(['compile', bad]);
    expect(r2.status).toBe(2);
    expect(r2.stderr).toMatch(/not valid JSON/);
  });

  it('rejects an edge to an enclosing container with a located error', () => {
    const dir = tmpDir('ancestor');
    const spec = path.join(dir, 'fig.spec.json');
    const away = json<SpecJson>(fs.readFileSync(path.join(ROOT, 'tests/fixtures/routing-away-edges.json'), 'utf-8'));
    away.edges.push({ from: 'c2', to: 'P' });
    fs.writeFileSync(spec, JSON.stringify(away, null, 1));
    const r = runCli(['compile', spec, '--out-dir', path.join(dir, 'out'), '--strict']);
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/fig\.spec\.json:\d+:\d+: edges\[\d+\]\.to .*joins "c2" to its own enclosing container "P"/);
    expect(fs.existsSync(path.join(dir, 'out', 'figure.svg'))).toBe(false);
  });

  it('names the audit after a custom prefix so figures can share a directory', () => {
    const out = tmpDir('prefix');
    const one = json<CompileJson>(runCli(['compile', EXAMPLE, '--out-dir', out, '--prefix', 'fig1', '--audit', '--json']).stdout);
    const two = json<CompileJson>(runCli(['compile', path.join(ROOT, 'examples/agent2figure-pipeline.spec.json'), '--out-dir', out, '--prefix', 'fig2', '--audit', '--json']).stdout);
    expect(path.basename(one.files.audit)).toBe('fig1.audit.json');
    expect(path.basename(two.files.audit)).toBe('fig2.audit.json');
    expect(json<AuditReport>(fs.readFileSync(one.files.audit, 'utf-8')).canvas.width).toBe(one.canvas?.width);
  });

  it('warns about asset placeholders, fails them under --strict, and fails --resolve-assets without a key', () => {
    const dir = tmpDir('assets');
    expect(runCli(['init', 'hybrid'], { cwd: dir }).status).toBe(0);
    const spec = path.join(dir, 'hybrid.spec.json');

    const plain = runCli(['compile', spec, '--json'], { env: NO_IMAGE_KEYS });
    expect(plain.status).toBe(0);
    const p = json<CompileJson>(plain.stdout);
    expect(p.assets?.placeholders.length).toBeGreaterThan(0);
    expect(p.warnings.some((w) => /placeholder/.test(w))).toBe(true);

    const text = runCli(['compile', spec], { env: NO_IMAGE_KEYS });
    expect(text.stdout).toMatch(/Warning: asset ".+" is drawn as a placeholder/);

    const strict = runCli(['compile', spec, '--strict', '--json'], { env: NO_IMAGE_KEYS });
    expect(strict.status).toBe(1);
    expect(json<CompileJson>(strict.stdout).failures.join('\n')).toMatch(/asset placeholder/);

    const resolve = runCli(['compile', spec, '--resolve-assets'], { env: NO_IMAGE_KEYS });
    expect(resolve.status).toBe(1);
    expect(resolve.stderr).toMatch(/no image API key/);
  }, 60_000);

  it.skipIf(!POSIX)('reports a browser that cannot start at once, not after the timeout', () => {
    const out = tmpDir('nochrome');
    const r = runCli(['compile', EXAMPLE, '--out-dir', out, '--pdf', '--json'], { env: { A2F_CHROME_BIN: '/usr/bin/false' } });
    expect(r.status).toBe(1);
    expect(r.ms).toBeLessThan(20_000);
    expect(json<CompileJson>(r.stdout).pdfError).toMatch(/exited with code 1/);
  });

  it('exits 1 when the PPTX export fails', () => {
    const out = tmpDir('pptx');
    const r = runCli(['compile', EXAMPLE, '--out-dir', out, '--pptx', '--python', path.join(out, 'no-such-python'), '--json']);
    expect(r.status).toBe(1);
    expect(json<CompileJson>(r.stdout).pptxError).toMatch(/Python interpreter not found/);
  });
});

describe('a2f audit', () => {
  it('reads the printed width and minimum font from an Agent2Figure SVG', () => {
    const out = tmpDir('audit');
    const c = json<CompileJson>(runCli(['compile', EXAMPLE, '--out-dir', out, '--venue', 'nature_1col', '--json']).stdout);
    const r = runCli(['audit', c.files.svg, '--json']);
    expect(r.status).toBe(0);
    const a = json<AuditReport>(r.stdout);
    // One print shape everywhere: the same as compile's audit.json.
    expect(a.print).toEqual({ widthMm: 89, source: 'SVG root width', minFontPt: 6, targetWidthMm: 89 });
    const audited = json<CompileJson>(runCli(['compile', EXAMPLE, '--out-dir', out, '--venue', 'nature_1col', '--audit', '--json']).stdout);
    expect(audited.audit?.print).toEqual({ widthMm: 89, source: '--venue nature_1col', minFontPt: 6, targetWidthMm: 89 });
    expect(json<AuditReport>(fs.readFileSync(audited.files.audit, 'utf-8')).print).toEqual(audited.audit?.print);
    const explicit = json<AuditReport>(runCli(['audit', c.files.svg, '--width-mm', '174', '--json']).stdout);
    expect(explicit.print).toMatchObject({ widthMm: 174, source: 'explicit width' });
    expect(runCli(['audit', c.files.svg]).stdout).toMatch(/Min font: .* @ 89 mm \(width from SVG root width\); minimum 6 pt/);
  });

  it('fails --strict on hard violations and rejects missing or non-SVG files', () => {
    const dir = tmpDir('audit2');
    const svg = path.join(dir, 'overlap.svg');
    fs.writeFileSync(
      svg,
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 200" width="400" height="200">' +
        '<g class="a2f-node" data-a2f-id="a"><rect class="a2f-shape" x="20" y="20" width="200" height="100"/></g>' +
        '<g class="a2f-node" data-a2f-id="b"><rect class="a2f-shape" x="60" y="40" width="200" height="100"/></g></svg>',
    );
    const r = runCli(['audit', svg, '--strict', '--json']);
    const report = json<AuditReport>(r.stdout);
    expect(r.status).toBe(report.passedHard ? 0 : 1);
    expect(report.passedHard).toBe(false);

    expect(runCli(['audit', path.join(dir, 'nope.svg')]).status).toBe(2);
    const notSvg = path.join(dir, 'x.svg');
    fs.writeFileSync(notSvg, 'hello');
    const r2 = runCli(['audit', notSvg]);
    expect(r2.status).toBe(2);
    expectNoStack(r2.stderr);
  });
});

describe('a2f patch', () => {
  it('keeps the project theme and the venue width when writing a patched spec back', () => {
    const dir = tmpDir('patch');
    fs.writeFileSync(path.join(dir, 'a2f.config.json'), JSON.stringify({ venue: 'nature_1col', palette: 'showlab' }));
    const spec = { version: '1.0', meta: { claim: 'c' }, root: { id: 'r', kind: 'row', children: [{ id: 'a', kind: 'module', label: 'A' }, { id: 'b', kind: 'module', label: 'B' }] }, edges: [{ from: 'a', to: 'b' }] };
    const specPath = path.join(dir, 's.spec.json');
    fs.writeFileSync(specPath, JSON.stringify(spec));
    fs.writeFileSync(path.join(dir, 'p.json'), JSON.stringify({ ops: [{ op: 'update_node', id: 'a', patch: { label: 'A2' } }] }));
    const r = runCli(['patch', specPath, path.join(dir, 'p.json'), '--compile-dir', path.join(dir, 'out'), '--audit', '--json']);
    expect(r.status).toBe(0);
    const res = json<PatchJson>(r.stdout);
    expect(res.print).toMatchObject({ targetWidthMm: 89, venue: 'nature_1col', palette: 'showlab' });
    const written = json<SpecJson>(fs.readFileSync(specPath, 'utf-8'));
    expect(written.meta).toEqual({ claim: 'c' });
    expect(written.root.children[0].label).toBe('A2');

    // Changing the venue drops an explicit width so the new venue's width applies.
    written.meta.targetWidthMm = 174;
    fs.writeFileSync(specPath, JSON.stringify(written));
    fs.writeFileSync(path.join(dir, 'v.json'), JSON.stringify({ ops: [{ op: 'update_meta', patch: { venue: 'neurips' } }] }));
    const v = json<PatchJson>(runCli(['patch', specPath, path.join(dir, 'v.json'), '-o', path.join(dir, 'v.spec.json'), '--compile-dir', path.join(dir, 'out2'), '--json']).stdout);
    expect(v.print?.targetWidthMm).toBe(140);
    expect(json<SpecJson>(fs.readFileSync(path.join(dir, 'v.spec.json'), 'utf-8')).meta.targetWidthMm).toBeUndefined();
    expect(v.warnings.join('\n')).toMatch(/removed meta.targetWidthMm/);
  });

  it('exits 2 for an unreadable patch file and 1 for an operation that fails', () => {
    const dir = tmpDir('patch2');
    fs.writeFileSync(path.join(dir, 'bad.json'), '{bad');
    const r = runCli(['patch', EXAMPLE, path.join(dir, 'bad.json'), '-o', path.join(dir, 'o.json')]);
    expect(r.status).toBe(2);
    expectNoStack(r.stderr);
    fs.writeFileSync(path.join(dir, 'p.json'), JSON.stringify({ ops: [{ op: 'remove_node', id: 'no_such_node' }] }));
    expect(runCli(['patch', EXAMPLE, path.join(dir, 'p.json'), '-o', path.join(dir, 'o.json')]).status).toBe(1);
  });
});

describe('a2f schema, init, palettes, venues, version', () => {
  it('prints JSON Schemas generated from the validator', () => {
    const spec = json<SchemaJson>(runCli(['schema']).stdout);
    expect(spec.title).toMatch(/FigureSpec/);
    expect(spec.properties.root).toMatchObject({ $ref: '#/$defs/LayoutNode' });
    expect(Object.keys(spec.$defs)).toEqual(['LayoutNode', 'Provenance']);
    expect(JSON.stringify(spec.$defs.LayoutNode)).toContain('"flow_field"');
    expect(json<SchemaJson>(runCli(['schema', '--patch']).stdout).title).toMatch(/FigurePatch/);
    const ref = json<ReferenceJson>(runCli(['schema', '--reference']).stdout);
    expect(ref.venues.map((v) => v.name)).toContain('nature_1col');
    expect(ref.rules.length).toBeGreaterThan(3);
  });

  it('scaffolds every template, compiles it, and refuses to overwrite without --force', () => {
    const dir = tmpDir('init');
    for (const t of ['pipeline', 'flow', 'hybrid', 'bio']) {
      const r = runCli(['init', t], { cwd: dir });
      expect(r.status, t).toBe(0);
      const spec = json<SpecJson>(fs.readFileSync(path.join(dir, `${t}.spec.json`), 'utf-8'));
      expect(spec.meta.targetWidthMm, t).toBeUndefined();
      expect(runCli(['compile', path.join(dir, `${t}.spec.json`), '--out-dir', path.join(dir, `out-${t}`)], { env: NO_IMAGE_KEYS }).status, t).toBe(0);
    }
    expect(runCli(['init', 'hybrid'], { cwd: dir }).status).toBe(2);
    expect(runCli(['init', 'hybrid', '--force'], { cwd: dir }).stdout).toMatch(/--resolve-assets/);
    expect(runCli(['init', 'config'], { cwd: dir }).status).toBe(0);
    expect(runCli(['init', 'nope'], { cwd: dir }).status).toBe(2);
  }, 60_000);

  it('scaffolds a theme config whose role colours stay apart in grayscale', () => {
    const dir = tmpDir('init-config');
    expect(runCli(['init', 'config'], { cwd: dir }).status).toBe(0);
    const cfg = json<{ palette?: string; customPalette?: unknown }>(fs.readFileSync(path.join(dir, 'a2f.config.json'), 'utf-8'));
    expect(cfg.palette).toBe('showlab');
    expect(cfg.customPalette).toBeUndefined();
    expect(runCli(['init', 'minimal', '-o', path.join(dir, 'fig.spec.json')]).status).toBe(0);
    const r = runCli(['compile', path.join(dir, 'fig.spec.json'), '--out-dir', path.join(dir, 'out'), '--audit', '--json']);
    expect(r.status, r.stderr).toBe(0);
    const issues = json<CompileJson>(r.stdout).audit?.issues ?? [];
    expect(issues.filter((i) => i.code === 'grayscale_ambiguous')).toEqual([]);
  });

  it('lists palettes and venues and prints the package version', () => {
    expect(runCli(['palettes']).stdout).toMatch(/showlab[\s\S]*nature_1col/);
    const venues = json<Array<{ name: string; targetWidthMm: number }>>(runCli(['venues', '--json']).stdout);
    expect(venues.find((v) => v.name === 'neurips')?.targetWidthMm).toBe(140);
    const pkg = json<{ version: string }>(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf-8'));
    expect(runCli(['--version']).stdout.trim()).toBe(pkg.version);
  });
});

describe('a2f doctor', () => {
  it('reports checks and features as JSON and exits 0 when nothing is required', () => {
    const dir = tmpDir('doctor');
    const r = runCli(['doctor', '--json'], { cwd: dir });
    const d = json<DoctorJson>(r.stdout);
    expect(d.checks.find((c) => c.name === 'Node.js')?.ok).toBe(true);
    expect(d.features.map((f) => f.feature)).toEqual(expect.arrayContaining(['pdf', 'pptx', 'trim', 'chart', 'generate']));
    expect(r.status).toBe(d.ok ? 0 : 1);
    expect(d.ok).toBe(true);
  });

  it.skipIf(!POSIX)('exits 1 when a feature named in --require is missing a dependency', () => {
    const dir = tmpDir('doctor2');
    const r = runCli(['doctor', '--require', 'pdf'], { cwd: dir, env: { A2F_CHROME_BIN: '/usr/bin/false' } });
    expect(r.status).toBe(1);
    expect(r.stdout).toMatch(/\[FAIL\] Chromium \(PDF\)/);
    expect(runCli(['doctor', '--require', 'bogus'], { cwd: dir }).status).toBe(2);
  });

  it('flags an invalid a2f.config.json', () => {
    const dir = tmpDir('doctor3');
    fs.writeFileSync(path.join(dir, 'a2f.config.json'), '{bad');
    const r = runCli(['doctor'], { cwd: dir });
    expect(r.status).toBe(1);
    expect(r.stdout).toMatch(/Theme config.*Invalid JSON/);
  });
});

describe('a2f generate, steer, and run-directory commands', () => {
  it('validates generate options before writing anything', () => {
    const dir = tmpDir('gen');
    for (const args of [
      ['--planner', 'bogus'],
      ['--venue', 'bogus'],
      ['--density', 'huge'],
      ['--palette', 'nope'],
      ['--max-rounds', 'abc'],
      ['--max-rounds', '0'],
      ['--paper', path.join(dir, 'nope.tex')],
    ]) {
      const r = runCli(['generate', '-c', 'x', '-o', path.join(dir, 'w'), '--dry-run', ...args]);
      expect(r.status, args.join(' ')).toBe(2);
      expectNoStack(r.stderr);
    }
    expect(fs.existsSync(path.join(dir, 'w', 'workflow.json'))).toBe(false);
  });

  it('passes the venue and its width to every compile in the workflow', () => {
    const dir = tmpDir('gen2');
    const r = runCli(['generate', '-c', 'x', '-o', dir, '--venue', 'nature_1col', '--dry-run']);
    expect(r.status).toBe(0);
    const wf = json<WorkflowJson>(r.stdout);
    expect(typeof wf.maxNodeVisits).toBe('number');
    const verify = wf.nodes.find((n) => n.id === 'verify_geometry');
    const args = verify?.contract?.checks[0].spec.args;
    expect(args).toEqual(expect.arrayContaining(['--width-mm', '89', '--venue', 'nature_1col', '--strict']));
  });

  it('steers a spec file with --out-dir and leaves the width to the spec', () => {
    const dir = tmpDir('steer');
    const spec = path.join(dir, 'fig.spec.json');
    fs.copyFileSync(EXAMPLE, spec);
    const r = runCli(['steer', spec, 'make it wider', '--out-dir', path.join(dir, 'out'), '--dry-run']);
    expect(r.status).toBe(0);
    const wf = json<WorkflowJson>(r.stdout);
    expect(wf.nodes).toHaveLength(1);
    expect(wf.nodes[0].prompt).toContain(`--compile-dir "${path.join(dir, 'out')}"`);
    expect(wf.nodes[0].prompt).not.toContain('--width-mm');
    expect(runCli(['steer', path.join(dir, 'missing'), 'x', '--dry-run']).status).toBe(2);
    expect(runCli(['steer', spec, 'x', '--engine', 'bogus', '--dry-run']).status).toBe(2);
  });

  it('steers a spec written with comments and trailing commas, as init writes it', () => {
    const dir = tmpDir('steer-jsonc');
    const spec = path.join(dir, 'minimal.spec.json');
    expect(runCli(['init', 'minimal', '-o', spec]).status).toBe(0);
    expect(fs.readFileSync(spec, 'utf-8')).toMatch(/\/\/|\/\*/);
    const r = runCli(['steer', spec, 'make it compact', '--dry-run']);
    expect(r.status, r.stderr).toBe(0);
    expect(json<WorkflowJson>(r.stdout).nodes[0].prompt).toContain('make it compact');
    fs.writeFileSync(spec, '{ "meta": { "claim": "x" }, // comment\n "root": { "id": "a", "kind": "module", "label": "A", }, }\n');
    expect(runCli(['steer', spec, 'x', '--dry-run']).status).toBe(0);
    fs.writeFileSync(spec, '{ "meta": { "claim": "x" ');
    const bad = runCli(['steer', spec, 'x', '--dry-run']);
    expect(bad.status).toBe(2);
    expect(bad.stderr).toMatch(/minimal\.spec\.json:\d+:\d+/);
    expectNoStack(bad.stderr);
  });

  it('rejects missing run directories, papers and review files', () => {
    const dir = tmpDir('rundir');
    expect(runCli(['restore-best', path.join(dir, 'nope')]).status).toBe(2);
    expect(runCli(['snapshot', path.join(dir, 'nope')]).status).toBe(2);
    expect(runCli(['restore-best', dir]).stdout).toMatch(/No rounds recorded/);
    expect(runCli(['index', path.join(dir, 'nope.tex'), '-c', 'x']).status).toBe(2);
    fs.writeFileSync(path.join(dir, 'review.json'), '{bad');
    const r = runCli(['check-review', path.join(dir, 'review.json')]);
    expect(r.status).toBe(2);
    expectNoStack(r.stderr);
  });
});

const HAS_MATPLOTLIB = hasCommand(process.env.A2F_PYTHON || 'python3', ['-c', 'import matplotlib, numpy']);
const HAS_TRIM = HAS_MATPLOTLIB && hasCommand(process.env.A2F_PYTHON || 'python3', ['-c', 'import pikepdf']) && hasCommand('gs', ['--version']);

describe.skipIf(!HAS_MATPLOTLIB)('a2f chart', () => {
  it('renders a multi-panel chart, writes a grayscale preview and audits it', () => {
    const out = tmpDir('chart');
    const r = runCli(['chart', path.join(ROOT, 'examples/multipanel-eval-chart.spec.json'), '-o', out, '--json'], { timeoutMs: 180_000 });
    expect(r.status).toBe(0);
    const s = json<ChartJobResult>(r.stdout);
    expect(s.ok).toBe(true);
    for (const f of ['pdf', 'svg', 'png', 'grayPng', 'audit']) expect(fs.existsSync(s.files[f]), f).toBe(true);
    expect(s.print).toMatchObject({ source: 'SVG root width', minFontPt: 7 });
    expect(s.audit?.print).toEqual(s.print);
    expect(Array.isArray(s.warnings)).toBe(true);
  }, 240_000);

  it.skipIf(!HAS_TRIM)('trims the chart PDF and still reports one result', () => {
    const out = tmpDir('chart-trim');
    const r = runCli(['chart', path.join(ROOT, 'examples/ablation-chart.spec.json'), '-o', out, '--trim', '--json'], { timeoutMs: 180_000 });
    expect(r.status, r.stderr + r.stdout).toBe(0);
    const s = json<ChartJobResult>(r.stdout);
    expect(s.ok).toBe(true);
    expect(s.trimError).toBeUndefined();
    for (const f of ['pdf', 'svg', 'png', 'grayPng', 'audit']) expect(fs.existsSync(s.files[f]), f).toBe(true);
    expect(fs.existsSync(path.join(out, 'ablation_chart.audit.json'))).toBe(true);
  }, 240_000);
});
