/* jslint node: true */
'use strict';

//
//  gg_fileboard: a file area index for ENiGMA½.
//
//  It is to the file base what lampboard (NuSkooler's enigma-bbs-lampboard)
//  is to the message base: a table of every area the caller can read, with
//  how many files it holds, how much space they take, how many are new to
//  the caller and when the last one arrived. Enter opens the area -- only
//  its new files, if it has any.
//
//  It is modelled on lampboard (the same %TV view, the same keys, the same
//  help page; BSD-2), but the code is its own: the file side needs less (no
//  "to you" column, file areas have no conferences) and the data lives
//  elsewhere.
//
//  NEW FILES, the delicate part. ENiGMA keeps ONE pointer per user for the
//  whole file base (UserProps.FileBaseLastViewedId): look at one area and
//  the "new" files of every other area are gone too, which makes a new
//  column useless on a board with many nodelist and daily areas. This mod
//  keeps its own pointers, one per area, in the user property
//  `gg_fileboard_ptrs` (JSON {areaTag: file_id}). An area with no pointer of
//  its own starts from the stock one, so at first the index says what the
//  login new scan says; from then on each area goes its own way. The stock
//  pointer is never touched: the login new scan stays as it was.
//
//  Group rows. ENiGMA's file areas have no conferences, so the group (on an
//  FTN board, the network) is worked out from the area tag: config.groups,
//  by prefix or by an explicit list.
//

const { MenuModule } = require('../../core/menu_module.js');
const { getSortedAvailableFileAreas } = require('../../core/file_base_area.js');
const { visibleFilesFilter } = require('../../core/file_base_visibility.js');
const FileEntry = require('../../core/file_entry.js');
const FileBaseFilters = require('../../core/file_base_filter.js');
const stringFormat = require('../../core/string_format.js');
const ansi = require('../../core/ansi_term.js');
const { pipeToAnsi } = require('../../core/color_codes.js');
//  database.js fills `dbs` at startup, before mods are loaded: it is taken
//  at query time and not here, so the module also loads outside the BBS
//  (oputil, tests) without holding on to a handle that does not exist
const fileDb = () => require('../../core/database.js').dbs.file;

const async = require('async');
const _ = require('lodash');
const moment = require('moment');

exports.moduleInfo = {
    name: 'File Index',
    desc: 'File area index: files, size, new files and last upload per area',
    author: 'Guido Giorgi',
    packageName: 'cloud.gglab.enigma-bbs-fileboard',
    version: '1.1.0',
};

const FormName = 'main';
const FormId = 0;

const MciViewIds = {
    table: 1, //  %TV1  the table
    status: 2, //  %TL2  status line
    areaDesc: 3, //  %TL3  description of the focused area
    customRangeStart: 10, //  %TL10+
};

//  the user property holding this mod's per-area pointers
const PointerProp = 'gg_fileboard_ptrs';

const noop = () => {};

//
//  Menu defaults. Override them in the menu's `config`, or in theme.hjson
//  under customization.menus.<menu>.config.
//
const ConfigDefaults = Object.freeze({
    art: Object.freeze({ main: 'FILEBRD', help: 'FILEBRDHLP' }),
    //  lists a whole area (as the stock "browse by area" does)
    fileListMenu: 'fileBaseListEntries',
    //  lists a set of file IDs (as the stock new file scan does)
    newFileListMenu: 'newScanFileBaseList',
    //  the stock file base menu: upload, download queue, filters
    fileMenu: 'fileBaseMainMenu',
    hideNoNew: false,
    snapToNew: true,
    confirmMarkSeen: true,
    omitFileAreaTags: Object.freeze([]),
    newIndicator: 'NEW',
    //  Group rows: the first group that matches an area wins, and this is
    //  their order on screen. `areas` lists tags, `prefix` takes them by
    //  prefix; areas matching none go under otherGroupName. For example:
    //    groups: [
    //      { name: 'FidoNet', areas: [ 'fidonews', 'nodelist' ] },
    //      { name: 'fsxNet', prefix: 'fsx_' },
    //    ]
    groups: Object.freeze([]),
    otherGroupName: 'File Areas',
    //  undefined: the theme's format (MenuModule.getDateTimeFormat())
    dateTimeFormat: undefined,
    neverText: 'never',
    lastUploadLineFormat: '|08Last upload |07{lastUpload}',
    areaDescFormat: '{areaDesc}',
    statusIdleFormat: '{newAreaCount} of {areaCount} areas have new files',
    noNewText: 'No new files',
    noMoreNewText: 'No other areas with new files',
    noFilesText: '{areaName} has no files',
    markSeenConfirmFormat: 'Mark {areaName} seen?',
    confirmSuffix: ' |08[|15y|08/|15N|08] ',
    markedSeenFormat: 'Marked {areaName} seen',
    unmarkConfirmFormat: 'Show {areaName} as new again?',
    unmarkedFormat: '{areaName} is new again: {newCount} file(s)',
    neverMarkedText: '{areaName} was never marked seen',
    rescanFormat: 'Re-scanned: {changed} area(s) changed',
    filterOnText: 'Only areas with new files',
    filterOffText: 'All areas shown',
    sortFormat: 'Sorted by {sortLabel} {sortOrderText}',
    sortAscText: 'ascending',
    sortDescText: 'descending',
    moduleOrderText: 'board order',
    emptyText: '|08No file areas to show',
    emptyNoNewText: '|08No new files',
    unsupportedTerminalText: 'The file index needs an ANSI terminal.',
    menuUnavailableText: 'That area cannot be opened right now.',
});

//  formats of the %TL10+ views (the sysop adds more)
const InfoFormatDefaults = Object.freeze({
    10: '{lastUploadLine}',
    11: '|07{sortText}',
    12: '|07{filterText}',
});

//
//  The table. Layered, lowest first: the view's own defaults < these < the
//  menu's mci.TV1 < the theme's mci.TV1.
//
const TableDefaults = Object.freeze({
    header: true,
    headerSGR: '|00|15',
    separator: ' |08│ ',
    focusSGR: '|00|17',
    sortable: Object.freeze(['area', 'files', 'size', 'new', 'last']),
    columnOrder: Object.freeze(['flag', 'area', 'files', 'size', 'new', 'last']),
    columns: Object.freeze({
        flag: { field: 'newIndicator', width: 3, sgr: '|15' },
        area: { field: 'areaName', label: 'Area', width: 'fill', textOverflow: '..' },
        files: {
            field: 'files',
            label: 'Files',
            type: 'number',
            width: 5,
            format: '{value:,}',
            sortOrder: 'desc',
        },
        size: {
            field: 'bytes',
            label: 'Size',
            type: 'number',
            width: 8,
            format: '{value!sizeWholeWithAbbr}',
            nullText: '|08-',
            minTermWidth: 72,
            sortOrder: 'desc',
        },
        new: {
            field: 'newCount',
            label: 'New',
            type: 'number',
            width: 4,
            sgr: '|08',
            sortOrder: 'desc',
            rules: [{ when: '> 0', sgr: '|15' }, { when: '= 0', text: '-' }],
        },
        last: {
            field: 'lastTs',
            label: 'Last',
            type: 'date',
            dateFormat: 'DD MMM YY',
            width: 9,
            nullText: '|08never',
            minTermWidth: 64,
            sortOrder: 'desc',
        },
    }),
    group: { format: '|08───── |11{groupName} ', fillChar: '|08─' },
    //  an area with new files is lit
    stateSGR: { new: '|11' },
});

//  ---------------------------------------------------------------- helpers

function isAreaRow(row) {
    return !!row && 'object' === typeof row && 'group' !== row.kind;
}

function toCount(v) {
    const n = Number(v);
    return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

function toDate(v) {
    if (v instanceof Date) {
        return isNaN(v.getTime()) ? null : v;
    }
    if (('string' === typeof v && '' !== v) || 'number' === typeof v) {
        const d = new Date(v);
        return isNaN(d.getTime()) ? null : d;
    }
    return null;
}

//  an area's group name, by config.groups
function groupNameFor(areaTag, groups, otherName) {
    const found = (Array.isArray(groups) ? groups : []).find(g => {
        if (!g) {
            return false;
        }
        if (Array.isArray(g.areas) && g.areas.includes(areaTag)) {
            return true;
        }
        return (
            'string' === typeof g.prefix && g.prefix && areaTag.startsWith(g.prefix)
        );
    });
    return found ? found.name : otherName;
}

exports.getModule = class FileboardModule extends MenuModule {
    constructor(options) {
        super(options);

        //  menuConfig is the theme's shared, cached object: the merged copy
        //  lives here and menuConfig is never written. ConfigDefaults is
        //  cloned first: it is frozen, and below a bad key in the menu is
        //  replaced with the default rather than break the screen
        this.config = _.defaultsDeep(
            {},
            this.menuConfig.config || {},
            _.cloneDeep(ConfigDefaults)
        );
        if (!_.isPlainObject(this.config.art)) {
            this.config.art = _.cloneDeep(ConfigDefaults.art);
        }
        ['main', 'help'].forEach(k => {
            if ('string' !== typeof this.config.art[k] || !this.config.art[k]) {
                this.config.art[k] = ConfigDefaults.art[k];
            }
        });
        this.config.omitFileAreaTags = _.castArray(this.config.omitFileAreaTags || []);

        this.hideNoNew = !!this.config.hideNoNew;
        this.sortChanged = false;
        this.userSort = undefined;
        this.savedState = null;
        this.rows = [];
        this.totals = null;
        this.statusMessage = null;
        this.areaData = {};

        this.menuMethods = {
            openArea: (formData, extraArgs, cb) => this.openArea(true, cb),
            openAllFiles: (formData, extraArgs, cb) => this.openArea(false, cb),
            nextNew: (formData, extraArgs, cb) => this.nextNew(cb),
            toggleFilter: (formData, extraArgs, cb) => this.toggleFilter(cb),
            markSeen: (formData, extraArgs, cb) => this.markSeen(cb),
            unmarkSeen: (formData, extraArgs, cb) => this.unmarkSeen(cb),
            rescan: (formData, extraArgs, cb) => this.rescan(cb),
            cycleSort: (formData, extraArgs, cb) => this.cycleSort(cb),
            toggleSortOrder: (formData, extraArgs, cb) => this.toggleSortOrder(cb),
            help: (formData, extraArgs, cb) => this.help(cb),
            quit: (formData, extraArgs, cb) => this.prevMenu(cb),
        };
    }

    //  ------------------------------------------------------------ lifecycle

    //
    //  While the help page or a y/N question is up, the mod has its own key
    //  listener: the key that dismisses an interruption (a node message, say)
    //  would also close the help or answer the question. So interruptions
    //  wait, as in lampboard and in the core's sysop_chat.
    //
    attemptInterruptNow(interruptItem, cb) {
        if (this.helpActive || this.confirmHandler) {
            return cb(null, false);
        }
        return super.attemptInterruptNow(interruptItem, cb);
    }

    getDefaultCustomInfoFormats(formName) {
        return FormName === formName ? Object.assign({}, InfoFormatDefaults) : {};
    }

    getSaveState() {
        const tv = this.table();
        const focused = tv ? tv.getFocusedItem() : null;
        return {
            hideNoNew: this.hideNoNew,
            sortChanged: this.sortChanged,
            userSort: this.sortChanged ? this.userSort : undefined,
            focusKey: focused ? focused.key : undefined,
            focusIndex: tv ? tv.focusedItemIndex : undefined,
        };
    }

    //  runs before enter(), on coming back from a file list (a new instance)
    restoreSavedState(savedState) {
        const saved = savedState || {};
        this.savedState = saved;
        if (undefined !== saved.hideNoNew) {
            this.hideNoNew = !!saved.hideNoNew;
        }
        if (saved.sortChanged) {
            this.sortChanged = true;
            this.userSort = saved.userSort;
        }
    }

    enter() {
        if (!this.isAnsiCaller()) {
            return this.leaveUnsupported();
        }
        return super.enter();
    }

    leave() {
        //  callbacks still in flight must not draw over the next menu, nor
        //  take the keyboard back
        this.left = true;
        this.helpActive = false;
        this.removeConfirmHandler();
        this.removeHelpHandler();
        super.leave();
    }

    isAnsiCaller() {
        const term = this.client.term || {};
        const emulation = term.emulation;
        return 'ansi' === (emulation ? emulation.name : 'ansi');
    }

    leaveUnsupported() {
        const emulation = this.client.term && this.client.term.emulation;
        this.client.log.debug(
            { emulation: emulation ? emulation.name : undefined },
            'gg_fileboard: not an ANSI terminal, index skipped'
        );
        this.client.term.rawWrite(ansi.resetScreen());
        this.client.term.write(
            `${pipeToAnsi(this.config.unsupportedTerminalText, this.client)}\n`
        );
        return this.pausePrompt(() => this.prevMenu(noop));
    }

    mciReady(mciData, cb) {
        super.mciReady(mciData, err => {
            if (err) {
                return cb(err);
            }
            return this.drawMain(cb);
        });
    }

    //  ------------------------------------------------------------- drawing

    table() {
        return this.getView(FormName, MciViewIds.table);
    }

    drawMain(cb) {
        const artName = this.config.art.main;
        this.displayAsset(
            artName,
            { clearScreen: true, trailingLF: false },
            (err, artData) => {
                if (err) {
                    return cb(err);
                }

                this.prepViewController(FormName, FormId, artData.mciMap, (err, vc) => {
                    if (err) {
                        return cb(err);
                    }

                    const tv = vc.getView(MciViewIds.table);
                    if (
                        !tv ||
                        'TV' !== tv.mciCode ||
                        'function' !== typeof tv.setDefaults
                    ) {
                        return cb(
                            new Error(`gg_fileboard: art "${artName}" has no %TV1`)
                        );
                    }

                    tv.setDefaults(_.cloneDeep(TableDefaults));
                    if (this.sortChanged) {
                        if (this.userSort) {
                            tv.setSort(this.userSort.column, this.userSort.order);
                        } else {
                            tv.setSort(null);
                        }
                    }
                    this.bindTableEvents();

                    const show = err => {
                        if (this.left) {
                            return cb(null);
                        }
                        if (err) {
                            this.client.log.warn(
                                { error: err.message },
                                'gg_fileboard: cannot read the file areas'
                            );
                        }
                        this.applyRows({ initial: true });
                        if (err) {
                            this.setStatus(`Error: ${err.message}`);
                        }
                        return cb(null);
                    };

                    return this.loadData(show);
                });
            }
        );
    }

    bindTableEvents() {
        const tv = this.table();
        if (!tv) {
            return;
        }
        if (this.onIndexUpdate) {
            tv.removeListener('index update', this.onIndexUpdate);
        }
        this.onIndexUpdate = () => {
            this.statusMessage = null;
            this.updateInfo();
        };
        tv.on('index update', this.onIndexUpdate);
    }

    applyRows(options = {}) {
        const tv = this.table();
        if (!tv) {
            return;
        }

        tv.setDefaults({ emptyText: this.emptyText() });
        tv.setItems(this.rows, { keepFocus: !!options.keepFocus });
        tv.redraw();

        if (options.initial) {
            const saved = this.savedState || {};
            const wanted =
                (saved.seen && saved.seen.areaTag) || saved.focusKey || undefined;
            let index = -1;
            if (wanted) {
                index = tv.findIndex(r => isAreaRow(r) && r.key === wanted);
            }
            if (-1 === index && this.config.snapToNew) {
                index = tv.findIndex(r => isAreaRow(r) && r.newCount > 0);
            }
            if (-1 === index && _.isNumber(saved.focusIndex)) {
                index = saved.focusIndex;
            }
            if (index > -1 && index !== tv.focusedItemIndex) {
                tv.setFocusItemIndex(index);
            }
            //  the area just read has nothing new left: on to the next one
            //  that has
            if (wanted && this.config.snapToNew) {
                this.snapAfterChange();
            }
        }

        this.updateInfo();
    }

    emptyText() {
        const totals = this.totals || {};
        return this.hideNoNew && totals.areaCount > 0
            ? this.config.emptyNoNewText
            : this.config.emptyText;
    }

    //  ---------------------------------------------------------------- data

    //  the areas the caller can read, in board order
    listAreas() {
        const omit = this.config.omitFileAreaTags;
        return getSortedAvailableFileAreas(this.client).filter(
            a => a && a.areaTag && !omit.includes(a.areaTag)
        );
    }

    //
    //  Files, space, highest ID and last upload of every area: one query, as
    //  in file_base_area.getAreaStats(). That one keeps its result in a
    //  system stat refreshed by a scheduled event; here it is computed
    //  instead of read, which takes milliseconds (6 ms for 1,400 files) and
    //  does not depend on when the event last ran. LEFT JOIN, so a file with
    //  no byte_size is still counted (with no size).
    //
    readAreaTotals() {
        const totals = {};
        try {
            fileDb()
                .prepare(
                    `SELECT f.area_tag,
                            COUNT(f.file_id) AS files,
                            MAX(f.file_id) AS max_id,
                            MAX(f.upload_timestamp) AS last_ts,
                            SUM(CAST(m.meta_value AS INTEGER)) AS bytes
                    FROM file f
                    LEFT JOIN file_meta m
                        ON m.file_id = f.file_id AND m.meta_name = 'byte_size'
                    GROUP BY f.area_tag;`
                )
                .all()
                .forEach(row => {
                    totals[row.area_tag] = {
                        files: toCount(row.files),
                        maxId: toCount(row.max_id),
                        lastTs: toDate(row.last_ts),
                        bytes: toCount(row.bytes) || null,
                    };
                });
        } catch (e) {
            this.client.log.warn(
                { error: e.message },
                'gg_fileboard: cannot count the files per area'
            );
        }
        return totals;
    }

    //  this mod's pointers, one per area (JSON in the user property)
    pointers() {
        if (!this.ptrs) {
            let stored = {};
            try {
                const raw = this.client.user.getProperty(PointerProp);
                if (raw) {
                    const parsed = JSON.parse(raw);
                    if (parsed && 'object' === typeof parsed) {
                        stored = parsed;
                    }
                }
            } catch (e) {
                this.client.log.warn(
                    { error: e.message },
                    'gg_fileboard: unreadable pointers, starting from the stock one'
                );
            }
            this.ptrs = stored;
        }
        return this.ptrs;
    }

    //  an area's pointer: its own, or the stock one if it has none yet
    pointerFor(areaTag) {
        const mine = this.pointers()[areaTag];
        if (_.isNumber(mine) && mine >= 0) {
            return mine;
        }
        const n = Number(mine);
        if (Number.isFinite(n) && n >= 0) {
            return Math.floor(n);
        }
        return FileBaseFilters.getFileBaseLastViewedFileIdByUser(this.client.user);
    }

    //  drops an area's pointer: it goes back to the stock one, so the area
    //  is unseen again (undoes M)
    clearPointer(areaTag, cb) {
        const ptrs = this.pointers();
        if (!(areaTag in ptrs)) {
            return cb(null);
        }
        delete ptrs[areaTag];
        return this.client.user.persistProperty(
            PointerProp,
            JSON.stringify(ptrs),
            err => {
                if (err) {
                    this.client.log.warn(
                        { areaTag, error: err.message },
                        'gg_fileboard: cannot clear the pointer'
                    );
                }
                return cb(null);
            }
        );
    }

    setPointer(areaTag, fileId, cb) {
        const ptrs = this.pointers();
        const now = toCount(fileId);
        if (toCount(ptrs[areaTag]) >= now && _.isNumber(ptrs[areaTag])) {
            return cb(null);
        }
        ptrs[areaTag] = now;
        return this.client.user.persistProperty(
            PointerProp,
            JSON.stringify(ptrs),
            err => {
                if (err) {
                    this.client.log.warn(
                        { areaTag, error: err.message },
                        'gg_fileboard: cannot save the pointer'
                    );
                }
                return cb(null);
            }
        );
    }

    //
    //  Everything the table needs. New files are asked for area by area with
    //  FileEntry.findFiles(), which applies the visibility filter (#291:
    //  infected entries hidden from this user are not "new" to them) and
    //  returns the IDs, used to open the area on its new files only.
    //
    loadData(cb) {
        let areas;
        try {
            areas = this.listAreas();
        } catch (e) {
            return cb(e);
        }

        const totals = this.readAreaTotals();
        const data = {};

        async.eachSeries(
            areas,
            (area, next) => {
                const tag = area.areaTag;
                const ptr = this.pointerFor(tag);
                const totalsForArea = totals[tag] || {};
                FileEntry.findFiles(
                    visibleFilesFilter(this.client, {
                        areaTag: tag,
                        newerThanFileId: ptr,
                        order: 'ascending',
                    }),
                    (err, fileIds) => {
                        if (this.left) {
                            return next(new Error('left'));
                        }
                        if (err) {
                            this.client.log.warn(
                                { areaTag: tag, error: err.message },
                                'gg_fileboard: cannot count the new files'
                            );
                        }
                        const ids = Array.isArray(fileIds) ? fileIds : [];
                        data[tag] = {
                            area,
                            files: toCount(totalsForArea.files),
                            maxId: toCount(totalsForArea.maxId),
                            lastTs: totalsForArea.lastTs || null,
                            bytes: totalsForArea.bytes || null,
                            newCount: ids.length,
                            newIds: ids,
                        };
                        return next(null);
                    }
                );
            },
            err => {
                if (err && 'left' === err.message) {
                    return cb(null);
                }
                this.areas = areas;
                this.areaData = data;
                this.rebuild();
                return cb(null);
            }
        );
    }

    //  the table rows: one group row, then its areas
    rebuild() {
        const groups = [];
        const byName = new Map();

        (this.areas || []).forEach(area => {
            const d = this.areaData[area.areaTag];
            if (!d) {
                return;
            }
            if (this.hideNoNew && 0 === d.newCount) {
                return;
            }
            const name = groupNameFor(
                area.areaTag,
                this.config.groups,
                this.config.otherGroupName
            );
            if (!byName.has(name)) {
                const g = { name, rows: [] };
                byName.set(name, g);
                groups.push(g);
            }
            byName.get(name).rows.push({
                key: area.areaTag,
                data: area.areaTag,
                areaTag: area.areaTag,
                areaName: area.name || area.areaTag,
                areaDesc: area.desc || '',
                groupName: name,
                files: d.files,
                bytes: d.bytes,
                newCount: d.newCount,
                lastTs: d.lastTs,
                newIndicator: d.newCount > 0 ? this.config.newIndicator : '',
                state: d.newCount > 0 ? 'new' : null,
            });
        });

        //  groups in config.groups order, the rest last
        const order = (Array.isArray(this.config.groups) ? this.config.groups : []).map(
            g => (g ? g.name : '')
        );
        groups.sort((a, b) => {
            const ia = order.indexOf(a.name);
            const ib = order.indexOf(b.name);
            return (ia < 0 ? order.length : ia) - (ib < 0 ? order.length : ib);
        });

        const rows = [];
        let areaCount = 0;
        let newAreaCount = 0;
        let totalNew = 0;
        let totalFiles = 0;

        groups.forEach(g => {
            const areasWithNew = g.rows.filter(r => r.newCount > 0).length;
            const groupNew = g.rows.reduce((n, r) => n + r.newCount, 0);
            rows.push({
                kind: 'group',
                key: `@grp:${g.name}`,
                groupName: g.name,
                areaCount: g.rows.length,
                newAreaCount: areasWithNew,
                newCount: groupNew,
                state: areasWithNew > 0 ? 'new' : null,
            });
            g.rows.forEach(r => {
                rows.push(r);
                areaCount += 1;
                totalFiles += r.files;
                totalNew += r.newCount;
                if (r.newCount > 0) {
                    newAreaCount += 1;
                }
            });
        });

        this.rows = rows;
        this.totals = { areaCount, newAreaCount, totalNew, totalFiles };
    }

    //  after a re-count: redraws only the rows that changed; returns how many
    refreshRows() {
        const tv = this.table();
        const prevRows = tv ? tv.getItems() : [];
        const prevByKey = new Map(prevRows.map(r => [r.key, r]));
        const prevKeys = prevRows
            .filter(isAreaRow)
            .map(r => r.key)
            .sort();

        this.rebuild();

        const fields = ['files', 'bytes', 'newCount', 'lastTs', 'newIndicator', 'state'];
        const patchOf = (before, after) => {
            if (!before) {
                return null;
            }
            const patch = {};
            fields.forEach(k => {
                const a = before[k] instanceof Date ? before[k].getTime() : before[k];
                const b = after[k] instanceof Date ? after[k].getTime() : after[k];
                if (a !== b) {
                    patch[k] = after[k];
                }
            });
            return Object.keys(patch).length > 0 ? patch : null;
        };

        let changed = 0;
        const nextKeys = new Set(this.rows.filter(isAreaRow).map(r => r.key));
        this.rows.forEach(r => {
            if (isAreaRow(r) && patchOf(prevByKey.get(r.key), r)) {
                changed += 1;
            }
        });
        prevRows.forEach(r => {
            if (isAreaRow(r) && !nextKeys.has(r.key)) {
                changed += 1;
            }
        });

        if (!tv) {
            return changed;
        }

        const sameKeys =
            JSON.stringify(prevKeys) ===
            JSON.stringify(this.rows.filter(isAreaRow).map(r => r.key).sort());
        if (this.hideNoNew || !sameKeys) {
            this.applyRows({ keepFocus: true });
            return changed;
        }

        this.rows.forEach(r => {
            const patch = patchOf(prevByKey.get(r.key), r);
            if (patch) {
                tv.updateItem(r.key, patch);
            }
        });
        tv.setDefaults({ emptyText: this.emptyText() });

        //  updateItem() does not re-sort: with a sort in force it is applied
        //  again, or the screen would keep the old order
        const sort = tv.getSort();
        if (changed > 0 && sort) {
            tv.setSort(sort.column, sort.order);
        }
        return changed;
    }

    //  ---------------------------------------------------- status and views

    setStatus(text) {
        this.statusMessage = text;
        this.drawStatus();
    }

    drawStatus() {
        const view = this.getView(FormName, MciViewIds.status);
        if (!view) {
            return;
        }
        const fields = this.fields();
        let text;
        if (null !== this.statusMessage && undefined !== this.statusMessage) {
            text = this.statusMessage;
        } else if (!this.totals || 0 === this.totals.totalNew) {
            text = this.format(this.config.noNewText, fields);
        } else {
            text = this.format(this.config.statusIdleFormat, fields);
        }
        view.setText(text);
    }

    updateInfo() {
        const fields = this.fields();
        const descView = this.getView(FormName, MciViewIds.areaDesc);
        if (descView) {
            descView.setText(this.format(this.config.areaDescFormat, fields));
        }
        this.drawStatus();
        this.updateCustomViewTextsWithFilter(
            FormName,
            MciViewIds.customRangeStart,
            fields
        );
    }

    format(fmt, obj) {
        return stringFormat(fmt || '', obj || {}, { client: this.client });
    }

    sortText(tv) {
        tv = tv || this.table();
        const sort = tv ? tv.getSort() : null;
        let label = this.config.moduleOrderText;
        let orderText = '';
        if (sort && sort.column) {
            const cfg = tv ? tv.getConfig() || {} : {};
            const col = (cfg.columns || {})[sort.column];
            label = (col && col.label) || sort.column;
            orderText =
                'desc' === sort.order
                    ? this.config.sortDescText
                    : this.config.sortAscText;
        }
        return this.format(this.config.sortFormat, {
            sortLabel: label,
            sortOrderText: orderText,
        }).trim();
    }

    fields() {
        const tv = this.table();
        const row = tv ? tv.getFocusedItem() : null;
        const area = isAreaRow(row) ? row : null;
        const dateTimeFormat = this.config.dateTimeFormat || this.getDateTimeFormat();
        const lastUpload = area
            ? area.lastTs
                ? moment(area.lastTs).format(dateTimeFormat)
                : this.config.neverText
            : '';
        const totals = this.totals || {};
        const fields = {
            areaTag: area ? area.areaTag : '',
            areaName: area ? area.areaName : '',
            areaDesc: area ? area.areaDesc : '',
            groupName: area ? area.groupName : '',
            files: area ? area.files : '',
            bytes: area && null !== area.bytes ? area.bytes : '',
            newCount: area ? area.newCount : '',
            newIndicator: area ? area.newIndicator : '',
            lastUpload,
            areaCount: totals.areaCount || 0,
            newAreaCount: totals.newAreaCount || 0,
            totalNew: totals.totalNew || 0,
            totalFiles: totals.totalFiles || 0,
            filterText: this.hideNoNew
                ? this.config.filterOnText
                : this.config.filterOffText,
            sortText: tv ? this.sortText(tv) : '',
        };
        fields.lastUploadLine = area
            ? this.format(this.config.lastUploadLineFormat, fields)
            : '';
        return fields;
    }

    //  ------------------------------------------------------------- actions

    //
    //  Opens the focused area. |newOnly|: if it has new files, list only
    //  those (as the stock new scan does, by a list of IDs); otherwise the
    //  whole area, by filter, as "browse by area" does.
    //
    openArea(newOnly, cb) {
        const tv = this.table();
        const row = tv ? tv.getFocusedItem() : null;
        if (!isAreaRow(row)) {
            return cb(null);
        }
        const fields = this.fields();
        const d = this.areaData[row.areaTag] || {};

        if (0 === row.files) {
            this.setStatus(this.format(this.config.noFilesText, fields));
            return cb(null);
        }

        //  Opening an area does NOT move its pointer. Version 1.0.0 did, and
        //  just going in and out was enough to lose the area's new files,
        //  with no way back. The pointer moves only with M (mark seen) and
        //  U (unseen again), which are explicit and undo each other.
        const listNew = newOnly && row.newCount > 0;
        const menuName = listNew
            ? this.config.newFileListMenu
            : this.config.fileListMenu;
        const menuOpts = listNew
            ? { extraArgs: { fileList: d.newIds } }
            : { extraArgs: { filterCriteria: { areaTag: row.areaTag } } };

        this.gotoMenu(menuName, menuOpts, err => {
            if (err) {
                this.client.log.warn(
                    { menuName, areaTag: row.areaTag, error: err.message },
                    'gg_fileboard: cannot open the file list'
                );
                if (!this.left) {
                    this.setStatus(
                        this.format(this.config.menuUnavailableText, fields)
                    );
                }
            }
        });
        return cb(null);
    }

    nextNew(cb) {
        const tv = this.table();
        if (!tv) {
            return cb(null);
        }
        const before = tv.focusedItemIndex;
        const index = tv.focusNextMatching(r => isAreaRow(r) && r.newCount > 0, {
            wrap: true,
        });
        if (-1 === index || index === before) {
            this.setStatus(this.format(this.config.noMoreNewText, this.fields()));
        }
        return cb(null);
    }

    toggleFilter(cb) {
        this.hideNoNew = !this.hideNoNew;
        this.rebuild();
        this.applyRows({ keepFocus: true });
        this.setStatus(this.fields().filterText);
        return cb(null);
    }

    cycleSort(cb) {
        const tv = this.table();
        if (!tv) {
            return cb(null);
        }
        tv.cycleSort();
        this.noteSortChange(tv);
        return cb(null);
    }

    toggleSortOrder(cb) {
        const tv = this.table();
        if (!tv) {
            return cb(null);
        }
        if (tv.getSort()) {
            tv.toggleSortOrder();
            this.noteSortChange(tv);
        } else {
            this.setStatus(this.sortText(tv));
        }
        return cb(null);
    }

    noteSortChange(tv) {
        this.sortChanged = true;
        this.userSort = tv.getSort() || undefined;
        this.updateInfo();
        this.setStatus(this.sortText(tv));
    }

    markSeen(cb) {
        const tv = this.table();
        const row = tv ? tv.getFocusedItem() : null;
        if (!isAreaRow(row)) {
            return cb(null);
        }
        if (0 === row.newCount) {
            this.setStatus(this.format(this.config.noNewText, this.fields()));
            return cb(null);
        }

        if (!this.config.confirmMarkSeen) {
            this.doMarkSeen(row);
            return cb(null);
        }

        const fields = this.fields();
        const question =
            this.format(this.config.markSeenConfirmFormat, fields) +
            this.format(this.config.confirmSuffix, fields);
        this.confirm(question, yes => {
            if (yes) {
                return this.doMarkSeen(row);
            }
            this.statusMessage = null;
            this.drawStatus();
        });
        return cb(null);
    }

    doMarkSeen(row) {
        const fields = this.fields();
        const d = this.areaData[row.areaTag] || {};
        this.setPointer(row.areaTag, d.maxId || 0, () => {
            if (this.left) {
                return;
            }
            const data = this.areaData[row.areaTag];
            if (data) {
                data.newCount = 0;
                data.newIds = [];
            }
            this.refreshRows();
            this.snapAfterChange();
            this.updateInfo();
            this.setStatus(this.format(this.config.markedSeenFormat, fields));
        });
    }

    //
    //  U, the opposite of M: drops the area's pointer, so the area is unseen
    //  again. Without it a pointer moved by mistake could not be moved back
    //  from inside the BBS.
    //
    unmarkSeen(cb) {
        const tv = this.table();
        const row = tv ? tv.getFocusedItem() : null;
        if (!isAreaRow(row)) {
            return cb(null);
        }
        if (!(row.areaTag in this.pointers())) {
            this.setStatus(this.format(this.config.neverMarkedText, this.fields()));
            return cb(null);
        }

        if (!this.config.confirmMarkSeen) {
            this.doUnmarkSeen(row);
            return cb(null);
        }

        const fields = this.fields();
        const question =
            this.format(this.config.unmarkConfirmFormat, fields) +
            this.format(this.config.confirmSuffix, fields);
        this.confirm(question, yes => {
            if (yes) {
                return this.doUnmarkSeen(row);
            }
            this.statusMessage = null;
            this.drawStatus();
        });
        return cb(null);
    }

    //  with the pointer gone, the area's new files are counted again (the
    //  visibility filter decides what is new to this user)
    doUnmarkSeen(row) {
        const areaTag = row.areaTag;
        this.clearPointer(areaTag, () => {
            if (this.left) {
                return;
            }
            this.loadData(() => {
                if (this.left) {
                    return;
                }
                this.applyRows({ keepFocus: true });
                const data = this.areaData[areaTag] || {};
                const fields = Object.assign({}, this.fields(), {
                    areaName: row.areaName,
                    newCount: data.newCount || 0,
                });
                this.setStatus(this.format(this.config.unmarkedFormat, fields));
            });
        });
    }

    //  the focused area has nothing new left: on to the next one that has
    snapAfterChange() {
        const tv = this.table();
        if (!tv || !this.config.snapToNew) {
            return;
        }
        const focused = tv.getFocusedItem();
        if (isAreaRow(focused) && focused.newCount > 0) {
            return;
        }
        tv.focusNextMatching(r => isAreaRow(r) && r.newCount > 0, { wrap: true });
    }

    rescan(cb) {
        this.loadData(() => {
            if (this.left) {
                return cb(null);
            }
            const changed = this.refreshRows();
            this.updateInfo();
            this.setStatus(this.format(this.config.rescanFormat, { changed }));
            return cb(null);
        });
    }

    help(cb) {
        const vc = this.viewControllers[FormName];
        if (!vc || this.left) {
            return cb(null);
        }
        this.helpActive = true;
        vc.setFocus(false);
        this.displayAsset(
            this.config.art.help,
            { clearScreen: true, trailingLF: false },
            err => {
                if (this.left) {
                    return;
                }
                if (err) {
                    this.client.log.warn(
                        { art: this.config.art.help, error: err.message },
                        'gg_fileboard: cannot show the help page'
                    );
                    return this.redrawMain();
                }
                //  any key goes back: a listener of our own (not
                //  waitForKeyPress()), so leave() can remove it
                this.removeHelpHandler();
                this.helpKeyHandler = () => {
                    this.removeHelpHandler();
                    if (!this.left) {
                        this.redrawMain();
                    }
                };
                this.client.on('key press', this.helpKeyHandler);
            }
        );
        return cb(null);
    }

    removeHelpHandler() {
        if (this.helpKeyHandler) {
            this.client.removeListener('key press', this.helpKeyHandler);
            this.helpKeyHandler = null;
        }
    }

    //  the index again, as it was (after the help page)
    redrawMain() {
        const vc = this.viewControllers[FormName];
        if (this.left || !vc) {
            return;
        }
        this.displayAsset(
            this.config.art.main,
            { clearScreen: true, trailingLF: false },
            () => {
                if (this.left) {
                    return;
                }
                vc.redrawAll();
                vc.setFocus(true);
                //  setFocus(false) removed the views' listeners
                this.bindTableEvents();
                this.updateInfo();
                this.helpActive = false;
            }
        );
    }

    //  a y/N question in %TL2 (as the WFC asks): the form loses focus, one
    //  key answers
    confirm(question, cb) {
        const vc = this.viewControllers[FormName];
        if (!vc) {
            return;
        }
        vc.setFocus(false);
        this.removeConfirmHandler();

        const statusView = this.getView(FormName, MciViewIds.status);
        if (statusView) {
            this.statusMessage = question;
            statusView.setText(question);
        } else {
            const row = this.client.term.termHeight || 24;
            this.client.term.rawWrite(
                `${ansi.goto(row, 1)}${ansi.eraseLine()}${pipeToAnsi(
                    question,
                    this.client
                )}`
            );
        }

        this.confirmHandler = ch => {
            this.removeConfirmHandler();
            if (!statusView) {
                this.client.term.rawWrite(
                    `${ansi.goto(this.client.term.termHeight || 24, 1)}${ansi.eraseLine()}`
                );
            }
            vc.setFocus(true);
            this.bindTableEvents();
            return cb('string' === typeof ch && 'y' === ch.toLowerCase());
        };
        this.client.on('key press', this.confirmHandler);
    }

    removeConfirmHandler() {
        if (this.confirmHandler) {
            this.client.removeListener('key press', this.confirmHandler);
            this.confirmHandler = null;
        }
    }
};
