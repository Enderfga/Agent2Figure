#!/usr/bin/env python3
"""chart_style.py — publication style presets for the data chart renderer (`a2f chart`, matplotlib).

Single source of truth for: the mandatory editable-SVG/PDF rcParams, the fixed house
palettes (pick one per figure — never invent ad-hoc hues), and the export helper.
Import this at the top of any plotting script:

    import sys; sys.path.insert(0, "extras/chart")
    from chart_style import apply_publication_style, PALETTES, DEFAULT_COLORS, save_fig
    apply_publication_style(font_size=16)        # call ONCE before creating figures
    ...
    save_fig(fig, "figures/fig2_comparison")     # writes .pdf (DELIVERABLE) + .svg (source) + .png (preview)
"""
import json
import os
import matplotlib.pyplot as plt
import matplotlib.font_manager as _fm

# ───────────────────────── house fonts ─────────────────────────
# Fonts come from the Agent2Figure font registry (assets/fonts/fonts.json, written from
# src/compiler/fonts.ts): the chart's text face is the same bundled TrueType family the schematic
# track uses for the same profile ("carlito" = Calibri metrics, "times" = Times New Roman metrics,
# "helvetica" = Arial/Helvetica metrics), so a chart and a figure on one page share their type.
# The bundled files are registered with matplotlib at runtime; nothing needs installing.
_FONT_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..', 'assets', 'fonts'))


def load_font_registry():
    """The font registry, or None when the bundled fonts are not next to this script."""
    try:
        with open(os.path.join(_FONT_DIR, 'fonts.json'), encoding='utf-8') as fh:
            return json.load(fh)
    except (OSError, ValueError):
        return None


def font_stack(font='carlito'):
    """(generic family, ordered family list) for a font profile id, bundled faces registered."""
    reg = load_font_registry()
    if not reg:
        return 'sans-serif', ['Carlito', 'Calibri', 'DejaVu Sans']
    prof = reg['profiles'].get(font) or reg['profiles'][reg['default']]
    for fam in (prof['body'], reg['symbol']):
        for face in fam['faces']:
            try:
                _fm.fontManager.addfont(os.path.join(_FONT_DIR, face['file']))
            except Exception:
                pass
    return prof['generic'], [prof['body']['family'], reg['symbol']['family'], 'DejaVu Sans']


SANS_STACK = font_stack('carlito')[1]

# ───────────────────────── fixed house palettes (pick ONE per figure) ─────────────────────────
# A. Semantic — when color carries meaning: hero method / positive / baseline / neutral.
SEMANTIC = {
    "hero":        "#0F4D92",  # deep blue — our/proposed method
    "hero_soft":   "#3775BA",
    "pos_1": "#DDF3DE", "pos_2": "#AADCA9", "pos_3": "#8BCF8B",   # improvement (light→dark)
    "base_1": "#F6CFCB", "base_2": "#E9A6A1", "base_strong": "#B64342",  # baseline/contrast
    "n_light": "#CFCECE", "n_mid": "#767676", "n_dark": "#4D4D4D", "n_black": "#272727",
    "teal": "#42949E", "violet": "#9A4D8E", "gold": "#FFD700",    # accents (sparingly)
}
DEFAULT_COLORS = ["#0F4D92", "#8BCF8B", "#B64342", "#42949E", "#9A4D8E", "#CFCECE"]

# B. NMI pastel — when several compared methods belong to 1–2 families; page reads as ONE figure.
NMI_PASTEL = {
    "baseline_dark": "#484878", "baseline_mid": "#7884B4", "baseline_soft": "#B4C0E4",
    "ours_tiny": "#E4E4F0", "ours_base": "#E4CCD8", "ours_large": "#F0C0CC",
    "delta_up": "#2E9E44", "delta_down": "#E53935",
}
NMI_PASTEL_ORDER = ["#484878", "#7884B4", "#B4C0E4", "#E4E4F0", "#E4CCD8", "#F0C0CC"]

# C. Austere — sober single-accent + greys (Song-Han-style restraint; conservative venues).
AUSTERE = {
    "accent": "#8E2434",   # deep maroon — the one trainable/proposed accent
    "accent_soft": "#B5566A",
    "grey_1": "#D9D9D9", "grey_2": "#A6A6A6", "grey_3": "#6E6E6E", "grey_4": "#3A3A3A",
    "delta_up": "#2E9E44", "delta_down": "#C0392B",
}
AUSTERE_ORDER = ["#8E2434", "#6E6E6E", "#A6A6A6", "#D9D9D9", "#3A3A3A"]

# D. Warm-diagram — the SVG schematic track's palette, mirrored here so charts paired with a
#    schematic on the same page stay coherent (coral=trainable, indigo=frozen, teal=aux).
WARM_DIAGRAM = {"trainable": "#d8623f", "frozen": "#3b4e8c", "aux": "#2c8c8c",
                "n_light": "#eef1f5", "n_mid": "#7a8593", "ink": "#26303a"}

# E. Show Lab — vibrant yet disciplined institutional palette (blue, coral, green, amber).
SHOWLAB = {"primary": "#3B7EC2", "trainable": "#D95B5B", "aux": "#549642", "accent": "#E09236",
           "n_light": "#eef1f5", "n_mid": "#7a8593", "ink": "#1f2933"}
SHOWLAB_ORDER = ["#3B7EC2", "#D95B5B", "#549642", "#E09236", "#7a8593"]

# Modality preset for fluorescence / microscopy overlays.
IMAGING  = {"bg": "#000000", "context": "#B8B8B8", "cyan": "#22D7E6", "magenta": "#FF2AD4"}

# Series order of the warm diagram palette (its roles in the schematic track's order).
FALLBACK_ORDERS = {"warm_diagram": ["#3B4E8C", "#D8623F", "#2C8C8C", "#8A4B8C", "#7B8794"]}

PALETTES = {"semantic": SEMANTIC, "nmi_pastel": NMI_PASTEL, "austere": AUSTERE,
            "warm_diagram": WARM_DIAGRAM, "showlab": SHOWLAB, "imaging": IMAGING}
ORDERS   = {"semantic": DEFAULT_COLORS, "nmi_pastel": NMI_PASTEL_ORDER, "austere": AUSTERE_ORDER,
            "showlab": SHOWLAB_ORDER}

# Series colours must stay apart in a grayscale print: any two of a palette's series colours differ
# in lightness (CIE L*, what a grayscale print keeps and what the SVG auditor measures) by at least
# the step the auditor asks of two lines (GRAY_STEP.outline in src/compiler/palettes.ts; filled
# shapes need only 4).
LIGHTNESS_SEPARATION = 7.5
_LIGHTNESS_RANGE = (17.0, 90.0)


def lightness(hex_color):
    """CIE L* (0 black to 100 white) of a colour: the lightness a grayscale print keeps."""
    h = hex_color.lstrip('#')
    if len(h) == 3:
        h = ''.join(ch * 2 for ch in h)

    def lin(v):
        s = v / 255
        return s / 12.92 if s <= 0.04045 else ((s + 0.055) / 1.055) ** 2.4

    r, g, b = (lin(int(h[i:i + 2], 16)) for i in (0, 2, 4))
    y = 0.2126 * r + 0.7152 * g + 0.0722 * b
    return 116 * y ** (1 / 3) - 16 if y > 216 / 24389 else 24389 / 27 * y


def _mix(hex_color, other, t):
    a = hex_color.lstrip('#')
    b = other.lstrip('#')
    if len(a) == 3:
        a = ''.join(ch * 2 for ch in a)
    ch = [round(int(a[i:i + 2], 16) * (1 - t) + int(b[i:i + 2], 16) * t) for i in (0, 2, 4)]
    return '#{:02X}{:02X}{:02X}'.format(*ch)


def shade_to_lightness(hex_color, target):
    """The colour mixed with white (to lighten) or black (to darken) until its lightness is `target`."""
    toward = 'FFFFFF' if target > lightness(hex_color) else '000000'
    lo, hi = 0.0, 1.0
    for _ in range(30):
        mid = (lo + hi) / 2
        if (lightness(_mix(hex_color, toward, mid)) < target) == (toward == 'FFFFFF'):
            lo = mid
        else:
            hi = mid
    return _mix(hex_color, toward, (lo + hi) / 2)


def laddered(colors, min_sep=LIGHTNESS_SEPARATION):
    """Keeps each colour's hue and moves its lightness only as far as needed so that every colour is
    at least `min_sep` L* from the ones before it (as many as the lightness range holds)."""
    out = []
    lo, hi = _LIGHTNESS_RANGE
    targets = [lo + 0.25 * k for k in range(int((hi - lo) / 0.25) + 1)]
    for c in colors:
        v = lightness(c)
        if all(abs(v - lightness(o)) >= min_sep for o in out):
            out.append(c)
            continue
        # Half a unit of margin: the shaded colour's 8-bit channels land within it of the target.
        free = [t for t in targets if all(abs(t - lightness(o)) >= min_sep + 0.5 for o in out)]
        out.append(shade_to_lightness(c, min(free, key=lambda t: (abs(t - v), t))) if free else c)
    return out


def resolve_chart_colors(palette_name="showlab", custom_palette=None):
    """Ordered series colours of a palette (customPalette / a2f.config.json colours first), laddered so
    neighbouring series stay apart in grayscale."""
    order = list(ORDERS.get(palette_name, FALLBACK_ORDERS.get(palette_name, DEFAULT_COLORS)))
    if isinstance(custom_palette, dict):
        custom_seq = [custom_palette[k] for k in ("trainable", "primary", "aux", "accent", "highlight") if custom_palette.get(k)]
        if custom_seq:
            order = custom_seq + [c for c in order if c not in custom_seq]
    return laddered(order)


def apply_publication_style(font_size=16, axes_linewidth=2.0, use_tex=False, font='carlito'):
    """Nature-style rcParams. Call ONCE before creating any figure.
    Presets: large bar panels -> (24, 3); compact -> (15, 2); dense journal page -> (8, 1).
    `font` is a font profile id of the registry (carlito | times | helvetica)."""
    # ── MANDATORY: editable SVG text (never 'path', which outlines glyphs) ──
    generic, stack = font_stack(font)
    plt.rcParams['font.family'] = generic
    plt.rcParams[f'font.{generic}'] = stack
    plt.rcParams['svg.fonttype'] = 'none'
    # ── MANDATORY: matplotlib's PDF default is fonttype 3, and Type 3 is forbidden by many
    # venues. Left unset, exported PDFs ship a disallowed bitmap font AND extract poorly.
    plt.rcParams['pdf.fonttype'] = 42
    plt.rcParams['ps.fonttype'] = 42
    # Math is set in Computer Modern, as TeX sets it and as the schematic track draws `$…$` (MathJax's
    # TeX font), so a symbol looks the same in every figure of the paper. Left alone, mathtext would
    # use DejaVu Sans, a third face.
    plt.rcParams['mathtext.fontset'] = 'cm'
    # ── minimalist axes ──
    plt.rcParams['font.size'] = font_size
    plt.rcParams['axes.spines.right'] = False
    plt.rcParams['axes.spines.top'] = False
    plt.rcParams['axes.linewidth'] = axes_linewidth
    plt.rcParams['legend.frameon'] = False
    if use_tex:
        plt.rcParams['text.usetex'] = True


def is_dark(hex_color, threshold=0.5):
    """True if a hex color is dark (use white text on it). Perceptual luminance."""
    h = hex_color.lstrip('#')
    r, g, b = (int(h[i:i+2], 16) / 255 for i in (0, 2, 4))
    return (0.299 * r + 0.587 * g + 0.114 * b) < threshold


def text_color_for(hex_color):
    return 'white' if is_dark(hex_color) else 'black'


def save_fig(fig, path_stem, png_dpi=300, pad=2):
    """PDF is THE deliverable (what \\includegraphics loads); SVG editable source; PNG preview only.

    Every final figure that ships into a paper should be vector PDF rather than a raster PNG.
    PNG exists only for human previews and vision-in-the-loop review gates.
    path_stem has no extension."""
    d = os.path.dirname(path_stem)
    if d:
        os.makedirs(d, exist_ok=True)
    try:
        fig.tight_layout(pad=pad)
    except Exception:
        pass
    # Saved at the figure size, so the page is the width the figure was made for (a tight crop would
    # print it narrower); tight_layout above keeps everything inside.
    fig.savefig(path_stem + ".pdf")                    # DELIVERABLE: vector PDF for the paper
    fig.savefig(path_stem + ".svg")                    # editable vector source
    fig.savefig(path_stem + ".png", dpi=png_dpi)       # preview raster (human/gate only)
    plt.close(fig)
    return path_stem + ".pdf"
