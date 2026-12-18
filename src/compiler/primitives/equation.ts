import { roleStyle } from '../emit/common.js';
import { emitMathGroup, esc, formatRichText } from '../emit/text.js';
import { typesetMath } from '../math.js';
import { normalizeText } from '../rich-text.js';
import { FONT_FAMILY, type RichLine, layoutRichLine } from '../text-measure.js';
import type { LayoutScale, LeafOf, PrimitiveDef } from './index.js';
import { LABEL_BOLD, anchorShape, cardHeaderLayout } from './shared.js';

interface EquationLine {
  src: string;
  /** The line is one display TeX formula (it has no `$`); otherwise rich text with inline math. */
  tex: boolean;
  line: RichLine;
}

/**
 * Each line of an equation card is display-style TeX (`\frac`, `\sum_{i}`, `\mathbb{E}`, `x_{t}`),
 * set upright where TeX sets it upright and italic for variables, in regular weight. A line that
 * contains `$…$` is instead rich text: words in the label face with inline math. A formula TeX
 * cannot set is laid out as its source text, the same text the card then draws.
 */
function equationLines(lines: string[], fs: number): EquationLine[] {
  return lines.map((src) => {
    const tex = !src.includes('$');
    if (!tex) return { src, tex, line: layoutRichLine(src, fs) };
    // Operator names become TeX operators when the line still typesets that way. A formula TeX
    // cannot set is drawn (and so measured) as the author's source, and reported once, as written.
    const words = operatorWords(src);
    const use = words !== src && !typesetMath(words, { display: true })?.error ? words : src;
    return { src, tex, line: layoutRichLine(use, fs, { tex: true, display: true, source: src }) };
  });
}

/** Operators set upright with their limits under them in display style, like `\max`. */
const LIMIT_OPERATORS = ['argmax', 'argmin', 'max', 'min', 'sup', 'inf', 'lim'];
/** Operator names set upright, like `\log`, and the stop-gradient `sg`. */
const OPERATORS = ['softmax', 'sigmoid', 'stopgrad', 'sg', 'log', 'exp', 'sin', 'cos', 'tan', 'tanh', 'det', 'tr', 'diag', 'KL', 'Var', 'Cov', 'MSE'];
const OPERATOR_RE = new RegExp(`(?<![\\\\A-Za-z])(${[...LIMIT_OPERATORS, ...OPERATORS].join('|')})(?![A-Za-z])`, 'g');

/**
 * An equation line written in the plain style (`γ max_{a'} Q(s', a')`, `sg(u)`, no backslash at all)
 * gets its operator names as TeX operators, so TeX sets `max` upright with operator spacing instead
 * of the italic product m·a·x. Lines that use TeX commands are taken as written.
 */
export function operatorWords(line: string): string {
  if (line.includes('\\')) return line;
  return line.replace(OPERATOR_RE, (name: string) =>
    LIMIT_OPERATORS.includes(name) ? `\\operatorname*{${name}}` : `\\operatorname{${name}}`,
  );
}

/** Gap between consecutive equation lines, in em. */
const LINE_GAP = 0.5;

/**
 * The title/badge header: one line when the card's width holds both, else the badge on a second
 * line, right-aligned (the same header code cards use).
 */
function header(leaf: LeafOf<'equation'>, scale: LayoutScale, bodyW: number) {
  const hl = cardHeaderLayout({
    title: leaf.title,
    badge: leaf.badge,
    titleFs: scale.baseFontPx,
    badgeFs: scale.badgeFontPx,
    iconW: 0,
    gap: 16,
    padY: Math.round(scale.baseFontPx * 0.32),
    bodyW,
    preferredW: 240,
  });
  return { ...hl, h: leaf.title || leaf.badge ? hl.h : 0 };
}

/** Equation card: display-math lines under an optional title/badge header. */
export const equationPrimitive: PrimitiveDef<'equation'> = {
  kind: 'equation',

  measure(leaf, { scale }) {
    const eqFs = scale.baseFontPx;
    const eqs = equationLines(leaf.lines, eqFs);
    const bodyW = Math.max(0, ...eqs.map((l) => l.line.width));
    const bodyH = eqs.reduce((acc, l) => acc + l.line.ascent + l.line.descent, 0) + LINE_GAP * eqFs * Math.max(0, eqs.length - 1);
    const hd = header(leaf, scale, bodyW);
    const headerH = hd.h;
    const w = Math.max(168, Math.ceil(Math.max(bodyW, hd.minW + 32) + 32));
    const h = Math.ceil(headerH + bodyH + 24);
    return {
      w,
      h,
      headerH,
      extraLinesBlock: { lines: leaf.lines, fontSize: eqFs, lineHeight: eqFs * (1 + LINE_GAP) },
    };
  },

  emit(node, sn, { palette, scale }) {
    const { x, y, w, h } = sn.rect;
    const rs = roleStyle(palette, node.role);
    const parts: string[] = [];
    if (node.frameless) {
      parts.push(anchorShape(sn.anchorRect));
    } else {
      parts.push(
        `<rect class="a2f-shape" x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${w.toFixed(1)}" height="${h.toFixed(1)}" rx="9" fill="${rs.fill}" fill-opacity="0.55" stroke="${rs.stroke}" stroke-width="1.4"/>`,
      );
    }
    const eb = sn.extraLinesBlock!;
    const fs = eb.fontSize;
    const eqs = equationLines(eb.lines, fs);
    const hd = header(node, scale, Math.max(0, ...eqs.map((l) => l.line.width)));
    const headerH = hd.h;
    if (headerH > 0) {
      if (!node.frameless) {
        const hb = y + headerH - 1;
        const hdrD = `M ${(x + 9).toFixed(1)} ${y.toFixed(1)} H ${(x + w - 9).toFixed(1)} Q ${(x + w).toFixed(1)} ${y.toFixed(1)} ${(x + w).toFixed(1)} ${(y + 9).toFixed(1)} V ${hb.toFixed(1)} H ${x.toFixed(1)} V ${(y + 9).toFixed(1)} Q ${x.toFixed(1)} ${y.toFixed(1)} ${(x + 9).toFixed(1)} ${y.toFixed(1)} Z`;
        parts.push(
          `<path d="${hdrD}" fill="${rs.fillEnd ?? rs.fill}"/>`,
          `<line x1="${x.toFixed(1)}" y1="${hb.toFixed(1)}" x2="${(x + w).toFixed(1)}" y2="${hb.toFixed(1)}" stroke="${rs.stroke}" stroke-opacity="0.45" stroke-width="1"/>`,
        );
      }
      if (node.title) {
        parts.push(
          `<text x="${(x + 12).toFixed(1)}" y="${(y + hd.titleBaseline).toFixed(1)}" font-family="${FONT_FAMILY}" font-size="${scale.baseFontPx}" font-weight="${LABEL_BOLD ? 700 : 400}" fill="${rs.text}">${formatRichText(node.title)}</text>`,
        );
      }
      if (node.badge) {
        parts.push(
          `<text x="${(x + w - 12).toFixed(1)}" y="${(y + hd.badgeBaseline).toFixed(1)}" font-family="${FONT_FAMILY}" font-size="${scale.badgeFontPx}" font-weight="400" fill="${rs.subtext}" text-anchor="end">${esc(node.badge)}</text>`,
        );
      }
    }

    const bodyH = eqs.reduce((acc, l) => acc + l.line.ascent + l.line.descent, 0) + LINE_GAP * fs * Math.max(0, eqs.length - 1);
    // Body block centered in the space under the header.
    let top = y + headerH + (h - headerH - bodyH) / 2;
    const cx = x + w / 2;
    for (const l of eqs) {
      const baseline = top + l.line.ascent;
      const formula = l.tex && l.line.items.length === 1 && l.line.items[0].kind === 'math' ? l.line.items[0] : null;
      if (formula) {
        parts.push(emitMathGroup(formula.box, l.src, cx - l.line.width / 2, baseline, fs, palette.ink));
      } else {
        // Rich text with inline math, or a formula's source as literal text when TeX could not set it.
        const content = l.tex ? esc(normalizeText(l.src)) : formatRichText(l.src);
        parts.push(
          `<text x="${cx.toFixed(1)}" y="${baseline.toFixed(1)}" font-family="${FONT_FAMILY}" font-size="${fs}" fill="${palette.ink}" text-anchor="middle">${content}</text>`,
        );
      }
      top = baseline + l.line.descent + LINE_GAP * fs;
    }
    return parts.join('');
  },
};
