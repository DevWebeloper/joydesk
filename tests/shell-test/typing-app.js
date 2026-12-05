// SPDX-License-Identifier: GPL-2.0-or-later
//
// A small GTK 4 window with a text field and a button. Under them are a button that
// puts the focus in the text field, as a chat program does when one chooses a chat,
// and a field for a password. It writes whatever is
// in the field to the file named in CD_TYPED, so the test can tell that letters
// pressed on the on-screen keyboard really reach an app. Next to it, in a file with
// "-zoom" at the end of its name, it writes the zoom shortcuts that it got.

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk?version=4.0';

const app = new Gtk.Application({
    application_id: 'io.github.devwebeloper.CdTypingApp',
    // No "already running" check: the test's private bus may not be there yet.
    flags: Gio.ApplicationFlags.NON_UNIQUE,
});

app.connect('activate', () => {
    const box = new Gtk.Box({
        orientation: Gtk.Orientation.VERTICAL,
        spacing: 20,
        margin_top: 40,
        margin_bottom: 40,
        margin_start: 40,
        margin_end: 40,
    });
    const field = new Gtk.Entry();
    field.connect('changed', () =>
        GLib.file_set_contents(GLib.getenv('CD_TYPED'), field.text));
    box.append(field);
    box.append(new Gtk.Button({label: 'Button'}));
    const other = new Gtk.Button({label: 'Goes to the field'});
    other.connect('clicked', () => {
        field.grab_focus();
        // So the test knows that the click arrived.
        GLib.file_set_contents(`${GLib.getenv('CD_TYPED')}-other`, 'clicked');
    });
    box.append(other);
    box.append(new Gtk.PasswordEntry());

    const win = new Gtk.ApplicationWindow({
        application: app,
        title: 'Typing test',
        default_width: 400,
        default_height: 250,
        decorated: false,   // so the field is always at the same place
        child: box,
    });
    let zoom = '';
    for (const [sign, name] of [['+', 'plus'], ['-', 'minus']]) {
        const action = new Gio.SimpleAction({name});
        action.connect('activate', () => {
            zoom += sign;
            GLib.file_set_contents(`${GLib.getenv('CD_TYPED')}-zoom`, zoom);
        });
        app.add_action(action);
        app.set_accels_for_action(`app.${name}`, [`<Ctrl>${name}`]);
    }
    win.present();
    field.grab_focus();
});

app.run([]);
