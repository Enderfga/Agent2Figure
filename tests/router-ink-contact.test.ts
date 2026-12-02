import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { auditSvg, type CompileResult, compileFigureSpec, type RoutedEdge } from '../src/index.js';

// Connectors to frameless plots (trajectories, densities, flow fields, graphs): a port is placed
// where the connector meets the plot's ink, not on the blank edge of the plot's box.

const ROOT = path.resolve(import.meta.dirname, '..');

function compileFile(rel: string): CompileResult {
  const r = compileFigureSpec(JSON.parse(fs.readFileSync(path.join(ROOT, rel), 'utf-8')));
  if (!r.ok) throw new Error(`invalid spec: ${r.validation.errors.join('; ')}`);
  return r;
}

function edge(r: CompileResult, id: string): RoutedEdge {
  const e = r.edges.find((x) => x.id === id);
  if (!e) throw new Error(`no edge ${id}`);
  return e;
}

/** Connector ends the audit finds off the drawn ink (a near miss or a dangling end). */
function offInk(r: CompileResult): string[] {
  return auditSvg(r.svg)
    .issues.filter((i) => i.code === 'endpoint_gap' || i.code === 'dangling_endpoint')
    .map((i) => i.message);
}

describe('ports on frameless plots', () => {
  it('end every connector of the teaser and the robot figure on the plot ink', () => {
    for (const rel of ['examples/teaser-world-policy.spec.json', 'tests/fixtures/visual-hybrid-robot-placeholders.json']) {
      const r = compileFile(rel);
      expect(offInk(r)).toEqual([]);
      // The flow field's arrow ends on the trajectory's start dot, the two outgoing connectors
      // leave its two end dots: one line each, no run along the curves
      const traj = r.layout.nodes.get('action_traj')!.anchorRect;
      const t6 = edge(r, 't6');
      expect(t6.points).toHaveLength(2);
      expect(t6.end.x - traj.x).toBeLessThan(4);
      for (const id of ['t7', 't8']) expect(traj.x + traj.w - edge(r, id).start.x).toBeLessThan(6);
      expect(Math.abs(edge(r, 't8').start.y - edge(r, 't7').start.y)).toBeGreaterThanOrEqual(12);
    }
  });

  it('moves a connector off a side whose stretch beside the text meets no ink, and says so', () => {
    // "grad ΔG" asks to leave the energy density's top, where the title leaves only the flat tails
    // of the curve, far below the box edge, for a port
    const r = compileFile('tests/fixtures/visual-hybrid-bio-placeholders.json');
    const b4 = edge(r, 'b4');
    expect(b4.fromSide).not.toBe('top');
    expect(r.routing.some((d) => d.code === 'side_overridden' && d.edgeId === 'b4' && d.message.includes('energy_dist') && d.message.includes('draws nothing'))).toBe(true);
    expect(offInk(r)).toEqual([]);
    // The bio example leaves the sides to the router: its connectors end on the plots' ink too
    expect(offInk(compileFile('examples/bio-protein-design.spec.json'))).toEqual([]);
  });

  it('leaves a density from its curve, not from the end of its baseline', () => {
    const r = compileFile('tests/fixtures/coverage-primitive-variants-b.json');
    const prior = r.layout.nodes.get('d_uni')!.anchorRect;
    const e5 = edge(r, 'e5');
    expect(e5.fromSide).toBe('right');
    expect(e5.start.y).toBeLessThan(prior.y + prior.h - 4);
    expect(prior.x + prior.w - e5.start.x).toBeGreaterThan(20);
  });

  it('keeps connectors to plots whose side is ink all along where they were', () => {
    // Flow-field lobes and framed cards meet a port anywhere on the side: nothing moves there
    const r = compileFile('examples/video-world-model.spec.json');
    expect(offInk(r)).toEqual([]);
    const v5 = edge(r, 'v5');
    expect(v5.fromSide).toBe('right');
  });
});
