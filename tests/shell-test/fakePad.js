// SPDX-License-Identifier: GPL-2.0-or-later
//
// Imitated controllers for the real Pads object, in the helper program: the same
// shape as in tests/pads-test.js, which has all layouts. Here a few are enough to
// see that a press goes the whole way, from the device event to a click in the shell.

const KEYS = [0x130, 0x131, 0x133, 0x134, 0x136, 0x137, 0x13a, 0x13b, 0x13c, 0x13d, 0x13e];
const SONY_KEYS = [...KEYS.slice(0, 6), 0x138, 0x139, ...KEYS.slice(6)];
const AXES = [0, 1, 2, 3, 4, 5, 16, 17];

const XBOX_MAPPING = 'a:b0,b:b1,x:b2,y:b3,leftshoulder:b4,rightshoulder:b5,' +
    'back:b6,start:b7,guide:b8,leftstick:b9,rightstick:b10,' +
    'leftx:a0,lefty:a1,rightx:a3,righty:a4,lefttrigger:a2,righttrigger:a5,' +
    'dpup:h0.1,dpright:h0.2,dpdown:h0.4,dpleft:h0.8';
const SONY_MAPPING = 'a:b0,b:b1,y:b2,x:b3,leftshoulder:b4,rightshoulder:b5,' +
    'back:b8,start:b9,guide:b10,leftstick:b11,rightstick:b12,' +
    'leftx:a0,lefty:a1,rightx:a3,righty:a4,lefttrigger:a2,righttrigger:a5,' +
    'dpup:h0.1,dpright:h0.2,dpdown:h0.4,dpleft:h0.8';

export const XBOX = {
    guid: '030000005e0400008e02000014010000', keys: KEYS, mapping: XBOX_MAPPING,
};
export const DUALSENSE = {
    guid: '030000004c050000e60c000011810000', keys: SONY_KEYS, mapping: SONY_MAPPING,
};
// Not in libmanette's list, but the kernel's codes say clearly what is what.
export const UNMAPPED = {
    guid: '0300000009120000f1ff000001000000', keys: KEYS, mapping: null,
};
// Steam's virtual pad repeats what the real pad does.
export const STEAM_VIRTUAL = {
    guid: '03000000de280000ff11000001000000', keys: KEYS, mapping: XBOX_MAPPING,
};

export const SOUTH = 0x130;
export const TRIANGLE = 0x133;   // on a PlayStation pad
export const LEFT_X = 0;

export class FakePad {
    // Types is libmanette's own EventType.
    constructor({guid, keys, mapping}, Types) {
        Object.assign(this, {guid, keys, mapping, Types, axes: AXES, handlers: new Map()});
    }

    get_guid() {
        return this.guid;
    }

    get_name() {
        return 'imitated pad';
    }

    get_mapping() {
        return this.mapping && `${this.guid},imitated pad,${this.mapping},`;
    }

    supports_mapping() {
        return true;
    }

    has_input(type, code) {
        return (type === 1 ? this.keys : this.axes).includes(code);
    }

    connect(_signal, handler) {
        const id = this.handlers.size + 1;
        this.handlers.set(id, handler);
        return id;
    }

    disconnect(id) {
        this.handlers.delete(id);
    }

    _send(event) {
        for (const handler of [...this.handlers.values()])
            handler(this, event);
    }

    key(code, pressed) {
        this._send({
            get_event_type: () => pressed
                ? this.Types.EVENT_BUTTON_PRESS : this.Types.EVENT_BUTTON_RELEASE,
            get_hardware_code: () => code,
            get_hardware_index: () => this.keys.indexOf(code),
        });
    }

    axis(code, value) {
        this._send({
            get_event_type: () => this.Types.EVENT_ABSOLUTE,
            get_absolute: () => [true, code, value],
        });
    }
}
