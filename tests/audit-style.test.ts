import { describe, expect, it } from 'vitest';
import { PALETTES } from '../src/compiler/palettes.js';
import { audit, cleanPipeline, codes, container, doc, edge, FONT, frameless, issuesOf, node } from './audit-fixtures.js';

const clean = () => audit(cleanPipeline());

const legend = (entries: Array<{ fill?: string; stroke: string; label: string; dash?: string; line?: boolean }>) => {
  let x = 40;
  const parts = [`<line x1="20" y1="208" x2="580" y2="208" stroke="#CBD2D9" stroke-width="0.9"/>`];
  for (const e of entries) {
    parts.push(
      e.line
        ? `<line x1="${x}" y1="222" x2="${x + 18}" y2="222" stroke="${e.stroke}" stroke-width="1.8"${e.dash ? ` stroke-dasharray="${e.dash}"` : ''}/>`
        : `<rect x="${x}" y="216" width="14" height="12" rx="3" fill="${e.fill}" stroke="${e.stroke}" stroke-width="1.4"/>`,
      `<text x="${x + 22}" y="226" font-family="${FONT}" font-size="13" fill="#52606D">${e.label}</text>`,
    );
    x += 130;
  }
  return `<g id="layer-legend">${parts.join('')}</g>`;
};

const PRIMARY = { fill: '#EBF1FA', stroke: '#3B4E8C' };
const TRAINABLE = { fill: '#FCEEE8', stroke: '#D8623F' };

/** A dense grid of cards that fills its canvas: no density check fires on it. */
function denseGrid(): string {
  let body = '';
  for (let r = 0; r < 3; r++) for (let c = 0; c < 5; c++) body += node(`n${r}${c}`, 12 + c * 118, 12 + r * 72, 106, 60, { label: `Stage ${r}${c}`, bold: false });
  return doc(body, 600, 228);
}

describe('audit: alignment_error and edge_misaligned', () => {
  it('alignment_error: two nodes almost centered in a column', () => {
    const [i] = issuesOf(audit(doc(node('a', 100, 40, 120, 50) + node('b', 105, 140, 120, 50))), 'alignment_error');
    expect(i).toMatchObject({ severity: 'soft', elementId: 'a', relatedIds: ['b'] });
  });

  it('edge_misaligned: same-kind peers stacked with ragged edges', () => {
    const [i] = issuesOf(audit(doc(node('vis_enc', 100, 40, 120, 50) + node('txt_enc', 96, 140, 128, 50))), 'edge_misaligned');
    expect(i).toMatchObject({ severity: 'soft', elementId: 'vis_enc', relatedIds: ['txt_enc'] });
  });

  it('edge_misaligned: sibling panels in a row with different tops', () => {
    const r = audit(doc(container('p1', 20, 20, 260, 170, 'Inputs') + container('p2', 300, 32, 260, 170, 'Outputs'), 600, 240));
    expect(issuesOf(r, 'edge_misaligned')[0]).toMatchObject({ elementId: 'p1', relatedIds: ['p2'] });
  });

  it('does not fire on a clean figure', () => {
    expect(codes(clean())).not.toContain('alignment_error');
    expect(codes(clean())).not.toContain('edge_misaligned');
  });
});

describe('audit: title_baseline_misaligned', () => {
  const strip = (x: number, y: number) => [0, 1, 2].map((k) => `<rect x="${x + k * 22}" y="${y}" width="18" height="22" rx="4" fill="#E8EFF7" stroke="#3B4E8C" stroke-width="1.35"/>`).join('');
  it('fires when same-row titles sit on different baselines', () => {
    const svg = doc(frameless('g1', [40, 20, 120, 100], strip(60, 60), { text: 'Pocket GNN', x: 100, y: 40 }) + frameless('g2', [240, 20, 120, 100], strip(260, 70), { text: 'Flow Field', x: 300, y: 52 }));
    const [i] = issuesOf(audit(svg), 'title_baseline_misaligned');
    expect(i).toMatchObject({ severity: 'soft', elementId: 'g1', relatedIds: ['g2'] });
  });
  it('accepts titles on one baseline', () => {
    const svg = doc(frameless('g1', [40, 20, 120, 100], strip(60, 60), { text: 'Pocket GNN', x: 100, y: 40 }) + frameless('g2', [240, 20, 120, 100], strip(260, 70), { text: 'Flow Field', x: 300, y: 40 }));
    expect(codes(audit(svg))).not.toContain('title_baseline_misaligned');
  });
  it('does not fire on a clean figure', () => expect(codes(clean())).not.toContain('title_baseline_misaligned'));
});

describe('audit: legend', () => {
  const figure = (legendSvg: string, extraNodes = '') =>
    doc(node('enc', 40, 60, 140, 60, { label: 'Encoder', ...PRIMARY }) + node('dec', 400, 60, 140, 60, { label: 'Decoder', ...TRAINABLE }) + edge('e', 'enc', 'dec', 'M 180.8 90 L 399.4 90') + extraNodes + legendSvg, 600, 240);

  it('accepts a legend that matches the roles in use', () => {
    const r = audit(figure(legend([{ ...PRIMARY, label: 'Frozen encoder' }, { ...TRAINABLE, label: 'Trained decoder' }])));
    expect(codes(r).filter((c) => c.startsWith('legend_'))).toEqual([]);
  });

  it('legend_missing_entry: a role in use that the legend does not explain', () => {
    const [i] = issuesOf(audit(figure(legend([{ ...PRIMARY, label: 'Frozen encoder' }]))), 'legend_missing_entry');
    expect(i).toMatchObject({ severity: 'soft', elementId: 'dec' });
  });

  it('legend_unused_entry: an entry no element uses', () => {
    const r = audit(figure(legend([{ ...PRIMARY, label: 'Frozen' }, { ...TRAINABLE, label: 'Trained' }, { fill: '#F3EAF4', stroke: '#8A4B8C', label: 'Critic' }])));
    expect(issuesOf(r, 'legend_unused_entry')[0].message).toMatch(/"Critic"/);
  });

  it('legend_swatch_mismatch: a pale swatch for nodes drawn solid, and a solid line for dashed edges', () => {
    const solid = node('enc', 40, 60, 140, 60, { label: 'Encoder', fill: '#3B4E8C', stroke: '#3B4E8C' });
    const svg = doc(solid + node('dec', 400, 60, 140, 60, { label: 'Decoder', ...TRAINABLE }) + edge('e', 'enc', 'dec', 'M 180.8 90 L 399.4 90', { dash: '5 3.5' }) + legend([{ ...PRIMARY, label: 'Frozen' }, { ...TRAINABLE, label: 'Trained' }, { stroke: '#000000', label: 'Flow', line: true }]), 600, 240);
    const msgs = issuesOf(audit(svg), 'legend_swatch_mismatch').map((i) => i.message);
    expect(msgs.some((m) => /"Frozen" is drawn pale/.test(m))).toBe(true);
    expect(msgs.some((m) => /"Flow" is solid/.test(m))).toBe(true);
  });

  it('legend_ambiguous: two entries drawn the same', () => {
    const r = audit(figure(legend([{ ...PRIMARY, label: 'Primary' }, { ...PRIMARY, label: 'Frozen' }, { ...TRAINABLE, label: 'Trained' }])));
    expect(issuesOf(r, 'legend_ambiguous')[0]).toMatchObject({ severity: 'soft', elementId: 'legend' });
  });

  it('legend_ambiguous and grayscale_ambiguous compare entries within one legend, not across the panels of a chart', () => {
    // Two chart panels, each with its own legend (matplotlib's legend_1, legend_2): series 1 of
    // every panel takes the palette's first colour, which does not make "Base" and "p" one entry
    const panel = (n: number, x: number, entries: Array<{ fill: string; label: string }>) =>
      `<g id="axes_${n}">` +
      entries.map((e, k) => `<rect x="${x + 20 + 40 * k}" y="80" width="30" height="120" fill="${e.fill}"/>`).join('') +
      `<g id="legend_${n}">` +
      entries.map((e, k) => `<rect x="${x + 10}" y="${20 + 16 * k}" width="14" height="10" fill="${e.fill}"/><text x="${x + 30}" y="${29 + 16 * k}" font-family="${FONT}" font-size="12" fill="#1F2933">${e.label}</text>`).join('') +
      `</g></g>`;
    const [BLUE, GOLD] = ['#1F4E8C', '#F2C14E'];
    const twoPanels = audit(doc(panel(1, 20, [{ fill: BLUE, label: 'Base' }, { fill: GOLD, label: 'Ours' }]) + panel(2, 320, [{ fill: BLUE, label: 'p' }, { fill: GOLD, label: 'q' }]), 600, 240));
    expect(issuesOf(twoPanels, 'legend_ambiguous')).toEqual([]);
    // Within one legend two entries drawn alike still read as one
    const repeated = audit(doc(panel(1, 20, [{ fill: BLUE, label: 'Base' }]) + panel(2, 320, [{ fill: BLUE, label: 'p' }, { fill: GOLD, label: 'q' }, { fill: BLUE, label: 'r' }]), 600, 240));
    expect(issuesOf(repeated, 'legend_ambiguous').map((i) => i.message)).toEqual(['Legend entries "p" and "r" are drawn with the same colors']);
    // Green and rust of one lightness: one gray in print, but each is alone in its own legend
    const [GREEN, RUST] = ['#3B8C6E', '#B36A4A'];
    const legendGray = (r: ReturnType<typeof audit>) => issuesOf(r, 'grayscale_ambiguous').filter((i) => i.elementId === 'legend');
    expect(legendGray(audit(doc(panel(1, 20, [{ fill: GREEN, label: 'Base' }]) + panel(2, 320, [{ fill: RUST, label: 'p' }]), 600, 240)))).toEqual([]);
    expect(legendGray(audit(doc(panel(1, 20, [{ fill: GREEN, label: 'Base' }, { fill: RUST, label: 'Ours' }]), 600, 240)))).toHaveLength(1);
  });

  it('legend_missing_entry: not for the plain arrow, still for edge kinds the legend leaves out', () => {
    // a legend of node roles and one dashed edge kind; the plain flow edges (#000000, solid) are the
    // figure's default arrow and need no entry
    const flowEdge = (id: string, d: string, o: { color?: string; dash?: string } = {}) =>
      edge(id, 'enc', 'dec', d, o).replace('class="a2f-edge l2"', `class="a2f-edge l2" data-a2f-edge-kind="${o.dash ? 'loss' : 'flow'}"`);
    const entries = [{ ...PRIMARY, label: 'Frozen' }, { ...TRAINABLE, label: 'Trained' }, { stroke: '#D95B5B', dash: '3 3', label: 'Loss', line: true }];
    const base = node('enc', 40, 60, 140, 60, { label: 'Encoder', ...PRIMARY }) + node('dec', 400, 60, 140, 60, { label: 'Decoder', ...TRAINABLE });
    const plain = flowEdge('e1', 'M 180.8 80 L 399.4 80') + flowEdge('e2', 'M 180.8 100 L 399.4 100') + flowEdge('e3', 'M 180.8 90 L 399.4 90', { color: '#D95B5B', dash: '3 3' });
    expect(issuesOf(audit(doc(base + plain + legend(entries), 600, 240)), 'legend_missing_entry')).toEqual([]);
    // a dashed kind and a second solid color the legend does not explain are still reported
    const extra = edge('e4', 'enc', 'dec', 'M 180.8 70 L 399.4 70', { color: '#2E7D32', dash: '8 3' }) + edge('e5', 'enc', 'dec', 'M 180.8 110 L 399.4 110', { color: '#8A4B8C' });
    const missing = issuesOf(audit(doc(base + plain + extra + legend(entries), 600, 240)), 'legend_missing_entry').map((i) => i.elementId);
    expect(missing.sort()).toEqual(['e4', 'e5']);
  });

  it('does not fire on a clean figure', () => expect(codes(clean()).filter((c) => c.startsWith('legend_'))).toEqual([]));
});

describe('audit: grayscale_ambiguous', () => {
  it('fires for two roles that differ only in hue', () => {
    const svg = doc(node('aux', 40, 60, 140, 60, { fill: '#DBF0EF', stroke: '#2C8C8C' }) + node('train', 400, 60, 140, 60, { fill: '#FAE7DE', stroke: '#D8623F' }));
    const [i] = issuesOf(audit(svg), 'grayscale_ambiguous');
    expect(i).toMatchObject({ severity: 'soft', elementId: 'aux', relatedIds: ['train'] });
  });
  it('fires for two edge kinds that share a dash and a gray level', () => {
    const svg = doc(node('a', 40, 20, 100, 40) + node('b', 400, 20, 100, 40) + node('c', 40, 160, 100, 40) + node('d', 400, 160, 100, 40) + edge('e1', 'a', 'b', 'M 140.8 40 L 399.4 40', { color: '#627D98', dash: '5 3' }) + edge('e2', 'c', 'd', 'M 140.8 180 L 399.4 180', { color: '#D8623F', dash: '5 3' }));
    expect(issuesOf(audit(svg), 'grayscale_ambiguous')[0]).toMatchObject({ elementId: 'e1', relatedIds: ['e2'] });
  });
  it('fires for legend entries that collapse to one gray', () => {
    const svg = doc(node('a', 40, 60, 140, 60, PRIMARY) + legend([{ fill: '#DBF0EF', stroke: '#2C8C8C', label: 'Geometry' }, { fill: '#FAE7DE', stroke: '#D8623F', label: 'Verification' }]), 600, 240);
    const legendGray = issuesOf(audit(svg), 'grayscale_ambiguous').find((i) => i.elementId === 'legend');
    expect(legendGray?.message).toMatch(/"Geometry" \/ "Verification"/);
  });
  it('accepts roles that also differ in lightness', () => {
    const svg = doc(node('enc', 40, 60, 140, 60, PRIMARY) + node('dec', 400, 60, 140, 60, TRAINABLE));
    expect(codes(audit(svg))).not.toContain('grayscale_ambiguous');
  });
  it('does not fire on a clean figure', () => expect(codes(clean())).not.toContain('grayscale_ambiguous'));

  it("measures lightness as the palettes do: no built-in palette's laddered roles collapse", () => {
    // The four laddered roles drawn as outlines on white (frameless graphics, cards without a
    // tint), as filled cards and as legend swatches. showlab's coral and green outlines are 8.2 L*
    // apart, its blue and slate 9.2: apart in print, though their Rec. 709 luma differs by only
    // 10-11 levels of 255
    const CORE = ['primary', 'trainable', 'frozen', 'aux'] as const;
    for (const [name, p] of Object.entries(PALETTES)) {
      const outlines = CORE.map((r, k) => node(`o_${r}`, 20 + 145 * k, 20, 130, 50, { fill: '#FFFFFF', stroke: p.roles[r].stroke })).join('');
      const cards = CORE.map((r, k) => node(`c_${r}`, 20 + 145 * k, 110, 130, 50, { fill: p.roles[r].fill, stroke: p.roles[r].stroke })).join('');
      const swatches = legend(CORE.map((r) => ({ fill: p.roles[r].fill, stroke: p.roles[r].stroke, label: r })));
      const gray = issuesOf(audit(doc(outlines + cards + swatches, 600, 240)), 'grayscale_ambiguous');
      expect(gray.map((i) => i.message), name).toEqual([]);
    }
    // Two outlines closer than the outline step still collapse
    const close = doc(node('a', 40, 60, 140, 60, { fill: '#FFFFFF', stroke: '#D95B5B' }) + node('b', 400, 60, 140, 60, { fill: '#FFFFFF', stroke: '#C2662F' }));
    expect(issuesOf(audit(close), 'grayscale_ambiguous')).toHaveLength(1);
  });
});

describe('audit: ink_annotation_mismatch', () => {
  it('fires when the declared ink box covers blank space', () => {
    const chips = [0, 1, 2].map((k) => `<rect x="${310 + k * 22}" y="110" width="18" height="22" rx="4" fill="#E8EFF7" stroke="#3B4E8C" stroke-width="1.35"/>`).join('');
    const g = frameless('ts', [300, 40, 128, 108], chips).replace('data-a2f-id="ts"', 'data-a2f-id="ts" data-a2f-ink="300 40 128 108"');
    const [i] = issuesOf(audit(doc(g)), 'ink_annotation_mismatch');
    expect(i).toMatchObject({ severity: 'soft', elementId: 'ts' });
    const ok = frameless('ts', [300, 40, 128, 108], chips).replace('data-a2f-id="ts"', 'data-a2f-id="ts" data-a2f-ink="309.3 109.3 63.4 23.4"');
    expect(codes(audit(doc(ok)))).not.toContain('ink_annotation_mismatch');
  });
  it('does not fire on a clean figure', () => expect(codes(clean())).not.toContain('ink_annotation_mismatch'));
});

describe('audit: whitespace, density and aspect', () => {
  it('unbalanced_whitespace: an image card floating beside a tall panel', () => {
    const card = node('protein', 20, 180, 160, 120, { kind: 'asset', label: 'Pocket', labelY: 290 });
    const r = audit(doc(card + container('panel', 220, 20, 360, 440, 'Generator') + node('inner', 300, 200, 160, 60), 600, 480));
    expect(issuesOf(r, 'unbalanced_whitespace')[0]).toMatchObject({ severity: 'soft', elementId: 'protein', relatedIds: ['panel'] });
  });

  it('screens the rendered pixels for sparse, scattered and tinted layouts', () => {
    const sparse = audit(doc(node('a', 10, 10, 60, 30) + node('b', 530, 200, 60, 30) + node('c', 270, 100, 60, 30)), { runDensityScreen: true });
    expect(codes(sparse)).toEqual(expect.arrayContaining(['low_occupancy', 'large_empty_region', 'unbalanced_whitespace']));
    expect(sparse.density!.blankCellFraction).toBeGreaterThan(0.38);
    const tinted = audit(doc('<rect x="0" y="0" width="600" height="240" fill="#E6ECF3"/>' + node('a', 12, 12, 576, 204)), { runDensityScreen: true });
    expect(codes(tinted)).toContain('tinted_background');
  });

  it('awkward_aspect_ratio: a square double-column figure', () => {
    expect(issuesOf(audit(doc(node('a', 40, 40, 300, 300), 400, 400)), 'awkward_aspect_ratio')[0]).toMatchObject({ severity: 'soft', elementId: 'figure' });
  });

  it('does not fire on a dense clean figure', () => {
    const r = audit(denseGrid(), { runDensityScreen: true });
    expect(r.issues).toEqual([]);
  });
});

describe('audit: ink colour and weight (paper-figure conventions)', () => {
  const row = (opts: { bold?: boolean; color?: string; textFill?: string }) => {
    let body = '';
    // six stages in a row, 100 wide with 30 between them
    for (let c = 0; c < 6; c++) {
      const label = opts.textFill
        ? node(`n${c}`, 20 + c * 130, 60, 100, 50, { label: '', extra: `<text x="${70 + c * 130}" y="90" font-family="${FONT}" font-size="16" fill="${opts.textFill}" text-anchor="middle">Stage ${c}</text>` })
        : node(`n${c}`, 20 + c * 130, 60, 100, 50, { label: `Stage ${c}`, bold: opts.bold });
      body += label;
    }
    for (let c = 0; c < 5; c++) body += edge(`e${c}`, `n${c}`, `n${c + 1}`, `M ${120.8 + c * 130} 85 L ${149.4 + c * 130} 85`, { color: opts.color });
    return doc(body, 820, 180);
  };

  it('gray_ink: gray plain arrows', () => {
    const [i] = issuesOf(audit(row({ bold: false, color: '#627D98' })), 'gray_ink');
    expect(i).toMatchObject({ severity: 'soft', elementId: 'figure' });
    expect(i.message).toMatch(/arrows are gray \(#627D98\)/);
  });

  it('gray_ink: no text darker than gray', () => {
    const msgs = issuesOf(audit(row({ textFill: '#6B7280' })), 'gray_ink').map((i) => i.message);
    expect(msgs.some((m) => /darkest text in the figure is gray \(#6B7280, "Stage/.test(m))).toBe(true);
  });

  it('gray_ink: black or coloured arrows and black text pass', () => {
    expect(codes(audit(row({ bold: false })))).not.toContain('gray_ink');
    expect(codes(audit(row({ bold: false, color: '#0F4D92' })))).not.toContain('gray_ink');
  });

  it('bold_overuse: every label bold, and not when labels are regular', () => {
    const [i] = issuesOf(audit(row({ bold: true })), 'bold_overuse');
    expect(i).toMatchObject({ severity: 'soft', elementId: 'figure' });
    expect(codes(audit(row({ bold: false })))).not.toContain('bold_overuse');
  });
});
