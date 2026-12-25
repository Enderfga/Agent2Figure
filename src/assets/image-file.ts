/**
 * Image files of `asset` nodes: which bytes count as an image, and the one way a local file is read.
 *
 * Every path that embeds, links or reports an asset file goes through readAssetFile (a `data:` URI
 * through readAssetDataUri, under the same limits), so the compiler, the placeholder report of
 * compile / patch / watch and the image cache agree on what is drawn. Only node:fs and node:path
 * are used: the browser bundle replaces both with stubs, where a local path reads as not found and
 * renders the placeholder; data URIs are read the same way there.
 */
import fs from 'node:fs';
import path from 'node:path';

/** Largest image file (local or fetched) an asset embeds. */
export const MAX_ASSET_BYTES = 32 * 1024 * 1024;
/** Largest raster an asset embeds, in pixels (width × height): decoding allocates 4 bytes per pixel. */
export const MAX_ASSET_PIXELS = 50_000_000;

export type AssetImageType = 'png' | 'jpeg' | 'webp' | 'gif' | 'svg';

export const ASSET_IMAGE_MIME: Record<AssetImageType, string> = {
  png: 'image/png',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  svg: 'image/svg+xml',
};

/** File extension of each image type, for cached copies. */
export const ASSET_IMAGE_EXT: Record<AssetImageType, string> = { png: '.png', jpeg: '.jpg', webp: '.webp', gif: '.gif', svg: '.svg' };

export const ACCEPTED_IMAGE_TYPES = 'a PNG, JPEG, WebP, GIF or SVG image';

const startsWith = (data: Uint8Array, bytes: number[], at = 0): boolean => bytes.every((b, i) => data[at + i] === b);
const ascii = (data: Uint8Array, at: number, len: number): string => String.fromCharCode(...data.subarray(at, at + len));

/** True when the text (after a byte-order mark, an XML declaration, comments and a doctype) opens with an `<svg>` element. */
function looksLikeSvg(data: Uint8Array): boolean {
  // Binary formats have NUL bytes early; text SVG does not.
  if (data.subarray(0, 512).includes(0)) return false;
  let text = new TextDecoder('utf-8', { fatal: false }).decode(data);
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  let i = 0;
  for (;;) {
    while (i < text.length && /\s/.test(text[i])) i++;
    if (text.startsWith('<!--', i)) {
      const end = text.indexOf('-->', i + 4);
      if (end < 0) return false;
      i = end + 3;
    } else if (text.startsWith('<?', i)) {
      const end = text.indexOf('?>', i + 2);
      if (end < 0) return false;
      i = end + 2;
    } else if (text.startsWith('<!DOCTYPE', i)) {
      // An internal subset ([ … ]) may hold '>' characters before the doctype ends.
      const bracket = text.indexOf('[', i);
      const close = text.indexOf('>', i);
      if (close < 0) return false;
      if (bracket >= 0 && bracket < close) {
        const subsetEnd = text.indexOf(']', bracket);
        const end = subsetEnd < 0 ? -1 : text.indexOf('>', subsetEnd);
        if (end < 0) return false;
        i = end + 1;
      } else i = close + 1;
    } else break;
  }
  return /^<([A-Za-z_][\w.-]*:)?svg[\s>/]/.test(text.slice(i, i + 64));
}

/** The image type the bytes start with (magic numbers; SVG by its root element), or null. */
export function sniffImageType(data: Uint8Array): AssetImageType | null {
  if (startsWith(data, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'png';
  if (startsWith(data, [0xff, 0xd8, 0xff])) return 'jpeg';
  if (data.length >= 6 && (ascii(data, 0, 6) === 'GIF87a' || ascii(data, 0, 6) === 'GIF89a')) return 'gif';
  if (data.length >= 12 && ascii(data, 0, 4) === 'RIFF' && ascii(data, 8, 4) === 'WEBP') return 'webp';
  return looksLikeSvg(data) ? 'svg' : null;
}

const be16 = (d: Uint8Array, at: number) => (d[at] << 8) | d[at + 1];
const le16 = (d: Uint8Array, at: number) => d[at] | (d[at + 1] << 8);
const le24 = (d: Uint8Array, at: number) => d[at] | (d[at + 1] << 8) | (d[at + 2] << 16);
const be32 = (d: Uint8Array, at: number) => ((d[at] << 24) >>> 0) + (d[at + 1] << 16) + (d[at + 2] << 8) + d[at + 3];

/** Pixel size a raster declares in its header, or null when the header does not say (or for SVG). */
export function rasterPixelSize(data: Uint8Array, type: AssetImageType): { width: number; height: number } | null {
  if (type === 'png') return data.length >= 24 ? { width: be32(data, 16), height: be32(data, 20) } : null;
  if (type === 'gif') return data.length >= 10 ? { width: le16(data, 6), height: le16(data, 8) } : null;
  if (type === 'webp') {
    if (data.length < 30) return null;
    const chunk = ascii(data, 12, 4);
    if (chunk === 'VP8X') return { width: le24(data, 24) + 1, height: le24(data, 27) + 1 };
    if (chunk === 'VP8L') {
      const bits = data[21] | (data[22] << 8) | (data[23] << 16) | (data[24] << 24);
      return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
    }
    if (chunk === 'VP8 ') return { width: le16(data, 26) & 0x3fff, height: le16(data, 28) & 0x3fff };
    return null;
  }
  if (type === 'jpeg') {
    // Walk the marker segments to the first start-of-frame, which carries the frame size.
    let i = 2;
    while (i + 9 < data.length) {
      if (data[i] !== 0xff) return null;
      const marker = data[i + 1];
      if (marker === 0xff) {
        i++;
        continue;
      }
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
        i += 2;
        continue;
      }
      const isFrame = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
      if (isFrame) return { height: be16(data, i + 5), width: be16(data, i + 7) };
      if (marker === 0xd9 || marker === 0xda) return null;
      i += 2 + be16(data, i + 2);
    }
    return null;
  }
  return null;
}

/** The type of an asset image, or why the bytes cannot be one (`what` names them in the message). */
export function checkAssetImage(data: Uint8Array, what: string): { type: AssetImageType } | { error: string } {
  if (data.length > MAX_ASSET_BYTES) return { error: `${what} is larger than 32 MB` };
  const type = sniffImageType(data);
  if (!type) return { error: `${what} is not ${ACCEPTED_IMAGE_TYPES}` };
  const size = rasterPixelSize(data, type);
  if (size && size.width * size.height > MAX_ASSET_PIXELS) {
    return { error: `${what} is ${size.width}×${size.height} pixels, more than ${MAX_ASSET_PIXELS / 1e6} megapixels` };
  }
  return { type };
}

export interface AssetFile {
  abs: string;
  data: Buffer;
  type: AssetImageType;
}

export interface ReadAssetFileOptions {
  /** Directory a relative `src` is resolved against (default: the working directory). */
  baseDir?: string;
  /**
   * Refuse files that resolve (symbolic links followed) outside this directory. Set where the spec
   * is not the user's own, e.g. one extracted from an SVG being verified.
   */
  confineTo?: string;
}

/** Absolute path of a local asset `src`. */
export function assetFilePath(src: string, baseDir?: string): string {
  if (path.isAbsolute(src)) return src;
  const base = baseDir ?? (typeof process !== 'undefined' && typeof process.cwd === 'function' ? process.cwd() : '.');
  return path.resolve(base, src);
}

/**
 * Reads the image file of an asset `src` (a local path): only a regular file of at most 32 MB whose
 * bytes are a PNG, JPEG, WebP, GIF or SVG image (and, for a raster, at most 50 megapixels) is
 * accepted. A FIFO, device or directory is refused without blocking. The error is a sentence for
 * the placeholder warning, naming the file.
 */
export function readAssetFile(src: string, opts: ReadAssetFileOptions = {}): { file: AssetFile } | { abs: string; error: string } {
  const abs = assetFilePath(src, opts.baseDir);
  const fail = (error: string) => ({ abs, error: `${error}: ${abs}` });
  if (!fs.existsSync(abs)) return fail('src not found');
  let file = abs;
  if (opts.confineTo) {
    try {
      file = fs.realpathSync(abs);
      const root = fs.realpathSync(path.resolve(opts.confineTo));
      const rel = path.relative(root, file);
      if (rel === '' || path.isAbsolute(rel) || rel.split(/[\\/]/)[0] === '..') {
        return fail(`src is outside ${root}, the only directory asset files are read from here`);
      }
    } catch (err) {
      return fail(`cannot read src (${(err as Error).message})`);
    }
  }
  // Opened without blocking (a FIFO would wait for a writer), then checked on the open descriptor.
  let fd: number;
  try {
    fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK ?? 0));
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') return fail('src not found');
    if (code === 'EISDIR') return fail('src is not a regular file');
    return fail(`cannot read src (${(err as Error).message})`);
  }
  try {
    const st = fs.fstatSync(fd);
    if (!st.isFile()) return fail('src is not a regular file');
    if (st.size > MAX_ASSET_BYTES) return fail('src is larger than 32 MB');
    // Read to the end (the file may have grown since fstat), never past the cap.
    const chunks: Buffer[] = [];
    let size = 0;
    for (;;) {
      const chunk = Buffer.alloc(Math.min(Math.max(st.size + 1, 64 * 1024), 1 << 20, MAX_ASSET_BYTES + 1 - size));
      const n = fs.readSync(fd, chunk, 0, chunk.length, null);
      if (n === 0) break;
      chunks.push(chunk.subarray(0, n));
      size += n;
      if (size > MAX_ASSET_BYTES) return fail('src is larger than 32 MB');
    }
    const data = Buffer.concat(chunks, size);
    const checked = checkAssetImage(data, 'src');
    if ('error' in checked) return fail(checked.error);
    return { file: { abs, data, type: checked.type } };
  } catch (err) {
    return fail(`cannot read src (${(err as Error).message})`);
  } finally {
    fs.closeSync(fd);
  }
}

/** The bytes of a base64 text (whitespace ignored), or null when it is not base64. */
function base64Bytes(text: string): Uint8Array | null {
  const b64 = text.replace(/\s+/g, '');
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(b64) || b64.length % 4 === 1) return null;
  if (typeof Buffer !== 'undefined') return Buffer.from(b64, 'base64');
  try {
    return Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
  } catch {
    return null;
  }
}

/** Base64 text of some bytes. */
function bytesBase64(data: Uint8Array): string {
  if (typeof Buffer !== 'undefined') return Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString('base64');
  let bin = '';
  for (let i = 0; i < data.length; i += 0x8000) bin += String.fromCharCode(...data.subarray(i, i + 0x8000));
  return btoa(bin);
}

/**
 * The bytes of a percent-encoded data URI payload (RFC 2397: `%XX` is a byte, any other character
 * its UTF-8 bytes); `large` once they pass `max` bytes, `malformed` for a broken `%` escape.
 */
function percentBytes(text: string, max: number): Uint8Array | 'large' | 'malformed' {
  const out = new Uint8Array(Math.min(3 * text.length, max + 4));
  const utf8 = new TextEncoder();
  let n = 0;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '%') {
      const hex = text.slice(i + 1, i + 3);
      if (!/^[0-9A-Fa-f]{2}$/.test(hex)) return 'malformed';
      out[n++] = parseInt(hex, 16);
      i += 2;
    } else {
      const cp = text.codePointAt(i)!;
      if (cp > 0xffff) i++;
      if (cp < 0x80) out[n++] = cp;
      else for (const b of utf8.encode(String.fromCodePoint(cp))) out[n++] = b;
    }
    if (n > max) return 'large';
  }
  return out.subarray(0, n);
}

/**
 * Reads the image a `data:` URI asset `src` holds, with the limits of a file (readAssetFile): at
 * most 32 MB, bytes that are a PNG, JPEG, WebP, GIF or SVG image whatever type the URI declares
 * and, for a raster, at most 50 megapixels. The image comes back with `href`, the URI to embed:
 * base64 of the bytes, labelled with their type. The error is a sentence for the placeholder
 * warning.
 */
export function readAssetDataUri(src: string): { data: Uint8Array; type: AssetImageType; href: string } | { error: string } {
  const what = 'the data URI';
  const comma = src.indexOf(',');
  if (!/^data:/i.test(src) || comma < 0) return { error: `${what} has no comma before its data` };
  const base64 = /;base64$/i.test(src.slice(0, comma));
  const payload = src.slice(comma + 1);
  // Measured before decoding: base64 holds 3 bytes per 4 characters, a percent escape 1 byte per 3
  const tooLarge = `${what} is larger than 32 MB`;
  if (base64 ? Math.floor((payload.replace(/\s+/g, '').length * 3) / 4) - 2 > MAX_ASSET_BYTES : payload.length > 3 * MAX_ASSET_BYTES) return { error: tooLarge };
  const data = base64 ? base64Bytes(payload) : percentBytes(payload, MAX_ASSET_BYTES);
  if (data === 'large') return { error: tooLarge };
  if (data === null || data === 'malformed') return { error: `${what} could not be decoded` };
  const checked = checkAssetImage(data, what);
  if ('error' in checked) return checked;
  return { data, type: checked.type, href: `data:${ASSET_IMAGE_MIME[checked.type]};base64,${bytesBase64(data)}` };
}

/** What a JPEG says about itself that would print it wrong: its EXIF orientation and color channels. */
export function jpegTraits(d: Uint8Array): { orientation: number; channels: number } {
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
