# Joydesk

A GNOME Shell extension. It lets a game controller drive the desktop, the lock
screen and, if you opt in, the login screen. The left stick moves the pointer.
Buttons click, press Enter, Tab and the arrow keys. GNOME's own on-screen
keyboard opens by itself when you click a text box and the controller was the
last thing you used.

It works on GNOME only, not on KDE Plasma or other desktops.

It works with any controller that libmanette has a mapping for. libmanette is
the library GNOME uses for game controllers, and it reads SDL's controller
database. The pad needs a stick to move the pointer: no button moves it. A pad
without a stick (a D-pad-only pad, for example) still works for Tab, Enter and
Escape (and the arrow keys, if you set the D-pad to them), but cannot click or use the on-screen keyboard, so it
cannot type a password.

**Tested on GNOME 51 only**, on CachyOS (Arch based). The code was also written
against the GNOME 48 to 50 sources, and the compatibility code for them is still
in the extension, but it has never been run on those versions, so they are not
listed in `metadata.json`. No other distribution was run.

Used by hand so far: one computer, with an Xbox Wireless Controller over
Bluetooth, on the login screen and the desktop. An 8BitDo pad with a 2.4 GHz dongle
was recognised with the right button layout. The tests also feed in the data of
other pads. Other real pads should work if libmanette knows them, but nobody has
tried them yet.

## What the buttons do

Buttons are named by where they sit, not by the label printed on them. So a
Nintendo pad works the same way as the others. This is the default. You can
change every button in the settings window (see below).

| Position | Xbox | PlayStation | Switch | Default action |
|---|---|---|---|---|
| Left stick | | | | Moves the pointer |
| Right stick | | | | Scrolls |
| Bottom | A | Cross | B | Left click. Hold and move to drag. |
| Right | B | Circle | A | Escape |
| Left | X | Square | Y | Right click |
| Top | Y | Triangle | X | Show or hide the on-screen keyboard |
| Start | Menu | Options | Plus | Enter |
| Select | View | Create or Share | Minus | Tap: Overview. Hold: start an app you choose. |
| Right bumper | RB | R1 | R | Tab |
| Left bumper | LB | L1 | L | Shift+Tab |
| D-pad | | | | Up / down: volume up / down. Left / right: workspace to the left / right. Not on the lock and login screens. |
| Left trigger held, scroll stick up / down | LT | L2 | ZL | Zoom in / out (Ctrl and + / Ctrl and -) |
| Left trigger on its own | LT | L2 | ZL | Slow pointer: while held, the pointer moves at a third of its speed |
| Right trigger | RT | R2 | ZR | Backspace. Hold to repeat. |
| Left stick click | LS | L3 | | Mute |
| Right stick click | RS | R3 | | Play or pause |
| Middle | Xbox | PS | Home | Leave a game, and go back to it. Turn it off if you want Steam to have this button. |
| Select and Middle, held together | | | | Pause or resume the controller. Fixed. |
| Select and Start, held together | | | | Nothing. Left free for other tools. |

On the lock screen and the login screen, Start (or any button set to Enter)
does nothing while the password box is empty. See "Security" for why.

The zoom is for the window under the pointer, which also gets the focus. It works
in browsers and other apps that use Ctrl and + / Ctrl and -. You
can switch it off in the settings window. It is off on the lock screen and the
login screen. With some keyboard layouts (for example French, German or Swiss)
some apps do not react to one of the two keys. In LibreOffice Calc the same keys
insert and delete cells.

## Requirements

- GNOME Shell 51. This is the only version it was run on (see above). 48 to 50 are not listed in `metadata.json`, so GNOME will not load it there.
- libmanette with its GObject typelib (`Manette-0.2.typelib`). The installer
  checks for it. If it is missing, the installer prints the command for your
  distribution and does not run it. The package names are:
  - Debian, Ubuntu: `sudo apt install gir1.2-manette-0.2`
  - Fedora: `sudo dnf install libmanette`
  - Arch: `sudo pacman -S libmanette`
  - openSUSE: `sudo zypper install typelib-1_0-Manette-0_2-0`
- `glib-compile-schemas` (part of GLib's tools) to build the settings schema.
- `bash`. For the login-screen option also `sudo` and GDM.

## Install

For your user only. No root needed:

```sh
./install.sh
```

Then log out and back in (GNOME Shell reads new extensions at login) and run:

```sh
gnome-extensions enable joydesk@devwebeloper.github.io
```

`./install.sh --enable` runs that command for you if the running shell already
knows the extension. `./install.sh --dry-run` shows what would happen and
changes nothing.

You can also build a zip for extensions.gnome.org with `make pack`.

## The login-screen option

A per-user install does not reach the login screen. The login screen runs as
another user (the GDM user) and loads extensions from the system folder, not
from your home folder.

```sh
./install.sh --login-screen
```

It prints exactly what it will change, then asks y/N (`--yes` skips the
question). Run it as yourself, not with `sudo` in front: it uses `sudo` only for
those commands (and stops with a message if you run it under `sudo`, because your
settings are not visible to root). It does not restart GDM and does not log anyone
out. It does this:

1. Copies the extension to `/usr/share/gnome-shell/extensions/`, owned by root
   (folders 755, files 644).
2. Adds the extension to the GDM user's `enabled-extensions` list **without
   removing the ones already there**. dconf takes a list whole from the first
   place that sets it, so the installer writes the old list plus this
   extension. Which file it writes depends on your distribution:
   - Fedora-like (the GDM profile has `system-db:gdm`): a file
     `/etc/dconf/db/gdm.d/90-joydesk`, then
     `dconf compile /etc/dconf/db/gdm /etc/dconf/db/gdm.d`. The installer does not use
     `dconf update`: it also tells a running desktop that system settings changed,
     and GNOME Shell then reloads every extension. `compile` writes the same file and sends
     nothing. It compiles to a temporary file first, so a failure leaves the old one.
   - Debian-like: a marked block at the end of `/etc/gdm3/greeter.dconf-defaults`.
     Debian reads that file when GDM starts, so this works after a reboot.
   - Arch-like (the GDM profile has no `system-db:gdm`): a new
     `/etc/dconf/profile/gdm` that is the shipped profile plus
     `system-db:gdm`, then the same file in `gdm.d` as above.
3. Copies your current Joydesk settings (changed buttons, speeds) into
   that same file, so the login screen uses them. The settings are copied when
   you run the installer. **If you change a setting later, run
   `./install.sh --login-screen` again.** Without this step the login screen
   uses the default buttons, because GDM runs as another user and cannot see
   your settings.

It refuses, and changes nothing, when the layout is not one it knows: no GDM,
image-based systems with a read-only `/usr` (Silverblue, Bazzite), NixOS, a
profile line it does not recognise, a customised profile, a lock on
`enabled-extensions`, another file that would win over ours, a file in
`/etc/dconf/db/gdm.d` that your user cannot read, or a half-edited marked block
(BEGIN without END) in the Debian file.

If a run is stopped half way (Ctrl+C, full disk), run it again: it compiles and
compares every time, so it finishes the job, and `./uninstall.sh --login-screen`
cleans up what a stopped run left. A system copy with the wrong owner or
modes is replaced, not trusted.

If you have both a user copy and a system copy, GNOME loads the user copy in
your session and ignores the system copy. `--login-screen` updates both. A
plain `./install.sh` warns you if the system copy is older.

A value set in the GDM user's own dconf database beats everything above, and
the installer cannot read it. If the login screen does not load the extension,
the installer prints a command that should show what the login screen sees.

**Used on one real GDM login screen so far** (GNOME 51, Arch-based, an earlier
version). The install steps are tested
with fake files only (see Tests).

### Bluetooth on first boot

A Bluetooth pad works on the login screen only if it was paired and trusted
before. A pad with a USB cable or a 2.4 GHz dongle needs no pairing.

## Settings

Open the settings with `gnome-extensions prefs joydesk@devwebeloper.github.io`
or from the Extensions app. The settings window shows:

- the controllers that are connected now
- every button, so you can change what it does
- pointer speed and scroll speed
- the on-screen keyboard: a number row above the letters, larger keys, and word
  suggestions (all on by default, see below)

![The Controllers page: connected controllers and a live test](docs/prefs-controllers.png)

Smaller options: dead zone, swapping the sticks, natural scrolling, opening the
on-screen keyboard by itself, pausing in full screen, leaving a game with the
middle button, and which app Select starts when held.

### The on-screen keyboard

It is GNOME's own keyboard, with a few changes while Joydesk is on.

![The keyboard with a number row, large keys and three suggested words](docs/keyboard-desktop.png)

- It opens when you click a text field with the controller. A click on something
  else that only puts the cursor into a text field, like a chat in a list, does not
  open it. In an app Joydesk tells the two apart by the pointer, which looks
  like an "I" over text. With a pointer theme of another shape it cannot, and then
  you open the keyboard yourself.
- The button at the top (Y or Triangle) opens and closes it at any time.
- The lock and login screens always open it, and it is not higher there, so that it
  does not cover the password field.
- It suggests up to three words that begin with what you typed. A click puts the
  word in, with a space after it. There are words for English and Arabic keyboard
  layouts.

The words come from two lists in `extension/words/`. Nothing is learned, saved or
sent, and no other package is needed. There are no suggestions on the lock and login
screens, in GNOME's own text fields, in terminals, or in fields for passwords, PINs,
numbers and addresses. Apps say themselves what kind of field it is. If an app shows
a password in an ordinary text field, words can appear there too. Some apps do not
tell the keyboard what is in their text field, and then there are no suggestions.

## How it works

1. A small helper program (`extension/pad-helper.js`, run by `gjs`) reads the
   controllers through libmanette. libmanette 0.2 can hang when a controller
   vanishes in the middle of a press, and inside GNOME Shell that would freeze
   the whole desktop. So GNOME Shell never loads it. If the helper hangs, the
   extension kills it, lets go of everything held and starts it again.
2. The extension, inside GNOME Shell, turns stick and button events into a
   virtual pointer and a virtual keyboard made inside the shell. There is no
   `/dev/uinput` and no root service.
3. Each button is turned into an action by a small table (`extension/actions.js`).
4. GNOME's own on-screen keyboard is opened when the controller was the last input.
5. In a game the controller is only read, never grabbed (see Games).

## Security on the login screen

- The extension makes its virtual pointer and keyboard inside gnome-shell
  only. It does not use `/dev/uinput`, there is no root service, and there is
  nothing other programs can write to.
- Anyone holding a paired controller can press buttons on the login and lock
  screen, like a wireless keyboard. They still need the password.
- Extension code runs inside the login screen process. That is why the system
  copy must be owned by root, and why the installer makes it so.
- The empty-password guard: a controller button set to Enter does nothing on an
  empty password field. Otherwise one press would send an empty password, and
  `pam_faillock` counts that as a failed try. A few of those can lock the
  account. The guard does not cover the Enter key of the on-screen keyboard or
  the arrow button next to the field: GNOME handles those itself, so clicking
  one of them with the pad on an empty field counts as a try, as it does with a mouse.
- Actions that only make sense in a logged-in desktop (Overview, closing
  windows, volume and so on) do nothing on the lock and login screens.
- The helper runs as the same user as the screen it serves, with no extra
  rights. It talks to the extension through a private pipe.
- Tested on one real GDM login screen so far (GNOME 51, Arch-based), with an
  earlier version that had the same default buttons.

## Games

The controller is read, not grabbed. Games that read it directly still get
every press. While a window is full screen, Joydesk pauses itself, so
a game does not also move your pointer. A game in a normal window gets the
button presses and the desktop gets them too. If that is a problem, pause with
Select and the middle button (Xbox, PS or Home) held together for one and a half
seconds.

A pause you start this way lasts until you hold them again. Going to
the lock or login screen also ends it, so you can always unlock with the pad.
Select and Start held together do nothing in Joydesk. They are left free for
other tools. Because Start can still be part of that, its own action happens
when you let go of it, not when you press it. Mouse buttons and repeating keys
set on Start begin after holding it for 0.2 seconds.

The button in the middle (Xbox, PS or Home) can put a game away. This is off
until you turn on "Leave a game with ..." in the settings. A short press
minimizes the full-screen window or game and shows the desktop, where the
controller works again. The next press brings the game back. A long press does
nothing, because that turns many controllers off. The game is not paused or
closed by this. Held together with Select, this button pauses Joydesk instead and
does nothing else. Steam uses the same button, so turn off the Steam overlay, and
the option that lets this button focus Steam, in Steam's settings. Not yet
tested with a real game.

Steam's desktop controller mode can fight with this. Steam can turn a pad into
its own virtual pad and handle it itself. Joydesk ignores Steam's
virtual pad so presses are not counted twice. If the two still conflict, look
in Steam's settings for the controller page and turn off Steam Input for the
desktop. The menu names change between Steam versions, and this has not been
tested.

## Compared with DualShell

[DualShell](https://codeberg.org/inbalboa/gnome-dualshell) is another GNOME
extension for a gamepad. Checked against its code in December 2026:

- **No desktop freeze.** DualShell loads libmanette inside GNOME Shell.
  Joydesk reads the pad in a separate helper, so a libmanette hang cannot
  freeze the desktop (see How it works).
- **Login and lock screen.** DualShell runs only after you log in. Joydesk
  also runs on the lock screen and, with `--login-screen`, on the login screen.
- **On-screen keyboard by itself.** DualShell opens the keyboard only from a
  button. Joydesk opens it when you click a text box with the controller.

## FAQ

**How do I use a game controller as a mouse on GNOME?**
Install Joydesk with `./install.sh`, log out and back in, and enable it. The
left stick moves the pointer, the bottom button (A on Xbox) left-clicks and the
left button (X on Xbox) right-clicks. No root service or system daemon is needed.

**Which GNOME versions does Joydesk work on?**
GNOME 51. It was tested on CachyOS (Arch based) only. The code was written
against the GNOME 48 to 50 sources too, but it has never been run there, so
GNOME will not load it on those versions.

**Which controllers work? Xbox, PlayStation, 8BitDo, Switch?**
Any controller that libmanette has a mapping for. An Xbox Wireless Controller
over Bluetooth was used by hand, and an 8BitDo pad with a 2.4 GHz dongle was
recognised with the right layout. Other pads should work but nobody has tried
them yet. The pad needs a stick to move the pointer.

**Can I unlock or log in to GNOME with a controller?**
Yes, if the pad has a stick. On the lock screen GNOME's on-screen keyboard
opens by itself, so you can type your password. The login screen works too
after `./install.sh --login-screen`, which asks first and uses sudo. A Bluetooth
pad must be paired and trusted before boot.

**Does Joydesk need root or /dev/uinput?**
No. The virtual pointer and keyboard are made inside GNOME Shell. Root is used
only for the optional login-screen step.

**Will Joydesk get in the way of games or Steam?**
The controller is read, not grabbed, so games still get every press. Joydesk
pauses itself while a window is full screen. To pause it by hand, hold Select
and the middle button (Xbox, PS or Home) together. Steam's desktop controller
mode can conflict, see Games.

**Is Joydesk on extensions.gnome.org?**
Not yet. Install it from this repository with `./install.sh`. `make pack`
builds the zip for extensions.gnome.org.

**Does it need Aura Glass?**
No. Joydesk works on any GNOME 51 desktop. The
[Aura Glass](https://github.com/DevWebeloper/aura-glass) theme installs it as a
recommended extension, off until you turn it on.

**Does it work on KDE Plasma or other desktops?**
No. GNOME only.

## Troubleshooting

- Nothing happens: is the extension enabled? `gnome-extensions list --enabled`.
  Is the typelib installed? Run `./install.sh --dry-run` and read the first lines.
- The extension is not found after install: log out and back in.
- It does not load on GNOME 50 or older: it is listed for GNOME 51 only, the one version it was run on.
- A button is stuck or does the wrong thing: change it in the settings window.
- The login screen does not load it: run `./install.sh --login-screen --dry-run`
  to see the layout it found. On Debian-like systems, reboot once.
- Presses are counted twice: Steam may be running its desktop controller mode.
  See Games.

## Uninstall

```sh
./uninstall.sh                 # your per-user copy
./uninstall.sh --login-screen  # also the system copy and the GDM changes
```

It removes only what the installer made. The file or marked block it wrote is
removed; other extensions in the GDM list, and everything else in those files,
stay as they are. A user copy that is a link (your working copy) is left alone.
`--dry-run` shows what would go.

## Tests

`make test` runs them all. `tests/install-test.sh` checks the installer and
uninstaller with a fake root, a fake home and stub `sudo`, `dconf` and
`gnome-shell`. It never uses the real ones. It cannot prove root ownership
(that needs real root) and it says nothing about a real GDM.

## Licence

GPL-2.0-or-later. See [LICENSE](LICENSE) (GNU GPL version 2).

The word lists in `extension/words/` are CC0 1.0 (public domain). They are counted
from the sentences of [Mozilla Common Voice](https://github.com/common-voice/common-voice),
which are CC0 too. `tools/make-words.py` makes them and says from which files.
