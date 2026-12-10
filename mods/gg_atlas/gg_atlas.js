/* jslint node: true */
'use strict';

//
//  gg_atlas: the FidoNet Atlas, a nodelist explorer for ENiGMA½.
//
//  Every node of every network gg_nodelist compiles, in one place:
//
//    Home     the networks, with how many systems, how many on the Internet
//             and the date of their nodelist; Enter browses one
//    Search   by address ("2:332/", "332/706") or by words found in the
//             sysop, system name or location
//    Browse   network -> zone -> region -> net -> nodes
//    Node     the entry in words: status, flags explained, how to reach it,
//             and the same sysop's systems on the OTHER networks
//    Map      the world map with the nodes on it, one network or all
//    Call     telnet to the node from here, through the stock telnet_bridge
//
//  The screens are drawn by the module itself (no MCI art): colours and texts
//  are in ConfigDefaults and can be changed in the menu's config.
//
//  CALLING A NODE. Only a node whose nodelist entry has an ITN flag, only
//  to the host and port that entry gives, and only if that host resolves to
//  a public address: the module looks the name up itself and hands the
//  telnet bridge the checked IP, so a nodelist cannot point the board at its
//  own LAN (or at a mail server's port 25). Ports: 23 and 1024 and up, plus
//  config.call.allowPorts. At most config.call.perHour calls per user an
//  hour. Every call is logged.
//
//  Requires gg_nodelist (the compiled nodelists) and, for the map, the
//  geocoded locations of atlas_data.js (scheduled event).
//

const { MenuModule } = require('../../core/menu_module.js');
const ansi = require('../../core/ansi_term.js');
const { pipeToAnsi } = require('../../core/color_codes.js');
const Data = require('./atlas_data.js');

const dns = require('dns');
const net = require('net');
const fs = require('fs');
const paths = require('path');
const iconv = require('iconv-lite');
const _ = require('lodash');

exports.moduleInfo = Data.moduleInfo;

const noop = () => {};

const ConfigDefaults = Object.freeze({
    title: 'FidoNet Atlas',
    //  the menu that runs the stock telnet_bridge; gg_atlas passes host and port
    callMenu: 'atlasCall',
    call: Object.freeze({ enabled: true, perHour: 10, allowPorts: Object.freeze([]) }),
    //  the world map: an ANSI file drawn for MAP below (ThreatSentry's)
    mapArt: paths.join(__dirname, 'art', 'ATLAS-WORLDMAP.ANS'),
    colors: Object.freeze({
        frame: '|08',
        title: '|11',
        heading: '|15',
        text: '|07',
        dim: '|08',
        accent: '|03',
        value: '|15',
        focus: '|00|17|15',
        warn: '|14',
        bad: '|12',
        key: '|11',
    }),
});

//  the screen: header on row 1, list rows 4..21, status on row 23
const ROW_TITLE = 1;
const ROW_HEAD = 3;
const ROW_FIRST = 4;
const ROW_LAST = 21;
const ROW_STATUS = 23;
const WIDTH = 79;

//  the map: the same projection as gg_threatsentry (its MAP)
const MAP = { top: 2, bottom: 22, left: 2, right: 79, north: 84, south: -58 };

//  FTS-5001 flags, in words
const FLAG_TEXT = {
    CM: 'takes mail around the clock',
    MO: 'mail only, no callers',
    LO: 'accepts listed systems only',
    IBN: 'binkp',
    IFC: 'ifcico (EMSI over TCP)',
    ITN: 'telnet BBS',
    IVM: 'VModem',
    IFT: 'FTP',
    INA: 'Internet address',
    IEM: 'e-mail',
    PING: 'answers PING netmail',
    TRACE: 'answers TRACE netmail',
    XA: 'file requests (Bark and WaZOO)',
    XB: 'file requests (Bark, WaZOO, no updates)',
    XC: 'file requests (Bark, WaZOO update)',
    XP: 'file requests (Bark)',
    XR: 'file requests (Bark, WaZOO, no update)',
    XW: 'file requests (WaZOO)',
    XX: 'file requests (WaZOO, no update)',
    ENC: 'encrypted mail',
    NC: 'Network Coordinator',
    NEC: 'Net Echomail Coordinator',
    REC: 'Region Echomail Coordinator',
    ZEC: 'Zone Echomail Coordinator',
};

const KIND_TEXT = {
    Zone: 'Zone Coordinator',
    Region: 'Region Coordinator',
    Host: 'Net Host',
    Hub: 'Hub',
    Pvt: 'Private (no phone listed)',
    Hold: 'On hold: mail waits at its hub',
    Down: 'Down: not operational',
    Node: 'Node',
    Point: 'Point',
};

//  ------------------------------------------------------------- helpers

function clip(s, n) {
    s = String(null === s || undefined === s ? '' : s);
    //  '..', not an ellipsis: there is none in CP437
    return s.length > n ? `${s.slice(0, Math.max(0, n - 2))}..` : s;
}

function pad(s, n, right) {
    s = clip(s, n);
    return right ? s.padStart(n) : s.padEnd(n);
}

function txt(s) {
    return String(s || '')
        .replace(/_/g, ' ')
        .trim();
}

function isPrivateIp(ip) {
    const list = new net.BlockList();
    [
        ['0.0.0.0', 8],
        ['10.0.0.0', 8],
        ['100.64.0.0', 10],
        ['127.0.0.0', 8],
        ['169.254.0.0', 16],
        ['172.16.0.0', 12],
        ['192.0.0.0', 24],
        ['192.168.0.0', 16],
        ['198.18.0.0', 15],
        ['224.0.0.0', 4],
        ['240.0.0.0', 4],
    ].forEach(([a, p]) => list.addSubnet(a, p, 'ipv4'));
    [
        ['::', 128],
        ['::1', 128],
        ['fc00::', 7],
        ['fe80::', 10],
        ['ff00::', 8],
    ].forEach(([a, p]) => list.addSubnet(a, p, 'ipv6'));
    const v6 = net.isIPv6(ip);
    if (v6 && /^::ffff:/i.test(ip)) {
        return isPrivateIp(ip.replace(/^::ffff:/i, ''));
    }
    return list.check(ip, v6 ? 'ipv6' : 'ipv4');
}

//  '1;33;44' style state of every cell of the map art, to draw a dot on its background
function parseMapArt(buf) {
    const s = iconv.decode(buf, 'cp437');
    const grid = {};
    let r = 1;
    let c = 1;
    let fg = 37;
    let bg = 40;
    let bold = false;
    for (let i = 0; i < s.length; i++) {
        const ch = s[i];
        if ('\x1b' === ch && '[' === s[i + 1]) {
            const m = /^\x1b\[([0-9;]*)([A-Za-z])/.exec(s.slice(i, i + 20));
            if (!m) {
                continue;
            }
            i += m[0].length - 1;
            const ps = m[1] ? m[1].split(';').map(n => parseInt(n, 10) || 0) : [0];
            if ('H' === m[2] || 'f' === m[2]) {
                r = ps[0] || 1;
                c = ps[1] || 1;
            } else if ('m' === m[2]) {
                for (const p of ps) {
                    if (0 === p) {
                        fg = 37;
                        bg = 40;
                        bold = false;
                    } else if (1 === p) {
                        bold = true;
                    } else if (p >= 30 && p <= 37) {
                        fg = p;
                    } else if (p >= 40 && p <= 47) {
                        bg = p;
                    }
                }
            } else if ('C' === m[2]) {
                c += ps[0] || 1;
            }
            continue;
        }
        if ('\r' === ch) {
            c = 1;
            continue;
        }
        if ('\n' === ch) {
            r += 1;
            continue;
        }
        if ('\x1a' === ch) {
            break;
        }
        grid[`${r},${c}`] = { ch, fg, bg, bold };
        c += 1;
    }
    return { text: s.split('\x1a')[0], grid };
}

function mapCell(lat, lon) {
    const rows = MAP.bottom - MAP.top + 1;
    const cols = MAP.right - MAP.left + 1;
    const r = Math.floor(((MAP.north - lat) / (MAP.north - MAP.south)) * rows);
    const c = Math.floor((((((lon + 180) % 360) + 360) % 360) / 360) * cols);
    return [
        MAP.left + Math.min(cols - 1, Math.max(0, c)),
        MAP.top + Math.min(rows - 1, Math.max(0, r)),
    ];
}

//  ENiGMA's input decoder names: the screens use the short ones
const KEY_NAMES = {
    'up arrow': 'up',
    'down arrow': 'down',
    'left arrow': 'left',
    'right arrow': 'right',
    return: 'enter',
    'line feed': 'enter',
};

//  ------------------------------------------------------------ the module

exports.getModule = class AtlasModule extends MenuModule {
    constructor(options) {
        super(options);
        this.config = _.defaultsDeep(
            {},
            this.menuConfig.config || {},
            _.cloneDeep(ConfigDefaults)
        );
        this.c = this.config.colors;
        this.stack = [];
        this._onKey = this._onKey.bind(this);
    }

    initSequence() {
        const term = this.client.term || {};
        if (term.emulation && 'ansi' !== term.emulation.name) {
            this.client.term.write(
                `${pipeToAnsi('The Atlas needs an ANSI terminal.', this.client)}\r\n`
            );
            return this.pausePrompt(() => this.prevMenu(noop));
        }
        try {
            Data.nodeDb();
        } catch (e) {
            this.client.log.warn({ error: e.message }, 'gg_atlas: no compiled nodelists');
            this.client.term.write(
                pipeToAnsi('|07The nodelists are not compiled yet.\r\n', this.client)
            );
            return this.pausePrompt(() => this.prevMenu(noop));
        }
        this.client.on('key press', this._onKey);
        this.push(this.homeScreen());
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

    //  ------------------------------------------------------------ drawing

    w(s) {
        this.client.term.write(pipeToAnsi(s, this.client));
    }

    //  every write ends with a full reset: |00 only sets the foreground, and
    //  a focused row's blue background would run on into the next line
    at(r, c, s) {
        this.client.term.rawWrite(ansi.goto(r, c));
        this.w(s);
        this.client.term.rawWrite('\x1b[0m');
    }

    frame(title, help) {
        const c = this.c;
        this.client.term.rawWrite(ansi.resetScreen());
        const left = `${c.frame}∙·── ${c.title}${this.config.title.toUpperCase()} `;
        const right = ` ${c.accent}${title} ${c.frame}──·∙`;
        const used = 6 + this.config.title.length + 1 + 1 + title.length + 5;
        this.at(
            ROW_TITLE,
            1,
            `${left}${c.frame}${'─'.repeat(Math.max(1, WIDTH - used))}${right}`
        );
        this.status(help);
    }

    status(text) {
        this.client.term.rawWrite(
            ansi.goto(ROW_STATUS, 1) + '\x1b[0m' + ansi.eraseLine()
        );
        this.w(`${this.c.dim}${text || ''}`);
        this.client.term.rawWrite('\x1b[0m');
    }

    keys(pairs) {
        return pairs.map(([k, t]) => `${this.c.key}${k}${this.c.dim} ${t}`).join('  ');
    }

    //  ------------------------------------------------------- screen stack

    push(screen) {
        this.stack.push(screen);
        screen.draw();
    }

    back() {
        this.stack.pop();
        if (0 === this.stack.length) {
            return this.quit();
        }
        this.top().draw();
    }

    top() {
        return this.stack[this.stack.length - 1];
    }

    _onKey(ch, key) {
        if (this.left || this.quitting || this.calling) {
            return;
        }
        const raw = (key && key.name) || '';
        const name = KEY_NAMES[raw] || raw;
        const s = this.top();
        try {
            if (s.key && true === s.key(ch, name, key)) {
                return;
            }
            if ('escape' === name || ('q' === String(ch).toLowerCase() && !s.typing)) {
                return this.back();
            }
        } catch (e) {
            this.client.log.warn(
                { error: e.message, stack: e.stack },
                'gg_atlas: key handling'
            );
            this.status(`${this.c.bad}Something went wrong: ${e.message}`);
        }
    }

    //  ---------------------------------------------------- a list screen
    //
    //  rows: [{ cells: [...strings], ...anything }]; columns: [{ label, width, right }]
    //  onEnter(row) opens something; keys(ch, name, row) for extra keys
    //
    listScreen(opts) {
        const self = this;
        const c = this.c;
        const s = {
            index: 0,
            topRow: 0,
            draw() {
                self.frame(
                    opts.title,
                    opts.help ||
                        self.keys([
                            ['Enter', 'open'],
                            ['Esc', 'back'],
                        ])
                );
                if (opts.above) {
                    self.at(2, 2, opts.above);
                }
                let col = 2;
                const head = opts.columns
                    .map(k => {
                        const h = `${c.heading}${pad(k.label, k.width, k.right)}`;
                        col += k.width + 1;
                        return h;
                    })
                    .join(' ');
                self.at(ROW_HEAD, 2, head);
                this.drawRows();
            },
            visible() {
                return ROW_LAST - ROW_FIRST + 1;
            },
            drawRow(i) {
                const r = ROW_FIRST + (i - this.topRow);
                const row = opts.rows[i];
                self.client.term.rawWrite(ansi.goto(r, 1) + '\x1b[0m' + ansi.eraseLine());
                if (!row) {
                    return;
                }
                const line = opts.columns
                    .map((k, n) => pad(txt(row.cells[n]), k.width, k.right))
                    .join(' ');
                const focus = i === this.index;
                self.at(r, 2, `${focus ? c.focus : row.color || c.text}${line}|00`);
            },
            drawRows() {
                const n = this.visible();
                if (this.index < this.topRow) {
                    this.topRow = this.index;
                }
                if (this.index >= this.topRow + n) {
                    this.topRow = this.index - n + 1;
                }
                for (let i = 0; i < n; i++) {
                    this.drawRow(this.topRow + i);
                }
                if (0 === opts.rows.length) {
                    self.at(ROW_FIRST, 2, `${c.dim}${opts.empty || 'Nothing to show.'}`);
                }
                const where =
                    opts.rows.length > 0 ? `${this.index + 1}/${opts.rows.length}` : '0';
                self.at(ROW_LAST + 1, WIDTH - 12, `${c.dim}${pad(where, 12, true)}`);
                if (opts.onFocus && opts.rows[this.index]) {
                    opts.onFocus(opts.rows[this.index]);
                }
            },
            move(to) {
                const max = opts.rows.length - 1;
                to = Math.max(0, Math.min(max, to));
                if (to === this.index || max < 0) {
                    return;
                }
                const before = this.topRow;
                const old = this.index;
                this.index = to;
                const n = this.visible();
                if (to < this.topRow || to >= this.topRow + n) {
                    return this.drawRows();
                }
                if (before === this.topRow) {
                    this.drawRow(old);
                    this.drawRow(to);
                    const where = `${to + 1}/${opts.rows.length}`;
                    self.at(ROW_LAST + 1, WIDTH - 12, `${c.dim}${pad(where, 12, true)}`);
                    if (opts.onFocus) {
                        opts.onFocus(opts.rows[to]);
                    }
                }
            },
            key(ch, name) {
                const page = this.visible();
                switch (name) {
                    case 'up':
                        this.move(this.index - 1);
                        return true;
                    case 'down':
                        this.move(this.index + 1);
                        return true;
                    case 'page up':
                        this.move(this.index - page);
                        return true;
                    case 'page down':
                        this.move(this.index + page);
                        return true;
                    case 'home':
                        this.move(0);
                        return true;
                    case 'end':
                        this.move(opts.rows.length - 1);
                        return true;
                    case 'enter':
                        if (opts.onEnter && opts.rows[this.index]) {
                            opts.onEnter(opts.rows[this.index]);
                        }
                        return true;
                }
                if (opts.keys) {
                    return opts.keys(
                        String(ch || '').toLowerCase(),
                        name,
                        opts.rows[this.index]
                    );
                }
                return false;
            },
        };
        return s;
    }

    //  ------------------------------------------------------------- home

    networks() {
        const db = Data.nodeDb();
        const nl = Data.nodelist();
        const sources = {};
        for (const src of nl.getNodelistSources()) {
            if ('nodelist' === src.list) {
                sources[src.network] = src;
            }
        }
        const rows = db
            .prepare(
                `SELECT network,
                    SUM(list = 'nodelist' AND kind NOT IN ('Zone', 'Region', 'Host')) AS systems,
                    SUM(list = 'nodelist' AND kind NOT IN ('Zone', 'Region', 'Host')
                        AND (flags LIKE '%IBN%' OR flags LIKE '%ITN%' OR flags LIKE '%INA%')) AS online,
                    SUM(list = 'nodelist' AND flags LIKE '%ITN%') AS bbs,
                    SUM(list = 'pointlist' OR kind = 'Point') AS points,
                    COUNT(DISTINCT zone) AS zones
                FROM node GROUP BY network ORDER BY systems DESC;`
            )
            .all();
        return rows.map(r => {
            const src = sources[r.network] || {};
            const m = /for\s+\w+,?\s+(.+?)\s+--/i.exec(src.title || '');
            return Object.assign(r, {
                name: nl.getNetworkName(r.network),
                date: m ? m[1] : '',
            });
        });
    }

    homeScreen() {
        const c = this.c;
        const nets = this.networks();
        const total = nets.reduce((a, n) => a + n.systems, 0);
        const sysops = Data.nodeDb()
            .prepare(
                `SELECT COUNT(DISTINCT LOWER(TRIM(sysop))) AS n FROM node
                WHERE list = 'nodelist' AND kind NOT IN ('Zone', 'Region', 'Host');`
            )
            .get().n;
        return this.listScreen({
            title: 'networks',
            above: `${c.text}${total} systems and ${sysops} sysops on ${nets.length} networks. ${c.dim}Enter browses a network.`,
            columns: [
                { label: 'Network', width: 12 },
                { label: 'Systems', width: 7, right: true },
                { label: 'Online', width: 6, right: true },
                { label: 'BBSes', width: 5, right: true },
                { label: 'Points', width: 6, right: true },
                { label: 'Nodelist of', width: 36 },
            ],
            rows: nets.map(n => ({
                net: n,
                cells: [n.name, n.systems, n.online, n.bbs, n.points || '-', n.date],
            })),
            help: this.keys([
                ['S', 'search'],
                ['Enter', 'browse'],
                ['M', 'map'],
                ['C', 'BBSes to call'],
                ['Q', 'quit'],
            ]),
            onEnter: row => this.push(this.zonesScreen(row.net)),
            keys: (k, name, row) => {
                if ('s' === k || '/' === k) {
                    this.push(this.searchScreen());
                    return true;
                }
                if ('m' === k) {
                    this.push(this.mapScreen(row ? row.net.network : null));
                    return true;
                }
                if ('c' === k) {
                    this.push(this.bbsScreen(row ? row.net : null));
                    return true;
                }
                return false;
            },
        });
    }

    //  ----------------------------------------------------------- browse

    zonesScreen(n) {
        const rows = Data.nodeDb()
            .prepare(
                `SELECT zone, COUNT(*) AS systems,
                    SUM(flags LIKE '%ITN%') AS bbs,
                    MAX(CASE WHEN kind = 'Zone' THEN name END) AS name
                FROM node WHERE network = ? AND list = 'nodelist' AND kind NOT IN ('Region', 'Host')
                GROUP BY zone ORDER BY zone;`
            )
            .all(n.network);
        if (1 === rows.length) {
            return this.regionsScreen(n, rows[0].zone);
        }
        return this.listScreen({
            title: `${n.name} · zones`,
            columns: [
                { label: 'Zone', width: 6 },
                { label: 'Systems', width: 7, right: true },
                { label: 'BBSes', width: 5, right: true },
                { label: 'Zone coordinator', width: 55 },
            ],
            rows: rows.map(r => ({
                zone: r.zone,
                cells: [`Z${r.zone}`, r.systems, r.bbs, r.name || ''],
            })),
            onEnter: row => this.push(this.regionsScreen(n, row.zone)),
        });
    }

    regionsScreen(n, zone) {
        //  a net belongs to the region whose number precedes it in the list
        //  (rowid order): the nodelist is written region by region
        const nodes = Data.nodeDb()
            .prepare(
                `SELECT rowid, kind, net, node, name, location, flags FROM node
                WHERE network = ? AND zone = ? AND list = 'nodelist' ORDER BY rowid;`
            )
            .all(n.network, zone);
        const regions = [];
        let cur = null;
        for (const e of nodes) {
            if ('Region' === e.kind || 'Zone' === e.kind) {
                cur = {
                    region: 'Zone' === e.kind ? 0 : e.net,
                    name: txt(e.name),
                    location: txt(e.location),
                    nets: new Set(),
                    systems: 0,
                    bbs: 0,
                };
                regions.push(cur);
                if ('Zone' !== e.kind) {
                    cur.nets.add(e.net);
                }
                continue;
            }
            if (!cur) {
                cur = {
                    region: 0,
                    name: '',
                    location: '',
                    nets: new Set(),
                    systems: 0,
                    bbs: 0,
                };
                regions.push(cur);
            }
            cur.nets.add(e.net);
            if ('Host' !== e.kind) {
                cur.systems += 1;
            }
            if (/(^|,)ITN/.test(e.flags || '')) {
                cur.bbs += 1;
            }
        }
        const useful = regions.filter(r => r.systems > 0);
        return this.listScreen({
            title: `${n.name} · zone ${zone}`,
            columns: [
                { label: 'Region', width: 7 },
                { label: 'Systems', width: 7, right: true },
                { label: 'BBSes', width: 5, right: true },
                { label: 'Name / place', width: 56 },
            ],
            rows: useful.map(r => ({
                r,
                cells: [
                    r.region ? `R${r.region}` : '(zone)',
                    r.systems,
                    r.bbs,
                    [r.name, r.location].filter(Boolean).join(', '),
                ],
            })),
            onEnter: row => this.push(this.netsScreen(n, zone, row.r)),
        });
    }

    netsScreen(n, zone, region) {
        const nets = [...region.nets].sort((a, b) => a - b);
        if (1 === nets.length) {
            return this.nodesOfNetScreen(n, zone, nets[0]);
        }
        const db = Data.nodeDb();
        const q = db.prepare(
            `SELECT COUNT(*) AS systems, SUM(flags LIKE '%ITN%') AS bbs,
                MAX(CASE WHEN kind IN ('Host', 'Region') THEN name END) AS name,
                MAX(CASE WHEN kind IN ('Host', 'Region') THEN location END) AS location
            FROM node WHERE network = ? AND zone = ? AND net = ? AND list = 'nodelist';`
        );
        return this.listScreen({
            title: `${n.name} · ${region.region ? `region ${region.region}` : `zone ${zone}`}`,
            columns: [
                { label: 'Net', width: 10 },
                { label: 'Systems', width: 7, right: true },
                { label: 'BBSes', width: 5, right: true },
                { label: 'Name / place', width: 53 },
            ],
            rows: nets.map(netNo => {
                const r = q.get(n.network, zone, netNo);
                return {
                    net: netNo,
                    cells: [
                        `${zone}:${netNo}`,
                        r.systems,
                        r.bbs,
                        [txt(r.name), txt(r.location)].filter(Boolean).join(', '),
                    ],
                };
            }),
            onEnter: row => this.push(this.nodesOfNetScreen(n, zone, row.net)),
        });
    }

    nodesOfNetScreen(n, zone, netNo) {
        const rows = Data.nodeDb()
            .prepare(
                `SELECT * FROM node WHERE network = ? AND zone = ? AND net = ? AND list = 'nodelist'
                ORDER BY node, rowid;`
            )
            .all(n.network, zone, netNo);
        return this.nodeList(`${n.name} · net ${zone}:${netNo}`, rows);
    }

    //  ------------------------------------------------------- node lists

    nodeRow(e) {
        const c = this.c;
        const flags = String(e.flags || '');
        const mark = /(^|,)ITN/.test(flags)
            ? 'BBS'
            : /(^|,)(IBN|INA)/.test(flags)
              ? 'net'
              : '';
        const color =
            'Down' === e.kind
                ? c.bad
                : 'Hold' === e.kind
                  ? c.warn
                  : mark === 'BBS'
                    ? c.value
                    : c.text;
        return {
            e,
            color,
            cells: [e.address, mark, e.name, e.sysop, e.location],
        };
    }

    nodeList(title, entries, opts = {}) {
        const nl = Data.nodelist();
        return this.listScreen({
            title,
            above: opts.above,
            empty: opts.empty,
            columns: [
                { label: 'Address', width: 16 },
                { label: '', width: 3 },
                { label: 'System', width: 22 },
                { label: 'Sysop', width: 16 },
                { label: 'Location', width: 17 },
            ],
            rows: entries.map(e => this.nodeRow(e)),
            help: this.keys([
                ['Enter', 'details'],
                ['M', 'map'],
                ['Esc', 'back'],
            ]),
            onEnter: row => this.push(this.nodeScreen(row.e)),
            onFocus: row =>
                this.status(
                    this.keys([
                        ['Enter', 'details'],
                        ['M', 'map'],
                        ['Esc', 'back'],
                    ]) +
                        `   ${this.c.dim}${nl.getNetworkName(row.e.network)} · ${KIND_TEXT[row.e.kind] || row.e.kind}`
                ),
            keys: (k, name, row) => {
                if ('m' === k && row) {
                    this.push(this.mapScreen(row.e.network, row.e));
                    return true;
                }
                return false;
            },
        });
    }

    bbsScreen(n) {
        const rows = Data.nodeDb()
            .prepare(
                `SELECT * FROM node WHERE list = 'nodelist' AND (',' || flags) LIKE '%,ITN%'
                AND kind NOT IN ('Down', 'Hold') ${n ? 'AND network = ?' : ''}
                ORDER BY network, zone, net, node;`
            )
            .all(...(n ? [n.network] : []));
        return this.nodeList(`${n ? n.name : 'all networks'} · telnet BBSes`, rows, {
            above: `${this.c.text}${rows.length} systems with a telnet BBS. ${this.c.dim}Enter shows one; C there calls it.`,
        });
    }

    //  ------------------------------------------------------------- search

    searchScreen() {
        const self = this;
        const c = this.c;
        const s = {
            typing: true,
            text: '',
            draw() {
                self.frame(
                    'search',
                    self.keys([
                        ['Enter', 'search'],
                        ['Esc', 'back'],
                    ])
                );
                self.at(
                    3,
                    3,
                    `${c.text}An address ${c.dim}(2:332/  332/706  21:1/100)${c.text}, or words from the`
                );
                self.at(
                    4,
                    3,
                    `${c.text}sysop, system name or location ${c.dim}(dennis  shack bbs  italy)`
                );
                this.drawInput();
            },
            drawInput() {
                self.client.term.rawWrite(ansi.goto(6, 1) + ansi.eraseLine());
                self.at(6, 3, `${c.heading}Search: ${c.value}${this.text}${c.focus} |00`);
            },
            key(ch, name) {
                if ('enter' === name) {
                    const q = this.text.trim();
                    if (q.length < 2) {
                        self.status(`${c.warn}Two characters at least.`);
                        return true;
                    }
                    const found = Data.nodelist().searchNodes(q, { limit: 300 });
                    self.push(
                        self.nodeList(`search · ${clip(q, 30)}`, found, {
                            empty: `Nothing found for "${q}".`,
                            above: `${c.text}${found.length >= 300 ? '300+' : found.length} found for ${c.value}${clip(q, 40)}`,
                        })
                    );
                    return true;
                }
                if ('backspace' === name) {
                    this.text = this.text.slice(0, -1);
                    this.drawInput();
                    return true;
                }
                if ('escape' === name) {
                    return false;
                }
                if (
                    'string' === typeof ch &&
                    1 === ch.length &&
                    ch >= ' ' &&
                    this.text.length < 40
                ) {
                    this.text += ch;
                    this.drawInput();
                    return true;
                }
                return true;
            },
        };
        return s;
    }

    //  --------------------------------------------------------- one node

    nodeScreen(e) {
        const self = this;
        const c = this.c;
        const nl = Data.nodelist();
        const inet = nl.getInternetInfo(e);
        const geo = Data.geoOf(e.location);
        const others = e.sysop
            ? Data.nodeDb()
                  .prepare(
                      `SELECT * FROM node WHERE sysop = ? COLLATE NOCASE AND address <> ?
                      AND kind NOT IN ('Zone', 'Region') ORDER BY network, zone, net, node, point LIMIT 12;`
                  )
                  .all(e.sysop, e.address)
            : [];
        const callable = this.callTarget(e);
        const s = {
            index: 0,
            draw() {
                self.frame(`${e.address}`, '');
                const L = (r, label, value) =>
                    self.at(r, 3, `${c.dim}${pad(label, 10)}${c.text}${value}`);
                self.at(3, 3, `${c.title}${clip(txt(e.name) || '(no name)', 60)}`);
                L(4, 'Sysop', `${c.value}${txt(e.sysop)}`);
                L(
                    5,
                    'Location',
                    `${txt(e.location)}${geo && geo.country ? `${c.dim}  (${geo.country.toUpperCase()})` : ''}`
                );
                L(6, 'Network', `${nl.getNetworkName(e.network)}${c.dim} · ${e.list}`);
                const kind = KIND_TEXT[e.kind] || e.kind;
                L(
                    7,
                    'Status',
                    `${'Down' === e.kind ? c.bad : 'Hold' === e.kind ? c.warn : c.text}${kind}`
                );
                let r = 8;
                if (inet.host) {
                    L(r++, 'Host', `${c.value}${inet.host}`);
                }
                if (inet.telnet) {
                    L(
                        r++,
                        'Telnet',
                        `${c.value}${inet.host || '?'}${c.accent}:${inet.telnet}`
                    );
                }
                if (inet.binkp) {
                    L(r++, 'Binkp', `${inet.host || '?'}${c.accent}:${inet.binkp}`);
                }
                const flags = String(e.flags || '')
                    .split(',')
                    .filter(Boolean);
                const words = [];
                const raw = [];
                for (const f of flags) {
                    const k = f.split(':')[0].toUpperCase();
                    if (FLAG_TEXT[k] && !['IBN', 'ITN', 'INA'].includes(k)) {
                        words.push(FLAG_TEXT[k]);
                    } else if (!['IBN', 'ITN', 'INA'].includes(k)) {
                        raw.push(f);
                    }
                }
                if (words.length) {
                    L(r++, 'Offers', clip(_.uniq(words).join(', '), 64));
                }
                if (raw.length) {
                    L(r++, 'Flags', `${c.dim}${clip(raw.join(','), 64)}`);
                }
                r += 1;
                this.listTop = r + 1;
                if (others.length) {
                    self.at(
                        r,
                        3,
                        `${c.heading}The same sysop on the nodelists ${c.dim}(Enter opens)`
                    );
                    this.drawOthers();
                } else {
                    self.at(
                        r,
                        3,
                        `${c.dim}No other system of this sysop on the compiled nodelists.`
                    );
                }
                self.status(
                    self.keys(
                        [
                            callable.ok ? ['C', 'call this BBS'] : null,
                            ['M', 'map'],
                            others.length ? ['Enter', 'open'] : null,
                            ['Esc', 'back'],
                        ].filter(Boolean)
                    ) +
                        (callable.ok || !inet.telnet
                            ? ''
                            : `   ${c.dim}${callable.reason}`)
                );
            },
            drawOthers() {
                others.forEach((o, i) => {
                    const r = this.listTop + i;
                    if (r > ROW_LAST + 1) {
                        return;
                    }
                    const line = `${pad(nl.getNetworkName(o.network), 10)} ${pad(o.address, 16)} ${pad(txt(o.name), 30)} ${pad(KIND_TEXT[o.kind] ? o.kind : '', 6)}`;
                    self.at(r, 3, `${i === this.index ? c.focus : c.text}${line}|00`);
                });
            },
            key(ch, name) {
                const k = String(ch || '').toLowerCase();
                if ('up' === name && others.length) {
                    this.index = Math.max(0, this.index - 1);
                    this.drawOthers();
                    return true;
                }
                if ('down' === name && others.length) {
                    this.index = Math.min(others.length - 1, this.index + 1);
                    this.drawOthers();
                    return true;
                }
                if ('enter' === name && others[this.index]) {
                    self.push(self.nodeScreen(others[this.index]));
                    return true;
                }
                if ('m' === k) {
                    self.push(self.mapScreen(e.network, e));
                    return true;
                }
                if ('c' === k) {
                    self.callNode(e);
                    return true;
                }
                return false;
            },
        };
        return s;
    }

    //  ---------------------------------------------------------------- map

    mapArt() {
        if (!this.mapCache) {
            const file = this.config.mapArt;
            this.mapCache = parseMapArt(fs.readFileSync(file));
        }
        return this.mapCache;
    }

    mapScreen(network, focus) {
        const self = this;
        const c = this.c;
        const nl = Data.nodelist();
        const nets = this.networks().map(n => n.network);
        const s = {
            network: network && nets.includes(network) ? network : null,
            draw() {
                let art;
                try {
                    art = self.mapArt();
                } catch (e) {
                    self.frame('map', self.keys([['Esc', 'back']]));
                    self.at(3, 3, `${c.bad}The map art cannot be read: ${e.message}`);
                    return;
                }
                self.client.term.rawWrite(ansi.resetScreen());
                self.client.term.write(art.text);
                const where = Data.nodeDb()
                    .prepare(
                        `SELECT location, COUNT(*) AS n FROM node
                        WHERE list = 'nodelist' AND kind NOT IN ('Zone', 'Region', 'Host')
                        ${this.network ? 'AND network = ?' : ''} GROUP BY location;`
                    )
                    .all(...(this.network ? [this.network] : []));
                const cells = new Map();
                let placed = 0;
                let total = 0;
                for (const w of where) {
                    total += w.n;
                    const g = Data.geoOf(w.location);
                    if (!g) {
                        continue;
                    }
                    placed += w.n;
                    const [col, row] = mapCell(g.lat, g.lon);
                    cells.set(`${row},${col}`, (cells.get(`${row},${col}`) || 0) + w.n);
                }
                for (const [k, n] of cells) {
                    const [row, col] = k.split(',').map(Number);
                    const under = art.grid[k] || { bg: 40 };
                    const fg = n >= 10 ? '1;31' : n >= 3 ? '1;33' : '1;37';
                    const ch = n >= 3 ? '■' : '∙';
                    self.client.term.rawWrite(
                        ansi.goto(row, col) + `\x1b[0;${fg};${under.bg}m`
                    );
                    self.client.term.write(ch);
                }
                if (focus) {
                    const g = Data.geoOf(focus.location);
                    if (g) {
                        const [col, row] = mapCell(g.lat, g.lon);
                        const under = art.grid[`${row},${col}`] || { bg: 40 };
                        self.client.term.rawWrite(
                            ansi.goto(row, col) + `\x1b[0;1;5;36;${under.bg}m`
                        );
                        self.client.term.write('X');
                    }
                }
                self.client.term.rawWrite(ansi.goto(1, 1) + '\x1b[0m');
                const label = this.network
                    ? nl.getNetworkName(this.network)
                    : 'all networks';
                self.at(1, 2, `${c.title} ${self.config.title} · ${label} ${c.dim}`);
                self.client.term.rawWrite(
                    ansi.goto(ROW_STATUS, 1) + '\x1b[0m' + ansi.eraseLine()
                );
                self.w(
                    `${c.text}${placed} of ${total} systems placed  ` +
                        `|15∙${c.dim} 1-2  |14■${c.dim} 3-9  |12■${c.dim} 10+` +
                        (focus ? `  |11X${c.dim} ${focus.address}` : '') +
                        `   ${self.keys([
                            ['N', 'network'],
                            ['Esc', 'back'],
                        ])}`
                );
            },
            key(ch) {
                if ('n' === String(ch || '').toLowerCase()) {
                    const i = this.network ? nets.indexOf(this.network) : -1;
                    this.network = i + 1 < nets.length ? nets[i + 1] : null;
                    this.draw();
                    return true;
                }
                return false;
            },
        };
        return s;
    }

    //  --------------------------------------------------------------- call

    //  { ok, host, port, reason } for a node, before any lookup
    callTarget(e) {
        if (!this.config.call.enabled) {
            return { ok: false, reason: 'Calling out is switched off.' };
        }
        const inet = Data.nodelist().getInternetInfo(e);
        if (!inet.telnet) {
            return { ok: false, reason: 'No telnet BBS listed.' };
        }
        if (['Down', 'Hold'].includes(e.kind)) {
            return { ok: false, reason: `Listed as ${e.kind}.` };
        }
        const port = parseInt(inet.telnet, 10);
        const allowed = (this.config.call.allowPorts || []).map(Number);
        if (!(port === 23 || (port >= 1024 && port <= 65535) || allowed.includes(port))) {
            return {
                ok: false,
                reason: `Port ${inet.telnet} is not a telnet port we call.`,
            };
        }
        if (!inet.host || !/^[a-z0-9.-]+$/i.test(inet.host) || inet.host.length > 253) {
            return { ok: false, reason: 'No usable host name listed.' };
        }
        return { ok: true, host: inet.host.toLowerCase(), port };
    }

    callNode(e) {
        const c = this.c;
        const t = this.callTarget(e);
        if (!t.ok) {
            return this.status(`${c.warn}${t.reason}`);
        }
        const user = this.client.user;
        const prop = 'gg_atlas_calls';
        const now = Date.now();
        let recent = [];
        try {
            recent = JSON.parse(user.getProperty(prop) || '[]').filter(
                x => now - x < 36e5
            );
        } catch (err) {
            recent = [];
        }
        if (recent.length >= this.config.call.perHour) {
            return this.status(
                `${c.warn}${recent.length} calls in the last hour: try again later.`
            );
        }
        this.status(`${c.text}Looking up ${t.host}...`);
        dns.lookup(t.host, { all: true }, (err, addrs) => {
            if (this.left) {
                return;
            }
            if (err || !addrs || 0 === addrs.length) {
                return this.status(`${c.bad}${t.host} does not resolve.`);
            }
            if (addrs.some(a => isPrivateIp(a.address))) {
                this.client.log.warn(
                    {
                        address: e.address,
                        host: t.host,
                        addrs: addrs.map(a => a.address),
                    },
                    'gg_atlas: call refused, the host resolves to a private address'
                );
                return this.status(
                    `${c.bad}${t.host} points to a private network: not called.`
                );
            }
            const ip = (addrs.find(a => 4 === a.family) || addrs[0]).address;
            recent.push(now);
            user.persistProperty(prop, JSON.stringify(recent));
            this.client.log.info(
                {
                    address: e.address,
                    network: e.network,
                    host: t.host,
                    ip,
                    port: t.port,
                },
                `gg_atlas: "${user.username}" calls ${e.address} (${t.host}:${t.port})`
            );
            this.calling = true;
            this.client.removeListener('key press', this._onKey);
            //  the bridge comes back here with prevMenu(): a new instance,
            //  which starts from the saved stack
            return this.gotoMenu(
                this.config.callMenu,
                { extraArgs: { host: ip, port: t.port } },
                err2 => {
                    if (err2) {
                        this.calling = false;
                        this.client.on('key press', this._onKey);
                        this.client.log.warn(
                            { error: err2.message },
                            'gg_atlas: call menu'
                        );
                        this.top().draw();
                        this.status(
                            `${c.bad}The call menu is missing (${this.config.callMenu}).`
                        );
                    }
                }
            );
        });
    }
};

//  for tests
exports._isPrivateIp = isPrivateIp;
exports._mapCell = mapCell;
exports._parseMapArt = parseMapArt;
