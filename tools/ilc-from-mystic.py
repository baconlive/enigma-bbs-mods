#!/usr/bin/env python3
"""InterBBS LastCallers data from Mystic (xq-ilc) to JSON for gg_ilc.

    python3 tools/ilc-from-mystic.py /path/to/mystic/scripts/xq-ilc mystic-ilc.json

Put the JSON in mods/gg_ilc/: the mod imports it once (key 'mystic_imported'
in the state table of its database).

On Mystic, xq-ilc keeps two files in its directory:
    users.json  the last 10 callers, [user, bbs, date, time, location,
                system, address], oldest first
    bbs.json    every BBS seen, [name, address, logins]
and DELETES from the message base the messages it reads. So the ones still
in the base all arrived after its last read, which is the modification time
of bbs.json: it goes in as 'readUntil', and the mod adds only the messages
that came later.
"""
import datetime
import json
import os
import sys


def main(folder, target):
    callers = json.load(open(os.path.join(folder, 'users.json'), encoding='utf-8'))
    bbs_file = os.path.join(folder, 'bbs.json')
    bbs = json.load(open(bbs_file, encoding='utf-8'))
    read_until = datetime.datetime.fromtimestamp(os.path.getmtime(bbs_file), datetime.timezone.utc)
    with open(target, 'w', encoding='utf-8') as f:
        json.dump({'readUntil': read_until.isoformat(), 'callers': callers, 'bbs': bbs},
                  f, ensure_ascii=False, indent=1)
    print('%d callers, %d BBSes (%d logins), read until %s, in %s' % (
        len(callers), len(bbs), sum(b[2] for b in bbs), read_until.isoformat(), target))


if __name__ == '__main__':
    if len(sys.argv) != 3:
        sys.exit(__doc__)
    main(sys.argv[1], sys.argv[2])
