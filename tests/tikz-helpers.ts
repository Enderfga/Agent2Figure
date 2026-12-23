import fs from 'node:fs';
import { afterAll } from 'vitest';
import { compileFigureSpec } from '../src/compiler/index.js';
import { type TikzExport, exportTikz } from '../src/export/tikz/index.js';
import { tmpDir } from './cli-helpers.js';

/** A temporary folder, removed when the test file is done. */
const folders: string[] = [];
afterAll(() => {
  for (const dir of folders.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});
export function tempDir(prefix: string): string {
  const dir = tmpDir(prefix);
  folders.push(dir);
  return dir;
}

type Compiled = Extract<ReturnType<typeof compileFigureSpec>, { ok: true }>;

/** Compiles a spec and exports it as LaTeX; `edit` changes the drawing on the way, as a new primitive would. */
export function tikzOf(raw: unknown, edit: (svg: string) => string = (s) => s): TikzExport & { compiled: Compiled; drawing: string } {
  const compiled = compileFigureSpec(raw, { interchange: true });
  if (!compiled.ok) throw new Error(`spec failed validation: ${compiled.validation.errors.join('; ')}`);
  const drawing = edit(compiled.interchangeSvg!);
  const out = exportTikz({ ...compiled, interchangeSvg: drawing });
  return { ...out, compiled, drawing };
}

/** A figure of one row of nodes, the first two connected. */
export const row = (...children: Record<string, unknown>[]) => ({
  meta: { title: 'T', claim: 'A test figure.' },
  root: { id: 'r', kind: 'row', children },
  edges: children.length > 1 ? [{ id: 'e', from: children[0].id, to: children[1].id }] : [],
});

export const svgUri = (inner: string, viewBox = '0 0 40 40') =>
  `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox}">${inner}</svg>`)}`;
