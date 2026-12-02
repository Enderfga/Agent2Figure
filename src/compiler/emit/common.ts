import { type Palette, type RoleStyle, mixHex } from '../palettes.js';
import { esc } from './text.js';

/** CSS class for a node's or edge's detail level (`l1` / `l2` / `l3`); unset means L2. */
export function detailClass(level?: 'L1' | 'L2' | 'L3'): string {
  if (!level) return 'l2';
  return level.toLowerCase();
}

/** The palette style of a semantic role, `neutral` when unset or unknown. */
export function roleStyle(palette: Palette, role?: keyof Palette['roles']): RoleStyle {
  return palette.roles[role ?? 'neutral'] ?? palette.roles.neutral;
}

/**
 * A role's tint for large areas (tinted panels, image placeholders): its box fill lifted most of the
 * way to white, so an area reads as a light wash of the role, never as a block darker than the nodes
 * drawn on it.
 */
export function areaTint(rs: RoleStyle): string {
  return mixHex(rs.fill, '#FFFFFF', 0.7);
}

/** `data-*` attributes carrying a node's id and paper provenance. */
export function provenanceAttrs(node: { id: string; provenance?: { status?: string; section?: string; evidenceIds?: string[] } }): string {
  const attrs = [`data-a2f-id="${esc(node.id)}"`];
  if (node.provenance?.status) attrs.push(`data-provenance="${esc(node.provenance.status)}"`);
  if (node.provenance?.section) attrs.push(`data-source-section="${esc(node.provenance.section)}"`);
  if (node.provenance?.evidenceIds?.length) {
    attrs.push(`data-evidence-ids="${esc(node.provenance.evidenceIds.join(','))}"`);
  }
  return attrs.join(' ');
}
