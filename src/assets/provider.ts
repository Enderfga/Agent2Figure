import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { PNG } from 'pngjs';
import { FigureSpec, LayoutNode, isContainerNode } from '../spec/schema.js';
import { readAssetDataUri, readAssetFile } from './image-file.js';
import { cacheRemoteImage, isRemoteAssetSrc } from './remote.js';

export type AssetProvider = 'openai' | 'gemini' | 'none';

export interface ResolveAssetsOptions {
  provider?: AssetProvider;
  cacheDir: string;
  baseDir?: string;
  /**
   * Generate missing images through the provider (default true). With false, only an existing
   * `src` or a cached image under `cacheDir` is used; nothing is sent to an image API. An http(s)
   * `src` is fetched into `cacheDir` either way (once; later compiles reuse the cached copy).
   */
  generate?: boolean;
  /** Download http(s) images that are not in `cacheDir` yet (default true); false looks in the cache only. */
  fetchRemote?: boolean;
  /** Time limit of one http(s) image download, request to last byte (default 15 s). */
  remoteTimeoutMs?: number;
}

export interface ResolvedAssetsSummary {
  generated: Array<{ nodeId: string; path: string; provider: AssetProvider }>;
  reused: Array<{ nodeId: string; path: string }>;
  /** http(s) images downloaded into the cache by this call. */
  fetched: Array<{ nodeId: string; url: string; path: string }>;
  /** `src` values that cannot be drawn: a refused local file or a failed download. */
  failed: Array<{ nodeId: string; src: string; reason: string }>;
  /** Asset nodes left without an image, and why (a failed `src` first, then the prompt's reason). */
  skipped: Array<{ nodeId: string; reason: string }>;
}

type AssetAspect = '1:1' | '4:3' | '3:2' | '16:9' | '3:4';

const NO_KEY_REASON =
  'no image API key: set OPENAI_API_KEY, or GEMINI_API_KEY / GOOGLE_API_KEY, to generate it';

function sizeForAspect(aspect: AssetAspect): string {
  switch (aspect) {
    case '1:1':
      return '1024x1024';
    case '3:4':
      return '1024x1536';
    case '4:3':
    case '3:2':
    case '16:9':
    default:
      return '1536x1024';
  }
}

function aspectRatioOf(aspect: AssetAspect): number {
  const [w, h] = aspect.split(':').map(Number);
  return w / h;
}

/**
 * Center-crops a generated PNG to the declared aspect. Image APIs offer only a few sizes
 * (OpenAI: 1:1, 3:2, 2:3), so a 4:3 or 16:9 request comes back at another ratio; cropping once at
 * cache time keeps the stored image at exactly the aspect the spec declares. Non-PNG data and
 * images already within 1% of the aspect are returned unchanged.
 */
export function cropPngToAspect(buf: Buffer, aspect: AssetAspect): Buffer {
  let src: PNG;
  try {
    src = PNG.sync.read(buf);
  } catch {
    return buf;
  }
  const want = aspectRatioOf(aspect);
  const have = src.width / src.height;
  if (Math.abs(have - want) / want <= 0.01) return buf;
  const cropW = have > want ? Math.round(src.height * want) : src.width;
  const cropH = have > want ? src.height : Math.round(src.width / want);
  const x0 = Math.floor((src.width - cropW) / 2);
  const y0 = Math.floor((src.height - cropH) / 2);
  const dst = new PNG({ width: cropW, height: cropH });
  PNG.bitblt(src, dst, x0, y0, cropW, cropH, 0, 0);
  return PNG.sync.write(dst);
}

async function generateOpenAiImage(prompt: string, aspect: AssetAspect, transparent?: boolean): Promise<Buffer> {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) {
    throw new Error('OPENAI_API_KEY is not set');
  }
  const baseUrl = (process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1').replace(/\/+$/, '');
  const model = process.env.OPENAI_IMAGE_MODEL || 'gpt-image-1';
  const body: Record<string, unknown> = {
    model,
    prompt,
    size: sizeForAspect(aspect),
    quality: 'medium',
  };
  if (transparent) body.background = 'transparent';

  const resp = await fetch(`${baseUrl}/images/generations`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  });
  if (!resp.ok) {
    const txt = await resp.text();
    throw new Error(`OpenAI Images API HTTP ${resp.status}: ${txt.slice(0, 300)}`);
  }
  const data = (await resp.json()) as { data?: Array<{ b64_json?: string; url?: string }> };
  const first = data.data?.[0];
  if (first?.b64_json) {
    return Buffer.from(first.b64_json, 'base64');
  }
  if (first?.url) {
    const imgResp = await fetch(first.url);
    if (!imgResp.ok) {
      throw new Error(`Failed to fetch generated image URL (HTTP ${imgResp.status})`);
    }
    return Buffer.from(await imgResp.arrayBuffer());
  }
  throw new Error('OpenAI Images API returned neither b64_json nor url');
}

async function generateGeminiImage(prompt: string, aspect: AssetAspect, transparent?: boolean): Promise<Buffer> {
  const apiKey = process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY;
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY / GOOGLE_API_KEY is not set');
  }
  const baseUrl = (process.env.GEMINI_BASE_URL || 'https://generativelanguage.googleapis.com/v1beta').replace(/\/+$/, '');
  const model = process.env.GEMINI_IMAGE_MODEL || process.env.NANO_BANANA_MODEL || 'gemini-2.5-flash-image';
  const url = `${baseUrl}/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
  const aspectHint = transparent ? ` Aspect ratio ${aspect}, isolated subject on crisp white background.` : ` Aspect ratio ${aspect}.`;
  const resp = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      contents: [{ parts: [{ text: prompt + aspectHint }] }],
      generationConfig: {
        responseModalities: ['IMAGE'],
        imageConfig: { aspectRatio: aspect },
      },
    }),
  });
  if (!resp.ok) {
    const txt = await resp.text();
    throw new Error(`Gemini Image API HTTP ${resp.status}: ${txt.slice(0, 300)}`);
  }
  const data = (await resp.json()) as {
    candidates?: Array<{ content?: { parts?: Array<{ inlineData?: { data?: string } }> } }>;
  };
  const b64 = data.candidates?.[0]?.content?.parts?.find((p) => p.inlineData?.data)?.inlineData?.data;
  if (!b64) {
    throw new Error('Gemini Image API returned no inlineData image');
  }
  return Buffer.from(b64, 'base64');
}

/**
 * Resolves `kind: "asset"` nodes inside a FigureSpec for Hybrid Visual-Vector figures.
 * Reuses existing local image files or content-hashed cached assets, fetches http(s) images into
 * the cache (15 s, 32 MB, image content type), and generates missing assets via OpenAI or Gemini
 * image APIs when a provider and API key are configured. Returns the given spec object itself when
 * no `src` changed, so a caller can tell that the spec as written is what gets compiled.
 */
export async function resolveSpecAssets(spec: FigureSpec, opts: ResolveAssetsOptions): Promise<{
  spec: FigureSpec;
  summary: ResolvedAssetsSummary;
}> {
  const next = structuredClone(spec);
  const summary: ResolvedAssetsSummary = { generated: [], reused: [], fetched: [], failed: [], skipped: [] };
  let changed = false;
  const provider: AssetProvider =
    opts.provider ??
    (process.env.OPENAI_API_KEY
      ? 'openai'
      : process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY
        ? 'gemini'
        : 'none');

  if (opts.generate !== false) fs.mkdirSync(opts.cacheDir, { recursive: true });

  async function walk(node: LayoutNode): Promise<void> {
    if (isContainerNode(node)) {
      for (const child of node.children) await walk(child);
      return;
    }
    if (node.kind !== 'asset') return;

    // Why the given src is not drawn (missing or unreadable file, failed download), if it is not.
    let srcError: string | undefined;
    if (node.src) {
      if (node.src.startsWith('data:')) {
        const read = readAssetDataUri(node.src);
        if (!('error' in read)) {
          summary.reused.push({ nodeId: node.id, path: node.src });
          return;
        }
        srcError = read.error;
      } else if (isRemoteAssetSrc(node.src)) {
        const got = await cacheRemoteImage(node.src, opts.cacheDir, { timeoutMs: opts.remoteTimeoutMs, fetch: opts.fetchRemote });
        if ('path' in got) {
          if (got.fetched) summary.fetched.push({ nodeId: node.id, url: node.src, path: got.path });
          else summary.reused.push({ nodeId: node.id, path: got.path });
          node.src = got.path;
          changed = true;
          return;
        }
        srcError = got.error;
      } else {
        const read = readAssetFile(node.src, { baseDir: opts.baseDir });
        if ('file' in read) {
          summary.reused.push({ nodeId: node.id, path: read.file.abs });
          return;
        }
        srcError = read.error;
      }
      summary.failed.push({ nodeId: node.id, src: node.src, reason: srcError });
    }

    if (!node.prompt) {
      summary.skipped.push({ nodeId: node.id, reason: srcError ?? 'no src and no prompt' });
      return;
    }
    // A src that cannot be drawn says why first; the prompt may still give the node an image.
    const because = (reason: string) => (srcError ? `${srcError}; ${reason}` : reason);

    const candidateProviders: AssetProvider[] =
      provider === 'none' ? ['openai', 'gemini', 'none'] : [provider, ...(provider === 'openai' ? (['gemini'] as const) : (['openai'] as const))];

    const hashFor = (prov: AssetProvider) =>
      crypto
        .createHash('sha256')
        .update(`${prov}:${node.aspect}:${Boolean(node.transparent)}:${node.prompt}`)
        .digest('hex')
        .slice(0, 12);

    for (const cand of candidateProviders) {
      const candPath = path.join(opts.cacheDir, `${node.id}_${hashFor(cand)}.png`);
      if (fs.existsSync(candPath)) {
        node.src = candPath;
        changed = true;
        summary.reused.push({ nodeId: node.id, path: candPath });
        return;
      }
    }

    const outPath = path.join(opts.cacheDir, `${node.id}_${hashFor(provider)}.png`);

    if (opts.generate === false) {
      summary.skipped.push({ nodeId: node.id, reason: because('not generated (prompt only; compile with --resolve-assets)') });
      return;
    }

    if (provider === 'none') {
      summary.skipped.push({ nodeId: node.id, reason: because(NO_KEY_REASON) });
      return;
    }

    const cleanPrompt =
      node.prompt +
      (node.transparent
        ? ' — isolated clean subject on plain white/transparent background, no text, publication illustration quality'
        : ' — clean scientific publication visual, no embedded text labels');

    try {
      const buf =
        provider === 'openai'
          ? await generateOpenAiImage(cleanPrompt, (node.aspect === 'natural' ? '4:3' : node.aspect), node.transparent)
          : await generateGeminiImage(cleanPrompt, (node.aspect === 'natural' ? '4:3' : node.aspect), node.transparent);
      fs.writeFileSync(outPath, cropPngToAspect(buf, (node.aspect === 'natural' ? '4:3' : node.aspect)));
      node.src = outPath;
      changed = true;
      summary.generated.push({ nodeId: node.id, path: outPath, provider });
    } catch (err) {
      summary.skipped.push({ nodeId: node.id, reason: because((err as Error).message) });
    }
  }

  await walk(next.root);
  return { spec: changed ? next : spec, summary };
}

/** Asset nodes in a spec. */
export function listAssetNodes(spec: FigureSpec): Array<Extract<LayoutNode, { kind: 'asset' }>> {
  const out: Array<Extract<LayoutNode, { kind: 'asset' }>> = [];
  const walk = (node: LayoutNode): void => {
    if (isContainerNode(node)) node.children.forEach(walk);
    else if (node.kind === 'asset') out.push(node);
  };
  walk(spec.root);
  return out;
}

/**
 * Asset nodes that will be drawn as the `[visual asset]` placeholder, with the reason: no `src`, a
 * local or `data:` `src` the compiler does not draw (missing, not a regular file, over 32 MB, not a
 * PNG, JPEG, WebP, GIF or SVG image, over 50 megapixels), or an http(s) `src` not fetched into the
 * cache (resolveSpecAssets does that). `baseDir` resolves relative paths (the spec's directory).
 */
export function findPlaceholderAssets(spec: FigureSpec, baseDir: string): Array<{ nodeId: string; reason: string }> {
  const out: Array<{ nodeId: string; reason: string }> = [];
  for (const node of listAssetNodes(spec)) {
    if (!node.src) {
      out.push({ nodeId: node.id, reason: node.prompt ? 'prompt only, no image generated yet' : 'no src and no prompt' });
      continue;
    }
    if (node.src.startsWith('data:')) {
      const read = readAssetDataUri(node.src);
      if ('error' in read) out.push({ nodeId: node.id, reason: read.error });
      continue;
    }
    if (isRemoteAssetSrc(node.src)) {
      out.push({ nodeId: node.id, reason: `remote image not fetched: ${node.src}` });
      continue;
    }
    const read = readAssetFile(node.src, { baseDir });
    if ('error' in read) out.push({ nodeId: node.id, reason: read.error });
  }
  return out;
}
