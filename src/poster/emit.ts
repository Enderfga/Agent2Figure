import type { Rect } from '../compiler/layout.js';
import { textLine } from '../compiler/primitives/shared.js';
import { esc, finalizeText } from '../compiler/emit/text.js';
import { FONT_FAMILY } from '../compiler/text-measure.js';
import { PT_PER_MM, type Placed, type PosterLayout, resolveColor } from './layout.js';
import { qrMatrix } from './qr.js';
import type { PosterSpec, PosterTypeStyle } from './schema.js';
import { type Paragraph, hasStrong, plainPoster } from './text.js';

const n1 = (v: number) => (Math.round(v * 10) / 10).toString();

function box(r: Rect, attrs: string): string {
  return `<rect x="${n1(r.x)}" y="${n1(r.y)}" width="${n1(r.w)}" height="${n1(r.h)}" ${attrs}/>`;
}

type ColorOf = (ref: string | undefined, fallback: string) => string;

function drawParagraph(p: Paragraph, x: number, y: number, w: number, st: PosterTypeStyle, fill: string, strong: string, align: 'left' | 'center' | 'right', color: ColorOf): string {
  const marks: string[] = [];
  const texts: string[] = [];
  p.lines.forEach((line, i) => {
    const x0 = x + (align === 'center' ? (w - line.w) / 2 : align === 'right' ? w - line.w : 0);
    const base = y + p.ascent + i * p.lineHeight;
    for (const r of line.runs) {
      if (r.mark) marks.push(box({ x: x0 + r.x - st.pt * 0.08, y: base - st.pt * 0.76, w: r.w + st.pt * 0.16, h: st.pt }, `fill="${color('mark', '#FFEFA8')}"`));
      const drawn = textLine(x0 + r.x, base, r.text, { fontSize: st.pt, fill: r.color ? color(r.color, fill) : r.strong ? strong : fill, bold: r.bold, italic: st.italic });
      // Browsers kern across spaces, which the measured width does not: a run followed by another on
      // its line is held to the width it was measured at, so the space between them stays even
      const plain = !/[$^_{\\]/.test(r.text);
      texts.push(line.runs.length > 1 && plain && r.text.length > 1 ? drawn.replace('<text ', `<text textLength="${n1(r.w)}" `) : drawn);
    }
  });
  return [...marks, ...texts].join('');
}

export function emitPoster(spec: PosterSpec, layout: PosterLayout, colors: Record<string, string>): string {
  const { width: W, height: H } = layout;
  const mm = (v: number) => v * PT_PER_MM;
  const margin = mm(spec.page.marginMm);
  const back: string[] = [];
  const front: string[] = [];
  const defs: string[] = [];
  const col = (ref: string | undefined, fallback: string) => resolveColor(spec, colors, ref, fallback);

  for (const p of layout.placed) {
    const { node: n, rect: r } = p;
    const out: string[] = [];
    if (n.kind === 'col') {
      let b = r;
      if (n.bleed) {
        const x0 = Math.abs(r.x - margin) < 1 ? 0 : r.x;
        const y0 = Math.abs(r.y - margin) < 1 ? 0 : r.y;
        const x1 = Math.abs(r.x + r.w - (W - margin)) < 1 ? W : r.x + r.w;
        const y1 = Math.abs(r.y + r.h - (H - margin)) < 1 ? H : r.y + r.h;
        b = { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
      }
      if (n.fill || n.stroke) {
        const rx = n.radiusMm && !n.bleed ? ` rx="${n1(mm(n.radiusMm))}"` : '';
        back.push(box(b, `fill="${n.fill ? col(n.fill, '#FFFFFF') : 'none'}"${n.stroke ? ` stroke="${col(n.stroke, p.ink)}" stroke-width="${n1(mm(n.strokeMm ?? 0.6))}"${n.dashed ? ` stroke-dasharray="${n1(mm(5))} ${n1(mm(3.2))}"` : ''}` : ''}${rx}`));
      }
      if (n.bar) {
        const t = mm(n.bar.mm);
        const bar = n.bar.side === 'left' ? { ...b, w: t } : n.bar.side === 'top' ? { ...b, h: t } : { ...b, y: b.y + b.h - t, h: t };
        back.push(box(bar, `fill="${col(n.bar.color, p.ink)}"`));
      }
      continue;
    }
    if (n.kind === 'row') continue;
    if (n.kind === 'rule') {
      out.push(box({ x: r.x, y: r.y, w: n.widthMm ? mm(n.widthMm) : r.w, h: mm(n.thicknessMm) }, `fill="${col(n.color, p.ink)}"`));
    } else if (n.kind === 'text') {
      const fill = col(n.color, p.ink);
      out.push(drawParagraph(p.para!, r.x, r.y, r.w, p.style!, fill, col(n.strongColor, fill), n.align, col));
    } else if (n.kind === 'heading') {
      const st = p.style!;
      const fill = col(n.color, p.ink);
      const base = r.y + p.para!.ascent;
      if (n.number) {
        const R = st.pt * 0.4;
        const cy = base - st.pt * 0.32;
        out.push(`<circle cx="${n1(r.x + R)}" cy="${n1(cy)}" r="${n1(R)}" fill="${col(n.discColor, fill)}"/>`);
        out.push(textLine(r.x + R, cy + st.pt * 0.2, n.number, { fontSize: Math.round(st.pt * 0.62), fill: p.ground, bold: true, anchor: 'middle' }));
      }
      out.push(drawParagraph(p.para!, r.x + p.indent!, r.y, r.w - p.indent!, st, fill, fill, 'left', col));
      if (n.rule) out.push(box({ x: r.x, y: r.y + r.h - mm(0.7), w: r.w, h: mm(0.7) }, `fill="${col(n.rule, fill)}"`));
    } else if (n.kind === 'bullets') {
      const st = p.style!;
      const fill = col(n.color, p.ink);
      const mark = col(n.markerColor, fill);
      p.bullets!.items.forEach((it, i) => {
        const base = r.y + it.y + it.para.ascent;
        if (n.marker === 'number') out.push(textLine(r.x, base, String(i + 1), { fontSize: st.pt, fill: mark, bold: true }));
        else {
          const s = st.pt * (n.marker === 'dash' ? 0.5 : 0.27);
          const h = n.marker === 'dash' ? st.pt * 0.08 : s;
          out.push(box({ x: r.x, y: base - st.pt * 0.31 - h / 2, w: s, h }, `fill="${mark}"`));
        }
        out.push(drawParagraph(it.para, r.x + p.bullets!.indent, r.y + it.y, r.w - p.bullets!.indent, st, fill, col(n.strongColor, fill), 'left', col));
      });
    } else if (n.kind === 'figure') {
      if (p.art) {
        const { art, rect, mat } = p.art;
        if (mat) out.push(box(mat, `fill="${col(n.mat, '#FFFFFF')}"`));
        let vb = art.viewBox;
        if (n.crop) {
          const [vx, vy, vw, vh] = vb.split(' ').map(Number);
          const [a, b, c, d] = n.crop;
          vb = `${vx + a * vw} ${vy + b * vh} ${(c - a) * vw} ${(d - b) * vh}`;
        }
        // Placed by a transform and a clip, not a nested <svg>, whose viewBox some programs ignore
        const [vx, vy, vw, vh] = vb.split(' ').map(Number);
        const clip = `clip-${front.length}`;
        defs.push(`<clipPath id="${clip}"><rect x="${n1(rect.x)}" y="${n1(rect.y)}" width="${n1(rect.w)}" height="${n1(rect.h)}"/></clipPath>`);
        const k = rect.w / vw;
        out.push(
          `<g clip-path="url(#${clip})"><g transform="translate(${(rect.x - vx * k).toFixed(3)} ${(rect.y - vy * (rect.h / vh)).toFixed(3)}) scale(${k.toFixed(6)} ${(rect.h / vh).toFixed(6)})">${art.body}</g></g>`,
        );
      }
      if (p.para) {
        const fill = col(n.captionColor, p.ink);
        const bottom = p.art ? (p.art.mat ?? p.art.rect) : r;
        // Under a drawing narrower than its column, the caption follows the drawing
        const align = n.captionAlign ?? (bottom.w < r.w * 0.97 ? n.align : 'left');
        out.push(drawParagraph(p.para, r.x, bottom.y + bottom.h + p.style!.pt * 0.45, r.w, p.style!, fill, fill, align, col));
      }
    } else if (n.kind === 'table') {
      const st = p.style!;
      const t = p.table!;
      const rule = col(n.ruleColor, p.ink);
      const fill = col(n.color, p.ink);
      const line = (y: number, h: number) => out.push(box({ x: r.x, y: y - h / 2, w: r.w, h }, `fill="${rule}"`));
      const foot = t.rows[t.rows.length - 1];
      for (const sh of n.shade ?? []) {
        const c = t.columns[sh.column];
        if (c) out.push(box({ x: r.x + c.x, y: r.y, w: c.w, h: foot.y + foot.h }, `fill="${col(sh.fill, '#EEEEEE')}"`));
      }
      t.rows.forEach((row, ri) => {
        const on = ri > 0 && n.highlight.includes(ri - 1);
        if (on) out.push(box({ x: r.x, y: r.y + row.y, w: r.w, h: row.h }, `fill="${col(n.highlightFill, '#FFF1C2')}"`));
        const ink = on ? col(n.highlightColor, fill) : fill;
        row.cells.forEach((c, ci) => {
          const cx = t.columns[ci];
          const pad = 0.45 * st.pt;
          const align = n.align?.[ci] ?? (ci === 0 ? 'left' : 'center');
          out.push(drawParagraph(c, r.x + cx.x + pad, r.y + row.y + (row.h - c.height) / 2, cx.w - 2 * pad, st, ink, on ? ink : col(n.strongColor, ink), align, col));
        });
      });
      for (const g of n.groups ?? []) {
        const [a, b] = [t.columns[g.from], t.columns[g.to]];
        const [gx, gw] = [r.x + a.x + st.pt * 0.3, b.x + b.w - a.x - st.pt * 0.6];
        out.push(textLine(gx + gw / 2, r.y + st.pt * 1.08, plainPoster(g.label), { fontSize: st.pt, fill, bold: true, anchor: 'middle' }));
        out.push(box({ x: gx, y: r.y + t.groupsH - st.pt * 0.04, w: gw, h: st.pt * 0.03 }, `fill="${rule}"`));
      }
      const last = foot;
      if (n.rowLines) t.rows.slice(2).forEach((row) => out.push(box({ x: r.x, y: r.y + row.y, w: r.w, h: st.pt * 0.02 }, `fill="${rule}" fill-opacity="0.35"`)));
      line(r.y, st.pt * 0.07);
      line(r.y + t.rows[1].y, st.pt * 0.04);
      line(r.y + last.y + last.h, st.pt * 0.07);
    } else if (n.kind === 'bars') {
      const st = p.style!;
      const b = p.bars!;
      const fill = col(n.color, p.ink);
      const x0 = r.x + b.labelW;
      const span = r.w - b.labelW - b.valueW;
      const X = (v: number) => (Math.min(v, b.max) / b.max) * span;
      const capMid = st.pt * 0.32;
      n.series.forEach((s, i) => {
        if (!n.legend) return;
        const at = b.legend[i];
        const y = r.y + at.y + st.pt * 0.74;
        out.push(box({ x: r.x + at.x, y: y - st.pt * 0.6, w: st.pt * 0.6, h: st.pt * 0.6 }, `fill="${col(s.color, fill)}"`));
        out.push(textLine(r.x + at.x + st.pt * 0.95, y, plainPoster(s.name), { fontSize: st.pt, fill }));
      });
      const top = r.y + b.legendH;
      if (n.reference) {
        const x = x0 + X(n.reference.value);
        const bottom = top + (n.rows.length - 1) * b.rowH + n.series.length * b.barH;
        out.push(`<line x1="${n1(x)}" y1="${n1(top)}" x2="${n1(x)}" y2="${n1(bottom)}" stroke="${fill}" stroke-width="${n1(st.pt * 0.06)}" stroke-dasharray="${n1(st.pt * 0.22)} ${n1(st.pt * 0.16)}"/>`);
        out.push(textLine(x, top - st.pt * 0.45, plainPoster(n.reference.label), { fontSize: st.pt, fill, anchor: 'middle' }));
      }
      n.rows.forEach((row, ri) => {
        const y = top + ri * b.rowH;
        const k = n.series.length;
        out.push(textLine(x0 - st.pt * 0.6, y + (k * b.barH) / 2 + capMid, plainPoster(row.label), { fontSize: st.pt, fill, anchor: 'end', bold: hasStrong(row.label) }));
        row.values.forEach((v, si) => {
          const by = y + si * b.barH;
          const strong = n.emphasis !== undefined ? si === n.emphasis : k > 1 ? si === k - 1 : row.color !== undefined;
          out.push(box({ x: x0, y: by, w: Math.max(1, X(v)), h: b.barH * (k > 1 ? 0.92 : 1) }, `fill="${col(row.color ?? n.series[si].color, fill)}"`));
          const refX = n.reference ? x0 + X(n.reference.value) : -1;
          const label = x0 + X(v) + st.pt * 0.3;
          if (refX > label - st.pt * 0.2 && refX < r.x + r.w && refX < label + b.valueW) {
            out.push(box({ x: label - st.pt * 0.1, y: by, w: b.valueW, h: b.barH }, `fill="${p.ground}"`));
          }
          out.push(textLine(label, by + b.barH * 0.46 + capMid, v.toFixed(n.decimals), { fontSize: st.pt, fill, bold: strong }));
        });
      });
    } else if (n.kind === 'lines') {
      const st = p.style!;
      const g = p.plot!;
      const fill = col(n.color, p.ink);
      const grid = (x1: number, y1: number, x2: number, y2: number, o: number) =>
        out.push(`<line x1="${n1(x1)}" y1="${n1(y1)}" x2="${n1(x2)}" y2="${n1(y2)}" stroke="${fill}" stroke-opacity="${o}" stroke-width="${n1(st.pt * 0.04)}"/>`);
      const floor = g.y + g.h;
      for (const t of g.yTicks) {
        grid(g.x, g.py(t.at), g.x + g.w, g.py(t.at), 0.16);
        out.push(textLine(g.x - st.pt * 0.35, g.py(t.at) + st.pt * 0.3, t.label, { fontSize: st.pt, fill, anchor: 'end' }));
      }
      grid(g.x, floor, g.x + g.w, floor, 0.8);
      for (const t of g.xTicks) {
        grid(g.px(t.at), floor, g.px(t.at), floor + st.pt * 0.18, 0.8);
        out.push(textLine(g.px(t.at), floor + st.pt * 1.08, t.label, { fontSize: st.pt, fill, anchor: 'middle' }));
      }
      if (n.yLabel) out.push(textLine(r.x, r.y + st.pt * 0.76, plainPoster(n.yLabel), { fontSize: st.pt, fill }));
      if (n.xLabel) out.push(textLine(g.xLabelAt, floor + st.pt * 2.25, plainPoster(n.xLabel), { fontSize: st.pt, fill, anchor: 'middle' }));
      n.series.forEach((s, i) => {
        const c = col(s.color, fill);
        const pts = s.points.map((q, k) => ({ x: g.px(q[0]), y: g.py(q[1]), e: s.error?.[k] ?? 0, v: q[1] })).sort((a, b) => a.x - b.x);
        const path = (qs: Array<{ x: number; y: number }>) => qs.map((q, k) => `${k ? 'L' : 'M'}${n1(q.x)} ${n1(q.y)}`).join('');
        if (s.error && !s.scatter) {
          const up = pts.map((q) => ({ x: q.x, y: g.py(q.v + q.e) }));
          const down = pts.map((q) => ({ x: q.x, y: g.py(q.v - q.e) })).reverse();
          out.push(`<path d="${path([...up, ...down])}Z" fill="${c}" fill-opacity="0.16"/>`);
        }
        if (s.error && s.scatter) for (const q of pts) if (q.e > 0) out.push(`<line x1="${n1(q.x)}" y1="${n1(g.py(q.v + q.e))}" x2="${n1(q.x)}" y2="${n1(g.py(q.v - q.e))}" stroke="${c}" stroke-width="${n1(st.pt * 0.07)}"/>`);
        if (!s.scatter && pts.length > 1) {
          out.push(`<path d="${path(pts)}" fill="none" stroke="${c}" stroke-width="${n1(st.pt * 0.13)}" stroke-linejoin="round" stroke-linecap="round"${s.dashed ? ` stroke-dasharray="${n1(st.pt * 0.4)} ${n1(st.pt * 0.32)}"` : ''}/>`);
        }
        if (s.scatter || pts.length <= 14) for (const q of pts) out.push(`<circle cx="${n1(q.x)}" cy="${n1(q.y)}" r="${n1(st.pt * 0.17)}" fill="${c}"/>`);
        const name = g.names[i];
        const nx = name.x;
        // A name moved away from its line is tied to it by a thin line
        if (name.from !== undefined && Math.abs(name.y - name.from) > st.pt * 0.5) out.push(`<path d="M${n1(g.x + g.w + st.pt * 0.08)} ${n1(name.from)}L${n1(nx - st.pt * 0.06)} ${n1(name.y)}" stroke="${c}" stroke-width="${n1(st.pt * 0.04)}" fill="none"/>`);
        out.push(textLine(nx, name.y + st.pt * 0.3, name.label, { fontSize: st.pt, fill: c, bold: hasStrong(s.name) }));
      });
    } else {
      const m = qrMatrix(n.data);
      const s = mm(n.sizeMm);
      const x0 = r.x + (n.align === 'center' ? (r.w - s) / 2 : n.align === 'right' ? r.w - s : 0);
      const u = s / (m.length + 4);
      // Its own white ground with a quiet zone, so it scans on any fill
      out.push(box({ x: x0, y: r.y, w: s, h: s }, 'fill="#FFFFFF"'));
      const d = m.flatMap((row, i) => row.map((on, j) => (on ? `M${j + 2} ${i + 2}h1v1h-1z` : ''))).join('');
      out.push(`<path transform="translate(${n1(x0)} ${n1(r.y)}) scale(${u.toFixed(4)})" fill="${col(n.color, '#000000')}" shape-rendering="crispEdges" d="${d}"/>`);
    }
    front.push(`<g data-a2f-poster="${esc(n.id ?? p.path)}">${out.join('')}</g>`);
  }

  return finalizeText(
    [
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W.toFixed(2)} ${H.toFixed(2)}" width="${spec.page.widthMm}mm" height="${spec.page.heightMm}mm" data-a2f-font="${spec.meta.font}" role="img" aria-labelledby="a2f-title a2f-desc">`,
      `<title id="a2f-title">${esc(spec.meta.title)}</title>`,
      `<desc id="a2f-desc">${esc(spec.meta.claim)}</desc>`,
      `<style>text { font-family: ${FONT_FAMILY}; }</style>`,
      `<defs>${defs.join('')}</defs>`,
      `<rect width="${W.toFixed(2)}" height="${H.toFixed(2)}" fill="${colors.background}"/>`,
      ...back,
      ...front,
      `</svg>`,
    ].join('\n'),
  );
}
