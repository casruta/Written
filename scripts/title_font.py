"""Make Written Fraktur, the font of the Gothic title, from UnifrakturMaguntia.

    python3 -m pip install fonttools skia-pathops shapely
    python3 scripts/title_font.py UnifrakturMaguntia_400Regular.ttf

The source is in the npm package @expo-google-fonts/unifrakturmaguntia 0.4.1.
Each outline is traced with a slanted broad pen, which makes it bolder and keeps
its points sharp. The spacing is part of each letter's width, because the PDF
and Word don't adjust pairs of letters. The app uses the finished file in
ui/fonts, so this only runs to change the lettering.
"""

import math
import sys
import unicodedata
from pathlib import Path

import pathops
from fontTools.fontBuilder import FontBuilder
from fontTools.pens.basePen import BasePen
from fontTools.pens.ttGlyphPen import TTGlyphPen
from fontTools.ttLib import TTFont
from shapely import MultiPoint, Polygon, union_all
from shapely.affinity import translate

# In parts of the type size.
WIDE, THICK = 0.063, 0.02  # the pen
ANGLE = 38  # its slant in degrees
SPACE = 0.045  # added to the width of each character that has ink

OUT = Path(__file__).resolve().parents[1] / "ui" / "fonts" / "WrittenFraktur.ttf"


class Rings(BasePen):
    """Collect an outline as closed rings of points."""

    def __init__(self, glyphs):
        super().__init__(glyphs)
        self.rings = []

    def _moveTo(self, point):
        self.rings.append([point])

    def _lineTo(self, point):
        self.rings[-1].append(point)

    def _curveToOne(self, b, c, d):
        a = self._getCurrentPoint()
        steps = max(2, math.ceil(math.sqrt(math.dist(a, b) + math.dist(b, c) + math.dist(c, d)) / 2))
        for i in range(1, steps + 1):
            t = i / steps
            u = 1 - t
            weights = (u * u * u, 3 * u * u * t, 3 * u * t * t, t * t * t)
            self.rings[-1].append(
                tuple(sum(w * p[k] for w, p in zip(weights, (a, b, c, d))) for k in (0, 1))
            )


def bolder(glyphs, name, unit):
    path = pathops.Path()
    glyphs[name].draw(path.getPen(glyphSet=glyphs))
    path.simplify()
    pen = Rings(glyphs)
    path.draw(pen)
    shape = Polygon()
    edges = []
    for ring in pen.rings:
        if len(ring) > 2:
            shape = shape.symmetric_difference(Polygon(ring).buffer(0))
            edges += zip(ring, ring[1:] + ring[:1])
    if shape.is_empty:
        return shape
    turn = math.radians(ANGLE)
    along = (math.cos(turn) * WIDE * unit / 2, math.sin(turn) * WIDE * unit / 2)
    across = (-math.sin(turn) * THICK * unit / 2, math.cos(turn) * THICK * unit / 2)
    nib = [(a * along[0] + b * across[0], a * along[1] + b * across[1]) for a in (-1, 1) for b in (-1, 1)]
    swept = [MultiPoint([(p[0] + n[0], p[1] + n[1]) for p in edge for n in nib]).convex_hull for edge in edges]
    return union_all([shape, *swept]).simplify(unit / 2000)


def draw(shape):
    pen = TTGlyphPen(None)
    for part in getattr(shape, "geoms", [shape]):
        if part.is_empty:
            continue
        for ring, clockwise in [(part.exterior, True)] + [(r, False) for r in part.interiors]:
            if Polygon(ring).area < 60:
                continue
            points = list(ring.coords)[:-1]
            if ring.is_ccw == clockwise:
                points.reverse()
            pen.moveTo(points[0])
            for point in points[1:]:
                pen.lineTo(point)
            pen.closePath()
    return pen.glyph()


def make(source, out=OUT):
    font = TTFont(source)
    glyphs = font.getGlyphSet()
    unit = font["head"].unitsPerEm
    # Leave out private codes, controls and lone accents, which need other tables.
    cmap = {
        code: name
        for code, name in font.getBestCmap().items()
        if unicodedata.category(chr(code))[0] not in "CM"
    }
    used = set(cmap.values())
    order = [".notdef"] + [n for n in font.getGlyphOrder() if n in used and n != ".notdef"]
    drawn, widths = {}, {}
    for name in order:
        shape = bolder(glyphs, name, unit)
        extra = 0 if shape.is_empty else SPACE * unit
        drawn[name] = draw(translate(shape, extra / 2))
        widths[name] = round(glyphs[name].width + extra)
    builder = FontBuilder(unit, isTTF=True)
    builder.setupGlyphOrder(order)
    builder.setupCharacterMap(cmap)
    builder.setupGlyf(drawn)
    table = builder.font["glyf"]
    builder.setupHorizontalMetrics({n: (w, getattr(table[n], "xMin", 0)) for n, w in widths.items()})
    ascent, descent = font["hhea"].ascent, font["hhea"].descent
    builder.setupHorizontalHeader(ascent=ascent, descent=descent)
    builder.setupNameTable(
        {
            "copyright": font["name"].getDebugName(0) + " Changed for Written, 2026.",
            "familyName": "Written Fraktur",
            "styleName": "Regular",
            "uniqueFontIdentifier": "Written Fraktur 1",
            "fullName": "Written Fraktur",
            "version": "Version 1.0",
            "psName": "WrittenFraktur-Regular",
            "licenseDescription": "This Font Software is licensed under the SIL Open Font License, Version 1.1.",
            "licenseInfoURL": "https://openfontlicense.org",
        }
    )
    top = max(getattr(table[n], "yMax", 0) for n in order)
    bottom = min(getattr(table[n], "yMin", 0) for n in order)
    builder.setupOS2(sTypoAscender=ascent, sTypoDescender=descent, sTypoLineGap=0,
                     usWinAscent=max(top, ascent), usWinDescent=max(-bottom, -descent), fsType=0)
    builder.setupPost()
    # The same source always gives the same bytes.
    builder.font["head"].created = builder.font["head"].modified = 0
    builder.font.recalcTimestamp = False
    builder.save(out)
    print("Wrote", out, out.stat().st_size, "bytes")


if __name__ == "__main__":
    make(sys.argv[1], *(Path(p) for p in sys.argv[2:]))
