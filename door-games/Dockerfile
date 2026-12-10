#  The ENiGMA½ image from upstream plus native games for the board's doors.
#
#    cd door-games
#    docker build --build-arg BASE=enigmabbs-gg:<date> -t enigmabbs-games:<date> .
#
#  The games never run as root: /usr/local/bin/run-door drops to the
#  "doorgames" user (uid 1600) before starting one. What has to last (high
#  scores, saved games, story files) lives in /enigma-bbs/doors/games, a
#  volume, so the image can be rebuilt without losing anything.

ARG BASE=enigmabbs-gg:latest
FROM ${BASE}

ENV DEBIAN_FRONTEND=noninteractive

#  nethack-console: NetHack 3.6 on a tty. frotz: a Z-machine interpreter
#  (Infocom and interactive fiction). crawl: Dungeon Crawl Stone Soup, console.
RUN apt-get update \
    && apt-get install -y --no-install-recommends nethack-console frotz crawl \
    && rm -rf /var/lib/apt/lists/*

#  NetHack's variable files point at the volume. Its binary is setgid games,
#  but under --no-new-privs setgid does not apply: the directories belong to
#  "doorgames" instead.
RUN groupadd -g 1600 doorgames \
    && useradd -u 1600 -g 1600 -d /nonexistent -M -s /usr/sbin/nologin doorgames \
    && rm -rf /var/games/nethack \
    && ln -s /enigma-bbs/doors/games/nethack /var/games/nethack

COPY run-door.sh /usr/local/bin/run-door
COPY nethackrc /etc/nethack/nethackrc.doors
COPY crawlrc /etc/crawl-doors.rc
RUN chmod 755 /usr/local/bin/run-door && chmod 644 /etc/nethack/nethackrc.doors /etc/crawl-doors.rc
