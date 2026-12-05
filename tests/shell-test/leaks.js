// SPDX-License-Identifier: GPL-2.0-or-later
//
// Remembers every timer, signal handler and virtual device the extension makes,
// and says which of them are still there. Also compares GNOME's keyboard object
// with how it looked before the extension was ever switched on.

import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import System from 'system';

import {EventEmitter} from 'resource:///org/gnome/shell/misc/signals.js';
import * as KeyboardUI from 'resource:///org/gnome/shell/ui/keyboard.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {UUID, wait} from './shell.js';

const TIMERS = [
    'timeout_add', 'timeout_add_seconds', 'idle_add',
    'timeout_add_once', 'timeout_add_seconds_once', 'idle_add_once',
];

// The line that made it, when that is in the extension. Only the nearest line
// counts: when the extension asks GNOME to make its keyboard, GNOME's own signals
// are not the extension's. The helpers in between are skipped.
const HELPERS = /\/leaks\.js|\/signalTracker\.js|\/signals\.js|\/org\/gnome\/gjs\/|self-hosted/;
function line(stack) {
    const nearest = stack.split('\n').find(l => l && !HELPERS.test(l)) ?? '';
    return nearest.includes(`/${UUID}/`) ? nearest.slice(nearest.lastIndexOf('/') + 1) : '';
}

// A destroyed object has no signals any more, and must not be asked.
function connected({id, object}) {
    if (!(object instanceof GObject.Object))
        return object.signalHandlerIsConnected(id);
    return !/DISPOSED|FINALIZED/.test(`${object}`) &&
        GObject.signal_handler_is_connected(object, id);
}

export class LeakWatch {
    constructor() {
        this._undo = [];
        this._timers = [];
        this._handlers = [];
        this._devices = [];
        this.seen = {timers: 0, handlers: 0, devices: 0};

        for (const name of TIMERS) {
            if (GLib[name])
                this._wrap(GLib, name, (id, _self, where) => this._timers.push({id, where}));
        }
        const onConnect = (id, object, where) => this._handlers.push({id, object, where});
        this._wrap(GObject.Object.prototype, 'connect', onConnect);
        this._wrap(GObject.Object.prototype, 'connect_after', onConnect);
        this._wrap(EventEmitter.prototype, 'connect', onConnect);
        this._wrap(Clutter.Seat.prototype, 'create_virtual_device',
            (device, _self, where) => this._devices.push({ref: new WeakRef(device), where}));
    }

    _wrap(holder, name, note) {
        const real = holder[name];
        holder[name] = function (...args) {
            const result = real.apply(this, args);
            const where = line(new Error().stack);
            if (where)
                note(result, this, where);
            return result;
        };
        this._undo.push(() => (holder[name] = real));
    }

    stop() {
        this._undo.forEach(undo => undo());
        this._undo = [];
    }

    // What the extension made and did not clean up, as text for the report.
    async left() {
        // A virtual device goes away when nothing in JS points at it any more.
        for (let i = 0; i < 3; i++) {
            await wait(100);
            System.gc();
        }
        const context = GLib.MainContext.default();
        const left = [
            ...this._timers.filter(t => context.find_source_by_id(t.id))
                .map(t => `timer ${t.where}`),
            ...this._handlers.filter(connected).map(h => `signal ${h.where}`),
            ...this._devices.filter(d => d.ref.deref()).map(d => `device ${d.where}`),
        ];
        this.seen = {
            timers: this._timers.length,
            handlers: this._handlers.length,
            devices: this._devices.length,
        };
        return left;
    }
}

// --- GNOME's keyboard object ----------------------------------------------------

// The last input device and the list of listeners change by themselves.
const CHANGES_BY_ITSELF = /^(_lastDevice|_signalConnections.*|_nextConnectionId)$/;

function properties(object) {
    return new Map(Reflect.ownKeys(object)
        .filter(key => !CHANGES_BY_ITSELF.test(String(key)))
        .map(key => [key, Object.getOwnPropertyDescriptor(object, key)]));
}

export class KeyboardSnapshot {
    constructor() {
        this._objects = [
            Main.keyboard, Object.getPrototypeOf(Main.keyboard), KeyboardUI.Keyboard.prototype,
        ];
        this._before = this._objects.map(properties);
    }

    // Names of everything that is not the same as in the snapshot.
    changes() {
        const changed = [];
        this._objects.forEach((object, i) => {
            const before = this._before[i];
            const now = properties(object);
            for (const key of new Set([...before.keys(), ...now.keys()])) {
                const [a, b] = [before.get(key), now.get(key)];
                if (a?.value !== b?.value || a?.get !== b?.get || a?.set !== b?.set)
                    changed.push(String(key));
            }
        });
        return changed;
    }
}
