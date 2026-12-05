// SPDX-License-Identifier: GPL-2.0-or-later
//
// The button-map setting: every action on a button of its own choice, and what
// must not happen when somebody changes the map.

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {
    UUID, hold, keyboardShown, leftButtonDown, middle, pointTo, sweep, tap, wait, waitFor,
    withForm, withSettings,
} from './shell.js';

// Actions that send one key.
const KEYS = {
    'enter': Clutter.KEY_Return,
    'escape': Clutter.KEY_Escape,
    'tab': Clutter.KEY_Tab,
    'space': Clutter.KEY_space,
    'backspace': Clutter.KEY_BackSpace,
    'up': Clutter.KEY_Up,
    'down': Clutter.KEY_Down,
    'left': Clutter.KEY_Left,
    'right': Clutter.KEY_Right,
    'volume-up': Clutter.KEY_AudioRaiseVolume,
    'volume-down': Clutter.KEY_AudioLowerVolume,
    'mute': Clutter.KEY_AudioMute,
    'play-pause': Clutter.KEY_AudioPlay,
};
const MOUSE = {
    'click': Clutter.BUTTON_PRIMARY,
    'middle-click': Clutter.BUTTON_MIDDLE,
    'right-click': Clutter.BUTTON_SECONDARY,
};
// close-window is in the part with the GTK app, shift-tab with the buttons.
const ELSEWHERE = ['close-window', 'shift-tab', 'none'];
const HERE = ['slow-pointer', 'keyboard', 'overview', 'app-grid', 'workspace-left', 'workspace-right'];

async function extensionActions() {
    const {dir} = Main.extensionManager.lookup(UUID);
    return (await import(dir.get_child('actions.js').get_uri())).ACTIONS;
}

export async function buttonMap(desk, check) {
    const known = Object.keys(await extensionActions()).sort();
    const tested = [...Object.keys(KEYS), ...Object.keys(MOUSE), ...ELSEWHERE, ...HERE].sort();
    check('this test knows every action', known.join() === tested.join(), `${known}`);

    const withMap = (map, run) => withSettings(desk, {'button-map': map}, run);

    await withForm(null, async form => {
        await form.focusButton();
        await pointTo(desk, ...middle(form.button));
        for (const [action, symbol] of Object.entries(KEYS)) {
            await withMap({'lt': action}, async () => {
                const keys = await form.keysDuring(() => tap(desk, 'lt'));
                check(`the action ${action} sends its key`, keys.join() === `${symbol}`, `${keys}`);
            });
        }
        for (const [action, button] of Object.entries(MOUSE)) {
            await withMap({'lt': action}, async () => {
                const mouse = await form.mouseDuring(() => tap(desk, 'lt'));
                check(`the action ${action} presses its mouse button`, mouse.join() === `${button}`,
                    `${mouse}`);
            });
        }
        await withMap({'lt': 'backspace'}, async () => {
            const keys = await form.keysDuring(() => hold(desk, 'lt', 900));
            check('backspace repeats while held', keys.length >= 3, `${keys.length} times`);
        });
        await withMap({'lt': 'keyboard'}, async () => {
            await tap(desk, 'lt');
            const shown = await waitFor(keyboardShown);
            await wait(400);
            await tap(desk, 'lt');
            check('the action keyboard shows and hides it',
                shown && await waitFor(() => !keyboardShown()));
            await wait(400);
        });

        await withMap({'south': 'escape', 'east': 'click'}, async () => {
            let before = form.clicks;
            let keys = await form.keysDuring(() => tap(desk, 'south'));
            check('A and B swapped: south sends Escape and no longer clicks',
                keys.join() === `${Clutter.KEY_Escape}` && form.clicks === before, `${keys}`);
            before = form.clicks;
            keys = await form.keysDuring(() => tap(desk, 'east'));
            check('A and B swapped: east clicks and no longer sends Escape',
                keys.length === 0 && form.clicks === before + 1, `${keys}`);
        });

        await withMap({'south': 'explode', 'rb': 'toString', 'lb': '', 'wheel': 'click'}, async () => {
            const before = form.clicks;
            await tap(desk, 'south');
            const keys = await form.keysDuring(() => tap(desk, 'rb'));
            check('unknown names in button-map: the button keeps its default action',
                form.clicks === before + 1 && keys.join() === `${Clutter.KEY_Tab}`,
                `${form.clicks - before} ${keys}`);
        });

        await withMap({'select': 'tab'}, async () => {
            const keys = await form.keysDuring(() => tap(desk, 'select'));
            await wait(300);
            check('a short select does the action chosen for it',
                keys.join() === `${Clutter.KEY_Tab}` && !Main.overview.visible, `${keys}`);
        });

        // The map changes between the press and the release.
        await form.focusButton();
        const full = await sweep(desk);
        await withMap({'lt': 'slow-pointer'}, async set => {
            await pointTo(desk, ...middle(form.button));
            for (const name of ['south', 'down', 'lt'])
                desk._onButton(name, true);
            await wait(100);
            const down = leftButtonDown();
            set('button-map', {'south': 'escape', 'down': 'none', 'lt': 'click'});
            await wait(100);
            for (const name of ['south', 'down', 'lt'])
                desk._onButton(name, false);
            const keys = await form.keysDuring(() => wait(700));
            const moved = await sweep(desk);
            check('changing button-map while buttons are held leaves nothing stuck',
                down && !leftButtonDown() && desk._held.size === 0 && keys.length === 0 &&
                moved > full * 0.7, `keys ${keys}, speed ${moved} of ${full}`);
        });

        await withMap({'lt': 'slow-pointer'}, async () => {
            desk._onButton('lt', true);
            const slow = await sweep(desk);
            desk._onButton('lt', false);
            const after = await sweep(desk);
            check('slow-pointer is slow while held, and only then',
                slow > 0 && slow < full * 0.5 && after > full * 0.7, `${full}, ${slow}, ${after}`);
        });
    });

    await overviewActions(desk, check, withMap);
    await workspaceActions(desk, check, withMap);
}

async function overviewActions(desk, check, withMap) {
    const settled = visible => waitFor(() =>
        Main.overview.visible === visible && !Main.overview.animationInProgress);

    await withMap({'lt': 'overview'}, async () => {
        await tap(desk, 'lt');
        const shown = await settled(true);
        await tap(desk, 'lt');
        check('the action overview opens and closes it', shown && await settled(false));
    });
    await withMap({'lt': 'app-grid'}, async () => {
        const apps = () => Main.overview.dash.showAppsButton.checked;
        await tap(desk, 'lt');
        const shown = await settled(true) && await waitFor(apps);
        await wait(500);
        await tap(desk, 'lt');
        check('the action app-grid shows the apps, then the windows',
            shown && await waitFor(() => !apps()) && Main.overview.visible);
        await wait(500);
        Main.overview.hide();
        await settled(false);
    });
}

async function workspaceActions(desk, check, withMap) {
    // Three fixed workspaces. Without a window the shell keeps only one.
    const mutter = new Gio.Settings({schema_id: 'org.gnome.mutter'});
    const wm = new Gio.Settings({schema_id: 'org.gnome.desktop.wm.preferences'});
    mutter.set_boolean('dynamic-workspaces', false);
    wm.set_int('num-workspaces', 3);
    const manager = global.workspace_manager;
    const at = index => waitFor(() => manager.get_active_workspace_index() === index, 2000);
    await waitFor(() => manager.n_workspaces === 3);

    await withMap({'lt': 'workspace-left', 'rt': 'workspace-right'}, async () => {
        await tap(desk, 'rt');
        const right = await at(1);
        await wait(400);
        await tap(desk, 'lt');
        check('the actions workspace-right and workspace-left switch', right && await at(0));
        await wait(400);
        await tap(desk, 'lt');
        await wait(400);
        check('at the first workspace, workspace-left does nothing',
            manager.get_active_workspace_index() === 0);
    });
    mutter.reset('dynamic-workspaces');
    wm.reset('num-workspaces');
    await wait(500);
}

// Nobody has logged in yet, so what needs a desktop must do nothing at all.
// Nothing may have the focus that a key could change: only events are looked at.
export async function lockedActions(desk, check, place) {
    const actions = await extensionActions();
    const desktopOnly = Object.keys(actions).filter(name => !actions[name].login);
    const keys = [];
    const id = global.stage.connect('captured-event', (_stage, event) => {
        if (event.type() === Clutter.EventType.KEY_PRESS)
            keys.push(event.get_key_symbol());
        return Clutter.EVENT_PROPAGATE;
    });
    const workspace = global.workspace_manager.get_active_workspace_index();
    const did = [];
    for (const action of desktopOnly) {
        await withSettings(desk, {'button-map': {'lt': action, 'select': action}}, async () => {
            await tap(desk, 'lt');
            await tap(desk, 'select');
            if (keys.length || Main.overview.visible || desk._held.size ||
                global.workspace_manager.get_active_workspace_index() !== workspace)
                did.push(action);
            keys.length = 0;
        });
    }
    global.stage.disconnect(id);
    check(`${place}: actions for the desktop do nothing`,
        desktopOnly.length > 0 && did.length === 0,
        did.length ? `these did something: ${did}` : `${desktopOnly}`);
}
