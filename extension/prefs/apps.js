// SPDX-License-Identifier: GPL-2.0-or-later
//
// Finding and choosing the app that holding Select starts.

import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk';

import {gettext as _} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

/**
 * Gio.AppInfo is used on purpose: it is the same on GNOME 48 to 51, unlike
 * Gio.DesktopAppInfo and GioUnix.
 *
 * @param {string} id - a .desktop id
 * @returns {string|null} the app's name; null when none is set or it is gone
 */
export function appName(id) {
    if (!id)
        return null;
    return Gio.AppInfo.get_all().find(app => app.get_id() === id)?.get_display_name() ?? null;
}

/**
 * A page inside the window: a search box and the list of apps.
 * Gtk.AppChooserDialog is deprecated, so this is a small list of our own.
 *
 * @param {Adw.PreferencesWindow} window - where to show it
 * @param {Function} onChosen - called with the .desktop id
 */
export function openAppPicker(window, onChosen) {
    const list = new Gtk.ListBox({
        selection_mode: Gtk.SelectionMode.NONE,
        css_classes: ['boxed-list'],
        valign: Gtk.Align.START,
        name: 'app-picker-list',
    });
    list.set_placeholder(new Gtk.Label({
        label: _('No app found'), margin_top: 18, margin_bottom: 18,
    }));

    const apps = Gio.AppInfo.get_all()
        .filter(app => app.should_show())
        .sort((a, b) => a.get_display_name().localeCompare(b.get_display_name()));
    for (const app of apps) {
        const row = new Adw.ActionRow({
            title: app.get_display_name(),
            use_markup: false,
            activatable: true,
            name: `app-${app.get_id()}`,
        });
        const icon = new Gtk.Image({
            pixel_size: 32, accessible_role: Gtk.AccessibleRole.PRESENTATION,
        });
        if (app.get_icon())
            icon.gicon = app.get_icon();
        else
            icon.icon_name = 'application-x-executable-symbolic';
        row.add_prefix(icon);
        row._appId = app.get_id();
        row._search = app.get_display_name().toLowerCase();
        list.append(row);
    }

    const entry = new Gtk.SearchEntry({
        placeholder_text: _('Search apps'),
        hexpand: true,
        name: 'app-picker-search',
    });
    entry.connect('search-changed', () => list.invalidate_filter());
    list.set_filter_func(row => row._search.includes(entry.text.trim().toLowerCase()));
    list.connect('row-activated', (_list, row) => {
        onChosen(row._appId);
        window.pop_subpage();
    });

    const margins = {margin_start: 12, margin_end: 12};
    const searchBar = new Adw.Clamp({
        maximum_size: 560, child: entry, margin_top: 6, margin_bottom: 6, ...margins,
    });
    const clamp = new Adw.Clamp({
        maximum_size: 560, child: list, margin_top: 12, margin_bottom: 24, ...margins,
    });
    const view = new Adw.ToolbarView({
        content: new Gtk.ScrolledWindow({
            child: clamp, vexpand: true, hscrollbar_policy: Gtk.PolicyType.NEVER,
        }),
    });
    view.add_top_bar(new Adw.HeaderBar());
    view.add_top_bar(searchBar);

    const page = new Adw.NavigationPage({title: _('Choose an app'), child: view});
    page.connect('shown', () => entry.grab_focus());
    window.push_subpage(page);
}
