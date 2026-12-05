// SPDX-License-Identifier: GPL-2.0-or-later
//
// A simple picture of a controller. Pressed buttons light up, and the sticks
// and triggers show how far they are pushed.

import Adw from 'gi://Adw';
import Gdk from 'gi://Gdk';
import Gtk from 'gi://Gtk';

import {gettext as _} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

const STICK_SIZE = 96;
const HALF_WIDTH = 120;   // all of them the same, so that left and right line up

// A progress bar wants 150 pixels by itself: too wide for two on a small screen.
const CSS = `
.cd-bar > trough {
    min-width: 60px;
}
.cd-key {
    min-width: 24px;
    min-height: 24px;
    padding: 6px 8px;
    border-radius: 18px;
    font-weight: bold;
    background-color: alpha(currentColor, 0.1);
    box-shadow: inset 0 0 0 1px alpha(currentColor, 0.25);
}
.cd-key.cd-down {
    background-color: var(--accent-bg-color);
    color: var(--accent-fg-color);
}
`;

// Returns a function that takes the style away again.
export function addStyle() {
    const provider = new Gtk.CssProvider();
    provider.load_from_string(CSS);
    const display = Gdk.Display.get_default();
    Gtk.StyleContext.add_provider_for_display(
        display, provider, Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION);
    return () => Gtk.StyleContext.remove_provider_for_display(display, provider);
}

export class TestView {
    constructor() {
        this._down = new Set();
        this._sticks = {left: [0, 0], right: [0, 0]};
        this._deadZone = 0;
        this._names = null;
        this._keys = new Map();
        this._bars = {};

        // The text says the same as the picture, so nothing depends on seeing
        // a colour. The picture itself is one image for a screen reader.
        this._status = new Gtk.Label({
            wrap: true, justify: Gtk.Justification.CENTER, name: 'test-status',
        });
        const picture = new Gtk.Box({
            orientation: Gtk.Orientation.VERTICAL,
            spacing: 18,
            halign: Gtk.Align.CENTER,
            accessible_role: Gtk.AccessibleRole.IMG,
        });
        picture.update_property([Gtk.AccessibleProperty.LABEL], [_('Picture of a controller')]);

        picture.append(this._row(36, this._trigger('lt', 'lb'), this._trigger('rt', 'rb')));
        const middle = this._row(6, this._key('select'), this._key('guide'), this._key('start'));
        middle.homogeneous = false;
        picture.append(middle);
        picture.append(this._row(36,
            this._cross({north: 'up', west: 'left', east: 'right', south: 'down'}),
            this._cross({north: 'north', west: 'west', east: 'east', south: 'south'})));
        this._stickAreas = {left: this._stick('left', 'ls'), right: this._stick('right', 'rs')};
        picture.append(this._row(36, this._stickAreas.left, this._stickAreas.right));

        this.widget = new Gtk.Box({
            orientation: Gtk.Orientation.VERTICAL,
            spacing: 18,
            css_classes: ['card'],
            name: 'test-view',
        });
        this._status.margin_top = 18;
        picture.margin_bottom = 18;
        for (const child of [this._status, picture]) {
            child.margin_start = 12;
            child.margin_end = 12;
            this.widget.append(child);
        }
    }

    setNames(names) {
        this._names = names;
        for (const [name, key] of this._keys) {
            if (key instanceof Gtk.Label)
                key.label = names.short[name];
        }
        this._refreshStatus();
    }

    setDeadZone(value) {
        this._deadZone = value;
        this._redrawSticks();
        this._refreshStatus();
    }

    setButton(name, pressed) {
        if (pressed)
            this._down.add(name);
        else
            this._down.delete(name);

        const key = this._keys.get(name);
        if (pressed)
            key?.add_css_class('cd-down');
        else
            key?.remove_css_class('cd-down');
        if (name === 'ls' || name === 'rs')
            this._redrawSticks();
        this._refreshStatus();
    }

    setTrigger(name, value) {
        this._bars[name].fraction = value;
    }

    setStick(which, x, y) {
        this._sticks[which] = [x, y];
        this._stickAreas[which].queue_draw();
        this._refreshStatus();
    }

    // --- parts ---

    _row(spacing, ...children) {
        const box = new Gtk.Box({spacing, homogeneous: true, halign: Gtk.Align.CENTER});
        children.forEach(child => box.append(child));
        return box;
    }

    _key(name) {
        const key = new Gtk.Label({css_classes: ['cd-key'], name: `test-${name}`});
        this._keys.set(name, key);
        return key;
    }

    _trigger(trigger, shoulder) {
        this._bars[trigger] = new Gtk.ProgressBar({name: `test-${trigger}-bar`});
        // Not css_classes: that takes GTK's own class away, and the bar with it.
        this._bars[trigger].add_css_class('cd-bar');
        const box = new Gtk.Box({
            orientation: Gtk.Orientation.VERTICAL, spacing: 6, width_request: HALF_WIDTH,
        });
        box.append(this._key(trigger));
        box.append(this._bars[trigger]);
        box.append(this._key(shoulder));
        return box;
    }

    // Four buttons around an empty middle: the D-pad and the round buttons.
    _cross(buttons) {
        const places = {north: [1, 0], west: [0, 1], east: [2, 1], south: [1, 2]};
        const grid = new Gtk.Grid({
            column_homogeneous: true, row_homogeneous: true,
            halign: Gtk.Align.CENTER, width_request: HALF_WIDTH,
        });
        for (const [place, name] of Object.entries(buttons)) {
            let key;
            if (place === name) {
                key = this._key(name);
            } else {
                key = new Gtk.Image({
                    icon_name: `pan-${name === 'left' ? 'start' : name === 'right' ? 'end' : name}-symbolic`,
                    css_classes: ['cd-key'],
                    name: `test-${name}`,
                });
                this._keys.set(name, key);
            }
            grid.attach(key, ...places[place], 1, 1);
        }
        // Left stays left on a controller, also in right-to-left languages.
        grid.set_direction(Gtk.TextDirection.LTR);
        return grid;
    }

    _stick(which, button) {
        const area = new Gtk.DrawingArea({
            content_width: HALF_WIDTH, content_height: STICK_SIZE,
            halign: Gtk.Align.CENTER, name: `test-stick-${which}`,
        });
        area.set_draw_func((_area, cr, width, height) => {
            const fg = area.get_color();
            const accent = Adw.StyleManager.get_default().get_accent_color_rgba();
            const use = (c, alpha) => cr.setSourceRGBA(c.red, c.green, c.blue, alpha);
            const dot = 9;
            const reach = Math.min(width, height) / 2 - dot - 1;
            const pressed = this._down.has(button);

            cr.translate(width / 2, height / 2);
            cr.arc(0, 0, reach + dot, 0, 2 * Math.PI);
            use(pressed ? accent : fg, pressed ? 0.45 : 0.1);
            cr.fillPreserve();
            use(fg, 0.3);
            cr.setLineWidth(1);
            cr.stroke();

            // The extension looks at left-right and up-down apart, so the part
            // where nothing happens is a square.
            const dead = this._deadZone * reach;
            cr.rectangle(-dead, -dead, 2 * dead, 2 * dead);
            use(fg, 0.5);
            cr.stroke();

            // Both axes can be at their end at once; keep the dot in the circle.
            let [x, y] = this._sticks[which];
            const length = Math.max(1, Math.hypot(x, y));
            x /= length;
            y /= length;
            cr.arc(x * reach, y * reach, dot, 0, 2 * Math.PI);
            if (this._isPushed(which))
                use(accent, 1);
            else
                use(fg, 0.8);
            cr.fill();
            cr.$dispose();
        });
        return area;
    }

    _isPushed(which) {
        return this._sticks[which].some(value => Math.abs(value) >= this._deadZone);
    }

    _redrawSticks() {
        this._stickAreas.left.queue_draw();
        this._stickAreas.right.queue_draw();
    }

    _refreshStatus() {
        if (!this._names)
            return;
        const active = [...this._down].map(name => this._names.long[name]);
        if (this._isPushed('left'))
            active.push(_('Left stick moved'));
        if (this._isPushed('right'))
            active.push(_('Right stick moved'));
        this._status.label = active.length === 0
            ? _('Press a button or move a stick')
            : active.join('  ·  ');
    }
}
