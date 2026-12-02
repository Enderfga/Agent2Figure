import { roleStyle } from '../emit/common.js';
import type { Rect } from '../layout.js';
import { PALETTES, type Palette, type RoleStyle } from '../palettes.js';
import { type CardSpec, cardBandText, cardChrome, layoutCard, measureCard } from './card.js';
import type { LeafOf, PrimitiveDef } from './index.js';
import { InkBox, roundRect, markStroke } from './shared.js';

type VolumeLeaf = LeafOf<'volume3d'>;

const f1 = (n: number) => n.toFixed(1);

/**
 * Draws the volume with its local origin at (ox, oy) and returns the marks and their ink box.
 * Measuring calls it with neutral colors.
 */
function drawVolume(
  leaf: VolumeLeaf,
  ox: number,
  oy: number,
  rs: RoleStyle,
  roleKey: string,
  marker: (color: string) => string,
  palette: Palette,
): { parts: string[]; ink: Rect } {
  const parts: string[] = [];
  const ink = new InkBox();
  const isoBox = (bx: number, by: number, bw: number, bh: number, dx: number, dy: number, alpha = 1) => {
    parts.push(
      `<polygon points="${f1(bx)},${f1(by)} ${f1(bx + dx)},${f1(by - dy)} ${f1(bx + bw + dx)},${f1(by - dy)} ${f1(bx + bw)},${f1(by)}" fill="${rs.fill}" stroke="${rs.stroke}" stroke-width="${palette.stroke.thin}" opacity="${alpha}"/>`,
      `<polygon points="${f1(bx + bw)},${f1(by)} ${f1(bx + bw + dx)},${f1(by - dy)} ${f1(bx + bw + dx)},${f1(by + bh - dy)} ${f1(bx + bw)},${f1(by + bh)}" fill="${rs.stroke}" fill-opacity="${(0.32 * alpha).toFixed(2)}" stroke="${rs.stroke}" stroke-width="${palette.stroke.thin}"/>`,
      `<rect x="${f1(bx)}" y="${f1(by)}" width="${f1(bw)}" height="${f1(bh)}" fill="url(#grad-${roleKey})" stroke="${rs.stroke}" stroke-width="${markStroke(palette, 1.35)}" opacity="${alpha}"/>`,
    );
    ink.add(bx, by - dy, 0.7).add(bx + bw + dx, by + bh, 0.7);
  };

  if (leaf.style === 'pyramid') {
    const count = leaf.count ?? 3;
    let bx = ox;
    for (let i = 0; i < count; i++) {
      const frac = 1 - i * 0.2;
      const bh = 52 * frac;
      const bw = 16 + i * 3;
      isoBox(bx, oy + 7 + (52 - bh) / 2, bw, bh, 9, 7, 0.85 + i * 0.05);
      bx += 28;
    }
  } else if (leaf.style === 'filmstrip') {
    const count = leaf.count ?? 4;
    const fw = 36;
    const fh = 32;
    const step = 20;
    const totalW = fw + (count - 1) * step;
    for (let i = 0; i < count; i++) {
      const fx = ox + i * step;
      const fy = oy + i * 3;
      parts.push(
        `<rect x="${f1(fx)}" y="${f1(fy)}" width="${fw}" height="${fh}" rx="4" fill="${i === count - 1 ? rs.fillEnd ?? rs.fill : '#FFFFFF'}" stroke="${rs.stroke}" stroke-width="${markStroke(palette, 1.3)}"/>`,
        `<circle cx="${f1(fx + 12)}" cy="${f1(fy + 12)}" r="3.5" fill="${rs.stroke}" opacity="0.35"/>`,
        `<path d="M ${f1(fx + 5)} ${f1(fy + fh - 6)} L ${f1(fx + 16)} ${f1(fy + 18)} L ${f1(fx + 25)} ${f1(fy + 23)} L ${f1(fx + 31)} ${f1(fy + 15)}" fill="none" stroke="${rs.stroke}" stroke-width="${palette.stroke.thin}" opacity="0.55"/>`,
      );
      ink.add(fx, fy, 0.7).add(fx + fw, fy + fh, 0.7);
    }
    // Timeline arrow underneath
    const ly = oy + fh + (count - 1) * 3 + 11;
    parts.push(
      `<line x1="${f1(ox + 4)}" y1="${f1(ly)}" x2="${f1(ox + totalW - 4)}" y2="${f1(ly)}" stroke="${rs.stroke}" stroke-width="${palette.stroke.thin}" marker-end="url(#${marker(rs.stroke)})" opacity="0.7"/>`,
    );
    ink.add(ox + totalW - 4, ly, 3);
  } else {
    // Isometric tensor cube with internal grid lines
    const bw = 54;
    const bh = 48;
    const dx = 18;
    const dy = 13;
    const bx = ox;
    const by = oy + dy;
    isoBox(bx, by, bw, bh, dx, dy, 1);
    for (let k = 1; k <= 2; k++) {
      parts.push(
        `<line x1="${f1(bx + (bw * k) / 3)}" y1="${f1(by)}" x2="${f1(bx + (bw * k) / 3)}" y2="${f1(by + bh)}" stroke="${rs.stroke}" stroke-width="${markStroke(palette, 0.75)}" opacity="0.32"/>`,
        `<line x1="${f1(bx)}" y1="${f1(by + (bh * k) / 3)}" x2="${f1(bx + bw)}" y2="${f1(by + (bh * k) / 3)}" stroke="${rs.stroke}" stroke-width="${markStroke(palette, 0.75)}" opacity="0.32"/>`,
      );
    }
  }
  return { parts, ink: ink.rect() };
}

/** Colors measuring draws with: only the geometry of the drawing is read. */
const NEUTRAL_RS: RoleStyle = PALETTES.warm_diagram.roles.neutral;

function localInk(leaf: VolumeLeaf): Rect {
  return drawVolume(leaf, 0, 0, NEUTRAL_RS, 'neutral', () => 'm', PALETTES.warm_diagram).ink;
}

function cardSpec(leaf: VolumeLeaf): CardSpec {
  const ink = localInk(leaf);
  return {
    framed: false,
    title: leaf.label,
    titleWrapW: 220,
    icon: leaf.icon,
    graphicW: Math.ceil(ink.w),
    graphicH: Math.ceil(ink.h),
    caption: leaf.sublabel,
  };
}

/** Volume: an isometric cube, feature pyramid or filmstrip, drawn without a card frame. */
export const volume3dPrimitive: PrimitiveDef<'volume3d'> = {
  kind: 'volume3d',

  measure(leaf, { scale, width }) {
    return measureCard(cardSpec(leaf), scale, width);
  },

  anchorRect(leaf, rect, { scale, bands }) {
    return roundRect(layoutCard(cardSpec(leaf), rect, scale, bands).ink);
  },

  bandText(leaf, rect, { scale, bands }) {
    return cardBandText(cardSpec(leaf), rect, scale, bands);
  },

  emit(node, sn, { palette, scale, ensureArrowMarker }) {
    const rs = roleStyle(palette, node.role);
    const layout = layoutCard(cardSpec(node), sn.rect, scale, sn.bands);
    const chrome = cardChrome(layout, { palette, scale, rs, icon: node.icon });
    const local = localInk(node);
    const g = layout.graphic;
    const drawn = drawVolume(
      node,
      g.x + (g.w - local.w) / 2 - local.x,
      g.y + (g.h - local.h) / 2 - local.y,
      rs,
      node.role ?? 'neutral',
      (c) => ensureArrowMarker(c, 'mini'),
      palette,
    );
    return chrome.before + drawn.parts.join('') + chrome.after;
  },
};
