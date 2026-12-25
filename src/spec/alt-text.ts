import { resolveLegend } from '../compiler/emit/legend.js';
import { rootAxis } from './direction.js';
import type { EdgeSpec, FigureSpec, LayoutNode } from './schema.js';
import { cellText, isContainerNode } from './schema.js';
import { type MathStyle, equationToPlain, richToPlain } from './tex-text.js';

/**
 * Deterministic alternative text for a figure, written from the spec rather than the pixels: the
 * claim (and caption), the reading direction, the groups with their members in order, and every
 * connection with its label. Detail level L3 (the parts hidden in the cold-read render) is left
 * out. The same text goes into the SVG `<desc>` and, with `a2f compile --alt`, a `.alt.txt` file
 * for `\Description{...}` or a submission system.
 *
 * Pass the spec as it is laid out (after `applyDirection`): the reading direction is the axis the
 * root actually lays its children along, not what `meta.direction` asked for.
 *
 * Labels are read the way the compiler draws them (tex-text.ts): with `math: "unicode"` (the
 * default, for `<title>` and `<desc>`) formulas are spelled in Unicode (`ℝ^(N × d)`); with
 * `math: "tex"` (the `.alt.txt` file) they stay `$…$` TeX, so the text pastes into a LaTeX
 * `\Description{...}`.
 */

export interface AltTextOptions {
  math?: MathStyle;
}

const EDGE_KIND_WORDS: Record<EdgeSpec['kind'], string | undefined> = {
  flow: undefined,
  residual: 'skip connection',
  cond: 'conditioning',
  loss: 'loss',
  control: 'control',
  dashed: 'dashed',
  stopgrad: 'stop-gradient',
  ema: 'EMA update',
  loop: 'loop',
  zoom: 'enlarged',
};

const ROLE_WORDS: Partial<Record<NonNullable<LayoutNode['role']>, string>> = {
  trainable: 'trainable',
  frozen: 'frozen',
};

/**
 * A label as plain text, read the way the compiler draws it: `x_{t}` → `x_t`, `$\alpha$` → `α`
 * (or `$\alpha$` with `math: "tex"`), `$5 vs $10` and `\$3` → `$5 vs $10`, `$3`.
 */
export function plainText(text: string, math: MathStyle = 'unicode'): string {
  return richToPlain(text, math);
}

/** What a node is called in prose. */
export function nodeName(node: LayoutNode, math: MathStyle = 'unicode'): string {
  const pt = (t: string) => plainText(t, math);
  if (isContainerNode(node)) return node.title ? pt(node.title) : node.id;
  switch (node.kind) {
    case 'op':
      return node.label ? `${pt(node.label)} (${pt(node.symbol)})` : `operator ${pt(node.symbol)}`;
    case 'code':
      // Code is drawn verbatim, in monospace.
      return node.title ? pt(node.title) : `code: ${node.lines[0].trim()}`;
    case 'equation': {
      const lines = node.lines.map((l) => equationToPlain(l, math)).join('; ');
      return node.title ? `${pt(node.title)}: ${lines}` : lines;
    }
    case 'cells':
      return node.label ? pt(node.label) : `cells: ${node.rows.map((r) => r.map((c) => pt(cellText(c))).filter(Boolean).join(' ')).join(' / ')}`;
    case 'symbol':
      return node.label ? pt(node.label) : node.id;
    default:
      return pt((node.label ?? 'image'));
  }
}

function leafPhrase(node: LayoutNode, math: MathStyle): string {
  let s = nodeName(node, math);
  if (!isContainerNode(node) && 'sublabel' in node && node.sublabel) s += ` (${plainText(node.sublabel, math)})`;
  const role = node.role ? ROLE_WORDS[node.role] : undefined;
  if (role) s += `, ${role}`;
  return s;
}

function visible(node: LayoutNode): boolean {
  return node.detailLevel !== 'L3' && !node.hidden;
}

/** The leaves and titled groups under `node`, untitled containers flattened. */
function members(node: LayoutNode): LayoutNode[] {
  if (!isContainerNode(node)) return [node];
  const out: LayoutNode[] = [];
  for (const child of node.children) {
    if (!visible(child)) continue;
    if (isContainerNode(child) && !child.title) out.push(...members(child));
    else out.push(child);
  }
  return out;
}

function describeGroup(node: LayoutNode, depth: number, lines: string[], math: MathStyle): void {
  if (!isContainerNode(node)) return;
  const pt = (t: string) => plainText(t, math);
  const items = members(node);
  const leaves = items.filter((n) => !isContainerNode(n)).map((n) => leafPhrase(n, math));
  const groups = items.filter(isContainerNode);
  const head = node.title
    ? `${node.stepTag ? `(${pt(node.stepTag)}) ` : ''}${pt(node.title)}${node.subtitle ? ` — ${pt(node.subtitle)}` : ''}${node.repeat ? ` (repeated ${pt(node.repeat)})` : ''}`
    : undefined;
  const indent = '  '.repeat(depth);
  if (head) {
    lines.push(`${indent}- ${head}${leaves.length ? `: ${leaves.join('; ')}` : ''}${groups.length ? (leaves.length ? '; and' : ':') : '.'}`);
  } else if (leaves.length) {
    lines.push(`${indent}- ${leaves.join('; ')}.`);
  }
  for (const g of groups) describeGroup(g, head ? depth + 1 : depth, lines, math);
}

export function generateAltText(spec: FigureSpec, opts?: AltTextOptions): string {
  const math = opts?.math ?? 'unicode';
  const pt = (t: string) => plainText(t, math);
  const byId = new Map<string, LayoutNode>();
  const hidden = new Set<string>();
  const index = (n: LayoutNode, hiddenAbove: boolean) => {
    const h = hiddenAbove || !visible(n);
    byId.set(n.id, n);
    if (h) hidden.add(n.id);
    if (isContainerNode(n)) for (const c of n.children) index(c, h);
  };
  index(spec.root, false);

  const lines: string[] = [];
  const title = spec.meta.title ? pt(spec.meta.title) : 'Figure';
  lines.push(`${title}. ${pt(spec.meta.claim)}`);
  if (spec.meta.caption) lines.push(`Caption: ${pt(spec.meta.caption)}`);
  const axis = rootAxis(spec.root);
  if (axis === 'row') lines.push('The diagram reads left to right.');
  else if (axis === 'col') lines.push('The diagram reads top to bottom.');

  lines.push('Parts:');
  if (isContainerNode(spec.root)) {
    if (spec.root.title) describeGroup(spec.root, 0, lines, math);
    else {
      const items = members(spec.root);
      for (const item of items) {
        if (isContainerNode(item)) describeGroup(item, 0, lines, math);
        else lines.push(`- ${leafPhrase(item, math)}.`);
      }
    }
  } else {
    lines.push(`- ${leafPhrase(spec.root, math)}.`);
  }

  const edges = spec.edges.filter((e) => e.detailLevel !== 'L3' && !hidden.has(e.from) && !hidden.has(e.to));
  if (edges.length > 0) {
    lines.push('Connections:');
    for (const e of edges) {
      const from = byId.get(e.from);
      const to = byId.get(e.to);
      if (!from || !to) continue;
      const kind = EDGE_KIND_WORDS[e.kind];
      const arrow = e.bidirectional ? '↔' : '→';
      const notes = [e.label ? `"${pt(e.label)}"` : undefined, kind].filter(Boolean).join(', ');
      lines.push(`- ${nodeName(from, math)} ${arrow} ${nodeName(to, math)}${notes ? ` (${notes})` : ''}.`);
    }
  }

  const legend = resolveLegend(spec);
  if (legend.length > 0) {
    lines.push(`Legend: ${legend.map((l) => pt(l.label)).join('; ')}.`);
  }
  return lines.join('\n');
}
