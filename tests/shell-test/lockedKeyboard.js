// SPDX-License-Identifier: GPL-2.0-or-later
//
// On the lock screen and the login screen the keyboard must always open.
// Without it somebody who has only a controller cannot type the password.

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {helperReady} from './helper.js';
import {
    keyboardShown, push, typeText, wait, waitFor, withForm, withSettings,
} from './shell.js';

// Nothing opens it by itself, and no button does either.
const WITHOUT_KEYBOARD = {'auto-keyboard': false, 'button-map': {'north': 'none'}};

async function opens(desk) {
    let result;
    await withForm(Main.uiGroup, async form => {
        await form.focusButton();
        await push(desk, 'left', 0.5, 0, 50);
        await form.focusEntry();
        const shown = await waitFor(keyboardShown);
        await wait(600);
        await typeText(desk, 'h');
        await wait(200);
        result = [shown && form.entry.text === 'h', `shown ${shown}, typed "${form.entry.text}"`];
        await form.focusButton();
        await waitFor(() => !keyboardShown());
    });
    return result;
}

async function alwaysOpens(desk, check, place) {
    check(`${place}: the keyboard opens and types although auto-keyboard is off and no button opens it`,
        ...await opens(desk));
    // On the login screen the settings are there before the extension starts.
    desk.disable();
    desk.enable();
    await waitFor(() => desk._sessionActive);
    await helperReady(desk);
    check(`${place}: also when the extension starts with these settings`, ...await opens(desk));
}

export async function keyboardOnLogin(desk, check) {
    await withSettings(desk, WITHOUT_KEYBOARD, () => alwaysOpens(desk, check, 'login screen'));
}

export async function keyboardOnLock(desk, check) {
    await withSettings(desk, WITHOUT_KEYBOARD, async () => {
        Main.sessionMode.pushMode('unlock-dialog');
        try {
            await wait(800);
            await alwaysOpens(desk, check, 'lock screen mode');
        } finally {
            Main.sessionMode.popMode('unlock-dialog');
        }
        await wait(800);
        await withForm(null, async form => {
            await form.focusButton();
            await push(desk, 'left', 0.5, 0, 50);
            await form.focusEntry();
            await wait(800);
            check('back on the desktop auto-keyboard off counts again', !keyboardShown());
        });
    });
}
