/**
 * The auditor on figures the compiler draws: what it must report there, and the drawing conventions
 * it must not mistake for defects (drop shadows, edges into frameless groups, the plain arrow).
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { MINIMAL_SPEC_TEXT } from '../src/commands/language.js';
import { parseSourceText } from '../src/spec/source.js';
import { auditSvg, compileFigureSpec } from '../src/index.js';
import { solveLayout } from '../src/compiler/layout.js';
import { routeEdgesDetailed } from '../src/compiler/router.js';
import { emitSvg } from '../src/compiler/svg-emit.js';
import { validateFigureSpec } from '../src/spec/validate.js';
import { parseXml } from '../src/audit/svg-dom.js';
import { buildScene } from '../src/audit/svg-scene.js';

const ROOT = path.resolve(import.meta.dirname, '..');

function compiledAudit(raw: unknown, assetBaseDir?: string) {
  const res = compileFigureSpec(raw, assetBaseDir ? { assetBaseDir } : undefined);
  if (!res.ok) throw new Error(`compile failed: ${JSON.stringify(res.validation.errors)}`);
  return auditSvg(res.svg);
}

function auditFile(rel: string) {
  const file = path.join(ROOT, rel);
  return compiledAudit(JSON.parse(fs.readFileSync(file, 'utf-8')), path.dirname(file));
}

const issues = (r: ReturnType<typeof auditSvg>, code: string) => r.issues.filter((i) => i.code === code);

describe('audit of compiled figures', () => {
  it('reads the trapezoids of the minimal template by their outline, not their drop shadow', () => {
    const r = compiledAudit(parseSourceText(MINIMAL_SPEC_TEXT).value);
    expect(issues(r, 'alignment_error')).toEqual([]);
    expect(r.passedHard).toBe(true);
  });

  it('finds no misalignment in the hybrid example (shadowed hero modules beside plain ones)', () => {
    const r = auditFile('examples/hybrid-robot-worldmodel.spec.json');
    // The dynamics stack: the shadowed Flow-Matching DiT between two plain modules
    const stack = new Set(['vis_tok', 'flow_dit', 'action_head']);
    const inStack = (i: { elementId?: string; relatedIds?: string[] }) => [i.elementId, ...(i.relatedIds ?? [])].every((id) => id !== undefined && stack.has(id));
    expect(issues(r, 'alignment_error').filter(inStack)).toEqual([]);
    expect(issues(r, 'edge_misaligned').filter(inStack)).toEqual([]);
  });

  it("reads a token strip by its chip row, not by the attention arcs above it", () => {
    const row = (frameless: boolean) => ({
      version: '1.0',
      meta: { title: '', claim: 'Tokens beside a module', targetWidthMm: 120 },
      root: {
        id: 'r',
        kind: 'row',
        align: 'center',
        gap: 'lg',
        children: [
          { id: 'enc', kind: 'module', label: 'Encoder', role: 'primary' },
          { id: 'tok', kind: 'token_seq', label: 'Tokens', attentionArcs: true, frameless, groups: [{ count: 6, role: 'aux' }] },
          { id: 'dec', kind: 'module', label: 'Decoder', role: 'trainable' },
        ],
      },
      edges: [
        { id: 'e1', from: 'enc', to: 'tok', kind: 'flow' },
        { id: 'e2', from: 'tok', to: 'dec', kind: 'flow' },
      ],
    });
    for (const frameless of [true, false]) {
      const res = compileFigureSpec(row(frameless));
      if (!res.ok) throw new Error(JSON.stringify(res.validation.errors));
      const r = auditSvg(res.svg);
      expect(issues(r, 'alignment_error').map((i) => i.message), `frameless ${frameless}`).toEqual([]);
      expect(r.passedHard).toBe(true);
      expect(res.svg).toContain('class="a2f-decoration"');
    }
    // The teaser's token strip in a row of photos and modules
    const teaser = issues(auditFile('examples/teaser-world-policy.spec.json'), 'alignment_error');
    expect(teaser.map((i) => i.message)).toEqual([]);
  });

  it("counts a filmstrip's timeline arrowhead as part of its drawing", () => {
    // At NeurIPS width (the README Quick Start) and at the spec's own width
    for (const widthMm of [140, undefined]) {
      const spec = JSON.parse(fs.readFileSync(path.join(ROOT, 'examples/video-world-model.spec.json'), 'utf-8'));
      if (widthMm) spec.meta.targetWidthMm = widthMm;
      const r = compiledAudit(spec, path.join(ROOT, 'examples'));
      const film = (i: { elementId?: string; relatedIds?: string[] }) => [i.elementId, ...(i.relatedIds ?? [])].some((id) => id === 'video_in' || id === 'video_out');
      expect(issues(r, 'ink_annotation_mismatch').map((i) => i.message), `${widthMm}`).toEqual([]);
      expect(issues(r, 'alignment_error').filter(film).map((i) => i.message), `${widthMm}`).toEqual([]);
    }
  });

  it("declares a GNN graph's ink to the arrowheads of its vector arrows, not past them", () => {
    for (const frameless of [true, false]) {
      const res = compileFigureSpec({
        version: '1.0',
        meta: { claim: 'A pocket GNN' },
        root: { id: 'r', kind: 'row', children: [{ id: 'g', kind: 'graph', style: 'gnn', label: 'Pocket GNN', frameless, role: 'frozen' }] },
        edges: [],
      });
      if (!res.ok) throw new Error(JSON.stringify(res.validation.errors));
      const parsed = parseXml(res.svg);
      const node = buildScene(parsed.root!, parsed.byId).nodes.find((n) => n.id === 'g')!;
      if (frameless) {
        // The drawing is the graph itself: its declared box is what is drawn, within half a pixel
        const [d, k] = [node.declaredInk!, node.ink!];
        for (const [a, b] of [
          [d.x, k.x],
          [d.y, k.y],
          [d.x + d.w, k.x + k.w],
          [d.y + d.h, k.y + k.h],
        ]) expect(Math.abs(a - b), JSON.stringify({ d, k })).toBeLessThanOrEqual(0.6);
      }
      expect(issues(auditSvg(res.svg), 'ink_annotation_mismatch')).toEqual([]);
    }
  });

  it('attaches an edge into a frameless group where the router drew it, on a member', () => {
    const r = auditFile('tests/fixtures/probe-op-stack-stretch.json');
    expect(issues(r, 'dangling_endpoint')).toEqual([]);
    expect(r.passedHard).toBe(true);
    const fuzz = auditFile('tests/fixtures/probe-fuzz-mixed-primitives.json');
    expect(issues(fuzz, 'dangling_endpoint')).toEqual([]);
  });

  it('fails a figure with an edge the router could not draw', () => {
    // Validation rejects an edge into an enclosing container; a caller that skips it still gets a
    // figure from the router and emitter, with that edge undrawn
    const spec = validateFigureSpec(JSON.parse(fs.readFileSync(path.join(ROOT, 'tests/fixtures/routing-away-edges.json'), 'utf-8'))).spec!;
    spec.edges.push({ ...spec.edges[0], id: 'bad', from: 'c2', to: 'P', fromSide: 'auto', toSide: 'auto', label: undefined });
    const layout = solveLayout(spec);
    const routed = routeEdgesDetailed(spec, layout);
    const r = auditSvg(emitSvg(spec, layout, routed.edges, { includeMetadata: true }));
    const undrawn = issues(r, 'edge_not_drawn');
    expect(undrawn).toHaveLength(1);
    expect(undrawn[0]).toMatchObject({ severity: 'hard', relatedIds: ['c2', 'P'] });
    expect(r.passedHard).toBe(false);
  });

  it('reports a norm drawn as literal \\|x\\|', () => {
    const r = auditFile('tests/fixtures/typography-math-probe.json');
    expect(issues(r, 'unrendered_markup').map((i) => i.elementId)).toContain('p_norm');
  });

  it('asks no legend entry for the plain flow arrow', () => {
    for (const rel of ['examples/agent2figure-pipeline.spec.json', 'examples/multimodal-transformer.spec.json', 'tests/fixtures/venue-nature-two-column.json']) {
      const edgeStyles = issues(auditFile(rel), 'legend_missing_entry').filter((i) => /edge style/.test(i.message));
      expect(edgeStyles, rel).toEqual([]);
    }
  });
});
