import { roleStyle } from '../emit/common.js';
import { measureLineExtents, measureTextWidth } from '../text-measure.js';
import { type CardLayout, type CardSpec, cardBandText, cardChrome, layoutCard, measureCard } from './card.js';
import type { LayoutScale, LeafOf, PrimitiveDef } from './index.js';
import { type InkMark, TEXT_ASCENT, TEXT_DESCENT, cubicAt, geometryScale, inkDepthAlong, placedInk, isFrozenBadge, roundRect, textBadge, textLine, typeScale, markStroke } from './shared.js';

type FlowLeaf = LeafOf<'flow_field'>;

/** Width of each density marginal flanking the channel. */
const MARGIN_W = 23;
const CHANNEL_H = 82;
const TICK_GAP = 6;
const MIN_GRAPHIC_W = 250;

/** Fractions of the channel where the dashed time-slice guides and two mid ticks sit. */
const GUIDES: Record<number, number[]> = { 0: [0.36, 0.68], 1: [0.5], 2: [0.36, 0.68], 3: [0.25, 0.5, 0.75] };

/**
 * Axis ticks under the channel, all in one vocabulary. The defaults are values of the flow time,
 * 0 to 1 (MeanFlow marks its two times r and t, consistency models their steps), set as TeX like
 * the field's own $v$ and $u$; custom end tags without mid tags draw no mid ticks, so author
 * vocabulary is never mixed with the defaults.
 */
function axisTicks(leaf: FlowLeaf): { left: string; right: string; mids: string[] } {
  const custom = leaf.leftTag !== undefined || leaf.rightTag !== undefined;
  const defaultMids = leaf.style === 'meanflow' ? ['$r$', '$t$'] : leaf.style === 'consistency' ? ['$t_1$', '$t_2$'] : [];
  return {
    left: leaf.leftTag ?? '$0$',
    right: leaf.rightTag ?? '$1$',
    mids: (leaf.midTags ?? (custom ? [] : defaultMids)).slice(0, 3),
  };
}

/** Channel width needed so neighbouring tick labels keep an 8px gap. */
function minChannelWidth(leaf: FlowLeaf, scale: LayoutScale): number {
  const fs = typeScale(scale).small;
  const t = axisTicks(leaf);
  const pos = [0, ...(t.mids.length > 0 ? GUIDES[t.mids.length] : []), 1];
  const labels = [t.left, ...t.mids, t.right];
  const widths = labels.map((l) => measureTextWidth(l, fs));
  let need = 0;
  for (let i = 0; i + 1 < labels.length; i++) {
    need = Math.max(need, ((widths[i] + widths[i + 1]) / 2 + 8) / Math.max(0.05, pos[i + 1] - pos[i]));
  }
  // End tags centered on the channel ends must not run past the marginals.
  return Math.max(need, widths[0] - 2 * MARGIN_W, widths[widths.length - 1] - 2 * MARGIN_W);
}

function cardSpec(leaf: FlowLeaf, scale: LayoutScale): CardSpec {
  const small = typeScale(scale).small;
  return {
    framed: !leaf.frameless,
    title: leaf.label,
    titleWrapW: 250,
    icon: leaf.icon,
    chip: textBadge(leaf.badge),
    graphicW: Math.ceil(Math.max(MIN_GRAPHIC_W, minChannelWidth(leaf, scale) + 2 * MARGIN_W)),
    // The channel grows with large type, so its annotations keep clear of the trajectory
    graphicH: Math.round(CHANNEL_H * geometryScale(scale)),
    stretchX: true,
    below: TICK_GAP + (TEXT_ASCENT + TEXT_DESCENT) * small,
    caption: leaf.sublabel,
  };
}

/** The channel of a flow field in its card layout: between the two density marginals. */
function channelOf(layout: CardLayout) {
  const g = layout.graphic;
  const xL = g.x + MARGIN_W;
  const xR = g.x + g.w - MARGIN_W;
  return { xL, xR, chanTop: g.y, chanBot: g.y + g.h, chanH: g.h };
}

/** Gaussian prior on the left, bimodal data on the right. */
const MARGINALS: Array<[-1 | 1, (u: number) => number]> = [
  [-1, (u) => Math.exp(-Math.pow((u - 0.5) / 0.22, 2))],
  [1, (u) => 0.92 * Math.exp(-Math.pow((u - 0.26) / 0.12, 2)) + 0.78 * Math.exp(-Math.pow((u - 0.72) / 0.13, 2))],
];

/** Outline of a density marginal: a lobe outward from its base line beside the channel. */
function marginalPoints(side: -1 | 1, density: (u: number) => number, ch: ReturnType<typeof channelOf>): Pt[] {
  const base = side < 0 ? ch.xL - 3 : ch.xR + 3;
  const samples = 28;
  return Array.from({ length: samples + 1 }, (_, i) => {
    const u = i / samples;
    return [base + side * density(u) * (MARGIN_W - 3), ch.chanTop + u * ch.chanH] as Pt;
  });
}

/** The lobes, channel lines and end guides, as the ink-depth probe sees them. */
function inkMarks(layout: CardLayout): InkMark[] {
  const ch = channelOf(layout);
  return [
    ...MARGINALS.map(([side, density]): InkMark => ({ line: marginalPoints(side, density, ch), hw: 1.15 })),
    ...[ch.chanTop, ch.chanBot].map((y): InkMark => ({ line: [[ch.xL, y], [ch.xR, y]], hw: 0.6 })),
    ...[ch.xL, ch.xR].map((x): InkMark => ({ line: [[x, ch.chanTop], [x, ch.chanBot]], hw: 0.45 })),
  ];
}

/** The time-axis tick labels under the channel: text, center and box, as emit draws them. */
function tickBoxes(leaf: FlowLeaf, layout: CardLayout, scale: LayoutScale): Array<{ text: string; cx: number; baseline: number; box: Box }> {
  const g = layout.graphic;
  const { xL, xR, chanBot } = channelOf(layout);
  const fs = typeScale(scale).small;
  const ticks = axisTicks(leaf);
  const guides = GUIDES[ticks.mids.length];
  const baseline = chanBot + TICK_GAP + TEXT_ASCENT * fs;
  const at = [xL, ...ticks.mids.map((_, i) => xL + (xR - xL) * guides[i]), xR];
  return [ticks.left, ...ticks.mids, ticks.right].map((text, i) => {
    const w = measureTextWidth(text, fs);
    const ext = measureLineExtents(text, fs);
    const cx = Math.max(g.x + w / 2, Math.min(g.x + g.w - w / 2, at[i]));
    const top = baseline - Math.max(TEXT_ASCENT * fs, ext.ascent);
    return { text, cx, baseline, box: { x: cx - w / 2, y: top, w, h: baseline + Math.max(TEXT_DESCENT * fs, ext.descent) - top } };
  });
}

/** A label box clamped inside the channel, so its backdrop never touches the channel's frame lines. */
function clampLabel(x: number, y: number, w: number, h: number, chan: { x0: number; x1: number; y0: number; y1: number }) {
  const cx = Math.max(chan.x0 + 2, Math.min(chan.x1 - w - 2, x));
  const cy = Math.max(chan.y0 + 2, Math.min(chan.y1 - h - 2, y));
  return { x: cx, y: cy, w, h };
}

type Pt = [number, number];
type Box = { x: number; y: number; w: number; h: number };

/** Whether segment a–b enters the box. */
function segmentEntersBox(a: Pt, b: Pt, r: Box): boolean {
  // Liang–Barsky clip of the segment against the box
  let t0 = 0;
  let t1 = 1;
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const edges: Array<[number, number]> = [
    [-dx, a[0] - r.x],
    [dx, r.x + r.w - a[0]],
    [-dy, a[1] - r.y],
    [dy, r.y + r.h - a[1]],
  ];
  for (const [p, q] of edges) {
    if (Math.abs(p) < 1e-9) {
      if (q < 0) return false;
      continue;
    }
    const t = q / p;
    if (p < 0) t0 = Math.max(t0, t);
    else t1 = Math.min(t1, t);
    if (t0 > t1) return false;
  }
  return true;
}

/**
 * Where an annotation of size w×h goes near its preferred top-left corner (x, y): the nearest
 * position inside the channel whose box (and a little margin) touches none of the drawn polylines,
 * so its backdrop never masks the drawing. Falls back to the clamped preferred position.
 */
function freeLabelBox(x: number, y: number, w: number, h: number, chan: { x0: number; x1: number; y0: number; y1: number }, ink: Pt[][]): Box {
  const offsets: Pt[] = [];
  for (let dy = -48; dy <= 48; dy += 3) for (let dx = -96; dx <= 96; dx += 4) offsets.push([dx, dy]);
  offsets.sort((p, q) => Math.hypot(p[0], p[1] * 1.5) - Math.hypot(q[0], q[1] * 1.5) || p[1] - q[1] || p[0] - q[0]);
  for (const [dx, dy] of offsets) {
    const box = clampLabel(x + dx, y + dy, w, h, chan);
    const keep = { x: box.x - 1.5, y: box.y - 1.5, w: box.w + 3, h: box.h + 3 };
    if (!ink.some((line) => line.some((p, i) => i > 0 && segmentEntersBox(line[i - 1], p, keep)))) return box;
  }
  return clampLabel(x, y, w, h, chan);
}

/** Points along a cubic Bezier, dense enough to test boxes against. */
function sampleCubic(c: Pt[], n = 40): Pt[] {
  return Array.from({ length: n + 1 }, (_, i) => cubicAt(c[0], c[1], c[2], c[3], i / n));
}

/** Points along a quadratic Bezier. */
function sampleQuad(p0: Pt, c: Pt, p1: Pt, n = 24): Pt[] {
  return Array.from({ length: n + 1 }, (_, i) => {
    const t = i / n;
    const u = 1 - t;
    return [u * u * p0[0] + 2 * u * t * c[0] + t * t * p1[0], u * u * p0[1] + 2 * u * t * c[1] + t * t * p1[1]] as Pt;
  });
}

/** Outline of an ellipse as a closed polyline. */
function sampleEllipse(cx: number, cy: number, rx: number, ry: number, n = 32): Pt[] {
  return Array.from({ length: n + 1 }, (_, i) => [cx + rx * Math.cos((2 * Math.PI * i) / n), cy + ry * Math.sin((2 * Math.PI * i) / n)] as Pt);
}

/** A circle's outline (a dot or a ring) as a closed polyline. */
const sampleCircle = (cx: number, cy: number, r: number): Pt[] => sampleEllipse(cx, cy, r, r, 16);

/**
 * Flow field: probability-flow streamlines between p_0 / p_1 density marginals, with a highlighted
 * ODE, MeanFlow, consistency or denoising trajectory.
 */
export const flowFieldPrimitive: PrimitiveDef<'flow_field'> = {
  kind: 'flow_field',

  measure(leaf, { scale, width }) {
    return measureCard(cardSpec(leaf, scale), scale, width);
  },

  anchorRect(leaf, rect, { scale, bands }) {
    return roundRect(layoutCard(cardSpec(leaf, scale), rect, scale, bands).ink);
  },

  // Under the channel it draws only its tick labels, so an approach may pass between them
  bandText(leaf, rect, { scale, bands }) {
    return cardBandText(cardSpec(leaf, scale), rect, scale, bands, (layout) => tickBoxes(leaf, layout, scale).map((t) => t.box));
  },

  inkDepth(leaf, rect, { scale, bands }, side, at) {
    if (!leaf.frameless) return 0;
    const { marks, anchor } = placedInk(leaf, rect, scale, bands, () => {
      const layout = layoutCard(cardSpec(leaf, scale), rect, scale, bands);
      return { marks: inkMarks(layout), anchor: roundRect(layout.ink) };
    });
    return inkDepthAlong(marks, anchor, side, at);
  },

  emit(node, sn, { palette, scale, ensureArrowMarker }) {
    const rs = roleStyle(palette, node.role);
    const ts = typeScale(scale);
    const layout = layoutCard(cardSpec(node, scale), sn.rect, scale, sn.bands);
    const chrome = cardChrome(layout, { palette, scale, rs, icon: node.icon, frozen: isFrozenBadge(node.badge) });
    const parts: string[] = [chrome.before];
    const g = layout.graphic;

    const channel = channelOf(layout);
    const { xL, xR, chanTop, chanH, chanBot } = channel;
    const chanW = xR - xL;
    const ticks = axisTicks(node);
    const guides = GUIDES[ticks.mids.length];
    const hair = palette.stroke.hairline;

    parts.push(
      `<line x1="${xL.toFixed(1)}" y1="${chanTop.toFixed(1)}" x2="${xR.toFixed(1)}" y2="${chanTop.toFixed(1)}" stroke="${palette.ink}" stroke-opacity="0.85" stroke-width="${palette.stroke.thin}"/>`,
      `<line x1="${xL.toFixed(1)}" y1="${chanBot.toFixed(1)}" x2="${xR.toFixed(1)}" y2="${chanBot.toFixed(1)}" stroke="${palette.ink}" stroke-opacity="0.85" stroke-width="${palette.stroke.thin}"/>`,
    );
    // The marks drawn inside the channel, as polylines: annotations are placed clear of them. The
    // faint dashed streamlines are background texture, which a label's backdrop may cover.
    const ink: Pt[][] = [];
    for (const gx of [xL, ...guides.map((f) => xL + chanW * f), xR]) {
      ink.push([
        [gx, chanTop],
        [gx, chanBot],
      ]);
      parts.push(
        `<line x1="${gx.toFixed(1)}" y1="${chanTop.toFixed(1)}" x2="${gx.toFixed(1)}" y2="${chanBot.toFixed(1)}" stroke="#CBD5E1" stroke-width="${hair}" stroke-dasharray="3 3"/>`,
      );
    }

    // Vertical density marginals: Gaussian prior on the left, bimodal data on the right. The lobe's
    // tint is an element opacity, which every PDF viewer honours on a gradient fill.
    for (const [side, density] of MARGINALS) {
      const base = side < 0 ? xL - 3 : xR + 3;
      const lineD = 'M ' + marginalPoints(side, density, channel).map(([x, y]) => `${x.toFixed(1)} ${y.toFixed(1)}`).join(' L ');
      parts.push(
        `<g opacity="0.14"><path d="${lineD} L ${base.toFixed(1)} ${chanBot.toFixed(1)} L ${base.toFixed(1)} ${chanTop.toFixed(1)} Z" fill="url(#a2f-density-grad)"/></g>`,
        `<path d="${lineD}" fill="none" stroke="url(#a2f-density-grad)" stroke-width="${markStroke(palette, 2.3)}" stroke-linecap="round"/>`,
      );
    }

    // Streamlines: a cubic Bezier fan from the unimodal prior into the bimodal data marginal
    const streamSpecs: Array<[number, number, number, number]> = [
      [0.18, 0.14, 0.12, 0.15],
      [0.29, 0.21, 0.19, 0.22],
      [0.39, 0.3, 0.25, 0.28],
      [0.47, 0.42, 0.33, 0.34],
      [0.54, 0.57, 0.63, 0.65],
      [0.62, 0.66, 0.71, 0.72],
      [0.72, 0.76, 0.78, 0.79],
      [0.83, 0.85, 0.87, 0.86],
    ];
    const ctrl = (s: [number, number, number, number]): Array<[number, number]> => [
      [xL + 2, chanTop + chanH * s[0]],
      [xL + chanW * 0.36, chanTop + chanH * s[1]],
      [xL + chanW * 0.68, chanTop + chanH * s[2]],
      [xR - 2, chanTop + chanH * s[3]],
    ];
    const pathD = (s: [number, number, number, number]) => {
      const [p0, p1, p2, p3] = ctrl(s);
      return `M ${p0[0].toFixed(1)} ${p0[1].toFixed(1)} C ${p1[0].toFixed(1)} ${p1[1].toFixed(1)}, ${p2[0].toFixed(1)} ${p2[1].toFixed(1)}, ${p3[0].toFixed(1)} ${p3[1].toFixed(1)}`;
    };
    const streamMarker = ensureArrowMarker('#475569', 'mini');
    for (const s of streamSpecs) {
      parts.push(
        `<path d="${pathD(s)}" fill="none" stroke="#475569" stroke-width="${markStroke(palette, 1.05)}" stroke-dasharray="2.4 2.4" opacity="0.46" marker-end="url(#${streamMarker})"/>`,
      );
    }

    const heroSpec: [number, number, number, number] = [0.46, 0.36, 0.24, 0.27];
    const at = (u: number) => {
      const [p0, p1, p2, p3] = ctrl(heroSpec);
      return cubicAt(p0, p1, p2, p3, u);
    };
    const [z0x, z0y] = at(0.04);
    const [zrx, zry] = at(0.36);
    const [ztx, zty] = at(0.68);
    const [z1x, z1y] = at(0.96);
    const rsMini = ensureArrowMarker(rs.stroke, 'mini');
    const priStroke = palette.roles.primary.stroke;
    const priMini = ensureArrowMarker(priStroke, 'mini');
    const inkMini = ensureArrowMarker(palette.ink, 'mini');
    const mathFs = ts.caption;
    const chan = { x0: xL, x1: xR, y0: chanTop, y1: chanBot };

    // A math label with a light backdrop, kept inside the channel and placed clear of the drawing.
    // TeX (`$v$`) is set by the TeX engine; other text is set in italic, like a variable. The
    // backdrop holds the label as measured, scripts and fractions included.
    const label = (text: string, x: number, y: number, fill: string) => {
      if (!text) return;
      const italic = !text.includes('$');
      const ext = measureLineExtents(text, mathFs, { italic });
      const w = measureTextWidth(text, mathFs, { italic }) + 6;
      const h = ext.ascent + ext.descent + 4;
      const box = freeLabelBox(x, y, w, h, chan, ink);
      parts.push(
        `<rect x="${box.x.toFixed(1)}" y="${box.y.toFixed(1)}" width="${box.w.toFixed(1)}" height="${box.h.toFixed(1)}" rx="3" fill="#FFFFFF" fill-opacity="0.88"/>`,
        textLine(box.x + 3, box.y + 2 + ext.ascent, text, { fontSize: mathFs, fill, italic }),
      );
    };
    const vectorLabel = node.vectorLabel ?? '$v$';

    if (node.style === 'meanflow') {
      // Instantaneous tangent velocity at z_r against the average-velocity chord from z_r to z_t
      const chordC: Pt = [(zrx + ztx) / 2, Math.max(zry, zty) + 14];
      ink.push(
        sampleCubic(ctrl(heroSpec)),
        sampleEllipse(zrx, zry, 15, 11),
        sampleQuad([zrx, zry], chordC, [ztx - 3, zty + 2]),
        [
          [zrx, zry],
          [zrx + 26, zry - 12],
        ],
        sampleCircle(zrx, zry, 4),
        sampleCircle(ztx, zty, 4),
      );
      parts.push(
        `<path d="${pathD(heroSpec)}" fill="none" stroke="${priStroke}" stroke-width="${markStroke(palette, 2)}" opacity="0.88"/>`,
        `<ellipse cx="${zrx.toFixed(1)}" cy="${zry.toFixed(1)}" rx="15" ry="11" fill="${rs.fill}" fill-opacity="0.55" stroke="${rs.stroke}" stroke-width="${markStroke(palette, 0.7)}" stroke-opacity="0.45"/>`,
        `<path d="M ${zrx.toFixed(1)} ${zry.toFixed(1)} Q ${((zrx + ztx) / 2).toFixed(1)} ${(Math.max(zry, zty) + 14).toFixed(1)} ${(ztx - 3).toFixed(1)} ${(zty + 2).toFixed(1)}" fill="none" stroke="${rs.stroke}" stroke-width="${palette.stroke.emphasis}" marker-end="url(#${rsMini})"/>`,
        `<line x1="${zrx.toFixed(1)}" y1="${zry.toFixed(1)}" x2="${(zrx + 26).toFixed(1)}" y2="${(zry - 12).toFixed(1)}" stroke="${priStroke}" stroke-width="${markStroke(palette, 2)}" marker-end="url(#${priMini})"/>`,
        `<circle cx="${zrx.toFixed(1)}" cy="${zry.toFixed(1)}" r="4" fill="#FFFFFF" stroke="${rs.stroke}" stroke-width="${markStroke(palette, 1.8)}"/>`,
        `<circle cx="${ztx.toFixed(1)}" cy="${zty.toFixed(1)}" r="4" fill="${rs.stroke}" stroke="#FFFFFF" stroke-width="${palette.stroke.thin}"/>`,
      );
      label(vectorLabel, zrx + 28, zry - 12 - mathFs - 2, palette.roles.primary.text);
      const chord = node.chordLabel ?? '$u$';
      const chordW = measureTextWidth(chord, mathFs, { italic: !chord.includes('$') }) + 6;
      label(chord, (zrx + ztx) / 2 - chordW / 2, Math.max(zry, zty) + 12, rs.text);
    } else if (node.style === 'consistency' || node.style === 'denoise') {
      // Multi-step jumps along the trajectory
      parts.push(
        `<path d="M ${z0x.toFixed(1)} ${z0y.toFixed(1)} Q ${((z0x + zrx) / 2).toFixed(1)} ${(Math.min(z0y, zry) - 10).toFixed(1)} ${(zrx - 3).toFixed(1)} ${zry.toFixed(1)}" fill="none" stroke="${rs.stroke}" stroke-width="${markStroke(palette, 1.9)}" stroke-dasharray="4 3" marker-end="url(#${rsMini})"/>`,
        `<path d="M ${zrx.toFixed(1)} ${zry.toFixed(1)} Q ${((zrx + ztx) / 2).toFixed(1)} ${(Math.max(zry, zty) + 12).toFixed(1)} ${(ztx - 3).toFixed(1)} ${zty.toFixed(1)}" fill="none" stroke="${rs.stroke}" stroke-width="${palette.stroke.emphasis}" marker-end="url(#${rsMini})"/>`,
        `<path d="M ${ztx.toFixed(1)} ${zty.toFixed(1)} Q ${((ztx + z1x) / 2).toFixed(1)} ${(Math.max(zty, z1y) + 10).toFixed(1)} ${(z1x - 3).toFixed(1)} ${z1y.toFixed(1)}" fill="none" stroke="${rs.stroke}" stroke-width="${palette.stroke.emphasis}" marker-end="url(#${rsMini})"/>`,
        `<circle cx="${z0x.toFixed(1)}" cy="${z0y.toFixed(1)}" r="3.6" fill="${rs.stroke}"/>`,
        `<circle cx="${zrx.toFixed(1)}" cy="${zry.toFixed(1)}" r="3.8" fill="#FFFFFF" stroke="${rs.stroke}" stroke-width="${markStroke(palette, 1.8)}"/>`,
        `<circle cx="${ztx.toFixed(1)}" cy="${zty.toFixed(1)}" r="3.8" fill="${rs.stroke}"/>`,
        `<circle cx="${z1x.toFixed(1)}" cy="${z1y.toFixed(1)}" r="3.8" fill="${rs.stroke}"/>`,
      );
    } else {
      // Flow-matching ODE: transport path, density contours at z_t and its tangent velocity
      const [zmx, zmy] = at(0.52);
      ink.push(
        sampleEllipse(zmx, zmy, 22, 14),
        sampleCubic(ctrl(heroSpec)),
        [
          [zmx, zmy],
          [zmx + 28, zmy - 11],
        ],
        sampleCircle(z0x, z0y, 3.4),
        sampleCircle(zmx, zmy, 4.2),
      );
      parts.push(
        `<ellipse cx="${zmx.toFixed(1)}" cy="${zmy.toFixed(1)}" rx="22" ry="14" fill="${rs.fill}" fill-opacity="0.45" stroke="${rs.stroke}" stroke-width="${markStroke(palette, 0.7)}" stroke-opacity="0.35"/>`,
        `<ellipse cx="${zmx.toFixed(1)}" cy="${zmy.toFixed(1)}" rx="13" ry="8.5" fill="${rs.fillEnd ?? rs.fill}" fill-opacity="0.55" stroke="${rs.stroke}" stroke-width="${markStroke(palette, 0.8)}" stroke-opacity="0.5"/>`,
        `<path d="${pathD(heroSpec)}" fill="none" stroke="${rs.stroke}" stroke-width="${markStroke(palette, 2.3)}" marker-end="url(#${rsMini})"/>`,
        `<line x1="${zmx.toFixed(1)}" y1="${zmy.toFixed(1)}" x2="${(zmx + 28).toFixed(1)}" y2="${(zmy - 11).toFixed(1)}" stroke="${palette.ink}" stroke-width="${markStroke(palette, 2)}" marker-end="url(#${inkMini})"/>`,
        `<circle cx="${z0x.toFixed(1)}" cy="${z0y.toFixed(1)}" r="3.4" fill="${priStroke}"/>`,
        `<circle cx="${zmx.toFixed(1)}" cy="${zmy.toFixed(1)}" r="4.2" fill="#FFFFFF" stroke="${rs.stroke}" stroke-width="${markStroke(palette, 2)}"/>`,
      );
      label(vectorLabel, zmx + 30, zmy - 11 - mathFs - 2, palette.ink);
    }

    // Time-axis ticks under the channel, all in one style
    for (const t of tickBoxes(node, layout, scale)) {
      parts.push(textLine(t.cx, t.baseline, t.text, { fontSize: ts.small, fill: palette.subInk, anchor: 'middle' }));
    }

    parts.push(chrome.after);
    return parts.join('');
  },
};
