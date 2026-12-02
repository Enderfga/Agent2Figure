import { effectiveContainerLayout } from '../compiler/layout/containers.js';
import type { ContainerNode, EdgeSpec, FigureSpec, LayoutNode } from './schema.js';
import { isContainerNode } from './schema.js';

/**
 * `meta.direction` as a deterministic spec → spec transform applied before layout.
 *
 * `"TB"` makes the figure's main axis vertical. A root that already stacks its children top to
 * bottom (a `col`, or a panel or stack with layout `col`, the default) is laid out as written. A
 * root that runs left to right (a `row`, a panel or stack with layout `row`, or a grid, which fills
 * row by row) is transposed so the same figure reads top to bottom: every row becomes a column and
 * every column a row (panels and stacks swap their `layout`), grids swap rows and columns (every
 * child moves from cell (r, c) to cell (c, r); see transposeGrid), and explicitly chosen edge ports
 * follow the transposition (right ↔ bottom, left ↔ top). Leaves keep their own drawing. `"LR"`
 * returns the spec unchanged, object for object, so left-to-right figures are untouched.
 */
export function applyDirection(spec: FigureSpec): FigureSpec {
  if (spec.meta.direction !== 'TB') return spec;
  const axis = rootAxis(spec.root);
  if (axis === undefined || axis === 'col') return spec;
  const ids = new Set<string>();
  collectIds(spec.root, ids);
  return {
    ...spec,
    root: transposeNode(spec.root, ids),
    edges: spec.edges.map(transposeEdge),
  };
}

function collectIds(node: LayoutNode, out: Set<string>): void {
  out.add(node.id);
  if (isContainerNode(node)) for (const c of node.children) collectIds(c, out);
}

/** Containers that hold a transposed grid as columns (transposeGrid); they still read as a grid. */
const TRANSPOSED_GRIDS = new WeakSet<object>();

/**
 * The axis the root lays its children along: `row` (left to right), `col` (top to bottom), `grid`
 * (row by row, in two dimensions) or undefined for a single leaf.
 */
export function rootAxis(root: LayoutNode): 'row' | 'col' | 'grid' | undefined {
  if (TRANSPOSED_GRIDS.has(root)) return 'grid';
  return isContainerNode(root) ? effectiveContainerLayout(root) : undefined;
}

const TRANSPOSED_SIDE = {
  auto: 'auto',
  left: 'top',
  top: 'left',
  right: 'bottom',
  bottom: 'right',
} as const;

export function transposeEdge(edge: EdgeSpec): EdgeSpec {
  if (edge.fromSide === 'auto' && edge.toSide === 'auto') return edge;
  return { ...edge, fromSide: TRANSPOSED_SIDE[edge.fromSide], toSide: TRANSPOSED_SIDE[edge.toSide] };
}

/**
 * Grid children in transposed order: the child at (row r, column c) of a `columns`-wide grid moves
 * to (row c, column r). Exact when at most one cell of the grid is empty: a grid fills row by row,
 * so it can leave only its very last cell empty (transposeGrid handles the other grids).
 */
export function transposeGridOrder<T>(children: T[], columns: number): { children: T[]; columns: number } {
  const n = children.length;
  const cols = Math.max(1, Math.min(columns, n));
  const rows = Math.ceil(n / cols);
  const out: T[] = [];
  for (let c = 0; c < cols; c++) {
    for (let r = 0; r < rows; r++) {
      const i = r * cols + c;
      if (i < n) out.push(children[i]);
    }
  }
  return { children: out, columns: rows };
}

/**
 * A grid (or grid panel) transposed. Its last row may be short; transposed, the missing cells end
 * the last column, which a grid filling row by row can leave empty only when there is one of them.
 * With two or more, each row of the grid becomes a column of a row instead (cell (r, c) is the
 * c-th child of column r), so every child keeps its transposed cell and the empty ones stay empty.
 */
function transposeGrid(node: ContainerNode, children: LayoutNode[], ids: Set<string>): ContainerNode {
  const columns = node.columns ?? 2;
  const cols = Math.max(1, Math.min(columns, children.length));
  const rows = Math.ceil(children.length / cols);
  if (rows * cols - children.length <= 1) return { ...node, ...transposeGridOrder(children, columns) };
  const columnNodes: ContainerNode[] = [];
  for (let r = 0; r < rows; r++) {
    let id = `${node.id}.row${r + 1}`;
    for (let k = 2; ids.has(id); k++) id = `${node.id}.row${r + 1}_${k}`;
    ids.add(id);
    columnNodes.push({
      id,
      kind: 'col',
      ...(node.gap ? { gap: node.gap } : {}),
      ...(node.align ? { align: node.align } : {}),
      children: children.slice(r * cols, (r + 1) * cols),
    });
  }
  // The columns start at the top, like the grid's rows; the grid's own align places each cell.
  const { columns: _columns, align: _align, ...rest } = node;
  const out: ContainerNode =
    node.kind === 'grid'
      ? { ...rest, kind: 'row', align: 'start', children: columnNodes }
      : { ...rest, layout: 'row', align: 'start', children: columnNodes };
  TRANSPOSED_GRIDS.add(out);
  return out;
}

function transposeNode(node: LayoutNode, ids: Set<string>): LayoutNode {
  if (!isContainerNode(node)) return node;
  const children = node.children.map((c) => transposeNode(c, ids));
  switch (node.kind) {
    case 'row':
      return { ...node, kind: 'col', children };
    case 'col':
      return { ...node, kind: 'row', children };
    case 'grid':
      return transposeGrid(node, children, ids);
    case 'stack':
      return { ...node, layout: (node.layout ?? 'col') === 'col' ? 'row' : 'col', children };
    case 'panel': {
      const layout = node.layout ?? 'col';
      if (layout === 'grid') return transposeGrid(node, children, ids);
      return { ...node, layout: layout === 'col' ? 'row' : 'col', children } satisfies ContainerNode;
    }
  }
}
