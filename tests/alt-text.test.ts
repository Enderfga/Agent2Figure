import { describe, expect, it } from 'vitest';
import { compileFigureSpec, generateAltText, plainText, validateFigureSpec } from '../src/index.js';
import { equationToPlain, texToUnicode } from '../src/spec/tex-text.js';

/** Alternative text reads labels the way the compiler draws them: dollars, scripts and TeX. */

describe('labels as plain text', () => {
  it('keeps the dollars of prices and of \\$ escapes', () => {
    expect(plainText('Costs $5 vs $10 and \\$3')).toBe('Costs $5 vs $10 and $3');
    expect(plainText('Costs $5 vs $10 and \\$3', 'tex')).toBe('Costs $5 vs $10 and $3');
  });

  it('writes nested legacy scripts with brackets, or as TeX math', () => {
    expect(plainText('x_{t_{k}}')).toBe('x_(t_k)');
    expect(plainText('x_{t_{k}}', 'tex')).toBe('$x_{t_{k}}$');
    expect(plainText('Latent z_{t}')).toBe('Latent z_t');
    expect(plainText('x_{i}^{2} and y_{t,z0}')).toBe('x_i^2 and y_(t,z0)');
    expect(plainText('x_{i}^{2} and y_{t_{k}}^{2}', 'tex')).toBe('$x_{i}^{2}$ and $y_{t_{k}}^{2}$');
  });

  it('spells math in Unicode for screen readers, keeping groups', () => {
    expect(plainText('$\\mathbb{R}^{N \\times d}$')).toBe('ℝ^(N × d)');
    expect(plainText('$\\mathbb{E}_{t,\\epsilon}$')).toBe('𝔼_(t,ε)');
    expect(plainText('$\\epsilon$-Prediction')).toBe('ε-Prediction');
    expect(plainText('h $\\in \\mathbb{R}^{N \\times d}$')).toBe('h ∈ ℝ^(N × d)');
    expect(plainText('$\\nabla_\\theta \\mathcal{L}\\;\\text{via AdamW}$')).toBe('∇_θ ℒ via AdamW');
    expect(plainText('$\\hat{x}_0$, $\\|v\\|^2$, $\\frac{d}{dt} x$, $\\sqrt{\\alpha_t}$')).toBe('x̂_0, ‖v‖^2, d/dt x, √(α_t)');
  });

  it('keeps math as $…$ TeX for a LaTeX \\Description', () => {
    expect(plainText('h $\\in \\mathbb{R}^{N \\times d}$', 'tex')).toBe('h $\\in \\mathbb{R}^{N \\times d}$');
    expect(plainText('$\\epsilon$-Prediction', 'tex')).toBe('$\\epsilon$-Prediction');
  });

  it('reads equation lines as display TeX', () => {
    expect(equationToPlain('\\mathcal{L} = \\mathbb{E}\\left[\\|u_\\theta - \\mathrm{sg}(u_{tgt})\\|^2\\right]')).toBe('ℒ = 𝔼[‖u_θ - sg(u_tgt)‖^2]');
    expect(equationToPlain('\\mathcal{L} = \\mathbb{E}', 'tex')).toBe('$\\mathcal{L} = \\mathbb{E}$');
    expect(texToUnicode('\\frac{1}{2} \\sum_{i=1}^{N} x_i')).toBe('1/2 ∑_(i=1)^N x_i');
  });
});

describe('generated alt text', () => {
  const spec = {
    meta: { title: 'Costs $5 vs $10 and \\$3', claim: 'A denoiser predicts $\\epsilon$ from $z_t$.' },
    root: {
      id: 'r',
      kind: 'row',
      children: [
        { id: 'z', kind: 'module', label: 'Latent x_{t_{k}}', sublabel: 'h $\\in \\mathbb{R}^{N \\times d}$' },
        { id: 'eq', kind: 'equation', lines: ['\\mathbb{E}_{t,\\epsilon} \\|\\epsilon\\|^2'] },
      ],
    },
    edges: [{ from: 'z', to: 'eq', label: '$\\hat\\epsilon$' }],
  };

  it('the .alt.txt text pastes into LaTeX: math stays $…$, scripts become math', () => {
    const { spec: parsed } = validateFigureSpec(spec);
    const tex = generateAltText(parsed!, { math: 'tex' });
    expect(tex).toContain('Costs $5 vs $10 and $3. A denoiser predicts $\\epsilon$ from $z_t$.');
    expect(tex).toContain('- Latent $x_{t_{k}}$ (h $\\in \\mathbb{R}^{N \\times d}$).\n- $\\mathbb{E}_{t,\\epsilon} \\|\\epsilon\\|^2$.');
    expect(tex).toContain('("$\\hat\\epsilon$")');
  });

  it('the SVG <title> and <desc> read math in Unicode', () => {
    const c = compileFigureSpec(spec);
    expect(c.ok).toBe(true);
    if (!c.ok) return;
    expect(c.svg).toContain('<title id="a2f-title">Costs $5 vs $10 and $3</title>');
    expect(c.svg).toContain('A denoiser predicts ε from z_t.');
    expect(c.svg).toContain('- Latent x_(t_k) (h ∈ ℝ^(N × d)).\n- 𝔼_(t,ε) ‖ε‖^2.');
    expect(c.svg).toContain('(&quot;ε̂&quot;)');
    expect(/<desc id="a2f-desc">([^<]*)<\/desc>/.exec(c.svg)![1]).not.toMatch(/\\[a-z]/);
    // The file text keeps TeX.
    expect(c.altText).toContain('$\\mathbb{E}_{t,\\epsilon} \\|\\epsilon\\|^2$');
  });
});
