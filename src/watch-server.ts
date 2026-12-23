import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { type ResolvedAssetsSummary, listAssetNodes, resolveSpecAssets } from './assets/provider.js';
import { auditSvg } from './audit/svg-audit.js';
import { compileFigureSpec } from './compiler/index.js';
import { fontFaceCss } from './compiler/fonts.js';
import { FONT_DIR } from './compiler/text-measure.js';
import { THEME_CONFIG_FILE, loadProjectThemeConfig, readSvgPrintTarget, resolveFigureTheme, resolveSpecMinFontPt } from './theme-config.js';
import { PaletteName, VenuePresetName, printGrayFilter } from './compiler/palettes.js';
import { hardRoutingProblems, placeholderReasons, writeTikz } from './jobs.js';
import { formatDiagnostic } from './spec/errors.js';
import { libraryFilesFromConfig, loadSpecFile } from './spec/load.js';
import { type FigureSpec, type LayoutNode, isContainerNode } from './spec/schema.js';
import { validateFigureSpec } from './spec/validate.js';

export interface WatchServerOptions {
  specPath: string;
  /** Port to listen on (default 4173; 0 picks a free port). */
  port?: number;
  widthMm?: number;
  venue?: VenuePresetName;
  palette?: PaletteName;
  evidencePath?: string;
  /**
   * Where `a2f compile --out-dir` wrote: its `.assets` image cache is reused before the spec's own, and
   * `tikz` writes there (default: next to the spec).
   */
  outDir?: string;
  /** Write the LaTeX export again after every build that succeeds, as `a2f compile --tikz` does. */
  tikz?: boolean;
  /** File name prefix of that export (default "figure"). */
  prefix?: string;
}

interface WatchState {
  ok: boolean;
  /** The figure passes: no hard audit violation, every edge drawn and the LaTeX export, if asked for, written. */
  passed?: boolean;
  svg?: string;
  coldSvg?: string;
  xraySvg?: string;
  audit?: ReturnType<typeof auditSvg>;
  errors?: string[];
  warnings?: string[];
  /** Edges the router could not draw. */
  routingProblems?: string[];
  evidence?: Array<{ id: string; section?: string; kind?: string; text: string }>;
  /** The width the figure was laid out for. */
  targetWidthMm: number;
  /** The width it prints at (its SVG root's width; at most the target): the 1:1 ruler uses it. */
  printedWidthMm: number;
  /** How many times the figure has been built since the server started. */
  build: number;
  updatedAt: string;
}

/** Local files a compiled spec read beyond the spec and its config: symbol drawings and asset images. */
function referencedFiles(spec: FigureSpec, specDir: string): string[] {
  const out: string[] = [];
  const walk = (n: LayoutNode) => {
    if (isContainerNode(n)) {
      for (const c of n.children) walk(c);
      return;
    }
    const src = (n.kind === 'symbol' || n.kind === 'asset') && typeof n.src === 'string' ? n.src : undefined;
    if (src && !/^(data:|https?:\/\/)/.test(src)) out.push(path.resolve(specDir, src));
  };
  walk(spec.root);
  return out;
}

type BuiltState = Omit<WatchState, 'build'>;

async function buildState(opts: WatchServerOptions): Promise<{ state: BuiltState; inputs: string[] }> {
  const absSpec = path.resolve(opts.specPath);
  const specDir = path.dirname(absSpec);
  const inputs: string[] = [];
  const failed = (errors: string[], targetWidthMm = opts.widthMm ?? 174) => ({
    state: { ok: false, errors, targetWidthMm, printedWidthMm: targetWidthMm, updatedAt: new Date().toISOString() },
    inputs,
  });
  try {
    // JSON with comments, positions for line:column, and the a2f.config.json component library.
    const loaded = loadSpecFile(absSpec);
    // The component libraries the config names are inputs too, readable or not (a fix is picked up).
    let theme: ReturnType<typeof loadProjectThemeConfig> = null;
    try {
      theme = loadProjectThemeConfig(specDir);
    } catch {
      // reported below, where the config is read again
    }
    if (theme) inputs.push(...libraryFilesFromConfig(theme.config, theme.path));
    if (loaded.errors.length > 0 || typeof loaded.raw !== 'object' || loaded.raw === null || Array.isArray(loaded.raw)) {
      return failed(loaded.errors.length > 0 ? loaded.errors.map(formatDiagnostic) : ['a FigureSpec must be a JSON object']);
    }
    const raw = loaded.raw as Record<string, unknown>;
    const source = { locations: loaded.locations, library: loaded.library, sourceDiagnostics: loaded.warnings };
    theme = loadProjectThemeConfig(specDir);
    const resolved = resolveFigureTheme(raw, theme?.config, {
      venue: opts.venue,
      palette: opts.palette,
      widthMm: opts.widthMm,
    });
    const pre = validateFigureSpec(resolved.spec, source);
    if (!pre.validation.valid || !pre.spec) return failed(pre.validation.errors, resolved.target.targetWidthMm);
    // Reuse images that `a2f compile --resolve-assets` cached (in its --out-dir, then next to the
    // spec, compile's default); never call an image API here. The spec as written is compiled
    // unless cached images were put into it.
    // An http(s) image found in neither cache is downloaded once, into the first.
    let spec: unknown = resolved.spec;
    let refused: ResolvedAssetsSummary['failed'] = [];
    if (listAssetNodes(pre.spec).length > 0) {
      const cacheDirs = [...(opts.outDir ? [path.join(path.resolve(opts.outDir), '.assets')] : []), path.join(specDir, '.assets')];
      let withAssets = pre.spec;
      for (const cacheDir of cacheDirs) {
        withAssets = (await resolveSpecAssets(withAssets, { cacheDir, baseDir: specDir, generate: false, fetchRemote: false })).spec;
      }
      const last = await resolveSpecAssets(withAssets, { cacheDir: cacheDirs[0], baseDir: specDir, generate: false });
      withAssets = last.spec;
      refused = last.summary.failed;
      if (withAssets !== pre.spec) spec = withAssets;
    }
    const compiled = compileFigureSpec(spec, { assetBaseDir: specDir, source, interchange: opts.tikz });
    if (!compiled.ok) return failed(compiled.validation.errors, resolved.target.targetWidthMm);
    inputs.push(...referencedFiles(compiled.spec, specDir));
    const xray = compileFigureSpec(spec, { assetBaseDir: specDir, xray: true, source });
    const targetWidthMm = compiled.spec.meta.targetWidthMm;
    // The figure prints at its root's width, which is narrower than the target for small content.
    const printedWidthMm = Math.min(targetWidthMm, readSvgPrintTarget(compiled.svg).widthMm ?? targetWidthMm);
    const audit = auditSvg(compiled.svg, {
      targetWidthMm: printedWidthMm,
      minFontPt: resolveSpecMinFontPt(compiled.spec),
      runDensityScreen: false,
    });
    const routingProblems = hardRoutingProblems(compiled.routing);
    const warnings = [
      ...resolved.warnings,
      ...compiled.validation.warnings,
      ...placeholderReasons(compiled.spec, specDir, { failed: refused }).map(
        (p) => `asset "${p.nodeId}" is drawn as a placeholder (${p.reason})`,
      ),
    ];

    let tikzFailed = false;
    if (opts.tikz) {
      try {
        warnings.push(...writeTikz(compiled, path.resolve(opts.outDir ?? specDir), opts.prefix ?? 'figure').warnings);
      } catch (err) {
        tikzFailed = true;
        warnings.push(`TikZ export failed: ${(err as Error).message}`);
      }
    }

    let evidence = compiled.spec.evidence ?? [];
    const evCand = opts.evidencePath ? path.resolve(opts.evidencePath) : path.join(specDir, 'evidence.json');
    if (evidence.length === 0 && fs.existsSync(evCand)) {
      try {
        const parsedEv = JSON.parse(fs.readFileSync(evCand, 'utf-8')) as { units?: typeof evidence; topUnits?: typeof evidence };
        evidence = parsedEv.units ?? parsedEv.topUnits ?? [];
      } catch {
        warnings.push(`evidence file is not valid JSON: ${evCand}`);
      }
    }

    return {
      state: {
        ok: true,
        passed: audit.passedHard && routingProblems.length === 0 && !tikzFailed,
        svg: compiled.svg,
        coldSvg: compiled.coldSvg,
        xraySvg: xray.ok ? xray.svg : compiled.svg,
        audit,
        warnings,
        routingProblems,
        evidence,
        targetWidthMm,
        printedWidthMm,
        updatedAt: new Date().toISOString(),
      },
      inputs,
    };
  } catch (err) {
    return failed([(err as Error).message]);
  }
}

function renderWorkbenchHtml(specName: string): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Agent2Figure Watch — ${specName}</title>
<style>
${fontFaceCss((file) => `/fonts/${file}`)}
  * { box-sizing: border-box; }
  body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; background: #f1f5f9; color: #0f172a; }
  header { position: sticky; top: 0; z-index: 20; display: flex; flex-wrap: wrap; align-items: center; gap: 10px; padding: 10px 18px; background: #0f172a; color: #f8fafc; box-shadow: 0 2px 8px rgba(0,0,0,.18); }
  header h1 { font-size: 14px; margin: 0; font-weight: 700; letter-spacing: .01em; }
  .pill { font-size: 12px; padding: 3px 9px; border-radius: 999px; font-weight: 600; }
  .pill.pass { background: #166534; color: #dcfce7; }
  .pill.fail { background: #991b1b; color: #fee2e2; }
  .controls { display: flex; flex-wrap: wrap; gap: 6px; margin-left: auto; }
  button { border: 1px solid #334155; background: #1e293b; color: #e2e8f0; border-radius: 6px; padding: 5px 10px; font-size: 12px; cursor: pointer; }
  button.active { background: #2563eb; border-color: #3b82f6; color: #fff; }
  main { padding: 20px; display: flex; flex-direction: column; align-items: center; gap: 14px; }
  #stageWrap { background: #fff; border: 1px solid #cbd5e1; border-radius: 10px; padding: 16px; box-shadow: 0 6px 24px rgba(15,23,42,.08); max-width: 100%; overflow: auto; }
  #stageWrap.print-1to1 svg { width: var(--print-mm, 174mm) !important; height: auto !important; }
  #stageWrap.mode-gray svg { filter: url(#a2f-print-gray); }
  #stageWrap.mode-protan svg { filter: url(#cvd-protan); }
  #stageWrap.mode-deutan svg { filter: url(#cvd-deutan); }
  #stage svg { display: block; width: 100%; height: auto; }
  #inspector { width: min(1040px, 100%); background: #fff; border: 1px solid #cbd5e1; border-radius: 10px; padding: 12px 16px; font-size: 13px; color: #334155; }
  #errors { width: min(1040px, 100%); background: #fef2f2; border: 1px solid #fecaca; color: #991b1b; border-radius: 10px; padding: 12px 16px; display: none; white-space: pre-wrap; font-family: monospace; font-size: 12px; }
  #warnings { width: min(1040px, 100%); background: #fffbeb; border: 1px solid #fde68a; color: #92400e; border-radius: 10px; padding: 10px 16px; display: none; white-space: pre-wrap; font-size: 12px; }
  .metrics { font-size: 12px; color: #94a3b8; }
</style>
</head>
<body>
<svg width="0" height="0" style="position:absolute">
  <defs>
    <filter id="cvd-protan"><feColorMatrix type="matrix" values="0.567 0.433 0 0 0 0.558 0.442 0 0 0 0 0.242 0.758 0 0 0 0 0 1 0"/></filter>
    <filter id="cvd-deutan"><feColorMatrix type="matrix" values="0.625 0.375 0 0 0 0.700 0.300 0 0 0 0 0.300 0.700 0 0 0 0 0 1 0"/></filter>
    ${printGrayFilter('a2f-print-gray')}
  </defs>
</svg>
<header>
  <h1>Agent2Figure Watch · ${specName}</h1>
  <span id="badge" class="pill pass">LOADING</span>
  <span id="metrics" class="metrics"></span>
  <div class="controls">
    <button data-view="color" class="active">Color</button>
    <button data-view="gray">Grayscale</button>
    <button data-view="protan">Protanopia</button>
    <button data-view="deutan">Deuteranopia</button>
    <button data-view="cold">Cold-Read (L3 off)</button>
    <button data-view="xray">Compiler X-Ray</button>
    <button id="btnPrint">1:1 Print Ruler</button>
    <button id="btnDownload">Download SVG</button>
  </div>
</header>
<main>
  <div id="errors"></div>
  <div id="warnings"></div>
  <div id="stageWrap"><div id="stage"></div></div>
  <div id="inspector">Hover any compiled element to inspect its node ID, paper section, and grounded evidence sentence.</div>
</main>
<script>
let state = null;
let view = 'color';
let print1to1 = false;

function applyRender() {
  const errEl = document.getElementById('errors');
  const stage = document.getElementById('stage');
  const wrap = document.getElementById('stageWrap');
  const badge = document.getElementById('badge');
  const metrics = document.getElementById('metrics');
  if (!state) return;
  const warnEl = document.getElementById('warnings');
  const warns = state.warnings || [];
  warnEl.style.display = warns.length ? 'block' : 'none';
  warnEl.textContent = warns.map(w => 'Warning: ' + w).join('\\n');
  if (!state.ok) {
    badge.textContent = 'ERROR'; badge.className = 'pill fail';
    errEl.style.display = 'block'; errEl.textContent = (state.errors || []).join('\\n');
    return;
  }
  errEl.style.display = 'none';
  const a = state.audit;
  const passed = state.passed !== undefined ? state.passed : a.passedHard;
  badge.textContent = passed ? 'PASS' : 'FAIL';
  badge.className = 'pill ' + (passed ? 'pass' : 'fail');
  const width = state.printedWidthMm < state.targetWidthMm ? state.printedWidthMm + 'mm (target ' + state.targetWidthMm + 'mm)' : state.targetWidthMm + 'mm';
  metrics.textContent = a.canvas.width + '×' + a.canvas.height + 'px · AR=' + a.metrics.aspectRatio + ':1 · minFont=' + a.metrics.minEffectiveFontPt + 'pt @ ' + width + ' · overlap=' + a.metrics.perShapeOverlap + ' · align=' + a.metrics.alignmentErrors + ((state.routingProblems || []).length ? ' · ' + state.routingProblems.join('; ') : '');
  wrap.style.setProperty('--print-mm', state.printedWidthMm + 'mm');
  wrap.className = (print1to1 ? 'print-1to1 ' : '') + (view === 'gray' ? 'mode-gray' : view === 'protan' ? 'mode-protan' : view === 'deutan' ? 'mode-deutan' : '');
  stage.innerHTML = view === 'cold' ? state.coldSvg : view === 'xray' ? state.xraySvg : state.svg;
  const evMap = new Map((state.evidence || []).map(e => [e.id, e]));
  stage.querySelectorAll('[data-a2f-id]').forEach(el => {
    el.addEventListener('mouseenter', () => {
      const id = el.getAttribute('data-a2f-id');
      const sec = el.getAttribute('data-source-section') || '';
      const ids = (el.getAttribute('data-evidence-ids') || '').split(',').filter(Boolean);
      const quotes = ids.map(i => evMap.get(i)?.text).filter(Boolean);
      document.getElementById('inspector').innerHTML =
        '<b>' + id + '</b>' + (sec ? ' (' + sec + ')' : '') +
        (quotes.length ? '<div style="margin-top:4px;color:#0f172a">' + quotes.join('<br>') + '</div>' : ' — no linked evidence sentence');
    });
  });
}

document.querySelectorAll('button[data-view]').forEach(btn => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('button[data-view]').forEach(b => b.classList.remove('active'));
    btn.classList.add('active');
    view = btn.getAttribute('data-view');
    applyRender();
  });
});
document.getElementById('btnPrint').addEventListener('click', (e) => {
  print1to1 = !print1to1;
  e.target.classList.toggle('active', print1to1);
  applyRender();
});
document.getElementById('btnDownload').addEventListener('click', () => {
  if (!state?.svg) return;
  const blob = new Blob([state.svg], { type: 'image/svg+xml' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = '${specName.replace(/\.spec\.json$|\.json$/i, '')}.svg';
  a.click();
});

async function refresh() {
  const res = await fetch('/api/state');
  state = await res.json();
  applyRender();
}
refresh();
const es = new EventSource('/events');
es.onmessage = () => refresh();
</script>
</body>
</html>`;
}

export interface WatchServerHandle {
  server: http.Server;
  /** The port actually bound (useful with port 0). */
  port: number;
  url: string;
  /** Recompiles now and notifies connected pages. */
  rebuild(): Promise<void>;
  close(): Promise<void>;
}

/**
 * Files whose change triggers a recompile from the start: the spec, its a2f.config.json (also one
 * found in a parent directory) and evidence.json. Each build adds what it read (component
 * libraries, symbol and asset files).
 */
function watchTargets(opts: WatchServerOptions): string[] {
  const absSpec = path.resolve(opts.specPath);
  const specDir = path.dirname(absSpec);
  const files = [absSpec, path.join(specDir, THEME_CONFIG_FILE), opts.evidencePath ? path.resolve(opts.evidencePath) : path.join(specDir, 'evidence.json')];
  try {
    const found = loadProjectThemeConfig(specDir);
    if (found) files.push(found.path);
  } catch {
    // an invalid config is reported by the build; watching its directory still picks up the fix
    let cur = specDir;
    for (let i = 0; i < 8; i++) {
      const cand = path.join(cur, THEME_CONFIG_FILE);
      if (fs.existsSync(cand)) {
        files.push(cand);
        break;
      }
      const parent = path.dirname(cur);
      if (parent === cur) break;
      cur = parent;
    }
  }
  return files;
}

/** The identity of a file's content as the poll sees it; null when it cannot be read. */
function statKey(file: string): string | null {
  try {
    const st = fs.statSync(file);
    return `${st.mtimeMs}:${st.size}:${st.ino}`;
  } catch {
    return null;
  }
}

function createWatchServer(opts: WatchServerOptions, initial: BuiltState, initialInputs: string[] = []) {
  const absSpec = path.resolve(opts.specPath);
  let build = 1;
  let state: WatchState = { ...initial, build };
  const clients = new Set<http.ServerResponse>();
  let building: Promise<void> = Promise.resolve();
  // The spec as the last build read it: the poll fires only for a change that build did not see,
  // so a save that fs.watch already reported is not built a second time.
  let builtSpec = statKey(absSpec);

  // Directories are watched rather than files: editors that save atomically (write a temporary
  // file, then rename it over the original) replace the file's inode, which silently ends a watch
  // on the file itself.
  const watched = new Map<string, { names: Set<string>; watcher?: fs.FSWatcher }>();
  const watchFiles = (files: string[]) => {
    for (const file of files) {
      const dir = path.dirname(file);
      let entry = watched.get(dir);
      if (!entry) {
        entry = { names: new Set() };
        const names = entry.names;
        try {
          entry.watcher = fs.watch(dir, (_event, filename) => {
            // Some platforms omit the file name; rebuild then rather than miss a change.
            if (!filename || names.has(path.basename(filename.toString()))) trigger();
          });
        } catch {
          // directory not watchable (e.g. removed); the stat poll below still covers the spec
        }
        watched.set(dir, entry);
      }
      entry.names.add(path.basename(file));
    }
  };

  let queued = 0;
  const rebuild = (): Promise<void> => {
    queued += 1;
    building = building.then(async () => {
      queued -= 1;
      builtSpec = statKey(absSpec);
      const next = await buildState(opts);
      build += 1;
      state = { ...next.state, build };
      watchFiles(next.inputs);
      for (const res of clients) res.write(`data: ${state.updatedAt}\n\n`);
    });
    return building;
  };

  let debounce: ReturnType<typeof setTimeout> | null = null;
  const trigger = () => {
    if (debounce) clearTimeout(debounce);
    debounce = setTimeout(() => {
      debounce = null;
      void rebuild();
    }, 60);
  };

  watchFiles([...watchTargets(opts), ...initialInputs]);
  // Polling fallback for file systems without change events (network mounts, some containers).
  const poll = () => {
    // A rebuild that is pending reads the file when it starts; only a change no build will see counts.
    if (debounce || queued > 0) return;
    if (statKey(absSpec) !== builtSpec) trigger();
  };
  fs.watchFile(absSpec, { interval: 1000, persistent: false }, poll);

  const server = http.createServer((req, res) => {
    let pathname = '/';
    try {
      pathname = new URL(req.url ?? '/', 'http://127.0.0.1').pathname;
    } catch {
      res.writeHead(400);
      res.end('Bad request');
      return;
    }
    if (pathname === '/' || pathname === '/index.html') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(renderWorkbenchHtml(path.basename(absSpec)));
      return;
    }
    if (pathname === '/api/state') {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-cache' });
      res.end(JSON.stringify(state));
      return;
    }
    if (pathname === '/events') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
      });
      res.write(`data: connected\n\n`);
      clients.add(res);
      req.on('close', () => clients.delete(res));
      return;
    }
    if (pathname.startsWith('/fonts/')) {
      const fname = path.basename(pathname);
      const fp = path.join(FONT_DIR, fname);
      if (/\.(ttf|otf|woff2?)$/i.test(fname) && fs.existsSync(fp)) {
        const type = fname.toLowerCase().endsWith('.otf') ? 'font/otf' : fname.toLowerCase().endsWith('.woff2') ? 'font/woff2' : 'font/ttf';
        res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'public, max-age=3600' });
        fs.createReadStream(fp).pipe(res);
        return;
      }
    }
    res.writeHead(404);
    res.end('Not found');
  });

  const stopWatching = () => {
    if (debounce) clearTimeout(debounce);
    for (const { watcher } of watched.values()) watcher?.close();
    fs.unwatchFile(absSpec, poll);
    for (const res of clients) res.end();
    clients.clear();
  };
  server.on('close', stopWatching);

  return { server, rebuild, stop: stopWatching };
}

function listenError(err: NodeJS.ErrnoException, port: number): Error {
  if (err.code === 'EADDRINUSE') {
    return new Error(`port ${port} is already in use (another a2f watch?); pass --port <n>, or --port 0 for a free port`);
  }
  if (err.code === 'EACCES') return new Error(`no permission to listen on port ${port}; pass --port with a port above 1023`);
  return new Error(`cannot listen on 127.0.0.1:${port}: ${err.message}`);
}

/**
 * Starts the live-reload workbench and resolves once it is listening; rejects with a readable
 * error when the port is taken. Recompiles when the spec, its a2f.config.json or evidence.json
 * changes, including after atomic (rename-based) saves.
 */
export async function serveWatch(opts: WatchServerOptions): Promise<WatchServerHandle> {
  const requested = opts.port ?? 4173;
  const first = await buildState(opts);
  const { server, rebuild, stop } = createWatchServer(opts, first.state, first.inputs);
  await new Promise<void>((resolve, reject) => {
    const onError = (err: NodeJS.ErrnoException) => {
      stop();
      server.close();
      reject(listenError(err, requested));
    };
    server.once('error', onError);
    server.listen(requested, '127.0.0.1', () => {
      server.off('error', onError);
      resolve();
    });
  });
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : requested;
  const url = `http://127.0.0.1:${port}`;
  return {
    server,
    port,
    url,
    rebuild,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

/**
 * Starts the workbench and returns the server immediately (listen errors are logged as one line
 * and close the server). Prefer serveWatch, which reports them to the caller.
 */
export function startWatchServer(opts: WatchServerOptions): http.Server {
  const requested = opts.port ?? 4173;
  const width = opts.widthMm ?? 174;
  const initial: BuiltState = { ok: false, errors: ['compiling…'], targetWidthMm: width, printedWidthMm: width, updatedAt: new Date().toISOString() };
  const { server, rebuild, stop } = createWatchServer(opts, initial);
  void rebuild();
  server.on('error', (err: NodeJS.ErrnoException) => {
    console.error(`a2f watch: ${listenError(err, requested).message}`);
    stop();
    server.close();
  });
  server.listen(requested, '127.0.0.1', () => {
    const addr = server.address();
    const port = typeof addr === 'object' && addr ? addr.port : requested;
    console.log(`Agent2Figure Watch running at http://127.0.0.1:${port}`);
    console.log(`  Watching: ${path.resolve(opts.specPath)}`);
  });
  return server;
}
