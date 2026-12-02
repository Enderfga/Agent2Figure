import { describe, expect, it } from 'vitest';
import { auditSvg } from '../src/audit/svg-audit.js';
import { parseXml } from '../src/audit/svg-dom.js';
import { compileFigureSpec } from '../src/index.js';
import { audit, cleanPipeline, codes, doc, FONT, issuesOf, node } from './audit-fixtures.js';

describe('audit: input that is not a figure fails clearly', () => {
  it('rejects text, HTML, binary and truncated files as not_svg', () => {
    const png = String.fromCharCode(0x89) + 'PNG\r\n\x1a\n\0\0\0\rIHDR';
    for (const input of ['hello\n', '', '<html><body><p>x</p></body></html>', png, '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><g>']) {
      const r = auditSvg(input);
      expect(r.passedHard).toBe(false);
      expect(codes(r)).toEqual(['not_svg']);
      expect(r.issues[0].elementId).toBe('figure');
    }
  });

  it('reports a root <svg> without a usable size as invalid_canvas', () => {
    for (const input of ['<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 0 10"/>', '<svg xmlns="http://www.w3.org/2000/svg"><rect width="5" height="5"/></svg>']) {
      const r = auditSvg(input);
      expect(r.passedHard).toBe(false);
      expect(codes(r)).toEqual(['invalid_canvas']);
    }
  });

  it('reports an SVG that draws nothing visible as nothing_to_audit', () => {
    for (const body of [
      '',
      '<rect x="5" y="5" width="50" height="50" fill="none" stroke="none"/>',
      '<g display="none"><rect x="5" y="5" width="50" height="50"/></g>',
      '<text x="10" y="20" opacity="0">hidden</text><text x="10" y="40" fill="none">unpainted</text>',
    ]) {
      const r = audit(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 200">${body}</svg>`);
      expect(r.passedHard).toBe(false);
      expect(codes(r, 'hard')).toEqual(['nothing_to_audit']);
    }
  });

  it('does not fire input checks on a clean figure', () => {
    const r = audit(cleanPipeline());
    expect(codes(r).filter((c) => ['not_svg', 'invalid_canvas', 'nothing_to_audit'].includes(c))).toEqual([]);
    expect(r.mode).toBe('a2f');
  });
});

describe('audit: a clean figure has no issue at all', () => {
  it('passes the hand-built pipeline with zero issues', () => {
    const r = audit(cleanPipeline());
    expect(r.issues).toEqual([]);
    expect(r.passedHard).toBe(true);
    expect(r.counts).toMatchObject({ shapes: 3, containers: 1, connectors: 2 });
  });

  it('finds no hard issue in a simple compiled figure', () => {
    const res = compileFigureSpec({
      version: '1.0',
      meta: { claim: 'simple pipeline', targetWidthMm: 120 },
      root: {
        id: 'root',
        kind: 'row',
        children: [
          { id: 'enc', kind: 'module', label: 'Encoder', role: 'primary' },
          { id: 'lat', kind: 'module', label: 'Latent', role: 'aux' },
          { id: 'dec', kind: 'module', label: 'Decoder', role: 'trainable' },
        ],
      },
      edges: [
        { id: 'e1', from: 'enc', to: 'lat', kind: 'flow' },
        { id: 'e2', from: 'lat', to: 'dec', kind: 'flow' },
      ],
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const r = auditSvg(res.svg, { targetWidthMm: 120 });
    expect(r.issues.filter((i) => i.severity === 'hard')).toEqual([]);
    expect(r.counts.connectors).toBe(2);
  });
});

describe('audit: print scale', () => {
  const sized = (rootAttrs: string, body: string) =>
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 600 240" ${rootAttrs}>${node('a', 40, 40, 200, 80, { label: 'Encoder' })}${body}</svg>`;

  it("uses the root element's physical width when no width is given", () => {
    const r = auditSvg(sized('width="84mm" height="33.6mm"', ''));
    expect(r.print).toEqual({ widthMm: 84, source: 'svg' });
    // 16px label on a 600-unit canvas printed 84 mm wide
    expect(r.metrics.minEffectiveFontPt).toBeCloseTo(16 * (84 / 600) * (72 / 25.4), 1);
  });

  it('accepts in, pt and cm root widths and the data-a2f-target-width-mm attribute', () => {
    expect(auditSvg(sized('width="4in" height="1.6in"', '')).print.widthMm).toBeCloseTo(101.6, 1);
    expect(auditSvg(sized('width="288pt" height="115pt"', '')).print.widthMm).toBeCloseTo(101.6, 1);
    expect(auditSvg(sized('width="12cm" height="4.8cm"', '')).print.widthMm).toBeCloseTo(120, 1);
    expect(auditSvg(sized('width="600" height="240" data-a2f-target-width-mm="150"', '')).print).toEqual({ widthMm: 150, source: 'svg' });
  });

  it('lets an explicit width override the root and falls back to 174 mm', () => {
    expect(auditSvg(sized('width="84mm" height="33.6mm"', ''), { targetWidthMm: 174 }).print).toEqual({ widthMm: 174, source: 'option' });
    expect(auditSvg(sized('width="600" height="240"', '')).print).toEqual({ widthMm: 174, source: 'default' });
  });

  it('measures sub/superscript tspans at their own size', () => {
    const body = `<text x="300" y="200" font-family="${FONT}" font-size="9" fill="#000">x<tspan baseline-shift="sub" font-size="0.72em">t</tspan></text>`;
    const r = auditSvg(sized('width="174mm" height="69.6mm"', body));
    const pt = 9 * 0.72 * (174 / 600) * (72 / 25.4);
    expect(r.metrics.minScriptFontPt).toBeCloseTo(pt, 1);
    expect(r.metrics.minEffectiveFontPt).toBeCloseTo(pt, 1);
  });

  it('holds scripts to the script floor, max(5pt, 0.7 × the minimum), not to the body minimum', () => {
    const script = (em: number) => `<text x="300" y="200" font-family="${FONT}" font-size="9" fill="#000">x<tspan baseline-shift="sub" font-size="${em}em">t</tspan></text>`;
    // a 7.4pt base with a 5.3pt subscript: what a typesetter prints at a 7pt minimum
    const ok = auditSvg(sized('width="174mm" height="69.6mm"', script(0.72)));
    expect(codes(ok)).not.toContain('small_font');
    // a 3.7pt subscript is below the 5pt floor
    const tiny = issuesOf(auditSvg(sized('width="174mm" height="69.6mm"', script(0.5))), 'small_font');
    expect(tiny).toHaveLength(1);
    expect(tiny[0]).toMatchObject({ elementId: 'figure', severity: 'hard' });
    expect(tiny[0].message).toMatch(/sub- or superscript .* prints at 3\.7pt .*at least 5\.0pt/);
    expect(tiny[0].patchHint).toMatch(/base text of "figure" is large enough/);
    // a higher minimum raises the floor: 0.7 × 8pt = 5.6pt
    const raised = issuesOf(auditSvg(sized('width="174mm" height="69.6mm"', script(0.72)), { minFontPt: 8 }), 'small_font');
    expect(raised.map((i) => i.message).join(' ')).toMatch(/at least 5\.6pt/);
  });

  it('holds a script set as its own text element (data-a2f-script) to the script floor', () => {
    // Agent2Figure sets a stacked subscript/superscript pair as separate <text> elements at absolute sizes
    const pair = (scriptPx: number) =>
      `<g class="a2f-rich"><text x="300" y="200" font-family="${FONT}" font-size="9" fill="#000">Q</text>` +
      `<text x="306" y="203" font-family="${FONT}" font-size="${scriptPx}" fill="#000" data-a2f-script="1">θ</text></g>`;
    // 6.4 px at 174 mm on a 600-unit canvas is 5.3pt: fine for a script, though below the 7pt body minimum
    const ok = auditSvg(sized('width="174mm" height="69.6mm"', pair(6.4)));
    expect(codes(ok)).not.toContain('small_font');
    expect(ok.metrics.minScriptFontPt).toBeCloseTo(6.4 * (174 / 600) * (72 / 25.4), 1);
    const tiny = issuesOf(auditSvg(sized('width="174mm" height="69.6mm"', pair(4.5))), 'small_font');
    expect(tiny[0]?.message).toMatch(/sub- or superscript/);
  });

  it('reads CSS font sizes (style attribute, font shorthand and <style> rules) and group transforms', () => {
    const css = (fontDecl: string, extra = '') =>
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 600 240" width="174mm" height="69.6mm">${extra}${node('a', 40, 40, 200, 80, { label: 'A', fontSize: 30 })}${fontDecl}</svg>`;
    const unit = (174 / 600) * (72 / 25.4);
    expect(auditSvg(css(`<text x="300" y="200" style="font-size: 7.8px; font-family: 'Carlito'">tick</text>`)).metrics.minEffectiveFontPt).toBeCloseTo(7.8 * unit, 1);
    expect(auditSvg(css(`<text x="300" y="200" style="font: italic 700 10px Carlito">tick</text>`)).metrics.minEffectiveFontPt).toBeCloseTo(10 * unit, 1);
    expect(auditSvg(css(`<text class="tick" x="300" y="200">tick</text>`, '<style>.tick { font-size: 12px; }</style>')).metrics.minEffectiveFontPt).toBeCloseTo(12 * unit, 1);
    expect(auditSvg(css(`<g transform="translate(300 200) scale(0.5)"><text x="0" y="0" font-size="20">tick</text></g>`)).metrics.minEffectiveFontPt).toBeCloseTo(10 * unit, 1);
    expect(auditSvg(css(`<g transform="matrix(2 0 0 2 0 0)"><text x="150" y="100" font-size="5">tick</text></g>`)).metrics.minEffectiveFontPt).toBeCloseTo(10 * unit, 1);
  });

  it('names the element whose text is too small and ranks the smallest first', () => {
    const svg = doc(node('big', 40, 40, 200, 80, { label: 'Readable', fontSize: 30 }) + node('tiny', 300, 40, 200, 80, { label: 'tiny', fontSize: 6 }));
    const r = audit(svg);
    const small = issuesOf(r, 'small_font');
    expect(small[0].elementId).toBe('tiny');
    expect(small.some((i) => i.elementId === 'big')).toBe(false);
  });
});

describe('audit: files that expand without bound', () => {
  const svgOf = (body: string, prolog = '') => `${prolog}<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 100">${body}</svg>`;

  it('draws a <use> of its own ancestor once instead of expanding it forever', () => {
    // each copy of "a" holds two more copies of "a": unbounded without a cycle guard
    const r = auditSvg(svgOf('<g id="a"><rect width="50" height="40" fill="#48A"/><use href="#a" x="1"/><use href="#a" y="1"/></g>'));
    expect(codes(r)).not.toContain('scene_too_complex');
    expect(r.counts.shapes).toBe(1);
  });

  it('stops a reference cycle through several elements (a uses b, b uses a)', () => {
    const r = auditSvg(
      svgOf('<g id="a"><rect width="50" height="40" fill="#48A"/><use href="#b"/></g><g id="b"><circle cx="150" cy="50" r="20" fill="#A84"/><use href="#a" x="2"/><use href="#a" y="2"/></g>'),
    );
    expect(codes(r)).not.toContain('scene_too_complex');
    expect(r.passedHard).toBe(true);
  });

  it('stops a reference cycle through <symbol> elements', () => {
    const r = auditSvg(
      svgOf(
        '<symbol id="a"><rect width="50" height="40" fill="#48A"/><use href="#b"/><use href="#b" x="1"/></symbol>' +
          '<symbol id="b"><circle cx="150" cy="50" r="20" fill="#A84"/><use href="#a"/><use href="#a" y="1"/></symbol><use href="#a"/>',
      ),
    );
    expect(codes(r)).not.toContain('scene_too_complex');
  });

  it('refuses a scene that <use> references multiply past the limit, as scene_too_complex', () => {
    // 2^24 copies of one rect from 24 groups that each use the previous one twice
    let defs = '<g id="l0"><rect width="5" height="5"/></g>';
    for (let i = 1; i <= 24; i++) defs += `<g id="l${i}"><use href="#l${i - 1}"/><use href="#l${i - 1}" x="1"/></g>`;
    const r = auditSvg(svgOf(`<defs>${defs}</defs><use href="#l24"/>`));
    expect(r.passedHard).toBe(false);
    expect(codes(r)).toEqual(['scene_too_complex']);
    expect(r.issues[0]).toMatchObject({ severity: 'hard', elementId: 'figure' });
    expect(r.issues[0].message).toMatch(/<use> references/);
  });

  // "a" stands for 60 characters, each further entity for `fan` copies of the one before
  const laughs = (levels: number, fan: number) => {
    let decl = `<!ENTITY e0 "${'x'.repeat(60)}">`;
    for (let i = 1; i <= levels; i++) decl += `<!ENTITY e${i} "${`&e${i - 1};`.repeat(fan)}">`;
    return svgOf(`<text x="10" y="20" font-size="10">&e${levels};</text>`, `<?xml version="1.0"?><!DOCTYPE svg [${decl}]>`);
  };

  it('refuses entity declarations that expand past the budget, without throwing', () => {
    const svg = laughs(4, 100); // 6 000 000 000 characters
    const parsed = parseXml(svg);
    expect(parsed.root).toBeNull();
    expect(parsed.tooLarge).toBe(true);
    expect(parsed.error).toMatch(/expand to more than 1,000,000 characters/);
    const r = auditSvg(svg);
    expect(codes(r)).toEqual(['scene_too_complex']);
    expect(r.issues[0].message).toMatch(/<!ENTITY>/);
  });

  it('expands entities within the budget and measures the long text they make quickly', () => {
    const svg = laughs(2, 31); // 57 660 characters with no space: one long word
    const t0 = Date.now();
    const r = auditSvg(svg);
    expect(Date.now() - t0).toBeLessThan(4000);
    expect(codes(r)).not.toContain('scene_too_complex');
    expect(r.counts.texts).toBe(1);
    // the text leaves the 200-unit canvas
    expect(codes(r)).toContain('text_overflow');
  });

  it('still reads ordinary entity declarations (Illustrator namespace entities)', () => {
    const r = auditSvg(
      svgOf('<rect x="10" y="10" width="80" height="50" fill="&fill;"/>', '<?xml version="1.0"?><!DOCTYPE svg [<!ENTITY fill "#3366AA">]>'),
    );
    expect(r.passedHard).toBe(true);
    expect(r.counts.shapes).toBe(1);
  });
});
