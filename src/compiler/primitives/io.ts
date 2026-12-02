import type { PrimitiveDef } from './index.js';
import { emitTextBox, measureTextBox, textBoxAnchor, textBoxBandText } from './text-box.js';

/** Rounded text box for an input or output, optionally dashed. */
export const ioPrimitive: PrimitiveDef<'io'> = {
  kind: 'io',
  measure: measureTextBox,
  anchorRect: textBoxAnchor,
  bandText: textBoxBandText,
  emit: emitTextBox,
};
