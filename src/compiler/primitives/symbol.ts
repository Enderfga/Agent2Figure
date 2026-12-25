import fs from 'node:fs';
import path from 'node:path';
import type { FigureSpec, LayoutNode } from '../../spec/schema.js';
import { isContainerNode } from '../../spec/schema.js';
import { roleStyle } from '../emit/common.js';
import type { ComputedTextBlock, Rect } from '../layout.js';
import { PX_PER_MM, round1 } from '../layout/geometry.js';
import { type SanitizedSvg, encodeIdPart, sanitizeSvg, sanitizeSvgDocument } from '../svg-sanitize.js';
import { FONT_FAMILY } from '../text-measure.js';
import type { IntrinsicSize, LeafOf, PrimitiveDef } from './index.js';
import {
  CAPTION_LINE_HEIGHT,
  TITLE_LINE_HEIGHT,
  anchorShape,
  blockWidth,
  emitCenteredBlock,
  stackBlocks,
  typeScale,
  wrapBlock,
  reflowWidth,
} from './shared.js';

/**
 * `symbol`: the escape hatch for drawings the vocabulary has no primitive for. An SVG file (a lab
 * icon, an Inkscape sketch, a dvisvgm export of TikZ) is inlined as vector markup, sanitized (see
 * svg-sanitize.ts): scripts, foreignObject, animation, event handlers and every reference that
 * leaves the file are removed, its ids are prefixed per node, and `<style>` rules with simple
 * selectors are folded into inline styles so nothing leaks into the figure. The drawing keeps its
 * aspect ratio (`meet`, never `slice`); edges attach to what it draws, not to its viewBox.
 */

export type { SanitizedSvg } from '../svg-sanitize.js';
export { sanitizeSvg } from '../svg-sanitize.js';

// ─── loading ─────────────────────────────────────────────────────────────────

/** Largest symbol file (or decoded data URI) that is inlined. */
export const MAX_SYMBOL_BYTES = 4 * 1024 * 1024;

export interface SymbolSourceOptions {
  /**
   * Refuse files that resolve (symbolic links followed) outside this directory. Set where the spec
   * is not the user's own, e.g. one extracted from an SVG being verified; unset for local compiles.
   */
  confineTo?: string;
}

interface LoadedSymbol {
  text?: string;
  error?: string;
}

/**
 * Reads a symbol source: a `data:image/svg+xml` URI or a file path (absolute, or relative to
 * `baseDir`). Only a regular file of at most 4 MB is read (a FIFO or device would block the
 * compile), and with `confineTo` only one inside that directory. Nothing is cached here: a
 * long-running compiler (watch, MCP) sees every edit.
 */
export function readSymbolSource(src: string, baseDir?: string, opts: SymbolSourceOptions = {}): LoadedSymbol {
  const dataUri = /^data:image\/svg\+xml(;base64)?,(.*)$/s.exec(src);
  if (dataUri) {
    const payload = dataUri[2];
    // Base64 is 4/3 of the bytes it encodes, percent-encoding up to 3×; refuse before decoding.
    if (payload.length > (dataUri[1] ? (MAX_SYMBOL_BYTES * 4) / 3 + 4 : MAX_SYMBOL_BYTES * 3)) return { error: 'the data URI is larger than 4 MB' };
    try {
      const text = dataUri[1] ? new TextDecoder().decode(Uint8Array.from(atob(payload), (c) => c.charCodeAt(0))) : decodeURIComponent(payload);
      return text.length > MAX_SYMBOL_BYTES ? { error: 'the data URI is larger than 4 MB' } : { text };
    } catch {
      return { error: 'the data URI could not be decoded' };
    }
  }
  if (/^[a-z][a-z0-9+.-]*:/i.test(src) && !/^[A-Za-z]:[\\/]/.test(src)) {
    return { error: 'only local files and data:image/svg+xml URIs can be inlined' };
  }
  const abs = path.isAbsolute(src) || !baseDir ? src : path.resolve(baseDir, src);
  if (!fs.existsSync(abs)) return { error: 'file not found' };
  let file = abs;
  if (opts.confineTo) {
    try {
      file = fs.realpathSync(abs);
      const rel = path.relative(fs.realpathSync(path.resolve(opts.confineTo)), file);
      if (rel === '' || path.isAbsolute(rel) || rel.split(/[\\/]/)[0] === '..') {
        return { error: `it is outside ${JSON.stringify(opts.confineTo)}, the only directory symbol files may be read from here` };
      }
    } catch (err) {
      return { error: (err as Error).message };
    }
  }
  // Opened without blocking (a FIFO would wait for a writer), then checked on the open descriptor.
  let fd: number;
  try {
    fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK ?? 0));
  } catch (err) {
    return { error: (err as NodeJS.ErrnoException).code === 'ENOENT' ? 'file not found' : (err as Error).message };
  }
  try {
    const st = fs.fstatSync(fd);
    if (!st.isFile()) return { error: 'it is not a regular file' };
    if (st.size > MAX_SYMBOL_BYTES) return { error: 'the file is larger than 4 MB' };
    const buf = Buffer.alloc(MAX_SYMBOL_BYTES + 1);
    let size = 0;
    for (;;) {
      const n = fs.readSync(fd, buf, size, buf.length - size, null);
      if (n === 0) break;
      size += n;
      if (size > MAX_SYMBOL_BYTES) return { error: 'the file is larger than 4 MB' };
    }
    return { text: buf.subarray(0, size).toString('utf-8') };
  } catch (err) {
    return { error: (err as Error).message };
  } finally {
    fs.closeSync(fd);
  }
}

/** Ids inside a symbol's drawing are prefixed with this, unique per node (encodeIdPart is injective). */
function symbolIdPrefix(nodeId: string): string {
  return `a2f-sym-${encodeIdPart(nodeId)}`;
}

/**
 * The sanitized drawing of a symbol node (null: it could not be inlined), attached to the node by
 * resolveSymbolSources. It lives exactly as long as the compile's own copy of the spec, so every
 * compile reads the file again, and object spreads of the node (direction, cold read) keep it.
 */
const SYMBOL_ART: unique symbol = Symbol('a2f.symbolArt');
type ResolvedSymbol = LeafOf<'symbol'> & { [SYMBOL_ART]?: SanitizedSvg | null };

/**
 * Reads and sanitizes every symbol of the spec once per compile, before layout (layout measures
 * the drawing's aspect ratio and ink): the drawing is attached to the compile's copy of each symbol
 * node, where measuring and emitting find it, and relative paths are resolved against `baseDir`.
 * Returns a warning for every symbol that cannot be inlined or lost something to the sanitizer.
 */
export function resolveSymbolSources(spec: FigureSpec, baseDir?: string, opts: SymbolSourceOptions = {}): { spec: FigureSpec; warnings: string[] } {
  const warnings: string[] = [];
  let changed = false;
  const visit = (n: LayoutNode): LayoutNode => {
    if (isContainerNode(n)) {
      const children = n.children.map(visit);
      return children.some((c, i) => c !== n.children[i]) ? { ...n, children } : n;
    }
    if (n.kind !== 'symbol') return n;
    const loaded = readSymbolSource(n.src, baseDir, opts);
    const result = loaded.text !== undefined ? sanitizeSvgDocument(loaded.text, symbolIdPrefix(n.id)) : null;
    const art = result?.ok ? result.art : null;
    const error = loaded.error ?? (result && !result.ok ? result.error : undefined);
    if (error) warnings.push(`symbol "${n.id}": cannot inline ${JSON.stringify(n.src)}: ${error}; a placeholder is drawn`);
    else if (art?.removed.length) warnings.push(`symbol "${n.id}": removed from ${JSON.stringify(n.src)}: ${art.removed.join(', ')}`);
    changed = true;
    const src = !baseDir || path.isAbsolute(n.src) || n.src.startsWith('data:') ? n.src : path.resolve(baseDir, n.src);
    const resolved: ResolvedSymbol = { ...n, src, [SYMBOL_ART]: art };
    return resolved;
  };
  const root = visit(spec.root);
  return { spec: changed ? { ...spec, root } : spec, warnings };
}

/**
 * The drawing resolved for this compile. A node that did not go through resolveSymbolSources (laid
 * out on its own) has one only when it is a data URI: files are read by the compile, never
 * relative to the process's working directory.
 */
function symbolArt(leaf: LeafOf<'symbol'>): SanitizedSvg | null {
  const attached = (leaf as ResolvedSymbol)[SYMBOL_ART];
  if (attached !== undefined) return attached;
  if (!leaf.src.startsWith('data:')) return null;
  const loaded = readSymbolSource(leaf.src);
  return loaded.text !== undefined ? sanitizeSvg(loaded.text, symbolIdPrefix(leaf.id)) : null;
}

// ─── primitive ───────────────────────────────────────────────────────────────

const SIZE_PX = { sm: 72, md: 104, lg: 152 } as const;
const LABEL_GAP = 6;
const PAD = 4;
/** Preferred wrap widths of the caption, as cards use them: the label, then the sublabel. */
const LABEL_WRAP = 195;
const SUBLABEL_WRAP = 240;

/** The drawing box: equal area for every aspect ratio of one size, clamped to 1:4..4:1. */
function drawingSize(leaf: LeafOf<'symbol'>): { w: number; h: number } {
  const art = symbolArt(leaf);
  const aspect = art ? Math.min(4, Math.max(0.25, art.viewBox[2] / art.viewBox[3])) : 1;
  if (leaf.widthMm !== undefined) {
    const w = leaf.widthMm * PX_PER_MM;
    return { w: Math.round(w), h: Math.round(w / (art ? Math.min(8, Math.max(0.125, art.viewBox[2] / art.viewBox[3])) : 1)) };
  }
  const s = SIZE_PX[leaf.size ?? 'md'];
  return { w: Math.round(s * Math.sqrt(aspect)), h: Math.round(s / Math.sqrt(aspect)) };
}

/**
 * Where the drawing's ink sits inside its drawing box (the viewBox fitted with `meet`): the box
 * edges attach to. The whole drawing box when nothing measurable is drawn (and for a placeholder).
 */
function inkInDrawing(leaf: LeafOf<'symbol'>): Rect {
  const d = drawingSize(leaf);
  const full = { x: 0, y: 0, w: d.w, h: d.h };
  const art = symbolArt(leaf);
  if (!art?.ink) return full;
  const [vx, vy, vw, vh] = art.viewBox;
  const [ix, iy, iw, ih] = art.ink;
  const s = Math.min(d.w / vw, d.h / vh);
  const ox = (d.w - vw * s) / 2;
  const oy = (d.h - vh * s) / 2;
  // The art is clipped to its drawing box.
  const x0 = Math.max(0, ox + (ix - vx) * s);
  const y0 = Math.max(0, oy + (iy - vy) * s);
  const x1 = Math.min(d.w, ox + (ix + iw - vx) * s);
  const y1 = Math.min(d.h, oy + (iy + ih - vy) * s);
  if (!(x1 - x0 > 0.5 && y1 - y0 > 0.5)) return full;
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

/** Height the caption takes above the drawing. */
function captionAbove(leaf: LeafOf<'symbol'>, i: Pick<IntrinsicSize, 'labelBlock' | 'sublabelBlock'>): number {
  const h = leaf.labelSide === 'top' ? captionStack(i.labelBlock, i.sublabelBlock).height : 0;
  return h > 0 ? h + LABEL_GAP : 0;
}

/** The drawing's box inside a placed rect: centered horizontally, content block centered vertically. */
function drawingRect(leaf: LeafOf<'symbol'>, rect: Rect, intrinsic: IntrinsicSize): Rect {
  const d = drawingSize(leaf);
  const slack = Math.max(0, rect.h - intrinsic.h);
  return {
    x: round1(rect.x + (rect.w - d.w) / 2),
    y: round1(rect.y + PAD + slack / 2 + captionAbove(leaf, intrinsic)),
    w: d.w,
    h: d.h,
  };
}

/** The caption block under the drawing: the label, then the sublabel 3px below it. */
function captionStack(label: ComputedTextBlock | undefined, sub: ComputedTextBlock | undefined) {
  return stackBlocks([
    { block: label, gapBefore: 0 },
    { block: sub, gapBefore: 3 },
  ]);
}

export const symbolPrimitive: PrimitiveDef<'symbol'> = {
  kind: 'symbol',

  measure(leaf, { scale }) {
    const ts = typeScale(scale);
    const d = drawingSize(leaf);
    // The caption under the drawing wraps like a card's: a bold label, then the sublabel at least as wide.
    const label = wrapBlock(leaf.label, Math.max(d.w, reflowWidth(LABEL_WRAP)), ts.caption, TITLE_LINE_HEIGHT, true);
    const sub = wrapBlock(leaf.sublabel, Math.max(d.w, blockWidth(label), reflowWidth(SUBLABEL_WRAP)), ts.caption, CAPTION_LINE_HEIGHT);
    const textH = captionStack(label, sub).height;
    const w = Math.ceil(Math.max(d.w, blockWidth(label), blockWidth(sub)) + PAD * 2);
    const h = Math.ceil(d.h + PAD * 2 + (textH > 0 ? textH + LABEL_GAP : 0));
    // The ink is what rows line up: its midline, not the drawing box's or the caption's.
    const ink = inkInDrawing(leaf);
    const top = PAD + ink.y + captionAbove(leaf, { labelBlock: label, sublabelBlock: sub });
    return { w, h, headerH: 0, labelBlock: label, sublabelBlock: sub, bands: { top, mid: ink.h, bottom: h - top - ink.h } };
  },

  anchorRect(leaf, rect, { intrinsic }) {
    const dr = drawingRect(leaf, rect, intrinsic);
    const ink = inkInDrawing(leaf);
    return { x: dr.x + ink.x, y: dr.y + ink.y, w: ink.w, h: ink.h };
  },

  bandText(leaf, rect, ctx) {
    // Only the caption under the drawing is text; the blank margins of the drawing box are not.
    const intrinsic = symbolPrimitive.measure(leaf, ctx);
    const caption = captionStack(intrinsic.labelBlock, intrinsic.sublabelBlock);
    if (caption.height <= 0) return [];
    const dr = drawingRect(leaf, rect, intrinsic);
    const w = Math.max(blockWidth(intrinsic.labelBlock), blockWidth(intrinsic.sublabelBlock));
    return [{ x: dr.x + dr.w / 2 - w / 2, y: leaf.labelSide === 'top' ? dr.y - LABEL_GAP - caption.height : dr.y + dr.h + LABEL_GAP, w, h: caption.height }];
  },

  emit(node, sn, { palette, scale }) {
    const rs = roleStyle(palette, node.role);
    const ar = sn.anchorRect;
    const ink = inkInDrawing(node);
    const d = drawingSize(node);
    // The drawing box is where the anchor (its ink) says it is.
    const dr = { x: ar.x - ink.x, y: ar.y - ink.y, w: d.w, h: d.h };
    const cx = dr.x + dr.w / 2;
    const parts: string[] = [anchorShape(ar)];
    const art = symbolArt(node);
    if (art) {
      const [vx, vy, vw, vh] = art.viewBox;
      parts.push(
        `<svg class="a2f-symbol-art" x="${dr.x.toFixed(1)}" y="${dr.y.toFixed(1)}" width="${dr.w.toFixed(1)}" height="${dr.h.toFixed(1)}" ` +
          `viewBox="${vx} ${vy} ${vw} ${vh}" preserveAspectRatio="xMidYMid meet" overflow="hidden">` +
          `<g${art.rootAttrs ? ` ${art.rootAttrs}` : ''}>${art.body}</g></svg>`,
      );
    } else {
      parts.push(
        `<rect x="${dr.x.toFixed(1)}" y="${dr.y.toFixed(1)}" width="${dr.w.toFixed(1)}" height="${dr.h.toFixed(1)}" rx="6" fill="${rs.fill}" stroke="${rs.stroke}" stroke-width="1.1" stroke-dasharray="4 3"/>`,
        `<text x="${cx.toFixed(1)}" y="${(dr.y + dr.h / 2 + 4).toFixed(1)}" font-family="${FONT_FAMILY}" font-size="${scale.badgeFontPx}" fill="${rs.subtext}" text-anchor="middle">[symbol]</text>`,
      );
    }
    // Caption under the drawing: label lines, then the sublabel.
    const caption = captionStack(sn.labelBlock, sn.sublabelBlock);
    const top = node.labelSide === 'top' ? dr.y - LABEL_GAP - caption.height : dr.y + dr.h + LABEL_GAP;
    if (sn.labelBlock) emitCenteredBlock(parts, sn.labelBlock, cx, top + caption.baselines[0]!, rs.text);
    if (sn.sublabelBlock) emitCenteredBlock(parts, sn.sublabelBlock, cx, top + caption.baselines[1]!, rs.subtext);
    return parts.join('');
  },
};
