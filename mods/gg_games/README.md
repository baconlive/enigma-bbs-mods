# Games list for ENiGMA½

A plain lightbar of the board's games, **grouped**, with a few lines about
the one in focus. Each entry only names the menu that runs the game, so adding
a game is a menu entry, not code: native doors through `abracadabra` (see
[door-games](../../door-games) for NetHack, Crawl and interactive fiction),
mods such as [gg_beacons](../gg_beacons) or [gg_doubleup](../gg_doubleup),
or anything else a menu can start.

```
∙·── GAMES ────────────────────────────────────────────────────────────────·∙

 Puzzles
    Beacons
 Roguelikes
    NetHack 3.6
    Dungeon Crawl Stone Soup
 Interactive Fiction
    Zork I: The Great Underground Empire
    Tristam Island
    Curses
───────────────────────────────────────────────────────────────────────────────
  The classic dungeon crawl since 1987: go down through the Dungeons of
  Doom, find the Amulet of Yendor and come back up alive. Hard, deep and
  full of surprises.

Arrows choose  Enter play  Q back
```

Coming back from a game, the list is where it was left.

## Menu

```hjson
gamesMain: {
    desc: Games
    module: @userModule:gg_games
    config: {
        title: Games
        games: [
            {
                group: Puzzles
                title: Beacons
                menu: gameBeacons
                about: "A logic puzzle: one beacon in every region, row and column."
            }
            {
                group: Roguelikes
                title: NetHack 3.6
                menu: gameNetHack
                about: "The classic dungeon crawl since 1987. Press ? in the game for help."
            }
        ]
        //  colors: { frame: "|08", title: "|11", group: "|03", item: "|07", focus: "|15|17", ... }
    }
}
```

`group` starts a new heading when it changes, so keep the entries of a group
together. `about` is wrapped to five lines. Keys: arrows, Home/End, Enter;
Esc or `Q` leaves.

## Requirements

ENiGMA½ 0.7.x.
