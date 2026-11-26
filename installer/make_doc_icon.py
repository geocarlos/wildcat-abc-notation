"""Generate the Explorer icon for ABC files (assets/abc-file.ico).

A document page with a folded corner and a badge holding a beamed pair of eighth notes. The app
itself keeps the Wildcat icon; this one is only used for .abc files.

Run:  uv run --with pillow python installer/make_doc_icon.py [preview.png]
"""
import sys
from pathlib import Path

from PIL import Image, ImageDraw

OUT = Path(__file__).resolve().parent.parent / "src" / "wildcat_abc_notation" / "assets" / "abc-file.ico"
SIZES = [16, 20, 24, 32, 40, 48, 64, 96, 128, 256]
SS = 8  # supersampling factor

INK = (27, 26, 31, 255)        # #1B1A1F, matches the logo outline
PAGE = (255, 255, 255, 255)
FOLD = (226, 228, 233, 255)
ACCENT = (240, 138, 28, 255)   # #F08A1C, the logo's fur orange
WHITE = (255, 255, 255, 255)


def render(size: int) -> Image.Image:
    px = size * SS
    k = px / 256  # design is on a 256 grid
    img = Image.new("RGBA", (px, px), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)

    def p(*pts):
        return [(x * k, y * k) for x, y in pts]

    stroke = max(10 * k, SS * 1.0)

    # Page with folded top-right corner.
    left, top, right, bottom, fold = 40, 12, 216, 244, 56
    page = p((left, top), (right - fold, top), (right, top + fold), (right, bottom), (left, bottom))
    d.polygon(page, fill=PAGE)
    d.line(page + [page[0]], fill=INK, width=round(stroke), joint="curve")
    corner = p((right - fold, top), (right - fold, top + fold), (right, top + fold))
    d.polygon(corner, fill=FOLD)
    d.line(corner + [corner[0]], fill=INK, width=round(stroke), joint="curve")

    # Badge overlapping the lower half of the page.
    d.rounded_rectangle(p((14, 108), (242, 232)), radius=18 * k, fill=INK)

    # Two beamed eighth notes: oval heads, stems on the right of each head, a thick sloped beam.
    def head(cx, cy):
        d.ellipse([(cx - 21) * k, (cy - 15) * k, (cx + 21) * k, (cy + 15) * k], fill=WHITE)

    head(76, 202)
    head(166, 190)
    sw = 9  # stem width
    x1, x2 = 76 + 21 - sw, 166 + 21 - sw     # stem left edges
    d.rectangle([x1 * k, 138 * k, (x1 + sw) * k, 200 * k], fill=WHITE)
    d.rectangle([x2 * k, 126 * k, (x2 + sw) * k, 188 * k], fill=WHITE)
    d.polygon(p((x1, 134), (x2 + sw, 122), (x2 + sw, 146), (x1, 158)), fill=ACCENT)

    return img.resize((size, size), Image.LANCZOS)


def main() -> None:
    images = [render(s) for s in SIZES]
    big = images[-1]
    big.save(OUT, format="ICO", sizes=[(s, s) for s in SIZES], append_images=images[:-1])
    print(f"wrote {OUT}")
    if len(sys.argv) > 1:  # preview strip on a grey background
        strip = Image.new("RGBA", (256 + 128 + 64 + 32 + 16 + 80, 270), (200, 200, 205, 255))
        x = 5
        for s in (256, 128, 64, 32, 16):
            strip.alpha_composite(images[SIZES.index(s)], (x, 5))
            x += s + 15
        strip.save(sys.argv[1])


if __name__ == "__main__":
    main()
