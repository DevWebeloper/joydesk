// SPDX-License-Identifier: GPL-2.0-or-later
//
// The login screen: gnome-shell --mode=gdm with GNOME's real login dialog. There
// is no real GDM and no PAM behind it, so no password is ever checked.

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {lockedActions} from './buttonMap.js';
import {LEFT_X} from './fakePad.js';
import {
    helperPids, helperReady, imitateControllers, isImitated, noHelper, order, plug,
    realHelperWorks,
} from './helper.js';
import {KeyboardSnapshot} from './leaks.js';
import {keyboardOnLogin} from './lockedKeyboard.js';
import {
    extensionOn, hold, keyboardShown, letterKey, pointTo,
    provideSession, shellReady, sweep, switchOff, switchOn, tap, typeText, wait, waitFor, withForm,
    withSettings,
} from './shell.js';
import {zoomLocked} from './zoom.js';

export const PLAN = 26;

export async function run(report) {
    const check = report.check.bind(report);
    await shellReady();
    await provideSession();

    const untouched = new KeyboardSnapshot();
    check('the real helper runs there, and libmanette is only in the helper',
        ...await realHelperWorks());
    await imitateControllers();
    const {record, desk} = await switchOn();
    check('this is the login screen mode', Main.sessionMode.isGreeter);
    check('the extension is on there, without an error',
        extensionOn() && !record.error, record?.error ?? '');
    check('the session counts as in front', desk._sessionActive);
    check('it started one helper, with imitated controllers',
        await helperReady(desk) && helperPids().length === 1 && isImitated(helperPids()[0]),
        `pids ${helperPids()}`);

    // gnome-shell makes its login dialog only when it finds logind's folder,
    // which a container may not have.
    const name = 'GNOME\'s real login dialog is on the screen';
    const field = () => global.stage.key_focus instanceof Clutter.Text
        ? global.stage.key_focus : null;
    if (GLib.file_test('/run/systemd/seats', GLib.FileTest.EXISTS)) {
        // Without a graphics card there are no animations, and the shell is done
        // starting before GDM_GREETER_TEST lets it make the dialog. The dialog
        // then waits for ever to be told what to show. This setting tells it: ask
        // for a name. It is only changed in the sandbox.
        await waitFor(() => Main.screenShield?._dialog?.visible, 20000);
        new Gio.Settings({schema_id: 'org.gnome.login-screen'})
            .set_boolean('disable-user-list', true);
        check(name, await waitFor(() => Main.screenShield?._dialog?.visible && field(), 20000),
            `${Main.screenShield?._dialog?.constructor.name}`);
        await report.group('login', () => login(desk, check, field()));
    } else {
        report.skip(name, 'no /run/systemd/seats: a field made by the test is used');
        await withForm(Main.uiGroup, async form => {
            await form.focusEntry();
            await report.group('login', () => login(desk, check, form.entry.clutter_text));
        });
    }

    await switchOff();
    check('switching off ends the helper', await noHelper(), `pids ${helperPids()}`);
    const changes = untouched.changes();
    check('switching off puts GNOME\'s keyboard object back as it was',
        changes.length === 0 && !Main.keyboard.keyboardActor, `${changes}`);
}

async function login(desk, check, field) {
    let sent = 0;
    const id = field.connect('activate', () => sent++);

    const moved = await sweep(desk);
    check('the stick moves the pointer', moved > 0, `${moved}`);
    plug('XBOX');
    await waitFor(() => desk._pads.size === 1);
    await pointTo(desk, 800, 600);
    order('axis', LEFT_X, 0.9);
    const pushed = await waitFor(() => global.get_pointer()[0] > 820);
    order('axis', LEFT_X, 0);
    check('so does a controller that the helper reads', pushed);
    check('the keyboard opens for the login field', await waitFor(keyboardShown));
    await wait(600);

    await tap(desk, 'start');
    check('start on the empty field sends nothing', sent === 0 && field.text === '', `${sent}`);
    await withSettings(desk, {'button-map': {'rb': 'enter', 'select': 'enter'}}, async () => {
        await tap(desk, 'rb');
        await tap(desk, 'select');
        check('nor does Enter on another button', sent === 0 && field.text === '', `${sent}`);
    });

    await typeText(desk, 'h10');
    check('letters and digits typed with the controller arrive in the login field',
        await waitFor(() => field.text === 'h10'), `${field.text.length} letters`);
    await withSettings(desk, {'number-row': false}, () => {
        check('the number row goes away when it is switched off',
            !letterKey('1') && !!letterKey('h') && keyboardShown());
    });
    check('and comes back', !!letterKey('1') && keyboardShown());
    const {height} = Main.keyboard.keyboardActor;
    await withSettings(desk, {'large-keys': false}, () => {
        check('larger keys do not make the keyboard higher there, it would cover the field',
            Main.keyboard.keyboardActor.height === height, `${height}`);
    });

    await tap(desk, 'north');
    const hidden = await waitFor(() => !keyboardShown());
    await wait(400);
    await tap(desk, 'north');
    check('north hides and shows the keyboard', hidden && await waitFor(keyboardShown));

    await tap(desk, 'select');
    await hold(desk, 'select', 1700);
    check('select does nothing', !Main.overview.visible && !desk._holdId);
    check('the pad is never paused there', !desk._paused());
    await lockedActions(desk, check, 'login screen');
    await zoomLocked(desk, check, 'login screen');

    await tap(desk, 'start');
    check('start on the filled field sends it once', sent === 1, `${sent}`);
    field.disconnect(id);
    await keyboardOnLogin(desk, check);
}
