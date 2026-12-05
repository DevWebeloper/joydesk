#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-2.0-or-later
#
# Runs prefs-test.js against extension/prefs.js inside its OWN hidden GNOME
# Shell (wayland display cdprefs-0), with a private HOME, private D-Bus (also
# the system bus) and a memory-only settings backend. It never opens a window on
# your desktop and never writes your settings.
#
#   tests/prefs-test.sh                 run the checks
#   tests/prefs-test.sh --shots DIR     also save the page screenshots in DIR
set -euo pipefail

here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
root=$(dirname "$here")
uuid=joydesk@devwebeloper.github.io
shell_data=${CD_SHELL_DATADIR:-/usr/share/gnome-shell}

if [[ ${1:-} == --session ]]; then
    # Second half: runs inside the private D-Bus session.
    export XDG_SESSION_TYPE=wayland
    GSETTINGS_BACKEND=keyfile gnome-shell --headless --no-x11 --virtual-monitor 1280x2600 \
        --wayland-display=cdprefs-0 > "$T/shell.log" 2>&1 &
    shell_pid=$!
    trap 'kill "$shell_pid" 2>/dev/null || true; wait "$shell_pid" 2>/dev/null || true' EXIT
    for _ in $(seq 1 60); do
        [[ -S $XDG_RUNTIME_DIR/cdprefs-0 ]] && break
        kill -0 "$shell_pid" 2>/dev/null || { echo 'hidden shell died:'; tail -20 "$T/shell.log"; exit 2; }
        sleep 0.5
    done
    [[ -S $XDG_RUNTIME_DIR/cdprefs-0 ]] || { echo 'hidden shell never opened its display'; exit 2; }
    sleep 3   # let the shell finish starting

    # The test only sees the hidden display, the fixture apps and the memory backend.
    libdir=$(grep -o "libdir: '[^']*'" "$shell_data/org.gnome.Shell.Extensions" | cut -d"'" -f2 || true)
    libdir=${libdir:-/usr/lib}
    inner() {   # inner PASS [command before gjs...]
        local pass=$1
        shift
        env -u DISPLAY -u G_MESSAGES_DEBUG \
            GNOME_SHELL_DATADIR="$shell_data" \
            GDK_BACKEND=wayland WAYLAND_DISPLAY=cdprefs-0 GSETTINGS_BACKEND=memory GTK_A11Y=none \
            XDG_DATA_DIRS="$T/share" LC_ALL=C LANGUAGE=C \
            GI_TYPELIB_PATH="$libdir/gnome-shell/girepository-1.0" \
            LD_LIBRARY_PATH="$libdir/gnome-shell" \
            CD_PREFS_INNER=1 CD_PREFS_PASS="$pass" CD_PREFS_EXT="$T/home/.local/share/gnome-shell/extensions/$uuid" \
            CD_SHELL_DATADIR="$shell_data" \
            "$@" gjs -m "$here/prefs-test.js" 2>> "$T/inner.err"
    }

    status=0
    inner window || status=1

    # The same window with the real helper program: once without libmanette, and once
    # with it. The second one must not see the controllers of this computer, so
    # it gets a /dev with nothing but the graphics card (for drawing).
    typelib=$(find /usr/lib* /usr/local/lib* -name 'Manette-0.2.typelib' 2>/dev/null | head -1 || true)
    if command -v bwrap >/dev/null && bwrap --dev-bind / / true 2>/dev/null; then
        if [[ -n $typelib ]]; then
            inner missing bwrap --dev-bind / / --ro-bind /dev/null "$(readlink -f "$typelib")" || status=1
            inner real bwrap --dev-bind / / --dev /dev --dev-bind-try /dev/dri /dev/dri || status=1
        else
            inner missing || status=1
            echo 'SKIP libmanette is not installed: the pass with the real one was not run'
        fi
    else
        echo 'SKIP bubblewrap does not work here: the passes with the real helper were not run'
    fi
    [[ $status -eq 0 ]] || { echo '--- test stderr (last lines) ---'; tail -25 "$T/inner.err"; }
    exit $status
fi

shots=
if [[ ${1:-} == --shots ]]; then
    shots=$(mkdir -p "$2" && cd "$2" && pwd)
fi

command -v gnome-shell >/dev/null || { echo 'gnome-shell not installed: prefs test not run'; exit 77; }
[[ -f $shell_data/org.gnome.Shell.Extensions.src.gresource ]] || { echo 'shell prefs resource not found: prefs test not run'; exit 77; }

T=$(mktemp -d "${TMPDIR:-/tmp}/cdprefs.XXXXXX")
pids=()
cleanup() {
    [[ ${#pids[@]} -eq 0 ]] || kill "${pids[@]}" 2>/dev/null || true
    # Services of the private session can still write there for a moment.
    rm -rf "$T" 2>/dev/null || { sleep 2; rm -rf "$T"; } || true
}
trap cleanup EXIT
export T
mkdir -p "$T/run" "$T/home/.config" "$T/home/.cache" "$T/home/.local/state" "$T/share"
chmod 700 "$T/run"
export HOME=$T/home XDG_CONFIG_HOME=$T/home/.config XDG_CACHE_HOME=$T/home/.cache \
    XDG_DATA_HOME=$T/home/.local/share XDG_STATE_HOME=$T/home/.local/state \
    XDG_RUNTIME_DIR=$T/run CD_PREFS_SHOTS=$shots
unset WAYLAND_DISPLAY DISPLAY DBUS_SESSION_BUS_ADDRESS

# The extension as the shell would find it: right folder name, compiled schema.
ext=$XDG_DATA_HOME/gnome-shell/extensions/$uuid
mkdir -p "$ext/schemas"
cp "$root"/extension/*.js "$ext/"
cp -r "$root/extension/prefs" "$ext/"
cp "$root"/extension/schemas/*.gschema.xml "$ext/schemas/"
glib-compile-schemas --strict "$ext/schemas"
cat > "$ext/metadata.json" <<JSON
{
    "uuid": "$uuid",
    "name": "Joydesk",
    "description": "test copy",
    "shell-version": ["48", "49", "50", "51"],
    "settings-schema": "org.gnome.shell.extensions.joydesk",
    "gettext-domain": "joydesk"
}
JSON

# Two fake apps, so the test never shows or needs the real ones. Icons, schemas
# and mime data come from the system through links; applications/ stays ours.
for d in icons glib-2.0 mime themes; do
    [[ -e /usr/share/$d ]] && ln -s "/usr/share/$d" "$T/share/$d"
done
mkdir -p "$XDG_DATA_HOME/applications"
printf '[Desktop Entry]\nType=Application\nName=Music Player\nExec=true\nIcon=audio-x-generic\n' \
    > "$XDG_DATA_HOME/applications/cd-test-music.desktop"
printf '[Desktop Entry]\nType=Application\nName=Video Player\nExec=true\nIcon=video-x-generic\n' \
    > "$XDG_DATA_HOME/applications/cd-test-video.desktop"

# A system bus of our own, with a stand-in for logind and GDM. On the real one
# the hidden shell would report to your login manager, and without any system
# bus (in a container) it crashes. An address that is already set is not
# trusted: it could be the real one.
cat > "$T/bus.conf" <<XML
<!DOCTYPE busconfig PUBLIC "-//freedesktop//DTD D-Bus Bus Configuration 1.0//EN"
 "http://www.freedesktop.org/standards/dbus/1.0/busconfig.dtd">
<busconfig>
  <type>session</type>
  <listen>unix:path=$T/run/system-bus</listen>
  <policy context="default">
    <allow send_destination="*" eavesdrop="true"/>
    <allow eavesdrop="true"/>
    <allow own="*"/>
  </policy>
</busconfig>
XML
export DBUS_SYSTEM_BUS_ADDRESS=unix:path=$T/run/system-bus
dbus-daemon --config-file="$T/bus.conf" --nofork --nopidfile 2> "$T/bus.log" &
pids+=($!)
for _ in $(seq 1 50); do
    [[ -S $T/run/system-bus ]] && break
    sleep 0.1
done
GSETTINGS_BACKEND=memory gjs -m "$here/shell-test/login-service.js" > "$T/login-service.log" 2>&1 &
pids+=($!)
timeout 20 gdbus wait --address "$DBUS_SYSTEM_BUS_ADDRESS" org.freedesktop.login1 ||
    { cat "$T/bus.log" "$T/login-service.log"; echo 'the stand-in login service did not start'; exit 2; }

set +e
# Services the shell wakes up on the private bus are noisy; keep that out of the way.
timeout 300 dbus-run-session -- bash "${BASH_SOURCE[0]}" --session 2> "$T/session.err"
status=$?
set -e
[[ $status -eq 0 ]] || { echo '--- hidden shell log (last lines) ---'; tail -15 "$T/shell.log" 2>/dev/null || true; echo '--- session stderr (last lines) ---'; tail -10 "$T/session.err" 2>/dev/null || true; }
exit $status
