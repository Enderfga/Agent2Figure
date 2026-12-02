import type { PrimitiveDef } from './index.js';
import { emitTextBox, measureTextBox, textBoxAnchor, textBoxBandText } from './text-box.js';

/** Rounded text box for a model component; `hero`/`solid` emphasis, accent bar, extra lines, icon, badge. */
export const modulePrimitive: PrimitiveDef<'module'> = {
  kind: 'module',
  measure: measureTextBox,
  anchorRect: textBoxAnchor,
  bandText: textBoxBandText,
  emit: emitTextBox,
};
