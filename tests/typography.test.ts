import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import opentype from 'opentype.js';
import { describe, expect, it } from 'vitest';
import {
  FONT_DIR,
  applyThemeConfigToRawSpec,
  FONT_PROFILE_IDS,
  auditSvg,
  compileFigureSpec,
  findUnsupportedGlyphs,
  fontFaces,
  fontManifest,
  layoutRichLine,
  measureTextWidth,
  normalizeText,
  parseRich,
  renderSvgToPng,
  splitByFace,
  splitWords,
  withTypesetting,
  wrapText,
} from '../src/index.js';
import { EDGE_CLEARANCE, edgeLabelBox } from '../src/compiler/edge-geometry.js';
import { operatorWords } from '../src/compiler/primitives/equation.js';
import { LABEL_BOLD } from '../src/compiler/primitives/shared.js';

const ROOT = path.resolve(import.meta.dirname, '..');

function spec(meta: Record<string, unknown>, root: unknown, edges: unknown[] = []): unknown {
  return { version: '1.0', meta: { claim: 'typography test', ...meta }, root, edges };
}

function compileOk(raw: unknown) {
  const r = compileFigureSpec(raw);
  if (!r.ok) throw new Error(r.validation.errors.join('; '));
  return r;
}

/** Text content (tags stripped) of every <text> element. */
function texts(svg: string): string[] {
  return [...svg.matchAll(/<text\b[^>]*>([\s\S]*?)<\/text>/g)].map((m) => m[1].replace(/<[^>]+>/g, ''));
}

describe('font registry', () => {
  it('assets/fonts/fonts.json is the registry (npm run fonts:manifest)', () => {
    const onDisk = JSON.parse(fs.readFileSync(path.join(ROOT, 'assets/fonts/fonts.json'), 'utf-8'));
    expect(onDisk).toEqual(fontManifest());
  });

  it('ships every face as a TrueType (glyf) font, never CFF', () => {
    for (const f of fontFaces()) {
      const buf = fs.readFileSync(path.join(FONT_DIR, f.file));
      const tag = buf.subarray(0, 4).toString('latin1');
      expect(tag, f.file).not.toBe('OTTO');
      expect(buf.readUInt32BE(0) === 0x00010000 || tag === 'true', f.file).toBe(true);
    }
  });

  it('meta.font selects the face for measuring, the SVG and the root attribute', () => {
    const leaf = { id: 'a', kind: 'module', label: 'Variational Encoder' };
    const carlito = compileOk(spec({}, leaf));
    const times = compileOk(spec({ font: 'times' }, leaf));
    expect(carlito.svg).toContain('data-a2f-font="carlito"');
    expect(times.svg).toContain('data-a2f-font="times"');
    expect(times.svg).toContain(`font-family="'Liberation Serif', 'A2F Symbols', serif"`);
    expect(times.svg).not.toContain('Carlito');
    expect(measureTextWidth('Variational Encoder', 20, { font: 'times' })).not.toBe(measureTextWidth('Variational Encoder', 20));
    // The active profile follows the compile; measuring outside it is back on the default.
    expect(withTypesetting({ profile: 'helvetica' }, () => measureTextWidth('Wide', 20))).toBe(
      measureTextWidth('Wide', 20, { font: 'helvetica' }),
    );
    expect(renderSvgToPng(times.svg, { scale: 1 }).length).toBeGreaterThan(1000);
  });

  it('takes the paper-wide font from a2f.config.json unless the figure sets one', () => {
    const raw = spec({}, { id: 'a', kind: 'module', label: 'A' }) as Record<string, unknown>;
    expect((applyThemeConfigToRawSpec(raw, { font: 'times' }).meta as { font?: string }).font).toBe('times');
    const own = spec({ font: 'helvetica' }, { id: 'a', kind: 'module', label: 'A' }) as Record<string, unknown>;
    expect((applyThemeConfigToRawSpec(own, { font: 'times' }).meta as { font?: string }).font).toBe('helvetica');
  });

  it.skipIf(spawnSync('python3', ['--version']).status !== 0)('PPTX font policy: portable maps bundled fonts to Office twins, first keeps the family', () => {
    const pick = (stack: string, policy: string) =>
      execFileSync('python3', ['-c', 'import sys; sys.path.insert(0, sys.argv[1]); import export_pptx; print(export_pptx.pick_font(sys.argv[2], sys.argv[3]))', path.join(ROOT, 'extras'), stack, policy], {
        encoding: 'utf-8',
      }).trim();
    expect(pick("'Carlito', 'A2F Symbols', sans-serif", 'portable')).toBe('Calibri');
    expect(pick("'Liberation Serif', 'A2F Symbols', serif", 'portable')).toBe('Times New Roman');
    expect(pick("'Carlito', 'A2F Symbols', sans-serif", 'first')).toBe('Carlito');
    expect(pick("'Liberation Serif', 'A2F Symbols', serif", 'first')).toBe('Liberation Serif');
    expect(pick('sans-serif', 'first')).toBe('Arial');
  });

  it('rejects an unknown font profile', () => {
    const r = compileFigureSpec(spec({ font: 'comic' }, { id: 'a', kind: 'module', label: 'A' }));
    expect(r.ok).toBe(false);
  });

  it('draws math symbols from the bundled symbol font in every profile', () => {
    const symbols = '∇ ∈ ℝ ∥ → ≤ ≥ ± ⊕ ⊗ ⊙ ⟨ ⟩ ∀ ∃ ⇒ ∅ ≈ ∑';
    for (const id of FONT_PROFILE_IDS) {
      expect(findUnsupportedGlyphs(symbols, { font: id }), id).toEqual([]);
      expect(findUnsupportedGlyphs(symbols, { font: id, bold: true }), id).toEqual([]);
    }
    expect(findUnsupportedGlyphs('𝒩 中')).toEqual(['𝒩', '中']);
    const r = compileOk(spec({}, { id: 'a', kind: 'module', label: 'Gradient ∇ over ℝ' }));
    expect(r.svg).toContain(`<tspan font-family="'A2F Symbols'">∇</tspan>`);
    expect(r.svg).toContain(`<tspan font-family="'A2F Symbols'">ℝ</tspan>`);
  });

  it('covers step markers, fractions and currency in every profile, and audits glyphs in the figure profile', () => {
    for (const id of FONT_PROFILE_IDS) expect(findUnsupportedGlyphs('① ② ⑩ ⅕ ₹', { font: id }), id).toEqual([]);
    // Carlito has the circled numbers past ten; the Liberation profiles and the symbol font do not.
    expect(findUnsupportedGlyphs('⑬', { font: 'carlito' })).toEqual([]);
    expect(findUnsupportedGlyphs('⑬', { font: 'times' })).toEqual(['⑬']);
    const times = compileOk(spec({ font: 'times' }, { id: 'a', kind: 'module', label: '① Encode', sublabel: 'step ⑬' }));
    // The audit checks each run against the face the figure's profile draws it in (Liberation Serif)
    const missing = auditSvg(times.svg).issues.find((i) => i.code === 'missing_glyph');
    expect(missing?.severity).toBe('hard');
    expect(missing?.message).toMatch(/uses \[⑬\], which Liberation Serif/);
    expect(times.validation.warnings.some((w) => w.includes("'times' font profile has ⑬ (U+246C)"))).toBe(true);
    const carlito = compileOk(spec({}, { id: 'a', kind: 'module', label: '① Encode', sublabel: 'step ⑬' }));
    expect(auditSvg(carlito.svg).issues.some((i) => i.code === 'missing_glyph')).toBe(false);
    expect(carlito.validation.warnings.some((w) => w.includes('No bundled font'))).toBe(false);
  });

  it('typesets accented letters the body face cannot draw whole, never splitting a letter between fonts', () => {
    const c = compileOk(spec({}, { id: 'a', kind: 'module', label: 'Velocity v⃗ and x̃' }));
    expect(c.svg).toContain('data-a2f-tex="\\vec{v}"');
    expect(c.svg).toContain('data-a2f-tex="\\tilde{x}"');
    for (const t of texts(c.svg)) expect(t).not.toMatch(/\p{M}/u);
    expect(findUnsupportedGlyphs('v⃗ x̃ ẑ')).toEqual([]);
    // Liberation Serif has the combining tilde, so x̃ stays text in one font; v⃗ still needs TeX.
    const t = compileOk(spec({ font: 'times' }, { id: 'a', kind: 'module', label: 'Velocity v⃗ and x̃' }));
    expect(t.svg).toContain('data-a2f-tex="\\vec{v}"');
    expect(t.svg).not.toContain('\\tilde{x}');
    expect(texts(t.svg).join(' ')).toContain('x̃');
    // A mark TeX has no accent for stays with its letter and is reported when that face lacks it.
    expect(splitByFace('aq\u0330b', { font: 'carlito' })).toEqual([{ text: 'aq\u0330b', symbol: false, missing: ['\u0330'] }]);
    expect(findUnsupportedGlyphs('q\u0330')).toEqual(['\u0330']);
    // Breaking a long word never separates a letter from its accent.
    const lines = wrapText('x̃'.repeat(40), 60, 20);
    expect(lines.length).toBeGreaterThan(1);
    for (const l of lines) expect(l).not.toMatch(/^\p{M}/u);
  });

  it('measures each run in the face that draws it, with no safety margin', () => {
    const font = opentype.loadSync(path.join(FONT_DIR, 'Carlito-Regular.ttf'));
    const scale = 20 / font.unitsPerEm;
    const glyphs = font.stringToGlyphs('Interleaved Tokens');
    let w = 0;
    for (let i = 0; i < glyphs.length; i++) {
      w += glyphs[i].advanceWidth! * scale;
      if (i + 1 < glyphs.length) w += font.getKerningValue(glyphs[i], glyphs[i + 1]) * scale;
    }
    expect(measureTextWidth('Interleaved Tokens', 20)).toBeCloseTo(Math.ceil(w * 10) / 10, 5);
    // Italic is measured with the italic face.
    const italic = opentype.loadSync(path.join(FONT_DIR, 'Carlito-Italic.ttf'));
    const iw = italic.stringToGlyphs('Wave').reduce((acc, g) => acc + g.advanceWidth! * (20 / italic.unitsPerEm), 0);
    const ig = italic.stringToGlyphs('Wave');
    let kern = 0;
    for (let i = 0; i + 1 < ig.length; i++) kern += italic.getKerningValue(ig[i], ig[i + 1]) * (20 / italic.unitsPerEm);
    expect(measureTextWidth('Wave', 20, { italic: true })).toBeCloseTo(Math.ceil((iw + kern) * 10) / 10, 5);
  });
});

describe('rich text', () => {
  it('parses nested and stacked scripts with matched braces', () => {
    expect(parseRich('x_{t_{k}}')).toEqual([
      { kind: 'text', text: 'x', path: [] },
      { kind: 'text', text: 't', path: ['sub'] },
      { kind: 'text', text: 'k', path: ['sub', 'sub'] },
    ]);
    expect(parseRich('x_{i}^{2}')).toEqual([
      { kind: 'text', text: 'x', path: [] },
      { kind: 'stack', sub: 'i', sup: '2', path: [] },
    ]);
    expect(parseRich('broken_{t')).toEqual([{ kind: 'text', text: 'broken_{t', path: [] }]);
  });

  it('opens inline math only on TeX-style dollars', () => {
    expect(parseRich('field $u_\\theta(z_t)$ here')).toEqual([
      { kind: 'text', text: 'field ', path: [] },
      { kind: 'math', tex: 'u_\\theta(z_t)' },
      { kind: 'text', text: ' here', path: [] },
    ]);
    expect(parseRich('costs $5 vs $10')).toEqual([{ kind: 'text', text: 'costs $5 vs $10', path: [] }]);
    expect(parseRich('price \\$3')).toEqual([{ kind: 'text', text: 'price $3', path: [] }]);
  });

  it('spells out presentation-form ligatures pasted from PDFs', () => {
    expect(normalizeText('eﬃcient ﬁt ﬂow')).toBe('efficient fit flow');
    expect(findUnsupportedGlyphs('ﬃ ﬀ', { font: 'times' })).toEqual([]);
  });

  it('normalizes dashes, ranges, minus signs and multiplication spacing', () => {
    expect(normalizeText('1-4 NFE')).toBe('1–4 NFE');
    expect(normalizeText('pages 10--12, see---here')).toBe('pages 10–12, see—here');
    expect(normalizeText('x86-64 on 2026-12-01, 1-to-4')).toBe('x86-64 on 2026-12-01, 1-to-4');
    expect(normalizeText('range (-1, 1), = -0.5')).toBe('range (−1, 1), = −0.5');
    expect(normalizeText('t×h×w×d and T × H')).toBe('t × h × w × d and T × H');
    expect(normalizeText('×L blocks · ×N')).toBe('×L blocks · ×N');
    expect(normalizeText('Encoder - Decoder')).toBe('Encoder - Decoder');
  });

  it('never breaks math or scripts across lines, and breaks over-long words', () => {
    expect(splitWords('loss $\\|x - y\\|^2$ and x_{a b}')).toEqual(['loss', '$\\|x - y\\|^2$', 'and', 'x_{a b}']);
    const lines = wrapText('Field $u_\\theta(z_t, r, t)$ estimator', 60, 17, { bold: true });
    expect(lines).toContain('$u_\\theta(z_t, r, t)$');
    const long = wrapText('Supercalifragilisticexpialidocious_UnbreakableIdentifierToken', 160, 17, { bold: true });
    expect(long.length).toBeGreaterThan(1);
    for (const l of long) expect(measureTextWidth(l, 17, { bold: true })).toBeLessThanOrEqual(160);
    expect(long.join('').replace(/-/g, '')).toBe('Supercalifragilisticexpialidocious_UnbreakableIdentifierToken');
    const cut = wrapText('one two three four five six', 40, 17, { maxLines: 2 });
    expect(cut).toHaveLength(2);
    expect(cut[1].endsWith('…')).toBe(true);
  });

  it('measures scripts at script size', () => {
    expect(measureTextWidth('x_{tgt}', 20)).toBeLessThan(measureTextWidth('xtgt', 20) - 3);
    expect(measureTextWidth('x_{i}^{2}', 20)).toBeLessThan(measureTextWidth('x_{i}2', 20));
  });

  it('emits scripts with absolute sizes and baseline offsets, never keyword baseline-shift', () => {
    const r = compileOk(spec({}, { id: 'a', kind: 'module', label: 'Latent z_{t_{k}}', sublabel: 'step S_{k+1}' }));
    expect(r.svg).not.toMatch(/baseline-shift="(sub|super)"/);
    expect(r.svg).not.toContain('font-size="0.72em"');
    const tspans = [...r.svg.matchAll(/<tspan font-size="([\d.]+)" baseline-shift="(-?[\d.]+)" data-a2f-script="1">/g)];
    expect(tspans.length).toBe(3);
    for (const t of tspans) expect(Number(t[2])).toBeLessThan(0);
    // Nested script: smaller and lower than its parent script.
    const [t1, t2] = tspans;
    expect(Number(t2[1])).toBeLessThan(Number(t1[1]));
    expect(Number(t2[2])).toBeLessThan(Number(t1[2]));
    for (const t of texts(r.svg)) expect(t).not.toMatch(/[_^]\{/);
  });
});

describe('TeX math', () => {
  it('typesets inline $…$ as an outlined a2f-math group with its TeX source', () => {
    const r = compileOk(spec({}, { id: 'a', kind: 'module', label: 'Velocity $u_\\theta(z_t)$', sublabel: 'loss $\\mathcal{L}$' }));
    const groups = [...r.svg.matchAll(/<g class="a2f-math" data-a2f-tex="([^"]*)" data-a2f-bbox="([^"]*)" role="img" aria-label="[^"]*"[^>]*><title>[^<]*<\/title>/g)];
    expect(groups.map((g) => g[1])).toEqual(['u_\\theta(z_t)', '\\mathcal{L}']);
    for (const g of groups) {
      const [x, y, w, h] = g[2].split(' ').map(Number);
      const node = r.layout.nodes.get('a')!.rect;
      expect(x).toBeGreaterThanOrEqual(node.x);
      expect(y).toBeGreaterThanOrEqual(node.y);
      expect(x + w).toBeLessThanOrEqual(node.x + node.w);
      expect(y + h).toBeLessThanOrEqual(node.y + node.h);
    }
    for (const t of texts(r.svg)) expect(t).not.toMatch(/\$|\\[A-Za-z]/);
    expect(r.svg).toMatch(/<g class="a2f-math"[\s\S]*?<path /);
    expect(r.validation.warnings.filter((w) => w.includes('TeX'))).toEqual([]);
  });

  it('sets equation lines as display TeX in regular weight', () => {
    const r = compileOk(
      spec({}, { id: 'eq', kind: 'equation', title: 'Objective', lines: ['\\mathcal{L} = \\mathbb{E}\\left[\\frac{1}{2}\\|v_\\theta - u\\|^2\\right]', 'u = x_{1} - x_{0}'] }),
    );
    const texs = [...r.svg.matchAll(/class="a2f-math" data-a2f-tex="([^"]*)"/g)].map((m) => m[1]);
    expect(texs).toHaveLength(2);
    expect(r.svg).not.toMatch(/font-style="italic" font-weight="600"/);
    expect(texts(r.svg)).toEqual(['Objective']);
  });

  it('keeps scripts inside a formula at or above the 5 pt script floor, nested ones included', () => {
    const r = compileOk(spec({}, { id: 'a', kind: 'module', label: 'target $Q_{\\theta^{-}}(s, a)$' }));
    const audit = auditSvg(r.svg);
    // TeX would set the nested superscript at half the base (4 pt at 8 pt); the floor raises it
    expect(audit.metrics.minScriptFontPt).toBeGreaterThanOrEqual(4.95);
    expect(audit.issues.filter((i) => i.code === 'small_font')).toEqual([]);
  });

  it('sets operator names of a plain-style equation line upright, and leaves TeX-style lines as written', () => {
    expect(operatorWords("y = r + γ max_{a'} Q(s', a')")).toBe("y = r + γ \\operatorname*{max}_{a'} Q(s', a')");
    expect(operatorWords('L = ||u - sg(u_{tgt})||^{2} + log p')).toBe('L = ||u - \\operatorname{sg}(u_{tgt})||^{2} + \\operatorname{log} p');
    // a word that only contains an operator name, and a line that already uses TeX commands, stay as written
    expect(operatorWords('maximum = admin')).toBe('maximum = admin');
    expect(operatorWords('\\max_a Q - sg')).toBe('\\max_a Q - sg');
    const r = compileOk(spec({}, { id: 'eq', kind: 'equation', lines: ["y = r + γ max_{a'} Q(s', a')"] }));
    // the source stays the formula's accessible name
    expect(r.svg).toContain(`data-a2f-tex="y = r + γ max_{a&#39;} Q(s&#39;, a&#39;)"`);
  });

  it('reports TeX errors and draws the source as text', () => {
    const r = compileOk(spec({}, { id: 'a', kind: 'module', label: 'bad $\\frac{1}{$ math' }));
    expect(r.validation.warnings.some((w) => w.startsWith('root.label [module "a"]: TeX error in $\\frac{1}{$'))).toBe(true);
  });

  it('measures a TeX error as the source text it draws, so the text stays inside its node', () => {
    const label = 'Loss $\\foo{x} + \\undefinedmacro{y}$ end';
    const line = layoutRichLine(label, 20);
    expect(line.hasMath).toBe(false);
    expect(line.width).toBeCloseTo(layoutRichLine(label, 20, { literal: true }).width, 6);
    const r = compileOk(spec({ targetWidthMm: 84 }, { id: 'a', kind: 'module', label }));
    expect(r.svg).not.toContain('a2f-math');
    expect(texts(r.svg).join(' ')).toContain('$\\foo{x} + \\undefinedmacro{y}$');
    // Every drawn label line, measured as drawn, fits inside the module's frame
    const node = r.layout.nodes.get('a')!;
    const start = r.svg.indexOf('data-a2f-id="a"');
    const group = r.svg.slice(start, r.svg.indexOf('</g>', start));
    const lines = [...group.matchAll(/<text\b[^>]*font-size="([\d.]+)"[^>]*>([^<]*)<\/text>/g)];
    expect(lines.length).toBeGreaterThan(0);
    for (const [, size, text] of lines) {
      expect(measureTextWidth(text, parseFloat(size), { bold: LABEL_BOLD })).toBeLessThanOrEqual(node.rect.w - 16);
    }
  });

  it('sets an equation line TeX cannot typeset as its source text, centered inside the card', () => {
    const src = '\\frac{a}{b} = \\badcommand{c} + \\alsobad{d}';
    const r = compileOk(spec({}, { id: 'eq', kind: 'equation', title: 'Eq', lines: [src] }));
    const card = r.layout.nodes.get('eq')!.rect;
    expect(card.w).toBeGreaterThanOrEqual(layoutRichLine(src, r.layout.scale.baseFontPx, { literal: true }).width + 32);
    const t = r.svg.match(/<text x="([\d.]+)"[^>]*text-anchor="middle">([^<]*)<\/text>/)!;
    expect(t[2]).toBe(src);
    expect(Number(t[1])).toBeCloseTo(card.x + card.w / 2, 0);
    expect(r.validation.warnings.some((w) => w.startsWith('root.lines[0] [equation "eq"]: TeX error in \\frac{a}{b}'))).toBe(true);
  });

  it('reports typesetting warnings on every compile, cached layouts included', () => {
    const raw = spec(
      { font: 'times' },
      {
        id: 'r',
        kind: 'row',
        children: [
          { id: 'a', kind: 'module', label: 'Loss $\\foo{x}$ end' },
          { id: 'b', kind: 'equation', lines: ['\\badcommand{c}'] },
          { id: 'c', kind: 'module', label: 'step ⑬' },
        ],
      },
    );
    const first = compileOk(raw).validation.warnings;
    expect(first.filter((w) => w.includes(': TeX error'))).toHaveLength(2);
    expect(first.some((w) => w.includes("'times' font profile has ⑬"))).toBe(true);
    expect(compileOk(raw).validation.warnings).toEqual(first);
    expect(compileOk(raw).validation.warnings).toEqual(first);
    // Another figure with the same label reuses its layout and still reports it.
    const other = compileOk(spec({}, { id: 'a', kind: 'module', label: 'Loss $\\foo{x}$ end' })).validation.warnings;
    expect(other.some((w) => w.startsWith('root.label [module "a"]: TeX error in $\\foo{x}$'))).toBe(true);
  });

  it('measures math exactly: the node fits its formula', () => {
    const narrow = compileOk(spec({}, { id: 'a', kind: 'module', label: '$x$' }));
    const wide = compileOk(spec({}, { id: 'a', kind: 'module', label: '$\\sum_{i=1}^{N} w_i \\, \\phi(x_i) + \\lambda \\|\\theta\\|^2$' }));
    expect(wide.layout.nodes.get('a')!.rect.w).toBeGreaterThan(narrow.layout.nodes.get('a')!.rect.w + 100);
  });
});

describe('print scale', () => {
  const examples = fs
    .readdirSync(path.join(ROOT, 'examples'))
    .filter((f) => f.endsWith('.spec.json'))
    .map((f) => ({ name: f, raw: JSON.parse(fs.readFileSync(path.join(ROOT, 'examples', f), 'utf-8')) as Record<string, unknown> }))
    .filter((e) => 'root' in e.raw);

  it('gives the root <svg> its physical size and font profile', () => {
    const children = Array.from({ length: 14 }, (_, i) => ({ id: `n${i}`, kind: 'module', label: `Stage number ${i}` }));
    const r = compileOk(spec({ targetWidthMm: 120 }, { id: 'row', kind: 'row', children }));
    const root = r.svg.match(/<svg\b[^>]*>/)![0];
    // Content wider than 120 mm at the type scale: the canvas fills the target width.
    expect(r.layout.width).toBeGreaterThanOrEqual(120 * 7.5);
    expect(root).toContain('width="120mm"');
    expect(root).toContain('data-a2f-target-width-mm="120"');
    expect(root).toContain('data-a2f-font="carlito"');
    const h = Number(root.match(/height="([\d.]+)mm"/)![1]);
    expect(h).toBeCloseTo((120 * r.layout.height) / r.layout.width, 1);
  });

  for (const ex of examples) {
    it(`${ex.name} prints at >= 7 pt (scripts >= 5 pt) at its target width, on a discrete type scale`, () => {
      const r = compileOk(ex.raw);
      expect(r.layout.print.printScale).toBe(1);
      expect(r.layout.print.effectiveMinPt).toBeGreaterThanOrEqual(7);
      expect(r.layout.print.effectiveScriptPt).toBeGreaterThanOrEqual(5);
      const sizes = new Set<number>();
      for (const m of r.svg.matchAll(/<text\b([^>]*)>/g)) {
        if (/data-a2f-script|class="mono"|Mono/.test(m[1])) continue;
        sizes.add(Number(m[1].match(/font-size="([\d.]+)"/)![1]));
      }
      expect(sizes.size).toBeLessThanOrEqual(4);
      const weights = new Set([...r.svg.matchAll(/font-weight="(\d+)"/g)].map((m) => m[1]));
      for (const w of weights) expect(['400', '700']).toContain(w);
    });
  }

  it('reflows, then reports the true printed size when content cannot fit', () => {
    const children = Array.from({ length: 14 }, (_, i) => ({ id: `n${i}`, kind: 'module', label: `Stage number ${i}` }));
    const r = compileOk(spec({ targetWidthMm: 174 }, { id: 'row', kind: 'row', children }));
    expect(r.layout.print.printScale).toBeLessThan(1);
    expect(r.layout.print.effectiveMinPt).toBeLessThan(7);
    expect(r.layout.print.reflow.wrapScale).toBeLessThan(1);
    expect(r.validation.warnings.some((w) => w.includes('prints at') && w.includes('mm'))).toBe(true);
    // Fonts in px stay the type-scale tokens: only the print scale shrinks.
    const fit = compileOk(spec({}, { id: 'a', kind: 'module', label: 'Stage number 0' }));
    expect(r.layout.scale.subFontPx).toBeLessThanOrEqual(fit.layout.scale.subFontPx);
  });

  it('sizes a labeled gutter from the label at the type scale', () => {
    const label = 'gradient step through the gap';
    const r = compileOk(
      spec({}, { id: 'row', kind: 'row', children: [{ id: 'a', kind: 'module', label: 'A' }, { id: 'b', kind: 'module', label: 'B' }] }, [
        { id: 'e', from: 'a', to: 'b', label },
      ]),
    );
    const a = r.layout.nodes.get('a')!.rect;
    const b = r.layout.nodes.get('b')!.rect;
    // The label's box as router and emitter size it at the type scale (wrapped to two lines when long)
    const pill = edgeLabelBox(label, r.layout.scale).w;
    expect(b.x - (a.x + a.w)).toBeGreaterThanOrEqual(pill + 2 * EDGE_CLEARANCE);
    const pos = r.edges[0].labelPos!;
    expect(pos.x - pill / 2).toBeGreaterThanOrEqual(a.x + a.w);
    expect(pos.x + pill / 2).toBeLessThanOrEqual(b.x);
  });

  it('tightens gaps in reflow, but a gap a connector crosses only down to the room an arrow needs', () => {
    const children = Array.from({ length: 14 }, (_, i) => ({ id: `n${i}`, kind: 'module', label: `Stage number ${i}` }));
    const r = compileOk(spec({ targetWidthMm: 174 }, { id: 'row', kind: 'row', children }, [{ id: 'e', from: 'n0', to: 'n1' }]));
    expect(r.layout.print.reflow.gapScale).toBeLessThan(24 / 34);
    const gap = (i: number) => {
      const a = r.layout.nodes.get(`n${i}`)!.rect;
      return r.layout.nodes.get(`n${i + 1}`)!.rect.x - (a.x + a.w);
    };
    expect(gap(0)).toBeGreaterThanOrEqual(24);
    expect(gap(1)).toBeLessThan(24);
  });

  it('raises the type scale to constraints.minFontPt and follows venue tokens', () => {
    const base = compileOk(spec({}, { id: 'a', kind: 'module', label: 'A' }));
    const big = compileOk({ ...(spec({}, { id: 'a', kind: 'module', label: 'A' }) as object), constraints: { minFontPt: 10 } });
    expect(big.layout.print.tokensPt.small).toBe(10);
    expect(big.layout.scale.baseFontPx).toBeGreaterThan(base.layout.scale.baseFontPx);
    const nature = compileOk(spec({ venue: 'nature_1col', targetWidthMm: 89 }, { id: 'a', kind: 'module', label: 'A' }));
    expect(nature.layout.print.tokensPt).toEqual({ title: 7, label: 7, sublabel: 6, small: 6 });
  });
});
