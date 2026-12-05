# SPDX-License-Identifier: GPL-2.0-or-later
# GNOME 48. Used by tests/distros/run.sh, which explains the settings below.
FROM debian:13-slim

RUN apt-get update \
 && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
        gnome-shell gjs dbus-daemon libglib2.0-bin gir1.2-manette-0.2 \
        gir1.2-gtk-4.0 gir1.2-adw-1 libegl-mesa0 libgl1-mesa-dri \
        fonts-dejavu-core adwaita-icon-theme libcap2-bin \
 && rm -rf /var/lib/apt/lists/*

COPY prepare.sh /prepare.sh
RUN sh /prepare.sh
USER tester
