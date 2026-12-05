#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-2.0-or-later
#
# Installs Joydesk.
#
#   ./install.sh                 for your user only. No root. Does not reach the login screen.
#   ./install.sh --login-screen  also for the GDM login screen. Asks first, uses sudo only for
#                                the commands it prints, never restarts GDM.
#   --dry-run   show what would happen, change nothing
#   --yes       do not ask y/N (only with --login-screen)
#   --enable    run `gnome-extensions enable` if the running shell already knows the extension
#
# Test hooks (no sudo needed): CD_ROOT=/some/dir puts every system path under that
# folder. CD_DCONF=/path/to/cmd is the dconf command used there (see tests/install-test.sh).
# CD_GDM_USER overrides the GDM user name.

set -euo pipefail
export LC_ALL=C

SELF=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
ROOT=${CD_ROOT:-}
ROOT=${ROOT%/}

LOGIN=0 YES=0 DRY=0 ENABLE=0

say()    { printf '%s\n' "$*"; }
warn()   { printf 'warning: %s\n' "$*" >&2; }
die()    { printf 'install.sh: %s\n' "$*" >&2; exit 1; }
refuse() { printf 'install.sh: refusing --login-screen: %s\n' "$*" >&2; printf 'Nothing was changed.\n' >&2; exit 2; }

usage() {
    sed -n '3,14p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
}

for arg in "$@"; do
    case $arg in
        --login-screen) LOGIN=1 ;;
        --yes|-y) YES=1 ;;
        --dry-run|-n) DRY=1 ;;
        --enable) ENABLE=1 ;;
        -h|--help) usage; exit 0 ;;
        *) die "unknown option: $arg (try --help)" ;;
    esac
done

# Under sudo, $HOME and dconf are root's, not yours: the copy would land in root's home and your
# settings would not be found. The script asks for sudo itself, only where it needs it.
if [ "$(id -u)" = 0 ] && [ -n "${SUDO_USER:-}" ] && [ "$SUDO_USER" != root ]; then
    die "run it without sudo, it asks for sudo itself"
fi

[ -z "$ROOT" ] || [ -d "$ROOT" ] || die "CD_ROOT is not a folder: $ROOT"
[ -d "$SELF/extension" ] || die "no extension/ folder next to install.sh"

META=$SELF/extension/metadata.json
UUID=$(sed -n 's/.*"uuid": *"\([^"]*\)".*/\1/p' "$META")
VERSIONS=$(sed -n 's/.*"shell-version": *\[\([^]]*\)\].*/\1/p' "$META" | tr -d '" ' | sed 's/,/, /g')
[ -n "$UUID" ] || die "no uuid in $META"

USER_EXT=${XDG_DATA_HOME:-$HOME/.local/share}/gnome-shell/extensions/$UUID
SYS_EXT=$ROOT/usr/share/gnome-shell/extensions/$UUID
SCHEMA_ID=org.gnome.shell.extensions.joydesk
SETTINGS_SECTION=org/gnome/shell/extensions/joydesk
KEY=/org/gnome/shell/enabled-extensions
DROPIN_NAME=90-joydesk
MARK_PROFILE='# joydesk: this profile was created by install.sh; ./uninstall.sh --login-screen removes it'
BLOCK_BEGIN='# >>> joydesk BEGIN (written by install.sh, removed by uninstall.sh) >>>'
BLOCK_END='# <<< joydesk END <<<'

# Root only matters for the real system. With CD_ROOT nothing needs it.
SUDO=()
if [ -z "$ROOT" ] && [ "$(id -u)" != 0 ]; then SUDO=(sudo); fi
sys() { "${SUDO[@]+"${SUDO[@]}"}" "$@"; }
OWN=()
[ -n "$ROOT" ] || OWN=(-o root -g root)

# The dconf command that compiles databases. In a fake root only if a stub is given.
if [ -n "$ROOT" ]; then DCONF=${CD_DCONF:-}; else DCONF=dconf; fi

WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT

# ---------------------------------------------------------------- checks

shell_major() {
    command -v gnome-shell >/dev/null 2>&1 || return 0
    gnome-shell --version 2>/dev/null | sed -n 's/^GNOME Shell \([0-9][0-9]*\).*/\1/p'
}

find_typelib() {
    local d IFS=:
    for d in ${GI_TYPELIB_PATH:-}; do
        [ -f "$d/Manette-0.2.typelib" ] && return 0
    done
    IFS=$' \t\n'
    for d in "$ROOT"/usr/lib*/girepository-1.0 "$ROOT"/usr/lib/*/girepository-1.0 \
             "$ROOT"/usr/local/lib*/girepository-1.0; do
        [ -f "$d/Manette-0.2.typelib" ] && return 0
    done
    return 1
}

# The package names come from the distros' own package lists (docs/distros.md).
distro_command() {
    local f=$ROOT/etc/os-release id like
    [ -r "$f" ] || f=$ROOT/usr/lib/os-release
    [ -r "$f" ] || return 0
    id=$(sed -n 's/^ID=//p' "$f" | tr -d "\"'")
    like=$(sed -n 's/^ID_LIKE=//p' "$f" | tr -d "\"'")
    case " $id $like " in
        *" debian "*|*" ubuntu "*) say 'sudo apt install gir1.2-manette-0.2' ;;
        *" fedora "*|*" rhel "*|*" centos "*) say 'sudo dnf install libmanette' ;;
        *" arch "*) say 'sudo pacman -S libmanette' ;;
        *" suse "*|*" opensuse"*) say 'sudo zypper install typelib-1_0-Manette-0_2-0' ;;
    esac
}

check_environment() {
    local major v ok=0 cmd
    major=$(shell_major || true)
    say "GNOME Shell versions this extension is listed for (tested): $VERSIONS"
    if [ -n "$major" ]; then
        for v in ${VERSIONS//,/}; do [ "$v" = "$major" ] && ok=1; done
        if [ $ok = 1 ]; then say "Running GNOME Shell: $major (tested)"
        else warn "running GNOME Shell is $major: not tested yet. This extension lists only $VERSIONS, so GNOME will not load it."; fi
    else
        say "Running GNOME Shell: not found here, cannot check."
    fi
    if find_typelib; then
        say "libmanette (Manette-0.2.typelib): found"
    else
        warn "libmanette (Manette-0.2.typelib) was not found. The extension loads but cannot see controllers."
        cmd=$(distro_command)
        if [ -n "$cmd" ]; then say "Install it with (this script does not run it):"; say "    $cmd"
        else say "Install your distribution's libmanette package (it provides Manette-0.2.typelib). This script does not install packages."; fi
    fi
    command -v glib-compile-schemas >/dev/null 2>&1 \
        || die "glib-compile-schemas not found. It is part of GLib's tools; install your distribution's GLib tools package."
}

# ---------------------------------------------------------------- extension copy

# Copy extension/ (whole folders, not a file list) and compile the schema in the copy.
STAGE=$WORK/ext
stage_extension() {
    mkdir -p "$STAGE"
    cp -a "$SELF/extension/." "$STAGE/"
    rm -f "$STAGE/schemas/gschemas.compiled"
    [ ! -d "$STAGE/schemas" ] || glib-compile-schemas --strict "$STAGE/schemas"
    find "$STAGE" -type d -exec chmod 755 {} +
    find "$STAGE" -type f -exec chmod 644 {} +
}

# True if the tree has a wrong mode (not 755 folders, 644 files), is not a plain file or folder,
# or is not owned by root. diff -r sees only content, so a copy made by hand (cp -a, a tarball,
# mode 666) would otherwise count as up to date and code that runs on the login screen would stay
# writable by a user. With CD_ROOT nobody is root: the owner is checked only if CD_SYS_OWNER names one.
tree_wrong() {
    local o=()
    if [ -z "$ROOT" ]; then o=(-o ! -user root -o ! -group root)
    elif [ -n "${CD_SYS_OWNER:-}" ]; then o=(-o ! -user "$CD_SYS_OWNER"); fi
    [ -n "$(find "$1" \( -type d ! -perm 755 -o -type f ! -perm 644 -o ! -type d ! -type f "${o[@]+"${o[@]}"}" \) -print -quit)" ]
}

tree_state() {   # tree_state DEST [system] -> new | same | update | link
    local dest=$1
    if [ -L "$dest" ]; then echo link
    elif [ ! -e "$dest" ]; then echo new
    elif ! diff -r "$STAGE" "$dest" >/dev/null 2>&1; then echo update
    elif [ "${2:-}" = system ] && tree_wrong "$dest"; then echo update
    else echo same; fi
}

# put_tree DEST user|system. Builds next to DEST, then swaps, so a half copy is never loaded.
put_tree() {
    local dest=$1 kind=$2 tmp="$1.cd-new" s=() own=() d f
    if [ "$kind" = system ]; then s=("${SUDO[@]+"${SUDO[@]}"}"); own=("${OWN[@]+"${OWN[@]}"}"); fi
    [ "$kind" != system ] || sys_mkdir "$(dirname "$dest")"
    "${s[@]+"${s[@]}"}" rm -rf "$tmp"
    "${s[@]+"${s[@]}"}" install -d -m 755 "${own[@]+"${own[@]}"}" "$tmp"
    while IFS= read -r d; do
        "${s[@]+"${s[@]}"}" install -d -m 755 "${own[@]+"${own[@]}"}" "$tmp/$d"
    done < <(cd "$STAGE" && find . -mindepth 1 -type d | sed 's|^\./||')
    while IFS= read -r f; do
        "${s[@]+"${s[@]}"}" install -m 644 "${own[@]+"${own[@]}"}" "$STAGE/$f" "$tmp/$f"
    done < <(cd "$STAGE" && find . -type f | sed 's|^\./||')
    "${s[@]+"${s[@]}"}" rm -rf "$dest"
    "${s[@]+"${s[@]}"}" mv "$tmp" "$dest"
}

# Create only the folders that are missing, as root, 755, whatever the umask.
sys_mkdir() {
    [ -d "$1" ] && return 0
    sys_mkdir "$(dirname "$1")"
    sys install -d -m 755 "${OWN[@]+"${OWN[@]}"}" "$1"
}
put_file() { sys_mkdir "$(dirname "$2")"; sys install -m "$3" "${OWN[@]+"${OWN[@]}"}" "$1" "$2"; }

# Compile with `dconf compile`, never `dconf update`: update also tells the running GNOME Shell
# that the system databases changed, and the Shell then disables and re-enables every extension.
# compile writes the same file and sends nothing. It runs as you, into a temp file, so a failure
# leaves the old database alone; the file is then moved into place (mode 644, root).
GDM_DB=$ROOT/etc/dconf/db/gdm
GDM_D=$ROOT/etc/dconf/db/gdm.d
# Copy gdm.d to DEST as you. -L: dconf follows links (a relative link would point nowhere from
# the copy, and compile would skip it without a word). Fails with the reason if you cannot read
# something (a root-only file), so that is found before anything is changed.
copy_gdm_d() {
    local err
    rm -rf "$1"; mkdir -p "$1"
    [ ! -d "$GDM_D" ] || err=$(cp -aL "$GDM_D/." "$1/" 2>&1) \
        || { printf '%s\n' "cannot read all of $GDM_D as your user: ${err%%$'\n'*}"; return 1; }
}
build_gdm_db() {   # build_gdm_db [FILE]: compile gdm.d plus FILE (as 90-joydesk) into $WORK/gdm.compiled
    copy_gdm_d "$WORK/gdm.d" >/dev/null || die "cannot read all of $GDM_D as your user; nothing was changed"
    rm -f "$WORK/gdm.d/$DROPIN_NAME"
    [ -z "${1:-}" ] || cp "$1" "$WORK/gdm.d/$DROPIN_NAME"
    rm -f "$WORK/gdm.compiled"
    "$DCONF" compile "$WORK/gdm.compiled" "$WORK/gdm.d" || die "dconf compile failed; nothing was changed in /etc"
}
put_gdm_db() {
    put_file "$WORK/gdm.compiled" "$GDM_DB.cd-new" 644
    sys mv -f "$GDM_DB.cd-new" "$GDM_DB"
}

# ---------------------------------------------------------------- GDM probe (--login-screen)

# Keyfile helpers. The key is enabled-extensions in [org/gnome/shell].
kf_value() {   # prints the raw value; status 1 if the file does not set it
    awk '
        /^[[:space:]]*\[/ { s = $0; sub(/^[[:space:]]*\[/, "", s); sub(/\][[:space:]]*$/, "", s); sec = s; next }
        sec == "org/gnome/shell" && /^[[:space:]]*enabled-extensions[[:space:]]*=/ {
            v = $0; sub(/^[^=]*=[[:space:]]*/, "", v); val = v; found = 1 }
        END { if (found) { print val; exit 0 } exit 1 }' "$1"
}
kf_files() { [ -d "$1" ] && find "$1" -maxdepth 1 -type f ! -name '.*' | sort || true; }
strip_block() {
    awk -v b="$BLOCK_BEGIN" -v e="$BLOCK_END" '$0 == b { skip = 1 } !skip { print } $0 == e { skip = 0 }' "$1"
}
trim() { local s=$1; s=${s#"${s%%[![:space:]]*}"}; s=${s%"${s##*[![:space:]]}"}; printf '%s' "$s"; }

GDM_USER=${CD_GDM_USER:-}
if [ -z "$GDM_USER" ]; then
    if getent passwd Debian-gdm >/dev/null 2>&1; then GDM_USER=Debian-gdm; else GDM_USER=gdm; fi
fi

LAYOUT="" PROFILE_FILE="" PROFILE_OURS=0 DROPIN="" PROFILE_NEW="" B_CONF="" B_DEBIAN_DB='file-db:/var/lib/gdm3/greeter-dconf-defaults'
SPECS=() NEW_LIST="" BASE_SRC=""
CONTENT_MAIN="" CONTENT_PROFILE="" CONTENT_BLOCK="" SETTINGS_COUNT=0

spec_value() {   # value of enabled-extensions that one profile line gives, minus our own file/block
    local spec=$1 f x files=() val="" got=1
    case $spec in
        user-db:*) return 1 ;;
        system-db:*) mapfile -t files < <(kf_files "$ROOT/etc/dconf/db/${spec#system-db:}.d") ;;
        file-db:*)
            mapfile -t files < <(kf_files "$ROOT/usr/share/gdm/dconf")
            [ "$spec" != "$B_DEBIAN_DB" ] || files+=("$B_CONF") ;;
    esac
    for f in "${files[@]+"${files[@]}"}"; do
        [ "$f" != "$DROPIN" ] || continue
        if [ "$f" = "$B_CONF" ]; then x=$(kf_value <(strip_block "$f")) || continue
        else x=$(kf_value "$f") || continue; fi
        val=$x; got=0   # the latest file that sets it wins
    done
    [ $got = 0 ] || return 1
    printf '%s\n' "$val"
}

locks_key() {   # 0 if some locks file in the given db folders locks our key
    local f
    for f in "$@"; do
        [ -f "$f" ] || continue
        grep -qE '^[[:space:]]*(/|/org/|/org/gnome/|/org/gnome/shell/|/org/gnome/shell/enabled-extensions)[[:space:]]*$' "$f" && return 0
    done
    return 1
}

probe_gdm() {
    local i line l d g idx spec val own_idx above f item err
    local has_gdmdb=0 has_up=0 has_deb=0 up_db='file-db:/usr/share/gdm/greeter-dconf-defaults'
    local lines=() lockfiles=()

    # Places we will not touch.
    [ ! -e "$ROOT/run/ostree-booted" ] || refuse "this is an image-based system (/usr is read-only). Use the per-user install."
    if [ -e "$ROOT/etc/NIXOS" ] || grep -qsE '^ID=("?)nixos' "$ROOT/etc/os-release"; then
        refuse "NixOS builds the GDM settings from its own configuration; an install script cannot change them."
    fi
    if [ -z "$ROOT" ] && awk '$2 == "/usr" { n = split($4, o, ","); for (i = 1; i <= n; i++) if (o[i] == "ro") r = 1 } END { exit !r }' /proc/mounts 2>/dev/null; then
        refuse "/usr is mounted read-only."
    fi
    found=0
    for f in usr/lib/systemd/system/gdm.service lib/systemd/system/gdm.service \
             usr/lib/systemd/system/gdm3.service lib/systemd/system/gdm3.service \
             etc/systemd/system/gdm.service etc/systemd/system/gdm3.service; do
        [ -e "$ROOT/$f" ] && found=1
    done
    [ $found = 1 ] || refuse "GDM was not found (no gdm.service or gdm3.service)."
    [ -n "$ROOT" ] || command -v dconf >/dev/null 2>&1 || refuse "the dconf command was not found."
    if [ -z "$ROOT" ] && [ "$(id -u)" != 0 ]; then
        command -v sudo >/dev/null 2>&1 || refuse "sudo was not found and you are not root."
    fi

    # The GDM user's profile, searched the way dconf does.
    for d in "$ROOT/etc/dconf/profile" "$ROOT/usr/local/share/dconf/profile" "$ROOT/usr/share/dconf/profile"; do
        if [ -f "$d/$GDM_USER" ]; then PROFILE_FILE=$d/$GDM_USER; break; fi
    done
    [ -n "$PROFILE_FILE" ] || refuse "no dconf profile named '$GDM_USER' was found."
    grep -qF "$MARK_PROFILE" "$PROFILE_FILE" && PROFILE_OURS=1
    while IFS= read -r line || [ -n "$line" ]; do
        line=$(trim "${line%%#*}")
        [ -z "$line" ] || lines+=("$line")
    done <"$PROFILE_FILE"
    for l in "${lines[@]+"${lines[@]}"}"; do
        case $l in
            user-db:user) ;;
            system-db:gdm) has_gdmdb=1 ;;
            system-db:local|system-db:site|system-db:distro) ;;
            "$up_db") has_up=1 ;;
            "$B_DEBIAN_DB") has_deb=1 ;;
            *) refuse "the GDM dconf profile ($PROFILE_FILE) has a line this script does not know: $l" ;;
        esac
    done
    [ $((has_up + has_deb)) -le 1 ] || refuse "the GDM dconf profile ($PROFILE_FILE) lists two different default files."

    if [ $has_gdmdb = 1 ]; then LAYOUT=A
    elif [ $has_deb = 1 ]; then LAYOUT=B
    elif [ $has_up = 1 ] && [ "$PROFILE_FILE" != "$ROOT/etc/dconf/profile/$GDM_USER" ]; then LAYOUT=C
    else refuse "the GDM dconf profile ($PROFILE_FILE) has been changed and has no system-db:gdm line."
    fi

    SPECS=("${lines[@]+"${lines[@]}"}")
    DROPIN=$ROOT/etc/dconf/db/gdm.d/$DROPIN_NAME
    if [ $LAYOUT = C ]; then
        SPECS=("user-db:user" "system-db:gdm")
        for l in "${lines[@]}"; do [ "$l" = user-db:user ] || SPECS+=("$l"); done
        PROFILE_NEW=$ROOT/etc/dconf/profile/$GDM_USER
    fi
    if [ $LAYOUT = B ]; then
        B_CONF=$ROOT/etc/gdm3/greeter.dconf-defaults
        [ -f "$B_CONF" ] || refuse "Debian layout, but $B_CONF is missing."
        [ -d "$ROOT/usr/share/gdm/dconf" ] || refuse "Debian layout, but /usr/share/gdm/dconf is missing."
        [ -z "$(tail -c1 "$B_CONF")" ] || refuse "$B_CONF does not end with a newline. Add one and run again."
        if grep -qxF "$BLOCK_BEGIN" "$B_CONF" && ! grep -qxF "$BLOCK_END" "$B_CONF"; then
            refuse "$B_CONF has the joydesk BEGIN line but no END line, so the block's end is unknown. Fix it by hand (remove the block) and run again."
        fi
    fi

    # Where our list goes, and what sits above it.
    own_idx=-1
    for i in "${!SPECS[@]}"; do
        spec=${SPECS[$i]}
        if [ $LAYOUT = B ]; then [ "$spec" = "$B_DEBIAN_DB" ] && own_idx=$i
        else [ "$spec" = system-db:gdm ] && own_idx=$i; fi
    done
    for ((i = 0; i < own_idx; i++)); do
        spec=${SPECS[$i]}
        [ "$spec" != user-db:user ] || continue
        if spec_value "$spec" >/dev/null; then
            refuse "a source above ours ($spec) already sets enabled-extensions, so ours would never be read."
        fi
    done
    if [ $LAYOUT != B ]; then
        for f in $(kf_files "$ROOT/etc/dconf/db/gdm.d"); do
            if [[ "$f" > "$DROPIN" ]] && kf_value "$f" >/dev/null 2>&1; then
                refuse "$f sorts after ours and sets enabled-extensions, so it would win."
            fi
        done
    fi
    for spec in "${SPECS[@]}"; do
        case $spec in
            system-db:*) lockfiles+=("$ROOT"/etc/dconf/db/"${spec#system-db:}".d/locks/*) ;;
            file-db:*) lockfiles+=("$ROOT"/usr/share/gdm/dconf/locks/*) ;;
        esac
    done
    ! locks_key "${lockfiles[@]+"${lockfiles[@]}"}" || refuse "enabled-extensions is locked in the GDM dconf settings."

    if [ $LAYOUT != B ] && [ -n "$DCONF" ]; then
        err=$(copy_gdm_d "$WORK/gdm.d") || refuse "$err. Make every file in it readable (or run this as root), then run again."
    fi

    # The list: what is there now (first source from ours downwards), plus us.
    val="" BASE_SRC="(nothing sets it)"
    for ((i = own_idx; i < ${#SPECS[@]}; i++)); do
        if val=$(spec_value "${SPECS[$i]}"); then BASE_SRC=${SPECS[$i]}; break; fi
        val=""
    done
    case $val in *\\*) refuse "the existing enabled-extensions value has escape characters this script does not parse: $val" ;; esac
    NEW_LIST=""
    local seen=0
    while IFS= read -r item; do
        [ -n "$item" ] || continue
        [ "$item" != "$UUID" ] || seen=1
        NEW_LIST+="${NEW_LIST:+, }'$item'"
    done < <(printf '%s\n' "$val" | grep -oE "'[^']*'|\"[^\"]*\"" | sed -e 's/^.//' -e 's/.$//' || true)
    [ $seen = 1 ] || NEW_LIST+="${NEW_LIST:+, }'$UUID'"

    # Your own settings, copied so the login screen matches (only keys that exist in our schema).
    local sfile=$WORK/settings.txt
    : >"$sfile"
    if [ -n "$DCONF" ]; then
        local keys
        keys=$(sed -n 's/.*<key name="\([^"]*\)".*/\1/p' "$SELF/extension/schemas/$SCHEMA_ID.gschema.xml")
        "$DCONF" dump "/$SETTINGS_SECTION/" 2>/dev/null | awk '/^\[/ { s = ($0 == "[/]"); next } s && /=/ { print }' | while IFS= read -r line; do
            k=${line%%=*}
            grep -qxF "$k" <<<"$keys" && printf '%s\n' "$line" >>"$sfile"
        done || true
    fi
    SETTINGS_COUNT=$(wc -l <"$sfile" | tr -d ' ')
    SETTINGS_FILE=$sfile

    CONTENT_MAIN=$WORK/main.ini
    {
        say "# Written by Joydesk install.sh. Remove it with uninstall.sh --login-screen."
        say "# dconf takes a list whole from the first place that sets it, so this list is the"
        say "# one that was there before ($BASE_SRC) plus joydesk."
        say "[org/gnome/shell]"
        say "enabled-extensions=[$NEW_LIST]"
        if [ "$SETTINGS_COUNT" -gt 0 ]; then
            say ""
            say "# Your joydesk settings, copied when you ran install.sh."
            say "[$SETTINGS_SECTION]"
            cat "$SETTINGS_FILE"
        fi
    } >"$CONTENT_MAIN"
    if [ $LAYOUT = C ]; then
        CONTENT_PROFILE=$WORK/profile
        {
            say "$MARK_PROFILE"
            say "# Copy of the shipped profile ($PROFILE_FILE) with system-db:gdm added."
            for spec in "${SPECS[@]}"; do say "$spec"; done
        } >"$CONTENT_PROFILE"
    fi
    if [ $LAYOUT = B ]; then
        CONTENT_BLOCK=$WORK/conf.new
        { strip_block "$B_CONF"; say "$BLOCK_BEGIN"; cat "$CONTENT_MAIN"; say "$BLOCK_END"; } >"$CONTENT_BLOCK"
    fi
}

file_state() {   # file_state NEW DEST -> new | same | update
    if [ ! -e "$2" ]; then echo new; elif cmp -s "$1" "$2"; then echo same; else echo update; fi
}

# ---------------------------------------------------------------- run

check_environment
stage_extension
say ""

USER_STATE=$(tree_state "$USER_EXT")
SYS_STATE=$(tree_state "$SYS_EXT" system)
SYS_EXISTS=0; [ -e "$SYS_EXT" ] && SYS_EXISTS=1

# What will happen
PLAN=()
if [ $LOGIN = 0 ]; then
    case $USER_STATE in
        link) PLAN+=("leave $USER_EXT alone (it is a link, so it is probably your working copy)") ;;
        same) PLAN+=("nothing to do for $USER_EXT (already up to date)") ;;
        *) PLAN+=("copy the extension to $USER_EXT") ;;
    esac
else
    probe_gdm
    case $SYS_STATE in
        same) PLAN+=("$SYS_EXT: already up to date") ;;
        *) PLAN+=("sudo: copy the extension to $SYS_EXT (owned by root, folders 755, files 644)") ;;
    esac
    if [ -e "$USER_EXT" ] || [ -L "$USER_EXT" ]; then
        case $USER_STATE in
            link) PLAN+=("leave your copy $USER_EXT alone (it is a link)") ;;
            same) PLAN+=("your copy $USER_EXT is already up to date") ;;
            *) PLAN+=("update your copy $USER_EXT too (your copy wins in your own session, so both must match)") ;;
        esac
    fi
    case $LAYOUT in
        A|C)
            if [ $LAYOUT = C ]; then
                PLAN+=("sudo: create $PROFILE_NEW (the shipped GDM profile plus system-db:gdm)")
            fi
            PLAN+=("sudo: write $DROPIN with enabled-extensions=[$NEW_LIST]")
            [ "$SETTINGS_COUNT" -eq 0 ] || PLAN+=("  ...and $SETTINGS_COUNT of your joydesk settings (so the login screen uses your buttons)")
            PLAN+=("sudo: compile it with 'dconf compile $GDM_DB $GDM_D' (not 'dconf update', which makes the running desktop reload its extensions)") ;;
        B)
            PLAN+=("sudo: add a marked block to $B_CONF with enabled-extensions=[$NEW_LIST]")
            [ "$SETTINGS_COUNT" -eq 0 ] || PLAN+=("  ...and $SETTINGS_COUNT of your joydesk settings (so the login screen uses your buttons)")
            PLAN+=("(Debian compiles that file when GDM starts, so it works after the next reboot)") ;;
    esac
    PLAN+=("It does not restart GDM and does not log anyone out.")
fi

say "This will:"
for p in "${PLAN[@]}"; do say "  - $p"; done
if [ $LOGIN = 1 ]; then
    say ""
    say "Anyone holding a paired controller will be able to press buttons on the login"
    say "screen, like a wireless keyboard. The password is still needed."
fi
if [ $LOGIN = 0 ] && [ $SYS_EXISTS = 1 ] && [ "$SYS_STATE" = update ]; then
    warn "a system copy exists at $SYS_EXT and differs from this one. Your copy wins in your session; the login screen uses the system copy. Run ./install.sh --login-screen to update it too."
fi

if [ $DRY = 1 ]; then
    say ""
    say "Dry run: nothing was changed."
    exit 0
fi

if [ $LOGIN = 1 ] && [ $YES = 0 ]; then
    printf '\nGo ahead? [y/N] '
    ans=n; read -r ans || ans=n
    case $ans in y|Y|yes|YES) ;; *) say "Nothing was changed."; exit 1 ;; esac
fi

# Do it
if [ $LOGIN = 0 ]; then
    if [ "$USER_STATE" = link ]; then :; elif [ "$USER_STATE" != same ]; then put_tree "$USER_EXT" user; fi
else
    [ "$SYS_STATE" = same ] || put_tree "$SYS_EXT" system
    if [ -e "$USER_EXT" ] && [ "$USER_STATE" = update ]; then put_tree "$USER_EXT" user; fi

    if [ $LAYOUT = B ]; then
        if [ "$(file_state "$CONTENT_BLOCK" "$B_CONF")" != same ]; then
            put_file "$CONTENT_BLOCK" "$B_CONF" "$(stat -c %a "$B_CONF")"
        fi
    else
        # Compile every run and compare with the database in /etc: a run stopped between the
        # drop-in and the database (full disk, Ctrl+C) leaves them apart, and a run that only
        # compared the files would call that finished.
        files=0 db=0
        [ $LAYOUT != C ] || [ "$(file_state "$CONTENT_PROFILE" "$PROFILE_NEW")" = same ] || files=1
        [ "$(file_state "$CONTENT_MAIN" "$DROPIN")" = same ] || files=1
        if [ -n "$DCONF" ]; then
            build_gdm_db "$CONTENT_MAIN"   # if it fails, /etc has not been touched yet
            [ -f "$GDM_DB" ] && cmp -s "$WORK/gdm.compiled" "$GDM_DB" || db=1
        fi
        if [ $files = 1 ] || [ $db = 1 ]; then
            [ $LAYOUT != C ] || [ "$(file_state "$CONTENT_PROFILE" "$PROFILE_NEW")" = same ] || put_file "$CONTENT_PROFILE" "$PROFILE_NEW" 644
            [ "$(file_state "$CONTENT_MAIN" "$DROPIN")" = same ] || put_file "$CONTENT_MAIN" "$DROPIN" 644
            if [ -z "$DCONF" ]; then say "(CD_ROOT is set and no CD_DCONF: dconf compile skipped)"
            elif [ $db = 1 ]; then put_gdm_db; fi
        else
            say "The GDM settings were already in place; nothing to compile."
        fi
    fi
fi

# ---------------------------------------------------------------- the end

say ""
say "Installed."
if [ $LOGIN = 1 ]; then
    if [ $LAYOUT = B ]; then say "Login screen: takes effect after the next reboot (Debian compiles the file when GDM starts)."
    else say "Login screen: takes effect the next time the login screen starts (log out or reboot). Not restarted by this script."; fi
    say "Settings you change later reach the login screen only if you run ./install.sh --login-screen again."
    say "If the login screen does not load it: the GDM user's own dconf database wins over this and this"
    if getent passwd "$GDM_USER" >/dev/null 2>&1; then
        say "script cannot read it. This should show what the greeter sees:"
        say "    sudo -u $GDM_USER env DCONF_PROFILE=$GDM_USER dconf read $KEY"
    else
        # GNOME 49 and later can run the greeter as a dynamic user, so there may be no such account.
        say "script cannot read it. There is no '$GDM_USER' user here, so this (no root needed) shows what"
        say "the system databases give the greeter, but not the greeter's own database:"
        say '    XDG_CONFIG_HOME=$(mktemp -d) DCONF_PROFILE='"$GDM_USER dconf read $KEY"
    fi
fi
if [ $ENABLE = 1 ] && command -v gnome-extensions >/dev/null 2>&1 && gnome-extensions info "$UUID" >/dev/null 2>&1; then
    gnome-extensions enable "$UUID" && say "Enabled for your session."
else
    say "GNOME Shell reads new extensions at login. Log out and back in, then run:"
    say "    gnome-extensions enable $UUID"
    [ $ENABLE = 0 ] || say "(--enable was given, but the running shell does not know the extension yet.)"
fi
