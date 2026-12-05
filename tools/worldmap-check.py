#!/usr/bin/env python3
"""Where would the marker land? Draws cities on the map, with the very same
projection gg_threatsentry.js uses (mapCell / MAP).

    python3 tools/worldmap-check.py mods/gg_threatsentry/worldmap.txt [NAME=LAT,LON ...] [--ans out.ANS]

Without cities a built-in list is used. Prints the bitmap with an X on every
city and says whether it falls on land; with --ans writes the rendered map
with red markers, to look at in a terminal (cat out.ANS in a CP437 one).
"""
import argparse
import subprocess
import sys
import os

#  keep in step with MAP in gg_threatsentry.js
MAP = dict(top=2, bottom=22, left=2, right=79, north=84, south=-58)

CITIES = {
    'Livorno': (43.55, 10.31), 'Roma': (41.9, 12.5), 'Palermo': (38.1, 13.4), 'Londra': (51.5, -0.1),
    'Madrid': (40.4, -3.7), 'Mosca': (55.8, 37.6), 'Reykjavik': (64.1, -21.9), 'Il Cairo': (30.0, 31.2),
    'Lagos': (6.5, 3.4), 'Nairobi': (-1.3, 36.8), 'Città del Capo': (-33.9, 18.4), 'Dubai': (25.2, 55.3),
    'Mumbai': (19.0, 72.8), 'Colombo': (6.9, 79.9), 'Singapore': (1.3, 103.8), 'Manila': (14.6, 121.0),
    'Tokyo': (35.7, 139.7), 'Pechino': (39.9, 116.4), 'Perth': (-32.0, 115.9), 'Sydney': (-33.9, 151.2),
    'Wellington': (-41.3, 174.8), 'Honolulu': (21.3, -157.8), 'Anchorage': (61.2, -149.9),
    'Los Angeles': (34.1, -118.2), 'New York': (40.7, -74.0), 'Miami': (25.8, -80.2),
    'Città del Messico': (19.4, -99.1), 'Bogotá': (4.7, -74.1), 'Buenos Aires': (-34.6, -58.4),
    'Rio': (-22.9, -43.2),
}


def map_cell(lat, lon):
    rows = MAP['bottom'] - MAP['top'] + 1
    cols = MAP['right'] - MAP['left'] + 1
    r = int(((MAP['north'] - lat) / (MAP['north'] - MAP['south'])) * rows)
    c = int(((((lon + 180) % 360) + 360) % 360 / 360 * cols))
    return MAP['left'] + min(cols - 1, max(0, c)), MAP['top'] + min(rows - 1, max(0, r))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('bitmap')
    ap.add_argument('cities', nargs='*', metavar='NAME=LAT,LON')
    ap.add_argument('--ans')
    a = ap.parse_args()
    grid = [l.rstrip('\n') for l in open(a.bitmap, encoding='utf-8') if l.strip()]
    cities = {}
    for c in a.cities:
        name, coords = c.split('=')
        lat, lon = (float(v) for v in coords.split(','))
        cities[name] = (lat, lon)
    cities = cities or CITIES

    marks = {}
    for name, (lat, lon) in cities.items():
        col, row = map_cell(lat, lon)
        x, y = col - MAP['left'], row - MAP['top']
        on = any(grid[2 * y + i][x] != '.' for i in (0, 1))
        print('%-18s row %2d col %2d  %s' % (name, row, col, 'land' if on else 'SEA'))
        marks[(y, x)] = name

    print()
    for y in range(len(grid) // 2):
        line = ''
        for x in range(len(grid[0])):
            if (y, x) in marks:
                line += 'X'
            else:
                t, b = grid[2 * y][x], grid[2 * y + 1][x]
                line += ' ' if t == '.' and b == '.' else ('█' if t != '.' and b != '.' else ('▀' if t != '.' else '▄'))
        print(line)

    if a.ans:
        here = os.path.dirname(os.path.abspath(__file__))
        subprocess.run([sys.executable, os.path.join(here, 'worldmap.py'), a.bitmap, a.ans], check=True, stdout=subprocess.DEVNULL)
        data = open(a.ans, 'rb').read()
        if data.endswith(b'\x1b[0m'):
            data = data[:-4]
        for (y, x) in marks:
            data += ('\x1b[%d;%dH\x1b[1;31;40mX' % (y + MAP['top'], x + MAP['left'])).encode('cp437')
        open(a.ans, 'wb').write(data + b'\x1b[0m')
        print('\n%s written' % a.ans)


if __name__ == '__main__':
    main()
