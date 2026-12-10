/* jslint node: true */
'use strict';

//
//  gg_games: the board's own games, in one list.
//
//  A plain lightbar of the native doors (NetHack, Crawl, interactive fiction
//  through frotz...), grouped, with a few lines about the one in focus. Each
//  entry only names the menu that runs it -- an abracadabra menu -- so adding
//  a game is a menu entry, not code:
//
//    config: {
//        title: Games
//        games: [
//            {
//                group: Roguelikes
//                title: NetHack 3.6
//                menu: gameNetHack
//                about: "The classic dungeon crawl. ..."
//            }
//            ...
//        ]
//    }
//
//  The screen is drawn by the module (no MCI art). Arrows, Home/End, Enter;
//  Esc or Q leaves.
//

const { MenuModule } = require('../../core/menu_module.js');
const ansi = require('../../core/ansi_term.js');
const { pipeToAnsi } = require('../../core/color_codes.js');
const _ = require('lodash');

exports.moduleInfo = {
    name: 'Games',
    desc: 'A list of the native door games',
    author: 'Guido Giorgi',
    packageName: 'cloud.gglab.enigma-bbs-games',
};

const noop = () => {};

const WIDTH = 79;
const ROW_TITLE = 1;
const ROW_LIST = 3;
const ROW_ABOUT = 18; //  the description: rows 18-22
const ABOUT_LINES = 5;
const ROW_STATUS = 24;
const LIST_ROWS = ROW_ABOUT - 1 - ROW_LIST; //  one blank row above the description

//  ENiGMA's input decoder names (core/term/ansi/input_decoder.js)
const KEY_NAMES = {
    'up arrow': 'up',
    'down arrow': 'down',
    return: 'enter',
    'line feed': 'enter',
};

const ConfigDefaults = Object.freeze({
    title: 'Games',
    colors: Object.freeze({
        frame: '|08',
        title: '|11',
        group: '|03',
        item: '|07',
        focus: '|15|17',
        about: '|07',
        dim: '|08',
        key: '|11',
    }),
});

//  focus kept per session, so coming back from a game lands on the same entry
const LastFocus = new WeakMap();

function clip(s, n) {
    s = String(s || '');
    return s.length > n ? `${s.slice(0, Math.max(0, n - 2))}..` : s;
}

function wrap(text, width) {
    const lines = [];
    let line = '';
    for (const word of String(text || '')
        .split(/\s+/)
        .filter(Boolean)) {
        if (line && line.length + 1 + word.length > width) {
            lines.push(line);
            line = word;
        } else {
            line = line ? `${line} ${word}` : word;
        }
    }
    if (line) {
        lines.push(line);
    }
    return lines;
}

exports.getModule = class GamesModule extends MenuModule {
    constructor(options) {
        super(options);
        this.config = _.defaultsDeep(
            {},
            this.menuConfig.config || {},
            _.cloneDeep(ConfigDefaults)
        );
        this.c = this.config.colors;
        this._onKey = this._onKey.bind(this);

        //  the rows: a heading before each new group, then its games
        this.rows = [];
        let group = null;
        for (const g of this.config.games || []) {
            if (!g || !g.title || !g.menu) {
                continue;
            }
            if (g.group && g.group !== group) {
                group = g.group;
                this.rows.push({ heading: group });
            }
            this.rows.push({ game: g });
        }
        this.games = this.rows.map((r, i) => (r.game ? i : -1)).filter(i => i >= 0);
    }

    initSequence() {
        if (0 === this.games.length) {
            this.client.term.write(
                pipeToAnsi('|07No games are set up yet.\r\n', this.client)
            );
            return this.pausePrompt(() => this.prevMenu(noop));
        }
        const last = LastFocus.get(this.client);
        this.index = this.games.includes(last) ? last : this.games[0];
        this.top = 0;
        this.client.on('key press', this._onKey);
        this.draw();
    }

    leave() {
        this.left = true;
        this.client.removeListener('key press', this._onKey);
        super.leave();
    }

    //  ------------------------------------------------------------ drawing

    at(r, col, s) {
        this.client.term.rawWrite(ansi.goto(r, col));
        this.client.term.write(pipeToAnsi(s, this.client));
        this.client.term.rawWrite('\x1b[0m');
    }

    draw() {
        const c = this.c;
        this.client.term.rawWrite(ansi.resetScreen());
        const left = `${c.frame}∙·── ${c.title}${this.config.title.toUpperCase()} `;
        const used = 6 + this.config.title.length + 1 + 5;
        this.at(
            ROW_TITLE,
            1,
            `${left}${c.frame}${'─'.repeat(Math.max(1, WIDTH - used))}──·∙`
        );
        this.at(ROW_ABOUT - 1, 1, `${c.frame}${'─'.repeat(WIDTH)}`);
        this.at(
            ROW_STATUS,
            1,
            `${c.key}Arrows${c.dim} choose  ${c.key}Enter${c.dim} play  ${c.key}Q${c.dim} back`
        );
        this.drawList();
    }

    drawList() {
        const c = this.c;
        if (this.index < this.top) {
            this.top = this.index;
        }
        if (this.index >= this.top + LIST_ROWS) {
            this.top = this.index - LIST_ROWS + 1;
        }
        //  keep a group's heading on screen with its first game
        if (this.top > 0 && this.rows[this.top - 1].heading && this.index === this.top) {
            this.top -= 1;
        }
        for (let i = 0; i < LIST_ROWS; i++) {
            const n = this.top + i;
            const r = this.rows[n];
            this.client.term.rawWrite(
                ansi.goto(ROW_LIST + i, 1) + '\x1b[0m' + ansi.eraseLine()
            );
            if (!r) {
                continue;
            }
            if (r.heading) {
                this.at(ROW_LIST + i, 2, `${c.group}${clip(r.heading, 70)}`);
            } else {
                const text = ` ${clip(r.game.title, 40)} `.padEnd(42);
                this.at(ROW_LIST + i, 4, `${n === this.index ? c.focus : c.item}${text}`);
            }
        }
        this.drawAbout();
    }

    drawAbout() {
        const c = this.c;
        const g = this.rows[this.index].game;
        const lines = wrap(g.about, WIDTH - 4).slice(0, ABOUT_LINES);
        for (let i = 0; i < ABOUT_LINES; i++) {
            this.client.term.rawWrite(
                ansi.goto(ROW_ABOUT + i, 1) + '\x1b[0m' + ansi.eraseLine()
            );
            if (lines[i]) {
                this.at(ROW_ABOUT + i, 3, `${c.about}${lines[i]}`);
            }
        }
    }

    //  ------------------------------------------------------------ keys

    move(step) {
        const at = this.games.indexOf(this.index);
        const to = Math.min(this.games.length - 1, Math.max(0, at + step));
        if (this.games[to] !== this.index) {
            this.index = this.games[to];
            this.drawList();
        }
    }

    _onKey(ch, key) {
        if (this.left) {
            return;
        }
        const raw = (key && key.name) || '';
        const name = KEY_NAMES[raw] || raw;
        switch (name) {
            case 'up':
                return this.move(-1);
            case 'down':
                return this.move(1);
            case 'page up':
                return this.move(-LIST_ROWS);
            case 'page down':
                return this.move(LIST_ROWS);
            case 'home':
                return this.move(-this.games.length);
            case 'end':
                return this.move(this.games.length);
            case 'enter':
                return this.play();
            case 'escape':
                return this.quit();
        }
        if ('q' === String(ch || '').toLowerCase()) {
            return this.quit();
        }
    }

    play() {
        const g = this.rows[this.index].game;
        LastFocus.set(this.client, this.index);
        this.left = true;
        this.client.removeListener('key press', this._onKey);
        this.client.log.info(
            { game: g.title, menu: g.menu },
            'gg_games: starting a game'
        );
        this.gotoMenu(g.menu, err => {
            if (err) {
                this.client.log.warn(
                    { error: err.message, menu: g.menu },
                    'gg_games: cannot start'
                );
                this.left = false;
                this.client.on('key press', this._onKey);
                this.at(
                    ROW_STATUS,
                    1,
                    `${this.c.dim}That game is not available right now.`
                );
            }
        });
    }

    quit() {
        this.left = true;
        this.client.removeListener('key press', this._onKey);
        this.client.term.rawWrite(ansi.resetScreen());
        return this.prevMenu(noop);
    }
};
