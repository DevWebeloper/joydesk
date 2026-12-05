// SPDX-License-Identifier: GPL-2.0-or-later
//
// GNOME's own on-screen keyboard, made to work with a game controller.
//
// GNOME only creates its keyboard after a touch screen was used, or when the
// accessibility setting is on. There is no public way to ask for it, so this
// file answers "yes" to the two questions GNOME asks itself. The accessibility
// setting (screen-keyboard-enabled) is never written: it would outlive us.

import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';

import {InjectionManager} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as KeyboardUI from 'resource:///org/gnome/shell/ui/keyboard.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {WordSuggestions} from './suggestions.js';

// Time an app gets to move the focus after a click.
const APP_FOCUS_MS = 250;
// Longer than GNOME's hide animation (150 ms), so it is not cut short.
const HIDE_MS = 250;

// GNOME's keyboard takes a third of the screen's height and about half its width, which
// is made for fingers. "Large keys" makes it a quarter higher, and the keys this much
// wider than high, as on a phone that is held sideways. That nearly fills a 16:10 screen.
const LARGE_HEIGHT = 1.25;
const LARGE_WIDTH = 1.35;

// The keys for a number row above this row of letters, in the form of GNOME's
// layout files, or null when no number row belongs there. Always the digits
// 1 to 0, also on an Arabic keyboard: passwords need them.
function numberRow(letters) {
    const firstOf = key => key.strings?.[0];
    if (letters.length < 10 || letters.some(key => /^[0-9]$/.test(firstOf(key))))
        return null;

    // Each digit stands above one letter. The terminal layouts start with Tab,
    // and there a real keyboard has the backtick.
    const texts = [...firstOf(letters[0]) ? '' : '`', ...'1234567890'];
    let rest = letters.reduce((sum, key) => sum + (key.width ?? 1), 0) - texts.length;
    for (const text of '-=') {
        if (rest >= 1) {
            texts.push(text);
            rest--;
        }
    }
    // GNOME empties the "strings" lists, so they are made new each time.
    const keys = texts.map(text => ({strings: [text], width: 1}));
    keys.at(-1).width += Math.max(rest, 0);
    return keys;
}

// GNOME makes the keyboard as wide as its number of rows allows. Our row (extraRows)
// does not count, or the keyboard would get narrower, and jump each time one goes to
// the page with the signs and back.
function setWidth(page, extraRows, wider) {
    const getRatio = page.getRatio;
    page.getRatio = () => {
        const [columns, rows] = getRatio.call(page);
        return [columns * wider, rows - extraRows];
    };
}

// Is the pointer the "I" that apps show over text? A click on something else can move
// the focus to a text field too: a chat program does that when another chat is chosen.
// GNOME does not tell the name of the pointer's shape, only which point of the picture
// clicks. That is the middle for the "I", and near the top for the arrow and the hand.
// True when GNOME cannot tell, so that a click on a field always works.
function pointerIsOverText() {
    const tracker = global.backend.get_cursor_tracker?.();
    const sprite = tracker?.get_sprite?.();
    if (!sprite || !tracker.get_hot)
        return true;
    const [x, y] = tracker.get_hot();
    const inTheMiddle = part => part >= 0.4 && part <= 0.6;
    return inTheMiddle(x / sprite.get_width()) && inTheMiddle(y / sprite.get_height());
}

export class ScreenKeyboard {
    // wordFolder: a Gio.File, the folder with the word lists.
    constructor(wordFolder) {
        this._active = false;      // is the controller the last thing used?
        this._auto = true;         // the "auto-keyboard" setting
        this._numberRow = true;    // the "number-row" setting
        this._largeKeys = true;    // the "large-keys" setting
        this._inShell = false;     // is the focus in a text field of the shell itself?
        this._byHand = false;      // opened with the button while auto is off
        this._hooked = false;
        this._clickId = 0;
        this._hideId = 0;
        this._warned = new Set();
        this._words = new WordSuggestions(wordFolder, text => this._warnOnce(text));
    }

    enable() {
        this._injections = new InjectionManager();
        this._words.enable();
        this._changeLayout();
        global.stage.connectObject('notify::key-focus', () => this._onKeyFocus(), this);
        this._onKeyFocus();

        const kbd = Main.keyboard;
        const proto = Object.getPrototypeOf(kbd);
        const missing = [
            [kbd._seat?.get_touch_mode, '_seat'],
            [proto._lastDeviceIsTouchscreen, '_lastDeviceIsTouchscreen'],
            [proto._syncEnabled, '_syncEnabled'],
        ].filter(([fn]) => typeof fn !== 'function').map(([, name]) => name);

        if (missing.length > 0) {
            this._warnOnce(`this GNOME version has no Main.keyboard ${missing.join(', ')}. ` +
                'The controller cannot open the on-screen keyboard; everything else works.');
            return;
        }

        const seat = kbd._seat;
        this._realSeat = seat;
        this._seat = {get_touch_mode: () => this._wanted || seat.get_touch_mode()};
        kbd._seat = this._seat;

        const wanted = () => this._wanted;
        this._injections.overrideMethod(proto, '_lastDeviceIsTouchscreen', original =>
            function () {
                return wanted() || original.call(this);
            });

        kbd.connectObject('visibility-changed', () => this._onVisibility(), this);
        this._hooked = true;
    }

    disable() {
        this._cancelTimers();
        this._active = false;
        this._byHand = false;
        global.stage.disconnectObject(this);
        this._injections.clear();
        this._injections = null;

        if (this._hooked) {
            Main.keyboard.disconnectObject(this);
            // Someone else may have wrapped ours. Ours just passes on from now on.
            if (Main.keyboard._seat === this._seat)
                Main.keyboard._seat = this._realSeat;
            this._seat = null;
            this._realSeat = null;
            this._sync();
            this._hooked = false;
        }
        // Still there when a touch screen or the accessibility setting wants it.
        this._words.disable();
        this._rebuild();
    }

    get active() {
        return this._active;
    }

    // True: the controller is in use. False: a real mouse or keyboard is.
    setActive(active) {
        if (active === this._active)
            return;
        this._active = active;
        if (!active)
            this._byHand = false;
        this._sync();
        if (active && this._auto && global.stage.key_focus instanceof Clutter.Text)
            this._open();
    }

    set auto(auto) {
        if (auto === this._auto)
            return;
        this._auto = auto;
        this._sync();
    }

    set numberRow(on) {
        if (on === this._numberRow)
            return;
        this._numberRow = on;
        this._rebuild();
    }

    set largeKeys(on) {
        if (on === this._largeKeys)
            return;
        this._largeKeys = on;
        this._rebuild();
    }

    set wordSuggestions(on) {
        if (on === this._words.on)
            return;
        this._words.on = on;
        this._rebuild();
    }

    // wasOpen is asked by the caller before setActive(), which may open it.
    toggle(wasOpen) {
        if (wasOpen) {
            Main.keyboard.close();
            return;
        }
        // With auto off GNOME has no keyboard to open, so have one made for
        // just this time. _onVisibility() gives it back.
        if (!this._auto) {
            this._cancelTimers();
            this._byHand = true;
            this._sync();
        }
        this._open();
    }

    // Apps ask for the keyboard only after a touch, never after a click. GNOME
    // still knows when an app's text field has the focus, so look after a click.
    // A click on the keyboard itself is skipped, or its "hide" key would reopen it.
    // Text fields of the shell itself count without a look at the pointer: they are
    // on the lock and login screen, where there is no other way to type.
    openForApp() {
        if (!this._auto)
            return;
        const [x, y] = global.get_pointer();
        const actor = global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, x, y);
        if (actor && Main.layoutManager.keyboardBox.contains(actor))
            return;
        // Now, not later: the app may move things under the pointer.
        const overText = pointerIsOverText();
        if (this._clickId)
            GLib.source_remove(this._clickId);
        this._clickId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, APP_FOCUS_MS, () => {
            this._clickId = 0;
            if (this._active && this._auto && Main.inputMethod.currentFocus &&
                (overText || global.stage.key_focus instanceof Clutter.Text))
                this._open();
            return GLib.SOURCE_REMOVE;
        });
    }

    // GNOME builds its keyboard row by row from a layout file. Before the first
    // row of letters, have it build one more. The size is changed here too.
    _changeLayout() {
        const proto = KeyboardUI.Keyboard?.prototype;
        const without = 'this GNOME version builds its on-screen keyboard in another ' +
            'way. It stays without the number row and the large keys; everything else works.';
        if (!proto?._addRowKeys || !proto._updateKeys || !proto._relayout ||
            !proto._animateShow) {
            this._warnOnce(without);
            return;
        }

        const wantsNumbers = () => this._numberRow;
        const wider = () => this._largeKeys ? LARGE_WIDTH : 1;
        const higher = () => this._largeKeys && this._mayGrow ? LARGE_HEIGHT : 1;
        const reserveRow = keyboard => this._words.reserveRow(keyboard, this._mayGrow);
        const warn = () => this._warnOnce(without);
        this._injections.overrideMethod(proto, '_addRowKeys', original =>
            function (keys, page, ...args) {
                if (!page.appendRow || !page.getRatio || !page.mode || !page._nRows) {
                    warn();
                } else if (page._nRows === 1) {
                    // "locked" are the pages with numbers and signs.
                    const digits = wantsNumbers() && page.mode !== 'locked'
                        ? numberRow(keys) : null;
                    if (digits) {
                        original.call(this, digits, page, ...args);
                        page.appendRow();
                    }
                    setWidth(page, digits ? 1 : 0, wider());
                }
                original.call(this, keys, page, ...args);
            });

        // One more row may not fit on a small screen, like 1366x768. GNOME 48 does
        // not look at that, and the others take the last height for the smallest
        // one possible, so after a PIN field the space bar would be cut off.
        this._injections.overrideMethod(proto, '_relayout', original =>
            function () {
                reserveRow(this);
                this.height = -1;
                const [needed] = this.get_preferred_height(-1);
                original.call(this);
                const monitor = Main.layoutManager.keyboardMonitor;
                if (!monitor)
                    return;
                // Half the screen at most, as GNOME does: what one types in must show.
                this.height = Math.max(needed,
                    Math.min(this.height * higher(), monitor.height / 2));
            });
        this._injections.overrideMethod(proto, '_updateKeys', original =>
            function () {
                original.call(this);
                this._relayout();
            });
        // GNOME measures just before it shows the keyboard. A new one has no theme
        // until then, and comes out too low. So show it first and measure again.
        this._injections.overrideMethod(proto, '_animateShow', original =>
            function () {
                Main.layoutManager.keyboardBox.show();
                this._relayout();
                original.call(this);
            });

        this._rebuild();
    }

    // GNOME moves the window of an app up when the keyboard would cover its text field.
    // It never moves its own fields: the login and lock screen and the windows that ask
    // for a password. A higher keyboard would cover those, or the message below them.
    get _mayGrow() {
        return !this._inShell && !Main.sessionMode.isLocked && !Main.sessionMode.isGreeter;
    }

    _onKeyFocus() {
        const focus = global.stage.key_focus;
        const inShell = focus instanceof Clutter.Text;
        // With an app in use nothing in the shell has the focus. Anything else, like a
        // button next to the text field, changes nothing.
        if (inShell === this._inShell || (focus && !inShell))
            return;
        this._inShell = inShell;
        if (Main.keyboard.visible)
            Main.keyboard.keyboardActor?._relayout?.();
    }

    // Only when GNOME has a keyboard already, which is seldom.
    _rebuild() {
        const keyboard = Main.keyboard.keyboardActor;
        if (!keyboard?._updateKeys || !keyboard._relayout)
            return;
        keyboard._updateKeys();
        keyboard.height = -1;
        keyboard._relayout();
    }

    // Some of this is asked for every row of keys.
    _warnOnce(text) {
        if (!this._warned.has(text))
            console.warn(`Joydesk: ${text}`);
        this._warned.add(text);
    }

    get _wanted() {
        return (this._active && this._auto) || this._byHand;
    }

    _open() {
        Main.keyboard.open(Main.layoutManager.focusIndex);
    }

    // As long as GNOME has a keyboard it opens it for every text field. With
    // auto off that must not happen, so drop it once it is hidden again. Later,
    // not now: GNOME still uses the keyboard after it sends this signal.
    _onVisibility() {
        if (!this._byHand || Main.keyboard.visible || this._hideId)
            return;
        this._hideId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, HIDE_MS, () => {
            this._hideId = 0;
            if (!Main.keyboard.visible) {
                this._byHand = false;
                this._sync();
            }
            return GLib.SOURCE_REMOVE;
        });
    }

    // Let GNOME make or destroy its keyboard. When it destroys one that is on
    // screen (a controller user touches the mouse) it forgets two things, on
    // GNOME 48 to 51: a timer that still wants to open or close it, and that it
    // asked Mutter not to show full-screen windows directly. The second one
    // would stay until logout and make games slower, so undo both here.
    _sync() {
        if (!this._hooked)
            return;
        const old = Main.keyboard.keyboardActor;
        const shown = old && (old.visible || old.get_transition('opacity') !== null);
        Main.keyboard._syncEnabled();
        if (!old || Main.keyboard.keyboardActor)
            return;
        old._clearKeyboardRestTimer?.();
        if (shown)
            global.compositor.enable_unredirect();
    }

    _cancelTimers() {
        for (const id of [this._clickId, this._hideId]) {
            if (id)
                GLib.source_remove(id);
        }
        this._clickId = 0;
        this._hideId = 0;
    }
}
