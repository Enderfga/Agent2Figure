import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { type Diagnostic, compileFigureSpec, loadSpecFile, parseSourceText, validateFigureSpec } from '../src/index.js';
import { FIGURESPEC_GUIDE } from '../src/workflow/prompts.js';
import { texOutsideMath, wrapTexInMath } from '../src/spec/tex-lint.js';

/** TeX in JSON strings: backslashes eaten by JSON escapes, invalid escapes, and TeX left outside $…$. */

const ROOT = path.resolve(import.meta.dirname, '..');

function check(text: string, file = 'spec.json') {
  const parsed = parseSourceText(text, { file });
  return validateFigureSpec(parsed.value, { locations: parsed.locations, sourceDiagnostics: [...parsed.errors, ...parsed.warnings] }).validation;
}

const byCode = (diags: Diagnostic[], code: string) => diags.filter((d) => d.code === code);

// Written exactly as an author who forgot to double the backslashes would write it.
const SINGLE_BACKSLASH = String.raw`{ "meta": { "claim": "Single-backslash TeX in JSON." },
  "root": { "id": "main", "kind": "row", "children": [
    { "id": "a", "kind": "module", "label": "Policy $\theta$", "sublabel": "$\nabla_\theta J$" },
    { "id": "b", "kind": "module", "label": "Value $\beta$", "sublabel": "$\frac{1}{2}\rho$" },
    { "id": "eq", "kind": "equation", "lines": ["L = \tau x"] } ] },
  "edges": [ { "from": "a", "to": "b", "label": "$\tau$" } ] }`;

describe('TeX backslashes read as JSON escapes', () => {
  it('rejects every string whose TeX command lost its backslash, at its line, with the string to write', () => {
    const v = check(SINGLE_BACKSLASH);
    expect(v.valid).toBe(false);
    const diags = byCode(v.diagnostics, 'tex_escape');
    expect(diags.map((d) => [d.path.join('.'), d.severity])).toEqual([
      ['root.children.0.label', 'error'],
      ['root.children.0.sublabel', 'error'],
      ['root.children.1.label', 'error'],
      ['root.children.1.sublabel', 'error'],
      ['root.children.2.lines.0', 'error'],
      ['edges.0.label', 'error'],
    ]);
    expect(v.errors).toContain(
      'spec.json:4:45: root.children[1].label [module "b"]: \\beta was read as a JSON escape ("\\b" is a backspace), not TeX; every TeX backslash is written twice in JSON: write "Value $\\\\beta$"',
    );
    const frac = diags.find((d) => d.path.join('.') === 'root.children.1.sublabel')!;
    expect(frac.message).toContain('\\frac, \\rho were read as JSON escapes');
    expect(frac.hint).toBe('every TeX backslash is written twice in JSON: write "$\\\\frac{1}{2}\\\\rho$"');
    // The suggested string parses back to the TeX the author meant.
    expect(JSON.parse(frac.hint!.split('write ')[1])).toBe('$\\frac{1}{2}\\rho$');
  });

  it('never compiles such a spec (a backspace in the SVG would not parse)', () => {
    const r = compileFigureSpec(JSON.parse(SINGLE_BACKSLASH));
    expect(r.ok).toBe(false);
  });

  it('rejects other control characters, and validates an inline object the same way (MCP figure_validate)', () => {
    const spec = { meta: { claim: 'c' }, root: { id: 'a', kind: 'module', label: 'x\u0002y' } };
    const { validation } = validateFigureSpec(spec);
    expect(validation.valid).toBe(false);
    expect(byCode(validation.diagnostics, 'control_character')[0]).toMatchObject({ path: ['root', 'label'], hint: 'remove it: "xy"' });
  });

  it('keeps line breaks in text, and tabs before words that are no TeX command', () => {
    const spec = { meta: { claim: 'c' }, root: { id: 'a', kind: 'module', label: 'Two\nlines', sublabel: 'col1\tcol2' } };
    const { validation } = validateFigureSpec(spec);
    expect(validation.valid).toBe(true);
    expect(validation.warnings).toEqual([]);
  });

  it('warns about a lost backslash outside math (\\theta as tab + "heta")', () => {
    const { validation } = validateFigureSpec({ meta: { claim: 'c' }, root: { id: 'a', kind: 'module', label: 'Policy \theta' } });
    expect(validation.valid).toBe(true);
    expect(byCode(validation.diagnostics, 'tex_escape')).toMatchObject([{ severity: 'warning', hint: 'every TeX backslash is written twice in JSON: write "Policy \\\\theta"' }]);
  });

  it('reports a string a component instantiates several times once, at the component', () => {
    const spec = {
      meta: { claim: 'c' },
      components: { blk: { node: { id: 'b', kind: 'module', label: 'Value $\beta$' } } },
      root: { id: 'r', kind: 'row', children: [{ use: 'blk', id: 'b1' }, { use: 'blk', id: 'b2' }] },
    };
    const diags = byCode(validateFigureSpec(spec).validation.diagnostics, 'tex_escape');
    expect(diags.map((d) => d.path.join('.'))).toEqual(['components.blk.node.label']);
  });
});

describe('invalid JSON escapes', () => {
  it('points at the backslash of each and names the command written twice', () => {
    const text = '{ "meta": { "claim": "c" },\n  "root": { "id": "a", "kind": "module", "label": "noise \\epsilon and \\%" } }';
    const parsed = parseSourceText(text, { file: 'spec.json' });
    expect(parsed.value).toBeUndefined();
    expect(parsed.errors.map((e) => [e.location?.line, e.location?.column, e.message, e.hint])).toEqual([
      [2, text.split('\n')[1].indexOf('\\epsilon') + 1, 'JSON syntax error: "\\epsilon" is not a JSON escape', 'every TeX backslash is written twice in JSON: write "\\\\epsilon"'],
      [2, text.split('\n')[1].indexOf('\\%') + 1, 'JSON syntax error: "\\%" is not a JSON escape', 'every backslash is written twice in JSON: write "\\\\%"'],
    ]);
  });
});

describe('TeX outside $…$', () => {
  it('warns where the audit would find unrendered markup, with the label rewritten in math', () => {
    const loaded = loadSpecFile(path.join(ROOT, 'tests/fixtures/typography-math-probe.json'));
    const v = validateFigureSpec(loaded.raw, { locations: loaded.locations }).validation;
    const found = byCode(v.diagnostics, 'tex_outside_math').map((d) => [d.context, d.hint]);
    expect(found).toEqual([
      ['module "p_frac"', 'write the math between $…$: "$\\\\frac{d}{dt} x$"'],
      ['module "p_mathbf"', 'write the math between $…$: "$\\\\mathbf{x}_{t}$"'],
      ['module "p_hat"', 'write the math between $…$: "$\\\\hat{x}_{0}$"'],
      ['module "p_norm"', 'write the math between $…$: "$\\\\|x\\\\|^{2}$"'],
      ['module "p_alpha"', 'write the math between $…$: "$\\\\alpha \\\\beta \\\\sigma$"'],
      ['module "p_sum"', 'write the math between $…$: "$\\\\sum_{i} w_{i}$"'],
      ['module "p_bare"', 'write the math between $…$: "$x_t + y^2$"'],
      ['module "p_mathcal"', 'write the math between $…$: "$\\\\mathcal{L} = \\\\mathbb{E}$"'],
    ]);
    // Braced legacy scripts, Unicode, primes and math are fine.
    for (const ok of ['x_{t_{k}}', "f'(x) = x''", '∇θ ∥x∥² ∑ᵢ', '$u_\\theta(z_t)$', 'x_{i}^{2}', '$5 vs $10', 'C:\\Users\\data', 'snake_case_id']) {
      expect(texOutsideMath(ok), ok).toBeUndefined();
    }
  });

  it('flags an unbraced script inside a legacy group (Q_{θ^-})', () => {
    expect(texOutsideMath("Q_{θ^-}(s', a')")).toBe('unbraced script "^-" inside a script group');
    expect(wrapTexInMath("Q_{θ^-}(s', a')")).toBe("$Q_{θ^-}(s', a')$");
  });

  it('wraps only the formula, leaving prose, punctuation and existing math in place', () => {
    expect(wrapTexInMath('Policy \\theta')).toBe('Policy $\\theta$');
    expect(wrapTexInMath('\\epsilon-Prediction')).toBe('$\\epsilon$-Prediction');
    expect(wrapTexInMath('h \\in \\mathbb{R}^{N \\times d}')).toBe('$h \\in \\mathbb{R}^{N \\times d}$');
    expect(wrapTexInMath('(with \\theta)')).toBe('(with $\\theta$)');
    expect(wrapTexInMath('Loss L_{simple}, see x_t.')).toBe('Loss $L_{simple}$, see $x_t$.');
    expect(wrapTexInMath('Model $\\theta$ and \\phi')).toBe('Model $\\theta$ and $\\phi$');
  });

  it('checks edge labels, legend entries and container titles, not code or equation lines', () => {
    const spec = {
      meta: { claim: 'c' },
      root: {
        id: 'p',
        kind: 'panel',
        title: 'Stage \\alpha',
        children: [
          { id: 'c', kind: 'code', lines: ['x = \\alpha'] },
          { id: 'e', kind: 'equation', lines: ['\\frac{a}{b}'] },
        ],
      },
      edges: [{ from: 'c', to: 'e', label: 'y^2' }],
      legend: [{ label: 'x_t', role: 'neutral' }],
    };
    const paths = byCode(validateFigureSpec(spec).validation.diagnostics, 'tex_outside_math').map((d) => d.path.join('.'));
    expect(paths).toEqual(['root.title', 'edges.0.label', 'legend.0.label']);
  });

  it('is taught by the planner guide', () => {
    expect(FIGURESPEC_GUIDE).toContain('Never leave TeX outside $...$');
    expect(FIGURESPEC_GUIDE).toContain('every TeX backslash is written twice');
  });

  it('the docs say to double every backslash', () => {
    expect(fs.readFileSync(path.join(ROOT, 'docs/figurespec.md'), 'utf-8')).toContain('Every TeX backslash is written twice in JSON');
    expect(fs.readFileSync(path.join(ROOT, 'skills/agent2figure/SKILL.md'), 'utf-8')).toContain('every TeX backslash is written twice in JSON');
  });
});
