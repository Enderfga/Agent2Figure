import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { auditSvg, compileFigureSpec } from '../src/index.js';
import { measureLeaf } from '../src/compiler/primitives/index.js';
import { MAX_SYMBOL_BYTES, readSymbolSource } from '../src/compiler/primitives/symbol.js';
import { encodeIdPart, sanitizeSvg, sanitizeSvgDocument } from '../src/compiler/svg-sanitize.js';

const ASSETS = path.resolve(import.meta.dirname, 'assets');
const svg = (inner: string, attrs = 'viewBox="0 0 10 10"') => `<svg xmlns="http://www.w3.org/2000/svg" ${attrs}>${inner}</svg>`;
const art = (inner: string) => sanitizeSvg(svg(inner), 'p')!;

function row(...children: Record<string, unknown>[]) {
  return { meta: { claim: 'symbol probe' }, root: { id: 'r', kind: 'row', children } };
}

describe('symbol sanitizer: only the file itself is referenced', () => {
  it('drops a quoted url() whose address contains a parenthesis', () => {
    const out = art(`<rect width="10" height="10" fill="url('http://evil.example/a)b.svg#g')"/>`);
    expect(out.body).toBe('<rect width="10" height="10"/>');
    expect(out.removed).toContain('external references');
  });

  it('drops url() spelled with CSS escapes, in style and in presentation attributes', () => {
    for (const inner of [
      `<rect width="10" height="10" style="fill:\\75 rl(http://evil.example/x.svg#g)"/>`,
      `<rect width="10" height="10" style="fill:\\000075RL(http://evil.example/x.svg#g)"/>`,
      `<rect width="10" height="10" fill="\\75 rl(http://evil.example/x.svg#g)"/>`,
      `<rect width="10" height="10" fill="&#x5c;75 rl(http://evil.example/x.svg#g)"/>`,
    ]) {
      const out = art(inner);
      expect(out.body).toBe('<rect width="10" height="10"/>');
      expect(out.removed).toContain('external references');
    }
  });

  it('drops fetching functions other than url(): image-set, image, cross-fade, element, src', () => {
    for (const fn of [`image-set('http://evil.example/m.png' 1x)`, `-webkit-image-set(url(m.png) 1x)`, `image('m.png')`, `cross-fade(50% url(a.png), url(b.png))`, `element(#a)`, `src('m.png')`]) {
      const out = art(`<g style="mask-image:${fn.replace(/"/g, '&quot;')}"><rect width="10" height="10"/></g>`);
      expect(out.body).toBe('<g><rect width="10" height="10"/></g>');
      expect(out.removed.join(' ')).toMatch(/CSS function|external references/);
    }
  });

  it('drops <style> declarations whose url() hides a closing parenthesis in quotes', () => {
    const out = art(`<style>rect{fill:url('http://evil.example/q)r#x')}</style><rect width="10" height="10"/>`);
    expect(out.body).toBe('<rect width="10" height="10"/>');
    expect(out.removed).toContain('external references');
    // a rule cannot end early inside a string either: the brace in quotes is not the block's end
    const brace = art(`<style>rect{font-family:"}";fill:url(http://evil.example/z)}</style><rect width="10" height="10"/>`);
    expect(brace.body).not.toContain('evil');
  });

  it('keeps non-fetching functions and fragment references, renamed', () => {
    const out = art(
      `<defs><linearGradient id="g"><stop offset="0" stop-color="rgb(1,2,3)"/></linearGradient></defs>` +
        `<rect width="10" height="10" transform="rotate(10 5 5) translate(1,2)" style="fill:url( '#g' );stroke:hsl(10 20% 30%);filter:drop-shadow(0 0 1px rgba(0,0,0,.5))"/>`,
    );
    expect(out.removed).toEqual([]);
    expect(out.body).toContain('transform="rotate(10 5 5) translate(1,2)"');
    expect(out.body).toContain('style="fill:url(#p-g);stroke:hsl(10 20% 30%);filter:drop-shadow(0 0 1px rgba(0,0,0,.5))"');
  });

  it('drops references to ids the file does not define (the figure’s own markers included)', () => {
    const out = art(`<use href="#a2f-arrow-flow"/><rect width="10" height="10" fill="url(#nowhere)" marker-end="url(#a2f-arrow-flow)"/>`);
    expect(out.body).toBe('<rect width="10" height="10"/>');
    expect(out.removed).toEqual(expect.arrayContaining(['references to ids the file does not define (#a2f-arrow-flow)', 'references to ids the file does not define (#nowhere)']));
    // an id on an element the sanitizer drops is not defined either
    const dropped = art(`<foreignObject id="fo"/><use href="#fo"/>`);
    expect(dropped.body).toBe('');
  });

  it('drops a <use> that would draw itself: its own ancestor, or a cycle through other uses', () => {
    const self = art(`<g id="a"><rect width="1" height="1"/><use href="#a" x="1"/><use href="#a" y="1"/></g>`);
    expect(self.body).toBe('<g id="p-a"><rect width="1" height="1"/></g>');
    expect(self.removed).toContain('<use> elements that would draw themselves (#a)');
    const mutual = art(`<g id="a"><use href="#b"/></g><g id="b"><use href="#a"/><rect width="2" height="2"/></g><use href="#b" x="5"/>`);
    expect(mutual.body).toBe('<g id="p-a"/><g id="p-b"><rect width="2" height="2"/></g><use x="5" href="#p-b"/>');
    // a use pointing at itself
    expect(art(`<use id="u" href="#u"/>`).body).toBe('<use id="p-u"/>');
  });

  it('refuses a drawing whose uses expand it past the element budget', () => {
    let defs = '<g id="l0"><rect width="1" height="1"/></g>';
    for (let k = 1; k <= 8; k++) defs += `<g id="l${k}">${Array.from({ length: 10 }, () => `<use href="#l${k - 1}"/>`).join('')}</g>`;
    const r = sanitizeSvgDocument(svg(`<defs>${defs}</defs><use href="#l8"/>`), 'p');
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/expand it to more than 100000 elements/);
  });

  it('refuses a <style> sheet that would cost too much to fold, and keeps the list of removals short', () => {
    const rules = Array.from({ length: 3000 }, (_, k) => `rect{stroke-width:${k}}`).join('');
    const rects = '<rect width="1" height="1"/>'.repeat(2000);
    const t0 = Date.now();
    const r = sanitizeSvgDocument(svg(`<style>${rules}</style>${rects}`), 'p');
    expect(Date.now() - t0).toBeLessThan(5000);
    expect(r.ok === false && r.error).toMatch(/<style> rules match too many elements/);
    // many class rules each matching one element are cheap
    const many = Array.from({ length: 3000 }, (_, k) => `.c${k}{fill:#123456}`).join('');
    const own = Array.from({ length: 3000 }, (_, k) => `<rect class="c${k}" width="1" height="1"/>`).join('');
    expect(sanitizeSvgDocument(svg(`<style>${many}</style>${own}`), 'p').ok).toBe(true);
    const refs = Array.from({ length: 40 }, (_, k) => `<use href="#missing${k}"/>`).join('');
    const out = art(refs);
    expect(out.removed).toHaveLength(17);
    expect(out.removed[16]).toBe('more');
  });

  it('refuses entity declarations that expand without bound, before parsing them', () => {
    const ents = ['<!ENTITY d "xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx">'];
    for (const [n, p] of [['c', 'd'], ['b', 'c'], ['a', 'b']]) ents.push(`<!ENTITY ${n} "${`&${p};`.repeat(100)}">`);
    const doc = `<?xml version="1.0"?><!DOCTYPE svg [${ents.join('')}]>${svg('<text x="1" y="5">&a;</text>')}`;
    const t0 = Date.now();
    const r = sanitizeSvgDocument(doc, 'p');
    expect(Date.now() - t0).toBeLessThan(2000);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/entity declarations expand/);
    // a few small entities (as Illustrator writes them) are fine
    const ai = `<!DOCTYPE svg [<!ENTITY ns_svg "http://www.w3.org/2000/svg"><!ENTITY fill "#123456">]><svg xmlns="&ns_svg;" viewBox="0 0 10 10"><rect width="5" height="5" fill="&fill;"/></svg>`;
    expect(sanitizeSvg(ai, 'p')!.body).toBe('<rect width="5" height="5" fill="#123456"/>');
  });

  it('ignores attribute names an HTML parser would read differently, and data attributes', () => {
    const out = art(
      `<image HREF="http://evil.example/t.png" width="5" height="5"/>` +
        `<rect width="10" height="10" STYLE="fill:url(http://evil.example/s)" data-a2f-kind="module" data-a2f-ink="0 0 1 1"/>`,
    );
    expect(out.body).toBe('<rect width="10" height="10"/>');
    expect(out.removed).toContain('external references');
  });

  it('reports a file that is not well-formed XML or not SVG', () => {
    const bad = sanitizeSvgDocument('<svg viewBox="0 0 10 10"><g></svg>', 'p');
    expect(bad.ok === false && bad.error).toMatch(/^it is not well-formed XML \(Closing tag <\/svg> does not match <g>/);
    const html = sanitizeSvgDocument('<html/>', 'p');
    expect(html.ok === false && html.error).toBe('it is not an SVG document (the root element is <html>)');
    let deep = '';
    for (let k = 0; k < 300; k++) deep += '<g>';
    deep += '<rect width="1" height="1"/>' + '</g>'.repeat(300);
    const nested = sanitizeSvgDocument(svg(deep), 'p');
    expect(nested.ok === false && nested.error).toMatch(/nest more than 256 levels/);
  });

  it('compiles a symbol file with every bypass without referencing anything outside it', () => {
    const uri = `data:image/svg+xml,${encodeURIComponent(
      svg(
        `<style>rect{stroke:url('http://evil.example/rule)x.svg#g')}</style>` +
          `<rect width="10" height="10" fill="url('http://evil.example/sym)a.svg#g')"/>` +
          `<circle cx="5" cy="5" r="2" style="fill:\\75 rl(http://evil.example/esc.svg#g)"/>` +
          `<g style="mask-image:image-set('http://evil.example/m.png' 1x)"><rect width="1" height="1"/></g>` +
          `<use href="#a2f-arrow-flow"/>`,
      ),
    )}`;
    const compiled = compileFigureSpec(row({ id: 's', kind: 'symbol', src: uri }));
    expect(compiled.ok).toBe(true);
    if (!compiled.ok) return;
    const inlined = /<svg class="a2f-symbol-art"[\s\S]*?<\/svg>/.exec(compiled.svg)![0];
    expect(inlined).not.toMatch(/evil|\\75|image-set|a2f-arrow/);
    expect(compiled.validation.warnings.join('\n')).toMatch(/removed from .*external references/);
  });
});

describe('symbol ids', () => {
  it('encodes ids injectively, without "-"', () => {
    const ids = ['icon.a', 'icon_a', 'icon-a', 'icon__a', 'icon_da', 'icon_ha', 'a.b-c_d', 'x', 'é', '_x0000e9'];
    const enc = ids.map(encodeIdPart);
    expect(new Set(enc).size).toBe(ids.length);
    for (const e of enc) expect(e).toMatch(/^[A-Za-z0-9_]+$/);
  });

  it('gives node ids that differ only in "." and "_" their own gradients', () => {
    const grad = (color: string) =>
      `data:image/svg+xml,${encodeURIComponent(svg(`<defs><linearGradient id="g"><stop offset="0" stop-color="${color}"/></linearGradient></defs><rect width="10" height="10" fill="url(#g)"/>`))}`;
    const compiled = compileFigureSpec(row({ id: 'icon.a', kind: 'symbol', src: grad('#ff0000') }, { id: 'icon_a', kind: 'symbol', src: grad('#0000ff') }));
    expect(compiled.ok).toBe(true);
    if (!compiled.ok) return;
    const ids = [...compiled.svg.matchAll(/ id="([^"]+)"/g)].map((m) => m[1]);
    expect(new Set(ids).size).toBe(ids.length);
    // each drawing fills with the gradient defined right before it, and that gradient has its own color
    const arts = [...compiled.svg.matchAll(/<svg class="a2f-symbol-art"[\s\S]*?<\/svg>/g)].map((m) => m[0]);
    expect(arts).toHaveLength(2);
    const colors = arts.map((a) => {
      const id = /<linearGradient id="([^"]+)"><stop offset="0" stop-color="([^"]+)"/.exec(a)!;
      expect(a).toContain(`fill="url(#${id[1]})"`);
      return id[2];
    });
    expect(colors.sort()).toEqual(['#0000ff', '#ff0000']);
  });

  it('keeps one id per element when the file repeats an id', () => {
    const out = art(`<rect id="a" width="1" height="1"/><rect id="a" x="2" width="1" height="1"/><use href="#a" y="3"/>`);
    expect(out.body).toBe('<rect id="p-a" width="1" height="1"/><rect x="2" width="1" height="1"/><use y="3" href="#p-a"/>');
  });
});

describe('symbol sources: regular files only', () => {
  let dir: string;
  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'a2f-symsrc-'));
    fs.mkdirSync(path.join(dir, 'spec'));
    fs.writeFileSync(path.join(dir, 'spec', 'art.svg'), svg('<rect width="10" height="10"/>'));
    fs.writeFileSync(path.join(dir, 'outside.svg'), svg('<rect width="10" height="10"/>'));
    fs.symlinkSync(path.join(dir, 'outside.svg'), path.join(dir, 'spec', 'link.svg'));
  });
  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

  it.skipIf(process.platform === 'win32')('refuses a FIFO without waiting for a writer', () => {
    const fifo = path.join(dir, 'pipe.svg');
    execFileSync('mkfifo', [fifo]);
    // A writer shows up after a while, so a reader that blocks on the FIFO fails this test instead of hanging it.
    const writer = spawn('sh', ['-c', `sleep 3; echo '<svg/>' > '${fifo}'`], { stdio: 'ignore' });
    try {
      const t0 = Date.now();
      expect(readSymbolSource('pipe.svg', dir)).toEqual({ error: 'it is not a regular file' });
      expect(Date.now() - t0).toBeLessThan(2000);
      const compiled = compileFigureSpec(row({ id: 's', kind: 'symbol', src: 'pipe.svg' }), { assetBaseDir: dir });
      expect(compiled.ok && compiled.validation.warnings).toEqual(['symbol "s": cannot inline "pipe.svg": it is not a regular file; a placeholder is drawn']);
    } finally {
      writer.kill('SIGKILL');
    }
  });

  it('refuses directories and devices', () => {
    expect(readSymbolSource('spec', dir)).toEqual({ error: 'it is not a regular file' });
    if (process.platform !== 'win32') expect(readSymbolSource('/dev/null')).toEqual({ error: 'it is not a regular file' });
  });

  it('refuses files over 4 MB, and data URIs that decode to more', () => {
    const big = path.join(dir, 'big.svg');
    fs.writeFileSync(big, Buffer.alloc(MAX_SYMBOL_BYTES + 1, 0x20));
    // (compared on the error alone: a failure must not print 4 MB of text)
    expect(readSymbolSource(big).error).toBe('the file is larger than 4 MB');
    expect(readSymbolSource(`data:image/svg+xml,${'%20'.repeat(MAX_SYMBOL_BYTES + 1)}`).error).toBe('the data URI is larger than 4 MB');
  });

  it('with confineTo, reads only files inside that directory (links followed)', () => {
    const spec = path.join(dir, 'spec');
    expect(readSymbolSource('art.svg', spec, { confineTo: spec }).text).toContain('<rect');
    for (const src of ['../outside.svg', path.join(dir, 'outside.svg'), 'link.svg']) {
      expect(readSymbolSource(src, spec, { confineTo: spec }).error).toMatch(/is outside .*the only directory symbol files may be read from/);
    }
    // unconfined (a local compile) the same paths are read
    expect(readSymbolSource('../outside.svg', spec).text).toContain('<rect');
    const compiled = compileFigureSpec(row({ id: 's', kind: 'symbol', src: '../outside.svg' }), { assetBaseDir: spec, confineTo: spec });
    expect(compiled.ok && compiled.svg).toContain('>[symbol]</text>');
  });

  it('never reads a file for a node that did not go through the compile', () => {
    // measured on its own, a file symbol is a placeholder (square), not read relative to the working directory
    const compiled = compileFigureSpec(row({ id: 's', kind: 'symbol', src: path.join(ASSETS, 'symbol-arm.svg') }));
    expect(compiled.ok).toBe(true);
    if (!compiled.ok) return;
    const leaf = { id: 's', kind: 'symbol' as const, size: 'md' as const, labelSide: 'bottom' as const, src: path.join(ASSETS, 'symbol-arm.svg') };
    const size = measureLeaf(leaf, { density: 'balanced', scale: compiled.layout.scale });
    expect(size.w).toBe(104 + 8);
  });
});

describe('symbol anchor: the drawn ink', () => {
  it('measures the ink of the sanitized drawing, transforms and strokes included, white fills and text excluded', () => {
    const out = art(
      `<rect width="10" height="10" fill="#ffffff"/>` +
        `<g transform="translate(2 3)"><rect width="4" height="2" fill="#123456"/></g>` +
        `<line x1="1" y1="8" x2="7" y2="8" stroke="#000" stroke-width="1"/>` +
        `<text x="0" y="1">label</text>` +
        `<defs><rect id="hidden" x="0" y="0" width="10" height="10"/></defs>`,
    );
    const [x, y, w, h] = out.ink!;
    expect(x).toBeCloseTo(0.5, 5);
    expect(y).toBeCloseTo(3, 5);
    expect(x + w).toBeCloseTo(7.5, 5);
    expect(y + h).toBeCloseTo(8.5, 5);
    // through a use, and nothing measurable at all
    expect(art(`<defs><circle id="c" r="1"/></defs><use href="#c" x="5" y="5"/>`).ink).toEqual([4, 4, 2, 2]);
    expect(art(`<text x="1" y="5">only text</text>`).ink).toBeNull();
  });

  it('attaches edges to what the symbol draws: no dangling endpoint, declared ink equals drawn ink', () => {
    const spec = {
      meta: { claim: 'A robot arm feeds a policy.' },
      root: {
        id: 'r',
        kind: 'row',
        children: [
          { id: 'cam', kind: 'module', label: 'Camera' },
          { id: 'arm', kind: 'symbol', src: 'symbol-arm.svg', label: 'Robot arm' },
          { id: 'pol', kind: 'module', label: 'Policy' },
        ],
      },
      edges: [
        { from: 'cam', to: 'arm' },
        { from: 'arm', to: 'pol' },
      ],
    };
    const compiled = compileFigureSpec(spec, { assetBaseDir: ASSETS });
    expect(compiled.ok).toBe(true);
    if (!compiled.ok) return;
    const sn = compiled.layout.nodes.get('arm')!;
    const ar = sn.anchorRect;
    const box = /<svg class="a2f-symbol-art" x="([\d.]+)" y="([\d.]+)" width="([\d.]+)" height="([\d.]+)"/.exec(compiled.svg)!.slice(1).map(Number);
    // symbol-arm.svg leaves a margin inside its 120x80 viewBox: the anchor is strictly inside the drawing box
    expect(ar.w).toBeLessThan(box[2] - 5);
    expect(ar.y).toBeGreaterThan(box[1]);
    expect(compiled.edges[0].end.x).toBeCloseTo(ar.x, 0);
    expect(compiled.edges[1].start.x).toBeCloseTo(ar.x + ar.w, 0);
    const report = auditSvg(compiled.svg);
    const about = report.issues.filter((i) => i.relatedIds?.includes('arm') || i.elementId === 'arm');
    expect(about.filter((i) => i.code === 'dangling_endpoint')).toEqual([]);
    expect(about.filter((i) => i.code === 'ink_annotation_mismatch')).toEqual([]);
  });

  it('lines rows up on the ink midline and keeps the caption under the drawing', () => {
    const uri = `data:image/svg+xml,${encodeURIComponent(svg('<rect x="0" y="0" width="100" height="20" fill="#24415F"/>', 'viewBox="0 0 100 100"'))}`;
    const compiled = compileFigureSpec(
      row({ id: 'm', kind: 'module', label: 'Module' }, { id: 's', kind: 'symbol', src: uri, label: 'Top strip' }),
    );
    expect(compiled.ok).toBe(true);
    if (!compiled.ok) return;
    const m = compiled.layout.nodes.get('m')!.anchorRect;
    const s = compiled.layout.nodes.get('s')!.anchorRect;
    expect(s.h).toBeCloseTo(104 * 0.2, 0);
    expect(s.y + s.h / 2).toBeCloseTo(m.y + m.h / 2, 0);
  });
});

describe('symbol and asset captions wrap like card titles', () => {
  it('a symbol label wraps at the card title width, the sublabel at least as wide', () => {
    const uri = `data:image/svg+xml,${encodeURIComponent(svg('<rect width="10" height="10"/>'))}`;
    const compiled = compileFigureSpec(
      row({ id: 's', kind: 'symbol', src: uri, label: 'Robot arm with a fairly long caption', sublabel: 'seven degrees of freedom, torque controlled' }),
    );
    expect(compiled.ok).toBe(true);
    if (!compiled.ok) return;
    const sn = compiled.layout.nodes.get('s')!;
    expect(sn.labelBlock!.lines.length).toBeLessThanOrEqual(2);
    expect(sn.sublabelBlock!.lines.length).toBeLessThanOrEqual(2);
  });

  it('an asset label wraps at the card title width, not at its image width', () => {
    const compiled = compileFigureSpec(
      row(
        { id: 'a', kind: 'asset', label: 'Designed 3D Ligand', sublabel: 'Docked High-Affinity Hit', aspect: '1:1', size: 'sm' },
        { id: 'b', kind: 'asset', label: 'Target Binding Pocket', sublabel: 'Multi-view RGB-D capture at 30 Hz with calibrated intrinsics', aspect: '1:1', size: 'sm' },
      ),
    );
    expect(compiled.ok).toBe(true);
    if (!compiled.ok) return;
    const lines = (id: string) =>
      [...compiled.svg.matchAll(new RegExp(`data-a2f-id="${id}"[\\s\\S]*?</g>`, 'g'))][0][0].match(/<text /g)!.length;
    // label and caption each on one line for "a"; "b"'s long caption on at most two
    expect(lines('a')).toBe(1 + 1 + 1); // placeholder text, label, caption
    expect(lines('b')).toBeLessThanOrEqual(1 + 1 + 2);
  });
});
