// SPDX-License-Identifier: GPL-2.0-or-later
//
// The Movement page and the page with everything else.

import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk';

import {gettext as _} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

import {appName, openAppPicker} from './apps.js';

const MOVEMENT_KEYS = ['pointer-speed', 'scroll-speed', 'dead-zone', 'swap-sticks', 'natural-scroll', 'zoom'];

// The limits come from the schema, so they are written down only once.
function spinRow(settings, key, {title, subtitle, step, digits}) {
    const [, [lower, upper]] = settings.settings_schema.get_key(key).get_range().recursiveUnpack();
    const row = new Adw.SpinRow({
        title, subtitle, use_markup: false, name: key, digits, numeric: true,
        adjustment: new Gtk.Adjustment({
            lower, upper, step_increment: step, page_increment: step * 5, value: lower,
        }),
    });
    settings.bind(key, row, 'value', Gio.SettingsBindFlags.DEFAULT);
    return row;
}

function switchRow(settings, key, title, subtitle) {
    const row = new Adw.SwitchRow({title, subtitle, use_markup: false, name: key});
    settings.bind(key, row, 'active', Gio.SettingsBindFlags.DEFAULT);
    return row;
}

/**
 * @param {object} ctx - see prefs.js
 * @returns {Adw.PreferencesPage} the page
 */
export function movementPage(ctx) {
    const {settings} = ctx;
    const page = new Adw.PreferencesPage({
        title: _('Movement'),
        icon_name: 'input-mouse-symbolic',
        name: 'movement',
    });

    const speed = new Adw.PreferencesGroup({
        title: _('Speed'),
        description: _('Changes work at once.'),
    });
    speed.add(spinRow(settings, 'pointer-speed', {
        title: _('Pointer speed'),
        subtitle: _('Higher is faster'),
        step: 100, digits: 0,
    }));
    speed.add(spinRow(settings, 'scroll-speed', {
        title: _('Scroll speed'),
        subtitle: _('Higher is faster'),
        step: 1, digits: 0,
    }));
    page.add(speed);

    const sticks = new Adw.PreferencesGroup({title: _('Sticks')});
    sticks.add(spinRow(settings, 'dead-zone', {
        title: _('Dead zone'),
        subtitle: _('How far to push a stick before it does anything. Make it higher if the pointer moves by itself.'),
        step: 0.05, digits: 2,
    }));
    sticks.add(switchRow(settings, 'swap-sticks', _('Swap the sticks'),
        _('On: the right stick moves the pointer, the left stick scrolls. Off: the other way round.')));
    sticks.add(switchRow(settings, 'natural-scroll', _('Natural scrolling'),
        _('The page moves the same way as the stick')));
    const zoom = switchRow(settings, 'zoom', _('Zoom with the controller'), '');
    sticks.add(zoom);
    page.add(sticks);

    // The stick that scrolls is the one that zooms.
    const explainZoom = () => {
        const text = settings.get_boolean('swap-sticks')
            ? _('Hold %s and push the left stick up or down. Zooms the app under the pointer.')
            : _('Hold %s and push the right stick up or down. Zooms the app under the pointer.');
        zoom.subtitle = text.replace('%s',
            ctx.names.byPlace ? _('the left trigger') : ctx.names.long.lt);
    };
    ctx.onPads(explainZoom);
    ctx.onSetting('swap-sticks', explainZoom);

    const resetGroup = new Adw.PreferencesGroup();
    const reset = new Gtk.Button({
        label: _('Reset movement'),
        halign: Gtk.Align.CENTER,
        css_classes: ['pill'],
        name: 'reset-movement',
    });
    reset.connect('clicked', () => MOVEMENT_KEYS.forEach(key => settings.reset(key)));
    resetGroup.add(reset);
    page.add(resetGroup);

    return page;
}

/**
 * @param {object} ctx - see prefs.js
 * @returns {Adw.PreferencesPage} the page
 */
export function morePage(ctx) {
    const {settings, window} = ctx;
    const page = new Adw.PreferencesPage({
        title: _('More'),
        icon_name: 'preferences-system-symbolic',
        name: 'more',
    });

    const behaviour = new Adw.PreferencesGroup();
    behaviour.add(switchRow(settings, 'auto-keyboard', _('Open the keyboard by itself'),
        _('Shows the on-screen keyboard when you click a text box with the controller. The lock and login screens always show it.')));
    behaviour.add(switchRow(settings, 'number-row', _('Number row on the keyboard'),
        _('Shows 1 to 0 above the letters')));
    behaviour.add(switchRow(settings, 'large-keys', _('Large keys on the keyboard'),
        _('Makes the keyboard wider, and in apps also higher')));
    behaviour.add(switchRow(settings, 'word-suggestions', _('Word suggestions on the keyboard'),
        _('Shows words that begin with what you typed, in English and Arabic. Never for passwords, and nothing you type is saved.')));
    behaviour.add(switchRow(settings, 'pause-fullscreen', _('Pause in games and full screen'),
        _('The controller does not move the pointer or press keys while you use a full screen window or a Steam game')));
    const leave = switchRow(settings, 'guide-leaves-game', '',
        _('A short press puts the game away and shows the desktop. Press again to go back. Steam uses this button too: turn off the Steam overlay in its settings.'));
    behaviour.add(leave);
    page.add(behaviour);
    ctx.onPads(() => {
        leave.title = _('Leave a game with %s').replace('%s',
            ctx.names.byPlace ? _('the middle button') : ctx.names.long.guide);
    });

    const group = new Adw.PreferencesGroup();
    const row = new Adw.ActionRow({use_markup: false, name: 'select-hold-app'});
    const clear = new Gtk.Button({
        icon_name: 'edit-clear-symbolic',
        tooltip_text: _('Choose no app'),
        valign: Gtk.Align.CENTER,
        css_classes: ['flat'],
        name: 'select-hold-app-clear',
    });
    clear.update_property([Gtk.AccessibleProperty.LABEL], [_('Choose no app')]);
    const choose = new Gtk.Button({
        label: _('Choose…'),
        valign: Gtk.Align.CENTER,
        name: 'select-hold-app-choose',
    });
    row.add_suffix(clear);
    row.add_suffix(choose);
    row.set_activatable_widget(choose);
    group.add(row);
    page.add(group);

    // install.sh copies the settings for the login screen, which cannot read ours.
    page.add(new Adw.PreferencesGroup({
        title: _('Login screen'),
        description: _('Changes in this window reach the login screen only after you run ./install.sh --login-screen again.'),
        name: 'login-screen',
    }));

    clear.connect('clicked', () => {
        // The button is about to hide, and the focus must not get lost.
        choose.grab_focus();
        settings.reset('select-hold-app');
    });
    choose.connect('clicked', () =>
        openAppPicker(window, id => settings.set_string('select-hold-app', id)));

    ctx.onPads(() => {
        const {select} = ctx.names.long;
        group.title = _('Hold %s to start an app').replace('%s', select);
        group.description = _('Hold it for one and a half seconds.');
        row.title = _('App to start');
    });
    ctx.onSetting('select-hold-app', () => {
        const id = settings.get_string('select-hold-app');
        // An app that is gone keeps its id, so the user can see what is wrong.
        row.subtitle = id
            ? appName(id) ?? _('Not installed: %s').replace('%s', id)
            : _('None');
        clear.visible = id !== '';
    });

    return page;
}
