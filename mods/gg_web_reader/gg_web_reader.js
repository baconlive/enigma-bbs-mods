/* jslint node: true */
'use strict';

//
//  gg_web_reader: the message reader for the browser.
//
//  Not a menu: it only has moduleInitialize(), which ENiGMA calls at startup.
//  It adds two groups of routes to ENiGMA's web server (contentServers.web):
//
//    /reader/                  the page (the four files in www/, served from
//                              here: ENiGMA's own www/ folder lives in the
//                              image and is left alone)
//    /_gg/reader/v1/...        the data the stock API does not provide:
//        GET  mail                     the caller's mail folders, with new
//                                      counts (lightweight)
//        GET  areas                    conferences and areas the caller can
//                                      read, with total, new and latest post
//                                      (?fresh=1 skips the one-minute cache)
//        GET  areas/<tag>/messages     the list NEWEST FIRST (?before=<id> for
//                                      older ones, ?limit=<n>), or ?after=<id>:
//                                      the following ones, oldest first
//        GET  areas/<tag>/threads      conversations, by latest activity
//        GET  messages/<uuid>          a whole message
//        POST areas/<tag>/read         moves the read pointer forward
//                                      ({ messageId }), the same one the BBS uses
//        GET  messages/<uuid>/reply    a reply draft (recipient, "RE:", quote
//                                      made by the core)
//        POST areas/<tag>/messages     posts an echomail message ({ to, subject,
//                                      body, replyTo }), like the BBS editor;
//                                      in _netmail a netmail (+ toAddress)
//        GET  nodes?q=<text>           nodelist nodes (gg_nodelist) by address
//                                      or sysop/name/location (sysop)
//        GET  nodes/check?address=     the node, the ftn_bso route and the
//                                      warnings for an address (sysop)
//        GET  search?q=                full-text search (see "search")
//
//  Why /_enig/api/v1/messages is not enough: it only lists oldest first, it
//  knows nothing about read pointers and does not count new messages.
//
//  Access is the same as the stock API: log in at /_enig/api/v1/auth/login
//  (BBS user name and password), then "Authorization: Bearer". This mod
//  reuses requireAuth() and the core ACS, so everyone sees only the areas
//  they would see from the BBS. Internal areas stay out, as in the stock
//  API; of private mail everyone sees only their own: netmail only the
//  sysop, mail between users everyone. Echomail can be posted too, where
//  the BBS ACS allow it (see "posting"), and the sysop writes netmail (see
//  "netmail from the web").
//
//  ENiGMA's code is left untouched. To remove everything: delete this
//  folder and restart.
//

const fs = require('fs');
const paths = require('path');

const CORE = '../../core/';
const API_BASE = '/_gg/reader/v1';
const PAGE_BASE = '/reader';
const WWW = paths.join(__dirname, 'www');

const PAGE_FILES = {
    'index.html': 'text/html; charset=utf-8',
    'reader.css': 'text/css; charset=utf-8',
    'reader.js': 'text/javascript; charset=utf-8',
    'ansi.js': 'text/javascript; charset=utf-8',
};

const PAGE_HEADERS = {
    'Cache-Control': 'no-cache',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Content-Security-Policy':
        "default-src 'none'; script-src 'self'; style-src 'self'; " +
        "connect-src 'self'; img-src 'self' data:; base-uri 'none'; " +
        "form-action 'none'; frame-ancestors 'none'",
};

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;

//  the core is loaded on first use: at moduleInitialize() not everything is ready
const core = name => require(CORE + name);
const messageDb = () => core('database.js').dbs.message;

//  authentication can be replaced in tests
exports._authenticate = (req, resp, cb) =>
    core('rest/auth.js').requireAuth(req, resp, cb);

function sendJson(resp, status, body) {
    const json = JSON.stringify(body);
    resp.writeHead(status, {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Length': Buffer.byteLength(json),
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
    });
    return resp.end(json);
}

function sendError(resp, status, title, detail) {
    return sendJson(resp, status, {
        type: `${API_BASE}/errors/${status}`,
        title,
        status,
        detail: detail || title,
    });
}

function forbiddenAreas() {
    const { WellKnownAreaTags } = core('message_const.js');
    return new Set([
        WellKnownAreaTags.Private,
        WellKnownAreaTags.ActivityPubShared,
        'activitypub_internal',
    ]);
}

//  cb(user, acs): the real user (not just the token contents) and their ACS
function withUser(req, resp, cb) {
    exports._authenticate(req, resp, authenticated => {
        const User = core('user.js');
        User.getUser(authenticated.userId, (err, user) => {
            if (err || !user) {
                return sendError(resp, 401, 'Authentication Required');
            }
            const ACS = core('acs.js');
            return cb(user, new ACS({ user }));
        });
    });
}

//  ── mail ────────────────────────────────────────────────────────────────
//
//  private_mail holds everybody's mail (user to user and netmail). Each user
//  sees only their own: messages whose local_to_user_id (received) or
//  local_from_user_id (sent) is their id. The Netmail folder is for the
//  sysop only (sysops group or user 1); Local mail for everyone.
//
const MAIL_AREA = 'private_mail';

function isSysop(user) {
    return !!user && (user.isRoot() || user.isGroupMember('sysops'));
}

//  the SQL condition "my message"; ? = user id as text
const MY_MAIL = `message_id IN (
        SELECT message_id FROM message_meta
        WHERE meta_category = 'System'
        AND meta_name IN ('local_to_user_id', 'local_from_user_id')
        AND meta_value = ?)`;
const MAIL_RECEIVED = `message_id IN (
        SELECT message_id FROM message_meta
        WHERE meta_category = 'System' AND meta_name = 'local_to_user_id'
        AND meta_value = ?)`;

function sentBy(user, ids) {
    if (0 === ids.length) {
        return new Set();
    }
    const rows = messageDb()
        .prepare(
            `SELECT message_id FROM message_meta
             WHERE meta_category = 'System' AND meta_name = 'local_from_user_id'
             AND meta_value = ? AND message_id IN (${ids.map(() => '?').join(',')})`
        )
        .all(String(user.userId), ...ids);
    return new Set(rows.map(r => r.message_id));
}

//
//  The sysop's mail is split into two folders: ENiGMA has a
//  single private area for everything, but netmail always carries the FTN
//  address of the sender or of the recipient (System.remote_from_user /
//  remote_to_user) and mail between users of the BBS never does. Checked on
//  all 1,352 messages: those with a remote address have external_flavor=ftn
//  and vice versa.
//
//  Each folder has its own read pointer, in the same table as ENiGMA's, under
//  the folder's tag: with a single pointer, reading a recent netmail would
//  mark as read older local mail still unread too. The real private_mail
//  pointer (the BBS one) only advances as far as both folders are read, and
//  what is read from the BBS counts here as well (a folder's pointer is the
//  higher of its own and the BBS effective one).
//
const REMOTE = `message_id IN (
        SELECT message_id FROM message_meta
        WHERE meta_category = 'System'
        AND meta_name IN ('remote_from_user', 'remote_to_user'))`;
const NETMAIL = '_netmail';
const LOCAL_MAIL = '_local_mail';
const FOLDERS = {
    [NETMAIL]: {
        name: 'Netmail',
        desc: 'FTN private mail - sysop only',
        filter: `AND ${REMOTE}`,
        sysopOnly: true,
        //  the tag its read pointer is stored under (user_message_area_last_read)
        pointerTag: '_netmail',
    },
    [LOCAL_MAIL]: {
        name: 'Local mail',
        desc: 'Mail between users of this BBS',
        filter: `AND NOT ${REMOTE}`,
        //  stored under its original (Italian) tag: existing pointers keep working
        pointerTag: '_posta_locale',
    },
};
//  the pseudo conference holding the mail folders
const MAIL_CONF = '_mail';

function folder(tag) {
    return Object.prototype.hasOwnProperty.call(FOLDERS, tag) ? FOLDERS[tag] : null;
}

//  the folders the user can see
function foldersOf(user) {
    return Object.keys(FOLDERS).filter(t => !FOLDERS[t].sysopOnly || isSysop(user));
}

//  is this mail message netmail? (FTN address of sender or recipient)
function isNetmail(msg) {
    const s = (msg.meta && msg.meta.System) || {};
    return s.remote_from_user !== undefined || s.remote_to_user !== undefined;
}

//  cb(err, the folder's pointer)
function folderPointer(user, tag, cb) {
    const area = core('message_area.js');
    area.getEffectiveNewScanLastReadId(user, MAIL_AREA, (err, bbs) => {
        if (err) {
            return cb(err);
        }
        area.getMessageAreaLastReadId(user.userId, FOLDERS[tag].pointerTag, (e2, own) => {
            return e2 ? cb(e2) : cb(null, Math.max(bbs || 0, own || 0));
        });
    });
}

//  total, new (received only, like getMessageAreaStats) and latest message
function folderStats(user, tag, pointer) {
    const { filter } = FOLDERS[tag];
    const me = String(user.userId);
    const db = messageDb();
    const all = db
        .prepare(
            `SELECT COUNT(*) AS n, MAX(message_id) AS latest FROM message
             WHERE area_tag = ? AND ${MY_MAIL} ${filter}`
        )
        .get(MAIL_AREA, me);
    const newCount = db
        .prepare(
            `SELECT COUNT(*) AS n FROM message
             WHERE area_tag = ? AND message_id > ? AND ${MAIL_RECEIVED} ${filter}`
        )
        .get(MAIL_AREA, pointer, me).n;
    let when = null;
    if (all.latest) {
        const r = db
            .prepare('SELECT modified_timestamp FROM message WHERE message_id = ?')
            .get(all.latest);
        when = r ? r.modified_timestamp : null;
    }
    return {
        total: all.n,
        newCount,
        lastPostId: all.latest || 0,
        lastPostTs: when,
    };
}

//  cb(err, { tag: pointer }) for all folders
function folderPointers(user, cb) {
    const tags = Object.keys(FOLDERS);
    const result = {};
    let done = 0;
    let finished = false;
    tags.forEach(t =>
        folderPointer(user, t, (err, p) => {
            if (finished) {
                return;
            }
            if (err) {
                finished = true;
                return cb(err);
            }
            result[t] = p;
            if (++done === tags.length) {
                finished = true;
                return cb(null, result);
            }
        })
    );
}

//
//  How far the real private_mail pointer may go: up to the first unread
//  received message of any folder (excluded). If all are read, up to the
//  highest of their pointers.
//
function commonPointer(user, pointers) {
    const me = String(user.userId);
    let limit = Infinity;
    for (const [t, p] of Object.entries(pointers)) {
        const r = messageDb()
            .prepare(
                `SELECT MIN(message_id) AS first FROM message
                 WHERE area_tag = ? AND message_id > ? AND ${MAIL_RECEIVED} ${FOLDERS[t].filter}`
            )
            .get(MAIL_AREA, p, me);
        if (r && r.first) {
            limit = Math.min(limit, r.first - 1);
        }
    }
    return Number.isFinite(limit) ? limit : Math.max(...Object.values(pointers));
}

function clean(text) {
    return core('string_util.js').stripAllControlCodes(text || '');
}

//  the areas the user can read, in BBS order
function readableAreas(acs, user) {
    const area = core('message_area.js');
    const fakeClient = { acs };
    const forbidden = forbiddenAreas();
    const conferences = [];
    conferences.push({
        confTag: MAIL_CONF,
        conf: { name: 'Mail' },
        areas: foldersOf(user).map(areaTag => ({
            areaTag,
            area: { name: FOLDERS[areaTag].name, desc: FOLDERS[areaTag].desc },
        })),
    });
    for (const { confTag, conf } of area.getSortedAvailMessageConferences(
        fakeClient,
        {}
    )) {
        const areas = area
            .getSortedAvailMessageAreasByConfTag(confTag, { client: fakeClient })
            .filter(a => !forbidden.has(a.areaTag));
        if (areas.length > 0) {
            conferences.push({ confTag, conf, areas });
        }
    }
    return conferences;
}

//  cb(user, areaTag) only if the area exists and the user can read it
function withReadableArea(req, resp, areaTag, cb) {
    const area = core('message_area.js');
    if (MAIL_AREA === areaTag || folder(areaTag)) {
        //  private_mail for everyone (messages are filtered by user), a
        //  folder only for those who can see it
        return withUser(req, resp, user => {
            if (folder(areaTag) && !foldersOf(user).includes(areaTag)) {
                return sendError(resp, 404, 'Not Found', 'Area not found');
            }
            return cb(user, areaTag);
        });
    }
    const entry = area.getMessageAreaByTag(areaTag);
    if (!entry || forbiddenAreas().has(areaTag)) {
        return sendError(resp, 404, 'Not Found', 'Area not found');
    }
    withUser(req, resp, (user, acs) => {
        const conf = area.getMessageConferenceByTag(
            area.getMessageConfTagByAreaTag(areaTag)
        );
        if (!conf || !acs.hasMessageConfRead(conf) || !acs.hasMessageAreaRead(entry)) {
            //  as if it did not exist: do not reveal that it is there
            return sendError(resp, 404, 'Not Found', 'Area not found');
        }
        return cb(user, areaTag);
    });
}

function queryParams(req) {
    return new URL(req.url, 'http://localhost').searchParams;
}

function tagFromUrl(req) {
    const m = /\/areas\/([^/?#]+)/.exec(req.url);
    if (!m) {
        return null;
    }
    try {
        return decodeURIComponent(m[1]);
    } catch (e) {
        return null;
    }
}

function toInt(value, fallback) {
    const n = parseInt(value, 10);
    return Number.isSafeInteger(n) && n >= 0 ? n : fallback;
}

//  ── GET areas ───────────────────────────────────────────────────────────

//
//  getMessageAreaStats() gives the right count (the same as lampboard:
//  pointer and minimum scan date), but on 300,000 messages it costs about a
//  second during which the BBS does nothing else. So it is kept for one
//  minute per user; when something is read, handleRead() adjusts just the
//  area concerned. ?fresh=1 (the page's refresh button) recomputes it now.
//
const STATS_TTL_MS = 60 * 1000;
const statsCache = new Map(); //  userId -> { at, tags, stats }

function statsFor(user, tags, fresh, cb) {
    const key = tags.join('\n');
    const kept = statsCache.get(user.userId);
    if (!fresh && kept && kept.tags === key && Date.now() - kept.at < STATS_TTL_MS) {
        return cb(null, kept.stats);
    }
    core('message_area.js').getMessageAreaStats(user, tags, (err, stats) => {
        if (err) {
            return cb(err);
        }
        if (statsCache.size > 200) {
            statsCache.clear(); //  must not grow forever
        }
        statsCache.set(user.userId, { at: Date.now(), tags: key, stats });
        return cb(null, stats);
    });
}

function handleAreas(req, resp, log) {
    withUser(req, resp, (user, acs) => {
        const conferences = readableAreas(acs, user);
        const tags = [];
        conferences.forEach(c =>
            c.areas.forEach(a => {
                if (!folder(a.areaTag)) {
                    tags.push(a.areaTag);
                }
            })
        );
        const fresh = '1' === queryParams(req).get('fresh');

        statsFor(user, tags, fresh, (err, baseStats) => {
            if (err) {
                log.error({ err }, 'gg_web_reader: area statistics');
                return sendError(resp, 500, 'Internal Server Error');
            }
            //  the mail folders are cheap: counted every time
            const stats = Object.assign({}, baseStats);
            return folderPointers(user, (e2, pointers) => {
                if (e2) {
                    log.error({ err: e2 }, 'gg_web_reader: mail pointers');
                    return sendError(resp, 500, 'Internal Server Error');
                }
                try {
                    for (const t of foldersOf(user)) {
                        stats[t] = folderStats(user, t, pointers[t]);
                    }
                } catch (e3) {
                    log.error({ err: e3 }, 'gg_web_reader: mail counts');
                    return sendError(resp, 500, 'Internal Server Error');
                }
                return sendAreas(stats);
            });
        });

        function sendAreas(stats) {
            return sendJson(resp, 200, {
                user: {
                    userId: user.userId,
                    username: user.username,
                    //  the netmail sender name, only for those who can write it
                    netmailFrom: isSysop(user)
                        ? clean(senderName(user, NETMAIL))
                        : undefined,
                },
                conferences: conferences.map(c => ({
                    confTag: c.confTag,
                    name: clean(c.conf.name) || c.confTag,
                    areas: c.areas.map(a => {
                        const s = stats[a.areaTag] || {};
                        return {
                            areaTag: a.areaTag,
                            name: clean(a.area.name) || a.areaTag,
                            desc: clean(a.area.desc) || undefined,
                            total: s.total || 0,
                            newCount: s.newCount || 0,
                            lastPostId: s.lastPostId || 0,
                            lastPostTs: s.lastPostTs || null,
                            canPost: canPost(acs, user, a.areaTag) || undefined,
                        };
                    }),
                })),
            });
        }
    });
}

//  ── GET mail ────────────────────────────────────────────────────────────
//
//  Only the mail folders, with their counts: it is cheap (it does not go
//  through getMessageAreaStats), so a site can show new mail in a user
//  menu on every page.
//
function handleMail(req, resp, log) {
    withUser(req, resp, user => {
        folderPointers(user, (err, pointers) => {
            if (err) {
                log.error({ err }, 'gg_web_reader: mail pointers');
                return sendError(resp, 500, 'Internal Server Error');
            }
            let folders;
            try {
                folders = foldersOf(user).map(t => {
                    const c = folderStats(user, t, pointers[t]);
                    return {
                        areaTag: t,
                        name: FOLDERS[t].name,
                        desc: FOLDERS[t].desc,
                        total: c.total,
                        newCount: c.newCount,
                        lastPostTs: c.lastPostTs,
                    };
                });
            } catch (e) {
                log.error({ err: e }, 'gg_web_reader: mail counts');
                return sendError(resp, 500, 'Internal Server Error');
            }
            return sendJson(resp, 200, {
                user: {
                    userId: user.userId,
                    username: user.username,
                    sysop: isSysop(user) || undefined,
                },
                folders,
                newCount: folders.reduce((n, c) => n + c.newCount, 0),
            });
        });
    });
}

//
//  The date order of an echomail area, kept in memory: sorting in SQL cost
//  0.3-0.8 s per page on large areas (there is no index on the date
//  converted to UTC, and we do not touch ENiGMA's schema), time during which
//  the BBS is stalled. Here it is built once (same cost, only once) and on
//  each request the count and the highest id of the area are checked: if
//  only new messages arrived they are added; if some disappeared (pruning)
//  it is rebuilt. At most DATE_ORDERS_MAX areas, the least used ones drop
//  out. Mail does not come through here: it is small and filtered per user.
//
const UTC_DATE = "strftime('%Y-%m-%dT%H:%M:%f', modified_timestamp)";
const DATE_ORDERS_MAX = 20;
const dateOrders = new Map(); //  areaTag -> { n, max, keys: [{ d, id }] newest first }

function comesBefore(a, b) {
    //  true if a comes before b (more recent; on a tie, higher id)
    return a.d > b.d || (a.d === b.d && a.id > b.id);
}

function dateOrder(areaTag) {
    const db = messageDb();
    const st = db
        .prepare(
            'SELECT COUNT(*) AS n, MAX(message_id) AS max FROM message WHERE area_tag = ?'
        )
        .get(areaTag);
    const o = dateOrders.get(areaTag);
    if (o && o.n === st.n && o.max === st.max) {
        dateOrders.delete(areaTag);
        dateOrders.set(areaTag, o); //  at the end = recently used
        return o.keys;
    }
    const sort = v =>
        v.sort((a, b) => (comesBefore(a, b) ? -1 : comesBefore(b, a) ? 1 : 0));
    let keys = null;
    if (o && st.max > o.max) {
        const added = db
            .prepare(
                `SELECT message_id AS id, ${UTC_DATE} AS d FROM message
                 WHERE area_tag = ? AND message_id > ?`
            )
            .all(areaTag, o.max)
            .map(r => ({ id: r.id, d: r.d || '' }));
        if (o.n + added.length === st.n) {
            keys = sort(o.keys.concat(added));
        }
    }
    if (!keys) {
        keys = sort(
            db
                .prepare(
                    `SELECT message_id AS id, ${UTC_DATE} AS d FROM message WHERE area_tag = ?`
                )
                .all(areaTag)
                .map(r => ({ id: r.id, d: r.d || '' }))
        );
    }
    dateOrders.delete(areaTag);
    dateOrders.set(areaTag, { n: st.n, max: st.max || 0, keys });
    while (dateOrders.size > DATE_ORDERS_MAX) {
        dateOrders.delete(dateOrders.keys().next().value);
    }
    return keys;
}

//  the rows of a by-date page of an echomail area, plus one to know whether there is another
function datePage(areaTag, cursor, count) {
    const keys = dateOrder(areaTag);
    let start = 0;
    if (cursor) {
        //  the first one after the cursor (binary search)
        const c = { d: cursor.date, id: cursor.id };
        let low = 0;
        let high = keys.length;
        while (low < high) {
            const mid = (low + high) >> 1;
            if (
                comesBefore(keys[mid], c) ||
                (keys[mid].d === c.d && keys[mid].id === c.id)
            ) {
                low = mid + 1;
            } else {
                high = mid;
            }
        }
        start = low;
    }
    const slice = keys.slice(start, start + count);
    if (0 === slice.length) {
        return [];
    }
    const rows = messageDb()
        .prepare(
            `SELECT message_id, message_uuid, reply_to_message_id,
                    to_user_name, from_user_name, subject, modified_timestamp
             FROM message WHERE message_id IN (${slice.map(() => '?').join(',')})`
        )
        .all(...slice.map(k => k.id));
    const byId = new Map(rows.map(r => [r.message_id, r]));
    //  a message deleted in the meantime is missing: the next request rebuilds
    return slice
        .filter(k => byId.has(k.id))
        .map(k => Object.assign(byId.get(k.id), { data_utc: k.d }));
}

//  ── threads ────────────────────────────────────────────────
//
//  The conversation tree of an echomail area, kept in memory like the date
//  order: built once (one read of the area: id, what it replies to, date)
//  and then, if only new messages arrived, updated with those; if some
//  disappeared it is rebuilt. A conversation starts from a message that
//  replies to nothing, or to one that is not (or no longer) in the area.
//  Each conversation keeps its messages in discussion order (each reply
//  under the message it answers, replies in order of arrival) and its latest
//  activity, which they are sorted on.
//
//  Subject fallback: many replies do not say what they reply to
//  (QWK readers that do not send the number, the Mystic history, the first
//  DOVE packet without HEADERS.DAT) or quote a message that is not here. A
//  "Re: <subject>" without a parent then attaches to the most recent
//  conversation with the same subject, if it was active within
//  SUBJECT_DAYS days before it; it goes under that conversation's root. It
//  also applies without "Re:" if the message refers to a missing parent.
//
const TREES_MAX = 20;
const trees = new Map(); //  areaTag -> { n, max, nodes: Map, threads: [root], orphans }
const treesBuilding = new Map(); //  areaTag -> [cb] of those waiting for the same build
const TREE_CHUNK = 2000;
const SUBJECT_DAYS = 60;
//  true if the message refers to a parent that was not found (@REPLY QWK,
//  QWK number, FTN REPLY): it is a reply even without "Re:" in the subject
const PENDING_REF = `(reply_to_message_id = 0 AND EXISTS (SELECT 1 FROM message_meta x
    WHERE x.message_id = message.message_id
    AND x.meta_name IN ('@REPLY', 'REPLY', 'qwk_in_reply_to_num')
    AND x.meta_value NOT IN ('', '0')))`;
const RE_REPLY = /^\s*(?:re|aw|r)(?:\[\d+\]|\^\d+)?\s*:/i;

//  the subject without leading "Re:", lowercase and with spaces collapsed
function subjectKey(subject) {
    let s = String(subject || '');
    while (RE_REPLY.test(s)) {
        s = s.replace(RE_REPLY, '');
    }
    s = s.replace(/\s+/g, ' ').trim().toLowerCase();
    //  placeholders are not a subject: they link nothing ("nessun oggetto"
    //  is the Italian placeholder found in the message base)
    return /^[(<[]?(none|no subject|nessun oggetto)?[)>\]]?$/.test(s) ? '' : s;
}

//
//  Calls back (err, tree). The area is read in chunks of TREE_CHUNK
//  messages, leaving the BBS free between one chunk and the next: read in
//  one go, a large cold area (fsx_bot, 53,000 messages) stalled it for
//  3.6 s. Whoever asks for the same area meanwhile waits for the same read.
//
function areaTree(areaTag, cb) {
    let st;
    try {
        st = messageDb()
            .prepare(
                'SELECT COUNT(*) AS n, MAX(message_id) AS max FROM message WHERE area_tag = ?'
            )
            .get(areaTag);
    } catch (err) {
        return cb(err);
    }
    const ready = trees.get(areaTag);
    if (ready && ready.n === st.n && ready.max === st.max) {
        trees.delete(areaTag);
        trees.set(areaTag, ready);
        return cb(null, ready);
    }
    if (treesBuilding.has(areaTag)) {
        return treesBuilding.get(areaTag).push(cb);
    }
    treesBuilding.set(areaTag, [cb]);
    const finish = (err, t) => {
        const waiting = treesBuilding.get(areaTag) || [];
        treesBuilding.delete(areaTag);
        waiting.forEach(f => f(err, t));
    };

    //  only new messages: they are added; otherwise from scratch
    let a = ready && st.max > ready.max ? ready : null;
    const rows = [];
    const read = after => {
        let chunk;
        try {
            chunk = messageDb()
                .prepare(
                    `SELECT message_id AS id, reply_to_message_id AS p, ${UTC_DATE} AS d, subject AS s,
                            ${PENDING_REF} AS h
                     FROM message WHERE area_tag = ? AND message_id > ?
                     ORDER BY message_id LIMIT ${TREE_CHUNK}`
                )
                .all(areaTag, after);
        } catch (err) {
            return finish(err);
        }
        rows.push(...chunk);
        if (chunk.length === TREE_CHUNK) {
            return setImmediate(() => read(chunk[chunk.length - 1].id));
        }
        if (a && a.n + rows.length !== st.n) {
            //  some also disappeared (pruning): from scratch
            a = null;
            rows.length = 0;
            return setImmediate(() => read(0));
        }
        if (!a) {
            a = { n: 0, max: 0, nodes: new Map(), threads: [] };
        }
        try {
            addToTree(a, rows);
        } catch (err) {
            return finish(err);
        }
        a.n = st.n;
        a.max = st.max || 0;
        trees.delete(areaTag);
        trees.set(areaTag, a);
        while (trees.size > TREES_MAX) {
            trees.delete(trees.keys().next().value);
        }
        return finish(null, a);
    };
    read(a ? a.max : 0);
}

//  |rows| in id order. Each node keeps what it replies to (|rp|, as in the
//  database) and the effective parent (|p|, 0 if it is a root). A parent
//  that arrives after the reply (it happens with network delays) adopts it:
//  replies without a parent stay in |a.orphans|, by expected parent id.
//  |a.subjects| keeps, per subject key, the latest conversation with that
//  subject (root and date of its latest message): used by the fallback.
function addToTree(a, rows) {
    a.orphans = a.orphans || new Map();
    a.subjects = a.subjects || new Map();
    const touched = [];
    const attach = (n, parent) => {
        if (parent && parent.id !== n.id && !descends(a, parent, n)) {
            n.p = parent.id;
            parent.children.push(n.id);
            parent.children.sort((x, y) => x - y);
            return true;
        }
        return false;
    };
    for (const r of rows) {
        a.nodes.set(r.id, { id: r.id, rp: r.p || 0, p: 0, d: r.d || '', children: [] });
    }
    for (const r of rows) {
        const n = a.nodes.get(r.id);
        touched.push(n.id);
        if (n.rp && !attach(n, a.nodes.get(n.rp)) && !a.nodes.has(n.rp)) {
            if (!a.orphans.has(n.rp)) {
                a.orphans.set(n.rp, new Set());
            }
            a.orphans.get(n.rp).add(n.id);
        }
    }
    //  the subject fallback, in order of arrival
    const windowMs = SUBJECT_DAYS * 86400000;
    const dayAfter = new Date(Date.now() + 86400000).toISOString().slice(0, 23);
    for (const r of rows) {
        const n = a.nodes.get(r.id);
        const dn = n.d > dayAfter ? '' : n.d; //  dates in the future: they do not count
        const key = subjectKey(r.s);
        if (!key) {
            continue;
        }
        const conv = a.subjects.get(key);
        if (0 === n.p && 0 === n.rp && (r.h || RE_REPLY.test(r.s || '')) && conv) {
            const t = Date.parse(`${dn}Z`);
            const latest = Date.parse(`${conv.d}Z`);
            const near = !(t - latest > windowMs); //  unreadable dates: attach
            if (near && attach(n, a.nodes.get(conv.root))) {
                n.o = true; //  attached by subject
                if (dn > conv.d) {
                    conv.d = dn;
                }
                continue;
            }
        }
        //  the root of its conversation becomes the latest with this subject
        let root = n;
        let steps = 0;
        while (root.p && steps++ < 100000) {
            root = a.nodes.get(root.p);
        }
        if (!conv || conv.root === root.id || dn >= conv.d) {
            const same = conv && conv.root === root.id && conv.d > dn;
            a.subjects.set(key, { root: root.id, d: same ? conv.d : dn });
        }
    }
    //  the newcomers adopt the replies that were waiting for them
    for (const r of rows) {
        const waiting = a.orphans.get(r.id);
        if (!waiting) {
            continue;
        }
        a.orphans.delete(r.id);
        const parent = a.nodes.get(r.id);
        for (const id of waiting) {
            const n = a.nodes.get(id);
            if (n && 0 === n.p && attach(n, parent)) {
                touched.push(id);
            }
        }
    }
    //  the roots of the touched conversations
    const touchedRoots = new Set();
    for (const id of touched) {
        let n = a.nodes.get(id);
        let steps = 0;
        while (n.p && steps++ < 100000) {
            n = a.nodes.get(n.p);
        }
        touchedRoots.add(n.id);
    }
    const tomorrow = new Date(Date.now() + 86400000).toISOString().slice(0, 23);
    const threads = new Map(a.threads.map(f => [f.id, f]));
    for (const [id] of threads) {
        if (a.nodes.get(id).p) {
            threads.delete(id); //  adopted: now it is inside another conversation
        }
    }
    for (const id of touchedRoots) {
        const f = { id, last: { d: '', id: 0 }, ids: [], depth: [] };
        //  depth first, iterative: a thread can be long
        const stack = [[id, 0]];
        while (stack.length) {
            const [cur, depth] = stack.pop();
            const n = a.nodes.get(cur);
            f.ids.push(cur);
            f.depth.push(depth);
            //  a date in the future (wrong at the source: there are some from
            //  2071) would keep the conversation on top forever: it does not count
            const d = n.d > tomorrow ? '' : n.d;
            if (d > f.last.d || (d === f.last.d && n.id > f.last.id)) {
                f.last = { d, id: n.id };
            }
            for (let k = n.children.length - 1; k >= 0; k--) {
                stack.push([n.children[k], depth + 1]);
            }
        }
        threads.set(id, f);
    }
    a.threads = Array.from(threads.values()).sort((x, y) =>
        comesBefore(x.last, y.last) ? -1 : comesBefore(y.last, x.last) ? 1 : 0
    );
}

//  true if |n| is |parent| or one of its ancestors: attaching it would make a loop
function descends(a, parent, n) {
    let cur = parent;
    let steps = 0;
    while (cur && steps++ < 100000) {
        if (cur.id === n.id) {
            return true;
        }
        cur = cur.p ? a.nodes.get(cur.p) : null;
    }
    return false;
}

const DEFAULT_THREADS = 20;
const MAX_THREADS = 50;
const MESSAGES_PER_THREAD = 1000;

//  GET areas/<tag>/threads?limit=&before=<UTC date>|<id>
function handleThreads(req, resp, log) {
    const areaTag = tagFromUrl(req);
    if (!areaTag) {
        return sendError(resp, 400, 'Bad Request');
    }
    if (MAIL_AREA === areaTag || folder(areaTag)) {
        return sendError(resp, 400, 'Bad Request', 'No conversation view for mail');
    }
    withReadableArea(req, resp, areaTag, user => {
        const p = queryParams(req);
        const limit = Math.max(
            1,
            Math.min(toInt(p.get('limit'), DEFAULT_THREADS), MAX_THREADS)
        );
        let cursor = null;
        if (p.get('before')) {
            const c = /^([0-9T:.-]*)\|(\d+)$/.exec(p.get('before'));
            if (!c) {
                return sendError(resp, 400, 'Bad Request', 'Invalid cursor');
            }
            cursor = { d: c[1], id: Number(c[2]) };
        }
        areaTree(areaTag, (treeErr, a) => {
            if (treeErr) {
                log.error({ err: treeErr, areaTag }, 'gg_web_reader: threads');
                return sendError(resp, 500, 'Internal Server Error');
            }
            let page;
            let more;
            let rows;
            try {
                let start = 0;
                if (cursor) {
                    let low = 0;
                    let high = a.threads.length;
                    while (low < high) {
                        const mid = (low + high) >> 1;
                        const l = a.threads[mid].last;
                        if (
                            comesBefore(l, cursor) ||
                            (l.d === cursor.d && l.id === cursor.id)
                        ) {
                            low = mid + 1;
                        } else {
                            high = mid;
                        }
                    }
                    start = low;
                }
                page = a.threads.slice(start, start + limit);
                more = start + limit < a.threads.length;
                const ids = page.flatMap(f => f.ids.slice(0, MESSAGES_PER_THREAD));
                rows = new Map();
                for (let i = 0; i < ids.length; i += 500) {
                    const slice = ids.slice(i, i + 500);
                    messageDb()
                        .prepare(
                            `SELECT message_id, message_uuid, from_user_name, to_user_name, subject, modified_timestamp
                             FROM message WHERE message_id IN (${slice.map(() => '?').join(',')})`
                        )
                        .all(...slice)
                        .forEach(r => rows.set(r.message_id, r));
                }
            } catch (err) {
                log.error({ err, areaTag }, 'gg_web_reader: threads');
                return sendError(resp, 500, 'Internal Server Error');
            }
            const moment = require('moment');
            core('message_area.js').getEffectiveNewScanLastReadId(
                user,
                areaTag,
                (err, lastRead) => {
                    const lastReadId = err ? 0 : lastRead || 0;
                    const threads = page.map(f => {
                        const messages = [];
                        f.ids.slice(0, MESSAGES_PER_THREAD).forEach((id, i) => {
                            const r = rows.get(id);
                            if (!r) {
                                return; //  deleted in the meantime
                            }
                            messages.push({
                                messageId: id,
                                uuid: r.message_uuid,
                                from: clean(r.from_user_name),
                                to: clean(r.to_user_name),
                                subject: clean(r.subject),
                                timestamp: moment(r.modified_timestamp).toISOString(),
                                depth: f.depth[i],
                                bySubject: (a.nodes.get(id) || {}).o || undefined,
                            });
                        });
                        return {
                            count: f.ids.length,
                            newCount: f.ids.filter(id => id > lastReadId).length,
                            lastActivity: f.last.d ? `${f.last.d}Z` : undefined,
                            messages,
                            truncated: f.ids.length > MESSAGES_PER_THREAD || undefined,
                        };
                    });
                    const last = page[page.length - 1];
                    return sendJson(resp, 200, {
                        areaTag,
                        lastReadId,
                        data: threads,
                        next: more && last ? `${last.last.d}|${last.last.id}` : null,
                    });
                }
            );
        });
    });
}

//  ── GET areas/<tag>/messages ────────────────────────────────────────────

function handleList(req, resp, log) {
    const areaTag = tagFromUrl(req);
    if (!areaTag) {
        return sendError(resp, 400, 'Bad Request');
    }
    withReadableArea(req, resp, areaTag, user => {
        const sub = folder(areaTag);
        const mail = MAIL_AREA === areaTag || !!sub;
        //  the table is always private_mail's; the folder adds the filter
        const realArea = sub ? MAIL_AREA : areaTag;
        const filter = sub ? sub.filter : '';
        const p = queryParams(req);
        const limit = Math.max(
            1,
            Math.min(toInt(p.get('limit'), DEFAULT_LIMIT), MAX_LIMIT)
        );
        const before = toInt(p.get('before'), 0);
        //  ?after=<id>: the messages AFTER that id, oldest first. It is the
        //  "new only" view: read in order, the pointer moves forward one
        //  message at a time.
        const forward = p.has('after');
        const after = toInt(p.get('after'), 0);
        //
        //  ?order=date, only in the newest-first view: by date
        //  instead of by arrival. Dates come in different time zones, so the
        //  sort is on the date converted to UTC by SQLite; on a tie, by id.
        //  The page cursor ("before" and "next") becomes "<UTC date>|<id>".
        //  The read pointer stays on arrival order, as in ENiGMA. Echomail
        //  areas use the order kept in memory (dateOrder), mail a query of
        //  its own.
        //
        const byDate = !forward && 'date' === p.get('order');
        //
        //  ?after=<id>&order=date: the new ones, taken in order
        //  of arrival (the next |limit| after the pointer) but returned in
        //  date order. The pointer is a single number: whoever reads this way
        //  moves it in one go to |upTo|, the latest arrival of the group, once
        //  done with the group; all those up to there are in the group.
        //
        const newByDate = forward && 'date' === p.get('order');
        let dateCursor = null;
        if (byDate && p.get('before')) {
            const c = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3})\|(\d+)$/.exec(
                p.get('before')
            );
            if (!c) {
                return sendError(resp, 400, 'Bad Request', 'Invalid cursor');
            }
            dateCursor = { date: c[1], id: Number(c[2]) };
        }

        let rows;
        try {
            //  the index on area_tag carries message_id: no sorting needed
            const columns = `SELECT message_id, message_uuid, reply_to_message_id,
                            to_user_name, from_user_name, subject, modified_timestamp
                     FROM message`;
            const mine = mail ? [String(user.userId)] : [];
            rows =
                byDate && !mail
                    ? datePage(realArea, dateCursor, limit + 1)
                    : byDate
                      ? messageDb()
                            .prepare(
                                `SELECT message_id, message_uuid, reply_to_message_id,
                                  to_user_name, from_user_name, subject, modified_timestamp,
                                  ${UTC_DATE} AS data_utc
                           FROM message WHERE area_tag = ?
                           ${dateCursor ? `AND (${UTC_DATE} < ? OR (${UTC_DATE} = ? AND message_id < ?))` : ''}
                           ${mail ? `AND ${MY_MAIL}` : ''} ${filter}
                           ORDER BY data_utc DESC, message_id DESC LIMIT ?`
                            )
                            .all(
                                realArea,
                                ...(dateCursor
                                    ? [dateCursor.date, dateCursor.date, dateCursor.id]
                                    : []),
                                ...mine,
                                limit + 1
                            )
                      : forward
                        ? messageDb()
                              .prepare(
                                  `${columns} WHERE area_tag = ? AND message_id > ?
                           ${mail ? `AND ${MY_MAIL}` : ''} ${filter}
                           ORDER BY message_id ASC LIMIT ?`
                              )
                              .all(...[realArea, after].concat(mine), limit + 1)
                        : messageDb()
                              .prepare(
                                  `${columns} WHERE area_tag = ? AND (? = 0 OR message_id < ?)
                           ${mail ? `AND ${MY_MAIL}` : ''} ${filter}
                           ORDER BY message_id DESC LIMIT ?`
                              )
                              .all(...[realArea, before, before].concat(mine), limit + 1);
        } catch (err) {
            log.error({ err, areaTag }, 'gg_web_reader: message list');
            return sendError(resp, 500, 'Internal Server Error');
        }

        const more = rows.length > limit;
        if (more) {
            rows = rows.slice(0, limit);
        }
        const upTo = rows.length ? rows[rows.length - 1].message_id : null;
        if (newByDate) {
            const when = r => {
                const t = Date.parse(r.modified_timestamp);
                return Number.isNaN(t) ? 0 : t;
            };
            rows = rows
                .slice()
                .sort((x, y) => when(x) - when(y) || x.message_id - y.message_id);
        }
        //  in mail, those written by the reader are never "new"
        let sent = new Set();
        if (mail) {
            try {
                sent = sentBy(
                    user,
                    rows.map(r => r.message_id)
                );
            } catch (err) {
                log.error({ err }, 'gg_web_reader: sent mail');
            }
        }

        //  the "effective" pointer: the read one, raised to the user's minimum
        //  scan date. It is the same one that counts new messages.
        const pointer = cb =>
            sub
                ? folderPointer(user, areaTag, cb)
                : core('message_area.js').getEffectiveNewScanLastReadId(
                      user,
                      areaTag,
                      cb
                  );
        pointer((err, lastRead) => {
            return sendJson(resp, 200, {
                areaTag,
                lastReadId: err ? 0 : lastRead || 0,
                data: rows.map(r => ({
                    messageId: r.message_id,
                    uuid: r.message_uuid,
                    replyToMessageId: r.reply_to_message_id || undefined,
                    from: clean(r.from_user_name),
                    to: clean(r.to_user_name),
                    subject: clean(r.subject),
                    timestamp: r.modified_timestamp,
                    sent: sent.has(r.message_id) || undefined,
                })),
                //  the id to pass for the next page (as ?before= or as
                //  ?after=, depending on the direction); null when done
                next: newByDate
                    ? more
                        ? upTo
                        : null
                    : more && rows.length > 0
                      ? byDate
                          ? `${rows[rows.length - 1].data_utc}|${rows[rows.length - 1].message_id}`
                          : rows[rows.length - 1].message_id
                      : null,
                order: byDate || newByDate ? 'date' : 'arrival',
                //  new ones by date: the latest arrival of the group
                upTo: newByDate ? upTo || undefined : undefined,
            });
        });
    });
}

//  ── GET search ──────────────────────────────────────────────────────────
//
//  Search in ENiGMA's full-text index (message_fts, FTS4, kept
//  in step by the triggers of the message table): in an area, in a network
//  (conference) or in all areas the user can read. Mail is not included.
//  The searcher's text never reaches MATCH raw: it is split into words
//  (letters and digits), each in double quotes; "exact phrase", word*
//  (prefix, at least 3 letters), subject:word (subject only) and from:name
//  (author containing "name"). All words must be present. Results newest
//  arrival first; ?before=<id> for the next page.
//
//  GET search?q=<text>&scope=all|net:<conf>|area:<tag>[&subjectsOnly=1][&limit=][&before=]
//
const DEFAULT_SEARCH = 50;
const MAX_SEARCH = 100;
const MAX_TERMS = 12;
//  the worst case (an author who is not there, over the whole base) stalls
//  the BBS for about a second: at most MAX_SEARCHES per minute per user
const SEARCH_WINDOW_MS = 60 * 1000;
const MAX_SEARCHES = 30;
const searches = new Map(); //  userId -> [timestamps]
const HIGHLIGHT_START = '\uE000';
const HIGHLIGHT_END = '\uE001';

function wordsOf(text) {
    return String(text || '')
        .split(/[^\p{L}\p{N}]+/u)
        .filter(Boolean)
        .map(w => w.slice(0, 40));
}

//  { match, from } or { error }
function ftsQuery(q, subjectsOnly) {
    const terms = [];
    let from = null;
    const re = /(\w+):"([^"]*)"?|(\w+):(\S+)|"([^"]*)"?|(\S+)/g;
    let m;
    while ((m = re.exec(String(q || '').slice(0, 300))) !== null) {
        const key = (m[1] || m[3] || '').toLowerCase();
        const value = m[2] !== undefined ? m[2] : m[4];
        //  "da:" and "oggetto:" are the Italian aliases, still accepted
        if ('from' === key || 'da' === key) {
            from = value.trim().slice(0, 40) || null;
            continue;
        }
        let column = subjectsOnly ? 'subject:' : '';
        let text;
        let phrase = false;
        if ('subject' === key || 'oggetto' === key) {
            column = 'subject:';
            text = value;
            phrase = m[2] !== undefined;
        } else if (key) {
            text = m[0]; //  any other "a:b": ordinary words
        } else if (m[5] !== undefined) {
            text = m[5];
            phrase = true;
        } else {
            text = m[6];
        }
        const words = wordsOf(text);
        if (!words.length) {
            continue;
        }
        if (phrase && words.length > 1) {
            terms.push(`${column}"${words.join(' ')}"`);
            continue;
        }
        const prefix = !phrase && /\*$/.test(text) && words.length === 1;
        for (const w of words) {
            if (prefix && w.length >= 3) {
                terms.push(`${column}${w}*`);
            } else {
                terms.push(`${column}"${w}"`);
            }
        }
    }
    if (!terms.length) {
        //  the author only: fine, without the index
        return from && from.length >= 2
            ? { match: null, from }
            : { error: 'Nothing to search for' };
    }
    if (terms.length > MAX_TERMS) {
        return { error: `At most ${MAX_TERMS} words` };
    }
    return { match: terms.join(' '), from };
}

//  the piece of text around the words found, as [[text, found], ...]
function snippetParts(snippet) {
    const parts = [];
    const text = clean(String(snippet || ''))
        .replace(/^(…?)[\d;]*m/, '$1') //  an ANSI code cut in half by the snippet
        .replace(/\s+/g, ' ')
        .trim();
    let inside = false;
    for (const part of text.split(/([\uE000\uE001])/)) {
        if (HIGHLIGHT_START === part) {
            inside = true;
        } else if (HIGHLIGHT_END === part) {
            inside = false;
        } else if (part) {
            parts.push(inside ? [part, 1] : [part]);
        }
    }
    return parts;
}

function handleSearch(req, resp, log) {
    withUser(req, resp, (user, acs) => {
        const now = Date.now();
        const recent = (searches.get(user.userId) || []).filter(
            t => now - t < SEARCH_WINDOW_MS
        );
        if (recent.length >= MAX_SEARCHES) {
            return sendError(
                resp,
                429,
                'Too Many Requests',
                'Too many searches: wait a minute'
            );
        }
        recent.push(now);
        if (searches.size > 500) {
            searches.clear();
        }
        searches.set(user.userId, recent);
        const p = queryParams(req);
        const scope = p.get('scope') || 'all';
        const limit = Math.max(
            1,
            Math.min(toInt(p.get('limit'), DEFAULT_SEARCH), MAX_SEARCH)
        );
        const before = toInt(p.get('before'), 0);
        const query = ftsQuery(p.get('q'), '1' === p.get('subjectsOnly'));
        if (query.error) {
            return sendError(resp, 400, 'Bad Request', query.error);
        }

        //  the areas to search, only among those the user can read
        const conferences = readableAreas(acs, user).filter(c => MAIL_CONF !== c.confTag);
        let tags;
        const parts = /^(net|area):(.+)$/.exec(scope);
        const [kind, value] = parts ? [parts[1], parts[2]] : [scope, null];
        if ('all' === kind) {
            tags = conferences.flatMap(c => c.areas.map(a => a.areaTag));
        } else if ('net' === kind) {
            const c = conferences.find(x => x.confTag === value);
            tags = c ? c.areas.map(a => a.areaTag) : null;
        } else if ('area' === kind) {
            tags = conferences.some(c => c.areas.some(a => a.areaTag === value))
                ? [value]
                : null;
        } else {
            return sendError(resp, 400, 'Bad Request', 'Invalid scope');
        }
        if (!tags) {
            return sendError(resp, 404, 'Not Found', 'Area not found');
        }
        if (!tags.length) {
            return sendJson(resp, 200, { data: [], next: null });
        }
        const names = new Map();
        conferences.forEach(c =>
            c.areas.forEach(a =>
                names.set(a.areaTag, {
                    area: clean(a.area.name) || a.areaTag,
                    conf: clean(c.conf.name) || c.confTag,
                })
            )
        );

        const t0 = Date.now();
        let rows;
        const snippets = new Map();
        try {
            const fromLike = query.from
                ? `%${query.from.replace(/[\\%_]/g, c => `\\${c}`)}%`
                : null;
            rows = messageDb()
                .prepare(
                    `SELECT message_id, message_uuid, area_tag, from_user_name, to_user_name,
                            subject, modified_timestamp
                     FROM message
                     WHERE ${query.match ? 'message_id IN (SELECT docid FROM message_fts WHERE message_fts MATCH ?)' : '1'}
                     AND area_tag IN (${tags.map(() => '?').join(',')})
                     AND (? = 0 OR message_id < ?)
                     ${fromLike ? "AND from_user_name LIKE ? ESCAPE '\\'" : ''}
                     ORDER BY message_id DESC LIMIT ?`
                )
                .all(
                    ...(query.match ? [query.match] : []),
                    ...tags,
                    before,
                    before,
                    ...(fromLike ? [fromLike] : []),
                    limit + 1
                );
            const ids = rows.slice(0, limit).map(r => r.message_id);
            if (ids.length && query.match) {
                messageDb()
                    .prepare(
                        `SELECT docid AS id,
                                snippet(message_fts, char(57344), char(57345), '…', 1, 24) AS e
                         FROM message_fts WHERE message_fts MATCH ?
                         AND docid IN (${ids.map(() => '?').join(',')})`
                    )
                    .all(query.match, ...ids)
                    .forEach(r => snippets.set(r.id, r.e));
            }
        } catch (err) {
            //  a malformed MATCH should never get here (the text is cleaned up)
            log.error({ err: err.message, scope }, 'gg_web_reader: search');
            return sendError(resp, 400, 'Bad Request', 'This search cannot be run');
        }
        const ms = Date.now() - t0;
        if (ms > 1000) {
            log.warn({ ms, scope, areas: tags.length }, 'gg_web_reader: slow search');
        }
        const more = rows.length > limit;
        if (more) {
            rows = rows.slice(0, limit);
        }
        return sendJson(resp, 200, {
            data: rows.map(r => ({
                messageId: r.message_id,
                uuid: r.message_uuid,
                areaTag: r.area_tag,
                areaName: (names.get(r.area_tag) || {}).area,
                confName: (names.get(r.area_tag) || {}).conf,
                from: clean(r.from_user_name),
                to: clean(r.to_user_name),
                subject: clean(r.subject),
                timestamp: r.modified_timestamp,
                snippet: snippetParts(snippets.get(r.message_id)),
            })),
            next: more && rows.length ? rows[rows.length - 1].message_id : null,
        });
    });
}
exports._ftsQuery = ftsQuery; //  for tests

//  ── GET messages/<uuid> ─────────────────────────────────────────────────

function handleMessage(req, resp) {
    const m = /\/messages\/([0-9a-f-]{36})(?:[?#]|$)/.exec(req.url);
    if (!m) {
        return sendError(resp, 400, 'Bad Request');
    }
    const Message = core('message.js');
    const msg = new Message();
    msg.load({ uuid: m[1] }, err => {
        if (err || !msg.areaTag) {
            return sendError(resp, 404, 'Not Found', 'Message not found');
        }
        withReadableArea(req, resp, msg.areaTag, user => {
            const system = (msg.meta && msg.meta.System) || {};
            if (MAIL_AREA === msg.areaTag) {
                const me = String(user.userId);
                const values = k =>
                    [].concat(system[k] === undefined ? [] : system[k]).map(String);
                if (
                    (!values('local_to_user_id').includes(me) &&
                        !values('local_from_user_id').includes(me)) ||
                    (isNetmail(msg) && !isSysop(user))
                ) {
                    //  someone else's mail: as if it did not exist
                    return sendError(resp, 404, 'Not Found', 'Message not found');
                }
            }
            const moment = require('moment');
            const thread = conversation(msg, user);
            return sendJson(resp, 200, {
                messageId: msg.messageId,
                uuid: msg.messageUuid,
                areaTag: msg.areaTag,
                replyToMessageId: msg.replyToMsgId || undefined,
                from: clean(msg.fromUserName),
                to: clean(msg.toUserName),
                subject: clean(msg.subject),
                timestamp: moment(msg.modTimestamp).toISOString(),
                //  the network address of the sender, if any (FTN: z:n/n.p)
                fromAddress: asString(system.remote_from_user),
                toAddress: asString(system.remote_to_user),
                body: clean(msg.message),
                //  only for messages with ANSI sequences: the page draws them
                //  with its own 80-column emulator
                bodyAnsi: rawAnsi(msg.message),
                //  the message it replies to and the replies, in the same area
                inReplyTo: thread.parent,
                replies: thread.replies,
                moreReplies: thread.more || undefined,
            });
        });
    });
}

//
//  The conversation around |msg|: the message it replies to
//  and those replying to it, only in its own area (another area might not be
//  readable by the reader) and, in mail, only the reader's own. Replies in
//  order of arrival, at most MAX_REPLIES.
//  ~50 ms on an area of 43,000 messages: no extra index on ENiGMA's table.
//
const MAX_REPLIES = 50;

function conversation(msg, user) {
    const out = { parent: undefined, replies: [], more: false };
    try {
        const mail = MAIL_AREA === msg.areaTag;
        const mine = mail ? [String(user.userId)] : [];
        const columns = `SELECT message_uuid, from_user_name, subject, modified_timestamp FROM message`;
        const summary = r => ({
            uuid: r.message_uuid,
            from: clean(r.from_user_name),
            subject: clean(r.subject),
            timestamp: require('moment')(r.modified_timestamp).toISOString(),
        });
        if (msg.replyToMsgId) {
            const r = messageDb()
                .prepare(
                    `${columns} WHERE message_id = ? AND area_tag = ? ${mail ? `AND ${MY_MAIL}` : ''}`
                )
                .get(msg.replyToMsgId, msg.areaTag, ...mine);
            if (r) {
                out.parent = summary(r);
            }
        }
        const children = messageDb()
            .prepare(
                `${columns} WHERE area_tag = ? AND reply_to_message_id = ? AND message_id <> ?
                 ${mail ? `AND ${MY_MAIL}` : ''} ORDER BY message_id LIMIT ?`
            )
            .all(msg.areaTag, msg.messageId, msg.messageId, ...mine, MAX_REPLIES + 1);
        out.more = children.length > MAX_REPLIES;
        out.replies = children.slice(0, MAX_REPLIES).map(summary);
    } catch (e) {
        //  without the conversation the message can still be read
    }
    return out;
}

//
//  The body with CSI sequences (colours and cursor) and nothing else: the
//  SAUCE tail, other ESC sequences and control characters other than tab,
//  newline and ESC are removed. The page interprets it and writes only text
//  into the DOM, so there is no way to sneak markup through.
//
const MAX_ANSI = 512 * 1024;

function rawAnsi(text) {
    if ('string' !== typeof text || text.indexOf('\x1b[') < 0) {
        return undefined;
    }
    let t = text;
    const sauce = t.indexOf('SAUCE00');
    if (sauce >= 0) {
        const eof = t.lastIndexOf('\x1a', sauce);
        t = t.slice(0, eof >= 0 ? eof : sauce);
    }
    t = t
        .replace(/\x1b(?!\[)[\s\S]?/g, '')
        .replace(/[\x00-\x08\x0b\x0c\x0e-\x1a\x1c-\x1f\x7f]/g, '');
    return t.length > MAX_ANSI ? t.slice(0, MAX_ANSI) : t;
}

function asString(v) {
    if (Array.isArray(v)) {
        v = v[0];
    }
    return 'string' === typeof v && v.length > 0 ? clean(v) : undefined;
}

//  ── POST areas/<tag>/read ───────────────────────────────────────────────

function handleRead(req, resp, log) {
    const areaTag = tagFromUrl(req);
    if (!areaTag) {
        return sendError(resp, 400, 'Bad Request');
    }
    //  access first, then the body: without a token nothing is read
    withReadableArea(req, resp, areaTag, user => {
        core('rest/util.js').parseJsonBody(
            req,
            (err, body) => {
                const id = err ? NaN : Number(body && body.messageId);
                if (!Number.isSafeInteger(id) || id <= 0) {
                    return sendError(resp, 400, 'Bad Request', 'messageId is required');
                }
                if (folder(areaTag)) {
                    return markInFolder(user, areaTag, id, resp, log);
                }

                let exists;
                try {
                    exists =
                        MAIL_AREA === areaTag
                            ? messageDb()
                                  .prepare(
                                      `SELECT 1 FROM message WHERE message_id = ? AND area_tag = ? AND ${MY_MAIL}`
                                  )
                                  .get(id, areaTag, String(user.userId))
                            : messageDb()
                                  .prepare(
                                      'SELECT 1 FROM message WHERE message_id = ? AND area_tag = ?'
                                  )
                                  .get(id, areaTag);
                } catch (e) {
                    log.error({ err: e, areaTag }, 'gg_web_reader: message check');
                    return sendError(resp, 500, 'Internal Server Error');
                }
                if (!exists) {
                    return sendError(resp, 404, 'Not Found', 'Message not found in area');
                }

                const area = core('message_area.js');
                //  forward only (allowOlder stays false), as from the BBS
                area.updateMessageAreaLastReadId(user.userId, areaTag, id, e => {
                    if (e) {
                        log.error({ err: e, areaTag }, 'gg_web_reader: read pointer');
                        return sendError(resp, 500, 'Internal Server Error');
                    }
                    area.getEffectiveNewScanLastReadId(user, areaTag, (e2, latest) => {
                        const lastReadId = e2 ? id : latest || 0;
                        let newCount = null;
                        try {
                            //  mail counts only what was received, like
                            //  getMessageAreaStats()
                            newCount =
                                MAIL_AREA === areaTag
                                    ? messageDb()
                                          .prepare(
                                              `SELECT COUNT(*) AS n FROM message WHERE area_tag = ? AND message_id > ? AND ${MAIL_RECEIVED}`
                                          )
                                          .get(areaTag, lastReadId, String(user.userId)).n
                                    : messageDb()
                                          .prepare(
                                              'SELECT COUNT(*) AS n FROM message WHERE area_tag = ? AND message_id > ?'
                                          )
                                          .get(areaTag, lastReadId).n;
                        } catch (e3) {
                            newCount = null; //  the page keeps the count it has
                        }
                        const kept = statsCache.get(user.userId);
                        if (null !== newCount && kept && kept.stats[areaTag]) {
                            kept.stats[areaTag].newCount = newCount;
                        }
                        return sendJson(resp, 200, {
                            areaTag,
                            lastReadId,
                            newCount: null === newCount ? undefined : newCount,
                        });
                    });
                });
            },
            1024
        );
    });
}

//
//  A mail folder: moves its pointer (forward only), then the real
//  private_mail one as far as possible (see commonPointer).
//
function markInFolder(user, tag, id, resp, log) {
    const me = String(user.userId);
    let exists;
    try {
        exists = messageDb()
            .prepare(
                `SELECT 1 FROM message WHERE message_id = ? AND area_tag = ?
                 AND ${MY_MAIL} ${FOLDERS[tag].filter}`
            )
            .get(id, MAIL_AREA, me);
    } catch (e) {
        log.error({ err: e, areaTag: tag }, 'gg_web_reader: message check');
        return sendError(resp, 500, 'Internal Server Error');
    }
    if (!exists) {
        return sendError(resp, 404, 'Not Found', 'Message not found in area');
    }
    const area = core('message_area.js');
    const failed = e => {
        log.error({ err: e, areaTag: tag }, 'gg_web_reader: mail pointer');
        return sendError(resp, 500, 'Internal Server Error');
    };
    area.updateMessageAreaLastReadId(user.userId, FOLDERS[tag].pointerTag, id, e => {
        if (e) {
            return failed(e);
        }
        folderPointers(user, (e2, pointers) => {
            if (e2) {
                return failed(e2);
            }
            let common;
            let counts;
            try {
                common = commonPointer(user, pointers);
                counts = folderStats(user, tag, pointers[tag]);
            } catch (e3) {
                return failed(e3);
            }
            area.updateMessageAreaLastReadId(user.userId, MAIL_AREA, common, e4 => {
                if (e4) {
                    return failed(e4);
                }
                return sendJson(resp, 200, {
                    areaTag: tag,
                    lastReadId: pointers[tag],
                    newCount: counts.newCount,
                });
            });
        });
    });
}

//  ── posting ─────────────────────────────────────────────────
//
//  A new message or a reply in an echomail area, saved the way the BBS
//  full-screen editor does it (core/msg_area_post_fse.js): same sender name
//  (the area's realNames), same persistMessage (which registers the message
//  for export: MSGID, tear line and origin are added by the tosser), same
//  statistics and UserPostMessage event (achievements). The ACS are the
//  BBS ones: one can post where one could post from a terminal. Netmail and
//  local mail have their own rules (see "netmail from the web").
//
//  An echomail message goes out to a network and cannot be withdrawn: the
//  page shows a preview before sending, and here there is a per-user cap on
//  messages and a check against double posting.
//
const MAX_SUBJECT = 71; //  FTN: 72 bytes with the trailing zero
const MAX_TO = 35; //  FTN: 36 bytes with the trailing zero
const MAX_BODY = 64 * 1024;
const QUOTE_COLUMNS = 78;
const POST_WINDOW_MS = 60 * 60 * 1000;
const MAX_POSTS = 20; //  per user in the window
const DOUBLE_POST_MS = 2 * 60 * 1000;
const posts = new Map(); //  userId -> [{ at, fingerprint }]

//  tests replace it: no real writes
exports._persist = (msg, cb) => core('message_area.js').persistMessage(msg, cb);

//  can one post in the echomail area? (folders and mail: see canPost)
function areaWritable(acs, areaTag) {
    if (MAIL_AREA === areaTag || folder(areaTag) || forbiddenAreas().has(areaTag)) {
        return false;
    }
    const area = core('message_area.js');
    const entry = area.getMessageAreaByTag(areaTag);
    const conf =
        entry && area.getMessageConferenceByTag(area.getMessageConfTagByAreaTag(areaTag));
    return !!(
        conf &&
        acs.hasMessageConfRead(conf) &&
        acs.hasMessageAreaRead(entry) &&
        acs.hasMessageConfWrite(conf) &&
        acs.hasMessageAreaWrite(entry)
    );
}

//  text from the browser: uniform newlines, no control characters (ESC
//  included: no ANSI is written from the web), tabs kept
function cleanText(v) {
    return String(v)
        .replace(/\r\n?/g, '\n')
        .replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '');
}

function cleanLine(v) {
    return cleanText(v)
        .replace(/[\n\t]+/g, ' ')
        .trim();
}

//  the name the BBS would put as sender (like the editor)
//  Netmail goes out with the real name (in FidoNet
//  one signs with one's own name), cut to the FTN limit; without a real
//  name, the user name.
function senderName(user, areaTag) {
    if (NETMAIL === areaTag) {
        return String(user.realName(true) || user.username).slice(0, MAX_TO);
    }
    const entry = core('message_area.js').getMessageAreaByTag(areaTag);
    return entry && entry.realNames ? user.realName(true) : user.username;
}

//  ── netmail from the web ────────────────────────────────────
//
//  Sysop only, in the Netmail folder. The message is what the BBS editor
//  makes with "Name@zone:net/node": private_mail, local sender,
//  setExternalAddressedToInfo() (remote_to_user + external_flavor ftn), and
//  ftn_bso exports it right away towards the zone hub. The route is asked
//  of ftn_bso itself (getNetMailRouteInfoFromAddress, on an instance of our
//  own that is never started: it only reads the configuration), so the
//  reader refuses exactly what the export would refuse. The nodelist
//  (gg_nodelist) gives suggestions and warnings, which do not block: a point
//  or a new node may not be listed yet.
//
const RE_ADDRESS = /^(\d{1,5}):(\d{1,5})\/(\d{1,5})(?:\.(\d{1,5}))?$/;

function canPost(acs, user, areaTag) {
    if (NETMAIL === areaTag) {
        return isSysop(user);
    }
    if (LOCAL_MAIL === areaTag) {
        //  the write ACS of private_mail, as from the BBS
        const entry = core('message_area.js').getMessageAreaByTag(MAIL_AREA);
        return !entry || acs.hasMessageAreaWrite(entry);
    }
    return areaWritable(acs, areaTag);
}

//  the mail between users of |orig| for a reply: the other user of the BBS
function otherUser(orig, user) {
    if (isNetmail(orig)) {
        return null;
    }
    const s = (orig.meta && orig.meta.System) || {};
    const values = k => [].concat(s[k] === undefined ? [] : s[k]).map(String);
    const me = String(user.userId);
    if (values('local_to_user_id').includes(me)) {
        return {
            to: orig.fromUserName,
            toUserId: Number(values('local_from_user_id')[0]) || 0,
        };
    }
    if (values('local_from_user_id').includes(me)) {
        return {
            to: orig.toUserName,
            toUserId: Number(values('local_to_user_id')[0]) || 0,
        };
    }
    return null;
}

//  the core Address for a full "zone:net/node[.point]", or null
function ftnAddress(text) {
    const t = String(text || '').trim();
    if (!RE_ADDRESS.test(t)) {
        return null;
    }
    const Address = core('ftn_address.js');
    const a = Address.fromString(t);
    return Address.isValidAddress(a) ? a : null;
}

function nodelist() {
    try {
        return require('../gg_nodelist/gg_nodelist.js');
    } catch (e) {
        return null;
    }
}

//  cb({ ok, via, network, networkName, from, reason }): where it would go and from which address
function netmailRoute(address, cb) {
    let ftn;
    try {
        ftn = new (core('scanner_tossers/ftn_bso.js').getModule)();
    } catch (e) {
        return cb({ ok: false, reason: 'FTN mail is not available' });
    }
    ftn.getNetMailRouteInfoFromAddress(address, (err, r) => {
        if (err) {
            return cb({
                ok: false,
                reason: `No route for zone ${address.zone}: the export would fail`,
            });
        }
        const network = ftn.getNetworkConfig(r.networkName) || {};
        const nl = nodelist();
        return cb({
            ok: true,
            via: r.routeAddress.toString('4D'),
            network: r.networkName,
            networkName: nl ? nl.getNetworkName(r.networkName) : r.networkName,
            from: network.localAddress || null,
        });
    });
}

function nodeEntry(n) {
    const nl = nodelist();
    return {
        address: n.address,
        network: n.network,
        networkName: nl ? nl.getNetworkName(n.network) : n.network,
        kind: n.kind || null,
        name: clean(n.name) || null,
        sysop: clean(n.sysop) || null,
        location: clean(n.location) || null,
    };
}

//  { address, node, route, warnings[] } for the address, or null if it is not an address
function checkAddress(text, cb) {
    const a = ftnAddress(text);
    if (!a) {
        return cb(null);
    }
    const address = a.toString('4D');
    const nl = nodelist();
    let node = null;
    try {
        node = nl ? nl.findNode(address) : null;
    } catch (e) {
        node = null;
    }
    netmailRoute(a, route => {
        const warnings = [];
        if (!nl) {
            warnings.push(
                'The nodelist is not available: the address cannot be checked.'
            );
        } else if (!node) {
            warnings.push(
                a.point
                    ? 'This point is not in the pointlists: check the address.'
                    : 'This node is not in the nodelist: check the address (new nodes may not be listed yet).'
            );
        } else if (['Down', 'Hold'].includes(node.kind)) {
            warnings.push(
                'Down' === node.kind
                    ? 'The nodelist lists this node as Down: it is not operational, mail may never be delivered.'
                    : 'The nodelist lists this node as Hold: mail for it is held at its hub for now.'
            );
        } else if (['Zone', 'Region', 'Host'].includes(node.kind)) {
            warnings.push(`This is a ${node.kind} coordinator address, not a BBS.`);
        }
        if (route.ok && route.from && address === route.from) {
            warnings.push('This is the address of this BBS.');
        }
        return cb({ address, node: node ? nodeEntry(node) : null, route, warnings });
    });
}

//  ── GET nodes?q=…  and  GET nodes/check?address=… (sysop only) ──────────
function handleNodes(req, resp, log) {
    withUser(req, resp, user => {
        if (!isSysop(user)) {
            return sendError(resp, 404, 'Not Found');
        }
        const p = queryParams(req);
        if (/\/nodes\/check(?:[?#]|$)/.test(req.url)) {
            return checkAddress(p.get('address'), result => {
                if (!result) {
                    return sendError(
                        resp,
                        400,
                        'Bad Request',
                        'Write a full address: zone:net/node or zone:net/node.point'
                    );
                }
                return sendJson(resp, 200, result);
            });
        }
        const q = cleanLine(p.get('q') || '').slice(0, 60);
        const nl = nodelist();
        if (q.length < 2 || !nl) {
            return sendJson(resp, 200, { nodes: [] });
        }
        try {
            const nodes = nl.searchNodes(q, { nodesOnly: true, limit: 15 });
            return sendJson(resp, 200, { nodes: nodes.map(nodeEntry) });
        } catch (e) {
            log.error({ err: e }, 'gg_web_reader: nodelist search');
            return sendError(resp, 500, 'Internal Server Error');
        }
    });
}

//  the netmail of |orig| for a reply: name and address of the other end
function otherEnd(orig, user) {
    const s = (orig.meta && orig.meta.System) || {};
    const one = v => (Array.isArray(v) ? v[0] : v);
    const me = String(user.userId);
    const received = []
        .concat(s.local_to_user_id === undefined ? [] : s.local_to_user_id)
        .map(String)
        .includes(me);
    const sent = []
        .concat(s.local_from_user_id === undefined ? [] : s.local_from_user_id)
        .map(String)
        .includes(me);
    if (received && s.remote_from_user) {
        return { to: orig.fromUserName, toAddress: String(one(s.remote_from_user)) };
    }
    if (sent && s.remote_to_user) {
        return { to: orig.toUserName, toAddress: String(one(s.remote_to_user)) };
    }
    return null;
}

//  cb(err, msg) the message being replied to
function loadOriginal(uuid, cb) {
    const Message = core('message.js');
    const msg = new Message();
    msg.load({ uuid }, err =>
        err || !msg.areaTag ? cb(err || new Error('not found')) : cb(null, msg)
    );
}

//  ── GET messages/<uuid>/reply ───────────────────────────────────────────
//
//  A reply draft: recipient (the author), subject with "RE: " only once,
//  and the quote made by the core (Message.getQuoteLines, the same as the
//  editor: initials, rewrapped text, nested quotes) headed by the line
//  "On ... said...". An ANSI message is quoted as text.
//
function handleReply(req, resp, log) {
    const m = /\/messages\/([0-9a-f-]{36})\/reply(?:[?#]|$)/.exec(req.url);
    if (!m) {
        return sendError(resp, 400, 'Bad Request');
    }
    loadOriginal(m[1], (err, orig) => {
        if (err) {
            return sendError(resp, 404, 'Not Found', 'Message not found');
        }
        withReadableArea(req, resp, orig.areaTag, (user, readArea) => {
            const acs = new (core('acs.js'))({ user });
            let areaTag = readArea;
            let peer = null;
            if (MAIL_AREA === readArea) {
                //  netmail: only the sysop, to their own; mail between users: everyone
                if (isNetmail(orig)) {
                    peer = isSysop(user) ? otherEnd(orig, user) : null;
                    areaTag = NETMAIL;
                } else {
                    peer = otherUser(orig, user);
                    areaTag = LOCAL_MAIL;
                }
                if (!peer || !canPost(acs, user, areaTag)) {
                    return sendError(
                        resp,
                        403,
                        'Forbidden',
                        'You cannot reply to this message'
                    );
                }
            } else if (!areaWritable(acs, areaTag)) {
                return sendError(resp, 403, 'Forbidden', 'You cannot post in this area');
            }
            const text = clean(orig.message);
            orig.message = text; //  in-memory copy: the quote is plain text
            orig.getQuoteLines(
                {
                    termWidth: 80,
                    termHeight: 25,
                    cols: QUOTE_COLUMNS,
                    isAnsi: false,
                },
                (e2, lines) => {
                    if (e2) {
                        log.error({ err: e2 }, 'gg_web_reader: quote');
                        return sendError(resp, 500, 'Internal Server Error');
                    }
                    const moment = require('moment');
                    const Config = core('config.js').get;
                    const format =
                        (Config().theme &&
                            Config().theme.dateTimeFormat &&
                            Config().theme.dateTimeFormat.short) ||
                        'MM/DD/YYYY h:mm a';
                    const head = core('string_format.js')(
                        'On {dateTime} {userName} said...',
                        {
                            dateTime: moment(orig.modTimestamp).format(format),
                            userName: orig.fromUserName,
                        }
                    );
                    let subject = String(orig.subject || '').replace(
                        /^\[ANSI\] (?=[Rr][Ee]:\s+)/,
                        ''
                    );
                    if (!/^RE:\s+/i.test(subject)) {
                        subject = `RE: ${subject}`;
                    }
                    return sendJson(resp, 200, {
                        areaTag,
                        replyTo: orig.messageUuid,
                        to: clean(peer ? peer.to : orig.fromUserName).slice(0, MAX_TO),
                        toAddress: peer ? peer.toAddress : undefined,
                        subject: clean(subject).slice(0, MAX_SUBJECT),
                        quote: [clean(head), '']
                            .concat(lines.map(r => clean(r)))
                            .join('\n'),
                        from: clean(senderName(user, areaTag)),
                    });
                }
            );
        });
    });
}

//  ── POST areas/<tag>/messages ───────────────────────────────────────────
//
//  { to, subject, body, replyTo } -> 201 { uuid, messageId, areaTag }
//
function handlePost(req, resp, log) {
    const areaTag = tagFromUrl(req);
    if (!areaTag) {
        return sendError(resp, 400, 'Bad Request');
    }
    withReadableArea(req, resp, areaTag, user => {
        const acs = new (core('acs.js'))({ user });
        const netmail = NETMAIL === areaTag;
        const local = LOCAL_MAIL === areaTag;
        if (!canPost(acs, user, areaTag)) {
            return sendError(resp, 403, 'Forbidden', 'You cannot post in this area');
        }
        //  mail lives in private_mail; the folder is only the filter
        const realArea = netmail || local ? MAIL_AREA : areaTag;
        core('rest/util.js').parseJsonBody(
            req,
            (err, body) => {
                if (err || !body || 'object' !== typeof body) {
                    return sendError(resp, 400, 'Bad Request', 'Invalid JSON body');
                }
                let to = cleanLine(body.to || (netmail || local ? '' : 'All'));
                const address = netmail ? ftnAddress(body.toAddress) : null;
                if (netmail && !address) {
                    return sendError(
                        resp,
                        400,
                        'Bad Request',
                        'Write a full address: zone:net/node or zone:net/node.point'
                    );
                }
                const subject = cleanLine(body.subject || '');
                const text = cleanText(body.body || '').replace(/\s+$/, '');
                if (!to || to.length > MAX_TO) {
                    return sendError(
                        resp,
                        400,
                        'Bad Request',
                        `"To" must be 1-${MAX_TO} characters`
                    );
                }
                if (!subject || subject.length > MAX_SUBJECT) {
                    return sendError(
                        resp,
                        400,
                        'Bad Request',
                        `The subject must be 1-${MAX_SUBJECT} characters`
                    );
                }
                if (!text.trim()) {
                    return sendError(resp, 400, 'Bad Request', 'The message is empty');
                }
                if (Buffer.byteLength(text) > MAX_BODY) {
                    return sendError(
                        resp,
                        400,
                        'Bad Request',
                        'The message is too long (64 KB at most)'
                    );
                }

                //  per-user cap and double posting (the same text just sent)
                const now = Date.now();
                const fingerprint = require('crypto')
                    .createHash('sha256')
                    .update(
                        `${areaTag}\n${to}\n${address ? address.toString('4D') : ''}\n${subject}\n${text}`
                    )
                    .digest('hex');
                const theirs = (posts.get(user.userId) || []).filter(
                    i => now - i.at < POST_WINDOW_MS
                );
                if (
                    theirs.some(
                        i => i.fingerprint === fingerprint && now - i.at < DOUBLE_POST_MS
                    )
                ) {
                    return sendError(
                        resp,
                        409,
                        'Conflict',
                        'This message was just posted'
                    );
                }
                if (theirs.length >= MAX_POSTS) {
                    return sendError(
                        resp,
                        429,
                        'Too Many Requests',
                        'Too many messages in the last hour: try again later'
                    );
                }

                const proceed = (replyToId, recipientId) => {
                    const Message = core('message.js');
                    const moment = require('moment');
                    const msg = new Message({
                        areaTag: realArea,
                        toUserName: to,
                        fromUserName: senderName(user, areaTag),
                        subject,
                        message: text.replace(/\n/g, '\r\n'),
                        modTimestamp: moment(),
                    });
                    msg.setLocalFromUserId(user.userId);
                    if (replyToId) {
                        msg.replyToMsgId = replyToId;
                    }
                    //  like the editor: for areas that always export, the
                    //  local recipient if there is one, otherwise the area's
                    //  address flavor
                    const entry = netmail
                        ? null
                        : core('message_area.js').getMessageAreaByTag(areaTag);
                    if (recipientId) {
                        //  mail between users: the local recipient, like the editor
                        msg.setLocalToUserId(recipientId);
                    }
                    if (netmail) {
                        //  like the editor with "Name@address": remote_to_user,
                        //  external_flavor ftn and the name without the address
                        core('mail_util.js').setExternalAddressedToInfo(
                            { flavor: 'ftn', name: to, remote: address.toString('4D') },
                            msg
                        );
                    }
                    const save = () => {
                        //  recorded before writing: two quick clicks do not get through
                        theirs.push({ at: now, fingerprint });
                        posts.set(user.userId, theirs);
                        if (posts.size > 500) {
                            posts.clear();
                        }
                        exports._persist(msg, e3 => {
                            if (e3) {
                                theirs.pop();
                                log.error(
                                    { err: e3, areaTag },
                                    'gg_web_reader: saving the message'
                                );
                                return sendError(resp, 500, 'Internal Server Error');
                            }
                            exports._postStats(user, realArea);
                            const kept = statsCache.get(user.userId);
                            if (kept) {
                                kept.at = 0; //  the area has one more message
                            }
                            log.info(
                                {
                                    userId: user.userId,
                                    areaTag,
                                    uuid: msg.messageUuid,
                                    to,
                                    toAddress: address
                                        ? address.toString('4D')
                                        : undefined,
                                    subject,
                                },
                                netmail
                                    ? `gg_web_reader: "${user.username}" sent netmail from the web reader`
                                    : local
                                      ? `gg_web_reader: "${user.username}" sent mail from the web reader`
                                      : `gg_web_reader: "${user.username}" posted a message from the web reader`
                            );
                            return sendJson(resp, 201, {
                                uuid: msg.messageUuid,
                                messageId: msg.messageId,
                                areaTag,
                            });
                        });
                    };
                    if (entry && true === entry.alwaysExportExternal) {
                        return core('user.js').getUserIdAndNameByLookup(
                            to,
                            (e4, localId) => {
                                if (!e4 && localId) {
                                    msg.setLocalToUserId(localId);
                                } else if (entry.addressFlavor) {
                                    msg.setExternalFlavor(entry.addressFlavor);
                                }
                                return save();
                            }
                        );
                    }
                    return save();
                };

                const withReply = recipientId => {
                    if (!body.replyTo) {
                        return proceed(0, recipientId);
                    }
                    if (!/^[0-9a-f-]{36}$/.test(String(body.replyTo))) {
                        return sendError(resp, 400, 'Bad Request', 'Invalid replyTo');
                    }
                    loadOriginal(String(body.replyTo), (e5, orig) => {
                        //  only a reply to a message of the same area (netmail:
                        //  to one's own netmail, received or sent)
                        const good =
                            !e5 &&
                            orig.areaTag === realArea &&
                            (!netmail || !!otherEnd(orig, user)) &&
                            (!local || !!otherUser(orig, user));
                        if (!good) {
                            return sendError(
                                resp,
                                400,
                                'Bad Request',
                                'The message you reply to is not in this area'
                            );
                        }
                        return proceed(orig.messageId, recipientId);
                    });
                };

                if (local) {
                    //  only to a user of this BBS (user name or real name)
                    return core('user.js').getUserIdAndNameByLookup(
                        to,
                        (e6, localId, name) => {
                            if (e6 || !localId) {
                                return sendError(
                                    resp,
                                    400,
                                    'Bad Request',
                                    `There is no user called "${to}" on this BBS`
                                );
                            }
                            to = name || to;
                            return withReply(localId);
                        }
                    );
                }
                if (!netmail) {
                    return withReply();
                }
                //  netmail leaves only if ftn_bso knows where to send it
                return netmailRoute(address, route => {
                    if (!route.ok) {
                        return sendError(resp, 400, 'Bad Request', route.reason);
                    }
                    return withReply();
                });
            },
            MAX_BODY * 2 + 4096
        );
    });
}

//  what the editor's updateUserAndSystemStats() does (tests replace it):
//  for mail only the UserSendMail event, no message statistics
exports._postStats = function postStats(user, areaTag) {
    try {
        const Events = core('events.js');
        if (MAIL_AREA === areaTag) {
            Events.emit(Events.getSystemEvents().UserSendMail, { user });
            return;
        }
        const StatLog = core('stat_log.js');
        const SysProps = core('system_property.js');
        const UserProps = core('user_property.js');
        Events.emit(Events.getSystemEvents().UserPostMessage, { user, areaTag });
        StatLog.incrementNonPersistentSystemStat(SysProps.MessageTotalCount, 1);
        StatLog.incrementNonPersistentSystemStat(SysProps.MessagesToday, 1);
        StatLog.incrementUserStat(user, UserProps.MessagePostCount, 1, () => {});
    } catch (e) {
        //  statistics must not make an already saved message fail
    }
};

//  ── the page ────────────────────────────────────────────────────────────

function boardName() {
    try {
        const general = core('config.js').get().general;
        return String((general && general.boardName) || 'BBS');
    } catch (e) {
        return 'BBS';
    }
}

function escapeHtml(text) {
    return String(text).replace(
        /[&<>"']/g,
        c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]
    );
}

function handlePage(req, resp) {
    const path = req.url.split(/[?#]/)[0];
    if (PAGE_BASE === path) {
        //  without the trailing slash the page's relative paths do not resolve
        resp.writeHead(302, { Location: `${PAGE_BASE}/` });
        return resp.end();
    }
    const name = path.slice(PAGE_BASE.length + 1) || 'index.html';
    const type = PAGE_FILES[name]; //  closed list: no free paths
    if (!type || !Object.prototype.hasOwnProperty.call(PAGE_FILES, name)) {
        resp.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        return resp.end('Not found');
    }
    fs.readFile(paths.join(WWW, name), (err, data) => {
        if (err) {
            resp.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
            return resp.end('Not found');
        }
        if ('index.html' === name) {
            //  the page carries the board's own name
            data = Buffer.from(
                data.toString('utf8').replace(/\{boardName\}/g, escapeHtml(boardName()))
            );
        }
        resp.writeHead(
            200,
            Object.assign(
                { 'Content-Type': type, 'Content-Length': data.length },
                PAGE_HEADERS
            )
        );
        return resp.end(data);
    });
}

//  ── registration ────────────────────────────────────────────────────────

//  an exception in a handler must neither bring the BBS down nor leave the
//  request hanging
function guarded(handler, log) {
    return (req, resp) => {
        try {
            return handler(req, resp, log);
        } catch (err) {
            log.error({ err: err.message, url: req.url }, 'gg_web_reader: exception');
            if (!resp.headersSent) {
                return sendError(resp, 500, 'Internal Server Error');
            }
            return resp.end();
        }
    };
}

function register(webServer, log) {
    const routes = [
        ['GET', `^${API_BASE}/areas(?:[?#]|$)`, handleAreas],
        ['GET', `^${API_BASE}/mail(?:[?#]|$)`, handleMail],
        ['GET', `^${API_BASE}/areas/[^/?#]+/messages(?:[?#]|$)`, handleList],
        ['GET', `^${API_BASE}/areas/[^/?#]+/threads(?:[?#]|$)`, handleThreads],
        ['GET', `^${API_BASE}/messages/[0-9a-f-]{36}(?:[?#]|$)`, handleMessage],
        ['POST', `^${API_BASE}/areas/[^/?#]+/read(?:[?#]|$)`, handleRead],
        ['GET', `^${API_BASE}/messages/[0-9a-f-]{36}/reply(?:[?#]|$)`, handleReply],
        ['POST', `^${API_BASE}/areas/[^/?#]+/messages(?:[?#]|$)`, handlePost],
        ['GET', `^${API_BASE}/nodes(?:/check)?(?:[?#]|$)`, handleNodes],
        ['GET', `^${API_BASE}/search(?:[?#]|$)`, handleSearch],
        ['GET', `^${PAGE_BASE}(?:/[A-Za-z0-9._-]*)?(?:[?#]|$)`, handlePage],
    ];
    let added = 0;
    for (const [method, path, handler] of routes) {
        if (webServer.addRoute({ method, path, handler: guarded(handler, log) })) {
            added += 1;
        }
    }
    return added;
}
exports._register = register;

//
//  moduleInitialize() comes BEFORE the servers start (bbs.js): the web
//  server is not there yet, so we wait for it. If the web server is
//  disabled it never shows up and after a minute we give up, without errors.
//
exports.moduleInitialize = function moduleInitialize(_initInfo, cb) {
    const log = core('logger.js').log;
    let tries = 0;

    const attempt = () => {
        let server;
        try {
            server = core('listening_server.js').getServer(
                'codes.l33t.enigma.web.server'
            );
        } catch (e) {
            server = null;
        }
        const instance = server && server.instance;
        if (instance && 'function' === typeof instance.addRoute) {
            if (!instance.isEnabled()) {
                return log.info('gg_web_reader: web server disabled, no reader');
            }
            const added = register(instance, log);
            return log.info({ routes: added }, 'gg_web_reader: web reader registered');
        }
        tries += 1;
        if (tries < 60) {
            const t = setTimeout(attempt, 1000);
            if (t.unref) {
                t.unref();
            }
        } else {
            log.info('gg_web_reader: web server not found, no reader');
        }
    };
    attempt();

    return cb(null);
};
exports._addToTree = addToTree; //  for tests
