// SPDX-License-Identifier: GPL-2.0-or-later
//
// Takes the place of pads.js next to a copy of pad-helper.js (see helper.js), so
// the real helper program and the real Pads run, and only libmanette is imitated.
// No device is made and none is opened. Two files next to this one steer it:
//
//   plugged   names of the layouts in fakePad.js that are plugged in now
//   orders    lines that are added while it runs:
//                 key CODE 0|1       a button of the last pad in "plugged"
//                 axis CODE VALUE    one of its axes
//                 spin               loop for ever, as libmanette can
//                 exit               end in the middle of everything

import GLib from 'gi://GLib';
import System from 'system';

import * as Layouts from './fakePad.js';
import {Pads as RealPads} from './real-pads.js';

const HERE = GLib.path_get_dirname(GLib.filename_from_uri(import.meta.url)[0]);
const LOOK_MS = 10;

const read = name => {
    try {
        return new TextDecoder().decode(GLib.file_get_contents(`${HERE}/${name}`)[1]);
    } catch {
        return '';
    }
};

const EventType = {
    EVENT_NOTHING: -1, EVENT_BUTTON_PRESS: 0, EVENT_BUTTON_RELEASE: 1,
    EVENT_ABSOLUTE: 2, EVENT_HAT: 3,
};

class Monitor {
    constructor() {
        this._handlers = {};
        this._names = '';
        this._pads = [];
        this._done = read('orders').length;   // only orders that come from now on
        this._look();
        this._timer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, LOOK_MS, () => {
            this._look();
            this._obey();
            return GLib.SOURCE_CONTINUE;
        });
    }

    connect(signal, handler) {
        this._handlers[signal] = handler;
        return signal;
    }

    disconnect(signal) {
        delete this._handlers[signal];
    }

    iterate() {
        const pads = [...this._pads];
        return {next: () => [pads.length > 0, pads.shift()]};
    }

    _look() {
        const names = read('plugged');
        if (names === this._names)
            return;
        this._names = names;
        const old = this._pads;
        this._pads = names.split(' ').filter(n => n)
            .map(name => new Layouts.FakePad(Layouts[name], EventType));
        old.forEach(pad => this._handlers['device-disconnected']?.(this, pad));
        this._pads.forEach(pad => this._handlers['device-connected']?.(this, pad));
    }

    _obey() {
        const orders = read('orders');
        const lines = orders.slice(this._done).split('\n').filter(l => l);
        this._done = orders.length;
        for (const line of lines) {
            const [what, code, value] = line.split(' ');
            if (what === 'spin') {
                for (;;)
                    ;
            }
            if (what === 'exit')
                System.exit(1);
            this._pads.at(-1)[what](Number(code), what === 'key' ? value === '1' : Number(value));
        }
    }
}

// The real one looks up axis codes in /sys, where an imitated pad is not.
export class Pads extends RealPads {
    constructor(...args) {
        super(...args);
        this._readAxes = device => device.axes;
    }
}

export const loadManette = () => Promise.resolve({Monitor, EventType});
