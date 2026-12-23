/**
 * How wide each label may become before it meets something. The boxes of a figure are sized for the
 * font it was laid out in, so a label set in another font needs to know the space it has: from its
 * anchor to the nearest outline, page edge or other label at its own height.
 */

import type { Pt } from '../../audit/svg-geometry.js';

/** A label line as the compiler placed it, in drawing units. */
export interface PlacedLine {
  x: number;
  baseline: number;
  width: number;
  size: number;
  anchor: 'start' | 'middle' | 'end';
}

/** The band a line of text fills above and below its baseline, in font sizes: capitals to descenders. */
const ABOVE = 0.72;
const BELOW = 0.2;
/** Heights in that band at which outlines are looked for: slanted sides are nearer at one end. */
const LEVELS = [0.02, 0.25, 0.5, 0.75, 0.98];

const span = (l: PlacedLine): [number, number] => {
  const left = l.x - (l.anchor === 'middle' ? l.width / 2 : l.anchor === 'end' ? l.width : 0);
  return [left, left + l.width];
};
const band = (l: PlacedLine): [number, number] => [l.baseline - ABOVE * l.size, l.baseline + BELOW * l.size];

/**
 * The widest each line may be, around its own anchor. `outlines` are the shapes drawn, as polylines.
 * A label that fills its place already has `slack` more: TeX and the compiler differ a little in widths.
 * Two labels side by side share the space between them, because both may grow.
 */
export function roomOf(lines: readonly PlacedLine[], outlines: readonly (readonly Pt[])[], canvas: { width: number }, slack: number): number[] {
  return lines.map((line, i) => {
    const [x0, x1] = span(line);
    const [top, bottom] = band(line);
    const middle = (x0 + x1) / 2;
    let [left, right] = [0, canvas.width];
    // What already crosses the label (a line behind it) is no limit to it
    const limit = (x: number, share = 1) => {
      if (x <= x0 + 0.5 && x < middle) left = Math.max(left, x0 - (x0 - x) * share);
      else if (x >= x1 - 0.5 && x > middle) right = Math.min(right, x1 + (x - x1) * share);
    };
    for (const pts of outlines) {
      for (let k = 1; k < pts.length; k++) {
        const [a, b] = [pts[k - 1], pts[k]];
        if (Math.max(a.y, b.y) < top || Math.min(a.y, b.y) > bottom) continue;
        if (a.y >= top && a.y <= bottom) limit(a.x);
        if (b.y >= top && b.y <= bottom) limit(b.x);
        if (a.y === b.y) continue;
        for (const at of LEVELS) {
          const t = (top + at * (bottom - top) - a.y) / (b.y - a.y);
          if (t >= 0 && t <= 1) limit(a.x + t * (b.x - a.x));
        }
      }
    }
    lines.forEach((other, j) => {
      const [otop, obottom] = band(other);
      if (j === i || otop >= bottom || obottom <= top) return;
      const [o0, o1] = span(other);
      limit(o1, 0.5);
      limit(o0, 0.5);
    });
    const room = line.anchor === 'middle' ? 2 * Math.min(line.x - left, right - line.x) : line.anchor === 'end' ? line.x - left : right - line.x;
    return Math.max(room, line.width + slack);
  });
}
