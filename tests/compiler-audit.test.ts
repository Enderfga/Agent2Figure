import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  applyFigurePatch,
  applyThemeConfigToRawSpec,
  auditSvg,
  buildAgent2FigureWorkflowSpec,
  compileFigureSpec,
  deriveRoleStyle,
  getPalette,
  indexEvidenceFromFile,
  indexEvidenceFromText,
  recordRoundSnapshot,
  renderSvgToPng,
  resolveSpecMinFontPt,
  restoreBestSpec,
  validateFigureSpec,
  VENUE_PRESETS,
} from '../src/index.js';

const EXAMPLES_DIR = path.resolve(import.meta.dirname, '../examples');

interface SpecTreeNode {
  id?: string;
  kind?: string;
  src?: string;
  children?: SpecTreeNode[];
}

/** Asset nodes the spec describes only by a prompt; without a generated image they draw a placeholder. */
function promptOnlyAssetIds(node: SpecTreeNode): string[] {
  const own = node.kind === 'asset' && !node.src && node.id ? [node.id] : [];
  return [...own, ...(node.children ?? []).flatMap(promptOnlyAssetIds)];
}

/**
 * The hard issues of an audit apart from the placeholders of prompt-only assets. The examples ship
 * no generated images, so each such asset must be reported as unresolved, exactly once.
 */
function hardIssuesBesidesPlaceholders(audit: ReturnType<typeof auditSvg>, raw: { root: SpecTreeNode }) {
  const placeholders = audit.issues.filter((i) => i.code === 'unresolved_asset').map((i) => i.elementId);
  expect(placeholders.sort()).toEqual(promptOnlyAssetIds(raw.root).sort());
  return audit.issues.filter((i) => i.severity === 'hard' && i.code !== 'unresolved_asset');
}

describe('FigureSpec schema & semantic validation', () => {
  it('rejects raw coordinates (x/y/width/height) on nodes', () => {
    const bad = {
      version: '1.0',
      meta: { claim: 'test' },
      root: { id: 'a', kind: 'module', label: 'A', x: 100, y: 200 },
      edges: [],
    };
    const res = validateFigureSpec(bad);
    expect(res.validation.valid).toBe(false);
    expect(res.validation.errors.join(' ')).toContain('coordinate-free');
  });

  it('rejects dangling edge endpoints before compilation', () => {
    const bad = {
      version: '1.0',
      meta: { claim: 'test' },
      root: {
        id: 'r',
        kind: 'row',
        children: [{ id: 'a', kind: 'module', label: 'Encoder' }],
      },
      edges: [{ id: 'e1', from: 'a', to: 'nonexistent', kind: 'flow' }],
    };
    const res = validateFigureSpec(bad);
    expect(res.validation.valid).toBe(false);
    expect(res.validation.errors[0]).toContain('dangling');
  });
});

describe('Deterministic geometry compiler & SVG auditor', () => {
  it('compiles multimodal-transformer example deterministically with zero hard defects', () => {
    const raw = JSON.parse(fs.readFileSync(path.join(EXAMPLES_DIR, 'multimodal-transformer.spec.json'), 'utf-8'));
    const r1 = compileFigureSpec(raw);
    const r2 = compileFigureSpec(raw);
    expect(r1.ok).toBe(true);
    expect(r2.ok).toBe(true);
    if (!r1.ok || !r2.ok) return;

    // Exact byte-for-byte determinism
    expect(r1.svg).toBe(r2.svg);

    // Render fast via resvg
    const png = renderSvgToPng(r1.svg, { scale: 2 });
    expect(png.subarray(0, 4).toString('hex')).toBe('89504e47');

    // External SVG structural audit (E_ext)
    const audit = auditSvg(r1.svg, { targetWidthMm: 174, runDensityScreen: true });
    expect(audit.passedHard).toBe(true);
    expect(audit.metrics.perShapeOverlap).toBe(0);
    expect(audit.metrics.danglingEndpoints).toBe(0);
    expect(audit.metrics.nonOrthogonalConnectors).toBe(0);
    expect(audit.metrics.canvasOverflows).toBe(0);
  });

  it('compiles agent2figure-pipeline 2x2 overview with zero hard defects', () => {
    const raw = JSON.parse(fs.readFileSync(path.join(EXAMPLES_DIR, 'agent2figure-pipeline.spec.json'), 'utf-8'));
    const r = compileFigureSpec(raw);
    expect(r.ok).toBe(true);
    if (!r.ok) return;

    const audit = auditSvg(r.svg, { targetWidthMm: 174, runDensityScreen: true });
    expect(audit.passedHard).toBe(true);
    expect(audit.metrics.perShapeOverlap).toBe(0);
    expect(audit.metrics.danglingEndpoints).toBe(0);
    expect(audit.metrics.nonOrthogonalConnectors).toBe(0);
    expect(audit.metrics.connectorCrossings).toBe(0);
    expect(audit.metrics.labelCollisions).toBe(0);
  });

  it('snaps overlapping-span cross-panel connectors straight and keeps edge labels collision-free', () => {
    const raw = JSON.parse(fs.readFileSync(path.join(EXAMPLES_DIR, 'hybrid-robot-worldmodel.spec.json'), 'utf-8'));
    const r = compileFigureSpec(raw);
    expect(r.ok).toBe(true);
    if (!r.ok) return;

    // Both obs_scene->vis_tok (e1) and flow_dit->pred_rollout (e5) should snap straight (2 points, zero Z-jog)
    const e1 = r.edges.find((e) => e.id === 'e1')!;
    const e5 = r.edges.find((e) => e.id === 'e5')!;
    expect(e1.points.length).toBe(2);
    expect(e5.points.length).toBe(2);

    const audit = auditSvg(r.svg, { targetWidthMm: 174, runDensityScreen: true });
    expect(hardIssuesBesidesPlaceholders(audit, raw)).toEqual([]);
    expect(audit.metrics.labelCollisions).toBe(0);
    expect(audit.metrics.perShapeOverlap).toBe(0);
    expect(audit.metrics.danglingEndpoints).toBe(0);
  });

  it('compiles all 7 rich visual-structural primitives (trapezoid, volume3d, graph, flow_field, token_seq, trajectory, density) with zero hard defects', () => {
    for (const file of ['teaser-world-policy.spec.json', 'video-world-model.spec.json', 'bio-protein-design.spec.json']) {
      const raw = JSON.parse(fs.readFileSync(path.join(EXAMPLES_DIR, file), 'utf-8'));
      const r = compileFigureSpec(raw);
      expect(r.ok).toBe(true);
      if (!r.ok) continue;
      const audit = auditSvg(r.svg, { targetWidthMm: 174, runDensityScreen: true });
      expect(hardIssuesBesidesPlaceholders(audit, raw), file).toEqual([]);
      expect(audit.metrics.perShapeOverlap).toBe(0);
      expect(audit.metrics.danglingEndpoints).toBe(0);
      expect(audit.metrics.nonOrthogonalConnectors).toBe(0);
      expect(audit.metrics.labelCollisions).toBe(0);
    }
  });

  it('auditor detects synthetic overlaps, dangling endpoints, and diagonal connectors', () => {
    const badSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 200" width="400" height="200">
      <g class="a2f-node l2" data-a2f-id="a"><rect class="a2f-shape" x="20" y="20" width="100" height="50"/></g>
      <g class="a2f-node l2" data-a2f-id="b"><rect class="a2f-shape" x="90" y="30" width="100" height="50"/></g>
      <g class="a2f-edge l2" data-a2f-edge="e1" data-from="a" data-to="b"><path d="M 10 10 L 250 150"/></g>
    </svg>`;
    const audit = auditSvg(badSvg, { targetWidthMm: 174 });
    expect(audit.passedHard).toBe(false);
    expect(audit.metrics.perShapeOverlap).toBeGreaterThan(0);
    expect(audit.metrics.danglingEndpoints).toBeGreaterThan(0);
    expect(audit.metrics.nonOrthogonalConnectors).toBeGreaterThan(0);
  });
});

describe('Typed FigureSpec patching', () => {
  it('applies node updates, node removal with edge cleanup, and recompiles cleanly', () => {
    const raw = JSON.parse(fs.readFileSync(path.join(EXAMPLES_DIR, 'multimodal-transformer.spec.json'), 'utf-8'));
    const v = validateFigureSpec(raw);
    expect(v.validation.valid).toBe(true);
    if (!v.spec) return;

    const patched = applyFigurePatch(v.spec, {
      rationale: 'Simplify output label and switch palette',
      ops: [
        { op: 'update_meta', patch: { palette: 'austere', density: 'compact' } },
        { op: 'update_node', id: 'fusion', patch: { label: 'Joint Fusion' } },
        { op: 'remove_node', id: 'output_io' },
      ],
    });
    expect(patched.ok).toBe(true);
    if (!patched.ok) return;

    expect(patched.spec.meta.palette).toBe('austere');
    // Edge e11 pointing to removed node output_io must be auto-cleaned
    expect(patched.spec.edges.find((e) => e.to === 'output_io')).toBeUndefined();

    const compiled = compileFigureSpec(patched.spec);
    expect(compiled.ok).toBe(true);
    if (!compiled.ok) return;
    const audit = auditSvg(compiled.svg, { targetWidthMm: 174 });
    expect(audit.passedHard).toBe(true);
  });
});

describe('Evidence indexing & clawo workflow builder', () => {
  it('extracts LaTeX sections, equations, and ranks by caption relevance', () => {
    const tex = `
\\section{Introduction}
Deep neural networks have transformed perception tasks in recent years.
\\section{Method}
Our Cross-Modal Fusion module aligns visual patch embeddings with text tokens via gated cross-attention.
\\begin{equation}
z = \\text{CrossAttn}(Q_{\\text{text}}, K_{\\text{vis}}, V_{\\text{vis}})
\\end{equation}
An autoregressive decoder then generates output tokens conditioned on the fused latent vector.
`;
    const indexed = indexEvidenceFromText(tex, 'Cross-Modal Fusion aligns visual patches and text tokens for decoding');
    expect(indexed.units.length).toBeGreaterThanOrEqual(3);
    expect(indexed.topUnits.some((u) => u.kind === 'equation')).toBe(true);
    expect(indexed.topUnits.some((u) => u.section === 'Method')).toBe(true);
  });

  it('builds a cross-family clawo WorkflowSpec with runtime AcceptanceContract verifiers', () => {
    const wf = buildAgent2FigureWorkflowSpec({
      caption: 'Overview of method',
      evidenceUnits: [],
      workDir: '/tmp/a2f-test',
      cliBinPath: '/tmp/cli.js',
      plannerEngine: 'claude',
      reviewerEngine: 'agy',
      maxRounds: 3,
      maxBudgetUsd: 2.5,
      interactiveGate: true,
    });
    expect(wf.name).toBe('agent2figure');
    expect(wf.maxBudgetUsd).toBe(2.5);
    const nodes = wf.nodes as Array<{ id: string; kind: string; engine?: string }>;
    expect(nodes.find((n) => n.id === 'planner')?.engine).toBe('claude');
    expect(nodes.find((n) => n.id === 'cold_reader')?.engine).toBe('agy');
    expect(nodes.find((n) => n.id === 'visual_reviewer')?.engine).toBe('agy');
    expect(nodes.find((n) => n.id === 'verify_geometry')?.kind).toBe('verifier');
    expect(nodes.find((n) => n.id === 'human_direction_gate')?.kind).toBe('human_gate');
  });

  it('builds fanout multi-skeleton exploration workflow when exploreSkeletons is enabled', () => {
    const wf = buildAgent2FigureWorkflowSpec({
      caption: 'Overview of method',
      evidenceUnits: [],
      workDir: '/tmp/a2f-explore',
      cliBinPath: '/tmp/cli.js',
      plannerEngine: 'claude',
      reviewerEngine: 'agy',
      exploreSkeletons: true,
    });
    const nodes = wf.nodes as Array<{ id: string; kind: string; agents?: unknown[] }>;
    const fanout = nodes.find((n) => n.id === 'explore_skeletons');
    expect(fanout?.kind).toBe('fanout');
    expect(fanout?.agents?.length).toBe(3);
    expect(nodes.find((n) => n.id === 'select_skeleton')?.kind).toBe('agent');
  });

  it('records round snapshots and automatically rolls back to G_best on score regression', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'a2f-snap-'));
    try {
      fs.mkdirSync(path.join(tmp, 'out'), { recursive: true });
      fs.writeFileSync(path.join(tmp, 'spec.json'), JSON.stringify({ version: 'round1' }));
      fs.writeFileSync(path.join(tmp, 'out', 'audit.json'), JSON.stringify({ passedHard: true, metrics: { meanStructuralError: 0.02, minEffectiveFontPt: 7.5 } }));
      fs.writeFileSync(path.join(tmp, 'review.json'), JSON.stringify({ decision: 'FAIL', overallScore: 84 }));
      const r1 = recordRoundSnapshot(tmp);
      expect(r1.record.round).toBe(1);

      // Round 2 regresses to score 72
      fs.writeFileSync(path.join(tmp, 'spec.json'), JSON.stringify({ version: 'round2_worse' }));
      fs.writeFileSync(path.join(tmp, 'review.json'), JSON.stringify({ decision: 'FAIL', overallScore: 72 }));
      const r2 = recordRoundSnapshot(tmp);
      expect(r2.record.round).toBe(2);
      expect(r2.report.bestRound).toBe(1);

      const restored = restoreBestSpec(tmp);
      expect(restored.restored).toBe(true);
      expect(restored.bestRound).toBe(1);
      expect(JSON.parse(fs.readFileSync(path.join(tmp, 'spec.json'), 'utf-8')).version).toBe('round1');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe('Custom paper/institution themes, auto-typography, geometry, and patch ops', () => {
  it('supports showlab palette, custom hex role derivation, venue presets, and a2f.config.json merging', () => {
    const showlab = getPalette('showlab');
    expect(showlab.roles.primary.stroke).toBe('#00618E');
    expect(showlab.roles.trainable.stroke).toBe('#D95B5B');

    const custom = getPalette('warm_diagram', { primary: '#003D7C', trainable: '#EF7C00' });
    expect(custom.roles.primary.stroke).toBe('#003D7C');
    expect(custom.roles.trainable.stroke).toBe('#EF7C00');
    expect(deriveRoleStyle('#003D7C').fill).toMatch(/^#[0-9A-Fa-f]{6}$/);

    const merged = applyThemeConfigToRawSpec(
      { version: '1.0', meta: { claim: 'test' }, root: { id: 'a', kind: 'module', label: 'A' }, edges: [] },
      { palette: 'showlab', venue: 'nature_1col', customPalette: { primary: '#003D7C' } },
    ) as { meta: Record<string, unknown> };
    expect(merged.meta.palette).toBe('showlab');
    expect(merged.meta.venue).toBe('nature_1col');
    expect(VENUE_PRESETS.nature_1col.targetWidthMm).toBe(89);
    const validated = validateFigureSpec(merged);
    expect(validated.spec).toBeTruthy();
    if (validated.spec) {
      expect(resolveSpecMinFontPt(validated.spec)).toBe(6);
    }
  });

  it('auto-scales typography for narrow single-column targets and emits Illustrator-safe markers, pure-vector ops, equation cards, stopgrad edges, micro-icons, and X-Ray overlay', () => {
    const spec = {
      version: '1.0',
      meta: {
        title: 'Single-Column Math Pipeline',
        claim: 'Equation and stop-gradient flow stay legible at 84mm.',
        venue: 'neurips',
        targetWidthMm: 84,
        palette: 'showlab',
      },
      root: {
        id: 'r',
        kind: 'row',
        gap: 'md',
        children: [
          { id: 'enc', kind: 'module', label: 'Encoder', role: 'frozen', icon: 'frozen' },
          { id: 'add', kind: 'op', symbol: '⊕', role: 'primary' },
          { id: 'eq', kind: 'equation', title: 'Loss', lines: ['L = || u - sg(v) ||^{2}'], role: 'highlight' },
        ],
      },
      edges: [
        { id: 'e1', from: 'enc', to: 'add', kind: 'flow' },
        { id: 'e2', from: 'add', to: 'eq', kind: 'stopgrad' },
      ],
    };
    const res = compileFigureSpec(spec, { xray: true });
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    // No context-stroke markers (Adobe Illustrator compatibility)
    expect(res.svg).not.toContain('context-stroke');
    // Pure-vector op symbol (no font fallback glyph)
    expect(res.svg).toContain('data-a2f-kind="op"');
    // Equation card + stopgrad pill + X-Ray layer
    expect(res.svg).toContain('data-a2f-kind="equation"');
    expect(res.svg).toContain('>sg<');
    expect(res.svg).toContain('id="layer-xray"');

    const audit = auditSvg(res.svg, { targetWidthMm: 84, minFontPt: 6.0 });
    expect(audit.passedHard).toBe(true);
    // body text at 6pt or more, sub- and superscripts at the 5pt script floor or more
    expect(audit.issues.filter((i) => i.code === 'small_font')).toEqual([]);
  });

  it('rejects move_node descendant cycles and supports replace_node, unwrap_container, reorder_children, and null field removal', () => {
    const base = validateFigureSpec({
      version: '1.0',
      meta: { claim: 'patch ops test' },
      root: {
        id: 'root',
        kind: 'row',
        children: [
          {
            id: 'grp',
            kind: 'panel',
            title: 'Group',
            layout: 'col',
            children: [
              { id: 'n1', kind: 'module', label: 'First', badge: 'old' },
              { id: 'n2', kind: 'module', label: 'Second' },
            ],
          },
        ],
      },
      edges: [{ id: 'e1', from: 'n1', to: 'n2', kind: 'flow' }],
    });
    expect(base.spec).toBeTruthy();
    if (!base.spec) return;

    // Moving a container inside itself must fail
    const badMove = applyFigurePatch(base.spec, {
      rationale: 'illegal cycle',
      ops: [{ op: 'move_node', id: 'grp', newParentId: 'grp' }],
    });
    expect(badMove.ok).toBe(false);

    // Clear badge via null, reorder children, replace node, unwrap container
    const okPatch = applyFigurePatch(base.spec, {
      rationale: 'exercise new patch ops',
      ops: [
        { op: 'update_node', id: 'n1', patch: { badge: null } },
        { op: 'reorder_children', parentId: 'grp', order: ['n2', 'n1'] },
        { op: 'replace_node', id: 'n2', node: { id: 'n2', kind: 'equation', lines: ['y = f(x)'] } },
        { op: 'unwrap_container', id: 'grp' },
      ],
    });
    expect(okPatch.ok).toBe(true);
    if (!okPatch.ok) return;
    const compiled = compileFigureSpec(okPatch.spec);
    expect(compiled.ok).toBe(true);
  });

  it('routes interactive human_direction_gate only on verified geometry with visits_lt guard and apply_human_steer', () => {
    const wf = buildAgent2FigureWorkflowSpec({
      caption: 'Interactive test',
      evidenceUnits: [],
      workDir: '/tmp/a2f-hitl',
      cliBinPath: '/tmp/cli.js',
      interactiveGate: true,
    });
    const nodes = wf.nodes as Array<{ id: string; kind: string; next?: string; routes?: Array<{ to: string; when?: unknown }> }>;
    const router = nodes.find((n) => n.id === 'route_after_geometry');
    expect(router?.kind).toBe('router');
    const gateRoute = router?.routes?.find((r) => r.to === 'human_direction_gate');
    expect(JSON.stringify(gateRoute?.when)).toContain('verify_geometry');
    expect(JSON.stringify(gateRoute?.when)).toContain('visits_lt');
    expect(nodes.find((n) => n.id === 'human_direction_gate')?.next).toBe('apply_human_steer');
    expect(nodes.find((n) => n.id === 'apply_human_steer')?.kind).toBe('agent');
  });

  it('expands recursive LaTeX \\input files with cycle protection and preserves section headers on equations', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'a2f-tex-'));
    try {
      fs.writeFileSync(
        path.join(tmp, 'main.tex'),
        '\\section{Intro}\nIntro paragraph.\n\\input{method}\n',
      );
      fs.writeFileSync(
        path.join(tmp, 'method.tex'),
        '\\section{Flow Architecture}\n\\begin{equation}\nv_t = u_\\theta(z_t, t)\n\\end{equation}\n\\input{main}\n',
      );
      const indexed = indexEvidenceFromFile(path.join(tmp, 'main.tex'), 'Flow Architecture velocity equation');
      const eq = indexed.units.find((u) => u.kind === 'equation');
      expect(eq).toBeDefined();
      expect(eq?.section).toBe('Flow Architecture');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('pins frozen snowflake emblems cleanly on trapezoid corners while auditing peer badge overlaps', () => {
    const raw = JSON.parse(fs.readFileSync(path.join(EXAMPLES_DIR, 'video-world-model.spec.json'), 'utf-8'));
    const res = compileFigureSpec(raw);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.svg).toContain('class="a2f-emblem"');
    const audit = auditSvg(res.svg, { targetWidthMm: 174 });
    expect(audit.passedHard).toBe(true);
    expect(audit.issues.some((i) => i.code === 'badge_overlap')).toBe(false);

    // Synthetic overlapping trapezoid badge must fail hard audit
    const badBadgeSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 300 200" width="300" height="200">
      <g class="a2f-node l2" data-a2f-kind="trapezoid" data-a2f-id="enc">
        <rect class="a2f-shape" x="50" y="50" width="120" height="100"/>
        <rect class="a2f-badge" x="60" y="42" width="54" height="19"/>
      </g>
    </svg>`;
    const badAudit = auditSvg(badBadgeSvg, { targetWidthMm: 174 });
    expect(badAudit.passedHard).toBe(false);
    expect(badAudit.issues.some((i) => i.code === 'badge_overlap')).toBe(true);
  });

  it('automatically widens canvasW so long figure titles and legends never clip horizontally', () => {
    const narrowWithLongTitle = {
      version: '1.0',
      meta: {
        title: 'Structure-Guided De Novo Ligand Design via SE(3)-Equivariant Flow Matching',
        claim: 'Narrow root widens cleanly for long title and legend.',
      },
      root: { id: 'only', kind: 'module', label: 'Core' },
      edges: [],
      legend: [
        { label: '3D Structural Asset', role: 'primary' },
        { label: 'Equivariant GNN', role: 'frozen' },
        { label: '3D Flow Transport', role: 'trainable' },
        { label: 'Affinity Guidance', edgeKind: 'cond' },
      ],
    };
    const res = compileFigureSpec(narrowWithLongTitle);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.layout.width).toBeGreaterThanOrEqual(700);
  });
});
