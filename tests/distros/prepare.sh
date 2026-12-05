#!/bin/sh
# SPDX-License-Identifier: GPL-2.0-or-later
# Runs while an image is built, after the packages are installed.
set -eu

# Some packages give gnome-shell the right to raise its own priority. A
# container does not have that right, and then the program does not start.
setcap -r "$(command -v gnome-shell)" 2>/dev/null || true

# D-Bus wants a machine id, and a name for the user id it runs under.
[ -s /etc/machine-id ] || tr -d - < /proc/sys/kernel/random/uuid > /etc/machine-id
id tester >/dev/null 2>&1 || useradd --create-home --uid 1001 tester

# GNOME takes this folder as the sign that logind is there. tests/run.sh then
# answers as logind itself.
mkdir -p /run/systemd/seats
