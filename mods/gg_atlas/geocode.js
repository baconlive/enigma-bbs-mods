/* jslint node: true */
'use strict';

//
//  Geocode the nodelist locations for the Atlas map by hand, outside the BBS:
//
//    docker exec -w /enigma-bbs ENiGMABBS node mods/gg_atlas/geocode.js [max]
//
//  max: how many locations at most this run (default: all that are missing).
//  One request a second to Nominatim; what is done is kept, so it can be
//  stopped and run again.
//
//  ENiGMA require()s every .js it finds under mods/ at startup: do nothing then.
if (require.main !== module) {
    return;
}

process.chdir(require('path').join(__dirname, '..', '..'));
const max = parseInt(process.argv[2], 10) || 100000;

require('../../core/oputil/oputil_common.js').initConfigAndDatabases(err => {
    if (err) {
        console.error(err.message);
        process.exit(1);
    }
    const Data = require('./atlas_data.js');
    const todo = Data.locationsToGeocode(max);
    console.log(`${todo.length} location(s) to look up`);
    Data.geocodeLocations(max, (e, r) => {
        if (e) {
            console.error(e.message);
            process.exit(1);
        }
        console.log(JSON.stringify(r));
        process.exit(0);
    });
});
