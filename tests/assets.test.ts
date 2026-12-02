import { execFileSync, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { PNG } from 'pngjs';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { MAX_ASSET_BYTES, readAssetFile, sniffImageType } from '../src/assets/image-file.js';
import { runCompileJob } from '../src/jobs.js';
import { compileFigureSpec, cropPngToAspect, findPlaceholderAssets, resolveSpecAssets, validateFigureSpec } from '../src/index.js';

const dirs: string[] = [];
function tmp(): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'a2f-assets-'));
  dirs.push(d);
  return d;
}
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

function png(w: number, h: number): Buffer {
  const img = new PNG({ width: w, height: h });
  img.data.fill(200);
  return PNG.sync.write(img);
}

function spec(asset: Record<string, unknown>) {
  const v = validateFigureSpec({
    version: '1.0',
    meta: { claim: 'c' },
    root: { id: 'r', kind: 'row', children: [{ id: 'img', kind: 'asset', label: 'Scene', ...asset }, { id: 'm', kind: 'module', label: 'M' }] },
  });
  if (!v.spec) throw new Error(v.validation.errors.join('; '));
  return v.spec;
}

describe('asset resolution', () => {
  it('finds prompt-only and missing-file assets that render as placeholders', () => {
    const dir = tmp();
    fs.writeFileSync(path.join(dir, 'ok.png'), png(4, 3));
    expect(findPlaceholderAssets(spec({ prompt: 'a robot arm' }), dir)).toEqual([{ nodeId: 'img', reason: 'prompt only, no image generated yet' }]);
    expect(findPlaceholderAssets(spec({ src: 'missing.png' }), dir)[0].reason).toMatch(/^src not found: /);
    expect(findPlaceholderAssets(spec({ src: 'ok.png' }), dir)).toEqual([]);
    // A remote image is drawn only once resolveSpecAssets has fetched it into the cache.
    expect(findPlaceholderAssets(spec({ src: 'https://example.com/a.png' }), dir)).toEqual([
      { nodeId: 'img', reason: 'remote image not fetched: https://example.com/a.png' },
    ]);
  });

  it('returns the spec it was given when no src changed, so the spec as written is compiled', async () => {
    const dir = tmp();
    fs.writeFileSync(path.join(dir, 'ok.png'), png(4, 3));
    const given = spec({ src: 'ok.png' });
    const res = await resolveSpecAssets(given, { cacheDir: path.join(dir, '.assets'), baseDir: dir, generate: false });
    expect(res.spec).toBe(given);
    expect(res.summary.reused).toEqual([{ nodeId: 'img', path: path.join(dir, 'ok.png') }]);
  });

  it('reuses a cached image without generating anything when generate is false', async () => {
    const dir = tmp();
    const cacheDir = path.join(dir, '.assets');
    fs.mkdirSync(cacheDir);
    const prompt = 'a robot arm';
    const hash = crypto.createHash('sha256').update(`openai:4:3:false:${prompt}`).digest('hex').slice(0, 12);
    fs.writeFileSync(path.join(cacheDir, `img_${hash}.png`), png(8, 6));
    const res = await resolveSpecAssets(spec({ prompt }), { cacheDir, baseDir: dir, generate: false });
    expect(res.summary.reused).toHaveLength(1);
    expect(findPlaceholderAssets(res.spec, dir)).toEqual([]);
    const compiled = compileFigureSpec(res.spec, { assetBaseDir: dir });
    expect(compiled.ok && compiled.svg.includes('[visual asset]')).toBe(false);
  });

  it('says why an image was not generated', async () => {
    const dir = tmp();
    const saved = { o: process.env.OPENAI_API_KEY, g: process.env.GEMINI_API_KEY, k: process.env.GOOGLE_API_KEY };
    delete process.env.OPENAI_API_KEY;
    delete process.env.GEMINI_API_KEY;
    delete process.env.GOOGLE_API_KEY;
    try {
      const noKey = await resolveSpecAssets(spec({ prompt: 'x' }), { cacheDir: path.join(dir, 'c') });
      expect(noKey.summary.skipped[0].reason).toMatch(/no image API key: set OPENAI_API_KEY/);
      const cacheOnly = await resolveSpecAssets(spec({ prompt: 'x' }), { cacheDir: path.join(dir, 'c2'), generate: false });
      expect(cacheOnly.summary.skipped[0].reason).toMatch(/--resolve-assets/);
      expect(fs.existsSync(path.join(dir, 'c2'))).toBe(false);
      const missing = await resolveSpecAssets(spec({ src: 'nope.png' }), { cacheDir: path.join(dir, 'c3'), baseDir: dir });
      expect(missing.summary.skipped[0].reason).toMatch(/^src not found: /);
      // A src that cannot be drawn says so before the prompt's own reason.
      const both = await resolveSpecAssets(spec({ src: 'nope.png', prompt: 'x' }), { cacheDir: path.join(dir, 'c4'), baseDir: dir, generate: false });
      expect(both.summary.skipped[0].reason).toMatch(/^src not found: .*nope\.png; not generated/);
    } finally {
      if (saved.o !== undefined) process.env.OPENAI_API_KEY = saved.o;
      if (saved.g !== undefined) process.env.GEMINI_API_KEY = saved.g;
      if (saved.k !== undefined) process.env.GOOGLE_API_KEY = saved.k;
    }
  });

  it('center-crops a generated image to the declared aspect', () => {
    const wide = PNG.sync.read(cropPngToAspect(png(1536, 1024), '4:3'));
    expect([wide.width, wide.height]).toEqual([1365, 1024]);
    const tall = PNG.sync.read(cropPngToAspect(png(1536, 1024), '16:9'));
    expect([tall.width, tall.height]).toEqual([1536, 864]);
    const same = png(1536, 1024);
    expect(cropPngToAspect(same, '3:2')).toBe(same);
    const notPng = Buffer.from('jpeg bytes');
    expect(cropPngToAspect(notPng, '4:3')).toBe(notPng);
  });

  it('links images relative to the SVG output directory', () => {
    const dir = tmp();
    const specDir = path.join(dir, 'specs');
    const outDir = path.join(dir, 'out', 'fig');
    fs.mkdirSync(path.join(specDir, 'img'), { recursive: true });
    fs.writeFileSync(path.join(specDir, 'img', 'a.png'), png(4, 3));
    const c = compileFigureSpec(spec({ src: 'img/a.png' }), { assetBaseDir: specDir, hrefBaseDir: outDir, embedAssets: 'link' });
    expect(c.ok).toBe(true);
    if (!c.ok) return;
    const href = c.svg.match(/<image[^>]*href="([^"]+)"/)?.[1];
    expect(href).toBe('../../specs/img/a.png');
    expect(fs.existsSync(path.resolve(outDir, href!))).toBe(true);
  });
});

/** The 8-byte signature and an IHDR chunk declaring `w`×`h` (no image data: enough for the header checks). */
function pngHeader(w: number, h: number): Buffer {
  const ihdr = Buffer.alloc(25);
  ihdr.writeUInt32BE(13, 0);
  ihdr.write('IHDR', 4, 'latin1');
  ihdr.writeUInt32BE(w, 8);
  ihdr.writeUInt32BE(h, 12);
  ihdr[16] = 8;
  ihdr[17] = 6;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), ihdr]);
}

/** A baseline JPEG header (SOI, APP0, SOF0 `w`×`h`): the bytes the type and size checks read. */
function jpegHeader(w: number, h: number): Buffer {
  const app0 = [0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00];
  const sof0 = [0xff, 0xc0, 0x00, 0x11, 0x08, h >> 8, h & 255, w >> 8, w & 255, 0x03, 0x01, 0x22, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01];
  return Buffer.from([0xff, 0xd8, ...app0, ...sof0, 0xff, 0xd9]);
}

const POSIX = process.platform !== 'win32';
const imageHref = (svg: string) => svg.match(/<image[^>]*href="([^"]+)"/)?.[1];

describe('local asset files', () => {
  it('knows images by their bytes, not their extension', () => {
    expect(sniffImageType(png(2, 2))).toBe('png');
    expect(sniffImageType(jpegHeader(4, 3))).toBe('jpeg');
    expect(sniffImageType(Buffer.from('GIF89a\x04\x00\x03\x00', 'latin1'))).toBe('gif');
    expect(sniffImageType(Buffer.from('RIFF\x00\x00\x00\x00WEBPVP8X', 'latin1'))).toBe('webp');
    const svg = '\uFEFF<?xml version="1.0"?>\n<!-- drawn by hand -->\n<!DOCTYPE svg [ <!ENTITY a "b>"> ]>\n<svg xmlns="http://www.w3.org/2000/svg"/>';
    expect(sniffImageType(Buffer.from(svg))).toBe('svg');
    expect(sniffImageType(Buffer.from('<html><svg/></html>'))).toBeNull();
    expect(sniffImageType(Buffer.from('hello'))).toBeNull();
  });

  it('draws a placeholder, with the reason, for a directory, a non-image, an oversized file or raster', () => {
    const dir = tmp();
    fs.mkdirSync(path.join(dir, 'folder.png'));
    fs.writeFileSync(path.join(dir, 'notes.png'), 'not an image');
    fs.writeFileSync(path.join(dir, 'huge.png'), pngHeader(2, 2));
    fs.truncateSync(path.join(dir, 'huge.png'), MAX_ASSET_BYTES + 1);
    fs.writeFileSync(path.join(dir, 'bomb.png'), pngHeader(10_000, 10_000));
    fs.writeFileSync(path.join(dir, 'bomb.jpg'), jpegHeader(65_000, 65_000));
    const cases: Array<[string, RegExp]> = [
      ['folder.png', /^src is not a regular file: /],
      ['notes.png', /^src is not a PNG, JPEG, WebP, GIF or SVG image: /],
      ['huge.png', /^src is larger than 32 MB: /],
      ['bomb.png', /^src is 10000×10000 pixels, more than 50 megapixels: /],
      ['bomb.jpg', /^src is 65000×65000 pixels, more than 50 megapixels: /],
    ];
    for (const [src, reason] of cases) {
      const s = spec({ src });
      expect(findPlaceholderAssets(s, dir)[0]?.reason, src).toMatch(reason);
      const c = compileFigureSpec(s, { assetBaseDir: dir });
      expect(c.ok && c.svg.includes('[visual asset]'), src).toBe(true);
      expect(c.ok && imageHref(c.svg), src).toBeUndefined();
    }
  });

  it.skipIf(!POSIX)('refuses a FIFO without waiting for a writer', () => {
    const dir = tmp();
    execFileSync('mkfifo', [path.join(dir, 'pipe.png')]);
    const t0 = Date.now();
    expect(findPlaceholderAssets(spec({ src: 'pipe.png' }), dir)[0].reason).toMatch(/^src is not a regular file: /);
    const c = compileFigureSpec(spec({ src: 'pipe.png' }), { assetBaseDir: dir });
    expect(c.ok && c.svg.includes('[visual asset]')).toBe(true);
    expect(Date.now() - t0).toBeLessThan(5000);
  });

  it('embeds a file with the type its bytes have, and a raster SVG as an SVG image', () => {
    const dir = tmp();
    fs.writeFileSync(path.join(dir, 'photo.png'), jpegHeader(4, 3));
    fs.writeFileSync(path.join(dir, 'art.svg'), '<?xml version="1.0"?>\n<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 4 3"><rect width="4" height="3"/></svg>');
    const jpeg = compileFigureSpec(spec({ src: 'photo.png' }), { assetBaseDir: dir });
    expect(jpeg.ok && imageHref(jpeg.svg)).toMatch(/^data:image\/jpeg;base64,/);
    const vector = compileFigureSpec(spec({ src: 'art.svg' }), { assetBaseDir: dir });
    expect(vector.ok && imageHref(vector.svg)).toMatch(/^data:image\/svg\+xml;base64,/);
  });

  it('reads asset files only inside confineTo, symbolic links followed', () => {
    const root = tmp();
    const inside = path.join(root, 'spec');
    fs.mkdirSync(inside);
    fs.writeFileSync(path.join(inside, 'ok.png'), png(4, 3));
    fs.writeFileSync(path.join(root, 'secret.png'), png(4, 3));
    fs.symlinkSync(path.join(root, 'secret.png'), path.join(inside, 'link.png'));
    expect('file' in readAssetFile('ok.png', { baseDir: inside, confineTo: inside })).toBe(true);
    for (const src of ['../secret.png', 'link.png', path.join(root, 'secret.png')]) {
      const r = readAssetFile(src, { baseDir: inside, confineTo: inside });
      expect('error' in r && r.error, src).toMatch(/^src is outside .*, the only directory asset files are read from here: /);
      const c = compileFigureSpec(spec({ src }), { assetBaseDir: inside, confineTo: inside });
      expect(c.ok && c.svg.includes('[visual asset]'), src).toBe(true);
    }
  });

  it('warns with the reason and no --resolve-assets hint for a file that is not an image', async () => {
    const dir = tmp();
    fs.writeFileSync(path.join(dir, 'notes.png'), 'text');
    const raw = { version: '1.0', meta: { claim: 'c' }, root: { id: 'r', kind: 'row', children: [{ id: 'img', kind: 'asset', label: 'Scene', src: 'notes.png' }, { id: 'm', kind: 'module', label: 'M' }] } };
    fs.writeFileSync(path.join(dir, 'fig.spec.json'), JSON.stringify(raw));
    const res = await runCompileJob({ specPath: path.join(dir, 'fig.spec.json'), outDir: path.join(dir, 'out') });
    const w = res.warnings.find((x) => x.startsWith('asset "img"'));
    expect(w).toMatch(/^asset "img" is drawn as a placeholder \(src is not a PNG, JPEG, WebP, GIF or SVG image: .*notes\.png\)$/);
    expect(res.assets?.placeholders).toEqual([{ nodeId: 'img', reason: expect.stringMatching(/^src is not a PNG/) }]);
  });

  const HAS_PYTHON = spawnSync('python3', ['--version']).status === 0;
  it.skipIf(!HAS_PYTHON || !POSIX)('the PPTX converter reads a linked image only from a regular image file of at most 32 MB', () => {
    const dir = tmp();
    fs.writeFileSync(path.join(dir, 'ok.bin'), png(2, 2));
    fs.writeFileSync(path.join(dir, 'text.png'), 'hello');
    fs.mkdirSync(path.join(dir, 'folder.png'));
    execFileSync('mkfifo', [path.join(dir, 'pipe.png')]);
    fs.writeFileSync(path.join(dir, 'huge.png'), png(2, 2));
    fs.truncateSync(path.join(dir, 'huge.png'), MAX_ASSET_BYTES + 1);
    const script = 'import sys, json; sys.path.insert(0, sys.argv[1]); import export_pptx as e\n' + 'print(json.dumps([e.read_local_image(p)[1] for p in sys.argv[2:]]))';
    const names = ['ok.bin', 'text.png', 'folder.png', 'pipe.png', 'huge.png', 'missing.png'];
    const out = execFileSync('python3', ['-c', script, path.resolve(import.meta.dirname, '../extras'), ...names.map((n) => path.join(dir, n))], {
      encoding: 'utf-8',
      timeout: 20_000,
    });
    expect(JSON.parse(out)).toEqual(['png', null, null, null, null, null]);
  });
});

describe('data URI asset sources', () => {
  const dataUri = (mime: string, bytes: Buffer) => `data:${mime};base64,${bytes.toString('base64')}`;

  it('draws a placeholder, with the reason, for a data URI a file would be refused for', () => {
    const cases: Array<[string, string]> = [
      // Measured before decoding: about 43 M base64 characters, never turned into bytes
      [`data:image/png;base64,${'A'.repeat(Math.ceil((MAX_ASSET_BYTES + 3) / 3) * 4)}`, 'the data URI is larger than 32 MB'],
      [`data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg">${' '.repeat(MAX_ASSET_BYTES)}</svg>`, 'the data URI is larger than 32 MB'],
      [dataUri('image/png', pngHeader(10_000, 10_000)), 'the data URI is 10000×10000 pixels, more than 50 megapixels'],
      [dataUri('image/jpeg', jpegHeader(65_000, 65_000)), 'the data URI is 65000×65000 pixels, more than 50 megapixels'],
      ['data:text/html,<b>not an image</b>', 'the data URI is not a PNG, JPEG, WebP, GIF or SVG image'],
      ['data:image/png;base64,%%%', 'the data URI could not be decoded'],
      ['data:image/png', 'the data URI has no comma before its data'],
    ];
    for (const [src, reason] of cases) {
      const s = spec({ src });
      expect(findPlaceholderAssets(s, tmp())[0]?.reason, reason).toBe(reason);
      const c = compileFigureSpec(s);
      expect(c.ok && c.svg.includes('[visual asset]'), reason).toBe(true);
      expect(c.ok && imageHref(c.svg), reason).toBeUndefined();
    }
  }, 30_000);

  it('embeds a data URI as base64 of its image, labelled with the type its bytes have', () => {
    const img = png(4, 3);
    const plain = compileFigureSpec(spec({ src: dataUri('image/png', img) }));
    expect(plain.ok && imageHref(plain.svg)).toBe(dataUri('image/png', img));
    const mislabelled = compileFigureSpec(spec({ src: dataUri('application/octet-stream', img) }));
    expect(mislabelled.ok && imageHref(mislabelled.svg)).toBe(dataUri('image/png', img));
    // A percent-encoded SVG, quotes and all, goes in as base64: the attribute holds nothing else
    const art = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 4 3"><rect width="4" height="3" fill="#123456"/></svg>';
    const vector = compileFigureSpec(spec({ src: `data:image/svg+xml,${art}` }));
    expect(vector.ok && imageHref(vector.svg)).toBe(dataUri('image/svg+xml', Buffer.from(art)));
    expect(vector.ok && vector.svg).not.toContain('fill="#123456"');
    expect(findPlaceholderAssets(spec({ src: `data:image/svg+xml,${encodeURIComponent(art)}` }), tmp())).toEqual([]);
  });
});

describe('http(s) asset sources', () => {
  const pngBytes = png(6, 4);
  let server: http.Server;
  let base = '';
  const hits = new Map<string, number>();
  beforeAll(async () => {
    server = http.createServer((req, res) => {
      const url = req.url ?? '/';
      hits.set(url, (hits.get(url) ?? 0) + 1);
      if (url.startsWith('/ok.png')) res.writeHead(200, { 'content-type': 'image/png' }).end(pngBytes);
      else if (url === '/page') res.writeHead(200, { 'content-type': 'text/html' }).end('<html></html>');
      else if (url === '/lying.png') res.writeHead(200, { 'content-type': 'image/png' }).end('<html></html>');
      else if (url === '/huge.png') {
        res.writeHead(200, { 'content-type': 'image/png', 'content-length': String(MAX_ASSET_BYTES + 1) });
        res.write(pngBytes);
      } else if (url === '/slow.png') res.writeHead(200, { 'content-type': 'image/png' }).write(pngBytes.subarray(0, 8));
      else res.writeHead(404).end();
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('fetches an image once into the cache and embeds the cached file, never the URL', async () => {
    const dir = tmp();
    const cacheDir = path.join(dir, '.assets');
    const url = `${base}/ok.png?v=1`;
    const first = await resolveSpecAssets(spec({ src: url }), { cacheDir, baseDir: dir, generate: false });
    expect(first.summary.fetched).toHaveLength(1);
    const cached = first.summary.fetched[0].path;
    expect(path.dirname(cached)).toBe(cacheDir);
    expect(path.basename(cached)).toMatch(/^remote_[0-9a-f]{16}\.png$/);
    expect(fs.readFileSync(cached).equals(pngBytes)).toBe(true);
    expect(findPlaceholderAssets(first.spec, dir)).toEqual([]);
    const c = compileFigureSpec(first.spec, { assetBaseDir: dir });
    expect(c.ok && imageHref(c.svg)).toMatch(/^data:image\/png;base64,/);
    expect(c.ok && c.svg.includes(base)).toBe(false);

    const again = await resolveSpecAssets(spec({ src: url }), { cacheDir, baseDir: dir, generate: false });
    expect(again.summary.reused).toEqual([{ nodeId: 'img', path: cached }]);
    expect(hits.get('/ok.png?v=1')).toBe(1);
    // Looking in a cache without downloading finds nothing in an empty one.
    const lookOnly = await resolveSpecAssets(spec({ src: url }), { cacheDir: path.join(dir, 'other'), baseDir: dir, fetchRemote: false, generate: false });
    expect(lookOnly.summary.skipped[0].reason).toBe(`remote image not fetched: ${url}`);
  });

  it('refuses a non-image content type, bytes that are not an image, a size over 32 MB, an error status and a slow server', async () => {
    const dir = tmp();
    const cases: Array<[string, RegExp]> = [
      ['/page', /: the server sent "text\/html", not an image$/],
      ['/lying.png', /: the download is not a PNG, JPEG, WebP, GIF or SVG image$/],
      ['/huge.png', /: the image is larger than 32 MB$/],
      ['/missing.png', /: the server answered HTTP 404$/],
      ['/slow.png', /: no complete response within 0\.4 s$/],
    ];
    for (const [route, reason] of cases) {
      const t0 = Date.now();
      const res = await resolveSpecAssets(spec({ src: base + route }), { cacheDir: path.join(dir, '.assets'), baseDir: dir, remoteTimeoutMs: 400 });
      expect(Date.now() - t0, route).toBeLessThan(5000);
      expect(res.summary.skipped[0]?.reason, route).toMatch(new RegExp(`^cannot fetch ${base.replace(/[.]/g, '\\.')}${route.replace(/[.]/g, '\\.')}${reason.source}`));
      const c = compileFigureSpec(res.spec, { assetBaseDir: dir });
      expect(c.ok && c.svg.includes('[visual asset]'), route).toBe(true);
      expect(c.ok && c.svg.includes(base), route).toBe(false);
    }
    expect(fs.readdirSync(path.join(dir, '.assets')).filter((f) => f.startsWith('remote_'))).toEqual([]);
  });

  it('compiles a remote src it was not given a fetched copy of as a placeholder, not as a link', () => {
    const c = compileFigureSpec(spec({ src: `${base}/ok.png` }));
    expect(c.ok && c.svg.includes('[visual asset]')).toBe(true);
    expect(c.ok && c.svg.includes(base)).toBe(false);
  });

  it('names a failed download in the compile warning', async () => {
    const dir = tmp();
    const raw = { version: '1.0', meta: { claim: 'c' }, root: { id: 'r', kind: 'row', children: [{ id: 'img', kind: 'asset', label: 'Scene', src: `${base}/page` }, { id: 'm', kind: 'module', label: 'M' }] } };
    fs.writeFileSync(path.join(dir, 'fig.spec.json'), JSON.stringify(raw));
    const res = await runCompileJob({ specPath: path.join(dir, 'fig.spec.json'), outDir: path.join(dir, 'out'), strict: true });
    expect(res.warnings).toContain(`asset "img" is drawn as a placeholder (cannot fetch ${base}/page: the server sent "text/html", not an image)`);
    expect(res.ok).toBe(false);
    expect(res.failures).toContain('1 asset placeholder(s) in the figure (--strict)');
  });
});

describe('fit assets', () => {
  it('land at about their target height whatever the length of their label', () => {
    const tall = { id: 'p', kind: 'panel', title: 'Tall', children: [1, 2, 3, 4, 5].map((i) => ({ id: `m${i}`, kind: 'module', label: `Module ${i}` })) };
    for (const label of ['A', 'Target Binding Pocket Structure Encoder', 'An unusually long asset label that wraps over several lines in the card']) {
      const c = compileFigureSpec({
        version: '1.0',
        meta: { claim: 'c' },
        root: { id: 'r', kind: 'row', children: [{ id: 'a', kind: 'asset', label, size: 'fit', aspect: '4:3' }, tall] },
      });
      if (!c.ok) throw new Error(c.validation.errors.join('; '));
      const target = 0.6 * c.layout.nodes.get('p')!.rect.h;
      expect(Math.abs(c.layout.nodes.get('a')!.rect.h - target), label).toBeLessThanOrEqual(2);
    }
  });
});
