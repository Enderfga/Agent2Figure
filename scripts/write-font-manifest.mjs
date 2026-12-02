#!/usr/bin/env node
/**
 * Writes assets/fonts/fonts.json, the font registry (src/compiler/fonts.ts) for the Python
 * exporters (extras/export_pptx.py, extras/chart/chart_style.py). Run after `npm run build`;
 * tests/fonts.test.ts fails when the file and the registry differ.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { fontManifest } = await import(pathToFileURL(path.join(ROOT, 'dist/src/compiler/fonts.js')).href);
const out = path.join(ROOT, 'assets/fonts/fonts.json');
fs.writeFileSync(out, `${JSON.stringify(fontManifest(), null, 2)}\n`, 'utf-8');
console.log(`wrote ${path.relative(ROOT, out)}`);
