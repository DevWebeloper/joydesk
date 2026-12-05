// SPDX-License-Identifier: GPL-2.0-or-later
//
// The only place in the settings window that touches pad-client.js. The pages
// know `state`, `missing` and `list`, and nothing about how they are found.

import GLib from 'gi://GLib';

import {PadClient} from '../pad-client.js';

// The client says nothing when there is no controller. It needs a fraction of
// a second to find one, so wait a little before we say that there is none.
const LOOK_MS = 1000;

export class Reader {
    /**
     * @param {object} input - onButton, onStick and onTrigger of pad-client.js
     * @param {Function} onChanged - `state`, `missing` or `list` is different now
     */
    constructor(input, onChanged) {
        this.state = 'loading';   // then 'ready', or 'missing'
        this.missing = '';        // 'libmanette' or 'gjs'
        this._onChanged = onChanged;
        this._waitId = 0;
        this._client = this.createClient({
            ...input,
            onListChanged: () => this._set('ready'),
            onMissing: what => this._set('missing', what),
        });
    }

    get list() {
        return this._client.list;
    }

    // Call it again to look again.
    look() {
        this._stopWaiting();
        this._waitId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, LOOK_MS, () => {
            this._waitId = 0;
            this._set('ready');
            return GLib.SOURCE_REMOVE;
        });
        this._client.open();
    }

    stop() {
        this._stopWaiting();
        this._client.close();
    }

    // On its own so that the tests can hand in controllers that are not there.
    createClient(callbacks) {
        return new PadClient(callbacks);
    }

    _set(state, missing = '') {
        this._stopWaiting();
        this.state = state;
        this.missing = missing;
        this._onChanged();
    }

    _stopWaiting() {
        if (this._waitId)
            GLib.source_remove(this._waitId);
        this._waitId = 0;
    }
}
