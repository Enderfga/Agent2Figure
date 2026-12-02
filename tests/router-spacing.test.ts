import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { auditSvg, type CompileResult, compileFigureSpec, resolveSpecMinFontPt } from '../src/index.js';
import { EDGE_CLEARANCE, MIN_CONNECTED_GAP, MIN_TERMINAL_RUN, edgeLabelBox } from '../src/compiler/edge-geometry.js';
import type { Rect } from '../src/compiler/layout.js';

const EXAMPLES = path.resolve(import.meta.dirname, '../examples');

function compile(spec: unknown): CompileResult {
  const r = compileFigureSpec(spec);
  if (!r.ok) throw new Error(`invalid spec: ${r.validation.errors.join('; ')}`);
  return r;
}

function rectOf(r: CompileResult, id: string): Rect {
  const sn = r.layout.nodes.get(id);
  if (!sn) throw new Error(`no node ${id}`);
  return sn.rect;
}

const box = (id: string) => ({ id, kind: 'module', label: 'Stage' });

describe('edge-aware spacing', () => {
  it('sizes a grid column gap per row: two labels in different rows do not share a stretch', () => {
    const r = compile({
      meta: { claim: 'Grid gutters.' },
      root: { id: 'g', kind: 'grid', columns: 2, children: [box('a'), box('b'), box('c'), box('d')] },
      edges: [
        { id: 'top', from: 'a', to: 'b', label: 'compile' },
        { id: 'bottom', from: 'd', to: 'c', label: 'audit + review' },
      ],
    });
    const a = rectOf(r, 'a');
    const b = rectOf(r, 'b');
    const c = rectOf(r, 'c');
    const colGap = b.x - (a.x + a.w);
    const rowGap = c.y - (a.y + a.h);
    const wide = edgeLabelBox('audit + review', r.layout.scale);
    // Room for the widest label beside its run, not for a label on its own line between two runs
    expect(colGap).toBeGreaterThanOrEqual(wide.w + 2 * EDGE_CLEARANCE - 0.5);
    expect(colGap).toBeLessThan(wide.w + 2 * MIN_TERMINAL_RUN + 2 * EDGE_CLEARANCE - 0.5);
    // Nothing crosses between the rows: their gap is not widened for the column gap's labels
    expect(rowGap).toBeLessThan(colGap / 2);
  });

  it('sizes a row gap per stretch: labeled connectors between different rows of two columns do not share one', () => {
    const columns = (edges: Array<Record<string, string>>) =>
      compile({
        meta: { claim: 'Row gutter between columns.' },
        root: {
          id: 'row',
          kind: 'row',
          children: [
            { id: 'L', kind: 'col', children: [box('a1'), box('a2'), box('a3')] },
            { id: 'R', kind: 'col', children: [box('b1'), box('b2'), box('b3')] },
          ],
        },
        edges,
      });
    const gap = (r: CompileResult) => rectOf(r, 'R').x - (rectOf(r, 'L').x + rectOf(r, 'L').w);
    const one = columns([{ id: 'top', from: 'a1', to: 'b1', label: 'audit + review' }]);
    const two = columns([
      { id: 'top', from: 'a1', to: 'b1', label: 'audit + review' },
      { id: 'bottom', from: 'a3', to: 'b3', label: 'compile' },
    ]);
    expect(gap(two)).toBeLessThanOrEqual(gap(one) + 0.5);
    // Unlabeled parallel connectors each keep their own stretch too: no lane per connector
    const many = columns([
      { id: 'e1', from: 'a1', to: 'b1' },
      { id: 'e2', from: 'a2', to: 'b2' },
      { id: 'e3', from: 'a3', to: 'b3' },
    ]);
    expect(gap(many)).toBeLessThanOrEqual(gap(columns([])) + 0.5);
  });

  it('still reserves a label line when two labeled connectors pass the same stretch', () => {
    const r = compile({
      meta: { claim: 'Row gutter.' },
      root: { id: 'row', kind: 'row', children: [box('a'), box('b')] },
      edges: [
        { id: 'fwd', from: 'a', to: 'b', label: 'audit + review' },
        { id: 'back', from: 'b', to: 'a', label: 'compile' },
      ],
    });
    const gap = rectOf(r, 'b').x - (rectOf(r, 'a').x + rectOf(r, 'a').w);
    const wide = edgeLabelBox('audit + review', r.layout.scale);
    expect(gap).toBeGreaterThanOrEqual(wide.w + 2 * MIN_TERMINAL_RUN + 2 * EDGE_CLEARANCE - 0.5);
  });

  it('does not let an alignment snap shorten a connector between stacked neighbours', () => {
    // The decoder stack's first block sits 5px off the softmax row; snapping it level used to eat
    // into the gap kept for the arrow into the next block
    const raw = JSON.parse(fs.readFileSync(path.join(EXAMPLES, 'multimodal-transformer.spec.json'), 'utf-8'));
    const r = compile(raw);
    const masked = rectOf(r, 'dec_masked');
    const cross = rectOf(r, 'dec_cross');
    expect(cross.y - (masked.y + masked.h)).toBeGreaterThanOrEqual(MIN_CONNECTED_GAP - 0.05);
  });

  it('aligns two leaves by moving the other one when the first has no room in its parent', () => {
    // Laid out left to right, the environment sits at the top of its column and cannot move up;
    // the policy moves down instead. (Top to bottom, the two are no longer side by side.)
    const raw = JSON.parse(fs.readFileSync(path.resolve(import.meta.dirname, 'fixtures/new-user-tb-direction-probe.json'), 'utf-8'));
    delete raw.meta.direction;
    const r = compile(raw);
    const env = rectOf(r, 'env');
    const policy = rectOf(r, 'policy');
    expect(env.y + env.h / 2).toBeCloseTo(policy.y + policy.h / 2, 1);
  });

  it('shifts an unframed column within its row to line a leaf up with one in another panel', () => {
    // The task instruction sits at the foot of the input column, 7.5px off the action decoder in
    // the panel beside it; neither has room in its own parent, so the whole input column shifts
    const raw = JSON.parse(fs.readFileSync(path.join(EXAMPLES, 'hybrid-robot-worldmodel.spec.json'), 'utf-8'));
    const r = compile(raw);
    const ink = (id: string) => r.layout.nodes.get(id)!.anchorRect;
    const cy = (id: string) => ink(id).y + ink(id).h / 2;
    expect(cy('lang_goal')).toBeCloseTo(cy('action_head'), 1);
    // The observation moved with it and stays inside the row
    const row = rectOf(r, 'root_row');
    const col = rectOf(r, 'inputs_col');
    expect(col.y).toBeGreaterThanOrEqual(row.y - 0.5);
    expect(col.y + col.h).toBeLessThanOrEqual(row.y + row.h + 0.5);
  });

  it('does not shift content off-centre inside a frame for an alignment', () => {
    // The pipeline's evidence/planner row is centred over the FigureSpec card in its panel: lining
    // the evidence box up with the contract box in the panel below would push it off-centre
    const raw = JSON.parse(fs.readFileSync(path.join(EXAMPLES, 'agent2figure-pipeline.spec.json'), 'utf-8'));
    const r = compile(raw);
    const paper = r.layout.nodes.get('paper_io')!;
    const row = r.layout.nodes.get(paper.parentId!)!.rect;
    const spec = rectOf(r, 'figurespec_code');
    expect(row.x + row.w / 2).toBeCloseTo(spec.x + spec.w / 2, 0);
  });

  it('lines up every pair the audit would report as almost aligned', () => {
    // The video figure at its own width: the loss card's centre sat 1.1px off the latent cube and
    // the flow field beside it, below the old 1.5px snap threshold but past the audit's 1px
    const raw = JSON.parse(fs.readFileSync(path.join(EXAMPLES, 'video-world-model.spec.json'), 'utf-8'));
    const r = compile(raw);
    const ink = (id: string) => r.layout.nodes.get(id)!.anchorRect;
    const cy = (id: string) => ink(id).y + ink(id).h / 2;
    expect(cy('loss_code')).toBeCloseTo(cy('flow_dit'), 1);
    expect(cy('loss_code')).toBeCloseTo(cy('latent_cube'), 1);
    const audit = auditSvg(r.svg);
    expect(audit.issues.filter((i) => i.code === 'alignment_error').map((i) => i.message)).toEqual([]);
  });

  it('sets a near-aligned pair clearly apart when neither can move onto the other line', () => {
    // The video figure at 12 pt type: the latent cube cannot rise to the flow field's midline (the
    // connector into it from the encoder keeps its gap) and the flow field has no room to drop: the
    // cube moves the other way
    const raw = JSON.parse(fs.readFileSync(path.resolve(EXAMPLES, '../tests/fixtures/typography-print-scale-fixpoint.json'), 'utf-8'));
    const r = compile(raw);
    const ink = (id: string) => r.layout.nodes.get(id)!.anchorRect;
    const cy = (id: string) => ink(id).y + ink(id).h / 2;
    expect(Math.abs(cy('latent_cube') - cy('flow_dit'))).toBeGreaterThan(12);
    expect(r.layout.nodes.get('latent_cube')!.rect.y - (rectOf(r, 'enc_row').y + rectOf(r, 'enc_row').h)).toBeGreaterThanOrEqual(MIN_CONNECTED_GAP - 0.05);
  });

  it('asks only for room to pass when a connector runs over the children under a header', () => {
    // The skip connector from the adder runs over the huge block to the next node outside the
    // panel: the lane under the panel's title holds the run and its clearance, not an arrow's run
    const raw = JSON.parse(fs.readFileSync(path.resolve(import.meta.dirname, 'fixtures/routing-tiny-huge-nodes.json'), 'utf-8'));
    const r = compile(raw);
    const bare = compile({ ...raw, edges: raw.edges.filter((e: { kind?: string }) => e.kind !== 'residual') });
    const huge = rectOf(r, 'huge');
    const skip = r.edges.find((e) => e.spec.from === 'op1' && e.spec.to !== 'huge')!;
    const top = Math.min(...skip.points.map((p) => p.y));
    expect(huge.y - top).toBeGreaterThanOrEqual(EDGE_CLEARANCE - 0.5);
    // The lane adds two clearances under the header, not an arrow's run and a lane
    const lane = huge.y - rectOf(r, 'p').y - (rectOf(bare, 'huge').y - rectOf(bare, 'p').y);
    expect(lane).toBeGreaterThan(0);
    expect(lane).toBeLessThanOrEqual(2 * EDGE_CLEARANCE + 0.5);
  });

  it('reserves no label room in a gap for a connector whose ends do not face across it', () => {
    // The conditioning embedding sits below the denoiser: its labeled connector turns up into the
    // U-Net from below, its label beside that run, and the gutter between the panels needs no room
    const raw = JSON.parse(fs.readFileSync(path.resolve(import.meta.dirname, 'fixtures/new-user-tokenizer-trapezoid.json'), 'utf-8'));
    const r = compile(raw);
    const gap = rectOf(r, 'denoise_panel').x - (rectOf(r, 'cond_panel').x + rectOf(r, 'cond_panel').w);
    expect(gap).toBeLessThan(edgeLabelBox('cross-attn', r.layout.scale).w);
    expect(r.routing.filter((d) => d.code === 'label_crowded')).toEqual([]);
  });

  it('prints at full size when a connector routed around the content would widen its canvas', () => {
    // A connector wrapping around the right of content that fits the target width uses the canvas
    // margin; it widened the canvas by 3px and printed the figure at 99.8%
    const raw = JSON.parse(fs.readFileSync(path.resolve(import.meta.dirname, 'fixtures/coverage-primitive-variants-b.json'), 'utf-8'));
    const r = compile(raw);
    expect(r.layout.print.printScale).toBe(1);
    // The canvas is as wide as its content needs, never wider than the target width
    expect(r.layout.width).toBeLessThanOrEqual(r.layout.print.budgetPx);
  });

  it('lays content out narrower when a connector beside it would not fit in the margin', () => {
    // A loop out of the last block's right side sits beside content that just fits the target
    // width; the figure reflows instead of printing shrunk with an overflow warning
    const row = ['Patch embedding stage', 'Spatial attention', 'Temporal attention', 'Feed-forward network', 'Output projection'];
    const r = compile({
      meta: { claim: 'A loop beside full-width content.', targetWidthMm: 149 },
      root: {
        id: 'c',
        kind: 'col',
        children: [
          { id: 'r1', kind: 'row', children: row.map((label, i) => ({ id: `a${i + 1}`, kind: 'module', label })) },
          { id: 'b', kind: 'module', label: 'Loss' },
        ],
      },
      edges: [
        ...[1, 2, 3, 4].map((i) => ({ from: `a${i}`, to: `a${i + 1}` })),
        { id: 'back', from: 'b', to: 'a5', fromSide: 'right', toSide: 'right' },
      ],
    });
    expect(r.layout.print.printScale).toBe(1);
    // The canvas is as wide as its content needs, never wider than the target width
    expect(r.layout.width).toBeLessThanOrEqual(r.layout.print.budgetPx);
    expect(r.layout.warnings).toEqual([]);
  });

  it('keeps the flagship pipeline example legible at print width', () => {
    const raw = JSON.parse(fs.readFileSync(path.join(EXAMPLES, 'agent2figure-pipeline.spec.json'), 'utf-8'));
    const r = compile(raw);
    const report = auditSvg(r.svg, { targetWidthMm: r.spec.meta.targetWidthMm, minFontPt: resolveSpecMinFontPt(r.spec) });
    expect(report.issues.filter((i) => i.code === 'small_font')).toEqual([]);
  });
});
