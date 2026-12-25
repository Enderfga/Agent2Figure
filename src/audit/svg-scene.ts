/**
 * Builds the auditor's scene from a parsed SVG: every painted element in root user space with its
 * resolved style, every text run with its glyph ink box and effective font size, and the logical
 * figure structure — leaf nodes with their independently computed ink, containers, connectors with
 * their arrowheads, edge labels, badges, emblems and the legend.
 *
 * Agent2Figure SVGs are read through their structure classes (`a2f-node`, `a2f-container`,
 * `a2f-edge`, `a2f-edge-label`, `a2f-badge`, `a2f-emblem`, `a2f-math`). Any other SVG is read
 * generically: closed visible shapes are nodes (or containers when they enclose other shapes), open
 * strokes with an arrowhead (a marker or a separately drawn head) are connectors, and each text
 * belongs to the smallest shape around it. In both modes the ink of a node is computed from what is
 * drawn — never from the compiler's own bookkeeping.
 */
import { classList, hasClass, textContent, type XmlElement } from './svg-dom.js';
import {
  apply,
  boxOfPoints,
  contains,
  convexHull,
  ellipsePoints,
  IDENTITY,
  matScale,
  mul,
  parsePathD,
  parseTransform,
  rectPoints,
  translate,
  unionBox,
  type Box,
  type Mat,
  type Pt,
  type Subpath,
} from './svg-geometry.js';
import { measureRun, renderFont, resolveFont, type ResolvedFont } from './svg-fonts.js';
import { declaredMembership, type MembershipTest } from './svg-source.js';
import {
  collectStyleSheets,
  computeStyle,
  grayLevel,
  chroma,
  overWhite,
  parseColor,
  parseLength,
  resolvePaintServer,
  ROOT_STYLE,
  type ComputedStyle,
  type Rgb,
  type StyleSheet,
} from './svg-style.js';

export interface Ctx {
  node?: XmlElement;
  container?: XmlElement;
  edge?: XmlElement;
  label?: XmlElement;
  /** The legend the element belongs to: the outermost legend group around it (a chart has one per panel). */
  legend?: XmlElement;
  badge?: XmlElement;
  emblem?: XmlElement;
  math?: XmlElement;
  placeholder?: XmlElement;
  /** Drawn as decoration (`a2f-decoration`, on the element or a group around it): ink, but not an outline. */
  decoration?: boolean;
  /** Inside a group that holds text drawn as glyph outlines (matplotlib `text_*`). */
  glyphs?: boolean;
  fromUse?: boolean;
}

export interface DrawnItem {
  idx: number;
  el: XmlElement;
  tag: string;
  /** Outline polylines in root user space. */
  subpaths: Subpath[];
  closed: boolean;
  box: Box;
  fill: Rgb | null;
  fillAlpha: number;
  stroke: Rgb | null;
  strokeAlpha: number;
  /** Stroke width in root user units. */
  strokeWidth: number;
  dash: string | null;
  /** Paints visible ink on a white page (stroke, non-white fill or an image). */
  ink: boolean;
  /** Visible but faint (translucent texture or decoration): it never hides what is drawn over it. */
  faint: boolean;
  /** Painted extent: the geometry grown by half the stroke width, and the arrowheads its markers draw. */
  paint: Box;
  /** Fully opaque fill (covers what is under it, even when white). */
  opaqueFill: boolean;
  markerStart?: string;
  markerEnd?: string;
  /** Path data and local transform, kept for connector parsing. */
  d?: string;
  ctm: Mat;
  href?: string;
  ctx: Ctx;
}

export interface TextRun {
  text: string;
  /** Font size in root user units. */
  size: number;
  script: boolean;
  box: Box;
  font: ResolvedFont;
}

export interface SceneText {
  id: string;
  el: XmlElement;
  content: string;
  box: Box;
  runs: TextRun[];
  /** Baseline of the first run in root user space. */
  baseline: number;
  anchor: Pt;
  bold: boolean;
  mono: boolean;
  isMath: boolean;
  /** Solid fill colour over white (opacity applied); null when unpainted or unknown (math glyphs). */
  fill: Rgb | null;
  /** Smallest font size among the runs (root user units); null when unknown. */
  minSize: number | null;
  ctx: Ctx;
  idx: number;
}

export interface SceneBadge {
  id: string;
  kind: 'badge' | 'emblem' | 'pill';
  hostId: string;
  hostKind: 'node' | 'container';
  box: Box;
  item: DrawnItem;
  parts: DrawnItem[];
  texts: SceneText[];
}

export interface SceneNode {
  id: string;
  kind?: string;
  el: XmlElement;
  /** Visible a2f-shape (a2f) or the shape itself (generic). Null for frameless graphics. */
  frame: DrawnItem | null;
  inkItems: DrawnItem[];
  ink: Box | null;
  /**
   * The node's outline as a reader sees it: its ink without drop shadows (see {@link dropShadows})
   * and without marks drawn as decoration (class `a2f-decoration`, e.g. a token strip's attention
   * arcs). Edges attach to it and alignment reads it; overlap and collisions use the whole `ink`.
   */
  coreItems: DrawnItem[];
  coreInk: Box | null;
  declaredInk: Box | null;
  texts: SceneText[];
  badges: SceneBadge[];
  emblems: SceneBadge[];
  generic: boolean;
  role?: string;
}

export interface SceneContainer {
  id: string;
  kind?: string;
  el: XmlElement;
  frame: DrawnItem | null;
  /** Lines a container draws that other elements must not sit on: its frame, stage dividers, the repeat card. */
  borders: DrawnItem[];
  box: Box | null;
  texts: SceneText[];
  pills: SceneBadge[];
  generic: boolean;
  depth: number;
}

export interface SceneConnector {
  id: string;
  from?: string;
  to?: string;
  item: DrawnItem;
  points: Pt[];
  /** Arrowhead outlines (convex) in root user space. */
  headEnd: Pt[] | null;
  headStart: Pt[] | null;
  tipEnd: Pt;
  tipStart: Pt;
  stroke: Rgb | null;
  dash: string | null;
  curved: boolean;
  decorations: DrawnItem[];
  texts: SceneText[];
  generic: boolean;
}

export interface SceneLabel {
  edgeId: string;
  el: XmlElement;
  box: Box;
  plate: DrawnItem | null;
  texts: SceneText[];
}

/** An Agent2Figure edge group that draws no connector. */
export interface UndrawnEdge {
  id: string;
  from?: string;
  to?: string;
  el: XmlElement;
  /** The compiler's reason (`data-a2f-route-error`), when it gave one. */
  routeError: string | null;
  /** Whether the group still draws a path (a route error on a drawn edge). */
  drawn: boolean;
}

export interface LegendSwatch {
  kind: 'fill' | 'line';
  item: DrawnItem;
  label: string;
  box: Box;
  /** The legend group the entry is in: entries are compared with each other only within one legend. */
  group: XmlElement;
}

export interface SceneLegend {
  box: Box | null;
  swatches: LegendSwatch[];
  texts: SceneText[];
}

export interface Scene {
  ok: boolean;
  error?: string;
  /** The SVG expands (through `<use>` references) past what the auditor reads: {@link SCENE_LIMITS}. */
  tooComplex?: boolean;
  isA2f: boolean;
  canvas: Box;
  /** Physical width of the root element in mm, when it carries physical units. */
  physicalWidthMm: number | null;
  items: DrawnItem[];
  texts: SceneText[];
  nodes: SceneNode[];
  containers: SceneContainer[];
  connectors: SceneConnector[];
  /** Agent2Figure edges the router could not draw, or whose group holds no connector path. */
  undrawnEdges: UndrawnEdge[];
  labels: SceneLabel[];
  badges: SceneBadge[];
  emblems: SceneBadge[];
  legend: SceneLegend | null;
  placeholders: Array<{ ownerId: string; el: XmlElement; text: string; box: Box | null }>;
  /** Free texts that belong to no node, container, label, edge, badge or legend. */
  freeTexts: SceneText[];
  /** Container membership declared by the embedded Agent2Figure source; null when the SVG carries none. */
  memberOf: MembershipTest | null;
}

/**
 * How much drawing the auditor reads. `<use>` references can repeat a group many times over
 * (references of references multiply), so a short file can stand for an unbounded scene: the walk
 * stops after `walkSteps` visited elements or `elements` drawn shapes and texts.
 */
export const SCENE_LIMITS = { walkSteps: 1_000_000, elements: 200_000 };

const SKIP_TAGS = new Set([
  'defs',
  'clipPath',
  'mask',
  'marker',
  'pattern',
  'symbol',
  'metadata',
  'title',
  'desc',
  'style',
  'script',
  'foreignObject',
  'linearGradient',
  'radialGradient',
  'filter',
  'font',
  'font-face',
  'view',
  'cursor',
]);

const SHAPE_TAGS = new Set(['rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon', 'path', 'image']);

function numAttr(el: XmlElement, name: string, def = 0, pctBase = 0): number {
  const v = parseLength(el.attrs[name], 16, pctBase);
  return v === null ? def : v;
}

function parsePoints(s: string | undefined): Pt[] {
  if (!s) return [];
  const nums = (s.match(/[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/g) ?? []).map(parseFloat);
  const pts: Pt[] = [];
  for (let i = 0; i + 1 < nums.length; i += 2) pts.push({ x: nums[i], y: nums[i + 1] });
  return pts;
}

function parseBoxAttr(v: string | undefined): Box | null {
  if (!v) return null;
  const n = (v.match(/[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/g) ?? []).map(parseFloat);
  if (n.length < 4 || n.some((x) => !Number.isFinite(x))) return null;
  return { x: n[0], y: n[1], w: n[2], h: n[3] };
}

function transformBox(m: Mat, b: Box): Box {
  return boxOfPoints([
    apply(m, { x: b.x, y: b.y }),
    apply(m, { x: b.x + b.w, y: b.y }),
    apply(m, { x: b.x + b.w, y: b.y + b.h }),
    apply(m, { x: b.x, y: b.y + b.h }),
  ])!;
}

/** The scale of `m` when it scales both axes alike (flips and rotations allowed), else null. */
function uniformScale(m: Mat): number | null {
  const sx = Math.hypot(m[0], m[1]);
  const sy = Math.hypot(m[2], m[3]);
  if (!(sx > 0 && sy > 0)) return null;
  if (Math.abs(sx - sy) > 0.02 * Math.max(sx, sy)) return null;
  return (sx + sy) / 2;
}

/**
 * Base font size of a math group in root user units. A `data-a2f-font-px` (or `data-font-px`)
 * attribute gives it in the parent's units. Without one, the group follows the TeX typesetter's
 * convention: glyph outlines in units of 1/1000 em, placed by the group's own
 * `transform="translate(x baseline) scale(size / 1000)"`, so 1000 × the group's scale is its size.
 * That reading needs the group to scale its content down, and the size it implies has to fit the
 * group's box (a typeset formula is between ~0.1 em, a lone period, and ~8 em, a tall matrix, high).
 */
function mathBaseSize(el: XmlElement, parentCtm: Mat, ownCtm: Mat, box: Box): number | null {
  const attr = parseFloat(el.attrs['data-a2f-font-px'] ?? el.attrs['data-font-px'] ?? '');
  if (Number.isFinite(attr) && attr > 0) return attr * matScale(parentCtm);
  const local = uniformScale(parseTransform(el.attrs.transform));
  if (local === null || !(local < 1)) return null;
  const k = uniformScale(ownCtm);
  if (k === null) return null;
  const size = 1000 * k;
  return box.h >= 0.1 * size && box.h <= 8 * size ? size : null;
}

function urlRef(v: string | undefined): string | undefined {
  if (!v) return undefined;
  const m = v.match(/url\(\s*['"]?#([^'")]+)['"]?\s*\)/);
  return m ? m[1] : undefined;
}

function isNearWhite(c: Rgb): boolean {
  return grayLevel(c) > 247 && chroma(c) < 4;
}

function elementLabel(el: XmlElement, fallbackIdx: number): string {
  return el.attrs.id ?? `${el.name}_${fallbackIdx}`;
}

/** Root physical size and user-space canvas. */
function readCanvas(root: XmlElement): { canvas: Box | null; physicalWidthMm: number | null; error?: string } {
  const vb = root.attrs.viewBox;
  let canvas: Box | null = null;
  if (vb !== undefined) {
    const n = (vb.match(/[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/g) ?? []).map(parseFloat);
    if (n.length !== 4 || !(n[2] > 0) || !(n[3] > 0)) return { canvas: null, physicalWidthMm: null, error: `Malformed viewBox "${vb}"` };
    canvas = { x: n[0], y: n[1], w: n[2], h: n[3] };
  }
  const wAttr = root.attrs.width;
  const hAttr = root.attrs.height;
  let physicalWidthMm: number | null = null;
  const wm = wAttr?.trim().match(/^([\d.]+)\s*(mm|cm|in|pt|pc)$/);
  if (wm) {
    const v = parseFloat(wm[1]);
    const mm = wm[2] === 'mm' ? v : wm[2] === 'cm' ? v * 10 : wm[2] === 'in' ? v * 25.4 : wm[2] === 'pt' ? (v * 25.4) / 72 : (v * 25.4) / 6;
    if (mm > 0) physicalWidthMm = mm;
  }
  if (physicalWidthMm === null) {
    const dm = parseFloat(root.attrs['data-a2f-target-width-mm'] ?? '');
    if (dm > 0) physicalWidthMm = dm;
  }
  if (!canvas) {
    const w = parseLength(wAttr);
    const h = parseLength(hAttr);
    if (w && h && w > 0 && h > 0) canvas = { x: 0, y: 0, w, h };
  }
  if (!canvas) return { canvas: null, physicalWidthMm, error: 'The root <svg> has neither a viewBox nor a width and height' };
  return { canvas, physicalWidthMm };
}

interface MarkerGeom {
  hull: Pt[];
}

export function buildScene(root: XmlElement, byId: Map<string, XmlElement>): Scene {
  const empty = (error: string): Scene => ({
    ok: false,
    error,
    isA2f: false,
    canvas: { x: 0, y: 0, w: 0, h: 0 },
    physicalWidthMm: null,
    items: [],
    texts: [],
    nodes: [],
    containers: [],
    connectors: [],
    undrawnEdges: [],
    labels: [],
    badges: [],
    emblems: [],
    legend: null,
    placeholders: [],
    freeTexts: [],
    memberOf: null,
  });
  if (root.name !== 'svg') return empty(`The document root is <${root.name}>, not <svg>`);
  const cv = readCanvas(root);
  if (!cv.canvas) return empty(cv.error ?? 'No canvas size');
  const canvas = cv.canvas;

  const sheet: StyleSheet = collectStyleSheets(root);
  const items: DrawnItem[] = [];
  const texts: SceneText[] = [];
  /** `ctm`: the parent's transform (the space of `data-a2f-bbox`); `own`: with the group's own transform. */
  const mathGroups: Array<{ el: XmlElement; ctm: Mat; own: Mat; style: ComputedStyle; ctx: Ctx; first: number }> = [];
  /** Displayed `a2f-edge` groups, drawn or empty, in document order. */
  const edgeGroups = new Set<XmlElement>();
  let order = 0;
  /** Elements being drawn right now: the ancestors of the current one, through `<use>` references too. */
  const active = new Set<XmlElement>();
  let steps = 0;
  let tooComplex = false;

  // Root viewBox → user space is our coordinate system, so the root transform is identity.
  const rootCtm: Mat = IDENTITY;

  const paintOf = (v: string | undefined): { rgb: Rgb | null; alpha: number } => {
    const p = parseColor(v);
    if (p.kind === 'none') return { rgb: null, alpha: 0 };
    if (p.server) {
      const rgb = resolvePaintServer(p.server, byId, sheet);
      return rgb ? { rgb, alpha: 1 } : { rgb: { r: 128, g: 128, b: 128 }, alpha: 1 };
    }
    return { rgb: p.rgb ?? null, alpha: p.alpha };
  };

  const addItem = (el: XmlElement, ctm: Mat, st: ComputedStyle, ctx: Ctx) => {
    const tag = el.name;
    let local: Subpath[] = [];
    let closed = false;
    let d: string | undefined;
    let href: string | undefined;
    switch (tag) {
      case 'rect': {
        const w = numAttr(el, 'width', 0, canvas.w);
        const h = numAttr(el, 'height', 0, canvas.h);
        if (!(w > 0 && h > 0)) return;
        const x = numAttr(el, 'x', 0, canvas.w);
        const y = numAttr(el, 'y', 0, canvas.h);
        let rx = parseLength(el.attrs.rx, 16, canvas.w);
        let ry = parseLength(el.attrs.ry, 16, canvas.h);
        if (rx === null) rx = ry ?? 0;
        if (ry === null) ry = rx;
        local = [{ points: rectPoints(x, y, w, h, rx, ry), closed: true }];
        closed = true;
        break;
      }
      case 'image': {
        const w = numAttr(el, 'width', 0, canvas.w);
        const h = numAttr(el, 'height', 0, canvas.h);
        if (!(w > 0 && h > 0)) return;
        let x0 = numAttr(el, 'x', 0, canvas.w);
        let y0 = numAttr(el, 'y', 0, canvas.h);
        let x1 = x0 + w;
        let y1 = y0 + h;
        // A picture cropped by a rectangle is as large as its window
        const win = byId.get(/^url\(["']?#([^)"']+)/.exec(el.attrs['clip-path'] ?? '')?.[1] ?? '');
        const kids = win?.children.filter((c): c is XmlElement => typeof c !== 'string') ?? [];
        if (win && !win.attrs.transform && kids.length === 1 && kids[0].name === 'rect' && !kids[0].attrs.transform) {
          const [cx, cy] = [numAttr(kids[0], 'x', 0, canvas.w), numAttr(kids[0], 'y', 0, canvas.h)];
          x0 = Math.max(x0, cx);
          y0 = Math.max(y0, cy);
          x1 = Math.min(x1, cx + numAttr(kids[0], 'width', 0, canvas.w));
          y1 = Math.min(y1, cy + numAttr(kids[0], 'height', 0, canvas.h));
          if (x1 <= x0 || y1 <= y0) return;
        }
        local = [{ points: rectPoints(x0, y0, x1 - x0, y1 - y0, 0, 0), closed: true }];
        closed = true;
        href = el.attrs.href ?? el.attrs['xlink:href'] ?? '';
        break;
      }
      case 'circle': {
        const r = numAttr(el, 'r');
        if (!(r > 0)) return;
        local = [{ points: ellipsePoints(numAttr(el, 'cx'), numAttr(el, 'cy'), r, r), closed: true }];
        closed = true;
        break;
      }
      case 'ellipse': {
        const rx = numAttr(el, 'rx');
        const ry = numAttr(el, 'ry');
        if (!(rx > 0 && ry > 0)) return;
        local = [{ points: ellipsePoints(numAttr(el, 'cx'), numAttr(el, 'cy'), rx, ry), closed: true }];
        closed = true;
        break;
      }
      case 'line':
        local = [
          {
            points: [
              { x: numAttr(el, 'x1'), y: numAttr(el, 'y1') },
              { x: numAttr(el, 'x2'), y: numAttr(el, 'y2') },
            ],
            closed: false,
          },
        ];
        break;
      case 'polyline':
      case 'polygon': {
        const pts = parsePoints(el.attrs.points);
        if (pts.length < 2) return;
        closed = tag === 'polygon';
        local = [{ points: pts, closed }];
        break;
      }
      case 'path': {
        d = el.attrs.d;
        if (!d) return;
        const pp = parsePathD(d);
        local = pp.subpaths;
        closed = local.length > 0 && local.every((s) => s.closed);
        break;
      }
    }
    if (local.length === 0) return;
    const subpaths = local.map((s) => ({ points: s.points.map((p) => apply(ctm, p)), closed: s.closed }));
    const box = boxOfPoints(subpaths.flatMap((s) => s.points));
    if (!box) return;
    const visibility = st.props.visibility !== 'hidden' && st.props.visibility !== 'collapse';
    const fillP = paintOf(st.props.fill);
    const strokeP = paintOf(st.props.stroke);
    const fo = parseFloat(st.props['fill-opacity'] ?? '1');
    const so = parseFloat(st.props['stroke-opacity'] ?? '1');
    const fillAlpha = fillP.rgb && (closed || tag === 'path' || tag === 'polyline') ? fillP.alpha * (Number.isFinite(fo) ? fo : 1) * st.opacity : 0;
    const swLocal = parseLength(st.props['stroke-width'], st.fontSize, 0) ?? 1;
    const strokeWidth = swLocal * matScale(ctm);
    const strokeAlpha = strokeP.rgb && swLocal > 0 ? strokeP.alpha * (Number.isFinite(so) ? so : 1) * st.opacity : 0;
    const dashV = st.props['stroke-dasharray'];
    const dash = dashV && dashV !== 'none' ? dashV.replace(/,/g, ' ').replace(/\s+/g, ' ').trim() : null;
    const strokeInk = Boolean(visibility && strokeP.rgb && strokeAlpha > 0.05 && strokeWidth > 0.05);
    const fillInk = Boolean(visibility && fillP.rgb && fillAlpha > 0.05 && !isNearWhite(fillP.rgb));
    const imageInk = tag === 'image' && visibility && Boolean(href && href.trim().length > 0) && st.opacity > 0.05;
    const half = strokeInk ? strokeWidth / 2 : 0;
    const ink = strokeInk || fillInk || imageInk;
    const faint = ink && !imageInk && (!strokeInk || strokeAlpha < 0.5) && (!fillInk || fillAlpha < 0.35);
    const item: DrawnItem = {
      idx: order++,
      el,
      tag,
      subpaths,
      closed,
      box,
      fill: fillP.rgb,
      fillAlpha,
      stroke: strokeP.rgb,
      strokeAlpha,
      strokeWidth,
      dash,
      ink,
      faint,
      paint: { x: box.x - half, y: box.y - half, w: box.w + 2 * half, h: box.h + 2 * half },
      opaqueFill: Boolean(visibility && fillP.rgb && fillAlpha >= 0.85),
      markerStart: urlRef(st.props['marker-start']),
      markerEnd: urlRef(st.props['marker-end']),
      d,
      ctm,
      href,
      ctx,
    };
    items.push(item);
  };

  const addText = (el: XmlElement, ctm: Mat, st: ComputedStyle, ctx: Ctx) => {
    if (st.props.visibility === 'hidden' || st.opacity < 0.05) return;
    // text painted with neither fill nor stroke draws nothing
    if (paintOf(st.props.fill).rgb === null && paintOf(st.props.stroke).rgb === null) return;
    interface Seg {
      text: string;
      style: ComputedStyle;
      x?: number;
      y?: number;
      dx: number;
      dy: number;
      shift: number;
      /** Marked a sub/superscript by the writer (`data-a2f-script="1"`, Agent2Figure's stacked scripts). */
      script: boolean;
    }
    const segs: Seg[] = [];
    const preserve = el.attrs['xml:space'] === 'preserve';
    const first = (v: string | undefined): number | undefined => {
      if (v === undefined) return undefined;
      const m = v.match(/[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/);
      return m ? parseFloat(m[0]) : undefined;
    };
    const collect = (node: XmlElement, style: ComputedStyle, shift: number, isRoot: boolean, marked: boolean) => {
      const script = marked || node.attrs['data-a2f-script'] === '1';
      let pendX = isRoot ? undefined : first(node.attrs.x);
      let pendY = isRoot ? undefined : first(node.attrs.y);
      let pendDx = isRoot ? 0 : first(node.attrs.dx) ?? 0;
      let pendDy = isRoot ? 0 : first(node.attrs.dy) ?? 0;
      for (const c of node.children) {
        if (c.type === 'text') {
          segs.push({ text: c.text, style, x: pendX, y: pendY, dx: pendDx, dy: pendDy, shift, script });
          pendX = undefined;
          pendY = undefined;
          pendDx = 0;
          pendDy = 0;
        } else if (c.name === 'tspan' || c.name === 'a' || c.name === 'textPath') {
          const cs = computeStyle(c, style, sheet);
          if (!cs.display) continue;
          let sh = shift;
          const bs = cs.props['baseline-shift'];
          if (bs === 'sub') sh += style.fontSize * 0.25;
          else if (bs === 'super') sh -= style.fontSize * 0.4;
          else if (bs && bs !== 'baseline') {
            const v = parseLength(bs, style.fontSize, style.fontSize);
            if (v !== null) sh -= v;
          }
          if (pendX !== undefined || pendY !== undefined || pendDx || pendDy) {
            segs.push({ text: '', style, x: pendX, y: pendY, dx: pendDx, dy: pendDy, shift, script });
            pendX = undefined;
            pendY = undefined;
            pendDx = 0;
            pendDy = 0;
          }
          collect(c, cs, sh, false, script);
        }
      }
      if (pendX !== undefined || pendY !== undefined || pendDx || pendDy) {
        segs.push({ text: '', style, x: pendX, y: pendY, dx: pendDx, dy: pendDy, shift, script });
      }
    };
    collect(el, st, 0, true, false);

    // whitespace normalization (XML default handling)
    let lastSpace = true;
    for (const s of segs) {
      if (preserve) {
        s.text = s.text.replace(/[\r\n\t]/g, ' ');
        continue;
      }
      let t = s.text.replace(/[\r\n\t]+/g, ' ').replace(/ {2,}/g, ' ');
      if (lastSpace) t = t.replace(/^ /, '');
      if (t.length > 0) lastSpace = t.endsWith(' ');
      s.text = t;
    }
    if (!preserve) {
      for (let k = segs.length - 1; k >= 0; k--) {
        if (segs[k].text.length === 0) continue;
        segs[k].text = segs[k].text.replace(/ +$/, '');
        if (segs[k].text.length > 0) break;
      }
    }
    const content = segs.map((s) => s.text).join('');
    if (content.trim().length === 0) return;

    const anchorProp = st.props['text-anchor'] ?? 'start';
    const db = st.props['dominant-baseline'];
    let penX = first(el.attrs.x) ?? 0;
    let penY = first(el.attrs.y) ?? 0;
    penX += first(el.attrs.dx) ?? 0;
    penY += first(el.attrs.dy) ?? 0;
    interface LocalRun {
      text: string;
      x: number;
      base: number;
      m: ReturnType<typeof measureRun>;
      size: number;
      script: boolean;
      font: ResolvedFont;
      chunk: number;
    }
    const runs: LocalRun[] = [];
    let chunk = 0;
    const chunkStart: number[] = [penX];
    for (const s of segs) {
      if (s.x !== undefined) {
        penX = s.x;
        chunk++;
        chunkStart[chunk] = penX;
      }
      if (s.y !== undefined) penY = s.y;
      penX += s.dx;
      penY += s.dy;
      if (!s.text) continue;
      const weight = s.style.props['font-weight'] ?? 'normal';
      const bold = weight === 'bold' || weight === 'bolder' || (/^\d+$/.test(weight) && parseInt(weight, 10) >= 600);
      const italic = /italic|oblique/.test(s.style.props['font-style'] ?? '');
      const font = resolveFont(s.style.props['font-family'], bold, italic);
      const m = measureRun(s.text, s.style.fontSize, renderFont(s.text, font));
      let base = penY + s.shift;
      if (db === 'central' || db === 'middle') base += s.style.fontSize * 0.35;
      else if (db === 'hanging' || db === 'text-before-edge') base += s.style.fontSize * 0.8;
      else if (db === 'text-after-edge' || db === 'ideographic') base -= s.style.fontSize * 0.2;
      const script = s.script || s.shift !== 0 || s.style.fontSize < st.fontSize * 0.95;
      runs.push({ text: s.text, x: penX, base, m, size: s.style.fontSize, script, font, chunk });
      penX += m.advance;
    }
    if (runs.length === 0) return;
    // text-anchor applies per chunk
    const chunkEnd = new Map<number, number>();
    for (const r of runs) chunkEnd.set(r.chunk, Math.max(chunkEnd.get(r.chunk) ?? -Infinity, r.x + r.m.advance));
    const scale = matScale(ctm);
    const outRuns: TextRun[] = [];
    let box: Box | null = null;
    for (const r of runs) {
      const start = chunkStart[r.chunk] ?? runs.find((q) => q.chunk === r.chunk)!.x;
      const width = (chunkEnd.get(r.chunk) ?? start) - start;
      const shiftX = anchorProp === 'middle' ? -width / 2 : anchorProp === 'end' ? -width : 0;
      const lb: Box = {
        x: r.x + shiftX + r.m.inkLeft,
        y: r.base - r.m.ascent,
        w: Math.max(0.1, r.m.inkRight - r.m.inkLeft),
        h: Math.max(0.1, r.m.ascent + r.m.descent),
      };
      const ub = transformBox(ctm, lb);
      outRuns.push({ text: r.text, size: r.size * scale, script: r.script, box: ub, font: r.font });
      box = unionBox(box, ub);
    }
    const firstRun = runs[0];
    const weight0 = st.props['font-weight'] ?? 'normal';
    const paint = parseColor(st.props.fill);
    const textFill = paint.kind === 'color' && paint.rgb ? overWhite(paint.rgb, Math.min(1, paint.alpha * st.opacity)) : null;
    const fam = st.props['font-family'] ?? '';
    const mono = classList(el).includes('mono') || /mono|courier|consolas|menlo/i.test(fam);
    const anchorPt = apply(ctm, { x: first(el.attrs.x) ?? 0, y: first(el.attrs.y) ?? 0 });
    texts.push({
      id: el.attrs.id ?? `text_${texts.length}`,
      el,
      content,
      box: box!,
      runs: outRuns,
      baseline: apply(ctm, { x: firstRun.x, y: firstRun.base }).y,
      anchor: anchorPt,
      bold: weight0 === 'bold' || weight0 === 'bolder' || (/^\d+$/.test(weight0) && parseInt(weight0, 10) >= 600),
      mono,
      isMath: false,
      fill: textFill,
      minSize: Math.min(...outRuns.map((r) => r.size)),
      ctx,
      idx: order++,
    });
  };

  const walk = (el: XmlElement, ctm: Mat, parentStyle: ComputedStyle, ctx: Ctx, depth: number) => {
    if (tooComplex) return;
    if (++steps > SCENE_LIMITS.walkSteps || items.length + texts.length > SCENE_LIMITS.elements) {
      tooComplex = true;
      return;
    }
    // An element reached again while it is being drawn is a reference cycle: draw it once.
    if (active.has(el)) return;
    active.add(el);
    try {
      walkElement(el, ctm, parentStyle, ctx, depth);
    } finally {
      active.delete(el);
    }
  };

  const walkElement = (el: XmlElement, ctm: Mat, parentStyle: ComputedStyle, ctx: Ctx, depth: number) => {
    if (depth > 64) return;
    if (SKIP_TAGS.has(el.name)) return;
    if (el.attrs.id === 'layer-xray') return;
    const st = computeStyle(el, parentStyle, sheet);
    if (!st.display) return;
    let m = mul(ctm, parseTransform(el.attrs.transform));
    const cls = classList(el);
    let c = ctx;
    const set = (patch: Partial<Ctx>) => {
      c = { ...c, ...patch };
    };
    if (cls.includes('a2f-node')) set({ node: el, container: undefined });
    if (cls.includes('a2f-container')) set({ container: el, node: undefined });
    if (cls.includes('a2f-edge')) {
      set({ edge: el });
      edgeGroups.add(el);
    }
    if (cls.includes('a2f-edge-label')) set({ label: el });
    if (cls.includes('a2f-badge') && el.name === 'g') set({ badge: el });
    if (cls.includes('a2f-emblem') && el.name === 'g') set({ emblem: el });
    if (cls.includes('a2f-placeholder')) set({ placeholder: el });
    if (cls.includes('a2f-decoration')) set({ decoration: true });
    const id = el.attrs.id ?? '';
    if (id === 'layer-legend' || /(^|[-_])legend([-_]|\d|$)/i.test(id) || cls.some((x) => /legend/i.test(x))) set({ legend: c.legend ?? el });
    if (/^text_\d+$/.test(id) && el.name === 'g') set({ glyphs: true });
    const isMathGroup = el.name === 'g' && (cls.includes('a2f-math') || (cls.includes('a2f-rich') && el.attrs['data-a2f-tex'] !== undefined));
    if (isMathGroup) {
      mathGroups.push({ el, ctm, own: m, style: st, ctx: c, first: items.length });
      set({ math: el });
    }

    switch (el.name) {
      case 'svg': {
        if (depth > 0) {
          const x = numAttr(el, 'x');
          const y = numAttr(el, 'y');
          const vb = parseBoxAttr(el.attrs.viewBox);
          const w = parseLength(el.attrs.width, 16, canvas.w);
          const h = parseLength(el.attrs.height, 16, canvas.h);
          m = mul(m, translate(x, y));
          if (vb && w && h && vb.w > 0 && vb.h > 0) {
            const s = Math.min(w / vb.w, h / vb.h);
            m = mul(m, [s, 0, 0, s, -vb.x * s, -vb.y * s]);
          }
        }
        for (const ch of el.children) if (ch.type === 'element') walk(ch, m, st, c, depth + 1);
        return;
      }
      case 'g':
      case 'a':
        for (const ch of el.children) if (ch.type === 'element') walk(ch, m, st, c, depth + 1);
        return;
      case 'switch': {
        // render the first child a static renderer can draw (skip foreignObject)
        const ch = el.children.find((k): k is XmlElement => k.type === 'element' && k.name !== 'foreignObject');
        if (ch) walk(ch, m, st, c, depth + 1);
        return;
      }
      case 'use': {
        const href = el.attrs.href ?? el.attrs['xlink:href'];
        if (!href?.startsWith('#')) return;
        const ref = byId.get(href.slice(1));
        if (!ref || ref === el) return;
        // A <use> of its own ancestor, or of an element it is being drawn inside, is a circular
        // reference: SVG renders nothing for it.
        if (active.has(ref)) return;
        for (let p = el.parent; p; p = p.parent) if (p === ref) return;
        const mm = mul(m, translate(numAttr(el, 'x'), numAttr(el, 'y')));
        const target = ref.name === 'symbol' ? { ...ref, name: 'g' } : ref;
        walk(target, mm, st, { ...c, fromUse: true }, depth + 1);
        return;
      }
      case 'text':
        addText(el, m, st, c);
        return;
      default:
        if (SHAPE_TAGS.has(el.name)) addItem(el, m, st, c);
    }
  };

  walk(root, rootCtm, ROOT_STYLE, {}, 0);
  if (tooComplex) {
    return {
      ...empty(
        `The SVG expands, through <use> references, to more than ${SCENE_LIMITS.walkSteps.toLocaleString('en-US')} elements or ${SCENE_LIMITS.elements.toLocaleString('en-US')} drawn shapes and texts`,
      ),
      tooComplex: true,
    };
  }

  // Math groups become text-like items with their own box and font size
  for (const mg of mathGroups) {
    const inner = items.filter((it) => it.ctx.math === mg.el);
    const declared = parseBoxAttr(mg.el.attrs['data-a2f-bbox']);
    let box: Box | null = declared ? transformBox(mg.ctm, declared) : null;
    if (!box) for (const it of inner) box = unionBox(box, it.box);
    if (!box) continue;
    const base = mathBaseSize(mg.el, mg.ctm, mg.own, box);
    const sizes: number[] = [];
    if (base !== null) {
      sizes.push(base);
      // Glyph outlines are drawn in 1/1000 em units: 1000 × a glyph's scale is the size it is set
      // at (sub- and superscripts at about 0.7 of the base, nested ones at about 0.5). Stretched
      // delimiters and rules carry non-uniform scales that say nothing about a font size.
      const seen = new Set<number>([Math.round(base * 100)]);
      for (const it of inner) {
        const k = uniformScale(it.ctm);
        if (k === null) continue;
        const s = 1000 * k;
        if (!(s >= base * 0.3 && s <= base * 1.05)) continue;
        const key = Math.round(s * 100);
        if (seen.has(key)) continue;
        seen.add(key);
        sizes.push(s);
      }
    }
    const tex = mg.el.attrs['data-a2f-tex'] ?? textContent(mg.el);
    const font = resolveFont(undefined, false, false);
    texts.push({
      id: mg.el.attrs.id ?? `math_${texts.length}`,
      el: mg.el,
      content: tex,
      box,
      runs: sizes.length > 0 ? sizes.map((s, k) => ({ text: tex, size: s, script: k > 0 && s < base! * 0.95, box: box!, font })) : [],
      baseline: box.y + box.h,
      anchor: { x: box.x, y: box.y + box.h },
      bold: false,
      mono: false,
      isMath: true,
      fill: null,
      minSize: sizes.length > 0 ? Math.min(...sizes) : null,
      ctx: mg.ctx,
      idx: order++,
    });
  }

  const isA2f = items.some((it) => it.ctx.node || it.ctx.container || it.ctx.edge) || texts.some((t) => t.ctx.node || t.ctx.container);
  const scene: Scene = {
    ok: true,
    isA2f,
    canvas,
    physicalWidthMm: cv.physicalWidthMm,
    items,
    texts,
    nodes: [],
    containers: [],
    connectors: [],
    undrawnEdges: [],
    labels: [],
    badges: [],
    emblems: [],
    legend: null,
    placeholders: [],
    freeTexts: [],
    memberOf: isA2f ? declaredMembership(byId) : null,
  };

  const markerGeom = (id: string | undefined): MarkerGeom | null => {
    if (!id) return null;
    const mk = byId.get(id);
    if (!mk || mk.name !== 'marker') return null;
    const pts: Pt[] = [];
    const collectPts = (el: XmlElement, m: Mat) => {
      const mm = mul(m, parseTransform(el.attrs.transform));
      for (const ch of el.children) {
        if (ch.type !== 'element') continue;
        const cm = mul(mm, parseTransform(ch.attrs.transform));
        if (ch.name === 'g') collectPts(ch, mm);
        else if (ch.name === 'path' && ch.attrs.d) for (const sp of parsePathD(ch.attrs.d).subpaths) for (const p of sp.points) pts.push(apply(cm, p));
        else if (ch.name === 'polygon' || ch.name === 'polyline') for (const p of parsePoints(ch.attrs.points)) pts.push(apply(cm, p));
        else if (ch.name === 'rect') {
          const x = numAttr(ch, 'x');
          const y = numAttr(ch, 'y');
          const w = numAttr(ch, 'width');
          const h = numAttr(ch, 'height');
          for (const p of rectPoints(x, y, w, h, 0, 0)) pts.push(apply(cm, p));
        } else if (ch.name === 'circle' || ch.name === 'ellipse') {
          const r = numAttr(ch, 'r');
          for (const p of ellipsePoints(numAttr(ch, 'cx'), numAttr(ch, 'cy'), ch.name === 'circle' ? r : numAttr(ch, 'rx'), ch.name === 'circle' ? r : numAttr(ch, 'ry'), 16)) pts.push(apply(cm, p));
        }
      }
    };
    collectPts(mk, IDENTITY);
    if (pts.length === 0) return null;
    return { hull: convexHull(pts) };
  };

  /** Arrowhead polygon (root space) of marker `id` placed at `p` along direction `dir` (local space). */
  const placeMarker = (id: string | undefined, it: DrawnItem, p: Pt, dir: Pt, isStart: boolean): Pt[] | null => {
    const g = id ? markerGeom(id) : null;
    if (!g) return null;
    const mk = byId.get(id!)!;
    const mw = parseLength(mk.attrs.markerWidth) ?? 3;
    const mh = parseLength(mk.attrs.markerHeight) ?? 3;
    const units = mk.attrs.markerUnits ?? 'strokeWidth';
    const sw = it.strokeWidth / Math.max(1e-9, matScale(it.ctm));
    const k = units === 'strokeWidth' ? sw : 1;
    const vb = parseBoxAttr(mk.attrs.viewBox);
    const s = vb && vb.w > 0 && vb.h > 0 ? Math.min((mw * k) / vb.w, (mh * k) / vb.h) : k;
    const refX = parseFloat(mk.attrs.refX ?? '0') || 0;
    const refY = parseFloat(mk.attrs.refY ?? '0') || 0;
    const orient = mk.attrs.orient ?? '0';
    let ang: number;
    if (orient === 'auto' || orient === 'auto-start-reverse') {
      ang = Math.atan2(dir.y, dir.x);
      if (isStart && orient === 'auto-start-reverse') ang += Math.PI;
    } else {
      ang = ((parseFloat(orient) || 0) * Math.PI) / 180;
    }
    const cos = Math.cos(ang);
    const sin = Math.sin(ang);
    return g.hull.map((q) => {
      const vx = (q.x - refX) * s;
      const vy = (q.y - refY) * s;
      return apply(it.ctm, { x: p.x + cos * vx - sin * vy, y: p.y + sin * vx + cos * vy });
    });
  };

  const makeConnector = (it: DrawnItem, id: string, generic: boolean, from?: string, to?: string): SceneConnector | null => {
    let localPts: Pt[];
    let curved = false;
    if (it.d) {
      const pp = parsePathD(it.d, true);
      const sp = pp.subpaths[0];
      if (!sp) return null;
      localPts = sp.points;
      curved = pp.curved;
    } else if (it.tag === 'line' || it.tag === 'polyline') {
      const inv = it.subpaths[0].points;
      // subpaths are already in root space; recover local points by re-reading attributes
      localPts =
        it.tag === 'line'
          ? [
              { x: numAttr(it.el, 'x1'), y: numAttr(it.el, 'y1') },
              { x: numAttr(it.el, 'x2'), y: numAttr(it.el, 'y2') },
            ]
          : parsePoints(it.el.attrs.points);
      if (localPts.length < 2) localPts = inv;
    } else {
      return null;
    }
    // drop consecutive duplicates
    const lp: Pt[] = [];
    for (const p of localPts) {
      const q = lp[lp.length - 1];
      if (!q || Math.hypot(p.x - q.x, p.y - q.y) > 1e-6) lp.push(p);
    }
    if (lp.length < 2) {
      const p0 = apply(it.ctm, lp[0] ?? { x: 0, y: 0 });
      return { id, from, to, item: it, points: [p0], headEnd: null, headStart: null, tipEnd: p0, tipStart: p0, stroke: it.stroke, dash: it.dash, curved, decorations: [], texts: [], generic };
    }
    const n = lp.length;
    const dirEnd = { x: lp[n - 1].x - lp[n - 2].x, y: lp[n - 1].y - lp[n - 2].y };
    const dirStart = { x: lp[1].x - lp[0].x, y: lp[1].y - lp[0].y };
    const headEnd = placeMarker(it.markerEnd, it, lp[n - 1], dirEnd, false);
    const headStart = placeMarker(it.markerStart, it, lp[0], dirStart, true);
    const points = lp.map((p) => apply(it.ctm, p));
    const farthest = (poly: Pt[] | null, base: Pt, dx: number, dy: number): Pt => {
      if (!poly || poly.length === 0) return base;
      const len = Math.hypot(dx, dy) || 1;
      let best = base;
      let bestV = 0;
      for (const p of poly) {
        const v = ((p.x - base.x) * dx + (p.y - base.y) * dy) / len;
        if (v > bestV) {
          bestV = v;
          best = p;
        }
      }
      return best;
    };
    const pe = points[n - 1];
    const pe2 = points[n - 2];
    const ps = points[0];
    const ps2 = points[1];
    return {
      id,
      from,
      to,
      item: it,
      points,
      headEnd,
      headStart,
      tipEnd: farthest(headEnd, pe, pe.x - pe2.x, pe.y - pe2.y),
      tipStart: farthest(headStart, ps, ps.x - ps2.x, ps.y - ps2.y),
      stroke: it.stroke,
      dash: it.dash,
      curved,
      decorations: [],
      texts: [],
      generic,
    };
  };

  // A marker is painted with its element: an arrow drawn inside a node (a filmstrip's timeline)
  // reaches as far as its head. Connectors keep their heads apart as well (`headEnd`, `headStart`).
  for (const it of items) {
    if (!it.ink || !(it.markerStart || it.markerEnd)) continue;
    const subs = localVertices(it);
    let heads: Pt[] = [];
    const first = subs[0];
    const last = subs[subs.length - 1];
    if (it.markerStart && first && first.length >= 2) {
      heads = heads.concat(placeMarker(it.markerStart, it, first[0], { x: first[1].x - first[0].x, y: first[1].y - first[0].y }, true) ?? []);
    }
    if (it.markerEnd && last && last.length >= 2) {
      const n = last.length;
      heads = heads.concat(placeMarker(it.markerEnd, it, last[n - 1], { x: last[n - 1].x - last[n - 2].x, y: last[n - 1].y - last[n - 2].y }, false) ?? []);
    }
    const hb = boxOfPoints(heads);
    if (hb) it.paint = unionBox(it.paint, hb)!;
  }

  // Placeholder assets: explicit class, or the compiler's placeholder caption
  for (const t of texts) {
    if (/\[\s*(?:visual asset|image|figure|placeholder)\s*\]|\blorem ipsum\b/i.test(t.content)) {
      const owner = t.ctx.node?.attrs['data-a2f-id'] ?? t.ctx.placeholder?.attrs['data-a2f-id'] ?? t.id;
      scene.placeholders.push({ ownerId: owner, el: t.el, text: t.content, box: t.box });
    }
  }
  const seenPh = new Set(scene.placeholders.map((p) => p.ownerId));
  const markPlaceholder = (el: XmlElement, owner: string, box: Box | null) => {
    if (seenPh.has(owner)) return;
    seenPh.add(owner);
    scene.placeholders.push({ ownerId: owner, el, text: '', box });
  };
  for (const it of items) {
    if (it.ctx.placeholder) {
      const owner = it.ctx.node?.attrs['data-a2f-id'] ?? it.ctx.placeholder.attrs['data-a2f-id'] ?? elementLabel(it.ctx.placeholder, it.idx);
      markPlaceholder(it.ctx.placeholder, owner, it.box);
    }
    if (it.tag === 'image' && !(it.href && it.href.trim())) {
      markPlaceholder(it.el, it.ctx.node?.attrs['data-a2f-id'] ?? elementLabel(it.el, it.idx), it.box);
    }
  }

  if (isA2f) buildA2f(scene, makeConnector, edgeGroups);
  else buildGeneric(scene, makeConnector);
  buildLegend(scene);
  return scene;
}

type MakeConnector = (it: DrawnItem, id: string, generic: boolean, from?: string, to?: string) => SceneConnector | null;

/**
 * The vertices of a path, line, polyline or polygon in its own coordinates (where its markers are
 * placed), one list per subpath, without repeated points.
 */
function localVertices(it: DrawnItem): Pt[][] {
  let subs: Pt[][];
  if (it.d) subs = parsePathD(it.d).subpaths.map((sp) => sp.points);
  else if (it.tag === 'line')
    subs = [
      [
        { x: numAttr(it.el, 'x1'), y: numAttr(it.el, 'y1') },
        { x: numAttr(it.el, 'x2'), y: numAttr(it.el, 'y2') },
      ],
    ];
  else if (it.tag === 'polyline' || it.tag === 'polygon') subs = [parsePoints(it.el.attrs.points)];
  else return [];
  return subs
    .map((pts) => pts.filter((p, i) => i === 0 || Math.hypot(p.x - pts[i - 1].x, p.y - pts[i - 1].y) > 1e-6))
    .filter((pts) => pts.length > 0);
}

/** A closed fill with no visible stroke, painted at most 20% opaque (a tint, a shadow). */
function faintFill(it: DrawnItem): boolean {
  if (!it.closed || it.tag === 'image') return false;
  if (it.stroke && it.strokeAlpha > 0.05 && it.strokeWidth > 0.05) return false;
  return it.fillAlpha > 0 && it.fillAlpha <= 0.2;
}

/**
 * Drop shadows among a node's ink items: faint unstroked fills drawn under the rest of the node and
 * peeking out of it on some side — at least half of the fill lies under the node's other ink, and
 * it reaches past it by at most a quarter of its size (a trapezoid's or a hero card's shadow, offset
 * by a few px). A reader takes the outline above the shadow as the node's edge. Tints that stay
 * within the drawing (faint matrix cells, density fills) change nothing and are kept.
 */
export function dropShadows(inkItems: DrawnItem[]): Set<DrawnItem> {
  const out = new Set<DrawnItem>();
  let solid: Box | null = null;
  for (const it of inkItems) if (!faintFill(it)) solid = unionBox(solid, it.paint);
  if (!solid) return out;
  for (const it of inkItems) {
    if (!faintFill(it)) continue;
    const p = it.paint;
    const outL = solid.x - p.x;
    const outR = p.x + p.w - (solid.x + solid.w);
    const outT = solid.y - p.y;
    const outB = p.y + p.h - (solid.y + solid.h);
    if (Math.max(outL, outR, outT, outB) <= 0.5) continue; // within the drawing
    if (Math.max(outL, outR) > 0.25 * solid.w || Math.max(outT, outB) > 0.25 * solid.h) continue;
    const ox = Math.min(p.x + p.w, solid.x + solid.w) - Math.max(p.x, solid.x);
    const oy = Math.min(p.y + p.h, solid.y + solid.h) - Math.max(p.y, solid.y);
    if (!(ox > 0 && oy > 0) || ox * oy < 0.5 * p.w * p.h) continue;
    out.add(it);
  }
  return out;
}

/** Badge or emblem parts: elements drawn inside its box after it, in the same group. */
function claimParts(badgeItem: DrawnItem, pool: DrawnItem[], textPool: SceneText[]): { parts: DrawnItem[]; texts: SceneText[] } {
  const b = badgeItem.box;
  const parts = pool.filter((it) => it !== badgeItem && it.idx > badgeItem.idx && contains(b, it.box, 1.0));
  const texts = textPool.filter((t) => t.idx > badgeItem.idx && contains(b, t.box, 1.5));
  return { parts, texts };
}

function buildA2f(scene: Scene, makeConnector: MakeConnector, edgeGroups: Set<XmlElement>): void {
  const { items, texts } = scene;
  const nodeEls = new Map<XmlElement, { items: DrawnItem[]; texts: SceneText[] }>();
  const contEls = new Map<XmlElement, { items: DrawnItem[]; texts: SceneText[] }>();
  const edgeEls = new Map<XmlElement, { items: DrawnItem[]; texts: SceneText[] }>();
  const labelEls = new Map<XmlElement, { items: DrawnItem[]; texts: SceneText[] }>();
  const groupFor = (map: Map<XmlElement, { items: DrawnItem[]; texts: SceneText[] }>, el: XmlElement) => {
    let b = map.get(el);
    if (!b) {
      b = { items: [], texts: [] };
      map.set(el, b);
    }
    return b;
  };
  for (const it of items) {
    if (it.ctx.label) groupFor(labelEls, it.ctx.label).items.push(it);
    else if (it.ctx.edge) groupFor(edgeEls, it.ctx.edge).items.push(it);
    else if (it.ctx.node) groupFor(nodeEls, it.ctx.node).items.push(it);
    else if (it.ctx.container) groupFor(contEls, it.ctx.container).items.push(it);
  }
  for (const t of texts) {
    if (t.ctx.label) groupFor(labelEls, t.ctx.label).texts.push(t);
    else if (t.ctx.edge) groupFor(edgeEls, t.ctx.edge).texts.push(t);
    else if (t.ctx.node) groupFor(nodeEls, t.ctx.node).texts.push(t);
    else if (t.ctx.container) groupFor(contEls, t.ctx.container).texts.push(t);
  }
  // groups with no drawn content still exist (e.g. empty nodes)
  const ensure = (el: XmlElement) => {
    const cls = classList(el);
    if (cls.includes('a2f-node')) groupFor(nodeEls, el);
    else if (cls.includes('a2f-container')) groupFor(contEls, el);
    for (const ch of el.children) if (ch.type === 'element') ensure(ch);
  };
  const rootEl = items[0]?.el ?? texts[0]?.el;
  let top = rootEl;
  while (top?.parent) top = top.parent;
  if (top) ensure(top);

  const claimedTexts = new Set<SceneText>();
  let nIdx = 0;
  for (const [el, b] of nodeEls) {
    const id = el.attrs['data-a2f-id'] ?? `node_${nIdx}`;
    nIdx++;
    const frameItem = b.items.find((it) => hasClass(it.el, 'a2f-shape')) ?? null;
    const badges: SceneBadge[] = [];
    const emblems: SceneBadge[] = [];
    const partOf = new Set<DrawnItem>();
    for (const it of b.items) {
      const isBadge = hasClass(it.el, 'a2f-badge') || (it.ctx.badge && it.ctx.badge === it.el.parent && it.el === it.ctx.badge.children.find((k) => k.type === 'element'));
      const isEmblem = hasClass(it.el, 'a2f-emblem') || (it.ctx.emblem && it.ctx.emblem === it.el.parent && it.el === it.ctx.emblem.children.find((k) => k.type === 'element'));
      if (!isBadge && !isEmblem) continue;
      const kind = isEmblem ? 'emblem' : 'badge';
      const { parts, texts: bt } = claimParts(it, b.items, b.texts);
      const grp = isEmblem ? it.ctx.emblem : it.ctx.badge;
      if (grp) {
        for (const o of b.items) if (o !== it && (o.ctx.badge === grp || o.ctx.emblem === grp) && !parts.includes(o)) parts.push(o);
        for (const t of b.texts) if ((t.ctx.badge === grp || t.ctx.emblem === grp) && !bt.includes(t)) bt.push(t);
      }
      partOf.add(it);
      for (const p of parts) partOf.add(p);
      for (const t of bt) claimedTexts.add(t);
      const badge: SceneBadge = { id: `${id}#${kind}${kind === 'emblem' ? emblems.length : badges.length}`, kind, hostId: id, hostKind: 'node', box: it.box, item: it, parts, texts: bt };
      (kind === 'emblem' ? emblems : badges).push(badge);
    }
    const inkItems = b.items.filter((it) => it.ink && !partOf.has(it) && !it.ctx.math);
    let ink: Box | null = null;
    for (const it of inkItems) ink = unionBox(ink, it.paint);
    // Drop shadows and decoration are ink, but not the outline a reader aligns and attaches to
    const shadows = dropShadows(inkItems);
    const outline = inkItems.filter((it) => !shadows.has(it) && !it.ctx.decoration);
    const coreItems = outline.length > 0 ? outline : inkItems;
    let coreInk: Box | null = null;
    for (const it of coreItems) coreInk = unionBox(coreInk, it.paint);
    const frame = frameItem && frameItem.ink ? frameItem : null;
    const nodeTexts = b.texts.filter((t) => !claimedTexts.has(t));
    scene.nodes.push({
      id,
      kind: el.attrs['data-a2f-kind'],
      el,
      frame,
      inkItems,
      ink,
      coreItems,
      coreInk,
      declaredInk: parseBoxAttr(el.attrs['data-a2f-ink']),
      texts: nodeTexts,
      badges,
      emblems,
      generic: false,
      role: el.attrs['data-a2f-role'],
    });
    scene.badges.push(...badges);
    scene.emblems.push(...emblems);
  }

  let cIdx = 0;
  for (const [el, b] of contEls) {
    const id = el.attrs['data-a2f-id'] ?? `container_${cIdx}`;
    cIdx++;
    const frameItem = b.items.find((it) => hasClass(it.el, 'a2f-container-box')) ?? null;
    const pills: SceneBadge[] = [];
    const borders: DrawnItem[] = frameItem && frameItem.ink ? [frameItem] : [];
    for (const it of b.items) {
      if (it === frameItem || !it.ink) continue;
      if (!it.closed) borders.push(it); // stage dividers
      else if (frameItem && it.box.w >= frameItem.box.w * 0.8 && it.box.h >= frameItem.box.h * 0.8) borders.push(it); // repeat card
    }
    if (frameItem) {
      for (const it of b.items) {
        if (it === frameItem || it.tag !== 'rect' || !it.ink) continue;
        const big = it.box.w >= frameItem.box.w * 0.8 && it.box.h >= frameItem.box.h * 0.8;
        if (big) continue; // offset "repeat" shadow card
        const { parts, texts: pt } = claimParts(it, b.items, b.texts);
        const ptexts = pt.length > 0 ? pt : b.texts.filter((t) => contains(it.box, t.box, 1.5));
        for (const t of ptexts) claimedTexts.add(t);
        pills.push({ id: `${id}#pill${pills.length}`, kind: 'pill', hostId: id, hostKind: 'container', box: it.box, item: it, parts, texts: ptexts });
      }
    }
    let depth = 0;
    for (let p = el.parent; p; p = p.parent) if (hasClass(p, 'a2f-container')) depth++;
    scene.containers.push({
      id,
      kind: el.attrs['data-a2f-kind'],
      el,
      frame: frameItem && frameItem.ink ? frameItem : null,
      borders,
      box: frameItem ? frameItem.box : null,
      texts: b.texts.filter((t) => !claimedTexts.has(t)),
      pills,
      generic: false,
      depth,
    });
    scene.badges.push(...pills);
  }

  // an edge group that draws nothing (the router could not route it) is still an edge of the figure
  for (const el of edgeGroups) groupFor(edgeEls, el);
  let eIdx = 0;
  for (const [el, b] of edgeEls) {
    const id = el.attrs['data-a2f-edge'] ?? el.attrs['data-a2f-id'] ?? `edge_${eIdx}`;
    eIdx++;
    const from = el.attrs['data-from'];
    const to = el.attrs['data-to'];
    const routeError = el.attrs['data-a2f-route-error'] ?? null;
    const main = b.items.find((it) => it.tag === 'path' && (it.markerEnd || it.markerStart)) ?? b.items.find((it) => it.tag === 'path' || it.tag === 'line' || it.tag === 'polyline');
    const conn = main ? makeConnector(main, id, false, from, to) : null;
    if (!conn || routeError !== null) scene.undrawnEdges.push({ id, from, to, el, routeError, drawn: conn !== null });
    if (!conn || !main) continue;
    conn.decorations = b.items.filter((it) => it !== main);
    conn.texts = b.texts;
    scene.connectors.push(conn);
  }

  for (const [el, b] of labelEls) {
    const edgeId = el.attrs['data-for-edge'] ?? el.attrs['data-a2f-edge'] ?? 'edge';
    const plate = b.items.find((it) => it.tag === 'rect') ?? null;
    let box: Box | null = plate ? plate.box : null;
    if (!box) for (const t of b.texts) box = unionBox(box, t.box);
    if (!box) continue;
    scene.labels.push({ edgeId, el, box, plate, texts: b.texts });
  }

  scene.freeTexts = texts.filter((t) => !t.ctx.node && !t.ctx.container && !t.ctx.edge && !t.ctx.label && !t.ctx.legend && !claimedTexts.has(t));
}

/** A mark centred on `p` (within a fifth of its size): drawn at a data point, not ending a line. */
function markAt(p: Pt, dots: DrawnItem[]): DrawnItem | undefined {
  return dots.find((d) => {
    const tol = Math.max(1, 0.2 * Math.max(d.box.w, d.box.h));
    return Math.abs(d.box.x + d.box.w / 2 - p.x) <= tol && Math.abs(d.box.y + d.box.h / 2 - p.y) <= tol;
  });
}

/** The same outline moved, not turned (a marker symbol placed twice; mirrored arrowheads differ). */
function sameMark(a: DrawnItem, b: DrawnItem): boolean {
  const pa = a.subpaths[0]?.points ?? [];
  const pb = b.subpaths[0]?.points ?? [];
  return (
    pa.length > 0 &&
    pa.length === pb.length &&
    pa.every((p, i) => Math.abs(p.x - a.box.x - (pb[i].x - b.box.x)) <= 0.5 && Math.abs(p.y - a.box.y - (pb[i].y - b.box.y)) <= 0.5)
  );
}

/**
 * A line chart series with markers: a mark is centred on every vertex, interior ones included
 * (an arrowhead sits only at an end, and a junction dot at a few bends), or, on a two-point
 * series, the same unrotated mark on both ends (the heads of a double arrow point opposite ways).
 */
function isMarkedSeries(points: Pt[], dots: DrawnItem[]): boolean {
  const verts = points.filter((p, i) => i === 0 || Math.hypot(p.x - points[i - 1].x, p.y - points[i - 1].y) > 0.5);
  if (verts.length < 2) return false;
  const marks = verts.map((p) => markAt(p, dots));
  if (verts.length === 2) return Boolean(marks[0] && marks[1] && sameMark(marks[0], marks[1]));
  return marks.every(Boolean);
}

function buildGeneric(scene: Scene, makeConnector: MakeConnector): void {
  const { items, texts, canvas } = scene;
  const usable = items.filter((it) => it.ink && !it.ctx.math && !it.ctx.glyphs);

  // 1. connectors: open strokes with a marker, or with a separately drawn arrowhead
  const open = usable.filter((it) => !it.closed && it.strokeAlpha > 0.05 && (it.tag === 'path' || it.tag === 'line' || it.tag === 'polyline') && !it.ctx.legend);
  const smallHeads = usable.filter(
    (it) => it.closed && it.fill && it.fillAlpha > 0.5 && Math.max(it.box.w, it.box.h) <= 20 && it.box.w * it.box.h <= 220 && it.subpaths[0].points.length <= 6,
  );
  const usedHeads = new Set<DrawnItem>();
  // Small filled marks of any outline (circles too): data-point markers of a chart series.
  const dots = usable.filter((it) => it.closed && it.fill && it.fillAlpha > 0.5 && Math.max(it.box.w, it.box.h) <= 20);
  let cIdx = 0;
  for (const it of open) {
    const ends = it.subpaths[0].points;
    const pStart = ends[0];
    const pEnd = ends[ends.length - 1];
    if (isMarkedSeries(it.subpaths[0].points, dots)) continue;
    const near = (p: Pt) =>
      smallHeads.find((h) => !usedHeads.has(h) && h.box.x - 2 <= p.x && p.x <= h.box.x + h.box.w + 2 && h.box.y - 2 <= p.y && p.y <= h.box.y + h.box.h + 2);
    const headE = it.markerEnd ? null : near(pEnd);
    const headS = it.markerStart ? null : near(pStart);
    if (!it.markerEnd && !it.markerStart && !headE && !headS) continue;
    const conn = makeConnector(it, it.el.attrs.id ?? `path_${cIdx}`, true);
    cIdx++;
    if (!conn) continue;
    const tipFrom = (h: DrawnItem, base: Pt, prev: Pt): Pt => {
      const dx = base.x - prev.x;
      const dy = base.y - prev.y;
      const len = Math.hypot(dx, dy) || 1;
      let best = base;
      let bv = 0;
      for (const p of h.subpaths[0].points) {
        const v = ((p.x - base.x) * dx + (p.y - base.y) * dy) / len;
        if (v > bv) {
          bv = v;
          best = p;
        }
      }
      return best;
    };
    const pts = conn.points;
    if (headE && pts.length >= 2) {
      usedHeads.add(headE);
      conn.headEnd = convexHull(headE.subpaths[0].points);
      conn.tipEnd = tipFrom(headE, pts[pts.length - 1], pts[pts.length - 2]);
      conn.decorations.push(headE);
    }
    if (headS && pts.length >= 2) {
      usedHeads.add(headS);
      conn.headStart = convexHull(headS.subpaths[0].points);
      conn.tipStart = tipFrom(headS, pts[0], pts[1]);
      conn.decorations.push(headS);
    }
    scene.connectors.push(conn);
  }

  // 2. shapes: visible closed outlines that are not background, legend, arrowheads or reused glyphs/markers
  const cands = usable.filter(
    (it) =>
      it.closed &&
      !it.ctx.legend &&
      !it.ctx.fromUse &&
      !usedHeads.has(it) &&
      it.box.w >= 6 &&
      it.box.h >= 6 &&
      !(it.box.w >= canvas.w * 0.96 && it.box.h >= canvas.h * 0.96),
  );
  const isContainer = new Set<DrawnItem>();
  for (const a of cands) {
    for (const b of cands) {
      if (a === b) continue;
      if (a.box.w * a.box.h > b.box.w * b.box.h * 1.05 && contains(a.box, b.box, 0.5)) {
        isContainer.add(a);
        break;
      }
    }
  }
  const textOwner = new Map<SceneText, DrawnItem>();
  for (const t of texts) {
    const c = { x: t.box.x + t.box.w / 2, y: t.box.y + t.box.h / 2 };
    let best: DrawnItem | null = null;
    for (const s of cands) {
      if (c.x < s.box.x || c.x > s.box.x + s.box.w || c.y < s.box.y || c.y > s.box.y + s.box.h) continue;
      if (!best || s.box.w * s.box.h < best.box.w * best.box.h) best = s;
    }
    if (best) textOwner.set(t, best);
  }
  const claimed = new Set<SceneText>();
  for (const s of cands) {
    const owned = texts.filter((t) => textOwner.get(t) === s);
    for (const t of owned) claimed.add(t);
    const id = elementLabel(s.el, s.idx);
    if (isContainer.has(s)) {
      scene.containers.push({ id, el: s.el, frame: s, borders: [s], box: s.box, texts: owned, pills: [], generic: true, depth: 0 });
    } else {
      scene.nodes.push({ id, el: s.el, frame: s, inkItems: [s], ink: s.paint, coreItems: [s], coreInk: s.paint, declaredInk: null, texts: owned, badges: [], emblems: [], generic: true });
    }
  }
  for (const c of scene.containers) {
    let depth = 0;
    for (const o of scene.containers) if (o !== c && contains(o.box!, c.box!, 0.5) && o.box!.w * o.box!.h > c.box!.w * c.box!.h) depth++;
    c.depth = depth;
  }
  scene.freeTexts = texts.filter((t) => !claimed.has(t) && !t.ctx.legend);
}

function buildLegend(scene: Scene): void {
  const legendItems = scene.items.filter((it) => it.ctx.legend && it.ink);
  const legendTexts = scene.texts.filter((t) => t.ctx.legend);
  if (legendTexts.length === 0) return;
  let box: Box | null = null;
  for (const it of legendItems) box = unionBox(box, it.box);
  for (const t of legendTexts) box = unionBox(box, t.box);
  // A figure can hold several legends (a multi-panel chart has one per panel): each entry is read
  // within its own legend, by its own frame and labels
  const swatches: LegendSwatch[] = [];
  for (const group of new Set(legendItems.map((it) => it.ctx.legend!))) {
    const items = legendItems.filter((it) => it.ctx.legend === group);
    const groupTexts = legendTexts.filter((t) => t.ctx.legend === group);
    // the legend frame is the item that contains all the others; separators span the whole band
    const frameLike = (it: DrawnItem) => items.filter((o) => o !== it).length > 0 && items.filter((o) => o !== it).every((o) => contains(it.box, o.box, 1)) && it.box.w > 40;
    for (const it of items) {
      if (frameLike(it)) continue;
      if (it.box.w > 60) continue; // separator rules and frames
      const isLine = !it.closed || it.box.h < 2.5;
      // label: nearest legend text to the right on the same row
      const cy = it.box.y + it.box.h / 2;
      let best: SceneText | null = null;
      let bestD = Infinity;
      for (const t of groupTexts) {
        if (t.box.x < it.box.x + it.box.w - 1) continue;
        if (Math.abs(t.box.y + t.box.h / 2 - cy) > Math.max(8, t.box.h)) continue;
        const d = t.box.x - (it.box.x + it.box.w);
        if (d < bestD) {
          bestD = d;
          best = t;
        }
      }
      if (!best || bestD > 40) continue;
      if (swatches.some((s) => s.group === group && s.label === best!.content && s.kind === (isLine ? 'line' : 'fill'))) continue;
      swatches.push({ kind: isLine ? 'line' : 'fill', item: it, label: best.content, box: it.box, group });
    }
  }
  scene.legend = { box, swatches, texts: legendTexts };
}
