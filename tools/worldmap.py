#!/usr/bin/env python3
"""World map for gg_threatsentry, drawn from Natural Earth.

    python3 tools/worldmap.py ne_110m_land.geojson THREATSENTRY-WORLDMAP.ANS

ne_110m_land.geojson is Natural Earth's 1:110m land (public domain):
https://github.com/nvkelso/natural-earth-vector/blob/master/geojson/ne_110m_land.geojson

The map uses the very same projection as the module (MAP in
gg_threatsentry.js): rows 2-22 from 84N to 58S, columns 2-79 for the whole
longitude range. Every text cell is two "pixels" high (half blocks), so the
coastline has twice the vertical resolution. Row 1, row 23 and columns 1 and
80 are left to the frame the module draws.
"""
import json
import sys

#  keep in step with MAP in gg_threatsentry.js
TOP, BOTTOM, LEFT, RIGHT = 2, 22, 2, 79
NORTH, SOUTH = 84.0, -58.0

OCEAN_BG = 44      # blue background
OCEAN = '1;34'     # the ocean's texture, light blue on blue
COAST = '1;32'     # bright green: land next to the sea
LAND = '0;32'      # green: inland
ICE = '1;37'       # white
SAMPLES = 4        # samples per pixel side


def rings(geo):
    for f in geo['features']:
        g = f['geometry']
        polys = [g['coordinates']] if g['type'] == 'Polygon' else g['coordinates']
        for poly in polys:
            yield poly  # outer ring first, then holes


def inside(ring, lon, lat):
    hit = False
    j = len(ring) - 1
    for i in range(len(ring)):
        xi, yi = ring[i][0], ring[i][1]
        xj, yj = ring[j][0], ring[j][1]
        if (yi > lat) != (yj > lat) and lon < (xj - xi) * (lat - yi) / (yj - yi) + xi:
            hit = not hit
        j = i
    return hit


def main(source, target):
    polys = list(rings(json.load(open(source, encoding='utf-8'))))
    boxes = []
    for p in polys:
        xs = [c[0] for c in p[0]]
        ys = [c[1] for c in p[0]]
        boxes.append((min(xs), max(xs), min(ys), max(ys)))

    def land(lon, lat):
        for p, (x0, x1, y0, y1) in zip(polys, boxes):
            if x0 <= lon <= x1 and y0 <= lat <= y1 and inside(p[0], lon, lat):
                if not any(inside(h, lon, lat) for h in p[1:]):
                    return True
        return False

    rows = BOTTOM - TOP + 1
    cols = RIGHT - LEFT + 1
    dlat = (NORTH - SOUTH) / (rows * 2)   # two pixels per row
    dlon = 360.0 / cols

    def pixel(px_row, col):
        n = 0
        for a in range(SAMPLES):
            for b in range(SAMPLES):
                lat = NORTH - (px_row + (a + 0.5) / SAMPLES) * dlat
                lon = -180.0 + (col + (b + 0.5) / SAMPLES) * dlon
                n += land(lon, lat)
        return n * 2 >= SAMPLES * SAMPLES

    grid = [[pixel(y, x) for x in range(cols)] for y in range(rows * 2)]

    def colour(y, x):
        if not grid[y][x]:
            return None
        lat = NORTH - (y + 0.5) * dlat
        lon = -180.0 + (x + 0.5) * dlon
        #  ice: the far north, Antarctica, and Greenland (west of 40W, or north
        #  of 69N); Iceland, at 63-66N and 13-24W, stays green
        greenland = -75 < lon < -10 and (lat > 69 or (lat > 59 and lon < -40))
        if lat > 72 or lat < -60 or greenland:
            return ICE
        near = [(y - 1, x), (y + 1, x), (y, (x - 1) % cols), (y, (x + 1) % cols)]
        sea = any(0 <= a < rows * 2 and not grid[a][b] for a, b in near)
        return COAST if sea else LAND

    out = ['\x1b[0m\x1b[2J']
    for r in range(rows):
        out.append('\x1b[%d;%dH' % (TOP + r, LEFT))
        current = None
        for c in range(cols):
            top, bottom = colour(2 * r, c), colour(2 * r + 1, c)
            if top is None and bottom is None:
                #  open sea: a light texture, every other cell
                cell = '\u2591' if (r + c) % 2 else ' '
                sgr = '0;%s;%d' % (OCEAN, OCEAN_BG)
            elif top == bottom:
                cell, sgr = '\u2588', '0;%s;%d' % (top, OCEAN_BG)
            elif bottom is None:
                cell, sgr = '\u2580', '0;%s;%d' % (top, OCEAN_BG)
            elif top is None:
                cell, sgr = '\u2584', '0;%s;%d' % (bottom, OCEAN_BG)
            else:
                #  two kinds of land in one cell: the upper half wins, the
                #  lower one becomes the background (green, from the 8)
                low = 42 if bottom in (LAND, COAST) else 47
                cell, sgr = '\u2580', '0;%s;%d' % (top, low)
            if sgr != current:
                out.append('\x1b[%sm' % sgr)
                current = sgr
            out.append(cell)
    out.append('\x1b[0m')
    with open(target, 'wb') as f:
        f.write(''.join(out).encode('cp437'))
    print('%s: %dx%d cells' % (target, cols, rows))


if __name__ == '__main__':
    if len(sys.argv) != 3:
        sys.exit(__doc__)
    main(sys.argv[1], sys.argv[2])
