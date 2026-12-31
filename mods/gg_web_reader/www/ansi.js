//  gg_web_reader - minimal ANSI emulator for the web reader.
//  Interprets colours (SGR, including PabloDraw's 24-bit "ESC[1;r;g;bt") and
//  cursor movement on an 80-column grid, like an ANSI-BBS terminal, and
//  returns a <pre> made of text nodes only.
//  window.AnsiBbs.render(text) -> HTMLElement
(() => {
    'use strict';

    const COLUMNS = 80;
    const MAX_ROWS = 3000; //  an animated drawing must not bloat the page

    function newCell() {
        return { c: ' ', fg: 7, bg: 0, fgRgb: null, bgRgb: null };
    }

    function parse(text) {
        const rows = [];
        let r = 0;
        let c = 0;
        let saved = { r: 0, c: 0 };
        const a = { fg: 7, bg: 0, bold: false, blink: false, inv: false, fgRgb: null, bgRgb: null };

        const row = n => {
            while (rows.length <= n) {
                rows.push([]);
            }
            return rows[n];
        };
        const clamp = () => {
            r = Math.max(0, Math.min(r, MAX_ROWS - 1));
            c = Math.max(0, Math.min(c, COLUMNS - 1));
        };
        const put = ch => {
            if (c >= COLUMNS) {
                c = 0;
                r += 1;
            }
            if (r >= MAX_ROWS) {
                return;
            }
            const rw = row(r);
            while (rw.length < c) {
                rw.push(newCell());
            }
            let fg = a.fg + (a.bold ? 8 : 0);
            let bg = a.bg + (a.blink ? 8 : 0); //  iCE colors: blink = bright background
            let fgRgb = a.fgRgb;
            let bgRgb = a.bgRgb;
            if (a.inv) {
                [fg, bg] = [bg, fg];
                [fgRgb, bgRgb] = [bgRgb, fgRgb];
            }
            rw[c] = { c: ch, fg, bg, fgRgb, bgRgb };
            c += 1;
        };
        const clearRow = (n, from, to) => {
            const rw = row(n);
            for (let i = from; i < Math.min(to, rw.length); i++) {
                rw[i] = newCell();
            }
        };
        const sgr = ps => {
            if (0 === ps.length) {
                ps = [0];
            }
            for (const p of ps) {
                if (0 === p) {
                    Object.assign(a, { fg: 7, bg: 0, bold: false, blink: false, inv: false, fgRgb: null, bgRgb: null });
                } else if (1 === p) {
                    a.bold = true;
                } else if (5 === p || 6 === p) {
                    a.blink = true;
                } else if (7 === p) {
                    a.inv = true;
                } else if (22 === p) {
                    a.bold = false;
                } else if (25 === p) {
                    a.blink = false;
                } else if (27 === p) {
                    a.inv = false;
                } else if (p >= 30 && p <= 37) {
                    a.fg = p - 30;
                    a.fgRgb = null;
                } else if (39 === p) {
                    a.fg = 7;
                    a.fgRgb = null;
                } else if (p >= 40 && p <= 47) {
                    a.bg = p - 40;
                    a.bgRgb = null;
                } else if (49 === p) {
                    a.bg = 0;
                    a.bgRgb = null;
                } else if (p >= 90 && p <= 97) {
                    a.fg = p - 90;
                    a.bold = true;
                    a.fgRgb = null;
                } else if (p >= 100 && p <= 107) {
                    a.bg = p - 100;
                    a.blink = true;
                    a.bgRgb = null;
                }
            }
        };

        const CSI = /^\x1b\[([0-9;?=<>]*)([\x20-\x2f]*)([\x40-\x7e])/;
        let i = 0;
        while (i < text.length) {
            const ch = text[i];
            if ('\x1b' === ch) {
                const m = CSI.exec(text.slice(i, i + 64));
                if (!m) {
                    i += 1;
                    continue;
                }
                i += m[0].length;
                const isPrivate = /[?=<>]/.test(m[1]);
                const ps = m[1].replace(/[?=<>]/g, '').split(';').filter(x => x !== '').map(Number);
                const n = ps[0] || 1;
                switch (m[3]) {
                    case 'A': r -= n; break;
                    case 'B': r += n; break;
                    case 'C': c += n; break;
                    case 'D': c = Math.min(c, COLUMNS) - n; break;
                    case 'E': r += n; c = 0; break;
                    case 'F': r -= n; c = 0; break;
                    case 'G': c = n - 1; break;
                    case 'd': r = n - 1; break;
                    case 'H':
                    case 'f':
                        r = (ps[0] || 1) - 1;
                        c = (ps[1] || 1) - 1;
                        break;
                    case 'J':
                        if (2 === ps[0]) {
                            //  ANSI.SYS: clears and goes back to the top
                            rows.length = 0;
                            r = 0;
                            c = 0;
                        } else if (!ps[0]) {
                            clearRow(r, c, COLUMNS);
                            rows.length = Math.min(rows.length, r + 1);
                        }
                        break;
                    case 'K':
                        if (1 === ps[0]) {
                            clearRow(r, 0, c + 1);
                        } else if (2 === ps[0]) {
                            clearRow(r, 0, COLUMNS);
                        } else {
                            clearRow(r, c, COLUMNS);
                        }
                        break;
                    case 's': saved = { r, c }; break;
                    case 'u': ({ r, c } = saved); break;
                    case 'm':
                        if (!isPrivate) {
                            sgr(ps);
                        }
                        break;
                    case 't':
                        //  PabloDraw: ESC[0;r;g;bt background, ESC[1;r;g;bt foreground
                        if (4 === ps.length) {
                            const rgb = `rgb(${ps[1] & 255},${ps[2] & 255},${ps[3] & 255})`;
                            if (1 === ps[0]) {
                                a.fgRgb = rgb;
                            } else if (0 === ps[0]) {
                                a.bgRgb = rgb;
                            }
                        }
                        break;
                    default:
                        //  modes, scrolling and the rest: ignored
                        break;
                }
                if ('m' !== m[3] && 't' !== m[3]) {
                    clamp();
                }
                continue;
            }
            i += 1;
            if ('\r' === ch) {
                c = 0;
            } else if ('\n' === ch) {
                //  in BBS messages a line feed counts as CR+LF
                r += 1;
                c = 0;
            } else if ('\t' === ch) {
                c = Math.min(COLUMNS - 1, (Math.floor(c / 8) + 1) * 8);
            } else {
                put(ch);
            }
        }
        return rows;
    }

    function render(text) {
        const rows = parse(String(text || ''));
        //  blank rows at the end are not needed
        while (rows.length && rows[rows.length - 1].every(x => ' ' === x.c && 0 === x.bg && !x.bgRgb)) {
            rows.pop();
        }
        const pre = document.createElement('pre');
        pre.className = 'ansi';
        rows.forEach((rw, n) => {
            let j = 0;
            while (j < rw.length) {
                const p = rw[j];
                let k = j + 1;
                while (
                    k < rw.length &&
                    rw[k].fg === p.fg &&
                    rw[k].bg === p.bg &&
                    rw[k].fgRgb === p.fgRgb &&
                    rw[k].bgRgb === p.bgRgb
                ) {
                    k += 1;
                }
                const span = document.createElement('span');
                span.className = `f${p.fg} b${p.bg}`;
                //  CSSOM, not a style attribute: the page's CSP allows it
                if (p.fgRgb) {
                    span.style.color = p.fgRgb;
                }
                if (p.bgRgb) {
                    span.style.backgroundColor = p.bgRgb;
                }
                span.textContent = rw.slice(j, k).map(x => x.c).join('');
                pre.appendChild(span);
                j = k;
            }
            if (n < rows.length - 1) {
                pre.appendChild(document.createTextNode('\n'));
            }
        });
        return pre;
    }

    window.AnsiBbs = { render, _parse: parse };
})();
