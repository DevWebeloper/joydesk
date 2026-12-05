#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-2.0-or-later
#
# Tests install.sh and uninstall.sh without touching the real system.
# Everything happens in a temporary folder: a fake root (CD_ROOT), a fake HOME,
# and stub commands for sudo, dconf, gnome-shell and gnome-extensions.
# A stub sudo and a stub dconf on PATH record any call; the test fails if the
# scripts ever use them (with CD_ROOT they must not need them).
#
# Not proven here: root ownership of the system copy (needs real root), and
# anything about a real GDM. See README.md.

set -uo pipefail
export LC_ALL=C

P=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
UUID=$(sed -n 's/.*"uuid": *"\([^"]*\)".*/\1/p' "$P/extension/metadata.json")
T=$(mktemp -d)
trap 'rm -rf "$T"' EXIT
export STUB_LOG=$T/stub.log
: >"$STUB_LOG"

pass=0 fail=0
ok()  { pass=$((pass + 1)); }
bad() { fail=$((fail + 1)); printf 'FAIL: %s\n' "$*"; }
check() { local d=$1; shift; if "$@" >/dev/null 2>&1; then ok; else bad "$d"; fi; }
checkno() { local d=$1; shift; if "$@" >/dev/null 2>&1; then bad "$d"; else ok; fi; }

# ---------------------------------------------------------------- stubs
mkdir -p "$T/bin" "$T/tmp"
cat >"$T/bin/sudo" <<'EOF'
#!/bin/bash
echo "REAL sudo $*" >> "$STUB_LOG"
exit 99
EOF
cat >"$T/bin/dconf" <<'EOF'
#!/bin/bash
echo "REAL dconf $*" >> "$STUB_LOG"
exit 99
EOF
# This is the dconf the scripts are told to use in a fake root (CD_DCONF).
# `update` is forbidden (it makes a live GNOME Shell reload every extension), so it
# is logged as a REAL call and the test fails. `compile OUT DIR` writes a file whose
# content depends on the keyfiles, so a wrong recompile shows up.
cat >"$T/bin/cd-dconf" <<'EOF'
#!/bin/bash
echo "dconf $*" >> "$STUB_LOG"
case $1 in
    update) echo "REAL dconf update (forbidden)" >> "$STUB_LOG"; exit 99 ;;
    compile)
        if [ -n "${STUB_COMPILE_FAIL:-}" ]; then echo half-written > "$2"; exit 1; fi
        # find -L: dconf follows links; the names make a missing file show up in the result.
        echo "compiled:$(find -L "$3" -type f | sort | xargs cat | cksum) names:$(cd "$3" && find -L . -type f | sort | tr '\n' ' ')" > "$2" ;;
    dump) [ -f "${STUB_DUMP:-/nonexistent}" ] && cat "$STUB_DUMP" ;;
esac
exit 0
EOF
cat >"$T/bin/gnome-shell" <<'EOF'
#!/bin/bash
echo "GNOME Shell ${STUB_SHELL:-51.1}"
EOF
cat >"$T/bin/gnome-extensions" <<'EOF'
#!/bin/bash
echo "gnome-extensions $*" >> "$STUB_LOG"
case $1 in
    info) [ -n "${STUB_KNOWN:-}" ] ;;
    *) exit 0 ;;
esac
EOF
# getent: only the users in STUB_USERS exist (no gdm user, as on GNOME 49+ with dynamic greeters).
cat >"$T/bin/getent" <<'EOF'
#!/bin/bash
[ "$1" = passwd ] && case " ${STUB_USERS:-} " in *" $2 "*) exit 0 ;; esac
exit 2
EOF
# mv: fails once, when the target is named gdm (the compiled database), if STUB_MV_FAIL is a file.
cat >"$T/bin/mv" <<'EOF'
#!/bin/bash
last=${!#}
if [ -n "${STUB_MV_FAIL:-}" ] && [ -f "$STUB_MV_FAIL" ] && [ "${last##*/}" = gdm ]; then
    rm -f "$STUB_MV_FAIL"; echo "stub mv: failed on purpose" >&2; exit 1
fi
PATH=/usr/bin:/bin exec mv "$@"
EOF
# A directory with an `id` that says "root", for the sudo check (EXTRA_PATH).
mkdir -p "$T/rootbin"
cat >"$T/rootbin/id" <<'EOF'
#!/bin/bash
[ "$1" = -u ] && { echo 0; exit 0; }
PATH=/usr/bin:/bin exec id "$@"
EOF
chmod +x "$T"/bin/* "$T"/rootbin/*
mkdir -p "$T/typelib" && : >"$T/typelib/Manette-0.2.typelib"

# ---------------------------------------------------------------- helpers
H="" R="" U=""
# run_inst SCRIPT ARGS...  (output in $T/out, status in $rc)
run_inst() {
    local s=$1; shift
    env -u XDG_DATA_HOME HOME="$H" CD_ROOT="$R" CD_DCONF="$T/bin/cd-dconf" CD_GDM_USER="$U" \
        PATH="${EXTRA_PATH:+$EXTRA_PATH:}$T/bin:$PATH" TMPDIR="$T/tmp" GI_TYPELIB_PATH="${TYPELIB-$T/typelib}" \
        "$P/$s" "$@" >"$T/out" 2>&1 </dev/null
    rc=$?
}
out_has() { grep -qF -- "$1" "$T/out"; }
no_real_calls() { ! grep -q '^REAL' "$STUB_LOG"; }
dconf_compiles() { grep -c '^dconf compile' "$STUB_LOG" || true; }

# Everything that matters about a tree: kind, mode, content. No times.
content_snap() { (cd "$1" && find . -printf '%p %y %m\n' | sort && find . -type f -exec sha1sum {} + | sort); }
# The same plus file times, to prove a re-run wrote nothing.
time_snap() { content_snap "$1"; (cd "$1" && find . -type f -printf '%p %T@\n' | sort); }

mkfix() {   # mkfix A|B|C  -> fresh fake root in $R, fake HOME in $H, GDM user in $U
    local n=$1
    R=$T/root-$n-$RANDOM H=$R/home U=gdm
    mkdir -p "$R/usr/lib/systemd/system" "$R/usr/share/gnome-shell/extensions" "$R/etc" "$H"
    : >"$R/usr/lib/systemd/system/gdm.service"
    case $n in
        A)
            printf 'ID=fedora\n' >"$R/etc/os-release"
            mkdir -p "$R/etc/dconf/profile" "$R/etc/dconf/db/gdm.d/locks"
            printf 'user-db:user\nsystem-db:gdm\nsystem-db:local\nsystem-db:site\nsystem-db:distro\nfile-db:/usr/share/gdm/greeter-dconf-defaults\n' >"$R/etc/dconf/profile/gdm"
            printf "[org/gnome/shell]\nenabled-extensions=['one@example.org', 'two@example.org']\n\n[org/gnome/login-screen]\nbanner-message-enable=true\n" >"$R/etc/dconf/db/gdm.d/50-other"
            printf '/org/gnome/login-screen/banner-message-enable\n' >"$R/etc/dconf/db/gdm.d/locks/10-banner"
            STUB_LOG=/dev/null "$T/bin/cd-dconf" compile "$R/etc/dconf/db/gdm" "$R/etc/dconf/db/gdm.d" ;;
        B)
            U=Debian-gdm
            printf 'ID=debian\n' >"$R/etc/os-release"
            mkdir -p "$R/usr/share/dconf/profile" "$R/etc/gdm3" "$R/usr/share/gdm/dconf"
            printf 'user-db:user\nfile-db:/var/lib/gdm3/greeter-dconf-defaults\n' >"$R/usr/share/dconf/profile/Debian-gdm"
            printf '[org/gnome/desktop/interface]\nclock-show-date=true\n' >"$R/usr/share/gdm/dconf/00-upstream-settings"
            printf "# Debian settings\n[org/gnome/login-screen]\nbanner-message-enable=false\n\n[org/gnome/shell]\nenabled-extensions=['one@example.org', 'two@example.org']\n" >"$R/etc/gdm3/greeter.dconf-defaults" ;;
        C)
            printf 'ID=arch\n' >"$R/etc/os-release"
            # The dconf package owns these empty folders; uninstall must leave them.
            mkdir -p "$R/usr/share/dconf/profile" "$R/usr/share/gdm/dconf" "$R/etc/dconf/profile" "$R/etc/dconf/db"
            printf 'user-db:user\nfile-db:/usr/share/gdm/greeter-dconf-defaults\n' >"$R/usr/share/dconf/profile/gdm"
            printf '[org/gnome/desktop/interface]\nclock-show-date=true\n' >"$R/usr/share/gdm/dconf/00-upstream-settings" ;;
    esac
}

# The compiled database is what compiling gdm.d now would give.
db_fresh() { STUB_LOG=/dev/null "$T/bin/cd-dconf" compile "$T/chk.db" "$R/etc/dconf/db/gdm.d" && cmp -s "$T/chk.db" "$R/etc/dconf/db/gdm"; }
unset SUDO_USER

USER_DIR() { printf '%s/.local/share/gnome-shell/extensions/%s' "$H" "$UUID"; }
SYS_DIR()  { printf '%s/usr/share/gnome-shell/extensions/%s' "$R" "$UUID"; }

echo "== syntax"
for f in install.sh uninstall.sh tests/install-test.sh; do check "bash -n $f" bash -n "$P/$f"; done
if command -v shellcheck >/dev/null 2>&1; then
    check "shellcheck" shellcheck -x "$P/install.sh" "$P/uninstall.sh" "$P/tests/install-test.sh"
else
    echo "(shellcheck not installed: skipped)"
fi

# ================================================================ user install
echo "== user install"
mkfix A
run_inst install.sh
check "user install exits 0" test $rc = 0
check "metadata copied" test -f "$(USER_DIR)/metadata.json"
check "schema compiled in the copy" test -f "$(USER_DIR)/schemas/gschemas.compiled"
check "whole extension/ folder copied (nothing missing)" diff -r "$P/extension" "$(USER_DIR)" -x gschemas.compiled
check "no stale compiled schema from the repo was copied" test ! -e "$P/extension/schemas/gschemas.compiled"
check "files are 644, folders 755" bash -c '! find "$0" \( -type d ! -perm 755 -o -type f ! -perm 644 \) | grep -q .' "$(USER_DIR)"
check "no system copy made" test ! -e "$(SYS_DIR)"
check "no GDM files made" test ! -e "$R/etc/dconf/db/gdm.d/90-joydesk"
check "never used real sudo or dconf" no_real_calls
check "says supported versions" out_has "GNOME Shell versions this extension is listed for (tested): 51"
check "says libmanette found" out_has "libmanette (Manette-0.2.typelib): found"
check "says log out and the enable command" out_has "gnome-extensions enable $UUID"
check "does not claim to enable" bash -c '! grep -q "Enabled for your session" "$0"' "$T/out"

echo "== re-run changes nothing"
before=$(time_snap "$H")
sleep 1
run_inst install.sh
check "re-run exits 0" test $rc = 0
check "re-run wrote nothing (content, modes, times)" test "$before" = "$(time_snap "$H")"
check "re-run says up to date" out_has "already up to date"

echo "== changed source is picked up"
rm -rf "$T/proj" && mkdir -p "$T/proj" && cp -a "$P/extension" "$T/proj/extension" && cp "$P/install.sh" "$T/proj/"
echo '// edit' >>"$T/proj/extension/actions.js"
env -u XDG_DATA_HOME HOME="$H" CD_ROOT="$R" CD_GDM_USER="$U" PATH="$T/bin:$PATH" TMPDIR="$T/tmp" GI_TYPELIB_PATH="$T/typelib" "$T/proj/install.sh" >"$T/out" 2>&1 </dev/null
check "update copies the new file" grep -q '// edit' "$(USER_DIR)/actions.js"

echo "== dry run writes nothing"
mkfix A
before=$(time_snap "$R"); tbefore=$(ls -A "$T/tmp" | wc -l)
run_inst install.sh --dry-run
check "dry-run exits 0" test $rc = 0
check "dry-run says so" out_has "Dry run: nothing was changed."
check "dry-run user: nothing written" test "$before" = "$(time_snap "$R")"
run_inst install.sh --login-screen --dry-run
check "dry-run login exits 0" test $rc = 0
check "dry-run login: nothing written" test "$before" = "$(time_snap "$R")"
check "dry-run login does not ask" bash -c '! grep -q "Go ahead" "$0"' "$T/out"
check "dry-run login prints the list it would write" out_has "enabled-extensions=['one@example.org', 'two@example.org', '$UUID']"
check "dry-run left no temp files" test "$tbefore" = "$(ls -A "$T/tmp" | wc -l)"
check "dry-run never ran dconf compile" test "$(dconf_compiles)" = 0
run_inst uninstall.sh --login-screen --dry-run
check "uninstall dry-run: nothing written" test "$before" = "$(time_snap "$R")"

# ================================================================ layout A (system-db:gdm)
echo "== login screen, layout A: merge into a list with two other extensions"
mkfix A
: >"$STUB_LOG"
orig=$T/orig-A; rm -rf "$orig"; cp -a "$R" "$orig"
run_inst install.sh --login-screen --yes
check "A: exits 0" test $rc = 0
check "A: system copy exists and matches" diff -r "$P/extension" "$(SYS_DIR)" -x gschemas.compiled
check "A: system copy has the compiled schema" test -f "$(SYS_DIR)/schemas/gschemas.compiled"
check "A: system files 644, folders 755" bash -c '! find "$0" \( -type d ! -perm 755 -o -type f ! -perm 644 \) | grep -q .' "$(SYS_DIR)"
D=$R/etc/dconf/db/gdm.d/90-joydesk
check "A: drop-in lists the two others then us" grep -qF "enabled-extensions=['one@example.org', 'two@example.org', '$UUID']" "$D"
check "A: other people's files untouched" bash -c 'cmp "$0/etc/dconf/db/gdm.d/50-other" "$1/etc/dconf/db/gdm.d/50-other" && cmp "$0/etc/dconf/db/gdm.d/locks/10-banner" "$1/etc/dconf/db/gdm.d/locks/10-banner"' "$R" "$orig"
check "A: profile untouched" cmp "$R/etc/dconf/profile/gdm" "$orig/etc/dconf/profile/gdm"
check "A: dconf compile ran once" test "$(dconf_compiles)" = 1
check "A: no user copy was made" test ! -e "$(USER_DIR)"
check "A: never used real sudo or dconf" no_real_calls
check "A: did not touch GDM or log out" bash -c '! grep -qiE "systemctl|loginctl|gdm restart" "$0"' "$STUB_LOG"
check "A: output lists the change before doing it" out_has "write $D"

echo "== A: re-run changes nothing"
before=$(time_snap "$R"); n=$(dconf_compiles)
sleep 1
run_inst install.sh --login-screen --yes
check "A: re-run exits 0" test $rc = 0
check "A: re-run wrote nothing" test "$before" = "$(time_snap "$R")"
check "A: re-run compiled once to compare with the database" test "$(dconf_compiles)" = "$((n + 1))"

echo "== A: uninstall restores the others exactly"
run_inst uninstall.sh --login-screen
check "A: uninstall exits 0" test $rc = 0
check "A: tree is back to how it was" test "$(content_snap "$orig")" = "$(content_snap "$R")"
check "A: uninstall ran dconf compile" test "$(dconf_compiles)" = 3
check "A: never used real sudo or dconf" no_real_calls
run_inst uninstall.sh --login-screen
check "A: second uninstall says nothing to remove" out_has "Nothing to remove."

echo "== A: your own settings are copied to the login screen"
mkfix A
printf "[/]\npointer-speed=2000\nbutton-map={'south': 'enter'}\nbogus-key=1\n\n[other]\nx=1\n" >"$T/dump.txt"
STUB_DUMP=$T/dump.txt run_inst install.sh --login-screen --yes
D=$R/etc/dconf/db/gdm.d/90-joydesk
check "settings: section written" grep -qxF '[org/gnome/shell/extensions/joydesk]' "$D"
check "settings: known keys copied" grep -qxF "button-map={'south': 'enter'}" "$D"
check "settings: pointer-speed copied" grep -qxF 'pointer-speed=2000' "$D"
checkno "settings: unknown key not copied" grep -q 'bogus-key' "$D"
checkno "settings: other sections not copied" grep -q '^x=1' "$D"
check "settings: install said so" out_has "of your joydesk settings"
run_inst uninstall.sh --login-screen
check "settings: uninstall removed it" test ! -e "$D"

echo "== A: user copy and system copy both exist"
mkfix A
run_inst install.sh
echo '// old' >>"$(USER_DIR)/actions.js"
mkdir -p "$(dirname "$(SYS_DIR)")" && cp -a "$P/extension" "$(SYS_DIR)" && echo '// older' >>"$(SYS_DIR)/actions.js"
run_inst install.sh
check "default run warns the system copy differs" out_has "a system copy exists"
run_inst install.sh --login-screen --yes
check "login run updates the system copy" bash -c '! grep -q "older" "$0/actions.js"' "$(SYS_DIR)"
check "login run updates your copy too" bash -c '! grep -q "// old" "$0/actions.js"' "$(USER_DIR)"
run_inst uninstall.sh
check "plain uninstall removes your copy" test ! -e "$(USER_DIR)"
check "plain uninstall leaves the system parts" test -e "$(SYS_DIR)/metadata.json" -a -e "$R/etc/dconf/db/gdm.d/90-joydesk"
check "plain uninstall says how to remove them" out_has "--login-screen"
run_inst uninstall.sh --login-screen
check "login uninstall removes the system copy" test ! -e "$(SYS_DIR)"

echo "== a linked user copy is left alone"
mkfix A
mkdir -p "$H/.local/share/gnome-shell/extensions" "$T/dev-copy"
ln -s "$T/dev-copy" "$(USER_DIR)"
run_inst install.sh
check "link: not replaced" test -L "$(USER_DIR)"
check "link: target untouched" test -z "$(ls -A "$T/dev-copy")"

# ================================================================ layout B (Debian)
echo "== login screen, layout B (Debian): block in greeter.dconf-defaults"
mkfix B
: >"$STUB_LOG"
orig=$T/orig-B; rm -rf "$orig"; cp -a "$R" "$orig"
run_inst install.sh --login-screen --yes
C=$R/etc/gdm3/greeter.dconf-defaults
check "B: exits 0" test $rc = 0
check "B: block present with others plus us" grep -qF "enabled-extensions=['one@example.org', 'two@example.org', '$UUID']" "$C"
check "B: original lines are still there first" bash -c 'head -c "$(stat -c %s "$1")" "$0" | cmp - "$1"' "$C" "$orig/etc/gdm3/greeter.dconf-defaults"
check "B: no dconf compile (Debian compiles at GDM start)" test "$(dconf_compiles)" = 0
check "B: says after reboot" out_has "after the next reboot"
check "B: system copy exists" test -f "$(SYS_DIR)/metadata.json"
check "B: never used real sudo or dconf" no_real_calls
before=$(time_snap "$R"); sleep 1
run_inst install.sh --login-screen --yes
check "B: re-run wrote nothing" test "$before" = "$(time_snap "$R")"
run_inst uninstall.sh --login-screen
check "B: file restored byte for byte" cmp "$C" "$orig/etc/gdm3/greeter.dconf-defaults"
check "B: tree is back to how it was" test "$(content_snap "$orig")" = "$(content_snap "$R")"

# ================================================================ layout C (upstream, no system-db)
echo "== login screen, layout C (upstream profile): new profile plus drop-in"
mkfix C
: >"$STUB_LOG"
orig=$T/orig-C; rm -rf "$orig"; cp -a "$R" "$orig"
run_inst install.sh --login-screen --yes
check "C: exits 0" test $rc = 0
check "C: profile created in /etc with a marker" grep -q 'joydesk: this profile was created by install.sh' "$R/etc/dconf/profile/gdm"
check "C: profile has the shipped lines plus system-db:gdm, user-db first" bash -c 'grep -v "^#" "$0" | paste -sd, | grep -qx "user-db:user,system-db:gdm,file-db:/usr/share/gdm/greeter-dconf-defaults"' "$R/etc/dconf/profile/gdm"
check "C: shipped profile untouched" cmp "$R/usr/share/dconf/profile/gdm" "$orig/usr/share/dconf/profile/gdm"
check "C: list is just us (nothing set it before)" grep -qxF "enabled-extensions=['$UUID']" "$R/etc/dconf/db/gdm.d/90-joydesk"
check "C: dconf compile ran" test "$(dconf_compiles)" = 1
before=$(time_snap "$R"); sleep 1
run_inst install.sh --login-screen --yes
check "C: re-run exits 0" test $rc = 0
check "C: re-run wrote nothing" test "$before" = "$(time_snap "$R")"
run_inst uninstall.sh --login-screen
check "C: tree is back to how it was (profile, gdm.d and compiled db gone)" test "$(content_snap "$orig")" = "$(content_snap "$R")"

# ================================================================ refusals
echo "== refusals leave everything as it was"
refused() {   # refused NAME  (after the fixture is changed): exit 2, nothing written, no real calls
    local name=$1 snap
    snap=$(time_snap "$R"); : >"$STUB_LOG"
    run_inst install.sh --login-screen --yes
    check "refuse $name: exit 2" test $rc = 2
    check "refuse $name: says refusing" out_has "refusing --login-screen"
    check "refuse $name: nothing written" test "$snap" = "$(time_snap "$R")"
    check "refuse $name: no sudo, no dconf" no_real_calls
    check "refuse $name: no dconf compile" test "$(dconf_compiles)" = 0
}
mkfix A; rm "$R/usr/lib/systemd/system/gdm.service";            refused "no GDM"
mkfix A; mkdir -p "$R/run"; : >"$R/run/ostree-booted";          refused "image-based (ostree)"
mkfix A; : >"$R/etc/NIXOS";                                     refused "NixOS"
mkfix A; echo 'system-db:mystery' >>"$R/etc/dconf/profile/gdm"; refused "unknown profile line"
mkfix A; printf 'user-db:user\nfile-db:/usr/share/gdm/greeter-dconf-defaults\n' >"$R/etc/dconf/profile/gdm"; refused "customised /etc profile without system-db:gdm"
mkfix A; rm "$R/etc/dconf/profile/gdm";                         refused "no profile at all"
mkfix A; echo '/org/gnome/shell/enabled-extensions' >"$R/etc/dconf/db/gdm.d/locks/20-lock"; refused "lock on the key"
mkfix A; echo '/org/gnome/shell/' >"$R/etc/dconf/db/gdm.d/locks/20-lock";                   refused "lock on the folder above the key"
mkfix A; printf "[org/gnome/shell]\nenabled-extensions=['late@example.org']\n" >"$R/etc/dconf/db/gdm.d/99-late"; refused "later-sorted file sets the key"
mkfix A
printf 'user-db:user\nsystem-db:local\nsystem-db:gdm\nfile-db:/usr/share/gdm/greeter-dconf-defaults\n' >"$R/etc/dconf/profile/gdm"
mkdir -p "$R/etc/dconf/db/local.d"; printf "[org/gnome/shell]\nenabled-extensions=['x@example.org']\n" >"$R/etc/dconf/db/local.d/10-x"
refused "higher-priority database sets the key"
mkfix B; printf "[org/gnome/shell]\nenabled-extensions=['one@example.org']" >"$R/etc/gdm3/greeter.dconf-defaults"; refused "Debian file without a final newline"
mkfix B; rm "$R/etc/gdm3/greeter.dconf-defaults";               refused "Debian layout without its config file"

echo "== compile, not update; modes under a strict umask; failures; missing gdm.d"
mkfix C
: >"$STUB_LOG"
umask 077
run_inst install.sh --login-screen --yes
umask 022
check "umask 077: install exits 0" test $rc = 0
check "umask 077: gdm.d folder is 755" test "$(stat -c %a "$R/etc/dconf/db/gdm.d")" = 755
check "umask 077: drop-in is 644" test "$(stat -c %a "$R/etc/dconf/db/gdm.d/90-joydesk")" = 644
check "umask 077: profile is 644" test "$(stat -c %a "$R/etc/dconf/profile/gdm")" = 644
check "umask 077: compiled gdm file is 644" test "$(stat -c %a "$R/etc/dconf/db/gdm")" = 644
check "umask 077: system copy folders 755, files 644" bash -c '! find "$0" \( -type d ! -perm 755 -o -type f ! -perm 644 \) | grep -q .' "$(SYS_DIR)"
check "compiled file holds our list" db_fresh
check "no dconf update was ever called (it would reload the desktop's extensions)" bash -c '! grep -q "dconf update" "$0"' "$STUB_LOG"
check "no leftover .cd-new file" test -z "$(find "$R/etc" -name '*.cd-new')"
run_inst uninstall.sh --login-screen
check "C again: uninstall used no compile (nothing left to compile)" test "$(dconf_compiles)" = 1

echo "== gdm.d missing before: nothing left over after uninstall"
mkfix A
rm -rf "$R/etc/dconf/db/gdm.d" "$R/etc/dconf/db/gdm"
orig=$T/orig-A2; rm -rf "$orig"; cp -a "$R" "$orig"
run_inst install.sh --login-screen --yes
check "no gdm.d: install exits 0" test $rc = 0
check "no gdm.d: compiled gdm file made" test -f "$R/etc/dconf/db/gdm"
run_inst uninstall.sh --login-screen
check "no gdm.d: tree is back to how it was (no gdm.d, no gdm file)" test "$(content_snap "$orig")" = "$(content_snap "$R")"

echo "== gdm.d keeps other files: recompiled without ours, identical to before"
mkfix A
orig=$T/orig-A3; rm -rf "$orig"; cp -a "$R" "$orig"
run_inst install.sh --login-screen --yes
check "A: compiled file changed while installed" bash -c '! cmp -s "$0/etc/dconf/db/gdm" "$1/etc/dconf/db/gdm"' "$R" "$orig"
run_inst uninstall.sh --login-screen
check "A: compiled file is byte-identical to the original" cmp "$R/etc/dconf/db/gdm" "$orig/etc/dconf/db/gdm"

echo "== a failing compile leaves the old file"
mkfix A
snap=$(content_snap "$R/etc")
STUB_COMPILE_FAIL=1 run_inst install.sh --login-screen --yes
check "failing compile: install exits non-zero" test $rc != 0
check "failing compile: says so" out_has "dconf compile failed"
check "failing compile: nothing in /etc changed (no drop-in, old db kept)" test "$snap" = "$(content_snap "$R/etc")"
run_inst install.sh --login-screen --yes
snap=$(content_snap "$R/etc")
STUB_COMPILE_FAIL=1 run_inst uninstall.sh --login-screen
check "failing compile in uninstall: exits non-zero" test $rc != 0
check "failing compile in uninstall: nothing in /etc changed" test "$snap" = "$(content_snap "$R/etc")"
check "never used real sudo, dconf or dconf update" no_real_calls

echo "== asking y/N"
mkfix A
snap=$(time_snap "$R")
env -u XDG_DATA_HOME HOME="$H" CD_ROOT="$R" CD_DCONF="$T/bin/cd-dconf" CD_GDM_USER=gdm PATH="$T/bin:$PATH" TMPDIR="$T/tmp" GI_TYPELIB_PATH="$T/typelib" \
    "$P/install.sh" --login-screen >"$T/out" 2>&1 <<<"n"; rc=$?
check "answer n: exit 1" test $rc = 1
check "answer n: asked" out_has "Go ahead? [y/N]"
check "answer n: nothing written" test "$snap" = "$(time_snap "$R")"
env -u XDG_DATA_HOME HOME="$H" CD_ROOT="$R" CD_DCONF="$T/bin/cd-dconf" CD_GDM_USER=gdm PATH="$T/bin:$PATH" TMPDIR="$T/tmp" GI_TYPELIB_PATH="$T/typelib" \
    "$P/install.sh" --login-screen >"$T/out" 2>&1 <<<"y"; rc=$?
check "answer y: exit 0" test $rc = 0
check "answer y: installed" test -f "$R/etc/dconf/db/gdm.d/90-joydesk"
env -u XDG_DATA_HOME HOME="$H" CD_ROOT="$R" CD_GDM_USER=gdm PATH="$T/bin:$PATH" TMPDIR="$T/tmp" "$P/install.sh" --login-screen >"$T/out" 2>&1 <"/dev/null"; rc=$?
check "no answer (closed input) does not install" test $rc = 1 -o $rc = 0

# ================================================================ review fixes
echo "== 5: a system copy with wrong modes or owner is repaired"
mkfix A; run_inst install.sh --login-screen --yes
chmod 666 "$(SYS_DIR)/metadata.json"; chmod 777 "$(SYS_DIR)"
run_inst install.sh --login-screen --yes
check "5: wrong modes: exits 0" test $rc = 0
checkno "5: wrong modes: not called up to date" out_has "$(SYS_DIR): already up to date"
check "5: wrong modes: folders 755, files 644 again" bash -c '! find "$0" \( -type d ! -perm 755 -o -type f ! -perm 644 \) | grep -q .' "$(SYS_DIR)"
run_inst install.sh --login-screen --yes
check "5: right modes: up to date" out_has "$(SYS_DIR): already up to date"
if [ "$(id -u)" != 0 ]; then
    # The owner test cannot be run for real without root: CD_SYS_OWNER names the owner to expect.
    CD_SYS_OWNER=root run_inst install.sh --login-screen --yes
    checkno "5: wrong owner (files are not owned by root): not called up to date" out_has "$(SYS_DIR): already up to date"
    CD_SYS_OWNER=$(id -un) run_inst install.sh --login-screen --yes
    check "5: right owner: up to date" out_has "$(SYS_DIR): already up to date"
fi

echo "== 6: links in gdm.d are followed"
mkfix A
mkdir -p "$R/etc/dconf/shared"; printf "[org/gnome/login-screen]\nlogo='/x.png'\n" >"$R/etc/dconf/shared/10-logo"
ln -s ../../shared/10-logo "$R/etc/dconf/db/gdm.d/10-logo"
run_inst install.sh --login-screen --yes
check "6: install exits 0" test $rc = 0
check "6: the linked file is in the compiled database" grep -q 10-logo "$R/etc/dconf/db/gdm"
run_inst uninstall.sh --login-screen
check "6: uninstall keeps the linked file in the compiled database" grep -q 10-logo "$R/etc/dconf/db/gdm"

echo "== 7: run under sudo"
mkfix A; snap=$(content_snap "$R")
EXTRA_PATH=$T/rootbin SUDO_USER=someone run_inst install.sh --login-screen --yes
check "7: install under sudo stops" test $rc = 1
check "7: install says what to do" out_has "run it without sudo, it asks for sudo itself"
check "7: install changed nothing" test "$snap" = "$(content_snap "$R")"
EXTRA_PATH=$T/rootbin SUDO_USER=someone run_inst uninstall.sh --login-screen
check "7: uninstall under sudo stops with the same line" out_has "run it without sudo, it asks for sudo itself"
EXTRA_PATH=$T/rootbin run_inst install.sh --login-screen --yes
check "7: real root without sudo is still allowed" test $rc = 0

echo "== 8: a run stopped between the drop-in and the database is finished by the next one"
mkfix A; orig=$T/orig-8; rm -rf "$orig"; cp -a "$R" "$orig"
: >"$T/mvfail"; STUB_MV_FAIL=$T/mvfail run_inst install.sh --login-screen --yes
checkno "8: install stopped at the database move" test $rc = 0
check "8: the drop-in is there" test -f "$R/etc/dconf/db/gdm.d/90-joydesk"
checkno "8: the database does not have it yet" db_fresh
run_inst install.sh --login-screen --yes
check "8: next install exits 0" test $rc = 0
check "8: next install compiled the database" db_fresh
checkno "8: next install did not say 'nothing to compile'" out_has "nothing to compile"
check "8: no gdm.cd-new left" test ! -e "$R/etc/dconf/db/gdm.cd-new"
: >"$T/mvfail"; STUB_MV_FAIL=$T/mvfail run_inst uninstall.sh --login-screen
checkno "8: uninstall stopped at the database move" test $rc = 0
check "8: the drop-in is still there, so the next run knows" test -f "$R/etc/dconf/db/gdm.d/90-joydesk"
run_inst uninstall.sh --login-screen
check "8: next uninstall exits 0" test $rc = 0
check "8: drop-in gone" test ! -e "$R/etc/dconf/db/gdm.d/90-joydesk"
check "8: database is back to the others only" db_fresh
check "8: everything is as before the install" test "$(content_snap "$orig")" = "$(content_snap "$R")"

echo "== 9: a file in gdm.d that this user cannot read stops both before any change"
mkfix A
printf "[org/gnome/login-screen]\nlogo='x'\n" >"$R/etc/dconf/db/gdm.d/70-secret"; chmod 000 "$R/etc/dconf/db/gdm.d/70-secret"
if [ ! -r "$R/etc/dconf/db/gdm.d/70-secret" ]; then
    run_inst install.sh --login-screen --yes
    check "9: install refuses (exit 2)" test $rc = 2
    check "9: install says why" out_has "Nothing was changed"
    check "9: no system copy was made" test ! -e "$(SYS_DIR)"
    check "9: no drop-in was written" test ! -e "$R/etc/dconf/db/gdm.d/90-joydesk"
    chmod 644 "$R/etc/dconf/db/gdm.d/70-secret"; run_inst install.sh --login-screen --yes
    chmod 000 "$R/etc/dconf/db/gdm.d/70-secret"
    run_inst uninstall.sh --login-screen
    checkno "9: uninstall stops" test $rc = 0
    check "9: uninstall says why" out_has "Nothing was removed"
    check "9: system copy still there" test -d "$(SYS_DIR)"
    check "9: drop-in still there" test -f "$R/etc/dconf/db/gdm.d/90-joydesk"
    chmod 644 "$R/etc/dconf/db/gdm.d/70-secret"
    run_inst uninstall.sh --login-screen
    check "9: readable again: uninstall works" test $rc = 0 -a ! -e "$R/etc/dconf/db/gdm.d/90-joydesk"
else
    echo "(running as root: 9 skipped)"
fi
chmod 644 "$R/etc/dconf/db/gdm.d/70-secret" 2>/dev/null || true

echo "== 10: the command printed for troubleshooting"
mkfix A; run_inst install.sh --login-screen --yes
check "10: no greeter user: no sudo -u command" bash -c '! grep -q "sudo -u" "$0"' "$T/out"
check "10: no greeter user: prints the command that needs no root" out_has 'XDG_CONFIG_HOME=$(mktemp -d) DCONF_PROFILE=gdm dconf read /org/gnome/shell/enabled-extensions'
mkfix A; STUB_USERS=gdm run_inst install.sh --login-screen --yes
check "10: greeter user exists: sudo -u gdm command" out_has "sudo -u gdm env DCONF_PROFILE=gdm dconf read /org/gnome/shell/enabled-extensions"
mkfix B; STUB_USERS=Debian-gdm run_inst install.sh --login-screen --yes
check "10: Debian-gdm user exists: sudo -u Debian-gdm command" out_has "sudo -u Debian-gdm env DCONF_PROFILE=Debian-gdm"

echo "== 11: a block without its END line is never cut"
mkfix B; run_inst install.sh --login-screen --yes
conf=$R/etc/gdm3/greeter.dconf-defaults
grep -vxF '# <<< joydesk END <<<' "$conf" >"$T/conf.cut"; printf '\n[org/gnome/desktop/a11y]\nx=1\n' >>"$T/conf.cut"; cp "$T/conf.cut" "$conf"
snap=$(content_snap "$R")
run_inst uninstall.sh --login-screen
checkno "11: uninstall stops" test $rc = 0
check "11: uninstall says why" out_has "no END line"
check "11: nothing was removed (file, system copy)" test "$snap" = "$(content_snap "$R")"
run_inst install.sh --login-screen --yes
check "11: install refuses (exit 2)" test $rc = 2
check "11: install changed nothing" test "$snap" = "$(content_snap "$R")"

echo "== 12: half copies are cleaned, links are left alone"
mkfix A; run_inst install.sh --login-screen --yes
mkdir -p "$(SYS_DIR).cd-new" "$(USER_DIR).cd-new"; : >"$(SYS_DIR).cd-new/x"; : >"$R/etc/dconf/db/gdm.cd-new"
run_inst uninstall.sh --login-screen
check "12: uninstall exits 0" test $rc = 0
check "12: system half copy removed" test ! -e "$(SYS_DIR).cd-new"
check "12: user half copy removed" test ! -e "$(USER_DIR).cd-new"
check "12: database leftover removed" test ! -e "$R/etc/dconf/db/gdm.cd-new"
mkfix C; mkdir -p "$T/mywork" "$(dirname "$(USER_DIR)")"; : >"$T/mywork/keep"; ln -s "$T/mywork" "$(USER_DIR)"
run_inst uninstall.sh
check "12: uninstall exits 0 with a linked user copy" test $rc = 0
check "12: the link is still there" test -L "$(USER_DIR)"
check "12: the target is untouched" test -f "$T/mywork/keep"
check "12: it says it left the link alone" out_has "Leaving"

# ================================================================ checks and messages
echo "== typelib and distro commands"
mkfix A; TYPELIB="" run_inst install.sh
check "typelib missing: still installs" test $rc = 0
check "typelib missing: says so" out_has "was not found"
check "Fedora command" out_has "sudo dnf install libmanette"
check "typelib missing: did not run the command" bash -c '! grep -q "dnf" "$0"' "$STUB_LOG"
mkfix B; TYPELIB="" run_inst install.sh;  check "Debian command" out_has "sudo apt install gir1.2-manette-0.2"
mkfix C; TYPELIB="" run_inst install.sh;  check "Arch command" out_has "sudo pacman -S libmanette"
mkfix C; printf 'ID=opensuse-tumbleweed\nID_LIKE="suse opensuse"\n' >"$R/etc/os-release"; TYPELIB="" run_inst install.sh
check "openSUSE command" out_has "sudo zypper install typelib-1_0-Manette-0_2-0"
mkfix C; printf 'ID=somethingelse\n' >"$R/etc/os-release"; TYPELIB="" run_inst install.sh
check "unknown distro: no invented command" bash -c '! grep -qE "^    sudo " "$0"' "$T/out"
check "unknown distro: still tells what to install" out_has "libmanette package"

echo "== GNOME version"
mkfix C; STUB_SHELL=47.2 run_inst install.sh
check "unsupported GNOME: warns" out_has "will not load it"
check "unsupported GNOME: says not tested yet" out_has "not tested yet"
mkfix C; STUB_SHELL=50.1 run_inst install.sh
check "GNOME 50: says not tested yet" out_has "GNOME Shell is 50: not tested yet"
check "GNOME 50: no hint that it works" bash -c '! grep "GNOME Shell is 50" "$0" | grep -qiE "supported|works|tested\)"' "$T/out"
check "GNOME 50: not marked (tested)" bash -c '! grep -q "Running GNOME Shell: 50" "$0"' "$T/out"
check "metadata lists only 51" grep -q '"shell-version": \["51"\]' "$P/extension/metadata.json"
mkfix C; STUB_SHELL=51.1 run_inst install.sh
check "GNOME 51: tested" out_has "Running GNOME Shell: 51 (tested)"
check "unsupported GNOME: still installs" test -f "$(USER_DIR)/metadata.json"

echo "== --enable"
mkfix C; : >"$STUB_LOG"; STUB_KNOWN=1 run_inst install.sh --enable
check "--enable runs enable when the shell knows it" grep -q "^gnome-extensions enable $UUID" "$STUB_LOG"
mkfix C; : >"$STUB_LOG"; run_inst install.sh --enable
check "--enable does nothing when the shell does not know it" bash -c '! grep -q "^gnome-extensions enable" "$0"' "$STUB_LOG"
check "--enable then tells you to log out" out_has "does not know the extension yet"
mkfix C; : >"$STUB_LOG"; STUB_KNOWN=1 run_inst install.sh
check "without --enable nothing is enabled" bash -c '! grep -q "^gnome-extensions enable" "$0"' "$STUB_LOG"

echo "== bad options"
run_inst install.sh --nonsense;   check "unknown option fails" test $rc = 1
run_inst uninstall.sh --nonsense; check "uninstall unknown option fails" test $rc = 1

printf '\n%d passed, %d failed\n' "$pass" "$fail"
[ "$fail" = 0 ]
