import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PNG } from 'pngjs';
import { describe, expect, it } from 'vitest';
import { compileFigureSpec, exportSvgToVectorPdf, findHeadlessBrowser, renderSvgToPng, svgPhysicalSizeMm, wrapSvgAsStandaloneHtml } from '../src/index.js';
import { printGray, printGrayFilter } from '../src/compiler/palettes.js';
import { toGrayscalePng, toSquintPng } from '../src/render/renderer.js';

const ROOT = path.resolve(import.meta.dirname, '..');

function compileSvg(meta: Record<string, unknown>, root: unknown): string {
  const r = compileFigureSpec({ version: '1.0', meta: { claim: 'export test', ...meta }, root, edges: [] });
  if (!r.ok) throw new Error(r.validation.errors.join('; '));
  return r.svg;
}

const has = (cmd: string, args: string[]) => spawnSync(cmd, args, { stdio: 'ignore' }).status === 0;
const canPrintPdf = Boolean(findHeadlessBrowser()) && has('pdftoppm', ['-v']);
const hasPython = has('python3', ['--version']);

function luminance(png: PNG): Float64Array {
  const out = new Float64Array(png.width * png.height);
  for (let p = 0; p < out.length; p++) {
    out[p] = 0.2126 * png.data[p * 4] + 0.7152 * png.data[p * 4 + 1] + 0.0722 * png.data[p * 4 + 2];
  }
  return out;
}

/**
 * Solid ink pixels of `a` with no faint ink of `b` within `tol` px: anti-aliasing differences stay
 * at zero, a glyph drawn a few pixels away (a subscript dropped lower) does not.
 */
function inkOutside(a: PNG, b: PNG, tol: number): number {
  const la = luminance(a);
  const lb = luminance(b);
  const w = Math.min(a.width, b.width);
  const h = Math.min(a.height, b.height);
  let bad = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (la[y * a.width + x] >= 90) continue;
      let found = false;
      for (let dy = -tol; dy <= tol && !found; dy++) {
        for (let dx = -tol; dx <= tol && !found; dx++) {
          const yy = y + dy;
          const xx = x + dx;
          if (yy >= 0 && yy < b.height && xx >= 0 && xx < b.width && lb[yy * b.width + xx] < 200) found = true;
        }
      }
      if (!found) bad++;
    }
  }
  return bad;
}

describe('grayscale previews', () => {
  // showlab's trainable coral and aux green: 8.2 L* apart, though Rec. 709 luma of their sRGB
  // values (CSS grayscale()) puts them at 118 and 108, almost one gray
  const CORAL = [0xd9, 0x5b, 0x5b];
  const GREEN = [0x4a, 0x7b, 0x3b];
  const grayOf = (png: Buffer, x: number, y = 0) => {
    const img = PNG.sync.read(png);
    const i = (y * img.width + x) * 4;
    expect(img.data[i]).toBe(img.data[i + 1]);
    expect(img.data[i]).toBe(img.data[i + 2]);
    return img.data[i];
  };

  it('show each colour at the gray of its luminance, as the grayscale audit measures it', () => {
    const img = new PNG({ width: 2, height: 1 });
    img.data.set([...CORAL, 255, ...GREEN, 255]);
    const gray = toGrayscalePng(PNG.sync.write(img));
    expect([grayOf(gray, 0), grayOf(gray, 1)]).toEqual([printGray(0xd9, 0x5b, 0x5b), printGray(0x4a, 0x7b, 0x3b)]);
    expect([grayOf(gray, 0), grayOf(gray, 1)]).toEqual([132, 111]);
  });

  it('draws the grayscale SVG through the same conversion', () => {
    const spec = {
      version: '1.0',
      meta: { claim: 'Two roles', palette: 'showlab' },
      root: { id: 'r', kind: 'row', children: [{ id: 'a', kind: 'module', label: 'A', role: 'trainable' }, { id: 'b', kind: 'module', label: 'B', role: 'aux' }] },
    };
    const c = compileFigureSpec(spec, { grayscale: true });
    if (!c.ok) throw new Error('compile failed');
    expect(c.graySvg).toContain('filter: url(#a2f-print-gray)');
    expect(c.graySvg).toContain(printGrayFilter('a2f-print-gray'));
    expect(c.graySvg).not.toContain('grayscale(100%)');
    // Rendered, the filtered SVG matches the converted colour render (within resvg's rounding)
    const viaFilter = PNG.sync.read(renderSvgToPng(c.graySvg, { scale: 1 }));
    const viaPixels = PNG.sync.read(renderSvgToPng(c.svg, { scale: 1, grayscale: true }));
    expect(viaFilter.width).toBe(viaPixels.width);
    let worst = 0;
    for (let i = 0; i < viaPixels.data.length; i += 4) worst = Math.max(worst, Math.abs(viaFilter.data[i] - viaPixels.data[i]));
    expect(worst).toBeLessThanOrEqual(3);
  });
});

describe('physical size', () => {
  it('prints the PDF page at the figure size and keeps PNG pixels per user unit', () => {
    const svg = compileSvg({ targetWidthMm: 174 }, { id: 'a', kind: 'module', label: 'Encoder' });
    // The figure's printed width: its natural size, narrower than the 174 mm it may take.
    const { widthMm } = svgPhysicalSizeMm(svg);
    expect(widthMm).toBeLessThan(174);
    const page = wrapSvgAsStandaloneHtml(svg);
    expect(page.widthMm).toBeCloseTo(widthMm, 6);
    expect(page.html).toContain(`@page { size: ${widthMm}mm `);
    expect(page.html).toContain("font-family: 'Carlito'; font-weight: 700; font-style: italic");
    expect(page.html).toContain("font-family: 'A2F Symbols'");
    expect(page.html).not.toContain('Liberation');
    const png = PNG.sync.read(renderSvgToPng(svg, { scale: 2 }));
    expect(png.width).toBe(Math.round(widthMm * 7.5) * 2);
  });

  it.skipIf(!canPrintPdf)('exports a 1:1 PDF whose scripts and math sit where the PNG preview shows them', { timeout: 60_000 }, async () => {
    const svg = compileSvg(
      { targetWidthMm: 120 },
      {
        id: 'a',
        kind: 'module',
        // Accented letters on a line without other math: a letter split from its accent between two
        // fonts renders differently in resvg and Chrome.
        label: 'Target u_{tgt} = v_{t}, ẑ x̃ v⃗',
        sublabel: 'loss $\\|u_\\theta(z_t)\\|^2$ and x_{i}^{2}, ∇ ∥ ①',
      },
    );
    // Only text is darker than the luminance threshold (the neutral frame and fill are lighter).
    const textOnly = svg;
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'a2f-parity-'));
    try {
      const pdfPath = path.join(dir, 'f.pdf');
      const res = await exportSvgToVectorPdf(textOnly, pdfPath);
      expect(res.ok, res.error).toBe(true);
      const info = execFileSync('pdfinfo', [pdfPath], { encoding: 'utf-8' });
      const widthPt = Number(info.match(/Page size:\s+([\d.]+)/)![1]);
      expect((widthPt / 72) * 25.4).toBeCloseTo(svgPhysicalSizeMm(textOnly).widthMm, 0);
      const fonts = execFileSync('pdffonts', [pdfPath], { encoding: 'utf-8' });
      expect(fonts).not.toContain('Type 3');
      const pngA = PNG.sync.read(renderSvgToPng(textOnly, { scale: 2 }));
      execFileSync('pdftoppm', ['-png', '-singlefile', '-scale-to-x', String(pngA.width), '-scale-to-y', '-1', pdfPath, path.join(dir, 'p')]);
      const pngB = PNG.sync.read(fs.readFileSync(path.join(dir, 'p.png')));
      // 2 output px = 1 SVG user unit (CSS px): resvg and Chrome put every glyph within one unit.
      // enough dark pixels that the comparison below is about drawn text (regular-weight labels)
      expect(luminance(pngA).filter((l) => l < 90).length).toBeGreaterThan(1500);
      expect(inkOutside(pngA, pngB, 2)).toBe(0);
      expect(inkOutside(pngB, pngA, 2)).toBe(0);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('PPTX export', () => {
  it.skipIf(!hasPython)('makes a slide of the printed size with true point sizes and one shape per formula', { timeout: 60_000 }, () => {
    const svg = compileSvg({ targetWidthMm: 174, font: 'times' }, { id: 'a', kind: 'module', label: 'Encoder', sublabel: 'loss $\\mathcal{L}_\\theta$ in ℝ' });
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'a2f-pptx-'));
    try {
      fs.writeFileSync(path.join(dir, 'f.svg'), svg);
      execFileSync('python3', [path.join(ROOT, 'extras/export_pptx.py'), path.join(dir, 'f.svg'), '-o', path.join(dir, 'f.pptx')], { encoding: 'utf-8' });
      const read = (member: string) =>
        execFileSync('python3', ['-c', `import sys,zipfile;sys.stdout.write(zipfile.ZipFile(sys.argv[1]).read(sys.argv[2]).decode())`, path.join(dir, 'f.pptx'), member], {
          encoding: 'utf-8',
        });
      const pres = read('ppt/presentation.xml');
      const cx = Number(pres.match(/<p:sldSz cx="(\d+)"/)![1]);
      // 1:1 at the printed width; PowerPoint's smallest slide is 1 in (the figure then gets a margin).
      expect((cx / 914400) * 25.4).toBeCloseTo(Math.max(svgPhysicalSizeMm(svg).widthMm, 25.4), 1);
      const slide = read('ppt/slides/slide1.xml');
      const sizes = new Set([...slide.matchAll(/sz="(\d+)"/g)].map((m) => Number(m[1])));
      expect(sizes).toEqual(new Set([800, 700]));
      expect(slide).toContain('typeface="Times New Roman"');
      expect(slide).toContain('typeface="Cambria Math"');
      expect(slide).toContain('descr="\\mathcal{L}_\\theta"');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('the squint preview', () => {
  it('washes out fine marks, keeps large ones, and leaves blank paper white', () => {
    const img = new PNG({ width: 200, height: 100 });
    img.data.fill(255);
    const paint = (x0: number, x1: number, on: (x: number) => boolean) => {
      for (let y = 20; y < 80; y++) for (let x = x0; x < x1; x++) if (on(x)) img.data.fill(0, (y * 200 + x) * 4, (y * 200 + x) * 4 + 3);
    };
    paint(20, 70, (x) => x % 4 < 2); // strokes as fine as those of a letter
    paint(110, 160, () => true);
    const out = PNG.sync.read(toSquintPng(PNG.sync.write(img), 7.5));
    const at = (x: number) => out.data[(50 * 200 + x) * 4];
    expect([out.width, out.height]).toEqual([200, 100]);
    expect(Math.abs(at(44) - at(46))).toBeLessThan(6);
    expect(at(45)).toBeGreaterThan(110);
    expect(at(135)).toBeLessThan(3);
    expect(at(195)).toBe(255);
  });
});
