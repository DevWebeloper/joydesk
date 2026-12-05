// SPDX-License-Identifier: GPL-2.0-or-later
//
// Stands in for extension/pad-helper.js in tests/pad-client-test.js.
//
//   gjs -m fake-helper.js MODE FILE [--triggers]
//
// FILE gets one more byte at every start, so that a mode can fail the first
// time only, and the test can count the starts.

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import System from 'system';

const [mode, path] = ARGV;
const file = Gio.File.new_for_path(path);
const stream = file.append_to(Gio.FileCreateFlags.NONE, null);
stream.write_all(new Uint8Array([46]), null);
stream.close(null);
const count = file.load_contents(null)[1].length;
const first = count === 1;

const PAD = {name: 'fake', vendor: '1209', product: 'fff1', usable: true, reason: '',
    family: 'unknown'};
const say = (...line) => print(JSON.stringify(line));
const every = (ms, action) => GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
    action();
    return GLib.SOURCE_CONTINUE;
});
// What libmanette does when a pad vanishes: no main loop, all the CPU.
const spin = () => {
    for (;;)
        ;
};
const hold = () => {
    say('button', 'south', true);
    say('button', 'lt', true);
    say('stick', 'left', 1, -0.5);
    if (ARGV.includes('--triggers'))
        say('trigger', 'lt', 1);
};

const loop = new GLib.MainLoop(null, false);
GLib.io_add_watch(GLib.IOChannel.unix_new(0), GLib.PRIORITY_DEFAULT, GLib.IOCondition.HUP, () => {
    loop.quit();
    return GLib.SOURCE_REMOVE;
});

if (mode === 'hang-start' && first)
    spin();
if (mode === 'always-exit' || (mode === 'long-trouble' && count <= 8))
    System.exit(3);
if (mode === 'missing') {
    say('missing');
    System.exit(0);
}

say('list', [PAD]);
switch (mode) {
case 'hang-held':
    if (first) {
        hold();
        spin();
    }
    break;
case 'hang-idle':
    if (first)
        spin();
    break;
case 'always-hang':
    hold();
    spin();
    break;
case 'exit-held':
    if (first) {
        hold();
        System.exit(3);
    }
    break;
case 'garbage':
    for (const line of ['', 'hello', '{', '5', 'null', '"beat"', '{"button":1}', '[]', '[null]',
        '["toString"]', '["constructor",1]', '["button"]', '["button","south"]',
        '["button","south",1]', '["button",["south"],true]', '["stick","up",1,1]',
        '["stick","left",1]', '["stick","left",null,0]', '["stick","left",7,0]',
        '["trigger","lb",1]', '["list",5]', '["list",[null]]', '["removed",{}]',
        'x'.repeat(1 << 20)])
        print(line);
    Gio.Subprocess.new(['head', '-c', '4096', '/dev/urandom'], 0).wait(null);
    print('');
    say('button', 'east', true);
    break;
case 'garbage-only':
    // Busy, and only nonsense from then on. That is not a sign of life.
    if (first) {
        hold();
        every(50, () => print('["beat'));
    }
    break;
case 'held':
    hold();
    break;
case 'long-trouble':
    // The ninth runs well for a while, the tenth for good.
    if (count === 9)
        every(2500, () => System.exit(3));
    break;
}

if (!(mode === 'garbage-only' && first))
    every(mode === 'held' || mode === 'garbage' ? 300 : 2000, () => say('beat'));
await loop.runAsync();
