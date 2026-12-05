#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-2.0-or-later
#
# Runs the extension inside its own hidden GNOME Shell and checks what it does.
# Nothing on your desktop is touched: the shell has no window, a private HOME,
# private settings and private D-Bus buses, all in a temporary folder.
#
#   tests/run.sh                 all passes
#   tests/run.sh desktop         the normal desktop and the lock screen mode
#   tests/run.sh no-manette      libmanette cannot be loaded
#   tests/run.sh gdm             the login screen (gnome-shell --mode=gdm)
#   tests/run.sh size            the on-screen keyboard on small and large screens
#   tests/run.sh prefs           the settings window (prefs-test.sh)
#
# No pass creates an input device. The controllers are made-up objects in the helper
# program of the hidden shell, so a desktop that is running next to it never sees
# them. Real controllers of this computer cannot change a result.
#
#   CD_LOGIND=fake|real|auto     who says "this session is in front" (default auto:
#                                the real logind if it can be asked safely, else a
#                                stand-in). Only the desktop pass can use the real one.
#   CD_KEEP=1                    keep the temporary folder, to read the logs
#   CD_EXTENSION=DIR             test another copy of the extension
#   CD_TIMEOUT=600               seconds one pass may take
#
# Needs: gnome-shell, gjs, dbus-daemon, glib-compile-schemas, libmanette.
# Exit: 0 all passed, 1 something failed, 2 the test could not run.
set -euo pipefail

here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
extension=${CD_EXTENSION:-$here/../extension}
test_uuid=joydesk-test@devwebeloper.github.io
known_versions=' 48 49 50 51 '

die() { echo "run.sh: $*" >&2; exit 2; }

for tool in gnome-shell gjs dbus-daemon gdbus setsid timeout awk; do
    command -v "$tool" >/dev/null || die "$tool is not installed"
done

# Debian keeps this one out of PATH when only the library is installed.
compile_schemas=$(command -v glib-compile-schemas ||
    ls /usr/lib/*/glib-2.0/glib-compile-schemas 2>/dev/null | head -n 1 || true)
[[ -n $compile_schemas ]] || die 'glib-compile-schemas is not installed'

# D-Bus refuses a user id that has no name, which happens in containers.
id -un >/dev/null 2>&1 || die "user id $(id -u) has no entry in /etc/passwd, D-Bus needs one"

uuid=$(sed -n 's/.*"uuid" *: *"\([^"]*\)".*/\1/p' "$extension/metadata.json")
[[ -n $uuid ]] || die "no uuid in $extension/metadata.json"

version=$(gnome-shell --version)
major=${version//[^0-9.]/}
major=${major%%.*}
[[ $known_versions == *" $major "* ]] ||
    echo "note: this test has not been written for GNOME $major"
for option in --headless --virtual-monitor --wayland-display --no-x11; do
    gnome-shell --help | grep -q -- "$option" || die "$version has no $option option"
done

# --- sandbox ----------------------------------------------------------------

# Short on purpose: a socket path must fit in 108 bytes.
sandbox=$(mktemp -d /tmp/cdt.XXXXXX)
pids=()
groups=()

stop_all() {
    local id
    for id in ${groups[@]+"${groups[@]}"}; do
        kill -TERM -- "-$id" 2>/dev/null || true
    done
    for id in ${pids[@]+"${pids[@]}"}; do
        kill -TERM "$id" 2>/dev/null || true
    done
    for id in ${groups[@]+"${groups[@]}"}; do
        for _ in $(seq 50); do
            kill -0 -- "-$id" 2>/dev/null || break
            sleep 0.1
        done
        kill -KILL -- "-$id" 2>/dev/null || true
    done
    pids=()
    groups=()
    wait 2>/dev/null || true
}

cleanup() {
    stop_all
    if [[ ${CD_KEEP:-} ]]; then
        echo "logs kept in $sandbox"
    else
        rm -rf "$sandbox" 2>/dev/null || { sleep 1; rm -rf "$sandbox"; }
    fi
}
trap cleanup EXIT
trap 'exit 130' INT TERM

wait_for_socket() {
    for _ in $(seq 100); do
        [[ -S $1 ]] && return
        sleep 0.1
    done
    die "$1 never appeared"
}

# A bus with no services to start: only what the test puts there answers.
start_bus() {
    local socket=$1 config=$1.conf
    cat > "$config" <<EOF
<!DOCTYPE busconfig PUBLIC "-//freedesktop//DTD D-Bus Bus Configuration 1.0//EN"
 "http://www.freedesktop.org/standards/dbus/1.0/busconfig.dtd">
<busconfig>
  <type>session</type>
  <listen>unix:path=$socket</listen>
  <auth>EXTERNAL</auth>
  <policy context="default">
    <allow send_destination="*" eavesdrop="true"/>
    <allow eavesdrop="true"/>
    <allow own="*"/>
  </policy>
</busconfig>
EOF
    dbus-daemon --config-file="$config" --nofork --nopidfile 2> "$socket.log" &
    pids+=($!)
    wait_for_socket "$socket"
}

# Prints "true" if the real logind says the session we run in is in front.
real_session_active() {
    timeout 5 gdbus call --system --dest org.freedesktop.login1 \
        --object-path /org/freedesktop/login1/session/auto \
        --method org.freedesktop.DBus.Properties.Get \
        org.freedesktop.login1.Session Active 2>/dev/null | grep -o true || true
}

# The real logind is only reached through a filter that lets the hidden shell
# read its session and nothing else. Without it the shell would also tell your
# real login manager that a new display has started.
start_real_logind() {
    local socket=$1
    xdg-dbus-proxy "${DBUS_SYSTEM_BUS_ADDRESS:-unix:path=/run/dbus/system_bus_socket}" \
        "$socket" --filter \
        --call=org.freedesktop.login1=org.freedesktop.login1.Manager.GetSession \
        --call=org.freedesktop.login1=org.freedesktop.login1.Manager.GetUser \
        --call=org.freedesktop.login1=org.freedesktop.DBus.Properties.Get \
        --call=org.freedesktop.login1=org.freedesktop.DBus.Properties.GetAll \
        --broadcast=org.freedesktop.login1=org.freedesktop.DBus.Properties.PropertiesChanged@/org/freedesktop/login1/* \
        2> "$socket.log" &
    pids+=($!)
    wait_for_socket "$socket"
}

start_fake_logind() {
    local socket=$1
    start_bus "$socket"
    DBUS_SYSTEM_BUS_ADDRESS=unix:path=$socket \
        gjs -m "$here/shell-test/login-service.js" > "$socket.service.log" 2>&1 &
    pids+=($!)
    timeout 20 gdbus wait --address "unix:path=$socket" org.freedesktop.login1 2>/dev/null ||
        { cat "$socket.service.log"; die 'the stand-in logind did not start'; }
}

choose_logind() {
    local wish=${CD_LOGIND:-auto} why=
    if [[ $wish != fake ]]; then
        if [[ ! -d /run/systemd/seats ]]; then
            why='no logind here'
        elif ! command -v xdg-dbus-proxy >/dev/null; then
            why='xdg-dbus-proxy is not installed'
        elif [[ $(real_session_active) != true ]]; then
            why='the real logind has no session in front for us'
        else
            logind=real
            return
        fi
        [[ $wish == real ]] && die "cannot use the real logind: $why"
    else
        why='CD_LOGIND=fake'
    fi
    logind=fake
    logind_why=$why
}

# Everything the extension logs goes to the shell's own output. A record is a
# first line plus its JS stack; show the bad records that name the extension.
extension_errors() {
    awk -v uuid="$uuid" '
        function flush() {
            if (record ~ /JS ERROR|CRITICAL/ &&
                (index(record, uuid) || index(record, "Joydesk")))
                printf "%s", record
            record = ""
        }
        /^\(.+\): / || /^\*\* / || /^[^ ].*-(Message|WARNING|CRITICAL|DEBUG|INFO)[ :]/ { flush() }
        { record = record $0 "\n" }
        END { flush() }' "$1"
}

total_pass=0 total_fail=0 total_skip=0 failed=0

# run_pass NAME SCREEN_SIZE REAL_LOGIND_ALLOWED [gnome-shell options]
run_pass() {
    local pass=$1 screen=$2 may_be_real=$3
    shift 3
    local dir=$sandbox/$pass-$screen
    local home=$dir/home run=$dir/run out=$dir/out.txt log=$dir/shell.log
    local exts=$home/.local/share/gnome-shell/extensions
    local apps=$home/.local/share/applications
    local extra=() logind=fake logind_why='this pass always uses the stand-in'

    mkdir -p "$exts/$uuid" "$exts/$test_uuid" "$apps" "$home/.config/glib-2.0/settings"
    mkdir -m 700 "$run"
    cp -R "$extension/." "$exts/$uuid/"
    cp -R "$here/shell-test/." "$exts/$test_uuid/"
    if [[ -d $exts/$uuid/schemas ]]; then
        "$compile_schemas" --strict "$exts/$uuid/schemas" || die 'the settings schema is broken'
    fi

    # Only the test extension is on at the start: it looks at the untouched
    # shell first, then switches the real extension on by itself. Hot corners are
    # off because the pointer starts in one and would open the overview.
    # metadata.json lists only the GNOME versions the extension was run on. This
    # test is there to try the others, so the sandbox does not look at that list.
    cat > "$home/.config/glib-2.0/settings/keyfile" <<EOF
[org/gnome/shell]
enabled-extensions=['$test_uuid']
welcome-dialog-last-shown-version='99'
disable-extension-version-validation=true

[org/gnome/desktop/interface]
enable-hot-corners=false
EOF
    # With an extension manager app present the shell asks extensions.gnome.org
    # for updates and sends the list of extensions. Hide both apps.
    local id
    for id in org.gnome.Extensions com.mattjakeman.ExtensionManager; do
        printf '[Desktop Entry]\nType=Application\nName=-\nHidden=true\n' > "$apps/$id.desktop"
    done
    cat > "$apps/cd-test-app.desktop" <<EOF
[Desktop Entry]
Type=Application
Name=Stand-in app
Exec=touch $dir/app-started
EOF

    case $pass in
    no-manette)
        # An empty file found first makes every import of libmanette fail, the
        # same way a missing one does.
        mkdir "$dir/typelibs"
        : > "$dir/typelibs/Manette-0.2.typelib"
        : > "$dir/typelibs/Manette-1.typelib"
        extra+=("GI_TYPELIB_PATH=$dir/typelibs${GI_TYPELIB_PATH:+:$GI_TYPELIB_PATH}")
        ;;
    gdm)
        extra+=(GDM_GREETER_TEST=1)   # draw the login screen without a real GDM
        ;;
    esac
    [[ $pass != no-manette && ${GI_TYPELIB_PATH:-} ]] &&
        extra+=("GI_TYPELIB_PATH=$GI_TYPELIB_PATH")
    [[ ${LD_LIBRARY_PATH:-} ]] && extra+=("LD_LIBRARY_PATH=$LD_LIBRARY_PATH")
    [[ ${XDG_DATA_DIRS:-} ]] && extra+=("XDG_DATA_DIRS=$XDG_DATA_DIRS")

    [[ $may_be_real == yes ]] && choose_logind
    start_bus "$run/session-bus"
    if [[ $logind == real ]]; then
        start_real_logind "$run/system-bus"
        echo "== $pass: $version, $screen, logind: the real one (read-only)"
    else
        start_fake_logind "$run/system-bus"
        echo "== $pass: $version, $screen, logind: FAKED ($logind_why)"
    fi

    # A clean environment, so nothing points back at the desktop we run from.
    setsid env -i PATH="$PATH" LANG=C.UTF-8 LC_ALL=C.UTF-8 USER="$(id -un)" \
        HOME="$home" XDG_RUNTIME_DIR="$run" \
        XDG_CONFIG_HOME="$home/.config" XDG_DATA_HOME="$home/.local/share" \
        XDG_CACHE_HOME="$home/.cache" XDG_STATE_HOME="$home/.local/state" \
        DBUS_SESSION_BUS_ADDRESS="unix:path=$run/session-bus" \
        DBUS_SYSTEM_BUS_ADDRESS="unix:path=$run/system-bus" \
        GSETTINGS_BACKEND=keyfile GTK_A11Y=none NO_AT_BRIDGE=1 \
        CD_PASS="$pass" CD_UUID="$uuid" CD_OUT="$out" CD_DIR="$dir" CD_LOGIND="$logind" \
        ${extra[@]+"${extra[@]}"} \
        gnome-shell "$@" --headless --no-x11 --virtual-monitor "$screen" \
        --wayland-display=cdt-0 > "$log" 2>&1 &
    local shell_pid=$!
    groups+=("$shell_pid")

    local limit=$((SECONDS + ${CD_TIMEOUT:-600}))
    while ! grep -qs '^END' "$out"; do
        if ! kill -0 "$shell_pid" 2>/dev/null; then
            echo 'FAIL gnome-shell stopped before the test ended'
            failed=1
            break
        fi
        if ((SECONDS > limit)); then
            echo "FAIL no end after ${CD_TIMEOUT:-600} seconds"
            failed=1
            break
        fi
        sleep 0.5
    done
    stop_all

    local plan=0 pass_n=0 fail_n=0 skip_n=0
    if [[ -f $out ]]; then
        grep -vE '^(PLAN|END)' "$out" || true
        plan=$(sed -n 's/^PLAN //p' "$out")
        pass_n=$(grep -c '^PASS ' "$out" || true)
        fail_n=$(grep -c '^FAIL ' "$out" || true)
        skip_n=$(grep -c '^SKIP ' "$out" || true)
    else
        echo 'FAIL the test never ran. Last lines of the shell log:'
        tail -n 30 "$log"
    fi
    ((fail_n == 0)) || failed=1
    if [[ -z $plan ]] || ((plan == 0 || pass_n + fail_n + skip_n != plan)); then
        echo "FAIL $((pass_n + fail_n + skip_n)) checks ran, ${plan:-?} were planned"
        failed=1
    fi

    local errors
    errors=$(extension_errors "$log")
    if [[ $errors ]]; then
        echo "FAIL errors from the extension in the shell log:"
        printf '%s\n' "$errors" | head -n 60
        failed=1
    fi
    echo "-- $pass $screen: $pass_n passed, $fail_n failed, $skip_n skipped, $plan planned"
    echo
    total_pass=$((total_pass + pass_n))
    total_fail=$((total_fail + fail_n))
    total_skip=$((total_skip + skip_n))
}

# The settings window has its own script. Exit 77 means it could not run here.
run_prefs() {
    local out=$sandbox/prefs.txt status=0 pass_n fail_n skip_n
    echo '== prefs: the settings window'
    # It brings its own hidden shell and its own buses.
    "$here/prefs-test.sh" > "$out" 2>&1 || status=$?
    cat "$out"
    pass_n=$(grep -c '^PASS ' "$out" || true)
    fail_n=$(grep -c '^FAIL ' "$out" || true)
    skip_n=$(grep -c '^SKIP ' "$out" || true)
    if ((status == 77)); then
        echo 'SKIP the settings window test could not run here, see above'
        skip_n=$((skip_n + 1))
    elif ((status || fail_n || !pass_n)); then
        echo "FAIL the settings window test ended with $status"
        failed=1
    fi
    echo "-- prefs: $pass_n passed, $fail_n failed, $skip_n skipped"
    echo
    total_pass=$((total_pass + pass_n))
    total_fail=$((total_fail + fail_n))
    total_skip=$((total_skip + skip_n))
}

passes=("$@")
((${#passes[@]})) || passes=(desktop no-manette gdm size prefs)
for pass in "${passes[@]}"; do
    case $pass in
    desktop) run_pass desktop 1600x900 yes ;;
    no-manette) run_pass no-manette 1600x900 no ;;
    gdm) run_pass gdm 1600x900 no --mode=gdm ;;
    size)
        for screen in 1280x720 1280x800 1366x768 2560x1440; do
            run_pass size "$screen" no
        done
        ;;
    prefs) run_prefs ;;
    *) die "unknown pass '$pass' (desktop, no-manette, gdm, size, prefs)" ;;
    esac
done

((failed)) && result=FAILED || result=PASSED
echo "$result: $total_pass passed, $total_fail failed, $total_skip skipped"
exit "$failed"
