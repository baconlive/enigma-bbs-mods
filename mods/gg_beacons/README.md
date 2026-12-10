# Beacons for ENiGMA½

A **logic puzzle** door, written for ENiGMA½ and drawn by the module itself (no
external program, no art files).

The coast is split into coloured regions. Light one beacon in every region,
every row and every column; two beacons may never touch, not even at a corner.
It belongs to the same family as Star Battle: every puzzle has **one
solution**, reached by deduction alone: the generator keeps a board only if
its logic solver can finish it without guessing.

```
∙·── BEACONS ───────────────────────────────────────────────────────────────·∙
  The coast is split into coloured regions. Light one beacon in every
  region, every row and every column. Two beacons may never touch,
  not even at a corner. Every puzzle has one solution, found by logic alone.
  Think before you light: a beacon in the wrong place ends the game.

  D  Beacon of the day (8x8, the same for everyone)
  1  Easy    6x6
  2  Normal  7x7
  3  Hard    8x8
  4  Expert  9x9
  T  Today's best times
  Q  Leave
```

- **Beacon of the day**: one 8x8 puzzle a day, built from the date, so every
  caller gets the same one, with a board of the day's best times. One
  attempt counts; after that it can be played again for practice.
- **Free play**: Easy 6x6 to Expert 9x9, a new puzzle every time.
- **A beacon in the wrong place ends the game**: the solution is shown, the
  wrong beacon in red, and the game is recorded as lost. Marks (`X`) are
  free: they are the player's notes.
- A game left half way is kept (user property `gg_beacons_game`) and picked up
  again next time.
- Times, hints and lost games are kept in the mod's own database
  (`db/mods/cloud.gglab.enigma-bbs-beacons.sqlite3`).

## Keys

| key | |
|---|---|
| arrows (or `8` `4` `6` `2`) | move |
| `Enter` / `Space` | cycle a cell: empty, mark, beacon |
| `B` / `X` | beacon / mark |
| `U` | undo |
| `H` | hint: lights one missing beacon, +30 seconds |
| `A` | auto-marks around a beacon, on/off |
| `R` | restart |
| `Q` | leave (the game is kept) |

## Menu

```hjson
gameBeacons: {
    desc: Playing Beacons
    module: @userModule:gg_beacons
    config: {
        title: Beacons
        //  colors: { frame: "|08", title: "|11", beacon: "|14", bad: "|12", ... }
    }
}
```

The colours are in `ConfigDefaults` at the top of `gg_beacons.js`. It fits
well in a list of games, see [gg_games](../gg_games).

## Files

- `gg_beacons.js`: the door (screens, keys, results);
- `beacons_puzzle.js`: the puzzle itself, with no ENiGMA dependency: the
  generator (seeded, so a seed always gives the same board) and the solver
  that proves the solution is unique.

## Requirements

ENiGMA½ 0.7.x and an ANSI terminal with colours (the regions are coloured
backgrounds).
