// Types of the browser compiler bundle (Agent2Figure `npm run build:browser`, dist-browser/), for the
// exports this page uses. The bundle loads its TeX engine from ./chunks/ on demand.

export type FontProfileId = 'carlito' | 'times' | 'helvetica';

export interface BrowserCompileOptions {
  xray?: boolean;
  hideL3?: boolean;
  grayscale?: boolean;
}

export interface BrowserValidation {
  valid: boolean;
  /** One line per error: `path [node]: message; hint`. */
  errors: string[];
  warnings: string[];
  stats: { totalNodes: number; leafNodes: number; containers: number; edges: number };
}

export interface BrowserCompileResult {
  ok: true;
  /** Canvas in px (the SVG viewBox); the SVG root itself is sized in mm for print. */
  layout: { width: number; height: number; print: { widthMm: number; targetWidthMm: number; minFontPt: number; printScale: number } };
  svg: string;
  coldSvg: string;
  graySvg: string;
  /** Alternative text with math as `$…$` TeX. */
  altText: string;
  validation: BrowserValidation;
  routing: Array<{ edgeId: string; severity: 'hard' | 'soft'; code: string; message: string }>;
}

export interface BrowserCompileError {
  ok: false;
  validation: BrowserValidation;
}

/** Compiles with whatever fonts and TeX engine are loaded (see loadBrowserFonts, loadMathEngine). */
export function compileFigureSpec(rawSpec: unknown, opts?: BrowserCompileOptions): BrowserCompileResult | BrowserCompileError;
/** Loads the faces of the spec's `meta.font` profile from `fontBaseUrl` and, if the figure has math, the TeX engine, then compiles. */
export function compileFigureSpecAsync(
  rawSpec: unknown,
  opts: BrowserCompileOptions & { fontBaseUrl: string },
): Promise<BrowserCompileResult | BrowserCompileError>;
/** Fetches every face a profile uses (body family, symbol fallback, mono); every profile without one. False if a file failed. */
export function loadBrowserFonts(baseUrl: string, profile?: string | null): Promise<boolean>;
export function loadBrowserCarlitoFonts(baseUrl: string): Promise<boolean>;
export function loadMathEngine(): Promise<void>;
export function specNeedsMath(rawSpec: unknown): boolean;

export interface FontFaceEntry {
  family: string;
  file: string;
  weight: 400 | 700;
  style: 'normal' | 'italic';
}
export const FONT_PROFILE_IDS: readonly FontProfileId[];
export const FONT_PROFILES: {
  readonly [K in FontProfileId]: {
    id: K;
    label: string;
    body: { family: string; office: string; license: string; faces: Array<Omit<FontFaceEntry, 'family'>> };
    generic: 'serif' | 'sans-serif';
  };
};
/** Every face a figure in `profile` can use; every profile's faces without one. */
export function fontFaces(profile?: string | null): FontFaceEntry[];
/** `@font-face` rules for fontFaces(profile), each `src` given by `urlFor(file)`. */
export function fontFaceCss(urlFor: (file: string) => string, profile?: string | null): string;

export const PALETTES: Record<string, { name: string; description: string }>;
