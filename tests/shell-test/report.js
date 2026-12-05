// SPDX-License-Identifier: GPL-2.0-or-later
//
// One line per check. run.sh compares the number of lines with the plan, so a
// check that silently does not run counts as a failure.

import GLib from 'gi://GLib';

export class Report {
    constructor(path) {
        this._path = path;
        this._text = '';
    }

    _write(line) {
        this._text += `${line}\n`;
        // Written every time, so a shell crash still leaves what came before it.
        GLib.file_set_contents(this._path, this._text);
    }

    plan(count) {
        this._write(`PLAN ${count}`);
    }

    check(name, ok, detail = '') {
        this._write(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? `  [${detail}]` : ''}`);
    }

    skip(name, why) {
        this._write(`SKIP ${name}  [${why}]`);
    }

    // A thrown error ends only its own group of checks.
    async group(name, run) {
        try {
            await run();
        } catch (e) {
            this._write(`FAIL ${name}: error in this group: ${e}\n${e.stack}`);
        }
    }

    end() {
        this._write('END');
    }
}
