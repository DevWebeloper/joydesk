// SPDX-License-Identifier: GPL-2.0-or-later
//
// Tests for extension/pads.js.
//
//   gjs -m tests/pads-test.js            with imitated devices, no hardware
//   gjs -m tests/pads-test.js --uinput   also with the real libmanette and
//                                        virtual pads
//
// WARNING: --uinput can freeze a desktop whose shell has libmanette loaded, see
// uinput-pad.py. It is skipped there. Run it where no such desktop is running.
//
// The imitated events have the fields, the values and the order that
// libmanette 0.2.13 gave for the same virtual pads.

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import System from 'system';

import {Pads, loadManette} from '../extension/pads.js';

const EventType = {
    EVENT_NOTHING: -1,
    EVENT_BUTTON_PRESS: 0,
    EVENT_BUTTON_RELEASE: 1,
    EVENT_ABSOLUTE: 2,
    EVENT_HAT: 3,
};

const XPAD_KEYS = [0x130, 0x131, 0x133, 0x134, 0x136, 0x137,
    0x13a, 0x13b, 0x13c, 0x13d, 0x13e];
const SONY_KEYS = [0x130, 0x131, 0x133, 0x134, 0x136, 0x137, 0x138, 0x139,
    0x13a, 0x13b, 0x13c, 0x13d, 0x13e];
const NINTENDO_KEYS = [0x130, 0x131, 0x133, 0x134, 0x135, 0x136, 0x137, 0x138,
    0x139, 0x13a, 0x13b, 0x13c, 0x13d, 0x13e];
const HID_KEYS = Array.from({length: 15}, (_, i) => 0x130 + i);
const FULL_AXES = [0, 1, 2, 3, 4, 5, 16, 17];
const XBOX_BT_AXES = [0, 1, 2, 5, 9, 10, 16, 17];

const XBOX = {
    guid: '030000005e0400008e02000014010000', keys: XPAD_KEYS, axes: FULL_AXES,
    mapping: 'a:b0,b:b1,back:b6,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,' +
        'guide:b8,leftshoulder:b4,leftstick:b9,lefttrigger:a2,leftx:a0,lefty:a1,' +
        'rightshoulder:b5,rightstick:b10,righttrigger:a5,rightx:a3,righty:a4,' +
        'start:b7,x:b2,y:b3',
};
const XBOX_BT = {
    guid: '050000005e040000200b000017050000', keys: HID_KEYS, axes: XBOX_BT_AXES,
    mapping: 'a:b0,b:b1,back:b10,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,' +
        'guide:b12,leftshoulder:b6,leftstick:b13,lefttrigger:a5,leftx:a0,lefty:a1,' +
        'rightshoulder:b7,rightstick:b14,righttrigger:a4,rightx:a2,righty:a3,' +
        'start:b11,x:b3,y:b4',
};
const DUALSENSE = {
    guid: '030000004c050000e60c000011810000', keys: SONY_KEYS, axes: FULL_AXES,
    mapping: 'a:b0,b:b1,back:b8,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,' +
        'guide:b10,leftshoulder:b4,leftstick:b11,lefttrigger:a2,leftx:a0,lefty:a1,' +
        'rightshoulder:b5,rightstick:b12,righttrigger:a5,rightx:a3,righty:a4,' +
        'start:b9,x:b3,y:b2',
};
const SWITCH_PRO = {
    guid: '030000007e0500000920000011810000', keys: NINTENDO_KEYS,
    axes: [0, 1, 3, 4, 16, 17],
    mapping: 'a:b0,b:b1,back:b9,dpdown:h0.4,dpleft:h0.8,dpright:h0.2,dpup:h0.1,' +
        'guide:b11,leftshoulder:b5,leftstick:b12,lefttrigger:b7,leftx:a0,lefty:a1,' +
        'misc1:b4,rightshoulder:b6,rightstick:b13,righttrigger:b8,rightx:a2,' +
        'righty:a3,start:b10,x:b3,y:b2',
};
const PLAIN = {guid: '0300000009120000f1ff000001000000', keys: XPAD_KEYS, axes: FULL_AXES};

class FakeDevice {
    constructor({guid, keys, axes, mapping = null, mappable = true, name = 'fake pad'}) {
        Object.assign(this, {guid, keys, axes, mapping, mappable, name});
        this._handlers = new Map();
        this._nextId = 1;
        this._index = 0;
    }

    get_guid() {
        return this.guid;
    }

    get_name() {
        return this.name;
    }

    get_mapping() {
        return this.mapping && `${this.guid},fake pad,${this.mapping},`;
    }

    supports_mapping() {
        return this.mappable;
    }

    // With a mapping, libmanette answers for a full, mapped pad.
    has_input(type, code) {
        if (this.mapping)
            return type === 1 ? code !== 0x132 && code !== 0x135 : [0, 1, 3, 4].includes(code);
        return (type === 1 ? this.keys : this.axes).includes(code);
    }

    connect(signal, handler) {
        // Only the raw signal: pads.js must not depend on the mapped ones.
        if (signal !== 'event')
            throw new Error(`unexpected signal ${signal}`);
        this._handlers.set(this._nextId, handler);
        return this._nextId++;
    }

    disconnect(id) {
        if (!this._handlers.delete(id))
            throw new Error(`no handler ${id}`);
    }

    get listeners() {
        return this._handlers.size;
    }

    _emit(fields) {
        this._index = fields.index ?? this._index;
        const event = {
            get_event_type: () => fields.type,
            get_hardware_type: () => fields.hwType,
            get_hardware_code: () => fields.code,
            get_hardware_index: () => this._index,
            get_button: () => fields.hwType === 1 ? [true, fields.code] : [false, 0],
            get_absolute: () => fields.type === EventType.EVENT_ABSOLUTE
                ? [true, fields.code, fields.value] : [false, 0, 0],
            get_hat: () => fields.type === EventType.EVENT_HAT
                ? [true, fields.code, fields.value] : [false, 0, 0],
        };
        for (const handler of [...this._handlers.values()])
            handler(this, event);
    }

    // Every change is followed by the kernel's "that was all" event.
    _send(fields) {
        this._emit(fields);
        this._emit({type: EventType.EVENT_NOTHING, hwType: 0, code: 0});
    }

    key(code, value) {
        this._send({
            type: value ? EventType.EVENT_BUTTON_PRESS : EventType.EVENT_BUTTON_RELEASE,
            hwType: 1, code, index: this.keys.indexOf(code),
        });
    }

    // libmanette gives the axis code as the index, and -1..1 as the value.
    abs(code, value) {
        this._send({type: EventType.EVENT_ABSOLUTE, hwType: 3, code, index: code, value});
    }

    hat(code, value) {
        this._send({type: EventType.EVENT_HAT, hwType: 3, code, index: code - 16, value});
    }
}

class FakeMonitor {
    static devices = [];
    static live = 0;

    constructor() {
        FakeMonitor.last = this;
        this.handlers = new Map();
    }

    connect(signal, handler) {
        FakeMonitor.live++;
        this.handlers.set(signal, handler);
        return signal;
    }

    disconnect(id) {
        if (this.handlers.delete(id))
            FakeMonitor.live--;
    }

    iterate() {
        const left = [...FakeMonitor.devices];
        return {next: () => left.length ? [true, left.shift()] : [false, null]};
    }
}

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

function recorder(Manette = null) {
    const log = [];
    const round = value => Math.round(value * 100) / 100 + 0;
    const pads = new Pads(Manette ?? {EventType, Monitor: FakeMonitor}, {
        onButton: (name, pressed) => log.push(`${pressed ? '+' : '-'}${name}`),
        onStick: (which, x, y) => log.push(`${which} ${round(x)} ${round(y)}`),
        onRemoved: () => log.push('removed'),
    });
    // The real one looks in /sys, where an imitated device is not.
    if (!Manette)
        pads._readAxes = device => device.axes;
    return {pads, take: () => log.splice(0)};
}

// One pad. Returns the device and a function that gives the new callbacks.
function single(spec) {
    const {pads, take} = recorder();
    const device = new FakeDevice(spec);
    pads._addPad(device);
    return {pads, take, device};
}

// Press and release these codes; the names that come back, in order.
function tap(spec, codes) {
    const {take, device} = single(spec);
    return codes.map(code => {
        device.key(code, 1);
        device.key(code, 0);
        return take().join(' ');
    });
}

const both = names => names.split(' ').map(name => `+${name} -${name}`);

const tests = {
    'mapped Xbox pad (xpad driver)'() {
        equal(tap(XBOX, XPAD_KEYS),
            both('south east west north lb rb select start guide ls rs'), 'Xbox buttons');
        const {take, device} = single(XBOX);
        device.abs(0, 0.5);
        device.abs(1, -1);
        device.abs(3, 0.25);
        device.abs(4, 1);
        equal(take(), ['left 0.5 0', 'left 0.5 -1', 'right 0.25 0', 'right 0.25 1'],
            'Xbox sticks');
    },

    'mapped Xbox pad over Bluetooth (gaps in the axis codes)'() {
        equal(tap(XBOX_BT, HID_KEYS),
            ['+south -south', '+east -east', '', '+west -west', '+north -north', '',
                ...both('lb rb'), '', '', ...both('select start guide ls rs')],
            'Xbox Bluetooth buttons');
        const {take, device} = single(XBOX_BT);
        device.abs(2, 0.5);
        device.abs(5, 1);
        device.abs(10, 1);
        device.abs(9, 1);
        equal(take(), ['right 0.5 0', 'right 0.5 1', '+lt', '+rt'],
            'Xbox Bluetooth right stick and triggers');
    },

    'mapped PlayStation pad'() {
        equal(tap(DUALSENSE, SONY_KEYS),
            [...both('south east north west lb rb'), '', '', ...both('select start guide ls rs')],
            'PlayStation buttons; the trigger buttons are covered by their axes');
        const {take, device} = single(DUALSENSE);
        device.abs(2, 1);
        device.abs(5, 1);
        device.abs(3, -1);
        equal(take(), ['+lt', '+rt', 'right -1 0'], 'PlayStation triggers and stick');
    },

    'mapped Switch Pro pad'() {
        equal(tap(SWITCH_PRO, NINTENDO_KEYS),
            [...both('south east north west'), '', ...both('lb rb lt rt select start guide ls rs')],
            'Switch Pro buttons by position');
        const {take, device} = single(SWITCH_PRO);
        device.abs(3, 0.6);
        device.abs(4, 0.6);
        equal(take(), ['right 0.6 0', 'right 0.6 0.6'], 'Switch Pro right stick');
    },

    'pad without a mapping, standard codes'() {
        equal(tap(PLAIN, XPAD_KEYS),
            both('south east west north lb rb select start guide ls rs'), 'plain buttons');
        const {take, device} = single(PLAIN);
        device.abs(3, 1);
        device.abs(2, 1);
        device.abs(5, 1);
        device.hat(16, 1);
        equal(take(), ['right 1 0', '+lt', '+rt', '+right'], 'plain axes');
        // The same two codes mean the opposite on Sony and Nintendo pads.
        equal(tap({...DUALSENSE, mapping: null}, [0x133, 0x134]), both('north west'),
            'Sony pad without a mapping');
        equal(tap({...SWITCH_PRO, mapping: null}, [0x133, 0x134, 0x138]),
            both('north west lt'), 'Switch Pro without a mapping');
        // libmanette's own Steam Deck driver.
        equal(tap({
            guid: '03000000de2800000512000000000000', mappable: false,
            keys: [...SONY_KEYS, 0x220, 0x221, 0x222, 0x223], axes: [0, 1, 3, 4],
        }, [0x133, 0x134, 0x138, 0x220]), both('north west lt up'), 'Steam Deck');
    },

    'Bluetooth pad without a mapping, Xbox/Android layout'() {
        const {take, device} = single({...XBOX_BT, mapping: null});
        device.abs(2, 1);
        device.abs(10, 1);
        device.abs(9, 1);
        device.key(0x133, 1);
        equal(take(), ['right 1 0', '+lt', '+rt', '+west'], 'plain Bluetooth pad');
    },

    'devices that cannot be trusted are ignored'() {
        const bad = {
            'generic pad, axes unknown': {keys: HID_KEYS.slice(0, 12), axes: [0, 1, 2, 5, 16, 17]},
            'generic pad with all axes': {keys: HID_KEYS.slice(0, 14), axes: FULL_AXES},
            'joystick': {keys: [0x120, 0x121, 0x122], axes: [0, 1, 2]},
            'no stick': {keys: XPAD_KEYS, axes: [16, 17]},
            'no buttons (motion sensor)': {keys: [], axes: [0, 1, 2, 3, 4, 5]},
        };
        for (const [what, caps] of Object.entries(bad)) {
            const {pads, take, device} = single(
                {guid: '0300000009120000f3ff000001000000', ...caps});
            device.abs(0, 1);
            device.abs(2, -1);
            device.key(0x130, 1);
            equal([pads.size, device.listeners, take()], [0, 0, []], what);
        }
        // Left stick only: Z and RZ are not taken for a stick or for triggers.
        const {take, device} = single({...PLAIN, axes: [0, 1, 2, 5]});
        device.abs(2, -1);
        device.abs(5, 1);
        device.abs(0, 1);
        equal(take(), ['left 1 0'], 'Z and RZ without a right stick');
    },

    'an ignored device is logged once'() {
        const {pads} = recorder();
        const spec = {guid: '0300000009120000f3ff000001000000', keys: [], axes: []};
        const lines = [];
        GLib.log_set_writer_func((level, fields) => {
            lines.push(new TextDecoder().decode(fields.MESSAGE));
            return GLib.LogWriterOutput.HANDLED;
        });
        pads._addPad(new FakeDevice(spec));
        pads._addPad(new FakeDevice(spec));
        GLib.log_set_writer_default();
        equal([lines.length, lines[0].includes(spec.guid)], [1, true], 'one line for two tries');
    },

    'Steam virtual pad'() {
        const {pads, device} = single(
            {...XBOX, guid: '03000000de280000ff11000001000000'});
        equal([pads.size, device.listeners], [0, 0], 'Steam virtual pad is ignored');
    },

    'hat D-pad'() {
        for (const spec of [XBOX, PLAIN]) {
            const {take, device} = single(spec);
            device.hat(16, -1);
            device.hat(17, -1);
            device.hat(16, 1);      // straight across, without a stop in the middle
            device.hat(16, -1);
            device.hat(16, 1);
            device.hat(17, 0);
            device.hat(17, 1);
            device.hat(17, 1);
            device.hat(16, 0);
            device.hat(17, 0);
            equal(take(), ['+left', '+up', '-left', '+right', '-right', '+left',
                '-left', '+right', '-up', '+down',
                '-right', '-down'], 'hat directions');
        }
    },

    'button D-pad'() {
        const keys = [...XPAD_KEYS, 0x220, 0x221, 0x222, 0x223];
        const expected = both('up down left right');
        equal(tap({...PLAIN, keys}, keys.slice(11)), expected, 'plain D-pad buttons');
        equal(tap({
            ...XBOX, keys,
            mapping: 'a:b0,b:b1,dpup:b11,dpdown:b12,dpleft:b13,dpright:b14,leftx:a0,lefty:a1',
        }, keys.slice(11)), expected, 'mapped D-pad buttons');
    },

    'axis D-pad and other mapping forms'() {
        const {take, device} = single({
            ...XBOX,
            mapping: 'dpup:-a1,dpdown:+a1,+rightx:b2,-rightx:b3,-righty:h0.1,+righty:h0.4,' +
                'leftx:a0~,lefttrigger:+a2,rightx:b4,+lefty:a3,lefty:a40,righttrigger:a9,' +
                'a:b99,misc1:b0,platform:Linux',
        });
        device.abs(1, -1);
        device.abs(1, 1);
        device.abs(1, 0);
        equal(take(), ['+up', '-up', '+down', '-down'], 'D-pad on an axis');
        device.key(0x133, 1);
        device.key(0x133, 0);
        device.key(0x134, 1);
        device.key(0x134, 0);
        device.hat(17, -1);
        device.hat(17, 0);
        equal(take(), ['right 1 0', 'right 0 0', 'right -1 0', 'right 0 0',
            'right 0 -1', 'right 0 0'], 'stick made of buttons');
        device.abs(0, 1);
        device.abs(0, 0);
        device.abs(2, 1);
        equal(take(), ['left -1 0', 'left 0 0', '+lt'], 'inverted axis, half axis');
        device.key(0x136, 1);       // rightx:b4 would be a one-sided stick
        device.abs(3, -1);          // +lefty:a3 would rest half way
        device.abs(5, 1);
        equal(take(), [], 'forms that could leave a stick pushed are dropped');
    },

    'axes that cannot be read'() {
        const {take, device} = single({...XBOX, axes: []});
        device.abs(0, 1);
        device.abs(2, 1);
        device.key(0x130, 1);
        device.hat(17, -1);
        equal(take(), ['+south', '+up'], 'buttons still work, no axis is guessed');
    },

    'duplicate presses and stray releases'() {
        const {take, device} = single(PLAIN);
        device.key(0x130, 0);
        device.key(0x130, 1);
        device.key(0x130, 2);
        device.key(0x130, 1);
        device.key(0x130, 0);
        device.key(0x130, 0);
        equal(take(), ['+south', '-south'], 'one press, one release');
    },

    'trigger hysteresis'() {
        const {take, device} = single(XBOX);
        for (const value of [-1, 0, 0.02, 0.2, 0.31, 0.25, 0.31, 0.15, 0.09, 0.2, -1])
            device.abs(2, value);
        equal(take(), ['+lt', '-lt'], 'no flutter around the threshold');
        // An axis that rests in the middle can neither press nor stay pressed.
        for (const value of [0.05, 0, 1, 0.05, 0])
            device.abs(2, value);
        equal(take(), ['+lt', '-lt'], 'axis that rests in the middle');
    },

    'two pads'() {
        const {pads, take} = recorder();
        const [a, b] = [new FakeDevice(XBOX), new FakeDevice(SWITCH_PRO)];
        pads._addPad(a);
        pads._addPad(b);
        pads._addPad(a);
        equal([pads.size, a.listeners], [2, 1], 'the same pad twice counts once');
        equal([pads.owns('045e', '028e'), pads.owns('057e', '2009'), pads.owns('054c', '0ce6')],
            [true, true, false], 'owns');
        a.key(0x130, 1);
        b.key(0x130, 1);
        a.key(0x130, 0);
        equal(take(), ['+south'], 'still held by the other pad');
        b.key(0x130, 0);
        equal(take(), ['-south'], 'released by the last pad');

        a.abs(0, 0.01);             // a resting stick that trembles a little
        b.abs(0, 0.8);
        a.abs(0, -0.01);
        a.abs(0, 0.02);
        equal(take(), ['left 0.01 0', 'left 0.8 0'], 'the moving stick wins');

        a.key(0x131, 1);
        b.key(0x136, 1);
        take();
        pads._removePad(a);
        equal(take(), ['removed', '-east'], 'removal releases only what that pad held');
        b.key(0x136, 0);
        b.abs(0, 0);
        equal(take(), ['-lb', 'left 0 0'], 'the other pad goes on');
    },

    'disconnect while pressed'() {
        const {pads, take, device} = single(XBOX);
        device.key(0x130, 1);
        device.hat(16, 1);
        device.abs(0, 1);
        device.abs(4, 1);
        take();
        pads._removePad(device);
        equal(take(), ['removed', '-south', '-right', 'left 0 0', 'right 0 0'],
            'everything is let go');
        equal([pads.size, device.listeners], [0, 0], 'nothing left behind');
        pads._removePad(device);
        equal(take(), [], 'a second removal does nothing');
    },

    'open, rescan and close'() {
        const {pads, take} = recorder();
        const [first, second] = [new FakeDevice(XBOX), new FakeDevice(XBOX)];
        FakeMonitor.devices = [first];
        pads.open();
        FakeMonitor.last.handlers.get('device-connected')(null, first);
        equal([pads.size, first.listeners], [1, 1], 'listed and announced counts once');
        first.key(0x130, 1);
        first.abs(0, 1);
        take();

        // A new monitor has a new object for the same pad.
        FakeMonitor.devices = [second];
        pads.open();
        equal(take(), ['-south', 'left 0 0'], 'rescan lets go of what was held');
        equal([pads.size, first.listeners, second.listeners, FakeMonitor.live],
            [1, 0, 1, 2], 'rescan leaves one monitor and one device');
        second.key(0x130, 1);
        equal(take(), ['+south'], 'events come once after a rescan');
        FakeMonitor.last.handlers.get('device-disconnected')(null, second);
        equal(take(), ['removed', '-south'], 'the monitor reports a removal');

        pads._addPad(second);
        second.key(0x130, 1);
        take();
        pads.close();
        equal([take(), pads.size, second.listeners, FakeMonitor.live], [[], 0, 0, 0],
            'close is silent and complete');
        pads.close();
        pads.open();
        second.key(0x130, 1);
        equal(take(), ['+south'], 'open works after close');
        pads.close();
        FakeMonitor.devices = [];
    },

    'list'() {
        const log = [];
        const pads = new Pads({EventType, Monitor: FakeMonitor}, {
            onRemoved: () => log.push(`removed ${pads.list.length}`),
            onListChanged: () => log.push(`list ${pads.list.length}`),
        });
        pads._readAxes = device => device.axes;
        const take = () => log.splice(0);
        const steam = {...PLAIN, guid: '03000000de280000ff11000001000000', name: 'steam'};
        const unknown = {guid: '0300000009120000f3ff000001000000', name: 'odd',
            keys: HID_KEYS.slice(0, 12), axes: [0, 1, 2, 5, 16, 17]};
        const specs = [{...XBOX, name: 'x'}, {...DUALSENSE, name: 'p'},
            {...SWITCH_PRO, name: 'n'}, {...PLAIN, name: 'a'}, steam, unknown];

        equal(pads.list, [], 'empty before open');
        FakeMonitor.devices = specs.map(spec => new FakeDevice(spec));
        pads.open();
        equal(take(), ['list 6'], 'open reports the list once');
        equal(pads.list.map(pad => Object.values(pad).join()), [
            'a,1209,fff1,true,,unknown',
            'n,057e,2009,true,,nintendo',
            'odd,1209,fff3,false,unknown-layout,unknown',
            'p,054c,0ce6,true,,playstation',
            'steam,28de,11ff,false,steam-virtual,unknown',
            'x,045e,028e,true,,xbox',
        ], 'every controller is listed');
        equal([pads.size, pads.owns('28de', '11ff')], [4, false], 'ignored ones do not count');

        // The same pads again, in another order, as new objects.
        FakeMonitor.devices = specs.toReversed().map(spec => new FakeDevice(spec));
        pads.open();
        equal(take(), [], 'a rescan that finds the same is no change');

        const {handlers} = FakeMonitor.last;
        const [odd, , plain] = FakeMonitor.devices;
        handlers.get('device-disconnected')(null, odd);
        equal(take(), ['list 5'], 'an ignored one leaves: no onRemoved');
        handlers.get('device-disconnected')(null, plain);
        equal(take(), ['removed 4', 'list 4'], 'a usable one leaves');
        handlers.get('device-disconnected')(null, plain);
        equal(take(), [], 'a second removal does nothing');
        handlers.get('device-connected')(null, odd);
        handlers.get('device-connected')(null, odd);
        equal(take(), ['list 5'], 'an ignored one comes, once');
        pads.list[0].name = 'changed';
        equal(pads.list[0].name, 'n', 'the list is a copy');

        // A pad that becomes usable: the same one, now with a mapping.
        FakeMonitor.devices = [new FakeDevice(unknown)];
        pads.open();
        take();
        const mapping = `${unknown.guid},odd,a:b0,b:b1,`;
        FakeMonitor.devices = [new FakeDevice({...unknown, mapping})];
        pads.open();
        equal([take(), pads.list[0].usable], [['list 1'], true], 'usable changes');

        // No callback for buttons and sticks here: that must be fine.
        FakeMonitor.devices[0].key(0x130, 1);
        pads.close();
        equal([take(), pads.list], [[], []], 'close is silent and empties the list');
        pads.open();
        equal(take(), ['list 1'], 'open after close reports again');
        pads.close();
        FakeMonitor.devices = [];
    },

    'triggers as a value'() {
        const log = [];
        const pads = new Pads({EventType, Monitor: FakeMonitor}, {
            onButton: (name, pressed) => log.push(`${pressed ? '+' : '-'}${name}`),
            onTrigger: (which, value) => log.push(`${which} ${Math.round(value * 100) / 100}`),
        });
        pads._readAxes = device => device.axes;
        const take = () => log.splice(0);
        const [a, b, digital] = [XBOX, XBOX_BT, SWITCH_PRO].map(spec => new FakeDevice(spec));
        FakeMonitor.devices = [a, b, digital];
        pads.open();
        equal(take(), [], 'nothing at rest');

        a.abs(2, 0);
        a.abs(2, 0);
        a.abs(2, 1);
        equal(take(), ['lt 0.5', 'lt 1', '+lt'], 'value on change, then the button');
        b.abs(10, 0);
        equal(take(), [], 'the pad pressed furthest wins');
        a.abs(2, -1);
        equal(take(), ['lt 0.5', '-lt'], 'then the other one');
        b.abs(9, 1);
        equal(take(), ['rt 1', '+rt'], 'the right one');
        FakeMonitor.last.handlers.get('device-disconnected')(null, b);
        equal(take(), ['-rt', 'lt 0', 'rt 0'], 'zero when the pad leaves');

        digital.key(0x138, 1);
        digital.key(0x138, 0);
        equal(take(), ['lt 1', '+lt', 'lt 0', '-lt'], 'buttons give 1 and 0');
        digital.key(0x139, 1);
        take();
        FakeMonitor.devices = [new FakeDevice(SWITCH_PRO)];
        pads.open();
        equal(take(), ['-rt', 'rt 0'], 'zero on a rescan');
        FakeMonitor.devices[0].key(0x138, 1);
        take();
        pads.close();
        equal(take(), [], 'close is silent');
        pads.open();
        FakeMonitor.devices[0].key(0x138, 1);
        equal(take(), ['lt 1', '+lt'], 'a new start after close');
        pads.close();
        FakeMonitor.devices = [];
    },

    'closing from inside a callback'() {
        const log = [];
        const pads = new Pads({EventType, Monitor: FakeMonitor}, {
            onButton: (name, pressed) => {
                log.push([name, pressed]);
                pads.close();
            },
            onStick: () => log.push('stick'),
            onRemoved: () => log.push('removed'),
        });
        pads._readAxes = device => device.axes;
        const device = new FakeDevice(XBOX);
        pads._addPad(device);
        device.key(0x130, 1);
        device.key(0x130, 0);
        equal(log, [['south', true]], 'no callback after close');
    },
};

// ---------------------------------------------------------------- real pads

const SCRIPT = GLib.build_filenamev([
    GLib.path_get_dirname(GLib.filename_from_uri(import.meta.url)[0]), 'uinput-pad.py']);

const sleep = ms => new Promise(resolve => GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
    resolve();
    return GLib.SOURCE_REMOVE;
}));

async function until(condition, ms = 3000) {
    for (let waited = 0; waited < ms && !condition(); waited += 20)
        await sleep(20);
    return condition();
}

class VirtualPad {
    constructor(mode) {
        this._process = Gio.Subprocess.new(['python3', SCRIPT, mode],
            Gio.SubprocessFlags.STDIN_PIPE | Gio.SubprocessFlags.STDOUT_SILENCE);
    }

    send(...lines) {
        this._process.get_stdin_pipe().write_all(
            new TextEncoder().encode(lines.map(line => `${line}\n`).join('')), null);
    }

    // The script lets go of everything, waits, and then removes the pad. Never
    // kill it instead: a pad that vanishes with a button down can hang every
    // program that uses libmanette. An imitated device covers that case.
    remove() {
        this._process.get_stdin_pipe().close(null);
    }
}

// mode: [commands, expected callbacks]
const REAL = {
    'xbox-usb': [[
        'key 0x130 1', 'key 0x130 0', 'key 0x133 1', 'key 0x133 0', 'key 0x134 1',
        'key 0x134 0', 'abs 3 32767', 'abs 4 32767', 'abs 2 255', 'abs 5 255',
        'abs 17 -1', 'abs 17 0',
    ], ['+south', '-south', '+west', '-west', '+north', '-north', 'right 1 0',
        'right 1 1', '+lt', '+rt', '+up', '-up']],
    'xbox-bt': [[
        'key 0x133 1', 'key 0x133 0', 'key 0x134 1', 'key 0x134 0', 'abs 2 65535',
        'abs 5 65535', 'abs 10 1023', 'abs 9 1023', 'key 0x13a 1', 'key 0x13b 1',
    ], ['+west', '-west', '+north', '-north', 'right 1 0', 'right 1 1', '+lt', '+rt',
        '+select', '+start']],
    'dualsense': [[
        'key 0x133 1', 'key 0x133 0', 'key 0x134 1', 'key 0x134 0', 'abs 3 255',
        'abs 4 255', 'key 0x138 1', 'abs 2 255', 'abs 5 255', 'abs 16 -1',
    ], ['+north', '-north', '+west', '-west', 'right 1 0', 'right 1 1', '+lt', '+rt',
        '+left']],
    'switch-pro': [[
        'key 0x130 1', 'key 0x131 1', 'key 0x133 1', 'key 0x134 1', 'abs 3 32767',
        'abs 4 32767', 'key 0x138 1', 'key 0x139 1', 'key 0x135 1',
    ], ['+south', '+east', '+north', '+west', 'right 1 0', 'right 1 1', '+lt', '+rt']],
    'plain-xpad': [[
        'key 0x133 1', 'key 0x133 2', 'key 0x133 0', 'abs 0 32767', 'abs 2 255',
        'abs 16 1', 'abs 16 -1',
    ], ['+west', '-west', 'left 1 0', '+lt', '+right', '-right', '+left']],
    'plain-bt': [['abs 2 65535', 'abs 5 65535', 'abs 10 1023', 'abs 9 1023'],
        ['right 1 0', 'right 1 1', '+lt', '+rt']],
};

// Only our own pads: a real one on this computer must not disturb the test.
function realRecorder(Manette) {
    const result = recorder(Manette);
    const {pads} = result;
    result.seen = [];
    pads._addPad = device => {
        if (!device.get_name().startsWith('virtual test pad'))
            return;
        result.seen.push(device);
        Pads.prototype._addPad.call(pads, device);
    };
    return result;
}

async function testReal() {
    const Manette = await loadManette();
    equal(Manette !== null, true, 'libmanette loads');

    for (const [mode, [commands, expected]] of Object.entries(REAL)) {
        const {pads, take} = realRecorder(Manette);
        pads.open();
        const pad = new VirtualPad(mode);
        equal(await until(() => pads.size === 1), true, `${mode} appears`);
        pad.send(...commands);
        await sleep(150);
        equal(take(), expected, `${mode} events`);
        pad.remove();
        equal(await until(() => pads.size === 0), true, `${mode} disappears`);
        const end = take();
        equal(end[0], 'removed', `${mode} removal is reported first`);
        equal(end.filter(entry => entry.startsWith('+')), [], `${mode} removal presses nothing`);
        pads.close();
        print(`ok   real ${mode}`);
    }

    for (const mode of ['generic-hid', 'steam-virtual']) {
        const {pads, take} = realRecorder(Manette);
        pads.open();
        const pad = new VirtualPad(mode);
        await sleep(600);
        pad.send('abs 0 255', 'key 0x130 1');
        await sleep(100);
        equal([pads.size, take()], [0, []], `${mode} is ignored`);
        pad.remove();
        await sleep(100);
        pads.close();
        print(`ok   real ${mode}`);
    }

    // Two pads, a rescan while a button is down, and one pad leaving.
    const {pads, take, seen} = realRecorder(Manette);
    pads.open();
    const [a, b] = [new VirtualPad('switch-pro'), new VirtualPad('dualsense')];
    equal(await until(() => pads.size === 2), true, 'two pads appear');
    a.send('key 0x130 1');
    await sleep(100);
    b.send('key 0x130 1');
    await sleep(100);
    equal(take(), ['+south'], 'two real pads, one press');
    const before = seen.length;
    pads.open();
    equal([pads.size, seen.length - before, take()], [2, 2, ['-south']], 'rescan');
    b.send('abs 0 255');
    await sleep(100);
    equal(take(), ['left 1 0'], 'events come once after a rescan');
    a.remove();
    equal(await until(() => pads.size === 1), true, 'one of two pads leaves');
    equal(take(), ['removed'], 'the other pad keeps its stick');
    b.remove();
    await until(() => pads.size === 0);
    equal(take().slice(0, 2), ['removed', 'left 0 0'], 'the last pad leaves');
    pads.close();
    print('ok   real two pads');
}

for (const [name, test] of Object.entries(tests)) {
    const before = failures;
    test();
    print(`${failures === before ? 'ok  ' : 'FAIL'} ${name}`);
}
if (ARGV.includes('--uinput')) {
    const [, , why, status] = GLib.spawn_sync(null, ['python3', SCRIPT, 'check'], null,
        GLib.SpawnFlags.SEARCH_PATH, null);
    if (status === 0)
        await testReal();
    else
        print(`skip real pads: ${new TextDecoder().decode(why).trim()}`);
}
print(`${checks} checks, ${failures} failed`);
System.exit(failures ? 1 : 0);
