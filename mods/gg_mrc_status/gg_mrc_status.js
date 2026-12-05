/* jslint node: true */
'use strict';

//
//  MRC Status — a menu module that fills a small "MRC network status" panel
//  (boards / rooms / users / activity) on any menu, the way Mystic's
//  mrc_stat MPL script does.
//
//  It asks the local MRC multiplexer (core/servers/chat/mrc_multiplexer.js)
//  for STATS, which the central MRC server answers with four numbers, and
//  writes them into plain text views declared in the art.
//
//  Modelled on mrc_stat1.mps by StackFault (Phenom Productions) for Mystic.
//

const { MenuModule } = require('../../core/menu_module.js');
const Config = require('../../core/config.js').get;

const net = require('net');
const _ = require('lodash');

exports.moduleInfo = {
    name: 'MRC Status',
    desc: 'MRC network status panel: boards, rooms, users and activity',
    author: 'Guido Giorgi',
    packageName: 'cloud.gglab.enigma-bbs-mrc-status',
    version: '1.0.0',
};

//  Default view IDs. Override per menu with config.mrcStatus.views.
const DefaultViews = {
    status: 12, //  ONLINE / OFFLINE
    boards: 13,
    rooms: 14,
    users: 15,
    activity: 16, //  indicator character, not the raw level
};

//  Same ladder core/mrc.js uses when the config gives none
const DefaultIndicators = [' ', '░', '▒', '▓'];

//  Renegade pipe codes, the dialect ENiGMA uses everywhere: |15 bright white,
//  |18 green background, |20 red background (see core/pipe_codes.js).
const DefaultColors = {
    online: '|15|18', //  white on green
    offline: '|15|20', //  white on red
    waiting: '|15|16', //  white on black
    values: '|15', //  bright white numbers
};

const Handshake = '--DUDE-ITS--';
const MinIntervalSeconds = 10;

exports.getModule = class MrcStatusModule extends MenuModule {
    constructor(options) {
        super(options);

        const cfg = _.get(this, 'menuConfig.config.mrcStatus', {});

        this.mrcViews = Object.assign({}, DefaultViews, cfg.views);
        this.mrcLabels = Object.assign(
            { online: 'ONLINE', offline: 'OFFLINE', waiting: '...' },
            cfg.labels
        );
        this.mrcColors = Object.assign({}, DefaultColors, cfg.colors);
        this.mrcIndicators =
            Array.isArray(cfg.activityLevelIndicators) &&
            cfg.activityLevelIndicators.length >= 4
                ? cfg.activityLevelIndicators
                : DefaultIndicators;
        this.mrcIntervalMs =
            Math.max(
                MinIntervalSeconds,
                parseInt(cfg.updateIntervalSeconds, 10) || 60
            ) * 1000;
        //  The multiplexer sends to the MRC network as the user this
        //  connection registers as, whatever the message claims, so the
        //  default is the caller's handle.
        this.mrcAlias = cfg.alias || _.get(this, 'client.user.username', '');
        this.mrcRoom = cfg.room || 'lobby';

        this.mrc = { socket: null, timer: null, pending: '', stopped: false };
    }

    //  The menu is an ordinary one: let the standard handler build the form
    //  and the views, then start polling.
    mciReady(mciData, cb) {
        return this.standardMCIReadyHandler(mciData, err => {
            if (err) {
                return cb(err);
            }
            this._mrcStart();
            return cb(null);
        });
    }

    leave() {
        this._mrcStop();
        return super.leave();
    }

    //  ── Views ────────────────────────────────────────────────────────────

    //  The forms a menu can have: 'menu' for one with art, 'prompt' for one
    //  built from a prompt.
    _forms() {
        return ['menu', 'prompt'].filter(f => this.viewControllers[f]);
    }

    _set(name, text) {
        const id = this.mrcViews[name];
        if (!_.isNumber(id)) {
            return;
        }
        this._forms().forEach(form => this.setViewText(form, id, String(text)));
    }

    //  A full-width coloured bar: the background of a view only covers the
    //  characters written to it, so the label is padded to the view's width
    //  here rather than left to justify: center.
    _setBar(name, label, color) {
        const id = this.mrcViews[name];
        if (!_.isNumber(id)) {
            return;
        }

        const forms = this._forms();
        const view = forms.length ? this.getView(forms[0], id) : null;
        const width = _.get(view, 'dimens.width', label.length);

        let text;
        if (label.length >= width) {
            text = label.slice(0, width);
        } else {
            const left = Math.floor((width - label.length) / 2);
            text = ' '.repeat(left) + label + ' '.repeat(width - label.length - left);
        }

        this._set(name, `${color}${text}`);
    }

    _showOffline() {
        this._setBar('status', this.mrcLabels.offline, this.mrcColors.offline);
        ['boards', 'rooms', 'users', 'activity'].forEach(v => this._set(v, ''));
    }

    _showStats(boards, rooms, users, level) {
        const indicator =
            this.mrcIndicators[level] !== undefined
                ? this.mrcIndicators[level]
                : this.mrcIndicators[this.mrcIndicators.length - 1];

        const c = this.mrcColors.values;

        this._setBar('status', this.mrcLabels.online, this.mrcColors.online);
        this._set('boards', `${c}${boards}`);
        this._set('rooms', `${c}${rooms}`);
        this._set('users', `${c}${users}`);
        this._set('activity', `${c}${indicator}`);
    }

    //  ── MRC ──────────────────────────────────────────────────────────────

    _mrcStart() {
        const config = Config();

        if (true !== _.get(config, 'chatServers.mrc.enabled')) {
            return this._showOffline();
        }

        const port = parseInt(_.get(config, 'chatServers.mrc.multiplexerPort'), 10);
        if (isNaN(port)) {
            this.client.log.debug('MRC status: no multiplexer port configured');
            return this._showOffline();
        }

        if (!this.mrcAlias) {
            this.client.log.debug('MRC status: no alias to register with');
            return this._showOffline();
        }

        this._setBar('status', this.mrcLabels.waiting, this.mrcColors.waiting);

        const socket = net.createConnection({ port, host: '127.0.0.1' }, () => {
            //  register this connection, then ask once and keep asking
            socket.write(`${Handshake}|${this.mrcAlias}\n`);
            this._mrcAsk();
            this.mrc.timer = setInterval(() => this._mrcAsk(), this.mrcIntervalMs);
        });

        socket.setEncoding('ascii');

        //  a line can arrive split across reads, or several in one read
        socket.on('data', data => {
            const lines = (this.mrc.pending + data).split('\n');
            this.mrc.pending = lines.pop();
            lines.filter(Boolean).forEach(line => this._mrcLine(line));
        });

        socket.on('error', err => {
            this.client.log.debug(
                { error: err.message },
                'MRC status: multiplexer connection failed'
            );
            this._showOffline();
        });

        socket.on('close', () => {
            this._mrcClearTimer();
            if (!this.mrc.stopped) {
                this._showOffline();
            }
        });

        this.mrc.socket = socket;

        //  the caller may drop while we are connected
        this.client.once('end', () => this._mrcStop());
    }

    _mrcAsk() {
        if (!this.mrc.socket || !this.mrc.socket.writable) {
            return;
        }
        const message = {
            to_user: 'SERVER',
            to_site: '',
            to_room: this.mrcRoom,
            body: 'STATS',
            from_user: this.mrcAlias,
            from_room: this.mrcRoom,
        };
        this.mrc.socket.write(JSON.stringify(message) + '\n');
    }

    _mrcLine(line) {
        let message;
        try {
            message = JSON.parse(line);
        } catch (e) {
            return; //  not ours to worry about
        }

        if ('SERVER' !== message.from_user) {
            return;
        }

        const params = String(message.body).split(':');
        if ('STATS' !== params[0]) {
            return;
        }

        const [boards, rooms, users, level] = String(params[1] || '')
            .trim()
            .split(/\s+/)
            .map(v => parseInt(v, 10));

        if ([boards, rooms, users].some(isNaN)) {
            return;
        }

        this._showStats(boards, rooms, users, isNaN(level) ? 0 : level);
    }

    _mrcClearTimer() {
        if (this.mrc.timer) {
            clearInterval(this.mrc.timer);
            this.mrc.timer = null;
        }
    }

    _mrcStop() {
        this.mrc.stopped = true;
        this._mrcClearTimer();
        if (this.mrc.socket) {
            this.mrc.socket.destroy();
            this.mrc.socket = null;
        }
    }
};
