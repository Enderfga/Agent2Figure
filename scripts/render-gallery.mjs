#!/usr/bin/env node
/**
 * Renders the README gallery PNGs from the specs in examples/ with the built CLI.
 *
 *   npm run build
 *   node scripts/render-gallery.mjs --hero-assets <dir> --bio-assets <dir> --live-spec <spec.json> [--out-dir assets/gallery] [--only hero,video]
 *
 * The hero and bio figures embed generated images. Their image caches (the `.assets` directories a
 * `compile --resolve-assets` run wrote) are passed in, copied into a temporary output directory and
 * reused by prompt hash: nothing is generated (`--provider none`), and a figure whose images are not
 * all in its cache fails instead of being drawn with placeholders. The live end-to-end figure is the
 * spec a `generate` run wrote, recompiled as it is with the showlab palette. Every figure is compiled
 * with `--strict`, and its PNG is rendered at the pixel width the README image has always had.
 * Only the PNGs are written to the output directory; cached images stay where they are.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CLI = path.join(ROOT, 'dist/bin/cli.js');
const RENDERER = path.join(ROOT, 'dist/src/render/renderer.js');

/** Gallery images: what each is compiled from and its width in pixels. */
const FIGURES = [
  { key: 'hero', file: 'hero-world-policy.png', spec: 'examples/teaser-world-policy.spec.json', width: 2656, assets: 'heroAssets' },
  { key: 'video', file: 'video-world-model.png', spec: 'examples/video-world-model.spec.json', width: 2874 },
  { key: 'bio', file: 'bio-protein-design.png', spec: 'examples/bio-protein-design.spec.json', width: 2018, assets: 'bioAssets' },
  { key: 'live', file: 'live-e2e-round2.png', spec: null, width: 2196, args: ['--palette', 'showlab'] },
  { key: 'chart', file: 'multipanel-eval.png', chart: 'examples/multipanel-eval-chart.spec.json', width: 2032 },
];

function usage(message) {
  if (message) console.error(`render-gallery: ${message}`);
  console.error(
    'usage: node scripts/render-gallery.mjs --hero-assets <dir> --bio-assets <dir> --live-spec <spec.json> [--out-dir <dir>] [--only <keys>]\n' +
      `  keys: ${FIGURES.map((f) => f.key).join(', ')}; --out-dir defaults to assets/gallery`,
  );
  process.exit(2);
}

function parseArgs(argv) {
  const opts = { outDir: path.join(ROOT, 'assets/gallery'), only: null, heroAssets: null, bioAssets: null, liveSpec: null };
  const names = { '--out-dir': 'outDir', '--only': 'only', '--hero-assets': 'heroAssets', '--bio-assets': 'bioAssets', '--live-spec': 'liveSpec' };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '-h' || argv[i] === '--help') usage();
    const key = names[argv[i]];
    if (!key) usage(`unknown argument ${argv[i]}`);
    const value = argv[++i];
    if (value === undefined || value.startsWith('--')) usage(`${argv[i - 1]} needs a value`);
    opts[key] = key === 'only' ? value.split(',').map((s) => s.trim()) : path.resolve(value);
  }
  if (opts.only) {
    const unknown = opts.only.filter((k) => !FIGURES.some((f) => f.key === k));
    if (unknown.length) usage(`unknown figure ${unknown.join(', ')}`);
  }
  return opts;
}

function run(args) {
  const res = spawnSync(process.execPath, [CLI, ...args], { cwd: ROOT, encoding: 'utf-8', maxBuffer: 256 * 1024 * 1024 });
  let summary = null;
  try {
    summary = JSON.parse(res.stdout);
  } catch {
    // reported below with the raw output
  }
  if (res.status !== 0 || !summary) {
    const why = summary?.failures?.join('; ') || summary?.errors?.join('; ') || `${res.stderr}${res.stdout}`.trim();
    throw new Error(`a2f ${args[0]} ${args[1]} exited ${res.status}: ${why}`);
  }
  return summary;
}

function copyCache(from, toDir) {
  const files = fs.readdirSync(from).filter((f) => f.toLowerCase().endsWith('.png'));
  if (!files.length) throw new Error(`no cached images in ${from}`);
  fs.mkdirSync(toDir, { recursive: true });
  for (const f of files) fs.copyFileSync(path.join(from, f), path.join(toDir, f));
}

function pngWidth(file) {
  // IHDR: width is the big-endian uint32 at byte 16.
  return fs.readFileSync(file).readUInt32BE(16);
}

async function renderFigure(fig, opts, tmp) {
  const outDir = path.join(tmp, fig.key);
  const spec = fig.key === 'live' ? opts.liveSpec : path.join(ROOT, fig.spec);
  const args = ['compile', spec, '--out-dir', outDir, '--strict', '--json', ...(fig.args ?? [])];
  if (fig.assets) {
    copyCache(opts[fig.assets], path.join(outDir, '.assets'));
    args.push('--resolve-assets', '--provider', 'none');
  }
  // First pass: the canvas width; second pass: the PNG at the gallery's pixel width.
  const first = run(args);
  const summary = run([...args, '--scale', String(fig.width / first.canvas.width)]);
  const assets = summary.assets;
  if (fig.assets) {
    if (!assets || assets.generated?.length || assets.placeholders?.length || assets.skipped?.length) {
      throw new Error(`${fig.key}: every image must come from the cache (${JSON.stringify(assets)})`);
    }
  }
  const png = summary.files.png;
  return { png, note: fig.assets ? `${assets.reused.length} cached images reused` : '' };
}

async function renderChart(fig, tmp) {
  const outDir = path.join(tmp, fig.key);
  const summary = run(['chart', path.join(ROOT, fig.chart), '--out-dir', outDir, '--strict', '--json']);
  // The chart's own PNG is 300 dpi at its printed width; render its SVG at the gallery's width instead.
  const { renderSvgToPng, svgUserSize } = await import(pathToFileURL(RENDERER).href);
  const svg = fs.readFileSync(summary.files.svg, 'utf-8');
  const png = path.join(outDir, 'gallery.png');
  fs.writeFileSync(png, renderSvgToPng(svg, { scale: fig.width / svgUserSize(svg).width }));
  return { png, note: '' };
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (!fs.existsSync(CLI) || !fs.existsSync(RENDERER)) usage('dist/ is missing: run `npm run build` first');
  const figures = FIGURES.filter((f) => !opts.only || opts.only.includes(f.key));
  for (const fig of figures) {
    if (fig.assets && !opts[fig.assets]) usage(`${fig.key} needs --${fig.assets === 'heroAssets' ? 'hero' : 'bio'}-assets`);
    if (fig.assets && !fs.statSync(opts[fig.assets], { throwIfNoEntry: false })?.isDirectory()) usage(`${opts[fig.assets]} is not a directory`);
    if (fig.key === 'live' && !opts.liveSpec) usage('live needs --live-spec');
    if (fig.key === 'live' && !fs.existsSync(opts.liveSpec)) usage(`${opts.liveSpec} does not exist`);
  }
  fs.mkdirSync(opts.outDir, { recursive: true });
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'a2f-gallery-'));
  let failed = 0;
  try {
    for (const fig of figures) {
      try {
        const { png, note } = fig.chart ? await renderChart(fig, tmp) : await renderFigure(fig, opts, tmp);
        const width = pngWidth(png);
        if (width !== fig.width) throw new Error(`${fig.key}: PNG is ${width} px wide, expected ${fig.width}`);
        const dest = path.join(opts.outDir, fig.file);
        fs.copyFileSync(png, dest);
        console.log(`${fig.key}: ${path.relative(process.cwd(), dest)} (${width} px${note ? `, ${note}` : ''})`);
      } catch (err) {
        failed++;
        console.error(`${fig.key}: ${err.message}`);
      }
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  process.exit(failed ? 1 : 0);
}

await main();
