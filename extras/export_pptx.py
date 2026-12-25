#!/usr/bin/env python3
"""export_pptx — turn a compiled diagram (an .svg, or an .html holding one inline <svg>) into a PPTX
whose every element is a NATIVE, editable PowerPoint object: rectangles, ellipses and freeform
paths (Béziers kept as Béziers), real text boxes with real runs (italic, bold, sub/superscript),
arrowheads, dashes, gradients, drop shadows, groups. Standard library only.

    python3 export_pptx.py fig.html                  # -> fig.pptx next to it
    python3 export_pptx.py fig.svg -o out.pptx --width-in 6.5

WHY THIS EXISTS, AND WHY IT IS ITS OWN CONVERTER
The deliverable is still the vector PDF. The PPTX is for the co-author
who wants to nudge a label or recolour a box in PowerPoint without touching the pipeline.
- LibreOffice's SVG import (`soffice --infilter=impress_svg_Import --convert-to pptx`) exits 0 and
  writes a deck with NO SLIDES — a false success, so it cannot be the exporter.
- Raster or single-picture SVG embedding keeps each inline SVG as ONE opaque vector
  picture — fine for a slide deck, but nothing inside the figure becomes editable.
So this file maps the SVG subset emitted by Agent2Figure onto DrawingML directly.

WHAT DOES NOT SURVIVE (reported on stderr after each export, never silently dropped)
- clip-path: one rectangle crops pictures and drops what lies outside it (a shape across its edge
  stays whole); any other clip is ignored
- blur filters (feGaussianBlur) — exported sharp; feDropShadow DOES map, to a native outer shadow
- foreignObject, <mask>; CSS beyond tag / .class / #id / descendant selectors (e.g. :hover, >, [attr])
- group opacity is pushed down into each child's alpha (overlapping children then show through)
Fonts: PowerPoint cannot take a CSS fallback stack. A family of the Agent2Figure font registry
(assets/fonts/fonts.json) maps to its metric twin that ships with Office: Carlito -> Calibri,
Liberation Serif -> Times New Roman, Liberation Sans -> Arial, the symbol fallback -> Cambria Math.
Otherwise each run gets the first family in its stack that ships with Office/macOS/Windows
(Georgia, Times New Roman, Arial, …), so the file looks the same on the co-author's machine.
`--font-policy first` keeps the first-listed family.
Size: an SVG whose root width is physical (width="174mm") becomes a slide of exactly that size,
with font sizes in true points; a px-sized SVG maps 1 px to 1/96 in.
Math: each `<g class="a2f-math">` (TeX typeset to outlines) becomes ONE freeform shape named after
its TeX source, which is also its alt text.
"""
import argparse
import base64
import html
import json
import math
import os
import re
import stat
import struct
import sys
import zipfile
import xml.etree.ElementTree as ET
from collections import Counter
from html.entities import name2codepoint

EMU_PER_IN = 914400
EMU_PER_PT = 12700
PX_PER_IN = 96                      # CSS px, for SVGs without a physical root size
PX_PER_UNIT = {"pt": 96/72, "mm": 96/25.4, "cm": 96/2.54, "in": 96.0}
SLIDE_MIN, SLIDE_MAX = 914400, 51206400   # PowerPoint's slide-size limits (1 in .. 56 in)
ASCENT = 0.92                       # baseline below the text-box top, in em (Georgia .917, Times .891)
IDENT = (1.0, 0.0, 0.0, 1.0, 0.0, 0.0)

NS_A = "http://schemas.openxmlformats.org/drawingml/2006/main"
NS_R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
NS_P = "http://schemas.openxmlformats.org/presentationml/2006/main"
NSDECL = f'xmlns:a="{NS_A}" xmlns:r="{NS_R}" xmlns:p="{NS_P}"'
REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"

PORTABLE_FONTS = {
    "georgia", "times new roman", "times", "arial", "helvetica", "helvetica neue", "calibri",
    "cambria", "cambria math", "verdana", "tahoma", "trebuchet ms", "courier new", "consolas",
    "garamond", "palatino", "palatino linotype", "book antiqua", "segoe ui", "menlo", "courier"}
GENERIC_FONTS = {"serif": "Times New Roman", "sans-serif": "Arial", "monospace": "Courier New",
                 "system-ui": "Arial", "cursive": "Georgia", "fantasy": "Georgia"}
NAMED_COLORS = {"black": "000000", "white": "FFFFFF", "red": "FF0000", "green": "008000",
                "blue": "0000FF", "gray": "808080", "grey": "808080", "orange": "FFA500",
                "yellow": "FFFF00", "purple": "800080", "navy": "000080", "teal": "008080",
                "silver": "C0C0C0", "maroon": "800000", "olive": "808000", "lime": "00FF00",
                "aqua": "00FFFF", "fuchsia": "FF00FF", "darkgray": "A9A9A9", "lightgray": "D3D3D3",
                "darkgrey": "A9A9A9", "lightgrey": "D3D3D3", "whitesmoke": "F5F5F5"}
INHERITED = ("fill", "stroke", "stroke-width", "fill-opacity", "stroke-opacity", "stroke-dasharray",
             "stroke-linecap", "stroke-linejoin", "font-family", "font-size", "font-weight",
             "font-style", "text-anchor", "letter-spacing", "dominant-baseline", "color",
             "marker-start", "marker-end", "visibility")
NOT_DRAWN = {"defs", "title", "desc", "metadata", "style", "script", "symbol", "marker", "clipPath",
             "mask", "pattern", "linearGradient", "radialGradient", "filter"}


# ----------------------------------------------------------------------------- small helpers
def local(tag):
    return tag.rsplit("}", 1)[-1] if isinstance(tag, str) else ""


def mat_mul(m, n):                  # m ∘ n : apply n first, then m
    a, b, c, d, e, f = m
    A, B, C, D, E, F = n
    return (a*A + c*B, b*A + d*B, a*C + c*D, b*C + d*D, a*E + c*F + e, b*E + d*F + f)


def apply(m, x, y):
    return (m[0]*x + m[2]*y + m[4], m[1]*x + m[3]*y + m[5])


def mat_scale(m):                   # uniform scale factor (for stroke widths, font sizes)
    return math.sqrt(abs(m[0]*m[3] - m[1]*m[2])) or 1.0


def axis_aligned(m):
    return abs(m[1]) < 1e-9 and abs(m[2]) < 1e-9


def parse_transform(s):
    m = IDENT
    for name, args in re.findall(r"([a-zA-Z]+)\s*\(([^)]*)\)", s or ""):
        v = [float(t) for t in re.split(r"[\s,]+", args.strip()) if t]
        if name == "translate":
            n = (1, 0, 0, 1, v[0], v[1] if len(v) > 1 else 0)
        elif name == "scale":
            n = (v[0], 0, 0, v[1] if len(v) > 1 else v[0], 0, 0)
        elif name == "rotate":
            t = math.radians(v[0])
            n = (math.cos(t), math.sin(t), -math.sin(t), math.cos(t), 0, 0)
            if len(v) == 3:
                n = mat_mul(mat_mul((1, 0, 0, 1, v[1], v[2]), n), (1, 0, 0, 1, -v[1], -v[2]))
        elif name == "matrix" and len(v) >= 6:
            n = tuple(v[:6])
        elif name == "skewX":
            n = (1, 0, math.tan(math.radians(v[0])), 1, 0, 0)
        elif name == "skewY":
            n = (1, math.tan(math.radians(v[0])), 0, 1, 0, 0)
        else:
            continue
        m = mat_mul(m, n)
    return m


def num(v, default=0.0, ref=16.0):
    """A length: 12 / 12px / 9pt / 1.2em / 72% (of ref). Lists ('10 20') take the first."""
    if v is None:
        return default
    v = re.split(r"[\s,]+", str(v).strip())[0]
    m = re.match(r"^([-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?)\s*(px|pt|em|%|mm|cm|in)?$", v)
    if not m:
        return default
    x, unit = float(m.group(1)), m.group(2)
    if unit in PX_PER_UNIT:
        return x*PX_PER_UNIT[unit]
    return x*ref if unit == "em" else x/100*ref if unit == "%" else x


def parse_color(v, current="000000"):
    """-> ('RRGGBB', alpha) | None for none/transparent | ('url', id)."""
    if v is None:
        return None
    v = v.strip()
    if v.startswith("url("):
        m = re.match(r"url\(\s*['\"]?#([^)'\"]+)['\"]?\s*\)", v)
        return ("url", m.group(1)) if m else None
    lv = v.lower()
    if lv in ("none", "transparent", ""):
        return None
    if lv == "currentcolor":
        return (current, 1.0)
    if lv.startswith("#"):
        h = lv[1:]
        if len(h) in (3, 4):
            h = "".join(c*2 for c in h)
        if len(h) == 6:
            return (h.upper(), 1.0)
        if len(h) == 8:
            return (h[:6].upper(), int(h[6:], 16)/255)
    m = re.match(r"rgba?\(([^)]*)\)", lv)
    if m:
        p = [t.strip() for t in re.split(r"[,\s/]+", m.group(1)) if t.strip()]
        rgb = [round(float(t[:-1])*2.55) if t.endswith("%") else int(float(t)) for t in p[:3]]
        a = float(p[3][:-1])/100 if len(p) > 3 and p[3].endswith("%") else float(p[3]) if len(p) > 3 else 1.0
        return ("%02X%02X%02X" % tuple(max(0, min(255, c)) for c in rgb), a)
    if lv in NAMED_COLORS:
        return (NAMED_COLORS[lv], 1.0)
    return ("000000", 1.0)


def style_of(el):
    """Presentation attributes overlaid with style="…" declarations (style wins, as in CSS)."""
    d = {k: v for k, v in el.attrib.items() if "}" not in k}
    for decl in (el.get("style") or "").split(";"):
        if ":" in decl:
            k, v = decl.split(":", 1)
            d[k.strip()] = v.strip()
    return d


def xesc(s, attr=False):
    s = re.sub(r"[\x00-\x08\x0b\x0c\x0e-\x1f]", "", s)
    return html.escape(s, quote=attr)


def is_bold(s):
    w = str(s.get("font-weight", "400")).strip()
    return w in ("bold", "bolder") or (w.isdigit() and int(w) >= 600)


def load_registry_fonts():
    """{family (lower case): Office family} from the font registry next to this script."""
    path = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "assets", "fonts", "fonts.json")
    try:
        with open(path, encoding="utf-8") as fh:
            reg = json.load(fh)
    except (OSError, ValueError):
        return {}
    fams = [p["body"] for p in reg.get("profiles", {}).values()] + [reg.get("symbol"), reg.get("mono")]
    return {f["family"].lower(): f["office"] for f in fams if f}


REGISTRY_FONTS = load_registry_fonts()


def pick_font(stack, policy):
    """The family a text run is set in on the slide. portable: the first family in the stack that
    ships with Office (a bundled font becomes its Office twin, Carlito -> Calibri); first: the
    first-listed family as written (a generic family becomes its usual Office face)."""
    fams = [f.strip().strip("'\"") for f in (stack or "").split(",") if f.strip()]
    if not fams:
        return "Arial"
    if policy == "first":
        return GENERIC_FONTS.get(fams[0].lower(), fams[0])
    if fams[0].lower() in REGISTRY_FONTS:
        return REGISTRY_FONTS[fams[0].lower()]
    for f in fams:
        if f.lower() in PORTABLE_FONTS:
            return f
        if f.lower() in GENERIC_FONTS:
            return GENERIC_FONTS[f.lower()]
    return fams[0]


# ----------------------------------------------------------------------------- CSS (the subset we emit)
_COMPOUND = re.compile(r"^(\*|[a-zA-Z][\w-]*)?((?:[.#][\w-]+)*)$")


def parse_css(text):
    """<style> text -> [(compounds, specificity, order, decls)]. Figures put real styling in CSS
    (for example, dashed connectors via `.flow{stroke-dasharray:10 8}` in `<style>` —
    an exporter that reads only attributes turns them solid without a word). Supported: tag,
    .class, #id compounds joined by descendant spaces. @-rules (@keyframes, @media, @font-face)
    are skipped; other selectors are returned as unsupported so the caller can report them."""
    text = re.sub(r"/\*.*?\*/", "", text, flags=re.S)
    rules, unsupported, i, n, order = [], [], 0, len(text), 0
    while i < n:
        j = text.find("{", i)
        if j < 0:
            break
        prelude = text[i:j].strip()
        depth, k = 1, j + 1
        while k < n and depth:                     # balanced block (at-rules nest)
            depth += {"{": 1, "}": -1}.get(text[k], 0)
            k += 1
        body, i = text[j+1:k-1], k
        if prelude.startswith("@"):
            continue
        decls = {}
        for d in body.split(";"):
            if ":" in d:
                key, v = d.split(":", 1)
                decls[key.strip().lower()] = v.replace("!important", "").strip()
        for sel in prelude.split(","):
            parts = sel.split()
            comps = [_COMPOUND.match(p) for p in parts]
            if not parts or not all(comps):
                unsupported.append((sel.strip(), decls))
                continue
            cs = []
            for m in comps:
                tag = m.group(1) if m.group(1) not in (None, "*") else None
                ids = re.findall(r"#([\w-]+)", m.group(2))
                cls = re.findall(r"\.([\w-]+)", m.group(2))
                cs.append((tag, ids, cls))
            spec = (sum(len(c[1]) for c in cs), sum(len(c[2]) for c in cs), sum(c[0] is not None for c in cs))
            rules.append((cs, spec, order, decls))
            order += 1
    return rules, unsupported


def _compound_matches(c, el):
    tag, ids, cls = c
    if tag and local(el.tag).lower() != tag.lower():
        return False
    if ids and el.get("id") not in ids:
        return False
    have = set((el.get("class") or "").split())
    return all(x in have for x in cls)


# ----------------------------------------------------------------------------- path geometry
_NUM = re.compile(r"[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?")


def arc_to_cubics(x1, y1, rx, ry, phi, fa, fs, x2, y2):
    """SVG endpoint arc -> cubic Béziers (SVG 1.1 §F.6.5), each spanning at most 90°."""
    if rx == 0 or ry == 0 or (x1 == x2 and y1 == y2):
        return [("L", x2, y2)]
    rx, ry = abs(rx), abs(ry)
    cp, sp = math.cos(math.radians(phi)), math.sin(math.radians(phi))
    dx, dy = (x1 - x2)/2, (y1 - y2)/2
    x1p, y1p = cp*dx + sp*dy, -sp*dx + cp*dy
    lam = x1p**2/rx**2 + y1p**2/ry**2
    if lam > 1:
        rx, ry = rx*math.sqrt(lam), ry*math.sqrt(lam)
    num_ = rx*rx*ry*ry - rx*rx*y1p*y1p - ry*ry*x1p*x1p
    den = rx*rx*y1p*y1p + ry*ry*x1p*x1p
    co = math.sqrt(max(0.0, num_/den)) if den else 0.0
    if fa == fs:
        co = -co
    cxp, cyp = co*rx*y1p/ry, -co*ry*x1p/rx
    cx, cy = cp*cxp - sp*cyp + (x1 + x2)/2, sp*cxp + cp*cyp + (y1 + y2)/2

    def ang(ux, uy, vx, vy):
        return math.atan2(ux*vy - uy*vx, ux*vx + uy*vy)
    t1 = ang(1, 0, (x1p - cxp)/rx, (y1p - cyp)/ry)
    dt = ang((x1p - cxp)/rx, (y1p - cyp)/ry, (-x1p - cxp)/rx, (-y1p - cyp)/ry)
    if not fs and dt > 0:
        dt -= 2*math.pi
    elif fs and dt < 0:
        dt += 2*math.pi
    n = max(1, math.ceil(abs(dt)/(math.pi/2) - 1e-9))
    d = dt/n
    k = 4/3*math.tan(d/4)

    def tr(px, py):
        x, y = rx*px, ry*py
        return (cp*x - sp*y + cx, sp*x + cp*y + cy)
    out = []
    for i in range(n):
        a1, a2 = t1 + i*d, t1 + (i + 1)*d
        c1, s1, c2, s2 = math.cos(a1), math.sin(a1), math.cos(a2), math.sin(a2)
        out.append(("C", *tr(c1 - k*s1, s1 + k*c1), *tr(c2 + k*s2, s2 - k*c2), *tr(c2, s2)))
    return out


def parse_path(d):
    """Path data -> absolute segments: ('M',x,y) ('L',x,y) ('C',x1,y1,x2,y2,x,y)
    ('Q',x1,y1,x,y) ('Z',). H/V/S/T/A are rewritten into these. Arc flags may be packed
    without separators ('a5 5 0 016 6'), so flags are read as single characters."""
    i, n = 0, len(d)
    segs = []
    cx = cy = sx = sy = 0.0
    prev_c = prev_q = None

    def skip():
        nonlocal i
        while i < n and d[i] in " \t\r\n,":
            i += 1

    def more():
        skip()
        return i < n and (d[i].isdigit() or d[i] in "+-.")

    def rd():
        nonlocal i
        skip()
        m = _NUM.match(d, i)
        if not m:
            raise ValueError(f"bad path data near {d[i:i+24]!r}")
        i = m.end()
        return float(m.group())

    def flag():
        nonlocal i
        skip()
        if i < n and d[i] in "01":
            i += 1
            return d[i-1] == "1"
        raise ValueError(f"bad arc flag near {d[i:i+24]!r}")

    while True:
        skip()
        if i >= n:
            break
        c = d[i]
        if not c.isalpha():
            raise ValueError(f"path data must start with a command near {d[i:i+24]!r}")
        i += 1
        first = True
        while True:
            rel, C = c.islower(), c.upper()
            if C == "Z":
                segs.append(("Z",))
                cx, cy = sx, sy
                prev_c = prev_q = None
                break
            if not first and not more():
                break
            ox, oy = (cx, cy) if rel else (0.0, 0.0)
            nc = nq = None
            if C == "M":
                cx, cy = rd() + ox, rd() + oy
                sx, sy = cx, cy
                segs.append(("M", cx, cy))
                c = "l" if rel else "L"            # further pairs are implicit linetos
            elif C == "L":
                cx, cy = rd() + ox, rd() + oy
                segs.append(("L", cx, cy))
            elif C == "H":
                cx = rd() + (cx if rel else 0.0)
                segs.append(("L", cx, cy))
            elif C == "V":
                cy = rd() + (cy if rel else 0.0)
                segs.append(("L", cx, cy))
            elif C in "CS":
                if C == "C":
                    x1, y1 = rd() + ox, rd() + oy
                else:
                    x1, y1 = (2*cx - prev_c[0], 2*cy - prev_c[1]) if prev_c else (cx, cy)
                x2, y2, x, y = rd() + ox, rd() + oy, rd() + ox, rd() + oy
                segs.append(("C", x1, y1, x2, y2, x, y))
                nc = (x2, y2)
                cx, cy = x, y
            elif C in "QT":
                if C == "Q":
                    x1, y1 = rd() + ox, rd() + oy
                else:
                    x1, y1 = (2*cx - prev_q[0], 2*cy - prev_q[1]) if prev_q else (cx, cy)
                x, y = rd() + ox, rd() + oy
                segs.append(("Q", x1, y1, x, y))
                nq = (x1, y1)
                cx, cy = x, y
            elif C == "A":
                rx, ry, phi = rd(), rd(), rd()
                fa, fs = flag(), flag()
                x, y = rd() + ox, rd() + oy
                segs += arc_to_cubics(cx, cy, rx, ry, phi, fa, fs, x, y)
                cx, cy = x, y
            else:
                raise ValueError(f"unsupported path command {c!r}")
            prev_c, prev_q = nc, nq
            first = False
    return segs


def ellipse_segs(cx, cy, rx, ry):
    k = 0.5522847498
    return [("M", cx + rx, cy),
            ("C", cx + rx, cy + k*ry, cx + k*rx, cy + ry, cx, cy + ry),
            ("C", cx - k*rx, cy + ry, cx - rx, cy + k*ry, cx - rx, cy),
            ("C", cx - rx, cy - k*ry, cx - k*rx, cy - ry, cx, cy - ry),
            ("C", cx + k*rx, cy - ry, cx + rx, cy - k*ry, cx + rx, cy), ("Z",)]


def rect_segs(x, y, w, h, rx, ry):
    if rx <= 0 and ry <= 0:
        return [("M", x, y), ("L", x + w, y), ("L", x + w, y + h), ("L", x, y + h), ("Z",)]
    rx, ry = min(rx or ry, w/2), min(ry or rx, h/2)
    s = [("M", x + rx, y), ("L", x + w - rx, y)]
    s += arc_to_cubics(x + w - rx, y, rx, ry, 0, False, True, x + w, y + ry)
    s += [("L", x + w, y + h - ry)]
    s += arc_to_cubics(x + w, y + h - ry, rx, ry, 0, False, True, x + w - rx, y + h)
    s += [("L", x + rx, y + h)]
    s += arc_to_cubics(x + rx, y + h, rx, ry, 0, False, True, x, y + h - ry)
    s += [("L", x, y + ry)]
    s += arc_to_cubics(x, y + ry, rx, ry, 0, False, True, x + rx, y)
    return s + [("Z",)]


def transform_segs(segs, m):
    out = []
    for s in segs:
        if s[0] == "Z":
            out.append(s)
        else:
            pts = [apply(m, s[k], s[k+1]) for k in range(1, len(s), 2)]
            out.append((s[0], *[c for p in pts for c in p]))
    return out


# ----------------------------------------------------------------------------- the converter
class Converter:
    def __init__(self, root, base_dir, k, font_policy, groups=False, css=""):
        self.warn = Counter()
        self.root, self.base_dir, self.k, self.font_policy = root, base_dir, k, font_policy
        self.groups = groups
        self.parent = {c: p for p in root.iter() for c in p}
        self.css, unsupported = parse_css(css)
        mapped = set(INHERITED) | {"opacity", "display", "transform", "filter", "clip-path"}
        for sel, decls in unsupported:
            if mapped & set(decls):
                self.warn[f"CSS selector not supported, its styles are lost: {sel}"] += 1
        self.next_id = 2                    # 1 is the slide's own group
        self.media = []                     # (part name, bytes, content type ext)
        self.defs = {el.get("id"): el for el in root.iter() if el.get("id")}
        self.bg = None
        self.clip = None                    # the rectangular clip around what is being drawn, in EMU

    def e(self, v):
        return int(round(v*self.k))

    def nid(self):
        self.next_id += 1
        return self.next_id - 1

    # --- styles
    def style(self, el):
        """Cascade: presentation attributes < matching CSS rules (by specificity, then source
        order) < inline style="…" — the CSS order of precedence."""
        d = {k: v for k, v in el.attrib.items() if "}" not in k and k != "style"}
        hits = []
        for cs, spec, order, decls in self.css:
            if not _compound_matches(cs[-1], el):
                continue
            anc, ok = self.parent.get(el), True
            for c in reversed(cs[:-1]):             # descendant combinator: nearest match upward
                while anc is not None and not _compound_matches(c, anc):
                    anc = self.parent.get(anc)
                if anc is None:
                    ok = False
                    break
                anc = self.parent.get(anc)
            if ok:
                hits.append((spec, order, decls))
        for _, _, decls in sorted(hits, key=lambda h: (h[0], h[1])):
            d.update(decls)
        for decl in (el.get("style") or "").split(";"):
            if ":" in decl:
                key, v = decl.split(":", 1)
                d[key.strip()] = v.strip()
        return d

    def compute(self, el, parent):
        st = dict(parent)
        own = self.style(el)
        for key in INHERITED:
            if key in own:
                if key == "font-size":
                    st[key] = num(own[key], parent["font-size"], ref=parent["font-size"])
                else:
                    st[key] = own[key]
        st["_op"] = parent["_op"] * float(own.get("opacity", 1) or 1)
        return st, own

    def paint_xml(self, paint_attr, alpha, st, bbox):
        pc = parse_color(paint_attr, (parse_color(st.get("color", "black")) or ("000000", 1))[0])
        if pc is None:
            return "<a:noFill/>", False
        if pc[0] == "url":
            ref = self.defs.get(pc[1])
            tag = local(ref.tag) if ref is not None else ""
            if tag in ("linearGradient", "radialGradient"):
                return self.gradient_xml(ref, alpha, bbox), True
            if tag == "pattern":
                return self.pattern_xml(ref, alpha), True
            self.warn[f"paint url(#{pc[1]}) not found — used grey"] += 1
            pc = ("808080", 1.0)
        return solid(pc[0], pc[1]*alpha), True

    def gradient_xml(self, g, alpha, bbox):
        stops_el = [s for s in g if local(s.tag) == "stop"]
        href = g.get("href") or g.get("{http://www.w3.org/1999/xlink}href")
        if not stops_el and href and href.lstrip("#") in self.defs:
            stops_el = [s for s in self.defs[href.lstrip("#")] if local(s.tag) == "stop"]
        gs = []
        for s in stops_el:
            sd = style_of(s)
            off = sd.get("offset", "0")
            pos = float(off[:-1])/100 if off.endswith("%") else float(off)
            col = parse_color(sd.get("stop-color", "black")) or ("000000", 1.0)
            a = col[1]*float(sd.get("stop-opacity", 1))*alpha
            gs.append(f'<a:gs pos="{int(round(max(0, min(1, pos))*100000))}">{clr(col[0], a)}</a:gs>')
        if not gs:
            return "<a:noFill/>"
        if local(g.tag) == "radialGradient":
            shade = ('<a:path path="circle"><a:fillToRect l="50000" t="50000" r="50000" b="50000"/>'
                     '</a:path>')
        else:
            x1, y1 = num(g.get("x1"), 0, 1), num(g.get("y1"), 0, 1)
            x2, y2 = num(g.get("x2"), 1, 1), num(g.get("y2"), 0, 1)
            if g.get("gradientUnits") != "userSpaceOnUse" and bbox:     # objectBoundingBox
                x1, x2 = x1*(bbox[2]-bbox[0]), x2*(bbox[2]-bbox[0])
                y1, y2 = y1*(bbox[3]-bbox[1]), y2*(bbox[3]-bbox[1])
            ang = math.degrees(math.atan2(y2 - y1, x2 - x1)) % 360      # y down => clockwise
            shade = f'<a:lin ang="{int(round(ang*60000))}" scaled="0"/>'
        return f'<a:gradFill rotWithShape="1"><a:gsLst>{"".join(gs)}</a:gsLst>{shade}</a:gradFill>'

    def pattern_xml(self, pat, alpha):
        """A hatch pattern -> PowerPoint's preset hatch: first rect = background, second =
        stripe colour; direction read from patternTransform. Approximate by nature."""
        fills = [parse_color(style_of(r).get("fill")) for r in pat.iter() if local(r.tag) == "rect"]
        fills = [f for f in fills if f and f[0] != "url"] or [("FFFFFF", 1.0), ("808080", 1.0)]
        bg, fg = fills[0], fills[1] if len(fills) > 1 else fills[0]
        m = parse_transform(pat.get("patternTransform"))
        rot = math.degrees(math.atan2(m[1], m[0])) % 180
        prst = "wdUpDiag" if 20 < rot < 70 else "wdDnDiag" if 110 < rot < 160 else \
               "dkVert" if rot < 20 or rot > 160 else "dkHorz"
        self.warn["hatch pattern mapped to a preset PowerPoint hatch"] += 1
        return (f'<a:pattFill prst="{prst}"><a:fgClr>{clr(fg[0], fg[1]*alpha)}</a:fgClr>'
                f'<a:bgClr>{clr(bg[0], bg[1]*alpha)}</a:bgClr></a:pattFill>')

    def line_xml(self, st, own, m, alpha, bbox):
        fill, has = self.paint_xml(st.get("stroke", "none"), alpha*float(st.get("stroke-opacity", 1)),
                                   st, bbox)
        if not has:
            return "<a:ln><a:noFill/></a:ln>"
        sw_px = num(st.get("stroke-width"), 1.0)*mat_scale(m)
        cap = {"round": ' cap="rnd"', "square": ' cap="sq"'}.get(st.get("stroke-linecap"), ' cap="flat"')
        dash = ""
        da = st.get("stroke-dasharray")
        if da and da.strip() != "none":
            v = [num(t)*mat_scale(m) for t in re.split(r"[\s,]+", da.strip()) if t]
            if len(v) % 2:
                v *= 2
            if any(v):
                w = max(sw_px, 1e-6)
                dash = "<a:custDash>" + "".join(
                    f'<a:ds d="{int(round(v[j]/w*100000))}" sp="{int(round(v[j+1]/w*100000))}"/>'
                    for j in range(0, len(v), 2)) + "</a:custDash>"
        join = {"round": "<a:round/>", "bevel": "<a:bevel/>"}.get(st.get("stroke-linejoin"),
                                                                 '<a:miter lim="800000"/>')
        ends = ""
        for which, key in (("headEnd", "marker-start"), ("tailEnd", "marker-end")):
            ref = parse_color(st.get(key)) if st.get(key) else None
            if ref and ref[0] == "url":
                ends += self.arrow_xml(which, self.defs.get(ref[1]), sw_px, mat_scale(m))
        return f'<a:ln w="{self.e(sw_px)}"{cap}>{fill}{dash}{join}{ends}</a:ln>'

    def arrow_xml(self, which, marker, sw_px, scale):
        """A marker -> PowerPoint arrowhead. PowerPoint sizes arrowheads in multiples of the line
        width (sm ≈ 2×, med ≈ 3×, lg ≈ 5×), separately for width and length, so both are read off
        the marker's drawn triangle: markerWidth/Height × the fraction of the viewBox the head
        fills (flowcomp's #fc-a is 10 long but only 8 wide)."""
        if marker is None:
            return ""
        kids = [local(c.tag) for c in marker.iter()]
        shape = "oval" if ("circle" in kids or "ellipse" in kids) else "triangle"
        fx = fy = 1.0
        vb = [float(t) for t in re.split(r"[\s,]+", (marker.get("viewBox") or "").strip()) if t]
        head = next((c for c in marker.iter() if local(c.tag) == "path"), None)
        if len(vb) == 4 and head is not None and vb[2] > 0 and vb[3] > 0:
            try:
                pts = [(s[j], s[j+1]) for s in parse_path(head.get("d") or "") if s[0] != "Z"
                       for j in range(1, len(s), 2)]
                fx = (max(p[0] for p in pts) - min(p[0] for p in pts))/vb[2]
                fy = (max(p[1] for p in pts) - min(p[1] for p in pts))/vb[3]
            except ValueError:
                pass
        unit = scale if marker.get("markerUnits") == "userSpaceOnUse" else sw_px
        length = num(marker.get("markerWidth"), 3.0)*fx*unit
        width = num(marker.get("markerHeight"), 3.0)*fy*unit
        size = lambda r: "sm" if r < 2.45 else "med" if r < 3.87 else "lg"   # nearest, log scale
        sw = max(sw_px, 1e-6)
        return f'<a:{which} type="{shape}" w="{size(width/sw)}" len="{size(length/sw)}"/>'

    def effect_xml(self, own_filter):
        """feDropShadow -> native outer shadow. Blur has no faithful native equivalent: report it."""
        ref = parse_color(own_filter) if own_filter else None
        if not ref or ref[0] != "url" or ref[1] not in self.defs:
            return ""
        f = self.defs[ref[1]]
        for p in f:
            if local(p.tag) == "feDropShadow":
                ps = style_of(p)
                dx, dy = num(ps.get("dx"), 2), num(ps.get("dy"), 2)
                sd = num(ps.get("stdDeviation"), 2)
                col = parse_color(ps.get("flood-color", "black")) or ("000000", 1.0)
                a = col[1]*float(ps.get("flood-opacity", 1))
                dist = math.hypot(dx, dy)
                ang = math.degrees(math.atan2(dy, dx)) % 360
                return (f'<a:effectLst><a:outerShdw blurRad="{self.e(sd*2)}" dist="{self.e(dist)}" '
                        f'dir="{int(round(ang*60000))}" algn="ctr" rotWithShape="0">'
                        f'{clr(col[0], a)}</a:outerShdw></a:effectLst>')
        self.warn["blur filter — exported without blur"] += 1
        return ""

    # --- walk
    def clip_rect(self, el, st, m):
        """The slide-space box (EMU) of a clip-path that is one unrotated rectangle; None for no clip or
        another kind, and False for one that cannot be read as a box."""
        cp = self.style(el).get("clip-path")
        if not cp or cp == "none":
            return None
        ref = re.search(r"url\(['\"]?#([^)'\"]+)", cp)
        cl = self.defs.get(ref.group(1)) if ref else None
        if cl is None or cl.get("clipPathUnits") == "objectBoundingBox":
            return False
        kids = [c for c in cl if isinstance(c.tag, str) and local(c.tag) not in NOT_DRAWN]
        if len(kids) != 1:
            return False
        mm = mat_mul(mat_mul(m, parse_transform(cl.get("transform"))), parse_transform(kids[0].get("transform")))
        if not axis_aligned(mm):
            return False
        if local(kids[0].tag) == "rect":
            x, y = num(kids[0].get("x")), num(kids[0].get("y"))
            pts = [(x, y), (x + num(kids[0].get("width")), y + num(kids[0].get("height")))]
        elif local(kids[0].tag) == "path":
            try:
                segs = parse_path(kids[0].get("d") or "")
            except ValueError:
                return False
            if any(sg[0] not in "MLZ" for sg in segs):
                return False
            pts = [(sg[1], sg[2]) for sg in segs if sg[0] != "Z"]
            if not pts or len({round(p[0], 2) for p in pts}) > 2 or len({round(p[1], 2) for p in pts}) > 2:
                return False
        else:
            return False
        q = [apply(mm, *p) for p in pts]
        return (self.e(min(p[0] for p in q)), self.e(min(p[1] for p in q)),
                self.e(max(p[0] for p in q)), self.e(max(p[1] for p in q)))

    def walk(self, el, m, st, out, inherited_filter=None):
        """Draws an element. Inside a rectangular clip, what lies wholly outside it is left out and
        pictures are cropped to it; a shape across its edge is kept whole."""
        if local(el.tag) in NOT_DRAWN:
            return
        box = self.clip_rect(el, st, mat_mul(m, parse_transform(el.get("transform"))))
        if box is None or box is False:
            if box is False:
                self.warn["clip-path that is not a rectangle — content exported unclipped"] += 1
            return self.draw(el, m, st, out, inherited_filter)
        outer = self.clip
        if outer:
            box = (max(box[0], outer[0]), max(box[1], outer[1]), min(box[2], outer[2]), min(box[3], outer[3]))
        self.clip = box
        kids = []
        self.draw(el, m, st, kids, inherited_filter)
        self.clip = outer
        for k in kids:
            x0, y0, x1, y1 = k[1]
            w, h = min(x1, box[2]) - max(x0, box[0]), min(y1, box[3]) - max(y0, box[1])
            # A line has no area: it counts by its length
            inside = (max(w, 0) / (x1 - x0) if x1 > x0 else float(w >= 0)) * (max(h, 0) / (y1 - y0) if y1 > y0 else float(h >= 0))
            if inside > 0.03:
                out.append(k)

    def draw(self, el, m, st, out, inherited_filter=None):
        tag = local(el.tag)
        if tag in NOT_DRAWN:
            return
        st, own = self.compute(el, st)
        if own.get("display") == "none":
            return
        if st.get("visibility") in ("hidden", "collapse") and tag != "g":
            return
        m = mat_mul(m, parse_transform(own.get("transform")))
        if own.get("mask"):
            self.warn["mask — ignored"] += 1
        filt = own.get("filter") or inherited_filter
        if tag == "g" and "a2f-math" in (el.get("class") or "").split():
            shp = self.math_shape(el, m, st, eff=self.effect_xml(filt))
            if shp:
                out.append(shp)
            return
        if tag in ("g", "a", "switch", "svg") and el is not self.root:
            if tag == "svg":
                m = mat_mul(m, (1, 0, 0, 1, num(el.get("x")), num(el.get("y"))))
                vb = [float(t) for t in re.split(r"[\s,]+", (el.get("viewBox") or "").strip()) if t]
                w, h = num(el.get("width")), num(el.get("height"))
                if len(vb) == 4 and vb[2] > 0 and vb[3] > 0 and w > 0 and h > 0:
                    par = (el.get("preserveAspectRatio") or "xMidYMid meet").split()
                    sx, sy = w/vb[2], h/vb[3]
                    if par[0] != "none":
                        sx = sy = max(sx, sy) if par[-1] == "slice" else min(sx, sy)
                    ax = 0 if "xMin" in par[0] or par[0] == "none" else 1 if "xMax" in par[0] else 0.5
                    ay = 0 if "YMin" in par[0] or par[0] == "none" else 1 if "YMax" in par[0] else 0.5
                    m = mat_mul(m, (sx, 0, 0, sy, (w - vb[2]*sx)*ax - vb[0]*sx, (h - vb[3]*sy)*ay - vb[1]*sy))
            kids = []
            for ch in (el[:1] if tag == "switch" else el):
                self.walk(ch, m, st, kids, filt)
            if self.groups and len(kids) > 1:
                gname = el.get("data-a2f-id") or el.get("id") or el.get("class") or "Group"
                out.append(self.group(kids, gname))
            else:
                out.extend(kids)
            return
        if tag == "use":
            href = (el.get("href") or el.get("{http://www.w3.org/1999/xlink}href") or "").lstrip("#")
            if href in self.defs:
                mu = mat_mul(m, (1, 0, 0, 1, num(el.get("x")), num(el.get("y"))))
                self.walk(self.defs[href], mu, st, out, filt)
            return
        if tag == "foreignObject":
            self.warn["foreignObject — skipped"] += 1
            return
        eff = self.effect_xml(filt)
        if tag == "text":
            out.extend(self.text(el, m, st))
        elif tag == "image":
            pic = self.image(el, m, st)
            if pic:
                out.append(pic)
        elif tag in ("rect", "circle", "ellipse", "line", "polyline", "polygon", "path"):
            shp = self.shape(tag, el, own, m, st, eff)
            if shp:
                out.append(shp)

    def group(self, kids, name):
        x0 = min(k[1][0] for k in kids); y0 = min(k[1][1] for k in kids)
        x1 = max(k[1][2] for k in kids); y1 = max(k[1][3] for k in kids)
        gid = self.nid()
        xf = (f'<a:xfrm><a:off x="{x0}" y="{y0}"/><a:ext cx="{x1-x0}" cy="{y1-y0}"/>'
              f'<a:chOff x="{x0}" y="{y0}"/><a:chExt cx="{x1-x0}" cy="{y1-y0}"/></a:xfrm>')
        xml = (f'<p:grpSp><p:nvGrpSpPr><p:cNvPr id="{gid}" name="{xesc(str(name), True)}"/>'
               f'<p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr>{xf}</p:grpSpPr>'
               + "".join(k[0] for k in kids) + "</p:grpSp>")
        return (xml, (x0, y0, x1, y1))

    # --- shapes
    def shape(self, tag, el, own, m, st, eff):
        g = lambda k, d=0.0: num(el.get(k), d)
        prst = None
        if tag == "rect":
            x, y, w, h = g("x"), g("y"), g("width"), g("height")
            if w <= 0 or h <= 0:
                return None
            rx, ry = el.get("rx"), el.get("ry")
            rx = num(rx if rx is not None else ry, 0)
            ry = num(ry if ry is not None else el.get("rx"), 0)
            segs = rect_segs(x, y, w, h, rx, ry)
            if axis_aligned(m):
                if rx > 0 and abs(rx - ry) < 1e-6:
                    prst = ("roundRect", min(50000, int(round(min(rx, w/2)/min(w, h)*100000))))
                elif rx <= 0:
                    prst = ("rect", None)
        elif tag in ("circle", "ellipse"):
            cx, cy = g("cx"), g("cy")
            rx = g("r") if tag == "circle" else g("rx")
            ry = g("r") if tag == "circle" else g("ry")
            if rx <= 0 or ry <= 0:
                return None
            segs = ellipse_segs(cx, cy, rx, ry)
            if axis_aligned(m):
                prst = ("ellipse", None)
        elif tag == "line":
            segs = [("M", g("x1"), g("y1")), ("L", g("x2"), g("y2"))]
        elif tag in ("polyline", "polygon"):
            v = [float(t) for t in re.split(r"[\s,]+", (el.get("points") or "").strip()) if t]
            if len(v) < 4:
                return None
            segs = [("M", v[0], v[1])] + [("L", v[j], v[j+1]) for j in range(2, len(v) - 1, 2)]
            if tag == "polygon":
                segs.append(("Z",))
        else:
            try:
                segs = parse_path(el.get("d") or "")
            except ValueError as ex:
                self.warn[f"unparsable path skipped ({ex})"] += 1
                return None
            if not any(s[0] != "M" and s[0] != "Z" for s in segs):
                return None
        segs = transform_segs(segs, m)
        pts = [(s[j], s[j+1]) for s in segs if s[0] != "Z" for j in range(1, len(s), 2)]
        if self.clip:
            k0, l0, k1, l1 = (v / self.k for v in self.clip)
            if any(px < k0 - 0.5 or px > k1 + 0.5 or py < l0 - 0.5 or py > l1 + 0.5 for px, py in pts):
                xs, ys = {round(p[0], 2) for p in pts}, {round(p[1], 2) for p in pts}
                if all(s[0] in "MLZ" for s in segs) and len(xs) <= 2 and len(ys) <= 2:
                    # A box or a level line: its part inside the clip is one too
                    if max(xs) < k0 or min(xs) > k1 or max(ys) < l0 or min(ys) > l1:
                        return None
                    segs = [s if s[0] == "Z" else (s[0], min(max(s[1], k0), k1), min(max(s[2], l0), l1)) for s in segs]
                    pts = [(s[1], s[2]) for s in segs if s[0] != "Z"]
                elif max(xs) >= k0 and min(xs) <= k1 and max(ys) >= l0 and min(ys) <= l1:
                    self.warn["a shape across the edge of a crop is kept whole"] += 1
        bx0, by0 = min(p[0] for p in pts), min(p[1] for p in pts)
        bx1, by1 = max(p[0] for p in pts), max(p[1] for p in pts)
        alpha = st["_op"]
        # a <line>, or any path that is one straight segment, has no area: its fill (SVG default
        # black) paints nothing, and must not stop it from becoming a native line below
        straight = [q[0] for q in segs] == ["M", "L"]
        fill_attr = "none" if tag == "line" or straight else st.get("fill", "black")
        fill, has_fill = self.paint_xml(fill_attr, alpha*float(st.get("fill-opacity", 1)), st,
                                        (bx0, by0, bx1, by1))
        ln = self.line_xml(st, own, m, alpha, (bx0, by0, bx1, by1))
        if not has_fill and "<a:noFill/></a:ln>" in ln:
            return None                                          # invisible
        sid = self.nid()
        name = el.get("id") or el.get("class") or f"{tag} {sid}"
        if straight:
            return self.straight(sid, name, segs, ln, eff)
        ox, oy = self.e(bx0), self.e(by0)
        cx, cy = max(1, self.e(bx1) - ox), max(1, self.e(by1) - oy)
        xf = f'<a:xfrm><a:off x="{ox}" y="{oy}"/><a:ext cx="{cx}" cy="{cy}"/></a:xfrm>'
        if prst:
            av = (f'<a:avLst><a:gd name="adj" fmla="val {prst[1]}"/></a:avLst>' if prst[1] is not None
                  else "<a:avLst/>")
            geom = f'<a:prstGeom prst="{prst[0]}">{av}</a:prstGeom>'
        else:
            body = []
            for s in segs:
                P = lambda j: f'<a:pt x="{self.e(s[j]) - ox}" y="{self.e(s[j+1]) - oy}"/>'
                if s[0] == "M":
                    body.append(f"<a:moveTo>{P(1)}</a:moveTo>")
                elif s[0] == "L":
                    body.append(f"<a:lnTo>{P(1)}</a:lnTo>")
                elif s[0] == "C":
                    body.append(f"<a:cubicBezTo>{P(1)}{P(3)}{P(5)}</a:cubicBezTo>")
                elif s[0] == "Q":
                    body.append(f"<a:quadBezTo>{P(1)}{P(3)}</a:quadBezTo>")
                else:
                    body.append("<a:close/>")
            pf = "" if has_fill else ' fill="none"'
            geom = ('<a:custGeom><a:avLst/><a:gdLst/><a:ahLst/><a:cxnLst/>'
                    '<a:rect l="0" t="0" r="r" b="b"/>'
                    f'<a:pathLst><a:path w="{cx}" h="{cy}"{pf}>{"".join(body)}</a:path></a:pathLst>'
                    '</a:custGeom>')
        xml = (f'<p:sp><p:nvSpPr><p:cNvPr id="{sid}" name="{xesc(str(name), True)}"/><p:cNvSpPr/>'
               f'<p:nvPr/></p:nvSpPr><p:spPr>{xf}{geom}{fill}{ln}{eff}</p:spPr></p:sp>')
        return (xml, (ox, oy, ox + cx, oy + cy))

    def math_shape(self, el, m, st, eff=""):
        """A typeset TeX group -> one freeform holding every glyph outline and rule as subpaths of
        a single path (so counters such as the hole of a θ stay open), named after the TeX source,
        which is also the shape's alt text."""
        segs = []

        def collect(node, mm):
            for ch in node:
                tag = local(ch.tag)
                if tag in NOT_DRAWN:
                    continue
                cm = mat_mul(mm, parse_transform(ch.get("transform")))
                if tag == "g":
                    collect(ch, cm)
                elif tag == "path":
                    try:
                        segs.extend(transform_segs(parse_path(ch.get("d") or ""), cm))
                    except ValueError as ex:
                        self.warn[f"unparsable math path skipped ({ex})"] += 1
                elif tag == "rect":
                    w, h = num(ch.get("width")), num(ch.get("height"))
                    if w > 0 and h > 0:
                        segs.extend(transform_segs(rect_segs(num(ch.get("x")), num(ch.get("y")), w, h, 0, 0), cm))
        collect(el, m)
        pts = [(s[j], s[j+1]) for s in segs if s[0] != "Z" for j in range(1, len(s), 2)]
        if not pts:
            return None
        bx0, by0 = min(p[0] for p in pts), min(p[1] for p in pts)
        bx1, by1 = max(p[0] for p in pts), max(p[1] for p in pts)
        fill, _ = self.paint_xml(st.get("fill", "black"), st["_op"]*float(st.get("fill-opacity", 1)), st,
                                 (bx0, by0, bx1, by1))
        ox, oy = self.e(bx0), self.e(by0)
        cx, cy = max(1, self.e(bx1) - ox), max(1, self.e(by1) - oy)
        body = []
        for s in segs:
            P = lambda j: f'<a:pt x="{self.e(s[j]) - ox}" y="{self.e(s[j+1]) - oy}"/>'
            if s[0] == "M":
                body.append(f"<a:moveTo>{P(1)}</a:moveTo>")
            elif s[0] == "L":
                body.append(f"<a:lnTo>{P(1)}</a:lnTo>")
            elif s[0] == "C":
                body.append(f"<a:cubicBezTo>{P(1)}{P(3)}{P(5)}</a:cubicBezTo>")
            elif s[0] == "Q":
                body.append(f"<a:quadBezTo>{P(1)}{P(3)}</a:quadBezTo>")
            else:
                body.append("<a:close/>")
        tex = el.get("data-a2f-tex") or ""
        sid = self.nid()
        geom = ('<a:custGeom><a:avLst/><a:gdLst/><a:ahLst/><a:cxnLst/><a:rect l="0" t="0" r="r" b="b"/>'
                f'<a:pathLst><a:path w="{cx}" h="{cy}">{"".join(body)}</a:path></a:pathLst></a:custGeom>')
        xml = (f'<p:sp><p:nvSpPr><p:cNvPr id="{sid}" name="{xesc(("Math: " + tex)[:120], True)}" '
               f'descr="{xesc(tex, True)}"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr>'
               f'<a:xfrm><a:off x="{ox}" y="{oy}"/><a:ext cx="{cx}" cy="{cy}"/></a:xfrm>{geom}{fill}'
               f'<a:ln><a:noFill/></a:ln>{eff}</p:spPr></p:sp>')
        return (xml, (ox, oy, ox + cx, oy + cy))

    def straight(self, sid, name, segs, ln, eff):
        """A single straight stroke -> PowerPoint's own line shape, not a freeform: its two ends
        can be dragged in PowerPoint, and viewers that skip arrowheads on freeforms (such as macOS
        QuickLook) still draw them on lines. The preset line runs from the box's
        top-left to bottom-right; flipH / flipV make it start where the SVG stroke starts."""
        (_, x1, y1), (_, x2, y2) = segs
        ox, oy = self.e(min(x1, x2)), self.e(min(y1, y2))
        cx, cy = self.e(max(x1, x2)) - ox, self.e(max(y1, y2)) - oy
        flip = (' flipH="1"' if x2 < x1 else "") + (' flipV="1"' if y2 < y1 else "")
        xml = (f'<p:cxnSp><p:nvCxnSpPr><p:cNvPr id="{sid}" name="{xesc(str(name), True)}"/>'
               f'<p:cNvCxnSpPr/><p:nvPr/></p:nvCxnSpPr><p:spPr><a:xfrm{flip}><a:off x="{ox}" '
               f'y="{oy}"/><a:ext cx="{cx}" cy="{cy}"/></a:xfrm><a:prstGeom prst="line"><a:avLst/>'
               f'</a:prstGeom>{ln}{eff}</p:spPr></p:cxnSp>')
        return (xml, (ox, oy, ox + cx, oy + cy))

    # --- text
    def text(self, el, m, st):
        """One text box per line; a line is the <text> itself or a <tspan> carrying its own x/y.
        Inline tspans become runs. SVG positions text by its BASELINE, PowerPoint by the box top,
        so the box is lifted by ASCENT em."""
        lines = []

        def new_line(x, y, anchor):
            lines.append(dict(x=x, y=y, anchor=anchor, runs=[]))

        new_line(num(el.get("x")), num(el.get("y")) + num(el.get("dy"), 0, st["font-size"]),
                 st.get("text-anchor", "start"))

        def walk(node, s, shift):
            if node.text:
                lines[-1]["runs"].append((node.text, s, shift))
            for ch in node:
                if local(ch.tag) in ("tspan", "a", "textPath"):
                    cs, cown = self.compute(ch, s)
                    bs = cown.get("baseline-shift")
                    csh = shift
                    if bs in ("sub", "super"):
                        csh = bs
                    elif bs and bs != "baseline":
                        v = num(bs, 0, s["font-size"])
                        csh = "super" if v > 0 else "sub" if v < 0 else shift
                    if ch.get("x") is not None or ch.get("y") is not None:
                        last = lines[-1]
                        new_line(num(ch.get("x"), last["x"]),
                                 num(ch.get("y"), last["y"]) + num(ch.get("dy"), 0, cs["font-size"]),
                                 cs.get("text-anchor", last["anchor"]))
                    walk(ch, cs, csh)
                if ch.tail:
                    lines[-1]["runs"].append((ch.tail, s, shift))
        walk(el, st, None)

        out = []
        for ln in lines:
            runs = []
            for t, s, sh in ln["runs"]:
                t = re.sub(r"\s+", " ", t)
                if (not runs or runs[-1][0].endswith(" ")) and t.startswith(" "):
                    t = t[1:]
                if t:
                    runs.append((t, s, sh))
            if runs:
                runs[-1] = (runs[-1][0].rstrip(), *runs[-1][1:])
            runs = [r for r in runs if r[0]]
            if runs:
                out.append(self.text_box(ln, runs, m, st))
        return out

    def text_box(self, ln, runs, m, st):
        sc = mat_scale(m)
        plain = [s["font-size"] for _, s, sh in runs if sh is None]
        fs = max(plain) if plain else runs[0][1]["font-size"]
        # only a centring aid: wrap="none" means the text never reflows to this width
        width = sum(len(t)*s["font-size"]*(0.62 if is_bold(s) else 0.56) for t, s, _ in runs)*1.15 + 4
        height = fs*1.3
        anchor = ln["anchor"]
        lx = ln["x"] - (width/2 if anchor == "middle" else width if anchor == "end" else 0)
        db = st.get("dominant-baseline", "auto")
        lift = ASCENT - {"middle": 0.3, "central": 0.35, "hanging": 0.8,
                         "text-before-edge": 0.9}.get(db, 0.0)
        ly = ln["y"] - lift*fs
        ccx, ccy = apply(m, lx + width/2, ly + height/2)            # box centre -> slide space
        w, h = width*sc, height*sc
        rot = math.degrees(math.atan2(m[1], m[0]))
        ox, oy = self.e(ccx - w/2), self.e(ccy - h/2)
        cx, cy = self.e(w), self.e(h)
        rattr = f' rot="{int(round(rot*60000))}"' if abs(rot) > 0.05 else ""
        algn = {"middle": "ctr", "end": "r"}.get(anchor, "l")
        rx = []
        for t, s, sh in runs:
            size = (fs if sh else s["font-size"])*sc              # sub/sup: app shrinks it itself
            flags = (' b="1"' if is_bold(s) else "") + \
                    (' i="1"' if s.get("font-style") in ("italic", "oblique") else "")
            col = parse_color(s.get("fill", "black"), "000000")
            if col is None or col[0] == "url":
                col = ("000000", 1.0) if col is None else ("26303A", 1.0)
            a = col[1]*s["_op"]*float(s.get("fill-opacity", 1))
            base = ' baseline="-25000"' if sh == "sub" else ' baseline="30000"' if sh == "super" else ""
            ls = num(s.get("letter-spacing"), 0.0)*sc
            spc = f' spc="{int(round(ls*self.k/EMU_PER_PT*100))}"' if abs(ls) > 1e-6 else ""
            face = xesc(pick_font(s.get("font-family"), self.font_policy), True)
            rx.append(f'<a:r><a:rPr lang="en-US" sz="{max(100, int(round(size*self.k/EMU_PER_PT*100)))}"'
                      f'{flags}{base}{spc} dirty="0">'
                      f'{solid(col[0], a)}<a:latin typeface="{face}"/><a:cs typeface="{face}"/>'
                      f'</a:rPr><a:t>{xesc(t)}</a:t></a:r>')
        sid = self.nid()
        preview = xesc("".join(t for t, _, _ in runs)[:40], True)
        xml = (f'<p:sp><p:nvSpPr><p:cNvPr id="{sid}" name="Text {sid}: {preview}"/>'
               f'<p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm{rattr}><a:off x="{ox}" '
               f'y="{oy}"/><a:ext cx="{cx}" cy="{cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/>'
               f'</a:prstGeom><a:noFill/></p:spPr><p:txBody><a:bodyPr wrap="none" lIns="0" tIns="0" '
               f'rIns="0" bIns="0" anchor="t" rtlCol="0"><a:noAutofit/></a:bodyPr><a:lstStyle/>'
               f'<a:p><a:pPr algn="{algn}"/>{"".join(rx)}</a:p></p:txBody></p:sp>')
        return (xml, (ox, oy, ox + cx, oy + cy))

    # --- images
    def image(self, el, m, st):
        href = el.get("href") or el.get("{http://www.w3.org/1999/xlink}href") or ""
        data, ext = None, None
        mm = re.match(r"data:image/(png|jpe?g|gif|webp);base64,(.*)$", href.strip(), re.S)
        if mm:
            data, ext = base64.b64decode(re.sub(r"\s+", "", mm.group(2))), mm.group(1).replace("jpg", "jpeg")
        elif href and not href.startswith(("http:", "https:", "data:")):
            data, ext = read_local_image(os.path.join(self.base_dir, href))
        if data and ext == "webp":
            try:
                import io
                from PIL import Image
                buf = io.BytesIO()
                Image.open(io.BytesIO(data)).save(buf, format="PNG")
                data, ext = buf.getvalue(), "png"
            except Exception:
                data, ext = None, None
        if not data or not ext:
            self.warn["image skipped (not an embedded/local PNG/JPEG/GIF/WebP)"] += 1
            return None
        x, y, w, h = num(el.get("x")), num(el.get("y")), num(el.get("width")), num(el.get("height"))
        if w <= 0 or h <= 0:
            return None
        iw, ih = image_size(data, ext) or (w, h)
        par = (el.get("preserveAspectRatio") or "xMidYMid meet").split()
        crop = ""
        if par[0] != "none":
            slice_ = len(par) > 1 and par[1] == "slice"
            s = max(w/iw, h/ih) if slice_ else min(w/iw, h/ih)
            dw, dh = iw*s, ih*s
            ax = 0 if "xMin" in par[0] else 1 if "xMax" in par[0] else 0.5
            ay = 0 if "YMin" in par[0] else 1 if "YMax" in par[0] else 0.5
            if slice_:                                    # crop the overflow via srcRect
                l, t = (dw - w)*ax/dw, (dh - h)*ay/dh
                r, b = (dw - w)*(1 - ax)/dw, (dh - h)*(1 - ay)/dh
                crop = (f'<a:srcRect l="{int(l*100000)}" t="{int(t*100000)}" r="{int(r*100000)}" '
                        f'b="{int(b*100000)}"/>')
            else:
                x, y, w, h = x + (w - dw)*ax, y + (h - dh)*ay, dw, dh
        (x0, y0), (x1, y1) = apply(m, x, y), apply(m, x + w, y + h)
        x0, x1, y0, y1 = min(x0, x1), max(x0, x1), min(y0, y1), max(y0, y1)
        if self.clip and not crop and x1 > x0 and y1 > y0:       # crop to the clip around it
            k0, l0, k1, l1 = (v / self.k for v in self.clip)
            nx0, ny0, nx1, ny1 = max(x0, k0), max(y0, l0), min(x1, k1), min(y1, l1)
            if nx1 <= nx0 or ny1 <= ny0:
                return None
            if (nx0 - x0) + (x1 - nx1) > 0.002 * (x1 - x0) or (ny0 - y0) + (y1 - ny1) > 0.002 * (y1 - y0):
                f = lambda v, d: int(round(100000 * v / d))
                crop = (f'<a:srcRect l="{f(nx0 - x0, x1 - x0)}" t="{f(ny0 - y0, y1 - y0)}" '
                        f'r="{f(x1 - nx1, x1 - x0)}" b="{f(y1 - ny1, y1 - y0)}"/>')
                x0, y0, x1, y1 = nx0, ny0, nx1, ny1
        n = len(self.media) + 1
        self.media.append((f"image{n}.{ext}", data, ext))
        sid = self.nid()
        ox, oy, cx, cy = self.e(x0), self.e(y0), max(1, self.e(x1 - x0)), max(1, self.e(y1 - y0))
        # Preserve rounded-rect <clipPath> on embedded images via native PowerPoint roundRect geometry
        geom_xml = '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom>'
        cp_attr = el.get("clip-path") or ""
        cp_m = re.search(r"url\(#([^)]+)\)", cp_attr)
        if cp_m and cp_m.group(1) in self.defs:
            cp_el = self.defs[cp_m.group(1)]
            for ch in cp_el:
                if local(ch.tag) == "rect":
                    rx_v = num(ch.get("rx"))
                    if rx_v > 0 and min(w, h) > 0:
                        adj = max(1000, min(50000, int(round((rx_v / min(w, h)) * 100000))))
                        geom_xml = f'<a:prstGeom prst="roundRect"><a:avLst><a:gd name="adj" fmla="val {adj}"/></a:avLst></a:prstGeom>'
                    break
        xml = (f'<p:pic><p:nvPicPr><p:cNvPr id="{sid}" name="Picture {sid}"/><p:cNvPicPr>'
               f'<a:picLocks noChangeAspect="1"/></p:cNvPicPr><p:nvPr/></p:nvPicPr><p:blipFill>'
               f'<a:blip r:embed="rIdImg{n}"/>{crop}<a:stretch><a:fillRect/></a:stretch></p:blipFill>'
               f'<p:spPr><a:xfrm><a:off x="{ox}" y="{oy}"/><a:ext cx="{cx}" cy="{cy}"/></a:xfrm>'
               f'{geom_xml}</p:spPr></p:pic>')
        return (xml, (ox, oy, ox + cx, oy + cy))


MAX_IMAGE_BYTES = 32 * 1024 * 1024   # the compiler's limit for an asset image file


def image_kind(data):
    """'png' | 'jpeg' | 'gif' | 'webp' from the file's leading bytes, else None."""
    if data[:8] == b"\x89PNG\r\n\x1a\n":
        return "png"
    if data[:3] == b"\xff\xd8\xff":
        return "jpeg"
    if data[:6] in (b"GIF87a", b"GIF89a"):
        return "gif"
    if data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return "webp"
    return None


def read_local_image(p):
    """(bytes, kind) of a linked image file, or (None, None). Only a regular file of at most 32 MB is
    read (a FIFO or device would block, a directory cannot be read); its kind comes from its bytes."""
    try:
        fd = os.open(p, os.O_RDONLY | getattr(os, "O_NONBLOCK", 0) | getattr(os, "O_BINARY", 0))
    except OSError:
        return None, None
    try:
        st = os.fstat(fd)
        if not stat.S_ISREG(st.st_mode) or st.st_size > MAX_IMAGE_BYTES:
            return None, None
        chunks, size = [], 0
        while True:
            chunk = os.read(fd, min(1 << 20, MAX_IMAGE_BYTES + 1 - size))
            if not chunk:
                break
            chunks.append(chunk)
            size += len(chunk)
            if size > MAX_IMAGE_BYTES:
                return None, None
    except OSError:
        return None, None
    finally:
        os.close(fd)
    data = b"".join(chunks)
    kind = image_kind(data)
    return (data, kind) if kind else (None, None)


def clr(hexv, alpha):
    a = max(0.0, min(1.0, alpha))
    if a >= 0.999:
        return f'<a:srgbClr val="{hexv}"/>'
    return f'<a:srgbClr val="{hexv}"><a:alpha val="{int(round(a*100000))}"/></a:srgbClr>'


def solid(hexv, alpha):
    return f"<a:solidFill>{clr(hexv, alpha)}</a:solidFill>"


def image_size(data, ext):
    try:
        if ext == "png" and data[:8] == b"\x89PNG\r\n\x1a\n":
            return struct.unpack(">II", data[16:24])
        if ext == "gif":
            return struct.unpack("<HH", data[6:10])
        if ext == "jpeg":
            i = 2
            while i < len(data) - 9:
                if data[i] != 0xFF:
                    i += 1
                    continue
                marker, seglen = data[i+1], struct.unpack(">H", data[i+2:i+4])[0]
                if marker in (0xC0, 0xC1, 0xC2):
                    h, w = struct.unpack(">HH", data[i+5:i+9])
                    return (w, h)
                i += 2 + seglen
    except struct.error:
        pass
    return None


# ----------------------------------------------------------------------------- input
def load_svg(path):
    """-> (svg root element, all <style> text in the file — HTML head and inside the SVG)."""
    with open(path, encoding="utf-8") as fh:
        raw = fh.read()
    css = "\n".join(re.findall(r"<style[^>]*>(.*?)</style>", raw, re.S))
    if not path.lower().endswith(".svg"):
        a = raw.find("<svg")
        b = raw.rfind("</svg>")
        if a < 0 or b < 0:
            sys.exit(f"export_pptx: no inline <svg> found in {path}")
        raw = raw[a:b + 6]
        # HTML named entities (&nbsp; &middot; …) are not XML; turn them into numeric references
        raw = re.sub(r"&([a-zA-Z][a-zA-Z0-9]*);",
                     lambda mm: mm.group(0) if mm.group(1) in ("lt", "gt", "amp", "quot", "apos")
                     else f"&#{name2codepoint[mm.group(1)]};" if mm.group(1) in name2codepoint
                     else mm.group(0), raw)
    head = raw[:raw.find(">") + 1]
    if "xlink:" in raw and "xmlns:xlink" not in head:
        raw = raw.replace("<svg", '<svg xmlns:xlink="http://www.w3.org/1999/xlink"', 1)
    try:
        root = ET.fromstring(raw)
    except ET.ParseError as ex:
        sys.exit(f"export_pptx: the SVG is not well-formed XML ({ex}). Write the figure's SVG out "
                 f"directly (Fig.svg()) and export that.")
    if local(root.tag) != "svg":
        root = next((el for el in root.iter() if local(el.tag) == "svg"), None)
        if root is None:
            sys.exit("export_pptx: no <svg> element")
    return root, css


def convert(src, out, width_in=None, font_policy="portable", groups=False):
    root, css = load_svg(src)
    vb = [float(t) for t in re.split(r"[\s,]+", (root.get("viewBox") or "").strip()) if t]
    if len(vb) == 4:
        minx, miny, W, H = vb
    else:
        minx = miny = 0.0
        W, H = num(root.get("width"), 800), num(root.get("height"), 600)
    k = EMU_PER_IN/PX_PER_IN
    phys = re.match(r"^\s*([0-9.]+)\s*(mm|cm|in|pt)\s*$", root.get("width") or "")
    if width_in:
        k = width_in*EMU_PER_IN/W
    elif phys:
        k = float(phys.group(1))*PX_PER_UNIT[phys.group(2)]/PX_PER_IN*EMU_PER_IN/W
    physical = bool(width_in or phys)
    big = max(W, H)*k
    small = min(W, H)*k
    if big > SLIDE_MAX:
        k *= SLIDE_MAX/big
    elif small < SLIDE_MIN and not physical:
        k *= min(SLIDE_MIN/small, SLIDE_MAX/(max(W, H)*k))
    conv = Converter(root, os.path.dirname(os.path.abspath(src)), k, font_policy, groups, css)
    st0 = {"fill": "black", "stroke": "none", "stroke-width": "1", "font-size": 16.0,
           "font-family": "Arial", "text-anchor": "start", "_op": 1.0}
    st0, _ = conv.compute(root, st0)          # the <svg>'s own styles inherit (e.g. .fig's font)
    m0 = (1, 0, 0, 1, -minx, -miny)
    kids = list(root)
    # A full-canvas, unstroked first rect is the figure background: make it the slide
    # background, so it is not a giant shape that swallows every click when editing.
    first = next((c for c in kids if local(c.tag) not in NOT_DRAWN), None)
    if first is not None and local(first.tag) == "rect":
        fs_ = conv.style(first)
        full = (num(first.get("x")) <= minx + 0.5 and num(first.get("y")) <= miny + 0.5 and
                num(first.get("width")) >= W - 0.5 and num(first.get("height")) >= H - 0.5)
        col = parse_color(fs_.get("fill", "black"))
        if full and col and col[0] != "url" and not parse_color(fs_.get("stroke")) and "transform" not in fs_:
            conv.bg = col[0]
            kids.remove(first)
    shapes = []
    for ch in kids:
        conv.walk(ch, m0, st0, shapes)
    cx, cy = int(round(W*k)), int(round(H*k))
    if physical:
        # Keep the figure 1:1; a side below PowerPoint's 1 in minimum gets a margin instead.
        cx, cy = max(cx, SLIDE_MIN), max(cy, SLIDE_MIN)
    write_pptx(out, cx, cy, "".join(s[0] for s in shapes), conv.bg or "FFFFFF", conv.media,
               os.path.splitext(os.path.basename(src))[0])
    return conv, (cx, cy)


# ----------------------------------------------------------------------------- package
THEME = f'''<a:theme xmlns:a="{NS_A}" name="Figure"><a:themeElements><a:clrScheme name="Figure">
<a:dk1><a:srgbClr val="000000"/></a:dk1><a:lt1><a:srgbClr val="FFFFFF"/></a:lt1>
<a:dk2><a:srgbClr val="26303A"/></a:dk2><a:lt2><a:srgbClr val="EEF1F5"/></a:lt2>
<a:accent1><a:srgbClr val="D8623F"/></a:accent1><a:accent2><a:srgbClr val="3B4E8C"/></a:accent2>
<a:accent3><a:srgbClr val="2C8C8C"/></a:accent3><a:accent4><a:srgbClr val="7A8593"/></a:accent4>
<a:accent5><a:srgbClr val="8E2434"/></a:accent5><a:accent6><a:srgbClr val="A5A5A5"/></a:accent6>
<a:hlink><a:srgbClr val="0563C1"/></a:hlink><a:folHlink><a:srgbClr val="954F72"/></a:folHlink>
</a:clrScheme><a:fontScheme name="Figure"><a:majorFont><a:latin typeface="Georgia"/><a:ea typeface=""/>
<a:cs typeface=""/></a:majorFont><a:minorFont><a:latin typeface="Georgia"/><a:ea typeface=""/>
<a:cs typeface=""/></a:minorFont></a:fontScheme><a:fmtScheme name="Figure"><a:fillStyleLst>
<a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill>
<a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:fillStyleLst><a:lnStyleLst>
<a:ln w="6350"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln>
<a:ln w="12700"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln>
<a:ln w="19050"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln></a:lnStyleLst>
<a:effectStyleLst><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle>
<a:effectStyle><a:effectLst/></a:effectStyle></a:effectStyleLst><a:bgFillStyleLst>
<a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill>
<a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:bgFillStyleLst></a:fmtScheme></a:themeElements>
<a:objectDefaults/><a:extraClrSchemeLst/></a:theme>'''

EMPTY_TREE = ('<p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>'
              '<p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/>'
              '<a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>')
CT = "application/vnd.openxmlformats-officedocument.presentationml"


def rels(items):
    body = "".join(f'<Relationship Id="{i}" Type="{t}" Target="{tg}"/>' for i, t, tg in items)
    return ('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns='
            f'"http://schemas.openxmlformats.org/package/2006/relationships">{body}</Relationships>')


def write_pptx(out, cx, cy, shapes_xml, bg, media, title):
    X = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
    exts = sorted({e for _, _, e in media})
    parts = {
        "[Content_Types].xml": X + (
            '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
            '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
            '<Default Extension="xml" ContentType="application/xml"/>'
            + "".join(f'<Default Extension="{e}" ContentType="image/{e}"/>' for e in exts) +
            f'<Override PartName="/ppt/presentation.xml" ContentType="{CT}.presentation.main+xml"/>'
            f'<Override PartName="/ppt/slideMasters/slideMaster1.xml" ContentType="{CT}.slideMaster+xml"/>'
            f'<Override PartName="/ppt/slideLayouts/slideLayout1.xml" ContentType="{CT}.slideLayout+xml"/>'
            f'<Override PartName="/ppt/slides/slide1.xml" ContentType="{CT}.slide+xml"/>'
            '<Override PartName="/ppt/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/>'
            f'<Override PartName="/ppt/presProps.xml" ContentType="{CT}.presProps+xml"/>'
            f'<Override PartName="/ppt/viewProps.xml" ContentType="{CT}.viewProps+xml"/>'
            f'<Override PartName="/ppt/tableStyles.xml" ContentType="{CT}.tableStyles+xml"/>'
            '<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>'
            '<Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/>'
            '</Types>'),
        "_rels/.rels": rels([
            ("rId1", f"{REL}/officeDocument", "ppt/presentation.xml"),
            ("rId2", "http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties",
             "docProps/core.xml"),
            ("rId3", f"{REL}/extended-properties", "docProps/app.xml")]),
        "docProps/core.xml": X + (
            '<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" '
            'xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" '
            'xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">'
            f'<dc:title>{xesc(title)}</dc:title></cp:coreProperties>'),
        "docProps/app.xml": X + (
            '<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties">'
            '<Application>export_pptx.py</Application><Slides>1</Slides></Properties>'),
        "ppt/presentation.xml": X + (
            f'<p:presentation {NSDECL} saveSubsetFonts="1">'
            '<p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst>'
            '<p:sldIdLst><p:sldId id="256" r:id="rId2"/></p:sldIdLst>'
            f'<p:sldSz cx="{cx}" cy="{cy}"/><p:notesSz cx="6858000" cy="9144000"/></p:presentation>'),
        "ppt/_rels/presentation.xml.rels": rels([
            ("rId1", f"{REL}/slideMaster", "slideMasters/slideMaster1.xml"),
            ("rId2", f"{REL}/slide", "slides/slide1.xml"),
            ("rId3", f"{REL}/theme", "theme/theme1.xml"),
            ("rId4", f"{REL}/presProps", "presProps.xml"),
            ("rId5", f"{REL}/viewProps", "viewProps.xml"),
            ("rId6", f"{REL}/tableStyles", "tableStyles.xml")]),
        "ppt/presProps.xml": X + f'<p:presentationPr {NSDECL}/>',
        "ppt/viewProps.xml": X + f'<p:viewPr {NSDECL}><p:gridSpacing cx="76200" cy="76200"/></p:viewPr>',
        "ppt/tableStyles.xml": X + (f'<a:tblStyleLst xmlns:a="{NS_A}" '
                                    'def="{5C22544A-7EE6-4342-B048-85BDC9FD1C3A}"/>'),
        "ppt/theme/theme1.xml": X + THEME,
        "ppt/slideMasters/slideMaster1.xml": X + (
            f'<p:sldMaster {NSDECL}><p:cSld>{EMPTY_TREE}</p:spTree></p:cSld>'
            '<p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" '
            'accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" '
            'folHlink="folHlink"/><p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/>'
            '</p:sldLayoutIdLst><p:txStyles><p:titleStyle><a:lvl1pPr><a:defRPr sz="3200"/></a:lvl1pPr>'
            '</p:titleStyle><p:bodyStyle><a:lvl1pPr><a:defRPr sz="1800"/></a:lvl1pPr></p:bodyStyle>'
            '<p:otherStyle><a:lvl1pPr><a:defRPr sz="1800"/></a:lvl1pPr></p:otherStyle></p:txStyles>'
            '</p:sldMaster>'),
        "ppt/slideMasters/_rels/slideMaster1.xml.rels": rels([
            ("rId1", f"{REL}/slideLayout", "../slideLayouts/slideLayout1.xml"),
            ("rId2", f"{REL}/theme", "../theme/theme1.xml")]),
        "ppt/slideLayouts/slideLayout1.xml": X + (
            f'<p:sldLayout {NSDECL} type="blank" preserve="1"><p:cSld name="Blank">{EMPTY_TREE}'
            '</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sldLayout>'),
        "ppt/slideLayouts/_rels/slideLayout1.xml.rels": rels([
            ("rId1", f"{REL}/slideMaster", "../slideMasters/slideMaster1.xml")]),
        "ppt/slides/slide1.xml": X + (
            f'<p:sld {NSDECL}><p:cSld><p:bg><p:bgPr>{solid(bg, 1)}<a:effectLst/></p:bgPr></p:bg>'
            f'{EMPTY_TREE}{shapes_xml}</p:spTree></p:cSld>'
            '<p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>'),
        "ppt/slides/_rels/slide1.xml.rels": rels(
            [("rId1", f"{REL}/slideLayout", "../slideLayouts/slideLayout1.xml")] +
            [(f"rIdImg{i+1}", f"{REL}/image", f"../media/{name}") for i, (name, _, _) in enumerate(media)]),
    }
    with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr("[Content_Types].xml", parts.pop("[Content_Types].xml"))   # first, by convention
        for name, body in parts.items():
            z.writestr(name, body)
        for name, data, _ in media:
            z.writestr(f"ppt/media/{name}", data)


def verify_pptx(path):
    """Structural self-check of the written package — the figlayout.verify() of this script."""
    problems = []
    z = zipfile.ZipFile(path)
    names = set(z.namelist())
    for req in ("[Content_Types].xml", "_rels/.rels", "ppt/presentation.xml", "ppt/slides/slide1.xml",
                "ppt/slideMasters/slideMaster1.xml", "ppt/slideLayouts/slideLayout1.xml",
                "ppt/theme/theme1.xml"):
        if req not in names:
            problems.append(f"missing part {req}")
    for n in names:
        if n.endswith((".xml", ".rels")):
            try:
                ET.fromstring(z.read(n))
            except ET.ParseError as ex:
                problems.append(f"{n}: not well-formed ({ex})")
    slide = z.read("ppt/slides/slide1.xml").decode()
    ids = re.findall(r'<p:cNvPr id="(\d+)"', slide)
    if len(ids) != len(set(ids)):
        problems.append("duplicate shape ids")
    rel = z.read("ppt/slides/_rels/slide1.xml.rels").decode()
    for rid in set(re.findall(r'r:embed="([^"]+)"', slide)):
        if f'Id="{rid}"' not in rel:
            problems.append(f"image relationship {rid} missing")
    counts = dict(shapes=slide.count("<p:sp>"), lines=slide.count("<p:cxnSp>"),
                  groups=slide.count("<p:grpSp>"),
                  pictures=slide.count("<p:pic>"), text_runs=slide.count("<a:t>"))
    return problems, counts


def main():
    ap = argparse.ArgumentParser(description="SVG/HTML figure -> editable PPTX of native shapes")
    ap.add_argument("src", help="figure .svg, or .html holding one inline <svg>")
    ap.add_argument("-o", "--out", help="output .pptx (default: next to the input)")
    ap.add_argument("--width-in", type=float, help="slide width in inches (default: the SVG's physical "
                    "width, e.g. width=\"174mm\"; for a px-sized SVG, 1 px = 1/96 in)")
    ap.add_argument("--font-policy", choices=("portable", "first"), default="portable",
                    help="portable: first family in each CSS stack that ships with Office "
                    "(default); first: keep the first-listed family")
    ap.add_argument("--groups", action="store_true",
                    help="keep SVG <g> as PowerPoint groups. Off by default: macOS QuickLook (Finder"
                    "/Mail previews) shrinks grouped freeforms to nothing, so a grouped figure looks "
                    "broken there; PowerPoint and LibreOffice are fine either way")
    a = ap.parse_args()
    out = a.out or os.path.splitext(a.src)[0] + ".pptx"
    conv, (cx, cy) = convert(a.src, out, a.width_in, a.font_policy, a.groups)
    problems, counts = verify_pptx(out)
    print(f"wrote {out}  ({cx/EMU_PER_IN:.2f} x {cy/EMU_PER_IN:.2f} in)  "
          + "  ".join(f"{k}={v}" for k, v in counts.items()))
    for msg, n in sorted(conv.warn.items()):
        print(f"  not exported faithfully: {msg}  ×{n}", file=sys.stderr)
    if problems:
        for p in problems:
            print(f"  PACKAGE PROBLEM: {p}", file=sys.stderr)
        sys.exit(1)


if __name__ == "__main__":
    main()
