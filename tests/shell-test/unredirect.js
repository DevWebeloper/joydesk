// SPDX-License-Identifier: GPL-2.0-or-later
//
// GNOME's keyboard asks Mutter not to show full-screen windows directly while it is
// open. If it goes away without taking that back, games are slower until logout.

import Meta from 'gi://Meta';

import {
    device, keyboardShown, noBanners, push, switchOff, switchOn, tap, wait, waitFor, withForm,
    withSettings,
} from './shell.js';

/** Counts the requests that were not taken back. Make it before anything else. */
export class UnredirectCount {
    constructor() {
        this.open = 0;
        this._wrap('disable_unredirect', 1);
        this._wrap('enable_unredirect', -1);
    }

    _wrap(name, change) {
        const count = this;
        const real = Meta.Compositor.prototype[name];
        Meta.Compositor.prototype[name] = function () {
            count.open += change;
            return real.call(this);
        };
    }
}

const useMouse = desk => desk._onLastDevice(device('/dev/input/event9'));

// All the ways in which an open keyboard is taken away by something else than its
// own hide: soon after it began to open, in the middle, and when it is all there.
const AWAY = {
    'a real mouse is used': useMouse,
    'the session goes to the background': async desk => {
        desk._setSessionActive(false);
        await wait(800);
        desk._setSessionActive(true);
        useMouse(desk);
    },
    'the extension is switched off': async () => {
        await switchOff();
        await wait(800);
        await switchOn();
    },
};

export async function unredirect(desk, check, count) {
    await noBanners();   // "Controller paused" may be left

    for (const auto of [true, false]) {
        for (const [name, takeAway] of Object.entries(AWAY)) {
            for (const ms of [0, 60, 600]) {
                await withForm(null, form => withSettings(desk, {'auto-keyboard': auto}, async () => {
                    useMouse(desk);
                    await wait(500);
                    const before = count.open;
                    await form.focusButton();
                    await push(desk, 'left', 0.5, 0, 50);
                    await (auto ? form.focusEntry() : tap(desk, 'north'));
                    const shown = await waitFor(keyboardShown);
                    await wait(ms);
                    const during = count.open;
                    await takeAway(desk);
                    const hidden = await waitFor(() => !keyboardShown());
                    await wait(600);
                    check(`full-screen windows are shown directly again: auto-keyboard ${auto}, ` +
                        `${name} ${ms} ms after the keyboard opened`,
                    shown && during > before && hidden && count.open === before,
                    `${before}, ${during}, ${count.open}`);
                }));
            }
        }
    }
}
