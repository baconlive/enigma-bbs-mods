# Native door games for ENiGMA½ in Docker

An image built on top of your ENiGMA½ image that adds three classic
console games as doors, run by ENiGMA's stock `abracadabra` module:

- **NetHack 3.6** (`nethack-console`);
- **Dungeon Crawl Stone Soup** (`crawl`, console);
- **frotz**, a Z-machine interpreter for interactive fiction (Infocom games and
  the many written since).

They come from the Debian packages of the base image; nothing is compiled.

## Safety

ENiGMA½ runs as root in its container, and a door is a program the caller
types into. `run-door` therefore drops privileges **before** a game starts:

- a dedicated user, `doorgames` (uid 1600), no supplementary groups;
- `--no-new-privs`, no capabilities, an empty environment rebuilt from
  scratch;
- no wizard or explore mode (NetHack's `WIZARDS` does not list the user,
  Crawl gets `wiz_mode=never` and `explore_mode=never` as its last options),
  no shell escape;
- frotz runs with `-R`: it reads and writes only in the caller's directory
  for that story, whatever file name is typed at SAVE;
- the user name passed by ENiGMA is cut down to `A-Za-z0-9_-`, 20 characters;
  user ids and story names are checked.

## What is kept

Everything that has to last lives in `/enigma-bbs/doors/games`, which should
be a volume (or a bind mount) so the image can be rebuilt without losing it:

```
doors/games/
  nethack/        high scores, saved games, dumps (shared)
  crawl/          saves, scores, morgue (shared)
  users/<id>/     each caller's own files; if/<story>/ for frotz saves
  stories/        the story files: <name>.z5, .z8, .z3, .zblorb...
  config/         optional: nethackrc / crawlrc that override the image's
```

`run-door` creates the directories it needs on first use. The `config/`
directory must not be writable by the game user.

Story files are not included: put in `stories/` the ones you are allowed to
share (the IF Archive has many free ones).

## Build

```
cd door-games
docker build --build-arg BASE=<your ENiGMA½ image>:<tag> -t enigmabbs-games:<tag> .
```

then run the board from `enigmabbs-games:<tag>`, with `doors/games` on a
volume.

## Menus

One `abracadabra` menu per game; [gg_games](../mods/gg_games) can list them.

```hjson
gameNetHack: {
    desc: Playing NetHack
    module: abracadabra
    config: {
        name: NetHack
        cmd: /usr/local/bin/run-door
        args: [ "nethack", "{userId}", "{userName}" ]
        cwd: /
        encoding: cp437
        io: stdio
    }
}

gameCrawl: {
    desc: Playing Crawl
    module: abracadabra
    config: {
        name: Crawl
        cmd: /usr/local/bin/run-door
        args: [ "crawl", "{userId}", "{userName}" ]
        cwd: /
        encoding: cp437
        io: stdio
    }
}

//  a story: doors/games/stories/tristam-island.z3
gameIfTristam: {
    desc: Playing Tristam Island
    module: abracadabra
    config: {
        name: Tristam Island
        cmd: /usr/local/bin/run-door
        args: [ "frotz", "{userId}", "{userName}", "tristam-island" ]
        cwd: /
        encoding: cp437
        io: stdio
    }
}
```

NetHack uses the IBM (CP437) graphics set and the numeric keypad for moving
(`number_pad:1`); Crawl is plain ASCII. See `nethackrc` and `crawlrc`.
