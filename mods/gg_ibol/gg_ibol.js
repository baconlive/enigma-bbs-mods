/* jslint node: true */
'use strict';

//
//  InterBBS OneLiners (IBOL) for ENiGMA½ -- read only
//
//  Shows the one-liners that come from the other BBSes as messages in an
//  FTN data echo (on fsxNet: FSX_DAT, addressed to IBBS1LINE). It reads no
//  files and calls nobody: the messages are already in ENiGMA's message base,
//  brought in by the normal tosser, so this mod is a query and a layout.
//
//  The format is the one of IBOL by Darryl Perry (Mystic, 2017): three kinds
//  of line in the message body, "Author:", "Source:" and one or more
//  "Oneliner:".
//
//  Two screens, as in the original:
//    a short one   the latest arrivals, with (A)dd (V)iew All (Q)uit
//    a full one    all of them, scrolled with the arrow keys
//  Both open at the bottom, on the most recent message; older ones are
//  above.
//
//  Two differences from the original, on purpose:
//
//  1) alignment. IBOL pads with ljust(20), which counts the pipe codes of a
//     BBS name as visible characters and breaks the column when a BBS signs
//     in colour. Here pad() and renderTruncate() measure the *rendered*
//     width.
//
//  2) scrolling. Instead of handing the list to an ENiGMA view, the mod
//     draws the window: every move rewrites all its lines in full, resetting
//     the colour at the start of each and padding to the edge. No leftovers,
//     and the starting point is ours.
//
//  Posting (adding your own one-liner) is not implemented: the (A)dd key
//  shows a notice instead (addNotice).
//
//  Menu methods, for actionKeys: lineUp, lineDown, pageUp, pageDown,
//  goTop, goBottom, add.
//

const { MenuModule } = require('../../core/menu_module.js');
const { dbs } = require('../../core/database.js');
const { pipeToAnsi } = require('../../core/color_codes.js');
const { pad, renderTruncate, renderStringLength } = require('../../core/string_util.js');
const { wordWrapText } = require('../../core/word_wrap.js');
const ansi = require('../../core/ansi_term.js');

const _ = require('lodash');

exports.moduleInfo = {
    name: 'InterBBS OneLiners',
    desc: 'InterBBS one-liners read from an FTN data area (IBOL format)',
    author: 'Guido Giorgi',
    packageName: 'cloud.gglab.enigma-bbs-ibol',
    version: '1.2.0',
};

const Defaults = {
    areaTag: 'fsx_dat',
    toUser: 'IBBS1LINE',
    max: 200,
    leftWidth: 20,
    //  the window inside the art's frame
    window: { top: 5, left: 2, width: 78, height: 17 },
    colors: {
        author: '|09',
        board: '|11',
        separator: '|08',
        text: '|07',
        notice: '|12',
    },
    emptyText: 'Nothing has come in from the other boards yet.',
    addNotice: 'Posting is not enabled on this system yet.',
    noticeSeconds: 4,
};

//  the lines IBOL writes in the message body -> field of the entry
const Fields = {
    'author:': 'author',
    'source:': 'board',
    'oneliner:': 'text',
};

//
//  From the message body to an entry. Anything that is not one of the three
//  known lines is ignored, which drops kludges, tear line and origin line for
//  free. Several "Oneliner:" lines are joined into one text, since IBOL
//  writes one for each line the user typed.
//
function parseBody(body) {
    if ('string' !== typeof body) {
        return null;
    }

    const entry = { author: '', board: '', text: '' };

    body.split(/\r?\n/).forEach(line => {
        const colon = line.indexOf(':');
        if (colon < 1) {
            return;
        }
        const field = Fields[line.slice(0, colon + 1).trim().toLowerCase()];
        if (!field) {
            return;
        }
        const value = line.slice(colon + 1).trim();
        if (!value) {
            return;
        }
        if ('text' === field) {
            entry.text = entry.text ? `${entry.text} ${value}` : value;
        } else if (!entry[field]) {
            entry[field] = value;
        }
    });

    //  without text there is nothing to show; author and BBS may be missing
    return entry.text ? entry : null;
}

exports.getModule = class InterBbsOnelinersModule extends MenuModule {
    constructor(options) {
        super(options);

        const cfg = _.get(this, 'menuConfig.config', {});

        this.ibol = {
            areaTag: cfg.areaTag || Defaults.areaTag,
            toUser: cfg.toUser || Defaults.toUser,
            max: Math.max(1, parseInt(cfg.max, 10) || Defaults.max),
            leftWidth: Math.max(4, parseInt(cfg.leftWidth, 10) || Defaults.leftWidth),
            colors: Object.assign({}, Defaults.colors, cfg.colors),
            emptyText: cfg.emptyText || Defaults.emptyText,
            addNotice: cfg.addNotice || Defaults.addNotice,
            noticeSeconds: parseInt(cfg.noticeSeconds, 10) || Defaults.noticeSeconds,
        };

        this.win = Object.assign({}, Defaults.window, cfg.window);
        this.lines = [];
        this.offset = 0;
        this.noticeTimer = null;

        const page = () => Math.max(1, this.win.height - 1);

        this.menuMethods = {
            lineUp: (formData, extraArgs, cb) => this.move(-1, cb),
            lineDown: (formData, extraArgs, cb) => this.move(1, cb),
            pageUp: (formData, extraArgs, cb) => this.move(-page(), cb),
            pageDown: (formData, extraArgs, cb) => this.move(page(), cb),
            goTop: (formData, extraArgs, cb) => this.move(-this.lines.length, cb),
            goBottom: (formData, extraArgs, cb) => this.move(this.lines.length, cb),
            add: (formData, extraArgs, cb) => this.showAddNotice(cb),
        };
    }

    mciReady(mciData, cb) {
        super.mciReady(mciData, err => {
            if (err) {
                return cb(err);
            }

            //  The menu art is drawn and its MCI codes found: hook a view
            //  controller to the map mciReady brings, and from then on the
            //  window is ours. The art may have no MCI codes at all, so the
            //  map can be undefined.
            return this.prepViewController('ibol', 0, mciData.menu || {}, (err, vc, wasCreated) => {
                if (err) {
                    return cb(err);
                }
                if (!wasCreated) {
                    return cb(null);
                }

                this.loadLines();
                this.offset = this.maxOffset(); //  open on the most recent
                this.drawWindow();
                return cb(null);
            });
        });
    }

    //
    //  The data area's messages addressed to IBBS1LINE, newest first. The
    //  message base is read directly: it is a pure read, and going through
    //  the real area would apply the area's ACS, which has nothing to do with
    //  this box -- it is open to everyone.
    //
    loadLines() {
        const { areaTag, toUser, max } = this.ibol;
        let entries = [];

        try {
            const rows = dbs.message
                .prepare(
                    `SELECT message
                    FROM message
                    WHERE area_tag = ? AND UPPER(to_user_name) = ?
                    ORDER BY modified_timestamp DESC
                    LIMIT ?;`
                )
                .all(areaTag, toUser.toUpperCase(), max);

            //  read newest first, shown in order of arrival: the newest ends
            //  at the bottom, where the window opens
            entries = rows
                .map(row => parseBody(row.message))
                .filter(e => e)
                .reverse();
        } catch (e) {
            //  an unreadable message base must not take the menu down
            this.client.log.warn({ error: e.message, areaTag }, 'gg_ibol: reading the InterBBS one-liners failed');
        }

        this.lines = entries.length
            ? this.layout(entries)
            : [`${this.ibol.colors.separator} ${this.ibol.emptyText}`];

        this.client.log.debug(
            { entries: entries.length, lines: this.lines.length, areaTag },
            'gg_ibol: InterBBS one-liners loaded'
        );
    }

    //
    //  Two lines per entry as in IBOL -- author above, BBS below -- with the
    //  text starting on the first and going on on the second, then a rule.
    //  Columns are measured on the rendered width, not on the string length,
    //  so somebody else's pipe codes do not shift them.
    //
    layout(entries) {
        const { leftWidth, colors } = this.ibol;
        const width = this.win.width;
        const textWidth = Math.max(10, width - leftWidth - 3);
        const blank = ' '.repeat(leftWidth);
        const out = [];

        const column = text => pad(renderTruncate(text, { length: leftWidth, omission: '' }), leftWidth);

        entries.forEach(e => {
            const parts = wordWrapText(e.text, {
                width: textWidth,
                client: this.client,
            }).wrapped;

            out.push(
                `${colors.author} ${column(e.author || 'Unknown')}${colors.separator}:${colors.text} ${parts[0] || ''}`
            );
            out.push(
                `${colors.board} ${column(e.board || 'Unknown')}${colors.separator}:${colors.text} ${parts[1] || ''}`
            );
            for (let i = 2; i < parts.length; ++i) {
                out.push(`${colors.board} ${blank}${colors.separator}:${colors.text} ${parts[i]}`);
            }

            out.push(`${colors.separator} ${'-'.repeat(width - 1)}`);
        });

        return out;
    }

    maxOffset() {
        return Math.max(0, this.lines.length - this.win.height);
    }

    //
    //  One window line: cut and padded to the *rendered* width, after a
    //  colour reset. Every rewrite covers the previous one in full, with no
    //  leftovers and no colour bleeding from one line into the next.
    //
    fullLine(text) {
        const width = this.win.width;
        const cut = renderTruncate(text || '', { length: width, omission: '' });
        const fill = Math.max(0, width - renderStringLength(cut));
        return cut + ' '.repeat(fill);
    }

    drawWindow() {
        const { top, left, height } = this.win;
        let out = '';

        for (let i = 0; i < height; ++i) {
            out +=
                ansi.goto(top + i, left) + ansi.normal() + pipeToAnsi(this.fullLine(this.lines[this.offset + i]), this.client);
        }

        //  cursor out of the window, below the frame
        out += ansi.goto(top + height, left) + ansi.normal();
        this.client.term.write(out, false);
    }

    move(delta, cb) {
        this.cancelNotice();

        const next = Math.min(this.maxOffset(), Math.max(0, this.offset + delta));
        if (next !== this.offset) {
            this.offset = next;
            this.drawWindow();
        }

        return cb(null);
    }

    //
    //  (A)dd is there because it is there on Mystic, but posting is not
    //  implemented: say so, instead of pretending.
    //
    showAddNotice(cb) {
        const { top, left, height } = this.win;
        const { colors, addNotice, noticeSeconds } = this.ibol;

        this.cancelNotice();

        this.client.term.write(
            ansi.goto(top + height - 1, left) +
                ansi.normal() +
                pipeToAnsi(this.fullLine(`${colors.notice} ${addNotice}`), this.client),
            false
        );

        this.noticeTimer = this.setMenuTimeout(() => {
            this.noticeTimer = null;
            this.drawWindow();
        }, noticeSeconds * 1000);

        return cb(null);
    }

    cancelNotice() {
        if (this.noticeTimer) {
            this.clearMenuTimeout(this.noticeTimer);
            this.noticeTimer = null;
            this.drawWindow();
        }
    }
};
