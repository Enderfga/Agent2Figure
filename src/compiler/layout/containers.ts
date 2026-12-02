/**
 * Container metrics shared by measuring and placement: gap tokens, whether a container draws a
 * frame, its padding and header band, and the axis its children flow along.
 */

import type { ContainerNode, FigureSpec } from '../../spec/schema.js';

const GAP_MAP: Record<'compact' | 'balanced' | 'detailed', Record<'xs' | 'sm' | 'md' | 'lg', number>> = {
  compact: { xs: 12, sm: 18, md: 28, lg: 44 },
  balanced: { xs: 14, sm: 22, md: 34, lg: 54 },
  detailed: { xs: 12, sm: 18, md: 30, lg: 48 },
};

export function resolveGap(
  density: FigureSpec['meta']['density'],
  token: 'xs' | 'sm' | 'md' | 'lg' | undefined,
  kind: ContainerNode['kind'],
): number {
  const table = GAP_MAP[density];
  if (token) return table[token];
  if (kind === 'stack') return table.xs;
  if (kind === 'grid') return table.sm;
  return table.md;
}

export function containerHasFrame(c: ContainerNode): boolean {
  if (c.frame === 'none') return false;
  if (c.frame) return true;
  if (c.kind === 'panel' || c.kind === 'stack') return true;
  if (c.title || c.stepTag || c.badge || c.repeat) return true;
  return false;
}

export function containerPadding(
  c: ContainerNode,
  density: FigureSpec['meta']['density'],
  scale?: { titleFontPx: number; subFontPx: number },
): { px: number; py: number; headerH: number } {
  const framed = containerHasFrame(c);
  const basePad = density === 'compact' ? 12 : 16;
  // A row stack sets its repeat pill in the header band, clear of the flow through its sides
  const hasHeader = Boolean(c.title || c.stepTag || c.badge || (c.repeat && effectiveContainerLayout(c) === 'row'));
  const hasSubtitle = Boolean(c.subtitle);
  const tFs = scale?.titleFontPx ?? 18;
  const sFs = scale?.subFontPx ?? 15;
  const headerH = hasHeader ? (hasSubtitle ? Math.ceil(tFs + sFs + 18) : Math.ceil(tFs + 14)) : 0;
  if (!framed) {
    return { px: 0, py: 0, headerH };
  }
  if (c.kind === 'stack') {
    return { px: 12, py: 12, headerH };
  }
  return { px: basePad, py: basePad, headerH };
}

export function effectiveContainerLayout(c: ContainerNode): 'row' | 'col' | 'grid' {
  if (c.kind === 'row') return 'row';
  if (c.kind === 'stack') return c.layout === 'row' ? 'row' : 'col';
  if (c.kind === 'col') return 'col';
  if (c.kind === 'grid') return 'grid';
  return c.layout ?? 'col';
}

/**
 * Vertical bands of a row child: space above its ink, the ink, space below it. A titled leaf also
 * says how much of `top` lies above its title (`head`: padding and a chip on its own line).
 */
export interface Bands {
  top: number;
  mid: number;
  bottom: number;
  head?: number;
}

/** What a row needs to know about a child to align it. */
export interface BandChild {
  h: number;
  bands?: Bands;
  titled?: boolean;
  /** A titled card drawn in a frame: its frame is its ink. */
  framed?: boolean;
  /** A container drawn in a frame, and the height of its content inside its header and padding. */
  panelBody?: number;
}

/**
 * Smallest share of the shared height a frame's own content must fill for a row to give its frames
 * one height; below it, frames keep their own height and line up at the top instead.
 */
export const EQUAL_HEIGHT_FILL = 0.6;

/**
 * How a row places its titled leaves. Every one starts its title `head` below its rect's top, so
 * all titles of the row share a baseline. Framed cards start their frames `frameTop` below it, so
 * their frames share a top edge.
 *
 * `equal`: every member gets the same height `h`, its graphic centered in the shared band between
 * `top` and `bottom`, its caption on the shared bottom line, its frame the full height. Otherwise
 * each member hangs from the title line at its own height (`titledHeight`): graphic right under its
 * title, caption right under its graphic, frame around just that; a framed card still grows to a
 * taller peer's height (one of `levels`) when its content fills enough of it.
 */
export interface TitleGroup {
  head: number;
  frameTop: number;
  top: number;
  mid: number;
  bottom: number;
  equal: boolean;
  /** Heights the framed members take when they do not share one. */
  levels: number[];
  /** Where frameless graphics center when the group has frames: the frames' middle, or (without
   * `equal`) the middle of the band every frame covers. */
  inkMid?: number;
  /** Height of the group's block: the shared height, or the tallest member. */
  h: number;
  /** The block's bands the row centers it by (its ink). */
  align: Bands;
}

/**
 * How a row places its framed containers: one shared height, or tops aligned with each container
 * at its own height, grown to a taller sibling's (one of `levels`) when its content fills enough.
 */
export interface PanelGroup {
  equal: boolean;
  levels: number[];
  /** The tallest framed container. */
  h: number;
  align: Bands;
}

/**
 * Height a frame of height `h`, whose content takes `content` of it, takes among `levels`: the
 * tallest level its content still fills EQUAL_HEIGHT_FILL of, else its own.
 */
export function levelOf(levels: number[], h: number, content: number): number {
  let best = h;
  for (const l of levels) if (l > best && content >= EQUAL_HEIGHT_FILL * (content + l - h)) best = l;
  return best;
}

/** Heights a set of frames takes: tallest first, each grows to the tallest height already taken that it fills enough of. */
function levelHeights(items: Array<{ h: number; content: number }>): number[] {
  const levels: number[] = [];
  for (const it of [...items].sort((a, b) => b.h - a.h)) levels.push(levelOf(levels, it.h, it.content));
  return levels;
}

export interface RowBands {
  titles?: TitleGroup;
  panels?: PanelGroup;
  /** Top of each child's rect on a midline row, measured from the top of the row's content. */
  tops: number[];
  /** Content height the aligned row needs. */
  height: number;
}

/** A child as the row aligns it (an unbanded child is all ink). */
export function childBands(c: BandChild): Bands {
  return c.bands ?? { top: 0, mid: c.h, bottom: 0 };
}

/** Space above a titled leaf's title, and from its title to its graphic. */
function headOf(b: Bands): number {
  return b.head ?? 0;
}

/** Height of a titled leaf from its title down: title, graphic, caption, padding. */
function contentOf(b: Bands): number {
  return b.top - headOf(b) + b.mid + b.bottom;
}

/** Graphic top of a frameless titled leaf in a group that does not share one height. */
function frameless(g: TitleGroup, b: Bands): number {
  const own = g.head + b.top - headOf(b);
  return g.inkMid === undefined ? own : Math.max(own, g.inkMid - b.mid / 2);
}

/** Height of a titled leaf in a group that does not share one height (see TitleGroup). */
export function titledHeight(g: TitleGroup, b: Bands, framed: boolean): number {
  if (!framed) return frameless(g, b) + b.mid + b.bottom;
  return levelOf(g.levels, g.head + contentOf(b), contentOf(b));
}

/**
 * Bands a block of top-aligned members is centered by: the span every member's ink covers, so an
 * edge between any two members, or to a peer centered on the row, can run straight. Falls back to
 * the whole block when the spans do not overlap.
 */
function commonInk(spans: Array<[number, number]>, h: number): Bands {
  const lo = Math.max(...spans.map((s) => s[0]));
  const hi = Math.min(...spans.map((s) => s[1]));
  return hi > lo ? { top: lo, mid: hi - lo, bottom: h - hi } : { top: 0, mid: h, bottom: 0 };
}

/**
 * The line frameless graphics of a hanging group center on, or undefined without any. They cannot
 * rise above their place under their titles, so the line is at least the lowest of those places; it
 * moves down to a frame's center when that lines up more frames, as long as no frameless graphic
 * drifts from its title by more than its content can carry. Frames shorter than the line's height
 * grow to center on it when their content still fills enough (the caller adds that height to the
 * levels).
 */
function hangingMidline(
  frameTop: number,
  frames: Array<{ h: number; content: number; level: number }>,
  graphics: Array<{ own: number; content: number }>,
): number | undefined {
  if (graphics.length === 0) return undefined;
  const lowest = Math.max(...graphics.map((g) => g.own));
  const lined = (t: number) =>
    frames.filter((f) => Math.abs(f.level - (2 * t - frameTop)) < 0.01 || levelOf([2 * t - frameTop], f.h, f.content) === 2 * t - frameTop)
      .length;
  let best = lowest;
  for (const f of frames) {
    const t = (frameTop + f.level) / 2;
    const near = graphics.every((g) => g.content >= EQUAL_HEIGHT_FILL * (g.content + t - g.own));
    if (t > lowest && near && lined(t) > lined(best)) best = t;
  }
  return best;
}

function titleGroup(children: BandChild[], forceEqual: boolean): TitleGroup | undefined {
  const members = children.filter((c) => c.titled && c.bands);
  if (members.length === 0) return undefined;
  const bands = members.map((c) => c.bands!);
  const head = Math.max(...bands.map(headOf));
  const framed = members.filter((c) => c.framed).map((c) => c.bands!);
  const loose = members.filter((c) => !c.framed).map((c) => c.bands!);
  const frameTop = framed.length > 0 ? head - Math.max(...framed.map(headOf)) : 0;
  // The shared graphic band is the frames' when there are any: frameless graphics center on them.
  const banded = framed.length > 0 ? framed : bands;
  const body = Math.max(...banded.map((b) => b.top - headOf(b)));
  const mid = Math.max(...banded.map((b) => b.mid));
  const bottom = Math.max(...banded.map((b) => b.bottom));
  const top = head + body;
  let h = top + mid + bottom;
  if (framed.length > 0 && loose.length > 0) {
    // Frameless graphics center on the frames' middle, so every ink of the row shares one midline;
    // the frames grow when a graphic would otherwise rise into its title or sink into its caption.
    for (const b of loose) h = Math.max(h, 2 * (head + b.top - headOf(b)) + b.mid - frameTop, frameTop + b.mid + 2 * b.bottom);
  }
  // Frames are what shows empty space: a frame that its own content fills too little of keeps its
  // height. A row without frames tests its graphics the same way, so a short graphic beside a tall
  // one hangs under its own title instead of floating in a shared band.
  const filled = framed.length > 0 ? framed : loose;
  const equal = forceEqual || filled.every((b) => contentOf(b) >= EQUAL_HEIGHT_FILL * (h - head));
  if (equal) {
    // Centered by the ink: the frames when there are any, else the shared graphic band.
    const align = framed.length > 0 ? { top: frameTop, mid: h - frameTop, bottom: 0 } : { top, mid, bottom };
    const inkMid = framed.length > 0 && loose.length > 0 ? (frameTop + h) / 2 : undefined;
    return { head, frameTop, top, mid, bottom, equal, levels: [], inkMid, h, align };
  }
  // Hanging from the title line: framed cards at their own (levelled) heights, frameless graphics
  // centered on the band all frames cover when that is not above their own place under the title.
  const frames = framed.map((b) => ({ h: head + contentOf(b), content: contentOf(b) }));
  const levels = levelHeights(frames);
  const inkMid = hangingMidline(
    frameTop,
    frames.map((f) => ({ ...f, level: levelOf(levels, f.h, f.content) })),
    bands.filter((_, i) => !members[i].framed).map((b) => ({ own: head + b.top - headOf(b) + b.mid / 2, content: contentOf(b) })),
  );
  if (inkMid !== undefined) levels.push(2 * inkMid - frameTop);
  const g: TitleGroup = { head, frameTop, top: 0, mid: 0, bottom: 0, equal, levels, inkMid, h: 0, align: { top: 0, mid: 0, bottom: 0 } };
  const heights = members.map((c) => titledHeight(g, c.bands!, Boolean(c.framed)));
  const blockH = Math.max(...heights);
  const spans = members.map((c, i): [number, number] => {
    if (c.framed) return [frameTop, heights[i]];
    const graphicTop = frameless(g, c.bands!);
    return [graphicTop, graphicTop + c.bands!.mid];
  });
  return { ...g, h: blockH, align: commonInk(spans, blockH) };
}

function panelGroup(children: BandChild[], forceEqual: boolean): PanelGroup | undefined {
  const panels = children.filter((c) => c.panelBody !== undefined);
  if (panels.length === 0) return undefined;
  const h = Math.max(...panels.map((c) => c.h));
  const equal = forceEqual || panels.every((c) => c.panelBody! >= EQUAL_HEIGHT_FILL * (c.panelBody! + h - c.h));
  if (equal) return { equal, levels: [h], h, align: { top: 0, mid: h, bottom: 0 } };
  const levels = levelHeights(panels.map((c) => ({ h: c.h, content: c.panelBody! })));
  return { equal, levels, h, align: commonInk(panels.map((c): [number, number] => [0, panelHeight(levels, c)]), h) };
}

/** Height a framed container takes among its row's framed containers (see PanelGroup). */
export function panelHeight(levels: number[], c: { h: number; panelBody?: number }): number {
  return levelOf(levels, c.h, c.panelBody ?? c.h);
}

/**
 * Aligns a row by its ink. Titled leaves form one group whose titles share a baseline, and framed
 * containers another whose tops line up; each group shares one height when every frame in it stays
 * well filled (always under `stretch`), else its members keep their own heights. The groups center
 * on one midline by their ink. Every other child centers by its ink on the ink of its nearest group
 * member in the row (the one before it on a tie), the member an edge from it most likely reaches;
 * on a row without groups all children share one midline.
 */
export function rowBands(children: BandChild[], forceEqual = false): RowBands {
  const titles = titleGroup(children, forceEqual);
  const panels = panelGroup(children, forceEqual);
  const groupOf = (c: BandChild): TitleGroup | PanelGroup | undefined =>
    c.titled && c.bands ? titles : c.panelBody !== undefined ? panels : undefined;
  const aligns = [titles?.align, panels?.align].filter((b): b is Bands => b !== undefined);
  const others = children.filter((c) => !groupOf(c)).map(childBands);
  if (aligns.length + others.length === 0) return { tops: [], height: 0 };
  const midline = Math.max(...(aligns.length > 0 ? aligns : others).map((b) => b.top + b.mid / 2));
  const blockTop = (g: TitleGroup | PanelGroup) => midline - g.align.mid / 2 - g.align.top;

  /** Rect top, height and ink center of a group member, from the top of the row. */
  const member = (c: BandChild): { top: number; h: number; center: number } => {
    const top = c.titled && c.bands ? blockTop(titles!) : blockTop(panels!);
    if (c.panelBody !== undefined) {
      const h = panels!.equal ? panels!.h : panelHeight(panels!.levels, c);
      return { top, h, center: top + h / 2 };
    }
    const g = titles!;
    const b = c.bands!;
    if (g.equal) return { top, h: g.h, center: top + g.align.top + g.align.mid / 2 };
    const h = titledHeight(g, b, Boolean(c.framed));
    return { top, h, center: top + (c.framed ? (g.frameTop + h) / 2 : frameless(g, b) + b.mid / 2) };
  };

  const placed = children.map((c, i) => {
    if (groupOf(c)) return member(c);
    const b = childBands(c);
    let nearest = -1;
    for (let j = 0; j < children.length; j++) {
      if (groupOf(children[j]) && (nearest < 0 || Math.abs(j - i) < Math.abs(nearest - i))) nearest = j;
    }
    const center = nearest >= 0 ? member(children[nearest]).center : midline;
    return { top: center - b.mid / 2 - b.top, h: c.h, center };
  });
  const shift = -Math.min(0, ...placed.map((p) => p.top));
  return {
    titles,
    panels,
    tops: placed.map((p) => p.top + shift),
    height: Math.max(...placed.map((p) => p.top + shift + p.h)),
  };
}
