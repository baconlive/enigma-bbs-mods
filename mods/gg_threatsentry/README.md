# ThreatSentry for ENiGMA½

The first screen of a call: it looks up where the caller comes from, draws a
world map with a marker on that position and seven threat lights (Tor, proxy,
anonymous, known attacker, known abuser, threat, bogon), and asks for **ESC
twice** within a countdown. Bots that do not answer are disconnected.

The keys are read from the caller, not from the socket: the terminal's own
replies (telnet negotiation, SyncTERM capability answers) do not count as an
answer.

Lookups go to [ipdata.co](https://ipdata.co) when an API key is set (threat
flags included), otherwise to ipapi.co (location only). Private and loopback
addresses are not looked up.

## Credits

- The bot check comes from
  [ja_bot_barbeque](https://github.com/robbiew/enigma-bbs-bot-barbeque) by
  robbiew (BSD 2-Clause).
- The screen follows **ThreatSentry** for Mystic BBS by StackFault (Phenom
  Productions, bbs.bottomlessabyss.net).
- The world map is a text bitmap traced from Wikimedia Commons'
  [Flag map of the World.svg](https://commons.wikimedia.org/wiki/File:Flag_map_of_the_World.svg)
  by JoKalliauer (public domain), with mountain ranges from
  [Natural Earth](https://www.naturalearthdata.com/) (public domain), then
  touched up by hand.

## The world map

![World map](../../assets/threatsentry-worldmap.png)

Copy `THREATSENTRY-WORLDMAP.ANS` into your theme's art directory (or
`art/general/`). The marker is placed with the same projection the map is
drawn with (`MAP` in `gg_threatsentry.js`: rows 2-22 from 84N to 58S, columns
2-79 for all longitudes), so it lands on the caller's spot.

The map is pixel art in the classic BBS style: textured blue sea, green land
with a black contour, brown mountain ranges, white ice. Its source is
`worldmap.txt`, 42 lines of 78 characters (`.` sea, `#` land, `^` mountains,
`*` ice; two lines make one row of half-block cells). Edit it and render it
again with:

```sh
python3 tools/worldmap.py mods/gg_threatsentry/worldmap.txt THREATSENTRY-WORLDMAP.ANS
```

To start a new bitmap from an equirectangular image (any world map with a
transparent or white sea) there is `tools/worldmap-from-image.py`; from
Natural Earth data, `tools/worldmap-trace.py`. Both need Pillow and give a
draft to finish by hand.

If you change `MAP`, change the same numbers in `tools/worldmap.py`.

## Menu

Make it the `firstMenu` of the telnet login server (`loginServers.telnet.firstMenu`):

```hjson
threatSentry: {
    module: @userModule:gg_threatsentry
    config: {
        countdown: 10              //  seconds to answer
        escapeMaxInterval: 1500    //  ms between the two ESC
        timeoutAction: disconnect  //  or "continue" to let everyone in
        prompt: "press ESC twice to continue"
        timeZone: Europe/Rome      //  the "BBS" clock; default: the process's TZ
        //  apiKey: "..."          //  ipdata.co, optional
        //  borderStyle: style2    //  style1 blocks, style2 lines, style3 dots
        //  testIp: "1.2.3.4"      //  try the screen with another address
    }
    next: telnetConnected
}
```

For SSH, where the caller has already logged in, the same module can just show
the screen: `countdown: 4`, `timeoutAction: continue`.

Never hard-code an address for testing in the code: use `testIp`, and remove
it when done — it is looked up for every caller.
