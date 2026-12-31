//  gg_web_reader - web message reader.
//  A single page, no libraries. The access token stays in memory; the
//  session is resumed with the API's (HttpOnly) refresh cookie.
(() => {
    'use strict';

    const API = '/_enig/api/v1';
    const READER = '/_gg/reader/v1';
    const PAGE_SIZE = 50;

    const $ = id => document.getElementById(id);

    let token = null;
    let refreshing = null;

    const state = {
        conferences: [],
        area: null, //  { areaTag, name, ... }
        view: 'all', //  'new' (oldest first) | 'all' (newest first) | 'threads' (conversations) | 'search' (results)
        threads: [], //  'threads' view: the conversations loaded
        base: 0, //  read pointer when the area was opened ('new' view)
        lastReadId: 0,
        list: [],
        next: null,
        byDate: false, //  'all' and 'new' views: by date instead of arrival
        upTo: null, //  'new' by date: the latest arrival of the loaded group
        opened: new Set(), //  'new' by date: the messages of the group already opened
        openUuid: null, //  uuid of the message on the right
        message: null, //  the open message, as the server returned it
        draft: null, //  the message being written (see "writing")
        round: 0, //  discards replies for an area that was left in the meantime
        search: null, //  'search' view: { q, scope, subjectsOnly, error }
        context: null, //  the last area opened: gives the search scopes
        openArea: null, //  the area of the message on the right (in a search it is not state.area)
    };

    //  ── network ───────────────────────────────────────────────────────

    class ApiError extends Error {
        constructor(status, text) {
            super(text);
            this.status = status;
        }
    }

    async function refresh() {
        //  the refresh token rotates at every use: one call at a time
        if (!refreshing) {
            refreshing = (async () => {
                try {
                    const r = await fetch(`${API}/auth/refresh`, {
                        method: 'POST',
                        credentials: 'same-origin',
                    });
                    if (!r.ok) {
                        return false;
                    }
                    token = (await r.json()).accessToken || null;
                    return !!token;
                } catch (e) {
                    return false;
                } finally {
                    refreshing = null;
                }
            })();
        }
        return refreshing;
    }

    async function call(method, url, body, retry = true) {
        const options = { method, credentials: 'same-origin', headers: {} };
        if (token) {
            options.headers.Authorization = `Bearer ${token}`;
        }
        if (body !== undefined) {
            options.headers['Content-Type'] = 'application/json';
            options.body = JSON.stringify(body);
        }
        let r;
        try {
            r = await fetch(url, options);
        } catch (e) {
            throw new ApiError(0, 'Network error: the board cannot be reached.');
        }
        if (401 === r.status && retry && (await refresh())) {
            return call(method, url, body, false);
        }
        if (401 === r.status) {
            token = null;
            showLogin('Your session has expired. Please log in again.');
            throw new ApiError(401, 'Session expired');
        }
        let data = null;
        try {
            data = 204 === r.status ? null : await r.json();
        } catch (e) {
            data = null;
        }
        if (!r.ok) {
            throw new ApiError(r.status, (data && data.detail) || `Error ${r.status}`);
        }
        return data;
    }

    //  ── small tools ───────────────────────────────────────────────────

    function el(tag, cls, text) {
        const e = document.createElement(tag);
        if (cls) {
            e.className = cls;
        }
        if (text !== undefined) {
            e.textContent = text;
        }
        return e;
    }

    function clear(e) {
        while (e.firstChild) {
            e.removeChild(e.firstChild);
        }
    }

    function fmtDate(ts, long) {
        const d = new Date(ts);
        if (isNaN(d)) {
            return '';
        }
        if (long) {
            return d.toLocaleString(undefined, { dateStyle: 'full', timeStyle: 'short' });
        }
        const today = new Date();
        return d.toDateString() === today.toDateString()
            ? d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })
            : d.toLocaleDateString(undefined, {
                  day: '2-digit',
                  month: 'short',
                  year: d.getFullYear() === today.getFullYear() ? undefined : 'numeric',
              });
    }

    let noticeTimer = null;
    function notify(text) {
        const a = $('notice');
        a.textContent = text;
        a.hidden = false;
        clearTimeout(noticeTimer);
        noticeTimer = setTimeout(() => {
            a.hidden = true;
        }, 5000);
    }

    function report(e) {
        if (!(e instanceof ApiError) || 401 !== e.status) {
            notify(e.message || 'Something went wrong.');
        }
    }

    function show(name) {
        document.body.className = `view-${name}`;
    }

    //  ── login ─────────────────────────────────────────────────────────

    //  The two steps of a login: password, then (2FA accounts only) the code.
    //  The board asks for the code only after the right password, with a
    //  challenge to send back with it (/auth/login/otp).
    let otpChallenge = null;

    function otpStep(challenge) {
        otpChallenge = challenge;
        $('step-password').hidden = !!challenge;
        $('username').required = !challenge;
        $('password').required = !challenge;
        $('step-code').hidden = !challenge;
        $('otp').required = !!challenge;
        $('otp').value = '';
        if (challenge) {
            $('otp').focus();
        } else {
            $('password').value = '';
        }
    }

    function showLogin(message) {
        $('reader').hidden = true;
        $('who').hidden = true;
        $('login').hidden = false;
        otpStep(null);
        $('login-error').textContent = message || '';
        ($('username').value ? $('password') : $('username')).focus();
    }

    async function postAuth(path, body) {
        const r = await fetch(`${API}/auth/${path}`, {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
        });
        return { r, d: await r.json().catch(() => null) };
    }

    async function logIn(ev) {
        ev.preventDefault();
        const button = $('login-button');
        button.disabled = true;
        $('login-error').textContent = '';
        try {
            const withCode = !!otpChallenge;
            const { r, d } = withCode
                ? await postAuth('login/otp', {
                      challenge: otpChallenge,
                      otp: $('otp').value.trim(),
                  })
                : await postAuth('login', {
                      username: $('username').value.trim(),
                      password: $('password').value,
                  });
            if (429 === r.status) {
                throw new Error('Too many attempts. Wait a few minutes and try again.');
            }
            if (!r.ok) {
                //  the right password of a 2FA account, or a wrong code with
                //  tries left
                if (401 === r.status && d && d.otpRequired && d.challenge) {
                    otpStep(d.challenge);
                    if (withCode) {
                        throw new Error('Wrong code. Try again.');
                    }
                    return;
                }
                if (withCode) {
                    otpStep(null);
                    throw new Error('The code was not accepted. Log in again.');
                }
                throw new Error('Login failed. Check user name and password.');
            }
            if (!d || !d.accessToken) {
                throw new Error('Login failed.');
            }
            token = d.accessToken;
            otpStep(null);
            await start();
        } catch (e) {
            $('login-error').textContent = e.message || 'Login failed.';
        } finally {
            button.disabled = false;
        }
    }

    async function logOff() {
        try {
            await fetch(`${API}/auth/logout`, { method: 'POST', credentials: 'same-origin' });
        } catch (e) {
            //  the token in memory is thrown away anyway
        }
        token = null;
        state.conferences = [];
        state.area = null;
        state.search = null;
        state.context = null;
        state.list = [];
        state.openUuid = null;
        clear($('area-list'));
        clear($('message-list'));
        clear($('message-body'));
        showLogin('');
    }

    //  ── areas ─────────────────────────────────────────────────────────

    async function loadAreas(fresh) {
        const r = await call('GET', `${READER}/areas${fresh ? '?fresh=1' : ''}`);
        state.conferences = r.conferences || [];
        $('user-name').textContent = (r.user && r.user.username) || '';
        state.netmailFrom = (r.user && r.user.netmailFrom) || '';
        if (state.area) {
            state.area = findArea(state.area.areaTag) || state.area;
        }
        renderAreas();
        updateScopes();
    }

    function findArea(tag) {
        for (const c of state.conferences) {
            for (const a of c.areas) {
                if (a.areaTag === tag) {
                    return a;
                }
            }
        }
        return null;
    }

    function renderAreas() {
        const where = $('area-list');
        const newOnly = $('new-only').checked;
        const top = where.scrollTop;
        clear(where);
        let shown = 0;
        for (const c of state.conferences) {
            const areas = c.areas.filter(
                a => !newOnly || a.newCount > 0 || (state.area && state.area.areaTag === a.areaTag)
            );
            if (0 === areas.length) {
                continue;
            }
            where.appendChild(el('div', 'conference', c.name));
            for (const a of areas) {
                const b = el('button', 'area');
                b.type = 'button';
                b.title = a.desc || a.name;
                if (a.newCount > 0) {
                    b.classList.add('has-new');
                }
                if (state.area && state.area.areaTag === a.areaTag) {
                    b.classList.add('selected');
                }
                b.appendChild(el('span', 'name', a.name));
                //  the area tag (fsx_eng, dove_gen...), not for the mail folders
                if (!isMailFolder(a.areaTag)) {
                    b.appendChild(el('span', 'tag', a.areaTag));
                }
                if (a.newCount > 0) {
                    b.appendChild(el('span', 'new-count', String(a.newCount)));
                } else {
                    b.appendChild(el('span', 'total', String(a.total)));
                }
                b.addEventListener('click', () => openArea(a.areaTag).catch(report));
                where.appendChild(b);
                shown += 1;
            }
        }
        if (0 === shown) {
            where.appendChild(
                el('div', 'empty', newOnly ? 'No new messages.' : 'No message areas.')
            );
        }
        where.scrollTop = top;
    }

    //  ── message list ──────────────────────────────────────────────────

    async function openArea(tag, wantedView) {
        const area = findArea(tag);
        if (!area || !leaveDraft()) {
            return;
        }
        state.area = area;
        state.search = null;
        state.context = tag;
        updateScopes(`area:${tag}`);
        state.round += 1;
        state.list = [];
        state.threads = [];
        state.upTo = null;
        state.opened = new Set();
        state.next = null;
        state.openUuid = null;
        //  with new messages we start from those, oldest first: read in
        //  order, the pointer moves one at a time as on the BBS
        state.view = wantedView || (area.newCount > 0 ? 'new' : 'all');
        state.base = null;
        $('area-title').textContent = isMailFolder(area.areaTag)
            ? area.name
            : `${area.name} · ${area.areaTag}`;
        clear($('message-body'));
        $('reply').hidden = true;
        $('message-title').textContent = ' ';
        renderAreas();
        show('list');
        try {
            history.replaceState(null, '', `#${encodeURIComponent(tag)}`);
        } catch (e) {
            //  just a convenience
        }
        await loadPage(true);
    }

    async function loadPage(first) {
        const round = state.round;
        const tag = state.area.areaTag;
        const base = `${READER}/areas/${encodeURIComponent(tag)}/messages?limit=${PAGE_SIZE}`;
        let url = base;

        if ('threads' === state.view) {
            let u = `${READER}/areas/${encodeURIComponent(tag)}/threads?limit=20`;
            if (!first && state.next) {
                u += `&before=${encodeURIComponent(state.next)}`;
            }
            const r = await call('GET', u);
            if (round !== state.round) {
                return;
            }
            state.lastReadId = r.lastReadId || 0;
            state.threads = (first ? [] : state.threads).concat(r.data || []);
            //  the arrows follow the order of the conversations
            state.list = state.threads.flatMap(f => f.messages);
            state.next = r.next;
            renderList();
            return;
        }

        if ('new' === state.view) {
            if (null === state.base) {
                //  the list itself tells the pointer: one row is enough
                const r0 = await call('GET', `${base.replace(`limit=${PAGE_SIZE}`, 'limit=1')}`);
                if (round !== state.round) {
                    return;
                }
                state.base = r0.lastReadId || 0;
                state.lastReadId = state.base;
            }
            if (state.byDate) {
                //  a group of new messages, by date: the pointer moves at the end of the group
                url = `${base.replace(`limit=${PAGE_SIZE}`, 'limit=200')}&after=${state.base}&order=date`;
            } else {
                const from = first ? state.base : state.next;
                url += `&after=${from}`;
            }
        } else {
            if (state.byDate) {
                url += '&order=date';
            }
            if (!first && state.next) {
                url += `&before=${encodeURIComponent(state.next)}`;
            }
        }

        const r = await call('GET', url);
        if (round !== state.round) {
            return; //  the area or the view changed in the meantime
        }
        state.lastReadId = Math.max(state.lastReadId || 0, r.lastReadId || 0);
        if (first) {
            state.lastReadId = r.lastReadId || 0;
            state.list = [];
        }
        state.list = state.list.concat(r.data || []);
        state.next = r.next;
        if ('new' === state.view && state.byDate) {
            state.upTo = r.upTo || null;
            state.next = null; //  the next group comes when this one is done
        }
        renderList();
    }

    function renderList() {
        const where = $('message-list');
        const top = where.scrollTop;
        clear(where);
        $('view-new').setAttribute('aria-pressed', String('new' === state.view));
        $('view-all').setAttribute('aria-pressed', String('all' === state.view));
        $('view-threads').setAttribute('aria-pressed', String('threads' === state.view));
        const inSearch = 'search' === state.view;
        $('view-new').hidden = inSearch;
        $('view-all').hidden = inSearch;
        $('mark-read').hidden = inSearch;
        //  no conversations in the mail
        $('view-threads').hidden = inSearch || !state.area || isMailFolder(state.area.areaTag);
        const order = $('by-date');
        order.hidden = inSearch || 'threads' === state.view;
        order.setAttribute('aria-pressed', String(state.byDate));
        $('post').hidden = inSearch || !(state.area && state.area.canPost);
        $('post').textContent = state.area && '_netmail' === state.area.areaTag ? 'New netmail' : 'Post';

        if (inSearch) {
            renderResults(where);
            where.scrollTop = top;
            return;
        }

        if (0 === state.list.length) {
            where.appendChild(
                el(
                    'div',
                    'empty',
                    'new' === state.view
                        ? 'No new messages in this area. Choose "All" to see the others.'
                        : 'This area is empty.'
                )
            );
            return;
        }
        if ('threads' === state.view) {
            renderThreads(where);
            where.scrollTop = top;
            return;
        }
        for (const m of state.list) {
            const b = el('button', 'item');
            b.type = 'button';
            b.dataset.uuid = m.uuid;
            if (m.messageId > state.lastReadId && !m.sent && !state.opened.has(m.uuid)) {
                b.classList.add('unread');
            }
            if (m.uuid === state.openUuid) {
                b.classList.add('selected');
            }
            b.appendChild(el('span', 'subject', m.subject || '(no subject)'));
            const d = el('span', 'meta');
            d.appendChild(el('span', 'from', `${m.sent ? 'sent: ' : ''}${m.from}  →  ${m.to}`));
            d.appendChild(el('span', 'when', fmtDate(m.timestamp)));
            b.appendChild(d);
            b.addEventListener('click', () => openMessage(m.uuid, holdPointer()).catch(report));
            where.appendChild(b);
        }
        if ('new' === state.view && state.byDate && state.upTo) {
            const done = el('button', 'btn more', `Mark these ${state.list.length} read`);
            done.type = 'button';
            done.title = 'Move the new-message pointer past this group, and load the next';
            done.addEventListener('click', () => {
                done.disabled = true;
                finishGroup().catch(report);
            });
            where.appendChild(done);
        }
        if (state.next) {
            const more = el(
                'button',
                'btn more',
                'new' === state.view ? 'More new messages' : 'Older messages'
            );
            more.type = 'button';
            more.addEventListener('click', () => {
                more.disabled = true;
                loadPage(false).catch(report);
            });
            where.appendChild(more);
        }
        where.scrollTop = top;
    }

    //
    //  Views where opening a message does not move the new-message pointer:
    //  conversations, and new by date, where the pointer (a single number)
    //  moves at the end of the group, to the latest arrival (finishGroup()).
    //
    function holdPointer() {
        return (
            'search' === state.view ||
            'threads' === state.view ||
            ('new' === state.view && state.byDate)
        );
    }

    async function finishGroup() {
        if (!state.area || !state.upTo) {
            return;
        }
        const tag = state.area.areaTag;
        await markRead(tag, state.upTo);
        await openArea(tag, 'new');
    }

    function isMailFolder(tag) {
        return 'private_mail' === tag || String(tag).startsWith('_');
    }

    //  'threads' view: one conversation per block, replies indented under
    //  the message they answer. Opened from here, a message does not move
    //  the new-message pointer (see openMessage).
    function renderThreads(where) {
        for (const f of state.threads) {
            const block = el('div', 'thread');
            const head = el('div', 'thread-head');
            head.appendChild(
                el(
                    'span',
                    null,
                    `${f.count} message${1 === f.count ? '' : 's'}${f.newCount ? `, ${f.newCount} new` : ''}`
                )
            );
            if (f.lastActivity) {
                head.appendChild(el('span', null, `last ${fmtDate(f.lastActivity)}`));
            }
            block.appendChild(head);
            for (const m of f.messages) {
                const b = el('button', 'item');
                b.type = 'button';
                b.dataset.uuid = m.uuid;
                b.style.paddingLeft = `${10 + Math.min(m.depth, 8) * 14}px`;
                if (m.messageId > state.lastReadId) {
                    b.classList.add('unread');
                }
                if (m.uuid === state.openUuid) {
                    b.classList.add('selected');
                }
                b.appendChild(el('span', 'subject', m.subject || '(no subject)'));
                if (m.bySubject) {
                    b.title = 'Placed here by subject: this reply does not say which message it answers';
                    b.classList.add('by-subject');
                }
                const d = el('span', 'meta');
                d.appendChild(el('span', 'from', m.from));
                d.appendChild(el('span', 'when', fmtDate(m.timestamp)));
                b.appendChild(d);
                b.addEventListener('click', () => openMessage(m.uuid, true).catch(report));
                block.appendChild(b);
            }
            if (f.truncated) {
                block.appendChild(
                    el('div', 'empty', `Only the first ${f.messages.length} of ${f.count} are shown.`)
                );
            }
            where.appendChild(block);
        }
        if (state.next) {
            const more = el('button', 'btn more', 'Older conversations');
            more.type = 'button';
            more.addEventListener('click', () => {
                more.disabled = true;
                loadPage(false).catch(report);
            });
            where.appendChild(more);
        }
    }

    async function changeView(name) {
        //  New reloads even when it is already the open view: that is how
        //  the next group arrives, in new by date
        if (!state.area || (name === state.view && 'new' !== name)) {
            return;
        }
        await openArea(state.area.areaTag, name);
    }

    async function markAllRead() {
        const a = state.area;
        if (!a || !a.lastPostId) {
            return;
        }
        await markRead(a.areaTag, a.lastPostId);
        await openArea(a.areaTag, 'all');
    }

    async function markRead(tag, messageId) {
        const r = await call('POST', `${READER}/areas/${encodeURIComponent(tag)}/read`, {
            messageId,
        });
        if (state.area && state.area.areaTag === tag) {
            state.lastReadId = Math.max(state.lastReadId, r.lastReadId || 0);
        }
        //  the server tells the area's new count again: no recount of every
        //  area at each message read
        const area = findArea(tag);
        if (area && 'number' === typeof r.newCount) {
            area.newCount = r.newCount;
            renderAreas();
        }
    }

    //  ── search ────────────────────────────────────────────────────────
    //
    //  Full-text on ENiGMA's index (GET search): in the open area, in its
    //  network or in all of them, mail excluded. The results, newest first,
    //  go in the list column; opened from here a message does not move the
    //  new-message pointer (holdPointer()).
    //

    function confOfArea(tag) {
        return state.conferences.find(c => c.areas.some(a => a.areaTag === tag)) || null;
    }

    //  the menu entries: the open area and its network (unless it is mail), then all
    function updateScopes(pick) {
        const sel = $('search-scope');
        const previous = sel.value;
        const tag = state.context;
        const area = tag && !isMailFolder(tag) ? findArea(tag) : null;
        clear(sel);
        const option = (value, text) => {
            const o = el('option', null, text);
            o.value = value;
            sel.appendChild(o);
        };
        if (area) {
            option(`area:${area.areaTag}`, `In ${area.name}`);
            const c = confOfArea(area.areaTag);
            if (c) {
                option(`net:${c.confTag}`, `In ${c.name}`);
            }
        }
        option('all', 'All networks');
        const values = [...sel.options].map(o => o.value);
        sel.value = values.includes(pick) ? pick : values.includes(previous) ? previous : values[0];
    }

    async function runSearch(ev) {
        ev.preventDefault();
        const q = $('search-text').value.trim();
        if (!q) {
            notify('Type something to search for.');
            return;
        }
        if (!leaveDraft()) {
            return;
        }
        $('search-text').blur();
        const scope = $('search-scope').value;
        state.search = { q, scope, subjectsOnly: $('search-subjects').checked, error: null };
        state.area = null;
        state.view = 'search';
        state.round += 1;
        state.list = [];
        state.threads = [];
        state.next = null;
        state.openUuid = null;
        const where = $('search-scope').selectedOptions[0];
        $('area-title').textContent = `“${q}” ${where ? where.textContent.replace(/^In /, 'in ') : ''}`;
        clear($('message-body'));
        $('reply').hidden = true;
        $('message-title').textContent = ' ';
        renderAreas();
        show('list');
        const list = $('message-list');
        clear(list);
        list.appendChild(el('div', 'empty', 'Searching…'));
        await loadResults(true);
    }

    async function loadResults(first) {
        const round = state.round;
        const s = state.search;
        let url =
            `${READER}/search?q=${encodeURIComponent(s.q)}&scope=${encodeURIComponent(s.scope)}` +
            `&limit=${PAGE_SIZE}${s.subjectsOnly ? '&subjectsOnly=1' : ''}`;
        if (!first && state.next) {
            url += `&before=${encodeURIComponent(state.next)}`;
        }
        let r;
        try {
            r = await call('GET', url);
        } catch (e) {
            if (round !== state.round) {
                return;
            }
            if (!first || (e instanceof ApiError && 401 === e.status)) {
                renderList(); //  brings back the "More results" button
                throw e;
            }
            //  empty or bad query, too many searches: say so in the list
            s.error = e.message;
            renderList();
            return;
        }
        if (round !== state.round) {
            return;
        }
        state.list = (first ? [] : state.list).concat(r.data || []);
        state.next = r.next;
        renderList();
    }

    function renderResults(where) {
        const s = state.search;
        if (s.error) {
            where.appendChild(el('div', 'empty', s.error));
            return;
        }
        if (0 === state.list.length) {
            where.appendChild(el('div', 'empty', 'No messages found.'));
            return;
        }
        const n = state.list.length;
        where.appendChild(
            el('div', 'search-count', `${n}${state.next ? '+' : ''} result${1 === n ? '' : 's'}, newest first`)
        );
        const oneArea = s.scope.startsWith('area:');
        for (const m of state.list) {
            const b = el('button', 'item');
            b.type = 'button';
            b.dataset.uuid = m.uuid;
            if (m.uuid === state.openUuid) {
                b.classList.add('selected');
            }
            if (!oneArea) {
                b.appendChild(
                    el('span', 'item-area', s.scope.startsWith('net:') ? m.areaName : `${m.confName} › ${m.areaName}`)
                );
            }
            b.appendChild(el('span', 'subject', m.subject || '(no subject)'));
            const d = el('span', 'meta');
            d.appendChild(el('span', 'from', `${m.from}  →  ${m.to}`));
            d.appendChild(el('span', 'when', fmtDate(m.timestamp)));
            b.appendChild(d);
            if (Array.isArray(m.snippet) && m.snippet.length) {
                const e = el('span', 'snippet');
                for (const [text, hit] of m.snippet) {
                    e.appendChild(hit ? el('mark', null, text) : document.createTextNode(text));
                }
                b.appendChild(e);
            }
            b.addEventListener('click', () => openMessage(m.uuid, true).catch(report));
            where.appendChild(b);
        }
        if (state.next) {
            const more = el('button', 'btn more', 'More results');
            more.type = 'button';
            more.addEventListener('click', () => {
                more.disabled = true;
                loadResults(false).catch(report);
            });
            where.appendChild(more);
        }
    }

    //  ── a message ─────────────────────────────────────────────────────

    const QUOTE = /^\s{0,2}[A-Za-z0-9]{0,4}>/;
    const TAIL = /^(--- |\.\.\. | \* Origin: |___ |-!- )/;
    const URL_RE = /\bhttps?:\/\/[^\s<>"')\]]+/g;

    function lineWithLinks(where, line) {
        let from = 0;
        for (const m of line.matchAll(URL_RE)) {
            //  trailing punctuation is almost never part of the address
            const clean = m[0].replace(/[.,;:!?]+$/, '');
            if (m.index > from) {
                where.appendChild(document.createTextNode(line.slice(from, m.index)));
            }
            const a = el('a', null, clean);
            a.href = clean;
            a.target = '_blank';
            a.rel = 'noopener noreferrer';
            where.appendChild(a);
            from = m.index + clean.length;
        }
        where.appendChild(document.createTextNode(line.slice(from)));
    }

    function renderBody(text) {
        const pre = el('pre', 'text');
        const lines = String(text || '').replace(/\r\n?/g, '\n').split('\n');
        lines.forEach((line, i) => {
            let cls = null;
            if (QUOTE.test(line)) {
                cls = />\s*[A-Za-z0-9]{0,4}>/.test(line) ? 'quote2' : 'quote';
            } else if (TAIL.test(line)) {
                cls = 'tail';
            }
            const span = el('span', cls);
            lineWithLinks(span, line);
            pre.appendChild(span);
            if (i < lines.length - 1) {
                pre.appendChild(document.createTextNode('\n'));
            }
        });
        return pre;
    }

    //  a message with ANSI sequences is drawn as on the BBS (80 columns);
    //  the Text/ANSI button switches to plain text and the choice sticks
    let preferText = false;

    function renderChosenBody() {
        const m = state.message;
        const where = $('message-body');
        const old = where.querySelector('.text, .ansi-frame');
        if (old) {
            old.remove();
        }
        const button = $('ansi-toggle');
        button.hidden = !(m && m.bodyAnsi);
        let fresh;
        if (m && m.bodyAnsi && !preferText && window.AnsiBbs) {
            fresh = el('div', 'ansi-frame');
            fresh.appendChild(window.AnsiBbs.render(m.bodyAnsi));
            button.textContent = 'Text';
        } else {
            fresh = renderBody(m ? m.body : '');
            button.textContent = 'ANSI';
        }
        //  above the replies, if any: the Text/ANSI button redraws only the text
        where.insertBefore(fresh, where.querySelector('.thread-replies'));
    }

    //
    //  |fromThread|: opened from a conversation link (In reply to,
    //  Replies). Then the new-message pointer does not move: it is a single
    //  number per area, and jumping ahead along a thread would mark as read
    //  the messages that arrived in between, which nobody has seen.
    //
    async function openMessage(uuid, fromThread = false) {
        if (!leaveDraft()) {
            return;
        }
        const round = state.round;
        state.openUuid = uuid;
        renderList();
        show('msg');
        const m = await call('GET', `${READER}/messages/${uuid}`);
        if (round !== state.round || state.openUuid !== uuid) {
            return;
        }

        //  in a search the messages come from different areas
        const msgArea = state.area || findArea(m.areaTag);
        state.openArea = msgArea;
        $('message-title').textContent = msgArea ? msgArea.name : m.areaName || '';
        const where = $('message-body');
        clear(where);
        const head = el('div', 'msg-header');
        head.appendChild(el('h2', null, m.subject || '(no subject)'));
        const dl = el('dl');
        const row = (name, value) => {
            dl.appendChild(el('dt', null, name));
            dl.appendChild(el('dd', null, value));
        };
        row('From', m.fromAddress ? `${m.from}  (${m.fromAddress})` : m.from);
        row('To', m.toAddress ? `${m.to}  (${m.toAddress})` : m.to);
        row('Date', fmtDate(m.timestamp, true));
        if (m.inReplyTo) {
            dl.appendChild(el('dt', null, 'In reply to'));
            const dd = el('dd');
            dd.appendChild(threadLink(m.inReplyTo));
            dl.appendChild(dd);
        }
        head.appendChild(dl);
        state.message = m;
        where.appendChild(head);
        $('reply').hidden = !(msgArea && msgArea.canPost);
        $('prev').hidden = false;
        $('next').hidden = false;
        renderChosenBody();
        renderReplies(m);
        where.scrollTop = 0;
        updateArrows();

        if ('new' === state.view && state.byDate && state.upTo) {
            state.opened.add(uuid);
            renderList();
            //  the last of the group: the pointer moves past the whole group
            const last = state.list[state.list.length - 1];
            if (last && last.uuid === uuid) {
                await markRead(state.area.areaTag, state.upTo);
                state.upTo = null;
                renderList();
                notify('Group read. Press New for the next new messages.');
            }
        }
        if (!fromThread && m.messageId > state.lastReadId) {
            try {
                //  the open area, not the message's: the mail folders
                //  (Netmail, Local mail) all live in private_mail
                await markRead(state.area ? state.area.areaTag : m.areaTag, m.messageId);
                renderList();
            } catch (e) {
                //  the message can still be read; it will stay marked as new
            }
        }
    }

    //  a message of the conversation: subject, author and date, clickable
    function threadLink(r) {
        const a = el('button', 'thread-link');
        a.type = 'button';
        a.appendChild(el('span', 'subject', r.subject || '(no subject)'));
        a.appendChild(el('span', 'meta', `${r.from}, ${fmtDate(r.timestamp, true)}`));
        a.addEventListener('click', () => openMessage(r.uuid, true));
        return a;
    }

    //  below the text, the replies to this message
    function renderReplies(m) {
        const where = $('message-body');
        const old = where.querySelector('.thread-replies');
        if (old) {
            old.remove();
        }
        if (!m || !m.replies || 0 === m.replies.length) {
            return;
        }
        const sec = el('section', 'thread-replies');
        sec.appendChild(
            el(
                'h3',
                null,
                `Replies (${m.replies.length}${m.moreReplies ? '+' : ''})`
            )
        );
        m.replies.forEach(r => sec.appendChild(threadLink(r)));
        where.appendChild(sec);
    }

    function position() {
        return state.list.findIndex(m => m.uuid === state.openUuid);
    }

    function updateArrows() {
        const i = position();
        $('prev').disabled = i <= 0;
        $('next').disabled = i < 0 || (i >= state.list.length - 1 && !state.next);
    }

    async function move(step) {
        if ((!state.area && !state.search) || 0 === state.list.length) {
            return;
        }
        let i = position() + step;
        if (position() < 0) {
            i = 0;
        }
        if (i >= state.list.length && state.next) {
            await (state.search ? loadResults(false) : loadPage(false));
        }
        if (i < 0 || i >= state.list.length) {
            return;
        }
        //  in the Threads view the order is that of the conversations: the
        //  new-message pointer does not move
        await openMessage(state.list[i].uuid, holdPointer());
        const line = document.querySelector('.item.selected');
        if (line) {
            line.scrollIntoView({ block: 'nearest' });
        }
    }

    //  ── writing ───────────────────────────────────────────────────────
    //
    //  A new message (Post) or a reply (Reply) in the open area, only where
    //  the BBS allows posting (canPost). You write, look at the preview and
    //  only from there send: an echomail message reaches every BBS on the
    //  network and cannot be withdrawn. The draft stays in memory until it
    //  is sent or discarded.
    //

    function isNetworked(tag) {
        const c = state.conferences.find(x => x.areas.some(a => a.areaTag === tag));
        return !!c && 'local' !== c.confTag;
    }

    function draftTouched() {
        const b = state.draft;
        return !!b && (b.body.trim() !== (b.initialBody || '').trim() || b.subject !== b.initialSubject);
    }

    //  true if the draft can be left (there is none, it is untouched, or the user confirms)
    function leaveDraft() {
        if (!state.draft) {
            return true;
        }
        if (draftTouched() && !window.confirm('Discard the message you are writing?')) {
            return false;
        }
        state.draft = null;
        return true;
    }

    async function compose(replyUuid) {
        //  a reply goes in the message's area, which from a search is not state.area
        const area = replyUuid ? state.openArea || state.area : state.area;
        if (!area || !area.canPost || !leaveDraft()) {
            return;
        }
        const netmail = '_netmail' === area.areaTag;
        let b = {
            areaTag: area.areaTag,
            to: netmail ? '' : 'All',
            toAddress: '',
            subject: '',
            body: '',
            replyTo: null,
            from: (netmail && state.netmailFrom) || $('user-name').textContent,
        };
        if (replyUuid) {
            const r = await call('GET', `${READER}/messages/${replyUuid}/reply`);
            b = Object.assign(b, {
                areaTag: r.areaTag,
                to: r.to,
                toAddress: r.toAddress || '',
                subject: r.subject,
                body: `${r.quote}\n\n`,
                replyTo: r.replyTo,
                from: r.from,
            });
        }
        b.netmail = '_netmail' === b.areaTag;
        b.initialBody = b.body;
        b.initialSubject = b.subject;
        b.phase = 'edit';
        state.draft = b;
        renderDraft();
        if (b.netmail && b.toAddress) {
            checkAddress(b).catch(report);
        }
    }

    //  ── netmail: address, nodelist suggestions, check ──
    //
    //  Sysop only, in the Netmail folder. In the Address field you type an
    //  address or part of a name (sysop, BBS, place): the nodelist suggests,
    //  a click (or the arrows and Enter) picks. A full address is checked on
    //  the server: node, network, ENiGMA's route and warnings. Without a
    //  route there is no preview; warnings do not block.
    //
    const RE_ADDRESS = /^\d{1,5}:\d{1,5}\/\d{1,5}(?:\.\d{1,5})?$/;

    function describeNode(n) {
        return [n.name, n.sysop, n.location].filter(Boolean).join(' · ');
    }

    async function checkAddress(b) {
        const address = b.toAddress;
        b.check = null;
        renderCheck(b);
        if (!RE_ADDRESS.test(address)) {
            return null;
        }
        const v = await call('GET', `${READER}/nodes/check?address=${encodeURIComponent(address)}`);
        if (state.draft !== b || b.toAddress !== address) {
            return null; //  it changed in the meantime
        }
        b.check = v;
        renderCheck(b);
        return v;
    }

    function renderCheck(b) {
        const where = document.querySelector('.compose .node-info');
        if (!where) {
            return;
        }
        clear(where);
        const v = b.check;
        if (!b.toAddress) {
            where.appendChild(el('p', 'note', 'Type an address (zone:net/node) or part of a sysop, BBS or place name.'));
            return;
        }
        if (!RE_ADDRESS.test(b.toAddress)) {
            where.appendChild(el('p', 'note', 'Pick a node from the list, or type a full address: zone:net/node or zone:net/node.point.'));
            return;
        }
        if (!v) {
            where.appendChild(el('p', 'note', 'Checking…'));
            return;
        }
        if (v.node) {
            where.appendChild(el('p', null, `${v.node.networkName}${v.node.kind && 'Node' !== v.node.kind ? ` · ${v.node.kind}` : ''} · ${describeNode(v.node)}`));
        }
        where.appendChild(
            v.route.ok
                ? el('p', 'note', `Sent from ${v.route.from || '?'} on ${v.route.networkName}, through ${v.route.via}.`)
                : el('p', 'error', v.route.reason)
        );
        for (const w of v.warnings) {
            where.appendChild(el('p', 'node-warning', w));
        }
    }

    //  the Address field with suggestions
    function addressField(b, nameField) {
        const box = el('div', 'node-search');
        const input = el('input');
        input.type = 'text';
        input.maxLength = 60;
        input.value = b.toAddress;
        input.autocomplete = 'off';
        input.spellcheck = false;
        input.placeholder = '2:335/364, or a sysop / BBS / place name';
        input.setAttribute('role', 'combobox');
        input.setAttribute('aria-expanded', 'false');
        const list = el('ul', 'suggestions');
        list.setAttribute('role', 'listbox');
        list.hidden = true;
        box.appendChild(input);
        box.appendChild(list);

        let items = [];
        let selected = -1;
        let timer = null;
        let round = 0;

        const close = () => {
            list.hidden = true;
            input.setAttribute('aria-expanded', 'false');
            selected = -1;
        };
        const highlight = i => {
            selected = i;
            [...list.children].forEach((li, k) => li.setAttribute('aria-selected', String(k === i)));
            if (list.children[i]) {
                list.children[i].scrollIntoView({ block: 'nearest' });
            }
        };
        const pick = n => {
            input.value = n.address;
            b.toAddress = n.address;
            //  the name: the sysop's, unless one was written
            if (!nameField.value.trim() && n.sysop) {
                nameField.value = n.sysop.slice(0, 35);
                b.to = nameField.value;
            }
            close();
            checkAddress(b).catch(report);
        };
        const lookup = async () => {
            const text = input.value.trim();
            const mine = ++round;
            if (text.length < 2) {
                items = [];
                close();
                return;
            }
            const r = await call('GET', `${READER}/nodes?q=${encodeURIComponent(text)}`);
            if (mine !== round) {
                return;
            }
            items = r.nodes || [];
            clear(list);
            for (const n of items) {
                const li = el('li');
                li.setAttribute('role', 'option');
                li.appendChild(el('span', 'addr', n.address));
                li.appendChild(el('span', 'net', `${n.networkName}${n.kind && 'Node' !== n.kind ? ` · ${n.kind}` : ''}`));
                li.appendChild(el('span', 'desc', describeNode(n)));
                li.addEventListener('mousedown', ev => {
                    ev.preventDefault(); //  the field does not lose focus before the click
                    pick(n);
                });
                list.appendChild(li);
            }
            const open = items.length > 0 && document.activeElement === input;
            list.hidden = !open;
            input.setAttribute('aria-expanded', String(open));
            selected = -1;
        };

        input.addEventListener('input', () => {
            b.toAddress = input.value.trim();
            b.check = null;
            clearTimeout(timer);
            timer = setTimeout(() => {
                lookup().catch(report);
                if (RE_ADDRESS.test(b.toAddress)) {
                    checkAddress(b).catch(report);
                } else {
                    renderCheck(b);
                }
            }, 250);
        });
        input.addEventListener('keydown', ev => {
            if (list.hidden) {
                return;
            }
            if ('ArrowDown' === ev.key || 'ArrowUp' === ev.key) {
                ev.preventDefault();
                const n = items.length;
                highlight('ArrowDown' === ev.key ? (selected + 1) % n : selected <= 0 ? n - 1 : selected - 1);
            } else if ('Enter' === ev.key && selected >= 0) {
                ev.preventDefault();
                pick(items[selected]);
            } else if ('Escape' === ev.key) {
                ev.preventDefault();
                close();
            }
        });
        input.addEventListener('blur', () => setTimeout(close, 100));
        return box;
    }

    function field(label, input) {
        const l = el('label', 'field');
        l.appendChild(el('span', null, label));
        l.appendChild(input);
        return l;
    }

    function renderDraft() {
        const b = state.draft;
        const where = $('message-body');
        clear(where);
        show('msg');
        $('message-title').textContent = `${b.replyTo ? 'Reply' : b.netmail ? 'New netmail' : 'New message'} - ${(findArea(b.areaTag) || {}).name || b.areaTag}`;
        for (const id of ['reply', 'ansi-toggle', 'prev', 'next']) {
            $(id).hidden = true;
        }

        if ('edit' === b.phase) {
            const form = el('form', 'compose');
            form.noValidate = true;
            const to = el('input');
            to.type = 'text';
            to.maxLength = 35;
            to.value = b.to;
            to.autocomplete = 'off';
            const subj = el('input');
            subj.type = 'text';
            subj.maxLength = 71;
            subj.value = b.subject;
            subj.autocomplete = 'off';
            const text = el('textarea');
            text.value = b.body;
            text.spellcheck = true;
            text.rows = 18;
            const from = el('div', 'from-line', `From: ${b.from}`);
            const error = el('p', 'error');
            error.setAttribute('role', 'alert');
            const buttons = el('div', 'buttons');
            const preview = el('button', 'btn primary', 'Preview');
            preview.type = 'submit';
            const discard = el('button', 'btn', 'Cancel');
            discard.type = 'button';
            buttons.appendChild(preview);
            buttons.appendChild(discard);
            form.appendChild(from);
            form.appendChild(field('To', to));
            if (b.netmail) {
                to.placeholder = 'The name of the person (the sysop, for a node)';
                const nodeSearch = addressField(b, to);
                const l = el('div', 'field');
                l.appendChild(el('span', null, 'Address'));
                l.appendChild(nodeSearch);
                form.appendChild(l);
                form.appendChild(el('div', 'node-info'));
            }
            form.appendChild(field('Subject', subj));
            form.appendChild(field('Message', text));
            form.appendChild(el('p', 'note', 'Plain text. Lines are wrapped by the reader’s software; quoted lines start with initials and ">".'));
            form.appendChild(error);
            form.appendChild(buttons);
            where.appendChild(form);
            if (b.netmail) {
                renderCheck(b);
            }

            const read = () => {
                b.to = to.value.trim();
                b.subject = subj.value.trim();
                b.body = text.value;
            };
            [to, subj, text].forEach(e => e.addEventListener('input', read));
            form.addEventListener('submit', async ev => {
                ev.preventDefault();
                read();
                const missing = !b.to ? (b.netmail ? 'Who is it for? Write the name of the person in "To".' : 'Who is it for? Write a name in "To" (All for everyone).')
                    : b.netmail && !RE_ADDRESS.test(b.toAddress) ? 'Write a full address: zone:net/node or zone:net/node.point.'
                    : !b.subject ? 'The subject is empty.'
                    : !b.body.trim() ? 'The message is empty.'
                    : b.replyTo && b.body.trim() === (b.initialBody || '').trim() ? 'Write your reply under the quote.'
                    : '';
                if (missing) {
                    error.textContent = missing;
                    return;
                }
                if (b.netmail) {
                    try {
                        const v = b.check || (await checkAddress(b));
                        if (!v || !v.route.ok) {
                            error.textContent = v ? v.route.reason : 'The address could not be checked.';
                            return;
                        }
                    } catch (e) {
                        report(e);
                        return;
                    }
                }
                b.phase = 'preview';
                renderDraft();
            });
            text.addEventListener('keydown', ev => {
                if ('Enter' === ev.key && (ev.ctrlKey || ev.metaKey)) {
                    ev.preventDefault();
                    form.requestSubmit();
                }
            });
            discard.addEventListener('click', () => {
                if (leaveDraft()) {
                    closeDraft();
                }
            });
            if (b.replyTo) {
                text.focus();
                text.setSelectionRange(text.value.length, text.value.length);
                text.scrollTop = text.scrollHeight;
            } else {
                (b.netmail && !b.to ? to : b.subject ? text : subj).focus();
            }
            return;
        }

        //  preview
        const head = el('div', 'msg-header');
        head.appendChild(el('h2', null, b.subject));
        const dl = el('dl');
        const row = (name, value) => {
            dl.appendChild(el('dt', null, name));
            dl.appendChild(el('dd', null, value));
        };
        const v = b.netmail ? b.check : null;
        row('From', v && v.route.from ? `${b.from}  (${v.route.from})` : b.from);
        row('To', b.netmail ? `${b.to}  (${b.toAddress})` : b.to);
        if (v) {
            row('Node', v.node ? `${v.node.networkName} · ${describeNode(v.node)}` : 'not in the nodelist');
            row('Route', `${v.route.networkName}, through ${v.route.via}`);
        } else {
            row('Area', (findArea(b.areaTag) || {}).name || b.areaTag);
        }
        head.appendChild(dl);
        where.appendChild(head);
        const warning = el(
            'p',
            'warning',
            b.netmail
                ? 'Preview. Netmail goes out at once through the network\u2019s hubs and cannot be withdrawn. It is not encrypted: the systems that carry it can read it.'
                : isNetworked(b.areaTag)
                ? 'Preview. This is an echomail area: once sent, the message goes to every BBS carrying it and cannot be withdrawn.'
                : 'Preview. This is a local area of this BBS.'
        );
        where.appendChild(warning);
        for (const w of (v && v.warnings) || []) {
            where.appendChild(el('p', 'warning', w));
        }
        const buttons = el('div', 'buttons');
        const send = el('button', 'btn primary', 'Send');
        send.type = 'button';
        const edit = el('button', 'btn', 'Edit');
        edit.type = 'button';
        buttons.appendChild(send);
        buttons.appendChild(edit);
        where.appendChild(buttons);
        where.appendChild(renderBody(b.body.replace(/\s+$/, '')));
        where.scrollTop = 0;

        edit.addEventListener('click', () => {
            b.phase = 'edit';
            renderDraft();
        });
        send.addEventListener('click', async () => {
            send.disabled = true;
            edit.disabled = true;
            try {
                const r = await call('POST', `${READER}/areas/${encodeURIComponent(b.areaTag)}/messages`, {
                    to: b.to,
                    toAddress: b.netmail ? b.toAddress : undefined,
                    subject: b.subject,
                    body: b.body,
                    replyTo: b.replyTo || undefined,
                });
                state.draft = null;
                notify(b.netmail ? 'Netmail sent.' : 'Message posted.');
                await loadAreas(true);
                await openArea(b.areaTag, 'all');
                if (r && r.uuid) {
                    await openMessage(r.uuid);
                }
            } catch (e) {
                send.disabled = false;
                edit.disabled = false;
                report(e);
            }
        });
    }

    function closeDraft() {
        state.draft = null;
        clear($('message-body'));
        $('message-title').textContent = ' ';
        if (state.openUuid) {
            const uuid = state.openUuid;
            state.openUuid = null;
            openMessage(uuid, holdPointer()).catch(report);
        } else {
            show('list');
        }
    }

    //  ── start ─────────────────────────────────────────────────────────

    async function start() {
        await loadAreas();
        $('login').hidden = true;
        $('reader').hidden = false;
        $('who').hidden = false;
        show('areas');
        let tag = '';
        try {
            tag = decodeURIComponent(location.hash.slice(1));
        } catch (e) {
            tag = '';
        }
        if (tag && findArea(tag)) {
            await openArea(tag);
        }
    }

    $('login-form').addEventListener('submit', logIn);
    $('cancel-code').addEventListener('click', ev => {
        ev.preventDefault();
        $('login-error').textContent = '';
        otpStep(null);
        $('password').focus();
    });
    $('search').addEventListener('submit', ev => runSearch(ev).catch(report));
    $('logoff').addEventListener('click', logOff);
    $('new-only').addEventListener('change', renderAreas);
    $('refresh').addEventListener('click', () => loadAreas(true).catch(report));
    $('view-new').addEventListener('click', () => changeView('new').catch(report));
    $('view-all').addEventListener('click', () => changeView('all').catch(report));
    $('view-threads').addEventListener('click', () => changeView('threads').catch(report));
    $('mark-read').addEventListener('click', () => markAllRead().catch(report));
    $('by-date').addEventListener('click', () => {
        if (!state.area) {
            return;
        }
        state.byDate = !state.byDate;
        openArea(state.area.areaTag, 'threads' === state.view ? 'all' : state.view).catch(report);
    });
    $('ansi-toggle').addEventListener('click', () => {
        preferText = !preferText;
        renderChosenBody();
    });
    $('prev').addEventListener('click', () => move(-1).catch(report));
    $('next').addEventListener('click', () => move(1).catch(report));
    $('post').addEventListener('click', () => compose(null).catch(report));
    $('reply').addEventListener('click', () => compose(state.openUuid).catch(report));
    window.addEventListener('beforeunload', ev => {
        if (draftTouched()) {
            ev.preventDefault();
            ev.returnValue = '';
        }
    });
    $('back-to-areas').addEventListener('click', () => show('areas'));
    $('back-to-list').addEventListener('click', () => show('list'));

    document.addEventListener('keydown', ev => {
        if (ev.ctrlKey || ev.altKey || ev.metaKey || $('reader').hidden) {
            return;
        }
        if (/^(INPUT|TEXTAREA|SELECT)$/.test(ev.target.tagName)) {
            return;
        }
        if ('j' === ev.key || 'J' === ev.key) {
            ev.preventDefault();
            move(1).catch(report);
        } else if ('k' === ev.key || 'K' === ev.key) {
            ev.preventDefault();
            move(-1).catch(report);
        } else if ('/' === ev.key) {
            ev.preventDefault();
            show('areas');
            $('search-text').focus();
            $('search-text').select();
        } else if (('r' === ev.key || 'R' === ev.key) && !$('reply').hidden && !state.draft) {
            ev.preventDefault();
            compose(state.openUuid).catch(report);
        }
    });

    //  a session that is still good (refresh cookie) resumes without login
    (async () => {
        if (await refresh()) {
            try {
                await start();
                return;
            } catch (e) {
                //  fall back to the login
            }
        }
        showLogin('');
    })();
})();
