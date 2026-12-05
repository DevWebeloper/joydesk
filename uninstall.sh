#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-2.0-or-later
#
# Removes what install.sh put in place.
#
#   ./uninstall.sh                 removes your per-user copy.
#   ./uninstall.sh --login-screen  also removes the system copy and the GDM settings
#                                  that `install.sh --login-screen` made. Uses sudo for those only.
#   --dry-run   show what would be removed, change nothing
#
# Only the files and the marked block that install.sh wrote are touched. Other
# extensions in the GDM list, and everything else in those files, stay as they are.
# Test hooks are the same as install.sh: CD_ROOT, CD_DCONF, CD_GDM_USER.

set -euo pipefail
export LC_ALL=C

SELF=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
ROOT=${CD_ROOT:-}
ROOT=${ROOT%/}

LOGIN=0 DRY=0
say() { printf '%s\n' "$*"; }
die() { printf 'uninstall.sh: %s\n' "$*" >&2; exit 1; }

for arg in "$@"; do
    case $arg in
        --login-screen) LOGIN=1 ;;
        --dry-run|-n) DRY=1 ;;
        -h|--help) sed -n '3,12p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'; exit 0 ;;
        *) die "unknown option: $arg (try --help)" ;;
    esac
done

# Under sudo, $HOME is root's, so your own copy would not be found. The script asks for sudo itself.
if [ "$(id -u)" = 0 ] && [ -n "${SUDO_USER:-}" ] && [ "$SUDO_USER" != root ]; then
    die "run it without sudo, it asks for sudo itself"
fi

[ -z "$ROOT" ] || [ -d "$ROOT" ] || die "CD_ROOT is not a folder: $ROOT"
UUID=$(sed -n 's/.*"uuid": *"\([^"]*\)".*/\1/p' "$SELF/extension/metadata.json")
[ -n "$UUID" ] || die "no uuid in extension/metadata.json"

USER_EXT=${XDG_DATA_HOME:-$HOME/.local/share}/gnome-shell/extensions/$UUID
SYS_EXT=$ROOT/usr/share/gnome-shell/extensions/$UUID
MARK_PROFILE='# joydesk: this profile was created by install.sh; ./uninstall.sh --login-screen removes it'
BLOCK_BEGIN='# >>> joydesk BEGIN (written by install.sh, removed by uninstall.sh) >>>'
BLOCK_END='# <<< joydesk END <<<'

SUDO=()
if [ -z "$ROOT" ] && [ "$(id -u)" != 0 ]; then SUDO=(sudo); fi
OWN=()
[ -n "$ROOT" ] || OWN=(-o root -g root)
sys() { "${SUDO[@]+"${SUDO[@]}"}" "$@"; }
if [ -n "$ROOT" ]; then DCONF=${CD_DCONF:-}; else DCONF=dconf; fi

GDM_USER=${CD_GDM_USER:-}
if [ -z "$GDM_USER" ]; then
    if getent passwd Debian-gdm >/dev/null 2>&1; then GDM_USER=Debian-gdm; else GDM_USER=gdm; fi
fi

DROPIN=$ROOT/etc/dconf/db/gdm.d/90-joydesk
GDMD=$ROOT/etc/dconf/db/gdm.d
GDMDB=$ROOT/etc/dconf/db/gdm
PROFILE=$ROOT/etc/dconf/profile/$GDM_USER
B_CONF=$ROOT/etc/gdm3/greeter.dconf-defaults

WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT

ours_profile() { [ -f "$PROFILE" ] && grep -qxF "$MARK_PROFILE" "$PROFILE"; }
ours_block()   { [ -f "$B_CONF" ] && grep -qxF "$BLOCK_BEGIN" "$B_CONF"; }

# Copy gdm.d to DEST as you. -L because dconf follows links (a relative link would point nowhere
# from the copy and compile would skip it). Fails with the reason when something is unreadable.
copy_gdm_d() {
    local err
    rm -rf "$1"; mkdir -p "$1"
    err=$(cp -aL "$GDMD/." "$1/" 2>&1) || { printf '%s\n' "${err%%$'\n'*}"; return 1; }
}

# Checked before anything is removed, so a refusal leaves everything as it was.
if [ $LOGIN = 1 ]; then
    if ours_block && ! grep -qxF "$BLOCK_END" "$B_CONF"; then
        die "$B_CONF has the joydesk BEGIN line but no END line, so the block's end is unknown. Nothing was removed. Remove the block by hand and run again."
    fi
    if [ -e "$DROPIN" ]; then
        err=$(copy_gdm_d "$WORK/gdm.d") || die "cannot read all of $GDMD as your user ($err). Nothing was removed. Make every file in it readable, or run this as root, and run again."
    fi
fi

PLAN=()
if [ -L "$USER_EXT" ]; then
    # install.sh never makes a link there; it is probably your working copy.
    say "Leaving $USER_EXT alone (it is a link; install.sh did not make it)."
elif [ -e "$USER_EXT" ]; then PLAN+=("remove $USER_EXT"); fi
[ ! -e "$USER_EXT.cd-new" ] || PLAN+=("remove $USER_EXT.cd-new (a half copy left by a stopped install)")
if [ $LOGIN = 1 ]; then
    [ ! -e "$SYS_EXT" ] || PLAN+=("sudo: remove $SYS_EXT")
    [ ! -e "$SYS_EXT.cd-new" ] || PLAN+=("sudo: remove $SYS_EXT.cd-new (a half copy left by a stopped install)")
    [ ! -e "$GDMDB.cd-new" ] || PLAN+=("sudo: remove $GDMDB.cd-new (left by a stopped run)")
    [ ! -e "$DROPIN" ] || PLAN+=("sudo: remove $DROPIN and compile the rest of $GDMD again with 'dconf compile' (not 'dconf update')")
    ! ours_profile || PLAN+=("sudo: remove $PROFILE (made by install.sh)")
    ! ours_block || PLAN+=("sudo: remove the joydesk block from $B_CONF (the rest of the file stays)")
elif [ -e "$SYS_EXT" ] || [ -e "$DROPIN" ] || ours_profile || ours_block; then
    PLAN+=("(login screen parts exist and are left alone; run ./uninstall.sh --login-screen for them)")
fi

if [ ${#PLAN[@]} = 0 ]; then say "Nothing to remove."; exit 0; fi
say "This will:"
for p in "${PLAN[@]}"; do say "  - $p"; done
if [ $DRY = 1 ]; then say "Dry run: nothing was changed."; exit 0; fi

# Your own copy (not a link: see above), and the half copy a stopped install may have left
[ -L "$USER_EXT" ] || [ ! -e "$USER_EXT" ] || rm -rf "$USER_EXT"
rm -rf "$USER_EXT.cd-new"
# Machines that ran the build from before the rename to Joydesk still have the old folder and drop-in.
rm -rf "${USER_EXT%/*}/controller-desk@devwebeloper.github.io"

if [ $LOGIN = 1 ]; then
    [ ! -e "$SYS_EXT" ] || sys rm -rf "$SYS_EXT"
    [ ! -e "$SYS_EXT.cd-new" ] || sys rm -rf "$SYS_EXT.cd-new"
    sys rm -rf "${SYS_EXT%/*}/controller-desk@devwebeloper.github.io"
    sys rm -f "$GDMD/90-controller-desk"
    [ ! -e "$GDMDB.cd-new" ] || sys rm -f "$GDMDB.cd-new"

    if [ -e "$DROPIN" ]; then
        # Why compile and not `dconf update`: update tells the running GNOME Shell the system
        # databases changed, and the Shell then disables and re-enables every extension.
        # compile writes the same file and sends nothing. It runs as you, into a temp file,
        # so a failure leaves the old database alone.
        # Order: database first, drop-in last. A run stopped half way still has the drop-in,
        # so the next run finds it and finishes.
        rm -f "$WORK/gdm.d/90-joydesk"
        if [ -z "$(find "$WORK/gdm.d" -mindepth 1 -print -quit)" ]; then
            # Nothing else is in gdm.d: put things back as they were before the install, with no
            # gdm.d folder and no compiled gdm file left over. (An empty folder that was there
            # before cannot be told from one we made, so it goes too; it holds nothing.)
            sys rm -f "$GDMDB"
            sys rm -f "$DROPIN"; sys rmdir "$GDMD"
            ! ours_profile || sys rm -f "$PROFILE"
        else
            if [ -n "$DCONF" ]; then
                "$DCONF" compile "$WORK/gdm.compiled" "$WORK/gdm.d" || die "dconf compile failed; nothing was changed in /etc"
                sys install -m 644 "${OWN[@]+"${OWN[@]}"}" "$WORK/gdm.compiled" "$GDMDB.cd-new"
                sys mv -f "$GDMDB.cd-new" "$GDMDB"
            else say "(CD_ROOT is set and no CD_DCONF: dconf compile skipped)"; fi
            sys rm -f "$DROPIN"
            ! ours_profile || sys rm -f "$PROFILE"
        fi
    elif ours_profile; then
        sys rm -f "$PROFILE"
    fi

    if ours_block; then
        awk -v b="$BLOCK_BEGIN" -v e="$BLOCK_END" '$0 == b { skip = 1 } !skip { print } $0 == e { skip = 0 }' "$B_CONF" >"$WORK/conf"
        sys install -m "$(stat -c %a "$B_CONF")" "$WORK/conf" "$B_CONF"
    fi
fi

say "Removed."
say "The extension name may stay in your enabled list; that is harmless. To clear it:"
say "    gnome-extensions disable $UUID"
