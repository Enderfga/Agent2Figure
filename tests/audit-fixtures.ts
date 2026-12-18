/**
 * Builders for small SVGs in the shape Agent2Figure emits (node, container, edge, edge-label and
 * legend groups), used by the auditor tests to state one defect at a time.
 */
import { auditSvg, type AuditOptions, type SvgAuditReport } from '../src/audit/svg-audit.js';

export const FONT = 'Carlito, Calibri, Helvetica, Arial, sans-serif';

const MARKERS =
  '<marker id="arrow" viewBox="0 0 10 8" refX="8.8" refY="4" markerWidth="8.5" markerHeight="7" markerUnits="userSpaceOnUse" orient="auto">' +
  '<path d="M 0 0.6 L 9.5 4 L 0 7.4 L 2.2 4 Z" fill="#000000"/></marker>' +
  '<marker id="arrow-red" viewBox="0 0 10 8" refX="8.8" refY="4" markerWidth="8.5" markerHeight="7" markerUnits="userSpaceOnUse" orient="auto">' +
  '<path d="M 0 0.6 L 9.5 4 L 0 7.4 L 2.2 4 Z" fill="#D95B5B"/></marker>';

export function doc(body: string, w = 600, h = 240, rootAttrs = ''): string {
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}"${rootAttrs ? ` ${rootAttrs}` : ''}>` +
    `<defs>${MARKERS}</defs><rect x="0" y="0" width="${w}" height="${h}" fill="#FFFFFF"/>${body}</svg>`
  );
}

export interface NodeOpts {
  label?: string;
  stroke?: string;
  fill?: string;
  kind?: string;
  extra?: string;
  /** Override the label baseline. */
  labelY?: number;
  fontSize?: number;
  attrs?: string;
  /** Bold label (default), as Agent2Figure drew labels before regular weight became the default. */
  bold?: boolean;
}

/** A framed module card with a centered bold label. */
export function node(id: string, x: number, y: number, w: number, h: number, o: NodeOpts = {}): string {
  const fs = o.fontSize ?? 16;
  const label =
    o.label === ''
      ? ''
      : `<text x="${x + w / 2}" y="${o.labelY ?? y + h / 2 + fs * 0.33}" font-family="${FONT}" font-size="${fs}"${o.bold === false ? '' : ' font-weight="700"'} fill="#1D2B53" text-anchor="middle">${o.label ?? id}</text>`;
  return (
    `<g class="a2f-node l2" data-a2f-kind="${o.kind ?? 'module'}" data-a2f-id="${id}"${o.attrs ? ` ${o.attrs}` : ''}>` +
    `<rect class="a2f-shape" x="${x}" y="${y}" width="${w}" height="${h}" rx="9" fill="${o.fill ?? '#EBF1FA'}" stroke="${o.stroke ?? '#3B4E8C'}" stroke-width="1.6"/>` +
    `${label}${o.extra ?? ''}</g>`
  );
}

/** A frameless leaf: an invisible slot rect, a title above and a drawn graphic below. */
export function frameless(id: string, slot: [number, number, number, number], graphic: string, title?: { text: string; x: number; y: number }, kind = 'token_seq'): string {
  const [x, y, w, h] = slot;
  return (
    `<g class="a2f-node l2" data-a2f-kind="${kind}" data-a2f-id="${id}">` +
    `<rect class="a2f-shape" x="${x}" y="${y}" width="${w}" height="${h}" fill="none" stroke="none"/>` +
    (title ? `<text x="${title.x}" y="${title.y}" font-family="${FONT}" font-size="16" font-weight="700" fill="#1F2933" text-anchor="middle">${title.text}</text>` : '') +
    `${graphic}</g>`
  );
}

export function edge(id: string, from: string, to: string, d: string, o: { color?: string; dash?: string; marker?: string } = {}): string {
  const color = o.color ?? '#000000';
  return (
    `<g class="a2f-edge l2" data-a2f-edge="${id}" data-from="${from}" data-to="${to}">` +
    `<path d="${d}" fill="none" stroke="${color}" stroke-width="2"${o.dash ? ` stroke-dasharray="${o.dash}"` : ''} stroke-linecap="round" stroke-linejoin="round" marker-end="url(#${o.marker ?? 'arrow'})"/></g>`
  );
}

export function container(id: string, x: number, y: number, w: number, h: number, title?: string, extra = ''): string {
  return (
    `<g class="a2f-container l2" data-a2f-kind="panel" data-a2f-id="${id}">` +
    `<rect class="a2f-container-box" x="${x}" y="${y}" width="${w}" height="${h}" rx="11" fill="#FAFBFC" stroke="#CBD2D9" stroke-width="1.3"/>` +
    (title ? `<text x="${x + 14}" y="${y + 22}" font-family="${FONT}" font-size="17" font-weight="700" fill="#1F2933">${title}</text>` : '') +
    `${extra}</g>`
  );
}

/** An edge label: a white plate with centered text, as the compiler draws it. */
export function edgeLabel(edgeId: string, cx: number, cy: number, text: string, fs = 14): string {
  const w = text.length * fs * 0.5 + 8;
  const h = fs + 5;
  return (
    `<g class="a2f-edge-label l2" data-for-edge="${edgeId}">` +
    `<rect x="${cx - w / 2}" y="${cy - h / 2}" width="${w}" height="${h}" rx="3.5" fill="#FFFFFF" fill-opacity="0.95"/>` +
    `<text x="${cx}" y="${cy + fs * 0.34}" font-family="${FONT}" font-size="${fs}" font-weight="600" fill="#334E68" text-anchor="middle">${text}</text></g>`
  );
}

export function text(x: number, y: number, content: string, fs = 14, extra = ''): string {
  return `<text x="${x}" y="${y}" font-family="${FONT}" font-size="${fs}" fill="#1F2933"${extra ? ` ${extra}` : ''}>${content}</text>`;
}

/** A clean three-stage pipeline: every check passes on it. */
export function cleanPipeline(): string {
  return doc(
    container('panel', 10, 10, 580, 180, 'Pipeline') +
      node('enc', 40, 80, 120, 50, { label: 'Encoder' }) +
      node('mid', 240, 80, 120, 50, { label: 'Latent' }) +
      node('dec', 440, 80, 120, 50, { label: 'Decoder' }) +
      edge('e1', 'enc', 'mid', 'M 160.8 105 L 239.4 105') +
      edge('e2', 'mid', 'dec', 'M 360.8 105 L 439.4 105'),
  );
}

export function audit(svg: string, opts?: AuditOptions): SvgAuditReport {
  return auditSvg(svg, { targetWidthMm: 174, ...opts });
}

export function codes(r: SvgAuditReport, severity?: 'hard' | 'soft'): string[] {
  return r.issues.filter((i) => !severity || i.severity === severity).map((i) => i.code);
}

export function issuesOf(r: SvgAuditReport, code: string) {
  return r.issues.filter((i) => i.code === code);
}
