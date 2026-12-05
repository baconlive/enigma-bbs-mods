# Double-Up! for ENiGMA½

A port of **Double-Up! v2.1** by Darryl Perry (Gryphon, Cyberia BBS), the
Mystic MPL InterBBS game: 2048 on a 4x4 grid, with a high score board shared
by every BBS of an FTN network.

![Double-Up!](../../assets/doubleup.png)
![Top ten players](../../assets/doubleup-leaders.png)

Keys: arrows to move, `L` top ten (and your rank), `?` help, `Q`/ESC to quit.

## Compatible with the Mystic boards

The protocol is the original one, so the board is shared with Mystic systems
running Double-Up! 2.x: a player who beats their best announces it in the data
echo, from `Double-Up IBBS` to `Double-Up IBBS`, subject = BBS name, body
START / one ciphered line / END. The score works as in the original too (a
game starts at 1 point, every merge adds the new tile, the new tile is always
a 2), so the numbers stay comparable.

A score from the network replaces the one we have only if it is not lower.
Messages are never deleted unless `deleteProcessed` is on.

## Menu

```hjson
doubleUp: {
    desc: Playing Double-Up!
    module: @userModule:gg_doubleup
    config: {
        doubleUp: {
            areaTag: fsx_dat         //  the data echo
            publish: true            //  announce new bests in the echo
            deleteProcessed: false   //  remove the messages already read
            //  bbsName: My BBS      //  default: general.boardName
        }
    }
}
```

No art is needed: the mod draws the screen.

## Moving from Mystic

```sh
python3 tools/doubleup-from-mystic.py /mystic/scripts/dblup.ply mystic-scores.json
cp mystic-scores.json /enigma-bbs/mods/gg_doubleup/
```

The board is imported once, the first time the game is opened. Then the mod
reads the echo messages that Mystic had not read yet (it deleted the ones it
had).

## Data

`db/mods/cloud.gglab.enigma-bbs-doubleup.sqlite3`: tables `player` and
`state` (`mystic_imported`, `last_message_id`).
