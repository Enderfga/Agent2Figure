#!/usr/bin/env node
/**
 * Builds the browser compiler bundle: src/compiler/browser-entry.ts -> dist-browser/a2f-compiler.bundle.mjs,
 * plus a lazily loaded chunk under dist-browser/chunks/ holding the TeX engine (mathjax-full), fetched
 * only when a spec has math (loadMathEngine / compileFigureSpecAsync).
 *
 * - Every import of the Node glyph-metrics module (text-measure.ts, which reads the bundled TTFs from
 *   disk and loads MathJax with require) is swapped for browser-text-measure.ts, which measures with
 *   fonts fetched by loadBrowserFonts(baseUrl, profile).
 * - The Node-only modules behind file-based asset embedding (node:fs, node:path, pngjs) are replaced
 *   by stubs: in a browser an asset `src` is a URL, and a local path renders the placeholder.
 *
 * Usage:
 *   node scripts/build-browser.mjs           build the bundle
 *   node scripts/build-browser.mjs --check   build, then import the bundle in Node, load the bundled
 *                                            fonts over a local HTTP server and the TeX chunk, compile
 *                                            every example, and require the SVG to equal the Node
 *                                            compiler's (dist/, so run `npm run build` first)
 *
 * esbuild is a pinned devDependency (`npm install` provides it). ESBUILD_PACKAGE_DIR=<dir> points the
 * script at another esbuild package directory instead.
 */
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ENTRY = path.join(ROOT, 'src/compiler/browser-entry.ts');
const BROWSER_TEXT_MEASURE = path.join(ROOT, 'src/compiler/browser-text-measure.ts');
const OUTDIR = path.join(ROOT, 'dist-browser');
const OUTFILE = path.join(OUTDIR, 'a2f-compiler.bundle.mjs');
const MATHJAX_VERSION = JSON.parse(fs.readFileSync(path.join(ROOT, 'node_modules/mathjax-full/package.json'), 'utf-8')).version;

const STUBS = {
  'node:fs': 'export default { existsSync: () => false };',
  'node:path': "export default { isAbsolute: (p) => p.startsWith('/'), resolve: (...parts) => parts.join('/') };",
  pngjs:
    "const unavailable = () => { throw new Error('PNG re-encoding is not available in the browser bundle'); };\n" +
    'export const PNG = { sync: { read: unavailable, write: unavailable } };',
};

async function loadEsbuild() {
  const dir = process.env.ESBUILD_PACKAGE_DIR;
  if (dir) {
    const mod = await import(pathToFileURL(path.join(path.resolve(dir), 'lib/main.js')).href);
    return mod.build ? mod : mod.default;
  }
  try {
    return await import('esbuild');
  } catch {
    console.error(
      'esbuild not found. It is a devDependency of this package: run `npm install` (or `npm ci`) in the\n' +
        'repository root, then rerun `npm run build:browser`.',
    );
    process.exit(1);
  }
}

/** @type {import('esbuild').Plugin} */
const browserPlugin = {
  name: 'a2f-browser',
  setup(build) {
    build.onResolve({ filter: /text-measure(\.js)?$/ }, () => ({ path: BROWSER_TEXT_MEASURE }));
    build.onResolve({ filter: /^(node:fs|node:path|pngjs)$/ }, (args) => ({ path: args.path, namespace: 'a2f-stub' }));
    build.onLoad({ filter: /.*/, namespace: 'a2f-stub' }, (args) => ({ contents: STUBS[args.path], loader: 'js' }));
  },
};

async function build() {
  const esbuild = await loadEsbuild();
  fs.rmSync(OUTDIR, { recursive: true, force: true });
  fs.mkdirSync(OUTDIR, { recursive: true });
  const result = await esbuild.build({
    entryPoints: { 'a2f-compiler.bundle': ENTRY },
    outdir: OUTDIR,
    outExtension: { '.js': '.mjs' },
    chunkNames: 'chunks/[name]-[hash]',
    splitting: true,
    bundle: true,
    format: 'esm',
    platform: 'browser',
    target: 'es2022',
    minify: true,
    legalComments: 'eof',
    metafile: true,
    // mathjax-full reads its version from package.json with require() unless it is defined here.
    define: { PACKAGE_VERSION: JSON.stringify(MATHJAX_VERSION) },
    plugins: [browserPlugin],
    logLevel: 'warning',
  });
  const inputs = Object.keys(result.metafile.inputs);
  const leaked = inputs.filter((p) => /(^|\/)text-measure\.ts$/.test(p) && !p.endsWith('browser-text-measure.ts'));
  if (leaked.length > 0) throw new Error(`Node text-measure leaked into the bundle: ${leaked.join(', ')}`);
  for (const [file, out] of Object.entries(result.metafile.outputs)) {
    const kb = (out.bytes / 1024).toFixed(0);
    const holdsMath = Object.keys(out.inputs).some((p) => p.includes('mathjax-full'));
    console.log(`built ${file} (${kb} KB${holdsMath ? ', TeX engine' : ''})`);
  }
  const main = result.metafile.outputs[path.relative(process.cwd(), OUTFILE)] ?? result.metafile.outputs[OUTFILE];
  if (main && Object.keys(main.inputs).some((p) => p.includes('mathjax-full'))) {
    throw new Error('the TeX engine was bundled into the entry chunk instead of its lazy chunk');
  }
}

/** Serves assets/fonts on an ephemeral localhost port (Node's fetch has no file: URLs). */
function serveFonts() {
  const fontDir = path.join(ROOT, 'assets/fonts');
  const server = http.createServer((req, res) => {
    const name = path.basename(decodeURIComponent((req.url ?? '/').split('?')[0]));
    const file = path.join(fontDir, name);
    if (!name.endsWith('.ttf') || !fs.existsSync(file)) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, { 'content-type': 'font/ttf' }).end(fs.readFileSync(file));
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

async function check() {
  const bundle = await import(`${pathToFileURL(OUTFILE).href}?t=${Date.now()}`);
  const node = await import(pathToFileURL(path.join(ROOT, 'dist/src/index.js')).href);
  const server = await serveFonts();
  try {
    const { port } = server.address();
    const base = `http://127.0.0.1:${port}/`;
    const examples = fs.readdirSync(path.join(ROOT, 'examples')).filter((f) => f.endsWith('.spec.json')).sort();
    let compared = 0;
    for (const f of examples) {
      const spec = JSON.parse(fs.readFileSync(path.join(ROOT, 'examples', f), 'utf-8'));
      if (!('root' in spec)) continue;
      const fromBundle = await bundle.compileFigureSpecAsync(spec, { fontBaseUrl: base });
      const fromNode = node.compileFigureSpec(spec);
      if (!fromBundle.ok || !fromNode.ok) throw new Error(`${f} failed to compile`);
      if (fromBundle.svg !== fromNode.svg) throw new Error(`bundle output for ${f} differs from the Node compiler's`);
      compared++;
    }
    console.log(`check: the bundle (fonts over HTTP, TeX chunk loaded on demand) matches the Node compiler on ${compared} examples`);
  } finally {
    server.close();
  }
}

await build();
if (process.argv.includes('--check')) await check();
