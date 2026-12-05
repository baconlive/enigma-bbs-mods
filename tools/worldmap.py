#!/usr/bin/env python3
"""World map for gg_threatsentry, drawn from Natural Earth (public domain).

    python3 tools/worldmap.py ne_50m_land.geojson THREATSENTRY-WORLDMAP.ANS [ne_50m_geography_regions_polys.geojson]

Data, from https://github.com/nvkelso/natural-earth-vector/tree/master/geojson :
    ne_50m_land.geojson                     the coastlines (required)
    ne_50m_geography_regions_polys.geojson  mountain ranges, drawn in brown (optional)

Needs Pillow (pip install pillow): the polygons are rasterized, then every text
cell is read as two pixels (half blocks), so the coastline has twice the
vertical resolution. The look is the classic one of BBS world maps: textured
blue sea, green land with a black contour where a cell is half land and half
sea, brown mountains, white ice.

The map uses the very same projection as the module (MAP in
gg_threatsentry.js): rows 2-22 from 84N to 58S, columns 2-79 for the whole
longitude range. Row 1, row 23 and columns 1 and 80 are left to the frame the
module draws. Keep the two in step.
"""
import json
import sys

from PIL import Image, ImageDraw

#  keep in step with MAP in gg_threatsentry.js
TOP, BOTTOM, LEFT, RIGHT = 2, 22, 2, 79
NORTH, SOUTH = 84.0, -58.0

OVER = 8           # raster pixels per map pixel, per side
LAND_MIN = 0.35    # share of a map pixel that must be land to count as land
MTN_MIN = 0.5

SEA = ('▒', '1;34;44')          # textured blue
LAND_FG, ICE_FG = '0;32', '1;37'     # green, white: half blocks on black
LAND_FULL = ('█', '0;32;40')
MTN_FULL = ('▒', '0;33;42')     # yellow on green reads as brown
ICE_FULL = ('▒', '1;30;47')     # grey on white, like snow


def rings(geo, keep=lambda f: True):
    for f in geo['features']:
        if not keep(f):
            continue
        g = f['geometry']
        polys = [g['coordinates']] if g['type'] == 'Polygon' else g['coordinates']
        for poly in polys:
            yield poly


def raster(geo, cols, rows2, keep=lambda f: True):
    """A cols*OVER x rows2*OVER bitmap of the polygons, then the share of each
    map pixel that is covered."""
    w, h = cols * OVER, rows2 * OVER
    img = Image.new('1', (w, h), 0)
    draw = ImageDraw.Draw(img)

    def xy(lon, lat):
        return ((lon + 180.0) / 360.0 * w, (NORTH - lat) / (NORTH - SOUTH) * h)

    for poly in rings(geo, keep):
        draw.polygon([xy(*c[:2]) for c in poly[0]], fill=1)
        for hole in poly[1:]:
            draw.polygon([xy(*c[:2]) for c in hole], fill=0)
    px = img.load()
    share = [[0.0] * cols for _ in range(rows2)]
    for y in range(rows2):
        for x in range(cols):
            n = 0
            for a in range(OVER):
                for b in range(OVER):
                    n += px[x * OVER + b, y * OVER + a]
            share[y][x] = n / (OVER * OVER)
    return share


def main(land_file, target, regions_file=None):
    rows = BOTTOM - TOP + 1
    cols = RIGHT - LEFT + 1
    rows2 = rows * 2

    land = raster(json.load(open(land_file, encoding='utf-8')), cols, rows2)
    mtn = [[0.0] * cols for _ in range(rows2)]
    if regions_file:
        mtn = raster(
            json.load(open(regions_file, encoding='utf-8')),
            cols,
            rows2,
            keep=lambda f: f['properties'].get('FEATURECLA') == 'Range/mtn',
        )

    def kind(y, x):
        if land[y][x] < LAND_MIN:
            return None
        lat = NORTH - (y + 0.5) * (NORTH - SOUTH) / rows2
        lon = -180.0 + (x + 0.5) * 360.0 / cols
        #  ice: the far north, Antarctica, Greenland (not Iceland)
        greenland = -75 < lon < -10 and (lat > 69 or (lat > 59 and lon < -40))
        if lat > 72 or lat < -60 or greenland:
            return 'ice'
        return 'mtn' if mtn[y][x] >= MTN_MIN else 'land'

    out = ['\x1b[0m\x1b[2J']
    for r in range(rows):
        out.append('\x1b[%d;%dH' % (TOP + r, LEFT))
        current = None
        for c in range(cols):
            top, bottom = kind(2 * r, c), kind(2 * r + 1, c)
            if top is None and bottom is None:
                cell, sgr = SEA
            elif top is not None and bottom is not None:
                if 'ice' in (top, bottom):
                    cell, sgr = ICE_FULL
                elif 'mtn' in (top, bottom):
                    cell, sgr = MTN_FULL
                else:
                    cell, sgr = LAND_FULL
            else:
                #  half land, half sea: the land half in its colour, the sea
                #  half black -- that is the contour
                what = top if top is not None else bottom
                cell = '▀' if top is not None else '▄'
                sgr = (ICE_FG if what == 'ice' else LAND_FG) + ';40'
            if sgr != current:
                out.append('\x1b[0;%sm' % sgr)
                current = sgr
            out.append(cell)
    out.append('\x1b[0m')
    with open(target, 'wb') as f:
        f.write(''.join(out).encode('cp437'))
    print('%s: %dx%d cells' % (target, cols, rows))


if __name__ == '__main__':
    if len(sys.argv) not in (3, 4):
        sys.exit(__doc__)
    main(*sys.argv[1:])
