# InterBBS LastCallers for ENiGMA½

A port of **xq-ilc** by xqtr (andr01d, 2018), the Mystic mod that shows who
called the BBSes of an FTN network.

![All the BBSes seen](../../assets/ilc-bbs-list.png)

- the last 10 callers of the whole network (`SPACE` switches between user /
  BBS / location / date and BBS / address / system);
- `T` the ten BBSes with the most logins, `L` all of them A to Z: `ENTER`
  connects to the chosen BBS via telnet;
- `H` help, `Q`/ESC to quit; a random BBS fades in and out at the bottom.

## Formats read

- **xq-ilc**: from `ibbslastcall` to `All`, subject `ibbslastcall-data`,
  seven rot47 lines between `>>> BEGIN` and `>>> END`.
- **Synchronet variant** (futureland.today and others): from `IBBSLastCall`
  to `All`, a rot47 header `epoch|alias|city|country|client|door|bbs|url|system`
  and data lines between `BEGIN` and `END`. xq-ilc ignored it.

The last ten are sorted by the time of the call, not by arrival; times in the
future (a wrong clock at the sender) count as "now".

## Telnet only to public addresses

Addresses come from network messages, and anyone can announce one that points
into your LAN. The mod resolves the name, refuses loopback, private, CGNAT,
link-local and multicast addresses (IPv6 too), and hands ENiGMA's
`telnet_bridge` the checked IP, not the name.

## Menus

```hjson
ilc: {
    desc: InterBBS LastCallers
    module: @userModule:gg_ilc
    config: {
        ilc: {
            areaTag: fsx_dat
            publish: false             //  announce our logins in the echo
            waitForVisibility: false   //  true with gg_invisible in the login sequence
            address: "bbs.example.org:23"  //  how others reach us
            system: Linux
            telnetMenu: ilcTelnet
            deleteProcessed: false     //  remove the messages already read
            dateFormat: DD/MM/YY       //  how call dates are shown (moment.js format)
        }
    }
}
ilcTelnet: {
    desc: InterBBS telnet
    module: telnet_bridge
    config: { font: cp437 }
}
```

Logins are announced by the module itself (it listens to the `UserLogin`
event), using the `config.ilc` block of the first menu in the caller's theme
that has one. Invisible logins are not announced.

Every BBS sends the date of a call in its own format (Mystic's is the
sysop's choice): `10/12/26` may be 10 December, 12 October or, from a board
that writes the year first, 26 December 2010. The list shows them all in
`dateFormat`, picking for each the reading closest to the date of its
message; a date that cannot be read at all is replaced by the date of the
message.

At every login, after the announcement, the module also reads what reached
the echo since its last read (calls from the network and our own), so the
list is current without waiting for someone to open it.

With `waitForVisibility: true` in the `ilc` block, the call is announced
when [gg_invisible](../gg_invisible/README.md) has asked whether the login
is invisible, not at `UserLogin`: ENiGMA fires that event as soon as the
password checks out, before the question, so an invisible login would
otherwise reach the network anyway.

## Moving from Mystic

```sh
python3 tools/ilc-from-mystic.py /mystic/scripts/xq-ilc mystic-ilc.json
cp mystic-ilc.json /enigma-bbs/mods/gg_ilc/
```

Imported once: the ten callers, every BBS with its login count, then the echo
messages that arrived after Mystic's last read (`readUntil`, the time of
`bbs.json`). Keep the file there: its `readUntil` also dates the ten callers.

## Data

`db/mods/cloud.gglab.enigma-bbs-ilc.sqlite3`: tables `caller`, `bbs` and
`state` (`mystic_imported`, `last_message_id`, `last_sbbs_message_id`).

## License

GPL 3 (see [LICENSE](LICENSE)), as xq-ilc.
