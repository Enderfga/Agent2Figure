import { roleStyle } from '../emit/common.js';
import type { Rect } from '../layout.js';
import { type CardLayout, type CardSpec, cardBandText, cardChrome, layoutCard, measureCard } from './card.js';
import type { LeafOf, PrimitiveDef } from './index.js';
import { type InkMark, InkBox, ellipsePoints, inkDepthAlong, placedInk, isFrozenBadge, miniArrowHead, roundRect, textBadge, markStroke } from './shared.js';

type GraphLeaf = LeafOf<'graph'>;

/** Nominal drawing box of the node-link diagram; the ink is measured from the marks inside it. */
const BOX_W = 130;
const BOX_H = 72;

interface Node {
  x: number;
  y: number;
  r: number;
  /** 'hi' nodes are filled with the stroke color, 'alt' nodes use the trainable role colors. */
  tone: 'plain' | 'hi' | 'alt';
}

interface Marks {
  nodes: Node[];
  links: Array<{ a: [number, number]; b: [number, number]; width: number; opacity: number }>;
  /** Small vector arrows sprouting from nodes (equivariant features). */
  arrows: Array<{ a: [number, number]; b: [number, number] }>;
  /** Aromatic ring (molecule). */
  ring?: { cx: number; cy: number; r: number };
}

/** The node-link marks of a graph style with its nominal box at (ox, oy). */
function graphMarks(style: GraphLeaf['style'], ox: number, oy: number): Marks {
  const gw = BOX_W;
  const gh = BOX_H;
  if (style === 'mlp') {
    const layers = [3, 4, 3];
    const xs = layers.map((_, li) => ox + 14 + ((gw - 28) * li) / (layers.length - 1));
    const coords = layers.map((cnt, li) =>
      Array.from({ length: cnt }, (_, ni) => [xs[li], oy + ((ni + 0.5) * gh) / cnt] as [number, number]),
    );
    const links: Marks['links'] = [];
    for (let li = 0; li + 1 < coords.length; li++) {
      for (const a of coords[li]) for (const b of coords[li + 1]) links.push({ a, b, width: 1, opacity: 0.32 });
    }
    const nodes: Node[] = coords.flatMap((layer, li) => layer.map(([x, y]) => ({ x, y, r: 6, tone: li === 1 ? 'hi' : 'plain' }) as Node));
    return { nodes, links, arrows: [] };
  }
  if (style === 'molecule') {
    const cx = ox + gw / 2 - 12;
    const cy = oy + gh / 2;
    const R = 22;
    const hex = Array.from({ length: 6 }, (_, i) => {
      const a = (i * Math.PI) / 3 - Math.PI / 6;
      return [cx + R * Math.cos(a), cy + R * Math.sin(a)] as [number, number];
    });
    const ext: Array<[number, number]> = [
      [hex[0][0] + 22, hex[0][1] - 8],
      [hex[1][0] + 24, hex[1][1] + 6],
      [hex[3][0] - 20, hex[3][1] + 8],
    ];
    const links: Marks['links'] = [];
    for (let i = 0; i < 6; i++) links.push({ a: hex[i], b: hex[(i + 1) % 6], width: 2, opacity: 1 });
    for (const [a, b] of [
      [hex[0], ext[0]],
      [hex[1], ext[1]],
      [hex[3], ext[2]],
    ] as Array<[[number, number], [number, number]]>) {
      links.push({ a, b, width: 1.8, opacity: 1 });
    }
    const nodes: Node[] = [
      ...hex.map(([x, y]) => ({ x, y, r: 5, tone: 'plain' }) as Node),
      ...ext.map(([x, y]) => ({ x, y, r: 6, tone: 'alt' }) as Node),
    ];
    return { nodes, links, arrows: [], ring: { cx, cy, r: R * 0.55 } };
  }
  // SE(3) / GNN spatial graph with message-passing links and equivariant vector arrows
  const pts: Array<[number, number]> = [
    [ox + gw * 0.16, oy + gh * 0.28],
    [ox + gw * 0.44, oy + gh * 0.18],
    [ox + gw * 0.78, oy + gh * 0.26],
    [ox + gw * 0.24, oy + gh * 0.76],
    [ox + gw * 0.56, oy + gh * 0.62],
    [ox + gw * 0.84, oy + gh * 0.76],
  ];
  const pairs: Array<[number, number]> = [
    [0, 1], [1, 2], [0, 3], [0, 4], [1, 4], [2, 4], [2, 5], [3, 4], [4, 5],
  ];
  const nodes: Node[] = pts.map(([x, y], i) => ({ x, y, r: i === 1 || i === 4 ? 7.5 : 6, tone: i === 1 || i === 4 ? 'hi' : 'plain' }));
  const arrows = nodes.filter((n) => n.tone === 'hi').map((n) => ({ a: [n.x, n.y] as [number, number], b: [n.x + 13, n.y - 11] as [number, number] }));
  return { nodes, links: pairs.map(([a, b]) => ({ a: pts[a], b: pts[b], width: 1.35, opacity: 0.48 })), arrows };
}

function marksInk(m: Marks): Rect {
  const ink = new InkBox();
  for (const n of m.nodes) ink.add(n.x, n.y, n.r + 0.8);
  // A vector arrow reaches as far as its arrowhead (the line's own end lies under the head)
  for (const a of m.arrows) for (const [x, y] of miniArrowHead(a.a, a.b)) ink.add(x, y);
  return ink.rect();
}

const LOCAL_INK: Record<GraphLeaf['style'], Rect> = {
  gnn: marksInk(graphMarks('gnn', 0, 0)),
  mlp: marksInk(graphMarks('mlp', 0, 0)),
  molecule: marksInk(graphMarks('molecule', 0, 0)),
};

function cardSpec(leaf: GraphLeaf): CardSpec {
  const ink = LOCAL_INK[leaf.style];
  return {
    framed: !leaf.frameless,
    title: leaf.label,
    titleWrapW: 220,
    icon: leaf.icon,
    chip: textBadge(leaf.badge),
    graphicW: Math.ceil(ink.w),
    graphicH: Math.ceil(ink.h),
    caption: leaf.sublabel,
    minW: 150,
  };
}

/** The marks of a graph placed in its card layout, centered on the graphic box. */
function placedMarks(leaf: GraphLeaf, layout: CardLayout): Marks {
  const local = LOCAL_INK[leaf.style];
  const g = layout.graphic;
  return graphMarks(leaf.style, g.x + (g.w - local.w) / 2 - local.x, g.y + (g.h - local.h) / 2 - local.y);
}

/** Node discs, links, vector arrows and the ring, as the ink-depth probe sees them. */
function inkMarks(m: Marks): InkMark[] {
  return [
    ...m.nodes.map((n): InkMark => ({ disc: [n.x, n.y, n.r + 0.75] })),
    ...m.links.map((l): InkMark => ({ line: [l.a, l.b], hw: l.width / 2 })),
    ...m.arrows.map((a): InkMark => ({ line: [a.a, a.b], hw: 0.8 })),
    ...(m.ring ? [{ line: ellipsePoints(m.ring.cx, m.ring.cy, m.ring.r, m.ring.r), hw: 0.55 }] : []),
  ];
}

/** Graph: a GNN, MLP or molecule node-link drawing. */
export const graphPrimitive: PrimitiveDef<'graph'> = {
  kind: 'graph',

  measure(leaf, { scale, width }) {
    return measureCard(cardSpec(leaf), scale, width);
  },

  anchorRect(leaf, rect, { scale, bands }) {
    return roundRect(layoutCard(cardSpec(leaf), rect, scale, bands).ink);
  },

  bandText(leaf, rect, { scale, bands }) {
    return cardBandText(cardSpec(leaf), rect, scale, bands);
  },

  inkDepth(leaf, rect, { scale, bands }, side, at) {
    if (!leaf.frameless) return 0;
    const { marks, anchor } = placedInk(leaf, rect, scale, bands, () => {
      const layout = layoutCard(cardSpec(leaf), rect, scale, bands);
      return { marks: inkMarks(placedMarks(leaf, layout)), anchor: roundRect(layout.ink) };
    });
    return inkDepthAlong(marks, anchor, side, at);
  },

  emit(node, sn, { palette, scale, ensureArrowMarker }) {
    const rs = roleStyle(palette, node.role);
    const spec = cardSpec(node);
    const layout = layoutCard(spec, sn.rect, scale, sn.bands);
    const chrome = cardChrome(layout, { palette, scale, rs, icon: node.icon, frozen: isFrozenBadge(node.badge) });
    const m = placedMarks(node, layout);
    const parts: string[] = [chrome.before];
    for (const l of m.links) {
      parts.push(
        `<line x1="${l.a[0].toFixed(1)}" y1="${l.a[1].toFixed(1)}" x2="${l.b[0].toFixed(1)}" y2="${l.b[1].toFixed(1)}" stroke="${rs.stroke}" stroke-width="${markStroke(palette, l.width)}"${l.opacity < 1 ? ` opacity="${l.opacity}"` : ''}/>`,
      );
    }
    if (m.ring) {
      parts.push(
        `<circle cx="${m.ring.cx.toFixed(1)}" cy="${m.ring.cy.toFixed(1)}" r="${m.ring.r.toFixed(1)}" fill="none" stroke="${rs.stroke}" stroke-width="${markStroke(palette, 1.1)}" stroke-dasharray="3 2.5" opacity="0.6"/>`,
      );
    }
    const alt = palette.roles.trainable;
    for (const n of m.nodes) {
      const fill = n.tone === 'hi' ? rs.stroke : n.tone === 'alt' ? alt.fill : rs.fill;
      const stroke = n.tone === 'alt' ? alt.stroke : rs.stroke;
      parts.push(`<circle cx="${n.x.toFixed(1)}" cy="${n.y.toFixed(1)}" r="${n.r}" fill="${fill}" stroke="${stroke}" stroke-width="${palette.stroke.frame}"/>`);
    }
    for (const a of m.arrows) {
      parts.push(
        `<line x1="${a.a[0].toFixed(1)}" y1="${a.a[1].toFixed(1)}" x2="${a.b[0].toFixed(1)}" y2="${a.b[1].toFixed(1)}" stroke="${palette.edgeCond}" stroke-width="${markStroke(palette, 1.6)}" marker-end="url(#${ensureArrowMarker(palette.edgeCond, 'mini')})"/>`,
      );
    }
    parts.push(chrome.after);
    return parts.join('');
  },
};
