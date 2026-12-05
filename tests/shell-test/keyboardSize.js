// SPDX-License-Identifier: GPL-2.0-or-later
//
// The on-screen keyboard with the number row must fit on the screen. run.sh runs
// this once for each screen size in its list.

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import * as KeyboardUI from 'resource:///org/gnome/shell/ui/keyboard.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {imitateControllers} from './helper.js';
import {
    device, keyboardShown, letterKey, middle, pointTo, provideSession, push, shellReady, switchOff,
    switchOn, tap, wait, waitFor, withForm, withSettings,
} from './shell.js';

export const PLAN = 32;

const Purpose = Clutter.InputContentPurpose;

// GNOME 48 gives the keyboard a third of the screen, no matter how many rows it has.
function relayoutOfGnome48() {
    const monitor = Main.layoutManager.keyboardMonitor;
    if (!monitor)
        return;
    this.width = monitor.width;
    this.height = monitor.height / (monitor.width > monitor.height ? 3 : 4);
}

export async function run(report) {
    await shellReady();
    await provideSession();
    await imitateControllers();

    await report.group('this GNOME', () => sizes(report.check.bind(report), 'this GNOME'));

    const proto = KeyboardUI.Keyboard.prototype;
    const real = proto._relayout;
    proto._relayout = relayoutOfGnome48;
    await report.group('GNOME 48', () => sizes(report.check.bind(report), 'height as in GNOME 48'));
    proto._relayout = real;
}

async function sizes(check, which) {
    const {desk} = await switchOn();
    // Switched off the row is gone and the size is GNOME's own business: GNOME 48
    // cuts off its Thai keyboard on a small screen.
    const fits = (name, withRow) => {
        const page = Main.keyboard.keyboardActor._currentPage;
        const [, y] = page.get_transformed_position();
        const bottom = Math.round(y + page.get_transformed_size()[1]);
        check(`${which}, ${global.stage.width}x${global.stage.height}: ${name}`,
            keyboardShown() && !!letterKey('1') === withRow &&
                (!withRow || bottom <= global.stage.height),
            `${page._nRows} rows end at ${bottom}`);
    };
    const open = async form => {
        await push(desk, 'left', 0.5, 0, 50);
        await form.focusEntry();
        await waitFor(keyboardShown);
        await wait(600);
    };
    const close = async form => {
        await form.focusButton();
        await waitFor(() => !keyboardShown());
        await wait(400);
    };

    const sources = new Gio.Settings({schema_id: 'org.gnome.desktop.input-sources'});
    const setSource = async layout => {
        sources.set_value('sources', new GLib.Variant('a(ss)', [['xkb', layout]]));
        await wait(1500);
    };

    await withForm(null, async form => {
        await open(form);
        fits('it fits', true);
        await withSettings(desk, {'number-row': false}, async () => {
            await wait(500);
            fits('without the number row', false);
        });
        await wait(500);
        fits('with the row again', true);
        await close(form);

        // GNOME makes a new keyboard after a real mouse was used, and it does so
        // while the place for it is hidden.
        desk._onLastDevice(device('/dev/input/event9'));
        await wait(300);
        await open(form);
        fits('a new keyboard, after a mouse was used', true);
        await close(form);

        // A new one for a PIN. Its size must not stay for the letters.
        desk._onLastDevice(device('/dev/input/event9'));
        await wait(300);
        form.entry.input_purpose = Purpose.DIGITS;
        await open(form);
        fits('a PIN field', true);
        form.entry.input_purpose = Purpose.NORMAL;
        await wait(800);
        fits('then a text field, while it is open', true);
        await close(form);
        await open(form);
        fits('then opened again', true);

        // Thai has one row more than the others.
        await setSource('th');
        fits('Thai', true);
        await withSettings(desk, {'number-row': false}, async () => {
            await wait(500);
            fits('Thai without the number row', false);
        });
        await wait(500);
        fits('Thai with the row again', true);
        Main.keyboard.close();
        await waitFor(() => !keyboardShown());
        await wait(400);
        Main.keyboard.open(Main.layoutManager.focusIndex);
        await waitFor(keyboardShown);
        await wait(800);
        fits('Thai opened again', true);
        await setSource('us');
        fits('back to English', true);

        // Apps have no actor in the shell, so nothing has the key focus there.
        const inShell = Main.keyboard.keyboardActor.height;
        const moreLetters = () => letterKey('e').get_parent()._menu;
        await pointTo(desk, ...middle(letterKey('e')));
        desk._onButton('south', true);
        const opened = await waitFor(() => moreLetters()?.isOpen);
        await wait(300);
        const whileHeld = Main.keyboard.keyboardActor.height;
        desk._onButton('south', false);
        await wait(300);
        // The form holds the input to itself, so a click on one of them cannot work here.
        moreLetters()?.close();
        await wait(300);
        check(`${which}, ${global.stage.width}x${global.stage.height}: holding a letter for its ` +
            'other letters does not change the height',
            opened && whileHeld === inShell && Main.keyboard.keyboardActor.height === inShell,
            `${opened}, ${inShell}, ${whileHeld}, ${Main.keyboard.keyboardActor.height}`);
        const anApp = async () => {
            global.stage.set_key_focus(null);
            await wait(300);
            if (!keyboardShown())
                Main.keyboard.open(Main.layoutManager.focusIndex);
            await waitFor(keyboardShown);
            await wait(800);
        };
        await anApp();
        const {height} = Main.keyboard.keyboardActor;
        fits('in an app', true);
        check(`${which}, ${global.stage.width}x${global.stage.height}: higher there than ` +
            'in a field of the shell, and half the screen at most',
            height > inShell && height <= global.stage.height / 2, `${height}, ${inShell}`);
        await setSource('th');
        await anApp();
        fits('Thai in an app', true);
    });
    sources.reset('sources');
    await switchOff();
    await wait(300);
}
