// SPDX-License-Identifier: GPL-2.0-or-later
//
// Stand-in for logind and GDM on the test's private system bus, so a test never
// talks to the real ones. It answers only what gnome-shell and the extension ask:
// which session is this, is it in front, and is there a GDM (asked before
// gnome-shell makes a lock or login screen).
//
// Extra for the test: SetActive(b) on the session object plays a switch to
// another user.

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

const SESSION_PATH = '/org/freedesktop/login1/session/cdtest';

const MANAGER_XML = `<node><interface name="org.freedesktop.login1.Manager">
    <method name="GetSession">
        <arg type="s" direction="in"/><arg type="o" direction="out"/>
    </method>
    <method name="GetUser">
        <arg type="u" direction="in"/><arg type="o" direction="out"/>
    </method>
</interface></node>`;

const SESSION_XML = `<node><interface name="org.freedesktop.login1.Session">
    <property name="Id" type="s" access="read"/>
    <property name="Active" type="b" access="read"/>
    <property name="Class" type="s" access="read"/>
    <property name="Remote" type="b" access="read"/>
    <property name="State" type="s" access="read"/>
    <method name="SetLockedHint"><arg type="b" direction="in"/></method>
    <method name="SetActive"><arg type="b" direction="in"/></method>
</interface></node>`;

const GDM_XML = `<node><interface name="org.gnome.DisplayManager.Manager">
    <property name="Version" type="s" access="read"/>
    <method name="RegisterSession"><arg type="a{sv}" direction="in"/></method>
    <method name="RegisterDisplay"/>
</interface></node>`;

const bus = Gio.bus_get_sync(Gio.BusType.SYSTEM, null);

function serve(xml, path, implementation) {
    const object = Gio.DBusExportedObject.wrapJSObject(xml, implementation);
    object.export(bus, path);
    return object;
}

const session = {
    Id: 'cdtest',
    Active: true,
    Class: 'user',
    Remote: false,
    State: 'active',
    SetLockedHint() {},
    SetActive(active) {
        this.Active = active;
        for (const object of sessionObjects)
            object.emit_property_changed('Active', GLib.Variant.new_boolean(active));
    },
};

const sessionObjects = [
    serve(SESSION_XML, SESSION_PATH, session),
    serve(SESSION_XML, '/org/freedesktop/login1/session/auto', session),
];

serve(MANAGER_XML, '/org/freedesktop/login1', {
    GetSession: () => SESSION_PATH,
    GetUser: () => '/org/freedesktop/login1/user/cdtest',
});

serve(GDM_XML, '/org/gnome/DisplayManager/Manager', {
    Version: '48.0',
    RegisterSession() {},
    RegisterDisplay() {},
});

for (const name of ['org.freedesktop.login1', 'org.gnome.DisplayManager'])
    Gio.bus_own_name_on_connection(bus, name, Gio.BusNameOwnerFlags.NONE, null, null);

new GLib.MainLoop(null, false).run();
