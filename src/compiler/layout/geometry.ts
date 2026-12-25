/** Rounds to one decimal place, the precision every solved coordinate is stored at. */
export function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

/**
 * Two ink centres (or edges) at most this far apart are aligned. Layout lines up any pair farther
 * apart than this and within ALIGNMENT_BAND_PX, and the auditor reports a pair it left there
 * (`alignment_error`, at this tolerance in Agent2Figure's own units), so the two agree on what
 * counts as aligned.
 */
export const ALIGNMENT_TOLERANCE_PX = 1;

/** Centres farther apart than ALIGNMENT_TOLERANCE_PX but within this read as almost aligned. */
export const ALIGNMENT_BAND_PX = 12;

/** Layout px per printed mm: a 174 mm figure is 1305 px wide, and 8 pt is 21.2 px. */
export const PX_PER_MM = 7.5;
