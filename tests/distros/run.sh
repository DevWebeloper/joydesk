#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-2.0-or-later
#
# Runs tests/run.sh on other distros, in containers. Needs docker.
#
#   tests/distros/run.sh                 test every image that is already built
#   tests/distros/run.sh --build         build the missing images first
#   tests/distros/run.sh --build fedora-43
#
# --build downloads, in total, about 140 MB of official base images and about
# 830 MB of packages (worked out from the package lists in December 2026), plus
# the package lists themselves (tens of MB for each image).
# Without --build nothing is ever downloaded.
#
#   debian-13      GNOME 48
#   fedora-43      GNOME 49
#   ubuntu-26.04   GNOME 50
#
# Each image is tested as a normal user and as root. A container gets no
# network, no device of this computer and no extra rights, and it can only read
# this folder. It has no logind, so tests/run.sh answers in its place and says
# "logind: FAKED". It has no graphics card either, so Mesa draws in software.
#
# NOT TESTED YET: these images have never been built.
#
# Exit: 0 all passed, 1 something failed, 2 nothing was tested.
set -euo pipefail

here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
root=$(cd "$here/../.." && pwd)

die() { echo "distros/run.sh: $*" >&2; exit 2; }
command -v docker >/dev/null || die 'docker is not installed'

build=
names=()
for arg in "$@"; do
    case $arg in
    --build) build=yes ;;
    -*) die "unknown option $arg" ;;
    *) [[ -f $here/$arg.Dockerfile ]] || die "there is no $arg.Dockerfile"
       names+=("$arg") ;;
    esac
done
if ((!${#names[@]})); then
    for file in "$here"/*.Dockerfile; do
        names+=("$(basename "$file" .Dockerfile)")
    done
fi

results=()
failed=0 tested=0
for name in "${names[@]}"; do
    image=joydesk-test:$name
    if ! docker image inspect "$image" >/dev/null 2>&1; then
        if [[ ! $build ]]; then
            results+=("SKIP $name: not built, use --build")
            continue
        fi
        if ! docker build -t "$image" -f "$here/$name.Dockerfile" "$here"; then
            results+=("FAIL $name: the image could not be built")
            failed=1
            continue
        fi
    fi
    for user in tester root; do
        echo "#### $name as $user"
        status=0
        # --init: something has to collect the processes the shell leaves behind.
        # CD_TIMEOUT: drawing in software is slower.
        docker run --rm --init --pull=never --network none \
            --security-opt no-new-privileges --user "$user" \
            --volume "$root:/src:ro" --env CD_LOGIND=fake --env CD_TIMEOUT=1200 \
            "$image" /src/tests/run.sh || status=$?
        tested=1
        if ((status)); then
            results+=("FAIL $name as $user (exit $status)")
            failed=1
        else
            results+=("PASS $name as $user")
        fi
    done
done

echo
printf '%s\n' "${results[@]}"
((failed)) && exit 1
((tested)) || exit 2
