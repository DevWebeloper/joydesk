// SPDX-License-Identifier: GPL-2.0-or-later
//
// The normal desktop, and the lock screen mode of the shell.

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {buttonMap, lockedActions} from './buttonMap.js';
import {LEFT_X, SOUTH, TRIANGLE} from './fakePad.js';
import {
    hasLibmanette, helperPids, helperReady, imitateControllers, isImitated, noHelper, order,
    plug, realHelperWorks,
} from './helper.js';
import {KeyboardSnapshot, LeakWatch} from './leaks.js';
import {keyboardOnLock} from './lockedKeyboard.js';
import {numberRow, numberRowGone, numberRowLocked} from './numberRow.js';
import {leaveGame, lostWithStart, pauseAndLock, pauseInApp, startAndSelect} from './pause.js';
import {clickElsewhere, words} from './suggestions.js';
import {
    FAKE_LOGIND, device, extensionOn, hideKey, hold, keyboardShown, leftButtonDown,
    letterKey, middle, noBanners, pointTo, provideSession, push, setLogindActive, shellReady, sweep,
    switchOff, switchOn, tap, typeText, wait, waitFor, withForm, withSettings,
} from './shell.js';
import {UnredirectCount, unredirect} from './unredirect.js';
import {ctrlDown, zoom, zoomLocked, zoomUnderPointer} from './zoom.js';

export const PLAN = 265;

const SELECT_HOLD = 1700;   // a bit more than the 1.5 s of the extension
const APP_STARTED = `${GLib.getenv('CD_DIR')}/app-started`;
const TYPED = `${GLib.getenv('CD_DIR')}/typed`;

const appStarted = () => GLib.file_test(APP_STARTED, GLib.FileTest.EXISTS);
const read = path => GLib.file_test(path, GLib.FileTest.EXISTS)
    ? new TextDecoder().decode(GLib.file_get_contents(path)[1]) : '';
const typed = () => read(TYPED);

export async function run(report) {
    const check = report.check.bind(report);
    await shellReady();
    await provideSession();

    const untouched = new KeyboardSnapshot();
    await noBanners();
    const unredirected = new UnredirectCount();
    check('the real helper program runs, and libmanette is only in the helper',
        ...await realHelperWorks());
    await imitateControllers();
    const {record, desk} = await switchOn();

    await report.group('start', async () => {
        check('extension is on, without an error',
            extensionOn() && !record.error, record?.error ?? '');
        check('the session counts as in front', desk._sessionActive);
        check('the extension started one helper, with imitated controllers',
            await helperReady(desk) && helperPids().length === 1 && isImitated(helperPids()[0]),
            `pids ${helperPids()}`);
        check('GNOME has no keyboard object before a pad was used',
            !Main.keyboard.keyboardActor);
    });

    await report.group('sticks', () => sticks(desk, check));
    await report.group('buttons and keyboard', () => buttons(desk, check));
    await report.group('real mouse or keyboard', () => otherDevices(desk, check));
    await report.group('select', () => select(desk, check));
    await report.group('start and select', () => startAndSelect(desk, check));
    await report.group('controller lost with start down', () => lostWithStart(desk, check));
    await report.group('app on select', () => selectApp(desk, check));
    await report.group('pointer settings', () => pointerSettings(desk, check));
    await report.group('zoom', () => zoom(desk, check));
    await report.group('button-map', () => buttonMap(desk, check));
    await report.group('auto-keyboard off', () => autoKeyboardOff(desk, check));
    await report.group('number row', () => numberRow(desk, check));
    await report.group('session in the background', () => session(desk, report));
    await report.group('pads', () => pads(desk, check));
    await report.group('helper program', () => helper(desk, check));
    await report.group('lock screen mode', () => lockScreen(desk, check));
    await report.group('paused, then locked', () => pauseAndLock(desk, check));
    await report.group('keyboard when locked', () => keyboardOnLock(desk, check));
    await report.group('GTK app', () => gtkApp(desk, check));
    await report.group('full-screen windows', () => unredirect(desk, check, unredirected));
    await report.group('on and off', () => onAndOff(desk, untouched, check));
    await switchOff();
    await wait(300);
    await report.group('number row, off', () => numberRowGone(check, untouched));
    check('at the end GNOME shows full-screen windows directly, as at the start',
        unredirected.open === 0, `${unredirected.open}`);
    check('libmanette was never in the shell', !hasLibmanette());
}

// --- sticks and buttons -----------------------------------------------------------

async function sticks(desk, check) {
    await pointTo(desk, 800, 450);
    const [dx, dy] = await push(desk, 'left', 0.9, 0.5, 300);
    check('left stick moves the pointer right and down', dx > 20 && dy > 0, `${dx}, ${dy}`);
    const [x0] = global.get_pointer();
    await wait(200);
    check('pointer stands still after letting go, no timer left',
        global.get_pointer()[0] === x0 && !desk._tickId);
    const [bx, by] = await push(desk, 'left', -0.9, -0.5, 300);
    check('and left and up', bx < -20 && by < 0, `${bx}, ${by}`);
    // The default dead zone is 0.05, so this push is inside it.
    const [rx, ry] = await push(desk, 'left', 0.03, 0.03, 200);
    check('a stick inside the dead zone does nothing', rx === 0 && ry === 0);

    await withForm(null, async form => {
        const {UP, DOWN, LEFT, RIGHT} = Clutter.ScrollDirection;
        await pointTo(desk, ...middle(form.button));
        for (const [name, x, y, direction] of [
            ['down', 0, 1, DOWN], ['up', 0, -1, UP], ['right', 1, 0, RIGHT], ['left', -1, 0, LEFT],
        ]) {
            let moved;
            const steps = await form.wheelDuring(async () => {
                moved = await push(desk, 'right', x, y, 400);
            });
            check(`right stick scrolls ${name} and leaves the pointer alone`,
                steps.length >= 2 && steps.every(s => s === direction) &&
                moved[0] === 0 && moved[1] === 0, `steps ${steps}`);
        }
    });
}

async function buttons(desk, check) {
    check('GNOME has a keyboard object once the pad is used, still hidden',
        !!Main.keyboard.keyboardActor && !keyboardShown());

    await withForm(null, async form => {
        await form.focusButton();
        await tap(desk, 'start');
        check('start presses the focused button', form.clicks === 1, `${form.clicks}`);

        await pointTo(desk, ...middle(form.button));
        desk._onButton('south', true);
        await wait(80);
        const down = leftButtonDown();
        desk._onButton('south', false);
        await wait(150);
        check('south holds the left button down and lets go', down && !leftButtonDown());
        check('south clicks what is under the pointer', form.clicks === 2, `${form.clicks}`);
        const mouse = await form.mouseDuring(() => tap(desk, 'west'));
        check('west is the right mouse button', mouse.join() === `${Clutter.BUTTON_SECONDARY}`,
            `${mouse}`);

        await form.focusEntry();
        check('keyboard opens for a text field', await waitFor(keyboardShown));
        await wait(600);
        const [, y] = Main.keyboard.keyboardActor.get_transformed_position();
        const {height} = Main.keyboard.keyboardActor;
        check('keyboard is on the screen', height > 50 && y + height <= 900, `${y}, ${height}`);

        const key = letterKey('h');
        await pointTo(desk, ...(key ? middle(key) : [0, 0]));
        await tap(desk, 'south');
        check('south on a letter key types it',
            await waitFor(() => form.entry.text === 'h'), form.entry.text);

        await tap(desk, 'north');
        check('north hides the keyboard', await waitFor(() => !keyboardShown()));
        await wait(400);
        await tap(desk, 'north');
        check('north shows it again', await waitFor(keyboardShown));
        await wait(400);
        await form.focusButton();
        check('keyboard closes when the focus leaves the text',
            await waitFor(() => !keyboardShown()));

        const count = (keys, key) => keys.filter(k => k === key).length;
        let keys;
        // The D-pad does volume and workspaces by default; set to the arrow keys,
        // it repeats them while held.
        const arrows = {'up': 'up', 'down': 'down', 'left': 'left', 'right': 'right'};
        await withSettings(desk, {'button-map': arrows}, async () => {
            keys = await form.keysDuring(() => hold(desk, 'left', 900));
            const first = count(keys, Clutter.KEY_Left);
            check('holding the D-pad repeats the arrow key', first >= 3, `${first} times`);
            keys = await form.keysDuring(() => wait(300));
            check('and stops when it is let go', keys.length === 0);
            for (const [name, symbol] of [
                ['up', Clutter.KEY_Up], ['down', Clutter.KEY_Down], ['right', Clutter.KEY_Right],
            ]) {
                keys = await form.keysDuring(() => tap(desk, name));
                check(`${name} sends one key`, keys.length === 1 && keys[0] === symbol, `${keys}`);
            }
        });

        for (const [name, symbol] of [
            ['rb', Clutter.KEY_Tab], ['east', Clutter.KEY_Escape],
            ['rt', Clutter.KEY_BackSpace], ['ls', Clutter.KEY_AudioMute],
            ['rs', Clutter.KEY_AudioPlay], ['up', Clutter.KEY_AudioRaiseVolume],
            ['down', Clutter.KEY_AudioLowerVolume],
        ]) {
            keys = await form.keysDuring(() => tap(desk, name));
            check(`${name} sends one key by default`, keys.length === 1 && keys[0] === symbol, `${keys}`);
        }
        keys = await form.keysDuring(() => tap(desk, 'lb'));
        check('lb sends Shift and Tab', keys[0] === Clutter.KEY_Shift_L && keys.length === 2 &&
            [Clutter.KEY_Tab, Clutter.KEY_ISO_Left_Tab].includes(keys[1]), `${keys}`);
        const nothing = {'lt': 'none', 'rt': 'none', 'ls': 'none', 'rs': 'none'};
        await withSettings(desk, {'button-map': nothing, 'guide-leaves-game': false}, async () => {
            keys = await form.keysDuring(async () => {
                for (const name of ['lt', 'rt', 'ls', 'rs', 'guide'])
                    await tap(desk, name);
            });
        });
        check('lt, rt, ls, rs and guide set to nothing do nothing',
            keys.length === 0 && form.clicks === 2);
    });
}

async function otherDevices(desk, check) {
    await withForm(null, async form => {
        await form.focusButton();
        await push(desk, 'left', 0.5, 0, 50);
        await form.focusEntry();
        await waitFor(keyboardShown);
        await wait(400);

        desk._onLastDevice(device(null));
        await wait(300);
        check('a virtual device does not end the use of the pad',
            desk._keyboard.active && keyboardShown());

        desk._onLastDevice(device('/dev/input/event9'));
        check('a real mouse or keyboard does, and the keyboard goes away',
            await waitFor(() => !keyboardShown()) && !desk._keyboard.active &&
            !Main.keyboard.keyboardActor);

        await form.focusButton();
        await form.focusEntry();
        await wait(800);
        check('then a text field does not open the keyboard', !keyboardShown());
    });

    const a11y = new Gio.Settings({schema_id: 'org.gnome.desktop.a11y.applications'});
    check('the accessibility setting for the keyboard was never written',
        a11y.get_user_value('screen-keyboard-enabled') === null);
}

// --- select -----------------------------------------------------------------------

async function select(desk, check) {
    await tap(desk, 'select');
    check('a short select opens the overview', await waitFor(() => Main.overview.visible));
    await waitFor(() => !Main.overview.animationInProgress);
    await tap(desk, 'select');
    check('and closes it', await waitFor(() => !Main.overview.visible));

    const both = async () => {
        desk._onButton('select', true);
        await wait(100);
        desk._onButton('guide', true);
        await wait(SELECT_HOLD);
        desk._onButton('guide', false);
        desk._onButton('select', false);
        await wait(200);
    };
    await both();
    let moved = await sweep(desk);
    check('select and guide held together pause the pad', desk._paused() && moved === 0, `${moved}`);
    await both();
    moved = await sweep(desk);
    check('and the same again resumes it', !desk._paused() && moved > 0, `${moved}`);
    check('the overview stayed closed', !Main.overview.visible);
}

async function selectApp(desk, check) {
    const holdSelect = async () => {
        await hold(desk, 'select', SELECT_HOLD);
        await wait(700);
    };
    await holdSelect();
    check('holding select does nothing while no app is chosen',
        !appStarted() && !Main.overview.visible);

    await withSettings(desk, {'select-hold-app': 'cd-test-app.desktop'}, async () => {
        await holdSelect();
        check('holding select starts the chosen app, not the overview',
            await waitFor(appStarted) && !Main.overview.visible);
    });
    GLib.unlink(APP_STARTED);

    for (const id of ['no-such-app.desktop', '../../etc/passwd', 'not an id']) {
        await withSettings(desk, {'select-hold-app': id}, async () => {
            await holdSelect();
            const moved = await sweep(desk);
            check(`a bad app id does no harm: "${id}"`,
                extensionOn() && moved > 0 && !appStarted(), `${moved}`);
        });
    }
}

// --- settings ------------------------------------------------------------------------

async function pointerSettings(desk, check) {
    await withSettings(desk, {'pointer-speed': 200}, async set => {
        const slow = await sweep(desk, 0.7, 300);
        set('pointer-speed', 4000);
        const fast = await sweep(desk, 0.7, 300);
        check('pointer-speed works at once', slow > 0 && fast > 8 * slow, `${slow}, ${fast}`);
    });
    await withSettings(desk, {'dead-zone': 0.5}, async set => {
        const wide = await sweep(desk, 0.45, 300);
        set('dead-zone', 0.05);
        const narrow = await sweep(desk, 0.18, 500);
        check('dead-zone works at once', wide === 0 && narrow > 0, `${wide}, ${narrow}`);
    });
    await withForm(null, async form => {
        await pointTo(desk, ...middle(form.button));
        await withSettings(desk, {'scroll-speed': 2}, async set => {
            const steps = () => form.wheelDuring(() => push(desk, 'right', 0, 1, 700));
            const slow = (await steps()).length;
            set('scroll-speed', 40);
            const fast = (await steps()).length;
            check('scroll-speed works at once', fast > 5 * Math.max(slow, 1), `${slow}, ${fast}`);
        });
        await withSettings(desk, {'natural-scroll': true}, async () => {
            const steps = await form.wheelDuring(() => push(desk, 'right', 0, 1, 400));
            check('natural-scroll turns the direction round',
                steps.length >= 2 && steps.every(s => s === Clutter.ScrollDirection.UP), `${steps}`);
        });
        await withSettings(desk, {'swap-sticks': true}, async () => {
            let moved;
            const steps = await form.wheelDuring(async () => {
                moved = await push(desk, 'left', 0, 1, 400);
            });
            check('swap-sticks: the left stick scrolls',
                steps.length >= 2 && moved[0] === 0 && moved[1] === 0, `${steps}`);
            const [dx] = await push(desk, 'right', 0.9, 0, 200);
            check('swap-sticks: the right stick moves the pointer', dx > 0, `${dx}`);
        });
    });
}

async function autoKeyboardOff(desk, check) {
    await withForm(null, async form => {
        await withSettings(desk, {'auto-keyboard': false}, async set => {
            await form.focusButton();
            await push(desk, 'left', 0.5, 0, 50);
            await form.focusEntry();
            await wait(800);
            check('auto-keyboard off: a text field does not open the keyboard', !keyboardShown());

            await tap(desk, 'north');
            check('auto-keyboard off: north still shows it', await waitFor(keyboardShown));
            await wait(400);
            const key = letterKey('h');
            await pointTo(desk, ...(key ? middle(key) : [0, 0]));
            await tap(desk, 'south');
            check('auto-keyboard off: and it types',
                await waitFor(() => form.entry.text === 'h') && keyboardShown(), form.entry.text);

            await tap(desk, 'north');
            check('auto-keyboard off: north hides it', await waitFor(() => !keyboardShown()));
            await wait(600);
            await form.focusButton();
            await form.focusEntry();
            await wait(800);
            check('auto-keyboard off: it stays away for the next text field', !keyboardShown());

            set('auto-keyboard', true);
            await form.focusButton();
            await form.focusEntry();
            check('auto-keyboard on again works at once', await waitFor(keyboardShown));
        });
        await wait(400);
        await form.focusButton();
        await waitFor(() => !keyboardShown());
    });
}

// --- session and pads --------------------------------------------------------------------

async function session(desk, report) {
    const check = report.check.bind(report);
    const calls = [];
    for (const name of ['open', 'close']) {
        desk._pads[name] = function () {
            calls.push(name);
            return Object.getPrototypeOf(this)[name].call(this);
        };
    }
    const held = () => [desk._held.size, leftButtonDown(), desk._tickId, desk._holdId];

    await withForm(null, async form => {
        await pointTo(desk, 800, 450);
        desk._onButton('south', true);
        desk._onButton('rt', true);   // Backspace by default: a key held to repeat
        desk._onStick('left', 0.9, 0);
        await wait(100);
        const before = held();
        desk._setSessionActive(false);
        await wait(150);
        check('session in the background: everything held is let go',
            before[0] === 2 && before[1] && before[2] > 0 && held().every(v => !v),
            `${before} -> ${held()}`);
        check('session in the background: the pads are closed', calls.join() === 'close', `${calls}`);

        let moved;
        const keys = await form.keysDuring(async () => {
            moved = await push(desk, 'left', -0.9, 0, 150);
            await tap(desk, 'rb');
            await tap(desk, 'select');
        });
        check('session in the background: the pad is ignored',
            moved[0] === 0 && keys.length === 0 && !Main.overview.visible, `${moved} ${keys}`);

        const gone = await noHelper();
        desk._setSessionActive(true);
        check('the helper is gone while another session is in front, and then comes back',
            gone && await helperReady(desk) && helperPids().length === 1, `pids ${helperPids()}`);
        const [dx] = await push(desk, 'left', -0.9, 0, 150);
        check('session in front again: pads are open and work',
            calls.slice(0, 2).join() === 'close,open' && dx < 0, `${calls} ${dx}`);
    });

    const name = 'a switch to another user, as logind tells it, stops and starts the pad';
    if (FAKE_LOGIND) {
        setLogindActive(false);
        const off = await waitFor(() => !desk._sessionActive);
        setLogindActive(true);
        check(name, off && await waitFor(() => desk._sessionActive));
    } else {
        report.skip(name, 'this needs the stand-in logind: CD_LOGIND=fake');
    }
    delete desk._pads.open;
    delete desk._pads.close;
}

async function pads(desk, check) {
    const list = desk._pads;

    plug('STEAM_VIRTUAL');
    check('Steam\'s virtual pad is seen and ignored',
        await waitFor(() => list.list.length === 1) && list.size === 0,
        JSON.stringify(list.list));

    await withForm(null, async form => {
        const press = async code => {
            order('key', code, 1);
            await wait(120);
            order('key', code, 0);
            await wait(200);
        };
        await form.focusButton();
        for (const [name, layout] of [
            ['a mapped Xbox pad', 'XBOX'],
            ['a mapped PlayStation pad', 'DUALSENSE'],
            ['a pad that libmanette does not know', 'UNMAPPED'],
        ]) {
            const before = form.clicks;
            plug(layout);
            const added = await waitFor(() => list.size === 1);
            await pointTo(desk, 800, 600);
            order('axis', LEFT_X, 0.9);
            await wait(250);
            order('axis', LEFT_X, 0);
            await waitFor(() => !desk._tickId);
            const moved = global.get_pointer()[0] - 800;
            await pointTo(desk, ...middle(form.button));
            await press(SOUTH);
            check(`${name} moves the pointer and clicks`,
                added && moved > 10 && form.clicks === before + 1,
                `moved ${moved}, clicks ${form.clicks - before}`);

            if (layout === 'DUALSENSE') {
                await press(TRIANGLE);
                check('its triangle button shows the keyboard', await waitFor(keyboardShown));
                for (const asText of [false, true])
                    desk._onLastDevice(device('/dev/input/event9', 0x054c, 0x0ce6, asText));
                await wait(400);
                check('its own touchpad does not end the use of the pad',
                    desk._keyboard.active && keyboardShown());
                await press(TRIANGLE);
                await waitFor(() => !keyboardShown());
            }
            plug();
            await waitFor(() => list.size === 0);
        }

        check('a pad that drops out while moving and holding: pointer stops, button is let go',
            ...await lostWhileHeld(desk, () => plug()));
    });
}

// Holds a button and a stick of an imitated pad, then lets `lose` take it away.
async function lostWhileHeld(desk, lose) {
    plug('XBOX');
    await waitFor(() => desk._pads.size === 1);
    await pointTo(desk, 1200, 600);
    order('key', SOUTH, 1);
    order('axis', LEFT_X, -0.5);
    const busy = await waitFor(() => leftButtonDown() && desk._tickId && desk._held.size);
    lose();
    const start = GLib.get_monotonic_time();
    const free = await waitFor(() => !leftButtonDown() && !desk._tickId && !desk._held.size, 4000);
    const ms = Math.round((GLib.get_monotonic_time() - start) / 1000);
    const [x] = global.get_pointer();
    await wait(200);
    return [busy && free && global.get_pointer()[0] === x, `held ${busy}, let go after ${ms} ms`];
}

// What libmanette can do at any moment, but now to a program of its own.
async function helper(desk, check) {
    for (const [name, how] of [
        ['hangs for ever', 'spin'],
        ['ends by itself', 'exit'],
    ]) {
        const [pid] = helperPids();
        // The longest time in which the shell did nothing.
        let last = GLib.get_monotonic_time(), gap = 0;
        const id = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 10, () => {
            const now = GLib.get_monotonic_time();
            gap = Math.max(gap, now - last);
            last = now;
            return GLib.SOURCE_CONTINUE;
        });
        const result = await lostWhileHeld(desk, () => order(how));
        GLib.source_remove(id);
        check(`a helper that ${name} while a button and a stick are held: all is let go`, ...result);
        check('and the shell went on all the time', gap < 500000, `longest pause ${gap / 1000} ms`);

        const again = await waitFor(() => desk._pads.size === 1, 10000);
        const pids = helperPids();
        await pointTo(desk, 800, 600);
        order('axis', LEFT_X, 0.9);
        const moved = await waitFor(() => global.get_pointer()[0] > 820);
        order('axis', LEFT_X, 0);
        check('and a new helper takes over, the old one is gone',
            again && pids.length === 1 && pids[0] !== pid && moved, `${pid} -> ${pids}`);
    }
    plug();
    await waitFor(() => desk._pads.size === 0);
}

async function lockScreen(desk, check) {
    Main.sessionMode.pushMode('unlock-dialog');
    try {
        await wait(800);
        check('still on in lock screen mode',
            extensionOn() && desk._sessionActive && Main.sessionMode.isLocked);
        await pointTo(desk, 800, 450);
        const [, dy] = await push(desk, 'left', 0, 0.9, 200);
        check('lock screen mode: the stick works', dy > 0, `${dy}`);

        await withSettings(desk, {'select-hold-app': 'cd-test-app.desktop'}, async () => {
            await hold(desk, 'select', SELECT_HOLD);
            await tap(desk, 'select');
            await wait(500);
            check('lock screen mode: select opens nothing and starts no app',
                !Main.overview.visible && !appStarted() && !desk._holdId);
        });
        desk._onButton('select', true);
        desk._onButton('guide', true);
        await wait(SELECT_HOLD);
        desk._onButton('guide', false);
        desk._onButton('select', false);
        check('lock screen mode: the pad cannot be paused', !desk._paused());

        await lockedActions(desk, check, 'lock screen mode');
        await zoomLocked(desk, check, 'lock screen mode');
        await withForm(Main.uiGroup, async form => {
            await form.focusEntry();
            check('lock screen mode: the keyboard opens for the field',
                await waitFor(keyboardShown));
            await tap(desk, 'start');
            check('lock screen mode: start on an empty field sends nothing',
                form.sent === 0, `${form.sent}`);
            form.entry.text = 'abc';
            await tap(desk, 'start');
            check('lock screen mode: start on a filled field sends it once',
                form.sent === 1, `${form.sent}`);
            await form.focusButton();
            await tap(desk, 'start');
            check('lock screen mode: start presses a focused button',
                form.clicks === 1, `${form.clicks}`);

            form.entry.text = '';
            form.sent = 0;
            await form.focusEntry();
            const map = {'rb': 'enter', 'select': 'enter', 'start': 'none'};
            await withSettings(desk, {'button-map': map}, async () => {
                await tap(desk, 'rb');
                await tap(desk, 'select');
                const empty = form.sent;
                form.entry.text = 'abc';
                await tap(desk, 'start');
                const old = form.sent;
                await tap(desk, 'rb');
                check('lock screen mode: Enter on another button never sends an empty field either',
                    empty === 0 && old === 0 && form.sent === 1, `${empty}, ${old}, ${form.sent}`);
            });
        });
        await numberRowLocked(desk, check);
    } finally {
        Main.sessionMode.popMode('unlock-dialog');
    }
    await wait(800);
    check('back on the desktop, still on', extensionOn() && desk._sessionActive);
}

// --- a real app ------------------------------------------------------------------------------

async function gtkApp(desk, check) {
    const launcher = new Gio.SubprocessLauncher({flags: Gio.SubprocessFlags.NONE});
    launcher.setenv('CD_TYPED', TYPED, true);
    launcher.setenv('GDK_BACKEND', 'wayland', true);
    launcher.setenv('GSK_RENDERER', 'cairo', true);
    const script = GLib.build_filenamev([import.meta.dirname ??
        GLib.path_get_dirname(GLib.filename_from_uri(import.meta.url)[0]), 'typing-app.js']);
    const start = () => launcher.spawnv(['gjs', '-m', script]);
    const app = start();

    try {
        const found = await waitFor(
            () => global.display.focus_window?.get_title() === 'Typing test', 30000);
        const win = global.display.focus_window;
        check('the app window opens', found, win?.get_title() ?? 'no window');
        if (!found)
            throw new Error('no window, so nothing to type in');
        await push(desk, 'left', 0.5, 0, 50);
        await waitFor(() => Main.inputMethod.currentFocus);
        await wait(1000);
        check('the field has the focus from the start: keyboard stays away',
            !!Main.inputMethod.currentFocus && !keyboardShown());

        const clickField = async () => {
            const r = win.get_frame_rect();
            await pointTo(desk, r.x + r.width / 2, r.y + 57);
            await tap(desk, 'south');
        };
        await clickField();
        check('a click in the field opens the keyboard', await waitFor(keyboardShown));
        await wait(600);
        await typeText(desk, 'hey10');
        check('letters and digits arrive in the app',
            await waitFor(() => typed() === 'hey10'), typed());
        check('the keyboard is still open after typing', keyboardShown());

        for (const y of [-0.9, 0.9]) {
            desk._onButton('lt', true);
            await push(desk, 'right', 0, y, 150);
            desk._onButton('lt', false);
        }
        check('the app gets Ctrl and + and then Ctrl and - as shortcuts, and no text',
            await waitFor(() => read(`${TYPED}-zoom`) === '+-') && typed() === 'hey10',
            `${read(`${TYPED}-zoom`)}, ${typed()}`);

        const key = hideKey();
        if (key)
            await pointTo(desk, ...middle(key));
        await tap(desk, 'south');
        const hidden = await waitFor(() => !keyboardShown());
        await wait(900);
        check('the keyboard\'s own hide key hides it, and it stays hidden',
            !!key && hidden && !keyboardShown(), key ? '' : 'key not found');

        await clickField();
        const open = await waitFor(keyboardShown);
        await wait(400);
        await tap(desk, 'rb');
        check('the keyboard closes when the focus leaves the field',
            open && await waitFor(() => !keyboardShown()));

        await clickElsewhere(desk, check, win, () => read(`${TYPED}-other`));
        await words(desk, check, win, typed, clickField);

        desk._onStick('left', 0.5, 0);
        await wait(50);
        const moving = !!desk._tickId;
        win.make_fullscreen();
        check('a full-screen window pauses the pad, also in the middle of a move',
            moving && await waitFor(() => desk._paused() && !desk._tickId));
        desk._onStick('left', 0, 0);
        await withSettings(desk, {'pause-fullscreen': false}, async () => {
            const moved = await sweep(desk);
            check('pause-fullscreen off: the pad works there', !desk._paused() && moved > 0, `${moved}`);
        });
        check('pause-fullscreen on again pauses at once', desk._paused());
        win.unmake_fullscreen();
        check('leaving full screen resumes the pad', await waitFor(() => !desk._paused()));
        await pauseInApp(desk, check, win);
        await leaveGame(desk, check, win, start);
        await zoomUnderPointer(desk, check, win, start, () => read(`${TYPED}-zoom`));

        await withSettings(desk, {'button-map': {'lt': 'close-window'}}, async () => {
            await waitFor(() => global.display.focus_window === win);
            await tap(desk, 'lt');
            check('the action close-window closes the window',
                await waitFor(() => !global.display.focus_window));
        });
    } finally {
        app.force_exit();
        await waitFor(() => !global.display.focus_window);
    }
}

// --- switching it on and off ---------------------------------------------------------------------

async function onAndOff(desk, untouched, check) {
    await switchOff();
    await wait(300);
    const changes = untouched.changes();
    check('switching off puts GNOME\'s keyboard object back as it was',
        changes.length === 0 && !Main.keyboard.keyboardActor, `${changes}`);

    const watch = new LeakWatch();
    try {
        for (let i = 0; i < 5; i++) {
            await switchOn();
            // Off in the middle of everything is the hard case.
            await pointTo(desk, 800, 450);
            desk._onButton('north', true);
            desk._onButton('south', true);
            desk._onButton('down', true);
            desk._onButton('select', true);
            desk._onStick('left', 0.9, 0);
            desk._onStick('right', 0, 0.9);
            if (i % 2)
                desk._onButton('lt', true);   // zooms instead of scrolling
            await wait(i * 120);
            await switchOff();
        }
        await wait(500);
        const left = await watch.left();
        const {timers, handlers, devices} = watch.seen;
        check('on and off five times, in the middle of use: timers, signals and virtual devices are gone',
            left.length === 0 && timers >= 5 && handlers >= 5 && devices === 10,
            left.length ? left.join(' | ')
                : `made and removed: ${timers} timers, ${handlers} signals, ${devices} devices`);
        check('and no mouse button is left down, nor Ctrl', !leftButtonDown() && !ctrlDown());
        check('and no helper runs any more', await noHelper(), `pids ${helperPids()}`);
        const again = untouched.changes();
        check('and GNOME\'s keyboard object is still as it was',
            again.length === 0 && !Main.keyboard.keyboardActor && !keyboardShown(), `${again}`);

        // Straight at the object: the shell's own switch would be too slow to
        // hit the moment when libmanette or logind has not answered yet.
        const late = [];
        for (const delay of [null, 0, 1, 5, 20, 100]) {
            desk.enable();
            if (delay === 0)
                await Promise.resolve();
            else if (delay)
                await wait(delay);
            desk.disable();
            await wait(400);
            if (desk._pads || desk._sessionActive)
                late.push(`after ${delay} ms`);
        }
        late.push(...await watch.left());
        check('switched off while it is still starting: the rest of the start does nothing',
            late.length === 0 && await noHelper(), `${late.join(' | ')}, pids ${helperPids()}`);

        desk.enable();
        desk.disable();
        desk.enable();
        const on = await waitFor(() => desk._sessionActive);
        const [dx] = await push(desk, 'left', 0.9, 0, 200);
        desk.disable();
        const rest = await watch.left();
        check('off and on again while starting: works, and is clean after switching off',
            on && dx > 0 && rest.length === 0, rest.join(' | '));
    } finally {
        watch.stop();
    }

    await switchOn();
    const moved = await sweep(desk);
    check('switching it on again works', extensionOn() && desk._sessionActive && moved > 0, `${moved}`);
}
