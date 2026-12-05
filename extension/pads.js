// SPDX-License-Identifier: GPL-2.0-or-later
//
// Reads game controllers through libmanette and reports them in one form:
// named buttons by position, and two sticks. Background: docs/pads.md.
//
// libmanette can translate events itself, but its translation mixes up the
// axes of pads whose axis codes have gaps (Switch Pro, Xbox over Bluetooth),
// and it repeats presses. So this file listens to the raw 'event' signal only
// and applies the same mapping text itself.
//
// Only pad-helper.js uses this file. libmanette can hang the program it is loaded
// in, so neither gnome-shell nor the settings window may load it: they use
// pad-client.js, which has the same interface.
//
//   const Manette = await loadManette();   // null: libmanette is not installed
//   const pads = new Pads(Manette, {       // every callback is optional
//       onButton(name, pressed) {},        // only when it changes
//       onStick(which, x, y) {},           // 'left' or 'right'; -1..1, down is +
//       onTrigger(which, value) {},        // 'lt' or 'rt'; 0..1, only 0 or 1 when
//                                          // the pad has buttons there
//       onRemoved() {},                    // a usable controller went away
//       onListChanged() {},                // `list` is different now
//   });
//   pads.open();    // look for controllers; call it again to look again
//   pads.close();   // stop; no callback comes after this
//   pads.size                    // how many usable controllers
//   pads.owns('045e', '0b13')    // is a usable one this vendor and product?
//   pads.list                    // every controller, also the ignored ones:
//       [{name, vendor, product, usable, reason, family}]
//       vendor, product: four lower-case hex digits
//       reason: '' when usable, else 'steam-virtual' or 'unknown-layout'
//       family: 'xbox', 'playstation', 'nintendo' or 'unknown'
//
// Button names are positions: south east west north, lb rb lt rt, select start
// guide, ls rs, up down left right. A trigger gives onButton() as well. When a
// pad leaves, onRemoved() comes first and then its releases. So you can tell
// them from a user who lets go, and not act on them. onListChanged() also
// comes from inside open() when that finds something new, but not when there is
// no controller, so read `list` once after open(). libmanette does not tell the
// state at the start: a stick or trigger counts as at rest until it moves. Do
// not call open() from a callback.
//
// A controller the user may not read is not in the list: libmanette drops it.

import GLib from 'gi://GLib';

// Kernel codes, from linux/input-event-codes.h.
const EV_KEY = 1;
const EV_ABS = 3;
const ABS_X = 0x00;
const ABS_Y = 0x01;
const ABS_Z = 0x02;
const ABS_RX = 0x03;
const ABS_RY = 0x04;
const ABS_RZ = 0x05;
const ABS_GAS = 0x09;
const ABS_BRAKE = 0x0a;
const ABS_HAT0X = 0x10;
const ABS_HAT0Y = 0x11;
const ABS_HAT3Y = 0x17;
const BTN_SOUTH = 0x130;
const BTN_EAST = 0x131;
const BTN_C = 0x132;
const BTN_X = 0x133;    // also called BTN_NORTH
const BTN_Y = 0x134;    // also called BTN_WEST
const BTN_TL = 0x136;
const BTN_TR = 0x137;
const BTN_TL2 = 0x138;
const BTN_TR2 = 0x139;
const BTN_SELECT = 0x13a;
const BTN_START = 0x13b;
const BTN_MODE = 0x13c;
const BTN_THUMBL = 0x13d;
const BTN_THUMBR = 0x13e;
const BTN_DPAD_UP = 0x220;
const BTN_DPAD_DOWN = 0x221;
const BTN_DPAD_LEFT = 0x222;
const BTN_DPAD_RIGHT = 0x223;

const SONY = '054c';
const NINTENDO = '057e';

// Whose names are printed on the buttons, by vendor id. Other makers sell pads
// with either kind of letters, so their id says nothing.
const FAMILIES = {'045e': 'xbox', [SONY]: 'playstation', [NINTENDO]: 'nintendo'};

// How far an axis must travel (0..1) to count as a pressed button, and how far
// back to count as released. Both are above one half: an axis that rests in
// its middle must never press a button, and must always be able to release it.
const PRESS_AT = 0.65;
const RELEASE_AT = 0.55;

// Names in the mapping text. Its a, b, x and y are Xbox positions, also on
// Nintendo pads, where the printed letters are the other way round.
const BUTTON_NAMES = {
    a: 'south', b: 'east', x: 'west', y: 'north',
    leftshoulder: 'lb', rightshoulder: 'rb',
    lefttrigger: 'lt', righttrigger: 'rt',
    back: 'select', start: 'start', guide: 'guide',
    leftstick: 'ls', rightstick: 'rs',
    dpup: 'up', dpdown: 'down', dpleft: 'left', dpright: 'right',
};
const STICK_NAMES = {
    leftx: ['left', 'x'], lefty: ['left', 'y'],
    rightx: ['right', 'x'], righty: ['right', 'y'],
};

// The directions of a hat in the mapping text: [axis, sign]. Up is negative.
const HAT_DIRECTIONS = {1: ['y', -1], 2: ['x', 1], 4: ['y', 1], 8: ['x', -1]};

/** @returns {Promise<object|null>} the Manette namespace, or null without it */
export async function loadManette() {
    try {
        // The version matters: libmanette's next API ("1") has no raw events.
        return (await import('gi://Manette?version=0.2')).default;
    } catch {
        return null;
    }
}

// The GUID is bus, vendor, product and version, each as a 32-bit little-endian
// hex number. All buses have the same form: only the first number differs. A
// device without ids has zeros there.
function readIds(guid) {
    const word = at => guid.slice(at + 2, at + 4) + guid.slice(at, at + 2);
    return {bustype: word(0), vendor: word(8), product: word(16), version: word(24)};
}

// The kernel's axis codes of a device, lowest first. libmanette cannot tell:
// once a pad has a mapping, has_input() answers about the mapped pad. These
// are small files in memory, not on a disk.
function readAxes(device) {
    const read = path => {
        const [ok, bytes] = GLib.file_get_contents(path);
        return ok ? new TextDecoder().decode(bytes).trim() : '';
    };
    const ids = Object.entries(readIds(device.get_guid()));
    const root = '/sys/class/input';
    let dir;
    try {
        dir = GLib.Dir.open(root, 0);
    } catch {
        return [];
    }
    let entry;
    while ((entry = dir.read_name())) {
        if (!entry.startsWith('event'))
            continue;
        const base = `${root}/${entry}/device`;
        try {
            // The name too: a pad's motion sensors have the same ids.
            if (!ids.every(([id, value]) => read(`${base}/id/${id}`) === value) ||
                read(`${base}/name`) !== device.get_name().trim())
                continue;
            // One 64-bit hex number, or two 32-bit ones on a 32-bit kernel.
            const mask = read(`${base}/capabilities/abs`).split(' ')
                .reduce((sum, part) => (sum << 32n) | BigInt(`0x${part}`), 0n);
            return Array.from({length: 64}, (_, code) => code)
                .filter(code => mask >> BigInt(code) & 1n);
        } catch {
            // This device went away while we looked. Try the next one.
        }
    }
    return [];
}

// A binding says where one value comes from (`from`) and what it drives:
//   button: a name, or stick + axis
//   part:   0 = the whole axis, 1 or -1 = only that half of it
//   side:   for a stick driven by buttons or halves: the side it pushes to
// `from` is 'b' + button number, 'k' + key code, or 'a' + axis code.

// From the mapping text: "guid,name,a:b0,leftx:a0,+righty:b3,dpup:h0.1,...".
function bindingsFromMapping(mapping, axes) {
    // The text numbers the axes that exist, lowest code first, without hats.
    const codes = axes.filter(code => code < ABS_HAT0X || code > ABS_HAT3Y);
    const bindings = new Map();

    for (const item of mapping.split(',')) {
        const match = item.match(
            /^([+-]?)([a-z]+):(?:b(\d+)|h(\d+)\.(\d+)|([+-]?)a(\d+)(~?))$/);
        if (!match)
            continue;
        const [, side, target, button, hat, direction, half, axis, inverted] = match;
        const binding = {part: 0, side: 0, sign: inverted ? -1 : 1};

        if (button !== undefined) {
            binding.from = `b${button}`;
        } else if (hat !== undefined) {
            if (!HAT_DIRECTIONS[direction])
                continue;
            const [hatAxis, sign] = HAT_DIRECTIONS[direction];
            binding.from = `a${ABS_HAT0X + 2 * hat + (hatAxis === 'y' ? 1 : 0)}`;
            binding.part = sign;
        } else {
            // An axis the pad does not have: leave it out, never guess.
            if (codes[axis] === undefined)
                continue;
            binding.from = `a${codes[axis]}`;
            binding.part = half ? Number(`${half}1`) : 0;
        }

        if (BUTTON_NAMES[target] && !side) {
            binding.button = BUTTON_NAMES[target];
        } else if (STICK_NAMES[target]) {
            [binding.stick, binding.axis] = STICK_NAMES[target];
            binding.side = side ? Number(`${side}1`) : 0;
            // A whole stick axis needs a whole axis, and one side needs
            // something that rests at zero. Anything else would leave the
            // stick pushed while nobody touches it.
            const whole = button === undefined && binding.part === 0;
            if (whole !== (binding.side === 0))
                continue;
        } else {
            continue;
        }
        // A later item for the same thing replaces the earlier one.
        bindings.set(side + target, binding);
    }
    return [...bindings.values()];
}

// For a pad that is not in libmanette's database. Returns null when the codes
// do not say clearly what is what: a trigger taken for a stick would push the
// pointer into a corner for ever.
function bindingsFromCodes(device, vendor) {
    const key = code => device.has_input(EV_KEY, code);
    const abs = code => device.has_input(EV_ABS, code);
    const bindings = [];
    const button = (code, name) => {
        if (key(code))
            bindings.push({from: `k${code}`, button: name, part: 0, side: 0, sign: 1});
    };
    const trigger = (code, name) =>
        bindings.push({from: `a${code}`, button: name, part: 0, side: 0, sign: 1});
    const stick = (which, x, y) => {
        for (const [code, axis] of [[x, 'x'], [y, 'y']])
            bindings.push({from: `a${code}`, stick: which, axis, part: 0, side: 0, sign: 1});
    };

    if (![BTN_SOUTH, BTN_EAST].every(key) || ![ABS_X, ABS_Y].every(abs))
        return null;
    stick('left', ABS_X, ABS_Y);

    if (key(BTN_C)) {
        // No gamepad driver for this one: the kernel numbered its buttons in
        // order, and the axes can mean anything. Only the Bluetooth layout of
        // Xbox and Android pads gives itself away, by its GAS and BRAKE.
        if (![ABS_Z, ABS_RZ, ABS_GAS, ABS_BRAKE].every(abs))
            return null;
        stick('right', ABS_Z, ABS_RZ);
        trigger(ABS_BRAKE, 'lt');
        trigger(ABS_GAS, 'rt');
    } else {
        const rightStick = abs(ABS_RX) && abs(ABS_RY);
        if (rightStick)
            stick('right', ABS_RX, ABS_RY);
        // Z and RZ are triggers only next to a right stick on RX and RY.
        if (rightStick && abs(ABS_Z) && abs(ABS_RZ)) {
            trigger(ABS_Z, 'lt');
            trigger(ABS_RZ, 'rt');
        } else {
            button(BTN_TL2, 'lt');
            button(BTN_TR2, 'rt');
        }
    }

    // The drivers disagree about two codes. Sony's and Nintendo's use them by
    // position, and so does libmanette's own Steam Deck driver (the only
    // device without mapping support). All others use them by Xbox label.
    const byPosition = vendor === SONY || vendor === NINTENDO ||
        device.supports_mapping?.() === false;
    button(BTN_SOUTH, 'south');
    button(BTN_EAST, 'east');
    button(BTN_X, byPosition ? 'north' : 'west');
    button(BTN_Y, byPosition ? 'west' : 'north');
    button(BTN_TL, 'lb');
    button(BTN_TR, 'rb');
    button(BTN_SELECT, 'select');
    button(BTN_START, 'start');
    button(BTN_MODE, 'guide');
    button(BTN_THUMBL, 'ls');
    button(BTN_THUMBR, 'rs');

    if (key(BTN_DPAD_UP)) {
        button(BTN_DPAD_UP, 'up');
        button(BTN_DPAD_DOWN, 'down');
        button(BTN_DPAD_LEFT, 'left');
        button(BTN_DPAD_RIGHT, 'right');
    } else {
        for (const [code, part, name] of [
            [ABS_HAT0Y, -1, 'up'], [ABS_HAT0Y, 1, 'down'],
            [ABS_HAT0X, -1, 'left'], [ABS_HAT0X, 1, 'right'],
        ])
            bindings.push({from: `a${code}`, button: name, part, side: 0, sign: 1});
    }
    return bindings;
}

const clamp = value => Math.max(-1, Math.min(1, value));

class Pad {
    constructor(ids, bindings) {
        this.ids = ids;
        this.held = new Set();
        this.triggers = {lt: 0, rt: 0};
        // Each stick axis is the sum of what drives it: one whole axis, or a
        // button for each side.
        this._drive = {left: {x: {}, y: {}}, right: {x: {}, y: {}}};
        this._bindings = new Map();
        for (const binding of bindings) {
            if (!this._bindings.has(binding.from))
                this._bindings.set(binding.from, []);
            this._bindings.get(binding.from).push(binding);
        }
    }

    bindings(from) {
        return this._bindings.get(from) ?? [];
    }

    push({stick, axis, side}, value) {
        this._drive[stick][axis][side] = value;
    }

    stick(which) {
        return ['x', 'y'].map(axis => {
            const drive = this._drive[which][axis];
            return clamp((drive[0] ?? 0) + (drive[1] ?? 0) - (drive[-1] ?? 0));
        });
    }
}

/**
 * Every usable pad, seen as one. A button is down while any pad holds it, and
 * a stick follows the pad that pushes it furthest, so a pad lying on the table
 * never disturbs the one in use.
 */
export class Pads {
    constructor(Manette, callbacks) {
        this._Manette = Manette;
        this._callbacks = callbacks;
        this._readAxes = readAxes;
        this._seen = new Map();     // device -> its entry in `list`
        this._pads = new Map();     // device -> Pad, only the usable ones
        this._signals = new Map();  // device -> signal id
        this._sticks = {left: [0, 0], right: [0, 0]};
        this._triggers = {lt: 0, rt: 0};
        this._ignored = new Set();  // GUIDs already mentioned in the log
        this._monitor = null;
        this._live = true;
        this._opening = false;
        this._lastList = '[]';
    }

    get size() {
        return this._pads.size;
    }

    get list() {
        // Sorted, because a new monitor can give the same pads in another order.
        return [...this._seen.values()].map(entry => ({...entry})).sort((a, b) =>
            a.name.localeCompare(b.name) || a.product.localeCompare(b.product));
    }

    owns(vendor, product) {
        return [...this._pads.values()].some(
            ({ids}) => ids.vendor === vendor && ids.product === product);
    }

    // libmanette opens a device once, when it appears. If that fails (no
    // permission yet) the device stays unknown to that monitor, so a rescan
    // needs a new one. A new monitor also has new device objects: the old
    // ones must go, or every event would come twice.
    open() {
        this._live = true;
        // A rescan that finds the same pads is not a change of the list.
        this._opening = true;
        try {
            this._reopen();
        } finally {
            this._opening = false;
        }
        this._checkList();
    }

    _reopen() {
        for (const device of [...this._pads.keys()])
            this._forget(device);
        this._seen.clear();
        this._closeMonitor();

        const monitor = new this._Manette.Monitor();
        this._monitor = monitor;
        this._monitorSignals = [
            monitor.connect('device-connected', (_, device) => this._addPad(device)),
            monitor.connect('device-disconnected', (_, device) => this._removePad(device)),
        ];
        const iter = monitor.iterate();
        let [ok, device] = iter.next();
        while (ok) {
            this._addPad(device);
            [ok, device] = iter.next();
        }
    }

    close() {
        this._live = false;
        for (const device of [...this._pads.keys()])
            this._forget(device);
        this._seen.clear();
        this._lastList = '[]';
        this._closeMonitor();
    }

    _checkList() {
        const now = JSON.stringify(this.list);
        if (this._opening || !this._live || now === this._lastList)
            return;
        this._lastList = now;
        this._callbacks.onListChanged?.();
    }

    _closeMonitor() {
        for (const id of this._monitorSignals ?? [])
            this._monitor.disconnect(id);
        this._monitorSignals = null;
        this._monitor = null;
    }

    _addPad(device) {
        if (this._seen.has(device))
            return;
        const ids = readIds(device.get_guid());
        const reason = this._use(device, ids);
        this._seen.set(device, {
            name: device.get_name(),
            vendor: ids.vendor,
            product: ids.product,
            usable: reason === '',
            reason,
            family: FAMILIES[ids.vendor] ?? 'unknown',
        });
        this._checkList();
    }

    // Start to listen to a pad. Returns '', or why we leave it alone.
    _use(device, ids) {
        // Steam's virtual pad repeats what the real pad does. libmanette
        // skips it since 0.2.10; older versions do not.
        if (ids.vendor === '28de' && ids.product === '11ff')
            return 'steam-virtual';

        const mapping = device.get_mapping();
        const bindings = mapping
            ? bindingsFromMapping(mapping, this._readAxes(device))
            : bindingsFromCodes(device, ids.vendor);
        if (!bindings) {
            const guid = device.get_guid();
            if (!this._ignored.has(guid)) {
                this._ignored.add(guid);
                console.log(`Joydesk: ignoring "${device.get_name()}" ` +
                    `(${guid}): unknown button layout`);
            }
            return 'unknown-layout';
        }

        this._pads.set(device, new Pad(ids, bindings));
        this._signals.set(device,
            device.connect('event', (_, event) => this._onEvent(device, event)));
        return '';
    }

    _removePad(device) {
        this._seen.delete(device);
        if (this._pads.has(device)) {
            this._forget(device, () => {
                if (this._live)
                    this._callbacks.onRemoved?.();
            });
        }
        this._checkList();
    }

    // Let go of a pad, and of whatever only that pad was holding. `beforeReleases`
    // is called when `size` and `list` are already without it.
    _forget(device, beforeReleases = null) {
        const pad = this._pads.get(device);
        device.disconnect(this._signals.get(device));
        this._signals.delete(device);
        this._pads.delete(device);
        beforeReleases?.();
        for (const name of pad.held) {
            if (!this._isHeld(name))
                this._sendButton(name, false);
        }
        this._updateStick('left');
        this._updateStick('right');
        this._updateTrigger('lt');
        this._updateTrigger('rt');
    }

    _onEvent(device, event) {
        const {EventType} = this._Manette;
        const pad = this._pads.get(device);
        if (!pad)
            return;

        switch (event.get_event_type()) {
        case EventType.EVENT_BUTTON_PRESS:
        case EventType.EVENT_BUTTON_RELEASE: {
            const value = event.get_event_type() === EventType.EVENT_BUTTON_PRESS ? 1 : 0;
            // The mapping text counts buttons; without it, we go by code.
            this._apply(pad, `b${event.get_hardware_index()}`, value, true);
            this._apply(pad, `k${event.get_hardware_code()}`, value, true);
            break;
        }
        case EventType.EVENT_ABSOLUTE: {
            const [ok, code, value] = event.get_absolute();
            if (ok)
                this._apply(pad, `a${code}`, value, false);
            break;
        }
        case EventType.EVENT_HAT: {
            const [ok, code, value] = event.get_hat();
            if (ok)
                this._apply(pad, `a${code}`, Math.sign(value), false);
            break;
        }
        }
    }

    _apply(pad, from, raw, isButton) {
        // Releases first: a D-pad can jump from one side straight to the other.
        const pressed = [];
        for (const binding of pad.bindings(from)) {
            const value = raw * binding.sign;
            // How far it is pressed, 0..1. A whole axis starts at -1.
            let level = value;
            if (binding.part !== 0)
                level = Math.max(0, value * binding.part);
            else if (!isButton)
                level = (value + 1) / 2;

            if (binding.button) {
                if (binding.button in pad.triggers) {
                    pad.triggers[binding.button] = level;
                    this._updateTrigger(binding.button);
                }
                const held = pad.held.has(binding.button);
                if (level > (held ? RELEASE_AT : PRESS_AT))
                    pressed.push(binding.button);
                else
                    this._setButton(pad, binding.button, false);
            } else {
                pad.push(binding, binding.side === 0 ? clamp(value) : level);
                this._updateStick(binding.stick);
            }
        }
        for (const name of pressed)
            this._setButton(pad, name, true);
    }

    _isHeld(name) {
        return [...this._pads.values()].some(pad => pad.held.has(name));
    }

    _setButton(pad, name, pressed) {
        if (pad.held.has(name) === pressed)
            return;
        const before = this._isHeld(name);
        if (pressed)
            pad.held.add(name);
        else
            pad.held.delete(name);
        if (this._isHeld(name) !== before)
            this._sendButton(name, pressed);
    }

    _sendButton(name, pressed) {
        if (this._live)
            this._callbacks.onButton?.(name, pressed);
    }

    _updateStick(which) {
        let best = [0, 0];
        for (const pad of this._pads.values()) {
            const stick = pad.stick(which);
            if (Math.hypot(...stick) > Math.hypot(...best))
                best = stick;
        }
        const last = this._sticks[which];
        if (best[0] === last[0] && best[1] === last[1])
            return;
        this._sticks[which] = best;
        if (this._live)
            this._callbacks.onStick?.(which, ...best);
    }

    _updateTrigger(which) {
        if (!this._callbacks.onTrigger)
            return;
        const best = Math.max(0, ...[...this._pads.values()].map(pad => pad.triggers[which]));
        if (best === this._triggers[which])
            return;
        this._triggers[which] = best;
        if (this._live)
            this._callbacks.onTrigger(which, best);
    }
}
