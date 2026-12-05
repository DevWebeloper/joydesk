// SPDX-License-Identifier: GPL-2.0-or-later
//
// The settings window. Its pages are in prefs/:
//   Controllers: what is connected, and a live view to try it
//   Buttons:     what each button does
//   Movement:    speeds and sticks
//   More:        everything else
//
// Only parts of libadwaita 1.7 or older are used (GNOME 48). The widgets get a
// `name` so that the tests can find them.

import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

import {buttonsPage} from './prefs/buttons.js';
import {controllersPage} from './prefs/controllers.js';
import {buttonNames} from './prefs/names.js';
import {Reader} from './prefs/reader.js';
import {morePage, movementPage} from './prefs/settings.js';
import {addStyle} from './prefs/testview.js';

export default class JoydeskPrefs extends ExtensionPreferences {
    async fillPreferencesWindow(window) {
        const settings = this.getSettings();
        const handlers = [];
        const padListeners = [];

        // What the pages share. onPads and onSetting call back once right away,
        // so a page has one function that fills it in and keeps it up to date.
        const ctx = {
            window,
            settings,
            state: 'loading',   // Reader.state
            missing: '',        // Reader.missing
            list: [],           // Reader.list
            names: buttonNames([]),
            input: null,        // set by the Controllers page: gets presses and sticks
            onPads: listener => {
                padListeners.push(listener);
                listener();
            },
            onSetting: (key, listener) => {
                handlers.push(settings.connect(`changed::${key}`, listener));
                listener();
            },
            rescan: () => reader.look(),
        };

        window.set_default_size(640, 800);
        for (const page of [controllersPage, buttonsPage, movementPage, morePage])
            window.add(page(ctx));
        const removeStyle = addStyle();

        const reader = new Reader(ctx.input, () => {
            ctx.state = reader.state;
            ctx.missing = reader.missing;
            ctx.list = reader.list;
            ctx.names = buttonNames(ctx.list);
            padListeners.forEach(listener => listener());
        });

        let closed = false;
        window.connect('close-request', () => {
            if (!closed) {
                closed = true;
                reader.stop();
                handlers.forEach(id => settings.disconnect(id));
                removeStyle();
            }
            return false;
        });

        reader.look();
    }
}
