/**
 * Font registry: every typeface the compiler measures with, renders with and exports.
 *
 * One table drives glyph measurement (text-measure.ts in Node, browser-text-measure.ts in the
 * browser), resvg's font files and the PDF renderer's @font-face rules (render/renderer.ts), the
 * watch workbench, the PPTX font mapping (extras/export_pptx.py) and the data charts of `a2f chart`
 * (extras/chart/chart_style.py). The Python side reads assets/fonts/fonts.json, which is this table
 * serialized by fontManifest(); tests/typography.test.ts fails when the two differ.
 *
 * Every file is a TrueType (glyf) font: Chrome embeds CFF-flavoured OpenType as Type 3 in PDFs.
 * This module is data only (no fs), so the browser bundle shares it unchanged.
 */

export const FONT_PROFILE_IDS = ['carlito', 'times', 'helvetica'] as const;
export type FontProfileId = (typeof FONT_PROFILE_IDS)[number];
export const DEFAULT_FONT_PROFILE: FontProfileId = 'carlito';

export interface FontFaceFile {
  file: string;
  weight: 400 | 700;
  style: 'normal' | 'italic';
}

export interface FontFamilyDef {
  /** CSS / SVG family name, as registered in the font's name table. */
  family: string;
  /** The family PowerPoint gets for runs in this face (ships with Office on Windows and macOS). */
  office: string;
  faces: FontFaceFile[];
  license: string;
}

export interface FontProfile {
  id: FontProfileId;
  label: string;
  /** Text face of every label. */
  body: FontFamilyDef;
  /** Generic family closing the font-family stack. */
  generic: 'serif' | 'sans-serif';
}

const fourFaces = (stem: string): FontFaceFile[] => [
  { file: `${stem}-Regular.ttf`, weight: 400, style: 'normal' },
  { file: `${stem}-Bold.ttf`, weight: 700, style: 'normal' },
  { file: `${stem}-Italic.ttf`, weight: 400, style: 'italic' },
  { file: `${stem}-BoldItalic.ttf`, weight: 700, style: 'italic' },
];

export const FONT_PROFILES: { readonly [K in FontProfileId]: FontProfile } = {
  carlito: {
    id: 'carlito',
    label: 'Carlito (Calibri metrics)',
    body: { family: 'Carlito', office: 'Calibri', faces: fourFaces('Carlito'), license: 'OFL-1.1' },
    generic: 'sans-serif',
  },
  times: {
    id: 'times',
    label: 'Liberation Serif (Times New Roman metrics)',
    body: { family: 'Liberation Serif', office: 'Times New Roman', faces: fourFaces('LiberationSerif'), license: 'OFL-1.1' },
    generic: 'serif',
  },
  helvetica: {
    id: 'helvetica',
    label: 'Liberation Sans (Arial / Helvetica metrics)',
    body: { family: 'Liberation Sans', office: 'Arial', faces: fourFaces('LiberationSans'), license: 'OFL-1.1' },
    generic: 'sans-serif',
  },
};

/**
 * Symbol fallback shared by every profile: a subset of DejaVu Sans (math operators, arrows,
 * letterlike symbols, combining marks; built by scripts/build-symbol-font.py). Characters the body
 * face lacks are drawn in it, measured with it, and named in the SVG explicitly.
 */
export const SYMBOL_FONT: FontFamilyDef = {
  family: 'A2F Symbols',
  office: 'Cambria Math',
  faces: [
    { file: 'A2FSymbols-Regular.ttf', weight: 400, style: 'normal' },
    { file: 'A2FSymbols-Bold.ttf', weight: 700, style: 'normal' },
  ],
  license: 'Bitstream-Vera AND LicenseRef-DejaVu-public-domain',
};

/** Monospace face of `code` primitives and the X-ray overlay. */
export const MONO_FONT: FontFamilyDef = {
  family: 'DejaVu Sans Mono',
  office: 'Consolas',
  faces: [{ file: 'DejaVuSansMono.ttf', weight: 400, style: 'normal' }],
  license: 'Bitstream-Vera AND LicenseRef-DejaVu-public-domain',
};

export function isFontProfileId(id: unknown): id is FontProfileId {
  return typeof id === 'string' && (FONT_PROFILE_IDS as readonly string[]).includes(id);
}

export function resolveFontProfile(id?: string | null): FontProfile {
  return FONT_PROFILES[isFontProfileId(id) ? id : DEFAULT_FONT_PROFILE];
}

function quoteFamily(family: string): string {
  return /^[A-Za-z]+$/.test(family) ? family : `'${family}'`;
}

/**
 * The SVG `font-family` value of a profile's labels: bundled families and a generic only, so no
 * renderer resolves a host font for a glyph the compiler did not measure.
 */
export function profileFamilyStack(id?: string | null): string {
  const p = resolveFontProfile(id);
  return `${quoteFamily(p.body.family)}, ${quoteFamily(SYMBOL_FONT.family)}, ${p.generic}`;
}

export const SYMBOL_FAMILY_STACK = `${quoteFamily(SYMBOL_FONT.family)}, sans-serif`;
export const MONO_FAMILY_STACK = `${quoteFamily(MONO_FONT.family)}, monospace`;

export interface FontFaceEntry extends FontFaceFile {
  family: string;
}

/**
 * Every face a figure in `profile` can use: the body family, the symbol fallback and the mono face.
 * Without a profile, the faces of every profile.
 */
export function fontFaces(profile?: string | null): FontFaceEntry[] {
  const families =
    profile === undefined || profile === null
      ? [...FONT_PROFILE_IDS.map((id) => FONT_PROFILES[id].body), SYMBOL_FONT, MONO_FONT]
      : [resolveFontProfile(profile).body, SYMBOL_FONT, MONO_FONT];
  return families.flatMap((fam) => fam.faces.map((f) => ({ ...f, family: fam.family })));
}

/** `@font-face` rules for `fontFaces(profile)`, each `src` given by `urlFor(file)`. */
export function fontFaceCss(urlFor: (file: string) => string, profile?: string | null): string {
  return fontFaces(profile)
    .map(
      (f) =>
        `@font-face { font-family: '${f.family}'; font-weight: ${f.weight}; font-style: ${f.style}; src: url('${urlFor(f.file)}') format('truetype'); }`,
    )
    .join('\n');
}

/** The registry as written to assets/fonts/fonts.json for the Python exporters. */
export function fontManifest(): unknown {
  const fam = (f: FontFamilyDef) => ({ family: f.family, office: f.office, license: f.license, faces: f.faces });
  return {
    default: DEFAULT_FONT_PROFILE,
    profiles: Object.fromEntries(
      FONT_PROFILE_IDS.map((id) => {
        const p = FONT_PROFILES[id];
        return [id, { label: p.label, generic: p.generic, stack: profileFamilyStack(id), body: fam(p.body) }];
      }),
    ),
    symbol: fam(SYMBOL_FONT),
    mono: fam(MONO_FONT),
  };
}
