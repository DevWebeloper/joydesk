// SPDX-License-Identifier: GPL-2.0-or-later
//
// The test itself, run by tests/run.sh inside a hidden gnome-shell. It switches
// the real extension on, feeds it button and stick input, and looks at what the
// shell does. Results go to the file named in CD_OUT.

import GLib from 'gi://GLib';

import {Report} from './report.js';

const SUITES = {
    'desktop': './desktop.js',
    'no-manette': './noManette.js',
    'gdm': './gdm.js',
    'size': './keyboardSize.js',
};

export default class JoydeskTest {
    // Runs once. The shell may call enable() again after a mode change.
    enable() {
        if (this._started)
            return;
        this._started = true;
        this._run().catch(logError);
    }

    disable() {}

    async _run() {
        const report = new Report(GLib.getenv('CD_OUT'));
        try {
            const suite = await import(SUITES[GLib.getenv('CD_PASS')]);
            report.plan(suite.PLAN);
            await suite.run(report);
        } catch (e) {
            report.check('the test ran to its end', false, `${e}\n${e.stack}`);
        }
        report.end();
    }
}
