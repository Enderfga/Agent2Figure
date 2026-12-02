import { roleStyle } from '../emit/common.js';
import type { Rect } from '../layout.js';
import { PALETTES, type Palette, type RoleStyle } from '../palettes.js';
import { type CardSpec, cardBandText, cardChrome, layoutCard, measureCard } from './card.js';
import type { LeafOf, PrimitiveDef } from './index.js';
import { type InkMark, InkBox, addCubic, cubicAt, cubicPoints, ellipsePoints, inkDepthAlong, placedInk, isFrozenBadge, roundRect, textBadge, markStroke } from './shared.js';

type TrajectoryLeaf = LeafOf<'trajectory'>;
type Pt = [number, number];

interface DrawStyle {
  rs: RoleStyle;
  palette: Palette;
  marker: (color: string, variant: 'end' | 'mini') => string;
}

const NOMINAL_W: Record<TrajectoryLeaf['variant'], number> = { single: 170, teacher_student: 200, meanflow_chord: 200 };

const f1 = (n: number) => n.toFixed(1);
const curveD = (p0: Pt, p1: Pt, p2: Pt, p3: Pt) =>
  `M ${f1(p0[0])} ${f1(p0[1])} C ${f1(p1[0])} ${f1(p1[1])}, ${f1(p2[0])} ${f1(p2[1])}, ${f1(p3[0])} ${f1(p3[1])}`;

/**
 * Draws the trajectory with its curve running from x = ox to ox + W, the drawing's reference line at
 * y = oy, and returns the marks with their exact ink box and the marks as the ink-depth probe sees
 * them. Measuring calls it with neutral colors.
 */
function drawTrajectory(leaf: TrajectoryLeaf, ox: number, oy: number, W: number, st: DrawStyle): { parts: string[]; ink: Rect; marks: InkMark[] } {
  const { rs, palette } = st;
  const ink = new InkBox();
  const parts: string[] = [];
  const marks: InkMark[] = [];
  const curve = (p0: Pt, p1: Pt, p2: Pt, p3: Pt, hw: number) => marks.push({ line: cubicPoints(p0, p1, p2, p3), hw });
  const line = (a: Pt, b: Pt, hw: number) => marks.push({ line: [a, b], hw });
  const disc = (x: number, y: number, r: number) => marks.push({ disc: [x, y, r] });
  const px0 = ox;
  const px1 = ox + W;

  if (leaf.variant === 'teacher_student') {
    // Teacher reference vs student trajectory, density contours at a query time, matching pull arrow
    const pyTop = oy + 16;
    const pyBot = oy + 54;
    const T: Pt[] = [[px0, pyBot], [px0 + W * 0.25, pyTop - 10], [px0 + W * 0.65, pyTop - 8], [px1, pyTop + 18]];
    const S: Pt[] = [[px0, pyBot], [px0 + W * 0.28, pyTop + 16], [px0 + W * 0.62, pyBot - 6], [px1, pyBot - 12]];
    const [tqX, tqY] = cubicAt(T[0], T[1], T[2], T[3], 0.36);
    const [sqX, sqY] = cubicAt(S[0], S[1], S[2], S[3], 0.36);
    const grey = '#94A3B8';
    parts.push(
      `<ellipse cx="${f1(tqX)}" cy="${f1(tqY)}" rx="20" ry="13" fill="${grey}" fill-opacity="0.12" stroke="${grey}" stroke-width="${markStroke(palette, 0.7)}" stroke-opacity="0.4"/>`,
      `<ellipse cx="${f1(tqX)}" cy="${f1(tqY)}" rx="11" ry="7.5" fill="${grey}" fill-opacity="0.18" stroke="${grey}" stroke-width="${markStroke(palette, 0.7)}" stroke-opacity="0.5"/>`,
      `<ellipse cx="${f1(sqX)}" cy="${f1(sqY)}" rx="20" ry="13" fill="${rs.fill}" fill-opacity="0.55" stroke="${rs.stroke}" stroke-width="${markStroke(palette, 0.7)}" stroke-opacity="0.4"/>`,
      `<ellipse cx="${f1(sqX)}" cy="${f1(sqY)}" rx="11" ry="7.5" fill="${rs.fillEnd ?? rs.fill}" fill-opacity="0.6" stroke="${rs.stroke}" stroke-width="${markStroke(palette, 0.8)}" stroke-opacity="0.55"/>`,
      `<path d="${curveD(T[0], T[1], T[2], T[3])}" fill="none" stroke="${grey}" stroke-width="${markStroke(palette, 1.8)}" stroke-linecap="round"/>`,
      `<path d="${curveD(S[0], S[1], S[2], S[3])}" fill="none" stroke="${rs.stroke}" stroke-width="${palette.stroke.emphasis}" stroke-linecap="round"/>`,
      `<line x1="${f1(tqX)}" y1="${f1(tqY)}" x2="${f1(tqX + 24)}" y2="${f1(tqY - 6)}" stroke="#475569" stroke-width="${markStroke(palette, 1.8)}" marker-end="url(#${st.marker('#475569', 'mini')})"/>`,
      `<line x1="${f1(sqX)}" y1="${f1(sqY)}" x2="${f1(sqX + 24)}" y2="${f1(sqY - 3)}" stroke="#475569" stroke-width="${markStroke(palette, 1.8)}" marker-end="url(#${st.marker('#475569', 'mini')})"/>`,
      `<line x1="${f1(sqX)}" y1="${f1(sqY - 4)}" x2="${f1(tqX)}" y2="${f1(tqY + 5)}" stroke="${rs.stroke}" stroke-width="${markStroke(palette, 1.9)}" marker-end="url(#${st.marker(rs.stroke, 'mini')})"/>`,
    );
    ink.add(tqX - 20, tqY - 13).add(tqX + 20, tqY + 13).add(sqX - 20, sqY - 13).add(sqX + 20, sqY + 13);
    addCubic(ink, T[0], T[1], T[2], T[3], 1);
    addCubic(ink, S[0], S[1], S[2], S[3], 1.2);
    for (const [cx, cy] of [
      [tqX, tqY],
      [sqX, sqY],
    ]) {
      marks.push({ line: ellipsePoints(cx, cy, 20, 13), hw: 0.5 });
    }
    curve(T[0], T[1], T[2], T[3], 0.9);
    curve(S[0], S[1], S[2], S[3], 1.1);
    line([tqX, tqY], [tqX + 24, tqY - 6], 0.9);
    line([sqX, sqY], [sqX + 24, sqY - 3], 0.9);
    line([sqX, sqY - 4], [tqX, tqY + 5], 0.95);
    for (const u of [0.18, 0.36, 0.56, 0.78, 1.0]) {
      const [x, y] = cubicAt(T[0], T[1], T[2], T[3], u);
      parts.push(`<circle cx="${f1(x)}" cy="${f1(y)}" r="3.1" fill="${grey}"/>`);
      ink.add(x, y, 3.1);
      disc(x, y, 3.1);
    }
    [0, 0.18, 0.36, 0.56, 0.78, 1.0].forEach((u, idx) => {
      const [x, y] = cubicAt(S[0], S[1], S[2], S[3], u);
      const isEval = idx === 0 || idx === 3;
      parts.push(
        `<circle cx="${f1(x)}" cy="${f1(y)}" r="${isEval ? 4.2 : 3.7}" fill="${isEval ? rs.stroke : '#FFFFFF'}" stroke="${rs.stroke}" stroke-width="${markStroke(palette, 1.7)}"/>`,
      );
      ink.add(x, y, (isEval ? 4.2 : 3.7) + 0.85);
      disc(x, y, (isEval ? 4.2 : 3.7) + 0.85);
    });
  } else if (leaf.variant === 'meanflow_chord') {
    // Curve with the tangent at t and average-velocity chords back to earlier times r
    const pri = palette.roles.primary.stroke;
    const pyBot = oy + 58;
    const P: Pt[] = [[px0, pyBot], [px0 + W * 0.28, oy + 2], [px0 + W * 0.68, oy + 2], [px1, pyBot]];
    const [tx, ty] = cubicAt(P[0], P[1], P[2], P[3], 0.78);
    parts.push(
      `<path d="${curveD(P[0], P[1], P[2], P[3])}" fill="none" stroke="${pri}" stroke-width="${markStroke(palette, 1.9)}" opacity="0.8"/>`,
      `<line x1="${f1(tx)}" y1="${f1(ty)}" x2="${f1(tx - 24)}" y2="${f1(ty - 18)}" stroke="${pri}" stroke-width="${markStroke(palette, 1.9)}" marker-end="url(#${st.marker(pri, 'mini')})"/>`,
    );
    addCubic(ink, P[0], P[1], P[2], P[3], 1);
    ink.add(tx - 24, ty - 18, 2.5);
    curve(P[0], P[1], P[2], P[3], 0.95);
    line([tx, ty], [tx - 24, ty - 18], 0.95);
    for (const u of [0.16, 0.36, 0.54]) {
      const [rx, ry] = cubicAt(P[0], P[1], P[2], P[3], u);
      parts.push(
        `<line x1="${f1(tx)}" y1="${f1(ty)}" x2="${f1(rx + 4)}" y2="${f1(ry + 1)}" stroke="${rs.stroke}" stroke-width="${markStroke(palette, 1.8)}" opacity="0.92" marker-end="url(#${st.marker(rs.stroke, 'mini')})"/>`,
        `<circle cx="${f1(rx)}" cy="${f1(ry)}" r="3.5" fill="#FFFFFF" stroke="${rs.stroke}" stroke-width="${markStroke(palette, 1.6)}"/>`,
      );
      ink.add(rx, ry, 4.3);
      disc(rx, ry, 4.3);
      line([tx, ty], [rx + 4, ry + 1], 0.9);
    }
    parts.push(`<circle cx="${f1(tx)}" cy="${f1(ty)}" r="4.3" fill="${rs.stroke}"/>`);
    ink.add(tx, ty, 4.3);
    disc(tx, ty, 4.3);
  } else {
    const pyBase = oy + 28;
    const amp = 15;
    const n = leaf.waypoints ?? 5;
    const P: Pt[] = [[px0, pyBase + 5], [px0 + W * 0.34, pyBase - amp * 1.35], [px0 + W * 0.66, pyBase + amp * 1.1], [px1, pyBase - 4]];
    const d = curveD(P[0], P[1], P[2], P[3]);
    if (leaf.ribbon) {
      parts.push(`<path d="${d}" fill="none" stroke="${rs.fillEnd ?? rs.fill}" stroke-width="${markStroke(palette, 14)}" stroke-linecap="round" opacity="0.85"/>`);
      addCubic(ink, P[0], P[1], P[2], P[3], 7);
      curve(P[0], P[1], P[2], P[3], 7);
    }
    parts.push(
      `<path d="${d}" fill="none" stroke="${rs.stroke}" stroke-width="${palette.stroke.emphasis}" stroke-linecap="round" marker-end="url(#${st.marker(rs.stroke, 'end')})"/>`,
    );
    addCubic(ink, P[0], P[1], P[2], P[3], 1.1);
    ink.add(P[3][0], P[3][1], 4.5);
    curve(P[0], P[1], P[2], P[3], 1.1);
    disc(P[3][0], P[3][1], 4.5);
    for (let i = 0; i < n - 1; i++) {
      const [x, y] = cubicAt(P[0], P[1], P[2], P[3], i / (n - 1));
      const r = i === 0 ? 4.5 : 3.6;
      parts.push(`<circle cx="${f1(x)}" cy="${f1(y)}" r="${r}" fill="${i === 0 ? '#FFFFFF' : rs.stroke}" stroke="${rs.stroke}" stroke-width="${markStroke(palette, 1.6)}"/>`);
      ink.add(x, y, r + 0.8);
      disc(x, y, r + 0.8);
    }
  }
  return { parts, ink: ink.rect(), marks };
}

/** Colors and markers measuring draws with: only the geometry of the drawing is read. */
const NEUTRAL: DrawStyle = {
  rs: PALETTES.warm_diagram.roles.neutral,
  palette: PALETTES.warm_diagram,
  marker: () => 'm',
};

/** Ink of the drawing at its nominal width, drawn with its reference at the origin. */
function localInk(leaf: TrajectoryLeaf): Rect {
  return drawTrajectory(leaf, 0, 0, NOMINAL_W[leaf.variant], NEUTRAL).ink;
}

/** The trajectory drawn in its placed graphic box, its curve widened by the extra width (the ink's padding around the curve is unchanged). */
function drawPlaced(leaf: TrajectoryLeaf, g: Rect, st: DrawStyle): ReturnType<typeof drawTrajectory> {
  const local = localInk(leaf);
  const W = NOMINAL_W[leaf.variant] + (g.w - local.w);
  return drawTrajectory(leaf, g.x - local.x, g.y + (g.h - local.h) / 2 - local.y, W, st);
}

function cardSpec(leaf: TrajectoryLeaf): CardSpec {
  const ink = localInk(leaf);
  return {
    framed: !leaf.frameless,
    title: leaf.label,
    titleWrapW: leaf.variant === 'single' ? 200 : 230,
    icon: leaf.icon,
    chip: textBadge(leaf.badge),
    graphicW: Math.ceil(ink.w),
    graphicH: Math.ceil(ink.h),
    stretchX: true,
    caption: leaf.sublabel,
  };
}

/** Trajectory: a waypoint curve, a teacher/student pair or a MeanFlow chord fan. */
export const trajectoryPrimitive: PrimitiveDef<'trajectory'> = {
  kind: 'trajectory',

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
      return { marks: drawPlaced(leaf, layout.graphic, NEUTRAL).marks, anchor: roundRect(layout.ink) };
    });
    return inkDepthAlong(marks, anchor, side, at);
  },

  emit(node, sn, { palette, scale, ensureArrowMarker }) {
    const rs = roleStyle(palette, node.role);
    const spec = cardSpec(node);
    const layout = layoutCard(spec, sn.rect, scale, sn.bands);
    const chrome = cardChrome(layout, { palette, scale, rs, icon: node.icon, frozen: isFrozenBadge(node.badge) });
    const drawn = drawPlaced(node, layout.graphic, { rs, palette, marker: ensureArrowMarker });
    return chrome.before + drawn.parts.join('') + chrome.after;
  },
};
