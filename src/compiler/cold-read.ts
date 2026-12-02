/**
 * The cold-read view: the figure as a first-time reader skims it, with fine detail removed. The
 * workflow's cold reader (a fresh model session with no caption or paper) judges this image, so it
 * must show the structure without detail, and must never show arrows pointing into nothing.
 *
 * Built at the spec level and then laid out again, so nothing leaves a hole:
 * - nodes at detailLevel L3 are removed together with their children (a child of an L3 container
 *   is hidden however it is marked), and a container left without children is removed too;
 * - edges at L3, and edges with an endpoint that was removed, are removed;
 * - the flow through removed nodes is kept: each node that led into a removed one gets a plain
 *   arrow (the kind of the edge it had, no label) to each node the removed ones led on to, unless
 *   the two are already connected, are the same node, or one holds the other;
 * - secondary text is detail unless its node or edge is L1: leaf sublabels, module detail lines,
 *   container subtitles, edge labels and note items are dropped.
 * Edges keep the id they had in the full figure, so ids stay comparable between the two renders;
 * a bridging arrow is named `<incoming edge id>_to_<target id>`.
 */
import { type EdgeSpec, type FigureSpec, type LayoutNode, isContainerNode } from '../spec/schema.js';

function stripLeafDetail(node: LayoutNode): LayoutNode {
  if (node.detailLevel === 'L1') return node;
  const next = { ...node } as Record<string, unknown>;
  if ('sublabel' in next) delete next.sublabel;
  if (node.kind === 'module') delete next.lines;
  if (node.kind === 'note') delete next.items;
  return next as LayoutNode;
}

/** Prunes a node; returns null when it (or everything under it) is hidden in the cold read. */
function prune(node: LayoutNode, hidden: Set<string>, isRoot: boolean): LayoutNode | null {
  if (node.detailLevel === 'L3' && !isRoot) {
    collectIds(node, hidden);
    return null;
  }
  if (!isContainerNode(node)) return stripLeafDetail(node);
  const children = node.children.map((c) => prune(c, hidden, false)).filter((c): c is LayoutNode => c !== null);
  if (children.length === 0 && !isRoot) {
    hidden.add(node.id);
    return null;
  }
  const next = { ...node, children: children.length > 0 ? children : node.children };
  if (next.detailLevel !== 'L1') delete next.subtitle;
  return next;
}

function collectIds(node: LayoutNode, out: Set<string>): void {
  out.add(node.id);
  if (isContainerNode(node)) for (const c of node.children) collectIds(c, out);
}

/** The ids of the containers around each node of a tree, outermost first. */
function enclosingIds(node: LayoutNode, around: string[] = [], out = new Map<string, string[]>()): Map<string, string[]> {
  out.set(node.id, around);
  if (isContainerNode(node)) for (const c of node.children) enclosingIds(c, [...around, node.id], out);
  return out;
}

type IdEdge = EdgeSpec & { id: string };

/**
 * Arrows that carry the flow across removed nodes: from every kept node with an edge into a
 * removed node, to every kept node reachable from there through removed nodes only.
 */
function bridgeEdges(edges: IdEdge[], hidden: Set<string>, kept: IdEdge[], root: LayoutNode): IdEdge[] {
  const flow = edges.filter((e) => e.detailLevel !== 'L3');
  const out = new Map<string, IdEdge[]>();
  for (const e of flow) out.set(e.from, [...(out.get(e.from) ?? []), e]);
  const around = enclosingIds(root);
  const connected = new Set(kept.map((e) => `${e.from}\u0000${e.to}`));
  const bridges: IdEdge[] = [];
  for (const into of flow) {
    if (hidden.has(into.from) || !hidden.has(into.to)) continue;
    // Walk forward through removed nodes only; the kept nodes reached are the targets.
    const seen = new Set<string>([into.to]);
    const queue = [into.to];
    const targets: string[] = [];
    while (queue.length > 0) {
      for (const e of out.get(queue.shift()!) ?? []) {
        if (!hidden.has(e.to)) {
          if (!targets.includes(e.to)) targets.push(e.to);
        } else if (!seen.has(e.to)) {
          seen.add(e.to);
          queue.push(e.to);
        }
      }
    }
    for (const to of targets) {
      const key = `${into.from}\u0000${to}`;
      const nested = around.get(to)?.includes(into.from) || around.get(into.from)?.includes(to);
      if (to === into.from || nested || connected.has(key)) continue;
      connected.add(key);
      bridges.push({ id: `${into.id}_to_${to}`, from: into.from, to, kind: into.kind, fromSide: 'auto', toSide: 'auto' });
    }
  }
  return bridges;
}

/** The FigureSpec of the cold-read view (see the module comment for what is removed). */
export function buildColdReadSpec(spec: FigureSpec): FigureSpec {
  const hidden = new Set<string>();
  const root = prune(spec.root, hidden, true);
  // Everything under the root is L3: there is no coarser view to show.
  if (!root || (isContainerNode(spec.root) && isContainerNode(root) && root.children === spec.root.children && hidden.size > 0)) return spec;
  const all: IdEdge[] = spec.edges.map((e, idx) => ({ ...e, id: e.id ?? `edge_${idx}` }));
  const kept = all
    .filter((e) => e.detailLevel !== 'L3' && !hidden.has(e.from) && !hidden.has(e.to))
    .map((e) => {
      if (e.detailLevel === 'L1' || e.label === undefined) return e;
      const { label: _label, ...rest } = e;
      return rest;
    });
  return { ...spec, root, edges: [...kept, ...bridgeEdges(all, hidden, kept, root)] };
}
