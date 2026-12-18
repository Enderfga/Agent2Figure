/**
 * Composition and style checks (all soft): near-miss alignment of peers, same-row title baselines,
 * legend coverage and swatch fidelity, grayscale separability of the colors in use, and the
 * compiler's declared ink box against the drawn ink.
 */
import { region, snippet, type CheckContext } from './audit-types.js';
import { fmtBox, unionBox, type Box } from './svg-geometry.js';
import type { DrawnItem, LegendSwatch, SceneConnector, SceneContainer, SceneNode, SceneText } from './svg-scene.js';
import { GRAY_STEP } from '../compiler/palettes.js';
import { chroma, deltaE, grayLevel, overWhite, rgbHex, toLab, type Rgb } from './svg-style.js';

/** Lab chroma above which a color reads as a hue (a role) rather than a gray. */
const CHROMATIC = 18;

const hOverlap = (a: Box, b: Box) => Math.min(a.x + a.w, b.x + b.w) > Math.max(a.x, b.x);
const vOverlap = (a: Box, b: Box) => Math.min(a.y + a.h, b.y + b.h) > Math.max(a.y, b.y);

export function checkAlignment(ctx: CheckContext): Set<string> {
  const tol = ctx.opts.alignmentTolerancePx;
  const band = ctx.opts.alignmentBandPx;
  const mis = new Set<string>();
  // a node's outline without its drop shadow: a shadow offset down and right is not a misalignment
  const leaves = ctx.scene.nodes.filter((n) => n.coreInk);
  const near = (d: number, b = band) => d > tol && d < b;
  for (let i = 0; i < leaves.length; i++) {
    for (let j = i + 1; j < leaves.length; j++) {
      const A = leaves[i];
      const B = leaves[j];
      const a = A.coreInk!;
      const b = B.coreInk!;
      const dcx = Math.abs(a.x + a.w / 2 - (b.x + b.w / 2));
      const dcy = Math.abs(a.y + a.h / 2 - (b.y + b.h / 2));
      const dl = Math.abs(a.x - b.x);
      const dr = Math.abs(a.x + a.w - (b.x + b.w));
      const dt = Math.abs(a.y - b.y);
      const db = Math.abs(a.y + a.h - (b.y + b.h));
      const column = hOverlap(a, b) && !vOverlap(a, b);
      const row = vOverlap(a, b) && !hOverlap(a, b);
      // peers: same primitive kind (Agent2Figure only — in other SVGs same-tag shapes are often data marks)
      const peers = !A.generic && !B.generic && A.kind !== undefined && A.kind === B.kind;
      // ragged edges only read as a defect between neighbours
      const gapY = Math.max(a.y, b.y) - Math.min(a.y + a.h, b.y + b.h);
      const gapX = Math.max(a.x, b.x) - Math.min(a.x + a.w, b.x + b.w);
      const nearCol = gapY <= Math.max(a.h, b.h) * 1.5;
      const nearRow = gapX <= Math.max(a.w, b.w);
      if (column && near(dcx) && dl > tol && dr > tol) {
        mis.add(A.id);
        mis.add(B.id);
        ctx.push({
          code: 'alignment_error',
          severity: 'soft',
          elementId: A.id,
          relatedIds: [B.id],
          message: `"${A.id}" and "${B.id}" are almost but not exactly centered in a column (Δcx=${dcx.toFixed(1)}px)`,
          patchHint: `Put "${A.id}" and "${B.id}" in one col/grid container (align:"center"), or give them the same width.`,
        });
      } else if (row && near(dcy) && dt > tol && db > tol) {
        mis.add(A.id);
        mis.add(B.id);
        ctx.push({
          code: 'alignment_error',
          severity: 'soft',
          elementId: A.id,
          relatedIds: [B.id],
          message: `"${A.id}" and "${B.id}" are almost but not exactly centered in a row (Δcy=${dcy.toFixed(1)}px)`,
          patchHint: `Put "${A.id}" and "${B.id}" in one row/grid container (align:"center"), or give them the same height.`,
        });
      } else if (peers && column && nearCol && ((near(dl) && dr <= band) || (near(dr) && dl <= band)) && !(dl <= tol && dr <= tol)) {
        mis.add(A.id);
        mis.add(B.id);
        ctx.push({
          code: 'edge_misaligned',
          severity: 'soft',
          elementId: A.id,
          relatedIds: [B.id],
          message: `"${A.id}" and "${B.id}" (both ${A.kind ?? A.frame?.tag}) are stacked with ragged edges (left Δ${dl.toFixed(1)}px, right Δ${dr.toFixed(1)}px)`,
          patchHint: `Give "${A.id}" and "${B.id}" the same width (align:"stretch" in a shared col, or one grid column) so their edges line up.`,
        });
      } else if (peers && row && nearRow && ((near(dt) && db <= band) || (near(db) && dt <= band)) && !(dt <= tol && db <= tol)) {
        mis.add(A.id);
        mis.add(B.id);
        ctx.push({
          code: 'edge_misaligned',
          severity: 'soft',
          elementId: A.id,
          relatedIds: [B.id],
          message: `"${A.id}" and "${B.id}" (both ${A.kind ?? A.frame?.tag}) sit in a row with ragged edges (top Δ${dt.toFixed(1)}px, bottom Δ${db.toFixed(1)}px)`,
          patchHint: `Give "${A.id}" and "${B.id}" the same height (align:"stretch" in their row) so their edges line up.`,
        });
      }
    }
  }
  // sibling containers (same geometric parent)
  const conts = ctx.scene.containers.filter((k) => k.box);
  for (let i = 0; i < conts.length; i++) {
    for (let j = i + 1; j < conts.length; j++) {
      const A = conts[i];
      const B = conts[j];
      if (ctx.parentOf.get(A) !== ctx.parentOf.get(B)) continue;
      const a = A.box!;
      const b = B.box!;
      const CB = 32 * ctx.u;
      if (vOverlap(a, b) && !hOverlap(a, b)) {
        const dt = Math.abs(a.y - b.y);
        const db = Math.abs(a.y + a.h - (b.y + b.h));
        if ((dt > tol && dt <= CB) || (db > tol && db <= CB)) {
          if (dt <= tol && db > CB) continue;
          ctx.push({
            code: 'edge_misaligned',
            severity: 'soft',
            elementId: A.id,
            relatedIds: [B.id],
            message: `Containers "${A.id}" and "${B.id}" share a row but their frames differ: top Δ${dt.toFixed(1)}px, bottom Δ${db.toFixed(1)}px`,
            patchHint: `Make "${A.id}" and "${B.id}" equally tall: align:"stretch" on their parent row.`,
          });
        }
      } else if (hOverlap(a, b) && !vOverlap(a, b)) {
        const dl = Math.abs(a.x - b.x);
        const dr = Math.abs(a.x + a.w - (b.x + b.w));
        if ((dl > tol && dl <= CB) || (dr > tol && dr <= CB)) {
          ctx.push({
            code: 'edge_misaligned',
            severity: 'soft',
            elementId: A.id,
            relatedIds: [B.id],
            message: `Containers "${A.id}" and "${B.id}" share a column but their frames differ: left Δ${dl.toFixed(1)}px, right Δ${dr.toFixed(1)}px`,
            patchHint: `Make "${A.id}" and "${B.id}" equally wide: align:"stretch" on their parent col.`,
          });
        }
      }
    }
  }
  return mis;
}

/** The title drawn above a node's graphic (frameless kinds), if any. */
function headerTitle(n: SceneNode): SceneText | null {
  if (!n.ink) return null;
  const above = n.texts.filter((t) => t.box.y + t.box.h <= n.ink!.y + 2 && !t.isMath);
  if (above.length === 0) return null;
  above.sort((a, b) => a.baseline - b.baseline);
  return above[0];
}

export function checkTitleBaselines(ctx: CheckContext): void {
  const tol = ctx.opts.alignmentTolerancePx;
  const leaves = ctx.scene.nodes.filter((n) => n.ink);
  const cell = (n: SceneNode): Box => {
    let b: Box | null = n.ink;
    for (const t of n.texts) b = unionBox(b, t.box);
    return b!;
  };
  for (let i = 0; i < leaves.length; i++) {
    for (let j = i + 1; j < leaves.length; j++) {
      const A = leaves[i];
      const B = leaves[j];
      if (ctx.parentOf.get(A) !== ctx.parentOf.get(B)) continue;
      const ca = cell(A);
      const cb = cell(B);
      if (!(vOverlap(ca, cb) && !hOverlap(ca, cb))) continue;
      const ta = headerTitle(A);
      const tb = headerTitle(B);
      if (!ta || !tb) continue;
      const sa = ta.runs[0]?.size ?? 0;
      const sb = tb.runs[0]?.size ?? 0;
      if (Math.abs(sa - sb) > Math.max(sa, sb) * 0.2) continue;
      const d = Math.abs(ta.baseline - tb.baseline);
      if (d > tol && d <= 30 * ctx.u) {
        ctx.push({
          code: 'title_baseline_misaligned',
          severity: 'soft',
          elementId: A.id,
          relatedIds: [B.id],
          region: region(unionBox(ta.box, tb.box)),
          message: `Titles of "${A.id}" ("${snippet(ta.content, 24)}") and "${B.id}" ("${snippet(tb.content, 24)}") share a row but their baselines differ by ${d.toFixed(1)}px`,
          patchHint: `Align "${A.id}" and "${B.id}" to the top of their row (align:"start"), or give them equal heights, so their titles share one baseline.`,
        });
      }
    }
  }
}

interface Sig {
  stroke: Rgb | null;
  fill: Rgb | null;
  dash: string | null;
}

function solidColor(c: Rgb | null, a: number): Rgb | null {
  return c ? overWhite(c, Math.min(1, a)) : null;
}

/** The shape that carries a node's role color: its frame, or the dominant closed shape of a frameless graphic. */
function primaryShape(n: SceneNode): DrawnItem | null {
  if (n.frame) return n.frame;
  if (!n.ink) return null;
  let best: DrawnItem | null = null;
  for (const it of n.inkItems) {
    if (!it.closed || it.faint || it.tag === 'image') continue;
    if (!best || it.box.w * it.box.h > best.box.w * best.box.h) best = it;
  }
  return best && best.box.w * best.box.h >= 0.4 * n.ink.w * n.ink.h ? best : null;
}

function nodeSig(n: SceneNode): Sig | null {
  const f = primaryShape(n);
  if (!f) return null;
  return {
    stroke: f.strokeAlpha > 0.05 ? solidColor(f.stroke, f.strokeAlpha) : null,
    fill: f.fillAlpha > 0.05 ? solidColor(f.fill, f.fillAlpha) : null,
    dash: f.dash,
  };
}

function sameColor(a: Rgb | null, b: Rgb | null, t = 8): boolean {
  if (!a || !b) return false;
  return deltaE(a, b) < t;
}

function connectorColor(c: SceneConnector): Rgb | null {
  return c.stroke ? solidColor(c.stroke, c.item.strokeAlpha) : null;
}

function swatchMatchesNode(s: LegendSwatch, sig: Sig, strokeShared: boolean): boolean {
  const ss = s.item.stroke ? solidColor(s.item.stroke, s.item.strokeAlpha) : null;
  const sf = s.item.fill ? solidColor(s.item.fill, s.item.fillAlpha) : null;
  if (ss && sig.stroke && sameColor(ss, sig.stroke)) {
    // a stroke several swatches share (a chart's outline, two roles on one stroke) does not decide: the fill does
    return strokeShared ? Boolean(sf && sig.fill && sameColor(sf, sig.fill, 4)) : true;
  }
  if (ss && sig.fill && sameColor(ss, sig.fill)) return true; // solid emphasis: filled in the role's stroke color
  if (!ss && sf && sig.fill) return sameColor(sf, sig.fill, 5);
  return false;
}

function itemColors(it: DrawnItem): Rgb[] {
  const out: Rgb[] = [];
  if (it.stroke && it.strokeAlpha > 0.05) out.push(solidColor(it.stroke, it.strokeAlpha)!);
  if (it.fill && it.fillAlpha > 0.05) out.push(solidColor(it.fill, it.fillAlpha)!);
  return out;
}

/**
 * The color of the figure's default connector: the solid style most of its solid connectors share.
 * Agent2Figure labels each edge with its kind, and its default (`flow`) edges decide when present.
 */
function defaultConnectorColor(connectors: SceneConnector[]): Rgb | null {
  const solid = connectors.filter((c) => !c.dash && connectorColor(c));
  const flow = solid.filter((c) => c.item.ctx.edge?.attrs['data-a2f-edge-kind'] === 'flow');
  const pool = flow.length > 0 ? flow : solid;
  const groups: Array<{ color: Rgb; n: number }> = [];
  for (const c of pool) {
    const col = connectorColor(c)!;
    const g = groups.find((x) => sameColor(x.color, col, 3));
    if (g) g.n++;
    else groups.push({ color: col, n: 1 });
  }
  let best: { color: Rgb; n: number } | null = null;
  for (const g of groups) if (!best || g.n > best.n) best = g;
  return best ? best.color : null;
}

export function checkLegend(ctx: CheckContext): void {
  const lg = ctx.scene.legend;
  if (!lg || lg.swatches.length === 0) return;
  const fills = lg.swatches.filter((s) => s.kind === 'fill');
  const sharedStroke = new Set<LegendSwatch>();
  for (const a of fills) {
    for (const b of fills) {
      if (a === b || !a.item.stroke || !b.item.stroke) continue;
      if (sameColor(a.item.stroke, b.item.stroke, 3)) sharedStroke.add(a);
    }
  }
  const matches = (s: LegendSwatch, g: Sig) => swatchMatchesNode(s, g, sharedStroke.has(s));
  const lines = lg.swatches.filter((s) => s.kind === 'line');
  const framed = ctx.scene.nodes.filter((n) => nodeSig(n) !== null);
  const outsideInk = ctx.scene.items.filter((it) => it.ink && !it.ctx.legend);
  const series = ctx.scene.items.filter((it) => it.ink && !it.ctx.legend && !it.closed && !it.ctx.fromUse && it.stroke && it.strokeAlpha > 0.05);

  // unused entries and swatches that do not look like what they explain
  for (const s of fills) {
    const sigMatches = framed.filter((n) => {
      const g = nodeSig(n);
      return g ? matches(s, g) : false;
    });
    const sc = itemColors(s.item);
    // the color that tells this entry apart: its stroke, unless every entry shares it
    const key = s.item.stroke && s.item.strokeAlpha > 0.05 && !sharedStroke.has(s) ? solidColor(s.item.stroke, s.item.strokeAlpha) : s.item.fill ? solidColor(s.item.fill, s.item.fillAlpha) : null;
    const tolKey = key && s.item.stroke && !sharedStroke.has(s) ? 6 : 4;
    const usedAnywhere = sigMatches.length > 0 || (key !== null && outsideInk.some((it) => itemColors(it).some((c) => sameColor(c, key, tolKey))));
    if (!usedAnywhere) {
      ctx.push({
        code: 'legend_unused_entry',
        severity: 'soft',
        elementId: 'legend',
        region: region(s.box),
        message: `Legend entry "${snippet(s.label)}" (${sc.map(rgbHex).join('/')}) matches no element drawn in the figure`,
        patchHint: `Remove the legend entry "${snippet(s.label)}", or give the nodes it describes the role it shows.`,
      });
      continue;
    }
    if (sigMatches.length > 0) {
      const solid = sigMatches.filter((n) => {
        const f = nodeSig(n)?.fill;
        return f ? grayLevel(f) < 170 : false;
      });
      const sf = s.item.fill ? solidColor(s.item.fill, s.item.fillAlpha) : null;
      const swatchSolid = sf ? grayLevel(sf) < 170 : false;
      const majoritySolid = solid.length * 2 > sigMatches.length;
      if (majoritySolid !== swatchSolid) {
        ctx.push({
          code: 'legend_swatch_mismatch',
          severity: 'soft',
          elementId: 'legend',
          relatedIds: sigMatches.slice(0, 4).map((n) => n.id),
          region: region(s.box),
          message: `Legend swatch "${snippet(s.label)}" is drawn ${swatchSolid ? 'solid' : 'pale'}, but the nodes it explains (${sigMatches.slice(0, 4).map((n) => `"${n.id}"`).join(', ')}) are drawn ${majoritySolid ? 'solid' : 'pale'}`,
          patchHint: `Draw the swatch of "${snippet(s.label)}" the way its nodes are drawn (match their emphasis).`,
        });
      }
    }
  }
  const connectors = ctx.scene.connectors;
  for (const s of lines) {
    const sc = s.item.stroke ? solidColor(s.item.stroke, s.item.strokeAlpha) : null;
    if (!sc) continue;
    const sameCol = connectors.filter((c) => sameColor(connectorColor(c), sc));
    const sameSeries = series.filter((it) => sameColor(solidColor(it.stroke, it.strokeAlpha), sc));
    if (sameCol.length === 0 && sameSeries.length === 0) {
      ctx.push({
        code: 'legend_unused_entry',
        severity: 'soft',
        elementId: 'legend',
        region: region(s.box),
        message: `Legend entry "${snippet(s.label)}" (${rgbHex(sc)} line) matches no connector or line in the figure`,
        patchHint: `Remove the legend entry "${snippet(s.label)}", or use that edge kind in the figure.`,
      });
      continue;
    }
    if (sameCol.length > 0 && !sameCol.some((c) => (c.dash ?? '') === (s.item.dash ?? ''))) {
      ctx.push({
        code: 'legend_swatch_mismatch',
        severity: 'soft',
        elementId: 'legend',
        relatedIds: sameCol.slice(0, 4).map((c) => c.id),
        region: region(s.box),
        message: `Legend line "${snippet(s.label)}" is ${s.item.dash ? `dashed "${s.item.dash}"` : 'solid'}, but the ${rgbHex(sc)} connectors are ${sameCol[0].dash ? `dashed "${sameCol[0].dash}"` : 'solid'}`,
        patchHint: `Draw the legend line "${snippet(s.label)}" with the same dash as its edges.`,
      });
    }
  }

  // missing entries: chromatic node colors and edge styles the legend does not explain
  const missingNodes = new Map<string, { color: Rgb; nodes: SceneNode[] }>();
  for (const n of framed) {
    const g = nodeSig(n);
    if (!g || !g.stroke || chroma(g.stroke) < CHROMATIC) continue;
    if (fills.some((s) => matches(s, g))) continue;
    const key = rgbHex(g.stroke);
    const e = missingNodes.get(key) ?? { color: g.stroke, nodes: [] };
    e.nodes.push(n);
    missingNodes.set(key, e);
  }
  const distinctChromatic = new Set(framed.map((n) => nodeSig(n)?.stroke).filter((c): c is Rgb => Boolean(c && chroma(c) >= CHROMATIC)).map(rgbHex));
  if (fills.length > 0 && distinctChromatic.size <= 12) {
    for (const [hex, e] of missingNodes) {
      ctx.push({
        code: 'legend_missing_entry',
        severity: 'soft',
        elementId: e.nodes[0].id,
        relatedIds: e.nodes.slice(1, 5).map((n) => n.id),
        message: `The legend explains no ${hex} role, yet ${e.nodes.length} node(s) use it (${e.nodes.slice(0, 4).map((n) => `"${n.id}"`).join(', ')})`,
        patchHint: `Add a legend entry for the role of "${e.nodes[0].id}", or give those nodes a role the legend already explains.`,
      });
    }
  }
  if (lines.length > 0) {
    const missingEdges = new Map<string, SceneConnector[]>();
    const plain = defaultConnectorColor(connectors);
    for (const c of connectors) {
      const col = connectorColor(c);
      if (!col) continue;
      if (chroma(col) < CHROMATIC && !c.dash) continue;
      // the figure's plain arrow needs no legend entry: legends explain the edge kinds set apart from it
      if (!c.dash && plain && sameColor(col, plain, 3)) continue;
      if (lines.some((s) => sameColor(solidColor(s.item.stroke, s.item.strokeAlpha), col) && (s.item.dash ?? '') === (c.dash ?? ''))) continue;
      const key = `${rgbHex(col)} ${c.dash ?? 'solid'}`;
      missingEdges.set(key, [...(missingEdges.get(key) ?? []), c]);
    }
    for (const [key, cs] of missingEdges) {
      ctx.push({
        code: 'legend_missing_entry',
        severity: 'soft',
        elementId: cs[0].id,
        relatedIds: cs.slice(1, 5).map((c) => c.id),
        message: `The legend explains no ${key} edge style, yet ${cs.length} edge(s) use it (${cs.slice(0, 4).map((c) => `"${c.id}"`).join(', ')})`,
        patchHint: `Add a legend entry for the edge kind of "${cs[0].id}", or give it a kind the legend already explains.`,
      });
    }
  }

  // entries that look the same
  for (let i = 0; i < lg.swatches.length; i++) {
    for (let j = i + 1; j < lg.swatches.length; j++) {
      const a = lg.swatches[i];
      const b = lg.swatches[j];
      // entries of different legends (the panels of a chart) explain different plots
      if (a.group !== b.group || a.kind !== b.kind || a.label === b.label) continue;
      const ca = itemColors(a.item);
      const cb = itemColors(b.item);
      const same = ca.length === cb.length && ca.every((c, k) => sameColor(c, cb[k], 5)) && (a.item.dash ?? '') === (b.item.dash ?? '');
      if (!same) continue;
      ctx.push({
        code: 'legend_ambiguous',
        severity: 'soft',
        elementId: 'legend',
        region: region(unionBox(a.box, b.box)),
        message: `Legend entries "${snippet(a.label, 24)}" and "${snippet(b.label, 24)}" are drawn with the same ${a.kind === 'line' ? 'line' : 'colors'}`,
        patchHint: `Give "${snippet(a.label, 24)}" and "${snippet(b.label, 24)}" different roles or edge kinds so readers can tell them apart.`,
      });
    }
  }
}

/** Lightness (CIE L*) of a colour: the gray a print keeps, the measure the palettes are laddered in. */
const lightnessOf = (c: Rgb) => toLab(c).L;

/** How far apart in lightness two signatures' outlines and fills are (0 where one lacks it). */
function grayGaps(a: Sig, b: Sig): { outline: number; fill: number } {
  return {
    outline: a.stroke && b.stroke ? Math.abs(lightnessOf(a.stroke) - lightnessOf(b.stroke)) : 0,
    fill: a.fill && b.fill ? Math.abs(lightnessOf(a.fill) - lightnessOf(b.fill)) : 0,
  };
}

function graySeparable(a: Sig, b: Sig): boolean {
  if ((a.dash ?? '') !== (b.dash ?? '')) return true;
  const gap = grayGaps(a, b);
  return gap.outline >= GRAY_STEP.outline || gap.fill >= GRAY_STEP.fill;
}

function colorDistinct(a: Sig, b: Sig): boolean {
  const ds = a.stroke && b.stroke ? deltaE(a.stroke, b.stroke) : 0;
  const df = a.fill && b.fill ? deltaE(a.fill, b.fill) : 0;
  return ds >= 10 || df >= 6;
}

export function checkGrayscale(ctx: CheckContext): void {
  const CAP = 6;
  let n = 0;
  // node roles in use
  const groups: Array<{ sig: Sig; nodes: SceneNode[] }> = [];
  for (const node of ctx.scene.nodes) {
    const s = nodeSig(node);
    if (!s || (!s.stroke && !s.fill)) continue;
    const g = groups.find((x) => !colorDistinct(x.sig, s) && (x.sig.dash ?? '') === (s.dash ?? ''));
    if (g) g.nodes.push(node);
    else groups.push({ sig: s, nodes: [node] });
  }
  for (let i = 0; i < groups.length && n < CAP; i++) {
    for (let j = i + 1; j < groups.length && n < CAP; j++) {
      const A = groups[i];
      const B = groups[j];
      if (!colorDistinct(A.sig, B.sig) || graySeparable(A.sig, B.sig)) continue;
      const neutral = (s: Sig) => (!s.stroke || chroma(s.stroke) < CHROMATIC) && (!s.fill || chroma(s.fill) < 6);
      if (neutral(A.sig) && neutral(B.sig)) continue;
      n++;
      const desc = (s: Sig) => `${s.stroke ? rgbHex(s.stroke) : 'no stroke'} on ${s.fill ? rgbHex(s.fill) : 'no fill'}`;
      const gap = grayGaps(A.sig, B.sig);
      ctx.push({
        code: 'grayscale_ambiguous',
        severity: 'soft',
        elementId: A.nodes[0].id,
        relatedIds: [B.nodes[0].id],
        message: `"${A.nodes[0].id}" (${desc(A.sig)}) and "${B.nodes[0].id}" (${desc(B.sig)}) differ only in hue: in grayscale their outlines differ by ${gap.outline.toFixed(1)} and their fills by ${gap.fill.toFixed(1)} L* (a print needs ${GRAY_STEP.outline} or ${GRAY_STEP.fill})`,
        patchHint: `Use roles for "${A.nodes[0].id}" and "${B.nodes[0].id}" that also differ in lightness, or add a redundant cue (dash, emphasis:"solid", icon).`,
      });
    }
  }
  // legend entries a grayscale print cannot tell apart
  const lg = ctx.scene.legend;
  if (lg) {
    const fillSw = lg.swatches.filter((s) => s.kind === 'fill');
    const sigOf = (s: LegendSwatch): Sig => ({
      stroke: s.item.stroke && s.item.strokeAlpha > 0.05 ? solidColor(s.item.stroke, s.item.strokeAlpha) : null,
      fill: s.item.fill && s.item.fillAlpha > 0.05 ? solidColor(s.item.fill, s.item.fillAlpha) : null,
      dash: s.item.dash,
    });
    const flat: string[] = [];
    for (let i = 0; i < fillSw.length; i++) {
      for (let j = i + 1; j < fillSw.length; j++) {
        if (fillSw[i].group !== fillSw[j].group) continue;
        const a = sigOf(fillSw[i]);
        const b = sigOf(fillSw[j]);
        if (!colorDistinct(a, b) || graySeparable(a, b)) continue;
        flat.push(`"${snippet(fillSw[i].label, 20)}" / "${snippet(fillSw[j].label, 20)}"`);
      }
    }
    if (flat.length > 0) {
      ctx.push({
        code: 'grayscale_ambiguous',
        severity: 'soft',
        elementId: 'legend',
        region: region(lg.box),
        message: `In grayscale these legend entries look the same: ${flat.slice(0, 4).join(', ')}${flat.length > 4 ? ` and ${flat.length - 4} more pairs` : ''}`,
        patchHint: 'Pick roles whose colors also differ in lightness, or give the legend entries a redundant cue (dash, solid emphasis).',
      });
    }
  }
  // edge styles in use
  const styles: Array<{ color: Rgb; dash: string | null; c: SceneConnector }> = [];
  for (const c of ctx.scene.connectors) {
    const col = connectorColor(c);
    if (!col) continue;
    if (styles.some((s) => sameColor(s.color, col, 10) && (s.dash ?? '') === (c.dash ?? ''))) continue;
    styles.push({ color: col, dash: c.dash, c });
  }
  for (let i = 0; i < styles.length && n < CAP; i++) {
    for (let j = i + 1; j < styles.length && n < CAP; j++) {
      const a = styles[i];
      const b = styles[j];
      if ((a.dash ?? '') !== (b.dash ?? '')) continue;
      if (deltaE(a.color, b.color) < 10) continue;
      const dg = Math.abs(lightnessOf(a.color) - lightnessOf(b.color));
      if (dg >= GRAY_STEP.outline) continue;
      n++;
      ctx.push({
        code: 'grayscale_ambiguous',
        severity: 'soft',
        elementId: a.c.id,
        relatedIds: [b.c.id],
        message: `Edges "${a.c.id}" (${rgbHex(a.color)}) and "${b.c.id}" (${rgbHex(b.color)}) share a dash pattern and differ by only ${dg.toFixed(1)} L* in grayscale (a print needs ${GRAY_STEP.outline})`,
        patchHint: `Give the kinds of "${a.c.id}" and "${b.c.id}" different dash patterns or lightness.`,
      });
    }
  }
}

export function checkInkAnnotations(ctx: CheckContext): void {
  for (const n of ctx.scene.nodes) {
    if (!n.declaredInk || !n.ink) continue;
    const d = n.declaredInk;
    const k = n.ink;
    const beyond = Math.max(k.x - d.x, d.x + d.w - (k.x + k.w), k.y - d.y, d.y + d.h - (k.y + k.h));
    if (beyond <= 2) continue;
    ctx.push({
      code: 'ink_annotation_mismatch',
      severity: 'soft',
      elementId: n.id,
      region: region(d),
      message: `Declared ink box of "${n.id}" (${fmtBox(d)}) extends ${beyond.toFixed(1)}px beyond what is drawn (${fmtBox(k)})`,
      patchHint: `Compiler issue: the anchor box of a ${n.kind ?? 'node'} should be the bounding box of its drawn graphic.`,
    });
  }
}



/**
 * Top-level elements sharing a row should fill it: a child much shorter than its row tallest
 * sibling floats in blank space (small asset cards beside a tall panel).
 */
export function checkRowBalance(ctx: CheckContext): void {
  interface Top {
    id: string;
    box: Box;
  }
  const tops: Top[] = [];
  for (const k of ctx.scene.containers) if (k.box && ctx.parentOf.get(k) === null) tops.push({ id: k.id, box: k.box });
  for (const n of ctx.scene.nodes) {
    if (!n.ink || ctx.parentOf.get(n) !== null) continue;
    // small modules beside a tall panel are ordinary flow; image cards and charts are not meant to float
    const card = n.kind === 'asset' || n.kind === 'chart_mini' || n.inkItems.some((it) => it.tag === 'image');
    if (!card) continue;
    let b: Box = n.ink;
    for (const t of n.texts) b = unionBox(b, t.box)!;
    tops.push({ id: n.id, box: b });
  }
  if (tops.length === 0) return;
  const all: Top[] = [...tops];
  for (const n of ctx.scene.nodes) {
    if (!n.ink || ctx.parentOf.get(n) !== null || all.some((t) => t.id === n.id)) continue;
    all.push({ id: n.id, box: n.ink });
  }
  for (const a of tops) {
    const row = all.filter((b) => vOverlap(a.box, b.box) && b !== a && !hOverlap(a.box, b.box));
    if (row.length === 0) continue;
    const tallest = row.reduce((m, b) => (b.box.h > m.box.h ? b : m), row[0]);
    if (tallest.box.h <= a.box.h) continue;
    const ratio = a.box.h / tallest.box.h;
    if (ratio >= 0.5) continue;
    ctx.push({
      code: 'unbalanced_whitespace',
      severity: 'soft',
      elementId: a.id,
      relatedIds: [tallest.id],
      region: region(a.box),
      message: `"${a.id}" fills only ${(ratio * 100).toFixed(0)}% of the height of its row (next to "${tallest.id}", ${tallest.box.h.toFixed(0)}px tall), leaving blank space above and below it`,
      patchHint: `Let "${a.id}" grow to its row (a larger size, align:"stretch"), or move it into "${tallest.id}" so the row has no floating gaps.`,
    });
  }
}

/** L* above which the darkest ink of a figure reads as gray rather than black (#333333 ≈ 21, #474747 ≈ 30). */
const GRAY_INK_L = 25;
/** Lab chroma below which a dark colour reads as a gray or a grayish slate rather than a hue. */
const GRAY_INK_CHROMA = 20;

function isGrayInk(c: Rgb): boolean {
  return toLab(c).L > GRAY_INK_L && chroma(c) < GRAY_INK_CHROMA;
}

/**
 * Text and default arrows should be black: a figure whose darkest text is gray, or whose plain
 * arrows are gray, reads as a web page rather than a paper figure. Gray stays fine for secondary
 * text (sublabels, captions) as long as something darker carries the primary text.
 */
export function checkInkColor(ctx: CheckContext): void {
  const painted = ctx.scene.texts.filter((t) => t.fill && !t.isMath && t.content.trim());
  if (painted.length >= 3) {
    let darkest: SceneText | null = null;
    for (const t of painted) if (!darkest || toLab(t.fill!).L < toLab(darkest.fill!).L) darkest = t;
    if (darkest && isGrayInk(darkest.fill!)) {
      ctx.push({
        code: 'gray_ink',
        severity: 'soft',
        elementId: 'figure',
        message: `The darkest text in the figure is gray (${rgbHex(darkest.fill!)}, "${snippet(darkest.content)}"): with no black text the figure reads like a web page`,
        patchHint: 'Draw primary text (labels, titles) in black or near-black; keep gray for secondary text such as sublabels.',
      });
    }
  }
  const edge = defaultConnectorColor(ctx.scene.connectors);
  if (edge && ctx.scene.connectors.length >= 2 && isGrayInk(edge)) {
    ctx.push({
      code: 'gray_ink',
      severity: 'soft',
      elementId: 'figure',
      message: `The figure's plain arrows are gray (${rgbHex(edge)}): gray arrows read like a web page`,
      patchHint: 'Draw plain flow arrows in black; colour or dash only the edges whose kind means something (conditioning, loss, gradients).',
    });
  }
}

/**
 * Bold marks a few words. When most of the text in a figure is bold (every box label, say), bold
 * stops marking anything and the figure looks heavy.
 */
export function checkBoldText(ctx: CheckContext): void {
  const texts = ctx.scene.texts.filter(
    // white text sits on a filled chip or a dark box, where weight is part of the chip's look
    (t) => !t.isMath && !t.mono && t.content.trim() && !(t.fill && grayLevel(t.fill) > 200),
  );
  if (texts.length < 6) return;
  let all = 0;
  let bold = 0;
  for (const t of texts) {
    const n = t.content.trim().length;
    all += n;
    if (t.bold) bold += n;
  }
  const share = bold / all;
  if (share < 0.5) return;
  ctx.push({
    code: 'bold_overuse',
    severity: 'soft',
    elementId: 'figure',
    message: `${(share * 100).toFixed(0)}% of the figure's text is bold: when whole categories of text are bold, bold no longer marks anything`,
    patchHint: 'Set box labels and captions in regular weight; keep bold for the figure and panel titles or a few words that need emphasis.',
  });
}
