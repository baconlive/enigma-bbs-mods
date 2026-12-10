# FidoNet Atlas for ENiGMA½

A **nodelist explorer**: every node of every network that
[gg_nodelist](../gg_nodelist) compiles, in one place, for the callers.

```
∙·── FIDONET ATLAS ───────────────────────────────────────────── networks ──·∙
 1737 systems and 1058 sysops on 6 networks. Enter browses a network.
 Network      Systems Online BBSes Points Nodelist of
 FidoNet         1070    885   138   2586 December 10, 2026
 fsxNet           343    320    38      - December 4, 2026
 AgoraNet         123    122     4      - December 4, 2026
 RetroNet          76     76    74      - December 4, 2026
 C-Net             64     64    62      - December 4, 2026
 piNET             61     61    58      - December 4, 2026
```

| screen | what it shows |
|---|---|
| home | the networks: systems, how many are on the Internet, how many are BBSes (`ITN`), points, the date of the nodelist |
| browse | network → zone → region → net → nodes |
| search (`S`) | by address (`2:332/`, `332/706`, `21:1/100`) or by words of the sysop, system name or location |
| node | the entry in words: status, the flags explained, how to reach it, and **the same sysop's systems on the other networks** |
| map (`M`) | the world map with the nodes on it, one network or all (`N` changes network) |
| BBSes (`C`) | the nodes that list a telnet BBS, ready to call |

The screens are drawn by the module (no MCI art); colours and texts are in
`ConfigDefaults` at the top of `gg_atlas.js` and can be overridden in the
menu's `config`.

## Calling a node

From a node's page, `C` connects the caller to that BBS through ENiGMA's stock
`telnet_bridge`. Because a nodelist is written by other people, the module is
careful about where it lets the board connect:

- only a node whose entry has an `ITN` flag, and only to the host and port
  that entry gives;
- the host is resolved by the module itself and must be a **public** address;
  the bridge is handed the checked IP, so a nodelist cannot point the board at
  its own LAN, at localhost or at a mail server's port 25;
- ports 23 and 1024 and up, plus `call.allowPorts`;
- at most `call.perHour` calls per user an hour (user property
  `gg_atlas_calls`); every call is logged.

## Menus

```hjson
atlasMain: {
    desc: FidoNet Atlas
    module: @userModule:gg_atlas
    config: {
        title: FidoNet Atlas
        callMenu: atlasCall           //  the menu below
        call: {
            enabled: true
            perHour: 10
            allowPorts: [ ]           //  extra ports below 1024, if any
        }
        //  mapArt: /path/to/another/map.ans
    }
}

//  the call: the stock telnet bridge; gg_atlas passes host and port
atlasCall: {
    desc: Calling a BBS
    module: telnet_bridge
    config: {
        font: cp437
    }
}
```

## The map

The map is the hand-drawn world map of [gg_threatsentry](../gg_threatsentry)
(`art/ATLAS-WORLDMAP.ANS`, same projection). To place the nodes it needs the
coordinates of the nodelist locations ("Milan, Italy", "Zoetermeer NLD"...).
`atlas_data.js` asks OpenStreetMap's **Nominatim** for them, following its
usage policy: one request a second, a generic User-Agent, and only the public
location text of the nodelist is sent. Each location is asked once and kept in
the mod's database (`db/mods/cloud.gglab.enigma-bbs-atlas.sqlite3`); one that
is not found is asked again only after 90 days. About a thousand locations
take some twenty minutes the first time, then only the new ones.

As a scheduled event in `config.hjson` (300 locations a night):

```hjson
eventScheduler: {
    events: {
        geocodeAtlas: {
            desc: Atlas map: geocode new nodelist locations
            schedule: at 3:40 am
            action: @method:mods/gg_atlas/atlas_data.js:geocodeLocationsScheduledEvent
            args: [ "300" ]
        }
    }
}
```

or by hand, outside the board (it picks up where it stopped):

```
node mods/gg_atlas/geocode.js [max]
```

run from ENiGMA's directory (with Docker:
`docker exec -w /enigma-bbs <container> node mods/gg_atlas/geocode.js`).

Without coordinates everything but the map works.

## Requirements

ENiGMA½ 0.7.x and a [gg_nodelist](../gg_nodelist) recent enough to export `getDatabase()`,
installed and compiling your networks' nodelists.
