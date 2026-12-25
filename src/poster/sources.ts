import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { ASSET_IMAGE_MIME, type AssetImageType, rasterPixelSize, readAssetFile } from '../assets/image-file.js';
import { auditSvg } from '../audit/svg-audit.js';
import { compileFigureSpec } from '../compiler/index.js';
import { sanitizeSvgDocument } from '../compiler/svg-sanitize.js';

/** A drawing or picture ready to be placed: its size in its own units, and how to draw it. */
export interface PosterArt {
  w: number;
  h: number;
  /** Pixel size of a raster; null for vector art. */
  pixels: { width: number; height: number } | null;
  /** Smallest text, in the art's own units (null when it has none, or a raster hides it). */
  smallestText: number | null;
  body: string;
  viewBox: string;
  /** Pixels per unit of the art's width, for the least sharp picture inside a PDF. */
  innerPixels?: number;
}

export type LoadedArt = { ok: true; art: PosterArt; warnings: string[] } | { ok: false; error: string };

function fromSvg(svg: string, prefix: string, smallestText?: number | null): LoadedArt {
  const res = sanitizeSvgDocument(svg, prefix);
  if (!res.ok) return { ok: false, error: res.error };
  const [x, y, w, h] = res.art.viewBox;
  let small = smallestText;
  if (small === undefined) {
    // Printed at w points wide, one unit is one point: the auditor's size is in the art's units
    const pt = auditSvg(svg, { targetWidthMm: (w * 25.4) / 72 }).metrics.minEffectiveFontPt;
    small = pt ?? null;
  }
  return {
    ok: true,
    warnings: res.art.removed.length ? [`removed from the drawing: ${res.art.removed.join(', ')}`] : [],
    art: {
      w,
      h,
      pixels: null,
      smallestText: small,
      viewBox: `${x} ${y} ${w} ${h}`,
      body: `<g${res.art.rootAttrs ? ` ${res.art.rootAttrs}` : ''}>${res.art.body}</g>`,
    },
  };
}

/** Text size of a PDF page's body of labels: the 10th percentile, so stray scripts do not decide it. */
function pdfTextSize(file: string): number | null {
  const r = spawnSync('pdftotext', ['-f', '1', '-l', '1', '-bbox', file, '-'], { encoding: 'utf-8', maxBuffer: 1 << 26 });
  if (r.status !== 0) return null;
  const sizes: number[] = [];
  for (const m of r.stdout.matchAll(/<word xMin="([\d.]+)" yMin="([\d.]+)" xMax="([\d.]+)" yMax="([\d.]+)">([^<]*)</g)) {
    // A rotated word's box is taller than wide for its length: its height is not its size
    const [w, h] = [Number(m[3]) - Number(m[1]), Number(m[4]) - Number(m[2])];
    if (m[5].length > 2 && w > h) sizes.push(h / 1.2);
  }
  sizes.sort((a, b) => a - b);
  return sizes.length ? Math.round(sizes[Math.floor(sizes.length * 0.1)] * 100) / 100 : null;
}

/** Whether a PDF page holds images with transparency, which renderers draw with stray hairlines once converted to SVG. */
function hasSoftMask(file: string): boolean {
  const r = spawnSync('pdfimages', ['-list', '-f', '1', '-l', '1', file], { encoding: 'utf-8' });
  return r.status === 0 && /\ssmask\s/.test(r.stdout);
}

/** Width of a PDF's first page in points. */
function pdfWidthPt(file: string): number | undefined {
  return Number(/Page size:\s+([\d.]+)/.exec(spawnSync('pdfinfo', [file], { encoding: 'utf-8' }).stdout ?? '')?.[1]) || undefined;
}

/** The page as a picture sharp enough for a poster-wide print (about 5000 px on its long side). */
function rasterPdf(file: string): LoadedArt {
  const r = spawnSync('pdftoppm', ['-f', '1', '-l', '1', '-singlefile', '-scale-to', '5000', '-png', file], { maxBuffer: 1 << 29 });
  if (r.error || r.status !== 0) return { ok: false, error: 'cannot draw the PDF (pdftoppm failed; is poppler installed?)' };
  const px = rasterPixelSize(r.stdout, 'png');
  if (!px) return { ok: false, error: 'cannot draw the PDF' };
  const art = rasterArt(r.stdout, 'png', px);
  art.smallestText = pdfTextSize(file);
  if (art.smallestText !== null) {
    const width = pdfWidthPt(file);
    art.smallestText = width ? (art.smallestText * px.width) / width : null;
  }
  return { ok: true, warnings: [], art };
}

function rasterArt(data: Uint8Array, type: AssetImageType, px: { width: number; height: number }): PosterArt {
  const uri = `data:${ASSET_IMAGE_MIME[type]};base64,${Buffer.from(data).toString('base64')}`;
  return {
    w: px.width,
    h: px.height,
    pixels: px,
    smallestText: null,
    viewBox: `0 0 ${px.width} ${px.height}`,
    body: `<image x="0" y="0" width="${px.width}" height="${px.height}" preserveAspectRatio="none" href="${uri}"/>`,
  };
}

/** Lowest resolution among the pictures of a PDF page that are big enough to matter (over 1 cm wide). */
function pdfInnerDpi(file: string): number | undefined {
  const r = spawnSync('pdfimages', ['-list', '-f', '1', '-l', '1', file], { encoding: 'utf-8' });
  const dpis = (r.stdout ?? '')
    .split('\n')
    .map((l) => l.trim().split(/\s+/))
    .filter((c) => c[2] === 'image' && Number(c[12]) > 0 && Number(c[3]) / Number(c[12]) > 0.4)
    .map((c) => Number(c[12]));
  return dpis.length ? Math.min(...dpis) : undefined;
}

const MAX_TEXT_BYTES = 32 * 1024 * 1024;

/** A text source, read only when it is an ordinary file of sane size. */
function readText(abs: string): { text: string } | { error: string } {
  const st = fs.statSync(abs);
  if (!st.isFile()) return { error: 'it is not a regular file' };
  if (st.size > MAX_TEXT_BYTES) return { error: 'the file is larger than 32 MB' };
  return { text: fs.readFileSync(abs, 'utf-8') };
}

/** What a JPEG says about itself that would print it wrong: its EXIF orientation and color channels. */
function jpegTraits(d: Uint8Array): { orientation: number; channels: number } {
  const out = { orientation: 1, channels: 3 };
  const u16 = (i: number, le = false) => (le ? d[i] | (d[i + 1] << 8) : (d[i] << 8) | d[i + 1]);
  const u32 = (i: number, le: boolean) => (le ? u16(i, true) + u16(i + 2, true) * 65536 : u16(i) * 65536 + u16(i + 2));
  for (let i = 2; i + 9 < d.length && d[i] === 0xff; ) {
    const m = d[i + 1];
    if (m === 0xff) {
      i++;
      continue;
    }
    if (m === 0xda || m === 0xd9) break;
    if (m >= 0xc0 && m <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(m)) {
      out.channels = d[i + 9];
      break;
    }
    if (m === 0xe1 && String.fromCharCode(...d.slice(i + 4, i + 8)) === 'Exif') {
      const t = i + 10;
      const le = d[t] === 0x49;
      const ifd = t + u32(t + 4, le);
      for (let k = 0; k < u16(ifd, le) && ifd + 2 + k * 12 + 12 < d.length; k++) {
        const e = ifd + 2 + k * 12;
        if (u16(e, le) === 0x0112) out.orientation = u16(e + 8, le);
      }
    }
    i += 2 + u16(i + 2);
  }
  return out;
}

export function loadArt(src: string, baseDir: string, prefix: string, font: string): LoadedArt {
  const abs = path.resolve(baseDir, src);
  if (!fs.existsSync(abs)) return { ok: false, error: `file not found: ${abs}` };
  const ext = path.extname(abs).toLowerCase();
  if (ext === '.json') {
    const read = readText(abs);
    if ('error' in read) return { ok: false, error: read.error };
    let raw: unknown;
    try {
      raw = JSON.parse(read.text);
    } catch (err) {
      return { ok: false, error: `not valid JSON: ${(err as Error).message}` };
    }
    // Set in the poster's own typeface, the one its page loads
    if (typeof raw === 'object' && raw !== null && 'meta' in raw && typeof raw.meta === 'object') raw = { ...raw, meta: { ...raw.meta, font } };
    const res = compileFigureSpec(raw, { assetBaseDir: path.dirname(abs) });
    if (!res.ok) return { ok: false, error: `not a valid FigureSpec: ${res.validation.errors.join('; ')}` };
    return fromSvg(res.svg, prefix);
  }
  if (ext === '.pdf') {
    if (!fs.statSync(abs).isFile()) return { ok: false, error: 'it is not a regular file' };
    const innerDpi = pdfInnerDpi(abs);
    const pageW = pdfWidthPt(abs);
    const inner = (got: LoadedArt): LoadedArt =>
      got.ok && innerDpi && pageW ? { ...got, art: { ...got.art, innerPixels: ((innerDpi / 72) * pageW) / got.art.w } } : got;
    if (hasSoftMask(abs)) return inner(rasterPdf(abs));
    const r = spawnSync('pdftocairo', ['-svg', '-f', '1', '-l', '1', abs, '-'], { encoding: 'utf-8', maxBuffer: 1 << 28 });
    if (r.error || r.status !== 0) {
      return { ok: false, error: `cannot read the PDF (${r.error ? 'pdftocairo not found; install poppler, or convert it to SVG' : r.stderr.trim()})` };
    }
    return inner(fromSvg(r.stdout, prefix, pdfTextSize(abs)));
  }
  if (ext === '.svg') {
    const read = readText(abs);
    return 'error' in read ? { ok: false, error: read.error } : fromSvg(read.text, prefix);
  }
  const read = readAssetFile(src, { baseDir });
  if (!('file' in read)) return { ok: false, error: read.error };
  const { data, type } = read.file;
  const px = rasterPixelSize(data, type);
  if (!px) return { ok: false, error: 'the image size could not be read' };
  const warnings: string[] = [];
  if (type === 'jpeg') {
    const t = jpegTraits(data);
    if (t.orientation > 1) return { ok: false, error: 'the photo is stored rotated (EXIF orientation), which prints distorted; open it and save an upright copy' };
    if (t.channels === 4) warnings.push('a CMYK JPEG is left blank in the PNG preview; check it in the PDF, or save it as RGB');
  }
  if (type === 'webp') warnings.push('WebP is left blank in the PNG preview; check it in the PDF, or save it as PNG');
  // Kept at full resolution: a poster prints it large
  return { ok: true, warnings, art: rasterArt(data, type, px) };
}
