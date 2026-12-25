import path from 'node:path';
import { relativeLuminance } from '../compiler/palettes.js';
import { drainTypesetWarnings, withTypesetting } from '../compiler/text-measure.js';
import { issuesToDiagnostics, formatDiagnostic } from '../spec/errors.js';
import { emitPoster } from './emit.js';
import { PT_PER_MM, type PosterLayout, type PosterProblem, solvePoster } from './layout.js';
import { POSTER_COLORS, POSTER_TYPE, type PosterNode, type PosterSpec, PosterSpecSchema } from './schema.js';
import { type PosterArt, loadArt } from './sources.js';
import { hasMark, hasStrong, inlineColors, plainPoster, wordCount } from './text.js';

export { PosterSpecSchema, POSTER_COLORS, POSTER_TYPE } from './schema.js';
export type { PosterNode, PosterSpec } from './schema.js';
export type { PosterProblem } from './layout.js';
export { qrMatrix } from './qr.js';

export interface PosterStats {
  words: number;
  /** Share of the page covered by figures. */
  figureShare: number;
  smallestTextPt: number;
  /** The section that covers most of the page below the header, and its share of it: what is seen first. */
  largest: { name: string; share: number } | null;
}

export type PosterResult =
  | { ok: true; spec: PosterSpec; svg: string; layout: PosterLayout; problems: PosterProblem[]; stats: PosterStats }
  | { ok: false; errors: string[] };

/** Smallest text that still reads at the distance people stand from a poster, scaled from A0. */
const MIN_TEXT_PT = 24;
/** Labels inside a figure may be smaller than running text: they are read from closer. */
const MIN_FIGURE_TEXT_PT = 16;
const MIN_DPI = 150;
const MAX_WORDS = 800;
const HEX = /^#[0-9A-Fa-f]{6}$/;

function walk(n: PosterNode, at: string, visit: (n: PosterNode, at: string) => void): void {
  visit(n, at);
  if (n.kind === 'row' || n.kind === 'col') n.children.forEach((c, i) => walk(c, `${at}.children[${i}]`, visit));
}

/** Every string a node sets as running text. */
function textsOf(n: PosterNode): string[] {
  switch (n.kind) {
    case 'text':
    case 'heading':
      return [n.text];
    case 'bullets':
      return n.items;
    case 'table':
      return [...n.columns, ...n.rows.flat()];
    case 'lines':
      return [...n.series.map((x) => x.name), n.xLabel, n.yLabel, ...(n.xTicks ?? []).map((t) => t.label)].filter((t): t is string => Boolean(t));
    case 'bars':
      return [...n.series.map((x) => x.name), ...n.rows.map((r) => r.label)];
    case 'figure':
      return n.caption ? [n.caption] : [];
    default:
      return [];
  }
}

function contrast(a: string, b: string): number {
  const [x, y] = [relativeLuminance(a), relativeLuminance(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
}

/** Validates, lays out, draws and checks a poster. `baseDir` is what its file paths are relative to. */
export function compilePoster(raw: unknown, opts: { baseDir: string }): PosterResult {
  const parsed = PosterSpecSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, errors: issuesToDiagnostics(parsed.error.issues, raw, PosterSpecSchema).map(formatDiagnostic) };
  const spec = parsed.data;
  const colors = { ...POSTER_COLORS, ...spec.colors };
  const errors: string[] = [];
  const arts = new Map<PosterNode, PosterArt>();
  const problems: PosterProblem[] = [];
  let index = 0;

  walk(spec.root, 'root', (n, at) => {
    for (const [key, v] of Object.entries(n)) {
      const refs = key === 'bar' ? [(v as { color: string }).color] : /^(color|strongColor|captionColor|markerColor|fill|ink|stroke|mat|ruleColor|highlightFill|highlightColor|discColor|rule)$/.test(key) ? [v as string] : [];
      for (const c of refs) if (!/^#[0-9A-Fa-f]{6}$/.test(c) && !Object.hasOwn(colors, c)) errors.push(`${at}.${key}: unknown color "${c}"; define it in colors (known: ${Object.keys(colors).join(', ')})`);
      if (/^(style|captionStyle)$/.test(key) && !Object.hasOwn(POSTER_TYPE, v as string) && !Object.hasOwn(spec.type, v as string)) errors.push(`${at}.${key}: unknown type style "${v}"; define it in type (known: ${Object.keys({ ...POSTER_TYPE, ...spec.type }).join(', ')})`);
    }
    for (const t of textsOf(n)) for (const c of inlineColors(t)) if (!HEX.test(c) && !Object.hasOwn(colors, c)) errors.push(`${at}: unknown color "${c}" in "{${c}|…}"; define it in colors (known: ${Object.keys(colors).join(', ')})`);
    if (n.kind === 'table') for (const g of n.groups ?? []) if (g.to < g.from || g.to >= n.columns.length) errors.push(`${at}.groups: "${g.label}" spans columns ${g.from} to ${g.to}, but the table has ${n.columns.length}`);
    if (n.kind === 'table') for (const x of n.shade ?? []) {
      if (x.column >= n.columns.length) errors.push(`${at}.shade: there is no column ${x.column}`);
      if (!HEX.test(x.fill) && !Object.hasOwn(colors, x.fill)) errors.push(`${at}.shade: unknown color "${x.fill}"`);
    }
    if (n.kind === 'row' && Array.isArray(n.widths) && n.widths.length !== n.children.length) errors.push(`${at}.widths: ${n.widths.length} widths for ${n.children.length} children`);
    if (n.kind === 'row' && n.widths === 'balance' && ![2, 3].includes(n.children.length)) errors.push(`${at}.widths: "balance" works on 2 or 3 columns`);
    if (n.kind === 'row' && n.widths === 'justify' && !n.children.every((c) => c.kind === 'figure' && !c.caption)) errors.push(`${at}.widths: "justify" works on a row of figures without captions`);
    if (n.kind === 'lines') {
      n.series.forEach((x, i) => {
        if (!HEX.test(x.color) && !Object.hasOwn(colors, x.color)) errors.push(`${at}.series[${i}].color: unknown color "${x.color}"`);
        if (x.error && x.error.length !== x.points.length) errors.push(`${at}.series[${i}].error: ${x.error.length} values for ${x.points.length} points`);
        if (n.logX && x.points.some((q) => q[0] <= 0)) errors.push(`${at}.series[${i}].points: a log axis needs x above zero`);
      });
      for (const [k, v] of [['xRange', n.xRange], ['yRange', n.yRange]] as const) if (v && v[1] <= v[0]) errors.push(`${at}.${k}: the end must be above the start`);
      if (n.logX && n.xRange && n.xRange[0] <= 0) errors.push(`${at}.xRange: a log axis must start above zero`);
      if (n.yRange) {
        const [lo, hi] = n.yRange;
        n.series.forEach((x, i) => {
          const k = (x.error ?? []).findIndex((e, j) => x.points[j] && (x.points[j][1] - e < lo || x.points[j][1] + e > hi));
          if (k >= 0) errors.push(`${at}.series[${i}].error: the band around [${x.points[k].join(', ')}] leaves yRange`);
        });
      }
      const xsAll = n.series.flatMap((x) => x.points.map((q) => q[0]));
      const [xLo, xHi] = n.xRange ?? [Math.min(...xsAll), Math.max(...xsAll)];
      n.xTicks?.forEach((t, i) => (t.at < xLo || t.at > xHi) && errors.push(`${at}.xTicks[${i}]: ${t.at} lies outside the axis (${xLo} to ${xHi}); set xRange to widen it`));
      const outside = n.series.flatMap((x) => x.points).filter((q) => (n.xRange && (q[0] < n.xRange[0] || q[0] > n.xRange[1])) || (n.yRange && (q[1] < n.yRange[0] || q[1] > n.yRange[1])));
      if (outside.length) errors.push(`${at}: ${outside.length} points lie outside the given ranges, the first at [${outside[0].join(', ')}]`);
    }
    if (n.kind === 'bars') {
      n.series.forEach((x, i) => !/^#[0-9A-Fa-f]{6}$/.test(x.color) && !Object.hasOwn(colors, x.color) && errors.push(`${at}.series[${i}].color: unknown color "${x.color}"`));
      n.rows.forEach((r, i) => r.values.length !== n.series.length && errors.push(`${at}.rows[${i}]: ${r.values.length} values for ${n.series.length} series`));
      for (const [i, r] of n.rows.entries()) if (r.color && !HEX.test(r.color) && !Object.hasOwn(colors, r.color)) errors.push(`${at}.rows[${i}].color: unknown color "${r.color}"`);
      const top = Math.max(...n.rows.flatMap((r) => r.values));
      if (n.max !== undefined && top > n.max) errors.push(`${at}.max: ${n.max} is below the largest value, ${top}`);
    }
    if (n.kind === 'table') {
      n.rows.forEach((r, i) => r.length !== n.columns.length && errors.push(`${at}.rows[${i}]: ${r.length} cells for ${n.columns.length} columns`));
      n.highlight.forEach((h) => h >= n.rows.length && errors.push(`${at}.highlight: there is no row ${h}`));
    }
    if (n.kind === 'figure') {
      if (n.crop && (n.crop[2] <= n.crop[0] || n.crop[3] <= n.crop[1])) errors.push(`${at}.crop: right and bottom must exceed left and top`);
      const got = loadArt(n.src, opts.baseDir, `p${index++}-`, spec.meta.font);
      if (!got.ok) errors.push(`${at}.src: ${got.error}`);
      else {
        arts.set(n, got.art);
        for (const w of got.warnings) problems.push({ code: 'figure_changed', severity: 'warn', path: at, message: `${path.basename(n.src)}: ${w}` });
      }
    }
  });
  if (errors.length) return { ok: false, errors };

  drainTypesetWarnings();
  const { layout, svg, typeset } = withTypesetting({ profile: spec.meta.font, scriptFloorPx: 12, wrapScale: 1 }, () => {
    const layout = solvePoster(spec, colors, arts);
    const svg = emitPoster(spec, layout, colors);
    return { layout, svg, typeset: drainTypesetWarnings() };
  });
  problems.push(...layout.problems);
  for (const w of new Set(typeset)) problems.push({ code: 'typesetting', severity: 'hard', path: 'root', message: w });

  // ── checks on what was placed ──
  const page = layout.width * layout.height;
  const k = Math.sqrt(page / (841 * 1189 * PT_PER_MM * PT_PER_MM));
  let words = 0;
  let figureArea = 0;
  let smallest = Infinity;
  for (const p of layout.placed) {
    const own = textsOf(p.node);
    words += own.reduce((a, t) => a + wordCount(t), 0);
    if (own.length && p.style) {
      smallest = Math.min(smallest, p.style.pt);
      if (p.style.pt < MIN_TEXT_PT * k - 0.01) {
        problems.push({ code: 'text_too_small', severity: 'hard', path: p.path, message: `${p.style.pt} pt text cannot be read from where people stand (at least ${Math.round(MIN_TEXT_PT * k)} pt on this page)` });
      }
      const n = p.node;
      const inks: Array<[string, string]> = [];
      const get = (ref: string | undefined, d: string) => (ref ? (colors[ref as keyof typeof colors] ?? ref) : d);
      const base = get(n.kind === 'figure' ? n.captionColor : 'color' in n ? n.color : undefined, p.ink);
      inks.push([base, p.ground]);
      if ('strongColor' in n && n.strongColor && own.some(hasStrong)) inks.push([get(n.strongColor, base), p.ground]);
      for (const t of own) for (const c of inlineColors(t)) inks.push([get(c, base), p.ground]);
      if (own.some(hasMark)) inks.push([base, colors.mark]);
      if (n.kind === 'table') for (const x of n.shade ?? []) inks.push([base, get(x.fill, '#EEEEEE')]);
      if (n.kind === 'lines') for (const x of n.series) inks.push([get(x.color, base), p.ground]);
      if (n.kind === 'table' && n.highlight.length) inks.push([get(n.highlightColor, base), get(n.highlightFill, '#FFF1C2')]);
      for (const [fg, bg] of inks) {
        const c = contrast(fg, bg);
        const need = p.style.pt >= 48 * k ? 3 : 4.5;
        if (c < need) problems.push({ code: 'low_contrast', severity: 'hard', path: p.path, message: `text ${fg} on ${bg} has contrast ${c.toFixed(1)} (needs ${need})` });
      }
    }
    if (p.node.kind === 'qr') {
      const fg = p.node.color ? (Object.hasOwn(colors, p.node.color) ? colors[p.node.color as keyof typeof colors] : p.node.color) : '#000000';
      if (contrast(fg, '#FFFFFF') < 4.5) problems.push({ code: 'low_contrast', severity: 'hard', path: p.path, message: `a QR code in ${fg} is too pale to scan` });
    }
    if (p.art && p.node.kind === 'figure') {
      const { art, rect } = p.art;
      const crop = p.node.crop ?? [0, 0, 1, 1];
      const scale = rect.w / (art.w * (crop[2] - crop[0]));
      figureArea += rect.w * rect.h;
      const share = rect.w / p.rect.w;
      if (share < 0.7 && p.node.maxHeightMm === undefined && !p.node.thumbnail) {
        problems.push({ code: 'figure_small', severity: 'warn', path: p.path, message: `${path.basename(p.node.src)} is drawn ${Math.round(rect.w / PT_PER_MM)} mm wide, ${Math.round(share * 100)}% of its column`, hint: 'the page is short of height: cut text or a block, or put the figure in a narrower column beside its text' });
      }
      if (art.pixels) {
        const dpi = 72 / scale;
        if (dpi < MIN_DPI) problems.push({ code: 'low_resolution', severity: dpi < 90 ? 'hard' : 'warn', path: p.path, message: `${path.basename(p.node.src)} prints at ${Math.round(dpi)} dpi (${MIN_DPI} looks sharp)`, hint: 'use a vector or larger source, or place it smaller' });
      }
      if (art.innerPixels) {
        const dpi = Math.round((art.innerPixels / scale) * 72);
        if (dpi < 90) problems.push({ code: 'low_resolution', severity: 'warn', path: p.path, message: `a picture inside ${path.basename(p.node.src)} prints at ${dpi} dpi (${MIN_DPI} looks sharp)`, hint: 'use the original picture, or place the figure smaller' });
      }
      if (art.smallestText !== null && !p.node.thumbnail) {
        const pt = art.smallestText * scale;
        if (pt < MIN_FIGURE_TEXT_PT * k) problems.push({ code: 'figure_text_small', severity: pt < 11 * k ? 'hard' : 'warn', path: p.path, message: `labels in ${path.basename(p.node.src)} print at ${pt.toFixed(1)} pt (${Math.round(MIN_FIGURE_TEXT_PT * k)} pt reads comfortably)`, hint: 'give the figure more width, or crop it to the part that matters' });
      }
    }
  }
  // ── what dominates: sections are the columns that carry a heading ──
  const sections = layout.placed
    .filter((p) => p.node.kind === 'col' && p.node.children.some((c) => c.kind === 'heading'))
    .map((p) => {
      const h = (p.node as { children: PosterNode[] }).children.find((c) => c.kind === 'heading') as { text: string };
      return { name: plainPoster(h.text), share: (p.rect.w * p.rect.h) / page };
    })
    .sort((a, b) => b.share - a.share);
  const largest = sections[0] ? { name: sections[0].name, share: Math.round(sections[0].share * 1000) / 1000 } : null;
  if (sections.length >= 4 && (sections[0].share < 0.18 || sections[0].share < 1.35 * sections[1].share)) {
    problems.push({
      code: 'nothing_dominates',
      severity: 'warn',
      path: 'root',
      message: `no section stands out: "${sections[0].name}" covers ${Math.round(sections[0].share * 100)}% of the page and "${sections[1].name}" ${Math.round(sections[1].share * 100)}%`,
      hint: 'give the most telling example or the method figure a quarter to a third of the page, and cut the least useful section to pay for it',
    });
  }
  // Messages name a block by its id where it has one
  const ids = new Map(layout.placed.filter((p) => p.node.id).map((p) => [p.path, p.node.id!]));
  for (const q of problems) if (ids.has(q.path)) q.path = `${ids.get(q.path)}, ${q.path}`;
  if (words > MAX_WORDS) problems.push({ code: 'too_many_words', severity: 'warn', path: 'root', message: `${words} words; people read about ${MAX_WORDS} at most`, hint: 'cut what the presenter can say aloud' });
  // One line for all pictures short of pixels, naming the worst
  const soft = problems.filter((q) => q.code === 'low_resolution' && q.severity === 'warn');
  if (soft.length > 1) {
    const dpi = (q: PosterProblem) => Number(/at (\d+) dpi/.exec(q.message)?.[1]);
    const worst = soft.reduce((a, b) => (dpi(b) < dpi(a) ? b : a));
    problems.splice(0, problems.length, ...problems.filter((q) => !soft.includes(q)), { ...worst, message: `${soft.length} pictures print under ${MIN_DPI} dpi; the lowest: ${worst.message}` });
  }
  problems.sort((a, b) => (a.severity === b.severity ? 0 : a.severity === 'hard' ? -1 : 1));
  return { ok: true, spec, svg, layout, problems, stats: { words, figureShare: Math.round((figureArea / page) * 1000) / 1000, smallestTextPt: smallest, largest } };
}
