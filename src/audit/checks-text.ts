/**
 * Edge label, badge/emblem and text checks: labels on connectors, borders and other elements;
 * the overlap rule for badges and emblems; text leaving the canvas or its frame, text collisions,
 * leaked TeX markup, placeholder assets, glyph coverage and printed font size.
 */
import { region, snippet, type CheckContext } from './audit-types.js';
import { outlineEntersBox, paintedBox } from './checks-geometry.js';
import { clipSegToBox, contains, convexPolygonOverlapsBox, inset, overlap, type Box, type Pt } from './svg-geometry.js';
import { faceName, missingGlyphs } from './svg-fonts.js';
import type { DrawnItem, SceneBadge, SceneConnector, SceneText } from './svg-scene.js';

function segs(points: Pt[]): Array<[Pt, Pt]> {
  const out: Array<[Pt, Pt]> = [];
  for (let i = 0; i + 1 < points.length; i++) out.push([points[i], points[i + 1]]);
  return out;
}

function connectorHitsBox(c: SceneConnector, b: Box): number {
  let len = 0;
  for (const [p, q] of segs(c.points)) len += clipSegToBox(p, q, b).len;
  if ((c.headEnd && convexPolygonOverlapsBox(c.headEnd, b)) || (c.headStart && convexPolygonOverlapsBox(c.headStart, b))) len = Math.max(len, 1);
  return len;
}

function boxOverlapArea(a: Box, b: Box, tol = 0): number {
  const { ox, oy } = overlap(a, b);
  return ox > tol && oy > tol ? ox * oy : 0;
}

/** Texts that belong to a badge, emblem or pill. */
function badgeTexts(ctx: CheckContext): Set<SceneText> {
  const s = new Set<SceneText>();
  for (const b of [...ctx.scene.badges, ...ctx.scene.emblems]) for (const t of b.texts) s.add(t);
  return s;
}

/** Texts that the other checks compare one against another (math groups replace their parts). */
function comparableTexts(ctx: CheckContext): SceneText[] {
  const mathEls = new Set(ctx.scene.texts.filter((t) => t.isMath).map((t) => t.el));
  return ctx.scene.texts.filter((t) => t.isMath || !(t.ctx.math && mathEls.has(t.ctx.math)));
}

export function checkLabels(ctx: CheckContext): number {
  const { scene } = ctx;
  let collisions = 0;
  const texts = comparableTexts(ctx);
  const labels = scene.labels;
  for (let i = 0; i < labels.length; i++) {
    const L = labels[i];
    const P = inset(L.box, 0.5 * ctx.u);
    const hit = (code: 'label_collision' | 'label_on_connector' | 'label_on_border', other: string, msg: string, hint: string, at?: Box) => {
      collisions++;
      ctx.push({ code, severity: 'hard', elementId: L.edgeId, relatedIds: [other], region: region(at ?? L.box), message: msg, patchHint: hint });
    };
    for (const n of scene.nodes) {
      if (!n.ink) continue;
      const { ox, oy } = overlap(P, n.ink);
      if (ox > ctx.u && oy > ctx.u) {
        hit(
          'label_collision',
          n.id,
          `Label of edge "${L.edgeId}" overlaps node "${n.id}" (${ox.toFixed(1)}×${oy.toFixed(1)}px)`,
          `Shorten the label of "${L.edgeId}" or widen the gap between the nodes it connects.`,
        );
      }
    }
    for (let j = i + 1; j < labels.length; j++) {
      const M = labels[j];
      if (boxOverlapArea(P, M.box, 0.5) > 0) {
        hit('label_collision', M.edgeId, `Labels of edges "${L.edgeId}" and "${M.edgeId}" overlap`, `Shorten one of the labels of "${L.edgeId}" and "${M.edgeId}", or route the two edges apart.`);
      }
    }
    for (const t of texts) {
      if (t.ctx.label === L.el || L.texts.includes(t)) continue;
      if (t.ctx.label) continue; // label vs label handled above
      if (boxOverlapArea(P, t.box, 0.5) > 0) {
        const owner = ctx.ownerOf(t);
        hit('label_collision', owner, `Label of edge "${L.edgeId}" covers the text "${snippet(t.content)}" of "${owner}"`, `Shorten the label of "${L.edgeId}" or move it away from "${owner}" (route the edge elsewhere).`);
      }
    }
    for (const c of scene.connectors) {
      if (c.id === L.edgeId) continue;
      const len = connectorHitsBox(c, P);
      if (len > 0.5 * ctx.u) {
        hit(
          'label_on_connector',
          c.id,
          `Label of edge "${L.edgeId}" sits on connector "${c.id}" (${len.toFixed(1)}px of it hidden under the label)`,
          `Move the label of "${L.edgeId}" off "${c.id}": shorten it, or route "${L.edgeId}" and "${c.id}" through different channels.`,
        );
      }
    }
    for (const k of scene.containers) {
      if (k.borders.some((it) => outlineEntersBox(it, P))) {
        hit(
          'label_on_border',
          k.id,
          `Label of edge "${L.edgeId}" straddles the border of container "${k.id}"`,
          `Keep the label of "${L.edgeId}" on one side of the border of "${k.id}": shorten it, or widen the gap between the containers.`,
        );
      }
    }
    for (const n of scene.nodes) {
      if (!n.frame || !n.ink) continue;
      if (overlap(P, n.ink).ox > 1 && overlap(P, n.ink).oy > 1) continue; // already a collision
      if (outlineEntersBox(n.frame, P)) {
        hit('label_on_border', n.id, `Label of edge "${L.edgeId}" touches the border of "${n.id}"`, `Shorten the label of "${L.edgeId}" or widen the gap next to "${n.id}".`);
      }
    }
  }
  return collisions;
}

function emblemAtCorner(e: SceneBadge, hostInk: Box, items: DrawnItem[]): boolean {
  const cx = e.box.x + e.box.w / 2;
  const cy = e.box.y + e.box.h / 2;
  const r = Math.max(e.box.w, e.box.h) / 2;
  const reach = Math.max(r * 2, 14);
  const corners: Pt[] = [
    { x: hostInk.x, y: hostInk.y },
    { x: hostInk.x + hostInk.w, y: hostInk.y },
    { x: hostInk.x, y: hostInk.y + hostInk.h },
    { x: hostInk.x + hostInk.w, y: hostInk.y + hostInk.h },
  ];
  for (const it of items) {
    if (it.faint || !(it.tag === 'polygon' || it.tag === 'path')) continue;
    for (const sp of it.subpaths) if (sp.closed && sp.points.length <= 12) corners.push(...sp.points);
  }
  return corners.some((p) => Math.hypot(p.x - cx, p.y - cy) <= reach);
}

/** Whether an emblem lies wholly inside a closed shape (covering its interior, not its corner). */
function emblemOnInterior(e: SceneBadge, it: DrawnItem): boolean {
  return contains(it.box, e.box, -0.5);
}

export function checkBadges(ctx: CheckContext): void {
  const { scene } = ctx;
  const all: SceneBadge[] = [...scene.badges, ...scene.emblems];
  const texts = comparableTexts(ctx);
  const owned = badgeTexts(ctx);
  const reported = new Set<string>();
  for (let i = 0; i < all.length; i++) {
    const B = all[i];
    const code = B.kind === 'emblem' ? 'emblem_overlap' : 'badge_overlap';
    const what = B.kind === 'emblem' ? 'Emblem' : B.kind === 'pill' ? 'Header pill' : 'Badge';
    const R = inset(B.box, 0.5 * ctx.u);
    const hostNode = B.hostKind === 'node' ? ctx.nodeById.get(B.hostId) : undefined;
    const hostCont = B.hostKind === 'container' ? ctx.containerById.get(B.hostId) : undefined;
    const push = (other: string, msg: string, hint: string, at?: Box) => {
      const key = `${B.id}|${other}|${msg}`;
      if (reported.has(key)) return;
      reported.add(key);
      ctx.push({ code, severity: 'hard', elementId: B.hostId, relatedIds: [other], region: region(at ?? B.box), message: msg, patchHint: hint });
    };
    const moveHint =
      B.kind === 'emblem'
        ? `Pin the emblem of "${B.hostId}" on one of its corners with clear space around it.`
        : `Place the ${what.toLowerCase()} of "${B.hostId}" in free space (inside its own header band or beside the node), clear of borders, edges and other elements.`;

    // own host
    if (hostNode) {
      if (B.kind === 'emblem') {
        if (hostNode.ink && boxOverlapArea(R, hostNode.ink, 0.5) > 0 && !emblemAtCorner(B, hostNode.ink, hostNode.inkItems)) {
          push(hostNode.id, `${what} of "${B.hostId}" overlaps its own node away from a corner`, moveHint);
        }
        for (const it of hostNode.inkItems) {
          if (it === hostNode.frame || it.faint) continue;
          // the shape the emblem is pinned on: its outline passes under the emblem's corner
          if (it.closed && !emblemOnInterior(B, it)) continue;
          if (boxOverlapArea(R, paintedBox(it), 0.5) > 0) {
            push(hostNode.id, `${what} of "${B.hostId}" covers part of the drawing of its own node`, moveHint, it.box);
            break;
          }
        }
      } else {
        for (const it of hostNode.inkItems) {
          if (it.faint && it !== hostNode.frame) continue;
          if (outlineEntersBox(it, R)) {
            push(
              hostNode.id,
              it === hostNode.frame ? `${what} of "${B.hostId}" straddles the border of its own node` : `${what} of "${B.hostId}" overlaps the drawing of its own node`,
              moveHint,
            );
            break;
          }
        }
      }
      for (const t of hostNode.texts) {
        if (boxOverlapArea(R, t.box, 0.5) > 0) push(hostNode.id, `${what} of "${B.hostId}" covers the text "${snippet(t.content)}" of its own node`, moveHint, t.box);
      }
    }
    if (hostCont) {
      if (hostCont.borders.some((it) => outlineEntersBox(it, R))) push(hostCont.id, `${what} of "${B.hostId}" straddles the border of its own container`, moveHint);
      for (const t of hostCont.texts) {
        if (boxOverlapArea(R, t.box, 0.5) > 0) push(hostCont.id, `${what} of "${B.hostId}" covers the text "${snippet(t.content)}" of its container`, moveHint, t.box);
      }
    }
    // other nodes
    for (const n of scene.nodes) {
      if (n === hostNode || !n.ink) continue;
      const a = overlap(R, n.ink);
      if (a.ox > 0.5 * ctx.u && a.oy > 0.5 * ctx.u) push(n.id, `${what} of "${B.hostId}" overlaps node "${n.id}" (${a.ox.toFixed(1)}×${a.oy.toFixed(1)}px)`, moveHint);
    }
    // container borders other than the host's
    for (const k of scene.containers) {
      if (k === hostCont) continue;
      if (k.borders.some((it) => outlineEntersBox(it, R))) push(k.id, `${what} of "${B.hostId}" straddles the border of container "${k.id}"`, moveHint);
    }
    // connectors
    for (const c of scene.connectors) {
      const len = connectorHitsBox(c, R);
      if (len > 0.5 * ctx.u) push(c.id, `Connector "${c.id}" runs under the ${what.toLowerCase()} of "${B.hostId}"`, `Route edge "${c.id}" clear of "${B.hostId}", or move that ${what.toLowerCase()}.`);
    }
    // labels
    for (const l of scene.labels) {
      if (boxOverlapArea(R, l.box, 0.5) > 0) push(l.edgeId, `Label of edge "${l.edgeId}" covers the ${what.toLowerCase()} of "${B.hostId}"`, `Shorten the label of "${l.edgeId}" or move "${B.hostId}".`);
    }
    // other texts
    for (const t of texts) {
      if (owned.has(t)) continue;
      if (hostNode && hostNode.texts.includes(t)) continue;
      if (hostCont && hostCont.texts.includes(t)) continue;
      if (t.ctx.label) continue;
      if (boxOverlapArea(R, t.box, 0.5) > 0) {
        const owner = ctx.ownerOf(t);
        push(owner, `${what} of "${B.hostId}" covers the text "${snippet(t.content)}" of "${owner}"`, moveHint, t.box);
      }
    }
    // other badges and emblems
    for (let j = i + 1; j < all.length; j++) {
      const O = all[j];
      if (boxOverlapArea(R, O.box, 0.5) > 0) push(O.hostId, `${what} of "${B.hostId}" overlaps a ${O.kind} of "${O.hostId}"`, moveHint);
    }
  }
}

interface FrameRef {
  item: DrawnItem | null;
  box: Box | null;
  what: string;
}

function ownFrame(ctx: CheckContext, t: SceneText): FrameRef {
  for (const b of [...ctx.scene.badges, ...ctx.scene.emblems]) if (b.texts.includes(t)) return { item: b.item, box: b.box, what: b.kind };
  if (t.ctx.label) {
    const l = ctx.scene.labels.find((x) => x.el === t.ctx.label);
    if (l) return { item: l.plate, box: l.box, what: 'label' };
  }
  const n = ctx.scene.nodes.find((x) => x.texts.includes(t));
  if (n) return { item: n.frame, box: n.frame ? n.frame.box : null, what: 'node' };
  const k = ctx.scene.containers.find((x) => x.texts.includes(t));
  if (k) return { item: k.frame, box: k.box, what: 'container' };
  return { item: null, box: null, what: '' };
}

const MARKUP_PATTERNS: Array<{ re: RegExp; what: string }> = [
  { re: /\\[A-Za-z]+/, what: 'TeX command' },
  // control symbols: a norm \|x\|, escaped braces \{ \}, \%, \#, \&, \_, \$ and the spacing commands \, \; \: \!
  { re: /\\[|{}%#&_$,;:!]/, what: 'TeX control symbol' },
  // Pandoc's rule for inline math: the opening $ is followed by a non-space, the closing $ follows a
  // non-space and is not followed by a digit — so prices ("$5 and $10", "$5-$10") are not math
  { re: /(?<![\\$])\$(?=[^\s$])[^$\n]*?[^\s$\\]\$(?!\d)/, what: 'inline math delimiters $…$' },
  { re: /[_^]\{/, what: 'unrendered sub/superscript braces' },
  { re: /(?:^|[^A-Za-z0-9])[A-Za-z]_[A-Za-z0-9](?![A-Za-z0-9])/, what: 'bare subscript' },
  // a caret before anything a superscript starts with, whatever precedes it: x^2, ‖v‖^2, E[x]^2, 10^-3, x^*
  { re: /\^[-+*(0-9A-Za-z\u0370-\u03FF]/, what: 'bare superscript' },
];

const WINDOWS_PATH = /(?<![^\s"'(\[])[A-Za-z]:\\[^\s"')\]]*/g;

function unbalancedBraces(s: string): boolean {
  let depth = 0;
  for (const ch of s) {
    if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth < 0) return true;
    }
  }
  return depth !== 0;
}

export function checkTexts(ctx: CheckContext): { overflows: number; collisions: number } {
  const { scene } = ctx;
  const cv = scene.canvas;
  const texts = comparableTexts(ctx);
  let overflows = 0;
  let collisions = 0;
  const badgeOwned = badgeTexts(ctx);

  for (const t of texts) {
    const owner = ctx.ownerOf(t);
    const reasons: string[] = [];
    const b = t.box;
    if (b.x < cv.x - 0.5 || b.y < cv.y - 0.5 || b.x + b.w > cv.x + cv.w + 0.5 || b.y + b.h > cv.y + cv.h + 0.5) {
      reasons.push(`leaves the canvas (${cv.w.toFixed(0)}×${cv.h.toFixed(0)})`);
    }
    const fr = ownFrame(ctx, t);
    if (fr.item && outlineEntersBox(fr.item, inset(b, 0.5 * ctx.u))) reasons.push(`crosses the border of its ${fr.what}`);
    if (reasons.length > 0) {
      overflows++;
      ctx.push({
        code: 'text_overflow',
        severity: 'hard',
        elementId: owner,
        region: region(b),
        message: `${t.isMath ? 'Math' : 'Text'} "${snippet(t.content)}" of "${owner}" ${reasons.join(' and ')} (ink box ${b.x.toFixed(1)},${b.y.toFixed(1)} ${b.w.toFixed(1)}×${b.h.toFixed(1)})`,
        patchHint: fr.what === 'label'
          ? `Shorten the label of edge "${owner}".`
          : `Shorten or wrap the text of "${owner}", or give "${owner}" more width so the text fits inside it.`,
      });
    }
  }

  // text against text
  for (let i = 0; i < texts.length; i++) {
    for (let j = i + 1; j < texts.length; j++) {
      const A = texts[i];
      const B = texts[j];
      if (A.isMath && B.ctx.math === A.el) continue;
      if (B.isMath && A.ctx.math === B.el) continue;
      if (A.ctx.label || B.ctx.label) continue; // edge labels: checkLabels
      const { ox, oy } = overlap(A.box, B.box);
      if (!(ox > ctx.u && oy > ctx.u)) continue;
      collisions++;
      const oa = ctx.ownerOf(A);
      const ob = ctx.ownerOf(B);
      ctx.push({
        code: 'text_collision',
        severity: 'hard',
        elementId: oa,
        relatedIds: [ob],
        region: region({ x: Math.max(A.box.x, B.box.x), y: Math.max(A.box.y, B.box.y), w: ox, h: oy }),
        message: `Text "${snippet(A.content, 30)}" of "${oa}" overprints "${snippet(B.content, 30)}" of "${ob}" (${ox.toFixed(1)}×${oy.toFixed(1)}px)`,
        patchHint: oa === ob ? `Give the texts of "${oa}" more room (shorten them, or enlarge "${oa}").` : `Separate "${oa}" and "${ob}": shorten one of the texts or increase the gap between them.`,
      });
    }
  }

  // text against drawings it does not belong to, and against foreign borders
  for (const t of texts) {
    if (badgeOwned.has(t) || t.ctx.label) continue;
    const owner = ctx.ownerOf(t);
    const R = inset(t.box, 0.25 * ctx.u);
    if (R.w <= 0 || R.h <= 0) continue;
    const ownNode = scene.nodes.find((n) => n.texts.includes(t));
    const ownCont = scene.containers.find((k) => k.texts.includes(t));
    for (const n of scene.nodes) {
      if (!n.ink) continue;
      if (n === ownNode) {
        // an opaque plate under the text hides what was drawn before it (reported as the plate's erasure)
        const plate = scene.items.find((it) => it.ctx.node === n.el && it.closed && !it.ink && it.opaqueFill && it.idx < t.idx && contains(it.box, t.box, 1.5));
        for (const it of n.inkItems) {
          if (it === n.frame || it.faint || it.ctx.decoration) continue;
          if (plate && it.idx < plate.idx) continue;
          if (outlineEntersBox(it, R)) {
            collisions++;
            ctx.push({
              code: 'text_collision',
              severity: 'hard',
              elementId: n.id,
              region: region(t.box),
              message: `Text "${snippet(t.content)}" of "${n.id}" overlaps a line or shape drawn in "${n.id}" (${it.tag} at ${it.box.x.toFixed(1)},${it.box.y.toFixed(1)})`,
              patchHint: `Move the text of "${n.id}" off its drawing (e.g. an icon or a graphic over the label): shorten the text or enlarge "${n.id}".`,
            });
            break;
          }
        }
        continue;
      }
      // another node: overlapping its drawn ink
      if (boxOverlapArea(R, n.ink) <= 0) continue;
      const hit = n.inkItems.some((it) => outlineEntersBox(it, R) || (it.closed && it.fill && it.fillAlpha > 0.05 && boxOverlapArea(R, it.box) > 0));
      if (!hit) continue;
      collisions++;
      ctx.push({
        code: 'text_collision',
        severity: 'hard',
        elementId: owner,
        relatedIds: [n.id],
        region: region(t.box),
        message: `Text "${snippet(t.content)}" of "${owner}" overlaps node "${n.id}"`,
        patchHint: `Separate the text of "${owner}" from "${n.id}": increase the gap between them or shorten the text.`,
      });
    }
    for (const k of scene.containers) {
      if (k === ownCont) continue;
      if (k.borders.some((it) => outlineEntersBox(it, R))) {
        collisions++;
        ctx.push({
          code: 'text_collision',
          severity: 'hard',
          elementId: owner,
          relatedIds: [k.id],
          region: region(t.box),
          message: `Text "${snippet(t.content)}" of "${owner}" crosses the border of container "${k.id}"`,
          patchHint: `Keep the text of "${owner}" inside or outside "${k.id}": shorten it or enlarge the container gap.`,
        });
      }
    }
  }
  // knock-out plates behind a node's text that erase part of the node's own drawing
  for (const n of scene.nodes) {
    if (n.generic) continue;
    const plates = scene.items.filter(
      (it) => it.ctx.node === n.el && it.closed && !it.ink && it.opaqueFill && !(it.stroke && it.strokeAlpha > 0.05) && it !== n.frame,
    );
    for (const pl of plates) {
      const t = n.texts.find((x) => contains(pl.box, x.box, 1.5));
      if (!t) continue;
      const cut = n.inkItems.find((it) => {
        if (it.idx > pl.idx || it.faint) return false;
        const h = it.stroke && it.strokeAlpha > 0.05 ? Math.max(0, it.strokeWidth / 2 - 0.3) : -0.5;
        return outlineEntersBox(it, { x: pl.box.x - h, y: pl.box.y - h, w: pl.box.w + 2 * h, h: pl.box.h + 2 * h });
      });
      if (!cut) continue;
      collisions++;
      ctx.push({
        code: 'text_collision',
        severity: 'hard',
        elementId: n.id,
        region: region(pl.box),
        message: `The white plate behind "${snippet(t.content)}" in "${n.id}" erases part of a ${cut.tag} drawn in "${n.id}" (at ${cut.box.x.toFixed(1)},${cut.box.y.toFixed(1)})`,
        patchHint: `Compiler issue: place the annotation "${snippet(t.content)}" of "${n.id}" in free space instead of masking the drawing under it.`,
      });
    }
  }
  return { overflows, collisions };
}

export function checkMarkupAndAssets(ctx: CheckContext): void {
  const { scene } = ctx;
  for (const t of scene.texts) {
    if (t.isMath || t.mono) continue;
    const found: string[] = [];
    // Windows paths (C:\Users\data) use backslashes as separators, not as TeX commands
    const content = t.content.replace(WINDOWS_PATH, ' ');
    for (const p of MARKUP_PATTERNS) {
      const m = content.match(p.re);
      if (m) found.push(`${p.what} "${m[0].trim()}"`);
    }
    if (unbalancedBraces(content)) found.push('unbalanced braces');
    if (found.length === 0) continue;
    const owner = ctx.ownerOf(t);
    ctx.push({
      code: 'unrendered_markup',
      severity: 'hard',
      elementId: owner,
      region: region(t.box),
      message: `Text "${snippet(t.content)}" of "${owner}" shows unrendered markup: ${found.join(', ')}`,
      patchHint: `Write the math in "${owner}" as inline TeX between $…$ (typeset by the compiler), or use Unicode and x_{t} / x^{2}; remove stray braces, backslashes and dollar signs.`,
    });
  }
  for (const ph of scene.placeholders) {
    ctx.push({
      code: 'unresolved_asset',
      severity: 'hard',
      elementId: ph.ownerId,
      region: region(ph.box),
      message: ph.text ? `"${ph.ownerId}" shows the placeholder "${snippet(ph.text)}" instead of its image` : `"${ph.ownerId}" draws an image placeholder (no image source)`,
      patchHint: `Resolve the asset of "${ph.ownerId}": compile with --resolve-assets and an image provider key, or set its src to an existing image file.`,
    });
  }
}

/**
 * Smallest printed size of a sub- or superscript. Typesetters set scripts at about 0.7 of their base
 * (TeX: 1/√2) with an absolute floor of 5 pt, so a script is held to max(5 pt, 0.7 × the minimum
 * body size), not to the body minimum itself.
 */
export function scriptFloorPt(minFontPt: number): number {
  return Math.max(5, 0.7 * minFontPt);
}

/** A script within 3% of the floor passes: the gap between a 1/√2 and a 0.7 ratio, plus rounding. */
const SCRIPT_SLACK = 0.97;

export function checkGlyphsAndFonts(ctx: CheckContext): { minPt: number | null; minScriptPt: number | null } {
  const { scene } = ctx;
  const min = ctx.opts.minFontPt;
  const scriptMin = scriptFloorPt(min);
  let minPt: number | null = null;
  let minScriptPt: number | null = null;
  /** The worst run of each owner below its limit (body text: the minimum; scripts: the floor). */
  interface Small {
    pt: number;
    text: SceneText;
    script: boolean;
    hard: boolean;
  }
  const perOwner = new Map<string, Small>();
  const worse = (a: Small, b: Small) => (a.hard !== b.hard ? a.hard : a.pt < b.pt);
  const glyphMiss = new Map<string, { chars: Set<string>; font: string; bundled: boolean; text: SceneText }>();
  for (const t of scene.texts) {
    const owner = ctx.ownerOf(t);
    for (const r of t.runs) {
      const pt = r.size * ctx.ptPerUnit;
      if (minPt === null || pt < minPt) minPt = pt;
      if (r.script && (minScriptPt === null || pt < minScriptPt)) minScriptPt = pt;
      const small: Small | null = r.script
        ? pt < scriptMin * SCRIPT_SLACK
          ? { pt, text: t, script: true, hard: true }
          : null
        : pt < min
          ? { pt, text: t, script: false, hard: pt < min - 1.2 }
          : null;
      if (small) {
        const cur = perOwner.get(owner);
        if (!cur || worse(small, cur)) perOwner.set(owner, small);
      }
      if (t.isMath) continue;
      const miss = missingGlyphs(r.text, r.font);
      if (miss.length > 0) {
        const key = `${owner}|${faceName(r.font)}`;
        const g = glyphMiss.get(key) ?? { chars: new Set<string>(), font: faceName(r.font), bundled: r.font.bundled, text: t };
        for (const ch of miss) g.chars.add(ch);
        glyphMiss.set(key, g);
      }
    }
  }
  for (const [key, g] of glyphMiss) {
    const owner = key.split('|')[0];
    const chars = Array.from(g.chars).join(' ');
    ctx.push({
      code: 'missing_glyph',
      severity: g.bundled ? 'hard' : 'soft',
      elementId: owner,
      region: region(g.text.box),
      message: g.bundled
        ? `Text "${snippet(g.text.content)}" of "${owner}" uses [${chars}], which ${g.font} has no glyph for: the renderer swaps the whole run to a fallback font, so its width and look no longer match the layout`
        : `Text "${snippet(g.text.content)}" of "${owner}" uses [${chars}], which the bundled fallback (${g.font}) cannot draw; its own font (${g.text.runs[0]?.font.requested}) is not bundled`,
      patchHint: `Write [${chars}] in "${owner}" as inline TeX math ($…$), or replace it with a character ${g.font} supports.`,
    });
  }
  const small = Array.from(perOwner.entries()).sort((a, b) => a[1].pt - b[1].pt);
  const CAP = 12;
  const breadthHint = `Reduce the horizontal breadth (turn a long row into a 2-row grid or a col) or set meta.density to "compact" so text prints larger.`;
  small.slice(0, CAP).forEach(([owner, v], k) => {
    const extra = k === CAP - 1 && small.length > CAP ? ` (${small.length - CAP} more elements with too small text not listed)` : '';
    const at = `${v.pt.toFixed(1)}pt at ${ctx.widthMm.toFixed(0)}mm width`;
    const baseOk = v.text.runs.filter((r) => !r.script).every((r) => r.size * ctx.ptPerUnit >= min);
    ctx.push({
      code: 'small_font',
      severity: v.hard ? 'hard' : 'soft',
      elementId: owner,
      region: region(v.text.box),
      message: v.script
        ? `A sub- or superscript in "${snippet(v.text.content)}" of "${owner}" prints at ${at} (scripts need at least ${scriptMin.toFixed(1)}pt)${extra}`
        : `Text "${snippet(v.text.content)}" of "${owner}" prints at ${at} (minimum ${min}pt)${extra}`,
      patchHint:
        v.script && baseOk
          ? `The base text of "${owner}" is large enough but its sub/superscript prints below ${scriptMin.toFixed(1)}pt: write that part of "${owner}" without scripts at this width, or make the figure narrower (fewer columns) so all text prints larger.`
          : breadthHint,
    });
  });
  return { minPt, minScriptPt };
}
