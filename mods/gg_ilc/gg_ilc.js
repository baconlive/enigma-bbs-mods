/* jslint node: true */
'use strict';

//
//  InterBBS LastCallers for ENiGMA½
//
//  A port of xq-ilc.mpy by xqtr (andr01d, 2018, GPL 3), the Mystic Python
//  mod that shows who called the BBSes of an FTN network.
//
//  At every login a BBS announces the caller in the data echo (on fsxNet:
//  FSX_DAT) with a message from "ibbslastcall" to "All", subject
//  "ibbslastcall-data". In the body, between ">>> BEGIN" and ">>> END",
//  seven rot47 lines: user, BBS, date, time, location, system, address.
//  Readers keep the last ten callers of the whole network and the list of
//  BBSes with how many logins they have seen for each; from that list,
//  ENTER connects to the chosen BBS via telnet.
//
//  A second variant comes from Synchronet systems (futureland.today, since
//  2025): sender "IBBSLastCall" (mixed case), BEGIN/END lines, and in rot47
//  a header line "epoch|alias|city|country|client|door|bbs|url|system"
//  followed by data lines. xq-ilc ignored it (it matched "ibbslastcall"
//  exactly); this mod reads it too, with its own bookmark.
//
//  What is different from the original, on purpose:
//
//  - no deletions by default. xq-ilc removed the messages it read from the
//    message base (after copying them to users.json/bbs.json). Here they
//    are read from ENiGMA's message base and the last message_id seen is
//    remembered; callers and BBSes live in the mod's own database
//    (db/mods/<packageName>). With deleteProcessed: true the messages
//    already read go, as in the original -- only those that came from the
//    network, never our own announcements.
//  - the last ten are sorted by the time of the call (at_ms), not by
//    arrival: messages recovered later would otherwise jump to the top. A
//    time in the future (wrong clock or time zone at the sender) counts as
//    "now".
//  - telnet goes through ENiGMA's telnet_bridge and ONLY to public
//    addresses: addresses come from network messages, and anyone can post
//    one that points into our LAN. The name is resolved here and the bridge
//    gets the checked IP, so a second lookup cannot answer differently.
//  - text from the network loses pipe codes and control characters before
//    it reaches the screen.
//  - no "ANSI Screen 1/2" (andr01d adverts) and no art files: the mod draws
//    the screen itself.
//
//  Announcing our own logins (moduleInitialize, UserLogin event) follows
//  ilc.publish of the menu that runs this module. Writing to the echo is
//  not sending: the message leaves when ENiGMA's FTN exporter runs. After
//  it, at every login, the list is brought up to date with the echo (ours
//  included), so it does not wait for someone to open the module.
//

const { MenuModule } = require('../../core/menu_module.js');
const { loadDatabaseForMod, dbs } = require('../../core/database.js');
const { pipeToAnsi } = require('../../core/color_codes.js');
const Message = require('../../core/message.js');
const Events = require('../../core/events.js');
const UserProps = require('../../core/user_property.js');
const { getConnectionByUserId } = require('../../core/client_connections.js');
const Config = require('../../core/config.js').get;
const ansi = require('../../core/ansi_term.js');

const dns = require('dns').promises;
const net = require('net');
const fs = require('fs');
const paths = require('path');
const moment = require('moment');
const _ = require('lodash');

exports.moduleInfo = {
    name: 'InterBBS LastCallers',
    desc: 'InterBBS LastCallers, a port of xq-ilc by xqtr',
    author: 'Guido Giorgi',
    packageName: 'cloud.gglab.enigma-bbs-ilc',
    version: '1.3.1',
};

const FROM = 'ibbslastcall';
const FROM_SBBS = 'IBBSLastCall';
const TO = 'All';
const SUBJECT = 'ibbslastcall-data';

const Defaults = {
    areaTag: 'fsx_dat',
    publish: false, //  announce our logins in the echo
    deleteProcessed: false, //  remove the messages already read
    address: '', //  how to reach this BBS, "host:port"
    system: 'Linux',
    telnetMenu: 'ilcTelnet', //  a telnet_bridge menu
    waitForVisibility: false, //  announce when gg_invisible has asked, not at login
    dateFormat: 'DD/MM/YY', //  how dates are shown, whatever format each BBS sent
};

//  gg_invisible's event (its VisibilityEvent): { user, client, visible }
//  once the caller has said whether the login is invisible
const VisibilityEvent = 'cloud.gglab.enigma-bbs-invisible.decided';

const rot47 = s =>
    String(s).replace(/[!-~]/g, c => String.fromCharCode(33 + ((c.charCodeAt(0) + 14) % 94)));

//  from the network: no pipe codes, no control characters, bounded length
function clean(s, max = 60) {
    return String(s || '')
        .replace(/\|[0-9]{2}/g, '')
        .replace(/[\x00-\x1f\x7f]/g, '')
        .trim()
        .slice(0, max);
}

//  Each BBS sends the date of a call in its own format: Mystic's is the
//  sysop's choice, so "10/12/26" is 10 December from one board, 12 October
//  from another and 26 December 2010 from a third. Every reading is tried
//  (day/month/year, month/day/year, year/month/day) and the one closest to
//  the time of the message wins: they are weeks apart, or the same day.
//  Without that time, the only valid reading or the date as sent; a date
//  that cannot be read ("02'Dec26") gives way to the time of the message.
function callDate(raw, atMs, format) {
    const text = String(raw || '').trim();
    const fallback = () => (atMs > 0 ? moment(atMs).format(format || Defaults.dateFormat) : text);
    const m = /^(\d{1,4})[/.-](\d{1,2})[/.-](\d{1,4})$/.exec(text);
    if (!m) {
        return fallback();
    }
    const [a, b, c] = m.slice(1, 4).map(n => parseInt(n, 10));
    const fullYear = (n, digits) => (digits >= 3 ? n : n < 70 ? 2000 + n : 1900 + n);
    const readings = [];
    if (m[1].length <= 2) {
        readings.push([fullYear(c, m[3].length), b, a]); //  day/month/year
        readings.push([fullYear(c, m[3].length), a, b]); //  month/day/year
    }
    if (m[3].length <= 2) {
        readings.push([fullYear(a, m[1].length), b, c]); //  year/month/day
    }
    const dates = readings
        .map(([year, month, day]) => moment({ year, month: month - 1, day }))
        .filter(d => d.isValid());
    if (!dates.length) {
        return fallback();
    }
    let best = dates[0];
    if (atMs > 0) {
        const dist = d => Math.abs(d.valueOf() - atMs);
        best = _.minBy(dates, dist);
    } else if (dates.some(d => !d.isSame(best, 'day'))) {
        return text; //  no way to tell
    }
    return best.format(format || Defaults.dateFormat);
}

//  ── announcing our logins ────────────────────────────────────────────────

//  The configuration of the first menu, in the caller's theme, that runs
//  this module (the one with a config.ilc block).
function configFor(client) {
    const menus = _.get(client, 'currentTheme.menus', {});
    const found = Object.values(menus).find(m => _.isObject(_.get(m, 'config.ilc')));
    return Object.assign({}, Defaults, found ? found.config.ilc : {});
}

function announce(client, cfg, cb) {
    const user = client.user;
    if (!cfg.publish || !user.isVisible()) {
        return cb(); //  as xq-ilc with an invisible login (IL)
    }
    const now = moment();
    const lines = [
        user.username,
        Config().general.boardName,
        now.format('DD/MM/YY'),
        now.format('h:mma').slice(0, -1), //  "11:55a", like Mystic's TI code
        user.getProperty(UserProps.Location) || '',
        cfg.system,
        cfg.address,
    ].map(l => rot47(clean(l)));
    const msg = new Message({
        areaTag: cfg.areaTag,
        toUserName: TO,
        fromUserName: FROM,
        subject: SUBJECT,
        message: ['>>> BEGIN', ...lines, '>>> END'].join('\r\n') + '\r\n',
    });
    msg.persist(err => {
        if (err) {
            client.log.warn({ error: err.message }, 'InterBBS LastCallers: login not announced');
        } else {
            client.log.info('InterBBS LastCallers: login announced');
        }
        return cb();
    });
}

//  At every login, after the announcement: the list is read from the message
//  base, so without this it only moved when someone opened the module, and
//  calls (ours too) waited there until then. Same steps as the module, on a
//  connection of its own.
function syncAtLogin(client, cfg) {
    loadDatabaseForMod(exports.moduleInfo, (err, db) => {
        if (err) {
            return client.log.warn({ error: err.message }, 'InterBBS LastCallers: database');
        }
        const reader = Object.create(exports.getModule.prototype);
        Object.assign(reader, { db, cfg, client });
        try {
            reader._sync();
        } catch (e) {
            client.log.warn({ error: e.message }, 'InterBBS LastCallers: sync at login');
        } finally {
            db.close();
        }
    });
}

//  waitForVisibility: false announces at UserLogin; true waits for
//  gg_invisible, because ENiGMA fires UserLogin before any menu, when an
//  invisible login is still visible.
function onLogin(client, waiting) {
    try {
        if (!client) {
            return;
        }
        const cfg = configFor(client);
        if (!!cfg.waitForVisibility !== waiting) {
            return;
        }
        announce(client, cfg, () => syncAtLogin(client, cfg));
    } catch (err) {
        /* a missed announcement or sync must not touch the login */
    }
}

exports.moduleInitialize = (initInfo, cb) => {
    Events.addListener(Events.getSystemEvents().UserLogin, e => {
        onLogin(e && e.user && getConnectionByUserId(e.user.userId), false);
    });
    Events.addListener(VisibilityEvent, e => onLogin(e && e.client, true));
    return cb(null);
};

//  addresses the telnet bridge must not connect to
function isPrivate(ip) {
    const a = String(ip).toLowerCase().replace(/^::ffff:/, '');
    if (net.isIPv4(a)) {
        const [x, y] = a.split('.').map(Number);
        return (
            0 === x ||
            10 === x ||
            127 === x ||
            (100 === x && y >= 64 && y <= 127) ||
            (169 === x && 254 === y) ||
            (172 === x && y >= 16 && y <= 31) ||
            (192 === x && 168 === y) ||
            x >= 224
        );
    }
    return '::' === a || '::1' === a || /^f[cd]/.test(a) || /^fe[89ab]/.test(a) || /^ff/.test(a);
}

const LIST_ROWS = 14;

exports.getModule = class InterBbsLastCallersModule extends MenuModule {
    constructor(options) {
        super(options);
        this.cfg = Object.assign({}, Defaults, _.get(this, 'menuConfig.config.ilc', {}));
        this._onKey = this._onKey.bind(this);
        this.view = 'callers'; //  callers | help | top | all
        this.alt = false;
    }

    //  ── enter and leave ──────────────────────────────────────────────────

    initSequence() {
        loadDatabaseForMod(exports.moduleInfo, (err, db) => {
            if (err) {
                this.client.log.error({ error: err.message }, 'InterBBS LastCallers: database');
                return this.prevMenu();
            }
            this.db = db;
            try {
                this._sync();
            } catch (e) {
                this.client.log.error({ error: e.message }, 'InterBBS LastCallers: start');
                return this.prevMenu();
            }
            this.client.on('key press', this._onKey);
            this._showCallers();
            this._startTicker();
        });
    }

    leave() {
        this._stopTicker();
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
        this._stopTicker();
        this.client.removeListener('key press', this._onKey);
        this._write(ansi.resetScreen());
        return this.prevMenu();
    }

    //  ── database ─────────────────────────────────────────────────────────

    //  Brings the mod's database up to the message base: what came from the
    //  network, and our own announcements, since the last read. Uses only
    //  this.db, this.cfg and this.client.log, so syncAtLogin() runs it too.
    _sync() {
        this._schema();
        this._importMystic();
        this._readNetwork();
        this._readSbbs();
        this._deleteProcessed(FROM, TO, parseInt(this._state('last_message_id') || '0', 10));
        this._deleteProcessed(FROM_SBBS, TO, parseInt(this._state('last_sbbs_message_id') || '0', 10));
    }

    _schema() {
        //  1.0.0 had Italian names: rename in place, data kept
        const tables = this.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map(t => t.name);
        if (tables.includes('chiamata') && !tables.includes('caller')) {
            const cols = this.db.prepare('PRAGMA table_info(chiamata)').all().map(c => c.name);
            this.db.exec(`
                ALTER TABLE chiamata RENAME TO caller;
                ALTER TABLE caller RENAME COLUMN utente TO user_name;
                ALTER TABLE caller RENAME COLUMN data TO call_date;
                ALTER TABLE caller RENAME COLUMN ora TO call_time;
                ALTER TABLE caller RENAME COLUMN citta TO location;
                ALTER TABLE caller RENAME COLUMN sistema TO system;
                ALTER TABLE caller RENAME COLUMN indirizzo TO address;
                ${cols.includes('quando') ? 'ALTER TABLE caller RENAME COLUMN quando TO at_ms;' : ''}
                ALTER TABLE bbs RENAME COLUMN nome TO name;
                ALTER TABLE bbs RENAME COLUMN indirizzo TO address;
                ALTER TABLE bbs RENAME COLUMN login TO logins;
                ALTER TABLE stato RENAME TO state;
                ALTER TABLE state RENAME COLUMN chiave TO key;
                ALTER TABLE state RENAME COLUMN valore TO value;
                UPDATE state SET key = 'mystic_imported' WHERE key = 'importato_mystic';
                UPDATE state SET key = 'last_message_id' WHERE key = 'ultimo_messaggio';
                UPDATE state SET key = 'last_sbbs_message_id' WHERE key = 'ultimo_sbbs';`);
        }
        this.db.exec(`
            CREATE TABLE IF NOT EXISTS caller (
                id          INTEGER PRIMARY KEY,
                user_name   TEXT NOT NULL,
                bbs         TEXT NOT NULL,
                call_date   TEXT,
                call_time   TEXT,
                location    TEXT,
                system      TEXT,
                address     TEXT,
                message_id  INTEGER,
                at_ms       INTEGER
            );
            CREATE TABLE IF NOT EXISTS bbs (
                name        TEXT PRIMARY KEY COLLATE NOCASE,
                address     TEXT,
                logins      INTEGER NOT NULL DEFAULT 0
            );
            CREATE TABLE IF NOT EXISTS state (
                key     TEXT PRIMARY KEY,
                value   TEXT
            );`);
        const cols = this.db.prepare('PRAGMA table_info(caller)').all().map(c => c.name);
        if (!cols.includes('at_ms')) {
            this.db.exec('ALTER TABLE caller ADD COLUMN at_ms INTEGER');
        }
        this._fillTimes();
    }

    //  Calls stored without a time: the date of their message or, for the
    //  ten imported from Mystic, Mystic's last read (one second apart, in
    //  their order).
    _fillTimes() {
        const missing = this.db.prepare('SELECT id, message_id FROM caller WHERE at_ms IS NULL ORDER BY id').all();
        if (!missing.length) {
            return;
        }
        const msgDate = dbs.message.prepare('SELECT modified_timestamp FROM message WHERE message_id = ?');
        const set = this.db.prepare('UPDATE caller SET at_ms = ? WHERE id = ?');
        const mystic = missing.filter(r => !r.message_id);
        const base = this._mysticReadUntil();
        this.db.transaction(() => {
            mystic.forEach((r, i) => set.run(base - (mystic.length - i) * 1000, r.id));
            for (const r of missing.filter(x => x.message_id)) {
                const m = msgDate.get(r.message_id);
                set.run(m ? Math.min(new Date(m.modified_timestamp).getTime() || 0, Date.now()) : 0, r.id);
            }
        })();
    }

    _mysticReadUntil() {
        try {
            const m = JSON.parse(fs.readFileSync(paths.join(__dirname, 'mystic-ilc.json'), 'utf8'));
            return new Date(m.readUntil).getTime() || 0;
        } catch (e) {
            return 0;
        }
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

    //  one call: appended to the callers, +1 to its BBS (or as many as
    //  Mystic counted, on import)
    _record(c, messageId, logins = 1, atMs = null) {
        const v = [c.user, c.bbs, c.date, c.time, c.location, c.system, c.address].map(x => clean(x));
        if (!v[0] || !v[1]) {
            return false;
        }
        if (null !== atMs) {
            //  some systems send dates in the future (wrong clock or time
            //  zone): they would sit on top of the ten forever
            atMs = Math.min(atMs, Date.now());
        }
        if (null !== messageId) {
            this.db
                .prepare(
                    'INSERT INTO caller (user_name, bbs, call_date, call_time, location, system, address, message_id, at_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
                )
                .run(...v, messageId, atMs);
        }
        if (logins > 0) {
            this.db
                .prepare(
                    `INSERT INTO bbs (name, address, logins) VALUES (?, ?, ?)
                     ON CONFLICT(name) DO UPDATE SET logins = logins + excluded.logins,
                     address = CASE WHEN excluded.address <> '' THEN excluded.address ELSE address END`
                )
                .run(v[1], v[6], logins);
        }
        return true;
    }

    //  Once: the ten callers and the counts of Mystic (tools/ilc-from-mystic.py),
    //  then the messages that arrived after Mystic's last read, which are all
    //  still in the message base (xq-ilc deleted the ones it read).
    _importMystic() {
        if (this._state('mystic_imported')) {
            return;
        }
        const file = paths.join(__dirname, 'mystic-ilc.json');
        if (!fs.existsSync(file)) {
            return;
        }
        const m = JSON.parse(fs.readFileSync(file, 'utf8'));
        const after = new Date(m.readUntil).getTime();
        const rows = this._messages(0).filter(r => new Date(r.modified_timestamp).getTime() > after);
        let n = 0;
        this.db.transaction(() => {
            for (const [name, address, logins] of m.bbs) {
                this._record({ user: '-', bbs: name, address }, null, logins);
            }
            m.callers.forEach((u, i) => {
                const [user, bbs, date, time, location, system, address] = u;
                const atMs = after - (m.callers.length - i) * 1000;
                this._record({ user, bbs, date, time, location, system, address }, 0, 0, atMs);
            });
            n = this._accept(rows);
            this._state('mystic_imported', new Date().toISOString());
            this._state('last_message_id', this._lastInBase());
        })();
        this.client.log.info(
            { bbs: m.bbs.length, callers: m.callers.length, messagesAfter: n },
            'InterBBS LastCallers: Mystic data imported'
        );
    }

    _lastInBase() {
        const r = dbs.message
            .prepare('SELECT max(message_id) AS m FROM message WHERE area_tag = ? AND from_user_name = ? AND to_user_name = ?')
            .get(this.cfg.areaTag, FROM, TO);
        return (r && r.m) || 0;
    }

    _messages(after, from = FROM) {
        return dbs.message
            .prepare(
                `SELECT message_id, modified_timestamp, message FROM message
                 WHERE area_tag = ? AND from_user_name = ? AND to_user_name = ? AND message_id > ?
                 ORDER BY message_id`
            )
            .all(this.cfg.areaTag, from, TO, after);
    }

    _accept(rows) {
        let n = 0;
        for (const r of rows) {
            const l = String(r.message).split(/\r?\n|\r/);
            const i = l.indexOf('>>> BEGIN');
            if (i < 0 || l.length < i + 8) {
                continue;
            }
            const [user, bbs, date, time, location, system, address] = l.slice(i + 1, i + 8).map(rot47);
            const atMs = new Date(r.modified_timestamp).getTime() || 0;
            n += this._record({ user, bbs, date, time, location, system, address }, r.message_id, 1, atMs) ? 1 : 0;
        }
        return n;
    }

    //  the Synchronet variant: fields are taken by name from the header
    _acceptSbbs(rows) {
        let n = 0;
        for (const r of rows) {
            const l = String(r.message).split(/\r?\n|\r/);
            const i = l.indexOf('BEGIN');
            const end = l.indexOf('END', i + 1);
            if (i < 0 || end < i + 3) {
                continue;
            }
            const names = rot47(l[i + 1]).split('|');
            for (const line of l.slice(i + 2, end)) {
                const values = rot47(line).split('|');
                const c = Object.fromEntries(names.map((k, j) => [k, values[j] || '']));
                const epoch = parseInt(c.epoch, 10);
                const atMs = epoch > 0 ? epoch * 1000 : new Date(r.modified_timestamp).getTime() || 0;
                const t = moment(atMs);
                n += this._record(
                    {
                        user: c.alias,
                        bbs: c.bbs,
                        date: t.format('DD/MM/YY'),
                        time: t.format('h:mma').slice(0, -1),
                        location: [c.city, c.country].filter(Boolean).join(', '),
                        system: c.system,
                        address: c.url,
                    },
                    r.message_id,
                    1,
                    atMs
                )
                    ? 1
                    : 0;
            }
        }
        return n;
    }

    _readNetwork() {
        if (null === this._state('mystic_imported') && null === this._state('last_message_id')) {
            //  no Mystic data: start from the whole message base
            this._state('last_message_id', 0);
        }
        const last = parseInt(this._state('last_message_id') || '0', 10);
        const rows = this._messages(last);
        if (!rows.length) {
            return;
        }
        let n = 0;
        this.db.transaction(() => {
            n = this._accept(rows);
            this._state('last_message_id', rows[rows.length - 1].message_id);
        })();
        this.client.log.info({ messages: rows.length, accepted: n }, 'InterBBS LastCallers: calls from the network');
    }

    _readSbbs() {
        const last = parseInt(this._state('last_sbbs_message_id') || '0', 10);
        const rows = this._messages(last, FROM_SBBS);
        if (!rows.length) {
            return;
        }
        let n = 0;
        this.db.transaction(() => {
            n = this._acceptSbbs(rows);
            this._state('last_sbbs_message_id', rows[rows.length - 1].message_id);
        })();
        this.client.log.info(
            { messages: rows.length, accepted: n },
            'InterBBS LastCallers: calls from the network (Synchronet variant)'
        );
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
            this.client.log.info({ from, deleted: n }, 'InterBBS LastCallers: processed messages deleted');
        }
    }

    //  ── keys ─────────────────────────────────────────────────────────────

    _onKey(ch, key) {
        if (this.quitting || this.connecting) {
            return;
        }
        const name = (key && key.name) || '';
        const c = String(ch || '').toLowerCase();

        if ('help' === this.view) {
            return this._showCallers();
        }
        if ('top' === this.view || 'all' === this.view) {
            return this._onListKey(name, c);
        }

        if ('escape' === name || 'q' === c) {
            return this._quit();
        }
        if (' ' === ch) {
            this.alt = !this.alt;
            return this._showCallers();
        }
        if ('h' === c || '?' === c) {
            return this._showHelp();
        }
        if ('t' === c) {
            return this._openList('top');
        }
        if ('l' === c) {
            return this._openList('all');
        }
    }

    _onListKey(name, c) {
        const n = this.list.length;
        const go = to => {
            this.sel = Math.max(0, Math.min(n - 1, to));
            if (this.sel < this.top) this.top = this.sel;
            if (this.sel >= this.top + LIST_ROWS) this.top = this.sel - LIST_ROWS + 1;
            this._drawList();
        };
        switch (name) {
            case 'up arrow':
                return go(this.sel - 1);
            case 'down arrow':
                return go(this.sel + 1);
            case 'page up':
                return go(this.sel - LIST_ROWS);
            case 'page down':
                return go(this.sel + LIST_ROWS);
            case 'home':
                return go(0);
            case 'end':
                return go(n - 1);
            case 'return':
            case 'enter':
                return this._connect(this.list[this.sel]);
            case 'escape':
                return this._showCallers();
        }
        if ('q' === c) {
            return this._showCallers();
        }
    }

    //  ── telnet ───────────────────────────────────────────────────────────

    async _connect(entry) {
        if (!entry) {
            return;
        }
        const [host, portText] = String(entry.address || '').trim().split(':');
        const port = portText ? parseInt(portText, 10) : 23;
        const notice = t => this._write(this._at(21, 3, '|12' + t.padEnd(74).slice(0, 74)) + ansi.goto(24, 1));
        if (!host || !/^[a-z0-9.-]+$/i.test(host) || !(port > 0 && port < 65536)) {
            return notice('this BBS has no usable telnet address');
        }
        this.connecting = true;
        try {
            const addrs = await dns.lookup(host, { all: true });
            const good = addrs.find(a => !isPrivate(a.address));
            if (!good || addrs.some(a => isPrivate(a.address))) {
                this.client.log.warn({ host }, 'InterBBS LastCallers: private address, no telnet');
                this.connecting = false;
                return notice(`${host} is not a public address: not connecting`);
            }
            this.client.log.info({ host, ip: good.address, port }, 'InterBBS LastCallers: telnet');
            this._stopTicker();
            this.client.removeListener('key press', this._onKey);
            //  to the IP already checked, not to the name: a second lookup
            //  could answer differently
            return this.gotoMenu(this.cfg.telnetMenu, { extraArgs: { host: good.address, port } });
        } catch (e) {
            this.connecting = false;
            return notice(`cannot resolve ${host}`);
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

    _header() {
        const title = ' InterBBS LastCallers ';
        const right = ` ${Config().general.boardName} `;
        return (
            ansi.resetScreen() +
            this._at(
                1,
                1,
                '|16|03──|15' + title + '|03' + '─'.repeat(Math.max(1, 76 - title.length - right.length)) + '|11' + right + '|03──'
            )
        );
    }

    //  a fixed-width field with dots after it, as in xq-ilc
    _field(text, width, color) {
        const t = clean(text, width);
        return color + t + '|08' + '.'.repeat(Math.max(0, width - t.length));
    }

    _footer(text) {
        return this._box(20, 2, 22, 79) + this._at(21, 4, text);
    }

    _showCallers() {
        this.view = 'callers';
        const ten = this.db.prepare('SELECT * FROM caller ORDER BY at_ms DESC, id DESC LIMIT 10').all();
        let s = this._header();
        s += this._box(3, 2, 16, 79, this.alt ? 'Last 10 Callers · their BBSes' : 'Last 10 Callers', '|03', '|15');
        if (this.alt) {
            s += this._at(4, 4, '|15BBS') + this._at(4, 31, '|07Address') + this._at(4, 69, '|03System');
        } else {
            s += this._at(4, 4, '|15User') + this._at(4, 21, '|07BBS') + this._at(4, 49, '|07Location') + this._at(4, 69, '|03Date');
        }
        s += this._at(5, 4, '|08' + '─'.repeat(74));
        ten.forEach((c, i) => {
            const row = 6 + i;
            if (this.alt) {
                s += this._at(
                    row,
                    4,
                    this._field(c.bbs, 26, '|15') + ' ' + this._field(c.address, 37, '|07') + ' ' + this._field(c.system, 10, '|03')
                );
            } else {
                s += this._at(
                    row,
                    4,
                    this._field(c.user_name, 16, '|15') +
                        ' ' +
                        this._field(c.bbs, 27, '|07') +
                        ' ' +
                        this._field(c.location, 19, '|07') +
                        ' ' +
                        this._field(callDate(c.call_date, c.at_ms, this.cfg.dateFormat), 9, '|03')
                );
            }
        });
        if (!ten.length) {
            s += this._at(10, 30, '|08nobody has called yet');
        }
        s += this._at(18, 2, '|08' + '·'.repeat(78));
        s += this._footer('|11SPACE |03more info  |11T |03top BBSes  |11L |03all BBSes  |11H |03help  |11Q |03quit');
        s += ansi.goto(24, 1);
        this._write(s);
    }

    _showHelp() {
        this.view = 'help';
        let s = this._header();
        s += this._box(3, 2, 16, 79, 'Help', '|03', '|15');
        const lines = [
            '|15Every time someone logs on to a BBS of the network, that BBS',
            `|15tells the others through the ${this.cfg.areaTag.toUpperCase()} echo. This is the list.`,
            '',
            '|11SPACE  |07users or their BBSes, with address and system',
            '|11T      |07the ten BBSes with the most logins seen',
            '|11L      |07all the BBSes seen, A to Z',
            '|11ENTER  |07in those two lists, connect to the BBS via telnet',
            '|11       |07(arrows, PgUp/PgDn, Home/End to move; ESC back)',
            '',
            '|08based on xq-ilc by xqtr (andr01d, 2018)',
        ];
        lines.forEach((t, i) => (s += this._at(5 + i, 5, t)));
        s += this._footer('|03press any key to continue');
        s += ansi.goto(24, 1);
        this._write(s);
    }

    _openList(which) {
        this.view = which;
        this.list =
            'top' === which
                ? this.db.prepare('SELECT * FROM bbs ORDER BY logins DESC LIMIT 10').all()
                : this.db.prepare('SELECT * FROM bbs ORDER BY name COLLATE NOCASE').all();
        this.sel = 0;
        this.top = 0;
        let s = this._header();
        const title = 'top' === which ? 'Top 10 BBSes' : `All BBSes (${this.list.length})`;
        s += this._box(3, 2, 19, 79, title, '|03', '|15');
        s += this._at(4, 4, '|15BBS') + this._at(4, 35, '|07Address') + this._at(4, 71, '|03Logins');
        s += this._footer('|11ENTER |03connect via telnet  |11arrows |03select  |11ESC |03back');
        this._write(s);
        this._drawList();
    }

    _drawList() {
        let s = '';
        for (let i = 0; i < LIST_ROWS; i++) {
            const e = this.list[this.top + i];
            const row = 5 + i;
            if (!e) {
                s += this._at(row, 3, ' '.repeat(76));
                continue;
            }
            const on = this.top + i === this.sel;
            const logins = Number(e.logins).toLocaleString('en-US');
            const line =
                this._field(e.name, 30, on ? '|15' : '|07') +
                ' ' +
                this._field(e.address, 32, on ? '|11' : '|03') +
                ' ' +
                (on ? '|11' : '|03') +
                logins.padStart(9).slice(-9);
            s += this._at(row, 3, (on ? '|11►' : ' ') + line + ' ');
        }
        //  scroll bar, as in xq-ilc
        if (this.list.length > LIST_ROWS) {
            const pos = Math.round((this.sel * (LIST_ROWS - 1)) / Math.max(1, this.list.length - 1));
            for (let i = 0; i < LIST_ROWS; i++) {
                s += this._at(5 + i, 78, i === pos ? '|07▓' : '|08░');
            }
        }
        s += ansi.goto(24, 1);
        this._write(s);
    }

    //  ── the ticker: a random BBS fading in and out ───────────────────────

    _startTicker() {
        this._stopTicker();
        const all = this.db.prepare('SELECT name, address FROM bbs').all();
        if (!all.length) {
            return;
        }
        const shades = ['|08', '|07', '|11', '|15', '|15', '|11', '|07', '|08'];
        let step = 0;
        let text = '';
        this.ticker = setInterval(() => {
            if ('callers' !== this.view || this.quitting) {
                return;
            }
            if (0 === step) {
                const b = all[Math.floor(Math.random() * all.length)];
                text = clean(b.name, 40) + (b.address ? ' | ' + clean(b.address, 34) : '');
            }
            const col = Math.max(2, 41 - Math.floor(text.length / 2));
            this._write(
                this._at(18, 2, '|08' + '·'.repeat(78)) +
                    (step < shades.length ? this._at(18, col, shades[step] + ' ' + text + ' ') : '') +
                    ansi.goto(24, 1)
            );
            step = (step + 1) % (shades.length + 2);
        }, 350);
    }

    _stopTicker() {
        if (this.ticker) {
            clearInterval(this.ticker);
            this.ticker = null;
        }
    }
};
exports._callDate = callDate;
