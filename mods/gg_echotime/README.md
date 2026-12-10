# Echo Time Machine for ENiGMA½

**"On this day" in the echo areas**: what was being written on today's date in
every past year the message base goes back to. A bar for each year, the talk
of the day, and the messages themselves, read where they stand.

```
∙·── ECHO TIME MACHINE ───────────────────────────────────── on this day ──·∙

  On Thursday 10 December, in the years gone by

           10     6    23    11    32    32    68    59    35    48
                                              ███   ▄▄▄
                                              ███   ███         ▄▄▄
                                  ▄▄▄   ▄▄▄   ███   ███   ▄▄▄   ███
                      ▄▄▄         ███   ███   ███   ███   ███   ███
          ▄▄▄   ▄▄▄   ███   ███   ███   ███   ███   ███   ███   ███
         2016  2017  2018  2019  2020  2021  2022  2023  2024  2025
  2025 · 48 messages in 7 areas
  The talk of the day: More on wifi range - Pi PICO W Oil level se» (22)
  00:18  Area                Author            Subject
  ...
Left/Right year  Up/Down pick  Enter read  R random  [ ] day  T today  Q quit
```

It shines on a board with years of echomail in its message base (imported
from an older BBS, or kept for a long time): the further back it goes, the
more there is to find. The 13 most recent years with messages on that day are
shown, the current year left out.

- **The talk of the day**: the thread with the most messages that year, on
  that day (replies counted with their subject), when one had more than one.
- **Reading**: the message opens in the module's own reader, with quotes,
  tear and origin lines dimmed and kludges hidden; Left/Right go to the
  previous or next message of the day.
- Only areas the caller can read are shown (the ACS of conference and area),
  never private mail, and areas listed in `excludeAreas` are left out: robots,
  ads, tests, data echoes.

## Keys

| key | on the day | in a message |
|---|---|---|
| Left/Right | year | previous/next message |
| Up/Down, PgUp/PgDn | choose | scroll (Enter and Space scroll down too) |
| Home/End | first/last message | |
| Enter | read | |
| `R` | a random message of the day | |
| `[` `]` (or `-` `+`) | the day before/after | |
| `T` | back to today | |
| `Q` / Esc | leave | back to the day |

## The index

Finding a day's messages straight from ENiGMA's `message` table means reading
the whole table (the date column sits after the body): with 300,000 messages
that is over 20 seconds, and better-sqlite3 is synchronous, so the board would
stand still. The module keeps **its own small index** instead (message id,
area, month-day, year) in `db/mods/cloud.gglab.enigma-bbs-echotime.sqlite3`:

- built in the background, 200 messages at a time with a pause between
  batches, starting 30 seconds after the board starts (about 300,000
  messages in well under a minute on a Raspberry Pi 5);
- topped up every half hour with the messages that came in meanwhile;
- until the first pass is done the screen says it is warming up, with the
  progress.

Opening a day then takes a few tens of milliseconds. The module needs a
restart of ENiGMA the first time, since the index is started by its
`moduleInitialize`. Delete the database to rebuild the index from scratch.

## Menu

```hjson
echoTimeMachine: {
    desc: Echo Time Machine
    module: @userModule:gg_echotime
    config: {
        title: Echo Time Machine
        //  area tags left out: robots, ads, tests, data echoes
        excludeAreas: [ "fsx_bot", "fsx_tst", "fsx_dat", "fsx_ads" ]
    }
}
```

Write the area tags in quotes, one array: Hjson reads unquoted words on one
line as a single string.

## Requirements

ENiGMA½ 0.7.x.
