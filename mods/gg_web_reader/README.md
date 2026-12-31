# Web message reader for ENiGMA½

ENiGMA½ has a web server and a REST API, but no page to read the message
base with. This mod adds one at `/reader/`: a single page, no libraries and
no build step, where a caller logs in with the BBS user name and password and
reads, searches and writes messages from a browser or a phone.

- **Areas** grouped by conference, with total and new counts, and a "new
  only" filter.
- **New, All and Threads** views of an area. The read pointer is the BBS one:
  what is read here is read from the terminal too, and the other way round.
- **Threads** by latest activity, built from the reply links (FTN `REPLY`,
  QWK reply numbers) with a fallback on the subject for replies that do not
  say what they answer.
- **ANSI** messages are drawn as on a terminal (CP437, 16 colours), with a
  switch to plain text.
- **Full-text search** in one area, one conference or everything the caller
  can read: `"exact phrase"`, `word*`, `subject:word`, `from:name`.
- **Posting and replying** in echomail areas, with the quote made by the
  core and a preview before sending.
- **Mail**: every caller sees their own mail between users; the sysop also
  gets a Netmail folder and can write netmail.
- **Two-factor authentication**: accounts with 2FA are asked for the code
  after the password.
- Keys: `J` / `K` next and previous message, `R` reply, `/` search.

ENiGMA's code is left untouched. To remove the reader, delete the folder and
restart.

## Requirements

- ENiGMA½ 0.7.x (current `master`) with the
  [web server](https://github.com/NuSkooler/enigma-bbs/blob/master/website/src/content/docs/servers/contentservers/web-server.md)
  enabled.
- The
  [REST API](https://github.com/NuSkooler/enigma-bbs/blob/master/website/src/content/docs/servers/contentservers/rest-api.md)
  handler enabled: the reader logs in through it.

```hjson
contentServers: {
    web: {
        handlers: {
            restApi: {
                enabled: true
            }
        }
    }
}
```

- Optional: [gg_nodelist](../gg_nodelist), for the suggestions and warnings
  on netmail addresses. Without it netmail works the same, with no hints.

## Installing

1. Copy this folder into ENiGMA's `mods/` directory: `mods/gg_web_reader/`.
2. Restart ENiGMA½.

There is no menu to add and nothing to configure: the mod only has a
`moduleInitialize()`, which waits for the web server and adds its routes to
it. The log says `gg_web_reader: web reader registered`. The page is then at
`https://your.bbs/reader/`, and shows the board's name
(`general.boardName`).

The files in `www/` are read at each request, so the page can be restyled
without a restart.

## Who sees what

Access is the stock API's: a login at `/_enig/api/v1/auth/login`, then a
bearer token kept in memory and the API's HttpOnly refresh cookie. Every
request is checked against the core ACS of the real user, so a caller sees
and writes exactly where they could from the BBS.

- Internal areas stay out, as in the stock API.
- Private mail: each caller sees only messages sent by or to them.
- Netmail, reading and writing, and the nodelist lookups are for the sysop
  only (user 1 or the `sysops` group).
- A message is posted the way the full-screen editor does it: same sender
  name (the area's `realNames`), same `persistMessage`, same statistics and
  `UserPostMessage` event. Netmail leaves only if `ftn_bso` has a route for
  the address.

An echomail message goes out to a network and cannot be taken back, so there
are limits per caller: 20 messages an hour, the same text refused twice in two
minutes, 30 searches a minute.

The page is served with a strict `Content-Security-Policy` (no inline code,
no outside resources) and `noindex`. If your board's web server is reachable
from the Internet, so is the login page: put it behind the same protection as
the rest of the API (HTTPS, a rate limit or a WAF on the reverse proxy).

## The API

The page talks to the stock API for the login and to these routes, added
under `/_gg/reader/v1/`, for what the stock API does not provide: lists newest
first, read pointers, new counts, threads and search.

| route | what it does |
|---|---|
| `GET areas` | conferences and areas the caller can read, with total, new and latest post (`?fresh=1` skips the one-minute cache) |
| `GET mail` | the caller's mail folders with new counts |
| `GET areas/<tag>/messages` | the list, newest first (`?before=<id>`, `?limit=<n>`), or `?after=<id>` for the following ones, oldest first |
| `GET areas/<tag>/threads` | conversations, by latest activity |
| `GET messages/<uuid>` | a whole message |
| `POST areas/<tag>/read` | moves the read pointer forward (`{ messageId }`) |
| `GET messages/<uuid>/reply` | a reply draft: recipient, `RE:` subject, quote |
| `POST areas/<tag>/messages` | posts a message (`{ to, subject, body, replyTo }`); in `_netmail` a netmail (`+ toAddress`) |
| `GET search?q=` | full-text search (`scope=all`, `net:<conference>` or `area:<tag>`, `subjectsOnly=1`, `limit`, `before`) |
| `GET nodes?q=`, `GET nodes/check?address=` | nodelist lookups and the netmail route for an address (sysop) |

All of them want `Authorization: Bearer <token>` and answer JSON; errors use
the same problem-details shape as the stock API.

## Notes

- Search uses ENiGMA's own full-text index (`message_fts`); mail is not
  searched.
- A large area is read in chunks when its threads are first built, so the
  BBS keeps answering meanwhile; the result is cached until the area changes.
- The colours and the layout are in `www/reader.css`.
