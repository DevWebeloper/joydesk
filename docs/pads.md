# Controllers through libmanette: what we know

`D`, `E`, `P`, `M` are `manette-device.c`, `manette-evdev-backend.c`,
`manette-mapping.c`, `manette-monitor.c` of **0.2.13**, in `src/` of its source.
"Seen" means run with the real libmanette 0.2.13 and virtual (uinput) pads.
Kernel files are from v6.18.

## 1. DANGER: libmanette can freeze GNOME Shell

- `E:206-212` loops `while (libevdev_has_event_pending (dev))` and ignores the
  errors of `libevdev_next_event`.
- `libevdev_has_event_pending` returns the plain result of `poll()` (libevdev
  1.13.4, `libevdev.c:1222-1240`). That is also 1 for "device is gone".
- For a device that is gone, the kernel's poll says HUP and ERR
  (`drivers/input/evdev.c:616-619`) and reading always fails with ENODEV
  (`evdev.c:569-570`). So the loop **never ends** and the program hangs.
- The loop starts only if unread input is waiting at that moment (the watch is
  for `G_IO_IN`, `E:278`). The kernel itself makes such input when a pad
  vanishes **with a button down** (`drivers/input/input.c:710-715`). A stick
  that is moving does it too.
- Upstream's main branch has the same loop at the time of writing.
- Seen: the test program hung at full CPU in 2 of 3 runs that removed a pad
  with a button down. A headless GNOME Shell was found spinning, still holding
  the deleted device file.
- Very likely, not seen directly: a normal desktop session froze the same way.
  Counting back from its first D-Bus timeout, it stopped answering within about
  two seconds of such a removal. No stack trace was taken of any of these.
- Not tested: a real pad. The code says it can happen when a battery dies or a
  cable is pulled while a button is held.
- `pads.js` cannot prevent this; JavaScript has no access to that loop. It
  needs a fix in libmanette: leave the loop, and drop the watch, on any error
  other than EAGAIN. Any program that loads libmanette has this risk.
- So our gnome-shell code never loads it. A program of its own does (section 9).
- **Never make or remove virtual pads while a desktop with libmanette loaded is
  running.** `tests/uinput-pad.py` refuses to.

## 2. Which events come, with and without a mapping

| Input | raw `event` | no mapping | with a mapping |
|---|---|---|---|
| button | always, first (`D:286-300`) | the same event on `button-press-event` / `-release-event` | one event per mapping entry, or nothing |
| axis | always, first | `absolute-axis-event`, kernel code | stick: code 0, 1, 3 or 4. Trigger: a **button** |
| hat | always, first | `hat-axis-event`, code 16 or 17 | D-pad **buttons** |

- Signals are sent later, from an idle callback, in order (`D:123-132`).
- `get_hardware_code()` stays the kernel code after mapping.
  `get_hardware_index()` is the button's number in the mapping text
  (`E:282-297`), or the **axis code** (see 3).
- SYN comes as `EVENT_NOTHING` with an old index (`E:190-191`, seen). Key repeat
  (value 2) comes as another press (`E:149`, seen).
- D-pad: buttons `0x220-0x223` (up, down, left, right). The centre of a hat
  releases both directions of that axis (seen).
- Triggers: always buttons `0x138` and `0x139`. A whole axis counts as pressed
  above its middle, a half axis above 0.5 (`manette-event-mapping.c:138-147`).
  There is no hysteresis, and the press repeats with every movement (seen).
- Sticks: left 0 and 1, right **3 and 4** (`P:280-311`).
- Half and inverted axes (`+a2`, `-a2`, `a2~`, `+leftx:`): parser `P:170-218`,
  use `manette-event-mapping.c:100-137`.
- Values run from -1 to 1 around the middle of the range (`E:108-133`): a stick
  rests at 0, a raw trigger at **-1**. The state at connect time is not sent.
- After lost events (SYN_DROPPED) the repair events are thrown away
  (`E:206-212`), so a release can be missed if the shell stalls. Not tested.

## 3. libmanette mixes up some axes

The mapping text counts the axes that **exist** (a0, a1, ...). libmanette
compares that number with the kernel **code** (`E:180`). Same in 0.2.9 to 0.2.13
and in main.

- No gaps in the codes (xpad, hid-playstation): correct.
- Switch Pro (0, 1, 3, 4): right stick X arrives as Y, and real Y is lost. Seen.
- Xbox over Bluetooth (0, 1, 2, 5, 9, 10): right stick Y presses the left
  trigger, and the right trigger does nothing. Seen.

So `pads.js` uses only the raw `event` signal and applies the mapping text
itself. It reads the list of axes from `/sys/class/input`, because `has_input()`
describes the mapped pad, not the real one, when there is a mapping (seen). If
that list cannot be read, axes are left out, never guessed.

## 4. Codes 307 and 308

On a **mapped** pad 307 (`0x133`) is **north** and 308 (`0x134`) is **west**, for
all three makers (`P:280-311`: `y` gives BTN_NORTH, `x` gives BTN_WEST).

| Pad | physical west button | raw | mapped |
|---|---|---|---|
| Xbox | X | 307 | 308, seen |
| PlayStation | Square | 308 | 308, seen |
| Switch Pro | Y | 308 | 308, seen |

**Raw** codes differ by driver, which is why an unmapped pad needs care:
`xpad.c:865-866, 927-928` and `hid-steam.c:1478-1480, 1652-1654` send X (west) as
307. `hid-playstation.c:555-556, 1469-1472, 2420-2423` and
`hid-nintendo.c:398-399, 421-422, 449-450` send west as 308.

"Seen" proves libmanette's part, with virtual pads. Which physical button sends
which raw code comes from the driver source, not from pressing a real pad.

## 5. The database

Applied by the monitor without being asked (`M:81-101, 134-135`), and
`~/.config/libmanette/gamecontrollerdb` is added. A pad matches only if the
**whole GUID** is equal, including the version number. Another firmware version
means no mapping.

| Pad | In the database of 0.2.13 |
|---|---|
| Xbox Series, USB or xpad `045e:0b12` | yes, versions 0105 to 1705, not every one |
| Xbox Series, Bluetooth `045e:0b13` | yes: 0105 0505 0705 0905 1105 1305 1505 1705 2205 (byte order as in the GUID) |
| Xbox One, Bluetooth `045e:02e0 02fd 0b05 0b20 0b22` | a few versions each |
| 8BitDo `2dc8:3106` | yes |
| 8BitDo `2dc8:3109` | **no** |
| DS4 `054c:05c4 09cc`, DualSense `0ce6`, Edge `0df2` | yes, USB and Bluetooth |
| Switch Pro `057e:2009` | yes, USB and Bluetooth |
| Joy-Con `057e:2006 2007`, and the combined pair | yes |
| Charging grip `057e:200e` | not found |
| Steam Controller `28de:1102 1142` | yes, but see below |
| Steam Deck `28de:1205` | not needed: libmanette reads it itself since 0.2.10 (`E:272-274`) |

**What happens to a pad that is missing:** libmanette passes the raw events on.
`pads.js` then goes by the kernel codes:

- With BTN_SOUTH, BTN_EAST, X and Y, and no BTN_C: a gamepad driver made it. The
  right stick is RX/RY, the triggers are Z/RZ (or buttons). `2dc8:3109` falls
  here if it uses xpad. The rule was seen with a made-up id, not with that pad.
- With BTN_C (the kernel only numbered the buttons): accepted only with Z, RZ,
  GAS and BRAKE, the layout of Xbox and Android pads over Bluetooth.
- Anything else is **ignored**: listed with reason `unknown-layout`, and logged
  once. A trigger taken for a stick would push the pointer for ever.

Known limits: some database entries for the Steam Controller, and those for the
Deck, count hats as extra axes, so `pads.js` has no triggers there. For the Deck
that matters only with 0.2.9; newer versions read it without the database. No
Steam device was tested. An unmapped N64 pad or the
first Xbox pad is ignored. Steam's virtual pad (`28de:11ff`) is always ignored.

## 6. Versions

- 0.2.9: first version with `get_guid()` and `get_mapping()`. It still lists
  `28de:11ff`.
- 0.2.10 and 0.2.11: Steam Deck driver, hat releases and half axes fixed, sensors
  and touchpads of Sony pads filtered.
- 0.2.12: Steam Deck dead zone. 0.2.13: newer database.
- **"Manette-1" exists only in upstream's main branch** (1.0.alpha, no release).
  It drops the `event` signal, `ManetteEvent` and `Monitor.iterate()`.
  `loadManette()` therefore asks for 0.2 and gives null if only 1 is there.
- Debian 13 has 0.2.12. Ubuntu 25.04 has 0.2.9, 25.10 0.2.12, 26.04 0.2.13.
  Fedora 43 and 44, Arch and Tumbleweed have 0.2.13.
- Only 0.2.13 was run. For the others the source was compared.

## 7. Connecting and disconnecting

- Only udev "add" and "remove" count (`M:224-227`). `disconnected` (on the device)
  and `device-disconnected` (on the monitor) come together at "remove"
  (`M:143-158`, seen).
- A pad that sleeps but keeps its device file, as behind a 2.4 GHz receiver that
  stays plugged in, gives **no signal**. It just goes quiet. Over Bluetooth the
  file normally goes away, and the signal comes. Neither tested with hardware.
- A pad is opened once, read and write (`E:255`). If that fails because the user
  has no permission yet, the pad is dropped and never tried again (`M:123-124`).
  So a pad is either listed and readable, or not listed at all (from the source;
  the permission case was not tested). A rescan needs a **new** `Monitor`,
  and `pads.open()` makes one. This is what `RESCAN_S` is for.

## 8. The GUID

32 hex digits: bus, vendor, product, version, each a 32-bit little-endian number
(`D:276-284`). `050000005e040000130b000017050000` is bus 0005 (Bluetooth), vendor
`045e`, product `0b13`, version 0517. USB, Bluetooth and virtual pads have the
same form, and only the bus differs. A device without ids has `0000:0000`.

## 9. The helper program

`pad-client.js` (in gnome-shell and in the settings window) starts
`gjs -m pad-helper.js`, which loads libmanette and `pads.js`. The lines between
them and all time limits are explained at the top of `pad-client.js`.

- A helper that hangs is noticed after about 0.9 to 1.2 s while something is
  held, and after about 4 to 6 s at rest. In one step the client kills the helper
  (without waiting) and lets go of everything. It starts a new one after 0.5 s,
  and after 1, 2, 4 and 8 s if that fails again. From the sixth quick failure on
  it tries once a minute, and the log says so once. A helper that ran for more
  than a minute resets this.
- Tested with a fake helper (`tests/pad-client-test.js`): looping with a button
  down, looping at rest, looping at the start, ending, nonsense, close while it
  loops, frozen and woken again, the parent ending or being killed. Our main loop
  never paused for more than 50 ms, with all these tests running together.
- Tested with the real helper: it starts, stays alive for 8 s, ends after
  `close()` and when its parent ends or is killed. Tried once by hand, not part of
  the test file: it says so when the introspection data of libmanette is hidden.
- **Not tested:** the real libmanette hang inside the real helper, a real
  suspend, the login screen, SELinux.
- Left over: if gnome-shell itself crashes in the short time in which a helper
  loops, nobody kills that helper. It then uses one CPU core until somebody kills
  it. Seen with the fake helper, when the test program crashed. Not tested:
  whether the end of the session stops it.

Measured on one fast PC, with a timer instead of a stick (about 250 moves a
second, 2956 of them, 12 s):

| | in the same program | through the helper |
|---|---|---|
| from the callback in the sender to ours, median | 0.001 ms | 0.062 ms |
| 99 % are below | 0.002 ms | 0.130 ms |
| slowest | not measured | 2.7 ms |

- CPU while moving: helper 0.5 %, client 2 % of one core. The fake sender does
  not include the work of libmanette and `pads.js`.
- CPU at rest, real helper and one real Xbox pad, 40 s: helper 20 ms, client
  10 ms, so below 0.1 % of one core together. The clock counts in steps of 10 ms.
- Memory: the helper has 34 MB resident, part of it shared with other programs.

### Is there always a `gjs` program?

gnome-shell needs it itself: `meson.build` of 48.0, 50.0 and 51.0 looks for the
program, and the shell's own D-Bus services run `gjs -m ...`.

| | gnome-shell depends on `gjs` | `/usr/bin/gjs` is in that package |
|---|---|---|
| Debian | yes | yes |
| Fedora (rawhide) | yes | yes |
| openSUSE (GNOME:Factory) | yes | yes |
| Arch | yes | yes |
| Ubuntu (25.04, GNOME 48) | yes | yes |

NixOS uses an absolute path there, so `gjs` may not be in `PATH`. Not tested.
Without it the client calls `onMissing('gjs')`.

## 10. Every run with virtual pads

Local time, 4 December 2026, from the kernel log. All on one PC, with a desktop
running. No virtual pad was made after 15:34:42, and none may be made there again.

| When | What |
|---|---|
| 15:23:14.54 | switch-pro |
| 15:23:17.82 | xbox-bt |
| 15:23:18.42 | plain-xpad |
| 15:23:19.01 | steam-virtual |
| 15:23:27.95 | dualsense |
| 15:27:49.35 to 15:27:54.54 | full test, 10 pads |
| about 15:29 | the PC was restarted |
| 15:31:21.29 to 15:31:26.43 | full test, 10 pads |
| 15:31:37.04 to 15:31:42.12 | full test, 10 pads |
| 15:33:07.06 to 15:33:12.20 | full test, 10 pads |
| 15:34:37.08 to 15:34:42.15 | full test, 10 pads: 92 checks, 0 failed |

The 10 pads: xbox-usb, xbox-bt, dualsense, switch-pro, plain-xpad, plain-bt,
generic-hid, steam-virtual, then switch-pro and dualsense together.

The desktop's first D-Bus timeout was at 15:23:45.87. With a limit of 25 s, it
had stopped answering at about 15:23:20, right after the first four pads.
