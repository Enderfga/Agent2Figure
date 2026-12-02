/**
 * http(s) asset sources. A remote image is fetched once, with a time limit, a size cap and an image
 * content type required, and kept in the image cache (`<out-dir>/.assets/remote_<hash>.<ext>`); the
 * figure then embeds the cached file like any local image, so neither the compiler nor an exporter
 * (headless Chrome for the PDF, the PPTX converter) fetches anything while it renders.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { ASSET_IMAGE_EXT, type AssetImageType, MAX_ASSET_BYTES, checkAssetImage, readAssetFile } from './image-file.js';

/** How long a remote image may take, from the request to its last byte. */
export const REMOTE_ASSET_TIMEOUT_MS = 15_000;

const ACCEPT = 'image/png,image/jpeg,image/webp,image/gif,image/svg+xml;q=0.9';

export function isRemoteAssetSrc(src: string): boolean {
  return /^https?:\/\//i.test(src);
}

/** Base name (without extension) of the cached copy of `url`. */
export function remoteCacheStem(url: string): string {
  return `remote_${crypto.createHash('sha256').update(url).digest('hex').slice(0, 16)}`;
}

/**
 * Downloads an image: at most `timeoutMs` in total, at most 32 MB, an `image/*` content type, and
 * bytes that are a PNG, JPEG, WebP, GIF or SVG image of at most 50 megapixels.
 */
export async function fetchRemoteImage(url: string, timeoutMs = REMOTE_ASSET_TIMEOUT_MS): Promise<{ data: Buffer; type: AssetImageType } | { error: string }> {
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  const seconds = `${Number((timeoutMs / 1000).toFixed(1))} s`;
  try {
    const resp = await fetch(url, { signal: controller.signal, redirect: 'follow', headers: { Accept: ACCEPT } });
    if (!resp.ok) {
      controller.abort();
      return { error: `the server answered HTTP ${resp.status}` };
    }
    const contentType = (resp.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
    if (!contentType.startsWith('image/')) {
      controller.abort();
      return { error: `the server sent ${contentType ? `"${contentType}"` : 'no content type'}, not an image` };
    }
    const declared = Number(resp.headers.get('content-length'));
    if (Number.isFinite(declared) && declared > MAX_ASSET_BYTES) {
      controller.abort();
      return { error: 'the image is larger than 32 MB' };
    }
    const chunks: Uint8Array[] = [];
    let size = 0;
    if (resp.body) {
      const reader = resp.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > MAX_ASSET_BYTES) {
          controller.abort();
          return { error: 'the image is larger than 32 MB' };
        }
        chunks.push(value);
      }
    }
    const data = Buffer.concat(chunks, size);
    const checked = checkAssetImage(data, 'the download');
    return 'error' in checked ? { error: checked.error } : { data, type: checked.type };
  } catch (err) {
    if (timedOut) return { error: `no complete response within ${seconds}` };
    const cause = (err as { cause?: { code?: string; message?: string } }).cause;
    return { error: cause?.code ?? cause?.message ?? (err as Error).message };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The cached copy of a remote image in `cacheDir`, fetching it when there is none yet. A cached copy
 * is kept until the cache is deleted, so a figure compiles the same way offline and every rebuild
 * of `watch` does not download it again.
 */
export async function cacheRemoteImage(
  url: string,
  cacheDir: string,
  opts: { timeoutMs?: number; fetch?: boolean } = {},
): Promise<{ path: string; fetched: boolean } | { error: string }> {
  const stem = remoteCacheStem(url);
  for (const ext of new Set(Object.values(ASSET_IMAGE_EXT))) {
    const cached = path.join(cacheDir, stem + ext);
    if (fs.existsSync(cached) && 'file' in readAssetFile(cached)) return { path: cached, fetched: false };
  }
  if (opts.fetch === false) return { error: `remote image not fetched: ${url}` };
  const got = await fetchRemoteImage(url, opts.timeoutMs ?? REMOTE_ASSET_TIMEOUT_MS);
  if ('error' in got) return { error: `cannot fetch ${url}: ${got.error}` };
  const out = path.join(cacheDir, stem + ASSET_IMAGE_EXT[got.type]);
  try {
    fs.mkdirSync(cacheDir, { recursive: true });
    // Written beside its final name and renamed, so a concurrent compile never reads half a file.
    const tmp = `${out}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, got.data);
    fs.renameSync(tmp, out);
  } catch (err) {
    return { error: `cannot cache ${url} in ${cacheDir}: ${(err as Error).message}` };
  }
  return { path: out, fetched: true };
}
