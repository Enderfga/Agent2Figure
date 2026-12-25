import path from 'node:path';
import { PNG } from 'pngjs';
import { ASSET_IMAGE_MIME, assetFilePath, readAssetDataUri, readAssetFile } from '../../assets/image-file.js';

/**
 * Downsamples oversized raster PNGs (e.g. 1536x1024) to a crisp print-ready max dimension
 * before base64 SVG embedding, reducing 9MB hybrid SVGs down to ~350KB with zero external binaries.
 */
export function downsamplePngBuffer(raw: Buffer, maxDim = 560): Buffer {
  try {
    const src = PNG.sync.read(raw);
    const maxCur = Math.max(src.width, src.height);
    if (maxCur <= maxDim) return raw;
    const scale = maxDim / maxCur;
    const dstW = Math.max(1, Math.round(src.width * scale));
    const dstH = Math.max(1, Math.round(src.height * scale));
    const dst = new PNG({ width: dstW, height: dstH });
    const ratioX = src.width / dstW;
    const ratioY = src.height / dstH;
    for (let y = 0; y < dstH; y++) {
      const sy0 = Math.floor(y * ratioY);
      const sy1 = Math.min(src.height, Math.max(sy0 + 1, Math.ceil((y + 1) * ratioY)));
      for (let x = 0; x < dstW; x++) {
        const sx0 = Math.floor(x * ratioX);
        const sx1 = Math.min(src.width, Math.max(sx0 + 1, Math.ceil((x + 1) * ratioX)));
        let r = 0, g = 0, b = 0, a = 0, cnt = 0;
        for (let sy = sy0; sy < sy1; sy++) {
          for (let sx = sx0; sx < sx1; sx++) {
            const si = (sy * src.width + sx) << 2;
            r += src.data[si];
            g += src.data[si + 1];
            b += src.data[si + 2];
            a += src.data[si + 3];
            cnt++;
          }
        }
        const di = (y * dstW + x) << 2;
        dst.data[di] = Math.round(r / cnt);
        dst.data[di + 1] = Math.round(g / cnt);
        dst.data[di + 2] = Math.round(b / cnt);
        dst.data[di + 3] = Math.round(a / cnt);
      }
    }
    return PNG.sync.write(dst, { deflateLevel: 9 });
  } catch {
    return raw;
  }
}

/** Running in a browser: an asset `src` there is a URL the page loads itself. */
function inBrowser(): boolean {
  return typeof globalThis !== 'undefined' && 'window' in globalThis;
}

/**
 * Resolves an asset `src` to the href an SVG `<image>` uses: a data URI as base64 of its image,
 * labelled with the image's type, a local file inlined the same way (both cached per compile) or
 * linked relative to `hrefBaseDir`. Returns null, so the caller draws a placeholder, for a data URI
 * or local file the readers refuse (missing, not a regular file, over 32 MB, not a
 * PNG/JPEG/WebP/GIF/SVG image, over 50 megapixels, outside `confineTo`) and, outside a browser,
 * for an http(s) URL: compile, patch and watch fetch those into the image cache first
 * (resolveSpecAssets), so no exporter fetches anything while it renders.
 */
export function renderAssetHref(
  src: string,
  opts?: {
    assetBaseDir?: string;
    hrefBaseDir?: string;
    embedAssets?: 'inline' | 'link';
    assetUriCache?: Map<string, string>;
    confineTo?: string;
    /** Pixels its longer side needs at the printed size; a large PNG is brought down to no less than this. */
    minPx?: number;
  },
): string | null {
  if (src.startsWith('data:')) {
    const cachedUri = opts?.assetUriCache?.get(src);
    if (cachedUri) return cachedUri;
    const read = readAssetDataUri(src);
    if ('error' in read) return null;
    opts?.assetUriCache?.set(src, read.href);
    return read.href;
  }
  if (/^https?:\/\//i.test(src)) return inBrowser() ? src : null;
  // Web root-relative URLs (e.g. /Agent2Figure/media/v1/bio-pocket.webp) in a browser
  if (src.startsWith('/') && inBrowser()) return src;
  const link = opts?.embedAssets === 'link';
  // One compile emits the figure, its cold and gray views: the file is read and checked once.
  const maxDim = Math.max(560, Math.min(4000, opts?.minPx ?? 0));
  const keyOf = (abs: string) => (maxDim > 560 ? `${abs}#${maxDim}` : abs);
  const cached = link ? undefined : opts?.assetUriCache?.get(keyOf(assetFilePath(src, opts?.assetBaseDir)));
  if (cached) return cached;
  const read = readAssetFile(src, { baseDir: opts?.assetBaseDir, confineTo: opts?.confineTo });
  if (!('file' in read)) return null;
  const { abs, data, type } = read.file;
  if (link) {
    const hrefBase = opts?.hrefBaseDir ?? opts?.assetBaseDir;
    return hrefBase ? path.relative(hrefBase, abs).replace(/\\/g, '/') : abs;
  }
  const buf = type === 'png' && data.length > 220_000 ? downsamplePngBuffer(data, maxDim) : data;
  const uri = `data:${ASSET_IMAGE_MIME[type]};base64,${buf.toString('base64')}`;
  opts?.assetUriCache?.set(keyOf(abs), uri);
  return uri;
}
