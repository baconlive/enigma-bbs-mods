#!/usr/bin/env python3
"""Double-Up! high score board from Mystic (dblup.ply) to JSON for gg_doubleup.

    python3 tools/doubleup-from-mystic.py /path/to/mystic/scripts/dblup.ply mystic-scores.json

Put the JSON in mods/gg_doubleup/: the mod imports it once, the first time
the game is opened (key 'mystic_imported' in the state table of its
database).

dblup.ply is a file of fixed 104-byte records (PlyrRec in doubleup.mps,
Integer = 16 bit, LongInt = 32 bit, String[40] = 41 bytes, length first):

    Idx Rank : Integer x2                           4
    Name FromBBS : String[40] x2                   82
    GameScore : LongInt                             4
    GameMoves GameHiMark : Integer x2               4
    BestScore : LongInt                             4
    BestMoves BestHiMark GamesPlayed : Integer x3   6
"""
import json
import struct
import sys

RECORD = 104


def pstring(b):
    return b[1:1 + b[0]].decode('cp437').strip()


def main(source, target):
    data = open(source, 'rb').read()
    if len(data) % RECORD:
        sys.exit('%s: %d bytes, not a multiple of %d' % (source, len(data), RECORD))
    entries = []
    for i in range(len(data) // RECORD):
        r = data[i * RECORD:(i + 1) * RECORD]
        name, bbs = pstring(r[4:45]), pstring(r[45:86])
        _gs, _gm, _gh, best, moves, tile, games = struct.unpack('<ihhihhh', r[86:104])
        if name and bbs:
            entries.append({'name': name, 'bbs': bbs, 'best': best, 'moves': moves,
                            'tile': tile, 'games': games})
    with open(target, 'w', encoding='utf-8') as f:
        json.dump(entries, f, ensure_ascii=False, indent=1)
    print('%d players from %d BBSes in %s' % (len(entries), len({e['bbs'] for e in entries}), target))


if __name__ == '__main__':
    if len(sys.argv) != 3:
        sys.exit(__doc__)
    main(sys.argv[1], sys.argv[2])
