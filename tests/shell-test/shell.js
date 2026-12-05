// SPDX-License-Identifier: GPL-2.0-or-later
//
// Small helpers to drive and look at the shell.

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';

import {loadInterfaceXML} from 'resource:///org/gnome/shell/misc/fileUtils.js';
import * as LoginManager from 'resource:///org/gnome/shell/misc/loginManager.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

export const UUID = GLib.getenv('CD_UUID');
export const FAKE_LOGIND = GLib.getenv('CD_LOGIND') === 'fake';

const ACTIVE = 1;   // ExtensionState.ACTIVE
const SESSION_PATH = '/org/freedesktop/login1/session/cdtest';

export const wait = ms => new Promise(resolve => {
    GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
        resolve();
        return GLib.SOURCE_REMOVE;
    });
});

// Without a GPU the shell is slow, so ask again and again instead of hoping that
// one fixed pause is long enough.
export async function waitFor(condition, ms = 5000) {
    const end = GLib.get_monotonic_time() + ms * 1000;
    while (!condition()) {
        if (GLib.get_monotonic_time() > end)
            return false;
        await wait(20);
    }
    return true;
}

export async function shellReady() {
    await waitFor(() => !Main.layoutManager._startingUp, 60000);
    await wait(1000);
    if (Main.sessionMode.hasOverview) {
        Main.overview.hide();
        await waitFor(() => !Main.overview.visible);
    }
}

// A banner asks Mutter not to show full-screen windows directly. One that is open
// when the counting of that starts would make the count wrong when it closes.
export async function noBanners() {
    Main.messageTray.getSources().forEach(source => source.destroy());
    await waitFor(() => !Main.messageTray._notification, 10000);
    await wait(500);
}

// --- logind -------------------------------------------------------------------

// Where /run/systemd/seats is missing (containers) gnome-shell's login manager
// is a dummy whose session never arrives. Give it the session of the stand-in
// logind that run.sh started. It is a real D-Bus proxy, so nothing else differs.
export async function provideSession() {
    if (!FAKE_LOGIND || GLib.file_test('/run/systemd/seats', GLib.FileTest.EXISTS))
        return;
    const Session = Gio.DBusProxy.makeProxyWrapper(
        loadInterfaceXML('org.freedesktop.login1.Session'));
    const proxy = await Session.newAsync(
        Gio.DBus.system, 'org.freedesktop.login1', SESSION_PATH);
    LoginManager.getLoginManager().getCurrentSessionProxy = () => Promise.resolve(proxy);
}

// Plays a switch to another user, or back. Stand-in logind only.
export function setLogindActive(active) {
    Gio.DBus.system.call_sync('org.freedesktop.login1', SESSION_PATH,
        'org.freedesktop.login1.Session', 'SetActive',
        new GLib.Variant('(b)', [active]), null, Gio.DBusCallFlags.NONE, 5000, null);
}

// --- the extension --------------------------------------------------------------

export const extensionOn = () => Main.extensionManager.lookup(UUID)?.state === ACTIVE;

export async function switchOn() {
    Main.extensionManager.enableExtension(UUID);
    await waitFor(extensionOn);
    const record = Main.extensionManager.lookup(UUID);
    const desk = record?.stateObj;
    await waitFor(() => desk?._sessionActive);
    return {record, desk};
}

export async function switchOff() {
    Main.extensionManager.disableExtension(UUID);
    await waitFor(() => !extensionOn());
}

// Sets some settings the way another program would, runs the steps, and puts
// the defaults back.
export async function withSettings(desk, values, run) {
    const settings = desk.getSettings();
    const set = (key, value) => {
        const type = settings.settings_schema.get_key(key).get_value_type().dup_string();
        settings.set_value(key, new GLib.Variant(type, value));
    };
    Object.entries(values).forEach(([key, value]) => set(key, value));
    await wait(100);
    try {
        await run(set);
    } finally {
        Object.keys(values).forEach(key => settings.reset(key));
        await wait(100);
    }
}

export async function tap(desk, button) {
    desk._onButton(button, true);
    await wait(60);
    desk._onButton(button, false);
    await wait(150);
}

export async function hold(desk, button, ms) {
    desk._onButton(button, true);
    await wait(ms);
    desk._onButton(button, false);
}

// Puts the pointer in the middle and pushes the left stick. How far it went.
export async function sweep(desk, x = 0.9, ms = 200) {
    await pointTo(desk, 800, 600);
    return (await push(desk, 'left', x, 0, ms))[0];
}

// Pushes a stick to the side for a while. Returns how far the pointer went.
export async function push(desk, stick, x, y, ms) {
    const [x0, y0] = global.get_pointer();
    desk._onStick(stick, x, y);
    await wait(ms);
    desk._onStick(stick, 0, 0);
    await wait(60);
    const [x1, y1] = global.get_pointer();
    return [x1 - x0, y1 - y0];
}

export async function pointTo(desk, x, y) {
    desk._pointer.notify_absolute_motion(GLib.get_monotonic_time(), x, y);
    await wait(200);
}

export const leftButtonDown = () =>
    (global.get_pointer()[2] & Clutter.ModifierType.BUTTON1_MASK) !== 0;

export function middle(actor) {
    const [x, y] = actor.get_transformed_position();
    const [width, height] = actor.get_transformed_size();
    return [x + width / 2, y + height / 2];
}

// What Mutter tells about the device that was used last. The ids are text in
// GNOME 48 and numbers since GNOME 49.
export const device = (node, vendor = 0x046d, product = 0xc548, asText = false) => {
    const id = n => asText ? n.toString(16).padStart(4, '0') : n;
    return {
        get_device_node: () => node,
        get_vendor_id: () => id(vendor),
        get_product_id: () => id(product),
    };
};

// --- the on-screen keyboard -------------------------------------------------------

export const keyboardShown = () => !!Main.keyboard.visible;

function findKey(matches, actor = Main.keyboard.keyboardActor) {
    for (const child of actor?.get_children() ?? []) {
        if (child instanceof St.Button && child.mapped && matches(child))
            return child;
        const found = findKey(matches, child);
        if (found)
            return found;
    }
    return null;
}

export const letterKey = letter => findKey(key => key.get_label?.() === letter);

// Types on the keyboard: points at each key and clicks it.
export async function typeText(desk, text) {
    for (const letter of text) {
        const key = letterKey(letter);
        await pointTo(desk, ...(key ? middle(key) : [0, 0]));
        await tap(desk, 'south');
    }
}

export const hideKey = () => findKey(key =>
    /hide/.test(key.get_child?.()?.get_icon_name?.() ?? key.icon_name ?? ''));

// --- a text field and a button made by the shell itself -----------------------------

export async function withForm(parent, run) {
    const form = new Form(parent);
    try {
        await wait(200);
        await run(form);
    } finally {
        form.destroy();
        await wait(200);
    }
}

class Form {
    constructor(parent) {
        this.clicks = 0;
        this.sent = 0;
        this._box = new St.BoxLayout({x: 300, y: 200, reactive: true});
        if (parent)
            parent.add_child(this._box);
        else
            Main.layoutManager.addTopChrome(this._box);

        this.entry = new St.Entry({can_focus: true, width: 300, text: ''});
        this.entry.clutter_text.connect('activate', () => this.sent++);
        this.button = new St.Button({
            label: 'Confirm', can_focus: true, reactive: true, width: 200, height: 60,
        });
        this.button.connect('clicked', () => this.clicks++);
        this._box.add_child(this.entry);
        this._box.add_child(this.button);
        this._grab = Main.pushModal(this._box);
    }

    async focusEntry() {
        this.entry.clutter_text.grab_key_focus();
        await wait(200);
    }

    async focusButton() {
        this.button.grab_key_focus();
        await wait(200);
    }

    // Runs something and returns what arrived: X key symbols of the pressed
    // keys, the directions of the wheel steps, or the mouse buttons.
    async keysDuring(run) {
        return this._during(run, event =>
            event.type() === Clutter.EventType.KEY_PRESS ? event.get_key_symbol() : null);
    }

    async wheelDuring(run) {
        return this._during(run, event =>
            event.type() === Clutter.EventType.SCROLL &&
            event.get_scroll_direction() !== Clutter.ScrollDirection.SMOOTH
                ? event.get_scroll_direction() : null);
    }

    async mouseDuring(run) {
        return this._during(run, event =>
            event.type() === Clutter.EventType.BUTTON_PRESS ? event.get_button() : null);
    }

    async _during(run, read) {
        const found = [];
        const id = this._box.connect('captured-event', (_actor, event) => {
            const value = read(event);
            if (value !== null)
                found.push(value);
            return Clutter.EVENT_PROPAGATE;
        });
        await run();
        this._box.disconnect(id);
        return found;
    }

    destroy() {
        Main.popModal(this._grab);
        this._box.destroy();
    }
}
