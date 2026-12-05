// SPDX-License-Identifier: GPL-2.0-or-later
//
// LT and the stick that scrolls: up is Ctrl and +, down is Ctrl and -.

import Clutter from 'gi://Clutter';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {bothButtons} from './pause.js';
import {
    hold, leftButtonDown, middle, pointTo, push, tap, wait, waitFor, withForm, withSettings,
} from './shell.js';

const NAMES = {
    [Clutter.KEY_Control_L]: 'Ctrl',
    [Clutter.KEY_plus]: '+',
    [Clutter.KEY_minus]: '-',
    [Clutter.KEY_Escape]: 'Esc',
    [Clutter.KEY_Tab]: 'Tab',
    [Clutter.KEY_ISO_Left_Tab]: 'Tab',
};
// How it must look: "/" is a key that goes up.
const LARGER = 'Ctrl + /+ /Ctrl';
const SMALLER = 'Ctrl - /- /Ctrl';

const UP = -0.9;
const DOWN = 0.9;

export const ctrlDown = () =>
    (global.get_pointer()[2] & Clutter.ModifierType.CONTROL_MASK) !== 0;

// Everything that arrives while something runs. Shift is left out: whether + needs
// it depends on the keyboard layout. While a form is open only the form gets the events.
async function record(run) {
    const actor = global.stage.get_grab_actor() ?? global.stage;
    const keys = [];
    let wheel = 0;
    const id = actor.connect('captured-event', (_actor, event) => {
        const type = event.type();
        if (type === Clutter.EventType.KEY_PRESS || type === Clutter.EventType.KEY_RELEASE) {
            const key = event.get_key_symbol();
            if (key !== Clutter.KEY_Shift_L)
                keys.push((type === Clutter.EventType.KEY_PRESS ? '' : '/') + (NAMES[key] ?? key));
        } else if (type === Clutter.EventType.SCROLL &&
            event.get_scroll_direction() !== Clutter.ScrollDirection.SMOOTH) {
            wheel++;
        }
        return Clutter.EVENT_PROPAGATE;
    });
    try {
        await run();
        await wait(100);
    } finally {
        actor.disconnect(id);
    }
    return {keys: keys.join(' '), wheel};
}

async function zoomed(desk, x, y, ms = 200, stick = 'right') {
    desk._onButton('lt', true);
    await wait(50);
    const moved = await push(desk, stick, x, y, ms);
    desk._onButton('lt', false);
    return moved;
}

export async function zoom(desk, check) {
    await withForm(null, async form => {
        await form.focusButton();
        await pointTo(desk, ...middle(form.button));

        for (const [name, y, expected] of [['up', UP, LARGER], ['down', DOWN, SMALLER]]) {
            const {keys, wheel} = await record(() => zoomed(desk, 0, y));
            check(`LT and the right stick ${name}: ${expected}, once, and no scrolling`,
                keys === expected && wheel === 0 && !ctrlDown(), `${keys}, wheel ${wheel}`);
        }

        let seen = await record(async () => {
            desk._onButton('lt', true);
            await push(desk, 'right', 0.2, UP, 100);
            await push(desk, 'right', -0.2, DOWN, 100);
            desk._onButton('lt', false);
        });
        check('two pushes with LT held are two steps, also when not quite straight',
            seen.keys === `${LARGER} ${SMALLER}`, seen.keys);

        seen = await record(() => zoomed(desk, 0, UP, 1300));
        const steps = seen.keys.split(LARGER).length - 1;
        check('held up, it goes on calmly and stops with the stick',
            steps >= 3 && steps <= 5 && seen.keys === Array(steps).fill(LARGER).join(' ') &&
            seen.wheel === 0 && !desk._held.size, `${steps} steps, wheel ${seen.wheel}`);

        seen = await record(async () => {
            desk._onButton('lt', true);
            for (const [x, y] of [[0, UP], [0.8, -0.75], [0, -0.4], [0, UP]]) {
                desk._onStick('right', x, y);
                await wait(60);
            }
            desk._onStick('right', 0, 0);
            desk._onButton('lt', false);
        });
        check('a thumb that shakes during one push does not add steps',
            seen.keys === LARGER, seen.keys);

        seen = await record(async () => {
            await zoomed(desk, 0.9, 0.5, 400);
            await zoomed(desk, -0.9, -0.5, 400);
            await zoomed(desk, 0, -0.4, 400);
        });
        check('LT with a push to the side, or a small one, does not zoom and does not scroll',
            !seen.keys && !seen.wheel, `${seen.keys}, wheel ${seen.wheel}`);

        seen = await record(async () => {
            desk._onButton('lt', true);
            desk._onStick('right', 0, DOWN);
            await wait(100);
            desk._onButton('lt', false);
            // The other stick keeps the timer going, which must not matter.
            desk._onStick('left', 0.3, 0);
            await wait(500);
        });
        const after = await record(async () => {
            desk._onStick('right', 0, 0);
            await wait(50);
            await push(desk, 'right', 0, DOWN, 400);
            desk._onStick('left', 0, 0);
        });
        check('LT let go first: no more zoom, and no scrolling until the stick was in the middle',
            seen.keys === SMALLER && !seen.wheel && !after.keys && after.wheel >= 2,
            `${seen.keys}, wheel ${seen.wheel}, then ${after.wheel}`);
        await pointTo(desk, ...middle(form.button));

        await withSettings(desk, {'swap-sticks': true}, async () => {
            let moved;
            seen = await record(async () => {
                moved = await zoomed(desk, 0, UP, 200, 'left');
            });
            const other = await record(() => zoomed(desk, 0, UP, 200, 'right'));
            check('swap-sticks: the left stick zooms, and the right one does not',
                seen.keys === LARGER && !seen.wheel && moved[1] === 0 && !other.keys,
                `${seen.keys}, ${moved}, ${other.keys}`);
        });
        await pointTo(desk, ...middle(form.button));

        await ownAction(desk, check);

        await withSettings(desk, {'zoom': false, 'button-map': {'lt': 'escape'}}, async () => {
            const pressed = await record(async () => {
                desk._onButton('lt', true);
                await wait(50);
            });
            seen = await record(() => push(desk, 'right', 0, UP, 400));
            desk._onButton('lt', false);
            check('zoom off: LT acts when it goes down, and the stick scrolls with LT held',
                pressed.keys === 'Esc /Esc' && !seen.keys && seen.wheel >= 2,
                `${pressed.keys}, ${seen.keys}, wheel ${seen.wheel}`);
        });

        seen = await record(async () => {
            desk._onButton('lb', true);
            await push(desk, 'right', 0, UP, 400);
        });
        const up = await record(() => desk._onButton('lb', false));
        check('LB has no part in it: Shift+Tab when it goes down, and the stick scrolls',
            seen.keys === 'Tab /Tab' && seen.wheel >= 2 && !up.keys,
            `${seen.keys}, wheel ${seen.wheel}, ${up.keys}`);
    });
    await cutShort(desk, check);
}

async function ownAction(desk, check) {
    await withSettings(desk, {'button-map': {'lt': 'escape'}}, async () => {
        const down = await record(async () => {
            desk._onButton('lt', true);
            await wait(400);
        });
        const up = await record(() => desk._onButton('lt', false));
        check('the action of LT comes when LT is let go',
            !down.keys && up.keys === 'Esc /Esc', `${down.keys}, ${up.keys}`);
        const seen = await record(() => zoomed(desk, 0, UP));
        check('and not after a zoom', seen.keys === LARGER, seen.keys);
    });
    await withSettings(desk, {'button-map': {'lt': 'click'}}, async () => {
        const down = [];
        const {keys} = await record(async () => {
            desk._onButton('lt', true);
            down.push(leftButtonDown());
            await wait(400);
            down.push(leftButtonDown());
            desk._onStick('right', 0, UP);
            await wait(100);
            down.push(leftButtonDown());
            desk._onStick('right', 0, 0);
            desk._onButton('lt', false);
        });
        check('click on LT can drag, and a zoom lets it go',
            down.join() === 'false,true,false' && keys === LARGER && !leftButtonDown(),
            `${down}, ${keys}`);
    });
    await withSettings(desk, {'button-map': {'lt': 'slow-pointer'}}, async () => {
        desk._onButton('lt', true);
        await wait(400);
        const slow = desk._slow;
        desk._onButton('lt', false);
        await tap(desk, 'lt');
        check('slow-pointer on LT lasts as long as LT is down',
            slow === 1 && desk._slow === 0, `${slow}, ${desk._slow}`);
    });
}

// Whatever ends a zoom in the middle also ends its keys.
async function cutShort(desk, check) {
    const ways = {
        'a pause with the buttons': [() => bothButtons(desk), () => bothButtons(desk)],
        'a controller that is lost': [() => desk._pads._call('onRemoved'), () => {}],
        'a session in the background': [
            () => desk._setSessionActive(false), () => desk._setSessionActive(true),
        ],
        'the lock screen': [
            () => Main.sessionMode.pushMode('unlock-dialog'),
            () => Main.sessionMode.popMode('unlock-dialog'),
        ],
    };
    for (const [name, [start, end]] of Object.entries(ways)) {
        await withSettings(desk, {'button-map': {'lt': 'escape'}}, async () => {
            const before = await record(async () => {
                desk._onButton('lt', true);
                desk._onStick('right', 0, UP);
                await wait(100);
            });
            await start();
            const ctrl = ctrlDown();
            const held = desk._held.size;
            const after = await record(async () => {
                await wait(900);
                desk._onButton('lt', false);
                desk._onStick('right', 0, 0);
            });
            check(`${name} ends a zoom: no more keys, and Ctrl is up`,
                before.keys === LARGER && !ctrl && !held && !after.keys && !ctrlDown(),
                `${before.keys}, then ${after.keys}, ctrl ${ctrl}, held ${held}`);
            await end();
            await wait(800);
        });
    }
}

// Where a password is typed, + and - must never come out of a stick.
export async function zoomLocked(desk, check, place) {
    await withSettings(desk, {'button-map': {'lt': 'slow-pointer'}}, async () => {
        desk._onButton('lt', true);
        const slow = desk._slow;
        const {keys, wheel} = await record(async () => {
            await push(desk, 'right', 0, UP, 400);
            await push(desk, 'right', 0, DOWN, 400);
        });
        desk._onButton('lt', false);
        check(`${place}: no zoom, LT acts at once and the stick scrolls`,
            slow === 1 && desk._slow === 0 && !keys && wheel >= 2,
            `${slow}, ${keys}, wheel ${wheel}`);
    });
    const {keys} = await record(() => hold(desk, 'lt', 300));
    check(`${place}: LT alone does nothing`, !keys, keys);
}

// Two app windows. Each writes all the zoom keys that it got itself to the same file,
// and the first one already got some.
export async function zoomUnderPointer(desk, check, first, startOther, read) {
    const focus = () => global.display.focus_window;
    const at = win => {
        const r = win.get_frame_rect();
        return pointTo(desk, r.x + r.width / 2, r.y + r.height - 15);
    };
    const app = startOther();
    try {
        await waitFor(() => focus() && focus() !== first, 30000);
        const second = focus();
        first.move_frame(true, 100, 100);
        second.move_frame(true, 900, 100);
        await wait(500);
        const before = read();

        await at(second);
        await zoomed(desk, 0, UP);
        const own = await waitFor(() => read() === '+');
        check('a zoom goes to the window in focus when the pointer is on it',
            own && focus() === second, read());

        await at(first);
        await zoomed(desk, 0, UP);
        check('with the pointer on another window, that one zooms and gets the focus',
            await waitFor(() => read() === `${before}+`) && focus() === first,
            `${before}, then ${read()}`);

        await pointTo(desk, 800, 800);
        await zoomed(desk, 0, DOWN);
        check('with no window under the pointer, the one in focus zooms',
            await waitFor(() => read() === `${before}+-`) && focus() === first, read());

        second.make_fullscreen();
        first.activate(global.display.get_current_time_roundtrip());
        await waitFor(() => second.fullscreen && focus() === first);
        await wait(500);
        await pointTo(desk, 800, 800);
        await zoomed(desk, 0, UP);
        await wait(400);
        check('a full-screen window under the pointer gets no zoom and no focus',
            second.fullscreen && read() === `${before}+-` && focus() === first && !desk._paused(),
            read());
    } finally {
        app.force_exit();
        await wait(500);
    }
    first.activate(global.display.get_current_time_roundtrip());
    await waitFor(() => focus() === first);
}
