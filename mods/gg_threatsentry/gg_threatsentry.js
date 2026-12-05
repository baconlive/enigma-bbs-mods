/* jslint node: true */
'use strict';

//
//  ThreatSentry for ENiGMA½
//
//  The first screen of a telnet call: looks up where the caller comes from
//  (ipdata.co with an API key, ipapi.co without), draws a world map with a
//  marker on that position and seven threat lights (Tor, proxy, anonymous,
//  known attacker, known abuser, threat, bogon), then asks for ESC twice
//  within a countdown: bots that do not answer are disconnected.
//
//  Credits:
//  - the bot check comes from ja_bot_barbeque by robbiew,
//    https://github.com/robbiew/enigma-bbs-bot-barbeque
//    Copyright (c) 2025, robbiew -- BSD 2-Clause License
//  - the screen (map scale, layout, threat lights) follows ThreatSentry for
//    Mystic BBS by Stackfault (Phenom Productions,
//    bbs.bottomlessabyss.net). The world map is ours: tools/worldmap.py
//    draws THREATSENTRY-WORLDMAP.ANS from Natural Earth (public domain) with
//    the projection in MAP below.
//

// --- MODULE IMPORTS ---

const { MenuModule } = require('../../core/menu_module.js');
const ansi = require('../../core/ansi_term.js');
const https = require('https'); // Built-in https
const { URL } = require('url'); // Built-in Node.js module
const { getPredefinedMCIValue } = require('../../core/predefined_mci.js');
const EscSeq = require('./colors.js');

exports.moduleInfo = {
    name: 'Enigma-BBS ThreatSentry',
    desc: 'Geo/threat lookup of the caller plus a bot check: ESC twice to continue',
    // Authors merged
    author: 'Guido Giorgi',
    packageName: 'cloud.gglab.enigma-bbs-threatsentry',
    version: '1.1',
};

// --- PYTHON SCRIPT CONFIGS ---
//  Where the map is on screen and what it covers. tools/worldmap.py draws
//  THREATSENTRY-WORLDMAP.ANS with these very numbers, so the marker lands
//  on the right spot by construction: keep the two in step.
const MAP = { top: 2, bottom: 22, left: 2, right: 79, north: 84, south: -58 };

//  latitude/longitude -> [column, row] on the map, clamped to it
function mapCell(lat, lon) {
    const rows = MAP.bottom - MAP.top + 1;
    const cols = MAP.right - MAP.left + 1;
    const r = Math.floor(((MAP.north - lat) / (MAP.north - MAP.south)) * rows);
    const c = Math.floor(((((lon + 180) % 360) + 360) % 360 / 360) * cols);
    return [
        MAP.left + Math.min(cols - 1, Math.max(0, c)),
        MAP.top + Math.min(rows - 1, Math.max(0, r)),
    ];
}


// --- PARSING HELPERS ---
// These now return lat/long, timezone, and threat flags

/**
 * Helper to parse the ipdata.co response.
 */
const _parseIpData = (json, ip) => {
    const parts = [json.city, json.region, json.country_name].filter(Boolean);
    const location = parts.length ? parts.join(', ') : json.ip || ip;
    const org = json.asn?.name || json.org || json.organization || '';
    const threat = json.threat || {};

    const isBad =
        !!threat.is_tor ||
        !!threat.is_proxy ||
        !!threat.is_known_abuser ||
        !!threat.is_threat;

    return {
        bad: isBad,
        location,
        country: json.country_name || json.country || '',
        org,
        city: json.city,
        latitude: json.latitude,
        longitude: json.longitude,
        timezone: json.time_zone?.name,
        // Pass individual flags for the UI
        threatFlags: {
            is_tor: !!threat.is_tor,
            is_proxy: !!threat.is_proxy,
            is_anonymous: !!threat.is_anonymous,
            is_known_attacker: !!threat.is_known_attacker,
            is_known_abuser: !!threat.is_known_abuser,
            is_threat: !!threat.is_threat,
            is_bogon: !!threat.is_bogon,
        },
    };
};

/**
 * Helper to parse the ipapi.co (fallback) response.
 */
const _parseIpApi = (json, ip) => {
    const parts = [json.city, json.region, json.country_name].filter(Boolean);
    const fcountry = json.country_name || json.country || '';
    return {
        bad: false,
        location: parts.length ? parts.join(', ') : json.ip || ip,
        country: fcountry,
        city: json.city,
        org: json.org || json.hostname || '',
        latitude: json.latitude,
        longitude: json.longitude,
        timezone: json.timezone,
        threatFlags: {}, // ipapi.co does not provide threat flags
    };
};

// MODULE CLASS ---
exports.getModule = class ThreatSentryModule extends MenuModule {
    constructor(options) {
        super(options);

        // default config values
        this.config = {
            countdown: 10, //  seconds the caller has to answer
            escapeMaxInterval: 1500, //  ms between the two ESC presses
            timeoutAction: 'disconnect', //  or 'continue' to let everyone in
            prompt: 'press ESC twice to continue',
            timeZone: '', //  the BBS's time zone for the "BBS" clock, e.g. Europe/Rome
            ...(this.menuConfig.config || {}),
        };

        // state
        this._escapeHits = 0;
        this._lastEscapeTs = 0;
        this._timer = null; //  the countdown tick
        this._left = 0; //  seconds still on the clock
        this._done = false;
        this._disconnected = false;

        // bind handlers
        this._onKey = this._onKey.bind(this);
    }

    /**
     * A private, promise-based helper to call a URL and parse JSON.
     * (Unchanged from our previous version)
     */
    _callJson(url, timeoutMs) {
        const log = this.client.log;
        const logContext = { ip: this._ip };

        return new Promise((resolve, reject) => {
            let provider = 'unknown';
            try {
                const u = new URL(url);
                provider = u.hostname;
                if (u.searchParams.has('api-key')) {
                    u.searchParams.set('api-key', 'REDACTED');
                }
                const pathForLog = `${u.pathname}${u.search ? '?' + u.searchParams.toString() : ''}`;
                log.info({ provider, path: pathForLog, ...logContext }, 'geo lookup request (sanitized)');
            } catch (e) {
                /* ignore logging errors */
            }

            const r = https.get(url, { timeout: timeoutMs }, res => {
                let body = '';
                res.on('data', c => (body += c));
                res.on('end', () => {
                    try {
                        const summary = { statusCode: res.statusCode, length: body.length };
                        log.info({ ...logContext, provider, summary }, 'geo lookup response received');
                    } catch (e) {
                        /* ignore */
                    }
                    try {
                        const j = JSON.parse(body);
                        resolve(j);
                    } catch (e) {
                        reject(e);
                    }
                });
            });
            r.on('error', err => {
                log.info({ ...logContext, provider, err: err.message }, 'geo lookup request error');
                reject(err);
            });
            r.on('timeout', () => {
                r.destroy();
                log.info({ ...logContext, provider }, 'geo lookup request timeout');
                reject(new Error('timeout'));
            });
        });
    }

    enter() {
        this.initSequence().catch(err => {
            this.client.log.error({ error: err.message }, 'ThreatSentry init failed');
            this.client.menuStack.next();
        });
    }

    /**
     * Main async initialization logic.
     */
    async initSequence() {
        const mciIp = getPredefinedMCIValue(this.client, 'IP');
        const rawIp = mciIp ?? this.client?.remoteAddress ?? '';
        this._ip = String(rawIp).replace(/^::ffff:/, '');

        //  To try the screen with another address, set 'testIp' in the menu
        //  config. Never hard-code one here: it would be looked up for every
        //  caller, and sent to the geo provider at every connection.
        const testIp = this.menuConfig?.config?.testIp;
        if (testIp) {
            this.client.log.warn({ testIp }, 'ThreatSentry: testIp set, the caller\'s own address is ignored');
            this._ip = String(testIp);
        }

        const apiKey = this.menuConfig?.config?.apiKey ?? '';

        let lookup;
        try {
            lookup = await this._lookupIp(this._ip, apiKey);
        } catch (err) {
            this.client.log.warn({ error: err.message, ip: this._ip }, 'IP lookup failed, proceeding');
            lookup = { bad: false, location: 'Unknown', threatFlags: {} };
        }

        // --- HANGUP LOGIC ---
        // We REMOVED the automatic hangup based on your Python script's
        // config, which is set to 'Action: 0' (log only) for all threat levels.
        // If you want to hangup on bad actors, uncomment the following block:
        /*
        if (lookup?.bad) {
            this.client.log.warn({ ip: this._ip, location: lookup.location }, 'Disconnecting bad actor');
            try {
                this.client.end();
            } catch (e) {
                // best effort
            }
            return; // Stop here
        }
        */

        // Display screen and prompt
        this._displayScreen(lookup);

        // Pause
        //this.pausePrompt();
    }

    /**
     * Performs the IP lookup, handling fallbacks.
     */
    async _lookupIp(ip, apiKey) {
        if (!ip) {
            return { bad: false, location: 'Unknown', threatFlags: {} };
        }

        //  A caller from the LAN has nothing to look up: the provider would
        //  answer "bogon" and we would have told it about this connection for
        //  nothing.
        if (ThreatSentryModule.isPrivateIp(ip)) {
            this.client.log.info({ ip }, 'ThreatSentry: private address, no geo lookup');
            return { bad: false, location: 'LAN', country: '', city: 'LAN', threatFlags: {} };
        }

        if (apiKey) {
            try {
                const url = `https://api.ipdata.co/${encodeURI(ip)}?api-key=${apiKey}`;
                const json = await this._callJson(url, 3000);
                const result = _parseIpData(json, ip);
                this.client.log.info({ ip, provider: 'ipdata.co', ...result }, 'ipdata.co lookup result');
                return result;
            } catch (err) {
                this.client.log.info({ ip, reason: err.message }, 'ipdata.co failed, falling back to ipapi.co');
            }
        }

        try {
            const fallbackUrl = `https://ipapi.co/${encodeURIComponent(ip)}/json/`;
            const fjson = await this._callJson(fallbackUrl, 3000);
            const result = _parseIpApi(fjson, ip);
            this.client.log.info({ ip, provider: 'ipapi.co', ...result }, 'ipapi.co fallback result');
            return result;
        } catch (err) {
            this.client.log.warn({ ip, reason: err.message }, 'All geo lookups failed');
            return { bad: false, location: ip, threatFlags: {} };
        }
    }

    /**
     * Draws a small box at the user's map coordinates.
     */
    _drawLocBox(x, y, w, h) {
        // CP437 box drawing characters
        const tl = '\u250C'; // ┌
        const tr = '\u2510'; // ┐
        const bl = '\u2514'; // └
        const br = '\u2518'; // ┘

        // Colors from Python script (locbgcolor = 24, locfgcolor = 14)
        // This is bright black BG (gray) and bright yellow FG.
        const boxAnsi = `${ansi.sgr(['blink','yellow'])}`;

        const termWidth = this.client.term.termWidth || 80;
        let xbox = x - Math.floor(w / 2);
        let ybox = y - Math.floor(h / 2);
        if (ybox > 23 - h) {
            ybox = 23 - h;
        }
        if (ybox < 1) {
            ybox = 1;
        }
        //  a longitude near -180 or +180 put a corner at column 0 or past the
        //  right edge, and the cursor move came out as ESC[y;-1H
        if (xbox < 1) {
            xbox = 1;
        }
        if (xbox > termWidth - w - 1) {
            xbox = termWidth - w - 1;
        }

        this.client.term.write(boxAnsi + ansi.goto(ybox, xbox) + tl);
        this.client.term.write(boxAnsi + ansi.goto(ybox, xbox + w) + tr);
        this.client.term.write(boxAnsi + ansi.goto(ybox + h, xbox) + bl);
        this.client.term.write(boxAnsi + ansi.goto(ybox + h, xbox + w) + br);
        this.client.term.write(ansi.sgr('reset')); // Reset colors
    }

    /**
     * Draws the detailed info box.
     */
    _drawInfoBox(xbox, ybox, w, h, lookup) {
        const term = this.client.term;
        const boxColor = ansi.sgr(['blackBG', 'cyan']); // boxcolor = 11
        const headColor = EscSeq.LightCyan;
        const textColor = EscSeq.White;
        const altColor = ansi.sgr(['magenta']); // altcolor = 7
        const threatColor = ansi.sgr(['bold', 'red']);
        const reset = ansi.sgr('reset');

        // CP437 box drawing
        const tl = '\u250C'; // ┌
        const tr = '\u2510'; // ┐
        const bl = '\u2514'; // └
        const br = '\u2518'; // ┘
        const hline = '\u2500'.repeat(w - 2); // ──
        const top = '\u2500' // ─
        const vline = '\u2502'; // │

        // Draw box outline
        term.write(boxColor + ansi.goto(ybox, xbox) + tl + hline + tr);
        for (let r = 1; r < h; r++) {
            term.write(boxColor + ansi.goto(ybox + r, xbox) + vline + ' '.repeat(w - 2) + vline);
        }
        term.write(boxColor + ansi.goto(ybox + h, xbox) + bl + hline + br);

        // --- Draw Info ---
        //  "HH:mm" in a time zone; the BBS's own is config.timeZone, or the
        //  process's (TZ) when not set -- a container without TZ runs on UTC
        const curtime = new Date();
        const hhmm = tz => {
            try {
                return curtime.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: tz || undefined });
            } catch (e) {
                return ''; //  unknown time zone name
            }
        };
        const loctimeStr = lookup.timezone ? hhmm(lookup.timezone) : '';
        const curtimeStr = hhmm(this.config.timeZone) || hhmm();

        // Headers
        term.write(ansi.goto(ybox + 1, xbox + 2) + headColor + 'City:     ' + textColor + (lookup.city || 'Unk'));
        term.write(ansi.goto(ybox + 2, xbox + 2) + headColor + 'Country:  ' + textColor + (lookup.country || 'Unk'));
        term.write(ansi.goto(ybox + 3, xbox + 2) + headColor + 'Timezone: ' + textColor + (lookup.timezone || 'Unk'));
        term.write(
            ansi.goto(ybox + 4, xbox + 2) +
                headColor +
                'Time:     ' +
                textColor +
                curtimeStr +
                altColor +
                ' \u00B7BBS ' + //  the middle dot is in CP437; U+2022 is not
                reset +
                (loctimeStr ? textColor + loctimeStr + altColor + ' \u00B7LOC' : '')
        );

        // Threat Header
        term.write(ansi.goto(ybox + 5, xbox + 2) + altColor + tl + top.repeat(3) + ' ' + headColor + 'IP Threat Indicators' + altColor + ' ' + top.repeat(4) + tl);
        // Threat Labels
        term.write(ansi.goto(ybox + 6, xbox + 2) + ansi.sgr('darkGray') + 'TOR PROX ANON ATKR ABSR THR BGN');

        // --- Draw active threat flags ---
        const flags = lookup.threatFlags || {};
        if (flags.is_tor) term.write(ansi.goto(ybox + 6, xbox + 2) + threatColor + 'TOR');
        if (flags.is_proxy) term.write(ansi.goto(ybox + 6, xbox + 6) + threatColor + 'PROX');
        if (flags.is_anonymous) term.write(ansi.goto(ybox + 6, xbox + 11) + threatColor + 'ANON');
        if (flags.is_known_attacker) term.write(ansi.goto(ybox + 6, xbox + 16) + threatColor + 'ATKR');
        if (flags.is_known_abuser) term.write(ansi.goto(ybox + 6, xbox + 21) + threatColor + 'ABSR');
        if (flags.is_threat) term.write(ansi.goto(ybox + 6, xbox + 26) + threatColor + 'THR');
        if (flags.is_bogon) term.write(ansi.goto(ybox + 6, xbox + 30) + threatColor + 'BGN');

        term.write(reset); // Reset
    }

    /**
     * Handles drawing the screen, prompt, and starting the timer.
     * This is now updated to use the new UI elements.
     */
    _displayScreen(lookup) {
        const self = this;
        const artName = 'THREATSENTRY-WORLDMAP';

        self.client.term.write(ansi.resetScreen());
        self.displayAsset(artName, this.menuConfig.config || {}, (err, artData) => {
            if (err) {
                self.client.log.warn({ error: err.message, art: artName }, 'Could not display art');
            }

            const termWidth = self.client.term.termWidth || 80;
            const termHeight = self.client.term.termHeight || 24;

            // --- Draw Map Contour (from Python script) ---
            // Border Definition
            //                 TopL,     Top,      TopR,    Sides,    BotL,      Bot,      BotR
            const borderStyles = {
                style1: ['\u2588', '\u2580', '\u2588', '\u2588', '\u2588', '\u2584', '\u2588'], // Style 1 (full block)
                style2: ['\u250C', '\u2500', '\u2510', '\u2502', '\u2514', '\u2500', '\u2518'], // Style 2 (heavy dash)
                style3: ['\u00B7', '\u2500', '\u2219', '\u2502', '\u2219', '\u2500', '\u2219'] // Style 2 + corner dots (CP437: B7 and 2219 exist, 22C5 and 2022 do not)
            };

            // Select the chosen style array, defaulting to 'style1' if not found
            const activeStyle = this.menuConfig.config?.borderStyle || 'style2';
            const style = borderStyles[activeStyle] || borderStyles['style2'];

            const borderColor = '\x1B[30;1m'; // Bright black (gray) for borders, from Python script's bordercolor = 8

            // --- Draw Map Contour ---
            this.client.term.write(ansi.goto(1,1)); // Move to top-left
            this.client.term.write(borderColor + style[0] + style[1].repeat(termWidth - 2) + style[2]); // Top border
            for (let row = 2; row < termHeight -1 ; row++) {
                this.client.term.write(ansi.goto(row,1) + borderColor + style[3]);
                this.client.term.write(ansi.goto(row,termWidth) + borderColor + style[3]);
            }
            this.client.term.write(ansi.goto(termHeight-1,1) +borderColor + style[4] + style[5].repeat(termWidth - 2));
            this.client.term.write(ansi.reset()); // Reset

            // Titles from Python script
            const title = ' ' + (exports.moduleInfo.name) + ' ' + 'v' + (exports.moduleInfo.version || '1.1') + ' ';
            const titlePos = Math.floor((termWidth - title.length) / 2);
            const safeTitlePos = Math.max(1, Math.min(termWidth - title.length, titlePos));

            self.client.term.rawWrite(ansi.goto(1, safeTitlePos) + ansi.sgr('reset') + EscSeq.White + title);
            //self.client.term.rawWrite(ansi.goto(1, 75) + borderColor + '[gg]');
            //self.client.term.rawWrite(ansi.goto(23, 2) + ansi.sgr(['blackBG', 'brightWhite']) + '\u00B0' + ansi.sgr('brightCyan') + '<' + ansi.sgr('red') + 'P' + ansi.sgr('brightYellow') + 'h' + ansi.sgr('brightWhite') + 'EN' + ansi.sgr('brightYellow') + 'o' + ansi.sgr('red') + 'M' + ansi.sgr('brightCyan') + '>' + ansi.sgr('brightWhite') + '\u00B0');

            // --- Calculate Coords ---
            const lat = parseFloat(lookup.latitude);
            const long = parseFloat(lookup.longitude);
            let xpos = 40,
                ypos = 12; // Default center

            if (!isNaN(lat) && !isNaN(long)) {
                [xpos, ypos] = mapCell(lat, long);
            }

            // --- Draw Location Box ---
            this._drawLocBox(xpos, ypos, 3, 2);

            // --- Draw Info Box ---
            const boxWidth = 35,
                boxHeight = 7;
            const xbox = xpos < 40 ? 78 - boxWidth : 4;
            const ybox = ypos < 12 ? 22 - boxHeight : 3;
            this._drawInfoBox(xbox, ybox, boxWidth, boxHeight, lookup);

            //  Ask, then listen. The caller's keys, not the socket: on the
            //  socket the terminal's own answers (telnet IAC, the SyncTERM
            //  capability replies) count as an answer and let a bot through.
            self._startChallenge(termWidth, termHeight);

            self.client.term.rawWrite(ansi.sgr('reset')); // Final reset
        });
    }

    // --- 5. THE CHALLENGE ---

    //  Draws the prompt on the bottom border, starts the clock and waits for
    //  the keys.
    _startChallenge(termWidth, termHeight) {
        this._promptRow = Math.max(1, termHeight - 1);
        this._termWidth = termWidth;
        this._left = parseInt(this.config.countdown, 10) || 0;

        this._drawPrompt();
        this.client.on('key press', this._onKey);

        if (this._left > 0) {
            this._timer = setInterval(() => {
                this._left -= 1;
                if (this._left <= 0) {
                    return this._onTimeout();
                }
                this._drawPrompt();
            }, 1000);
        }
    }

    _drawPrompt() {
        const text =
            this._left > 0
                ? ` ${this.config.prompt} ${this._left} `
                : ` ${this.config.prompt} `;
        const col = Math.max(
            1,
            Math.floor((this._termWidth - text.length) / 2)
        );

        try {
            this.client.term.rawWrite(
                ansi.goto(this._promptRow, col) +
                    ansi.sgr(['reset', 'bold', 'yellow']) +
                    text +
                    ansi.sgr('reset')
            );
        } catch (e) {
            /* the line may be gone if the caller dropped */
        }
    }

    //  Two ESC within |escapeMaxInterval|. Anything else starts over, as the
    //  mod this one comes from did.
    _onKey(ch, key) {
        if (this._done) {
            return;
        }

        if ('escape' !== (key && key.name)) {
            this._escapeHits = 0;
            this._lastEscapeTs = 0;
            return;
        }

        const now = Date.now();
        //  the decoder folds two ESC arriving together into one key with
        //  meta set (term/ansi/input_decoder.js:312), so that is both of them
        const hits = key.meta ? 2 : 1;

        if (
            this._escapeHits > 0 &&
            now - this._lastEscapeTs > (this.config.escapeMaxInterval || 1500)
        ) {
            this._escapeHits = 0; //  too slow: start over
        }

        this._escapeHits += hits;
        this._lastEscapeTs = now;

        if (this._escapeHits >= 2) {
            return this._onSuccess();
        }
    }

    _onTimeout() {
        if (this._done) {
            return;
        }

        const azione = String(this.config.timeoutAction || 'disconnect');

        if ('continue' === azione) {
            //  nobody was asked to answer here (the SSH screen): say so, or
            //  the log reads like a failed challenge
            this.client.log.info(
                { ip: this._ip },
                'ThreatSentry: screen shown, going on'
            );
            return this._onSuccess();
        }

        this.client.log.info(
            { ip: this._ip, action: azione },
            'ThreatSentry: no answer within the countdown'
        );

        this._done = true;
        this._cleanup();
        try {
            this.client.term.rawWrite(
                ansi.goto(this._promptRow, 2) +
                    ansi.sgr(['reset', 'bold', 'red']) +
                    ' no answer, goodbye ' +
                    ansi.sgr('reset') +
                    '\r\n'
            );
            this.client.end();
        } catch (e) {
            /* best effort */
        }
    }

    _onSuccess() {
        if (this._done) {
            return;
        }
        this._done = true;
        this._cleanup();
        try {
            this.client.menuStack.next();
        } catch (e) {
            if (this.menuConfig?.next) {
                try {
                    this.client.menuStack.goto(this.menuConfig.next);
                } catch (e2) {
                    /* last resort */
                }
            }
        }
    }

    _cleanup() {
        if (this._timer) {
            clearInterval(this._timer);
            this._timer = null;
        }
        try {
            this.client.removeListener('key press', this._onKey);
        } catch (e) {
            /* ignore */
        }
    }

    leave() {
        this._cleanup();
        this._disconnected = true;
        super.leave();
    }

    //  RFC1918, loopback, link-local, CGNAT, and the IPv6 equivalents
    static isPrivateIp(ip) {
        const a = String(ip).replace(/^::ffff:/i, '').toLowerCase();

        if ('::1' === a || '::' === a || a.startsWith('fe80:') || a.startsWith('fc') || a.startsWith('fd')) {
            return true;
        }

        const p = a.split('.').map(n => parseInt(n, 10));
        if (4 !== p.length || p.some(n => isNaN(n))) {
            return false;
        }

        return (
            10 === p[0] ||
            127 === p[0] ||
            0 === p[0] ||
            (172 === p[0] && p[1] >= 16 && p[1] <= 31) ||
            (192 === p[0] && 168 === p[1]) ||
            (169 === p[0] && 254 === p[1]) ||
            (100 === p[0] && p[1] >= 64 && p[1] <= 127) //  CGNAT
        );
    }
};

