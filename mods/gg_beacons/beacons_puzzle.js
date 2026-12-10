/* jslint node: true */
'use strict';

//
//  Beacons: the puzzle itself, no terminal code.
//
//  An N x N stretch of coast is split into N regions. Light exactly one
//  beacon in each region, each row and each column; no two beacons may touch,
//  not even at a corner.
//
//  generate(size, seed) builds a puzzle with exactly one solution that can be
//  reached by deduction alone (no guessing): the logic solver below must
//  finish it. The same size and seed always give the same puzzle, which is
//  what makes a shared puzzle of the day possible.
//

//  ------------------------------------------------------------ random

//  a string to a 32 bit seed (FNV-1a)
function hashSeed(s) {
    let h = 0x811c9dc5;
    for (const ch of String(s)) {
        h ^= ch.charCodeAt(0);
        h = Math.imul(h, 0x01000193) >>> 0;
    }
    return h >>> 0;
}

//  mulberry32: small, fast, and the same on every platform
function rng(seed) {
    let a = hashSeed(seed);
    return () => {
        a = (a + 0x6d2b79f5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

function shuffle(list, rand) {
    for (let i = list.length - 1; i > 0; i--) {
        const j = Math.floor(rand() * (i + 1));
        [list[i], list[j]] = [list[j], list[i]];
    }
    return list;
}

//  ------------------------------------------------------------ the rules

function touches(r1, c1, r2, c2) {
    return Math.abs(r1 - r2) <= 1 && Math.abs(c1 - c2) <= 1;
}

//  Problems in a set of placed beacons: [{ r, c }] -> the cells that break a
//  rule, keyed "r,c". Used to show mistakes while playing.
function conflicts(regions, beacons) {
    const bad = new Set();
    for (let i = 0; i < beacons.length; i++) {
        for (let j = i + 1; j < beacons.length; j++) {
            const a = beacons[i];
            const b = beacons[j];
            if (
                a.r === b.r ||
                a.c === b.c ||
                regions[a.r][a.c] === regions[b.r][b.c] ||
                touches(a.r, a.c, b.r, b.c)
            ) {
                bad.add(`${a.r},${a.c}`);
                bad.add(`${b.r},${b.c}`);
            }
        }
    }
    return bad;
}

function isSolved(regions, beacons) {
    return regions.length === beacons.length && 0 === conflicts(regions, beacons).size;
}

//  ------------------------------------------------------------ counting

//  Up to |limit| solutions, each as [{ r, c }]. Row by row: a column not used
//  yet, not next to the previous row's beacon, in a region not used yet.
function findSolutions(regions, limit = 2) {
    const n = regions.length;
    const found = [];
    const cols = [];
    const usedCols = new Array(n).fill(false);
    const usedRegions = new Array(n).fill(false);
    const step = (r, prev) => {
        if (found.length >= limit) {
            return;
        }
        if (r === n) {
            found.push(cols.map((c, rr) => ({ r: rr, c })));
            return;
        }
        for (let c = 0; c < n; c++) {
            const g = regions[r][c];
            if (usedCols[c] || usedRegions[g] || (prev >= 0 && Math.abs(c - prev) <= 1)) {
                continue;
            }
            usedCols[c] = usedRegions[g] = true;
            cols[r] = c;
            step(r + 1, c);
            usedCols[c] = usedRegions[g] = false;
        }
    };
    step(0, -1);
    return found;
}

function countSolutions(regions, limit = 2) {
    return findSolutions(regions, limit).length;
}

//  ------------------------------------------------------------ deduction

//
//  Solves as a person would, with rules of growing difficulty, and reports the
//  hardest one it needed:
//
//    1  a row, column or region with one place left gets its beacon
//    2  a region that fits in one row (or column) clears the rest of it,
//       and the other way round
//    3  the same for k regions inside k rows or columns
//    4  a cell that would leave some row, column or region empty is ruled out
//
//  Returns { solved, level, beacons }.
//
function deduce(regions) {
    const n = regions.length;
    const cand = regions.map(row => row.map(() => true));
    const placed = [];
    let level = 0;

    const units = [];
    for (let i = 0; i < n; i++) {
        units.push({ kind: 'row', cells: [...Array(n).keys()].map(c => [i, c]) });
        units.push({ kind: 'col', cells: [...Array(n).keys()].map(r => [r, i]) });
        units.push({ kind: 'region', cells: [] });
    }
    for (let r = 0; r < n; r++) {
        for (let c = 0; c < n; c++) {
            units[regions[r][c] * 3 + 2].cells.push([r, c]);
        }
    }
    const hasBeacon = u =>
        u.cells.some(([r, c]) => placed.some(p => p.r === r && p.c === c));
    const left = u => u.cells.filter(([r, c]) => cand[r][c]);

    const place = (r, c) => {
        placed.push({ r, c });
        for (let rr = 0; rr < n; rr++) {
            for (let cc = 0; cc < n; cc++) {
                if (
                    rr === r ||
                    cc === c ||
                    regions[rr][cc] === regions[r][c] ||
                    touches(r, c, rr, cc)
                ) {
                    cand[rr][cc] = false;
                }
            }
        }
    };

    //  1: a unit with exactly one candidate
    const singles = () => {
        for (const u of units) {
            if (hasBeacon(u)) {
                continue;
            }
            const l = left(u);
            if (1 === l.length) {
                place(l[0][0], l[0][1]);
                return true;
            }
        }
        return false;
    };

    //  2 and 3: k regions whose candidates all sit in k rows (or columns) clear
    //  those rows of everything else; k rows whose candidates sit in k regions
    //  clear those regions. k = 1 is rule 2, k > 1 rule 3.
    const confine = maxK => {
        const open = (kind, get) =>
            units
                .filter(u => u.kind === kind && !hasBeacon(u))
                .map(u => ({
                    u,
                    mask: left(u).reduce((m, cell) => m | (1 << get(cell)), 0),
                }));
        const regionOf = ([r, c]) => regions[r][c];
        const pairs = [
            [open('region', ([r]) => r), 'row', regionOf],
            [open('region', ([, c]) => c), 'col', regionOf],
            [open('row', regionOf), 'region', ([r]) => r],
            [open('col', regionOf), 'region', ([, c]) => c],
        ];
        for (const [list, otherKind, ownerOf] of pairs) {
            const m = list.length;
            for (let set = 1; set < 1 << m; set++) {
                const k = popcount(set);
                if (k > maxK || k >= m) {
                    continue;
                }
                let mask = 0;
                const owners = new Set();
                for (let i = 0; i < m; i++) {
                    if (set & (1 << i)) {
                        mask |= list[i].mask;
                        list[i].u.cells.forEach(cell => owners.add(ownerOf(cell)));
                    }
                }
                if (popcount(mask) !== k) {
                    continue;
                }
                //  the k "other" units in |mask| belong to these k: clear the rest
                let changed = false;
                for (const u of units) {
                    if (u.kind !== otherKind) {
                        continue;
                    }
                    for (const [r, c] of u.cells) {
                        const idx =
                            otherKind === 'row'
                                ? r
                                : otherKind === 'col'
                                  ? c
                                  : regions[r][c];
                        if (!(mask & (1 << idx)) || !cand[r][c]) {
                            continue;
                        }
                        if (!owners.has(ownerOf([r, c]))) {
                            cand[r][c] = false;
                            changed = true;
                        }
                    }
                }
                if (changed) {
                    return true;
                }
            }
        }
        return false;
    };

    //  4: a candidate that would empty another unit
    const lookahead = () => {
        for (let r = 0; r < n; r++) {
            for (let c = 0; c < n; c++) {
                if (!cand[r][c]) {
                    continue;
                }
                const kills = (rr, cc) =>
                    rr === r ||
                    cc === c ||
                    regions[rr][cc] === regions[r][c] ||
                    touches(r, c, rr, cc);
                const empties = units.some(
                    u =>
                        !hasBeacon(u) &&
                        !u.cells.some(([rr, cc]) => rr === r && cc === c) &&
                        left(u).every(([rr, cc]) => kills(rr, cc))
                );
                if (empties) {
                    cand[r][c] = false;
                    return true;
                }
            }
        }
        return false;
    };

    for (;;) {
        if (placed.length === n) {
            break;
        }
        if (singles()) {
            level = Math.max(level, 1);
            continue;
        }
        if (confine(1)) {
            level = Math.max(level, 2);
            continue;
        }
        if (confine(n - 1)) {
            level = Math.max(level, 3);
            continue;
        }
        if (lookahead()) {
            level = Math.max(level, 4);
            continue;
        }
        break;
    }
    return {
        solved: placed.length === n && isSolved(regions, placed),
        level,
        beacons: placed,
    };
}

function popcount(x) {
    let n = 0;
    while (x) {
        x &= x - 1;
        n += 1;
    }
    return n;
}

//  ------------------------------------------------------------ building

//  N beacons, one per row and column, none touching: a random permutation
//  where neighbouring rows differ by more than one column.
function randomSolution(n, rand) {
    const cols = [];
    const used = new Array(n).fill(false);
    const step = r => {
        if (r === n) {
            return true;
        }
        for (const c of shuffle([...Array(n).keys()], rand)) {
            if (used[c] || (r > 0 && Math.abs(c - cols[r - 1]) <= 1)) {
                continue;
            }
            used[c] = true;
            cols[r] = c;
            if (step(r + 1)) {
                return true;
            }
            used[c] = false;
        }
        return false;
    };
    step(0);
    return cols.map((c, r) => ({ r, c }));
}

//  Grow N regions from the beacons, one random free neighbour at a time, so
//  each region is connected and holds its beacon.
function growRegions(n, beacons, rand) {
    const regions = [...Array(n)].map(() => new Array(n).fill(-1));
    const frontier = beacons.map(() => []);
    beacons.forEach(({ r, c }, g) => {
        regions[r][c] = g;
        frontier[g].push([r, c]);
    });
    let free = n * n - n;
    while (free > 0) {
        const g = Math.floor(rand() * n);
        const options = [];
        for (const [r, c] of frontier[g]) {
            for (const [dr, dc] of DIRS) {
                const rr = r + dr;
                const cc = c + dc;
                if (rr >= 0 && rr < n && cc >= 0 && cc < n && -1 === regions[rr][cc]) {
                    options.push([rr, cc]);
                }
            }
        }
        if (0 === options.length) {
            continue;
        }
        const [rr, cc] = options[Math.floor(rand() * options.length)];
        regions[rr][cc] = g;
        frontier[g].push([rr, cc]);
        free -= 1;
    }
    return regions;
}

const DIRS = [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
];

//  Is region g still in one piece without cell (r, c)?
function connectedWithout(regions, g, r, c) {
    const n = regions.length;
    const cells = [];
    for (let rr = 0; rr < n; rr++) {
        for (let cc = 0; cc < n; cc++) {
            if (regions[rr][cc] === g && !(rr === r && cc === c)) {
                cells.push([rr, cc]);
            }
        }
    }
    if (0 === cells.length) {
        return false;
    }
    const seen = new Set([`${cells[0][0]},${cells[0][1]}`]);
    const todo = [cells[0]];
    while (todo.length) {
        const [rr, cc] = todo.pop();
        for (const [dr, dc] of DIRS) {
            const a = rr + dr;
            const b = cc + dc;
            const key = `${a},${b}`;
            if (
                a >= 0 &&
                a < n &&
                b >= 0 &&
                b < n &&
                regions[a][b] === g &&
                !(a === r && b === c) &&
                !seen.has(key)
            ) {
                seen.add(key);
                todo.push([a, b]);
            }
        }
    }
    return seen.size === cells.length;
}

//  While another solution exists, move one of its beacon cells (never one of
//  ours) into a neighbouring region: that solution then has two beacons in
//  one region and none in another, so it is gone. Returns true once unique.
function repair(regions, solution, rand, maxSteps) {
    const n = regions.length;
    const ours = new Set(solution.map(({ r, c }) => `${r},${c}`));
    for (let i = 0; i < maxSteps; i++) {
        const sols = findSolutions(regions, 2);
        if (1 === sols.length) {
            return true;
        }
        const other = sols.find(s => s.some(({ r, c }) => !ours.has(`${r},${c}`)));
        if (!other) {
            return false;
        }
        const moves = [];
        for (const { r, c } of other) {
            if (ours.has(`${r},${c}`)) {
                continue;
            }
            const g = regions[r][c];
            if (!connectedWithout(regions, g, r, c)) {
                continue;
            }
            for (const [dr, dc] of DIRS) {
                const a = r + dr;
                const b = c + dc;
                if (a >= 0 && a < n && b >= 0 && b < n && regions[a][b] !== g) {
                    moves.push([r, c, regions[a][b]]);
                }
            }
        }
        if (0 === moves.length) {
            return false;
        }
        const [r, c, h] = moves[Math.floor(rand() * moves.length)];
        regions[r][c] = h;
    }
    return false;
}

//
//  A puzzle: { size, seed, regions: [[region index]], solution: [{ r, c }],
//  level, tries }. maxLevel caps the deduction needed (4 = any).
//
function generate(size, seed, { maxLevel = 4, minLevel = 1, maxTries = 500 } = {}) {
    const n = Math.max(5, Math.min(10, size | 0));
    const rand = rng(`${seed}/${n}`);
    for (let tries = 1; tries <= maxTries; tries++) {
        const solution = randomSolution(n, rand);
        const regions = growRegions(n, solution, rand);
        if (!repair(regions, solution, rand, n * n)) {
            continue;
        }
        const d = deduce(regions);
        if (!d.solved || d.level > maxLevel || d.level < minLevel) {
            continue;
        }
        return { size: n, seed: String(seed), regions, solution, level: d.level, tries };
    }
    return null;
}

module.exports = {
    generate,
    deduce,
    countSolutions,
    findSolutions,
    conflicts,
    isSolved,
    touches,
    rng,
};
