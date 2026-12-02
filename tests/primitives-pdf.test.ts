/**
 * Primitives as poppler-based PDF viewers draw them: a translucent fill must stay translucent in
 * the exported PDF, not only in the PNG preview. Runs when a headless browser and pdftoppm exist.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { compileFigureSpec, exportSvgToVectorPdf, findHeadlessBrowser, probeHeadlessBrowser } from '../src/index.js';

const BROWSER = findHeadlessBrowser();
const BROWSER_RUNS = Boolean(BROWSER && probeHeadlessBrowser(BROWSER).ok);
const PDFTOPPM = spawnSync('pdftoppm', ['-v'], { encoding: 'utf-8' }).status === 0;

/** Width, height and RGB bytes of a binary PPM (P6) image. */
function readPpm(buf: Buffer): { w: number; h: number; rgb: Buffer } {
  const header: string[] = [];
  let i = 0;
  while (header.length < 4) {
    while (/\s/.test(String.fromCharCode(buf[i]))) i++;
    let tok = '';
    while (!/\s/.test(String.fromCharCode(buf[i]))) tok += String.fromCharCode(buf[i++]);
    header.push(tok);
  }
  return { w: Number(header[1]), h: Number(header[2]), rgb: buf.subarray(i + 1) };
}

describe.skipIf(!BROWSER_RUNS || !PDFTOPPM)('primitives in poppler', () => {
  it('prints the flow-field density lobes translucent, as the preview shows them', async () => {
    const c = compileFigureSpec({
      version: '1.0',
      meta: { claim: 'c', targetWidthMm: 120 },
      root: { id: 'ff', kind: 'flow_field', label: 'Velocity Field', style: 'ode', frameless: true },
      edges: [],
    });
    if (!c.ok) throw new Error('compile failed');
    const ar = c.layout.nodes.get('ff')!.anchorRect;
    // Inside the left lobe: between its outline and its base line, at the channel's middle
    const probe = { x: ar.x + 11, y: ar.y + ar.h / 2 };
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'a2f-lobe-'));
    try {
      const pdf = path.join(dir, 'f.pdf');
      const res = await exportSvgToVectorPdf(c.svg, pdf);
      expect(res.ok, res.error).toBe(true);
      const out = spawnSync('pdftoppm', ['-r', '144', '-singlefile', pdf, path.join(dir, 'f')], { encoding: 'utf-8' });
      expect(out.status, out.stderr).toBe(0);
      const img = readPpm(fs.readFileSync(path.join(dir, 'f.ppm')));
      const viewBoxW = Number(/viewBox="0 0 ([\d.]+)/.exec(c.svg)![1]);
      const k = img.w / viewBoxW;
      const at = (Math.round(probe.y * k) * img.w + Math.round(probe.x * k)) * 3;
      const lum = (0.2126 * img.rgb[at] + 0.7152 * img.rgb[at + 1] + 0.0722 * img.rgb[at + 2]) / 255;
      // A 14% tint of the density gradient on white, not the opaque gradient
      expect(lum).toBeGreaterThan(0.8);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 120_000);
});
