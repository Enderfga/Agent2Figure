/**
 * The image files of an exported figure: the pictures of `asset` nodes, and pictures of the few parts
 * TikZ cannot draw. LaTeX places them with \includegraphics, so each becomes a PNG or JPEG file.
 */

import { PNG } from 'pngjs';
import { readAssetDataUri, rasterPixelSize } from '../../assets/image-file.js';
import { type XmlElement, type XmlNode, parseXml } from '../../audit/svg-dom.js';
import type { Mat } from '../../audit/svg-geometry.js';
import { parseLength } from '../../audit/svg-style.js';
import { finalizeText } from '../../compiler/emit/text.js';
import type { FontProfileId } from '../../compiler/fonts.js';
import type { Rect } from '../../compiler/layout.js';
import { renderSvgToPng } from '../../render/renderer.js';
import { SILENT } from './grammar.js';

export interface ImageFile {
  /** Path from the folder of the figure's `.tikz` file. */
  path: string;
  data: Uint8Array;
}

/** Print resolution of drawings turned into pixels: what journals ask of line art. */
const LINE_ART_DPI = 1000;
/** Longest side of such an image, in pixels. */
const MAX_PIXELS = 8000;
/** Pixels per drawing unit at which the extent of a part is found. */
const PROBE_SCALE = 2;

export class FigureImages {
  readonly files: ImageFile[] = [];
  private known = new Map<string, { path: string; width: number; height: number }>();

  constructor(
    private readonly root: XmlElement,
    private readonly opts: { folder: string; canvas: { width: number; height: number }; pxToBp: number; font: FontProfileId; avoid?: readonly string[] },
  ) {}

  /** Forgets the files added since there were `count`: the part that used them is drawn another way. */
  rollback(count: number): void {
    const dropped = new Set(this.files.splice(count).map((f) => f.path));
    for (const [k, v] of this.known) if (dropped.has(v.path)) this.known.delete(k);
  }

  /** A picture embedded in the drawing, `widthPx` units wide there: its file and its own size. Null when it cannot be read. */
  picture(href: string, name: string, widthPx: number): { path: string; width: number; height: number } | null {
    const read = readAssetDataUri(href);
    if ('error' in read) throw new Error(`an image: ${read.error}`);
    const { data, type } = read;
    // A drawing is rendered for the width it is shown at, so each width has a file of its own
    const key = type === 'svg' ? `${Math.round(this.scaleFor(widthPx) * widthPx)} ${href}` : href;
    const known = this.known.get(key);
    if (known) return known;
    const size = type === 'svg' ? drawingSize(new TextDecoder().decode(data)) : rasterPixelSize(data, type);
    if (!size || !(size.width > 0 && size.height > 0)) throw new Error(`a ${type} image without a size`);
    let file: Uint8Array = data;
    if (type !== 'png' && type !== 'jpeg') {
      // No TeX engine reads these: a drawing gets its print resolution, a raster keeps its pixels
      const { width, height } = size;
      const page = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}"><image href="${read.href}" width="${width}" height="${height}"/></svg>`;
      file = renderSvgToPng(page, { scale: type === 'svg' ? (this.scaleFor(widthPx) * widthPx) / width : 1 });
      // The renderer leaves out what it cannot read
      if (!inkBox(PNG.sync.read(Buffer.from(file)))) return null;
    }
    const entry = { path: this.add(name, type === 'jpeg' ? '.jpg' : '.png', file), ...size };
    this.known.set(key, entry);
    return entry;
  }

  /**
   * An image of one part of the drawing, with the style and placement it has from the groups around
   * it: its file and the box it covers. Null when the part shows nothing.
   */
  snapshot(part: XmlElement, around: { style: Record<string, string | undefined>; mat: Mat }, name: string): { path: string; box: Rect } | null {
    const style = Object.entries(around.style).map(([k, v]) => (v === undefined ? '' : ` ${k}="${escape(v)}"`)).join('');
    const defs = this.root.children.filter((c) => c.type === 'element' && SILENT.has(c.name) && c.name !== 'title' && c.name !== 'desc');
    const inner = finalizeText(`${defs.map(markup).join('')}<g transform="matrix(${around.mat.join(' ')})"${style}>${markup(part)}</g>`);
    const page = (b: Rect) =>
      `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="${b.x} ${b.y} ${b.w} ${b.h}" data-a2f-font="${this.opts.font}">${inner}</svg>`;
    const { width, height } = this.opts.canvas;
    const seen = inkBox(PNG.sync.read(renderSvgToPng(page({ x: 0, y: 0, w: width, h: height }), { scale: PROBE_SCALE })));
    if (!seen) return null;
    const box = { x: seen.x / PROBE_SCALE, y: seen.y / PROBE_SCALE, w: seen.w / PROBE_SCALE, h: seen.h / PROBE_SCALE };
    return { path: this.add(name, '.png', renderSvgToPng(page(box), { scale: this.scaleFor(Math.max(box.w, box.h)) })), box };
  }

  /** Pixels per drawing unit that give line art its print resolution. */
  private scaleFor(longestPx: number): number {
    return Math.min((LINE_ART_DPI / 72) * this.opts.pxToBp, MAX_PIXELS / longestPx);
  }

  private add(name: string, ext: string, data: Uint8Array): string {
    const base = name.replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '') || 'image';
    // Names that differ only in case are one file on some systems
    const taken = new Set([...this.files.map((f) => f.path), ...(this.opts.avoid ?? [])].map((f) => f.toLowerCase().replace(/\.[a-z]+$/, '')));
    let file = `${this.opts.folder}/${base}`;
    for (let i = 2; taken.has(file.toLowerCase()); i++) file = `${this.opts.folder}/${base}-${i}`;
    this.files.push({ path: file + ext, data });
    return file + ext;
  }
}

/** The size of an SVG file in its own units: that of its viewBox, else its width and height. */
function drawingSize(source: string): { width: number; height: number } | null {
  const a = parseXml(source).root?.attrs ?? {};
  const view = a.viewBox?.trim().split(/[\s,]+/).map(Number);
  if (view?.length === 4 && view.every(Number.isFinite)) return { width: view[2], height: view[3] };
  const [width, height] = [parseLength(a.width), parseLength(a.height)];
  return width && height ? { width, height } : null;
}

/** The pixels of an image that show anything, with one pixel of room around them. */
function inkBox(png: PNG): Rect | null {
  let [x0, y0, x1, y1] = [png.width, png.height, -1, -1];
  for (let y = 0; y < png.height; y++) {
    for (let x = 0; x < png.width; x++) {
      if (png.data[(y * png.width + x) * 4 + 3] === 0) continue;
      x0 = Math.min(x0, x);
      x1 = Math.max(x1, x);
      y0 = Math.min(y0, y);
      y1 = Math.max(y1, y);
    }
  }
  return x1 < 0 ? null : { x: x0 - 1, y: y0 - 1, w: x1 - x0 + 3, h: y1 - y0 + 3 };
}

const escape = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** An element of the drawing as SVG again. */
function markup(n: XmlNode): string {
  if (n.type === 'text') return escape(n.text);
  const attrs = Object.entries(n.attrs).map(([k, v]) => ` ${k}="${escape(v)}"`).join('');
  return `<${n.name}${attrs}>${n.children.map(markup).join('')}</${n.name}>`;
}
