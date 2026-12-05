// SPDX-License-Identifier: GPL-2.0-or-later
//
// The row of digits on GNOME's on-screen keyboard (the number-row setting).

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import * as KeyboardUI from 'resource:///org/gnome/shell/ui/keyboard.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {KeyboardSnapshot} from './leaks.js';
import {
    device, keyboardShown, letterKey, push, switchOff, switchOn, typeText, wait, waitFor,
    withForm, withSettings,
} from './shell.js';

const Purpose = Clutter.InputContentPurpose;
const proto = KeyboardUI.Keyboard.prototype;
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// --- the keys of a page ---------------------------------------------------------

const keysOf = page => page.get_children().map(key => {
    const place = page.layout_manager.get_child_meta(page, key);
    const button = key.keyButton;
    return {
        text: button.get_label() || button.get_child()?.icon_name || '',
        x: place.left_attach, y: place.top_attach,
        width: place.width, height: place.height,
        more: key._extendedKeys.length,
    };
});

// Has GNOME build the keyboard for one layout and one kind of text field.
function build(keyboard, [group, purpose]) {
    keyboard._updateLayout(group, purpose);
    keyboard._setActiveLevel('default');
    return Object.entries(keyboard._layers).map(([name, page]) =>
        ({name, mode: page.mode, ratio: page.getRatio(), keys: keysOf(page)}));
}

// Every layout that GNOME has, for normal text and for a terminal.
function allLayouts() {
    const others = /^(emoji|digits|number|phone|email|url)$|-extended$/;
    const groups = Gio.resources_enumerate_children(
        '/org/gnome/shell/osk-layouts', Gio.ResourceLookupFlags.NONE)
        .filter(file => file.endsWith('.json'))
        .map(file => file.slice(0, -'.json'.length))
        .filter(name => !others.test(name));
    return [
        ...groups.map(group => [group, Purpose.NORMAL]),
        ...groups.map(group => [group, Purpose.TERMINAL]),
        ['us', Purpose.EMAIL], ['us', Purpose.URL],
    ];
}

const end = row => row.at(-1).x + row.at(-1).width;

// What is wrong with a page that has the row, next to the same page without it.
// Two layouts have digits in their letters already, and need none.
function wrongWith(without, page) {
    if (page.mode === 'locked' || /[0-9]/.test(without.keys[0].text))
        return same(without, page) ? '' : 'a page with signs changed';

    const top = Math.min(...page.keys.map(key => key.y));
    const digits = page.keys.filter(key => key.y === top);
    const letters = without.keys.filter(key => key.y === top);
    const text = digits.map(key => key.text).join('');
    if (!/^`?1234567890(-=?)?$/.test(text))
        return `the row is ${text}`;
    // A key is two units high in GNOME's grid.
    const rest = page.keys.filter(key => key.y > top).map(key => ({...key, y: key.y - 2}));
    if (!same(rest, without.keys))
        return 'the letters changed';
    if (!same(page.ratio, without.ratio))
        return 'the keyboard is wider or narrower';
    if (end(digits) !== end(letters) || digits.slice(0, 10).some((key, i) => key.x !== letters[i].x))
        return 'the digits do not stand above the letters';
    return '';
}

function wrongPages(layouts, without, withRow) {
    return layouts.flatMap(([group], i) => without[i].map((page, j) => {
        const wrong = wrongWith(page, withRow[i][j]);
        return wrong && `${group} ${page.name}: ${wrong}`;
    })).filter(text => text);
}

// --- the checks -----------------------------------------------------------------

/** Opens the keyboard for the field of the form. */
async function openFor(desk, form) {
    await push(desk, 'left', 0.5, 0, 50);
    await form.focusEntry();
    await waitFor(keyboardShown);
    await wait(600);
}

export async function numberRow(desk, check) {
    await withForm(null, async form => {
        await openFor(desk, form);
        await typeText(desk, '1a90-');
        check('number row: digits typed with the controller arrive',
            await waitFor(() => form.entry.text === '1a90-'), form.entry.text);
        const keyboard = Main.keyboard.keyboardActor;
        keyboard._setActiveLevel('shift');
        await wait(200);
        await typeText(desk, '7');
        check('number row: it is above the capital letters too',
            await waitFor(() => form.entry.text === '1a90-7'), form.entry.text);

        await withSettings(desk, {'number-row': false}, async set => {
            check('number row: switched off it goes away at once, the keyboard stays open',
                !letterKey('1') && !!letterKey('a') && keyboardShown());
            set('number-row', true);
            await wait(100);
            check('number row: switched on it comes back at once',
                !!letterKey('1') && !!letterKey('0') && keyboardShown());
        });
        await everyLayout(desk, check, keyboard);
    });
    await arabic(desk, check);
}

async function everyLayout(desk, check, keyboard) {
    const layouts = allLayouts();
    const pads = [Purpose.DIGITS, Purpose.NUMBER, Purpose.PHONE].map(purpose => ['us', purpose]);
    const buildAll = list => list.map(layout => build(keyboard, layout));

    const withRow = buildAll(layouts);
    const padsWithRow = buildAll(pads);
    await withSettings(desk, {'number-row': false}, () => {
        const without = buildAll(layouts);
        const wrong = wrongPages(layouts, without, withRow);
        const rows = withRow.flat().filter((page, i) => !same(page, without.flat()[i])).length;
        check('number row: right in every layout of GNOME, and the letters stay as they are',
            layouts.length > 50 && rows > layouts.length && wrong.length === 0,
            `${layouts.length} layouts, ${rows} pages with the row. ${wrong.slice(0, 8).join(' | ')}`);
        check('number row: the pads for a PIN, a number and a phone number have none',
            same(buildAll(pads), padsWithRow));
    });
    keyboard._updateKeys();
    await wait(100);
}

// Passwords need 1 to 0, also where the keyboard has Arabic letters.
async function arabic(desk, check) {
    const sources = new Gio.Settings({schema_id: 'org.gnome.desktop.input-sources'});
    sources.set_value('sources', new GLib.Variant('a(ss)', [['xkb', 'ara'], ['xkb', 'us']]));
    await wait(1500);
    await withForm(null, async form => {
        await openFor(desk, form);
        const letters = !!letterKey('ض');
        await typeText(desk, '1ض0');
        check('number row: an Arabic keyboard has 1 to 0 above its letters, and they arrive',
            letters && await waitFor(() => form.entry.text === '1ض0'), form.entry.text);
    });
    sources.reset('sources');
    await wait(1000);
}

export async function numberRowLocked(desk, check) {
    await withForm(Main.uiGroup, async form => {
        form.entry.clutter_text.set_password_char('●');
        form.entry.input_purpose = Purpose.PASSWORD;
        await openFor(desk, form);
        await typeText(desk, '1u0');
        check('lock screen mode: digits arrive in a password field',
            await waitFor(() => form.entry.text === '1u0'), form.entry.text);
    });
}

// The extension is off when this starts and when it ends.
export async function numberRowGone(check, untouched) {
    const hasRow = () => keysOf(Main.keyboard.keyboardActor._layers.default)
        .some(key => key.text === '1');

    // With the accessibility setting GNOME has a keyboard of its own, which stays
    // when the extension goes. The setting is only changed in the sandbox.
    const a11y = new Gio.Settings({schema_id: 'org.gnome.desktop.a11y.applications'});
    a11y.set_boolean('screen-keyboard-enabled', true);
    await waitFor(() => Main.keyboard.keyboardActor);
    const keyboard = Main.keyboard.keyboardActor;
    const own = hasRow();
    const before = new KeyboardSnapshot();
    const {desk} = await switchOn();
    await wait(400);
    check('number row: a keyboard that GNOME has already gets it',
        !own && Main.keyboard.keyboardActor === keyboard && hasRow());
    await switchOff();
    await wait(400);
    check('number row: that keyboard is GNOME\'s original again after switching off',
        Main.keyboard.keyboardActor === keyboard && !hasRow() && before.changes().length === 0,
        `${before.changes()}`);
    a11y.reset('screen-keyboard-enabled');
    await waitFor(() => !Main.keyboard.keyboardActor);

    // Another GNOME version may not have the methods that the row needs.
    for (const name of ['_addRowKeys', '_updateKeys', '_relayout', '_animateShow']) {
        const method = proto[name];
        proto[name] = undefined;
        let error = '';
        try {
            desk.enable();
        } catch (e) {
            error = `${e}`;
        } finally {
            proto[name] = method;
        }
        await waitFor(() => desk._sessionActive);
        const [dx] = await push(desk, 'left', -0.9, 0, 200);
        check(`number row: a GNOME without ${name} has no row, and the rest works`,
            !error && dx < 0 && !!Main.keyboard.keyboardActor && !hasRow(), `${error} ${dx}`);
        desk._onLastDevice(device('/dev/input/event9'));
        desk.disable();
        await wait(300);
    }
    check('number row: nothing of it is left in GNOME\'s keyboard',
        !Main.keyboard.keyboardActor && untouched.changes().length === 0,
        `${untouched.changes()}`);
}
