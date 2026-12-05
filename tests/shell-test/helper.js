// SPDX-License-Identifier: GPL-2.0-or-later
//
// The program that reads the controllers (extension/pad-helper.js), seen from the
// shell: which ones run, and one whose controllers are imitated.

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {UUID, waitFor} from './shell.js';

const HELPER = `${GLib.getenv('CD_DIR')}/helper`;

function read(path) {
    try {
        return new TextDecoder().decode(GLib.file_get_contents(path)[1]);
    } catch {
        return '';   // the process ended
    }
}

function copy(from, name) {
    Gio.File.new_for_path(from).copy(
        Gio.File.new_for_path(`${HELPER}/${name}`), Gio.FileCopyFlags.OVERWRITE, null, null);
}

// libmanette must never be in gnome-shell: it can loop for ever.
export const hasLibmanette = (pid = 'self') => read(`/proc/${pid}/maps`).includes('libmanette');

// The helpers that this shell started and that still run.
export function helperPids() {
    const shell = new Gio.Credentials().get_unix_pid();
    const pids = [];
    const proc = Gio.File.new_for_path('/proc').enumerate_children(
        'standard::name', Gio.FileQueryInfoFlags.NONE, null);
    for (const info of proc) {
        const pid = Number(info.get_name());
        if (!pid || !read(`/proc/${pid}/cmdline`).includes('pad-helper.js'))
            continue;
        const status = read(`/proc/${pid}/status`);
        if (status.includes(`\nPPid:\t${shell}\n`) && !status.includes('\nState:\tZ'))
            pids.push(pid);
    }
    return pids;
}

export const noHelper = () => waitFor(() => helperPids().length === 0, 3000);
export const helperReady = desk => waitFor(() => desk._pads?._run?.ready, 20000);

async function padClient() {
    const {dir} = Main.extensionManager.lookup(UUID);
    return (await import(dir.get_child('pad-client.js').get_uri())).PadClient;
}

// Call this before the extension is switched on for the first time. From then on it
// starts the helper with the imitated controllers. The controllers of this computer
// must never join in: somebody may be holding one, and a press in the middle of a
// check would look like a bug.
export async function imitateControllers() {
    const extension = `${GLib.get_user_data_dir()}/gnome-shell/extensions/${UUID}`;
    const tests = GLib.path_get_dirname(GLib.filename_from_uri(import.meta.url)[0]);
    GLib.mkdir_with_parents(HELPER, 0o755);
    copy(`${extension}/pad-helper.js`, 'pad-helper.js');
    copy(`${extension}/pad-client.js`, 'pad-client.js');
    copy(`${extension}/pads.js`, 'real-pads.js');
    copy(`${tests}/imitatedPads.js`, 'pads.js');
    copy(`${tests}/fakePad.js`, 'fakePad.js');
    plug();
    (await padClient()).helper = ['gjs', '-m', `${HELPER}/pad-helper.js`];
}

export const isImitated = pid => read(`/proc/${pid}/cmdline`).includes(`${HELPER}/`);

// The real helper with the real libmanette, started the way the extension does it.
// It may see the controllers of this computer, so nobody listens to what it says.
// Call this before imitateControllers().
export async function realHelperWorks() {
    const client = new (await padClient())({});
    client.open();
    const ready = await waitFor(() => client._run?.ready, 20000);
    const pids = helperPids();
    const inHelper = pids.length === 1 && hasLibmanette(pids[0]);
    client.close();
    const ended = await noHelper();
    return [ready && inHelper && ended && !hasLibmanette(),
        `answered ${ready}, libmanette in it ${inHelper}, ended ${ended}`];
}

/** Exactly these controllers are plugged in now: names from fakePad.js. */
export function plug(...names) {
    GLib.file_set_contents(`${HELPER}/plugged`, names.join(' '));
}

/** One line for imitatedPads.js, which lists them. */
export function order(...words) {
    const stream = Gio.File.new_for_path(`${HELPER}/orders`)
        .append_to(Gio.FileCreateFlags.NONE, null);
    stream.write_all(`${words.join(' ')}\n`, null);
    stream.close(null);
}
