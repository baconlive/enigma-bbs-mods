# Nodelist for ENiGMA½

ENiGMA½ routes netmail by zone (`scannerTossers.ftn_bso.netMail.routes`) and
never reads a nodelist: a netmail is addressed by typing `Name @ 2:332/706`,
and nothing tells the caller whether that node exists, who runs it or whether
it is down. This mod gives the board a nodelist again.

It finds the **newest nodelist and pointlist of each network in your file
areas**, the ones ENiGMA's TIC processor already fills, unpacks them and
keeps every entry in its own database. Other modules ask it:

```js
const nodelist = require('../gg_nodelist/gg_nodelist.js');

nodelist.findNode('2:332/706');
//  { network: 'fidonet', list: 'nodelist', address: '2:332/706', kind: 'Node',
//    name: 'Sea Link BBS', location: 'Livorno', sysop: 'Guido Giorgi',
//    phone: '-Unpublished-', speed: '300', flags: 'CM,XA,MO,IBN,INA:bbs.gglab.cloud', ... }

nodelist.searchNodes('Giorgi');           //  sysop, system name or location
nodelist.searchNodes('2:332/');           //  the start of an address
nodelist.searchNodes('fido', { network: 'fsxnet', nodesOnly: true, limit: 20 });
```

A viewer for callers and an address picker for netmail are built on top of
it; this part only compiles and answers.

## How it picks a list

- **Newest by the list's own date.** The first line of a nodelist says which
  day it is for (`;A FidoNet Nodelist for Monday, December 7, 2026 -- Day
  number 341`). That date decides, not the upload time: an imported or
  re-hatched archive can carry a list from months ago.
- **Plain files and archives.** A list can sit in the area as itself
  (`Z2DAILY.341`) or inside an archive: `NODELIST.Z38`, or an infopack with
  `CNETPCK/CNET.338` among other files. Archives are opened with ENiGMA's own
  archivers (`archives.archivers` in the configuration), so anything ENiGMA
  can extract works.
- **Several areas, several names.** A network can take its list from more
  than one area and file name, e.g. FidoNet's weekly `NODELIST.*` and the
  daily `Z2DAILY.*`: the newest of all of them wins.
- **Nothing to read, nothing lost.** A network whose areas no longer hold a
  list (say, emptied at New Year) keeps the entries of its last list.
- **Cheap to run often.** What each file holds is remembered by file ID and
  SHA-256, so only new files are opened. On a Raspberry Pi 5, the first run
  over about 600 files takes 4 seconds, and later runs take a few
  milliseconds.

Entries follow FTS-5000 (nodelists) and FTS-5002 (pointlists, `Boss`
blocks). `Zone`, `Region` and `Host` lines are kept as `z:n/0` entries, and
underscores in names become spaces.

### ZIPs that 7-Zip refuses

Some hubs send ZIPs that 7-Zip, ENiGMA's default ZIP handler, cannot read:
it reports a missing volume and leaves an empty file behind, while Info-ZIP's
`unzip` opens them fine. When a ZIP fails or comes out empty, the mod tries
the `InfoZip` archiver from the configuration as well (it is in ENiGMA's
defaults: install `unzip`).

## Configuration

A file of its own, `gg_nodelist.hjson`, in ENiGMA's `config/` directory (beside
`config.hjson`). It is not a block of `config.hjson`, because ENiGMA warns
about every key there that it does not know, at each start and reload. The
file is read again whenever it changes, so there is nothing to restart.

For each network, give a `nodelist`, a `pointlist`, or both. Each one lists
the file areas to look in (`areas`) and the names of the list files
(`fileNames`, DOS wildcards, matched against the name inside the archive):

```hjson
{
    networks: {
        fidonet: {
            name: "FidoNet"
            nodelist: {
                areas: [ "nodelisz", "z2daily" ]
                fileNames: [ "NODELIST.*", "Z2DAILY.*" ]
            }
            pointlist: {
                areas: [ "z2pnt" ]
                fileNames: [ "Z2PNT.*" ]
            }
        }
        fsxnet: {
            name: "fsxNet"
            nodelist: { areas: [ "fsx_node" ], fileNames: [ "FSXNET.*" ] }
        }
    }
}
```

- The keys (`fidonet`, `fsxnet`) are yours. They are what `network` holds in
  the entries.
- Quote `name` when a block sits on one line: an unquoted hjson string runs to
  the end of the line.
- A file the area holds as `NODELIST(1).338`, because the name was already
  taken, still matches `NODELIST.*`.
- A network you remove from the block is removed from the database at the
  next compile. With no file, or no network in it, nothing is compiled and
  nothing is removed.

## Compiling

As a scheduled event, under `eventScheduler.events` in `config.hjson`. It
runs inside ENiGMA, so the lists are fresh soon after the TIC files arrive:

```hjson
compileNodelists: {
    desc: Compile the nodelists
    schedule: every 1 hours
    action: @method:mods/gg_nodelist/gg_nodelist.js:compileNodelistsScheduledEvent
}
```

`args: [ "--force" ]` re-reads every list even when the newest is the one
already compiled. The event's output, one line per list, shows in the WFC
task detail; the log gets a line only when a list changed.

From the command line, run from ENiGMA's directory. The same configuration and
databases are used, in a process of its own:

```
node mods/gg_nodelist/compile.js              compile what changed
node mods/gg_nodelist/compile.js --force      re-read every list
node mods/gg_nodelist/compile.js --sources    what was compiled, from which file
node mods/gg_nodelist/compile.js --find 2:332/706
node mods/gg_nodelist/compile.js --search "Giorgi" [--network fidonet]
```

```
fidonet nodelist: day 341/2026 from z2daily/Z2DAILY.341, 1268 entries
fidonet pointlist: day 331/2026 from z2pnt/Z2PNT.Z31 (Z2PNT.331), 2586 entries
fsxnet nodelist: day 338/2026 from fsx_node/FSXNET.Z38 (FSXNET.338), 350 entries
cnet nodelist: day 338/2026 from cnt_nodeinf/CNTPK338.ZIP (CNET.338), 67 entries
```

## The API

| function | returns |
|---|---|
| `findNode(address)` | the entry of an address (string or ENiGMA `Address`), or `null`; a nodelist entry wins over a pointlist one |
| `searchNodes(text, { network, limit, nodesOnly })` | entries whose address starts with `text`, or whose sysop, name or location hold every word of it; exact matches first, at most `limit` (50, up to 500) |
| `getInternetInfo(entry)` | `{ host, binkp, telnet }` from the `INA`, `IBN` and `ITN` flags |
| `getNetworkName(network)` | the configured `name` of a network |
| `getNodelistSources()` | what was compiled: network, list, area, file, member, year, day, title, entries |
| `compileNodelists({ force, progress }, cb)` | compiles; `cb(err, lines)` |
| `getDatabase()` | the compiled database itself (better-sqlite3), for mods that need queries of their own, such as [gg_atlas](../gg_atlas); read only |

The database is `db/mods/cloud.gglab.enigma-bbs-nodelist.sqlite3`. Delete it
to start over: the next compile rebuilds it.

## Requirements

ENiGMA½ 0.7.x. Nothing to install beyond the archivers your lists come in
(`unzip` for the ZIPs above).
