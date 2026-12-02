import { describe, expect, it } from 'vitest';
import { parseXml } from '../src/audit/svg-dom.js';
import { buildScene } from '../src/audit/svg-scene.js';
import { audit, cleanPipeline, codes, doc, edge, FONT, frameless, issuesOf, node, text } from './audit-fixtures.js';

const clean = () => audit(cleanPipeline());

/** A pill badge as the compiler draws it: rect.a2f-badge followed by its text. */
function badge(x: number, y: number, w: number, label: string): string {
  return (
    `<rect class="a2f-badge" x="${x}" y="${y}" width="${w}" height="19" rx="9.5" fill="#FEF3C7" stroke="#B45309" stroke-width="1.4"/>` +
    `<text x="${x + w / 2}" y="${y + 13.7}" font-family="${FONT}" font-size="13" font-weight="700" fill="#7C2D12" text-anchor="middle">${label}</text>`
  );
}

function emblem(cx: number, cy: number, r = 9.5): string {
  return (
    `<rect class="a2f-emblem" x="${cx - r}" y="${cy - r}" width="${2 * r}" height="${2 * r}" rx="${r}" fill="#FFFFFF" stroke="#38BDF8" stroke-width="1.4"/>` +
    `<g stroke="#0284C7" stroke-width="1.15" fill="none"><path d="M ${cx} ${cy - 6} L ${cx} ${cy + 6} M ${cx - 5} ${cy - 3} L ${cx + 5} ${cy + 3} M ${cx - 5} ${cy + 3} L ${cx + 5} ${cy - 3}"/></g>`
  );
}

const lockIcon = (x: number, y: number) =>
  `<g fill="none" stroke="#3B4E8C" stroke-width="1.3"><rect x="${x - 5}" y="${y - 4}" width="10.4" height="8.6" rx="2.2" fill="#3B4E8C" fill-opacity="0.16"/><circle cx="${x}" cy="${y}" r="1.2" fill="#3B4E8C"/></g>`;

describe('audit: badge_overlap (text badges never overlap anything)', () => {
  it('fires for a badge straddling its own node border', () => {
    const r = audit(doc(node('enc', 100, 80, 160, 60, { label: 'Encoder', extra: badge(190, 70, 60, 'frozen') })));
    const [i] = issuesOf(r, 'badge_overlap');
    expect(i).toMatchObject({ severity: 'hard', elementId: 'enc' });
    expect(i.message).toMatch(/straddles the border of its own node/);
  });

  it('still sees the badge when an icon group precedes it', () => {
    const extra = lockIcon(115, 95) + badge(190, 52, 120, 'pretrained on 10M');
    const r = audit(doc(node('g', 100, 80, 160, 60, { label: 'GNN', extra }) + node('a', 280, 40, 120, 60, { label: 'Encoder' })));
    const sibling = issuesOf(r, 'badge_overlap').find((i) => i.relatedIds?.includes('a'));
    expect(sibling).toBeDefined();
  });

  it('fires when a connector runs under a badge', () => {
    const svg = doc(node('a', 40, 80, 120, 60, { label: 'A', extra: badge(45, 84, 40, 'v2') }) + node('b', 400, 80, 120, 60) + edge('e', 'a', 'b', 'M 85 140.8 L 85 160 L 460 160 L 460 140.8'));
    expect(codes(audit(svg))).not.toContain('badge_overlap');
    const crossing = doc(node('a', 40, 80, 120, 60, { label: 'A' }) + node('b', 400, 80, 120, 60) + node('c', 220, 160, 120, 50, { label: 'C', extra: badge(240, 99, 50, 'v2') }) + edge('e', 'a', 'b', 'M 160.8 108 L 399.4 108'));
    const [i] = issuesOf(audit(crossing), 'badge_overlap');
    expect(i).toMatchObject({ elementId: 'c', relatedIds: ['e'] });
  });

  it('accepts a badge in free space inside its own node', () => {
    const r = audit(doc(node('enc', 100, 60, 200, 80, { label: 'Encoder', labelY: 125, extra: badge(225, 68, 60, 'frozen') })));
    expect(codes(r)).not.toContain('badge_overlap');
  });

  it('does not fire on a clean figure', () => expect(codes(clean())).not.toContain('badge_overlap'));
});

describe('audit: emblem_overlap (emblems overlap only their host corner)', () => {
  it('accepts an emblem pinned on its host corner', () => {
    const r = audit(doc(node('vae', 100, 80, 160, 60, { label: 'VAE', extra: emblem(250, 82) })));
    expect(codes(r)).not.toContain('emblem_overlap');
  });

  it('fires for an emblem in the middle of its host edge', () => {
    const r = audit(doc(node('vae', 100, 80, 160, 60, { label: 'VAE', extra: emblem(180, 80) })));
    const [i] = issuesOf(r, 'emblem_overlap');
    expect(i).toMatchObject({ severity: 'hard', elementId: 'vae' });
    expect(i.message).toMatch(/away from a corner/);
  });

  it('fires for an emblem over its host label or a neighbour', () => {
    const own = audit(doc(node('vae', 100, 80, 160, 60, { label: 'Variational', extra: emblem(165, 110) })));
    expect(issuesOf(own, 'emblem_overlap').some((i) => /covers the text/.test(i.message))).toBe(true);
    const other = audit(doc(node('vae', 100, 80, 160, 60, { label: 'VAE', extra: emblem(258, 82) }) + node('dec', 262, 40, 100, 40, { label: 'Dec' })));
    expect(issuesOf(other, 'emblem_overlap').some((i) => i.relatedIds?.includes('dec'))).toBe(true);
  });

  it('does not fire on a clean figure', () => expect(codes(clean())).not.toContain('emblem_overlap'));
});

describe('audit: text_overflow', () => {
  it('fires for a sublabel wider than its card and the canvas', () => {
    // asset card 89..211 on a 300-wide canvas, one unwrapped 60-character sublabel centered at 150
    const sub = `<text x="150" y="190" font-family="${FONT}" font-size="14.5" fill="#52606D" text-anchor="middle">Multi-view RGB-D capture at 30 Hz with calibrated intrinsics</text>`;
    const r = audit(doc(node('a1', 89, 40, 122, 160, { label: 'Scene', labelY: 170, extra: sub }), 300, 214));
    const [i] = issuesOf(r, 'text_overflow');
    expect(i).toMatchObject({ severity: 'hard', elementId: 'a1' });
    expect(i.message).toMatch(/leaves the canvas/);
    expect(i.message).toMatch(/crosses the border of its node/);
  });

  it('measures a run with a glyph the face lacks in the fallback face that draws it', () => {
    // Carlito has no ∅: the renderer draws the whole run in DejaVu Sans Mono, much wider
    const eq = `<text x="200" y="110" font-family="${FONT}" font-size="16" font-style="italic" text-anchor="middle">ε = ε(z, ∅) + w·(ε(z, c) − ε(z, ∅))</text>`;
    const r = audit(doc(node('cfg', 60, 80, 280, 50, { label: '', extra: eq })));
    expect(issuesOf(r, 'text_overflow').map((i) => i.elementId)).toEqual(['cfg']);
    expect(issuesOf(r, 'missing_glyph').map((i) => i.elementId)).toEqual(['cfg']);
  });

  it('does not fire on a clean figure', () => expect(codes(clean())).not.toContain('text_overflow'));
});

describe('audit: text_collision', () => {
  it('fires when two texts overprint', () => {
    const r = audit(doc(node('c1', 40, 40, 200, 100, { label: 'Training loop', labelY: 70, extra: text(60, 72, 'PyTorch pseudo-code') })));
    expect(issuesOf(r, 'text_collision')[0]).toMatchObject({ severity: 'hard', elementId: 'c1', relatedIds: ['c1'] });
  });

  it('fires when a node icon sits on its own label', () => {
    const r = audit(doc(node('m', 40, 40, 200, 60, { label: 'Target Network', extra: lockIcon(84, 70) })));
    expect(issuesOf(r, 'text_collision')[0].message).toMatch(/overlaps a line or shape drawn in "m"/);
    expect(codes(audit(doc(node('m', 40, 40, 200, 60, { label: 'Target Network', extra: lockIcon(55, 52) }))))).not.toContain('text_collision');
  });

  it('fires when a white plate behind an annotation erases the drawing under it', () => {
    const field =
      `<line x1="269" y1="66.8" x2="477" y2="66.8" stroke="#334155" stroke-width="1.35"/>` +
      `<line x1="269" y1="148.8" x2="477" y2="148.8" stroke="#334155" stroke-width="1.35"/>` +
      `<rect x="407.2" y="66.4" width="24.8" height="18" rx="3" fill="#FFFFFF" fill-opacity="0.9"/>` +
      `<text x="410.2" y="80.4" font-family="${FONT}" font-size="15" font-weight="700" font-style="italic" fill="#1F2933">v</text>`;
    const r = audit(doc(frameless('ff', [241, 24, 264, 160], field, { text: 'Velocity Field', x: 373, y: 41 }, 'flow_field')));
    const [i] = issuesOf(r, 'text_collision');
    expect(i).toMatchObject({ elementId: 'ff' });
    expect(i.message).toMatch(/white plate behind "v"/);
  });

  it('ignores faint texture under a label', () => {
    const slabs = [0, 1, 2].map((k) => `<rect x="${110 + k * 50}" y="84" width="18" height="52" rx="3.5" fill="#FFFFFF" fill-opacity="0.18" stroke="#FFFFFF" stroke-opacity="0.28" stroke-width="0.8"/>`).join('');
    const r = audit(doc(node('enc', 100, 80, 160, 60, { label: 'Causal VAE', fill: '#4A79A8', stroke: '#4A79A8', extra: slabs })));
    expect(codes(r)).not.toContain('text_collision');
  });

  it('does not fire on a clean figure', () => expect(codes(clean())).not.toContain('text_collision'));
});

describe('audit: unrendered_markup', () => {
  const withLabel = (label: string, extra = '') => doc(node('n', 40, 40, 400, 60, { label, extra }));

  it('fires for leaked TeX commands, dollar math, raw scripts and broken braces', () => {
    for (const label of ['\\frac{d}{dt} x', '$u_\\theta(z_t)$', '$x$', 'x_t + y^2', 'x_{t_{k}', '\\mathbf{x}', 'L = || u - sg(v) ||^2', '‖v − u‖^2', 'lr 10^-3', 'E[x]^2', 'x^*']) {
      const r = audit(withLabel(label));
      expect(issuesOf(r, 'unrendered_markup').map((i) => i.elementId), label).toEqual(['n']);
    }
    const nested = audit(withLabel(`x<tspan baseline-shift="sub" font-size="0.72em">t_{k</tspan>}`));
    expect(codes(nested)).toContain('unrendered_markup');
  });

  it('fires for TeX control symbols: a norm drawn as \\|x\\|, escaped braces and percent, thin spaces', () => {
    for (const label of ['\\|x\\|', 'p = \\|u - v\\|', 'set \\{a, b\\}', '50\\% drop', 'a\\,b']) {
      const [i] = issuesOf(audit(withLabel(label)), 'unrendered_markup');
      expect(i?.message, label).toMatch(/TeX control symbol/);
    }
    // a backslash between words is prose, and a Windows path is not TeX
    for (const prose of ['A \\ B', 'C:\\_cache\\run_1']) expect(codes(audit(withLabel(prose))), prose).not.toContain('unrendered_markup');
  });

  it('accepts rendered scripts, plain prose, money and code', () => {
    expect(codes(audit(withLabel(`x<tspan baseline-shift="sub" font-size="0.72em">t</tspan> + y<tspan baseline-shift="super" font-size="0.72em">2</tspan>`)))).not.toContain('unrendered_markup');
    for (const prose of ['Cost: $5 per run, max_len 512', 'Cost $5 and $10', '$5-$10 per run', 'from $5 to $10', 'logs in C:\\Users\\data\\run_1']) {
      expect(codes(audit(withLabel(prose))), prose).not.toContain('unrendered_markup');
    }
    const code = `<text class="mono" x="60" y="120" font-family="'DejaVu Sans Mono', monospace" font-size="13">loss = (x_t - x_0)**2 / {n}</text>`;
    expect(codes(audit(doc(node('c', 40, 40, 400, 100, { label: 'Code', labelY: 70, extra: code }))))).not.toContain('unrendered_markup');
  });

  it('does not fire on a clean figure', () => expect(codes(clean())).not.toContain('unrendered_markup'));
});

describe('audit: unresolved_asset', () => {
  it('fires for the placeholder caption, a tagged placeholder and an image without a source', () => {
    const ph = `<rect x="106" y="86" width="108" height="60" rx="6" fill="#E8EFF7" stroke="#3B4E8C" stroke-dasharray="4 3"/>` + text(160, 120, '[visual asset]', 13, 'text-anchor="middle"');
    expect(issuesOf(audit(doc(node('obs', 100, 80, 120, 100, { label: 'RGB', labelY: 170, extra: ph }))), 'unresolved_asset')[0]).toMatchObject({ severity: 'hard', elementId: 'obs' });
    const tagged = `<g class="a2f-placeholder" data-a2f-id="obs"><rect x="106" y="86" width="108" height="60" fill="#E8EFF7" stroke="#3B4E8C"/></g>`;
    expect(issuesOf(audit(doc(node('obs', 100, 80, 120, 100, { label: 'RGB', labelY: 170, extra: tagged }))), 'unresolved_asset')).toHaveLength(1);
    const img = `<image href="" x="106" y="86" width="108" height="60"/>`;
    expect(issuesOf(audit(doc(node('obs', 100, 80, 120, 100, { label: 'RGB', labelY: 170, extra: img }))), 'unresolved_asset')).toHaveLength(1);
  });

  it('does not fire on a clean figure or a real image', () => {
    expect(codes(clean())).not.toContain('unresolved_asset');
    const img = `<image href="data:image/png;base64,iVBORw0KGgo=" x="106" y="86" width="108" height="60"/>`;
    expect(codes(audit(doc(node('obs', 100, 80, 120, 100, { label: 'RGB', labelY: 170, extra: img }))))).not.toContain('unresolved_asset');
  });
});

describe('audit: missing_glyph', () => {
  it('checks coverage against the face each text uses', () => {
    const carlito = audit(doc(node('g', 40, 40, 200, 60, { label: '∇θ L' })));
    const [i] = issuesOf(carlito, 'missing_glyph');
    expect(i).toMatchObject({ severity: 'hard', elementId: 'g' });
    expect(i.message).toMatch(/Carlito Bold has no glyph/);
    const mono = `<text class="mono" x="60" y="120" font-family="'DejaVu Sans Mono', monospace" font-size="13">grad = ∇θ L</text>`;
    expect(codes(audit(doc(node('c', 40, 40, 400, 100, { label: 'Code', labelY: 70, extra: mono }))))).not.toContain('missing_glyph');
  });

  it('does not fire on a clean figure', () => expect(codes(clean())).not.toContain('missing_glyph'));
});

describe('audit: math groups', () => {
  const math = (x: number, y: number) =>
    `<g class="a2f-math" data-a2f-tex="\\frac{d}{dt} x_t" data-a2f-bbox="${x} ${y} 40 30" data-font-px="16"><g transform="translate(${x} ${y + 22}) scale(0.016 -0.016)"><path d="M 0 0 L 1000 0 L 1000 1000 Z"/></g></g>`;

  it('treats math as text: no markup leak from its TeX source, but collisions and overflow count', () => {
    const inside = audit(doc(node('eq', 40, 40, 200, 60, { label: '', extra: math(120, 55) })));
    expect(codes(inside)).not.toContain('unrendered_markup');
    expect(codes(inside)).not.toContain('text_overflow');
    const crossing = audit(doc(node('eq', 40, 40, 200, 60, { label: '', extra: math(220, 55) })));
    expect(issuesOf(crossing, 'text_overflow').map((i) => i.elementId)).toEqual(['eq']);
  });

  it('counts the printed size of math', () => {
    const r = audit(doc(node('eq', 40, 40, 200, 60, { label: 'Loss', fontSize: 30, extra: math(120, 55) })));
    expect(r.metrics.minEffectiveFontPt).toBeCloseTo(16 * (174 / 600) * (72 / 25.4), 1);
  });

  // `$x_{t}$` exactly as the compiler's TeX typesetter emits it: no size attribute, glyphs in 1/1000 em
  // placed by the group's own scale, the subscript at 0.707 of the base.
  const typesetX_t =
    `<g class="a2f-math" data-a2f-tex="x_{t}" data-a2f-bbox="120 80.64 19.27 12.7" role="img" aria-label="x_{t}" fill="#1F2933" transform="translate(120 90) scale(0.02117)"><title>x_{t}</title>` +
    `<g fill="#1F2933" transform="scale(1,-1)"><g><g><g><path d="M52 289Q59 331 106 386T222 442Q257 442 286 424T329 379Q371 442 430 442Q467 442 494 420T522 361Q522 332 508 314T481 292T458 288Q439 288 427 299T415 328Q415 374 465 391Q454 404 425 404Q412 404 406 402Q368 386 350 336Q290 115 290 78Q290 50 306 38T341 26Q378 26 414 59T463 140Q466 150 469 151T485 153H489Q504 153 504 145Q504 144 502 134Q486 77 440 33T333 -11Q263 -11 227 52Q186 -10 133 -10H127Q78 -10 57 16T35 71Q35 103 54 123T99 143Q142 143 142 101Q142 81 130 66T107 46T94 41L91 40Q91 39 97 36T113 29T132 26Q168 26 194 71Q203 87 217 139T245 247T261 313Q266 340 266 352Q266 380 251 392T217 404Q177 404 142 372T93 290Q91 281 88 280T72 278H58Q52 284 52 289Z"></path></g>` +
    `<g transform="translate(605,-150) scale(0.707)"><g><path d="M26 385Q19 392 19 395Q19 399 22 411T27 425Q29 430 36 430T87 431H140L159 511Q162 522 166 540T173 566T179 586T187 603T197 615T211 624T229 626Q247 625 254 615T261 596Q261 589 252 549T232 470L222 433Q222 431 272 431H323Q330 424 330 420Q330 398 317 385H210L174 240Q135 80 135 68Q135 26 162 26Q197 26 230 60T283 144Q285 150 288 151T303 153H307Q322 153 322 145Q322 142 319 133Q314 117 301 95T267 48T216 6T155 -11Q125 -11 98 4T59 56Q57 64 57 83V101L92 241Q127 382 128 383Q128 385 77 385H26Z"></path></g></g></g></g></g></g>`;

  it('reads the base and script sizes of typeset math from its transforms', () => {
    const r = audit(doc(node('eq', 40, 40, 200, 80, { label: '', extra: typesetX_t })));
    const unit = (174 / 600) * (72 / 25.4);
    expect(r.metrics.minScriptFontPt).toBeCloseTo(21.17 * 0.707 * unit, 1);
    expect(r.metrics.minEffectiveFontPt).toBeCloseTo(21.17 * 0.707 * unit, 1);
    expect(codes(r)).not.toContain('small_font');
    expect(codes(r)).not.toContain('text_overflow');
  });

  it('holds the subscript of typeset math to the script floor', () => {
    // at 64 mm the base prints at 6.4pt (above a 6pt minimum), the subscript at 4.5pt (below 5pt)
    const r = audit(doc(node('eq', 40, 40, 200, 80, { label: '', extra: typesetX_t })), { targetWidthMm: 64, minFontPt: 6 });
    const [i] = issuesOf(r, 'small_font');
    expect(i).toMatchObject({ elementId: 'eq', severity: 'hard' });
    expect(i.message).toMatch(/sub- or superscript in "x_\{t\}" of "eq" prints at 4\.5pt/);
  });

  it('leaves the size unknown for a math group that is not scaled to em units', () => {
    const plain = `<g class="a2f-math" data-a2f-tex="x" data-a2f-bbox="120 80 20 14"><path d="M 120 80 L 140 94"/></g>`;
    const parsed = parseXml(doc(node('eq', 40, 40, 200, 80, { label: '', extra: plain })));
    const scene = buildScene(parsed.root!, parsed.byId);
    const math = scene.texts.find((t) => t.isMath)!;
    expect(math.box).toEqual({ x: 120, y: 80, w: 20, h: 14 });
    expect(math.runs).toEqual([]);
    expect(math.minSize).toBeNull();
  });
});
