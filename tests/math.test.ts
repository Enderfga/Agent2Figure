import { createRequire } from 'node:module';
import { PNG } from 'pngjs';
import { describe, expect, it } from 'vitest';
import { compileFigureSpec, normalizeText, parseRich, parseSourceText, renderSvgToPng, stripXmlIllegal, typesetMath } from '../src/index.js';
import { esc } from '../src/compiler/emit/text.js';
import { solveLayout } from '../src/compiler/layout.js';
import { routeEdgesDetailed } from '../src/compiler/router.js';
import { emitSvg } from '../src/compiler/svg-emit.js';
import { validateFigureSpec } from '../src/spec/validate.js';
import { MATHJAX_PACKAGE_MODULES, type MathEngine, createMathJaxEngine } from '../src/compiler/math.js';

function spec(root: unknown, meta: Record<string, unknown> = {}): unknown {
  return { version: '1.0', meta: { claim: 'math test', ...meta }, root, edges: [] };
}

function compileOk(raw: unknown, opts?: Parameters<typeof compileFigureSpec>[1]) {
  const r = compileFigureSpec(raw, opts);
  if (!r.ok) throw new Error(r.validation.errors.join('; '));
  return r;
}

/** A MathJax engine of its own (no typesetMath cache in between), loaded as Node loads it. */
function freshEngine(): MathEngine {
  const req = createRequire(import.meta.url);
  for (const mod of MATHJAX_PACKAGE_MODULES) req(mod);
  return createMathJaxEngine({
    mathjax: req('mathjax-full/js/mathjax.js').mathjax,
    TeX: req('mathjax-full/js/input/tex.js').TeX,
    SVG: req('mathjax-full/js/output/svg.js').SVG,
    liteAdaptor: req('mathjax-full/js/adaptors/liteAdaptor.js').liteAdaptor,
    RegisterHTMLHandler: req('mathjax-full/js/handlers/html.js').RegisterHTMLHandler,
  });
}

/** The body of `tex`, or the TeX error it raises. */
function typeset(eng: MathEngine, tex: string): string {
  try {
    return eng.typeset(tex, false).body;
  } catch (err) {
    return `error: ${(err as Error).message}`;
  }
}

describe('TeX definitions stay inside their formula', () => {
  const reference = freshEngine();
  const cases: Array<{ name: string; define: string; use: string }> = [
    { name: '\\def', define: '\\def\\foo{AAA}\\foo', use: '\\foo' },
    { name: '\\newcommand', define: '\\newcommand{\\R}{\\mathbb{R}}\\R', use: '\\R^n' },
    { name: '\\renewcommand', define: '\\renewcommand{\\alpha}{\\beta}x', use: '\\alpha_t' },
    { name: '\\let', define: '\\let\\gamma\\delta x', use: '\\gamma' },
    { name: '\\newenvironment', define: '\\newenvironment{qq}{[}{]}\\begin{qq}x\\end{qq}', use: '\\begin{qq}y\\end{qq}' },
    { name: '\\DeclareMathOperator', define: '\\DeclareMathOperator{\\Tr}{Tr}\\Tr x', use: '\\Tr y' },
    { name: '\\definecolor', define: '\\definecolor{mine}{rgb}{1,0,0}\\color{mine}{x}', use: '\\color{mine}{y}' },
    { name: '\\label', define: '\\label{eq}x', use: '\\label{eq}y' },
  ];
  for (const c of cases) {
    it(`a formula after ${c.name} is typeset as if it came first`, () => {
      const eng = freshEngine();
      typeset(eng, c.define);
      expect(typeset(eng, c.use)).toBe(typeset(reference, c.use));
    });
  }

  it('keeps definitions working within the formula that makes them', () => {
    const eng = freshEngine();
    expect(typeset(eng, '\\newcommand{\\R}{\\mathbb{R}}\\R')).toBe(typeset(eng, '\\mathbb{R}'));
    expect(typeset(eng, '\\definecolor{mine}{rgb}{1,0,0}\\color{mine}{x}')).toContain('fill="#ff0000"');
  });

  it('puts the definitions back when a formula fails after making them', () => {
    const eng = freshEngine();
    expect(typeset(eng, '\\renewcommand{\\alpha}{\\beta}\\frac{a}{')).toMatch(/^error:/);
    expect(typeset(eng, '\\alpha')).toBe(typeset(reference, '\\alpha'));
  });

  it('compiles a figure the same whatever was compiled before it in the process', () => {
    // Unique formulas, so no typeset box is reused from an earlier test.
    const b = spec({ id: 'm', kind: 'module', label: 'step $\\alpha_{tq7}$' });
    compileOk(spec({ id: 'm', kind: 'module', label: '$\\renewcommand{\\alpha}{\\beta}xq7$' }));
    const after = compileOk(b).svg;
    // The glyph outline of α (not β) is what the second figure draws (module labels are regular weight).
    const glyph = (tex: string) => typeset(freshEngine(), tex).match(/d="([^"]+)"/)![1];
    expect(after).toContain(glyph('\\alpha'));
    expect(after).not.toContain(glyph('\\beta'));
  });
});

describe('TeX colors', () => {
  it('draws a color value that is not a color in the text color, and reports it', () => {
    for (const bad of ['url(http://evil.example/x)', 'javascript:alert(1)', 'red" onload="x']) {
      const box = typesetMath(`\\color{${bad}}{x}`)!;
      expect(box.error).toBeUndefined();
      expect(box.body).not.toMatch(/url\(|javascript|onload/);
      expect(box.body).toContain('fill="currentColor" stroke="currentColor"');
      expect(box.warnings?.[0]).toContain(`'${bad}' is not a color`);
    }
    const boxed = typesetMath('\\fcolorbox{url(http://evil.example/a)}{url(http://evil.example/b)}{x}')!;
    expect(boxed.body).not.toContain('url(');
    expect(boxed.body).not.toContain('style=');
    // A background that is not a color is left out, so it cannot hide its text.
    const bg = typesetMath('\\colorbox{url(http://evil.example/c)}{x}')!;
    expect(bg.body).not.toContain('url(');
    expect(bg.body).toMatch(/<rect fill="none"[^>]*data-bgcolor="true"/);
    expect(bg.warnings).toEqual([
      "'url(http://evil.example/c)' is not a color (use a name such as red, or \\color[rgb]{1,0,0}); the background is left out",
    ]);
  });

  it('keeps named, hex and rgb colors', () => {
    expect(typesetMath('\\color{red}{x}')!.body).toContain('fill="red"');
    expect(typesetMath('\\color[rgb]{0,0.5,1}{x}')!.body).toContain('fill="#007fff"');
    expect(typesetMath('\\colorbox{yellow}{x}')!.body).toContain('fill="yellow"');
    expect(typesetMath('\\color{blue}{x}')!.warnings).toBeUndefined();
  });

  it('takes every CSS color name, and no other word', () => {
    for (const good of ['tomato', 'rebeccapurple', 'LightGoldenrodYellow', 'transparent']) {
      const box = typesetMath(`\\color{${good}}{x}`)!;
      expect(box.body).toContain(`fill="${good}"`);
      expect(box.warnings).toBeUndefined();
    }
    for (const bad of ['foo', 'constructor', '#12345']) {
      // A renderer would fill this background black, over its text
      const box = typesetMath(`\\colorbox{${bad}}{x}`)!;
      expect(box.body).toMatch(/<rect fill="none"[^>]*data-bgcolor="true"/);
      expect(box.warnings).toEqual([`'${bad}' is not a color (use a name such as red, or \\color[rgb]{1,0,0}); the background is left out`]);
    }
  });

  it('never writes an external reference into the figure, and says which label holds it', () => {
    const r = compileOk(spec({ id: 'a', kind: 'module', label: 'Loss $\\color{url(http://evil.example/x)}{L}$' }));
    expect(r.svg).not.toMatch(/(?:fill|stroke)="url\(http/);
    expect(r.validation.warnings).toContain(
      "root.label [module \"a\"]: TeX math $\\color{url(http://evil.example/x)}{L}$: 'url(http://evil.example/x)' is not a color " +
        '(use a name such as red, or \\color[rgb]{1,0,0}); it is drawn in the text color',
    );
  });
});

describe('frames and rules', () => {
  const figure = (tex: string) => compileOk(spec({ id: 'a', kind: 'module', label: `$${tex}$` })).svg;
  /** Dark pixels of the figure: a frame that is not drawn adds none. */
  const ink = (tex: string) => {
    const png = PNG.sync.read(renderSvgToPng(figure(tex), { scale: 4 }));
    let n = 0;
    for (let i = 0; i < png.data.length; i += 4) if (png.data[i] + png.data[i + 1] + png.data[i + 2] < 240) n++;
    return n;
  };

  it('draws the frames of boxes and the rules of arrays', () => {
    const plain = ink('\\mbox{abc}');
    for (const cmd of ['fbox', 'framebox']) expect(ink(`\\${cmd}{abc}`)).toBeGreaterThan(plain * 1.3);
    expect(ink('\\boxed{x}')).toBeGreaterThan(ink('x') * 1.5);
    const cells = 'a&b\\\\';
    const bare = ink(`\\begin{array}{cc}${cells}c&d\\end{array}`);
    const solid = ink(`\\begin{array}{c|c}${cells}\\hline c&d\\end{array}`);
    const dashed = ink(`\\begin{array}{c:c}${cells}\\hdashline c&d\\end{array}`);
    expect(dashed).toBeGreaterThan(bare * 1.1);
    expect(solid).toBeGreaterThan(dashed);
    // A frame on all four sides is one rectangle, and is not filled
    const framed = ink(`\\begin{array}{|cc|}\\hline ${cells}c&d\\\\\\hline\\end{array}`);
    expect(framed).toBeGreaterThan(bare * 1.1);
    expect(framed).toBeLessThan(bare * 4);
  });

  it('draws them in the color around them, and leaves other formulas as they were', () => {
    // The group of \\color is inside the one that sets the stroke
    expect(typesetMath('\\color{red}{\\boxed{x}}')!.body).toMatch(/^<g stroke="currentColor" stroke-width="0">.*stroke="red".*<rect [^>]*fill="none"/s);
    expect(typesetMath('\\frac{a}{\\sqrt{b}}')!.body).not.toContain('stroke');
  });

  it('writes well-formed markup for a dashed or dotted outer frame', () => {
    for (const cols of [':c:c:', '|c|c|', ':c|c:']) {
      // The renderer refuses markup with an attribute given twice
      expect(() => renderSvgToPng(figure(`\\begin{array}{${cols}}\\hdashline a&b\\\\ \\hdashline\\end{array}`))).not.toThrow();
    }
  });
});

describe('characters XML cannot hold', () => {
  it('are dropped by escaping, normalization and TeX input', () => {
    expect(esc('Enc\u0002oder\u0008 \uD800x\uFFFE')).toBe('Encoder x');
    expect(normalizeText('a\u0001b')).toBe('ab');
    expect(stripXmlIllegal('tab\tnew\nline\r\u{1F600}')).toBe('tab\tnew\nline\r\u{1F600}');
    expect(typesetMath('\u0008eta')!.body).toBe(typesetMath('eta')!.body);
  });

  it('a label with control characters (a TeX command written with one backslash) fails validation, and still draws a parseable SVG past it', () => {
    const root = (c: (code: number) => string) => ({
      id: 'r',
      kind: 'row',
      children: [
        { id: 'a', kind: 'module', label: `Encoder${c(2)}`, sublabel: `$${c(8)}eta$ and ${c(0xdc00)}` },
        { id: 'b', kind: 'code', title: `step${c(7)}`, lines: [`x = f(y)${c(1)}`] },
        { id: 'c', kind: 'equation', lines: [`${c(12)}rac{a}{b}`] },
      ],
    });
    // The compiler's entry point refuses them at their paths
    const refused = compileFigureSpec(spec(root((n) => String.fromCharCode(n))));
    expect(refused.ok).toBe(false);
    expect(new Set(refused.validation.diagnostics.map((d) => d.code))).toEqual(new Set(['tex_escape', 'control_character']));
    // A caller that skips validation: the same figure validated with markers, the characters put back in their place
    const parsed = validateFigureSpec(spec(root((n) => `@@${n}@@`))).spec!;
    const figure = JSON.parse(JSON.stringify(parsed).replace(/@@(\d+)@@/g, (_, n: string) => `\\u${Number(n).toString(16).padStart(4, '0')}`)) as typeof parsed;
    const layout = solveLayout(figure);
    const svg = emitSvg(figure, layout, routeEdgesDetailed(figure, layout).edges, { includeMetadata: true });
    expect(svg).not.toMatch(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/);
    expect(renderSvgToPng(svg, { scale: 1 }).length).toBeGreaterThan(1000);
  });
});

describe('legacy scripts next to TeX commands outside $…$', () => {
  it('leave a text run with a TeX command as written', () => {
    expect(parseRich('\\mathbf{x}_{t}')).toEqual([{ kind: 'text', text: '\\mathbf{x}_{t}', path: [] }]);
    expect(parseRich('\\sum_{i} w_{i}')).toEqual([{ kind: 'text', text: '\\sum_{i} w_{i}', path: [] }]);
    // Only the run with the command: math and the runs around it keep their meaning.
    expect(parseRich('h_{t} with $\\alpha$ then \\beta_{k}')).toEqual([
      { kind: 'text', text: 'h', path: [] },
      { kind: 'text', text: 't', path: ['sub'] },
      { kind: 'text', text: ' with ', path: [] },
      { kind: 'math', tex: '\\alpha' },
      { kind: 'text', text: ' then \\beta_{k}', path: [] },
    ]);
  });

  it('keep scripts and escaped dollars working in plain runs', () => {
    expect(parseRich('x_{i}^{2} costs \\$5')).toEqual([
      { kind: 'text', text: 'x', path: [] },
      { kind: 'stack', sub: 'i', sup: '2', path: [] },
      { kind: 'text', text: ' costs $5', path: [] },
    ]);
    // A dollar inside a script brace stays part of the script.
    expect(parseRich('x_{$a$}')).toEqual([
      { kind: 'text', text: 'x', path: [] },
      { kind: 'text', text: '$a$', path: ['sub'] },
    ]);
  });

  it('draws such a label as one literal run, with no script sizes', () => {
    const r = compileOk(spec({ id: 'a', kind: 'module', label: '\\mathbf{x}_{t} input' }));
    expect(r.svg).toContain('>\\mathbf{x}_{t} input</text>');
    expect(r.svg).not.toContain('data-a2f-script');
  });
});

describe('TeX warnings name the field that holds the formula', () => {
  it('with file, line and column when the spec came from a file', () => {
    const text = `{
  "version": "1.0",
  "meta": { "claim": "c" },
  "root": { "id": "r", "kind": "row", "children": [
    { "id": "a", "kind": "module", "label": "ok" },
    { "id": "b", "kind": "module", "label": "bad $\\\\frac{a}{b$ here" }
  ] },
  "edges": []
}`;
    const parsed = parseSourceText(text, { file: 'fig.json' });
    const r = compileOk(parsed.value, { source: { locations: parsed.locations } });
    expect(r.validation.warnings).toContain(
      'fig.json:6:45: root.children[1].label [module "b"]: TeX error in $\\frac{a}{b$: Missing close brace. The source is drawn as plain text.',
    );
  });

  it('at the component that wrote it, once per field', () => {
    const raw = {
      version: '1.0',
      meta: { claim: 'c' },
      components: {
        blk: { params: {}, node: { id: 'm', kind: 'module', label: 'MLP $\\frac{x}{y$' } },
      },
      root: { id: 'r', kind: 'row', children: [{ id: 'b1', use: 'blk' }, { id: 'eq', kind: 'equation', lines: ['\\frac{x}{y'] }] },
      edges: [],
    };
    const w = compileOk(raw).validation.warnings.filter((m) => m.includes('TeX error'));
    expect(w).toEqual([
      'components.blk.node.label [module "b1", instance "b1" of component "blk"]: TeX error in $\\frac{x}{y$: Missing close brace. The source is drawn as plain text.',
      'root.children[1].lines[0] [equation "eq"]: TeX error in \\frac{x}{y: Missing close brace. The source is drawn as plain text.',
    ]);
  });
});
