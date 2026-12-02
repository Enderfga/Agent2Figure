import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  applySpecVenueDefaults,
  compileFigureSpec,
  loadProjectThemeConfig,
  prepareSpecForWriteBack,
  readSvgPrintTarget,
  resolveFigureTheme,
  validateFigureSpec,
} from '../src/index.js';

const base = () => ({
  version: '1.0',
  meta: { claim: 'c' } as Record<string, unknown>,
  root: { id: 'r', kind: 'row', children: [{ id: 'a', kind: 'module', label: 'A' }, { id: 'b', kind: 'module', label: 'B' }] },
  edges: [{ from: 'a', to: 'b' }],
});

describe('resolveFigureTheme precedence', () => {
  it('uses --width-mm, then --venue, then the spec width, then the spec venue, then the config, then 174 mm', () => {
    const spec = { ...base(), meta: { claim: 'c', targetWidthMm: 150, venue: 'cvpr' } };
    expect(resolveFigureTheme(spec, { venue: 'icml' }, { widthMm: 100, venue: 'nature_1col' }).target).toMatchObject({ targetWidthMm: 100, minFontPt: 6, venue: 'nature_1col' });
    expect(resolveFigureTheme(spec, { venue: 'icml' }, { venue: 'nature_1col' }).target).toMatchObject({ targetWidthMm: 89, minFontPt: 6, venue: 'nature_1col' });
    expect(resolveFigureTheme(spec, { venue: 'icml' }).target).toMatchObject({ targetWidthMm: 150, venue: 'cvpr' });
    const venueOnly = { ...base(), meta: { claim: 'c', venue: 'neurips' } };
    expect(resolveFigureTheme(venueOnly, { targetWidthMm: 120 }).target).toMatchObject({ targetWidthMm: 140, venue: 'neurips' });
    expect(resolveFigureTheme(base(), { targetWidthMm: 120, venue: 'icml' }).target).toMatchObject({ targetWidthMm: 120, venue: 'icml' });
    expect(resolveFigureTheme(base(), { venue: 'icml' }).target).toMatchObject({ targetWidthMm: 171, minFontPt: 7, venue: 'icml' });
    expect(resolveFigureTheme(base()).target).toMatchObject({ targetWidthMm: 174, minFontPt: 7, widthSource: 'default' });
  });

  it("applies the config's customPalette only with the config's palette", () => {
    const theme = { palette: 'showlab' as const, customPalette: { primary: '#123456', trainable: '#654321' } };
    // 1. Nothing chooses another palette: the config's palette and its colours.
    const plain = resolveFigureTheme(base(), theme).spec.meta as Record<string, unknown>;
    expect(plain.palette).toBe('showlab');
    expect(plain.customPalette).toEqual({ primary: '#123456', trainable: '#654321' });
    // 2. The spec or the command line picks another palette: the config's colours stay out.
    const specPal = { ...base(), meta: { claim: 'c', palette: 'warm_diagram' } };
    const fromSpec = resolveFigureTheme(specPal, theme).spec.meta as Record<string, unknown>;
    expect(fromSpec.palette).toBe('warm_diagram');
    expect(fromSpec.customPalette).toBeUndefined();
    const fromCli = resolveFigureTheme(base(), theme, { palette: 'semantic' }).spec.meta as Record<string, unknown>;
    expect(fromCli.palette).toBe('semantic');
    expect(fromCli.customPalette).toBeUndefined();
    // ... and the spec's own overrides still apply to the palette it chose.
    const own = { ...base(), meta: { claim: 'c', palette: 'warm_diagram', customPalette: { aux: '#00AA00' } } };
    expect((resolveFigureTheme(own, theme).spec.meta as Record<string, unknown>).customPalette).toEqual({ aux: '#00AA00' });
    // 3. The spec names the config's palette: the config's colours, the spec's winning key by key.
    const same = { ...base(), meta: { claim: 'c', palette: 'showlab', customPalette: { trainable: '#AA0000' } } };
    expect((resolveFigureTheme(same, theme).spec.meta as Record<string, unknown>).customPalette).toEqual({ primary: '#123456', trainable: '#AA0000' });
    // A config without a palette tints the default palette only.
    expect((resolveFigureTheme(base(), { customPalette: { aux: '#00AA00' } }).spec.meta as Record<string, unknown>).customPalette).toEqual({ aux: '#00AA00' });
    expect((resolveFigureTheme(specPal, { customPalette: { aux: '#00AA00' } }).spec.meta as Record<string, unknown>).customPalette).toBeUndefined();
  });

  it('lets the command-line venue set the minimum font over the spec, and an explicit spec minimum beat the spec venue', () => {
    const spec = { ...base(), meta: { claim: 'c', venue: 'nature_1col' }, constraints: { minFontPt: 8 } };
    expect(resolveFigureTheme(spec).target.minFontPt).toBe(8);
    expect(resolveFigureTheme(spec, null, { venue: 'slides_16_9' }).target.minFontPt).toBe(10);
    expect(resolveFigureTheme(base(), { minFontPt: 9, venue: 'nature_1col' }).target.minFontPt).toBe(9);
  });

  it('writes the resolved values into the spec so validation defaults cannot mask them', () => {
    const resolved = resolveFigureTheme(base(), { venue: 'nature_1col', palette: 'showlab', density: 'compact' });
    const v = validateFigureSpec(resolved.spec);
    expect(v.spec?.meta).toMatchObject({ targetWidthMm: 89, venue: 'nature_1col', palette: 'showlab', density: 'compact' });
    expect(v.spec?.constraints?.minFontPt).toBe(6);
    // Nothing to resolve: the spec is left without explicit width or constraints.
    expect(resolveFigureTheme(base()).spec).toEqual(base());
  });

  it('warns when an explicit width contradicts the venue, but not for an explicit command-line width', () => {
    const spec = { ...base(), meta: { claim: 'c', targetWidthMm: 174, venue: 'nature_1col' } };
    expect(resolveFigureTheme(spec).warnings.join()).toMatch(/174 mm .*differs from the nature_1col width \(89 mm\)/);
    expect(resolveFigureTheme(spec, null, { venue: 'nature_1col', widthMm: 120 }).warnings).toEqual([]);
    expect(resolveFigureTheme(spec, null, { venue: 'nature_1col' }).warnings).toEqual([]);
  });
});

describe('library and browser path', () => {
  it('compileFigureSpec honours a spec venue without an explicit width', () => {
    const plain = compileFigureSpec(base());
    const venue = compileFigureSpec({ ...base(), meta: { claim: 'c', venue: 'nature_1col' } });
    expect(plain.ok && venue.ok).toBe(true);
    if (!plain.ok || !venue.ok) return;
    expect(plain.spec.meta.targetWidthMm).toBe(174);
    expect(venue.spec.meta.targetWidthMm).toBe(89);
    expect(venue.spec.constraints?.minFontPt).toBe(6);
    expect(readSvgPrintTarget(venue.svg)).toMatchObject({ targetWidthMm: 89, minFontPt: 6, venue: 'nature_1col' });
  });

  it('applySpecVenueDefaults leaves explicit values and non-objects alone', () => {
    const explicit = { ...base(), meta: { claim: 'c', venue: 'nature_1col', targetWidthMm: 120 }, constraints: { minFontPt: 8 } };
    expect(applySpecVenueDefaults(explicit)).toBe(explicit);
    expect(applySpecVenueDefaults(null)).toBe(null);
    expect(applySpecVenueDefaults(base())).toEqual(base());
  });
});

describe('patched spec write-back', () => {
  it('drops defaults validation filled in, keeps what the file or the patch set', () => {
    const original = base();
    const v = validateFigureSpec(original);
    const patch = { ops: [{ op: 'update_meta', patch: { density: 'balanced' } }] };
    const out = prepareSpecForWriteBack(v.spec!, original, patch);
    expect(out.spec.meta).toEqual({ claim: 'c', density: 'balanced' });
    expect(out.spec.constraints).toBeUndefined();
    expect(out.notes).toEqual([]);
  });

  it('drops an explicit width when the patch changes the venue', () => {
    const original = { ...base(), meta: { claim: 'c', targetWidthMm: 174 } };
    const v = validateFigureSpec({ ...original, meta: { ...original.meta, venue: 'neurips' } });
    const out = prepareSpecForWriteBack(v.spec!, original, { ops: [{ op: 'update_meta', patch: { venue: 'neurips' } }] });
    expect(out.spec.meta).toEqual({ claim: 'c', venue: 'neurips' });
    expect(out.notes[0]).toMatch(/removed meta.targetWidthMm \(174 mm\)/);
  });
});

describe('SVG print target and theme config files', () => {
  it('reads widths from the data attribute, a physical root width, or the metadata', () => {
    expect(readSvgPrintTarget('<svg data-a2f-target-width-mm="89" width="89mm">')).toMatchObject({ widthMm: 89, targetWidthMm: 89, source: 'SVG root width' });
    // A figure narrower than its target prints at its root width; the target is reported beside it.
    expect(readSvgPrintTarget('<svg data-a2f-target-width-mm="174" width="46mm">')).toMatchObject({ widthMm: 46, targetWidthMm: 174, source: 'SVG root width' });
    expect(readSvgPrintTarget('<svg data-a2f-target-width-mm="120" width="800">')).toMatchObject({ widthMm: 120, targetWidthMm: 120, source: 'SVG data-a2f-target-width-mm' });
    expect(readSvgPrintTarget('<svg width="72pt" height="10pt">').widthMm).toBeCloseTo(25.4, 1);
    expect(readSvgPrintTarget('<svg width="2in">').widthMm).toBeCloseTo(50.8, 1);
    expect(readSvgPrintTarget('<svg width="400" height="100"></svg>')).toEqual({});
  });

  it('throws on an invalid a2f.config.json instead of ignoring it', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'a2f-theme-'));
    try {
      fs.writeFileSync(path.join(dir, 'a2f.config.json'), '{bad');
      expect(() => loadProjectThemeConfig(dir)).toThrow(/Invalid JSON/);
      fs.writeFileSync(path.join(dir, 'a2f.config.json'), JSON.stringify({ venue: 'iclr' }));
      expect(() => loadProjectThemeConfig(dir)).toThrow(/unknown venue "iclr"/);
      fs.writeFileSync(path.join(dir, 'a2f.config.json'), JSON.stringify({ venue: 'cvpr' }));
      expect(loadProjectThemeConfig(path.join(dir))?.config.venue).toBe('cvpr');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
