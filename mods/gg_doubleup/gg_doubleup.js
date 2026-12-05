/* jslint node: true */
'use strict';

//
//  Double-Up! for ENiGMA½
//
//  A port of Double-Up! v2.1 by Darryl Perry (Gryphon, Cyberia BBS), the
//  Mystic MPL InterBBS game from 2018: 2048 on a 4x4 grid, with a high score
//  board shared by the BBSes of an FTN network.
//
//  The game is a rewrite. What stays identical to the original is what it
//  takes to play along with the other BBSes:
//
//  - the PROTOCOL. A player who beats their best announces it with a message
//    in the data echo (on fsxNet: FSX_DAT), from "Double-Up IBBS" to
//    "Double-Up IBBS", subject = the BBS name. The body has three lines:
//    START, one ciphered line, END. In clear the line reads
//        player^bbs^best^moves^tile^games^
//    (tile is an exponent: 8 means 256) and the cipher is Encrypt/Decrypt
//    from doubleup.mps: a shift over the fixed KEY, chosen by the first
//    character, '$' as terminator and random padding up to 78 characters.
//    It hides nothing; it obfuscates.
//  - the SCORE, quirks included: a game starts at 1 point and every merge
//    adds the value of the new tile; the new tile is always a 2. Anything
//    else would make our scores incomparable with everyone else's.
//
//  What is different, on purpose:
//
//  - no temp files, no deletions by default. On Mystic, ibbs.mpy copied the
//    messages into ibbs.N.ibs files and DELETED them from the message base.
//    Here they are read straight from ENiGMA's message base and the last
//    message_id seen is remembered. With deleteProcessed: true the messages
//    already read are removed, as the original did -- but only those that
//    came from the network (Imported bit): our own announcements stay until
//    they are exported.
//  - a score from the network replaces ours only if it is not lower: bests
//    only grow, so the order messages arrive in does not matter.
//  - game over is checked after the new tile too, not on the next key.
//  - the board lives in the mod's own database (db/mods/<packageName>),
//    not in the fixed-record file dblup.ply. A Mystic board can be imported
//    once from mystic-scores.json (tools/doubleup-from-mystic.py).
//
//  Writing to the echo is not sending: the message leaves when ENiGMA's
//  FTN exporter runs. Set publish: false to keep scores local.
//

const { MenuModule } = require('../../core/menu_module.js');
const { loadDatabaseForMod, dbs } = require('../../core/database.js');
const { pipeToAnsi } = require('../../core/color_codes.js');
const Message = require('../../core/message.js');
const Config = require('../../core/config.js').get;
const ansi = require('../../core/ansi_term.js');

const fs = require('fs');
const paths = require('path');
const _ = require('lodash');

exports.moduleInfo = {
    name: 'Double-Up!',
    desc: 'Double-Up! InterBBS (2048), a port of the Mystic MPL game by Darryl Perry',
    author: 'Guido Giorgi',
    packageName: 'cloud.gglab.enigma-bbs-doubleup',
    version: '1.1.0',
};

const KEY =
    'o_8LpaIhD9V[K+zc*7W^!)yb<4C6EngwMF]BRN=YrlG@ij#f}ZtO1?~QHX2kv/:s\\5{30.d,U$A&P>%mSeT-u;(qJx';
const START = '[----------------------------------- START -----------------------------------]';
const END = '[-----------------------------------  END  -----------------------------------]';
const SENDER = 'Double-Up IBBS';
const TITLE = 'Double-Up! v2.0 by Darryl Perry 2014-2018';

const Defaults = {
    areaTag: 'fsx_dat',
    publish: true, //  announce new bests in the echo
    deleteProcessed: false, //  remove the messages already read
    bbsName: null, //  default: general.boardName
};

//  ── cipher (doubleup.mps, Encrypt/Decrypt) ───────────────────────────────

function decrypt(s) {
    const L = KEY.length;
    const shift = KEY.indexOf(s[0]) + 1;
    if (shift < 1) {
        return '';
    }
    let out = '';
    for (const c of s.slice(1)) {
        let v = KEY.indexOf(c) + 1 - shift;
        if (v < 1) {
            v += L;
        }
        if (v > L) {
            v -= L;
        }
        out += KEY[v - 1];
    }
    return out.replace(/_/g, ' ').split('$')[0];
}

function encrypt(s) {
    const L = KEY.length;
    const random = () => Math.floor(Math.random() * L) + 1;
    const shift = random();
    let out = KEY[shift - 1];
    for (const c of (s + '$').replace(/ /g, '_')) {
        let v = KEY.indexOf(c) + 1 + shift;
        if (v > L) {
            v -= L;
        }
        out += KEY[v - 1];
    }
    while (out.length < 78) {
        out += KEY[random() - 1];
    }
    return out;
}

//  names and BBS names end up in the ciphered line: drop pipe codes and any
//  character the key does not know (it would arrive as something else)
function clean(s) {
    return String(s || '')
        .replace(/\|[0-9]{2}/g, '')
        .split('')
        .filter(c => ' ' === c || KEY.includes(c))
        .join('')
        .trim()
        .slice(0, 40);
}

const pow2 = e => 2 ** e;

//  ── tile colours (exponent -> pipe code) ─────────────────────────────────

const TINTS = [
    '|08', //  empty
    '|07', //  2
    '|03', //  4
    '|11', //  8
    '|09', //  16
    '|01', //  32
    '|15', //  64
    '|02', //  128
    '|10', //  256
    '|06', //  512
    '|14', //  1024
    '|05', //  2048
    '|13', //  4096
    '|04', //  8192
    '|12', //  16384
];
const tint = e => TINTS[Math.min(e, TINTS.length - 1)];

//  grid: 6x3 cells, 8 columns and 4 rows apart (SX = 18, SY = 2 in the MPL)
const CELL_X = x => 18 + (x + 1) * 8;
const CELL_Y = y => 2 + (y + 1) * 4 - 1;

exports.getModule = class DoubleUpModule extends MenuModule {
    constructor(options) {
        super(options);
        this.cfg = Object.assign({}, Defaults, _.get(this, 'menuConfig.config.doubleUp', {}));
        this.bbs = clean(this.cfg.bbsName || Config().general.boardName);
        this.alias = clean(_.get(this, 'client.user.username', '')) || 'Guest';
        this._onKey = this._onKey.bind(this);
        this.overlay = null; //  'help' | 'leaders' | 'gameover'
    }

    //  ── enter and leave ──────────────────────────────────────────────────

    initSequence() {
        loadDatabaseForMod(exports.moduleInfo, (err, db) => {
            if (err) {
                this.client.log.error({ error: err.message }, 'Double-Up!: database');
                return this.prevMenu();
            }
            this.db = db;
            try {
                this._schema();
                this._importMystic();
                this._readNetwork();
                this._deleteProcessed(SENDER, SENDER, parseInt(this._state('last_message_id') || '0', 10));
                this._loadPlayer();
            } catch (e) {
                this.client.log.error({ error: e.message }, 'Double-Up!: start');
                return this.prevMenu();
            }
            this.client.on('key press', this._onKey);
            this._newGame();
            this._drawAll();
        });
    }

    leave() {
        this.client.removeListener('key press', this._onKey);
        if (this.db) {
            try {
                this.db.close();
            } catch (e) {
                /* already closed */
            }
            this.db = null;
        }
        super.leave();
    }

    _quit() {
        if (this.quitting) {
            return;
        }
        this.quitting = true;
        this._checkBest();
        this.client.removeListener('key press', this._onKey);
        this._write(ansi.resetScreen());
        return this.prevMenu();
    }

    //  ── database ─────────────────────────────────────────────────────────

    _schema() {
        //  1.0.0 had Italian names: rename in place, data kept
        const tables = this.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map(t => t.name);
        if (tables.includes('giocatore') && !tables.includes('player')) {
            this.db.exec(`
                ALTER TABLE giocatore RENAME TO player;
                ALTER TABLE player RENAME COLUMN nome TO name;
                ALTER TABLE player RENAME COLUMN record TO best;
                ALTER TABLE player RENAME COLUMN mosse TO moves;
                ALTER TABLE player RENAME COLUMN tessera TO tile;
                ALTER TABLE player RENAME COLUMN partite TO games;
                ALTER TABLE player RENAME COLUMN aggiornato TO updated;
                ALTER TABLE stato RENAME TO state;
                ALTER TABLE state RENAME COLUMN chiave TO key;
                ALTER TABLE state RENAME COLUMN valore TO value;
                UPDATE state SET key = 'mystic_imported' WHERE key = 'importato_mystic';
                UPDATE state SET key = 'last_message_id' WHERE key = 'ultimo_messaggio';`);
        }
        this.db.exec(`
            CREATE TABLE IF NOT EXISTS player (
                name        TEXT NOT NULL COLLATE NOCASE,
                bbs         TEXT NOT NULL COLLATE NOCASE,
                best        INTEGER NOT NULL DEFAULT 0,
                moves       INTEGER NOT NULL DEFAULT 0,
                tile        INTEGER NOT NULL DEFAULT 0,
                games       INTEGER NOT NULL DEFAULT 0,
                updated     TEXT NOT NULL,
                PRIMARY KEY (name, bbs)
            );
            CREATE TABLE IF NOT EXISTS state (
                key     TEXT PRIMARY KEY,
                value   TEXT
            );`);
    }

    _state(key, value) {
        if (undefined === value) {
            const r = this.db.prepare('SELECT value FROM state WHERE key = ?').get(key);
            return r ? r.value : null;
        }
        this.db
            .prepare('INSERT INTO state (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
            .run(key, String(value));
    }

    //  a score from the network or from Mystic: taken unless it lowers ours
    _accept(p) {
        const name = clean(p.name);
        const bbs = clean(p.bbs);
        if (!name || !bbs || bbs.toUpperCase() === this.bbs.toUpperCase()) {
            return false;
        }
        const cur = this.db.prepare('SELECT best FROM player WHERE name = ? AND bbs = ?').get(name, bbs);
        const now = new Date().toISOString();
        if (!cur) {
            this.db
                .prepare('INSERT INTO player (name, bbs, best, moves, tile, games, updated) VALUES (?, ?, ?, ?, ?, ?, ?)')
                .run(name, bbs, p.best, p.moves, p.tile, p.games, now);
            return true;
        }
        if (p.best >= cur.best) {
            this.db
                .prepare('UPDATE player SET best = ?, moves = ?, tile = ?, games = max(games, ?), updated = ? WHERE name = ? AND bbs = ?')
                .run(p.best, p.moves, p.tile, p.games, now, name, bbs);
            return true;
        }
        return false;
    }

    _importMystic() {
        if (this._state('mystic_imported')) {
            return;
        }
        const file = paths.join(__dirname, 'mystic-scores.json');
        if (!fs.existsSync(file)) {
            return;
        }
        const entries = JSON.parse(fs.readFileSync(file, 'utf8'));
        let n = 0;
        this.db.transaction(() => {
            for (const e of entries) {
                //  Mystic's local players keep their BBS name
                n += this._accept(e) ? 1 : 0;
            }
            this._state('mystic_imported', new Date().toISOString());
        })();
        this.client.log.info({ entries: entries.length, accepted: n }, 'Double-Up!: Mystic board imported');
    }

    //  the messages that arrived after the last one seen
    _readNetwork() {
        const last = parseInt(this._state('last_message_id') || '0', 10);
        const rows = dbs.message
            .prepare(
                `SELECT message_id, message FROM message
                 WHERE area_tag = ? AND from_user_name = ? AND to_user_name = ? AND message_id > ?
                 ORDER BY message_id`
            )
            .all(this.cfg.areaTag, SENDER, SENDER, last);
        if (!rows.length) {
            return;
        }
        let accepted = 0;
        const num = x => Math.max(0, parseInt(x, 10) || 0);
        this.db.transaction(() => {
            for (const r of rows) {
                let inside = false;
                for (const line of String(r.message).split(/\r?\n|\r/)) {
                    if (line.includes('-  END  -')) {
                        inside = false;
                    }
                    if (inside && line.trim()) {
                        const f = decrypt(line.trim()).split('^');
                        if (f.length >= 6) {
                            accepted += this._accept({
                                name: f[0],
                                bbs: f[1],
                                best: num(f[2]),
                                moves: num(f[3]),
                                tile: num(f[4]),
                                games: num(f[5]),
                            })
                                ? 1
                                : 0;
                        }
                    }
                    if (line.includes('- START -')) {
                        inside = true;
                    }
                }
            }
            this._state('last_message_id', rows[rows.length - 1].message_id);
        })();
        this.client.log.info({ messages: rows.length, accepted }, 'Double-Up!: scores from the network');
    }

    //  deleteProcessed: as the original, remove from the message base the
    //  messages already read. Only those that came from the network (Imported
    //  bit in state_flags0): one of our own announcements not yet exported is
    //  never touched. Meta rows and the search index go with the message (ON
    //  DELETE CASCADE and the message base triggers).
    _deleteProcessed(from, to, upTo) {
        if (!this.cfg.deleteProcessed || !(upTo > 0)) {
            return;
        }
        const n = dbs.message
            .prepare(
                `DELETE FROM message
                 WHERE area_tag = ? AND from_user_name = ? AND to_user_name = ? AND message_id <= ?
                   AND EXISTS (SELECT 1 FROM message_meta mm
                               WHERE mm.message_id = message.message_id AND mm.meta_category = 'System'
                                 AND mm.meta_name = 'state_flags0' AND (CAST(mm.meta_value AS INTEGER) & 1) = 1)`
            )
            .run(this.cfg.areaTag, from, to, upTo).changes;
        if (n) {
            this.client.log.info({ from, deleted: n }, 'Double-Up!: processed messages deleted');
        }
    }

    _loadPlayer() {
        const r = this.db.prepare('SELECT * FROM player WHERE name = ? AND bbs = ?').get(this.alias, this.bbs);
        this.me = r || { name: this.alias, bbs: this.bbs, best: 0, moves: 0, tile: 0, games: 0 };
    }

    _savePlayer() {
        const p = this.me;
        this.db
            .prepare(
                `INSERT INTO player (name, bbs, best, moves, tile, games, updated) VALUES (?, ?, ?, ?, ?, ?, ?)
                 ON CONFLICT(name, bbs) DO UPDATE SET best = excluded.best, moves = excluded.moves,
                 tile = excluded.tile, games = excluded.games, updated = excluded.updated`
            )
            .run(p.name, p.bbs, p.best, p.moves, p.tile, p.games, new Date().toISOString());
    }

    _leaders(count) {
        return this.db.prepare('SELECT * FROM player ORDER BY best DESC, moves ASC LIMIT ?').all(count);
    }

    //  ── the game ─────────────────────────────────────────────────────────

    _newGame() {
        this.grid = [0, 1, 2, 3].map(() => [0, 0, 0, 0]); //  [y][x], exponents
        this.score = 1;
        this.movesMade = 0;
        this.highest = 1;
        this.over = false;
        this._addTile();
        this._addTile();
        this.me.games += 1;
        this._savePlayer();
    }

    _addTile() {
        const empty = [];
        this.grid.forEach((row, y) => row.forEach((v, x) => !v && empty.push([x, y])));
        if (empty.length) {
            const [x, y] = empty[Math.floor(Math.random() * empty.length)];
            this.grid[y][x] = 1; //  always a 2, as in the original
        }
    }

    //  one line, read in the direction of the move: squeeze, merge, squeeze
    _slide(values) {
        let v = values.filter(Boolean);
        for (let i = 0; i < v.length - 1; i++) {
            if (v[i] === v[i + 1]) {
                v[i] += 1;
                this.score += pow2(v[i]);
                this.highest = Math.max(this.highest, v[i]);
                v[i + 1] = 0;
            }
        }
        v = v.filter(Boolean);
        while (v.length < 4) {
            v.push(0);
        }
        return v;
    }

    _move(dir) {
        if (this.over) {
            return;
        }
        const g = this.grid;
        const before = JSON.stringify(g);
        const idx = [0, 1, 2, 3];
        for (const k of idx) {
            const cells = {
                left: idx.map(i => [i, k]),
                right: idx.map(i => [3 - i, k]),
                up: idx.map(i => [k, i]),
                down: idx.map(i => [k, 3 - i]),
            }[dir];
            const line = this._slide(cells.map(([x, y]) => g[y][x]));
            cells.forEach(([x, y], i) => (g[y][x] = line[i]));
        }
        if (JSON.stringify(g) !== before) {
            this.movesMade += 1;
            this._addTile();
        }
        if (!this._canMove()) {
            this.over = true;
        }
    }

    _canMove() {
        const g = this.grid;
        for (let y = 0; y < 4; y++) {
            for (let x = 0; x < 4; x++) {
                if (!g[y][x]) return true;
                if (x < 3 && g[y][x] === g[y][x + 1]) return true;
                if (y < 3 && g[y][x] === g[y + 1][x]) return true;
            }
        }
        return false;
    }

    //  Check4Best: at game over and on quit, as in the original
    _checkBest() {
        if (!this.me || !this.db || this.score <= this.me.best) {
            return;
        }
        Object.assign(this.me, { best: this.score, moves: this.movesMade, tile: this.highest });
        this._savePlayer();
        this._announce();
    }

    _announce() {
        if (!this.cfg.publish) {
            return;
        }
        const p = this.me;
        const clear = [p.name, p.bbs, p.best, p.moves, p.tile, p.games].join('^') + '^';
        const msg = new Message({
            areaTag: this.cfg.areaTag,
            toUserName: SENDER,
            fromUserName: SENDER,
            subject: this.bbs,
            message: [START, encrypt(clear), END].join('\r\n') + '\r\n',
        });
        msg.persist(err => {
            if (err) {
                return this.client.log.warn({ error: err.message }, 'Double-Up!: best not announced');
            }
            //  read back by _readNetwork it is skipped: the BBS is ours
            this.client.log.info({ best: p.best }, 'Double-Up!: best announced');
        });
    }

    //  ── keys ─────────────────────────────────────────────────────────────

    _onKey(ch, key) {
        if (this.quitting) {
            return;
        }
        const name = (key && key.name) || '';
        const c = String(ch || '').toLowerCase();

        if ('gameover' === this.overlay) {
            if ('y' === c) {
                this.overlay = null;
                this._newGame();
                return this._drawAll();
            }
            if ('n' === c || 'q' === c || 'escape' === name) {
                return this._quit();
            }
            return;
        }
        if (this.overlay) {
            //  help and leaders: any key goes back to the game
            this.overlay = null;
            return this._drawAll();
        }

        //  arrow key names are those of ENiGMA's decoder
        //  (core/term/ansi/input_decoder.js); 8 2 4 6 as in doubleup.mps,
        //  which took them without listing them
        const dirs = {
            'up arrow': 'up',
            'down arrow': 'down',
            'left arrow': 'left',
            'right arrow': 'right',
            8: 'up',
            2: 'down',
            4: 'left',
            6: 'right',
        };
        const dir = dirs[name] || dirs[c];
        if (dir) {
            this._move(dir);
            if (this.over) {
                this._checkBest();
            }
            this._drawGame();
            if (this.over) {
                this._showGameOver();
            }
            return;
        }
        if ('q' === c || 'escape' === name) {
            return this._quit();
        }
        if ('l' === c) {
            return this._showLeaders();
        }
        if ('?' === c || 'h' === c) {
            return this._showHelp();
        }
    }

    //  ── drawing ──────────────────────────────────────────────────────────

    _write(s) {
        try {
            this.client.term.write(s, false);
        } catch (e) {
            /* line dropped */
        }
    }

    _at(row, col, text) {
        return ansi.goto(row, col) + pipeToAnsi(text, this.client);
    }

    _box(r1, c1, r2, c2, title, border = '|08', titleColor = '|11') {
        const w = c2 - c1 + 1;
        let s = this._at(r1, c1, border + '┌' + '─'.repeat(w - 2) + '┐');
        for (let r = r1 + 1; r < r2; r++) {
            s += this._at(r, c1, border + '│' + ' '.repeat(w - 2) + '│');
        }
        s += this._at(r2, c1, border + '└' + '─'.repeat(w - 2) + '┘');
        if (title) {
            s += this._at(r1, c1 + 2, `${border}┤${titleColor} ${title} ${border}├`);
        }
        return s;
    }

    //  6x3 tile: a coloured block, the value black on grey in the middle
    _tile(row, col, e) {
        const t = tint(e);
        let s = '';
        for (let i = 0; i < 3; i++) {
            s += this._at(row + i, col, t + '█'.repeat(6));
        }
        if (e > 0) {
            const v = String(pow2(e));
            const w = Math.max(4, v.length);
            const left = Math.floor((w - v.length) / 2);
            const label = ' '.repeat(left) + v + ' '.repeat(w - v.length - left);
            s += this._at(row + 1, col + Math.floor((6 - w) / 2), '|00|23' + label + '|16');
        }
        return s;
    }

    _num(n, width) {
        return Number(n).toLocaleString('en-US').padStart(width);
    }

    _drawAll() {
        const top = this._leaders(1)[0] || null;

        let s = ansi.resetScreen();
        const title = ` ${TITLE} `;
        const right = ` ${this.bbs} `;
        s += this._at(
            1,
            1,
            '|16|03──|15' + title + '|03' + '─'.repeat(Math.max(1, 76 - title.length - right.length)) + '|11' + right + '|03──'
        );

        s += this._box(3, 2, 11, 21, 'This Game');
        s += this._box(13, 2, 21, 21, 'One To Beat');
        s += this._box(3, 23, 21, 58, 'Double-Up!', '|03', '|15');
        s += this._box(3, 60, 11, 79, 'Best Game');
        s += this._box(13, 60, 21, 79, 'Menu');

        const name = '|15' + this.me.name.slice(0, 17);
        s += this._at(4, 4, name) + this._at(4, 62, name);
        for (const c of [4, 62]) {
            s += this._at(5, c, '|03Score  :') + this._at(6, c, '|03Moves  :') + this._at(9, c, '|03Highest:');
        }

        if (top) {
            s += this._at(14, 4, '|15' + top.name.slice(0, 17));
            s += this._at(15, 4, '|07' + top.bbs.slice(0, 17));
            s += this._at(16, 4, '|03Score  :|15' + this._num(top.best, 8));
            s += this._at(17, 4, '|03Moves  :|15' + this._num(top.moves, 8));
            s += this._at(19, 4, '|03Highest:') + this._tile(18, 13, top.tile);
        } else {
            s += this._at(16, 4, '|08nobody yet');
        }

        [
            ['arrows', 'Move'],
            ['L', 'Leaders'],
            ['?', 'Help'],
            ['Q ESC', 'Quit'],
        ].forEach(([k, v], i) => (s += this._at(15 + i, 62, '|11' + k.padEnd(9) + '|03' + v)));

        const footer = `best scores are shared with the other BBSes in ${this.cfg.areaTag.toUpperCase()}`;
        s += this._at(23, Math.max(1, Math.floor((80 - footer.length) / 2) + 1), '|08' + footer);
        this._write(s);
        this._drawGame();
    }

    _drawGame() {
        let s = '';
        for (let y = 0; y < 4; y++) {
            for (let x = 0; x < 4; x++) {
                s += this._tile(CELL_Y(y), CELL_X(x), this.grid[y][x]);
            }
        }
        s += this._at(5, 12, '|15' + this._num(this.score, 8));
        s += this._at(6, 12, '|15' + this._num(this.movesMade, 8));
        s += this._tile(8, 13, this.highest);
        s += this._at(5, 71, '|15' + this._num(this.me.best, 7));
        s += this._at(6, 71, '|15' + this._num(this.me.moves, 7));
        s += this._tile(8, 71, this.me.tile);
        s += ansi.goto(24, 1) + pipeToAnsi('|07|16', this.client);
        this._write(s);
    }

    _showGameOver() {
        this.overlay = 'gameover';
        let s = this._box(9, 30, 14, 51, 'Game Over!', '|11', '|15');
        s += this._at(11, 33, '|15Play again?');
        s += this._at(12, 33, '|03(|11Y|03/|11N|03)');
        s += ansi.goto(24, 1);
        this._write(s);
    }

    _showHelp() {
        this.overlay = 'help';
        const lines = [
            'Double-Up! is played on a 4x4 grid with',
            'tiles that slide when moved with the four',
            'arrow keys.',
            '',
            'The tiles slide as far as possible in the',
            'chosen direction, until another tile or the',
            'edge of the grid stops them. Two tiles with',
            'the same number that collide double up into',
            'one tile with the combined value, which',
            'cannot merge again in the same move.',
            '',
            'Every turn a new 2 appears in an empty spot.',
            'Beat your best and it goes to the other BBSes.',
        ];
        let s = this._box(4, 15, 20, 66, 'How To Play', '|11', '|15');
        lines.forEach((t, i) => (s += this._at(6 + i, 18, '|07' + t)));
        s += this._at(20, 50, '|11┤|03 any key |11├');
        s += ansi.goto(24, 1);
        this._write(s);
    }

    _showLeaders() {
        this.overlay = 'leaders';
        const ten = this._leaders(10);
        let s = this._box(4, 3, 21, 78, 'Top Ten Players', '|11', '|15');
        s +=
            this._at(6, 5, '|15   Player') +
            this._at(6, 27, '|07From BBS') +
            this._at(6, 57, '|11Score') +
            this._at(6, 67, '|03Highest');
        s += this._at(7, 5, '|08' + '─'.repeat(72));
        ten.forEach((p, i) => {
            const row = 8 + i;
            const mine =
                p.name.toUpperCase() === this.me.name.toUpperCase() && p.bbs.toUpperCase() === this.bbs.toUpperCase();
            s += this._at(row, 5, (mine ? '|14' : '|15') + String(i + 1).padStart(2) + ' ' + p.name.slice(0, 18));
            s += this._at(row, 27, '|07' + p.bbs.slice(0, 26));
            s += this._at(row, 54, '|11' + this._num(p.best, 8));
            const t = tint(p.tile);
            s += this._at(row, 66, t + '██|00|23' + String(pow2(p.tile)).padStart(5).padEnd(6) + '|16' + t + '██');
        });
        const all = this.db.prepare('SELECT count(*) AS n FROM player').get().n;
        const above = this.db.prepare('SELECT count(*) AS n FROM player WHERE best > ?').get(this.me.best).n;
        s += this._at(19, 5, '|08' + '─'.repeat(72));
        s += this._at(
            20,
            5,
            this.me.best > 0
                ? `|03your best |15${this._num(this.me.best, 0)}|03, rank |15${above + 1}|03 of |15${all}|03 players`
                : `|03no record of yours yet |08· |15${all}|03 players on the board`
        );
        s += this._at(21, 60, '|11┤|03 any key |11├');
        s += ansi.goto(24, 1);
        this._write(s);
    }
};
