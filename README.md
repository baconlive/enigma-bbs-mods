# ENiGMA½ BBS mods

Mods for [ENiGMA½ BBS](https://github.com/NuSkooler/enigma-bbs), written for
Sea Link BBS and shared as they are. Most of them are ports of Mystic BBS
InterBBS add-ons, so a board moving from Mystic to ENiGMA½ keeps playing along
with the rest of the network.

| mod | what it does | from |
|---|---|---|
| [gg_doubleup](mods/gg_doubleup) | **Double-Up!**, the InterBBS 2048 game, with a high score board shared over an FTN echo | Mystic MPL game by Darryl Perry |
| [gg_ilc](mods/gg_ilc) | **InterBBS LastCallers**: the last callers of the whole network, the BBSes seen, telnet to them | xq-ilc by xqtr |
| [gg_ibol](mods/gg_ibol) | **InterBBS OneLiners**, read only | IBOL by Darryl Perry |
| [gg_mrc_status](mods/gg_mrc_status) | an **MRC status** panel (boards, rooms, users, activity) for any menu | mrc_stat by StackFault |
| [gg_fileboard](mods/gg_fileboard) | a **file area index**: files, size and new files per area, with a new-file pointer for each area | written for ENiGMA½, after NuSkooler's lampboard |
| [gg_threatsentry](mods/gg_threatsentry) | **ThreatSentry**: where the caller comes from, threat flags, and a "press ESC twice" bot check | ja_bot_barbeque by robbiew, ThreatSentry by StackFault |
| [gg_nodelist](mods/gg_nodelist) | **nodelists** for the board: finds the newest nodelist and pointlist of each network in the file areas, compiles them, and answers address and name lookups for other mods | written for ENiGMA½ |
| [gg_invisible](mods/gg_invisible) | **invisible login**, asked to the sysop at login as Mystic does: hidden from who's online and last callers, and not announced by gg_ilc | Mystic's invisible login |
| [gg_atlas](mods/gg_atlas) | **FidoNet Atlas**: a nodelist explorer for the callers — networks, search, browse, node pages with the flags in words, a world map of the nodes, and calling a listed BBS | written for ENiGMA½, on top of gg_nodelist |
| [gg_echotime](mods/gg_echotime) | **Echo Time Machine**: "on this day" in the echo areas, year by year, with the talk of the day and a reader | written for ENiGMA½ |
| [gg_beacons](mods/gg_beacons) | **Beacons**, a logic puzzle door (one beacon per region, row and column), with a Beacon of the day and its best times | written for ENiGMA½ |
| [gg_games](mods/gg_games) | a **games list**: a grouped lightbar of the board's games, with a few lines about each | written for ENiGMA½ |
| [gg_web_reader](mods/gg_web_reader) | a **web message reader**: a page on ENiGMA's own web server to read, search and write messages from a browser, with the BBS read pointers, threads and ANSI | written for ENiGMA½ |

<p align="center">
  <img src="assets/doubleup.png" alt="Double-Up!" width="400"/>
  <img src="assets/ilc-bbs-list.png" alt="InterBBS LastCallers" width="400"/>
</p>

## Requirements

ENiGMA½ 0.7.x (current `master`). The mods use only the public module API
(`MenuModule`, the message base, `loadDatabaseForMod`); the ones that keep data
create their own SQLite database under `db/mods/`.

## Installing a mod

1. Copy its folder into ENiGMA's `mods/` directory, e.g. `mods/gg_doubleup/`.
2. Add a menu that runs it (`module: @userModule:gg_doubleup`) — every mod's
   README has an example — and a way to reach that menu.
3. Restart ENiGMA½: menus and modules are read at startup.

[gg_web_reader](mods/gg_web_reader) is not a menu: it is a page on the web
server, and needs only the first and the last step.

## The InterBBS mods and the data echo

Double-Up!, LastCallers and OneLiners talk through messages in an FTN data
echo (on fsxNet: `FSX_DAT`), using the very same formats as the Mystic
originals, so ENiGMA½ and Mystic boards can share it. The messages are read
from ENiGMA's message base, so the echo must be configured and tossed as any
other area.

The mods that can post (Double-Up! announces new high scores, LastCallers
announces logins) have a `publish` switch. Writing to the echo is not
sending: the message leaves when ENiGMA's FTN exporter runs.

The Mystic originals deleted the messages they had read; these mods do not,
unless `deleteProcessed: true` is set — and even then only messages that came
from the network, never your own announcements still waiting to go out.

## Native door games

[`door-games/`](door-games) builds, on top of your ENiGMA½ Docker image,
NetHack, Dungeon Crawl Stone Soup and frotz (interactive fiction) as
`abracadabra` doors, started through a wrapper that drops root before the game
runs. [gg_games](mods/gg_games) lists them.

## Coming from Mystic

[`tools/`](tools) converts the data the Mystic versions kept in their own
files, so the history is not lost: `doubleup-from-mystic.py` (the
`dblup.ply` high score board) and `ilc-from-mystic.py` (xq-ilc's
`users.json` and `bbs.json`). See the mods' READMEs.

`tools/worldmap.py` renders ThreatSentry's hand-drawn world map from its text bitmap.

## License

BSD 2-Clause (see [LICENSE](LICENSE)), with two exceptions:

- `mods/gg_ilc` is GPL 3 (see [mods/gg_ilc/LICENSE](mods/gg_ilc/LICENSE)),
  like the xq-ilc script it is ported from;
- `mods/gg_threatsentry` contains code from
  [ja_bot_barbeque](https://github.com/robbiew/enigma-bbs-bot-barbeque),
  Copyright (c) 2025, robbiew, BSD 2-Clause License.

The original authors are credited in each mod.
