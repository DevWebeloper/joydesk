// SPDX-License-Identifier: GPL-2.0-or-later
//
// Checks extension/prefs.js through the shell's own preferences window code.
//
//   gjs -m tests/prefs-test.js [--shots DIR]
//
// Run bare, this file only starts tests/prefs-test.sh, which builds a hidden
// GNOME Shell (wayland display cdprefs-0), a private HOME and a memory-only
// settings store, then runs this same file again inside it. The second run
// refuses to start anywhere else, so it can never open a window on a real
// desktop or touch real settings.

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import System, {programArgs} from 'system';

const here = Gio.File.new_for_uri(import.meta.url).get_parent().get_path();

if (!GLib.getenv('CD_PREFS_INNER')) {
    const args = ['bash', `${here}/prefs-test.sh`, ...programArgs];
    const proc = Gio.Subprocess.new(args, Gio.SubprocessFlags.NONE);
    proc.wait(null);
    System.exit(proc.get_exit_status());
}

// ---- Inner run: from here on we are inside the hidden session. ----

if (GLib.getenv('WAYLAND_DISPLAY') !== 'cdprefs-0' || GLib.getenv('DISPLAY') ||
    GLib.getenv('GSETTINGS_BACKEND') !== 'memory') {
    printerr('Refusing to run: not inside the hidden cdprefs-0 session.');
    System.exit(2);
}

// Count every warning, critical and error message from GLib, GTK, libadwaita
// and GJS. A clean build must produce none.
const warnings = [];
// Not ours: GJS 1.90 complains about this property when the shell's own
// ExtensionPrefsDialog reads Adw.PreferencesWindow.visible_page. The message
// appears for any extension, so it is counted apart, never hidden.
const KNOWN = /Type GITypeInfo of property Adw\.PreferencesWindow::visible-page/;
let knownCount = 0;
const decoder = new TextDecoder();
GLib.log_set_writer_func((level, fields) => {
    const text = v => v instanceof Uint8Array ? decoder.decode(v) : String(v);
    const message = `${text(fields.GLIB_DOMAIN ?? '')}: ${text(fields.MESSAGE ?? '')}`;
    const bad = GLib.LogLevelFlags.LEVEL_WARNING | GLib.LogLevelFlags.LEVEL_CRITICAL |
        GLib.LogLevelFlags.LEVEL_ERROR;
    if ((level & bad) && KNOWN.test(message))
        knownCount++;
    else if (level & bad)
        warnings.push(message);
    if ((level & bad) && !KNOWN.test(message))
        print(`WARN ${message}`);
    printerr(message);
    return GLib.LogWriterOutput.HANDLED;
});

const {default: Gtk} = await import('gi://Gtk?version=4.0');
const {default: Adw} = await import('gi://Adw?version=1');

const UUID = 'joydesk@devwebeloper.github.io';
const SCHEMA = 'org.gnome.shell.extensions.joydesk';
const extDir = GLib.getenv('CD_PREFS_EXT');
const shotsDir = GLib.getenv('CD_PREFS_SHOTS');
const shellData = GLib.getenv('CD_SHELL_DATADIR');

let failed = 0;
function check(name, ok, detail = '') {
    if (!ok)
        failed++;
    print(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : ` ${detail}`}`);
}

function settle(ms = 80) {
    return new Promise(resolve => GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
        resolve();
        return GLib.SOURCE_REMOVE;
    }));
}

// Depth-first search of a widget tree for a widget with this name.
function find(root, name) {
    if (root.get_name() === name)
        return root;
    for (let c = root.get_first_child(); c; c = c.get_next_sibling()) {
        const hit = find(c, name);
        if (hit)
            return hit;
    }
    return null;
}

// Every widget below `root` for which `test` is true.
function findAll(root, test, hits = []) {
    if (test(root))
        hits.push(root);
    for (let c = root.get_first_child(); c; c = c.get_next_sibling())
        findAll(c, test, hits);
    return hits;
}

// ---- Load the shell's real preferences code ----

Gio.Resource.load(`${shellData}/org.gnome.Shell.Extensions.src.gresource`)._register();
imports.package.initFormat();
Adw.init();

const {ExtensionPrefsDialog} = await import(
    'resource:///org/gnome/Shell/Extensions/js/extensionPrefsDialog.js');
const {extensionManager} = await import(
    'resource:///org/gnome/Shell/Extensions/js/extensionsService.js');

const info = new GLib.Variant('a{sv}', {
    uuid: GLib.Variant.new_string(UUID),
    name: GLib.Variant.new_string('Joydesk'),
    description: GLib.Variant.new_string('test copy'),
    path: GLib.Variant.new_string(extDir),
    hasPrefs: GLib.Variant.new_boolean(true),
    // The shell sends all of metadata.json along.
    'settings-schema': GLib.Variant.new_string(SCHEMA),
    'gettext-domain': GLib.Variant.new_string('joydesk'),
});
const {Reader} = await import(Gio.File.new_for_path(`${extDir}/prefs/reader.js`).get_uri());
const {ACTIONS, DEFAULTS} = await import(Gio.File.new_for_path(`${extDir}/actions.js`).get_uri());
const {PadClient} = await import(Gio.File.new_for_path(`${extDir}/pad-client.js`).get_uri());
const extension = extensionManager.createExtensionObject(info.deepUnpack());

// Same schema directory the extension uses, so this is the very same store.
const source = Gio.SettingsSchemaSource.new_from_directory(
    `${extDir}/schemas`, Gio.SettingsSchemaSource.get_default(), false);
const schema = source.lookup(SCHEMA, false);
const settings = new Gio.Settings({settings_schema: schema});

async function openWindow() {
    const dlg = new ExtensionPrefsDialog(extension);
    const loaded = new Promise(resolve => dlg.connect('loaded', resolve));
    await loaded;
    dlg.present();
    await settle(400);
    return dlg;
}

// What a screen reader or a user would read: all visible text.
const textOf = root => findAll(root, w => w instanceof Gtk.Label && w.get_mapped())
    .map(label => label.label).join('\n');
const down = name => find(dlg, name).has_css_class('cd-down');

function finish() {
    check('no warnings at all during the run', warnings.length === 0, warnings.join(' | '));
    print(`known shell/GJS binding messages ignored: ${knownCount}`);
    print(failed === 0 ? 'ALL PASS' : `${failed} FAILED`);
    System.exit(failed === 0 ? 0 : 1);
}

function range(key) {
    const [kind, bounds] = schema.get_key(key).get_range().recursiveUnpack();
    return kind === 'range' ? bounds : null;
}

function defaultOf(key) {
    return schema.get_key(key).get_default_value().recursiveUnpack();
}

let dlg;

// ---- The two passes with the real pad-helper.js, see prefs-test.sh ----

const pass = GLib.getenv('CD_PREFS_PASS');
if (pass === 'missing' || pass === 'real') {
    print(`-- pass: ${pass}`);
    let loads = true;
    try {
        await import('gi://Manette?version=0.2');
    } catch {
        loads = false;
    }
    check('this pass is what it says', loads === (pass === 'real'), `libmanette loads: ${loads}`);
    dlg = await openWindow();
    await settle(3000);   // a helper that fails would give a warning in this time
    check('the window opens with all four pages',
        ['controllers', 'buttons', 'movement', 'more'].every(name => find(dlg, name)));
    check('it says what is wrong, and nothing else',
        find(dlg, 'missing').visible === (pass === 'missing') &&
        find(dlg, 'no-pads').visible === (pass === 'real') &&
        !find(dlg, 'pads').visible && !find(dlg, 'test').visible);
    find(find(dlg, pass === 'real' ? 'no-pads' : 'missing'), 'look-again').emit('clicked');
    await settle(3000);
    check('"Look again" gives the same answer', find(dlg, 'missing').visible === (pass === 'missing') &&
        find(dlg, 'no-pads').visible === (pass === 'real'));
    dlg.close();
    await settle(300);
    finish();
}

// ---- Controllers that are not there ----

// The interface of pad-client.js, without any device or program.
class FakePads {
    constructor(callbacks) {
        this.callbacks = callbacks;
        this.list = [];
        this.opened = 0;
        this.closed = 0;
    }

    open() {
        this.opened++;
    }

    close() {
        this.closed++;
    }

    plug(...list) {
        this.list = list;
        this.callbacks.onListChanged();
    }
}

const pad = (name, family, product = '0001', vendor = '0000') =>
    ({name, vendor, product, usable: true, reason: '', family});
const XBOX = pad('Xbox Wireless Controller', 'xbox', '0b13', '045e');
const DUALSENSE = pad('DualSense Wireless Controller', 'playstation', '0ce6', '054c');
const SWITCH = pad('Nintendo Switch Pro Controller', 'nintendo', '2009', '057e');
const PLAIN = pad('Plain Gamepad', 'unknown');
const STEAM = {...pad('Steam Virtual Gamepad', 'unknown', '11ff', '28de'),
    usable: false, reason: 'steam-virtual'};
const ODD = {...pad('Odd Gamepad', 'unknown', '0002'), usable: false, reason: 'unknown-layout'};

let fake;
const createFake = callbacks => (fake = new FakePads(callbacks));
const createReal = Reader.prototype.createClient;
Reader.prototype.createClient = createFake;

// ---- 1. Builds, with no warnings ----

dlg = await openWindow();
const PAGES = {controllers: 'Controllers', buttons: 'Buttons', movement: 'Movement', more: 'More'};
check('window builds, not the error page', Object.keys(PAGES).every(name => find(dlg, name)));
check('page titles', Object.entries(PAGES).every(([name, title]) => find(dlg, name).title === title));
check('Controllers is the first page',
    find(dlg, 'controllers').get_mapped() && !find(dlg, 'buttons').get_mapped());
check('no warnings while building', warnings.length === 0, warnings.join(' | '));

// ---- 2. Controllers: plug and unplug ----

const padRows = () => findAll(find(dlg, 'pads'), w => w.get_name() === 'pad');
check('it started to look for controllers', fake.opened === 1);
check('at first: no wrong message', !find(dlg, 'no-pads').visible && !find(dlg, 'missing').visible);
await settle(1000);
check('none: says so, without a test view',
    find(dlg, 'no-pads').visible && !find(dlg, 'pads').visible && !find(dlg, 'test').visible &&
    !find(dlg, 'missing').visible);
find(find(dlg, 'no-pads'), 'look-again').emit('clicked');
check('none: "Look again" looks again', fake.opened === 2 && find(dlg, 'no-pads').visible);

fake.plug(XBOX);
await settle(200);
check('plug in: one row with its name, working',
    padRows().length === 1 && padRows()[0].title === XBOX.name && padRows()[0].subtitle === 'Working');
check('plug in: the test view is shown, the empty page is not',
    find(dlg, 'test').get_mapped() && !find(dlg, 'no-pads').visible);

fake.plug(XBOX, STEAM, ODD);
await settle(200);
check('three: every one has a row', padRows().length === 3);
check("Steam's copy: ignored on purpose",
    padRows()[1].subtitle.startsWith('Ignored on purpose') && padRows()[1].subtitle.includes('Steam'));
check('unknown layout: not supported, and why',
    padRows()[2].subtitle.startsWith('Not supported') && padRows()[2].subtitle.includes('which button'));

fake.plug(ODD);
await settle(200);
check('only an unsupported one: a row, but nothing to test',
    padRows().length === 1 && !find(dlg, 'test').visible && !find(dlg, 'no-pads').visible);
fake.plug({...XBOX, name: 'A <b>& Co</b>'});
await settle(200);
check('a name with markup in it is shown as it is', textOf(padRows()[0]).includes('A <b>& Co</b>'));
fake.plug();
await settle(200);
check('unplug: the empty page is back', find(dlg, 'no-pads').get_mapped() && padRows().length === 0);

// ---- 3. Controllers: the test view ----

fake.plug(XBOX);
await settle(200);
const status = () => find(dlg, 'test-status').label;
const press = (name, pressed) => fake.callbacks.onButton(name, pressed);
check('test: nothing pressed at first', status() === 'Press a button or move a stick', status());
const unlit = [];
for (const name of [...Object.keys(DEFAULTS), 'guide']) {
    press(name, true);
    // A stick that is pressed in is drawn, so only its text can be looked at.
    const lit = name === 'ls' || name === 'rs' || down(`test-${name}`);
    const said = status() !== 'Press a button or move a stick' && !status().includes('undefined');
    press(name, false);
    const off = name === 'ls' || name === 'rs' || !down(`test-${name}`);
    if (!lit || !said || !off || status() !== 'Press a button or move a stick')
        unlit.push(name);
}
check('test: every button lights up and goes out', unlit.length === 0, unlit.join(','));
press('south', true);
press('lb', true);
check('test: the text names all that is pressed', status() === 'A  ·  LB', status());
press('south', false);
press('lb', false);
fake.callbacks.onTrigger('lt', 0.4);
check('test: a trigger shows how far it is pressed',
    Math.abs(find(dlg, 'test-lt-bar').fraction - 0.4) < 1e-9);
const bar = find(dlg, 'test-lt-bar');
check('test: the bar of a trigger can be seen', bar.get_height() >= 4 && bar.get_width() >= 60,
    `${bar.get_width()}x${bar.get_height()}`);
fake.callbacks.onTrigger('lt', 0);

// The pictures of a stick must differ when it moves.
function pixels(widget) {
    const paintable = new Gtk.WidgetPaintable({widget});
    const snapshot = new Gtk.Snapshot();
    paintable.snapshot(snapshot, widget.get_width(), widget.get_height());
    const texture = widget.get_native().get_renderer().render_texture(snapshot.to_node(), null);
    return GLib.compute_checksum_for_bytes(GLib.ChecksumType.SHA256, texture.save_to_png_bytes());
}
settings.set_double('dead-zone', 0.2);   // the default, 0.05, is below the push
await settle(200);   // a widget that is yet to be drawn has no picture
const still = pixels(find(dlg, 'test-stick-left'));
fake.callbacks.onStick('left', 0.1, 0);
await settle(200);
check('test: a stick inside the dead zone moves in the picture, the text stays',
    pixels(find(dlg, 'test-stick-left')) !== still && status() === 'Press a button or move a stick');
settings.set_double('dead-zone', 0.05);
await settle(200);
check('test: the dead zone follows its setting', status() === 'Left stick moved', status());
settings.set_double('dead-zone', 0.2);   // as when the picture "still" was taken
fake.callbacks.onStick('left', 0, 0);
fake.callbacks.onStick('right', 0.7, -0.7);
check('test: the right stick too', status() === 'Right stick moved', status());
fake.callbacks.onStick('right', 0, 0);
await settle(200);
check('test: back in the middle', pixels(find(dlg, 'test-stick-left')) === still);
settings.reset('dead-zone');

// Escape from the controller must not close the window here.
const controllers = dlg.observe_controllers();
let guard = null;
for (let i = 0; i < controllers.get_n_items(); i++) {
    if (controllers.get_item(i).get_name?.() === 'escape-guard')
        guard = controllers.get_item(i);
}
const escape = () => guard.emit('key-pressed', 0xff1b, 0, 0);
check('Escape is swallowed while there is a controller to test', guard && escape() === true);
check('other keys are not', guard.emit('key-pressed', 0xff0d, 0, 0) === false);
dlg.set_visible_page_name('buttons');
await settle(400);
check('Escape works on the other pages', escape() === false);

// ---- 4. Buttons: names follow the controller ----

const row = button => find(dlg, `button-${button}`);
const title = button => row(button).title;
const does = button => row(button).subtitle;
const all = ['south', 'east', 'west', 'north', 'select', 'start', 'lb', 'rt'];
const names = () => all.map(title).join(' ');
const expected = [
    [XBOX, 'A B X Y View Menu LB RT'],
    [pad('Microsoft X-Box 360 pad', 'xbox', '028e'), 'A B X Y Back Start LB RT'],
    [pad('Generic X-Box pad', 'unknown'), 'A B X Y View Menu LB RT'],
    [DUALSENSE, 'Cross Circle Square Triangle Create Options L1 R2'],
    [pad('Wireless Controller', 'playstation', '09cc'), 'Cross Circle Square Triangle Share Options L1 R2'],
    [SWITCH, 'B A Y X Minus Plus L ZR'],
];
for (const [device, text] of expected) {
    fake.plug(device);
    check(`names: ${device.name} (${device.product})`, names() === text, names());
}
fake.plug(PLAIN);
check('names: by place for an unknown kind',
    title('south') === 'Bottom button' && title('east') === 'Right button' &&
    find(dlg, 'swap-row').title === 'Swap the bottom and right buttons', find(dlg, 'swap-row').title);
fake.plug(XBOX, SWITCH);
check('names: by place for two different kinds', title('south') === 'Bottom button');
fake.plug(XBOX, STEAM, ODD);
check('names: ignored controllers do not count', title('south') === 'A');
fake.plug(SWITCH);
check('names: swap and the fixed holds follow too',
    find(dlg, 'swap-row').title === 'Swap B and A' &&
    find(dlg, 'fixed-select').title === 'Hold Minus' &&
    find(dlg, 'fixed-select-guide').title === 'Hold Minus and Home together');
fake.plug(XBOX);

// ---- 5. Buttons: remap, reset, swap ----

const map = () => JSON.stringify(settings.get_value('button-map').deepUnpack());
const untouched = () => settings.get_user_value('button-map') === null;
const pick = async (button, action) => {
    row(button).activate();
    await settle(500);
    const choice = find(dlg, `action-${action}`);
    choice.activate();
    await settle(500);
};

check('every button of actions.js has a row', Object.keys(DEFAULTS).every(b => row(b)));
check('defaults: A clicks, Menu is Enter, RT is Backspace',
    does('south') === 'Left click' && does('start') === 'Enter' && does('rt').startsWith('Backspace'));
check('defaults: no reset button is shown',
    Object.keys(DEFAULTS).every(b => !find(dlg, `reset-${b}`).visible) &&
    !find(dlg, 'reset-buttons').sensitive);
check('defaults: View says short press, and not on the login screen',
    does('select') === 'Short press: Overview\nNot on the login and lock screens', does('select'));

row('lt').activate();
await settle(500);
const choices = Object.keys(ACTIONS).map(a => [a, find(dlg, `action-${a}`)]);
check('choice: every action of actions.js is there, with a name',
    choices.every(([a, r]) => r && r.title && r.title !== a),
    choices.filter(([a, r]) => !r || r.title === a).map(([a]) => a).join(','));
check('choice: only the desktop actions are marked',
    choices.every(([a, r]) => r.subtitle.includes('Not on the login and lock screens') !== ACTIONS[a].login));
check('choice: exactly the present one is ticked', (() => {
    const ticked = choices.filter(([, r]) => findAll(r, w => w instanceof Gtk.CheckButton && w.active).length);
    return ticked.length === 1 && ticked[0][0] === 'slow-pointer';
})());
find(dlg, 'action-slow-pointer').activate();
await settle(500);
check('choice: the same again writes nothing and goes back', untouched() && row('lt').get_mapped() &&
    !find(dlg, 'action-slow-pointer')?.get_mapped());

await pick('lt', 'middle-click');
check('remap: only the changed button is written', map() === '{"lt":"middle-click"}', map());
check('remap: the row follows, with a reset button',
    does('lt').startsWith('Middle click\n') && find(dlg, 'reset-lt').visible);
await pick('north', 'overview');
check('remap: the row says where it does nothing',
    does('north') === 'Overview\nNot on the login and lock screens', does('north'));
check('remap: both are kept', map() === '{"lt":"middle-click","north":"overview"}' ||
    map() === '{"north":"overview","lt":"middle-click"}', map());
await pick('north', 'keyboard');
check('remap: choosing the default takes the button out', map() === '{"lt":"middle-click"}', map());
find(dlg, 'reset-lt').emit('clicked');
await settle();
check('reset one: the setting is untouched again', untouched() && does('lt').startsWith('Slow pointer\n') &&
    !find(dlg, 'reset-lt').visible, map());

find(dlg, 'swap').emit('clicked');
await settle();
check('swap: writes both buttons',
    JSON.stringify(Object.entries(JSON.parse(map())).sort()) === '[["east","click"],["south","escape"]]', map());
check('swap: the rows follow', does('south') === 'Escape' && does('east') === 'Left click');
find(dlg, 'swap').emit('clicked');
await settle();
check('swap twice: nothing is stored', untouched(), map());
await pick('east', 'space');
find(dlg, 'swap').emit('clicked');
await settle();
check('swap: works on what the two do now', does('south') === 'Space' && does('east') === 'Left click');

find(dlg, 'reset-buttons').emit('clicked');
await settle(400);
check('reset all: nothing is stored', untouched() && does('south') === 'Left click');
const undo = findAll(dlg, w => w instanceof Gtk.Button && w.label === 'Undo')[0];
undo.emit('clicked');
await settle();
check('reset all: Undo brings the choices back', does('south') === 'Space' && does('east') === 'Left click');
settings.reset('button-map');

// Settings written by something else, or by another version.
settings.set_value('button-map', new GLib.Variant('a{ss}',
    {south: 'no-such-action', nose: 'click', rt: 'toString', rb: 'mute'}));
await settle();
check('unknown names: shown as the default, as the extension does',
    does('south') === 'Left click' && does('rt').startsWith('Backspace') && does('rb').startsWith('Mute'));
find(dlg, 'swap').emit('clicked');
await settle();
check('unknown names: gone after the next change',
    Object.keys(JSON.parse(map())).sort().join() === 'east,rb,south', map());
settings.reset('button-map');

// ---- 6. Buttons: the login warning ----

const warningRow = () => find(dlg, 'warning-row');
const warned = () => find(dlg, 'warning').visible;
const setMap = async changes => {
    settings.set_value('button-map', new GLib.Variant('a{ss}', changes));
    await settle();
};
check('warning: not with the defaults', !warned());
await setMap({south: 'none'});
check('warning: no Left click', warned() && warningRow().title === 'No button is set to: Left click' &&
    warningRow().subtitle.includes('unlock'), warningRow().title);
await setMap({south: 'none', start: 'space'});
check('warning: names both', warningRow().title === 'No button is set to: Left click, Enter', warningRow().title);
await setMap({south: 'none', rt: 'click'});
check('warning: not when another button clicks', !warned());
await pick('start', 'none');
check('warning: does not block the choice', warned() && does('start') === 'Nothing');
settings.reset('button-map');
await settle();
check('warning: goes away', !warned());

// ---- 7. Movement and the switches ----

// Rows only react when they are on screen, as for a real user.
const spins = {
    'pointer-speed': [2000, 'get_int', 'set_int', 700],
    'scroll-speed': [20, 'get_int', 'set_int', 5],
    'dead-zone': [0.35, 'get_double', 'set_double', 0.1],
};
const switches = {movement: ['swap-sticks', 'natural-scroll', 'zoom'], more: ['auto-keyboard', 'number-row', 'large-keys', 'word-suggestions', 'pause-fullscreen', 'guide-leaves-game']};
dlg.set_visible_page_name('movement');
await settle(400);
for (const [key, [widgetValue, get, set, keyValue]] of Object.entries(spins)) {
    const spin = find(dlg, key);
    const [lo, hi] = range(key);
    check(`${key}: is on the Movement page, with the range and default of the schema`,
        spin.get_mapped() && Math.abs(spin.adjustment.lower - lo) < 1e-9 &&
        Math.abs(spin.adjustment.upper - hi) < 1e-9 && Math.abs(spin.value - defaultOf(key)) < 1e-9);
    spin.adjustment.value = widgetValue;
    await settle();
    check(`${key}: widget changes the key`, Math.abs(settings[get](key) - widgetValue) < 1e-9,
        `${settings[get](key)}`);
    settings[set](key, keyValue);
    await settle();
    check(`${key}: key changes the widget`, Math.abs(spin.value - keyValue) < 1e-9, `${spin.value}`);
    spin.adjustment.value = 1e6;
    await settle();
    check(`${key}: too large a value stops at the top of the range`,
        Math.abs(settings[get](key) - hi) < 1e-9, `${settings[get](key)}`);
}
for (const [page, keys] of Object.entries(switches)) {
    dlg.set_visible_page_name(page);
    await settle(400);
    for (const key of keys) {
        const widget = find(dlg, key);
        check(`${key}: is on its page, at the default`,
            widget.get_mapped() && widget.active === defaultOf(key));
        widget.activate();   // what a click or Space on the row does
        await settle(600);   // the switch slides first, and changes at the end
        check(`${key}: row click changes the key`, settings.get_boolean(key) === !defaultOf(key));
        settings.reset(key);
        await settle();
        check(`${key}: key changes the row`, widget.active === defaultOf(key));
    }
}
check('More says how changes reach the login screen',
    textOf(find(dlg, 'login-screen')).includes('./install.sh --login-screen'));

const zoomText = () => find(dlg, 'zoom').subtitle;
for (const [device, name] of [[XBOX, 'LT'], [DUALSENSE, 'L2'], [SWITCH, 'ZL'], [PLAIN, 'the left trigger']]) {
    fake.plug(device);
    check(`zoom: the text names the button of ${device.name}`,
        zoomText() === `Hold ${name} and push the right stick up or down. Zooms the app under the pointer.`, zoomText());
}
for (const [device, name] of [[XBOX, 'Xbox'], [DUALSENSE, 'PS'], [PLAIN, 'the middle button']]) {
    fake.plug(device);
    const {title} = find(dlg, 'guide-leaves-game');
    check(`leaving a game: the title names the button of ${device.name}`,
        title === `Leave a game with ${name}`, title);
}
fake.plug(XBOX);
settings.set_boolean('swap-sticks', true);
await settle();
check('zoom: with the sticks swapped, the text says the left one',
    zoomText() === 'Hold LT and push the left stick up or down. Zooms the app under the pointer.', zoomText());
await setMap({lt: 'none'});
check('zoom: the Buttons page says so at LT, and only there',
    Object.keys(DEFAULTS).filter(b => does(b).includes('zoom')).join() === 'lt' &&
    does('lt') === 'Nothing\nAlso used for zoom', does('lt'));
await setMap({lt: 'mute'});
check('zoom: with an action on LT, it says when that works',
    does('lt').endsWith('A short press works when you let go, and not after a zoom.'), does('lt'));
settings.set_boolean('zoom', false);
await settle();
check('zoom off: the Buttons page does not say it', !does('lt').includes('zoom'), does('lt'));
settings.set_boolean('natural-scroll', true);
settings.set_boolean('auto-keyboard', false);
await setMap({lt: 'mute'});
find(dlg, 'reset-movement').emit('clicked');
await settle();
const changed = () => schema.list_keys().filter(k => settings.get_user_value(k) !== null).sort().join();
check('reset movement: its six keys, and no others', changed() === 'auto-keyboard,button-map', changed());
check('reset movement: the widgets follow',
    Object.keys(spins).every(k => Math.abs(find(dlg, k).value - defaultOf(k)) < 1e-9) &&
    !find(dlg, 'swap-sticks').active && !find(dlg, 'natural-scroll').active &&
    find(dlg, 'zoom').active);
settings.reset('auto-keyboard');
settings.reset('button-map');
check('every key of the schema has its place in the window',
    [...Object.keys(spins), ...switches.movement, ...switches.more, 'button-map', 'select-hold-app']
        .sort().join() === schema.list_keys().sort().join());

// ---- 8. The app that holding Select starts ----

const appRow = () => find(dlg, 'select-hold-app');
const clearButton = () => find(dlg, 'select-hold-app-clear');
const held = () => find(dlg, 'fixed-select').subtitle;
check('no app: row says None, clear hidden',
    appRow().subtitle === 'None' && !clearButton().visible, `${appRow().subtitle}`);
check('no app: the Buttons page says holding does nothing', held().startsWith('Does nothing'), held());
settings.set_string('select-hold-app', 'cd-test-music.desktop');
await settle();
check('app chosen: row shows its name', appRow().subtitle === 'Music Player', appRow().subtitle);
check('app chosen: clear is visible', clearButton().visible);
check('app chosen: the Buttons page names it', held() === 'Starts Music Player', held());

// The picker: opens, lists apps, filters, and a pick writes the key.
find(dlg, 'select-hold-app-choose').emit('clicked');
await settle(700);
const list = find(dlg, 'app-picker-list');
check('picker opens', list !== null);
const musicRow = list && find(list, 'app-cd-test-music.desktop');
const videoRow = list && find(list, 'app-cd-test-video.desktop');
check('picker lists installed apps', musicRow && videoRow);
find(dlg, 'app-picker-search').text = 'vid';
await settle(500);   // the search box waits a moment before it reports a change
check('picker search hides other apps',
    videoRow.get_child_visible() && !musicRow.get_child_visible());
videoRow.emit('activate');   // what a click on the row does
await settle(900);
check('picking an app writes the key',
    settings.get_string('select-hold-app') === 'cd-test-video.desktop',
    settings.get_string('select-hold-app'));
check('picker closes after a pick', !find(dlg, 'app-picker-list')?.get_mapped());
check('row shows the picked app', appRow().subtitle === 'Video Player', appRow().subtitle);

// ---- 9. Closing the window stops reading ----

const first = fake;
check('open until now', first.closed === 0);
dlg.close();
await settle(200);
check('close: the controllers are let go', first.closed === 1);

dlg = await openWindow();
dlg.close();
await settle(1200);
check('closed while it still looks: let go as well', fake !== first && fake.closed === 1);

// ---- 10. The app is uninstalled while the key still names it ----

Gio.File.new_for_path(`${GLib.getenv('XDG_DATA_HOME')}/applications/cd-test-video.desktop`).delete(null);
let gone = false;
for (let i = 0; i < 50 && !gone; i++) {
    await settle(100);
    gone = !Gio.AppInfo.get_all().some(a => a.get_id() === 'cd-test-video.desktop');
}
check('fixture app really is gone from GIO', gone);
dlg = await openWindow();
check('uninstalled app: row says so and keeps the id',
    appRow().subtitle === 'Not installed: cd-test-video.desktop', appRow().subtitle);
check('uninstalled app: the Buttons page does not name it', held().startsWith('Does nothing'), held());
check('uninstalled app: opening the window left the key alone',
    settings.get_string('select-hold-app') === 'cd-test-video.desktop');
dlg.set_visible_page_name('more');
await settle(400);
clearButton().emit('clicked');
await settle();
check('clear empties the key', settings.get_string('select-hold-app') === '');
check('clear: row says None again', appRow().subtitle === 'None' && !clearButton().visible);

// ---- 11. Without libmanette, or without gjs ----

dlg.set_visible_page_name('controllers');
fake.callbacks.onMissing('libmanette');
await settle(400);
const only = name => ['missing', 'no-pads', 'pads', 'test'].every(g => find(dlg, g).visible === (g === name));
check('no libmanette: a clear message, and only that',
    only('missing') && textOf(find(dlg, 'missing')).includes('needs libmanette'));
check('no libmanette: says what to do after installing it',
    textOf(find(dlg, 'missing')).includes('Then press “Look again”'));
check('no libmanette: buttons can still be changed', title('south') === 'Bottom button' &&
    does('south') === 'Left click');
if (shotsDir) {
    dlg.set_default_size(640, 560);
    await settle(500);
    shot(dlg, `${shotsDir}/prefs-no-libmanette.png`);
}
const again = find(find(dlg, 'missing'), 'look-again');
again.emit('clicked');
fake.callbacks.onMissing('gjs');
await settle(1200);
check('no gjs: says that instead', only('missing') &&
    textOf(find(dlg, 'missing')).includes('the package “gjs”'), textOf(find(dlg, 'missing')));
again.emit('clicked');
await settle(1200);
check('installed now, no controller: the message goes away', only('no-pads'));
fake.callbacks.onMissing('libmanette');
again.emit('clicked');
fake.plug(XBOX);
await settle(200);
check('installed now, with a controller: it is there', padRows().length === 1 &&
    find(dlg, 'test').get_mapped() && !find(dlg, 'missing').visible);
dlg.close();
await settle(200);

// ---- 12. The real pad-client.js, with an imitated helper program ----

const line = (...values) => `${JSON.stringify(values)}\n`;
const scratch = GLib.dir_make_tmp('cd-helper-XXXXXX');
const save = (name, ...lines) => GLib.file_set_contents(`${scratch}/${name}`, lines.join(''));
save('first', line('list', [XBOX, STEAM]), line('button', 'south', true),
    line('trigger', 'lt', 0.5), line('stick', 'left', 0.8, 0));
save('second', line('button', 'south', false), line('trigger', 'lt', 0), line('stick', 'left', 0, 0),
    line('removed', [STEAM]), line('list', []));
// Says it is alive, as the real one does, and tells its process ID.
PadClient.helper = ['sh', '-c', `cd '${scratch}'; echo $$ > pid; cat first
while sleep 0.2; do
    echo '["beat"]'
    if [ -e unplug ]; then rm unplug; cat second; fi
done`];
Reader.prototype.createClient = createReal;
dlg = await openWindow();
await settle(500);
check('real client: the list arrives', padRows().length === 2 && padRows()[0].title === XBOX.name &&
    padRows()[0].subtitle === 'Working' && title('south') === 'A');
check('real client: button, trigger and stick reach the view', down('test-south') &&
    find(dlg, 'test-lt-bar').fraction === 0.5 && status().includes('Left stick moved'), status());
save('unplug', '');
await settle(800);
check('real client: unplug lets go of all and shows the empty page', !down('test-south') &&
    find(dlg, 'test-lt-bar').fraction === 0 && status() === 'Press a button or move a stick' &&
    only('no-pads'), status());
find(find(dlg, 'no-pads'), 'look-again').emit('clicked');
await settle(800);
check('real client: "Look again" finds it', padRows().length === 2 && down('test-south'));
const helperPid = new TextDecoder().decode(GLib.file_get_contents(`${scratch}/pid`)[1]).trim();
const helperRuns = () => GLib.file_test(`/proc/${helperPid}/cmdline`, GLib.FileTest.EXISTS);
const ranUntilNow = helperRuns();
dlg.close();
await settle(500);
check('real client: the helper is gone after the window closed', ranUntilNow && !helperRuns(), helperPid);
for (const name of ['pid', 'first', 'second'])
    GLib.unlink(`${scratch}/${name}`);
GLib.rmdir(scratch);

// ---- 13. Keyboard, names for screen readers, narrow width ----

Reader.prototype.createClient = createFake;
dlg = await openWindow();
fake.plug(XBOX);
await setMap({south: 'escape', east: 'click', lt: 'slow-pointer', rt: 'app-grid'});
settings.set_string('select-hold-app', 'cd-test-music.desktop');   // so the clear button is shown

// Not a Tab-key walk: in this hidden window (no keyboard, never "active") a
// scripted Tab walk gets stuck on the first switch row, so it proves nothing.
// This checks the part the extension controls: each control is on screen,
// enabled and able to hold the keyboard focus.
const controls = {
    buttons: [...Object.keys(DEFAULTS).map(b => `button-${b}`), 'reset-south', 'swap', 'reset-buttons'],
    movement: [...Object.keys(spins), ...switches.movement, 'reset-movement'],
    more: [...switches.more, 'select-hold-app-clear', 'select-hold-app-choose'],
};
const focusInside = widget => {
    for (let f = dlg.get_focus(); f; f = f.get_parent()) {
        if (f === widget)
            return true;
    }
    return false;
};
for (const [page, wanted] of Object.entries(controls)) {
    dlg.set_visible_page_name(page);
    await settle(400);
    const unfocusable = wanted.filter(name => {
        const widget = find(dlg, name);
        widget.grab_focus();
        return !widget.get_mapped() || !widget.get_sensitive() || !focusInside(widget);
    });
    check(`keyboard: every control on ${page} can take the focus`, unfocusable.length === 0,
        unfocusable.join(','));
}
check('icon buttons say what they do',
    find(dlg, 'select-hold-app-clear').tooltip_text === 'Choose no app' &&
    find(dlg, 'reset-south').tooltip_text === 'Reset A to: Left click', find(dlg, 'reset-south').tooltip_text);
dlg.set_visible_page_name('buttons');
await settle(400);
find(dlg, 'reset-south').grab_focus();
find(dlg, 'reset-south').emit('clicked');
await settle();
check('keyboard: the focus stays on the row after its reset button hides', focusInside(row('south')));
row('south').activate();
await settle(600);
check('keyboard: the choice page starts at the present action', focusInside(find(dlg, 'action-click')));
dlg.pop_subpage();
await settle(500);
check('keyboard: after it the focus is on the same button', focusInside(row('south')));

fake.plug(PLAIN, STEAM, ODD);   // the longest texts
dlg.set_default_size(360, 800);
await settle(500);
const clipped = [];
for (const page of Object.keys(PAGES)) {
    dlg.set_visible_page_name(page);
    await settle(400);
    const least = find(dlg, page).measure(Gtk.Orientation.HORIZONTAL, -1)[0];
    if (least > 360 || dlg.get_width() > 360)
        clipped.push(`${page}: needs ${least}, window ${dlg.get_width()}`);
}
check('narrow: every page fits in 360 pixels', clipped.length === 0, clipped.join(' | '));

// ---- 14. Screenshots (only when asked) ----

function shot(win, path) {
    const paintable = new Gtk.WidgetPaintable({widget: win});
    const snapshot = new Gtk.Snapshot();
    paintable.snapshot(snapshot, win.get_width(), win.get_height());
    const node = snapshot.to_node();
    const texture = win.get_native().get_renderer().render_texture(node, null);
    texture.save_to_png(path);
    print(`saved ${GLib.path_get_basename(path)}`);
}

if (shotsDir) {
    await setMap({lt: 'slow-pointer', rt: 'app-grid'});
    // [file, page, controllers, width, height]
    const shots = [
        ['controllers', 'controllers', [XBOX, STEAM], 640, 900],
        ['buttons', 'buttons', [XBOX], 640, 1860],
        ['movement', 'movement', [XBOX], 640, 680],
        ['more', 'more', [XBOX], 640, 730],
        ['controllers-narrow', 'controllers', [DUALSENSE, STEAM, ODD], 360, 1060],
        ['buttons-narrow', 'buttons', [PLAIN], 360, 2100],
        ['movement-narrow', 'movement', [XBOX], 360, 840],
        ['more-narrow', 'more', [PLAIN], 360, 940],
        ['empty', 'controllers', [], 640, 560],
    ];
    for (const [file, page, devices, width, height] of shots) {
        fake.plug(...devices);
        if (file === 'buttons-narrow')
            await setMap({south: 'middle-click', lt: 'slow-pointer', rt: 'app-grid'});
        dlg.set_default_size(width, height);
        dlg.set_visible_page_name(page);
        find(dlg, page).scroll_to_top();
        if (page === 'controllers' && devices.length) {
            press('south', true);
            press('lb', true);
            press('up', true);
            press('rs', true);
            fake.callbacks.onTrigger('rt', 0.6);
            fake.callbacks.onStick('left', 0.6, -0.5);
        }
        dlg.set_focus(null);
        await settle(700);
        shot(dlg, `${shotsDir}/prefs-${file}.png`);
    }
    dlg.set_visible_page_name('buttons');
    fake.plug(XBOX);
    for (const [file, width, height] of [['choice', 640, 1900], ['choice-narrow', 360, 2100]]) {
        dlg.set_default_size(width, height);
        row('lt').activate();
        await settle(900);
        shot(dlg, `${shotsDir}/prefs-${file}.png`);
        dlg.pop_subpage();
        await settle(600);
    }
}

finish();
