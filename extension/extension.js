// SPDX-License-Identifier: GPL-2.0-or-later
//
// Joydesk: a game controller drives the pointer, a few keys and the
// on-screen keyboard, in the GNOME desktop, lock screen and GDM login screen.
//
// The pad is only read, never grabbed, so games keep getting every press. It is
// read by a helper process (pad-client.js): the library for it can hang, and here
// that would freeze the desktop. So Manette and pads.js are not imported here.
// All input is made inside gnome-shell: no /dev/uinput device, no root process.

import Clutter from 'gi://Clutter';
import GioUnix from 'gi://GioUnix';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';

import {Extension, gettext as _} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as LoginManager from 'resource:///org/gnome/shell/misc/loginManager.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as MessageTray from 'resource:///org/gnome/shell/ui/messageTray.js';

import {ACTIONS, actionFor} from './actions.js';
import {ScreenKeyboard} from './keyboard.js';
import {PadClient} from './pad-client.js';

const TICK_MS = 10;
const SELECT_HOLD_MS = 1500;
// How long Start waits for Select, and LT for a zoom, before it holds a mouse
// button or a key down.
const START_WAIT_MS = 200;
// A longer press of the middle button is for the controller: most go off.
const GUIDE_MS = 600;
const REPEAT_DELAY_MS = 400;
const REPEAT_MS = 90;
// One zoom step is a big change, so these come slower than the keys above.
const ZOOM_REPEAT_MS = 250;
// How far the stick must go to zoom. More than the dead zone: a thumb that only
// rests on the stick must not change the size of the page.
const ZOOM_PUSH = 0.5;
const SLOW = 1 / 3;
// A pad's file can appear before this session is allowed to open it, and
// libmanette never retries, so look again a little later.
const RESCAN_S = [2, 10];

// Actions that are one mouse button, down as long as the pad's button is.
const MOUSE = {
    'click': Clutter.BUTTON_PRIMARY,
    'right-click': Clutter.BUTTON_SECONDARY,
    'middle-click': Clutter.BUTTON_MIDDLE,
};
// Actions that are one key, pressed again and again while held.
const REPEATED_KEYS = {
    'up': Clutter.KEY_Up,
    'down': Clutter.KEY_Down,
    'left': Clutter.KEY_Left,
    'right': Clutter.KEY_Right,
    'backspace': Clutter.KEY_BackSpace,
};
// Actions that are one key, pressed once. The last four are the keys of a
// multimedia keyboard, so GNOME does the same as for those: its own volume
// steps, its on-screen display and its choice of music player.
const KEYS = {
    'escape': Clutter.KEY_Escape,
    'tab': Clutter.KEY_Tab,
    'space': Clutter.KEY_space,
    'volume-up': Clutter.KEY_AudioRaiseVolume,
    'volume-down': Clutter.KEY_AudioLowerVolume,
    'mute': Clutter.KEY_AudioMute,
    'play-pause': Clutter.KEY_AudioPlay,
};

// The package with libmanette's GObject introspection file, by the ID and
// ID_LIKE words of /etc/os-release.
const MANETTE_PACKAGE = {
    debian: 'gir1.2-manette-0.2',
    ubuntu: 'gir1.2-manette-0.2',
    fedora: 'libmanette',
    arch: 'libmanette',
    opensuse: 'typelib-1_0-Manette-0_2-0',
    suse: 'typelib-1_0-Manette-0_2-0',
};

function manettePackage() {
    const words = `${GLib.get_os_info('ID') ?? ''} ${GLib.get_os_info('ID_LIKE') ?? ''}`;
    const known = words.split(/\s+/).find(word => Object.hasOwn(MANETTE_PACKAGE, word));
    return known ? MANETTE_PACKAGE[known] : 'libmanette (GObject introspection)';
}

// GNOME 48 gives a USB id as the text "045e", GNOME 49 and later as a number.
function usbId(id) {
    return typeof id === 'number' ? id.toString(16).padStart(4, '0') : id;
}

// Steam and gamescope windows are games even when they are not full screen.
const isGame = win => win.fullscreen ||
    /^(steam_app_|gamescope)/i.test(win.get_wm_class() ?? '');

export default class Joydesk extends Extension {
    enable() {
        this._sessionActive = false;   // no input until logind says "active"
        this._override = null;         // true: paused, false: on, with Select + Guide
        this._left = null;             // the game that was put away, see _leaveGame()
        this._sources = new Set();
        this._held = new Map();
        this._down = new Set();        // which of Select and Start are down
        this._guideDown = false;       // Guide, for the pause with Select
        this._missing = null;          // name of the package that is not there
        this._guideSince = 0;          // when the middle button went down
        this._slow = 0;                // buttons that hold "slow-pointer"
        this._reset();

        const seat = global.stage.context.get_backend().get_default_seat();
        this._pointer = seat.create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
        this._keys = seat.create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);

        this._keyboard = new ScreenKeyboard(this.dir.get_child('words'));
        this._settings = this.getSettings();
        this._settings.connectObject('changed', () => this._readSettings(), this);
        this._readSettings();
        this._keyboard.enable();

        global.backend.connectObject('last-device-changed',
            (_backend, device) => this._onLastDevice(device), this);
        global.display.connectObject(
            'notify::focus-window', () => {
                // A pause lasts until the user ends it: a game may open its
                // window later. "On in full screen" is for that window only.
                if (this._override === false)
                    this._override = null;
                this._releaseIfPaused();
            },
            'in-fullscreen-changed', () => this._releaseIfPaused(), this);
        Main.sessionMode.connectObject('updated', () => {
            this._releaseAll();
            // Nor may a pause from before the lock come back after it.
            if (this._onLoginScreen())
                this._override = null;
            this._setAutoKeyboard();
            this._tellMissing();
        }, this);

        // Starts nothing yet: that waits for _setSessionActive().
        this._pads = new PadClient({
            onButton: (name, pressed) => this._onButton(name, pressed),
            onStick: (which, x, y) => this._onStick(which, x, y),
            // The releases that follow find nothing held, so what Start, Select
            // and LT do when they go up is not done. (When the kernel itself lets
            // go of the buttons first, that looks like the user and is done.)
            onRemoved: () => {
                this._down.clear();
                this._guideDown = false;
                this._guideSince = 0;
                this._releaseAll();
            },
            onMissing: what => {
                this._missing = what === 'gjs' ? 'gjs' : manettePackage();
                this._tellMissing();
            },
        });

        // disable() can come before the async part is done, and enable() again
        // after it. Each run has its own mark, and an old run stops by itself.
        this._run = {};
        this._start(this._run).catch(e =>
            console.error(`Joydesk: could not start: ${e}\n${e.stack}`));
    }

    disable() {
        // "unlock-dialog" is in metadata.json because the lock screen is one of
        // the places this extension is for: somebody who uses only a controller
        // must be able to move the pointer, open the on-screen keyboard and
        // unlock there. It never reads what is typed there, it only checks
        // whether the password field is empty. The word suggestions stay
        // connected to the input method but do nothing while locked, because
        // they have no word list there. It starts no app while locked.
        this._run = null;

        this._settings.disconnectObject(this);
        global.backend.disconnectObject(this);
        global.display.disconnectObject(this);
        Main.sessionMode.disconnectObject(this);
        this._proxy?.disconnectObject(this);
        this._proxy = null;
        this._sessionActive = false;

        this._releaseAll();
        this._pads.close();
        this._pads = null;
        for (const id of this._sources)
            GLib.source_remove(id);
        this._sources = null;

        this._keyboard.disable();
        this._keyboard = null;
        this._notice?.destroy();
        this._notice = null;
        this._missing = null;
        this._left = null;

        this._pointer = null;
        this._keys = null;
        this._held = null;
        this._down = null;
        this._settings = null;
    }

    _readSettings() {
        const s = this._settings;
        this._pointerSpeed = s.get_int('pointer-speed');
        this._scrollSpeed = s.get_int('scroll-speed');
        // GSettings keeps numbers in range, but lets "not a number" through.
        const deadZone = s.get_double('dead-zone');
        this._deadZone = Number.isNaN(deadZone)
            ? s.get_default_value('dead-zone').unpack() : deadZone;
        this._swapSticks = s.get_boolean('swap-sticks');
        this._naturalScroll = s.get_boolean('natural-scroll');
        this._zoom = s.get_boolean('zoom');
        this._buttonMap = s.get_value('button-map').deepUnpack();
        this._pauseFullscreen = s.get_boolean('pause-fullscreen');
        this._guideLeavesGame = s.get_boolean('guide-leaves-game');
        this._selectHoldApp = s.get_string('select-hold-app').trim();
        this._setAutoKeyboard();
        this._keyboard.numberRow = s.get_boolean('number-row');
        this._keyboard.largeKeys = s.get_boolean('large-keys');
        this._keyboard.wordSuggestions = s.get_boolean('word-suggestions');
        this._releaseIfPaused();
    }

    // Always on where a password is asked: with the setting off and no button for
    // the keyboard, somebody with only a controller could not get in.
    _setAutoKeyboard() {
        this._keyboard.auto = this._onLoginScreen() || this._settings.get_boolean('auto-keyboard');
    }

    // --- start and session ----------------------------------------------------

    async _start(run) {
        // The login screen stays alive behind the desktop, and an open pad keeps
        // sending to it. So a session that is not in front must ignore the pad.
        // On a system without logind this never answers: the pad stays off.
        const proxy = await LoginManager.getLoginManager().getCurrentSessionProxy();
        if (this._run !== run)
            return;
        if (!proxy) {
            console.warn('Joydesk: no login session found, controller stays off');
            return;
        }
        this._proxy = proxy;
        proxy.connectObject('g-properties-changed', (_proxy, changed) => {
            if (changed.lookup_value('Active', null))
                this._setSessionActive(proxy.Active);
        }, this);
        this._setSessionActive(proxy.Active);
    }

    _setSessionActive(active) {
        if (active === this._sessionActive)
            return;
        this._sessionActive = active;
        if (!active) {
            this._down.clear();
            this._guideDown = false;
            this._guideSince = 0;
            this._releaseAll();
            this._pads.close();
            return;
        }
        this._missing = null;
        this._pads.open();
        for (const s of RESCAN_S) {
            this._after(s * 1000, () => {
                if (this._sessionActive && !this._missing && this._pads.size === 0)
                    this._pads.open();
            });
        }
    }

    // Said once. The two marks are not reset in disable(): GNOME also turns
    // extensions off and on again when another one is turned off.
    _tellMissing() {
        const name = this._missing;
        if (!name)
            return;
        if (!this._logged) {
            this._logged = true;
            console.warn(`Joydesk: a package is missing: ${name}`);
        }
        if (this._told || this._onLoginScreen())
            return;
        this._told = true;
        this._notice = this._notify(
            _('Joydesk needs one more package'),
            _('Install “%s”, then log out and back in.').format(name));
        this._notice.connectObject('destroy', () => {
            this._notice = null;
        }, this);
    }

    // Unlike Main.notify(), this one stays in the message list until it is read.
    _notify(title, body) {
        const source = MessageTray.getSystemSource();
        const notification = new MessageTray.Notification({source, title, body});
        source.addNotification(notification);
        return notification;
    }

    // --- when the pad must stay quiet -------------------------------------------

    _onLoginScreen() {
        return Main.sessionMode.isLocked || Main.sessionMode.isGreeter;
    }

    // GNOME sends an empty password when Enter is pressed too early, and three
    // wrong ones lock the password for ten minutes (pam_faillock defaults).
    _onEmptyLoginField() {
        const focus = global.stage.key_focus;
        return this._onLoginScreen() && focus instanceof Clutter.Text && focus.text === '';
    }

    _paused() {
        if (this._onLoginScreen())
            return false;
        if (this._override !== null)
            return this._override;
        if (!this._pauseFullscreen)
            return false;
        const win = global.display.focus_window;
        return !!win && isGame(win);
    }

    // Not always: a click that focuses a window may be starting a drag.
    _releaseIfPaused() {
        if (this._paused())
            this._releaseAll();
    }

    // --- pad input ----------------------------------------------------------------

    _onButton(name, pressed) {
        if (!this._sessionActive)
            return;

        // Select and Guide, held together, also work while paused. Not on the login
        // and lock screen: there is no pause there.
        if (name === 'guide') {
            this._guideDown = pressed;
            if (!pressed)
                this._cancelChord();
            else if (this._down.has('select') && !this._onLoginScreen()) {
                this._startChord();
                return;
            }
        }
        // It must work in a game, so also while paused.
        if (name === 'guide' && this._guideLeavesGame && !this._onLoginScreen()) {
            this._onGuide(pressed);
            return;
        }
        // With another button it is a shortcut of Steam.
        if (pressed)
            this._guideSince = 0;

        // On the login and lock screen these two are buttons like the others. Held
        // together they do nothing, and Select with Guide pauses (see _startChord).
        if (name === 'select' || name === 'start') {
            if (pressed) {
                this._down.add(name);
            } else {
                this._down.delete(name);
                if (name === 'select')
                    this._cancelChord();
            }
            if (!this._onLoginScreen()) {
                this._onSelectOrStart(name, pressed);
                return;
            }
        }
        // The release goes by what the press was: the setting or the mode may
        // have changed in between.
        if (name === 'lt' && (pressed ? this._zoom && !this._onLoginScreen() : this._lt))
            this._onZoomButton(pressed);
        else if (!pressed)
            this._release(name);
        else if (!this._paused())
            this._act(name, actionFor(this._buttonMap, name));
    }

    _onGuide(pressed) {
        const now = GLib.get_monotonic_time();
        if (pressed) {
            this._guideSince = now;
            return;
        }
        const short = this._guideSince && now - this._guideSince < GUIDE_MS * 1000;
        this._guideSince = 0;
        this._release('guide');    // the setting may have come on while it was down
        if (short && !this._leaveGame())
            this._backToGame();
    }

    // Everything full screen on that monitor goes with it: behind a game there is
    // often Steam's Big Picture, and the user wants the desktop.
    _leaveGame() {
        const win = global.display.focus_window;
        if (!win || !(isGame(win) || this._override))
            return false;
        const windows = global.workspace_manager.get_active_workspace().list_windows()
            .filter(w => w === win || (isGame(w) && !w.minimized &&
                w.get_monitor() === win.get_monitor()));
        // A game in a normal window was paused by hand. The desktop must not be.
        this._left = {win, windows, paused: this._override === true};
        this._override = null;
        this._markPadActive();
        for (const w of windows)
            w.minimize();
        return true;
    }

    _backToGame() {
        const left = this._left;
        this._left = null;
        const open = global.display.list_all_windows();
        const windows = left?.windows.filter(w => open.includes(w)) ?? [];
        if (!windows.length)
            return;
        for (const w of windows)
            w.unminimize();
        this._override = left.paused || null;
        this._releaseAll();
        // There is no input event here, so the usual "current time" can be 0.
        Main.activateWindow(windows.includes(left.win) ? left.win : windows.at(-1),
            global.display.get_current_time_roundtrip());
    }

    // What is held is remembered by the pad's button (name), not by the action:
    // button-map may change before the button goes up.
    _act(name, action) {
        if (action === 'none' || (this._onLoginScreen() && !ACTIONS[action].login))
            return;
        const keyboardWasOpen = !!Main.keyboard.visible;
        this._markPadActive();

        if (action in MOUSE) {
            this._hold(name, MOUSE[action]);
            if (action === 'click')
                this._keyboard.openForApp();
            return;
        }
        if (action in REPEATED_KEYS) {
            this._repeat(name, () => this._tap(REPEATED_KEYS[action]), REPEAT_MS);
            return;
        }
        if (action in KEYS) {
            this._tap(KEYS[action]);
            return;
        }

        switch (action) {
        case 'enter':
            if (!this._onEmptyLoginField())
                this._tap(Clutter.KEY_Return);
            break;
        case 'shift-tab':
            this._key(Clutter.KEY_Shift_L, true);
            this._tap(Clutter.KEY_Tab);
            this._key(Clutter.KEY_Shift_L, false);
            break;
        case 'keyboard':
            this._keyboard.toggle(keyboardWasOpen);
            break;
        case 'slow-pointer':
            this._press(name, () => this._slow++, () => this._slow--);
            break;
        case 'overview':
            Main.overview.toggle();
            break;
        case 'app-grid':
            this._toggleAppGrid();
            break;
        case 'workspace-left':
            this._switchWorkspace(Meta.MotionDirection.LEFT);
            break;
        case 'workspace-right':
            this._switchWorkspace(Meta.MotionDirection.RIGHT);
            break;
        case 'close-window':
            this._closeWindow();
            break;
        }
    }

    // As Super+A does it: from the desktop to the apps, and in the overview
    // between the apps and the windows.
    _toggleAppGrid() {
        if (Main.overview.visible) {
            const button = Main.overview.dash.showAppsButton;
            button.checked = !button.checked;
        } else {
            Main.overview.showApps();
        }
    }

    _switchWorkspace(direction) {
        const current = global.workspace_manager.get_active_workspace();
        const next = current.get_neighbor(direction);
        // There is no input event here, so the usual "current time" can be 0.
        if (next !== current)
            next.activate(global.display.get_current_time_roundtrip());
    }

    // Not in the overview: there nobody sees which window has the focus.
    _closeWindow() {
        const win = global.display.focus_window;
        if (win?.can_close() && !Main.overview.visible)
            win.delete(global.display.get_current_time_roundtrip());
    }

    // Select and Guide, held together, in any order, pause or resume the pad. So
    // neither does anything of its own: otherwise a pause could also open the
    // overview, or leave the game.
    _startChord() {
        this._cancelChord();
        this._cancel(this._holdId);    // not the app of "hold Select"
        this._holdId = 0;
        this._waiting = null;          // and no overview when Select goes up
        this._guideSince = 0;          // so that Guide going up is not a short press
        this._release('guide');        // in case it went down first and did something
        this._chordId = this._after(SELECT_HOLD_MS, () => this._togglePause());
    }

    _cancelChord() {
        this._cancel(this._chordId);
        this._chordId = 0;
    }

    // Select and Start held together do nothing: that is left for other tools,
    // such as a game mode switcher. Each one does its own action only when it
    // goes up and the other one did not join it, so that they do not also send
    // Enter in a chat or open the overview. Held alone, Select starts the app
    // from the settings.
    _onSelectOrStart(name, pressed) {
        this._cancel(this._holdId);
        this._holdId = 0;
        if (!pressed) {
            if (this._waiting === name)
                this._actWaiting();
            this._release(name);
            return;
        }
        if (name === 'select' && this._guideDown) {
            this._startChord();
            return;
        }
        if (this._down.size === 2) {
            this._waiting = null;
            this._release('start');
            return;
        }
        if (this._paused())
            return;
        this._waiting = name;
        if (name === 'select') {
            this._holdId = this._after(SELECT_HOLD_MS, () => {
                this._holdId = 0;
                this._waiting = null;
                if (!this._paused()) {
                    this._markPadActive();
                    this._startApp();
                }
            });
        } else if (this._isHeldAction(actionFor(this._buttonMap, name))) {
            // To drag or to repeat a key with Start it cannot wait until it is up.
            this._holdId = this._after(START_WAIT_MS, () => {
                this._holdId = 0;
                this._actWaiting();
            });
        }
    }

    _actWaiting() {
        const name = this._waiting;
        this._waiting = null;
        if (!this._paused())
            this._act(name, actionFor(this._buttonMap, name));
    }

    _isHeldAction(action) {
        return action in MOUSE || action in REPEATED_KEYS || action === 'slow-pointer';
    }

    // LT may be the start of a zoom, so its own action waits until it is up, and
    // does not come after a zoom. Not on the login and lock screen: there the
    // keys of the zoom could end up in the password.
    _onZoomButton(pressed) {
        if (!pressed) {
            this._cancel(this._ltId);
            if (this._lt === 'waiting')
                this._actLt();
            this._lt = null;
            this._ltId = 0;
            this._release('lt');
            this._setZoom(0);
        } else if (!this._paused()) {
            this._lt = 'waiting';
            // To drag or to repeat a key with LT it cannot wait until it is up.
            if (this._isHeldAction(actionFor(this._buttonMap, 'lt')))
                this._ltId = this._after(START_WAIT_MS, () => this._actLt());
        }
    }

    _actLt() {
        this._ltId = 0;
        this._lt = 'acting';
        if (!this._paused())
            this._act('lt', actionFor(this._buttonMap, 'lt'));
    }

    _togglePause() {
        this._chordId = 0;
        this._override = !this._paused();
        this._releaseAll();
        Main.notify('Joydesk',
            this._override ? _('Controller paused') : _('Controller on'));
    }

    _startApp() {
        const id = this._selectHoldApp;
        if (!id)
            return;
        try {
            // null when there is no such app
            const app = GioUnix.DesktopAppInfo.new(id);
            if (app?.launch([], global.create_app_launch_context(0, -1)))
                return;
        } catch (e) {
            console.warn(`Joydesk: ${id}: ${e.message}`);
        }
        Main.notify('Joydesk', _('Could not start “%s”').format(id));
    }

    _onStick(which, x, y) {
        this._stick[which] = {x, y};
        if (!this._tickId && this._sticksMoved() && this._sessionActive && !this._paused()) {
            this._markPadActive();
            this._tickId = this._every(TICK_MS, () => this._tick());
        }
    }

    _sticksMoved() {
        const {left, right} = this._stick;
        return [left.x, left.y, right.x, right.y].some(v => Math.abs(v) >= this._deadZone);
    }

    // Slow near the middle for small targets, fast at the edge.
    _curve(v) {
        const a = Math.abs(v);
        if (a < this._deadZone)
            return 0;
        return Math.sign(v) * Math.min(1, (a - this._deadZone) / (1 - this._deadZone)) ** 2;
    }

    _tick() {
        if (!this._sticksMoved() || !this._sessionActive || this._paused()) {
            this._tickId = 0;
            this._setZoom(0);
            this._scrollBlocked = false;
            return GLib.SOURCE_REMOVE;
        }
        const {left, right} = this._stick;
        const [move, scroll] = this._swapSticks ? [right, left] : [left, right];
        const dt = TICK_MS / 1000;
        const speed = this._pointerSpeed * (this._slow ? SLOW : 1);
        const dx = this._curve(move.x) * speed * dt;
        const dy = this._curve(move.y) * speed * dt;
        if (dx || dy)
            this._pointer.notify_relative_motion(GLib.get_monotonic_time(), dx, dy);

        if (this._lt)
            this._setZoom(this._zoom ? this._zoomDirection(scroll) : 0);
        if (!this._mayScroll(scroll))
            return GLib.SOURCE_CONTINUE;

        // Whole wheel steps only: Mutter barely scrolls on tiny smooth ones.
        const steps = this._scrollSpeed * (this._naturalScroll ? -1 : 1) * dt;
        this._scrollX += this._curve(scroll.x) * steps;
        this._scrollY += this._curve(scroll.y) * steps;
        const {LEFT, RIGHT, UP, DOWN} = Clutter.ScrollDirection;
        if (Math.abs(this._scrollX) >= 1) {
            this._scroll(this._scrollX > 0 ? RIGHT : LEFT);
            this._scrollX -= Math.sign(this._scrollX);
        }
        if (Math.abs(this._scrollY) >= 1) {
            this._scroll(this._scrollY > 0 ? DOWN : UP);
            this._scrollY -= Math.sign(this._scrollY);
        }
        return GLib.SOURCE_CONTINUE;
    }

    // -1 is up and larger, 1 is down and smaller, 0 is no zoom. A zoom starts only
    // when the stick goes more up or down than to the side, and it goes on until
    // the stick is back, so a thumb that shakes does not start it again and again.
    _zoomDirection({x, y}) {
        const direction = Math.sign(y);
        const size = Math.abs(y);
        if (direction === this._zooming && size >= this._deadZone)
            return direction;
        return size > Math.abs(x) && size >= Math.max(ZOOM_PUSH, this._deadZone) ? direction : 0;
    }

    _setZoom(direction) {
        if (direction === this._zooming)
            return;
        this._zooming = direction;
        this._release('zoom');
        if (!direction)
            return;
        this._cancel(this._ltId);
        this._ltId = 0;
        this._release('lt');
        this._lt = 'zooming';
        if (this._focusUnderPointer())
            this._repeat('zoom', () => this._tapZoom(direction), ZOOM_REPEAT_MS);
    }

    // Keys go to the window in focus, but a zoom is for what the user points at.
    // With no window there (the on-screen keyboard, the top bar) the focus stays.
    // Returns false for a game: the focus on it would pause the pad.
    _focusUnderPointer() {
        const [x, y] = global.get_pointer();
        let actor = global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, x, y);
        while (actor && !(actor instanceof Meta.WindowActor))
            actor = actor.get_parent();
        // A menu or a dialog belongs to the window that opened it.
        const root = win => win?.find_root_ancestor() ?? null;
        const win = root(actor?.meta_window);
        if (!win || win === root(global.display.focus_window))
            return true;
        if (this._pauseFullscreen && isGame(win))
            return false;
        // Not activate(): that would also put it in front of the others.
        win.focus(global.display.get_current_time_roundtrip());
        return true;
    }

    // After LT the stick must come back to the middle before it scrolls again, or
    // the page would jump at the end of a zoom.
    _mayScroll({x, y}) {
        if (this._lt)
            this._scrollBlocked = true;
        else if (Math.max(Math.abs(x), Math.abs(y)) < this._deadZone)
            this._scrollBlocked = false;
        return !this._scrollBlocked;
    }

    // --- which device is in use ---------------------------------------------------

    _markPadActive() {
        if (this._keyboard.active)
            return;
        // A nudge makes the pad's pointer the "last device" and shows the cursor.
        const now = GLib.get_monotonic_time();
        this._pointer.notify_relative_motion(now, 1, 0);
        this._pointer.notify_relative_motion(now, -1, 0);
        this._keyboard.setActive(true);
    }

    // Virtual devices (ours and the on-screen keyboard's) have no device file.
    // Anything with one is a real mouse, keyboard or touch screen, so the pad is
    // no longer the thing in use.
    //
    // Except the pad itself: a DualSense or a Steam Deck also has a touchpad, and
    // it has the same USB ids. Whoever uses that still holds the controller, and
    // still has no keyboard, so the on-screen keyboard stays available.
    _onLastDevice(device) {
        if (!this._keyboard.active || !device.get_device_node())
            return;
        if (this._pads.owns(usbId(device.get_vendor_id()), usbId(device.get_product_id())))
            return;
        this._keyboard.setActive(false);
    }

    // --- output -------------------------------------------------------------------

    _button(button, pressed) {
        this._pointer.notify_button(GLib.get_monotonic_time(), button,
            pressed ? Clutter.ButtonState.PRESSED : Clutter.ButtonState.RELEASED);
    }

    _scroll(direction) {
        this._pointer.notify_discrete_scroll(GLib.get_monotonic_time(),
            direction, Clutter.ScrollSource.WHEEL);
    }

    _key(keyval, pressed) {
        this._keys.notify_keyval(GLib.get_monotonic_time(), keyval,
            pressed ? Clutter.KeyState.PRESSED : Clutter.KeyState.RELEASED);
    }

    _tap(keyval) {
        this._key(keyval, true);
        this._key(keyval, false);
    }

    // Ctrl is down only for this moment, so nothing can leave it down.
    //
    // No key for + and - zooms everywhere. These are the plain signs, found in the
    // keyboard layout that is in use, and not the keys of the number pad: the normal
    // menu of an Electron app and the terminal Ptyxis know only the plain ones, and
    // Text Editor knows the + of the number pad but not its - (the last two: read in
    // their source, not tried).
    //
    // Tried with a GTK 4 window, Chrome 158 and Electron 43, in the US, Arabic,
    // Russian, German, Spanish, French and Swiss layouts. GTK took both signs in all
    // of them, and the other two did in the first three. Chrome did not take the
    // French - and the Swiss +, which are on number keys. Electron did not take those
    // either, nor the German and the Spanish +, which need no Shift.
    _tapZoom(direction) {
        this._key(Clutter.KEY_Control_L, true);
        this._tap(direction < 0 ? Clutter.KEY_plus : Clutter.KEY_minus);
        this._key(Clutter.KEY_Control_L, false);
    }

    _hold(name, button) {
        this._press(name, () => this._button(button, true), () => this._button(button, false));
    }

    // Repeat by hand: each repeat is a full tap, so no key can get stuck.
    _repeat(name, tap, ms) {
        let id = 0;
        this._press(name, () => {
            tap();
            id = this._after(REPEAT_DELAY_MS, () => {
                id = this._every(ms, () => {
                    tap();
                    return GLib.SOURCE_CONTINUE;
                });
            });
        }, () => this._cancel(id));
    }

    // Anything held is remembered with its own undo, so a lock, a session
    // switch or a pad that drops out can never leave a button down.
    _press(name, down, up) {
        this._release(name);
        this._held.set(name, up);
        down();
    }

    _release(name) {
        const up = this._held.get(name);
        this._held.delete(name);
        up?.();
    }

    _releaseAll() {
        for (const name of [...this._held.keys()])
            this._release(name);
        this._cancel(this._holdId);
        this._cancel(this._chordId);
        this._cancel(this._ltId);
        this._cancel(this._tickId);
        this._reset();
    }

    _reset() {
        this._holdId = 0;
        this._chordId = 0;             // the timer of Select + Guide
        this._waiting = null;          // Select or Start, if its action is still to come
        this._lt = null;               // null, 'waiting', 'acting' or 'zooming', while LT is down
        this._ltId = 0;
        this._zooming = 0;             // as _zoomDirection() returns it
        this._scrollBlocked = false;
        this._tickId = 0;
        this._stick = {left: {x: 0, y: 0}, right: {x: 0, y: 0}};
        this._scrollX = 0;
        this._scrollY = 0;
    }

    // --- timers -------------------------------------------------------------------

    _every(ms, fn) {
        const id = GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
            const again = fn();
            if (!again)
                this._sources?.delete(id);
            return again;
        });
        this._sources.add(id);
        return id;
    }

    _after(ms, fn) {
        return this._every(ms, () => {
            fn();
            return GLib.SOURCE_REMOVE;
        });
    }

    _cancel(id) {
        if (id && this._sources.delete(id))
            GLib.source_remove(id);
    }
}
