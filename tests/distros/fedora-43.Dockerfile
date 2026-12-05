# SPDX-License-Identifier: GPL-2.0-or-later
# GNOME 49. Used by tests/distros/run.sh, which explains the settings below.
#
# Fedora 43 reached its end of life on 2026-12-02. It is here because no
# supported Debian, Ubuntu or Fedora release has GNOME 49 any more. When its
# packages leave the mirrors, drop this file or point dnf at the archive.
FROM fedora:43

# gdm is only here for the settings schema of the login screen.
RUN dnf install -y --setopt=install_weak_deps=False \
        gnome-shell gdm gjs dbus-daemon glib2 libmanette gtk4 libadwaita \
        mesa-libEGL mesa-dri-drivers dejavu-sans-fonts adwaita-icon-theme \
        libcap util-linux gawk findutils \
 && dnf clean all

COPY prepare.sh /prepare.sh
RUN sh /prepare.sh
USER tester
