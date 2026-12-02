import { useEffect, useRef, useState } from 'react';
import './Hero.css';

type Tile = { src: string; w: number; h: number };
type Props = { tiles: Tile[]; title: string; venue: string; tagline: string; paperUrl?: string; codeUrl?: string };

function Icon({ kind }: { kind: 'paper' | 'code' | 'gallery' }) {
  if (kind === 'paper') return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" /><path d="M14 3v5h5M9 13h6M9 17h6" /></svg>;
  if (kind === 'code') return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><path d="m8 7-5 5 5 5M16 7l5 5-5 5M14 4l-4 16" /></svg>;
  return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><rect x="3" y="4" width="8" height="7" rx="1.5" /><rect x="13" y="4" width="8" height="7" rx="1.5" /><rect x="3" y="13" width="8" height="7" rx="1.5" /><rect x="13" y="13" width="8" height="7" rx="1.5" /></svg>;
}

/** Hero: three rows of generated figures sliding behind the title. */
export default function Hero({ tiles, title, venue, tagline, paperUrl, codeUrl }: Props) {
  const stage = useRef<HTMLElement>(null);
  const [paused, setPaused] = useState(false);

  useEffect(() => {
    const pref = window.matchMedia('(prefers-reduced-motion: reduce)');
    if (pref.matches) setPaused(true);
    const io = new IntersectionObserver(([e]) => stage.current?.classList.toggle('hero-off', !e.isIntersecting), { threshold: 0.05 });
    if (stage.current) io.observe(stage.current);
    return () => io.disconnect();
  }, []);

  const rows = [0, 1, 2].map(r => tiles.filter((_, i) => i % 3 === r));
  const tile = (t: Tile, key: string, eager: boolean) =>
    <span className="hm-tile" key={key} style={{ aspectRatio: `${t.w} / ${t.h}` }}>
      <img src={t.src} alt="" width={t.w} height={t.h} loading={eager ? 'eager' : 'lazy'} decoding="async" />
    </span>;

  return <section ref={stage} className={`hero${paused ? ' hero-paused' : ''}`} aria-labelledby="hero-title">
    <div className="hm" aria-hidden="true">
      {rows.map((row, r) => <div className="hm-row" key={r}>{row.map((t, i) => tile(t, `a${i}`, i < 4))}{row.map((t, i) => tile(t, `b${i}`, false))}</div>)}
    </div>
    <div className="hero-shade" aria-hidden="true" />
    <div className="hero-copy">
      <span className="hero-eyebrow"><i />{venue}</span>
      <h1 id="hero-title"><span className="h1-a">Agent</span><span className="h1-2">2</span><span className="h1-a">Figure</span></h1>
      <p className="hero-sub">{title.replace(/^Agent2Figure\s*:\s*/i, '')}</p>
      <p className="hero-team">{tagline}</p>
      <div className="hero-btns">
        {paperUrl ? <a className="hbtn hbtn-solid" href={paperUrl} target="_blank" rel="noreferrer"><Icon kind="paper" />Paper</a>
          : <span className="hbtn hbtn-glass hbtn-off"><Icon kind="paper" />Paper <small>soon</small></span>}
        {codeUrl ? <a className="hbtn hbtn-glass" href={codeUrl} target="_blank" rel="noreferrer"><Icon kind="code" />Code</a>
          : <span className="hbtn hbtn-glass hbtn-off"><Icon kind="code" />Code <small>soon</small></span>}
        <a className="hbtn hbtn-glass" href="#gallery"><Icon kind="gallery" />Gallery</a>
      </div>
    </div>
    <div className="hero-foot">
      <span className="hero-credit">Every figure behind this title was drawn by Agent2Figure.</span>
      <button type="button" className="hero-pause" aria-label={paused ? 'Play background motion' : 'Pause background motion'} aria-pressed={paused} onClick={() => setPaused(v => !v)}>
        {paused ? <svg viewBox="0 0 20 20" aria-hidden="true"><path d="m7 4 9 6-9 6z" /></svg> : <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M6 4h3v12H6zm5 0h3v12h-3z" /></svg>}
      </button>
    </div>
  </section>;
}
