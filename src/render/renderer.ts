import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { spawn, spawnSync } from 'node:child_process';
import { Resvg } from '@resvg/resvg-js';
import { PNG } from 'pngjs';
import { fontFaceCss, resolveFontProfile } from '../compiler/fonts.js';
import { printGray } from '../compiler/palettes.js';
import { BUNDLED_FONT_FILES, FONT_DIR, fontFilesForProfile } from '../compiler/text-measure.js';

export interface RenderPngOptions {
  scale?: number;
  grayscale?: boolean;
}

/** The root `<svg>` start tag of a document. */
function rootTag(svg: string): string {
  return svg.match(/<svg\b[^>]*>/)?.[0] ?? '';
}

function rootAttr(svg: string, name: string): string | undefined {
  return rootTag(svg).match(new RegExp(`\\s${name}="([^"]*)"`))?.[1];
}

/** The viewBox size of a document (user units), falling back to its width/height attributes. */
export function svgUserSize(svg: string): { width: number; height: number } {
  const vb = rootAttr(svg, 'viewBox')?.trim().split(/[\s,]+/).map(Number);
  if (vb && vb.length === 4 && vb.every(Number.isFinite)) return { width: vb[2], height: vb[3] };
  return { width: parseFloat(rootAttr(svg, 'width') ?? '') || 1000, height: parseFloat(rootAttr(svg, 'height') ?? '') || 600 };
}

const MM_PER_UNIT: Record<string, number> = { mm: 1, cm: 10, in: 25.4, pt: 25.4 / 72, pc: 25.4 / 6, px: 25.4 / 96, '': 25.4 / 96 };

/** Physical size of a document in mm, from its root width/height (unitless and px are CSS px). */
export function svgPhysicalSizeMm(svg: string): { widthMm: number; heightMm: number } {
  const len = (v: string | undefined, fallbackPx: number) => {
    const m = v?.trim().match(/^([0-9.]+)\s*(mm|cm|in|pt|pc|px)?$/);
    return m ? parseFloat(m[1]) * MM_PER_UNIT[m[2] ?? ''] : fallbackPx * MM_PER_UNIT.px;
  };
  const user = svgUserSize(svg);
  return { widthMm: len(rootAttr(svg, 'width'), user.width), heightMm: len(rootAttr(svg, 'height'), user.height) };
}

/** The font profile an SVG was compiled with (`data-a2f-font`), if any. */
export function svgFontProfile(svg: string): string | undefined {
  return rootAttr(svg, 'data-a2f-font');
}

/**
 * Deterministic, browser-free SVG -> PNG rendering via @resvg/resvg-js using the bundled fonts of the
 * figure's font profile (all bundled fonts for an SVG without one). `scale` is output pixels per SVG
 * user unit, independent of the document's physical size. Runs in tens of milliseconds.
 */
export function renderSvgToPng(svg: string, opts?: RenderPngOptions): Buffer {
  const scale = opts?.scale ?? 2;
  const profile = svgFontProfile(svg);
  const resvg = new Resvg(svg, {
    fitTo: { mode: 'width', value: Math.max(1, Math.round(svgUserSize(svg).width * scale)) },
    font: {
      fontFiles: profile ? fontFilesForProfile(profile) : BUNDLED_FONT_FILES,
      loadSystemFonts: false,
      defaultFontFamily: resolveFontProfile(profile).body.family,
    },
  });
  const rendered = resvg.render();
  const pngBuffer = Buffer.from(rendered.asPng());

  if (!opts?.grayscale) {
    return pngBuffer;
  }
  return toGrayscalePng(pngBuffer);
}

/** Blur of the squint preview, in millimetres of the printed figure: small text can no longer be read. */
const SQUINT_MM = 0.75;

/**
 * The figure as seen with half-closed eyes: blurred until its labels are gone, so that what is left
 * is what stands out and where it leads. `pxPerMm` is the resolution of the PNG at its printed size.
 */
export function toSquintPng(pngBuffer: Buffer, pxPerMm: number): Buffer {
  const png = PNG.sync.read(pngBuffer);
  const { width, height } = png;
  // Three passes of a running mean come close to a Gaussian of this width
  const r = Math.max(1, Math.round((Math.sqrt(4 * (SQUINT_MM * pxPerMm) ** 2 + 1) - 1) / 2));
  let from = new Float32Array(width * height * 3);
  for (let i = 0; i < width * height; i++) {
    const a = png.data[i * 4 + 3] / 255;
    for (let c = 0; c < 3; c++) from[i * 3 + c] = png.data[i * 4 + c] * a + 255 * (1 - a);
  }
  let to = new Float32Array(from.length);
  const pass = (lines: number, length: number, line: number, step: number) => {
    for (let l = 0; l < lines; l++) {
      for (let c = 0; c < 3; c++) {
        const at = (k: number) => (l * line + Math.max(0, Math.min(length - 1, k)) * step) * 3 + c;
        let sum = 0;
        for (let k = -r; k <= r; k++) sum += from[at(k)];
        for (let k = 0; k < length; k++) {
          to[at(k)] = sum / (2 * r + 1);
          sum += from[at(k + r + 1)] - from[at(k - r)];
        }
      }
    }
    [from, to] = [to, from];
  };
  for (let n = 0; n < 3; n++) {
    pass(height, width, width, 1);
    pass(width, height, 1, width);
  }
  for (let i = 0; i < width * height; i++) {
    for (let c = 0; c < 3; c++) png.data[i * 4 + c] = Math.round(from[i * 3 + c]);
    png.data[i * 4 + 3] = 255;
  }
  return PNG.sync.write(png);
}

/**
 * Grayscale of a PNG as a print shows it (the print-in-black-and-white preview): each pixel's
 * luminance, the gray the audit's grayscale check and the palettes' lightness ladder measure
 * (printGray).
 */
export function toGrayscalePng(pngBuffer: Buffer): Buffer {
  const png = PNG.sync.read(pngBuffer);
  const seen = new Map<number, number>();
  for (let i = 0; i < png.data.length; i += 4) {
    const key = (png.data[i] << 16) | (png.data[i + 1] << 8) | png.data[i + 2];
    let gray = seen.get(key);
    if (gray === undefined) {
      gray = printGray(png.data[i], png.data[i + 1], png.data[i + 2]);
      seen.set(key, gray);
    }
    png.data[i] = gray;
    png.data[i + 1] = gray;
    png.data[i + 2] = gray;
  }
  return PNG.sync.write(png);
}

/**
 * Wraps an SVG into a self-contained HTML page with @font-face rules for the bundled fonts of the
 * figure's profile and a page exactly the SVG's physical size, so the vector PDF is 1:1 at print
 * size (a 174 mm figure gives a 174 mm page) and never falls back to host fonts.
 */
export function wrapSvgAsStandaloneHtml(svg: string): { html: string; widthMm: number; heightMm: number } {
  const { widthMm, heightMm } = svgPhysicalSizeMm(svg);
  const profile = svgFontProfile(svg);
  const fontCss = fontFaceCss((file) => pathToFileURL(path.join(FONT_DIR, file)).href, profile ?? null);
  const w = `${Number(widthMm.toFixed(3))}mm`;
  const h = `${Number(heightMm.toFixed(3))}mm`;

  const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<style>
${fontCss}
@page { size: ${w} ${h}; margin: 0; }
html, body { margin: 0; padding: 0; width: ${w}; height: ${h}; overflow: hidden; background: #FFFFFF; }
svg { display: block; width: ${w}; height: ${h}; }
</style>
</head>
<body>
${svg}
</body>
</html>`;

  return { html, widthMm, heightMm };
}

export function findHeadlessBrowser(): string | null {
  const candidates = [
    process.env.A2F_CHROME_BIN,
    process.env.CHROME_BIN,
    path.join(os.homedir(), '.local', 'bin', 'chrome-headless-shell'),
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/usr/bin/google-chrome',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  ].filter((x): x is string => Boolean(x));

  for (const bin of candidates) {
    if (fs.existsSync(bin)) return bin;
  }

  // Also check Playwright's cached browsers if present
  const pwCacheRoots = [
    path.join(os.homedir(), '.cache', 'ms-playwright'),
    path.join(os.homedir(), 'Library', 'Caches', 'ms-playwright'),
  ];
  for (const root of pwCacheRoots) {
    if (!fs.existsSync(root)) continue;
    try {
      for (const entry of fs.readdirSync(root)) {
        if (!entry.startsWith('chromium')) continue;
        for (const rel of [
          'chrome-mac/Chromium.app/Contents/MacOS/Chromium',
          'chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
          'chrome-linux/chrome',
          'chrome-headless-shell-linux64/chrome-headless-shell',
          'chrome-headless-shell-mac-arm64/chrome-headless-shell',
          'chrome-win/chrome.exe',
        ]) {
          const p = path.join(root, entry, rel);
          if (fs.existsSync(p)) return p;
        }
      }
    } catch {
      // ignore unreadable cache
    }
  }
  return null;
}

/**
 * Runs `<browser> --version` to confirm a found binary actually starts. Chrome on Windows prints
 * nothing for --version, so there a binary that exits 0 counts as usable.
 */
export function probeHeadlessBrowser(bin: string, timeoutMs = 15_000): { ok: boolean; version?: string; error?: string } {
  const res = spawnSync(bin, ['--version'], { encoding: 'utf-8', timeout: timeoutMs, stdio: ['ignore', 'pipe', 'pipe'] });
  if (res.error) return { ok: false, error: res.error.message };
  if (res.status !== 0) {
    const tail = `${res.stderr ?? ''}${res.stdout ?? ''}`.trim().split('\n').slice(-1)[0];
    return { ok: false, error: `exited with code ${res.status ?? res.signal}${tail ? `: ${tail}` : ''}` };
  }
  const version = `${res.stdout ?? ''}${res.stderr ?? ''}`.trim().split('\n')[0] || undefined;
  return { ok: true, version };
}

/**
 * Makes a Chrome-printed PDF byte-reproducible. Chrome stamps /CreationDate and /ModDate with the
 * wall clock; each is rewritten in place at the same length (so the xref offsets stay valid): to
 * SOURCE_DATE_EPOCH when it is set, otherwise blanked to whitespace, which drops the entry.
 */
export function normalizePdfDates(pdf: Buffer, sourceDateEpoch = process.env.SOURCE_DATE_EPOCH): Buffer {
  const text = pdf.toString('latin1');
  const epoch = sourceDateEpoch !== undefined && /^\d+$/.test(sourceDateEpoch.trim()) ? Number(sourceDateEpoch.trim()) : undefined;
  let stamp: string | undefined;
  if (epoch !== undefined) {
    const d = new Date(epoch * 1000);
    const p2 = (n: number) => String(n).padStart(2, '0');
    stamp = `${d.getUTCFullYear()}${p2(d.getUTCMonth() + 1)}${p2(d.getUTCDate())}${p2(d.getUTCHours())}${p2(d.getUTCMinutes())}${p2(d.getUTCSeconds())}`;
  }
  let changed = false;
  const out = text.replace(/\/(CreationDate|ModDate)(\s*)\((D:)?(\d{4,14})([^)]*)\)/g, (full, key: string, ws: string, prefix: string | undefined, digits: string, tz: string) => {
    changed = true;
    if (stamp === undefined) return ' '.repeat(full.length);
    // Same digit count as the original (PDF dates may be truncated after the year), UTC offset zeroed.
    const newDigits = stamp.slice(0, digits.length).padEnd(digits.length, '0');
    const newTz = tz.replace(/[+-]/, '+').replace(/\d/g, '0').replace(/^Z/, 'Z');
    return `/${key}${ws}(${prefix ?? ''}${newDigits}${newTz})`;
  });
  return changed ? Buffer.from(out, 'latin1') : pdf;
}

export interface PdfExportResult {
  ok: boolean;
  pdfPath: string;
  browser?: string;
  error?: string;
}

/**
 * Cross-platform vector PDF export using headless Chrome/Chromium (`--print-to-pdf`),
 * preserving selectable/searchable TrueType subset text (never outlining glyphs).
 */
export async function exportSvgToVectorPdf(svg: string, outPdfPath: string, timeoutMs = 45_000): Promise<PdfExportResult> {
  const browser = findHeadlessBrowser();
  if (!browser) {
    return {
      ok: false,
      pdfPath: outPdfPath,
      error: 'No headless Chromium/Chrome binary found. Set A2F_CHROME_BIN or install chrome-headless-shell/Chromium.',
    };
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'a2f-pdf-'));
  const htmlPath = path.join(tmpDir, 'figure.html');
  const profDir = path.join(tmpDir, 'profile');
  fs.mkdirSync(profDir, { recursive: true });
  const { html } = wrapSvgAsStandaloneHtml(svg);
  fs.writeFileSync(htmlPath, html, 'utf-8');

  const absPdf = path.resolve(outPdfPath);
  fs.mkdirSync(path.dirname(absPdf), { recursive: true });
  if (fs.existsSync(absPdf)) fs.unlinkSync(absPdf);

  const isHeadlessShell = path.basename(browser).includes('headless-shell');
  const args = [
    ...(isHeadlessShell ? [] : ['--headless=new']),
    '--disable-gpu',
    '--no-sandbox',
    '--no-first-run',
    '--no-default-browser-check',
    `--user-data-dir=${profDir}`,
    '--no-pdf-header-footer',
    `--print-to-pdf=${absPdf}`,
    pathToFileURL(htmlPath).href,
  ];

  const pdfReady = () => fs.existsSync(absPdf) && fs.statSync(absPdf).size > 200;

  try {
    await new Promise<void>((resolve, reject) => {
      const child = spawn(browser, args, {
        stdio: ['ignore', 'ignore', 'pipe'],
        detached: process.platform !== 'win32',
      });

      let settled = false;
      let stableTicks = 0;
      let lastSize = -1;
      let stderrTail = '';
      child.stderr?.on('data', (chunk: Buffer) => {
        stderrTail = (stderrTail + chunk.toString('utf-8')).slice(-2000);
      });
      const lastStderrLines = () =>
        stderrTail
          .trim()
          .split('\n')
          .filter((l) => l.trim() !== '')
          .slice(-3)
          .join(' | ');

      const finish = (err?: Error) => {
        if (settled) return;
        settled = true;
        clearInterval(poll);
        clearTimeout(timer);
        if (child.pid) {
          try {
            if (process.platform === 'win32') {
              child.kill('SIGKILL');
            } else {
              process.kill(-child.pid, 'SIGKILL');
            }
          } catch {
            // already exited
          }
        }
        if (err) reject(err);
        else resolve();
      };

      child.on('error', (err) => finish(new Error(`could not start ${browser}: ${err.message}`)));
      child.on('exit', (code, signal) => {
        if (pdfReady()) {
          finish();
          return;
        }
        const fail = () => {
          if (pdfReady()) {
            finish();
            return;
          }
          const how = code !== null ? `exited with code ${code}` : `was killed by ${signal}`;
          const tail = lastStderrLines();
          finish(new Error(`${browser} ${how} without writing the PDF${tail ? `: ${tail}` : ''}`));
        };
        // A clean exit may still be flushing the file from a child process; give it a short grace.
        if (code === 0) setTimeout(fail, 1000);
        else fail();
      });

      // Poll output file stability to handle Chrome builds that write PDF and linger
      const poll = setInterval(() => {
        if (fs.existsSync(absPdf)) {
          const sz = fs.statSync(absPdf).size;
          if (sz > 200 && sz === lastSize) {
            stableTicks++;
            if (stableTicks >= 2) finish();
          } else {
            lastSize = sz;
            stableTicks = 0;
          }
        }
      }, 300);

      const timer = setTimeout(() => {
        if (pdfReady()) {
          finish();
        } else {
          const tail = lastStderrLines();
          finish(new Error(`PDF export timed out after ${timeoutMs}ms (${browser})${tail ? `: ${tail}` : ''}`));
        }
      }, timeoutMs);
    });

    fs.writeFileSync(absPdf, normalizePdfDates(fs.readFileSync(absPdf)));
    return { ok: true, pdfPath: absPdf, browser };
  } catch (err) {
    return {
      ok: false,
      pdfPath: absPdf,
      browser,
      error: (err as Error).message,
    };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}
