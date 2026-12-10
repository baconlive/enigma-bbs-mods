/* jslint node: true */
'use strict';

//
//  gg_echotime: Echo Time Machine for ENiGMA½.
//
//  "On this day" in the echo areas: what was being written on today's date
//  in every past year the message base goes back to. A bar for each year,
//  the talk of the day, the messages themselves, read where they stand.
//
//  Finding a day's messages straight from the message table means reading
//  every message (the date column sits after the body), which takes many
//  seconds and better-sqlite3 is synchronous: the board would stand still.
//  So the module keeps its own small index (message id, area, month-day,
//  year) in its database, built in the background a few hundred messages at
//  a time after startup and topped up every half hour.
//
//  Only areas the caller can read are shown, never private mail, and areas
//  listed in config.excludeAreas (robots, ads, tests) are left out.
//
//  Keys: Left/Right year, Up/Down choose, Enter read, R a random message
//  from the day, [ and ] another day, T today, Q leaves. In a message:
//  Up/Down and PgUp/PgDn scroll, Left/Right the previous/next message.
//

const { MenuModule } = require('../../core/menu_module.js');
const ansi = require('../../core/ansi_term.js');
const { pipeToAnsi } = require('../../core/color_codes.js');
const db = require('../../core/database.js');
const MessageArea = require('../../core/message_area.js');
const Log = require('../../core/logger.js');
const _ = require('lodash');
const moment = require('moment');

exports.moduleInfo = {
    name: 'Echo Time Machine',
    desc: 'On this day in the echo areas, year by year',
    author: 'Guido Giorgi',
    packageName: 'cloud.gglab.enigma-bbs-echotime',
};

const noop = () => {};

const WIDTH = 79;
const MAX_YEARS = 13; //  bars on screen, six columns each
const FIRST_YEAR = 1985; //  older dates are broken clocks, not history
const BATCH = 200; //  messages indexed per step (about 20 ms on a Pi 5)
const STEP_PAUSE_MS = 15;
const START_DELAY_MS = 30 * 1000;
const REFRESH_MS = 30 * 60 * 1000;

const ConfigDefaults = Object.freeze({
    title: 'Echo Time Machine',
    excludeAreas: [],
});

//  ------------------------------------------------------------ the index

const SCHEMA = `
    CREATE TABLE IF NOT EXISTS day_index (
        message_id  INTEGER PRIMARY KEY,
        area_tag    TEXT NOT NULL,
        md          TEXT NOT NULL,      --  MM-DD, as the message was dated
        year        INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS day_index_by_md ON day_index (md, year);
    CREATE TABLE IF NOT EXISTS state (
        name    TEXT PRIMARY KEY,
        value   TEXT NOT NULL
    );
`;

const Index = {
    db: null,
    running: false,
    ready: false, //  the first full pass is done
    total: 0, //  messages in the message base, for the progress shown
    done: 0,
    generation: 0, //  bumped when rows are added: day caches go stale
    timer: null,
};

function indexDb() {
    if (!Index.db) {
        db.loadDatabaseForMod(exports.moduleInfo, (err, modDb) => {
            if (err) {
                throw err;
            }
            modDb.exec(SCHEMA);
            Index.db = modDb;
        });
    }
    return Index.db;
}

function getState(name, def) {
    const row = indexDb().prepare('SELECT value FROM state WHERE name = ?').get(name);
    return row ? row.value : def;
}

function setState(name, value) {
    indexDb()
        .prepare('REPLACE INTO state (name, value) VALUES (?, ?)')
        .run(name, String(value));
}

//  Adds messages newer than the last one indexed, a batch at a time, giving
//  the event loop back between batches.
function catchUp(cb = noop) {
    if (Index.running) {
        return cb(null);
    }
    let msgDb;
    try {
        indexDb();
        msgDb = db.dbs.message;
    } catch (e) {
        Log.log.warn({ error: e.message }, 'gg_echotime: no database');
        return cb(e);
    }
    if (!msgDb) {
        return cb(new Error('message database not open'));
    }

    Index.running = true;
    const started = Date.now();
    let lastId = parseInt(getState('last_id', '0'), 10) || 0;
    let added = 0;

    const counts = msgDb
        .prepare('SELECT COUNT(*) AS total, SUM(message_id <= ?) AS done FROM message')
        .get(lastId);
    Index.total = counts.total || 0;
    Index.done = counts.done || 0;

    const read = msgDb.prepare(
        `SELECT message_id, area_tag, modified_timestamp FROM message
         WHERE message_id > ? ORDER BY message_id LIMIT ?`
    );
    const insert = indexDb().prepare(
        'INSERT OR REPLACE INTO day_index (message_id, area_tag, md, year) VALUES (?, ?, ?, ?)'
    );
    const store = indexDb().transaction(rows => {
        for (const r of rows) {
            const ts = String(r.modified_timestamp || '');
            const m = /^(\d{4})-(\d{2}-\d{2})/.exec(ts);
            if (m) {
                insert.run(r.message_id, r.area_tag, m[2], parseInt(m[1], 10));
            }
        }
        setState('last_id', rows[rows.length - 1].message_id);
    });

    const finish = err => {
        Index.running = false;
        if (!err) {
            if (!Index.ready || added) {
                Log.log.info(
                    { added, seconds: Math.round((Date.now() - started) / 1000) },
                    'gg_echotime: index up to date'
                );
            }
            Index.ready = true;
            setState('ready', 1);
        } else {
            Log.log.warn({ error: err.message }, 'gg_echotime: indexing stopped');
        }
        return cb(err);
    };

    const step = () => {
        let rows;
        try {
            rows = read.all(lastId, BATCH);
            if (rows.length) {
                store(rows);
                lastId = rows[rows.length - 1].message_id;
                added += rows.length;
                Index.done += rows.length;
                Index.generation += 1;
            }
        } catch (e) {
            return finish(e);
        }
        if (rows.length < BATCH) {
            return finish(null);
        }
        setTimeout(step, STEP_PAUSE_MS);
    };
    step();
}

exports.moduleInitialize = (initInfo, cb) => {
    //  a board that has built the index once can answer straight away
    try {
        Index.ready = '1' === getState('ready', '0');
    } catch (e) {
        //  no database yet: the first pass will make it
    }
    setTimeout(() => {
        catchUp();
        Index.timer = setInterval(() => catchUp(), REFRESH_MS);
        Index.timer.unref();
    }, START_DELAY_MS).unref();
    return cb(null);
};

//  ------------------------------------------------------------ a day

//  The day's messages from past years, every area: [{ id, area, year }]
const DayCache = new Map(); //  md -> { generation, rows }

function dayRows(md) {
    const hit = DayCache.get(md);
    if (hit && hit.generation === Index.generation) {
        return hit.rows;
    }
    const thisYear = moment().year();
    const rows = indexDb()
        .prepare(
            `SELECT message_id AS id, area_tag AS area, year FROM day_index
             WHERE md = ? AND year >= ? AND year < ? ORDER BY year, message_id`
        )
        .all(md, FIRST_YEAR, thisYear);
    if (DayCache.size > 40) {
        DayCache.clear();
    }
    DayCache.set(md, { generation: Index.generation, rows });
    return rows;
}

//  From, to, subject and time of |ids|, from the message base
function messageHeaders(ids) {
    const out = new Map();
    const st = db.dbs.message.prepare(
        `SELECT message_id, from_user_name, to_user_name, subject, modified_timestamp
         FROM message WHERE message_id = ?`
    );
    for (const id of ids) {
        const r = st.get(id);
        if (r) {
            out.set(id, r);
        }
    }
    return out;
}

function messageBody(id) {
    const r = db.dbs.message
        .prepare('SELECT message FROM message WHERE message_id = ?')
        .get(id);
    return r ? String(r.message || '') : null;
}

//  "Re: Re^2: Hello" -> "Hello"
function stripReplyPrefix(subject) {
    return String(subject || '')
        .replace(/^\s*((re|r|aw|sv|fw|fwd)(\^\d+|\[\d+\])?\s*:\s*)+/i, '')
        .trim();
}

//  the same thread whatever the replies did to the subject
function threadKey(subject) {
    return stripReplyPrefix(subject).toLowerCase();
}

//  Text from a message, safe to put on a terminal: no escape sequences, no
//  control characters, tabs as spaces.
function cleanText(s) {
    return String(s || '')
        .replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '')
        .replace(/\x1b./g, '')
        .replace(/\t/g, '    ')
        .replace(/[\x00-\x09\x0b-\x1f\x7f]/g, '');
}

function clip(s, n) {
    s = cleanText(s);
    return s.length > n ? s.slice(0, n - 1) + '»' : s;
}

//  Body lines, word-wrapped to |width|, each with its kind
function bodyLines(body, width) {
    const lines = [];
    const raw = String(body).replace(/\r\n?/g, '\n').split('\n');
    for (const rawLine of raw) {
        if (/^\x01/.test(rawLine) || /^SEEN-BY:/.test(rawLine)) {
            continue; //  kludges
        }
        const line = cleanText(rawLine).replace(/\s+$/, '');
        let kind = 'text';
        if (/^\s*[A-Za-z]{0,4}>/.test(line)) {
            kind = 'quote';
        } else if (/^(---|___|\s\*\sOrigin:)/.test(line)) {
            kind = 'tail';
        }
        if (line.length <= width) {
            lines.push({ kind, text: line });
            continue;
        }
        let rest = line;
        while (rest.length > width) {
            let cut = rest.lastIndexOf(' ', width);
            if (cut < width / 2) {
                cut = width;
            }
            lines.push({ kind, text: rest.slice(0, cut) });
            rest = rest.slice(cut).replace(/^ /, '');
        }
        lines.push({ kind, text: rest });
    }
    while (lines.length && '' === lines[lines.length - 1].text) {
        lines.pop();
    }
    return lines;
}

//  ------------------------------------------------------------ the module

//  ENiGMA's input decoder names (core/term/ansi/input_decoder.js)
const KEY_NAMES = {
    'up arrow': 'up',
    'down arrow': 'down',
    'left arrow': 'left',
    'right arrow': 'right',
    'page up': 'pageup',
    'page down': 'pagedown',
    return: 'enter',
    'line feed': 'enter',
};

//  colours for text that is not ours (no pipe codes in it are honoured)
const SGR = {
    text: '\x1b[0;37m',
    bright: '\x1b[1;37m',
    quote: '\x1b[0;36m',
    tail: '\x1b[1;30m',
    name: '\x1b[1;36m',
    area: '\x1b[0;33m',
    dim: '\x1b[1;30m',
    focus: '\x1b[1;37;44m',
};

const LIST_TOP = 14;
const LIST_ROWS = 9;
const BODY_TOP = 6;
const BODY_ROWS = 17;

exports.getModule = class EchoTimeModule extends MenuModule {
    constructor(options) {
        super(options);
        this.config = _.defaultsDeep(
            {},
            this.menuConfig.config || {},
            _.cloneDeep(ConfigDefaults)
        );
        this.exclude = new Set((this.config.excludeAreas || []).map(String));
        this._onKey = this._onKey.bind(this);
    }

    initSequence() {
        this.day = moment();
        this.client.on('key press', this._onKey);
        try {
            indexDb();
        } catch (e) {
            this.client.log.warn({ error: e.message }, 'gg_echotime: no database');
        }
        catchUp(); //  a few new messages, if any; never waits
        this.loadDay();
        this.showDay();
    }

    leave() {
        this.left = true;
        this.client.removeListener('key press', this._onKey);
        super.leave();
    }

    quit() {
        if (this.quitting) {
            return;
        }
        this.quitting = true;
        this.client.removeListener('key press', this._onKey);
        this.client.term.rawWrite(ansi.resetScreen());
        return this.prevMenu(noop);
    }

    //  ------------------------------------------------------------ data

    readable(areaTag) {
        if (this.exclude.has(areaTag)) {
            return false;
        }
        if (!this.areaOk.has(areaTag)) {
            const area = MessageArea.getMessageAreaByTag(areaTag);
            this.areaOk.set(
                areaTag,
                !!area &&
                    'private_mail' !== areaTag &&
                    MessageArea.hasMessageConfAndAreaRead(this.client, area)
            );
        }
        return this.areaOk.get(areaTag);
    }

    areaName(areaTag) {
        const area = MessageArea.getMessageAreaByTag(areaTag);
        return (area && area.name) || areaTag;
    }

    //  The selected day: this.years = [{ year, msgs: [...] }], newest last
    loadDay() {
        this.areaOk = this.areaOk || new Map();
        this.years = [];
        this.warming = !Index.ready;
        if (this.warming) {
            return;
        }
        const md = this.day.format('MM-DD');
        const rows = dayRows(md).filter(r => this.readable(r.area));
        const headers = messageHeaders(rows.map(r => r.id));
        const byYear = new Map();
        for (const r of rows) {
            const h = headers.get(r.id);
            if (!h) {
                continue; //  gone from the message base
            }
            if (!byYear.has(r.year)) {
                byYear.set(r.year, []);
            }
            byYear.get(r.year).push({
                id: r.id,
                area: r.area,
                year: r.year,
                from: h.from_user_name,
                to: h.to_user_name,
                subject: h.subject,
                time: String(h.modified_timestamp).slice(11, 16),
                stamp: String(h.modified_timestamp),
            });
        }
        this.years = [...byYear.keys()]
            .sort((a, b) => a - b)
            .slice(-MAX_YEARS)
            .map(year => {
                const msgs = byYear
                    .get(year)
                    .sort((a, b) => (a.stamp < b.stamp ? -1 : a.stamp > b.stamp ? 1 : 0));
                return { year, msgs, talk: this.talkOf(msgs) };
            });
        const keep = this.years.findIndex(y => y.year === this.yearSel);
        this.yi = keep >= 0 ? keep : this.years.length - 1;
        this.sel = 0;
        this.top = 0;
    }

    //  the most written-about thread, if one had more than a single message
    talkOf(msgs) {
        const count = new Map();
        for (const m of msgs) {
            const k = threadKey(m.subject);
            if (!k) {
                continue;
            }
            const c = count.get(k) || { n: 0, subject: m.subject, areas: new Set() };
            c.n += 1;
            c.areas.add(m.area);
            count.set(k, c);
        }
        const best = [...count.values()].sort((a, b) => b.n - a.n)[0];
        return best && best.n > 1 ? best : null;
    }

    //  ------------------------------------------------------------ drawing

    at(r, col, s) {
        this.client.term.rawWrite(ansi.goto(r, col));
        this.client.term.write(pipeToAnsi(s, this.client));
        this.client.term.rawWrite('\x1b[0m');
    }

    //  text that came from a message: written as it is, in |sgr|
    text(r, col, sgr, s) {
        this.client.term.rawWrite(ansi.goto(r, col) + sgr);
        this.client.term.write(s, false);
        this.client.term.rawWrite('\x1b[0m');
    }

    clearLine(r) {
        this.client.term.rawWrite(ansi.goto(r, 1) + '\x1b[0m' + ansi.eraseLine());
    }

    frame(right) {
        this.client.term.rawWrite(ansi.resetScreen());
        const name = this.config.title.toUpperCase();
        const tail = right ? ` |15${right} |08──·∙` : '|08──·∙';
        const used = 6 + name.length + 1 + (right ? right.length + 7 : 4);
        this.at(
            1,
            1,
            `|08∙·── |11${name} |08${'─'.repeat(Math.max(1, WIDTH - used))}${tail}`
        );
    }

    status(s) {
        this.clearLine(24);
        this.at(24, 1, s);
    }

    showDay() {
        this.screen = 'day';
        const isToday = this.day.isSame(moment(), 'day');
        this.frame(isToday ? 'on this day' : 'another day');
        this.at(
            3,
            3,
            `|07On |15${this.day.format('dddd D MMMM')}|07, in the years gone by${isToday ? '' : '  |08(T: back to today)'}`
        );
        if (this.warming) {
            const pct = Index.total ? Math.floor((100 * Index.done) / Index.total) : 0;
            this.at(
                6,
                3,
                `|07The time machine is warming up: reading the message base for the`
            );
            this.at(7, 3, `|07first time |08(${pct}%)|07. Try again in a minute or two.`);
            this.status('|08Any key: back');
            return;
        }
        if (0 === this.years.length) {
            this.at(6, 3, '|07Nothing was written on this day in any year we have.');
            this.status(this.keysLine());
            return;
        }
        this.drawBars();
        this.drawYear();
        this.status(this.keysLine());
    }

    keysLine() {
        return '|11Left/Right|08 year  |11Up/Down|08 pick  |11Enter|08 read  |11R|08 random  |11[ ]|08 day  |11T|08 today  |11Q|08 quit';
    }

    //  one column per year: the count, a bar, the year
    drawBars() {
        const max = Math.max(...this.years.map(y => y.msgs.length));
        const H = 5;
        const col0 = Math.max(3, Math.floor((WIDTH - this.years.length * 6) / 2) + 1);
        this.years.forEach((y, i) => {
            const on = i === this.yi;
            const col = col0 + i * 6;
            const n = y.msgs.length;
            const eighths = Math.max(1, Math.round((n / max) * H * 2)); //  half rows
            this.at(5, col, `${on ? '|15' : '|08'}${String(n).padStart(4)}`);
            for (let row = 0; row < H; row++) {
                const fromBottom = H - 1 - row;
                const full = eighths >= (fromBottom + 1) * 2;
                const half = !full && eighths === fromBottom * 2 + 1;
                const ch = full ? '███' : half ? '▄▄▄' : '   ';
                this.at(6 + row, col + 1, `${on ? '|11' : '|03'}${ch}`);
            }
            this.at(
                11,
                col,
                `${on ? '|15|17' : '|07'}${String(y.year).padStart(4)}${on ? '|16' : ''}`
            );
        });
    }

    drawYear() {
        const y = this.years[this.yi];
        const areas = new Set(y.msgs.map(m => m.area)).size;
        this.clearLine(12);
        this.at(
            12,
            3,
            `|15${y.year}|08 · |07${y.msgs.length} message${1 === y.msgs.length ? '' : 's'} in ${areas} area${1 === areas ? '' : 's'}`
        );
        this.clearLine(13);
        if (y.talk) {
            this.at(13, 3, '|08The talk of the day: ');
            const subject = clip(stripReplyPrefix(y.talk.subject), 44);
            this.text(13, 24, SGR.bright, subject);
            this.at(13, 24 + subject.length + 1, `|08(${y.talk.n})`);
        }
        this.drawList();
    }

    drawList() {
        const y = this.years[this.yi];
        if (this.sel < this.top) {
            this.top = this.sel;
        }
        if (this.sel >= this.top + LIST_ROWS) {
            this.top = this.sel - LIST_ROWS + 1;
        }
        for (let i = 0; i < LIST_ROWS; i++) {
            const n = this.top + i;
            const m = y.msgs[n];
            this.clearLine(LIST_TOP + i);
            if (!m) {
                continue;
            }
            const on = n === this.sel;
            const line =
                ` ${m.time.padEnd(5)}  ` +
                `${clip(this.areaName(m.area), 18).padEnd(18)}  ` +
                `${clip(m.from, 16).padEnd(16)}  ` +
                `${clip(m.subject, 30).padEnd(30)} `;
            this.text(LIST_TOP + i, 2, on ? SGR.focus : SGR.text, line);
        }
        const more =
            y.msgs.length > LIST_ROWS ? `|08${this.sel + 1}/${y.msgs.length}` : '';
        this.clearLine(23);
        this.at(23, WIDTH - 10, more);
    }

    //  ------------------------------------------------------------ a message

    openMessage(yi, sel) {
        const y = this.years[yi];
        const m = y && y.msgs[sel];
        if (!m) {
            return;
        }
        const body = messageBody(m.id);
        if (null === body) {
            return this.status('|12That message is no longer in the message base.');
        }
        this.yi = yi;
        this.sel = sel;
        this.yearSel = y.year;
        this.reading = { m, lines: bodyLines(body, WIDTH - 3), top: 0 };
        this.screen = 'read';
        this.drawMessage();
    }

    drawMessage() {
        const { m } = this.reading;
        const when = moment.parseZone(m.stamp);
        this.frame(when.isValid() ? when.format('D MMMM YYYY') : String(m.year));
        this.at(2, 3, '|08Area  ');
        this.text(2, 9, SGR.area, clip(this.areaName(m.area), 60));
        this.at(3, 3, '|08From  ');
        this.text(3, 9, SGR.name, clip(m.from, 30));
        const toCol = 9 + Math.min(30, cleanText(m.from).length) + 2;
        this.at(3, toCol, '|08to ');
        this.text(3, toCol + 3, SGR.name, clip(m.to, 30));
        this.at(3, WIDTH - 6, `|08${m.time}`);
        this.at(4, 3, '|08Subj  ');
        this.text(4, 9, SGR.bright, clip(m.subject, 68));
        this.at(5, 1, `|08${'─'.repeat(WIDTH)}`);
        this.drawBody();
    }

    drawBody() {
        const r = this.reading;
        const y = this.years[this.yi];
        for (let i = 0; i < BODY_ROWS; i++) {
            const l = r.lines[r.top + i];
            this.clearLine(BODY_TOP + i);
            if (l) {
                this.text(BODY_TOP + i, 2, SGR[l.kind] || SGR.text, l.text);
            }
        }
        const last = Math.min(r.lines.length, r.top + BODY_ROWS);
        const where =
            r.lines.length > BODY_ROWS
                ? `  |08lines ${r.top + 1}-${last}/${r.lines.length}`
                : '';
        this.status(
            `|11Up/Down PgUp/PgDn|08 scroll  |11Left/Right|08 message ${this.sel + 1}/${y.msgs.length}  |11Q|08 back${where}`
        );
    }

    scroll(by) {
        const r = this.reading;
        const maxTop = Math.max(0, r.lines.length - BODY_ROWS);
        const top = Math.min(maxTop, Math.max(0, r.top + by));
        if (top !== r.top) {
            r.top = top;
            this.drawBody();
        }
    }

    //  ------------------------------------------------------------ keys

    _onKey(ch, key) {
        if (this.left || this.quitting) {
            return;
        }
        const raw = (key && key.name) || '';
        const name = KEY_NAMES[raw] || raw;
        const k = String(ch || '').toLowerCase();
        try {
            if ('read' === this.screen) {
                return this.readKey(k, name);
            }
            return this.dayKey(k, name);
        } catch (e) {
            this.client.log.warn(
                { error: e.message, stack: e.stack },
                'gg_echotime: key handling'
            );
        }
    }

    dayKey(k, name) {
        if ('q' === k || 'escape' === name) {
            return this.quit();
        }
        if (this.warming) {
            return this.quit();
        }
        const changeDay = d => {
            this.yearSel = this.years[this.yi] && this.years[this.yi].year;
            this.day = d;
            this.loadDay();
            return this.showDay();
        };
        if ('[' === k || '-' === k) {
            return changeDay(this.day.clone().subtract(1, 'day'));
        }
        if (']' === k || '+' === k || '=' === k) {
            return changeDay(this.day.clone().add(1, 'day'));
        }
        if ('t' === k) {
            return changeDay(moment());
        }
        if (0 === this.years.length) {
            return;
        }
        if ('r' === k) {
            const all = [];
            this.years.forEach((y, yi) => y.msgs.forEach((m, i) => all.push([yi, i])));
            const [yi, i] = all[Math.floor(Math.random() * all.length)];
            return this.openMessage(yi, i);
        }
        if ('left' === name || 'right' === name) {
            const to = Math.min(
                this.years.length - 1,
                Math.max(0, this.yi + ('left' === name ? -1 : 1))
            );
            if (to !== this.yi) {
                this.yi = to;
                this.yearSel = this.years[to].year;
                this.sel = 0;
                this.top = 0;
                this.drawBars();
                this.drawYear();
            }
            return;
        }
        const y = this.years[this.yi];
        const moveTo = n => {
            n = Math.min(y.msgs.length - 1, Math.max(0, n));
            if (n !== this.sel) {
                this.sel = n;
                this.drawList();
            }
        };
        if ('up' === name) {
            return moveTo(this.sel - 1);
        }
        if ('down' === name) {
            return moveTo(this.sel + 1);
        }
        if ('pageup' === name) {
            return moveTo(this.sel - LIST_ROWS);
        }
        if ('pagedown' === name) {
            return moveTo(this.sel + LIST_ROWS);
        }
        if ('home' === name) {
            return moveTo(0);
        }
        if ('end' === name) {
            return moveTo(y.msgs.length - 1);
        }
        if ('enter' === name) {
            return this.openMessage(this.yi, this.sel);
        }
    }

    readKey(k, name) {
        if ('q' === k || 'escape' === name) {
            this.reading = null;
            this.showDay();
            return;
        }
        if ('up' === name) {
            return this.scroll(-1);
        }
        if ('down' === name || 'enter' === name) {
            return this.scroll(1);
        }
        if ('pageup' === name) {
            return this.scroll(-(BODY_ROWS - 1));
        }
        if ('pagedown' === name || ' ' === k) {
            return this.scroll(BODY_ROWS - 1);
        }
        if ('left' === name || 'right' === name) {
            const y = this.years[this.yi];
            const to = this.sel + ('left' === name ? -1 : 1);
            if (to >= 0 && to < y.msgs.length) {
                return this.openMessage(this.yi, to);
            }
        }
    }
};

//  for the tests in strumenti/
exports._internal = { bodyLines, cleanText, threadKey, catchUp, Index };
