/* jslint node: true */
'use strict';

//
//  gg_atlas data: everything the Atlas knows that is not on screen.
//
//  The nodes themselves are gg_nodelist's (its compiled database, read
//  only). What is added here, in the Atlas's own mod database:
//
//    geo     a cache of nodelist locations -> latitude/longitude/country,
//            filled by geocodeLocations() from OpenStreetMap's Nominatim at
//            one request a second (their usage policy), one location once:
//            a location that is not found is remembered too, and asked again
//            only after RETRY_NONE_DAYS.
//
//  Only the location text of the nodelist (public) is sent to Nominatim,
//  with a generic User-Agent.
//

const paths = require('path');
const _ = require('lodash');

exports.moduleInfo = {
    name: 'FidoNet Atlas',
    desc: 'Nodelist explorer: search, browse, statistics, a world map and calling a BBS',
    author: 'Guido Giorgi',
    packageName: 'cloud.gglab.enigma-bbs-atlas',
    version: '0.1.0',
};

const CORE = paths.join(__dirname, '..', '..', 'core');
const core = name => require(paths.join(CORE, name));

const NOMINATIM_URL = 'https://nominatim.openstreetmap.org/search';
const USER_AGENT = 'ENiGMA-BBS-Atlas/0.1';
const REQUEST_GAP_MS = 1100; //  Nominatim: an absolute maximum of 1 request a second
const REQUEST_TIMEOUT_MS = 15000;
const RETRY_NONE_DAYS = 90;
const RETRY_ERROR_HOURS = 12;

//  location texts that name no place
const NOT_A_PLACE = new Set(
    [
        '',
        '-',
        '?',
        'n/a',
        'na',
        'none',
        'unknown',
        'nowhere',
        'somewhere',
        'everywhere',
        'internet',
        'the internet',
        'cyberspace',
        'the cloud',
        'cloud',
        'earth',
        'world',
        'planet earth',
        'online',
        'virtual',
        'vps',
        'localhost',
        'private',
        'unlisted',
    ].map(s => s.toLowerCase())
);

//  Many sysops end the location with a three-letter country code, which
//  Nominatim does not read as a country ("Zoetermeer NLD" finds nothing):
//  the code is taken off and passed as countrycodes instead.
const ISO3 = {
    ARG: 'ar',
    AUS: 'au',
    AUT: 'at',
    BEL: 'be',
    BGR: 'bg',
    BRA: 'br',
    CAN: 'ca',
    CHE: 'ch',
    CHL: 'cl',
    CHN: 'cn',
    CZE: 'cz',
    DEU: 'de',
    GER: 'de',
    DNK: 'dk',
    ESP: 'es',
    EST: 'ee',
    FIN: 'fi',
    FRA: 'fr',
    GBR: 'gb',
    GRC: 'gr',
    HRV: 'hr',
    HUN: 'hu',
    IRL: 'ie',
    ISR: 'il',
    ITA: 'it',
    JPN: 'jp',
    LTU: 'lt',
    LVA: 'lv',
    MEX: 'mx',
    NLD: 'nl',
    NOR: 'no',
    NZL: 'nz',
    PHL: 'ph',
    POL: 'pl',
    PRT: 'pt',
    ROU: 'ro',
    RUS: 'ru',
    SRB: 'rs',
    SVK: 'sk',
    SVN: 'si',
    SWE: 'se',
    TUR: 'tr',
    UKR: 'ua',
    URY: 'uy',
    USA: 'us',
    ZAF: 'za',
};

//  { q, countries } to ask: a trailing ISO3 code becomes the country filter
function query(location, countries) {
    const m = /^(.*\S)\s+([A-Z]{3})$/.exec(location);
    if (m && ISO3[m[2]]) {
        return { q: m[1], countries: ISO3[m[2]] };
    }
    return { q: location, countries };
}

const SCHEMA = `
    CREATE TABLE IF NOT EXISTS geo (
        location    TEXT PRIMARY KEY,   --  as the nodelist has it, trimmed
        status      TEXT NOT NULL,      --  ok | none | skip | error
        lat         REAL,
        lon         REAL,
        country     TEXT,               --  ISO 3166-1 alpha-2, lower case
        place       TEXT,               --  what Nominatim matched (display_name)
        tried_at    TEXT NOT NULL
    );
`;

let atlasDb = null;

function getDatabase() {
    if (!atlasDb) {
        const db = core('database.js');
        db.loadDatabaseForMod(exports.moduleInfo, (err, modDb) => {
            if (err) {
                throw err;
            }
            modDb.exec(SCHEMA);
            atlasDb = modDb;
        });
    }
    return atlasDb;
}

function nodelist() {
    return require(paths.join(__dirname, '..', 'gg_nodelist', 'gg_nodelist.js'));
}

function nodeDb() {
    return nodelist().getDatabase();
}

function log() {
    return core('logger.js').log;
}

function cleanLocation(location) {
    return String(location || '')
        .replace(/_/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}

function isPlace(location) {
    const l = cleanLocation(location).toLowerCase();
    //  one or two letters ("MA", "B") are too ambiguous to place: no dot is
    //  better than one on the wrong continent
    return !NOT_A_PLACE.has(l) && l.length > 2 && /[a-z]{2}/i.test(l);
}

//  The locations of listed systems (not points: there are thousands and they
//  are where their boss is) that the cache has no usable answer for yet.
function locationsToGeocode(limit) {
    //  FidoNet zones are continents: a location used only in zone 1 is in North
    //  America ("MA" is Massachusetts there, not Morocco). Other networks'
    //  zones say nothing about where a node is.
    const rows = nodeDb()
        .prepare(
            `SELECT location,
                MIN(network = 'fidonet' AND zone = 1) AS na
            FROM node
            WHERE kind NOT IN ('Point', 'Zone', 'Region') AND location IS NOT NULL
            GROUP BY location;`
        )
        .all();
    const cache = getDatabase();
    const get = cache.prepare('SELECT status, tried_at FROM geo WHERE location = ?;');
    const now = Date.now();
    const out = [];
    const seen = new Set();
    for (const { location, na } of rows) {
        const loc = cleanLocation(location);
        if (!loc || seen.has(loc)) {
            continue;
        }
        seen.add(loc);
        const row = get.get(loc);
        if (row) {
            const age = now - Date.parse(row.tried_at);
            if ('ok' === row.status || 'skip' === row.status) {
                continue;
            }
            if ('none' === row.status && age < RETRY_NONE_DAYS * 864e5) {
                continue;
            }
            if ('error' === row.status && age < RETRY_ERROR_HOURS * 36e5) {
                continue;
            }
        }
        out.push({ location: loc, countries: na ? 'us,ca' : null });
        if (out.length >= limit) {
            break;
        }
    }
    return out;
}

function storeGeo(location, fields) {
    getDatabase()
        .prepare(
            `INSERT INTO geo (location, status, lat, lon, country, place, tried_at)
            VALUES (@location, @status, @lat, @lon, @country, @place, @tried_at)
            ON CONFLICT(location) DO UPDATE SET status = excluded.status, lat = excluded.lat,
                lon = excluded.lon, country = excluded.country, place = excluded.place,
                tried_at = excluded.tried_at;`
        )
        .run(
            Object.assign(
                { location, lat: null, lon: null, country: null, place: null },
                fields,
                { tried_at: new Date().toISOString() }
            )
        );
}

async function askNominatim(location, countriesHint) {
    const { q: text, countries } = query(location, countriesHint);
    const q = { q: text, format: 'jsonv2', limit: '1', addressdetails: '1' };
    if (countries) {
        q.countrycodes = countries;
    }
    const url = `${NOMINATIM_URL}?${new URLSearchParams(q)}`;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), REQUEST_TIMEOUT_MS);
    try {
        const resp = await fetch(url, {
            headers: { 'User-Agent': USER_AGENT, 'Accept-Language': 'en' },
            signal: ctrl.signal,
        });
        if (429 === resp.status || 403 === resp.status) {
            const e = new Error(`Nominatim refused the request (HTTP ${resp.status})`);
            e.stop = true; //  being told to slow down: stop this run
            throw e;
        }
        if (!resp.ok) {
            throw new Error(`Nominatim: HTTP ${resp.status}`);
        }
        const list = await resp.json();
        return Array.isArray(list) && list.length > 0 ? list[0] : null;
    } finally {
        clearTimeout(timer);
    }
}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
let geocoding = false;

//
//  Geocode up to |limit| locations not in the cache yet. One at a time,
//  REQUEST_GAP_MS apart. cb(err, { asked, found, notFound, errors })
//
function geocodeLocations(limit, cb) {
    if (geocoding) {
        return cb(null, { busy: true });
    }
    geocoding = true;
    const result = { asked: 0, found: 0, notFound: 0, skipped: 0, errors: 0 };
    (async () => {
        const todo = locationsToGeocode(limit);
        for (const { location: loc, countries } of todo) {
            if (!isPlace(loc)) {
                storeGeo(loc, { status: 'skip' });
                result.skipped += 1;
                continue;
            }
            if (result.asked > 0) {
                await sleep(REQUEST_GAP_MS);
            }
            result.asked += 1;
            try {
                const hit = await askNominatim(loc, countries);
                if (hit && isFinite(hit.lat) && isFinite(hit.lon)) {
                    storeGeo(loc, {
                        status: 'ok',
                        lat: Number(hit.lat),
                        lon: Number(hit.lon),
                        country: _.get(hit, 'address.country_code', null),
                        place: String(hit.display_name || '').slice(0, 200),
                    });
                    result.found += 1;
                } else {
                    storeGeo(loc, { status: 'none' });
                    result.notFound += 1;
                }
            } catch (err) {
                storeGeo(loc, { status: 'error' });
                result.errors += 1;
                if (err.stop) {
                    result.stopped = err.message;
                    break;
                }
            }
        }
        result.left = locationsToGeocode(1e6).filter(t => isPlace(t.location)).length;
        return result;
    })().then(
        r => {
            geocoding = false;
            return cb(null, r);
        },
        err => {
            geocoding = false;
            return cb(err);
        }
    );
}

//  Event scheduler entry point: args[0] = how many at most this run (200)
function geocodeLocationsScheduledEvent(args, cb) {
    const limit = Math.max(1, parseInt((args || [])[0], 10) || 200);
    geocodeLocations(limit, (err, r) => {
        if (err) {
            log().warn({ error: err.message }, 'Atlas: geocoding failed');
            return cb(err);
        }
        log().info(r, 'Atlas: locations geocoded');
        return cb(null);
    });
}

//  { lat, lon, country } for a nodelist location, or null
function geoOf(location) {
    const row = getDatabase()
        .prepare(
            "SELECT lat, lon, country FROM geo WHERE location = ? AND status = 'ok';"
        )
        .get(cleanLocation(location));
    return row || null;
}

exports.getDatabase = getDatabase;
exports.nodelist = nodelist;
exports.nodeDb = nodeDb;
exports.cleanLocation = cleanLocation;
exports.isPlace = isPlace;
exports.locationsToGeocode = locationsToGeocode;
exports.geocodeLocations = geocodeLocations;
exports.geocodeLocationsScheduledEvent = geocodeLocationsScheduledEvent;
exports.geoOf = geoOf;
exports._query = query;
