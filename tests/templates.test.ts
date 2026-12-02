import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { auditSvg } from '../src/audit/svg-audit.js';
import { compileFigureSpec } from '../src/compiler/index.js';

/** The examples `a2f init pipeline | flow | hybrid | bio` scaffolds (bin/cli.ts INIT_TEMPLATES). */
const TEMPLATES = ['agent2figure-pipeline', 'video-world-model', 'teaser-world-policy', 'bio-protein-design'];
const ROOT = path.resolve(import.meta.dirname, '..');

describe('init templates', () => {
  for (const name of TEMPLATES) {
    it(`${name} keeps its roles and legend apart in a grayscale print`, () => {
      const spec = JSON.parse(fs.readFileSync(path.join(ROOT, 'examples', `${name}.spec.json`), 'utf-8'));
      // As init writes it: the printed width is left to the venue or the project config.
      delete spec.meta.targetWidthMm;
      const c = compileFigureSpec(spec);
      if (!c.ok) throw new Error(c.validation.errors.join('; '));
      const gray = auditSvg(c.svg).issues.filter((i) => i.code === 'grayscale_ambiguous');
      expect(gray.map((i) => i.message)).toEqual([]);
    }, 60_000);
  }
});
