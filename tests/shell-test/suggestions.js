// SPDX-License-Identifier: GPL-2.0-or-later
//
// When a click in an app opens the keyboard, and the words above its keys. All of it
// in the window of typing-app.js.

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {
    keyboardShown, letterKey, middle, pointTo, tap, typeText, wait, waitFor, withForm,
    withSettings,
} from './shell.js';

const ROW = 'joydesk-words';
const buttons = () => Main.keyboard.keyboardActor?._suggestions?.get_children() ?? [];
const labels = () => buttons().map(button => button.label);

// Counted from the lower end of the window, as the theme decides how high a row is.
async function clickAbove(desk, win, distance) {
    const r = win.get_frame_rect();
    await pointTo(desk, r.x + r.width / 2, r.y + r.height - distance);
    await tap(desk, 'south');
}
const clickOther = (desk, win) => clickAbove(desk, win, 111);
const clickPassword = (desk, win) => clickAbove(desk, win, 57);

// A click on a button after which the app puts the focus in its text field.
export async function clickElsewhere(desk, check, win, clicked) {
    await clickOther(desk, win);
    const arrived = await waitFor(() => clicked() === 'clicked');
    await wait(900);
    check('a click on a button that moves the focus to the field does not open the keyboard',
        arrived && !!Main.inputMethod.currentFocus && !keyboardShown(),
        `clicked: ${arrived}, shown: ${keyboardShown()}`);
    await tap(desk, 'north');
    check('north still opens it there', await waitFor(keyboardShown));
    await wait(400);
    await tap(desk, 'north');
    await waitFor(() => !keyboardShown());
    await wait(400);
}

export async function words(desk, check, win, typed, clickField) {
    await clickField();
    await waitFor(keyboardShown);
    await wait(600);
    const before = typed();
    const keyY = () => Math.round(middle(letterKey('h'))[1]);
    const y = keyY();
    check('no words before a letter is typed', labels().length === 0, `${labels()}`);

    const space = desk._keys;
    const pressSpace = async () => {
        space.notify_keyval(GLib.get_monotonic_time(), Clutter.KEY_space, Clutter.KeyState.PRESSED);
        space.notify_keyval(GLib.get_monotonic_time(), Clutter.KEY_space, Clutter.KeyState.RELEASED);
        await wait(200);
    };
    const choose = async word => {
        const button = buttons().find(b => b.label === word);
        await pointTo(desk, ...(button ? middle(button) : [0, 0]));
        await tap(desk, 'south');
    };

    await pressSpace();
    await typeText(desk, 'hel');
    const appeared = await waitFor(() => labels().includes('hello'));
    check('three words that begin with the letters', appeared && labels().length === 3 &&
        labels().every(word => word.toLowerCase().startsWith('hel')), `${labels()}`);
    check('the keys stay where they are when words appear', keyY() === y, `${y}, ${keyY()}`);
    const [width, height] = buttons()[0]?.get_transformed_size() ?? [0, 0];
    check('the words are large enough to point at', width >= 90 && height >= 30,
        `${width}x${height}`);

    await choose('hello');
    check('choosing one types the rest of it and a space',
        await waitFor(() => typed() === `${before} hello `), typed());
    check('and the words go away, while the keyboard stays',
        await waitFor(() => labels().length === 0) && keyboardShown(), `${labels()}`);

    // GTK counts in characters. An emoji and Arabic letters are more bytes than that.
    Main.inputMethod.commit('\u{1f600} من ');
    await wait(200);
    await typeText(desk, 'dont');
    await waitFor(() => labels().includes('don\'t'));
    await choose('don\'t');
    check('a word that is written in another way replaces the letters',
        await waitFor(() => typed() === `${before} hello \u{1f600} من don't `), typed());

    Main.inputMethod.commit('Hel');
    check('a capital letter stays',
        await waitFor(() => labels().length === 3) && labels().includes('Hello'), `${labels()}`);
    Main.inputMethod.commit('p@exam');
    await wait(500);
    check('no words in an address', labels().length === 0, `${labels()}`);

    const sources = new Gio.Settings({schema_id: 'org.gnome.desktop.input-sources'});
    const setSource = async layout => {
        sources.set_value('sources', new GLib.Variant('a(ss)', [['xkb', layout]]));
        await wait(1500);
    };
    await setSource('ara');
    Main.inputMethod.commit(' شك');
    check('Arabic words with an Arabic layout',
        await waitFor(() => labels().includes('شكرا')), `${labels()}`);
    await setSource('de');
    Main.inputMethod.commit(' hel');
    await wait(500);
    check('no words with a layout that has no list, and no empty place for them',
        labels().length === 0 &&
        !Main.keyboard.keyboardActor._suggestions.has_style_class_name(ROW), `${labels()}`);
    sources.reset('sources');
    await wait(1500);

    Main.inputMethod.commit(' hel');
    const back = await waitFor(() => labels().length === 3);
    await withSettings(desk, {'word-suggestions': false}, async () => {
        const gone = await waitFor(() => labels().length === 0);
        Main.inputMethod.commit('p');
        await wait(500);
        check('word-suggestions off: there are none, and no empty place for them',
            back && gone && labels().length === 0 &&
            !Main.keyboard.keyboardActor._suggestions.has_style_class_name(ROW), `${labels()}`);
    });
    check('and on again: they are back', await waitFor(() => labels().length === 3), `${labels()}`);

    // The window may have moved up for the keyboard, so close that first.
    await tap(desk, 'north');
    await waitFor(() => !keyboardShown());
    await wait(600);
    await clickPassword(desk, win);
    const open = await waitFor(keyboardShown);
    await wait(600);
    const purpose = Main.inputMethod.content_purpose;
    await typeText(desk, 'hel');
    await wait(500);
    check('a click on a password field opens the keyboard, and there are no words',
        open && purpose === Clutter.InputContentPurpose.PASSWORD && labels().length === 0,
        `open ${open}, purpose ${purpose}, ${labels()}`);
    await tap(desk, 'north');
    await waitFor(() => !keyboardShown());
    await wait(600);

    await withForm(null, async form => {
        await form.focusEntry();
        await waitFor(keyboardShown);
        await wait(600);
        await typeText(desk, 'hel');
        await wait(500);
        check('no words in a text field of the shell, which may ask for a password',
            form.entry.text === 'hel' && labels().length === 0, `${form.entry.text}, ${labels()}`);
    });
    await waitFor(() => !keyboardShown());
    await wait(600);
    await clickField();
    await waitFor(keyboardShown);
    await wait(400);
    await tap(desk, 'rb');
    await waitFor(() => !keyboardShown());
}
