// SPDX-License-Identifier: GPL-2.0-or-later
//
// Game controllers for the shell and for the settings window, without loading
// libmanette into either. libmanette can loop for ever when a controller goes
// away (docs/pads.md, section 1), and in gnome-shell that would freeze the
// whole desktop. So pad-helper.js, a program of its own, runs pads.js, and this
// file talks to it. If the helper goes quiet, we let go of everything, kill it
// and start it again. This file imports nothing from the shell.
//
//   import {PadClient} from './pad-client.js';
//
//   const pads = new PadClient({           // every callback is optional
//       onButton(name, pressed) {},        // only when it changes
//       onStick(which, x, y) {},           // 'left' or 'right'; -1..1, down is +
//       onTrigger(which, value) {},        // 'lt' or 'rt'; 0..1
//       onRemoved() {},                    // a usable controller went away, or
//                                          // the helper failed. The releases of
                                          // what was held come after it
//       onListChanged() {},                // `list` is different now
//       onMissing(what) {},                // 'libmanette': it, or its GObject
//                                          // introspection data, is not installed
//                                          // 'gjs': there is no gjs program
//   });
//   pads.open();    // start; call it again to look again for controllers
//   pads.close();   // stop at once; no callback comes after this
//   pads.size                    // how many usable controllers
//   pads.owns('045e', '0b13')    // is a usable one this vendor and product?
//   pads.list                    // as in pads.js, where its fields are explained
//
// Differences from pads.js: `list`, `size` and `owns` answer from the last list
// the helper sent. So `list` is empty right after the first open(), and
// onListChanged() comes a moment later (never, if there is no controller). Only
// onMissing('gjs') can come from inside open(). Calling open() or close() from
// a callback is allowed. After onMissing(), open() tries again.
//
// The helper is killed, and everything let go, when it is silent for too long.
// After a failure it starts again, each time later. When it fails quickly again
// and again we say so once in the log, and go on trying once a minute.
//
// ---- The lines between the two ----
//
// The helper gets '--triggers' as an argument if there is an onTrigger(). It
// writes one JSON array per line to its standard output:
//
//   ["list", [...]]              the first line, after it has looked for
//                                controllers, and again when the list changes
//   ["button", "south", true]
//   ["stick", "left", 0.5, -1]
//   ["trigger", "lt", 0.25]      only with --triggers
//   ["removed", [...]]           a usable controller left; the list without it.
//                                The releases come after this line
//   ["beat"]                     still alive: every 300 ms while busy, else
//                                every 2000 ms. Busy: a button is down, or a
//                                stick or trigger is more than 0.1 from rest
//   ["missing"]                  no libmanette; then it exits
//
// Anything else is ignored, and does not count as a sign of life. Every valid
// line does. Nothing is sent to the helper: it exits when its input closes.
// Silence is counted in ticks of a timer here, not in clock time: 4 ticks of
// 300 ms while busy (0.9 to 1.2 s), 3 of 2000 ms otherwise (4 to 6 s), and 10
// of 2000 ms before the first line. A suspended or stalled program counts at
// most one tick, so waking up is never mistaken for silence.

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

export const BEAT_BUSY_MS = 300;
export const BEAT_IDLE_MS = 2000;
const BUSY_FROM = 0.1;

const QUIET_TICKS_START = 10;
const QUIET_TICKS_IDLE = 3;
const QUIET_TICKS_BUSY = 4;

/** What is held and pushed, as told by the lines. Both sides keep one. */
export class PadState {
    constructor() {
        this.held = new Set();
        this.sticks = {left: [0, 0], right: [0, 0]};
        this.triggers = {lt: 0, rt: 0};
    }

    get busy() {
        return this.held.size > 0 ||
            Object.values(this.sticks).some(stick => Math.hypot(...stick) > BUSY_FROM) ||
            Object.values(this.triggers).some(value => value > BUSY_FROM);
    }

    /** @returns {boolean} whether the line is a change */
    apply([kind, which, a, b]) {
        if (kind === 'button') {
            const changed = this.held.has(which) !== a;
            if (a)
                this.held.add(which);
            else
                this.held.delete(which);
            return changed;
        }
        if (kind === 'stick') {
            const [x, y] = this.sticks[which];
            this.sticks[which] = [a, b];
            return x !== a || y !== b;
        }
        if (kind === 'trigger') {
            const value = this.triggers[which];
            this.triggers[which] = a;
            return value !== a;
        }
        return false;
    }
}

const isValue = value => typeof value === 'number' && Math.abs(value) <= 1;
const isList = value => Array.isArray(value) && value.every(
    pad => typeof pad?.name === 'string' && typeof pad.vendor === 'string' &&
        typeof pad.product === 'string' && typeof pad.usable === 'boolean');

const LINES = {
    list: ([list]) => isList(list),
    removed: ([list]) => isList(list),
    button: ([name, pressed]) => typeof name === 'string' && typeof pressed === 'boolean',
    stick: ([which, x, y]) => ['left', 'right'].includes(which) && isValue(x) && isValue(y),
    trigger: ([which, value]) => ['lt', 'rt'].includes(which) && isValue(value),
    beat: () => true,
    missing: () => true,
};

// Returns null for a line that makes no sense.
function parse(bytes) {
    try {
        const line = JSON.parse(new TextDecoder().decode(bytes));
        const [kind, ...values] = line;
        return Object.hasOwn(LINES, kind) && LINES[kind](values) ? line : null;
    } catch {
        return null;
    }
}

export class PadClient {
    // Only the tests replace these three.
    // How long to wait after the first, second, ... quick failure in a row. The
    // last one repeats for ever: the fault may be a loose cable that is long
    // gone, and at the login screen the controller may be all there is.
    static restartMs = [500, 1000, 2000, 4000, 8000, 60000];
    // A helper that ran for this long did not fail quickly.
    static ranWellMs = 60000;
    // The program to run.
    static helper = ['gjs', '-m', GLib.build_filenamev([
        GLib.path_get_dirname(GLib.filename_from_uri(import.meta.url)[0]), 'pad-helper.js'])];

    constructor(callbacks) {
        this._callbacks = callbacks;
        this._state = new PadState();
        this._list = [];
        this._lastList = '[]';
        this._run = null;       // the helper that runs now
        this._failures = 0;     // quick ones in a row
        this._restartId = 0;
        this._live = false;
    }

    get list() {
        return this._list.map(pad => ({...pad}));
    }

    get size() {
        return this._list.filter(pad => pad.usable).length;
    }

    owns(vendor, product) {
        return this._list.some(
            pad => pad.usable && pad.vendor === vendor && pad.product === product);
    }

    // A new helper is also how to look again. The list stays as it is until
    // the new one has looked, so nothing flickers when it finds the same.
    open() {
        this._live = true;
        this._failures = 0;
        if (this._run && !this._run.ready)
            return;     // it is looking for the first time right now
        this._stop();
        this._letGo();
        // Unless a callback closed us, or opened us already.
        if (this._live && !this._run)
            this._start();
    }

    close() {
        this._live = false;
        this._stop();
        this._state = new PadState();
        this._list = [];
        this._lastList = '[]';
    }

    _call(name, ...values) {
        if (this._live)
            this._callbacks[name]?.(...values);
    }

    _start() {
        const argv = [...this.constructor.helper];
        if (this._callbacks.onTrigger)
            argv.push('--triggers');
        let process;
        try {
            process = Gio.Subprocess.new(argv,
                Gio.SubprocessFlags.STDIN_PIPE | Gio.SubprocessFlags.STDOUT_PIPE);
        } catch (e) {
            const missing = e.matches(GLib.SpawnError, GLib.SpawnError.NOENT);
            if (!missing)
                this._startLater(`did not start (${e.message})`);
            this._setList([]);
            if (missing)
                this._call('onMissing', 'gjs');
            return;
        }
        this._run = {
            process,
            // Our end of its input: the helper exits when this closes, also
            // when we crash. So it must live as long as the process.
            input: process.get_stdin_pipe(),
            output: new Gio.DataInputStream({base_stream: process.get_stdout_pipe()}),
            cancellable: new Gio.Cancellable(),
            started: GLib.get_monotonic_time(),
            ready: false,
            busy: false,
            ticks: 0,
            tickId: 0,
        };
        this._watch(this._run);
        this._read(this._run);
    }

    _stop() {
        if (this._restartId)
            GLib.source_remove(this._restartId);
        this._restartId = 0;

        const run = this._run;
        this._run = null;
        if (!run)
            return;
        GLib.source_remove(run.tickId);
        run.cancellable.cancel();
        // Not a polite request: a helper that loops would never hear it.
        run.process.force_exit();
        try {
            run.input.close(null);
        } catch {
            // Already closed: the helper is gone either way.
        }
    }

    // Count the ticks without a line. See the top of the file.
    _watch(run) {
        if (run.tickId)
            GLib.source_remove(run.tickId);
        let limit = run.busy ? QUIET_TICKS_BUSY : QUIET_TICKS_IDLE;
        if (!run.ready)
            limit = QUIET_TICKS_START;
        run.ticks = 0;
        run.tickId = GLib.timeout_add(GLib.PRIORITY_DEFAULT,
            run.busy ? BEAT_BUSY_MS : BEAT_IDLE_MS, () => {
                if (++run.ticks >= limit)
                    this._fail('stopped answering');
                return GLib.SOURCE_CONTINUE;
            });
    }

    _read(run) {
        run.output.read_line_async(GLib.PRIORITY_DEFAULT, run.cancellable, (stream, result) => {
            let bytes = null;
            try {
                [bytes] = stream.read_line_finish(result);
            } catch {
                // Cancelled by _stop(), or broken: then it is the same as the end.
            }
            if (run !== this._run) {
                // The read that _stop() cancelled: nothing else uses this stream.
                try {
                    run.output.close(null);
                } catch {
                    // Already closed.
                }
                return;
            }
            if (bytes === null) {
                this._fail('ended');
                return;
            }
            const line = parse(bytes);
            try {
                if (line)
                    this._onLine(run, line);
            } finally {
                // Also when a callback throws: the helper is not to blame.
                if (run === this._run)
                    this._read(run);
            }
        });
    }

    _onLine(run, line) {
        const [kind, ...values] = line;
        if (kind === 'missing') {
            this._stop();
            this._letGo();
            this._setList([]);
            this._call('onMissing', 'libmanette');
            return;
        }

        const changed = this._state.apply(line);
        run.ticks = 0;
        if (run.busy !== this._state.busy || (kind === 'list' && !run.ready)) {
            run.busy = this._state.busy;
            run.ready ||= kind === 'list';
            this._watch(run);
        }

        if (kind === 'list') {
            this._setList(values[0]);
        } else if (kind === 'removed') {
            // `size` is right when onRemoved() asks; the list line follows.
            this._list = values[0];
            this._call('onRemoved');
        } else if (changed) {
            const name = {button: 'onButton', stick: 'onStick', trigger: 'onTrigger'}[kind];
            this._call(name, ...values);
        }
    }

    _setList(list) {
        this._list = list;
        const now = JSON.stringify(list);
        if (now === this._lastList)
            return;
        this._lastList = now;
        this._call('onListChanged');
    }

    _startLater(why) {
        const delays = this.constructor.restartMs;
        const delay = delays[Math.min(this._failures, delays.length - 1)];
        this._failures++;
        if (this._failures < delays.length)
            console.warn(`Joydesk: the controller helper ${why}, starting it again`);
        else if (this._failures === delays.length)
            console.warn(`Joydesk: the controller helper ${why} again and again, ` +
                'from now on trying once a minute');
        this._restartId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, delay, () => {
            this._restartId = 0;
            this._start();
            return GLib.SOURCE_REMOVE;
        });
    }

    _fail(why) {
        if (GLib.get_monotonic_time() - this._run.started > this.constructor.ranWellMs * 1000)
            this._failures = 0;
        this._stop();
        this._startLater(why);

        // The callbacks come last, because they may call open() or close().
        // onRemoved() before the releases, as in pads.js: nobody let go.
        this._list = [];
        this._call('onRemoved');
        this._letGo();
        this._setList([]);
    }

    // Everything back to rest, as if the user had let go.
    _letGo() {
        const last = this._state;
        this._state = new PadState();
        for (const name of last.held)
            this._call('onButton', name, false);
        for (const [which, stick] of Object.entries(last.sticks)) {
            if (stick.some(value => value !== 0))
                this._call('onStick', which, 0, 0);
        }
        for (const [which, value] of Object.entries(last.triggers)) {
            if (value !== 0)
                this._call('onTrigger', which, 0);
        }
    }
}
