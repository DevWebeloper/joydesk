// SPDX-License-Identifier: GPL-2.0-or-later
//
// Select and Start, held together, pause and resume the pad.

import GLib from 'gi://GLib';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {
    hold, leftButtonDown, sweep, tap, wait, waitFor, withForm, withSettings,
} from './shell.js';

const HOLD = 1700;   // a bit more than the 1.5 s of the extension
const APP_STARTED = `${GLib.getenv('CD_DIR')}/app-started`;

const other = button => button === 'start' ? 'select' : 'start';

// Nobody presses two buttons at exactly the same time.
export async function bothButtons(desk, firstDown = 'select', firstUp = 'start', ms = HOLD) {
    desk._onButton(firstDown, true);
    await wait(100);
    desk._onButton(other(firstDown), true);
    await wait(ms);
    desk._onButton(firstUp, false);
    await wait(50);
    desk._onButton(other(firstUp), false);
    await wait(200);
}

export async function startAndSelect(desk, check) {
    await withForm(null, async form => {
        // Enter would press this button. In a chat it would send the message.
        await form.focusButton();
        await withSettings(desk, {'select-hold-app': 'cd-test-app.desktop'}, async () => {
            for (const down of ['select', 'start']) {
                for (const up of ['select', 'start']) {
                    let nothing, paused, resumed;
                    const keys = await form.keysDuring(async () => {
                        await bothButtons(desk, down, up, 200);
                        await wait(400);
                        nothing = !desk._paused() && !Main.overview.visible;
                        await bothButtons(desk, down, up);
                        paused = desk._paused() && await sweep(desk) === 0;
                        await bothButtons(desk, down, up);
                        resumed = !desk._paused() && await sweep(desk) > 0;
                    });
                    const started = GLib.unlink(APP_STARTED) === 0;
                    check(`${down} first, then ${other(down)}, ${up} up first: ` +
                        'pauses and resumes when held, and does nothing else',
                        nothing && paused && resumed && !keys.length && !form.clicks && !started &&
                        !Main.overview.visible,
                        `short: nothing ${nothing}, paused ${paused}, resumed ${resumed}, keys ${keys}, app ${started}`);
                    if (desk._paused())
                        await bothButtons(desk);
                    Main.overview.hide();
                    await waitFor(() => !Main.overview.visible);
                    await form.focusButton();
                    form.clicks = 0;
                }
            }
        });

        await hold(desk, 'start', HOLD);
        await wait(200);
        check('start alone, held for long, is one Enter', form.clicks === 1 && !desk._paused(),
            `${form.clicks}`);

        await withSettings(desk, {'button-map': {'start': 'click'}}, async () => {
            desk._onButton('start', true);
            await wait(400);
            const down = leftButtonDown();
            desk._onButton('start', false);
            await wait(100);
            check('click on start can drag', down && !leftButtonDown());
            const mouse = await form.mouseDuring(() => tap(desk, 'start'));
            check('and a short press is one click', mouse.length === 1 && !leftButtonDown(),
                `${mouse}`);
        });
        await withSettings(desk, {'button-map': {'start': 'backspace'}}, async () => {
            const keys = await form.keysDuring(() => hold(desk, 'start', 1100));
            check('backspace on start repeats', keys.length >= 3, `${keys.length}`);
        });

        // These last as long as their button is down.
        for (const action of ['click', 'backspace', 'slow-pointer']) {
            await withSettings(desk, {'button-map': {'start': action}}, async () => {
                const stuck = [];
                for (const ms of [300, HOLD]) {
                    form.entry.text = 'a'.repeat(200);
                    await form.focusEntry();
                    await bothButtons(desk, 'start', 'start', ms);
                    const {length} = form.entry.text;
                    await wait(500);
                    if (leftButtonDown() || desk._held.size || form.entry.text.length !== length)
                        stuck.push(ms);
                    if (desk._paused())
                        await bothButtons(desk);
                    // So that one failure does not spoil the checks after it.
                    desk._releaseAll();
                }
                check(`${action} on start does not stay down when select is pressed too`,
                    !stuck.length, `after ${stuck} ms`);
            });
        }
    });
}

// The helper ended, or the controller left, with Start down.
export async function lostWithStart(desk, check) {
    desk._onButton('start', true);
    desk._pads._call('onRemoved');
    await wait(50);
    await tap(desk, 'select');
    check('start lost with its controller is forgotten: select works as before',
        await waitFor(() => Main.overview.visible) && !desk._paused());
    Main.overview.hide();
    await waitFor(() => !Main.overview.visible);

    // What the helper writes when a pad leaves with a button down.
    const lose = async button => {
        const pads = desk._pads;
        const line = (...values) => pads._onLine(pads._run, values);
        const list = pads.list;
        line('button', button, true);
        await wait(100);
        line('removed', list);
        line('button', button, false);
        await wait(400);
    };
    await withForm(null, async form => {
        await form.focusButton();
        await withSettings(desk, {'button-map': {'lt': 'escape'}}, async () => {
            for (const button of ['start', 'lt']) {
                const keys = await form.keysDuring(() => lose(button));
                check(`${button} lost with its controller presses no key`, !keys.length, `${keys}`);
            }
        });
    });
    await lose('select');
    check('select lost with its controller opens nothing', !Main.overview.visible);
}

export async function pauseAndLock(desk, check) {
    await bothButtons(desk);
    const paused = desk._paused();
    Main.sessionMode.pushMode('unlock-dialog');
    try {
        await wait(800);
        const moved = await sweep(desk);
        check('a paused pad works on the lock screen', paused && moved > 0, `${paused} ${moved}`);
    } finally {
        Main.sessionMode.popMode('unlock-dialog');
    }
    await wait(800);
    const moved = await sweep(desk);
    check('and the pause is over after it', !desk._paused() && moved > 0, `${moved}`);
    if (desk._paused())
        await bothButtons(desk);
}

// With a window of a real app, not in full screen at the start and at the end.
export async function pauseInApp(desk, check, win) {
    const focusAway = async () => {
        win.minimize();
        const away = await waitFor(() => global.display.focus_window !== win);
        await wait(300);
        win.unminimize();
        win.activate(global.display.get_current_time_roundtrip());
        const back = await waitFor(() => global.display.focus_window === win);
        await wait(300);
        return away && back;
    };

    await bothButtons(desk);
    const changed = await focusAway();
    let moved = await sweep(desk);
    check('a pause lasts when the focus goes to another window and back',
        changed && desk._paused() && moved === 0, `${changed} ${moved}`);
    if (desk._paused())
        await bothButtons(desk);
    moved = await sweep(desk);
    check('until it is ended with the buttons', !desk._paused() && moved > 0, `${moved}`);
    await focusAway();

    win.make_fullscreen();
    const paused = await waitFor(() => desk._paused());
    await bothButtons(desk, 'start');
    moved = await sweep(desk);
    check('start first, then select, resumes the pad in a full-screen window',
        paused && !desk._paused() && moved > 0, `${paused} ${moved}`);
    if (desk._paused())
        await bothButtons(desk);
    await focusAway();
    check('that ends when the focus goes away: the window pauses the pad again',
        win.fullscreen && desk._paused());
    win.unmake_fullscreen();
    await waitFor(() => !desk._paused());
}

// The button in the middle puts a game away and brings it back.
export async function leaveGame(desk, check, win, startOther) {
    const focused = w => waitFor(() => global.display.focus_window === w);
    const state = () => `focus ${global.display.focus_window?.get_title()}, ` +
        `minimized ${win.minimized}, full screen ${win.fullscreen}, paused ${desk._paused()}`;

    win.make_fullscreen();
    await waitFor(() => desk._paused());
    await tap(desk, 'guide');
    await wait(400);
    check('the middle button does nothing in a game while its setting is off',
        !win.minimized && desk._paused(), state());

    await withSettings(desk, {'guide-leaves-game': true}, async () => {
        await hold(desk, 'guide', 900);
        await wait(400);
        check('a long press does not leave the game', !win.minimized && desk._paused(), state());

        desk._onButton('guide', true);
        await tap(desk, 'south');
        desk._onButton('guide', false);
        await wait(400);
        check('nor does a press together with another button', !win.minimized, state());

        desk._onButton('guide', true);
        desk._pads._call('onRemoved');
        desk._onButton('guide', false);
        await wait(400);
        check('nor does a controller that drops out', !win.minimized, state());

        await tap(desk, 'guide');
        const away = await waitFor(() => win.minimized && !desk._paused());
        const moved = await sweep(desk);
        check('a short press leaves it, and the pad works on the desktop',
            away && moved > 0, `${state()}, moved ${moved}`);

        Main.sessionMode.pushMode('unlock-dialog');
        try {
            await wait(800);
            await tap(desk, 'guide');
            await wait(400);
            check('on the lock screen the button brings nothing back', win.minimized, state());
        } finally {
            Main.sessionMode.popMode('unlock-dialog');
        }
        await wait(800);

        await tap(desk, 'guide');
        check('the next press goes back to the game, full screen and paused',
            await focused(win) && !win.minimized && win.fullscreen && desk._paused(), state());
        desk._onButton('guide', true);
        global.display.emit('in-fullscreen-changed');
        desk._onButton('guide', false);
        check('a window that changes during the press does not cancel it',
            await waitFor(() => win.minimized), state());
        await tap(desk, 'guide');
        await focused(win);
        win.unmake_fullscreen();
        await waitFor(() => !desk._paused());

        await bothButtons(desk);
        await tap(desk, 'guide');
        const free = await waitFor(() => win.minimized) && !desk._paused();
        await tap(desk, 'guide');
        check('a game in a window, paused by hand, is paused again after coming back',
            free && await focused(win) && desk._paused(), state());
        if (desk._paused())
            await bothButtons(desk);

        const app = startOther();
        try {
            await waitFor(() => global.display.focus_window &&
                global.display.focus_window !== win, 30000);
            const behind = global.display.focus_window;
            behind.make_fullscreen();
            await waitFor(() => behind.fullscreen);
            win.activate(global.display.get_current_time_roundtrip());
            await focused(win);
            win.make_fullscreen();
            await waitFor(() => desk._paused());

            await tap(desk, 'guide');
            const both = await waitFor(() => win.minimized && behind.minimized);
            check('a full-screen window behind the game goes away with it', both, state());
            await tap(desk, 'guide');
            check('and comes back behind it',
                await focused(win) && !win.minimized && !behind.minimized, state());

            win.unmake_fullscreen();
            behind.activate(global.display.get_current_time_roundtrip());
            await focused(behind);
            await waitFor(() => desk._paused());
            await tap(desk, 'guide');
            await waitFor(() => behind.minimized);
        } finally {
            app.force_exit();
        }
        await wait(800);
        await focused(win);
        await tap(desk, 'guide');
        await wait(400);
        check('a game that was closed is forgotten',
            !desk._left && !win.minimized && !desk._paused(), state());
    });
}
