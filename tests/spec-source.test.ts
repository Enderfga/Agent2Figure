import fs from 'node:fs';
import path from 'node:path';
import { gunzipSync, inflateRawSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import {
  COMPILER_VERSION,
  applyDirection,
  compileFigureSpec,
  crc32,
  deflateRaw,
  encodeSpecSource,
  findEmbeddedSource,
  generateAltText,
  gzip,
  portableSourceSpec,
  relativePath,
  toBase64,
  validateFigureSpec,
} from '../src/index.js';
import { extractEmbeddedSpec } from '../src/commands/language.js';

const ROOT = path.resolve(import.meta.dirname, '..');
const example = (name: string) => JSON.parse(fs.readFileSync(path.join(ROOT, 'examples', `${name}.spec.json`), 'utf-8')) as Record<string, unknown>;

describe('the source travels with the figure', () => {
  it('deflates to streams any inflater reads back', () => {
    const inputs: Uint8Array[] = [
      new Uint8Array(0),
      new Uint8Array([7]),
      new TextEncoder().encode('abcabcabcabcabcabcabcabcabc'),
      new TextEncoder().encode('x'.repeat(70000)),
      Uint8Array.from({ length: 5000 }, (_, i) => (i * 7919 + (i >> 3)) & 0xff),
      new TextEncoder().encode(fs.readFileSync(path.join(ROOT, 'examples/video-world-model.spec.json'), 'utf-8')),
    ];
    for (const data of inputs) {
      expect(Buffer.from(inflateRawSync(deflateRaw(data)))).toEqual(Buffer.from(data));
      expect(Buffer.from(gunzipSync(gzip(data)))).toEqual(Buffer.from(data));
    }
  });

  it('is deterministic and compresses JSON', () => {
    const json = new TextEncoder().encode(JSON.stringify(example('multimodal-transformer')));
    expect(toBase64(gzip(json))).toBe(toBase64(gzip(json)));
    expect(gzip(json).length).toBeLessThan(json.length / 2.5);
    expect(crc32(new TextEncoder().encode('123456789'))).toBe(0xcbf43926);
    expect(toBase64(new TextEncoder().encode('any carnal pleas'))).toBe(Buffer.from('any carnal pleas').toString('base64'));
  });

  it('embeds the compiled spec and the compiler version in the main SVG only', () => {
    const raw = example('agent2figure-pipeline');
    const compiled = compileFigureSpec(raw);
    expect(compiled.ok).toBe(true);
    if (!compiled.ok) return;
    const found = findEmbeddedSource(compiled.svg)!;
    expect(found.compilerVersion).toBe(COMPILER_VERSION);
    expect(found.encoding).toBe('gzip+base64');
    expect(found.payload).toBe(encodeSpecSource(raw));
    expect(findEmbeddedSource(compiled.coldSvg)).toBeNull();
    expect(extractEmbeddedSpec(compiled.svg).spec).toEqual(raw);
  });

  it('round-trips: compiling the extracted spec gives the same bytes', () => {
    for (const name of ['video-world-model', 'bio-protein-design', 'teaser-world-policy']) {
      const compiled = compileFigureSpec(example(name), { assetBaseDir: path.join(ROOT, 'examples') });
      expect(compiled.ok).toBe(true);
      if (!compiled.ok) continue;
      const got = extractEmbeddedSpec(compiled.svg);
      const again = compileFigureSpec(got.spec, { assetBaseDir: path.join(ROOT, 'examples') });
      expect(again.ok && again.svg === compiled.svg, name).toBe(true);
    }
  });

  it('records output options that change the bytes, so verify can recompile the same way', () => {
    const compiled = compileFigureSpec(example('multimodal-transformer'), { xray: true, embedAssets: 'link' });
    expect(compiled.ok).toBe(true);
    if (!compiled.ok) return;
    expect(extractEmbeddedSpec(compiled.svg).options).toEqual({ embedAssets: 'link', xray: true });
  });

  it('embeds asset and symbol paths relative to the spec directory, never absolute', () => {
    expect(relativePath('/a/b/spec', '/a/b/spec/out/.assets/x.png')).toBe('out/.assets/x.png');
    expect(relativePath('/a/b/spec', '/a/c/y.svg')).toBe('../../c/y.svg');
    const base = path.join(ROOT, 'examples');
    const raw = {
      meta: { claim: 'c' },
      root: { id: 'r', kind: 'row', children: [{ id: 'img', kind: 'asset', label: 'I', src: path.join(base, '.assets', 'img.png') }, { id: 'n', kind: 'note', label: '/not/a/src' }] },
    };
    const compiled = compileFigureSpec(raw, { assetBaseDir: base });
    expect(compiled.ok).toBe(true);
    if (!compiled.ok) return;
    const embedded = extractEmbeddedSpec(compiled.svg).spec as typeof raw;
    expect(embedded.root.children[0].src).toBe('.assets/img.png');
    expect(embedded.root.children[1]).toEqual(raw.root.children[1]);
    expect(portableSourceSpec(raw)).toBe(raw);
  });

  it('reports SVGs without an embedded spec and corrupt payloads', () => {
    expect(extractEmbeddedSpec('<svg xmlns="http://www.w3.org/2000/svg"/>').error).toContain('no embedded FigureSpec');
    expect(extractEmbeddedSpec('<svg><metadata id="a2f-source" data-a2f-encoding="gzip+base64">AAAA</metadata></svg>').error).toContain('corrupt');
  });
});

describe('accessibility', () => {
  it('gives the root svg role="img", a title and the generated description', () => {
    const raw = example('multimodal-transformer');
    const compiled = compileFigureSpec(raw);
    expect(compiled.ok).toBe(true);
    if (!compiled.ok) return;
    const head = compiled.svg.split('\n').slice(0, 2).join('\n');
    expect(head).toContain('role="img" aria-labelledby="a2f-title a2f-desc"');
    expect(head).toContain('<title id="a2f-title">Two-Stream Multimodal Transformer Architecture</title>');
    expect(compiled.svg).toContain(`<desc id="a2f-desc">${compiled.altText.split('\n')[0]}`);
    expect(compiled.coldSvg).toContain('<desc id="a2f-desc">');
  });

  it('describes claim, caption, direction, groups in order and every connection', () => {
    const { spec } = validateFigureSpec({
      meta: { title: 'Tiny VAE', claim: 'An encoder maps x to z_{t}.', caption: 'Overview.', direction: 'TB' },
      root: {
        id: 'r',
        kind: 'row',
        children: [
          { id: 'x', kind: 'io', label: 'Image x', sublabel: 'H×W' },
          { id: 'p', kind: 'panel', title: 'Model', stepTag: 'a', children: [{ id: 'row1', kind: 'row', children: [{ id: 'enc', kind: 'trapezoid', label: 'Encoder', role: 'trainable' }, { id: 'z', kind: 'tensor', label: 'Latent z_{t}' }] }] },
          { id: 'hidden', kind: 'note', label: 'Detail', detailLevel: 'L3' },
          { id: 'add', kind: 'op', symbol: '⊕' },
        ],
      },
      edges: [
        { from: 'x', to: 'enc', label: 'pixels' },
        { from: 'enc', to: 'z', kind: 'residual' },
        { from: 'z', to: 'hidden' },
        { from: 'z', to: 'add', bidirectional: true },
      ],
      legend: [{ label: 'Trainable', role: 'trainable' }],
    });
    // As laid out: "TB" turned the root row into a column.
    expect(generateAltText(applyDirection(spec!))).toBe(
      [
        'Tiny VAE. An encoder maps x to z_t.',
        'Caption: Overview.',
        'The diagram reads top to bottom.',
        'Parts:',
        '- Image x (H × W).',
        '- (a) Model: Encoder, trainable; Latent z_t.',
        '- operator ⊕.',
        'Connections:',
        '- Image x → Encoder ("pixels").',
        '- Encoder → Latent z_t (skip connection).',
        '- Latent z_t ↔ operator ⊕.',
        'Legend: Trainable.',
      ].join('\n'),
    );
  });

  it('states the direction the root is laid out in, whatever meta.direction says', () => {
    const leaves = ['a', 'b'].map((id) => ({ id, kind: 'module', label: id.toUpperCase() }));
    const sentence = (meta: Record<string, unknown>, root: Record<string, unknown>) => {
      const compiled = compileFigureSpec({ meta: { claim: 'c', ...meta }, root });
      if (!compiled.ok) throw new Error(compiled.validation.errors.join('\n'));
      const line = compiled.altText.split('\n').find((l) => l.startsWith('The diagram reads'));
      expect(compiled.svg).toContain(`<desc id="a2f-desc">${compiled.altText.split('\n')[0]}`);
      return line;
    };
    expect(sentence({}, { id: 'r', kind: 'row', children: leaves })).toBe('The diagram reads left to right.');
    expect(sentence({}, { id: 'c', kind: 'col', children: leaves })).toBe('The diagram reads top to bottom.');
    expect(sentence({}, { id: 's', kind: 'stack', children: leaves })).toBe('The diagram reads top to bottom.');
    expect(sentence({}, { id: 'p', kind: 'panel', layout: 'row', title: 'P', children: leaves })).toBe('The diagram reads left to right.');
    expect(sentence({ direction: 'TB' }, { id: 'r', kind: 'row', children: leaves })).toBe('The diagram reads top to bottom.');
    expect(sentence({ direction: 'TB' }, { id: 'c', kind: 'col', children: leaves })).toBe('The diagram reads top to bottom.');
    // a grid fills row by row in two dimensions, and a single leaf has no direction: no sentence
    expect(sentence({}, { id: 'g', kind: 'grid', columns: 2, children: leaves })).toBeUndefined();
    expect(sentence({}, leaves[0])).toBeUndefined();
  });

  it('describes a stack fixture written left to right as reading top to bottom', () => {
    const raw = JSON.parse(fs.readFileSync(path.join(ROOT, 'tests/fixtures/routing-stack-residual.json'), 'utf-8')) as Record<string, unknown>;
    const compiled = compileFigureSpec(raw);
    expect(compiled.ok).toBe(true);
    if (!compiled.ok) return;
    expect(compiled.altText).toContain('The diagram reads top to bottom.');
    const [mha, an1] = ['mha', 'an1'].map((id) => compiled.layout.nodes.get(id)!.rect);
    expect(mha.y + mha.h).toBeLessThanOrEqual(an1.y);
  });
});
