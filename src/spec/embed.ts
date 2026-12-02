/**
 * The source travels with the figure: the compiled SVG carries the exact spec it was compiled from
 * (gzip + base64 inside `<metadata id="a2f-source">`) and the compiler version, so `a2f extract`
 * recovers the spec from a figure in a paper repository and `a2f verify` recompiles and compares.
 *
 * Compression is a small DEFLATE encoder (LZ77 + fixed Huffman codes) written here rather than
 * node:zlib, so the bytes are identical on every Node version and platform and in the browser
 * bundle; any gzip decoder reads them.
 */

/** Version of the compiler stamped into every figure (kept equal to package.json by a test). */
export const COMPILER_VERSION = '0.1.0';

export const SOURCE_METADATA_ID = 'a2f-source';

// ─── CRC-32 ──────────────────────────────────────────────────────────────────

let crcTable: Uint32Array | undefined;

export function crc32(data: Uint8Array): number {
  if (!crcTable) {
    crcTable = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      crcTable[n] = c >>> 0;
    }
  }
  let crc = 0xffffffff;
  for (let i = 0; i < data.length; i++) crc = crcTable[(crc ^ data[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

// ─── DEFLATE (RFC 1951), one final block with fixed Huffman codes ────────────

class BitWriter {
  private bytes: number[] = [];
  private cur = 0;
  private n = 0;

  /** Writes `count` bits of `value`, least significant bit first. */
  bits(value: number, count: number): void {
    for (let i = 0; i < count; i++) {
      this.cur |= ((value >>> i) & 1) << this.n;
      if (++this.n === 8) {
        this.bytes.push(this.cur);
        this.cur = 0;
        this.n = 0;
      }
    }
  }

  /** Writes a Huffman code (most significant bit first). */
  code(code: number, length: number): void {
    for (let i = length - 1; i >= 0; i--) this.bits((code >>> i) & 1, 1);
  }

  finish(): number[] {
    if (this.n > 0) this.bytes.push(this.cur);
    this.cur = 0;
    this.n = 0;
    return this.bytes;
  }
}

const LENGTH_BASE = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258];
const LENGTH_EXTRA = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
const DIST_BASE = [
  1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289,
  16385, 24577,
];
const DIST_EXTRA = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13];

function writeLiteralOrLength(w: BitWriter, sym: number): void {
  // Fixed literal/length code (RFC 1951 §3.2.6).
  if (sym <= 143) w.code(0x30 + sym, 8);
  else if (sym <= 255) w.code(0x190 + (sym - 144), 9);
  else if (sym <= 279) w.code(sym - 256, 7);
  else w.code(0xc0 + (sym - 280), 8);
}

function writeMatch(w: BitWriter, length: number, distance: number): void {
  let li = LENGTH_BASE.length - 1;
  while (LENGTH_BASE[li] > length) li--;
  writeLiteralOrLength(w, 257 + li);
  if (LENGTH_EXTRA[li]) w.bits(length - LENGTH_BASE[li], LENGTH_EXTRA[li]);
  let di = DIST_BASE.length - 1;
  while (DIST_BASE[di] > distance) di--;
  w.code(di, 5);
  if (DIST_EXTRA[di]) w.bits(distance - DIST_BASE[di], DIST_EXTRA[di]);
}

const WINDOW = 32768;
const MIN_MATCH = 3;
const MAX_MATCH = 258;
const MAX_CHAIN = 64;

/** Raw DEFLATE stream of `data` (deterministic: greedy LZ77 over hash chains, fixed Huffman codes). */
export function deflateRaw(data: Uint8Array): Uint8Array {
  const w = new BitWriter();
  w.bits(1, 1); // BFINAL
  w.bits(1, 2); // BTYPE = 01 (fixed Huffman)
  const head = new Map<number, number>();
  const prev = new Int32Array(data.length).fill(-1);
  const hashAt = (i: number) => (data[i] << 16) | (data[i + 1] << 8) | data[i + 2];
  const insert = (i: number) => {
    if (i + MIN_MATCH > data.length) return;
    const h = hashAt(i);
    const p = head.get(h);
    prev[i] = p === undefined ? -1 : p;
    head.set(h, i);
  };
  let i = 0;
  while (i < data.length) {
    let bestLen = 0;
    let bestDist = 0;
    if (i + MIN_MATCH <= data.length) {
      let cand = head.get(hashAt(i));
      let chain = 0;
      const maxLen = Math.min(MAX_MATCH, data.length - i);
      while (cand !== undefined && cand >= 0 && i - cand <= WINDOW && chain++ < MAX_CHAIN) {
        let len = 0;
        while (len < maxLen && data[cand + len] === data[i + len]) len++;
        if (len > bestLen) {
          bestLen = len;
          bestDist = i - cand;
          if (len === maxLen) break;
        }
        const next = prev[cand];
        cand = next >= 0 ? next : undefined;
      }
    }
    if (bestLen >= MIN_MATCH) {
      writeMatch(w, bestLen, bestDist);
      for (let k = 0; k < bestLen; k++) insert(i + k);
      i += bestLen;
    } else {
      writeLiteralOrLength(w, data[i]);
      insert(i);
      i++;
    }
  }
  writeLiteralOrLength(w, 256); // end of block
  return Uint8Array.from(w.finish());
}

/** gzip member (RFC 1952) with mtime 0 and OS "unknown", so the bytes depend only on `data`. */
export function gzip(data: Uint8Array): Uint8Array {
  const body = deflateRaw(data);
  const out = new Uint8Array(10 + body.length + 8);
  out.set([0x1f, 0x8b, 8, 0, 0, 0, 0, 0, 0, 255], 0);
  out.set(body, 10);
  const crc = crc32(data);
  const size = data.length >>> 0;
  const t = 10 + body.length;
  out[t] = crc & 0xff;
  out[t + 1] = (crc >>> 8) & 0xff;
  out[t + 2] = (crc >>> 16) & 0xff;
  out[t + 3] = (crc >>> 24) & 0xff;
  out[t + 4] = size & 0xff;
  out[t + 5] = (size >>> 8) & 0xff;
  out[t + 6] = (size >>> 16) & 0xff;
  out[t + 7] = (size >>> 24) & 0xff;
  return out;
}

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

export function toBase64(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i];
    const b = i + 1 < bytes.length ? bytes[i + 1] : 0;
    const c = i + 2 < bytes.length ? bytes[i + 2] : 0;
    const n = (a << 16) | (b << 8) | c;
    out += B64[(n >>> 18) & 63] + B64[(n >>> 12) & 63];
    out += i + 1 < bytes.length ? B64[(n >>> 6) & 63] : '=';
    out += i + 2 < bytes.length ? B64[n & 63] : '=';
  }
  return out;
}

function isAbsolutePath(p: string): boolean {
  return p.startsWith('/') || /^[A-Za-z]:[\\/]/.test(p);
}

/** `to` relative to the directory `from` (both absolute; `/` or `\\` separators). */
export function relativePath(from: string, to: string): string {
  const split = (p: string) => p.replace(/\\/g, '/').split('/').filter(Boolean);
  const a = split(from);
  const b = split(to);
  if (/^[A-Za-z]:$/.test(a[0] ?? '') && a[0].toLowerCase() !== (b[0] ?? '').toLowerCase()) return to;
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  return [...a.slice(i).map(() => '..'), ...b.slice(i)].join('/') || '.';
}

/**
 * The spec to embed, made portable: absolute `src` paths of asset and symbol nodes (for example
 * images generated into a cache directory) become relative to `baseDir`, so a published figure does
 * not carry local file-system paths and `a2f verify --spec-dir` finds the files.
 */
export function portableSourceSpec(spec: unknown, baseDir?: string): unknown {
  if (!baseDir || !isAbsolutePath(baseDir)) return spec;
  const visit = (v: unknown): unknown => {
    if (Array.isArray(v)) {
      const out = v.map(visit);
      return out.some((x, i) => x !== v[i]) ? out : v;
    }
    if (typeof v !== 'object' || v === null) return v;
    const obj = v as Record<string, unknown>;
    let changed = false;
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(obj)) {
      let y = visit(x);
      if (k === 'src' && typeof y === 'string' && (obj.kind === 'asset' || obj.kind === 'symbol') && isAbsolutePath(y)) {
        y = relativePath(baseDir, y);
      }
      if (y !== x) changed = true;
      out[k] = y;
    }
    return changed ? out : v;
  };
  return visit(spec);
}

export const SPEC_DIR_ATTRIBUTE = 'data-a2f-spec-dir';

/**
 * Where the spec's relative files (symbol and asset `src`) are, as a path relative to the directory
 * the SVG is written to (`hrefBaseDir`): recorded with the embedded source when the two differ
 * (`a2f compile spec.json --out-dir out` records `..`), so `a2f verify` finds the files.
 */
export function specDirAttribute(assetBaseDir?: string, hrefBaseDir?: string): Record<string, string> {
  if (!assetBaseDir || !hrefBaseDir || !isAbsolutePath(assetBaseDir) || !isAbsolutePath(hrefBaseDir)) return {};
  const rel = relativePath(hrefBaseDir, assetBaseDir);
  return rel === '.' || isAbsolutePath(rel) ? {} : { [SPEC_DIR_ATTRIBUTE]: rel };
}

/** The spec as compact JSON, gzipped and base64-encoded. Key order is kept as compiled. */
export function encodeSpecSource(spec: unknown): string {
  return toBase64(gzip(new TextEncoder().encode(JSON.stringify(spec))));
}

/** The `<metadata>` element carrying the source spec and the compiler version. */
export function sourceMetadataElement(spec: unknown, attrs?: Record<string, string>): string {
  const extra = Object.entries(attrs ?? {})
    .map(([k, v]) => ` ${k}="${v.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;')}"`)
    .join('');
  return (
    `<metadata id="${SOURCE_METADATA_ID}" data-a2f-compiler="${COMPILER_VERSION}" data-a2f-encoding="gzip+base64"${extra}>` +
    `${encodeSpecSource(spec)}</metadata>`
  );
}

export interface EmbeddedSource {
  /** Base64 gzip payload. */
  payload: string;
  compilerVersion?: string;
  encoding?: string;
  attributes: Record<string, string>;
}

/** Finds the embedded source in an SVG document (the payload is still encoded). */
export function findEmbeddedSource(svg: string): EmbeddedSource | null {
  const m = new RegExp(`<metadata\\b([^>]*\\bid="${SOURCE_METADATA_ID}"[^>]*)>([^<]*)</metadata>`).exec(svg);
  if (!m) return null;
  const attributes: Record<string, string> = {};
  for (const a of m[1].matchAll(/([\w:-]+)="([^"]*)"/g)) {
    attributes[a[1]] = a[2].replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&amp;/g, '&');
  }
  return {
    payload: m[2].trim(),
    compilerVersion: attributes['data-a2f-compiler'],
    encoding: attributes['data-a2f-encoding'],
    attributes,
  };
}
