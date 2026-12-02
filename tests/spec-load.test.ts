import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';

// A config loader that refuses the project's a2f.config.json (bad JSON, unknown venue, ...).
vi.mock('../src/theme-config.js', () => ({
  loadProjectThemeConfig: () => {
    throw new Error('a2f.config.json: unknown venue "nips"');
  },
}));

const { loadSpecFile } = await import('../src/spec/load.js');

describe('loadSpecFile', () => {
  it('reports an a2f.config.json the loader refuses as an error of the spec, instead of throwing', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'a2f-load-'));
    try {
      fs.writeFileSync(path.join(dir, 'spec.json'), '{"meta":{"claim":"c"},"root":{"id":"a","kind":"module","label":"A"}}');
      const loaded = loadSpecFile(path.join(dir, 'spec.json'));
      expect(loaded.raw).toEqual({ meta: { claim: 'c' }, root: { id: 'a', kind: 'module', label: 'A' } });
      expect(loaded.errors).toEqual([{ severity: 'error', code: 'config_error', path: [], message: 'a2f.config.json: unknown venue "nips"' }]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
