import { useEffect, useMemo, useRef, useState } from 'react';
import {
  type BrowserCompileError,
  type BrowserCompileResult,
  type FontProfileId,
  FONT_PROFILES,
  compileFigureSpecAsync,
} from '../lib/a2f-compiler.bundle.mjs';
import './Playground.css';

export interface PlaygroundPreset {
  id: string;
  label: string;
  spec: Record<string, unknown>;
}

type ViewMode = 'color' | 'gray' | 'cold' | 'xray';

const PALETTE_LIST = [
  { key: 'showlab', label: 'Show Lab' },
  { key: 'warm_diagram', label: 'Warm Diagram' },
  { key: 'semantic', label: 'Semantic Blue' },
  { key: 'nmi_pastel', label: 'NMI Pastel' },
  { key: 'austere', label: 'Austere' },
];

const FONT_LIST: Array<{ key: FontProfileId; label: string }> = [
  { key: 'carlito', label: 'Carlito' },
  { key: 'times', label: 'Times-like' },
  { key: 'helvetica', label: 'Helvetica-like' },
];

const isFontProfile = (v: unknown): v is FontProfileId => FONT_LIST.some((f) => f.key === v);

const isRecord = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);

/** A spec's own palette (the compiler's default when it names none). */
const specPalette = (spec: Record<string, unknown> | undefined): string => {
  const palette = isRecord(spec?.meta) ? spec.meta.palette : undefined;
  return typeof palette === 'string' ? palette : 'showlab';
};

interface Compiled {
  /** The editor text is not a JSON object. */
  parseErr: string | null;
  /** The compiler threw. */
  crash: string | null;
  res: BrowserCompileResult | BrowserCompileError | null;
}

function parseSpec(text: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(text);
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('a FigureSpec is a JSON object');
  }
  return parsed as Record<string, unknown>;
}

export default function Playground({
  presets,
  fontsBaseUrl,
}: {
  presets: PlaygroundPreset[];
  fontsBaseUrl: string;
}) {
  const [presetId, setPresetId] = useState(presets[0]?.id ?? 'video');
  const [specText, setSpecText] = useState(() => JSON.stringify(presets[0]?.spec ?? {}, null, 2));
  const [palette, setPalette] = useState<string>(() => specPalette(presets[0]?.spec));
  const [customOn, setCustomOn] = useState(false);
  const [primaryHex, setPrimaryHex] = useState('#3B7EC2');
  const [trainableHex, setTrainableHex] = useState('#D95B5B');
  const [view, setView] = useState<ViewMode>('color');
  const [showEditor, setShowEditor] = useState(false);
  const [compiled, setCompiled] = useState<Compiled>({ parseErr: null, crash: null, res: null });
  const [hoverInfo, setHoverInfo] = useState<string>(
    'Hover any element to inspect its node ID and paper provenance, or toggle Compiler X-Ray to see solved boxes and ports.',
  );
  const stageRef = useRef<HTMLDivElement>(null);

  const selectPreset = (id: string) => {
    const found = presets.find((p) => p.id === id);
    if (!found) return;
    setPresetId(id);
    setPalette(specPalette(found.spec));
    setCustomOn(false);
    setSpecText(JSON.stringify(found.spec, null, 2));
  };

  // The font profile is the spec's own meta.font (null while the editor text does not parse).
  const specFont = useMemo<FontProfileId | null>(() => {
    try {
      const font = (parseSpec(specText).meta as Record<string, unknown> | undefined)?.font;
      return isFontProfile(font) ? font : 'carlito';
    } catch {
      return null;
    }
  }, [specText]);

  const selectFont = (font: FontProfileId) => {
    try {
      const parsed = parseSpec(specText);
      const meta = { ...((parsed.meta as Record<string, unknown> | undefined) ?? {}), font };
      setSpecText(JSON.stringify({ ...parsed, meta }, null, 2));
    } catch {
      // the selector is disabled while the JSON does not parse
    }
  };

  // Compiles in the browser. The first compile of a font profile fetches its faces, and the first
  // figure with math fetches the TeX engine; the previous figure stays up until the new one is ready.
  useEffect(() => {
    let parsed: Record<string, unknown>;
    try {
      parsed = parseSpec(specText);
    } catch (err) {
      setCompiled({ parseErr: (err as Error).message, crash: null, res: null });
      return;
    }
    const specMeta = (parsed.meta as Record<string, unknown> | undefined) ?? {};
    const meta: Record<string, unknown> = { ...specMeta, palette };
    // The spec's own customPalette is tuned to its own palette: it applies while that palette is
    // selected, and the Primary / Accent swatches override it.
    const own = specPalette(parsed) === palette && isRecord(specMeta.customPalette) ? specMeta.customPalette : {};
    const custom = customOn ? { ...own, primary: primaryHex, trainable: trainableHex } : own;
    if (Object.keys(custom).length > 0) {
      meta.customPalette = custom;
    } else {
      delete meta.customPalette;
    }
    let alive = true;
    compileFigureSpecAsync({ ...parsed, meta }, { fontBaseUrl: fontsBaseUrl, xray: view === 'xray' }).then(
      (res) => {
        if (alive) setCompiled({ parseErr: null, crash: null, res });
      },
      (err: unknown) => {
        if (alive) setCompiled({ parseErr: null, crash: err instanceof Error ? err.message : String(err), res: null });
      },
    );
    return () => {
      alive = false;
    };
  }, [specText, palette, customOn, primaryHex, trainableHex, view, fontsBaseUrl]);

  const svgMarkup = useMemo(() => {
    if (!compiled.res || !compiled.res.ok) return '';
    return view === 'cold' ? compiled.res.coldSvg : compiled.res.svg;
  }, [compiled, view]);

  // On screen the figure is drawn at its canvas width in px (the viewBox; the stage shrinks it to fit),
  // not at the printed mm size its root carries.
  const canvasWidth = useMemo(() => /viewBox="[-\d.]+ [-\d.]+ ([\d.]+) /.exec(svgMarkup)?.[1] ?? null, [svgMarkup]);

  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const handlers: Array<[Element, () => void]> = [];
    el.querySelectorAll('[data-a2f-id]').forEach((node) => {
      const fn = () => {
        const id = node.getAttribute('data-a2f-id') ?? '';
        const kind = node.getAttribute('data-a2f-kind') ?? '';
        const sec = node.getAttribute('data-source-section');
        const ev = node.getAttribute('data-evidence-ids');
        setHoverInfo(
          `Element "${id}" (${kind})${sec ? ` · section ${sec}` : ''}${ev ? ` · evidence [${ev}]` : ''}`,
        );
      };
      node.addEventListener('mouseenter', fn);
      handlers.push([node, fn]);
    });
    return () => {
      handlers.forEach(([node, fn]) => node.removeEventListener('mouseenter', fn));
    };
  }, [svgMarkup]);

  const downloadSvg = () => {
    if (!compiled.res || !compiled.res.ok) return;
    const blob = new Blob([compiled.res.svg], { type: 'image/svg+xml' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `agent2figure-${presetId}.svg`;
    a.click();
    URL.revokeObjectURL(a.href);
  };

  const injectCoordTest = () => {
    try {
      const parsed = parseSpec(specText);
      const root = (parsed.root ?? {}) as Record<string, unknown>;
      root.x = 120;
      setSpecText(JSON.stringify({ ...parsed, root }, null, 2));
      setShowEditor(true);
    } catch {
      // ignore if currently invalid JSON
    }
  };

  return (
    <div className="pg">
      <div className="pg-top">
        <div className="pg-presets" role="tablist" aria-label="Figure presets">
          {presets.map((p) => (
            <button
              key={p.id}
              type="button"
              role="tab"
              aria-selected={presetId === p.id}
              className={presetId === p.id ? 'on' : ''}
              onClick={() => selectPreset(p.id)}
            >
              {p.label}
            </button>
          ))}
        </div>
        <div className="pg-tools">
          <label className="pg-select">
            <span>Palette</span>
            <select
              value={palette}
              onChange={(e) => {
                setPalette(e.target.value);
                setCustomOn(false);
              }}
            >
              {PALETTE_LIST.map((p) => (
                <option key={p.key} value={p.key}>
                  {p.label}
                </option>
              ))}
            </select>
          </label>
          <label className="pg-select" title={specFont ? FONT_PROFILES[specFont].label : 'Fix the FigureSpec JSON to change its font'}>
            <span>Font</span>
            <select
              value={specFont ?? 'carlito'}
              disabled={specFont === null}
              onChange={(e) => {
                if (isFontProfile(e.target.value)) selectFont(e.target.value);
              }}
            >
              {FONT_LIST.map((f) => (
                <option key={f.key} value={f.key}>
                  {f.label}
                </option>
              ))}
            </select>
          </label>
          <label className="pg-swatch" title="Custom primary / institution color">
            <span>Primary</span>
            <input
              type="color"
              value={primaryHex}
              onChange={(e) => {
                setPrimaryHex(e.target.value);
                setCustomOn(true);
              }}
            />
          </label>
          <label className="pg-swatch" title="Custom trainable / accent color">
            <span>Accent</span>
            <input
              type="color"
              value={trainableHex}
              onChange={(e) => {
                setTrainableHex(e.target.value);
                setCustomOn(true);
              }}
            />
          </label>
        </div>
      </div>

      <div className="pg-bar">
        <div className="pg-views" role="group" aria-label="View mode">
          {(
            [
              ['color', 'Color'],
              ['gray', 'Grayscale'],
              ['cold', 'Cold-Read'],
              ['xray', 'Compiler X-Ray'],
            ] as const
          ).map(([k, lbl]) => (
            <button
              key={k}
              type="button"
              className={view === k ? 'on' : ''}
              onClick={() => setView(k)}
            >
              {lbl}
            </button>
          ))}
        </div>
        <div className="pg-actions">
          <button type="button" className={showEditor ? 'on' : ''} onClick={() => setShowEditor((v) => !v)}>
            {showEditor ? 'Hide FigureSpec JSON' : 'Edit FigureSpec JSON'}
          </button>
          <button type="button" onClick={injectCoordTest} title="See Zod reject raw pixel coordinates">
            Try Raw x=120
          </button>
          <button type="button" className="pg-dl" onClick={downloadSvg} disabled={!compiled.res?.ok}>
            Download SVG
          </button>
        </div>
      </div>

      <div className={`pg-workspace${showEditor ? ' split' : ''}`}>
        {showEditor && (
          <div className="pg-editor">
            <div className="pg-editor-head">
              <span>Coordinate-Free FigureSpec (live)</span>
              <button type="button" onClick={() => selectPreset(presetId)}>
                Reset
              </button>
            </div>
            <textarea
              value={specText}
              onChange={(e) => setSpecText(e.target.value)}
              spellCheck={false}
              aria-label="FigureSpec JSON editor"
            />
          </div>
        )}
        <div className="pg-canvas-wrap">
          {compiled.parseErr && (
            <div className="pg-err">
              <b>JSON syntax error:</b> {compiled.parseErr}
            </div>
          )}
          {compiled.crash && (
            <div className="pg-err">
              <b>Compiler error:</b> {compiled.crash}
            </div>
          )}
          {!compiled.parseErr && !compiled.crash && !compiled.res && <div className="pg-loading">Loading the compiler fonts…</div>}
          {compiled.res && !compiled.res.ok && (
            <div className="pg-err">
              <b>FigureSpec rejected by schema:</b>
              <ul>
                {compiled.res.validation.errors.map((e, i) => (
                  <li key={i}>{e}</li>
                ))}
              </ul>
            </div>
          )}
          {compiled.res?.ok && (
            <div
              ref={stageRef}
              className={`pg-stage${view === 'gray' ? ' gray' : ''}`}
              style={canvasWidth ? { ['--pg-figure-w' as string]: `${canvasWidth}px` } : undefined}
              dangerouslySetInnerHTML={{ __html: svgMarkup }}
            />
          )}
          <div className="pg-foot">
            <span>{hoverInfo}</span>
            {compiled.res?.ok && (
              <span className="pg-stat">
                {compiled.res.layout.width}×{compiled.res.layout.height}px · {compiled.res.validation.stats.leafNodes} nodes ·{' '}
                {compiled.res.validation.stats.edges} routed edges · 100% in-browser
              </span>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
