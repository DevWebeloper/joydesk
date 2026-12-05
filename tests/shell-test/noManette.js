// SPDX-License-Identifier: GPL-2.0-or-later
//
// libmanette is not installed: the extension stays on, says so, and does nothing.
// run.sh hides it, and fails this pass if the extension logs a JS error.

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {hasLibmanette, helperPids, noHelper} from './helper.js';
import {LeakWatch} from './leaks.js';
import {
    extensionOn, provideSession, push, shellReady, switchOff, switchOn, wait, waitFor,
} from './shell.js';

export const PLAN = 8;

const notices = () => Main.messageTray.getSources()
    .flatMap(source => source.notifications)
    .filter(notice => notice.title.includes('Joydesk'));

export async function run(report) {
    const check = report.check.bind(report);
    await shellReady();
    await provideSession();

    let missing = false;
    try {
        await import('gi://Manette?version=0.2');
    } catch {
        missing = true;
    }
    check('libmanette really cannot be loaded here', missing);

    const watch = new LeakWatch();
    const {record, desk} = await switchOn();
    check('the extension is on, without an error', extensionOn() && !record.error,
        record.error ?? '');
    check('it has no controllers, and the helper has ended',
        await waitFor(() => desk._missing) && desk._pads.size === 0 && await noHelper(),
        `${desk._missing}, pids ${helperPids()}`);
    check('one message tells what to install',
        await waitFor(() => notices().length > 0) && notices().length === 1,
        notices().map(n => `${n.title}: ${n.body}`).join(' | '));

    await push(desk, 'left', 0.9, 0, 100);
    await switchOff();
    await switchOn();
    await wait(300);
    check('off and on again works', extensionOn() && !record.error && await noHelper());
    await switchOff();

    // The helper is a gjs program, and that can be missing too.
    const {constructor: Client} = desk._pads ?? (await switchOn()).desk._pads;
    const {helper} = Client;
    await switchOff();
    Client.helper = ['/nonexistent/gjs'];
    await switchOn();
    check('without gjs the extension stays on too, and knows what is missing',
        extensionOn() && !record.error && await waitFor(() => desk._missing === 'gjs'),
        `${desk._missing}`);
    await switchOff();
    Client.helper = helper;
    const left = await watch.left();
    watch.stop();
    check('libmanette was never in the shell', !hasLibmanette());
    check('switched off, nothing is left behind',
        left.length === 0 && watch.seen.handlers > 0 && notices().length === 0,
        left.join(' | '));
}
