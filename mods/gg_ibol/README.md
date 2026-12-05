# InterBBS OneLiners (IBOL) for ENiGMA½ — read only

Shows the one-liners the other BBSes post in an FTN data echo (on fsxNet:
`FSX_DAT`, addressed to `IBBS1LINE`), in the format of **IBOL** by Darryl
Perry for Mystic: `Author:`, `Source:` and `Oneliner:` lines in the body.

Nothing is fetched: the messages are already in ENiGMA's message base, so the
mod is a query and a layout. It draws its own scrolling window inside your
art (any art with a frame: set `window` to its inside), two lines per entry,
columns measured on the rendered width so coloured BBS names do not break
them. It opens on the most recent one-liner.

Posting is not implemented: `(A)dd` shows `addNotice`.

## Menu

```hjson
ibolAll: {
    desc: InterBBS OneLiners
    module: @userModule:gg_ibol
    art: IBOL                      //  your art, with a frame
    config: {
        cls: true
        areaTag: fsx_dat
        toUser: IBBS1LINE
        max: 200                   //  how many messages to read
        leftWidth: 20              //  author / BBS column
        window: { top: 5, left: 2, width: 78, height: 17 }
        //  colors: { author, board, separator, text, notice } as pipe codes
        //  emptyText, addNotice, noticeSeconds
    }
    form: {
        0: {
            //  without "mci" or "submit" the form config is dropped and the
            //  actionKeys are never mapped
            mci: {}
            submit: {}
            actionKeys: [
                { keys: [ "up arrow" ], action: @method:lineUp }
                { keys: [ "down arrow" ], action: @method:lineDown }
                { keys: [ "page up" ], action: @method:pageUp }
                { keys: [ "page down", "space" ], action: @method:pageDown }
                { keys: [ "home" ], action: @method:goTop }
                { keys: [ "end" ], action: @method:goBottom }
                { keys: [ "a" ], action: @method:add }
                { keys: [ "q", "escape" ], action: @systemMethod:prevMenu }
            ]
        }
    }
}
```

A short screen (the latest few, with a key to open the full list) is the
same module with a smaller `window` and `max`, and an action key that goes to
the full menu.
