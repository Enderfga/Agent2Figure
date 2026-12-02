# Agent2Figure project page

Source of the project page for *Agent2Figure: Evidence-Grounded Scientific Figure Generation via Geometry Compilation to Editable Vectors* (AAAI 2027).

```bash
npm ci
npm run dev      # http://localhost:4321/Agent2Figure/
npm run check && npm run build
```

Numbers and text live in `src/data/` (`paper.json`, `results.json`, `gallery.json`); change them there when the paper changes. Gallery images and SVGs are in `public/media/`, the animated method figure in `public/figures/anim/`. Pushing to the `page` branch builds and deploys the site with GitHub Pages.

The layout started from the ORBIA project page. Code: Apache-2.0 (`LICENSE`). Fonts: Mulish, Source Serif 4, Carlito and Liberation Serif/Sans under the SIL Open Font License; the Playground's symbol fallback (A2F Symbols, a DejaVu Sans subset) and DejaVu Sans Mono under the DejaVu font licence. The licence texts are in `public/fonts/` and `src/assets/`.
