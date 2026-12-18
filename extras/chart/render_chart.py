#!/usr/bin/env python3
"""render_chart.py — Declarative publication-grade data chart renderer (a2f chart).

Reads a ChartSpec JSON (single chart OR multi-panel Nature-style composite) and produces
camera-ready vector PDF + editable SVG + 300dpi PNG using Agent2Figure's shared palettes
(showlab | semantic | warm_diagram | nmi_pastel | austere) and Carlito/Calibri typography.

Usage:
    python3 extras/chart/render_chart.py chart.json --out-dir out/chart [--trim]
"""
import argparse
import json
import subprocess
import sys
from pathlib import Path

import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
from matplotlib.ticker import MaxNLocator
import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
import chart_style as cs


LEGEND_ABOVE_GAP_PT = 3.0  # between a legend above the plot and the title above it


def _legend(ax, spec: dict, n_entries: int, default_loc: str, fontsize: float, default_ncol: int = 1, **kw):
    """A legend at the spec's legendLoc, else at `default_loc`.

    "above" (the default of grouped and stacked bars, whose bars fill the plot) puts it over the
    plot area, right-aligned in one row, clear of the data and the gridlines; the title moves above
    it when they would meet (see _clear_legends). A legend inside the plot gets an opaque white
    box with no border, so the gridlines behind it do not run through its entries.
    """
    loc = spec.get("legendLoc") or default_loc
    if loc == "above":
        ncol = int(spec.get("legendNcol", n_entries))
        leg = ax.legend(frameon=False, loc="lower right", bbox_to_anchor=(1.0, 1.0), ncol=ncol, fontsize=fontsize,
                        borderaxespad=0.3, **kw)
        leg.a2f_above = True
        return leg
    return ax.legend(frameon=True, facecolor="white", edgecolor="none", framealpha=1.0, fancybox=False, loc=loc,
                     ncol=int(spec.get("legendNcol", default_ncol)), fontsize=fontsize, **kw)


def _draw_panel(ax, spec: dict, cycle: list[str]):
    chart_type = spec.get("type", "bar")

    if chart_type == "bar":
        labels = spec["labels"]
        values = spec["values"]
        errors = spec.get("errors")
        highlight = set(spec.get("highlightIndices", [len(values) - 1]))
        x = np.arange(len(labels))
        colors = [cycle[0] if i in highlight else "#C6D0DC" for i in range(len(values))]
        bars = ax.bar(x, values, yerr=errors, capsize=2.8, color=colors, edgecolor="#1F2933", linewidth=0.7, width=0.58)
        ax.set_xticks(x)
        ax.set_xticklabels(labels)
        if spec.get("directLabels", True):
            for i, (b, v) in enumerate(zip(bars, values)):
                ax.text(
                    b.get_x() + b.get_width() / 2,
                    b.get_height() + (errors[i] if errors else 0) + (ax.get_ylim()[1] - ax.get_ylim()[0]) * 0.015,
                    f"{v:.1f}" if isinstance(v, float) else str(v),
                    ha="center",
                    va="bottom",
                    fontsize=7.5,
                    fontweight="bold" if i in highlight else "normal",
                    color="#1F2933",
                )

    elif chart_type == "grouped_bar":
        groups = spec["groups"]
        series = spec["series"]
        x = np.arange(len(groups))
        n = len(series)
        bw = min(0.76 / max(1, n), 0.28)
        for idx, s in enumerate(series):
            offset = (idx - (n - 1) / 2) * bw
            col = s.get("color", cycle[idx % len(cycle)])
            ax.bar(
                x + offset,
                s["values"],
                width=bw * 0.9,
                yerr=s.get("errors"),
                capsize=2.2,
                label=s["name"],
                color=col,
                edgecolor="#1F2933",
                linewidth=0.6,
            )
        ax.set_xticks(x)
        ax.set_xticklabels(groups)
        _legend(ax, spec, n, "above", 7.3, default_ncol=min(n, 3), handlelength=1.1, columnspacing=0.8)

    elif chart_type == "line":
        x_vals = spec["x"]
        series = spec["series"]
        markers = ["o", "s", "^", "D", "v", "P"]
        for idx, s in enumerate(series):
            col = s.get("color", cycle[idx % len(cycle)])
            ls = s.get("linestyle", "-" if idx == 0 else "--")
            lw = 2.1 if idx == 0 else 1.4
            ax.plot(
                x_vals,
                s["values"],
                label=s["name"],
                color=col,
                linestyle=ls,
                linewidth=lw,
                marker=markers[idx % len(markers)],
                markersize=4.6 if idx == 0 else 3.8,
                markeredgecolor="#FFFFFF",
                markeredgewidth=0.6,
            )
            if "std" in s:
                y = np.asarray(s["values"], dtype=float)
                sd = np.asarray(s["std"], dtype=float)
                ax.fill_between(x_vals, y - sd, y + sd, color=col, alpha=0.16, linewidth=0)
        if spec.get("xticks"):
            ax.set_xticks(spec["xticks"])
        if spec.get("xticklabels"):
            ax.set_xticklabels(spec["xticklabels"])
        _legend(ax, spec, len(series), "lower right", 7.6)

    elif chart_type == "ablation":
        labels = spec["labels"]
        values = spec["values"]
        base_hex = spec.get("color", cycle[0])
        x = np.arange(len(labels))
        alphas = np.linspace(0.32, 1.0, len(values))
        for i, (v, a) in enumerate(zip(values, alphas)):
            ax.bar(x[i], v, color=base_hex, alpha=float(a), edgecolor="#1F2933", linewidth=0.7, width=0.56)
            ax.text(
                x[i],
                v + max(values) * 0.02,
                f"{v:.1f}" if isinstance(v, float) else str(v),
                ha="center",
                va="bottom",
                fontsize=7.6,
                fontweight="bold" if i == len(values) - 1 else "normal",
            )
        ax.set_xticks(x)
        ax.set_xticklabels(labels)

    elif chart_type == "horizontal_bar":
        labels = spec["labels"]
        values = spec["values"]
        errors = spec.get("errors")
        highlight = set(spec.get("highlightIndices", [len(values) - 1]))
        y = np.arange(len(labels))
        colors = [cycle[0] if i in highlight else "#C6D0DC" for i in range(len(values))]
        bars = ax.barh(y, values, xerr=errors, capsize=2.6, color=colors, edgecolor="#1F2933", linewidth=0.7, height=0.58)
        ax.set_yticks(y)
        ax.set_yticklabels(labels)
        ax.invert_yaxis()
        if spec.get("directLabels", True):
            for i, (b, v) in enumerate(zip(bars, values)):
                ax.text(
                    b.get_width() + (errors[i] if errors else 0) + max(values) * 0.018,
                    b.get_y() + b.get_height() / 2,
                    f"{v:.1f}" if isinstance(v, float) else str(v),
                    va="center", ha="left", fontsize=7.5,
                    fontweight="bold" if i in highlight else "normal",
                )

    elif chart_type == "stacked_bar":
        groups = spec["groups"]
        series = spec["series"]
        x = np.arange(len(groups))
        bottom = np.zeros(len(groups), dtype=float)
        for idx, s in enumerate(series):
            vals = np.asarray(s["values"], dtype=float)
            col = s.get("color", cycle[idx % len(cycle)])
            ax.bar(x, vals, bottom=bottom, width=0.56, label=s["name"], color=col, edgecolor="#1F2933", linewidth=0.6)
            bottom += vals
        ax.set_xticks(x)
        ax.set_xticklabels(groups)
        _legend(ax, spec, len(series), "above", 7.4, default_ncol=min(len(series), 3))

    elif chart_type == "heatmap":
        data = np.asarray(spec["values"], dtype=float)
        cmap = spec.get("cmap", "YlGnBu")
        im = ax.imshow(data, cmap=cmap, aspect="auto")
        if spec.get("xlabels"):
            ax.set_xticks(np.arange(len(spec["xlabels"])))
            ax.set_xticklabels(spec["xlabels"])
        if spec.get("ylabels"):
            ax.set_yticks(np.arange(len(spec["ylabels"])))
            ax.set_yticklabels(spec["ylabels"])
        if spec.get("annotate", True):
            vmax = float(np.nanmax(data)) if data.size else 1.0
            vmin = float(np.nanmin(data)) if data.size else 0.0
            mid = (vmax + vmin) / 2.0
            for r in range(data.shape[0]):
                for c in range(data.shape[1]):
                    v = data[r, c]
                    ax.text(c, r, f"{v:.1f}", ha="center", va="center", fontsize=7.2,
                            color="white" if v > mid else "#1F2933", fontweight="bold")
        plt.colorbar(im, ax=ax, fraction=0.046, pad=0.04)

    elif chart_type == "scaling_law":
        x_vals = np.asarray(spec["x"], dtype=float)
        series = spec["series"]
        for idx, s in enumerate(series):
            col = s.get("color", cycle[idx % len(cycle)])
            ax.loglog(x_vals, s["values"], marker="o", markersize=4.4, linewidth=2.0 if idx == 0 else 1.4,
                      linestyle="-" if idx == 0 else "--", color=col, label=s["name"])
        _legend(ax, spec, len(series), "lower left", 7.5)

    elif chart_type == "scatter_pareto":
        points = spec["points"]
        for pt in points:
            is_hero = bool(pt.get("hero"))
            col = pt.get("color", cycle[0] if is_hero else "#7B8794")
            ax.scatter(
                pt["x"],
                pt["y"],
                s=95 if is_hero else 48,
                marker="*" if is_hero else "o",
                color=col,
                edgecolor="#1F2933",
                linewidth=0.7,
                zorder=5 if is_hero else 3,
            )
            dx, dy = pt.get("offset", [4, 4])
            ax.annotate(
                pt["name"],
                (pt["x"], pt["y"]),
                xytext=(dx, dy),
                textcoords="offset points",
                fontsize=7.6,
                fontweight="bold" if is_hero else "normal",
                color="#1F2933" if is_hero else "#4A5568",
            )

    else:
        raise ValueError(f"Unsupported chart type: {chart_type}")

    title = None
    if spec.get("title"):
        title = ax.set_title(spec["title"], fontweight="bold", fontsize=9.2, pad=8, loc="left")
    if spec.get("xlabel"):
        ax.set_xlabel(spec["xlabel"], fontsize=8.4)
    if spec.get("ylabel"):
        ax.set_ylabel(spec["ylabel"], fontsize=8.4)
    if spec.get("ylim"):
        ax.set_ylim(spec["ylim"][0], spec["ylim"][1])
    if spec.get("xlim"):
        ax.set_xlim(spec["xlim"][0], spec["xlim"][1])
    # Ticks on the value axis step by 1, 2 or 5 times a power of ten (never 2.5 or an odd data
    # value), so tick labels read as round numbers.
    value_axis = {"horizontal_bar": ax.xaxis, "heatmap": None, "scaling_law": None}.get(chart_type, ax.yaxis)
    if value_axis is not None and value_axis.get_scale() == "linear":
        value_axis.set_major_locator(MaxNLocator(nbins="auto", steps=[1, 2, 5, 10]))
    if spec.get("baseline") is not None:
        bl = spec["baseline"]
        ax.axhline(bl["value"], color="#6E6E6E", linestyle=":", linewidth=1.1)
        if bl.get("label"):
            align = bl.get("align", "left")
            x0, x1 = ax.get_xlim()
            pad_x = (x1 - x0) * 0.035
            x_pos = (x0 + pad_x) if align == "left" else (x1 - pad_x)
            ha = "left" if align == "left" else "right"
            ax.text(
                x_pos,
                bl["value"] + (ax.get_ylim()[1] - ax.get_ylim()[0]) * 0.025,
                f" {bl['label']} ",
                va="bottom",
                ha=ha,
                fontsize=7.3,
                color="#52606D",
                bbox=dict(facecolor="white", edgecolor="none", pad=1.0, alpha=0.88),
            )

    ax.spines["top"].set_visible(False)
    ax.spines["right"].set_visible(False)
    ax.yaxis.grid(True, linestyle="--", alpha=0.32, linewidth=0.55)
    ax.set_axisbelow(True)
    ax.tick_params(labelsize=7.8)
    return title



TITLE_FLOOR_PT = 8.0  # titles shrink at most to this (above the 7.8 pt tick labels), then wrap
TAG_FONT_PT = 10.5
TAG_GAP_PT = 4.0
TITLE_CLEAR_PT = 6.0  # a panel title ends this far before the next panel's tag (or the page edge)


def _overflows(title, renderer, right_px: float) -> bool:
    return title.get_window_extent(renderer).x1 > right_px + 0.5


def _wrap_title(title, renderer, right_px: float) -> None:
    """Wraps a title at word boundaries so every line ends before right_px.

    Uses as few lines as possible; a two-line title is split where the lines are most even, so a
    short tail such as '(↑)' does not sit alone on the second line.
    """
    text = title.get_text()
    words = text.split(" ")
    avail = right_px - title.get_window_extent(renderer).x0

    def width(s: str) -> float:
        title.set_text(s)
        return title.get_window_extent(renderer).width

    lines, cur = [], ""
    for w in words:
        cand = f"{cur} {w}".strip()
        if cur and width(cand) > avail:
            lines.append(cur)
            cur = w
        else:
            cur = cand
    lines.append(cur)
    if len(lines) == 2:
        best = None
        for i in range(1, len(words)):
            first, second = " ".join(words[:i]), " ".join(words[i:])
            wide = max(width(first), width(second))
            if wide <= avail and (best is None or wide < best[0]):
                best = (wide, f"{first}\n{second}")
        if best:
            title.set_text(best[1])
            return
    title.set_text("\n".join(lines))


def _fit_titles(entries, renderer, warnings: list) -> bool:
    """Fits left-aligned titles before their right bound: (title, right edge px, name) per panel.

    All titles keep one size: they shrink together, down to TITLE_FLOOR_PT; a title that still does
    not fit is wrapped onto two lines. Returns True when anything changed (re-run the layout).
    """
    entries = [(t, right, name) for t, right, name in entries if t is not None and t.get_text()]
    if not entries:
        return False
    start = entries[0][0].get_fontsize()
    size = start
    changed = False
    while size > TITLE_FLOOR_PT and any(_overflows(t, renderer, r) for t, r, _ in entries if "\n" not in t.get_text()):
        size = max(TITLE_FLOOR_PT, round(size - 0.2, 2))
        for t, _, _ in entries:
            t.set_fontsize(size)
        changed = True
    if size < start:
        warnings.append(f"titles were reduced from {start:.1f} pt to {size:.1f} pt to fit their width")
    for t, right, name in entries:
        if "\n" not in t.get_text() and " " in t.get_text() and _overflows(t, renderer, right):
            _wrap_title(t, renderer, right)
            warnings.append(f"{name} title was wrapped to fit its width")
            changed = True
    return changed


def _clear_legends(entries, renderer) -> bool:
    """Lifts each title that its plot's legend-above would overlap, so the title sits over the legend.

    `entries` are (axes, title) pairs. Returns True when a title moved (re-run the layout).
    """
    changed = False
    for ax, title in entries:
        leg = ax.get_legend()
        if leg is None or not getattr(leg, "a2f_above", False) or title is None or not title.get_text():
            continue
        lb = leg.get_window_extent(renderer)
        tb = title.get_window_extent(renderer)
        if not (tb.x0 < lb.x1 and tb.x1 > lb.x0 and tb.y0 < lb.y1 and tb.y1 > lb.y0):
            continue
        pt = ax.figure.dpi / 72.0
        pad = (lb.y1 - ax.get_window_extent(renderer).y1) / pt + LEGEND_ABOVE_GAP_PT
        ax.set_title(title.get_text(), loc="left", fontweight="bold", fontsize=title.get_fontsize(), pad=pad)
        changed = True
    return changed


def _first_baseline(title, renderer) -> float:
    """Display y of the first line's baseline (matplotlib anchors a multi-line title at its last line)."""
    anchor_y = title.get_transform().transform(title.get_position())[1]
    text = title.get_text()
    if "\n" not in text:
        return anchor_y
    full = title.get_window_extent(renderer)
    title.set_text(text.split("\n")[0])
    single = title.get_window_extent(renderer)
    title.set_text(text)
    return full.y1 - (single.y1 - anchor_y)


def _panel_left_ink(ax, renderer) -> float:
    """Display x where a panel's ink starts (y tick labels and y label included): where its tag sits."""
    left = ax.get_window_extent(renderer).x0
    y_ink = ax.yaxis.get_tightbbox(renderer)
    if y_ink is not None:
        left = min(left, y_ink.x0)
    return left


def _title_right_bounds(fig, axes, renderer) -> list[float]:
    """The display x each panel's title may run to.

    A title starts over its plot and may run past the plot's right edge into the space beside it,
    up to TITLE_CLEAR_PT before the next panel's tag in the same row, or before the page edge for
    the last panel of a row. Keeping titles inside their own axes made a long title on a narrow
    panel shrink every title and then wrap, which put the titles of one row on different lines.
    """
    pt = fig.dpi / 72.0
    page_right = fig.bbox.x1 - TITLE_CLEAR_PT * pt
    cells = []
    for ax in axes:
        ss = ax.get_subplotspec()
        cells.append((ss.rowspan.start, ss.colspan.start) if ss is not None else (0, 0))
    bounds = []
    for i, (row, col) in enumerate(cells):
        right = page_right
        nexts = [j for j, (r, c) in enumerate(cells) if r == row and c > col]
        if nexts:
            j = min(nexts, key=lambda k: cells[k][1])
            right = _panel_left_ink(axes[j], renderer) - TITLE_CLEAR_PT * pt
        bounds.append(right)
    return bounds


def _layout_composite(fig, axes, titles: list, tags: list, warnings: list) -> None:
    """Fits panel titles beside each other and puts the panel tags on one shared baseline.

    Each title may use the width up to the next panel's tag (see _title_right_bounds). The tags
    share the first baseline of the highest title, so they line up in a row even when one title
    wraps. Each tag sits at the left edge of its panel's ink (y tick labels and y label included),
    so tags line up the same way in every panel whatever the width ratios, and never touch a title.
    """
    for _ in range(4):
        fig.tight_layout(w_pad=2.2, h_pad=1.8)
        fig.canvas.draw()
        renderer = fig.canvas.get_renderer()
        bounds = _title_right_bounds(fig, axes, renderer)
        entries = [(t, right, f"panel {tag}") for t, right, tag in zip(titles, bounds, tags)]
        fitted = _fit_titles(entries, renderer, warnings)
        lifted = _clear_legends(list(zip(axes, titles)), renderer)
        if not (fitted or lifted):
            break
    fig.canvas.draw()
    renderer = fig.canvas.get_renderer()
    pt = fig.dpi / 72.0
    inv = fig.transFigure.inverted()
    baselines = []
    for ax, title in zip(axes, titles):
        if title is not None and title.get_text():
            baselines.append(_first_baseline(title, renderer))
        else:
            baselines.append(ax.get_window_extent(renderer).y1 + 8 * pt)
    shared = max(baselines)
    bounds = _title_right_bounds(fig, axes, renderer)
    for ax, title, tag, right in zip(axes, titles, tags, bounds):
        box = ax.get_window_extent(renderer)
        left = _panel_left_ink(ax, renderer)
        label = fig.text(*inv.transform((left, shared)), tag, fontsize=TAG_FONT_PT, fontweight="bold",
                         color="#1F2933", ha="left", va="baseline")
        lb = label.get_window_extent(renderer)
        tb = title.get_window_extent(renderer) if title is not None and title.get_text() else None
        if tb is not None and tb.y0 < lb.y1 and tb.y1 > lb.y0 and tb.x0 < lb.x1 + TAG_GAP_PT * pt:
            # The tag would touch the title: move the title right of it.
            shift_px = lb.x1 + TAG_GAP_PT * pt - tb.x0
            x_axes, y_axes = title.get_position()
            title.set_position((x_axes + shift_px / box.width, y_axes))
            if _overflows(title, renderer, right):
                warnings.append(f"panel {tag} title runs into the next panel after making room for the panel tag")


def _load_theme_config(start_dir: Path) -> dict:
    cur = start_dir.resolve()
    for _ in range(8):
        cand = cur / "a2f.config.json"
        if cand.is_file():
            try:
                return json.loads(cand.read_text(encoding="utf-8"))
            except Exception:
                return {}
        if cur.parent == cur:
            break
        cur = cur.parent
    return {}


def render_chart(spec: dict, out_dir: Path, trim: bool = False, spec_dir: Path | None = None) -> dict:
    theme = _load_theme_config(spec_dir or out_dir)
    palette_name = spec.get("palette") or theme.get("palette") or "showlab"
    # The config's colour overrides belong to the config's palette, as for figures: they apply only
    # when the chart does not pick another palette. The chart's own overrides win key by key.
    custom_palette = {}
    if isinstance(theme.get("customPalette"), dict) and (not spec.get("palette") or spec.get("palette") == theme.get("palette")):
        custom_palette.update(theme["customPalette"])
    if isinstance(spec.get("customPalette"), dict):
        custom_palette.update(spec["customPalette"])
    font_size = float(spec.get("fontSize", 8.8))
    font = spec.get("font") or theme.get("font") or "carlito"
    cs.apply_publication_style(font_size=font_size, axes_linewidth=0.85, font=font)

    # Series colours in the palette's order, laddered in lightness so series stay apart in grayscale.
    cycle = cs.resolve_chart_colors(palette_name, custom_palette or None)

    width_mm = float(spec.get("targetWidthMm", 174))
    aspect = float(spec.get("aspectRatio", 2.5))
    w_in = width_mm / 25.4
    h_in = max(1.9, w_in / aspect)

    warnings: list[str] = []
    chart_type = spec.get("type", "bar")
    if chart_type == "composite":
        panels = spec["panels"]
        ncols = int(spec.get("ncols", len(panels)))
        nrows = int(np.ceil(len(panels) / ncols))
        width_ratios = spec.get("widthRatios")
        gridspec_kw = {"width_ratios": width_ratios} if width_ratios else None
        fig, axes = plt.subplots(nrows, ncols, figsize=(w_in, h_in), gridspec_kw=gridspec_kw)
        axes_flat = np.atleast_1d(axes).ravel()
        tags, titles = [], []
        for idx, p_spec in enumerate(panels):
            tags.append(p_spec.get("tag", chr(ord("a") + idx)))
            titles.append(_draw_panel(axes_flat[idx], p_spec, cycle))
        for j in range(len(panels), len(axes_flat)):
            axes_flat[j].axis("off")
        if spec.get("suptitle"):
            fig.suptitle(spec["suptitle"], fontweight="bold", fontsize=10.5)
        _layout_composite(fig, list(axes_flat[: len(panels)]), titles, tags, warnings)
    else:
        fig, ax = plt.subplots(figsize=(w_in, h_in))
        title = _draw_panel(ax, spec, cycle)
        for _ in range(4):
            fig.tight_layout()
            fig.canvas.draw()
            renderer = fig.canvas.get_renderer()
            fitted = _fit_titles([(title, ax.get_window_extent(renderer).x1, "chart")], renderer, warnings)
            lifted = _clear_legends([(ax, title)], renderer)
            if not (fitted or lifted):
                break

    out_dir.mkdir(parents=True, exist_ok=True)
    prefix = spec.get("prefix", "chart")
    stem = out_dir / prefix
    # The page is the figure at its target width: the layout above keeps everything inside it, so no
    # tight crop (which would print the chart narrower than the width it was set for).
    fig.savefig(f"{stem}.pdf")
    fig.savefig(f"{stem}.svg")
    fig.savefig(f"{stem}.png", dpi=300)
    plt.close(fig)

    pdf_path = f"{stem}.pdf"
    trim_error = None
    if trim:
        trim_error = _trim_pdf(pdf_path)

    result = {
        "ok": True,
        "files": {"pdf": pdf_path, "svg": f"{stem}.svg", "png": f"{stem}.png"},
        "palette": palette_name,
        "type": chart_type,
        "warnings": warnings,
    }
    if trim_error:
        result["trimError"] = trim_error
    return result


def _trim_pdf(pdf_path: str) -> str | None:
    """Crops the PDF to its ink with extras/trim_pdf.py; returns why it failed, or None.

    The trimmer's own output is captured: this script's stdout carries only the JSON result.
    """
    trim_script = Path(__file__).resolve().parent.parent / "trim_pdf.py"
    if not trim_script.exists():
        return f"{trim_script} is missing"
    res = subprocess.run([sys.executable, str(trim_script), "--pad", "2", pdf_path], capture_output=True, text=True)
    if res.returncode == 0:
        return None
    lines = [ln.strip() for ln in (res.stderr + "\n" + res.stdout).splitlines() if ln.strip()]
    return lines[-1] if lines else f"trim_pdf.py exited with status {res.returncode}"


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("spec", help="Path to ChartSpec JSON")
    ap.add_argument("--out-dir", default="./out/chart")
    ap.add_argument("--trim", action="store_true")
    args = ap.parse_args()
    spec_path = Path(args.spec).resolve()
    spec = json.loads(spec_path.read_text(encoding="utf-8"))
    res = render_chart(spec, Path(args.out_dir), trim=args.trim, spec_dir=spec_path.parent)
    # One line, and the last one: callers read the result from the final line of stdout.
    print(json.dumps(res))


if __name__ == "__main__":
    main()
