// SPDX-License-Identifier: GPL-2.0-or-later
//
// The program that reads the controllers: gjs -m pad-helper.js [--triggers]
// pad-client.js starts it, and explains there why it exists and what it writes.

import GLib from 'gi://GLib';

import {Pads, loadManette} from './pads.js';
import {BEAT_BUSY_MS, BEAT_IDLE_MS, PadState} from './pad-client.js';

const loop = new GLib.MainLoop(null, false);
const state = new PadState();
let beatId = 0;

function beat(ms) {
    if (beatId)
        GLib.source_remove(beatId);
    beatId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
        send('beat');
        return GLib.SOURCE_CONTINUE;
    });
}

function send(...line) {
    // print() writes the text out at once. It converts to the character set of
    // the locale, which may know only ASCII, so a name must not need more.
    print(JSON.stringify(line).replace(/[^\x20-\x7e]/g,
        char => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`));
    const wasBusy = state.busy;
    state.apply(line);
    if (state.busy !== wasBusy)
        beat(state.busy ? BEAT_BUSY_MS : BEAT_IDLE_MS);
}

// Our input closes when the program that started us ends, in any way. Nothing
// is ever written to it.
GLib.io_add_watch(GLib.IOChannel.unix_new(0), GLib.PRIORITY_DEFAULT, GLib.IOCondition.HUP, () => {
    loop.quit();
    return GLib.SOURCE_REMOVE;
});

const Manette = await loadManette();
if (Manette) {
    // Four digits are finer than any stick, and keep the lines short.
    const round = value => Math.round(value * 1e4) / 1e4;
    const callbacks = {
        onButton: (name, pressed) => send('button', name, pressed),
        onStick: (which, x, y) => send('stick', which, round(x), round(y)),
        onRemoved: () => send('removed', pads.list),
        onListChanged: () => send('list', pads.list),
    };
    if (ARGV.includes('--triggers'))
        callbacks.onTrigger = (which, value) => send('trigger', which, round(value));

    const pads = new Pads(Manette, callbacks);
    pads.open();
    send('list', pads.list);    // also when it is empty: "I have looked"
    beat(BEAT_IDLE_MS);
    await loop.runAsync();
} else {
    send('missing');
}
