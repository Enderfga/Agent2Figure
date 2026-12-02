#!/usr/bin/env python3
"""Trim the dead margin off a figure PDF — the last step before it goes in the paper.

Page space is scarce; a figure that ships with a border of white steals it twice
(once in the float, once in the whitespace LaTeX adds around it). This crops the
page box down to the actual ink.

Robust by construction: the bounding box comes from Ghostscript's `bbox` device,
which walks the PDF's own drawing operators, so it is exact for vector art and
works no matter what produced the file (matplotlib, Inkscape, Chrome print, TikZ).
No rasterising, no white-pixel thresholding, no renderer in the loop.

    python3 trim_pdf.py fig1.pdf fig2.pdf          # in place, 2pt padding
    python3 trim_pdf.py --pad 0 --out out/ *.pdf   # no padding, write elsewhere

Notes
- Padding is in PDF points (1pt = 1/72in). A couple of points keeps strokes on the
  edge from looking shaved; 0 is right when the figure already has internal padding.
- Both /MediaBox and /CropBox are set, and any stale /BleedBox, /TrimBox, /ArtBox
  is dropped, so every viewer and pdfTeX agree on the size.
- Requires: ghostscript (`gs`), pikepdf.
"""
import argparse
import os
import re
import shutil
import subprocess
import sys


def ink_bbox(path):
    """Exact ink bounding box in PDF points, via Ghostscript's bbox device."""
    gs_bin = shutil.which("gs") or shutil.which("gswin64c") or shutil.which("gswin32c")
    if not gs_bin:
        raise TrimError("Ghostscript (gs / gswin64c) not found on PATH (brew install ghostscript / apt install ghostscript)")
    r = subprocess.run(
        [gs_bin, "-q", "-dBATCH", "-dNOPAUSE", "-sDEVICE=bbox", path],
        capture_output=True, text=True,
    )
    m = re.search(r"%%HiResBoundingBox:\s*([\d.-]+) ([\d.-]+) ([\d.-]+) ([\d.-]+)",
                  r.stderr + r.stdout)
    if not m:
        raise TrimError(f"Ghostscript reported no bounding box for {path}")
    return [float(v) for v in m.groups()]


class TrimError(Exception):
    """A missing dependency or unreadable input, reported as one line."""


def _pikepdf():
    try:
        import pikepdf
    except ImportError:
        raise TrimError("Python module pikepdf is missing (pip install pikepdf)") from None
    return pikepdf


def trim(path, pad=2.0, out_dir=None):
    pikepdf = _pikepdf()

    x0, y0, x1, y1 = ink_bbox(path)
    pdf = pikepdf.open(path)
    page = pdf.pages[0]
    mb = [float(v) for v in page.mediabox]

    # ghostscript reports in the page's own coordinate space; clamp to the page
    nx0 = max(mb[0], x0 - pad)
    ny0 = max(mb[1], y0 - pad)
    nx1 = min(mb[2], x1 + pad)
    ny1 = min(mb[3], y1 + pad)

    page.mediabox = [nx0, ny0, nx1, ny1]
    page.cropbox = [nx0, ny0, nx1, ny1]
    for k in ("/BleedBox", "/TrimBox", "/ArtBox"):
        if k in page.obj:
            del page.obj[k]

    # deterministic_id: the same input gives byte-identical output (qpdf would otherwise derive a
    # fresh /ID from the time and file name).
    dst = path if out_dir is None else os.path.join(out_dir, os.path.basename(path))
    if dst == path:
        pdf.save(path + ".tmp", deterministic_id=True)
        pdf.close()
        shutil.move(path + ".tmp", path)
    else:
        pdf.save(dst, deterministic_id=True)
        pdf.close()

    ow, oh = mb[2] - mb[0], mb[3] - mb[1]
    nw, nh = nx1 - nx0, ny1 - ny0
    print(f"{os.path.basename(path)}: {ow:.0f}x{oh:.0f} -> {nw:.0f}x{nh:.0f} pt "
          f"(trimmed {ow-nw:.0f} wide, {oh-nh:.0f} tall)")
    return nw, nh


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("pdfs", nargs="+")
    ap.add_argument("--pad", type=float, default=2.0, help="points of padding to keep (default 2)")
    ap.add_argument("--out", default=None, help="write here instead of in place")
    a = ap.parse_args()
    if a.out:
        os.makedirs(a.out, exist_ok=True)
    try:
        for p in a.pdfs:
            if not os.path.isfile(p):
                raise TrimError(f"no such PDF: {p}")
            trim(p, a.pad, a.out)
    except TrimError as err:
        print(f"trim_pdf.py: {err}", file=sys.stderr)
        sys.exit(2)
