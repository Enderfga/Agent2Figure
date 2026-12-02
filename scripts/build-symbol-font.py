"""Subset DejaVu Sans to the symbol/math blocks and rename the family to 'A2F Symbols'.

Usage: build-symbol-font.py <DejaVuSans[-Bold].ttf> <A2FSymbols-Regular|Bold.ttf> <Regular|Bold>
"""
import sys
from fontTools import subset
from fontTools.ttLib import TTFont

RANGES = [
    (0x0300, 0x036F),  # combining diacritical marks
    (0x2000, 0x206F),  # general punctuation (spaces, dashes, primes, ellipsis)
    (0x2070, 0x209F),  # super/subscripts
    (0x20A0, 0x20CF),  # currency symbols (₹ ₸)
    (0x20D0, 0x20FF),  # combining marks for symbols (vector arrow)
    (0x2100, 0x214F),  # letterlike (ℝ ℕ ℒ ℓ)
    (0x2150, 0x218F),  # number forms (⅓ ⅕ Ⅳ)
    (0x2190, 0x21FF),  # arrows
    (0x2200, 0x22FF),  # mathematical operators
    (0x2300, 0x23FF),  # misc technical
    (0x2460, 0x24FF),  # enclosed alphanumerics (① ② ③ step markers)
    (0x25A0, 0x25FF),  # geometric shapes
    (0x2600, 0x26FF),  # misc symbols (★ ☆)
    (0x2700, 0x27BF),  # dingbats (✓ ✗)
    (0x27C0, 0x27EF),  # misc math symbols A (⟨ ⟩)
    (0x27F0, 0x27FF),  # supplemental arrows A
    (0x2900, 0x297F),  # supplemental arrows B
    (0x2980, 0x29FF),  # misc math symbols B
    (0x2A00, 0x2AFF),  # supplemental math operators
    (0x2B00, 0x2BFF),  # misc symbols and arrows
    (0x1D400, 0x1D7FF),  # mathematical alphanumeric symbols (𝔼)
]

src, dst, style = sys.argv[1], sys.argv[2], sys.argv[3]
font = TTFont(src)
cmap = font.getBestCmap()
unicodes = [u for lo, hi in RANGES for u in range(lo, hi + 1) if u in cmap] + [0x20]
opts = subset.Options()
opts.layout_features = ['*']
opts.name_IDs = ['*']
opts.name_legacy = True
opts.name_languages = ['*']
opts.notdef_outline = True
opts.glyph_names = False
opts.hinting = False
sub = subset.Subsetter(opts)
sub.populate(unicodes=unicodes)
sub.subset(font)
family = 'A2F Symbols'
full = f'{family} {style}' if style != 'Regular' else family
ps = f'A2FSymbols-{style}'
for rec in font['name'].names:
    if rec.nameID in (1, 16):
        rec.string = family
    elif rec.nameID in (2, 17):
        rec.string = style
    elif rec.nameID == 3:
        rec.string = f'{ps}; subset of DejaVu Sans 2.37'
    elif rec.nameID == 4:
        rec.string = full
    elif rec.nameID == 6:
        rec.string = ps
    elif rec.nameID == 5:
        rec.string = 'Version 2.37; subset for Agent2Figure'
font.save(dst)
print(dst, len(unicodes))
