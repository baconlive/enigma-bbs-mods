/* jslint node: true */
'use strict';

//
//  Invisible login for ENiGMA½, as Mystic asks it
//
//  A step of the login sequence. To the sysop (and the groups configured)
//  it asks "Invisible login? (y/N)"; everyone else goes through without
//  seeing anything. With a yes, for this call:
//
//  - the caller is hidden from who's online (ENiGMA's NotVisible flag,
//    which lasts until logoff);
//  - the entry this login wrote in the login history goes, so the last
//    callers list does not show it, and the live "last caller" (the LC
//    MCI codes) goes back to the call before;
//  - other mods are told: the event VisibilityEvent below carries
//    { user, client, visible } once the answer is given (and for callers
//    who are not asked, as visible). gg_ilc waits for it before
//    announcing the call to the network.
//
//  ENiGMA writes the login history and fires UserLogin as soon as the
//  password checks out, before any menu: that is why the entry is taken
//  away afterwards, and why mods that announce a login should wait for
//  this event instead of UserLogin.
//
//  Menu (between the welcome art and what follows it):
//
//      loginInvisible: {
//          module: @userModule:gg_invisible
//          next: fullLoginSequenceFastLogonConfirm
//          config: {
//              invisible: {
//                  groups: [ "sysops" ]   //  besides the root user
//                  default: no            //  what ENTER means
//                  prompt: "|08Invisible login? |07(|15y|07/|15N|07) "
//              }
//          }
//      }
//

const { MenuModule } = require('../../core/menu_module.js');
const { pipeToAnsi } = require('../../core/color_codes.js');
const { dbs } = require('../../core/database.js');
const Events = require('../../core/events.js');
const StatLog = require('../../core/stat_log.js');
const SysProps = require('../../core/system_property.js');
const SysLogKeys = require('../../core/system_log.js');
const User = require('../../core/user.js');

const moment = require('moment');
const _ = require('lodash');

exports.moduleInfo = {
    name: 'Invisible Login',
    desc: 'Asks the sysop for an invisible login, as Mystic does',
    author: 'Guido Giorgi',
    packageName: 'cloud.gglab.enigma-bbs-invisible',
    version: '1.0.0',
};

//  the event other mods listen to (Events.on(VisibilityEvent, ...))
const VisibilityEvent = 'cloud.gglab.enigma-bbs-invisible.decided';
exports.VisibilityEvent = VisibilityEvent;

const Defaults = {
    groups: ['sysops'],
    default: 'no', //  what ENTER means: 'yes' or 'no'
    prompt: '|08Invisible login? |07(|15y|07/|15N|07) ',
    yes: '|15Yes|07, invisible.',
    no: '|15No',
};

//  The history entry of this session (userId and sessionId, as user_login.js
//  writes it) goes; then the live last login is rebuilt from the newest one
//  left, as ENiGMA does at startup.
function forgetLogin(user, cb) {
    const value = JSON.stringify({ userId: user.userId, sessionId: user.sessionId });
    try {
        dbs.system
            .prepare('DELETE FROM system_event_log WHERE log_name = ? AND log_value = ?;')
            .run(SysLogKeys.UserLoginHistory, value);
    } catch (err) {
        return cb(err);
    }
    StatLog.getSystemLogEntries(SysLogKeys.UserLoginHistory, 'timestamp_desc', 1, (err, last) => {
        let loginObj;
        try {
            loginObj = JSON.parse(last[0].log_value);
            loginObj.timestamp = moment(last[0].timestamp);
        } catch (e) {
            StatLog.setNonPersistentSystemStat(SysProps.LastLogin, {});
            return cb(null);
        }
        User.getUserInfo(loginObj.userId, (err, props) => {
            StatLog.setNonPersistentSystemStat(SysProps.LastLogin, Object.assign({}, props, loginObj));
            return cb(null);
        });
    });
}

exports._forgetLogin = forgetLogin; //  for tests

exports.getModule = class InvisibleLoginModule extends MenuModule {
    constructor(options) {
        super(options);
        this.cfg = Object.assign({}, Defaults, _.get(this, 'menuConfig.config.invisible', {}));
        this._onKey = this._onKey.bind(this);
    }

    _mayAsk() {
        const user = this.client.user;
        const groups = _.isArray(this.cfg.groups) ? this.cfg.groups : [this.cfg.groups];
        return user.isRoot() || (groups.length > 0 && user.isGroupMember(groups));
    }

    _done(visible) {
        const user = this.client.user;
        Events.emit(VisibilityEvent, { user, client: this.client, visible });
        return this._next();
    }

    _next() {
        return this.nextMenu(err => {
            if (err) {
                this.client.log.warn({ error: err.message }, 'Invisible login: no next menu');
            }
        });
    }

    initSequence() {
        if (!this._mayAsk()) {
            return this._done(this.client.user.isVisible());
        }
        this.client.term.rawWrite(pipeToAnsi('\r\n' + this.cfg.prompt, this.client));
        this.client.on('key press', this._onKey);
    }

    _onKey(ch, key) {
        const k = String(ch || (key && key.name) || '').toLowerCase();
        let invisible;
        if ('y' === k) {
            invisible = true;
        } else if ('n' === k) {
            invisible = false;
        } else if ('return' === (key && key.name) || '\r' === ch || '\n' === ch) {
            invisible = true === this.cfg.default || /^y/i.test(String(this.cfg.default));
        } else {
            return;
        }
        this.client.removeListener('key press', this._onKey);
        this.client.term.rawWrite(pipeToAnsi((invisible ? this.cfg.yes : this.cfg.no) + '|07\r\n', this.client));

        if (!invisible) {
            return this._done(true);
        }
        this.client.user.setVisibility(false);
        forgetLogin(this.client.user, err => {
            if (err) {
                this.client.log.warn({ error: err.message }, 'Invisible login: login history entry not removed');
            }
            this.client.log.info('Invisible login');
            return this._done(false);
        });
    }

    leave() {
        this.client.removeListener('key press', this._onKey);
        super.leave();
    }
};
