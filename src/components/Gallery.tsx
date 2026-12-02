import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import './Gallery.css';

export type Fig = { id: string; category: string; categoryLabel: string; title: string; caption: string; w: number; h: number; thumb: string; full: string; svg: string };
type Props = { figures: Fig[]; categories: { key: string; label: string }[] };
type ModalMode = 'color' | 'gray' | 'inspect';

/** Every released figure: a category filter, a masonry grid, and a viewer with grayscale & editable-SVG inspector. */
export default function Gallery({ figures, categories }: Props) {
  const [cat, setCat] = useState('all');
  const [open, setOpen] = useState<number | null>(null);
  const [mode, setMode] = useState<ModalMode>('color');
  const [svgCache, setSvgCache] = useState<Record<string, { raw: string; shapes: number; paths: number; texts: number }>>({});
  const dlg = useRef<HTMLDialogElement>(null);
  const shown = useMemo(() => figures.filter(f => cat === 'all' || f.category === cat), [figures, cat]);
  const cur = open === null ? null : shown[open];

  const show = useCallback((i: number | null) => {
    setOpen(i);
    if (i === null) setMode('color');
    const d = dlg.current; if (!d) return;
    if (i === null) { if (d.open) d.close(); } else if (!d.open) d.showModal();
  }, []);
  const step = useCallback((k: number) => setOpen(i => i === null ? i : (i + k + shown.length) % shown.length), [shown.length]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (open === null) return;
      if (e.key === 'ArrowRight') step(1);
      if (e.key === 'ArrowLeft') step(-1);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, step]);

  useEffect(() => {
    if (!cur || mode !== 'inspect' || svgCache[cur.id]) return;
    let alive = true;
    fetch(cur.svg)
      .then(r => r.text())
      .then(raw => {
        if (!alive) return;
        const shapes = (raw.match(/<(rect|circle|ellipse|polygon)\b/g) ?? []).length;
        const paths = (raw.match(/<(path|line|polyline)\b/g) ?? []).length;
        const texts = (raw.match(/<text\b/g) ?? []).length;
        setSvgCache(prev => ({ ...prev, [cur.id]: { raw, shapes, paths, texts } }));
      })
      .catch(() => {});
    return () => { alive = false; };
  }, [cur, mode, svgCache]);

  const inspected = cur ? svgCache[cur.id] : undefined;

  return <div className="gal">
    <div className="gal-tabs" role="tablist" aria-label="Research area">
      {[{ key: 'all', label: 'All' }, ...categories].map(c => {
        const n = c.key === 'all' ? figures.length : figures.filter(f => f.category === c.key).length;
        return <button key={c.key} type="button" role="tab" aria-selected={cat === c.key} className={cat === c.key ? 'on' : ''} onClick={() => setCat(c.key)}>
          {c.label}<small>{n}</small>
        </button>;
      })}
    </div>
    <div className="gal-grid">
      {shown.map((f, i) => <button type="button" key={f.id} className="gal-card" onClick={() => show(i)} aria-label={`Open the figure for ${f.title}`}>
        <span className="gal-img" style={{ aspectRatio: `${f.w} / ${f.h}` }}><img src={f.thumb} alt="" width={720} height={Math.round(720 * f.h / f.w)} loading="lazy" decoding="async" /></span>
        <span className="gal-meta"><b>{f.title}</b><small>{f.categoryLabel}</small></span>
      </button>)}
    </div>
    <dialog ref={dlg} className="gal-dlg" onClose={() => setOpen(null)} onClick={e => { if (e.target === dlg.current) show(null); }} aria-label={cur ? cur.title : 'Figure'}>
      {cur && <div className="gal-view">
        <div className="gal-bar">
          <div className="gal-left">
            <span className="gal-count">{(open ?? 0) + 1} / {shown.length}</span>
            <div className="gal-modes" role="group" aria-label="Inspect mode">
              {([['color', 'Color'], ['gray', 'Grayscale'], ['inspect', 'Inspect SVG']] as const).map(([k, lbl]) => (
                <button key={k} type="button" className={mode === k ? 'on' : ''} onClick={() => setMode(k)}>{lbl}</button>
              ))}
            </div>
          </div>
          <div className="gal-actions">
            <a href={cur.svg} download={`agent2figure-${cur.id}.svg`}>Download SVG</a>
            <button type="button" onClick={() => step(-1)} aria-label="Previous figure">←</button>
            <button type="button" onClick={() => step(1)} aria-label="Next figure">→</button>
            <button type="button" onClick={() => show(null)} aria-label="Close">✕</button>
          </div>
        </div>
        <div className={`gal-stage${mode === 'gray' ? ' is-gray' : ''}${mode === 'inspect' ? ' is-inspect' : ''}`}>
          {mode === 'inspect' && inspected ? (
            <div className="gal-svg-wrap">
              <div className="gal-svg-stats">Live editable vector DOM: {inspected.shapes} shapes · {inspected.paths} paths/connectors · {inspected.texts} selectable text elements</div>
              <div className="gal-svg-dom" dangerouslySetInnerHTML={{ __html: inspected.raw }} />
            </div>
          ) : (
            <img key={cur.id} src={cur.full} alt={`Figure generated by Agent2Figure for ${cur.title}`} width={cur.w} height={cur.h} />
          )}
        </div>
        <div className="gal-text">
          <p className="gal-paper"><small>{cur.categoryLabel}</small>{cur.title}</p>
          <p className="gal-caption"><span>Caption given to the system</span><span dangerouslySetInnerHTML={{ __html: cur.caption }} /></p>
        </div>
      </div>}
    </dialog>
  </div>;
}
