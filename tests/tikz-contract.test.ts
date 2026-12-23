import { describe, expect, it } from 'vitest';
import { resolveLegend } from '../src/compiler/emit/legend.js';
import { type XmlElement, parseXml } from '../src/audit/svg-dom.js';
import { CONTAINER_KINDS, LeafNodeSchema } from '../src/spec/schema.js';
import { SILENT, unsupported } from '../src/export/tikz/grammar.js';
import { runCompileJob } from '../src/jobs.js';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from './cli-helpers.js';
import { allSpecPaths, readSpec } from './primitives-helpers.js';
import { row, tempDir, tikzOf } from './tikz-helpers.js';

/**
 * What keeps the LaTeX export in step with the compiler: these fail in the change that makes a
 * primitive draw something the export does not know, and say what to do about it.
 */

const HOW =
  'The LaTeX export does not know this yet. Add it to src/export/tikz/grammar.ts, draw it in src/export/tikz/scene.ts ' +
  '(or leave it out of the grammar on purpose: the node is then exported as an image), and raise GRAMMAR_VERSION.';

const children = (el: XmlElement) => el.children.filter((c): c is XmlElement => c.type === 'element');
const SHAPES = ['rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon', 'path'];

/** Labels and visible shapes of a drawing that the export writes one command each for. */
function count(svg: string, page: { width: number; height: number }): { labels: number; shapes: number } {
  let labels = 0;
  let shapes = 0;
  const walk = (el: XmlElement, fill?: string, stroke?: string): void => {
    if (SILENT.has(el.name) || el.name === 'svg') return;
    const a = el.attrs;
    fill = a.fill ?? fill;
    stroke = a.stroke ?? stroke;
    if (a.class?.includes('a2f-math')) {
      labels++;
    } else if (el.name === 'text') {
      labels++;
    } else if (SHAPES.includes(el.name)) {
      const unseen = (el.name === 'line' || fill === 'none') && (!stroke || stroke === 'none');
      const background = el.name === 'rect' && Number(a.width) === page.width && Number(a.height) === page.height;
      if (!unseen && !background) shapes++;
    } else for (const c of children(el)) walk(c, fill, stroke);
  };
  for (const c of children(parseXml(svg).root!)) walk(c);
  return { labels, shapes };
}

describe('the LaTeX export keeps up with the compiler', () => {
  for (const rel of allSpecPaths()) {
    it(`draws every part of ${rel} as TikZ code`, () => {
      const { drawing, tikz, warnings, images, compiled } = tikzOf(readSpec(rel));
      const unknown: string[] = [];
      const walk = (el: XmlElement, owner: string): void => {
        if (SILENT.has(el.name)) return;
        const id = el.attrs['data-a2f-kind'] ?? owner;
        const what = unsupported(el);
        if (what) unknown.push(`${what} in a "${id}" node`);
        // Artwork of a symbol is not the compiler's own drawing, and formulas are typeset from source
        else if (el.name === 'g' && !el.attrs.class?.includes('a2f-math')) for (const c of children(el)) walk(c, id);
      };
      for (const c of children(parseXml(drawing).root!)) walk(c, 'figure');
      expect(unknown, HOW).toEqual([]);
      expect(warnings, HOW).toEqual([]);

      if (images.length > 0) return; // artwork and photos are counted in tikz.test.ts
      const want = count(drawing, compiled.layout);
      expect({
        labels: tikz.match(/^\s*\\node\[a2f (?:text|mono)/gm)?.length ?? 0,
        shapes: tikz.match(/^\s*\\(?:fill|draw|filldraw|shade|shadedraw|atfgraded\w+)[[{]/gm)?.length ?? 0,
      }).toEqual(want);
    });
  }

  it('has an example of every kind of node', () => {
    const seen = new Set<string>();
    const walk = (n: { kind: string; children?: never[] }): void => {
      seen.add(n.kind);
      n.children?.forEach(walk);
    };
    for (const rel of allSpecPaths()) walk((readSpec(rel) as { root: never }).root);
    const kinds = [...LeafNodeSchema.options.map((o) => (o.shape as { kind: { value: string } }).kind.value), ...CONTAINER_KINDS];
    expect(kinds.filter((k) => !seen.has(k)), 'Add a fixture that uses this kind to tests/fixtures').toEqual([]);
  });

  it('does not change the figure itself', async () => {
    const spec = path.join(ROOT, 'examples/video-world-model.spec.json');
    const [plain, tikz] = [tempDir('plain'), tempDir('tikz')];
    await runCompileJob({ specPath: spec, outDir: plain });
    await runCompileJob({ specPath: spec, outDir: tikz, tikz: true });
    expect(fs.readFileSync(path.join(tikz, 'figure.svg')).equals(fs.readFileSync(path.join(plain, 'figure.svg')))).toBe(true);
  });
});

describe('a drawing feature the export does not know', () => {
  const spec = row({ id: 'a', kind: 'module', label: 'First' }, { id: 'b', kind: 'module', label: 'Second' });
  const addTo = (id: string, what: string) => (svg: string) => svg.replace(new RegExp(`(<g [^>]*data-a2f-id="${id}"[^>]*>)`), `$1${what}`);
  const gauge = '<meter x="1"/>';

  it('turns that node into an image in its place, and leaves the rest as code', () => {
    const { tikz, warnings, images, compiled } = tikzOf(spec, addTo('a', gauge));
    expect(warnings).toEqual(['a: drawn as an image: the TikZ export cannot draw <meter>']);
    expect(images.map((i) => i.path)).toEqual(['figure-images/a.png']);
    expect(tikz).not.toContain('First');
    expect(tikz).toContain('Second');
    expect(tikz).toContain('(a)'); // still a node to draw to
    const b = compiled.layout.nodes.get('a')!.rect;
    const [, x, y] = /\\node\[a2f node\] at \(([\d.]+),([\d.]+)\)/.exec(tikz)!.map(Number);
    expect(Math.abs(x - (b.x + b.w / 2))).toBeLessThan(3);
    expect(Math.abs(y - (b.y + b.h / 2))).toBeLessThan(3);
  });

  it('is found in an attribute as well as an element', () => {
    const { warnings } = tikzOf(spec, addTo('b', '<rect width="5" height="5" fill="red" filter="url(#glow)"/>'));
    expect(warnings).toEqual(['b: drawn as an image: the TikZ export cannot draw <rect filter>']);
  });

  it('fails a strict compile', async () => {
    const dir = tempDir('tikz-strict');
    const text = row({ id: 's', kind: 'symbol', label: 'S', src: `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 9 9"><text y="8" font-size="8">A</text></svg>')}` });
    fs.writeFileSync(path.join(dir, 'spec.json'), JSON.stringify(text));
    const run = (strict: boolean) => runCompileJob({ specPath: path.join(dir, 'spec.json'), outDir: path.join(dir, 'out'), tikz: true, strict });
    expect((await run(false)).ok).toBe(true);
    const strict = await run(true);
    expect(strict.ok).toBe(false);
    expect(strict.failures.join('\n')).toContain('s: its artwork is an image');
  });
});

describe('the legend', () => {
  it('has each sample beside the label of its own entry, in every case', () => {
    let samples = 0;
    for (const rel of allSpecPaths()) {
      const { tikz, compiled, texts } = tikzOf(readSpec(rel));
      const entries = resolveLegend(compiled.spec);
      const labels = texts.filter((t) => t.id.startsWith('legend/'));
      expect(labels.length, rel).toBe(entries.length);
      const found = [...tikz.matchAll(/a2f legend=\{([^}]*)\}\{([^}]*)\}\{legend\/(\d+)\}/g)].map((m) => ({ every: m[1], names: m[2].split(',').filter(Boolean), n: Number(m[3]) }));
      expect([...new Set(found.map((f) => f.n))], rel).toEqual(entries.flatMap((e, i) => (e.role ?? e.edgeKind ? [i + 1] : []))); // the others are text alone
      for (const { every, names, n } of found) {
        samples++;
        const { role, edgeKind } = entries[n - 1];
        if (edgeKind) expect(every, rel).toMatch(new RegExp(`^(?:every edge,every ${edgeKind})?$`));
        else for (const name of names) expect(compiled.layout.nodes.get(name)?.node.role, `${rel} ${name}`).toBe(role);
      }
    }
    expect(samples).toBeGreaterThan(50);
  });
});
