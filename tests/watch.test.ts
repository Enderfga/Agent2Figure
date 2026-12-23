import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { PNG } from 'pngjs';
import { afterEach, describe, expect, it } from 'vitest';
import { serveWatch, type WatchServerHandle } from '../src/index.js';
import { runCompileJob } from '../src/jobs.js';

const handles: WatchServerHandle[] = [];
const dirs: string[] = [];
afterEach(async () => {
  for (const h of handles.splice(0)) await h.close();
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

function writeSpec(file: string, label: string, atomic: boolean): void {
  const spec = {
    version: '1.0',
    meta: { claim: 'watch' },
    root: { id: 'r', kind: 'row', children: [{ id: 'a', kind: 'module', label }, { id: 'b', kind: 'module', label: 'B' }] },
    edges: [{ from: 'a', to: 'b' }],
  };
  if (atomic) {
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(spec));
    fs.renameSync(tmp, file);
  } else {
    fs.writeFileSync(file, JSON.stringify(spec));
  }
}

interface State {
  ok: boolean;
  passed?: boolean;
  svg?: string;
  targetWidthMm: number;
  printedWidthMm: number;
  build: number;
  warnings?: string[];
  errors?: string[];
  routingProblems?: string[];
  audit?: { print: { widthMm: number } };
}

async function state(h: WatchServerHandle, query = ''): Promise<State> {
  const res = await fetch(`${h.url}/api/state${query}`);
  expect(res.status).toBe(200);
  return (await res.json()) as Awaited<ReturnType<typeof state>>;
}

async function waitFor(check: () => Promise<boolean>, timeoutMs = 8000): Promise<void> {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    if (await check()) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('condition not met in time');
}

describe('watch workbench', () => {
  it('keeps reloading after atomic (rename) saves and in-place writes', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'a2f-watch-'));
    dirs.push(dir);
    const spec = path.join(dir, 'spec.json');
    writeSpec(spec, 'Start', false);
    const h = await serveWatch({ specPath: spec, port: 0 });
    handles.push(h);
    expect((await state(h)).svg).toContain('Start');
    for (const [label, atomic] of [
      ['EditOne', false],
      ['EditTwo', true],
      ['EditThree', true],
      ['EditFour', false],
    ] as const) {
      writeSpec(spec, label, atomic);
      await waitFor(async () => Boolean((await state(h, '?t=1')).svg?.includes(label)));
    }
  }, 60_000);

  it('picks up an a2f.config.json created after start and reports a busy port', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'a2f-watch-'));
    dirs.push(dir);
    const spec = path.join(dir, 'spec.json');
    writeSpec(spec, 'Cfg', false);
    const h = await serveWatch({ specPath: spec, port: 0 });
    handles.push(h);
    expect((await state(h)).targetWidthMm).toBe(174);
    fs.writeFileSync(path.join(dir, 'a2f.config.json'), JSON.stringify({ venue: 'nature_1col' }));
    await waitFor(async () => (await state(h)).targetWidthMm === 89);

    await expect(serveWatch({ specPath: spec, port: h.port })).rejects.toThrow(/port \d+ is already in use/);
  }, 60_000);

  it('builds once per save, even after the stat poll has looked', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'a2f-watch-'));
    dirs.push(dir);
    const spec = path.join(dir, 'spec.json');
    writeSpec(spec, 'Once', false);
    const h = await serveWatch({ specPath: spec, port: 0 });
    handles.push(h);
    for (const [label, atomic] of [
      ['SavedAtomically', true],
      ['SavedInPlace', false],
    ] as const) {
      const before = (await state(h)).build;
      writeSpec(spec, label, atomic);
      await waitFor(async () => Boolean((await state(h)).svg?.includes(label)));
      // The poll samples every second; give it two looks at the saved file.
      await new Promise((r) => setTimeout(r, 2600));
      expect((await state(h)).build, label).toBe(before + 1);
    }
  }, 60_000);

  it('rebuilds when a component library or a symbol file changes', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'a2f-watch-'));
    dirs.push(dir);
    const lib = path.join(dir, 'lib', 'components.json');
    fs.mkdirSync(path.dirname(lib));
    const writeLib = (label: string) =>
      fs.writeFileSync(lib, JSON.stringify({ components: { box: { node: { id: 'm', kind: 'module', label } } } }));
    writeLib('LibOne');
    fs.writeFileSync(path.join(dir, 'a2f.config.json'), JSON.stringify({ components: 'lib/components.json' }));
    const art = path.join(dir, 'art', 'mark.svg');
    fs.mkdirSync(path.dirname(art));
    const writeArt = (fill: string) =>
      fs.writeFileSync(art, `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="10" height="10" fill="${fill}"/></svg>`);
    writeArt('#123456');
    const spec = path.join(dir, 'spec.json');
    fs.writeFileSync(
      spec,
      JSON.stringify({
        meta: { claim: 'watch inputs' },
        root: { id: 'r', kind: 'row', children: [{ use: 'box', id: 'b' }, { id: 's', kind: 'symbol', src: 'art/mark.svg', label: 'Mark' }] },
        edges: [{ from: 'b', to: 's' }],
      }),
    );
    const h = await serveWatch({ specPath: spec, port: 0 });
    handles.push(h);
    const first = await state(h);
    expect(first.ok, first.errors?.join('\n')).toBe(true);
    expect(first.svg).toContain('LibOne');
    expect(first.svg?.toLowerCase()).toContain('#123456');
    writeLib('LibTwo');
    await waitFor(async () => Boolean((await state(h)).svg?.includes('LibTwo')));
    writeArt('#654321');
    await waitFor(async () => Boolean((await state(h)).svg?.toLowerCase().includes('#654321')));
  }, 60_000);

  it('reuses images cached by compile --out-dir before the ones next to the spec', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'a2f-watch-'));
    dirs.push(dir);
    const spec = path.join(dir, 'spec.json');
    const asset = { id: 'scene', kind: 'asset', prompt: 'a robot arm', aspect: '4:3', label: 'Scene' };
    fs.writeFileSync(spec, JSON.stringify({ meta: { claim: 'assets' }, root: { id: 'r', kind: 'row', children: [asset, { id: 'm', kind: 'module', label: 'M' }] } }));
    const hash = crypto.createHash('sha256').update(`openai:${asset.aspect}:false:${asset.prompt}`).digest('hex').slice(0, 12);
    const png = new PNG({ width: 4, height: 3 });
    png.data.fill(200);
    const outDir = path.join(dir, 'out');
    fs.mkdirSync(path.join(outDir, '.assets'), { recursive: true });
    fs.writeFileSync(path.join(outDir, '.assets', `scene_${hash}.png`), PNG.sync.write(png));

    const plain = await serveWatch({ specPath: spec, port: 0 });
    handles.push(plain);
    expect((await state(plain)).warnings?.join('\n')).toMatch(/"scene" is drawn as a placeholder/);
    const cached = await serveWatch({ specPath: spec, port: 0, outDir });
    handles.push(cached);
    const s = await state(cached);
    expect(s.warnings?.join('\n') ?? '').not.toMatch(/placeholder/);
    expect(s.svg).toContain('<image');
  }, 60_000);

  it('downloads a remote image once, into the first cache, and names a failed download', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'a2f-watch-'));
    dirs.push(dir);
    const png = new PNG({ width: 4, height: 3 });
    png.data.fill(120);
    let hits = 0;
    const server = http.createServer((req, res) => {
      hits++;
      if (req.url === '/scene.png') res.writeHead(200, { 'content-type': 'image/png' }).end(PNG.sync.write(png));
      else res.writeHead(404).end();
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    try {
      const spec = path.join(dir, 'spec.json');
      const write = (src: string) =>
        fs.writeFileSync(spec, JSON.stringify({ meta: { claim: 'remote' }, root: { id: 'r', kind: 'row', children: [{ id: 'scene', kind: 'asset', src, label: 'Scene' }, { id: 'm', kind: 'module', label: 'M' }] } }));
      write(`${base}/scene.png`);
      const outDir = path.join(dir, 'out');
      const h = await serveWatch({ specPath: spec, port: 0, outDir });
      handles.push(h);
      const s = await state(h);
      expect(s.warnings?.join('\n') ?? '').not.toMatch(/placeholder/);
      expect(s.svg).toMatch(/<image href="data:image\/png;base64,/);
      expect(fs.readdirSync(path.join(outDir, '.assets')).filter((f) => f.startsWith('remote_'))).toHaveLength(1);
      await h.rebuild();
      expect(hits).toBe(1);
      write(`${base}/gone.png`);
      await h.rebuild();
      expect((await state(h)).warnings?.join('\n')).toContain(`asset "scene" is drawn as a placeholder (cannot fetch ${base}/gone.png: the server answered HTTP 404)`);
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }, 60_000);

  it('keeps the LaTeX export current in the folder it watches, without building twice', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'a2f-watch-'));
    dirs.push(dir);
    const photo = new PNG({ width: 4, height: 3 });
    photo.data.fill(90);
    fs.writeFileSync(path.join(dir, 'photo.png'), PNG.sync.write(photo));
    const spec = path.join(dir, 'spec.json');
    const write = (label: string) =>
      fs.writeFileSync(
        spec,
        JSON.stringify({
          meta: { claim: 'latex' },
          root: { id: 'r', kind: 'row', children: [{ id: 'scene', kind: 'asset', src: 'photo.png', label: 'Scene' }, { id: 'm', kind: 'module', label }] },
          edges: [{ from: 'scene', to: 'm' }],
        }),
      );
    write('First');
    const h = await serveWatch({ specPath: spec, port: 0, tikz: true, prefix: 'arch' });
    handles.push(h);
    const read = (name: string, from = dir) => fs.readFileSync(path.join(from, name), 'utf-8');
    expect(read('arch.tikz')).toContain('First');
    expect(JSON.stringify(await state(h))).not.toContain('data-a2f-rich');
    const styleWritten = fs.statSync(path.join(dir, 'a2f-tikz.sty')).mtimeMs;

    const before = (await state(h)).build;
    write('Second');
    await waitFor(async () => read('arch.tikz').includes('Second'));
    // The files it wrote lie in the folder it watches; give the watch and the poll time to see them.
    await new Promise((r) => setTimeout(r, 2600));
    expect((await state(h)).build).toBe(before + 1);
    expect(fs.statSync(path.join(dir, 'a2f-tikz.sty')).mtimeMs).toBe(styleWritten);

    // The same files as compile writes
    const compiled = path.join(dir, 'compiled');
    await runCompileJob({ specPath: spec, outDir: compiled, prefix: 'arch', tikz: true });
    for (const name of ['arch.tikz', 'arch-standalone.tex', 'a2f-tikz.sty', ...fs.readdirSync(path.join(compiled, 'arch-images')).map((f) => `arch-images/${f}`)]) {
      expect(fs.readFileSync(path.join(dir, name)).equals(fs.readFileSync(path.join(compiled, name))), name).toBe(true);
    }

    // A spec with a mistake leaves the last good figure in place for the paper
    fs.writeFileSync(spec, '{');
    await waitFor(async () => !(await state(h)).ok);
    expect(read('arch.tikz')).toContain('Second');
  }, 60_000);

  it('reports a LaTeX export it cannot write and still shows the figure', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'a2f-watch-'));
    dirs.push(dir);
    const spec = path.join(dir, 'spec.json');
    writeSpec(spec, 'Shown', false);
    fs.mkdirSync(path.join(dir, 'figure.tikz'));
    const h = await serveWatch({ specPath: spec, port: 0, tikz: true });
    handles.push(h);
    const s = await state(h);
    expect(s.ok).toBe(true);
    expect(s.passed).toBe(false);
    expect(s.svg).toContain('Shown');
    expect(s.warnings?.join('\n')).toMatch(/TikZ export failed: .*figure\.tikz/);
  }, 60_000);

  it('audits at the width the figure prints at and reports it', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'a2f-watch-'));
    dirs.push(dir);
    const spec = path.join(dir, 'spec.json');
    writeSpec(spec, 'Width', false);
    const h = await serveWatch({ specPath: spec, port: 0, venue: 'neurips' });
    handles.push(h);
    const s = await state(h);
    const root = Number(/<svg[^>]*\swidth="([0-9.]+)mm"/.exec(s.svg!)![1]);
    expect(s.targetWidthMm).toBe(140);
    expect(s.printedWidthMm).toBe(Math.min(140, root));
    expect(s.audit!.print.widthMm).toBe(s.printedWidthMm);
    expect(s.passed).toBe(true);
    expect(s.routingProblems).toEqual([]);
  }, 60_000);
});
