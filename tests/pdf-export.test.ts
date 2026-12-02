import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { compileFigureSpec, exportSvgToVectorPdf, findHeadlessBrowser, normalizePdfDates, probeHeadlessBrowser } from '../src/index.js';

const PDF = (date: string) =>
  Buffer.from(`%PDF-1.4\n1 0 obj\n<</Creator (Chromium)\n/Producer (Skia/PDF m156)\n/CreationDate (${date})\n/ModDate (${date})>>\nendobj\n`, 'latin1');

describe('normalizePdfDates', () => {
  it('blanks the dates at the same length when SOURCE_DATE_EPOCH is unset', () => {
    const src = PDF("D:20261201140350+08'00'");
    const out = normalizePdfDates(src, '');
    expect(out.length).toBe(src.length);
    expect(out.toString('latin1')).not.toMatch(/CreationDate|ModDate|2026/);
    expect(normalizePdfDates(PDF("D:20251111111111+08'00'"), '').equals(out)).toBe(true);
  });

  it('writes SOURCE_DATE_EPOCH in UTC at the same length', () => {
    const src = PDF("D:20261201140350+08'00'");
    const out = normalizePdfDates(src, '1700000000');
    expect(out.length).toBe(src.length);
    expect(out.toString('latin1')).toContain("/CreationDate (D:20231114221320+00'00')");
    expect(out.toString('latin1')).toContain("/ModDate (D:20231114221320+00'00')");
  });

  it('leaves a PDF without dates untouched', () => {
    const src = Buffer.from('%PDF-1.4\n<</Producer (x)>>\n');
    expect(normalizePdfDates(src, '')).toBe(src);
  });
});

const POSIX = process.platform !== 'win32';

describe.skipIf(!POSIX)('browser failures', () => {
  it('reports a browser that exits without writing the PDF immediately', async () => {
    const saved = process.env.A2F_CHROME_BIN;
    process.env.A2F_CHROME_BIN = '/usr/bin/false';
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'a2f-pdf-'));
    try {
      expect(probeHeadlessBrowser('/usr/bin/false').ok).toBe(false);
      const t0 = Date.now();
      const res = await exportSvgToVectorPdf('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"/>', path.join(dir, 'x.pdf'));
      expect(res.ok).toBe(false);
      expect(res.error).toMatch(/exited with code 1 without writing the PDF/);
      expect(Date.now() - t0).toBeLessThan(10_000);
    } finally {
      if (saved === undefined) delete process.env.A2F_CHROME_BIN;
      else process.env.A2F_CHROME_BIN = saved;
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

const BROWSER = findHeadlessBrowser();
const BROWSER_RUNS = Boolean(BROWSER && probeHeadlessBrowser(BROWSER).ok);

describe.skipIf(!BROWSER_RUNS)('vector PDF export', () => {
  it('produces byte-identical PDFs for the same SVG', async () => {
    const c = compileFigureSpec({
      version: '1.0',
      meta: { claim: 'c' },
      root: { id: 'r', kind: 'row', children: [{ id: 'a', kind: 'module', label: 'A' }, { id: 'b', kind: 'module', label: 'B' }] },
      edges: [{ from: 'a', to: 'b' }],
    });
    if (!c.ok) throw new Error('compile failed');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'a2f-pdf-'));
    try {
      const one = await exportSvgToVectorPdf(c.svg, path.join(dir, 'a.pdf'));
      const two = await exportSvgToVectorPdf(c.svg, path.join(dir, 'b.pdf'));
      expect(one.ok && two.ok).toBe(true);
      expect(fs.readFileSync(path.join(dir, 'a.pdf')).equals(fs.readFileSync(path.join(dir, 'b.pdf')))).toBe(true);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 120_000);
});
