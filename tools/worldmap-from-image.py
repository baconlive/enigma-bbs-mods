#!/usr/bin/env python3
"""A draft of worldmap.txt traced from an equirectangular image.

    python3 tools/worldmap-from-image.py IMAGE worldmap.txt [--threshold 0.3]
        [--calib SX SY OX OY] [--mountains ne_50m_geography_regions_polys.geojson]

Land is every pixel that is not transparent/white. The image is read as
equirectangular over the whole globe (90N..90S, 180W..180E), optionally
corrected with an affine calibration: a point at (x, y) of the ideal
equirectangular raster of the same size sits at (x*SX+OX, y*SY+OY) in the
image. Needs Pillow.

The bitmap shipped with gg_threatsentry was traced this way from Wikimedia's
"Flag map of the World.svg" by JoKalliauer (public domain), rendered at
3840x1920, with --calib 1.0 1.105 -105 -100 and --threshold 0.3, then touched
up by hand (a few coastal cells). Mountains come from Natural Earth.

Grid and projection as in worldmap.py / MAP of gg_threatsentry.js.
"""
import argparse
import json

from PIL import Image, ImageDraw

NORTH, SOUTH = 84.0, -58.0
ROWS2, COLS = 42, 78
OVER = 8


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('image')
    ap.add_argument('target')
    ap.add_argument('--threshold', type=float, default=0.3)
    ap.add_argument('--calib', type=float, nargs=4, default=[1.0, 1.0, 0.0, 0.0], metavar=('SX', 'SY', 'OX', 'OY'))
    ap.add_argument('--mountains')
    a = ap.parse_args()
    sx, sy, ox, oy = a.calib

    im = Image.open(a.image).convert('RGBA')
    W, H = im.size
    px = im.load()

    def is_land(ix, iy):
        r, g, b, al = px[ix % W, iy]
        return al > 128 and not (r > 240 and g > 240 and b > 240)

    def img_xy(lon, lat):
        return ((lon + 180) / 360 * W) * sx + ox, ((90 - lat) / 180 * H) * sy + oy

    land = [[0.0] * COLS for _ in range(ROWS2)]
    for y in range(ROWS2):
        for x in range(COLS):
            n = 0
            for i in range(OVER):
                for j in range(OVER):
                    lat = NORTH - (y + (i + 0.5) / OVER) * (NORTH - SOUTH) / ROWS2
                    lon = -180 + (x + (j + 0.5) / OVER) * 360 / COLS
                    ix, iy = img_xy(lon, lat)
                    n += 0 <= int(iy) < H and is_land(int(ix), int(iy))
            land[y][x] = n / (OVER * OVER)

    mtn = None
    if a.mountains:
        geo = json.load(open(a.mountains, encoding='utf-8'))
        mi = Image.new('1', (COLS * OVER, ROWS2 * OVER), 0)
        d = ImageDraw.Draw(mi)
        xy = lambda lon, lat: ((lon + 180) / 360 * COLS * OVER, (NORTH - lat) / (NORTH - SOUTH) * ROWS2 * OVER)
        for f in geo['features']:
            if f['properties'].get('FEATURECLA') != 'Range/mtn':
                continue
            g = f['geometry']
            polys = [g['coordinates']] if g['type'] == 'Polygon' else g['coordinates']
            for poly in polys:
                d.polygon([xy(*c[:2]) for c in poly[0]], fill=1)
        mtn = mi.load()

    lines = []
    for y in range(ROWS2):
        row = ''
        for x in range(COLS):
            if land[y][x] < a.threshold:
                row += '.'
                continue
            lat = NORTH - (y + 0.5) * (NORTH - SOUTH) / ROWS2
            lon = -180 + (x + 0.5) * 360 / COLS
            #  Greenland: west of 17W above 59N; Iceland (25W..13W, 63..67N) stays green
            greenland = -75 < lon < -17 and lat > 59 and not (lat < 67.5 and lon > -25)
            if lat > 72 or lat < -60 or greenland:
                row += '*'
                continue
            m = 0
            if mtn:
                m = sum(mtn[x * OVER + j, y * OVER + i] for i in range(OVER) for j in range(OVER)) / (OVER * OVER)
            row += '^' if m >= 0.5 else '#'
        lines.append(row)
    open(a.target, 'w').write('\n'.join(lines) + '\n')
    print('%s: %d lines' % (a.target, len(lines)))


if __name__ == '__main__':
    main()
