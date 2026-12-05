// SPDX-License-Identifier: GPL-2.0-or-later
//
// The Controllers page: what is connected, whether it works, and a live view
// to try it.

import Adw from 'gi://Adw';
import Gdk from 'gi://Gdk';
import Gtk from 'gi://Gtk';

import {gettext as _} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

import {TestView} from './testview.js';

function status({usable, reason}) {
    if (usable)
        return _('Working');
    switch (reason) {
    case 'steam-virtual':
        return _('Ignored on purpose. This is the copy that Steam makes of your real controller. Using both would count every press twice.');
    case 'unknown-layout':
        return _('Not supported. It does not say which button is which.');
    default:
        return _('Not supported');
    }
}

function padRow(pad) {
    const row = new Adw.ActionRow({
        title: pad.name || _('Controller without a name'),
        subtitle: status(pad),
        use_markup: false,
        name: 'pad',
    });
    row.add_prefix(new Gtk.Image({
        icon_name: 'input-gaming-symbolic',
        accessible_role: Gtk.AccessibleRole.PRESENTATION,
    }));
    const good = new Gtk.Image({
        icon_name: pad.usable ? 'object-select-symbolic' : 'action-unavailable-symbolic',
        css_classes: [pad.usable ? 'success' : 'dim-label'],
        accessible_role: Gtk.AccessibleRole.PRESENTATION,
    });
    row.add_suffix(good);
    return row;
}

function lookAgainButton(ctx) {
    const button = new Gtk.Button({
        label: _('Look again'),
        halign: Gtk.Align.CENTER,
        css_classes: ['pill'],
        name: 'look-again',
    });
    button.connect('clicked', () => ctx.rescan());
    return button;
}

/**
 * @param {object} ctx - see prefs.js
 * @returns {Adw.PreferencesPage} the page
 */
export function controllersPage(ctx) {
    const page = new Adw.PreferencesPage({
        title: _('Controllers'),
        icon_name: 'input-gaming-symbolic',
        name: 'controllers',
    });

    // One of these three is shown, plus the test view under a working pad.
    const missing = new Adw.PreferencesGroup({name: 'missing'});
    const missingPage = new Adw.StatusPage({
        icon_name: 'dialog-warning-symbolic',
        title: _('One part is missing'),
        css_classes: ['compact'],
        child: lookAgainButton(ctx),
    });
    missing.add(missingPage);

    const empty = new Adw.PreferencesGroup({name: 'no-pads'});
    empty.add(new Adw.StatusPage({
        icon_name: 'input-gaming-symbolic',
        title: _('No controller found'),
        description: _('Connect one with a cable or Bluetooth. It shows up here by itself.'),
        css_classes: ['compact'],
        child: lookAgainButton(ctx),
    }));

    const connected = new Adw.PreferencesGroup({title: _('Connected'), name: 'pads'});
    const test = new Adw.PreferencesGroup({
        title: _('Try it'),
        description: _('The buttons still do their normal job while you try them. Inside the small square, a stick does nothing: that is the dead zone.'),
        name: 'test',
    });
    const view = new TestView();
    test.add(view.widget);

    for (const group of [missing, empty, connected, test])
        page.add(group);

    let rows = [];
    ctx.onPads(() => {
        const {state, list} = ctx;
        missing.visible = state === 'missing';
        missingPage.description = ctx.missing === 'gjs'
            ? _('Joydesk needs the program gjs to read controllers, and it is not installed.\n\nInstall the package “gjs”. Then press “Look again”. To use the controller, log out and back in.')
            : _('Joydesk needs libmanette to read controllers, and it is not installed.\n\nInstall the package “libmanette” (on Debian and Ubuntu “gir1.2-manette-0.2”, on openSUSE “typelib-1_0-Manette-0_2-0”). Then press “Look again”. To use the controller, log out and back in.');
        empty.visible = state === 'ready' && list.length === 0;
        connected.visible = list.length > 0;
        test.visible = list.some(pad => pad.usable);

        rows.forEach(row => connected.remove(row));
        rows = list.map(padRow);
        rows.forEach(row => connected.add(row));
        view.setNames(ctx.names);
    });
    ctx.onSetting('dead-zone', () => view.setDeadZone(ctx.settings.get_double('dead-zone')));

    ctx.input = {
        onButton: (name, pressed) => view.setButton(name, pressed),
        onStick: (which, x, y) => view.setStick(which, x, y),
        onTrigger: (which, value) => view.setTrigger(which, value),
    };

    // A button set to Escape would close this window in the middle of a test.
    const keys = new Gtk.EventControllerKey({
        propagation_phase: Gtk.PropagationPhase.CAPTURE,
        name: 'escape-guard',
    });
    keys.connect('key-pressed', (_keys, keyval) =>
        keyval === Gdk.KEY_Escape && page.get_mapped() && test.visible);
    ctx.window.add_controller(keys);

    return page;
}
