/* jslint node: true */
'use strict';

//
//  gg_beacons: Beacons, a logic puzzle door for ENiGMA½.
//
//  The coast is split into coloured regions. Light one beacon in every
//  region, every row and every column; no two beacons may touch, not even at
//  a corner. Every puzzle has one solution, reachable by deduction alone
//  (see beacons_puzzle.js).
//
//    Beacon of the day   one 8x8 puzzle a day, the same for everyone, with
//                        a board of the day's best times
//    Free play           Easy 6x6 to Expert 9x9, a new puzzle every time
//
//  A game left half way is kept (a user property) and picked up again.
//  Times are kept in the module's own database.
//
//  Keys: arrows (or 8 4 6 2), Enter/Space cycles a cell (empty, mark,
//  beacon), B beacon, X mark, U undo, H hint (+30 s), A auto-marks around a
//  beacon on/off, R restart, Q leaves.
//

const { MenuModule } = require('../../core/menu_module.js');
const ansi = require('../../core/ansi_term.js');
const { pipeToAnsi } = require('../../core/color_codes.js');
const db = require('../../core/database.js');
const Puzzle = require('./beacons_puzzle.js');
const _ = require('lodash');
const moment = require('moment');

exports.moduleInfo = {
    name: 'Beacons',
    desc: 'A logic puzzle: one beacon per region, row and column',
    author: 'Guido Giorgi',
    packageName: 'cloud.gglab.enigma-bbs-beacons',
};

const noop = () => {};

const LEVELS = Object.freeze([
    { key: '1', name: 'Easy', size: 6, opts: { maxLevel: 2 } },
    { key: '2', name: 'Normal', size: 7, opts: { maxLevel: 3 } },
    { key: '3', name: 'Hard', size: 8, opts: { minLevel: 2 } },
    { key: '4', name: 'Expert', size: 9, opts: { minLevel: 3 } },
]);
const DAILY = Object.freeze({
    name: 'Beacon of the day',
    size: 8,
    opts: { minLevel: 2 },
});
const HINT_SECONDS = 30;
const SAVED_GAME = 'gg_beacons_game'; //  user property

//  Region looks: a dark background colour, and for the last few a shaded
//  fill, so ten regions stay apart and white or yellow reads on all of them.
const LOOKS = Object.freeze([
    { bg: '|17', fill: ' ', fg: '' },
    { bg: '|18', fill: ' ', fg: '' },
    { bg: '|19', fill: ' ', fg: '' },
    { bg: '|20', fill: ' ', fg: '' },
    { bg: '|21', fill: ' ', fg: '' },
    { bg: '|22', fill: ' ', fg: '' },
    { bg: '|16', fill: '▒', fg: '|08' },
    { bg: '|18', fill: '░', fg: '|10' },
    { bg: '|17', fill: '░', fg: '|11' },
    { bg: '|16', fill: '░', fg: '|05' },
]);

const ConfigDefaults = Object.freeze({
    title: 'Beacons',
    colors: Object.freeze({
        frame: '|08',
        title: '|11',
        text: '|07',
        bright: '|15',
        dim: '|08',
        key: '|11',
        good: '|10',
        bad: '|12',
        beacon: '|14',
    }),
});

//  ------------------------------------------------------------ storage

const SCHEMA = `
    CREATE TABLE IF NOT EXISTS result (
        id          INTEGER PRIMARY KEY,
        kind        TEXT NOT NULL,      --  daily | free
        day         TEXT NOT NULL,      --  YYYY-MM-DD, local time
        seed        TEXT NOT NULL,
        size        INTEGER NOT NULL,
        user_id     INTEGER NOT NULL,
        user_name   TEXT NOT NULL,
        seconds     INTEGER NOT NULL,   --  hints included
        hints       INTEGER NOT NULL,
        failed      INTEGER NOT NULL DEFAULT 0, --  1: a beacon lit in the wrong place
        finished_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS result_by_day ON result (kind, day, seconds);
    CREATE UNIQUE INDEX IF NOT EXISTS result_one_daily ON result (day, user_id) WHERE kind = 'daily';
`;

let beaconsDb = null;

function getDatabase() {
    if (!beaconsDb) {
        db.loadDatabaseForMod(exports.moduleInfo, (err, modDb) => {
            if (err) {
                throw err;
            }
            //  a database made before the failed column: add it first, since
            //  the schema's CREATE TABLE leaves an existing table alone
            const hasTable = modDb
                .prepare(
                    `SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'result'`
                )
                .get();
            if (
                hasTable &&
                !modDb
                    .prepare('PRAGMA table_info(result)')
                    .all()
                    .some(col => 'failed' === col.name)
            ) {
                modDb.exec(
                    'ALTER TABLE result ADD COLUMN failed INTEGER NOT NULL DEFAULT 0'
                );
            }
            modDb.exec(SCHEMA);
            beaconsDb = modDb;
        });
    }
    return beaconsDb;
}

function today() {
    return moment().format('YYYY-MM-DD');
}

function clock(seconds) {
    const s = Math.max(0, Math.floor(seconds));
    const h = Math.floor(s / 3600);
    const mm = String(Math.floor((s % 3600) / 60)).padStart(h ? 2 : 1, '0');
    const ss = String(s % 60).padStart(2, '0');
    return h ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

//  Every region its own look: the plain colours to the biggest regions, the
//  shaded fills to the smallest (at most ten regions, ten looks).
function regionLooks(regions) {
    const n = regions.length;
    const size = new Array(n).fill(0);
    regions.forEach(row => row.forEach(g => (size[g] += 1)));
    const order = [...Array(n).keys()].sort((x, y) => size[y] - size[x] || x - y);
    const look = new Array(n).fill(0);
    order.forEach((g, i) => (look[g] = i % LOOKS.length));
    return look;
}

//  ENiGMA's input decoder names (core/term/ansi/input_decoder.js)
const KEY_NAMES = {
    'up arrow': 'up',
    'down arrow': 'down',
    'left arrow': 'left',
    'right arrow': 'right',
    return: 'enter',
    'line feed': 'enter',
};

const EMPTY = 0;
const MARK = 1;
const BEACON = 2;

exports.getModule = class BeaconsModule extends MenuModule {
    constructor(options) {
        super(options);
        this.config = _.defaultsDeep(
            {},
            this.menuConfig.config || {},
            _.cloneDeep(ConfigDefaults)
        );
        this.c = this.config.colors;
        this._onKey = this._onKey.bind(this);
    }

    initSequence() {
        try {
            getDatabase();
        } catch (e) {
            this.client.log.warn({ error: e.message }, 'gg_beacons: no database');
        }
        this.client.on('key press', this._onKey);
        this.showMenu();
    }

    leave() {
        this.left = true;
        this.stopClock();
        this.saveGame();
        this.client.removeListener('key press', this._onKey);
        super.leave();
    }

    quit() {
        if (this.quitting) {
            return;
        }
        this.quitting = true;
        this.stopClock();
        this.saveGame();
        this.client.removeListener('key press', this._onKey);
        this.client.term.rawWrite(ansi.resetScreen());
        return this.prevMenu(noop);
    }

    //  ------------------------------------------------------------ drawing

    at(r, col, s) {
        this.client.term.rawWrite(ansi.goto(r, col));
        this.client.term.write(pipeToAnsi(s, this.client));
        this.client.term.rawWrite('\x1b[0m');
    }

    clearLine(r) {
        this.client.term.rawWrite(ansi.goto(r, 1) + '\x1b[0m' + ansi.eraseLine());
    }

    frame(title) {
        const c = this.c;
        this.client.term.rawWrite(ansi.resetScreen());
        const name = this.config.title.toUpperCase();
        const left = `${c.frame}∙·── ${c.title}${name} `;
        const right = title ? ` ${c.bright}${title} ${c.frame}──·∙` : `${c.frame}──·∙`;
        const used = 6 + name.length + 1 + (title ? title.length + 7 : 4);
        this.at(1, 1, `${left}${c.frame}${'─'.repeat(Math.max(1, 79 - used))}${right}`);
    }

    //  ------------------------------------------------------------ the menu

    showMenu() {
        this.screen = 'menu';
        this.game = null;
        const c = this.c;
        this.frame('');
        const rules = [
            `${c.text}The coast is split into coloured regions. Light ${c.bright}one beacon${c.text} in every`,
            `${c.text}region, every row and every column. Two beacons may ${c.bright}never touch${c.text},`,
            `${c.text}not even at a corner. Every puzzle has one solution, found by logic alone.`,
            `${c.text}Think before you light: ${c.bad}a beacon in the wrong place ends the game${c.text}.`,
        ];
        rules.forEach((l, i) => this.at(3 + i, 3, l));

        const saved = this.savedGame();
        const dayDone = this.dailyResult();
        let daily = `${c.key}D${c.text}  ${DAILY.name} ${c.dim}(${DAILY.size}x${DAILY.size}, the same for everyone)`;
        if (dayDone && dayDone.failed) {
            daily += `  ${c.bad}lost today`;
        } else if (dayDone) {
            daily += `  ${c.good}solved in ${clock(dayDone.seconds)}`;
        } else if (saved && 'daily' === saved.kind && saved.day === today()) {
            daily += `  ${c.beacon}in progress`;
        }
        this.at(8, 3, daily);
        LEVELS.forEach((l, i) => {
            let line = `${c.key}${l.key}${c.text}  ${l.name.padEnd(7)} ${c.dim}${l.size}x${l.size}`;
            if (saved && 'free' === saved.kind && saved.size === l.size) {
                line += `  ${c.beacon}in progress`;
            }
            this.at(10 + i, 3, line);
        });
        this.at(15, 3, `${c.key}T${c.text}  Today's best times`);
        this.at(16, 3, `${c.key}Q${c.text}  Leave`);

        const mine = this.myStats();
        if (mine) {
            this.at(
                18,
                3,
                `${c.dim}You have solved ${c.text}${mine.solved}${c.dim} puzzle${1 === mine.solved ? '' : 's'}.`
            );
        }
        this.at(24, 1, `${c.dim}Choose with the key shown.`);
    }

    menuKey(ch, name) {
        const k = String(ch || '').toLowerCase();
        if ('d' === k) {
            return this.startDaily();
        }
        const level = LEVELS.find(l => l.key === k);
        if (level) {
            return this.startFree(level);
        }
        if ('t' === k) {
            return this.showBest();
        }
        if ('q' === k || 'escape' === name) {
            return this.quit();
        }
    }

    showBest() {
        this.screen = 'best';
        const c = this.c;
        this.frame("today's best");
        const rows = this.bestToday(15);
        this.at(3, 3, `${c.bright}${DAILY.name}, ${moment().format('dddd D MMMM YYYY')}`);
        if (0 === rows.length) {
            this.at(5, 3, `${c.text}Nobody has solved it yet. Be the first!`);
        }
        rows.forEach((r, i) => {
            const me = r.user_id === this.client.user.userId;
            const hints = r.hints
                ? `${c.dim} (${r.hints} hint${1 === r.hints ? '' : 's'})`
                : '';
            this.at(
                5 + i,
                3,
                `${c.dim}${String(i + 1).padStart(2)}. ${me ? c.good : c.text}${r.user_name.padEnd(24)} ${c.bright}${clock(r.seconds).padStart(7)}${hints}`
            );
        });
        this.at(24, 1, `${c.dim}Any key: back`);
    }

    //  ------------------------------------------------------------ a game

    startDaily() {
        const saved = this.savedGame();
        if (saved && 'daily' === saved.kind && saved.day === today()) {
            return this.resume(saved);
        }
        const p =
            Puzzle.generate(DAILY.size, `daily-${today()}`, DAILY.opts) ||
            Puzzle.generate(DAILY.size, `daily-${today()}`);
        return this.begin({
            kind: 'daily',
            day: today(),
            puzzle: p,
            done: !!this.dailyResult(),
        });
    }

    startFree(level) {
        const saved = this.savedGame();
        if (saved && 'free' === saved.kind && saved.size === level.size) {
            return this.resume(saved);
        }
        const seed = `${this.client.user.userId}-${Date.now()}`;
        const p =
            Puzzle.generate(level.size, seed, level.opts) ||
            Puzzle.generate(level.size, seed);
        return this.begin({
            kind: 'free',
            day: today(),
            puzzle: p,
            levelName: level.name,
        });
    }

    begin({ kind, day, puzzle, levelName, done }) {
        const n = puzzle.size;
        this.game = {
            kind,
            day,
            levelName: levelName || DAILY.name,
            seed: puzzle.seed,
            size: n,
            regions: puzzle.regions,
            solution: puzzle.solution,
            cells: [...Array(n)].map(() => new Array(n).fill(EMPTY)),
            undo: [],
            hints: 0,
            elapsed: 0,
            auto: true,
            practice: !!done, //  the daily already played: play, but no new result
        };
        this.play();
    }

    resume(saved) {
        //  regenerated from the seed: the save holds only what the player did
        const level =
            'daily' === saved.kind
                ? DAILY
                : LEVELS.find(l => l.size === saved.size) || DAILY;
        const p =
            Puzzle.generate(saved.size, saved.seed, level.opts) ||
            Puzzle.generate(saved.size, saved.seed);
        if (!p || JSON.stringify(p.regions) !== JSON.stringify(saved.regions)) {
            this.clearSavedGame();
            return 'daily' === saved.kind ? this.startDaily() : this.startFree(level);
        }
        this.game = Object.assign({}, saved, { solution: p.solution, undo: [] });
        this.play();
    }

    play() {
        const g = this.game;
        this.screen = 'game';
        this.look = regionLooks(g.regions);
        this.cursor =
            this.cursor && this.cursor.r < g.size ? this.cursor : { r: 0, c: 0 };
        this.cellW = g.size <= 8 ? 5 : 4;
        this.cellH = 2;
        this.top = 3;
        this.leftCol = 3;
        this.panel = this.leftCol + g.size * this.cellW + 4;
        this.frame(`${g.levelName} ${g.size}x${g.size}`);
        this.drawBoard();
        this.drawPanel();
        this.startClock();
    }

    beacons() {
        const g = this.game;
        const list = [];
        g.cells.forEach((row, r) =>
            row.forEach((v, c) => BEACON === v && list.push({ r, c }))
        );
        return list;
    }

    drawCell(r, c, bad) {
        const g = this.game;
        const look = LOOKS[this.look[g.regions[r][c]]];
        const w = this.cellW;
        const v = g.cells[r][c];
        const here = this.cursor.r === r && this.cursor.c === c;
        const mid = Math.floor(w / 2);
        const fill = `${look.fg}${look.fill}`;
        for (let line = 0; line < this.cellH; line++) {
            let s = look.bg;
            for (let x = 0; x < w; x++) {
                let ch = null;
                if (0 === line && x === mid) {
                    if (BEACON === v) {
                        ch = bad.has(`${r},${c}`) ? '|16|12*' + look.bg : `|14*`;
                    } else if (MARK === v) {
                        ch = '|15·';
                    }
                }
                if (here && 0 === x) {
                    ch = '|15' + (0 === line ? '┌' : '└');
                } else if (here && w - 1 === x) {
                    ch = '|15' + (0 === line ? '┐' : '┘');
                }
                s += ch || fill;
            }
            this.at(this.top + r * this.cellH + line, this.leftCol + c * w, s);
        }
    }

    drawBoard(bad) {
        const g = this.game;
        bad = bad || Puzzle.conflicts(g.regions, this.beacons());
        for (let r = 0; r < g.size; r++) {
            for (let c = 0; c < g.size; c++) {
                this.drawCell(r, c, bad);
            }
        }
        return bad;
    }

    drawPanel(message) {
        const g = this.game;
        const c = this.c;
        const col = this.panel;
        const count = this.beacons().length;
        const lines = [
            `${c.dim}Time    ${c.bright}${clock(this.elapsed())}${g.hints ? `${c.dim} (+${g.hints * HINT_SECONDS}s hints)` : ''}`,
            `${c.dim}Beacons ${c.beacon}${count}${c.dim} of ${g.size}`,
            `${c.dim}Auto    ${g.auto ? `${c.good}on` : `${c.text}off`}${c.dim}  marks around a beacon`,
            g.practice ? `${c.dim}Already played today: practice` : '',
            '',
            `${c.key}Arrows${c.text}   move`,
            `${c.key}Enter${c.text}    empty > mark > beacon`,
            `${c.key}B${c.text} beacon ${c.key}X${c.text} mark ${c.key}U${c.text} undo`,
            `${c.key}H${c.text} hint (+${HINT_SECONDS}s)  ${c.key}A${c.text} auto`,
            `${c.key}R${c.text} restart  ${c.key}Q${c.text} leave (kept)`,
        ];
        lines.forEach((l, i) => {
            this.client.term.rawWrite(
                ansi.goto(this.top + i, col) + '\x1b[0m' + ansi.eraseLine()
            );
            this.at(this.top + i, col, l);
        });
        if (undefined !== message) {
            this.clearLine(23);
            this.at(23, 3, message);
        }
    }

    elapsed() {
        const g = this.game;
        const running = this.clockStart ? (Date.now() - this.clockStart) / 1000 : 0;
        return g.elapsed + running + g.hints * HINT_SECONDS;
    }

    startClock() {
        this.stopClock();
        this.clockStart = Date.now();
        this.ticker = setInterval(() => {
            if (this.left || 'game' !== this.screen) {
                return this.stopClock();
            }
            this.at(this.top, this.panel + 8, `${this.c.bright}${clock(this.elapsed())}`);
        }, 1000);
    }

    stopClock() {
        if (this.ticker) {
            clearInterval(this.ticker);
            this.ticker = null;
        }
        if (this.clockStart && this.game) {
            this.game.elapsed += (Date.now() - this.clockStart) / 1000;
        }
        this.clockStart = null;
    }

    set(r, c, v, record = true) {
        const g = this.game;
        if (g.cells[r][c] === v) {
            return;
        }
        if (record) {
            g.undo.push(g.cells.map(row => row.slice()));
            if (g.undo.length > 200) {
                g.undo.shift();
            }
        }
        g.cells[r][c] = v;
        if (BEACON === v && g.auto) {
            for (let rr = 0; rr < g.size; rr++) {
                for (let cc = 0; cc < g.size; cc++) {
                    const covered =
                        rr === r ||
                        cc === c ||
                        g.regions[rr][cc] === g.regions[r][c] ||
                        Puzzle.touches(r, c, rr, cc);
                    if (covered && !(rr === r && cc === c) && EMPTY === g.cells[rr][cc]) {
                        g.cells[rr][cc] = MARK;
                    }
                }
            }
        }
    }

    //  |r|, |c|: the cell the player just changed. A beacon lit where the
    //  solution has none ends the game.
    after(r, c) {
        const g = this.game;
        if (
            undefined !== r &&
            BEACON === g.cells[r][c] &&
            !g.solution.some(b => b.r === r && b.c === c)
        ) {
            return this.lost(r, c);
        }
        const bad = this.drawBoard();
        const list = this.beacons();
        let message = '';
        if (bad.size) {
            message = `${this.c.bad}Two beacons break a rule (shown in red).`;
        }
        if (
            list.length === g.size &&
            0 === bad.size &&
            Puzzle.isSolved(g.regions, list)
        ) {
            return this.solved();
        }
        this.drawPanel(message);
    }

    gameKey(ch, name) {
        const g = this.game;
        const k = String(ch || '').toLowerCase();
        const { r, c } = this.cursor;
        const move = (dr, dc) => {
            const old = this.cursor;
            this.cursor = {
                r: Math.min(g.size - 1, Math.max(0, old.r + dr)),
                c: Math.min(g.size - 1, Math.max(0, old.c + dc)),
            };
            const bad = Puzzle.conflicts(g.regions, this.beacons());
            this.drawCell(old.r, old.c, bad);
            this.drawCell(this.cursor.r, this.cursor.c, bad);
        };
        if ('up' === name || '8' === k) {
            return move(-1, 0);
        }
        if ('down' === name || '2' === k) {
            return move(1, 0);
        }
        if ('left' === name || '4' === k) {
            return move(0, -1);
        }
        if ('right' === name || '6' === k) {
            return move(0, 1);
        }
        if ('enter' === name || ' ' === ch) {
            this.set(r, c, (g.cells[r][c] + 1) % 3);
            return this.after(r, c);
        }
        if ('b' === k) {
            this.set(r, c, BEACON === g.cells[r][c] ? EMPTY : BEACON);
            return this.after(r, c);
        }
        if ('x' === k) {
            this.set(r, c, MARK === g.cells[r][c] ? EMPTY : MARK);
            return this.after();
        }
        if ('u' === k) {
            if (g.undo.length) {
                g.cells = g.undo.pop();
            }
            return this.after();
        }
        if ('a' === k) {
            g.auto = !g.auto;
            return this.drawPanel();
        }
        if ('h' === k) {
            return this.hint();
        }
        if ('r' === k) {
            g.undo.push(g.cells.map(row => row.slice()));
            g.cells = g.cells.map(row => row.map(() => EMPTY));
            return this.after();
        }
        if ('q' === k || 'escape' === name) {
            this.stopClock();
            this.saveGame();
            return this.showMenu();
        }
    }

    //  A hint: a missing beacon, shown by moving the cursor there and
    //  lighting it. (A wrong one cannot be on the board: it ends the game.)
    hint() {
        const g = this.game;
        const missing = g.solution.find(({ r, c }) => BEACON !== g.cells[r][c]);
        if (missing) {
            g.hints += 1;
            this.cursor = { r: missing.r, c: missing.c };
            this.set(missing.r, missing.c, BEACON);
            return this.after();
        }
    }

    //  A beacon at |r|,|c| where the solution has none: the game is over.
    //  The board shows it in red and where the beacons should have been.
    lost(r, c) {
        const g = this.game;
        this.stopClock();
        const seconds = Math.round(this.elapsed());
        this.clearSavedGame();
        if (!g.practice) {
            this.record(seconds, true);
        }
        for (const b of g.solution) {
            g.cells[b.r][b.c] = BEACON;
        }
        this.screen = 'lost';
        this.drawBoard(new Set([`${r},${c}`]));
        const again =
            'daily' === g.kind && !g.practice
                ? 'You can still play it for practice.'
                : 'Try another one.';
        this.drawPanel(
            `${this.c.bad}Wrong place: that beacon would wreck ships. Game over.${this.c.text}  ${again}  ${this.c.dim}Any key: menu`
        );
        this.client.log.info(
            { kind: g.kind, size: g.size, seconds, hints: g.hints, practice: g.practice },
            'gg_beacons: puzzle lost'
        );
    }

    solved() {
        const g = this.game;
        this.stopClock();
        const seconds = Math.round(this.elapsed());
        this.clearSavedGame();
        this.drawBoard();
        let rank = '';
        if (!g.practice) {
            this.record(seconds);
            if ('daily' === g.kind) {
                const best = this.bestToday(1000);
                const i = best.findIndex(x => x.user_id === this.client.user.userId);
                if (i >= 0) {
                    rank = `  You are ${ordinal(i + 1)} of ${best.length} today.`;
                }
            }
        }
        this.screen = 'won';
        this.drawPanel(
            `${this.c.good}All beacons lit in ${clock(seconds)}!${this.c.text}${rank}  ${this.c.dim}Any key: menu`
        );
        this.client.log.info(
            { kind: g.kind, size: g.size, seconds, hints: g.hints, practice: g.practice },
            'gg_beacons: puzzle solved'
        );
    }

    //  ------------------------------------------------------------ keys

    _onKey(ch, key) {
        if (this.left || this.quitting) {
            return;
        }
        const raw = (key && key.name) || '';
        const name = KEY_NAMES[raw] || raw;
        try {
            switch (this.screen) {
                case 'menu':
                    return this.menuKey(ch, name);
                case 'game':
                    return this.gameKey(ch, name);
                default:
                    return this.showMenu();
            }
        } catch (e) {
            this.client.log.warn(
                { error: e.message, stack: e.stack },
                'gg_beacons: key handling'
            );
        }
    }

    //  ------------------------------------------------------------ data

    savedGame() {
        try {
            const raw = this.client.user.getProperty(SAVED_GAME);
            return raw ? JSON.parse(raw) : null;
        } catch (e) {
            return null;
        }
    }

    saveGame() {
        const g = this.game;
        if (!g || 'game' !== this.screen) {
            return;
        }
        const keep = _.pick(g, [
            'kind',
            'day',
            'levelName',
            'seed',
            'size',
            'regions',
            'cells',
            'hints',
            'elapsed',
            'auto',
            'practice',
        ]);
        this.client.user.persistProperty(SAVED_GAME, JSON.stringify(keep), noop);
    }

    clearSavedGame() {
        this.client.user.removeProperty
            ? this.client.user.removeProperty(SAVED_GAME, noop)
            : this.client.user.persistProperty(SAVED_GAME, '', noop);
    }

    record(seconds, failed = false) {
        const g = this.game;
        const d = getDatabase();
        if (!d) {
            return;
        }
        try {
            d.prepare(
                `INSERT OR IGNORE INTO result (kind, day, seed, size, user_id, user_name, seconds, hints, failed, finished_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
            ).run(
                g.kind,
                g.day,
                g.seed,
                g.size,
                this.client.user.userId,
                this.client.user.username,
                seconds,
                g.hints,
                failed ? 1 : 0,
                moment().format()
            );
        } catch (e) {
            this.client.log.warn(
                { error: e.message },
                'gg_beacons: cannot record a result'
            );
        }
    }

    dailyResult() {
        const d = getDatabase();
        return d
            ? d
                  .prepare(
                      `SELECT seconds, hints, failed FROM result WHERE kind = 'daily' AND day = ? AND user_id = ?`
                  )
                  .get(today(), this.client.user.userId)
            : null;
    }

    bestToday(limit) {
        const d = getDatabase();
        return d
            ? d
                  .prepare(
                      `SELECT user_id, user_name, seconds, hints FROM result
                       WHERE kind = 'daily' AND day = ? AND failed = 0 ORDER BY seconds, finished_at LIMIT ?`
                  )
                  .all(today(), limit)
            : [];
    }

    myStats() {
        const d = getDatabase();
        return d
            ? d
                  .prepare(
                      `SELECT COUNT(*) AS solved FROM result WHERE user_id = ? AND failed = 0`
                  )
                  .get(this.client.user.userId)
            : null;
    }
};

function ordinal(n) {
    const s = ['th', 'st', 'nd', 'rd'];
    const v = n % 100;
    return n + (s[(v - 20) % 10] || s[v] || s[0]);
}
