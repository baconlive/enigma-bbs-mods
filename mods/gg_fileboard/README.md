# File Index for ENiGMA½

A **file area index**: one table with every file area the caller can read,
with how many files it holds, how much space they take, how many are **new to
the caller** and when the last one arrived. Enter opens the area on its new
files only. It does for the file base what
[lampboard](https://github.com/NuSkooler/enigma-bbs-lampboard) does for the
message base, and it looks and works the same way.

```
 ∙·───────────────────────────────────────────────────────── FILE INDEX ──·∙
     Area                        Files │     Size │  New │ Last
 ───── FidoNet ─────────────────────────────────────────────────────────────
 NEW FidoNews                      197 │     2 MB │    3 │ 03 Dec 26
     Nodelist                       52 │    11 MB │    - │ 28 Nov 26
 ───── fsxNet ──────────────────────────────────────────────────────────────
     fsxNet Info Files              31 │   400 KB │    - │ 01 Dec 26
```

## New files, area by area

ENiGMA½ keeps **one** "last viewed" pointer per user for the whole file base:
look at one area and the new files of every other area are gone as well. This
mod keeps **its own pointer for each area** in the user property
`gg_fileboard_ptrs`, so every area keeps its own count. An area starts from
the stock pointer, so at first the index agrees with the login new file scan.
The stock pointer is never changed, so the login scan works as before.

Opening an area does not mark it seen. Two keys move an area's pointer, and
each one undoes the other:

- **M** marks the highlighted area seen.
- **U** shows it as new again: it drops the area's pointer, so the area goes
  back to the stock one.

New files are counted through ENiGMA's visibility filter, so entries hidden
from the caller (an infected upload, say) are not counted as new.

## Keys

| key | does |
|---|---|
| Enter | open the area: its new files only, if it has any |
| L | open the whole area |
| N, Tab | next area with new files |
| F | show only the areas with new files |
| M / U | mark the area seen / new again |
| R | count again |
| S / O | sort by the next column / flip the order |
| ?, H | help page |
| Q, Esc | back |

## Requirements

ENiGMA½ 0.7.0 or later (the `%TV` table view and the file visibility filter
came with 0.7.0). ANSI callers only: anyone else gets a short notice and goes
back.

## Installing

1. Copy this folder to `mods/gg_fileboard/`. The art in `art/` is used unless
   your theme has its own `FILEBRD` and `FILEBRDHLP`.
2. Add the menu from [`fileboard.hjson`](fileboard.hjson) to your menu file
   (or `includes` it), and a key that goes to `fileboardMain`, e.g. on your
   main menu:
   ```hjson
   { keys: [ "f", "shift + f" ], action: "@menu:fileboardMain" }
   ```
3. Restart ENiGMA½.

The table and the text lines are placed by the art: `%TV1` the table,
`%TL2` the status line, `%TL3` the area description, `%TL10`–`%TL12` free
lines. If you draw your own art, set the view widths and the table height in
the menu to match it.

## Configuration

Everything goes in the menu's `config` block, or in your theme under
`customization.menus.fileboardMain.config`. See `ConfigDefaults` at the top
of the module for the complete list, texts included.

| key | default | |
|---|---|---|
| `groups` | `[]` | group rows: `{ name, prefix }` or `{ name, areas: [ tags ] }`, first match wins, in this order |
| `otherGroupName` | `File Areas` | the group of the areas no group takes |
| `hideNoNew` | `false` | start with only the areas with new files |
| `snapToNew` | `true` | put the cursor on the first area with new files |
| `confirmMarkSeen` | `true` | ask y/N before M and U |
| `omitFileAreaTags` | `[]` | areas left out of the index |
| `fileListMenu` | `fileBaseListEntries` | the menu listing a whole area |
| `newFileListMenu` | `newScanFileBaseList` | the menu listing the new files |
| `art` | `{ main: FILEBRD, help: FILEBRDHLP }` | |

On an FTN board the groups can be the networks:

```hjson
config: {
    groups: [
        { name: "FidoNet", areas: [ "fidonews", "nodelist", "nodediff" ] }
        { name: "fsxNet", prefix: "fsx_" }
        { name: "AgoraNet", prefix: "agn_" }
    ]
    otherGroupName: "Local"
}
```

The table's columns, widths and colours follow lampboard's `%TV` options and
can be changed under `mci.TV1` in the menu or the theme.

## License

BSD 2-Clause, as the rest of this repository. Modelled on lampboard by
NuSkooler (BSD 2-Clause), whose structure it follows.
