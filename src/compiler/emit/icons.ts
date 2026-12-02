import type { MicroIcon } from '../../spec/schema.js';

/**
 * Emits a crisp 14x14 pure-vector micro-icon path (no emoji fonts required).
 */
export function emitMicroIcon(icon: MicroIcon, cx: number, cy: number, color: string, radius = 6.5): string {
  const s = radius;
  switch (icon) {
    case 'frozen': {
      // Crisp 6-arm crystalline snowflake with delicate V-chevrons on every branch
      const segs: string[] = [];
      const sw = Math.max(1.15, s * 0.17);
      const branchDist = s * 0.58;
      const branchLen = s * 0.34;
      for (let k = 0; k < 6; k++) {
        const ang = (k * Math.PI) / 3 - Math.PI / 2;
        const cos = Math.cos(ang);
        const sin = Math.sin(ang);
        const x1 = cx + cos * s;
        const y1 = cy + sin * s;
        segs.push(`M ${cx.toFixed(1)} ${cy.toFixed(1)} L ${x1.toFixed(1)} ${y1.toFixed(1)}`);
        // Two symmetric V-barbs along the arm
        const bx = cx + cos * branchDist;
        const by = cy + sin * branchDist;
        for (const side of [-1, 1]) {
          const bAng = ang + side * (Math.PI / 3.2);
          const tx = bx + Math.cos(bAng) * branchLen;
          const ty = by + Math.sin(bAng) * branchLen;
          segs.push(`M ${bx.toFixed(1)} ${by.toFixed(1)} L ${tx.toFixed(1)} ${ty.toFixed(1)}`);
        }
      }
      return (
        `<g stroke="${color}" stroke-width="${sw.toFixed(2)}" stroke-linecap="round" stroke-linejoin="round" fill="none">` +
        `<path d="${segs.join(' ')}"/>` +
        `<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="${(s * 0.18).toFixed(1)}" fill="#FFFFFF" stroke="${color}" stroke-width="${(sw * 0.85).toFixed(2)}"/>` +
        `</g>`
      );
    }
    case 'flame':
      return `<path d="M ${cx.toFixed(1)} ${(cy - s).toFixed(1)} C ${(cx + 4.5).toFixed(1)} ${(cy - 2).toFixed(1)}, ${(cx + 5.5).toFixed(1)} ${(cy + 4.5).toFixed(1)}, ${cx.toFixed(1)} ${(cy + s).toFixed(1)} C ${(cx - 5.5).toFixed(1)} ${(cy + 4.5).toFixed(1)}, ${(cx - 4.5).toFixed(1)} ${(cy - 1).toFixed(1)}, ${cx.toFixed(1)} ${(cy - s).toFixed(1)} Z" fill="${color}" fill-opacity="0.88"/>`;
    case 'lock':
      return `<g fill="none" stroke="${color}" stroke-width="1.35" stroke-linecap="round">` +
        `<path d="M ${(cx - 3.2).toFixed(1)} ${(cy - 1).toFixed(1)} V ${(cy - 3.5).toFixed(1)} A 3.2 3.2 0 0 1 ${(cx + 3.2).toFixed(1)} ${(cy - 3.5).toFixed(1)} V ${(cy - 1).toFixed(1)}"/>` +
        `<rect x="${(cx - 4.8).toFixed(1)}" y="${(cy - 1).toFixed(1)}" width="9.6" height="6.8" rx="1.6" fill="${color}" fill-opacity="0.2"/></g>`;
    case 'eye':
      return `<g fill="none" stroke="${color}" stroke-width="1.35">` +
        `<path d="M ${(cx - 6.5).toFixed(1)} ${cy.toFixed(1)} Q ${cx.toFixed(1)} ${(cy - 6).toFixed(1)} ${(cx + 6.5).toFixed(1)} ${cy.toFixed(1)} Q ${cx.toFixed(1)} ${(cy + 6).toFixed(1)} ${(cx - 6.5).toFixed(1)} ${cy.toFixed(1)} Z"/>` +
        `<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="2.2" fill="${color}"/></g>`;
    case 'robot':
      return `<g fill="none" stroke="${color}" stroke-width="1.3" stroke-linecap="round">` +
        `<line x1="${cx.toFixed(1)}" y1="${(cy - 6.5).toFixed(1)}" x2="${cx.toFixed(1)}" y2="${(cy - 3.8).toFixed(1)}"/>` +
        `<rect x="${(cx - 5.2).toFixed(1)}" y="${(cy - 3.8).toFixed(1)}" width="10.4" height="8.6" rx="2.2" fill="${color}" fill-opacity="0.16"/>` +
        `<circle cx="${(cx - 2.1).toFixed(1)}" cy="${(cy + 0.3).toFixed(1)}" r="1.2" fill="${color}"/>` +
        `<circle cx="${(cx + 2.1).toFixed(1)}" cy="${(cy + 0.3).toFixed(1)}" r="1.2" fill="${color}"/></g>`;
    case 'camera':
      return `<g fill="none" stroke="${color}" stroke-width="1.3">` +
        `<rect x="${(cx - 5.8).toFixed(1)}" y="${(cy - 3.2).toFixed(1)}" width="11.6" height="8.2" rx="1.8" fill="${color}" fill-opacity="0.16"/>` +
        `<circle cx="${cx.toFixed(1)}" cy="${(cy + 0.9).toFixed(1)}" r="2.4"/></g>`;
    case 'db':
      return `<g fill="none" stroke="${color}" stroke-width="1.3">` +
        `<ellipse cx="${cx.toFixed(1)}" cy="${(cy - 3.6).toFixed(1)}" rx="5.2" ry="2.1" fill="${color}" fill-opacity="0.18"/>` +
        `<path d="M ${(cx - 5.2).toFixed(1)} ${(cy - 3.6).toFixed(1)} V ${(cy + 3.6).toFixed(1)} A 5.2 2.1 0 0 0 ${(cx + 5.2).toFixed(1)} ${(cy + 3.6).toFixed(1)} V ${(cy - 3.6).toFixed(1)}"/>` +
        `<path d="M ${(cx - 5.2).toFixed(1)} ${cy.toFixed(1)} A 5.2 2.1 0 0 0 ${(cx + 5.2).toFixed(1)} ${cy.toFixed(1)}"/></g>`;
    case 'chip':
      return `<g fill="none" stroke="${color}" stroke-width="1.25">` +
        `<rect x="${(cx - 4.2).toFixed(1)}" y="${(cy - 4.2).toFixed(1)}" width="8.4" height="8.4" rx="1.6" fill="${color}" fill-opacity="0.18"/>` +
        `<line x1="${(cx - 6.4).toFixed(1)}" y1="${(cy - 1.8).toFixed(1)}" x2="${(cx - 4.2).toFixed(1)}" y2="${(cy - 1.8).toFixed(1)}"/>` +
        `<line x1="${(cx - 6.4).toFixed(1)}" y1="${(cy + 1.8).toFixed(1)}" x2="${(cx - 4.2).toFixed(1)}" y2="${(cy + 1.8).toFixed(1)}"/>` +
        `<line x1="${(cx + 4.2).toFixed(1)}" y1="${(cy - 1.8).toFixed(1)}" x2="${(cx + 6.4).toFixed(1)}" y2="${(cy - 1.8).toFixed(1)}"/>` +
        `<line x1="${(cx + 4.2).toFixed(1)}" y1="${(cy + 1.8).toFixed(1)}" x2="${(cx + 6.4).toFixed(1)}" y2="${(cy + 1.8).toFixed(1)}"/></g>`;
  }
}

/**
 * A white round emblem with a frozen snowflake, pinned on a node's corner for a `frozen` badge.
 */
export function emitFrozenEmblem(cx: number, cy: number, r: number, strokeWidth: number): string {
  return (
    `<rect class="a2f-emblem" x="${(cx - r).toFixed(1)}" y="${(cy - r).toFixed(1)}" width="${(r * 2).toFixed(1)}" height="${(r * 2).toFixed(1)}" rx="${r.toFixed(1)}" fill="#FFFFFF" stroke="#38BDF8" stroke-width="${strokeWidth}"/>` +
    emitMicroIcon('frozen', cx, cy, '#0284C7', r * 0.66)
  );
}
