// SPDX-License-Identifier: GPL-2.0-or-later
//
// What each button does. Used by both the extension and its settings window,
// so this file must not import anything.

// Every action a button can have. `login: true` means it may also run on the
// login and lock screens; anything else is ignored there, because nobody has
// logged in yet.
export const ACTIONS = {
    'none': {login: true},
    'click': {login: true},          // left click; hold to drag
    'right-click': {login: true},
    'middle-click': {login: true},
    'enter': {login: true},          // never on an empty password field there
    'escape': {login: true},
    'tab': {login: true},
    'shift-tab': {login: true},
    'up': {login: true},             // the arrow keys repeat while held
    'down': {login: true},
    'left': {login: true},
    'right': {login: true},
    'backspace': {login: true},      // repeats while held
    'space': {login: true},
    'keyboard': {login: true},       // show or hide the on-screen keyboard
    'slow-pointer': {login: true},   // while held, the pointer moves at a third of its speed
    'overview': {login: false},
    'app-grid': {login: false},
    'workspace-left': {login: false},
    'workspace-right': {login: false},
    'close-window': {login: false},
    'volume-up': {login: false},
    'volume-down': {login: false},
    'mute': {login: false},
    'play-pause': {login: false},
};

// Buttons by position (see pads.js), in the order the settings window shows
// them. 'guide' is left out: Steam and the kernel drivers use it themselves. It has
// only the setting guide-leaves-game.
export const DEFAULTS = {
    'south': 'click',
    'east': 'escape',
    'west': 'right-click',
    'north': 'keyboard',
    'start': 'enter',
    'select': 'overview',   // short press only; holding it is fixed
    'lb': 'shift-tab',
    'rb': 'tab',
    'lt': 'slow-pointer',
    'rt': 'backspace',
    'ls': 'mute',
    'rs': 'play-pause',
    'up': 'volume-up',
    'down': 'volume-down',
    'left': 'workspace-left',
    'right': 'workspace-right',
};

// `map` is the button-map setting as a plain object: only the changed buttons.
// Anything unknown in it falls back to the default.
export function actionFor(map, button) {
    const chosen = map[button];
    return Object.hasOwn(ACTIONS, chosen ?? '') ? chosen : DEFAULTS[button] ?? 'none';
}
