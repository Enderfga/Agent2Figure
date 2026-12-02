#!/usr/bin/env node
/**
 * Cross-platform build: removes dist/, compiles with the project's TypeScript, then marks the two
 * bin entries executable (a no-op on Windows, where npm writes .cmd shims instead).
 *
 *   node scripts/build.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST = path.join(ROOT, 'dist');
const BINS = ['dist/bin/cli.js', 'dist/bin/mcp-server.js'];

fs.rmSync(DIST, { recursive: true, force: true });

const require = createRequire(import.meta.url);
const tsc = require.resolve('typescript/bin/tsc');
const result = spawnSync(process.execPath, [tsc, '-p', path.join(ROOT, 'tsconfig.json')], { cwd: ROOT, stdio: 'inherit' });
if (result.error) {
  console.error(`build: could not run the TypeScript compiler: ${result.error.message}`);
  process.exit(1);
}
if (result.status !== 0) process.exit(result.status ?? 1);

if (process.platform !== 'win32') {
  for (const rel of BINS) {
    const file = path.join(ROOT, rel);
    if (!fs.existsSync(file)) {
      console.error(`build: expected ${rel} after compiling, but it is missing`);
      process.exit(1);
    }
    fs.chmodSync(file, 0o755);
  }
}
