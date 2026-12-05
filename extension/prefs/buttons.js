// SPDX-License-Identifier: GPL-2.0-or-later
//
// The Buttons page: what each button does, and a page inside the window to
// choose something else.

import Adw from 'gi://Adw';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk';

import {gettext as _} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

import {ACTIONS, DEFAULTS, actionFor} from '../actions.js';
import {appName} from './apps.js';
import {actionGroups, actionTitle} from './names.js';

// Every button with its action, also the unchanged ones.
function readMap(settings) {
    const stored = settings.get_value('button-map').deepUnpack();
    return Object.fromEntries(
        Object.keys(DEFAULTS).map(button => [button, actionFor(stored, button)]));
}

// Only what differs from the defaults is stored, so a button the user never
// touched follows the defaults of a later version.
function writeMap(settings, map) {
    const changed = Object.entries(map).filter(([button, action]) => action !== DEFAULTS[button]);
    if (changed.length === 0)
        settings.reset('button-map');
    else
        settings.set_value('button-map', new GLib.Variant('a{ss}', Object.fromEntries(changed)));
}

function groups() {
    return [{
        title: _('Round buttons'),
        buttons: ['south', 'east', 'west', 'north'],
    }, {
        title: _('Middle buttons'),
        buttons: ['start', 'select'],
    }, {
        title: _('Shoulder buttons and triggers'),
        buttons: ['lb', 'rb', 'lt', 'rt'],
    }, {
        title: _('Sticks, pressed in like a button'),
        buttons: ['ls', 'rs'],
    }, {
        title: _('D-pad'),
        buttons: ['up', 'down', 'left', 'right'],
    }];
}

const notOnLogin = () => _('Not on the login and lock screens');

/**
 * @param {object} ctx - see prefs.js
 * @returns {Adw.PreferencesPage} the page
 */
export function buttonsPage(ctx) {
    const {settings} = ctx;
    const page = new Adw.PreferencesPage({
        title: _('Buttons'),
        icon_name: 'preferences-desktop-keyboard-shortcuts-symbolic',
        name: 'buttons',
    });

    const warning = new Adw.PreferencesGroup({name: 'warning', visible: false});
    const warningRow = new Adw.ActionRow({use_markup: false, name: 'warning-row'});
    warningRow.add_prefix(new Gtk.Image({
        icon_name: 'dialog-warning-symbolic',
        css_classes: ['warning'],
        accessible_role: Gtk.AccessibleRole.PRESENTATION,
    }));
    warning.add(warningRow);
    page.add(warning);

    const rows = new Map();
    let roundGroup;
    for (const {title, buttons} of groups()) {
        const group = new Adw.PreferencesGroup({title});
        roundGroup ??= group;
        for (const button of buttons) {
            const row = new Adw.ActionRow({
                use_markup: false,
                activatable: true,
                name: `button-${button}`,
            });
            const reset = new Gtk.Button({
                icon_name: 'edit-undo-symbolic',
                valign: Gtk.Align.CENTER,
                css_classes: ['flat'],
                name: `reset-${button}`,
            });
            reset.connect('clicked', () => {
                // The button is about to hide, and the focus must not get lost.
                row.grab_focus();
                writeMap(settings, {...readMap(settings), [button]: DEFAULTS[button]});
            });
            row.add_suffix(reset);
            row.add_suffix(new Gtk.Image({
                icon_name: 'go-next-symbolic',
                accessible_role: Gtk.AccessibleRole.PRESENTATION,
            }));
            row.connect('activated', () => openChoice(ctx, button));
            rows.set(button, {row, reset});
            group.add(row);
        }
        page.add(group);
    }

    const swapRow = new Adw.ActionRow({use_markup: false, name: 'swap-row'});
    const swap = new Gtk.Button({label: _('Swap'), valign: Gtk.Align.CENTER, name: 'swap'});
    swap.connect('clicked', () => {
        const map = readMap(settings);
        writeMap(settings, {...map, south: map.east, east: map.south});
    });
    swapRow.add_suffix(swap);
    swapRow.set_activatable_widget(swap);
    roundGroup.add(swapRow);

    const fixed = new Adw.PreferencesGroup({
        title: _('Always the same'),
        description: _('Hold for one and a half seconds. These do nothing on the login and lock screens.'),
    });
    const holdRow = new Adw.ActionRow({use_markup: false, name: 'fixed-select'});
    const pauseRow = new Adw.ActionRow({
        use_markup: false,
        subtitle: _('Pauses the controller, or turns it on again'),
        name: 'fixed-select-guide',
    });
    fixed.add(holdRow);
    fixed.add(pauseRow);
    page.add(fixed);

    const resetGroup = new Adw.PreferencesGroup();
    const resetAll = new Gtk.Button({
        label: _('Reset all buttons'),
        halign: Gtk.Align.CENTER,
        css_classes: ['pill'],
        name: 'reset-buttons',
    });
    resetAll.connect('clicked', () => {
        const before = settings.get_value('button-map');
        settings.reset('button-map');
        const toast = new Adw.Toast({title: _('All buttons are reset'), button_label: _('Undo')});
        toast.connect('button-clicked', () => settings.set_value('button-map', before));
        ctx.window.add_toast(toast);
    });
    resetGroup.add(resetAll);
    page.add(resetGroup);

    const refresh = () => {
        const map = readMap(settings);
        const names = ctx.names.long;
        for (const [button, {row, reset}] of rows) {
            row.title = names[button];
            const lines = [button === 'select'
                ? _('Short press: %s').replace('%s', actionTitle(map[button]))
                : actionTitle(map[button])];
            if (!ACTIONS[map[button]].login)
                lines.push(notOnLogin());
            // "Short", because an action that lasts, such as a drag, starts while
            // the button is still held.
            if (button === 'lt' && settings.get_boolean('zoom')) {
                lines.push(map.lt === 'none'
                    ? _('Also used for zoom')
                    : _('Also used for zoom. A short press works when you let go, and not after a zoom.'));
            }
            row.subtitle = lines.join('\n');

            reset.visible = map[button] !== DEFAULTS[button];
            const text = _('Reset %s to: %s')
                .replace('%s', names[button]).replace('%s', actionTitle(DEFAULTS[button]));
            reset.tooltip_text = text;
            reset.update_property([Gtk.AccessibleProperty.LABEL], [text]);
        }
        resetAll.sensitive = Object.keys(DEFAULTS).some(b => map[b] !== DEFAULTS[b]);

        // Without these two, a password cannot be typed and sent with the
        // on-screen keyboard or the lock screen's own button.
        const used = Object.values(map);
        const lost = ['click', 'enter'].filter(action => !used.includes(action)).map(actionTitle);
        warning.visible = lost.length > 0;
        warningRow.title = _('No button is set to: %s').replace('%s', lost.join(', '));
        warningRow.subtitle = _('You might not be able to unlock the screen with only the controller.');

        swapRow.title = ctx.names.byPlace
            ? _('Swap the bottom and right buttons')
            : _('Swap %s and %s').replace('%s', names.south).replace('%s', names.east);
        swapRow.subtitle = _('Each one gets what the other one does now');
    };

    const refreshNames = () => {
        roundGroup.description = !ctx.names.byPlace ? '' : _('Named by where they sit. On Xbox, the bottom button is A and the right one is B. On PlayStation: Cross and Circle. On Nintendo: B and A.');
        const {select, guide} = ctx.names.long;
        holdRow.title = _('Hold %s').replace('%s', select);
        pauseRow.title = _('Hold %s and %s together')
            .replace('%s', select).replace('%s', ctx.names.byPlace ? _('the middle button') : guide);
        refresh();
    };
    ctx.onPads(refreshNames);
    ctx.onSetting('button-map', refresh);
    ctx.onSetting('zoom', refresh);
    ctx.onSetting('select-hold-app', () => {
        const name = appName(settings.get_string('select-hold-app'));
        holdRow.subtitle = name === null
            ? _('Does nothing. You can choose an app on the page “More”.')
            : _('Starts %s').replace('%s', name);
    });

    return page;
}

// A page inside the window with every action. Choosing one goes back.
function openChoice(ctx, button) {
    const {settings, window} = ctx;
    const now = readMap(settings)[button];
    const content = new Adw.PreferencesPage({name: 'choice'});
    let current = null;
    let radio = null;

    for (const {title, actions} of actionGroups()) {
        const group = new Adw.PreferencesGroup({title});
        for (const [action, [name, help]] of Object.entries(actions)) {
            const lines = [help, ACTIONS[action].login ? '' : notOnLogin()];
            const row = new Adw.ActionRow({
                title: name,
                subtitle: lines.filter(line => line).join('\n'),
                use_markup: false,
                activatable: true,
                name: `action-${action}`,
            });
            // Shows the choice; the whole row takes the click, so that choosing
            // what is already chosen goes back too.
            const check = new Gtk.CheckButton({
                active: action === now,
                group: radio,
                can_focus: false,
                can_target: false,
                valign: Gtk.Align.CENTER,
            });
            radio ??= check;
            row.add_prefix(check);
            row.connect('activated', () => {
                writeMap(settings, {...readMap(settings), [button]: action});
                window.pop_subpage();
            });
            if (action === now)
                current = row;
            group.add(row);
        }
        content.add(group);
    }

    const view = new Adw.ToolbarView({content});
    view.add_top_bar(new Adw.HeaderBar());
    const page = new Adw.NavigationPage({
        title: ctx.names.long[button],
        child: view,
    });
    page.connect('shown', () => current?.grab_focus());
    window.push_subpage(page);
}
