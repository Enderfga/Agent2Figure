import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { compileFigureSpec } from '../src/index.js';

/**
 * Golden snapshots: every example and fixture FigureSpec is compiled through the same entry the CLI
 * uses, and the resulting SVG strings (main, cold-read, grayscale) must match tests/golden byte for byte.
 * Assets are not resolved: prompt-only assets render the deterministic placeholder.
 *
 * Regenerate after an intended output change with: UPDATE_GOLDEN=1 npx vitest run tests/golden.test.ts
 */

const ROOT = path.resolve(import.meta.dirname, '..');
const EXAMPLES_DIR = path.join(ROOT, 'examples');
const FIXTURES_DIR = path.join(ROOT, 'tests/fixtures');
const GOLDEN_DIR = path.join(ROOT, 'tests/golden');
const UPDATE = process.env.UPDATE_GOLDEN === '1';

interface GoldenCase {
  name: string;
  specPath: string;
}

function listCases(): GoldenCase[] {
  const cases: GoldenCase[] = [];
  for (const f of fs.readdirSync(EXAMPLES_DIR).sort()) {
    if (!f.endsWith('.spec.json')) continue;
    // Data chart specs (no `root`) are rendered by extras/chart, not by compileFigureSpec.
    const raw = JSON.parse(fs.readFileSync(path.join(EXAMPLES_DIR, f), 'utf-8')) as Record<string, unknown>;
    if (!('root' in raw)) continue;
    cases.push({ name: `example-${f.replace(/\.spec\.json$/, '')}`, specPath: path.join(EXAMPLES_DIR, f) });
  }
  for (const f of fs.readdirSync(FIXTURES_DIR).sort()) {
    if (!f.endsWith('.json')) continue;
    cases.push({ name: f.replace(/\.json$/, ''), specPath: path.join(FIXTURES_DIR, f) });
  }
  return cases;
}

function firstDifference(expected: string, actual: string): string {
  const exp = expected.split('\n');
  const act = actual.split('\n');
  const n = Math.max(exp.length, act.length);
  for (let i = 0; i < n; i++) {
    const e = exp[i];
    const a = act[i];
    if (e === a) continue;
    if (e === undefined) return `line ${i + 1}: unexpected extra line in output: ${clip(a, 0)}`;
    if (a === undefined) return `line ${i + 1}: output ended early; expected: ${clip(e, 0)}`;
    let col = 0;
    while (col < e.length && col < a.length && e[col] === a[col]) col++;
    return `line ${i + 1}, column ${col + 1}:\n  expected: ${clip(e, col)}\n  actual:   ${clip(a, col)}`;
  }
  return 'strings differ but no differing line was found';
}

function clip(line: string, col: number): string {
  const start = Math.max(0, col - 80);
  const end = Math.min(line.length, col + 160);
  return `${start > 0 ? '…' : ''}${line.slice(start, end)}${end < line.length ? '…' : ''}`;
}

function checkGolden(file: string, actual: string): void {
  const goldenPath = path.join(GOLDEN_DIR, file);
  if (UPDATE) {
    fs.mkdirSync(GOLDEN_DIR, { recursive: true });
    fs.writeFileSync(goldenPath, actual);
    return;
  }
  if (!fs.existsSync(goldenPath)) {
    expect.fail(`missing golden ${path.relative(ROOT, goldenPath)} (run with UPDATE_GOLDEN=1 to create it)`);
  }
  const expected = fs.readFileSync(goldenPath, 'utf-8');
  if (expected !== actual) {
    expect.fail(`${path.relative(ROOT, goldenPath)} differs at ${firstDifference(expected, actual)}`);
  }
}

const cases = listCases();

describe('golden SVG snapshots', () => {
  it('has unique case names and enough coverage', () => {
    const names = cases.map((c) => c.name);
    expect(new Set(names).size).toBe(names.length);
    expect(cases.length).toBeGreaterThanOrEqual(32);
  });

  for (const c of cases) {
    it(`${c.name} compiles to its golden SVGs`, { timeout: 60_000 }, () => {
      const raw: unknown = JSON.parse(fs.readFileSync(c.specPath, 'utf-8'));
      const compiled = compileFigureSpec(raw);
      if (!compiled.ok) {
        expect.fail(`${c.name} failed validation: ${compiled.validation.errors.join('; ')}`);
      }
      checkGolden(`${c.name}.svg`, compiled.svg);
      checkGolden(`${c.name}.cold.svg`, compiled.coldSvg);

      const gray = compileFigureSpec(raw, { grayscale: true });
      if (!gray.ok) expect.fail(`${c.name} failed validation in grayscale mode`);
      checkGolden(`${c.name}.gray.svg`, gray.graySvg);
    });
  }

  it('has no orphaned golden files', () => {
    if (!fs.existsSync(GOLDEN_DIR)) return;
    const expectedFiles = new Set(cases.flatMap((c) => [`${c.name}.svg`, `${c.name}.cold.svg`, `${c.name}.gray.svg`]));
    const orphans = fs.readdirSync(GOLDEN_DIR).filter((f) => !expectedFiles.has(f));
    if (UPDATE) {
      for (const f of orphans) fs.rmSync(path.join(GOLDEN_DIR, f));
      return;
    }
    expect(orphans).toEqual([]);
  });
});
