# Distro facts

Checked 2026-12-04 from public pages. "Not verified" means I found no source.
Nothing here was run on a real machine of that distro.

**GNOME 48, 49 and 50 are untested: the extension has never been run in a real
shell of those versions.** Only their source code was read. `tests/distros/` has
Dockerfiles for Debian 13 (GNOME 48), Fedora 43 (GNOME 49) and Ubuntu 26.04
(GNOME 50), but those images have never been built and that test has never been run.

## 1. The Manette typelib (`Manette-0.2.typelib`)

The extension needs it at run time, system-wide. `gnome-shell` does not
depend on libmanette on any distro I checked, so do not assume it is there.

| Distro | Package with the typelib | Pulled in by GNOME by default? | GNOME Shell now |
|---|---|---|---|
| Debian 13 "trixie" | `gir1.2-manette-0.2` 0.2.12 ([search](https://packages.debian.org/search?searchon=contents&keywords=Manette-0.2.typelib&mode=exactfilename&suite=stable&arch=any)) | No dependency from `gnome-shell` ([Depends list](https://packages.debian.org/trixie/gnome-shell)); `gir1.2-manette-0.2` page lists no reverse dependants ([page](https://packages.debian.org/trixie/gir1.2-manette-0.2)). Treat as not installed. | 48.7 ([page](https://packages.debian.org/trixie/gnome-shell)) |
| Debian testing "forky" | `gir1.2-manette-0.2` 0.2.13 ([page](https://packages.debian.org/forky/gir1.2-manette-0.2)) | as above | 51.0 ([page](https://packages.debian.org/forky/gnome-shell)) |
| Ubuntu 26.04 | `gir1.2-manette-0.2` ([search](https://packages.ubuntu.com/search?searchon=contents&keywords=Manette-0.2.typelib&mode=exactfilename&suite=resolute&arch=any)) | Not verified | 50.1 ([Launchpad](https://api.launchpad.net/1.0/ubuntu/+archive/primary?ws.op=getPublishedSources&source_name=gnome-shell&exact_match=true&status=Published)) |
| Ubuntu 25.10 | same package name (libmanette 0.2.12, [Launchpad](https://api.launchpad.net/1.0/ubuntu/+archive/primary?ws.op=getPublishedSources&source_name=libmanette&exact_match=true&status=Published)) | Not verified | 49.0 (same Launchpad link as 26.04) |
| Fedora 43 / 44 / 45 | the `libmanette` package itself ([F44 page](https://packages.fedoraproject.org/pkgs/libmanette/libmanette/fedora-44.html), lists the typelib among its files) | Not verified | 49.10 / 50.6 / 51.1 ([page](https://packages.fedoraproject.org/pkgs/gnome-shell/gnome-shell/)) |
| Arch | `libmanette` 0.2.13 ([files](https://archlinux.org/packages/extra/x86_64/libmanette/files/)) | Not a `gnome-shell` dependency ([page](https://archlinux.org/packages/extra/x86_64/gnome-shell/)); it is required by `gnome-games`, `quadrapassel`, `webkit2gtk-4.1`, `webkitgtk-6.0` ([page](https://archlinux.org/packages/extra/x86_64/libmanette/)), so most GNOME installs have it | 51.2 ([page](https://archlinux.org/packages/extra/x86_64/gnome-shell/)) |
| openSUSE Tumbleweed | `typelib-1_0-Manette-0_2-0` 0.2.13 ([repo listing](https://download.opensuse.org/tumbleweed/repo/oss/x86_64/)); the package name is from the listing, the file inside it is from a search snippet of the spec | Not verified | 51.1 (same listing) |
| openSUSE Leap 16.0 | `typelib-1_0-Manette-0_2-0` 0.2.9 ([listing](https://download.opensuse.org/distribution/leap/16.0/repo/oss/x86_64/)) | Not verified | 48.4 (same listing) |
| NixOS | `libmanette` 0.2.13, built with introspection when the platform supports it ([package.nix](https://raw.githubusercontent.com/NixOS/nixpkgs/master/pkgs/by-name/li/libmanette/package.nix)) | Not verified. The `gnome-shell` package lists `webkitgtk_6_0` as a run-time typelib input but not libmanette ([package.nix](https://raw.githubusercontent.com/NixOS/nixpkgs/master/pkgs/by-name/gn/gnome-shell/package.nix)). | unstable 51.1; 25.11 has 49.4 (same file, `nixos-25.11` branch) |
| Silverblue / Bazzite (Fedora image-based) | Same RPM as Fedora (`libmanette`) | Not verified (I could not read the image manifests) | Follows the Fedora release it is built on |

GNOME 51 is out upstream ([OMG! Ubuntu](https://www.omgubuntu.co.uk/2026/09/gnome-51-released/amp)).

## 2. Where GDM reads dconf

dconf looks for a profile file first in `/etc/dconf/profile/<name>`, then in
each `XDG_DATA_DIRS` `dconf/profile/` (so `/usr/local/share`, then
`/usr/share`) ([dconf source](https://raw.githubusercontent.com/GNOME/dconf/main/engine/dconf-engine-profile.c)).
A key is taken whole from the first source that sets it, so a list in one
source REPLACES a list in a lower one. In a `.d` directory, when several
files set the same key, the lexicographically LATEST file wins
([dconf source](https://raw.githubusercontent.com/GNOME/dconf/main/bin/dconf.c),
comment "FILES-PRECEDENCE"). `dconf update` compiles `/etc/dconf/db/<db>.d` into `/etc/dconf/db/<db>`. `dconf compile /etc/dconf/db/<db> /etc/dconf/db/<db>.d` writes the same file (checked byte for byte on one machine, Arch-like) but, unlike `update`, sends no change signal; on a live desktop that signal can make GNOME Shell disable and re-enable every extension. The installer uses `compile`.

| Distro | Layout |
|---|---|
| Upstream GDM | Profile `gdm`, two lines: `user-db:user` and `file-db:/usr/share/gdm/greeter-dconf-defaults`. No `system-db:`, so `/etc/dconf/db/gdm.d` is NOT read ([gdm.in](https://raw.githubusercontent.com/GNOME/gdm/main/data/dconf/gdm.in), [profile name](https://raw.githubusercontent.com/GNOME/gdm/main/meson.build)). Its defaults do not set or lock `enabled-extensions` ([defaults](https://raw.githubusercontent.com/GNOME/gdm/main/data/dconf/defaults/00-upstream-settings), [locks](https://raw.githubusercontent.com/GNOME/gdm/main/data/dconf/defaults/locks/00-upstream-settings-locks)). |
| Arch | Ships the upstream profile at `/usr/share/dconf/profile/gdm` ([files](https://archlinux.org/packages/extra/x86_64/gdm/files/json/)); its PKGBUILD only patches ssh-agent ([PKGBUILD](https://gitlab.archlinux.org/archlinux/packaging/packages/gdm/-/raw/main/PKGBUILD)). So the upstream layout, no `system-db:`. (Contents inferred, not read.) |
| Fedora / RHEL | A patch adds `system-db:gdm`, `local`, `site`, `distro` to the profile ([RHEL 10 patch](https://gitlab.com/redhat/centos-stream/rpms/gdm/-/raw/c10s/0001-data-add-system-dconf-databases-to-gdm-profile.patch)). Fedora 44's `gdm` ships `/usr/share/dconf/profile/gdm` and `/etc/dconf/db/gdm.d/locks/` ([page](https://packages.fedoraproject.org/pkgs/gdm/gdm/fedora-44.html)). Fedora's own profile text: not verified (its git host blocks bots). |
| Debian | Greeter user and profile are named `Debian-gdm`, a link to the `gdm` profile ([changelog](https://salsa.debian.org/gnome-team/gdm/-/raw/debian/latest/debian/changelog), [gdm3.links](https://salsa.debian.org/gnome-team/gdm/-/raw/debian/latest/debian/gdm3.links)). A patch makes the profile read `file-db:/var/lib/gdm3/greeter-dconf-defaults` ([patch](https://salsa.debian.org/gnome-team/gdm/-/raw/debian/latest/debian/patches/91_dconf_database_path.patch)). That file is compiled from `/usr/share/gdm/dconf/*` on every GDM start or reload ([generate-config](https://salsa.debian.org/gnome-team/gdm/-/raw/debian/latest/debian/generate-config), [unit patch](https://salsa.debian.org/gnome-team/gdm/-/raw/debian/latest/debian/patches/92_systemd_unit.patch)). `/etc/gdm3/greeter.dconf-defaults` is linked in as `90-debian-settings` ([gdm3.links](https://salsa.debian.org/gnome-team/gdm/-/raw/debian/latest/debian/gdm3.links)). That file is the supported place for admin settings ([README.Debian](https://salsa.debian.org/gnome-team/gdm/-/raw/debian/latest/debian/README.Debian)). Again no `system-db:`. |
| Ubuntu | Not verified (packages.ubuntu.com was unreachable). The Debian changelog says upstream and Ubuntu use the user name `gdm` ([changelog](https://salsa.debian.org/gnome-team/gdm/-/raw/debian/latest/debian/changelog)). Ubuntu may or may not match Debian's layout; the installer reads the real profile and refuses what it does not recognise. |
| openSUSE | Not verified (spec hosts block bots). |
| NixOS | The profile is generated by the NixOS module from `programs.dconf.profiles.gdm.databases` ([gdm.nix](https://raw.githubusercontent.com/NixOS/nixpkgs/master/nixos/modules/services/display-managers/gdm.nix)). Not editable by an install script. |
| Silverblue / Bazzite | `/etc` is writable, `/usr` is not. Profile contents: not verified. |

What the installer does with this:
- profile has `system-db:gdm` (Fedora-like): drop-in in `/etc/dconf/db/gdm.d/`.
- Debian layout: marked block in `/etc/gdm3/greeter.dconf-defaults`.
- upstream layout (Arch-like), no `/etc` profile yet: new `/etc/dconf/profile/<name>` with `system-db:gdm` added, as in the GNOME admin guide ([guide](https://help.gnome.org/admin/system-admin-guide/stable/login-banner.html.en)), then the drop-in.
- anything else: refuse.

A value for `enabled-extensions` set in the GDM user's own `user-db` (the first profile line) beats all of the above. People who ran `gsettings set` as the gdm user may have one ([forum thread](https://discourse.gnome.org/t/how-to-enable-extension-for-the-gdm-user/18140)).

## 3. Where extensions are found

- GNOME Shell scans `<dir>/gnome-shell/extensions` for the user data dir first, then every system data dir (`GLib.get_system_data_dirs()`). Same uuid twice: the first one wins and the second is logged as "will not be loaded" ([fileUtils.js](https://raw.githubusercontent.com/GNOME/gnome-shell/main/js/misc/fileUtils.js), `_loadExtensions` in `extensionSystem.js`, GNOME 51 copy in `research/gnome51-js/`). So a per-user copy hides a system copy of the same uuid in that user's session.
- The greeter gets `XDG_DATA_DIRS` = `/usr/share/gdm/greeter` + the system data dirs ([gdm-launch-environment.c](https://raw.githubusercontent.com/GNOME/gdm/main/daemon/gdm-launch-environment.c)). GLib's default includes `/usr/local/share`, so it probably works there too. Not tested; the installer uses `/usr/share/gnome-shell/extensions`, the place system extensions normally go ([forum thread](https://discourse.gnome.org/t/how-to-enable-extension-for-the-gdm-user/18140)).
- The extension needs `"session-modes": ["gdm"]` and must be enabled for the GDM user (same thread). The per-user dir of the GDM user is not a usable place for this.
- Image-based systems (Silverblue, Bazzite, NixOS): `/usr` is read-only, so the installer refuses `--login-screen` there.
