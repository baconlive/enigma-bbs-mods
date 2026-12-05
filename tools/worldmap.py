#!/usr/bin/env python3
"""Render gg_threatsentry's world map from its hand-drawn bitmap.

    python3 tools/worldmap.py mods/gg_threatsentry/worldmap.txt THREATSENTRY-WORLDMAP.ANS

worldmap.txt is 42 lines of 78 characters, one per "pixel": two pixels make
one text cell (half blocks), so the map is 78x21 cells. Characters:

    .  sea        #  land        ^  mountains        *  ice

The look is the classic one of BBS world maps: textured blue sea, green land
with a black contour where a cell is half land and half sea, brown mountain
ranges, white ice.

The bitmap uses the very same projection as the module (MAP in
gg_threatsentry.js): rows 2-22 from 84N to 58S, columns 2-79 for the whole
longitude range, equirectangular. Row 1, row 23 and columns 1 and 80 are
left to the frame the module draws. Keep the two in step.

tools/worldmap-trace.py draws a first draft of the bitmap from Natural Earth
data, to be finished by hand.
"""
import sys

#  keep in step with MAP in gg_threatsentry.js
TOP, BOTTOM, LEFT, RIGHT = 2, 22, 2, 79

SEA = ('▒', '1;34;44')          # textured blue
FG = {'#': '0;32', '^': '0;32', '*': '1;37'}   # half blocks on black
FULL = {
    '#': ('█', '0;32;40'),      # green
    '^': ('▒', '0;33;42'),      # yellow on green reads as brown
    '*': ('▒', '1;30;47'),      # grey on white, like snow
}


def main(source, target):
    rows = BOTTOM - TOP + 1
    cols = RIGHT - LEFT + 1
    grid = [l.rstrip('\n') for l in open(source, encoding='utf-8') if l.strip()]
    if len(grid) != rows * 2 or any(len(l) != cols for l in grid):
        sys.exit('%s: expected %d lines of %d characters' % (source, rows * 2, cols))

    out = ['\x1b[0m\x1b[2J']
    for r in range(rows):
        out.append('\x1b[%d;%dH' % (TOP + r, LEFT))
        current = None
        for c in range(cols):
            top, bottom = grid[2 * r][c], grid[2 * r + 1][c]
            if top == '.' and bottom == '.':
                cell, sgr = SEA
            elif top != '.' and bottom != '.':
                #  both land: ice, then mountains, win over plain land
                cell, sgr = FULL['*' if '*' in (top, bottom) else '^' if '^' in (top, bottom) else '#']
            else:
                #  half land, half sea: the land half in its colour, the sea
                #  half black -- that is the contour
                what = top if top != '.' else bottom
                cell = '▀' if top != '.' else '▄'
                sgr = FG[what] + ';40'
            if sgr != current:
                out.append('\x1b[0;%sm' % sgr)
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
