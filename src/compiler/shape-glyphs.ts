import type opentype from 'opentype.js';

/**
 * Longest piece of text opentype.js shapes in one call. Its feature lookup takes time quadratic in
 * the length of a run without spaces (a 60 000-character word takes a minute), so longer text is
 * shaped in pieces cut at spaces, and every SHAPE_CHUNK characters inside a longer word.
 */
const SHAPE_CHUNK = 128;

/** The glyphs of `text`, shaped whole when it is short and piece by piece otherwise. */
export function shapeGlyphs(font: opentype.Font, text: string): opentype.Glyph[] {
  if (text.length <= SHAPE_CHUNK) return font.stringToGlyphs(text);
  const out: opentype.Glyph[] = [];
  let chunk = '';
  const flush = () => {
    if (chunk) for (const g of font.stringToGlyphs(chunk)) out.push(g);
    chunk = '';
  };
  for (const piece of text.match(/\S{1,128}|\s{1,128}/gu) ?? []) {
    if (chunk.length + piece.length > SHAPE_CHUNK) flush();
    chunk += piece;
  }
  flush();
  return out;
}
