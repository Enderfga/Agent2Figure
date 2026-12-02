import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RoutingDiagnostic } from '../src/compiler/router.js';

/**
 * The shared jobs behind the CLI and MCP. --strict fails on edges the router could not draw, not
 * only on audit violations: hard routing diagnostics are rare in practice (validation rejects the
 * common cause, an edge to an enclosing container), so the compile result is given one here. The
 * audit runs at the width the figure prints at, which is narrower than the target for small
 * content; the compile result's root width is set here to stand for content that fills it.
 */

const injected: RoutingDiagnostic[] = [];
let rootWidthMm: number | undefined;

vi.mock('../src/compiler/index.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../src/compiler/index.js')>();
  return {
    ...real,
    compileFigureSpec: (...args: Parameters<typeof real.compileFigureSpec>) => {
      const r = real.compileFigureSpec(...args);
      if (r.ok) r.routing = [...r.routing, ...injected];
      if (r.ok && rootWidthMm !== undefined) r.svg = r.svg.replace(/(<svg\b[^>]*\swidth=")[0-9.]+mm"/, `$1${rootWidthMm}mm"`);
      return r;
    },
  };
});

const { hardRoutingProblems, runAuditJob, runCompileJob, runPatchJob } = await import('../src/jobs.js');

const SPEC = {
  meta: { claim: 'c' },
  root: { id: 'r', kind: 'row', children: [{ id: 'a', kind: 'module', label: 'A' }, { id: 'b', kind: 'module', label: 'B' }] },
  edges: [{ id: 'e1', from: 'a', to: 'b' }],
};

function specFile(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'a2f-strict-'));
  const file = path.join(dir, 'fig.spec.json');
  fs.writeFileSync(file, JSON.stringify(SPEC));
  return file;
}

afterEach(() => {
  injected.length = 0;
  rootWidthMm = undefined;
});

describe('--strict and routing', () => {
  it('lists only hard routing diagnostics', () => {
    expect(
      hardRoutingProblems([
        { edgeId: 'e1', severity: 'hard', code: 'route_failed', message: '' },
        { edgeId: 'e2', severity: 'soft', code: 'label_crowded', message: '' },
      ]),
    ).toEqual(['edge "e1" was not drawn (route_failed)']);
  });

  it('fails a compile under --strict when an edge was not drawn, and only warns without it', async () => {
    const file = specFile();
    injected.push({ edgeId: 'e1', severity: 'hard', code: 'route_failed', message: 'no route' });
    const strict = await runCompileJob({ specPath: file, strict: true });
    expect(strict.ok).toBe(false);
    expect(strict.failures).toContain('edge "e1" was not drawn (route_failed) (--strict)');
    const lax = await runCompileJob({ specPath: file, audit: true });
    expect(lax.ok).toBe(true);
    injected.length = 0;
    expect((await runCompileJob({ specPath: file, strict: true })).ok).toBe(true);
  });

  it('fails a strict patch recompile the same way and says why', async () => {
    const file = specFile();
    injected.push({ edgeId: 'e1', severity: 'hard', code: 'edge_to_ancestor', message: 'x' });
    const patch = { ops: [{ op: 'update_node', id: 'a', patch: { label: 'A2' } }] };
    const r = await runPatchJob({ specPath: file, patch, compileDir: path.join(path.dirname(file), 'out'), strict: true });
    expect(r.ok).toBe(false);
    expect(r.failures).toEqual(['edge "e1" was not drawn (edge_to_ancestor) (--strict)']);
  });
});

describe('print size of an audit', () => {
  it('has one shape in compile results, audit.json and the standalone audit, with the resolved source', async () => {
    const file = specFile();
    // The figure fills its target width (the root width stands for content that fills it)
    rootWidthMm = 140;
    const r = await runCompileJob({ specPath: file, audit: true, venue: 'neurips' });
    expect(r.print).toMatchObject({ targetWidthMm: 140, widthSource: '--venue neurips', printedWidthMm: 140, minFontPt: 7 });
    const expected = { widthMm: 140, source: '--venue neurips', minFontPt: 7, targetWidthMm: 140 };
    expect(r.audit!.print).toEqual(expected);
    expect(JSON.parse(fs.readFileSync(r.files.audit, 'utf-8')).print).toEqual(expected);
    const standalone = runAuditJob(r.files.svg, {});
    expect(standalone.report.print).toEqual({ widthMm: 140, source: 'SVG root width', minFontPt: 7, targetWidthMm: 140 });
    expect(standalone.print).toBe(standalone.report.print);
    expect(runAuditJob(r.files.svg, { widthMm: 174 }).report.print).toMatchObject({ widthMm: 174, source: 'explicit width' });
  });

  it('audits a figure narrower than its target at the width it prints at', async () => {
    const file = specFile();
    // Two small modules print far narrower than the default target
    const r = await runCompileJob({ specPath: file, audit: true });
    const w = r.print!.printedWidthMm;
    expect(w).toBeLessThan(100);
    expect(r.print).toMatchObject({ targetWidthMm: 174, printedWidthMm: w });
    expect(r.audit!.print).toEqual({ widthMm: w, source: 'content width (target from default)', minFontPt: 7, targetWidthMm: 174 });
    const standalone = runAuditJob(r.files.svg, {});
    expect(standalone.print).toMatchObject({ widthMm: w, source: 'SVG root width', targetWidthMm: 174 });
    // Font sizes are measured at the printed width: the same pixels are smaller on a narrower page.
    const atTarget = runAuditJob(r.files.svg, { widthMm: 174 });
    expect(standalone.report.metrics.minEffectiveFontPt!).toBeLessThan(atTarget.report.metrics.minEffectiveFontPt!);
  });
});
