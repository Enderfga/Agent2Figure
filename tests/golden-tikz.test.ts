import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { allSpecPaths, readSpec } from './primitives-helpers.js';
import { tikzOf } from './tikz-helpers.js';

/**
 * Golden files of the LaTeX export: the examples and the fixtures that cover every kind of block. They
 * show in a diff what a change does to the code people edit; that every other fixture exports and
 * compiles is checked in tikz-contract.test.ts and tikz-compile.test.ts.
 *
 * Regenerate after an intended change with: UPDATE_GOLDEN=1 npx vitest run tests/golden-tikz.test.ts
 */

const GOLDEN_DIR = path.resolve(import.meta.dirname, 'golden-tikz');
const UPDATE = process.env.UPDATE_GOLDEN === '1';

const cases = allSpecPaths()
  .filter((rel) => rel.startsWith('examples/') || path.basename(rel).startsWith('coverage-'))
  .map((rel) => ({ rel, file: path.join(GOLDEN_DIR, `${path.basename(rel).replace(/(?:\.spec)?\.json$/, '')}.tikz`) }));

describe('golden LaTeX code', () => {
  it.each(cases)('$rel', ({ rel, file }) => {
    // Without the release number in its first line
    const actual = tikzOf(readSpec(rel)).tikz.replace(/^(% Written by Agent2Figure) \S+/, '$1');
    if (UPDATE) {
      fs.mkdirSync(GOLDEN_DIR, { recursive: true });
      fs.writeFileSync(file, actual);
    }
    expect(fs.existsSync(file), `${file} is missing: run with UPDATE_GOLDEN=1`).toBe(true);
    expect(actual.split('\n')).toEqual(fs.readFileSync(file, 'utf8').split('\n'));
  });

  it('has no files left over', () => {
    expect(fs.readdirSync(GOLDEN_DIR).sort()).toEqual(cases.map((c) => path.basename(c.file)).sort());
  });
});
