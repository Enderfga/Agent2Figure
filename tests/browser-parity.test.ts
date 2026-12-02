import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import opentype from 'opentype.js';
import { describe, expect, it, vi } from 'vitest';

// The browser bundle's measurement module in place of the Node one, as scripts/build-browser.mjs does.
vi.mock('../src/compiler/text-measure.js', async () => await import('../src/compiler/browser-text-measure.js'));

const ROOT = path.resolve(import.meta.dirname, '..');
const EXAMPLES = fs
  .readdirSync(path.join(ROOT, 'examples'))
  .filter((f) => f.endsWith('.spec.json'))
  .sort()
  .filter((f) => 'root' in JSON.parse(fs.readFileSync(path.join(ROOT, 'examples', f), 'utf-8')));

/** The examples compiled by the Node compiler, in a separate process (this file's module graph is mocked). */
function nodeSvgs(): Record<string, string> {
  const code = `
    import fs from 'node:fs';
    const { compileFigureSpec } = await import(${JSON.stringify(pathToFileURL(path.join(ROOT, 'src/index.ts')).href)});
    const out = {};
    for (const f of ${JSON.stringify(EXAMPLES)}) {
      const r = compileFigureSpec(JSON.parse(fs.readFileSync(${JSON.stringify(path.join(ROOT, 'examples'))} + '/' + f, 'utf-8')));
      out[f] = r.ok ? r.svg : null;
    }
    process.stdout.write(JSON.stringify(out));
  `;
  const res = spawnSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', code], {
    cwd: ROOT,
    encoding: 'utf-8',
    maxBuffer: 64 * 1024 * 1024,
  });
  if (res.status !== 0) throw new Error(res.stderr);
  return JSON.parse(res.stdout) as Record<string, string>;
}

describe('browser measurement parity', () => {
  it('asks for the TeX engine on every compile that needs it, cached layouts included', async () => {
    const { compileFigureSpec } = await import('../src/compiler/index.js');
    const { mathEngineLoaded, takeMathMissed } = await import('../src/compiler/math.js');
    expect(mathEngineLoaded()).toBe(false);
    const raw = { version: '1.0', meta: { claim: 'x' }, root: { id: 'a', kind: 'module', label: 'Speed $x^2$' }, edges: [] };
    for (let i = 0; i < 3; i++) {
      takeMathMissed();
      const r = compileFigureSpec(raw);
      expect(r.ok && r.validation.warnings.some((w) => w.includes('$x^2$ is drawn as plain text')), `compile ${i}`).toBe(true);
      expect(takeMathMissed(), `compile ${i}`).toBe(true);
    }
  });

  it('compiles every example to the same SVG as Node once the fonts and the TeX engine are loaded', { timeout: 120_000 }, async () => {
    const browser = await import('../src/compiler/browser-text-measure.js');
    const { fontFaces } = await import('../src/compiler/fonts.js');
    const { compileFigureSpec } = await import('../src/compiler/index.js');
    const { setMathEngine } = await import('../src/compiler/math.js');
    const { createBrowserMathEngine } = await import('../src/compiler/math-browser.js');

    // Before the fonts arrive, compiles still work but say their widths are estimates.
    const early = compileFigureSpec({ version: '1.0', meta: { claim: 'x' }, root: { id: 'a', kind: 'module', label: 'A' }, edges: [] });
    expect(early.ok && early.validation.warnings.some((w) => w.includes('Font files are not loaded'))).toBe(true);

    for (const f of new Set(fontFaces().map((x) => x.file))) {
      const buf = fs.readFileSync(path.join(ROOT, 'assets/fonts', f));
      browser.setBrowserFontFace(f, opentype.parse(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength)));
    }
    setMathEngine(createBrowserMathEngine());

    const expected = nodeSvgs();
    for (const f of EXAMPLES) {
      const r = compileFigureSpec(JSON.parse(fs.readFileSync(path.join(ROOT, 'examples', f), 'utf-8')));
      expect(r.ok, f).toBe(true);
      if (!r.ok) continue;
      expect(r.validation.warnings.filter((w) => w.includes('not loaded')), f).toEqual([]);
      expect(r.svg === expected[f], `${f}: browser and Node SVGs differ`).toBe(true);
    }
  });

  it('finds unsupported glyphs in the browser too', async () => {
    const browser = await import('../src/compiler/browser-text-measure.js');
    expect(browser.findUnsupportedGlyphs('∇ ℝ 𝒩')).toEqual(['𝒩']);
  });
});
