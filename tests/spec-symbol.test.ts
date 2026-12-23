import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { PNG } from 'pngjs';
import { compileFigureSpec, renderSvgToPng } from '../src/index.js';
import { sanitizeSvg } from '../src/compiler/primitives/symbol.js';

const ASSETS = path.resolve(import.meta.dirname, 'assets');
const hostile = fs.readFileSync(path.join(ASSETS, 'symbol-hostile.svg'), 'utf-8');

function figure(symbol: Record<string, unknown>) {
  return {
    meta: { claim: 'symbol probe' },
    root: { id: 'r', kind: 'row', children: [{ id: 'a', kind: 'module', label: 'A' }, { id: 's', kind: 'symbol', ...symbol }] },
    edges: [{ from: 'a', to: 's' }],
  };
}

/** The box the drawing is fitted into (its `<svg class="a2f-symbol-art">`). */
function artBox(svg: string) {
  const m = /<svg class="a2f-symbol-art" x="([\d.-]+)" y="([\d.-]+)" width="([\d.]+)" height="([\d.]+)"/.exec(svg)!;
  return { x: Number(m[1]), y: Number(m[2]), w: Number(m[3]), h: Number(m[4]) };
}

describe('symbol: sanitized inline SVG', () => {
  it('removes scripts, foreignObject, animation, event handlers and external references', () => {
    const out = sanitizeSvg(hostile, 'p')!;
    const all = `${out.rootAttrs}${out.body}`;
    for (const bad of ['<script', 'foreignObject', '<animate', 'onload', 'onclick', 'evil.example', 'javascript:', 'inkscape', '<style', 'class=']) {
      expect(all).not.toContain(bad);
    }
    expect(out.removed).toEqual(
      expect.arrayContaining(['<script>', '<foreignObject>', '<animate>', 'event handler attributes', 'external references', 'CSS at-rule @import']),
    );
    // inline data images stay, remote ones go
    expect(out.body).toContain('href="data:image/png;base64,iVBORw0KGgo="');
    expect(out.body.match(/<image /g)).toHaveLength(1);
  });

  it('prefixes ids and every reference to them, and folds simple CSS rules into inline styles', () => {
    const out = sanitizeSvg(hostile, 'p')!;
    expect(out.body).toContain('<linearGradient id="p-grad">');
    expect(out.body).toContain('clip-path="url(#p-clip)"');
    expect(out.body).toContain('<use href="#p-grad"/>');
    expect(out.body).toContain('<rect x="10" y="10" width="80" height="80" style="fill:#1F77B4;stroke:#0B3C5D"/>');
    // a class rule, then the element's own style (its external url dropped)
    expect(out.body).toContain('style="fill:url(#p-grad);stroke:#333"');
    expect(out.body).not.toMatch(/id="grad"|#grad\b/);
  });

  it('reads the drawing box from viewBox, else width and height', () => {
    expect(sanitizeSvg(hostile, 'p')!.viewBox).toEqual([0, 0, 200, 100]);
    expect(sanitizeSvg('<svg viewBox="-5 0 40 10"><path d="M0 0"/></svg>', 'q')!.viewBox).toEqual([-5, 0, 40, 10]);
    expect(sanitizeSvg('<html/>', 'q')).toBeNull();
  });

  it('inlines the drawing with meet (never slice), aspect kept, edges on the drawn ink', () => {
    const compiled = compileFigureSpec(figure({ src: 'symbol-arm.svg', label: 'Arm' }), { assetBaseDir: ASSETS });
    expect(compiled.ok).toBe(true);
    if (!compiled.ok) return;
    expect(compiled.validation.warnings).toEqual([]);
    const sn = compiled.layout.nodes.get('s')!;
    const ar = sn.anchorRect;
    const box = artBox(compiled.svg);
    expect(box.w / box.h).toBeCloseTo(120 / 80, 1);
    expect(compiled.svg).toContain('viewBox="0 0 120 80" preserveAspectRatio="xMidYMid meet" overflow="hidden">');
    // the anchor is the drawn ink, inside the drawing box; the caption sits below the drawing box
    expect(ar.x).toBeGreaterThanOrEqual(box.x - 0.05);
    expect(ar.x + ar.w).toBeLessThanOrEqual(box.x + box.w + 0.05);
    expect(box.y + box.h).toBeLessThan(sn.rect.y + sn.rect.h);
    expect(compiled.svg).not.toContain('slice');
    const edge = compiled.edges[0];
    expect(edge.end.x).toBeCloseTo(ar.x, 0);
  });

  it('accepts data:image/svg+xml URIs (also in the browser bundle, without a file system)', () => {
    const uri = `data:image/svg+xml;base64,${Buffer.from('<svg viewBox="0 0 10 10"><circle cx="5" cy="5" r="4" fill="#123456"/></svg>').toString('base64')}`;
    const compiled = compileFigureSpec(figure({ src: uri }));
    expect(compiled.ok && compiled.svg.includes('fill="#123456"')).toBe(true);
  });

  it('draws a placeholder and warns when the file cannot be inlined', () => {
    const compiled = compileFigureSpec(figure({ src: 'missing.svg' }), { assetBaseDir: ASSETS });
    expect(compiled.ok).toBe(true);
    if (!compiled.ok) return;
    expect(compiled.svg).toContain('>[symbol]</text>');
    expect(compiled.validation.warnings).toEqual(['symbol "s": cannot inline "missing.svg": file not found; a placeholder is drawn']);
    const hostileFig = compileFigureSpec(figure({ src: 'symbol-hostile.svg' }), { assetBaseDir: ASSETS });
    expect(hostileFig.ok && hostileFig.validation.warnings[0]).toMatch(/^symbol "s": removed from "symbol-hostile.svg": .*<script>/);
  });

  it('gives two instances of the same file distinct ids', () => {
    const spec = figure({ src: 'symbol-hostile.svg' });
    (spec.root.children as Record<string, unknown>[]).push({ id: 't', kind: 'symbol', src: 'symbol-hostile.svg' });
    const compiled = compileFigureSpec(spec, { assetBaseDir: ASSETS });
    expect(compiled.ok).toBe(true);
    if (!compiled.ok) return;
    const ids = [...compiled.svg.matchAll(/ id="([^"]+)"/g)].map((m) => m[1]);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toEqual(expect.arrayContaining(['a2f-sym-s-grad', 'a2f-sym-t-grad']));
  });

  it('reads the file again on every compile, so an edit or a deletion shows in the same process', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'a2f-symbol-'));
    try {
      const file = path.join(dir, 'art.svg');
      const spec = figure({ src: 'art.svg' });
      fs.writeFileSync(file, '<svg viewBox="0 0 100 50"><rect width="100" height="50" fill="#ff0000"/></svg>');
      const first = compileFigureSpec(spec, { assetBaseDir: dir });
      expect(first.ok && first.svg.includes('#ff0000') && first.svg.includes('viewBox="0 0 100 50"')).toBe(true);

      fs.writeFileSync(file, '<svg viewBox="0 0 50 100"><circle cx="25" cy="50" r="20" fill="#00ff00"/></svg>');
      const edited = compileFigureSpec(spec, { assetBaseDir: dir });
      expect(edited.ok).toBe(true);
      if (!edited.ok || !first.ok) return;
      expect(edited.svg).toContain('#00ff00');
      expect(edited.svg).not.toContain('#ff0000');
      // the new aspect ratio reaches layout too
      expect(artBox(first.svg).w).toBeGreaterThan(artBox(first.svg).h);
      expect(artBox(edited.svg).w).toBeLessThan(artBox(edited.svg).h);

      fs.rmSync(file);
      const deleted = compileFigureSpec(spec, { assetBaseDir: dir });
      expect(deleted.ok).toBe(true);
      if (!deleted.ok) return;
      expect(deleted.svg).not.toContain('#00ff00');
      expect(deleted.svg).toContain('>[symbol]</text>');
      expect(deleted.validation.warnings).toEqual(['symbol "s": cannot inline "art.svg": file not found; a placeholder is drawn']);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('symbol: a nested <svg> with effects of its own', () => {
  const VIEW = 'x="4" y="4" width="60" height="60" viewBox="0 0 60 60"';
  const DEFS =
    '<style>.faint{opacity:.5}</style><defs><mask id="m"><rect width="100" height="100" fill="#888"/></mask>' +
    '<filter id="f"><feOffset dx="9" dy="0"/></filter><clipPath id="c"><rect width="30" height="90"/></clipPath></defs>';
  const RECT = '<rect width="40" height="40" fill="#204080"/>';
  const draw = (body: string) => {
    const src = `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">${DEFS}${body}</svg>`)}`;
    const r = compileFigureSpec(figure({ src }));
    if (!r.ok) throw new Error(r.validation.errors.join('; '));
    return PNG.sync.read(renderSvgToPng(r.svg, { scale: 2 })).data;
  };

  it('is drawn as the same drawing in a group with those effects', () => {
    for (const fx of [
      'opacity="0.5"',
      'class="faint"',
      'style="fill:red;opacity:.5"',
      'transform="translate(20 10)"',
      'transform="rotate(20)" opacity="0.6"',
      'mask="url(#m)"',
      'filter="url(#f)" clip-path="url(#c)"',
    ]) {
      expect(draw(`<svg ${VIEW} ${fx}>${RECT}</svg>`).equals(draw(`<g ${fx}><svg ${VIEW}>${RECT}</svg></g>`)), fx).toBe(true);
    }
  });

  it('keeps them where a <use> draws it, and leaves an <svg> without them alone', () => {
    const used = sanitizeSvg(`<svg viewBox="0 0 100 100"><svg id="n" ${VIEW} opacity="0.5">${RECT}</svg><use href="#n" x="30"/></svg>`, 'p')!;
    expect(used.body).toMatch(/<g id="([^"]+)" opacity="0.5"><svg [^>]*>.*<\/svg><\/g><use [^>]*href="#\1"/);
    expect(used.body).not.toMatch(/<svg [^>]*opacity/);
    expect(sanitizeSvg(`<svg viewBox="0 0 100 100"><svg ${VIEW} fill="red">${RECT}</svg></svg>`, 'p')!.body).toMatch(/^<svg [^>]*fill="red"/);
  });
});
