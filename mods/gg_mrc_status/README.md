# MRC Status for ENiGMA½

Fills a small **MRC network status** panel — boards, rooms, users, activity —
on any menu, the way Mystic's `mrc_stat` MPL script does.

It connects to ENiGMA's local MRC multiplexer (`chatServers.mrc` must be
enabled), asks for `STATS` every `updateIntervalSeconds`, and writes the
answer into plain text views of your art. Without MRC, or if the multiplexer
does not answer, it shows `OFFLINE` and leaves the cells empty. The socket and
the timer go when the caller leaves the menu or hangs up.

## Menu

The menu keeps working as a standard menu (lightbar, other views): add the
text views to your art and use the module.

```hjson
mainMenu: {
    art: MAINMENU                  //  with %TL12 .. %TL16
    module: @userModule:gg_mrc_status
    config: {
        mrcStatus: {
            updateIntervalSeconds: 60
            //  views: { status: 12, boards: 13, rooms: 14, users: 15, activity: 16 }
            //  labels: { online: "ONLINE", offline: "OFFLINE", waiting: "..." }
            colors: {
                online: "|15|18"   //  white on green
                offline: "|15|20"  //  white on red
                values: "|15"
            }
            //  activity is a level 0..3; level 0 is " " by default, which
            //  looks like an empty cell: words are clearer
            activityLevelIndicators: [ "NUL", "LOW", "MED", "HI" ]
        }
    }
    form: { ... }                  //  as any standard menu
}
```

A menu that needs its own module can extend this one:
`class MyMenu extends require('../gg_mrc_status/gg_mrc_status.js').getModule`.
