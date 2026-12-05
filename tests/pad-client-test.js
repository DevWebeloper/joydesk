// SPDX-License-Identifier: GPL-2.0-or-later
//
// Tests for extension/pad-client.js and extension/pad-helper.js.
//
//   gjs -m tests/pad-client-test.js
//
// Takes about half a minute: it waits for real time limits. No device is made.
// A fake helper does what a hanging libmanette does. The real helper is started
// as well, but only to see that it answers and that it ends.

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import System from 'system';

import {PadClient} from '../extension/pad-client.js';

const SELF = GLib.filename_from_uri(import.meta.url)[0];
const FAKE = GLib.build_filenamev([GLib.path_get_dirname(SELF), 'fake-helper.js']);
const SIGKILL = 9;
const SIGCONT = 18;
const SIGSTOP = 19;

let failures = 0;
let checks = 0;

function equal(actual, expected, what) {
    checks++;
    const [a, e] = [JSON.stringify(actual), JSON.stringify(expected)];
    if (a === e)
        return;
    failures++;
    printerr(`FAIL ${what}\n  expected ${e}\n  got      ${a}`);
}

const sleep = ms => new Promise(resolve => GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
    resolve();
    return GLib.SOURCE_REMOVE;
}));

async function until(condition, ms) {
    const end = GLib.get_monotonic_time() + ms * 1000;
    while (!condition() && GLib.get_monotonic_time() < end)
        await sleep(10);
    return Boolean(condition());
}

// A zombie is gone too: nobody has asked for its exit code yet.
function isRunning(pid) {
    try {
        const [, bytes] = GLib.file_get_contents(`/proc/${pid}/stat`);
        return !/\) [ZX] /.test(new TextDecoder().decode(bytes));
    } catch {
        return false;
    }
}

const signal = (pid, number) =>
    Gio.Subprocess.new(['kill', `-${number}`, `${pid}`], Gio.SubprocessFlags.NONE).wait(null);

// Each client keeps its own warnings, although they all run together. GLib
// allows this call only once in a program.
let warnTo = null;
GLib.log_set_writer_func((level, fields) => {
    const text = new TextDecoder().decode(fields.MESSAGE);
    if (warnTo)
        warnTo.push(text.split('controller helper ')[1]);
    else if (level <= GLib.LogLevelFlags.LEVEL_WARNING)    // or worse
        printerr(text);
    return GLib.LogWriterOutput.HANDLED;
});

const files = [];

// A client of a fake helper, and what it called back.
function client(mode, extra = {}) {
    const [file, stream] = Gio.File.new_tmp('joydesk-XXXXXX');
    stream.close(null);
    files.push(file);
    class FakeClient extends PadClient {
        static helper = ['gjs', '-m', FAKE, mode, file.get_path()];

        _startLater(why) {
            warnTo = warnings;
            super._startLater(why);
            warnTo = null;
        }
    }
    const warnings = [];
    const log = [];
    const pads = new FakeClient({
        onButton: (name, pressed) => log.push(`${pressed ? '+' : '-'}${name}`),
        onStick: (which, x, y) => log.push(`${which} ${x} ${y}`),
        onTrigger: (which, value) => log.push(`${which} ${value}`),
        onRemoved: () => log.push(`removed ${pads.size}`),
        onListChanged: () => log.push(`list ${pads.size}`),
        onMissing: what => log.push(`missing ${what}`),
        ...extra,
    });
    return {
        pads, log, warnings,
        starts: () => file.load_contents(null)[1].length,
        pid: () => Number(pads._run?.process.get_identifier()),
    };
}

const HELD = ['list 1', '+south', '+lt', 'left 1 -0.5', 'lt 1'];
const RELEASED = ['removed 0', '-south', '-lt', 'left 0 0', 'lt 0', 'list 0'];

// Everything is let go within `ms`, the helper dies, and a new one answers.
async function recovers(mode, ms, before, after) {
    const {pads, log, starts, pid} = client(mode);
    pads.open();
    const old = pid();
    equal(await until(() => log.length >= before.length, 5000), true, `${mode}: it starts`);
    const from = GLib.get_monotonic_time();
    equal(await until(() => log.length >= before.length + after.length, ms), true,
        `${mode}: let go in ${ms} ms`);
    const took = Math.round((GLib.get_monotonic_time() - from) / 1000);
    equal(log, [...before, ...after], `${mode}: in this order`);
    equal(await until(() => !isRunning(old), 1000), true, `${mode}: the old helper is gone`);
    equal(await until(() => log.at(-1) === 'list 1', 5000), true, `${mode}: it is back`);
    equal([starts(), pads.size, pads.owns('1209', 'fff1')], [2, 1, true], `${mode}: one new start`);
    pads.close();
    return `let go after ${took} ms`;
}

const tests = {
    'a helper that loops with a button down': () => recovers('hang-held', 1500, HELD, RELEASED),
    'a helper that loops at rest': () =>
        recovers('hang-idle', 6500, ['list 1'], ['removed 0', 'list 0']),
    'a helper that loops before it says anything': () =>
        recovers('hang-start', 21000, [], ['removed 0']),
    'a helper that ends with a button down': () => recovers('exit-held', 1000, HELD, RELEASED),
    'nonsense is not a sign of life': () => recovers('garbage-only', 1500, HELD, RELEASED),

    async 'nonsense is ignored'() {
        const {pads, log, starts, pid} = client('garbage');
        pads.open();
        const old = pid();
        await until(() => log.length >= 2, 5000);
        await sleep(2000);
        equal([log, starts(), pid()], [['list 1', '+east'], 1, old], 'only the good line counts');
        pads.close();
    },

    async 'a button held for long is no silence'() {
        const {pads, log, starts} = client('held');
        pads.open();
        await sleep(5000);
        equal([log, starts()], [HELD, 1], 'still held');
        // Look again: let go, no onRemoved, and the same list is no news.
        log.length = 0;
        pads.open();
        equal(log, ['-south', '-lt', 'left 0 0', 'lt 0'], 'open lets go');
        equal(pads.size, 1, 'the list stays meanwhile');
        pads.open();
        await until(() => log.length >= 8, 5000);
        equal([log.slice(4), starts()], [HELD.slice(1), 2], 'open while it looks does nothing');
        pads.close();
    },

    async 'a callback that throws'() {
        const {pads, log, starts} = client('held', {
            onButton: name => {
                log.push(name);
                if (name === 'south')
                    throw new Error('thrown by the test, this is fine');
            },
        });
        pads.open();
        await sleep(3000);
        equal([log, starts()], [['list 1', 'south', 'lt', 'left 1 -0.5', 'lt 1'], 1],
            'the next lines still come, from the same helper');
        pads.close();
    },

    async 'no triggers unless asked for'() {
        const {pads, log} = client('held', {onTrigger: undefined});
        pads.open();
        await sleep(2000);
        equal(log, HELD.slice(0, -1), 'the helper does not get --triggers');
        pads.close();
    },

    async 'it never stops trying'() {
        equal([PadClient.restartMs, PadClient.ranWellMs],
            [[500, 1000, 2000, 4000, 8000, 60000], 60000], 'the real times');

        // A minute is half a second here, and running well is 1.5 s.
        const {pads, log, starts, warnings} = client('long-trouble');
        Object.assign(pads.constructor, {restartMs: [10, 20, 30, 40, 50, 500], ranWellMs: 1500});
        pads.open();
        equal(await until(() => pads.size === 1, 15000), true, 'the ninth start is the good one');
        const again = 'ended, starting it again';
        const often = 'ended again and again, from now on trying once a minute';
        equal(warnings, [...Array(5).fill(again), often], 'the last two failures are not logged');
        equal(await until(() => starts() === 10 && pads.size === 1, 10000), true, 'and on');
        equal([warnings.slice(6), pads._failures], [[again], 1], 'from the start after a good run');
        equal(log, [...Array(8).fill('removed 0'), 'list 1', 'removed 0', 'list 0', 'list 1'],
            'what it called back');
        pads.close();
    },

    async 'close and open while it waits for the next try'() {
        const {pads, starts, warnings} = client('always-exit');
        pads.constructor.restartMs = [10, 20, 400];
        pads.open();
        // Failed five times, so this is the slow part.
        await until(() => pads._failures === 5 && pads._restartId, 10000);
        pads.close();
        const before = starts();
        equal([pads._run, pads._restartId, before], [null, 0, 5], 'nothing is planned');
        await sleep(1500);
        equal([starts(), warnings.length], [5, 3], 'close stops the next try');
        pads.open();
        equal(await until(() => starts() === 6, 3000), true, 'open tries at once');
        await until(() => pads._restartId, 3000);
        equal(pads._failures, 1, 'and counts from the start');
        pads.close();
    },

    async 'a start that fails is tried again'() {
        const {pads, log, starts, warnings} = client('held');
        const good = pads.constructor.helper;
        pads.constructor.helper = ['/'];     // is there, but is not a program
        pads.open();
        equal([warnings.length, log], [1, []], 'logged, and not called missing');
        pads.constructor.helper = good;
        equal(await until(() => pads.size === 1, 5000), true, 'the next one works');
        equal(starts(), 1, 'one start');
        pads.close();
    },

    async 'close while the helper loops'() {
        const {pads, log, pid, starts} = client('always-hang');
        pads.open();
        await until(() => log.length >= HELD.length, 5000);
        const old = pid();
        log.length = 0;
        const from = GLib.get_monotonic_time();
        pads.close();
        equal(GLib.get_monotonic_time() - from < 50000, true, 'close does not wait');
        equal(await until(() => !isRunning(old), 1000), true, 'the helper is gone');
        await sleep(2500);
        equal([log, starts(), pads.size, pads.list], [[], 1, 0, []], 'silent, and it stays closed');
        pads.close();
        pads.open();
        equal(await until(() => log.length >= HELD.length, 5000), true, 'open works after close');
        pads.close();
        pads.open();
        const last = pid();
        equal(isRunning(last), true, 'also directly after it');
        pads.close();
        equal(await until(() => !isRunning(last), 1000), true, 'closed before the first line');
    },

    async 'close and open from inside a callback'() {
        const log = [];
        const a = client('hang-held', {
            onButton: (name, pressed) => {
                log.push(name);
                if (!pressed)
                    a.pads.close();
            },
        });
        a.pads.open();
        await until(() => log.length >= 3, 5000);
        await sleep(1500);
        equal([log, a.starts()], [['south', 'lt', 'south'], 1], 'nothing after close');

        const b = client('exit-held', {onRemoved: () => b.pads.open()});
        b.pads.open();
        await until(() => b.starts() === 2, 5000);
        await sleep(1500);
        equal([b.starts(), b.pads.size], [2, 1], 'open replaces the planned start');
        b.pads.close();
    },

    async 'something is not installed'() {
        const {pads, log, starts} = client('missing');
        pads.open();
        await until(() => log.length, 5000);
        await sleep(1500);
        equal([log, starts()], [['missing libmanette'], 1],
            'libmanette: said, and not tried again');
        pads.open();
        equal(await until(() => log.length === 2, 5000), true, 'open tries again');
        pads.close();

        const none = client('held');
        none.pads.constructor.helper = ['/nowhere/gjs'];
        none.pads.open();
        equal(none.log, ['missing gjs'], 'gjs');
        none.pads.close();
    },

    async 'the real helper'() {
        const log = [];
        const pads = new PadClient({onMissing: what => log.push(what)});
        pads.open();
        const pid = Number(pads._run.process.get_identifier());
        await until(() => pads._run?.ready || log.length, 10000);
        if (log.length)
            return `skipped, no ${log[0]}`;
        // Longer than the limit at rest: its sign of life must arrive.
        await sleep(8000);
        equal(Number(pads._run?.process.get_identifier()), pid, 'the same one still runs');
        pads.close();
        equal(await until(() => !isRunning(pid), 1000), true, 'gone after close');

        for (const how of ['ends', 'is killed']) {
            const parent = child('real');
            const helper = Number(await parent.line());
            equal(isRunning(helper), true, 'the helper of another program runs');
            if (how === 'ends')
                parent.process.get_stdin_pipe().close(null);
            else
                parent.process.send_signal(SIGKILL);
            equal(await until(() => !isRunning(helper), 2000), true, `gone when its parent ${how}`);
        }
        return '';
    },

    // As in suspend, only worse: here the clock goes on, and the helper wakes
    // up later than we do.
    async 'frozen together'() {
        const parent = child('held');
        const helper = Number(await parent.line());
        await sleep(500);
        signal(helper, SIGSTOP);
        parent.process.send_signal(SIGSTOP);
        await sleep(6000);
        parent.process.send_signal(SIGCONT);
        await sleep(200);
        signal(helper, SIGCONT);
        await sleep(2500);
        parent.process.get_stdin_pipe().close(null);
        equal(await parent.line(), JSON.stringify([HELD, 1]), 'nothing is let go');
    },

    async 'our own main loop stalls'() {
        const parent = child('stall');
        await parent.line();
        await sleep(6000);
        parent.process.get_stdin_pipe().close(null);
        equal(await parent.line(), JSON.stringify([HELD, 1]), 'nothing is let go');
    },
};

// A second program with a client, to be frozen, stalled or killed. It prints
// the pid of its helper, and when its input closes, what it was told.
function child(mode) {
    const process = Gio.Subprocess.new(['gjs', '-m', SELF, '--child', mode],
        Gio.SubprocessFlags.STDIN_PIPE | Gio.SubprocessFlags.STDOUT_PIPE);
    const output = new Gio.DataInputStream({base_stream: process.get_stdout_pipe()});
    return {
        process,
        line: () => new Promise(resolve => output.read_line_async(0, null, (_, result) =>
            resolve(output.read_line_finish_utf8(result)[0]))),
    };
}

async function beChild(mode) {
    const loop = new GLib.MainLoop(null, false);
    GLib.io_add_watch(GLib.IOChannel.unix_new(0), 0, GLib.IOCondition.HUP, () => {
        loop.quit();
        return GLib.SOURCE_REMOVE;
    });
    if (mode === 'real') {
        const pads = new PadClient({});
        pads.open();
        await until(() => pads._run.ready, 10000);
        print(pads._run.process.get_identifier());
        await loop.runAsync();
        // No close(): this is what happens when gnome-shell ends.
        return;
    }
    const {pads, log, starts, pid} = client('held');
    pads.open();
    await until(() => log.length >= HELD.length, 5000);
    print(pid());
    if (mode === 'stall') {
        await sleep(500);
        GLib.usleep(4000000);
    }
    await loop.runAsync();
    print(JSON.stringify([log, starts()]));
    pads.close();
}

if (ARGV[0] === '--child') {
    await beChild(ARGV[1]);
} else {
    // The helpers loop and crash, and our own main loop must not notice.
    let last = GLib.get_monotonic_time();
    let longest = 0;
    GLib.timeout_add(GLib.PRIORITY_DEFAULT, 5, () => {
        const now = GLib.get_monotonic_time();
        longest = Math.max(longest, now - last);
        last = now;
        return GLib.SOURCE_CONTINUE;
    });

    // Together, because most of the time they only wait.
    await Promise.all(Object.entries(tests).map(async ([name, test]) => {
        try {
            const note = await test();
            print(`done ${name}${note ? ` (${note})` : ''}`);
        } catch (e) {
            failures++;
            printerr(`FAIL ${name}: ${e.message}\n${e.stack}`);
        }
    }));
    equal(longest < 500000, true, 'our main loop was never blocked');
    print(`longest pause of our main loop: ${Math.round(longest / 1000)} ms`);
    print(`${checks} checks, ${failures} failed`);
}
for (const file of files)
    file.delete(null);
System.exit(failures ? 1 : 0);
