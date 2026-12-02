import { describe, expect, it } from 'vitest';
import { encodeSpecSource } from '../src/spec/embed.js';
import { audit, cleanPipeline, codes, container, doc, edge, edgeLabel, frameless, issuesOf, node } from './audit-fixtures.js';

const clean = () => audit(cleanPipeline());

describe('audit: shape_overlap', () => {
  it('fires when the drawn ink of two nodes overlaps', () => {
    const r = audit(doc(node('a', 40, 80, 120, 50) + node('b', 140, 90, 120, 50)));
    const [i] = issuesOf(r, 'shape_overlap');
    expect(i).toMatchObject({ severity: 'hard', elementId: 'a', relatedIds: ['b'] });
    expect(r.metrics.perShapeOverlap).toBeGreaterThan(0);
  });
  it('does not fire on a clean figure', () => expect(codes(clean())).not.toContain('shape_overlap'));
});

describe('audit: dangling_endpoint', () => {
  const nodes = node('enc', 40, 80, 120, 50) + node('mid', 240, 80, 120, 50);

  it('fires when the arrow stops short of its target, naming the gap', () => {
    const r = audit(doc(nodes + edge('e1', 'enc', 'mid', 'M 160.8 105 L 225 105')));
    const [i] = issuesOf(r, 'dangling_endpoint');
    expect(i).toMatchObject({ severity: 'hard', elementId: 'e1', relatedIds: ['mid'] });
    expect(i.message).toMatch(/stops 13\.\dpx from the drawn ink of "mid"/);
    expect(i.patchHint).not.toMatch(/existing node id/);
  });

  it('says the target is missing only when it is not drawn at all', () => {
    const r = audit(doc(nodes + edge('e1', 'enc', 'ghost', 'M 160.8 105 L 239.4 105')));
    const [i] = issuesOf(r, 'dangling_endpoint');
    expect(i.relatedIds).toEqual(['ghost']);
    expect(i.message).toMatch(/no drawn element/);
  });

  it('measures against drawn ink, not the invisible anchor box of a frameless node', () => {
    // the port sits on the invisible slot at title height; the token strip is drawn 36px lower
    const chips = [0, 1, 2, 3, 4].map((k) => `<rect x="${310 + k * 22}" y="110" width="18" height="22" rx="4" fill="#E8EFF7" stroke="#3B4E8C" stroke-width="1.35"/>`).join('');
    const svg = doc(
      node('src', 40, 50, 120, 50) +
        frameless('ts', [300, 40, 128, 108], chips, { text: 'Tokens', x: 364, y: 67 }) +
        edge('e0', 'src', 'ts', 'M 160.8 73.8 L 299.4 73.8'),
    );
    const r = audit(svg);
    const [i] = issuesOf(r, 'dangling_endpoint');
    expect(i).toMatchObject({ elementId: 'e0', relatedIds: ['ts'] });
    expect(i.patchHint).toMatch(/frameless/);
    // the same edge landing on the strip is attached
    const ok = audit(doc(node('src', 40, 96, 120, 50) + frameless('ts', [300, 40, 128, 108], chips, { text: 'Tokens', x: 364, y: 67 }) + edge('e0', 'src', 'ts', 'M 160.8 121 L 308.7 121')));
    expect(codes(ok)).not.toContain('dangling_endpoint');
  });

  const op = `<g class="a2f-node l2" data-a2f-kind="op" data-a2f-id="add"><circle class="a2f-shape" cx="300" cy="120" r="18" fill="#FFFFFF" stroke="#3B4E8C" stroke-width="1.6"/></g>`;

  it('measures an op circle by the circle, not its bounding square', () => {
    const off = audit(doc(node('a', 40, 95, 120, 50) + op + edge('e', 'a', 'add', 'M 160.8 130 L 281.4 130')));
    const [i] = issuesOf(off, 'dangling_endpoint');
    expect(i).toMatchObject({ elementId: 'e', relatedIds: ['add'] });
    // the tip is on the circle's bounding square, not on a stretched slot
    expect(i.patchHint).toMatch(/off the middle of the left side of its round frame, on its bounding box rather than its outline/);
    expect(i.patchHint).not.toMatch(/align:"center"/);
    const on = audit(doc(node('a', 40, 95, 120, 50) + op + edge('e', 'a', 'add', 'M 160.8 120 L 280.6 120')));
    expect(codes(on)).not.toContain('dangling_endpoint');
  });

  it('names ports spread along the side of an op circle, not a stretched slot', () => {
    // two edges share the left side: their ports sit on the bounding square, 11px above and below the middle
    const svg = doc(node('a', 40, 60, 120, 40) + node('b', 40, 140, 120, 40) + op + edge('e1', 'a', 'add', 'M 160.8 80 L 220 80 L 220 109 L 281.4 109') + edge('e2', 'b', 'add', 'M 160.8 160 L 220 160 L 220 131 L 281.4 131'));
    const hits = issuesOf(audit(svg), 'dangling_endpoint');
    expect(hits.map((i) => i.elementId).sort()).toEqual(['e1', 'e2']);
    for (const i of hits) {
      expect(i.patchHint).toMatch(/2 ports are spread along the left side of the round frame of "add"/);
      expect(i.patchHint).toMatch(/projected onto the outline/);
      expect(i.patchHint).not.toMatch(/align:"center"/);
    }
  });

  it('names the slanted side of a trapezoid and the sides whose ports meet its outline', () => {
    // the trapezoid narrows to the right: its top and bottom are slanted, its left and right are straight
    const trap =
      `<g class="a2f-node l2" data-a2f-kind="trapezoid" data-a2f-id="enc"><rect class="a2f-shape" x="300" y="140" width="80" height="60" fill="none" stroke="none"/>` +
      `<polygon points="300,140 380,155 380,185 300,200" fill="#E5EFF8" stroke="#3B4E8C" stroke-width="1.5"/></g>`;
    const r = audit(doc(node('b', 290, 40, 100, 50) + trap + edge('e', 'b', 'enc', 'M 340 90.8 L 340 139.4'), 600, 240));
    const [i] = issuesOf(r, 'dangling_endpoint');
    expect(i).toMatchObject({ severity: 'hard', elementId: 'e', relatedIds: ['enc'] });
    expect(i.patchHint).toMatch(/the top side of "enc" is slanted/);
    expect(i.patchHint).toMatch(/set toSide of edge "e" to "right" or "left"/);
    expect(codes(r)).not.toContain('endpoint_gap');
    // on its straight left side the same trapezoid attaches
    const ok = audit(doc(node('a', 120, 145, 100, 50) + trap + edge('e', 'a', 'enc', 'M 220.8 170 L 299.4 170'), 600, 240));
    expect(codes(ok)).not.toContain('dangling_endpoint');
    expect(codes(ok)).not.toContain('endpoint_gap');
  });

  it('keeps the stretched-slot hint for a tip well outside the frame', () => {
    const r = audit(doc(node('a', 40, 95, 120, 50) + op + edge('e', 'a', 'add', 'M 160.8 120 L 250 120')));
    const [i] = issuesOf(r, 'dangling_endpoint');
    expect(i.patchHint).toMatch(/sits on its layout slot, not on its frame: set align:"center"/);
  });

  it('says an edge overshoots when its tip is inside the frame', () => {
    const r = audit(doc(node('a', 40, 80, 120, 50) + node('b', 240, 80, 120, 50) + edge('e', 'a', 'b', 'M 160.8 105 L 259.4 105')));
    const [i] = issuesOf(r, 'dangling_endpoint');
    expect(i.patchHint).toMatch(/overshoots into "b"/);
  });

  it('does not fire on a clean figure', () => expect(codes(clean())).not.toContain('dangling_endpoint'));
});

describe('audit: endpoint_gap (frameless graphics attach on their bounding box)', () => {
  // A frameless graph exactly as the compiler draws it under the anchor contract: an invisible anchor
  // box around the drawn graph, the title above it, the caption below it.
  const graph =
    `<g class="a2f-node l2" data-a2f-kind="graph" data-a2f-id="egnn_enc" data-a2f-ink="266.5 151.3 102.0 63.0"><rect class="a2f-shape" x="266.5" y="151.3" width="102.0" height="63.0" fill="none" stroke="none"/>` +
    `<line x1="273.3" y1="172.5" x2="309.7" y2="165.3" stroke="#35494C" stroke-width="1.35" opacity="0.48"/><line x1="309.7" y1="165.3" x2="353.9" y2="171.1" stroke="#35494C" stroke-width="1.35" opacity="0.48"/>` +
    `<line x1="273.3" y1="172.5" x2="283.7" y2="207.1" stroke="#35494C" stroke-width="1.35" opacity="0.48"/><line x1="273.3" y1="172.5" x2="325.3" y2="197.0" stroke="#35494C" stroke-width="1.35" opacity="0.48"/>` +
    `<line x1="309.7" y1="165.3" x2="325.3" y2="197.0" stroke="#35494C" stroke-width="1.35" opacity="0.48"/><line x1="353.9" y1="171.1" x2="325.3" y2="197.0" stroke="#35494C" stroke-width="1.35" opacity="0.48"/>` +
    `<line x1="353.9" y1="171.1" x2="361.7" y2="207.1" stroke="#35494C" stroke-width="1.35" opacity="0.48"/><line x1="283.7" y1="207.1" x2="325.3" y2="197.0" stroke="#35494C" stroke-width="1.35" opacity="0.48"/>` +
    `<line x1="325.3" y1="197.0" x2="361.7" y2="207.1" stroke="#35494C" stroke-width="1.35" opacity="0.48"/>` +
    `<circle cx="273.3" cy="172.5" r="6" fill="#E9F1F2" stroke="#35494C" stroke-width="1.5"/><circle cx="309.7" cy="165.3" r="7.5" fill="#35494C" stroke="#35494C" stroke-width="1.5"/>` +
    `<circle cx="353.9" cy="171.1" r="6" fill="#E9F1F2" stroke="#35494C" stroke-width="1.5"/><circle cx="283.7" cy="207.1" r="6" fill="#E9F1F2" stroke="#35494C" stroke-width="1.5"/>` +
    `<circle cx="325.3" cy="197.0" r="7.5" fill="#35494C" stroke="#35494C" stroke-width="1.5"/><circle cx="361.7" cy="207.1" r="6" fill="#E9F1F2" stroke="#35494C" stroke-width="1.5"/>` +
    `<text x="317.5" y="130.2" font-family="Carlito, Calibri, Helvetica, Arial, sans-serif" font-size="16.5" font-weight="700" fill="#283234" text-anchor="middle">SE(3) Pocket GNN</text>` +
    `<text x="317.5" y="261.8" font-family="Carlito, Calibri, Helvetica, Arial, sans-serif" font-size="14.5" fill="#49575A" text-anchor="middle">Scalar features</text></g>`;
  const src = (y: number) => node('src', 60, y - 25, 120, 50, { label: 'Pocket' });
  const toGraph = (y: number, tipX: number) => doc(src(y) + graph + edge('b1', 'src', 'egnn_enc', `M 180.8 ${y} L ${tipX - 0.6} ${y}`), 600, 300);

  it('accepts a tip on the box of the graph and notes how far the nearest stroke is', () => {
    const r = audit(toGraph(200.3, 267.1));
    expect(codes(r)).not.toContain('dangling_endpoint');
    const [i] = issuesOf(r, 'endpoint_gap');
    expect(i).toMatchObject({ severity: 'soft', elementId: 'b1', relatedIds: ['egnn_enc'] });
    expect(i.message).toMatch(/meets the bounding box of frameless "egnn_enc" .* nearest stroke is 1\d\.\dpx away/);
    expect(i.patchHint).toMatch(/remove frameless:true from "egnn_enc"/);
    expect(r.metrics.danglingEndpoints).toBe(0);
  });

  it('is silent when the tip lands on a drawn atom of the graph', () => {
    const r = audit(toGraph(172.5, 266.6));
    expect(codes(r)).not.toContain('endpoint_gap');
    expect(codes(r)).not.toContain('dangling_endpoint');
  });

  it('stays a hard dangling endpoint off the box or deep inside it', () => {
    const short = issuesOf(audit(toGraph(200.3, 258)), 'dangling_endpoint');
    expect(short).toHaveLength(1);
    expect(short[0].patchHint).toMatch(/frameless/);
    const deep = doc(graph + node('src', 450, 165, 120, 50, { label: 'Pocket' }) + edge('b1', 'src', 'egnn_enc', 'M 449.2 190 L 345.6 190'), 600, 300);
    expect(issuesOf(audit(deep), 'dangling_endpoint').map((i) => i.elementId)).toEqual(['b1']);
  });

  it('does not fire on a clean figure', () => expect(codes(clean())).not.toContain('endpoint_gap'));
});

describe('audit: connector_through_shape', () => {
  // transformer residual: LayerNorm → Add skips over the attention block
  const stack = node('ln', 78, 40, 227.1, 47, { label: 'LayerNorm' }) + node('attn', 78, 101, 227.1, 51, { label: 'Multi-head attention' }) + node('add', 78, 166, 227.1, 30, { label: 'Add' });

  it('fires when a skip edge runs straight through the node it skips', () => {
    const r = audit(doc(stack + edge('r1', 'ln', 'add', 'M 255.1 87.8 L 255.1 165.4'), 600, 240));
    const [i] = issuesOf(r, 'connector_through_shape');
    expect(i).toMatchObject({ severity: 'hard', elementId: 'r1', relatedIds: ['attn'] });
    expect(i.message).toMatch(/passes through "attn" for 4[0-9]\.\dpx/);
    expect(r.metrics.connectorsThroughShapes).toBe(1);
  });

  it('accepts the same skip routed around the block', () => {
    const r = audit(doc(stack + edge('r1', 'ln', 'add', 'M 305.9 63.5 L 330 63.5 L 330 181 L 306.5 181'), 600, 240));
    expect(codes(r)).not.toContain('connector_through_shape');
    expect(codes(r)).not.toContain('dangling_endpoint');
  });

  it('fires when an edge doubles back through its own source', () => {
    const svg = doc(
      node('env', 26, 153.5, 134, 68, { label: 'Environment' }) + node('buf', 380, 80, 60, 40, { label: 'D' }) + edge('store', 'env', 'buf', 'M 93 222.3 L 93 201 L 410 201 L 410 120.8'),
      600,
      240,
    );
    const [i] = issuesOf(audit(svg), 'connector_through_shape');
    expect(i).toMatchObject({ elementId: 'store', relatedIds: ['env'] });
    expect(i.message).toMatch(/own source/);
  });

  it('does not fire on a clean figure', () => expect(codes(clean())).not.toContain('connector_through_shape'));
});

describe('audit: connector_through_text', () => {
  const base = (x: number) =>
    doc(
      container('pb', 100, 100, 400, 150, 'Stage B') +
        node('a1', x - 50, 20, 100, 40, { label: 'Source' }) +
        node('b1', x - 50, 170, 100, 40, { label: 'Target' }) +
        edge('e', 'a1', 'b1', `M ${x} 60.8 L ${x} 169.4`),
      600,
      280,
    );

  it("fires when an edge crosses a container's title", () => {
    const r = audit(base(130));
    const [i] = issuesOf(r, 'connector_through_text');
    expect(i).toMatchObject({ severity: 'hard', elementId: 'e', relatedIds: ['pb'] });
    expect(i.patchHint).toMatch(/header/);
  });

  it('accepts the edge when it clears the title', () => expect(codes(audit(base(300)))).not.toContain('connector_through_text'));
  it('does not fire on a clean figure', () => expect(codes(clean())).not.toContain('connector_through_text'));
});

describe('audit: connector_overlap', () => {
  const four = node('a', 20, 20, 80, 40) + node('b', 20, 180, 80, 40) + node('c', 300, 20, 80, 40) + node('d', 300, 180, 80, 40);

  it('fires hard when two different edges share a long collinear stretch', () => {
    const svg = doc(
      four +
        edge('e1', 'a', 'd', 'M 100.8 40 L 200 40 L 200 200 L 299.4 200') +
        edge('e2', 'c', 'b', 'M 299.2 45 L 201 45 L 201 195 L 101.4 195', { color: '#D95B5B', marker: 'arrow-red' }),
      420,
      240,
    );
    const [i] = issuesOf(audit(svg), 'connector_overlap');
    expect(i).toMatchObject({ severity: 'hard', elementId: 'e1', relatedIds: ['e2'] });
  });

  it('is soft for a short shared stretch', () => {
    const svg = doc(
      four +
        edge('e1', 'a', 'd', 'M 100.8 40 L 200 40 L 200 200 L 299.4 200') +
        edge('e2', 'c', 'b', 'M 299.2 50 L 210 50 L 210 200 L 200 200 L 200 205 L 101.4 205', { color: '#D95B5B', marker: 'arrow-red' }),
      420,
      240,
    );
    const ov = issuesOf(audit(svg), 'connector_overlap');
    expect(ov.length).toBeGreaterThan(0);
    expect(ov.every((i) => i.severity === 'soft')).toBe(true);
  });

  it('accepts a same-style fan-in that shares a trunk into one target', () => {
    const svg = doc(
      node('a', 20, 20, 80, 40) + node('b', 20, 180, 80, 40) + node('t', 300, 100, 80, 40) + edge('e1', 'a', 't', 'M 100.8 40 L 200 40 L 200 120 L 299.4 120') + edge('e2', 'b', 't', 'M 100.8 200 L 200 200 L 200 120 L 299.4 120'),
      420,
      240,
    );
    expect(codes(audit(svg))).not.toContain('connector_overlap');
  });

  it('fires when the arrowheads of two edges pile up on one port', () => {
    const svg = doc(
      node('a', 20, 20, 80, 40) + node('b', 20, 180, 80, 40) + node('hub', 300, 100, 80, 40) + edge('e1', 'a', 'hub', 'M 100.8 40 L 200 40 L 200 117 L 299.4 117') + edge('e2', 'b', 'hub', 'M 100.8 200 L 220 200 L 220 121 L 299.4 121', { color: '#D95B5B', marker: 'arrow-red' }),
      420,
      240,
    );
    const [i] = issuesOf(audit(svg), 'connector_overlap');
    expect(i).toMatchObject({ severity: 'hard', elementId: 'e1', relatedIds: ['e2'] });
    expect(i.message).toMatch(/Arrowheads/);
  });

  it('does not fire on a clean figure', () => expect(codes(clean())).not.toContain('connector_overlap'));
});

describe('audit: connector_crossing and non_orthogonal_connector', () => {
  const four = node('a', 20, 20, 80, 40) + node('b', 20, 180, 80, 40) + node('c', 300, 20, 80, 40) + node('d', 300, 180, 80, 40);

  it('reports a proper crossing as soft', () => {
    const svg = doc(four + edge('e1', 'a', 'd', 'M 100.8 40 L 150 40 L 150 200 L 299.4 200') + edge('e2', 'b', 'c', 'M 100.8 210 L 120 210 L 120 100 L 250 100 L 250 40 L 299.4 40'), 420, 240);
    const [i] = issuesOf(audit(svg), 'connector_crossing');
    expect(i).toMatchObject({ severity: 'soft', elementId: 'e1', relatedIds: ['e2'] });
  });

  it('reports a diagonal Agent2Figure edge as hard', () => {
    const [i] = issuesOf(audit(doc(four + edge('e1', 'a', 'd', 'M 100.8 60.8 L 299.4 180'), 420, 240)), 'non_orthogonal_connector');
    expect(i).toMatchObject({ severity: 'hard', elementId: 'e1' });
  });

  it('does not fire on a clean figure', () => {
    expect(codes(clean())).not.toContain('connector_crossing');
    expect(codes(clean())).not.toContain('non_orthogonal_connector');
  });
});

describe('audit: canvas_overflow', () => {
  it('fires for nodes, connectors and labels outside the viewBox', () => {
    const svg = doc(node('a', -20, 80, 120, 50) + node('b', 240, 80, 120, 50) + edge('e', 'a', 'b', 'M 100.8 105 L 160 105 L 160 260 L 300 260 L 300 130.8') + edgeLabel('e', 230, 236, 'feedback'), 400, 240);
    const ids = issuesOf(audit(svg), 'canvas_overflow').map((i) => i.elementId);
    expect(ids).toEqual(expect.arrayContaining(['a', 'e']));
  });
  it('does not fire on a clean figure', () => expect(codes(clean())).not.toContain('canvas_overflow'));
});

describe('audit: edge labels', () => {
  const two = node('a', 40, 80, 120, 50) + node('b', 440, 80, 120, 50);

  it('label_collision: a label over a node', () => {
    const svg = doc(two + edge('e', 'a', 'b', 'M 160.8 105 L 439.4 105') + edgeLabel('e', 170, 105, 'long label text'));
    const [i] = issuesOf(audit(svg), 'label_collision');
    expect(i).toMatchObject({ severity: 'hard', elementId: 'e', relatedIds: ['a'] });
  });

  it('label_on_connector: a label hiding another connector', () => {
    const svg = doc(
      two + node('c', 240, 170, 120, 50) + edge('e', 'a', 'b', 'M 160.8 105 L 439.4 105') + edge('f', 'c', 'a', 'M 300 169.2 L 300 150 L 100 150 L 100 130.8') + edgeLabel('e', 300, 150, 'tokens'),
    );
    const [i] = issuesOf(audit(svg), 'label_on_connector');
    expect(i).toMatchObject({ severity: 'hard', elementId: 'e', relatedIds: ['f'] });
  });

  it('label_on_border: a label straddling a container border', () => {
    const svg = doc(container('p', 230, 20, 340, 180, 'Panel') + two + edge('e', 'a', 'b', 'M 160.8 105 L 439.4 105') + edgeLabel('e', 230, 105, 'audit + review'));
    const [i] = issuesOf(audit(svg), 'label_on_border');
    expect(i).toMatchObject({ severity: 'hard', elementId: 'e', relatedIds: ['p'] });
  });

  it('accepts a label in free space on its own edge', () => {
    const r = audit(doc(two + edge('e', 'a', 'b', 'M 160.8 105 L 439.4 105') + edgeLabel('e', 300, 105, 'latent')));
    expect(codes(r).filter((c) => c.startsWith('label_'))).toEqual([]);
    expect(r.metrics.labelCollisions).toBe(0);
  });
});

describe('audit: edge_not_drawn', () => {
  const nodes = node('enc', 40, 80, 120, 50) + node('mid', 240, 80, 120, 50);
  const empty = (attrs: string) => `<g class="a2f-edge l2" data-a2f-edge="e1" data-from="enc" data-to="mid" ${attrs}></g>`;

  it('fires for an edge the router left undrawn, naming its reason', () => {
    const r = audit(doc(nodes + empty('data-a2f-route-error="edge_to_ancestor"')));
    expect(r.passedHard).toBe(false);
    const [i] = issuesOf(r, 'edge_not_drawn');
    expect(i).toMatchObject({ severity: 'hard', elementId: 'e1', relatedIds: ['enc', 'mid'] });
    expect(i.message).toMatch(/is not drawn: it joins a node to a container that encloses it/);
    const failed = issuesOf(audit(doc(nodes + empty('data-a2f-route-error="route_failed"'))), 'edge_not_drawn');
    expect(failed[0].patchHint).toMatch(/explicit fromSide\/toSide/);
  });

  it('fires for an edge group that draws no path', () => {
    const [i] = issuesOf(audit(doc(nodes + empty(''))), 'edge_not_drawn');
    expect(i.message).toMatch(/holds no connector path/);
  });

  it('ignores an edge group that is not displayed', () => {
    expect(codes(audit(doc(nodes + empty('display="none"'))))).not.toContain('edge_not_drawn');
  });

  it('does not fire on a clean figure', () => expect(codes(clean())).not.toContain('edge_not_drawn'));
});

describe('audit: drop shadows', () => {
  // a hero card: a faint copy of the card offset down and right, drawn under it
  const hero = (id: string, x: number, y: number, w: number, h: number) =>
    node(id, x, y, w, h, { extra: '' }).replace('<rect class="a2f-shape"', `<rect x="${x + 2.5}" y="${y + 3}" width="${w}" height="${h}" rx="9" fill="#3B4E8C" opacity="0.14"/><rect class="a2f-shape"`);

  it('aligns a card by its outline, not by its shadow', () => {
    const r = audit(doc(hero('a', 40, 80, 120, 50) + node('b', 240, 80, 120, 50) + edge('e', 'a', 'b', 'M 160.8 105 L 239.4 105')));
    expect(codes(r)).not.toContain('alignment_error');
    expect(codes(r)).not.toContain('edge_misaligned');
  });

  it('does not let an arrow attach to the shadow alone', () => {
    // the tip stops 2px below the card, on its shadow
    const r = audit(doc(node('a', 40, 170, 120, 50) + hero('b', 40, 40, 120, 50) + edge('e', 'a', 'b', 'M 100 169.2 L 100 92.6')));
    expect(issuesOf(r, 'dangling_endpoint')[0]).toMatchObject({ elementId: 'e', relatedIds: ['b'] });
  });

  it('keeps faint fills that stay within the drawing', () => {
    // a frameless grid whose corner cells are faint: they span its ink box
    const cells = [0, 1, 2]
      .flatMap((r) => [0, 1, 2].map((c) => `<rect x="${300 + c * 17}" y="${100 + r * 17}" width="15" height="15" rx="2" fill="#3B4E8C" fill-opacity="${r === c ? 0.92 : 0.12}"/>`))
      .join('');
    const grid = frameless('m', [300, 100, 49, 49], cells, undefined, 'matrix');
    // the tip meets the faint top-right cell, on the grid's ink box
    const r = audit(doc(node('a', 300, 10, 120, 50) + grid + edge('e', 'a', 'm', 'M 341 60.8 L 341 99.4')));
    expect(codes(r)).not.toContain('dangling_endpoint');
    // it meets drawn ink: no gap to the nearest stroke either
    expect(codes(r)).not.toContain('endpoint_gap');
  });
});

describe('audit: endpoints on a frameless container', () => {
  // the compiler draws no outline for the column "grp": its edges attach to a member's ink, and the
  // embedded source says which nodes are members
  const source = encodeSpecSource({
    version: '1.0',
    meta: { claim: 'group' },
    root: {
      id: 'r',
      kind: 'row',
      children: [
        { id: 'src', kind: 'module', label: 'Source' },
        { id: 'grp', kind: 'col', children: [{ id: 'n1', kind: 'module', label: 'Norm' }, { id: 'n2', kind: 'module', label: 'MLP' }] },
        { id: 'blk', kind: 'col', children: [{ id: 'enc1', use: 'encoder' }] },
        { id: 'other', kind: 'module', label: 'Other' },
      ],
    },
  });
  const meta = `<metadata id="a2f-source" data-a2f-compiler="0.1.0" data-a2f-encoding="gzip+base64">${source}</metadata>`;
  const nodes = node('src', 40, 100, 120, 50) + node('n1', 240, 40, 120, 50) + node('n2', 240, 120, 120, 50) + node('other', 440, 100, 120, 50);
  const toGrp = (tipX: number, y: number) => edge('e1', 'src', 'grp', `M 160.8 ${y} L 200 ${y} L 200 65 L ${tipX - 0.6} 65`);

  it('attaches an edge that meets the ink of a member', () => {
    const r = audit(doc(meta + nodes + toGrp(240, 125)));
    expect(codes(r)).not.toContain('dangling_endpoint');
    expect(r.passedHard).toBe(true);
  });

  it('dangles when the tip touches no member, naming the container', () => {
    const r = audit(doc(meta + nodes + toGrp(225, 125)));
    const [i] = issuesOf(r, 'dangling_endpoint');
    expect(i).toMatchObject({ severity: 'hard', elementId: 'e1', relatedIds: ['grp'] });
    expect(i.message).toMatch(/touches none of the nodes drawn inside it/);
  });

  it('does not attach to a node outside the container', () => {
    // "other" is not a member of "grp"
    const r = audit(doc(meta + nodes + edge('e1', 'src', 'grp', 'M 100 150.8 L 100 200 L 500 200 L 500 150.6')));
    expect(issuesOf(r, 'dangling_endpoint')[0]).toMatchObject({ elementId: 'e1', relatedIds: ['grp'] });
  });

  it('counts the nodes a component instance inside the container expands to', () => {
    const r = audit(doc(meta + node('src', 40, 100, 120, 50) + node('enc1.attn', 240, 100, 120, 50) + edge('e1', 'src', 'blk', 'M 160.8 125 L 239.4 125')));
    expect(codes(r)).not.toContain('dangling_endpoint');
  });

  it('stays undrawn without an embedded source', () => {
    const r = audit(doc(nodes + toGrp(240, 125)));
    expect(issuesOf(r, 'dangling_endpoint')[0].message).toMatch(/no drawn element/);
  });
});
