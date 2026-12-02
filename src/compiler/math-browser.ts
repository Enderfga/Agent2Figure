/**
 * The TeX engine for the browser bundle: mathjax-full imported statically here, so the bundler puts
 * it in its own chunk, fetched only when browser-entry's loadMathEngine() runs. Node never imports
 * this module (text-measure.ts loads the same modules with require on first use).
 */

import { liteAdaptor } from 'mathjax-full/js/adaptors/liteAdaptor.js';
import { RegisterHTMLHandler } from 'mathjax-full/js/handlers/html.js';
import { TeX } from 'mathjax-full/js/input/tex.js';
import 'mathjax-full/js/input/tex/ams/AmsConfiguration.js';
import 'mathjax-full/js/input/tex/base/BaseConfiguration.js';
import 'mathjax-full/js/input/tex/boldsymbol/BoldsymbolConfiguration.js';
import 'mathjax-full/js/input/tex/color/ColorConfiguration.js';
import 'mathjax-full/js/input/tex/newcommand/NewcommandConfiguration.js';
import { mathjax } from 'mathjax-full/js/mathjax.js';
import { SVG } from 'mathjax-full/js/output/svg.js';
import { type MathEngine, createMathJaxEngine } from './math.js';

export function createBrowserMathEngine(): MathEngine {
  return createMathJaxEngine({ mathjax, TeX, SVG, liteAdaptor, RegisterHTMLHandler });
}
