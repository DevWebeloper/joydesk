// SPDX-License-Identifier: GPL-2.0-or-later
//
// Words to choose from, in the row that GNOME keeps free for them above the keys.
//
// The words come from the lists in words/. Nothing is learned, kept or sent. The
// only text that is looked at is what the app itself tells GNOME about the place
// where one types, and only while the keyboard is on screen. There are no words
// where a secret may be typed: see _mayLook().

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import * as InputSources from 'resource:///org/gnome/shell/ui/status/keyboard.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

const SHOWN = 3;
const ROW_CLASS = 'joydesk-words';

// Which list belongs to a keyboard layout. An English list would only be in the way
// of somebody who writes French, so the other layouts get no words.
const LISTS = {
    en: ['us', 'gb', 'au', 'nz', 'za', 'ca+eng', 'in+eng', 'ie'],
    ar: ['ara', 'eg', 'iq', 'ma', 'sy', 'dz'],
};

// What is compared: capitals, apostrophes and the signs on an alef do not count, so
// "dont" finds "don't" and a bare alef finds each of them.
function fold(text) {
    return text.toLowerCase()
        .replace(/['’]/g, '')
        .replace(/[آأإٱ]/g, 'ا')
        .replace(/ى/g, 'ي')
        .replace(/ة/g, 'ه');
}

// The part of a word that stands before the cursor. Empty in the middle of a word,
// and in things like addresses and file names, which are no words of a language.
function partBefore(before, after) {
    if (/^[\p{L}\p{M}\p{N}_]/u.test(after))
        return '';
    const part = before.match(/(?<![\p{L}\p{M}'’])\p{L}[\p{L}\p{M}'’]*$/u)?.[0] ?? '';
    const sign = before.slice(0, before.length - part.length).slice(-1);
    return /[\p{N}@/\\_.#~$=-]/u.test(sign) ? '' : part;
}

// A word from the list, with the capitals of the part that was typed.
function withCapitalsOf(part, word) {
    if (part.length > 1 && part === part.toUpperCase() && part !== part.toLowerCase())
        return word.toUpperCase();
    return part[0] === part[0].toLowerCase() ? word : word[0].toUpperCase() + word.slice(1);
}

export class WordSuggestions {
    // folder: a Gio.File. warnOnce: to tell that this GNOME version cannot do it.
    constructor(folder, warnOnce) {
        this._folder = folder;
        this._warnOnce = warnOnce;
        this._on = true;        // the "word-suggestions" setting
        this._usable = false;
        this._lists = new Map();
        this._shown = null;     // the buttons in the row that are ours
        this._idleId = 0;
    }

    enable() {
        if (!Main.keyboard.addSuggestion || !Main.keyboard.resetSuggestions ||
            !Main.inputMethod.getSurroundingText) {
            this._warnOnce('this GNOME version has no row for words on its on-screen ' +
                'keyboard. There are no word suggestions; everything else works.');
            return;
        }
        this._usable = true;
        this._cancellable = new Gio.Cancellable();

        const later = () => this._updateLater();
        // An app that tells nothing about its text sends only the place of the cursor.
        Main.inputMethod.connectObject(
            'surrounding-text-set', later,
            'cursor-location-changed', later,
            'notify::content-purpose', later,
            'notify::content-hints', later, this);
        Main.keyboard.connectObject('visibility-changed', later, this);
        Main.sessionMode.connectObject('updated', later, this);
        global.display.connectObject('notify::focus-window', later, this);
        global.stage.connectObject('notify::key-focus', later, this);
        InputSources.getInputSourceManager()
            .connectObject('current-source-changed', later, this);
    }

    disable() {
        if (!this._usable)
            return;
        this._usable = false;
        this._cancellable.cancel();
        this._cancellable = null;
        for (const object of [Main.inputMethod, Main.keyboard, Main.sessionMode,
            global.display, global.stage, InputSources.getInputSourceManager()])
            object.disconnectObject(this);
        if (this._idleId)
            GLib.source_remove(this._idleId);
        this._idleId = 0;
        this._show([], '');
        this._lists.clear();
        this.reserveRow(Main.keyboard.keyboardActor, false);
    }

    get on() {
        return this._on;
    }

    set on(on) {
        this._on = on;
        this._updateLater();
    }

    // Keeps the row as high as its buttons, also while it is empty, or the keys would
    // move down and up again under the pointer. mayGrow: is there room for that?
    reserveRow(keyboard, mayGrow) {
        const row = keyboard?._suggestions;
        if (mayGrow && this._usable && this._listName())
            row?.add_style_class_name(ROW_CLASS);
        else
            row?.remove_style_class_name(ROW_CLASS);
    }

    // The name of the list for the current layout, or null when there are no words
    // now at all. On the lock and login screen the lists are not even read.
    _listName() {
        if (!this._on || Main.sessionMode.isLocked || Main.sessionMode.isGreeter)
            return null;
        // With an input method (Chinese, or the Typing Booster) the row is in use.
        const source = InputSources.getInputSourceManager().currentSource;
        if (source?.type !== InputSources.INPUT_SOURCE_TYPE_XKB ||
            Main.keyboard.keyboardActor?._keyboardController?._oskCompletionEnabled)
            return null;
        const layout = source.id;
        const belongs = id => id.includes('+') ? id === layout : id === layout.split('+')[0];
        return Object.keys(LISTS).find(name => LISTS[name].some(belongs)) ?? null;
    }

    // Only in an ordinary text field of an app. Not in fields for passwords, PINs,
    // addresses and numbers, not in terminals, and not in fields of the shell itself,
    // because some of those ask for a password.
    _mayLook() {
        const {NORMAL, ALPHA} = Clutter.InputContentPurpose;
        const {HIDDEN_TEXT, SENSITIVE_DATA} = Clutter.InputContentHintFlags;
        const im = Main.inputMethod;
        return Main.keyboard.visible && im.currentFocus &&
            !(global.stage.key_focus instanceof Clutter.Text) &&
            [NORMAL, ALPHA].includes(im.content_purpose) &&
            (im.content_hints & (HIDDEN_TEXT | SENSITIVE_DATA)) === 0;
    }

    // Later: an app tells the text, the kind of field and the cursor one by one.
    _updateLater() {
        if (!this._usable || this._idleId)
            return;
        this._idleId = GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
            this._idleId = 0;
            const part = this._part();
            this._show(this._find(part), part);
            return GLib.SOURCE_REMOVE;
        });
    }

    _part() {
        if (!this._listName() || !this._mayLook())
            return '';
        const [text, cursor, anchor] = Main.inputMethod.getSurroundingText();
        if (!text || cursor !== anchor)
            return '';
        // The cursor counts whole characters, and an emoji is two in JavaScript.
        const characters = Array.from(text);
        return partBefore(characters.slice(0, cursor).join(''),
            characters.slice(cursor).join(''));
    }

    _find(part) {
        const list = part ? this._list(this._listName()) : null;
        const start = fold(part);
        const found = [];
        if (!list || !start)
            return found;
        // The words that are used most come first in the list.
        for (let i = 0; i < list.folded.length && found.length < SHOWN; i++) {
            if (!list.folded[i].startsWith(start))
                continue;
            const word = withCapitalsOf(part, list.words[i]);
            if (word !== part && !found.includes(word))
                found.push(word);
        }
        return found;
    }

    // Reads a list the first time it is needed. Until it is there, there are no words.
    _list(name) {
        if (!this._lists.has(name)) {
            this._lists.set(name, null);
            const file = this._folder.get_child(`${name}.txt`);
            file.load_contents_async(this._cancellable, (_file, result) => {
                try {
                    const [, bytes] = file.load_contents_finish(result);
                    const words = new TextDecoder().decode(bytes).split('\n')
                        .filter(line => line && !line.startsWith('#'));
                    this._lists.set(name, {words, folded: words.map(fold)});
                    this._updateLater();
                } catch (e) {
                    if (!e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                        this._warnOnce(`could not read the word list ${file.get_path()}: ${e}`);
                }
            });
        }
        return this._lists.get(name);
    }

    _show(words, part) {
        const row = Main.keyboard.keyboardActor?._suggestions;
        const now = row?.get_children().map(button => button.label) ?? [];
        // GNOME empties the row at times, and the same buttons must not be replaced
        // between the press and the release of a click.
        if (this._shown && words.length > 0 && words.join('\n') === now.join('\n') &&
            part === this._shown)
            return;
        // Empty the row only when the words in it are ours.
        if (this._shown || words.length > 0)
            Main.keyboard.resetSuggestions();
        for (const word of words)
            Main.keyboard.addSuggestion(word, () => this._choose(word, part));
        this._shown = words.length > 0 ? part : null;
    }

    _choose(word, part) {
        // Something may have changed just before the click.
        if (this._part() !== part) {
            this._updateLater();
            return;
        }
        const im = Main.inputMethod;
        const [text, cursor] = im.getSurroundingText();
        const space = /^\s/.test(Array.from(text).slice(cursor).join('')) ? '' : ' ';
        if (word.startsWith(part)) {
            im.commit(word.slice(part.length) + space);
        } else {
            const length = Array.from(part).length;
            im.delete_surrounding(-length, length);
            im.commit(word + space);
        }
    }
}
