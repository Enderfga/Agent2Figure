import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { runCompileJob } from '../src/jobs.js';

/**
 * The shipped examples are what README, the skill and `a2f init` hand to users: they compile as the
 * docs say, and their math is written the way the docs teach it.
 */

const ROOT = path.resolve(import.meta.dirname, '..');
const EXAMPLES = path.join(ROOT, 'examples');

function figureExamples(): string[] {
  return fs
    .readdirSync(EXAMPLES)
    .filter((f) => f.endsWith('.spec.json'))
    .filter((f) => 'root' in (JSON.parse(fs.readFileSync(path.join(EXAMPLES, f), 'utf-8')) as object));
}

/** Every string in a JSON value, with its path. */
function strings(value: unknown, at = ''): Array<[string, string]> {
  if (typeof value === 'string') return [[at, value]];
  if (Array.isArray(value)) return value.flatMap((v, i) => strings(v, `${at}[${i}]`));
  if (value && typeof value === 'object') return Object.entries(value).flatMap(([k, v]) => strings(v, at ? `${at}.${k}` : k));
  return [];
}

function outDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'a2f-examples-'));
}

describe('examples', () => {
  it('write math as TeX between $…$, not as legacy scripts or Greek letters in plain text', () => {
    const offenders: string[] = [];
    for (const f of figureExamples()) {
      const spec = JSON.parse(fs.readFileSync(path.join(EXAMPLES, f), 'utf-8')) as Record<string, unknown>;
      for (const [at, s] of strings({ root: spec.root, edges: spec.edges })) {
        if (at.endsWith('.prompt') || at.endsWith('.id') || /\.(from|to)$/.test(at)) continue;
        // Equation lines are display TeX as a whole; elsewhere math lives between dollars.
        const plain = /\.lines\[\d+\]$/.test(at) && !s.includes('$') ? '' : s.replace(/\$[^$]*\$/g, '');
        if (/[_^]\{|[θτΔ∇]/.test(plain)) offenders.push(`${f} ${at}: ${s}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it('compile the video world model at NeurIPS width at full size, with --strict (README Quick Start)', async () => {
    const r = await runCompileJob({ specPath: path.join(EXAMPLES, 'video-world-model.spec.json'), outDir: outDir(), strict: true, venue: 'neurips' });
    expect(r.failures).toEqual([]);
    expect(r.ok).toBe(true);
    expect(r.print).toMatchObject({ targetWidthMm: 140 });
    expect(r.print!.printedWidthMm).toBeLessThanOrEqual(140);
    // Nothing is shrunk to fit: no "prints at N%" warning, no text below the 7 pt floor.
    expect(r.warnings.filter((w) => /prints at/.test(w))).toEqual([]);
    expect(r.audit!.issues.filter((i) => i.code === 'small_font')).toEqual([]);
  }, 60_000);

  it('compile the bio example with no warnings: its connectors take the sides the router picks', async () => {
    const r = await runCompileJob({ specPath: path.join(EXAMPLES, 'bio-protein-design.spec.json'), outDir: outDir(), audit: true });
    expect(r.ok).toBe(true);
    // Its two image assets have no cached images here: those placeholder notes are the only warnings.
    expect(r.warnings.filter((w) => !/placeholder/.test(w))).toEqual([]);
  }, 60_000);
});
