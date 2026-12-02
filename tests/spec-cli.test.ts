import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { compileFigureSpec, loadSpecFile } from '../src/index.js';
import { extractEmbeddedSpec, verifySpecDir, writeMinimalTemplate } from '../src/commands/language.js';

/** The language commands end to end (bin/cli.ts run through tsx, as `a2f` runs from dist), and the library pieces behind the main CLI's schema and init. */

const ROOT = path.resolve(import.meta.dirname, '..');
const TSX = pathToFileURL(path.join(ROOT, 'node_modules/tsx/dist/loader.mjs')).href;
let dir = '';

function a2f(...args: string[]): { code: number; out: string; err: string } {
  const r = spawnSync(process.execPath, ['--import', TSX, path.join(ROOT, 'bin/cli.ts'), ...args], {
    cwd: dir,
    encoding: 'utf-8',
    timeout: 60_000,
  });
  return { code: r.status ?? -1, out: r.stdout, err: r.stderr };
}

beforeAll(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'a2f-cli-'));
});
afterAll(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('a2f language commands', () => {
  it('extract recovers the spec; verify recompiles it byte for byte and catches an edit', () => {
    const spec = { meta: { claim: 'A encodes B.' }, root: { id: 'r', kind: 'row', children: [{ id: 'a', kind: 'io', label: 'A' }, { id: 'b', kind: 'module', label: 'B' }] }, edges: [{ from: 'a', to: 'b' }] };
    const compiled = compileFigureSpec(spec, { assetBaseDir: dir });
    if (!compiled.ok) throw new Error(compiled.validation.errors.join('\n'));
    fs.mkdirSync(path.join(dir, 'out'), { recursive: true });
    const svgPath = path.join(dir, 'out/figure.svg');
    fs.writeFileSync(svgPath, compiled.svg);

    const x = a2f('extract', 'out/figure.svg', '-o', 'extracted.json');
    expect(x.code, x.err).toBe(0);
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'extracted.json'), 'utf-8'))).toEqual(spec);

    const v = a2f('verify', 'out/figure.svg');
    expect(v.code, v.err).toBe(0);
    expect(v.out).toContain('verified');

    fs.writeFileSync(svgPath, compiled.svg.replace('stroke-width', 'stroke-widht'));
    const tampered = a2f('verify', 'out/figure.svg');
    expect(tampered.code).toBe(1);
    expect(tampered.err).toContain('differs from a fresh compile of its embedded spec');

    fs.writeFileSync(path.join(dir, 'plain.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>');
    const none = a2f('extract', 'plain.svg');
    expect(none.code).toBe(1);
    expect(none.err).toContain('no embedded FigureSpec');
  });

  it('verify follows a recorded spec directory only inside the SVG\'s own directory; --spec-dir reads from anywhere', () => {
    const sub = path.join(dir, 'outdir-case');
    fs.mkdirSync(path.join(sub, 'specs'), { recursive: true });
    fs.writeFileSync(path.join(sub, 'specs', 'art.svg'), '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 20"><rect width="40" height="20" fill="#3B7EC2"/></svg>');
    const spec = {
      meta: { claim: 'c' },
      root: { id: 'r', kind: 'row', children: [{ id: 's', kind: 'symbol', src: 'art.svg', label: 'art' }, { id: 'm', kind: 'module', label: 'M' }] },
      edges: [{ from: 's', to: 'm' }],
    };
    fs.writeFileSync(path.join(sub, 'specs', 'spec.json'), JSON.stringify(spec));

    // Compiled into the spec's parent: the recorded "specs" stays inside the SVG's directory and is followed.
    const up = a2f('compile', 'outdir-case/specs/spec.json', '--out-dir', 'outdir-case');
    expect(up.code, up.err).toBe(0);
    const upSvg = fs.readFileSync(path.join(sub, 'figure.svg'), 'utf-8');
    expect(extractEmbeddedSpec(upSvg).specDir).toBe('specs');
    const inside = a2f('verify', 'outdir-case/figure.svg');
    expect(inside.code, inside.err).toBe(0);
    expect(inside.err).toBe('');

    // Compiled into a sibling directory: the recorded "../specs" climbs out, is not followed, and verify says so.
    const c = a2f('compile', 'outdir-case/specs/spec.json', '--out-dir', 'outdir-case/out');
    expect(c.code, c.err).toBe(0);
    const svg = fs.readFileSync(path.join(sub, 'out/figure.svg'), 'utf-8');
    expect(svg).toContain('data-a2f-spec-dir="../specs"');
    const v = a2f('verify', 'outdir-case/out/figure.svg');
    expect(v.code).toBe(1);
    expect(v.err).toContain('records its spec directory as "../specs", which is outside the SVG\'s own directory');
    expect(v.err).toContain('pass --spec-dir');
    const json = a2f('verify', 'outdir-case/out/figure.svg', '--json');
    expect(JSON.parse(json.out)).toMatchObject({ ok: false, specDir: path.join(fs.realpathSync(sub), 'out'), note: expect.stringContaining('../specs') });
    // --spec-dir is the caller's choice: it is used as given.
    const given = a2f('verify', 'outdir-case/out/figure.svg', '--spec-dir', 'outdir-case/specs');
    expect(given.code, given.err).toBe(0);
    const wrong = a2f('verify', 'outdir-case/out/figure.svg', '--spec-dir', 'outdir-case/out');
    expect(wrong.code).toBe(1);
    expect(wrong.err).toContain('were read from');
  });

  it('verifySpecDir refuses absolute, climbing and symlinked recorded directories', () => {
    const root = path.join(dir, 'specdir-case');
    fs.mkdirSync(path.join(root, 'out', 'assets'), { recursive: true });
    fs.mkdirSync(path.join(root, 'elsewhere'), { recursive: true });
    fs.symlinkSync(path.join(root, 'elsewhere'), path.join(root, 'out', 'escape'));
    const svg = path.join(root, 'out', 'figure.svg');
    const svgDir = path.join(root, 'out');
    expect(verifySpecDir(svg)).toEqual({ dir: svgDir });
    expect(verifySpecDir(svg, 'assets')).toEqual({ dir: path.join(svgDir, 'assets') });
    expect(verifySpecDir(svg, '.')).toEqual({ dir: svgDir });
    for (const [recorded, why] of [
      ['..', "is outside the SVG's own directory"],
      ['assets/../../elsewhere', "is outside the SVG's own directory"],
      [path.join(root, 'elsewhere'), 'is an absolute path'],
      ['escape', "leads outside the SVG's own directory through a symbolic link"],
      ['missing', 'does not exist'],
    ]) {
      const r = verifySpecDir(svg, recorded);
      expect(r.dir, recorded).toBe(svgDir);
      expect(r.note, recorded).toContain(why);
    }
    expect(verifySpecDir(svg, '..', path.join(root, 'elsewhere'))).toEqual({ dir: path.join(root, 'elsewhere') });
  });

  it('explain prints the fields of a kind, and every kind without one', () => {
    const e = a2f('explain', 'op');
    expect(e.code, e.err).toBe(0);
    expect(e.out).toContain('symbol');
    expect(a2f('explain').out).toContain('module');
    expect(a2f('explain', 'nope').code).toBe(1);
  });

  it('--json reports a failure as { ok: false, error } on stdout, whatever failed', () => {
    const missing = a2f('compile', 'missing.spec.json', '--json');
    expect(missing.code).toBe(2);
    expect(JSON.parse(missing.out)).toEqual({ ok: false, error: expect.stringContaining('missing.spec.json') });
    fs.writeFileSync(path.join(dir, 'bad-escape.json'), '{ "meta": { "claim": "c" }, "root": { "id": "a", "kind": "module", "label": "\\epsilon" } }');
    const bad = a2f('compile', 'bad-escape.json', '--json');
    expect(bad.code).toBe(2);
    expect(JSON.parse(bad.out).error).toContain('"\\epsilon" is not a JSON escape');
    const audit = a2f('audit', 'missing.svg', '--json');
    expect(JSON.parse(audit.out)).toMatchObject({ ok: false });
  });

  it('init and schema create the output directory, and name a file they cannot write', () => {
    const init = a2f('init', 'flow', '-o', 'newdir/sub/f.spec.json');
    expect(init.code, init.err).toBe(0);
    expect(fs.existsSync(path.join(dir, 'newdir/sub/f.spec.json'))).toBe(true);
    expect(a2f('init', 'minimal', '-o', 'other/m.spec.json').code).toBe(0);
    expect(fs.existsSync(path.join(dir, 'other/figurespec.schema.json'))).toBe(true);
    expect(a2f('schema', '-o', 'schemas/s.json').code).toBe(0);
    fs.writeFileSync(path.join(dir, 'afile'), 'x');
    const blocked = a2f('init', 'flow', '-o', 'afile/f.spec.json');
    expect(blocked.code).toBe(2);
    expect(blocked.err).toMatch(/cannot write .*afile\/f\.spec\.json/);
  });

  it('explain suggests the kind a typo meant', () => {
    expect(a2f('explain', 'stackk').err).toContain('did you mean "stack"?');
  });

  it('registers only explain, extract and verify (schema and init belong to the main CLI)', () => {
    const help = a2f('--help').out;
    for (const cmd of ['explain', 'extract', 'verify', 'schema', 'init']) expect(help).toMatch(new RegExp(`^  ${cmd}\\b`, 'm'));
    expect(help.match(/^  schema\b/gm)).toHaveLength(1);
  });
});

describe('library pieces the CLI and the MCP server call', () => {
  it('writeMinimalTemplate writes a spec that compiles with no warning and the schema its $schema names', () => {
    const [specOut, schemaOut] = writeMinimalTemplate(path.join(dir, 'mini.spec.json'));
    expect(path.basename(schemaOut)).toBe('figurespec.schema.json');
    const schema = JSON.parse(fs.readFileSync(schemaOut, 'utf-8'));
    expect(Object.keys(schema.$defs)).toContain('LayoutNode');
    const loaded = loadSpecFile(specOut);
    expect(loaded.errors).toEqual([]);
    const compiled = compileFigureSpec(loaded.raw, { source: { locations: loaded.locations } });
    expect(compiled.ok).toBe(true);
    if (compiled.ok) expect(compiled.validation.warnings).toEqual([]);
  });
});
