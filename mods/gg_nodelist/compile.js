#!/usr/bin/env node
/* eslint-disable no-console */
'use strict';

//
//  gg_nodelist from the command line, run from ENiGMA's directory (same
//  configuration and databases as oputil, a process of its own):
//
//    node mods/gg_nodelist/compile.js              compile what changed
//    node mods/gg_nodelist/compile.js --force      re-read every list
//    node mods/gg_nodelist/compile.js --sources    what was compiled
//    node mods/gg_nodelist/compile.js --find 2:332/706
//    node mods/gg_nodelist/compile.js --search "Giorgi"
//
//  --config PATH as oputil, when config.hjson is not config/config.hjson.
//
//  ENiGMA requires every .js under mods/ at startup: this file does nothing
//  unless it is the one node was started with (it would end the BBS process).
//

function main() {
    const paths = require('path');
    const enigmaDir = paths.resolve(__dirname, '../..');
    process.chdir(enigmaDir);

    const argv = require(paths.join(enigmaDir, 'node_modules/minimist'))(
        process.argv.slice(2),
        {
            boolean: ['force', 'sources', 'help'],
            string: ['find', 'search', 'network', 'config'],
        }
    );

    if (argv.help) {
        console.log(
            'usage: compile.js [--force] | --sources | --find ADDRESS | --search TEXT [--network NAME]'
        );
        process.exit(0);
    }

    const { initConfigAndDatabases } = require(
        paths.join(enigmaDir, 'core/oputil/oputil_common.js')
    );
    //  loaded once the configuration is: core modules read it when required
    let nodelist;

    function show(e) {
        console.log(
            `${e.address.padEnd(18)} ${e.network.padEnd(9)} ${e.kind.padEnd(6)} ${e.name} | ${e.location} | ${e.sysop}` +
                (e.flags ? `\n${''.padEnd(19)}${e.flags}` : '')
        );
    }

    initConfigAndDatabases(err => {
        if (err) {
            console.error(`configuration or databases: ${err.message}`);
            process.exit(1);
        }
        nodelist = require('./gg_nodelist.js');

        if (argv.sources) {
            for (const s of nodelist.getNodelistSources()) {
                console.log(
                    `${s.network} ${s.list}: day ${s.day}/${s.year}, ${s.entries} entries, ` +
                        `${s.area_tag}/${s.file_name}${s.member !== s.file_name ? ` (${s.member})` : ''}` +
                        `\n    ${s.title}`
                );
            }
            process.exit(0);
        }
        if (argv.find) {
            const e = nodelist.findNode(argv.find);
            if (!e) {
                console.log('not listed');
                process.exit(1);
            }
            show(e);
            process.exit(0);
        }
        if (argv.search) {
            const found = nodelist.searchNodes(argv.search, {
                network: argv.network,
                limit: 100,
            });
            found.forEach(show);
            console.log(`${found.length} found`);
            process.exit(0);
        }

        const started = Date.now();
        nodelist.compileNodelists(
            { force: argv.force, progress: line => console.log(line) },
            err => {
                if (err) {
                    console.error(`error: ${err.stack || err.message}`);
                    process.exit(1);
                }
                console.log(`done in ${((Date.now() - started) / 1000).toFixed(1)} s`);
                process.exit(0);
            }
        );
    });
}

if (require.main === module) {
    main();
}
