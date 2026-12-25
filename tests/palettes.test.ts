import { describe, expect, it } from 'vitest';
import { GRAY_STEP, PALETTES, type PaletteName, type RoleStyle, getPalette, lightness, relativeLuminance, roleSolidFill } from '../src/compiler/palettes.js';

const contrast = (a: string, b: string) => {
  const [l1, l2] = [relativeLuminance(a), relativeLuminance(b)].sort((x, y) => y - x);
  return (l1 + 0.05) / (l2 + 0.05);
};

const CHROMATIC = ['primary', 'trainable', 'frozen', 'aux', 'accent', 'highlight', 'danger'] as const;
const CORE = ['primary', 'trainable', 'frozen', 'aux'] as const;

/** The custom colors `a2f init config` used to scaffold: four saturated mid tones of about equal lightness. */
const MID_TONES = { primary: '#3B7EC2', trainable: '#D95B5B', aux: '#549642', accent: '#E09236', frozen: '#7A5BA6' };

describe('solid fill', () => {
  for (const [name, p] of Object.entries(PALETTES)) {
    it(`${name}: solid shapes are a mid tone of their role that white labels read on`, () => {
      for (const role of CHROMATIC) {
        const rs = p.roles[role];
        const fill = roleSolidFill(rs);
        expect(contrast('#FFFFFF', fill), `${role} label`).toBeGreaterThanOrEqual(4.5);
        expect(contrast('#F1F5F9', fill), `${role} sublabel`).toBeGreaterThanOrEqual(4.5);
        expect(lightness(fill), `${role} lightness`).toBeLessThanOrEqual(56);
        // Never near-black, and never darker than the role's chips
        expect(lightness(fill), `${role} lightness`).toBeGreaterThanOrEqual(34.5);
        expect(lightness(fill), `${role} vs chip`).toBeGreaterThanOrEqual(lightness(rs.badgeFill) - 0.5);
        // A mid-tone chip color is kept, so solid shapes of different roles keep their grays apart
        if (lightness(rs.badgeFill) >= 35) expect(fill, role).toBe(rs.badgeFill);
      }
    });
  }

  it('lifts the near-black showlab frozen encoder to a mid slate', () => {
    const frozen = PALETTES.showlab.roles.frozen;
    expect(lightness(frozen.badgeFill)).toBeLessThan(32);
    expect(lightness(roleSolidFill(frozen))).toBeGreaterThanOrEqual(44);
  });

  it('keeps an explicit solid fill', () => {
    const rs: RoleStyle = { ...PALETTES.showlab.roles.primary, solidFill: '#123456' };
    expect(roleSolidFill(rs)).toBe('#123456');
  });
});

describe('custom palette colors', () => {
  for (const name of (Object.keys(PALETTES) as PaletteName[]).filter((n) => n !== 'focus')) {
    it(`${name}: custom role colors keep the palette's lightness ladder`, () => {
      const base = PALETTES[name];
      const p = getPalette(name, MID_TONES);
      for (const role of CORE) {
        const rs = p.roles[role];
        expect(rs.stroke, role).toBe(MID_TONES[role].toUpperCase());
        expect(Math.abs(lightness(rs.fill) - lightness(base.roles[role].fill)), `${role} fill`).toBeLessThanOrEqual(0.5);
        const end = (r: RoleStyle) => r.fillEnd ?? r.fill;
        expect(Math.abs(lightness(end(rs)) - lightness(end(base.roles[role]))), `${role} fill end`).toBeLessThanOrEqual(0.5);
      }
      for (let i = 0; i < CORE.length; i++) {
        for (let j = i + 1; j < CORE.length; j++) {
          const [a, b] = [p.roles[CORE[i]], p.roles[CORE[j]]];
          expect(Math.abs(lightness(a.fill) - lightness(b.fill)), `${CORE[i]}/${CORE[j]}`).toBeGreaterThanOrEqual(GRAY_STEP.fill);
        }
      }
    });

    it(`${name}: derived role text, chips and solid fills stay legible`, () => {
      const p = getPalette(name, MID_TONES);
      for (const role of Object.keys(MID_TONES) as Array<keyof typeof MID_TONES>) {
        const rs = p.roles[role];
        const end = rs.fillEnd ?? rs.fill;
        expect(contrast(rs.text, end), `${role} text`).toBeGreaterThanOrEqual(7);
        expect(contrast(rs.subtext, end), `${role} subtext`).toBeGreaterThanOrEqual(4.5);
        expect(contrast(rs.badgeText, rs.badgeFill), `${role} chip`).toBeGreaterThanOrEqual(4.5);
        expect(contrast('#FFFFFF', roleSolidFill(rs)), `${role} solid`).toBeGreaterThanOrEqual(4.5);
      }
    });
  }

  it('falls back to a fixed tint for a color lighter than the fill it replaces', () => {
    const p = getPalette('showlab', { primary: '#EEEEEE' });
    expect(p.roles.primary.fill).toMatch(/^#[0-9A-F]{6}$/);
    expect(lightness(p.roles.primary.fill)).toBeGreaterThan(lightness('#EEEEEE'));
  });
});
