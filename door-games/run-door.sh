#!/bin/bash
#
#  Starts a native game for an ENiGMA½ door (abracadabra module, io: stdio).
#
#    run-door <game> <userId> <userName> [story]
#
#  game: nethack | crawl | frotz (story = a file name in stories/, without
#  its extension). ENiGMA runs as root: privileges are dropped here (user
#  "doorgames", no setuid/setgid, no capabilities, a fresh environment)
#  before the game starts.
#
set -euo pipefail

DATA=/enigma-bbs/doors/games
RUN_AS=doorgames

game=${1:-}
user_id=${2:-}
name=${3:-}
story=${4:-}

fail() {
    printf '\r\n%s\r\n' "$1"
    sleep 3
    exit 1
}

[[ $user_id =~ ^[0-9]{1,9}$ ]] || fail "Door: invalid user."

#  The name the game shows and saves under: safe characters only.
name=$(printf '%s' "$name" | tr -cd 'A-Za-z0-9_-' | cut -c1-20)
[[ -n $name ]] || name="caller$user_id"

home="$DATA/users/$user_id"

#  Game options: a copy in $DATA/config overrides the one in the image, so
#  they can be changed without a rebuild. That directory must not be
#  writable by the game user.
options() {
    if [[ -f $DATA/config/$1 ]]; then
        printf '%s' "$DATA/config/$1"
    else
        printf '%s' "$2"
    fi
}

#  Shared and per-user directories, owned by the game user. Created here, as
#  root (the volume starts empty), and never made writable to anyone else.
prepare() {
    install -d -o "$RUN_AS" -g "$RUN_AS" -m 0750 "$DATA/users" "$home"
    install -d -o "$RUN_AS" -g "$RUN_AS" -m 0750 \
        "$DATA/nethack" "$DATA/nethack/save" "$DATA/nethack/dumps" "$DATA/crawl" "$DATA/crawl/morgue"
    local f
    for f in logfile perm record xlogfile; do
        [[ -e $DATA/nethack/$f ]] || install -o "$RUN_AS" -g "$RUN_AS" -m 0640 /dev/null "$DATA/nethack/$f"
    done
}

#  Runs as the game user, with an environment built from scratch.
run_unprivileged() {
    exec setpriv --reuid="$RUN_AS" --regid="$RUN_AS" --clear-groups --no-new-privs \
        --inh-caps=-all --bounding-set=-all \
        env -i HOME="$home" TERM=ansi LANG=C LC_ALL=C PATH=/usr/bin:/bin:/usr/games \
        USER="$RUN_AS" LOGNAME="$RUN_AS" "$@"
}

prepare
cd "$home"

case $game in
nethack)
    #  WIZARDS in /etc/nethack/sysconf is "root games": the game user is not
    #  there, so no wizard mode. No SHELLERS line: no shell escape.
    cd /usr/lib/games/nethack
    run_unprivileged NETHACKOPTIONS="$(options nethackrc /etc/nethack/nethackrc.doors)" HACKDIR=/usr/lib/games/nethack \
        /usr/lib/games/nethack/nethack-console -u "$name"
    ;;
crawl)
    #  Saves and high scores shared in crawl/; wizard and explore mode turned
    #  off last, so no options file can turn them back on.
    run_unprivileged /usr/games/crawl -name "$name" -dir "$DATA/crawl/" \
        -rc "$(options crawlrc /etc/crawl-doors.rc)" -morgue "$DATA/crawl/morgue/" -macro "$home/" \
        -extra-opt-last wiz_mode=never -extra-opt-last explore_mode=never
    ;;
frotz)
    [[ $story =~ ^[a-z0-9_-]{1,40}$ ]] || fail "Door: invalid story."
    file=""
    for ext in z8 z5 z3 zblorb z4 z6 z7; do
        if [[ -f $DATA/stories/$story.$ext ]]; then
            file="$DATA/stories/$story.$ext"
            break
        fi
    done
    [[ -n $file ]] || fail "Door: story not installed."
    #  One directory per story: saves go there, and -R keeps frotz from
    #  reading or writing anywhere else (file names the caller types included).
    dir="$home/if/$story"
    install -d -o "$RUN_AS" -g "$RUN_AS" -m 0750 "$home/if" "$dir"
    cd "$dir"
    run_unprivileged /usr/games/frotz -q -R "$dir" "$file"
    ;;
*)
    fail "Door: unknown game."
    ;;
esac
