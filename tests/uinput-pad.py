#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-2.0-or-later
"""Make one virtual gamepad through /dev/uinput, for tests/pads-test.js.

    uinput-pad.py list     print the pads this script can imitate
    uinput-pad.py check    exit with an error when making a pad is not safe
    uinput-pad.py MODE     make that pad, then read commands from stdin:
                               key CODE VALUE
                               abs CODE VALUE
                           The pad is removed at end of input.

WARNING: this can freeze a running desktop. Up to at least 0.2.13, libmanette
never leaves its read loop when a pad goes away while it still has unread
input (docs/pads.md). If gnome-shell is the program that reads the pad, the
whole desktop stops. So this script refuses to run while any gnome-shell runs,
or any program but the test that started it has libmanette loaded. It also
needs CD_ALLOW_UINPUT=1 in the environment, and it lets every reader catch up
before it removes the pad. Use a virtual machine without a desktop.

Only the gamepad node is made: no touchpad, motion sensor, mouse or keyboard
node, so the desktop has nothing it could use as a pointer or a keyboard.
Codes and ranges are the ones the kernel drivers announce.
"""

import fcntl
import os
import signal
import struct
import sys
import time

EV_SYN, EV_KEY, EV_ABS = 0, 1, 3

# The kernel names of these codes, see linux/input-event-codes.h.
SOUTH, EAST, C, NORTH, WEST, Z_BTN = 0x130, 0x131, 0x132, 0x133, 0x134, 0x135
TL, TR, TL2, TR2 = 0x136, 0x137, 0x138, 0x139
SELECT, START, MODE, THUMBL, THUMBR = 0x13a, 0x13b, 0x13c, 0x13d, 0x13e
X, Y, Z, RX, RY, RZ, GAS, BRAKE, HAT0X, HAT0Y = 0, 1, 2, 3, 4, 5, 9, 10, 16, 17

XPAD_KEYS = [SOUTH, EAST, NORTH, WEST, TL, TR, SELECT, START, MODE, THUMBL, THUMBR]
SONY_KEYS = XPAD_KEYS + [TL2, TR2]
NINTENDO_KEYS = SONY_KEYS + [Z_BTN]
HID_KEYS = list(range(0x130, 0x13f))

STICK16 = (-32768, 32767, 16, 128)
HAT = (-1, 1, 0, 0)
HATS = {HAT0X: HAT, HAT0Y: HAT}

# drivers/input/joystick/xpad.c
XPAD_ABS = {X: STICK16, Y: STICK16, RX: STICK16, RY: STICK16,
            Z: (0, 255, 0, 0), RZ: (0, 255, 0, 0), **HATS}
# drivers/hid/hid-playstation.c
BYTE = (0, 255, 0, 0)
SONY_ABS = {X: BYTE, Y: BYTE, Z: BYTE, RX: BYTE, RY: BYTE, RZ: BYTE, **HATS}
# drivers/hid/hid-nintendo.c
NSTICK = (-32767, 32767, 250, 500)
NINTENDO_ABS = {X: NSTICK, Y: NSTICK, RX: NSTICK, RY: NSTICK, **HATS}
# Xbox pads over Bluetooth: right stick on Z/RZ, triggers on GAS/BRAKE.
BT_STICK = (0, 65535, 255, 4095)
XBOX_BT_ABS = {X: BT_STICK, Y: BT_STICK, Z: BT_STICK, RZ: BT_STICK,
               GAS: (0, 1023, 3, 63), BRAKE: (0, 1023, 3, 63), **HATS}
GENERIC_ABS = {X: BYTE, Y: BYTE, Z: BYTE, RZ: BYTE, **HATS}

USB, BLUETOOTH = 3, 5

# mode: (bus, vendor, product, version, keys, axes)
PADS = {
    # In libmanette's database.
    'xbox-usb': (USB, 0x045e, 0x028e, 0x0114, XPAD_KEYS, XPAD_ABS),
    'xbox-bt': (BLUETOOTH, 0x045e, 0x0b20, 0x0517, HID_KEYS, XBOX_BT_ABS),
    'dualsense': (USB, 0x054c, 0x0ce6, 0x8111, SONY_KEYS, SONY_ABS),
    'switch-pro': (USB, 0x057e, 0x2009, 0x8111, NINTENDO_KEYS, NINTENDO_ABS),
    # Not in the database: 1209 is a vendor id shared by hobby projects.
    'plain-xpad': (USB, 0x1209, 0xfff1, 0x0001, XPAD_KEYS, XPAD_ABS),
    'plain-bt': (BLUETOOTH, 0x1209, 0xfff2, 0x0001, HID_KEYS, XBOX_BT_ABS),
    'generic-hid': (USB, 0x1209, 0xfff3, 0x0001, HID_KEYS[:12], GENERIC_ABS),
    # Steam's own virtual pad.
    'steam-virtual': (USB, 0x28de, 0x11ff, 0x0001, XPAD_KEYS, XPAD_ABS),
}

# Ids of real pads that a running desktop extension may already listen to.
# A virtual pad with one of these could move the real pointer.
FORBIDDEN = {(0x045e, 0x0b13), (0x045e, 0x0b12), (0x2dc8, 0x3106), (0x2dc8, 0x3109)}

# How long to wait between the last event and the removal, see the warning above.
DRAIN_SECONDS = 0.5

# Nobody needs the pad for longer than this, even if the test hangs.
MAX_SECONDS = 30


def _ioc(direction, number, size):
    return (direction << 30) | (size << 16) | (ord('U') << 8) | number


UI_DEV_CREATE = _ioc(0, 1, 0)
UI_DEV_DESTROY = _ioc(0, 2, 0)
UI_DEV_SETUP = _ioc(1, 3, 92)
UI_ABS_SETUP = _ioc(1, 4, 28)
UI_SET_EVBIT = _ioc(1, 100, 4)
UI_SET_KEYBIT = _ioc(1, 101, 4)


def emit(fd, kind, code, value):
    for event in ((kind, code, value), (EV_SYN, 0, 0)):
        os.write(fd, struct.pack('@llHHi', 0, 0, *event))


def rest(spec, code):
    low, high = spec[0], spec[1]
    # Triggers rest at their lowest value, sticks and hats in the middle.
    return low if high in (255, 1023) and code in (Z, RZ, GAS, BRAKE) else (low + high + 1) // 2


def programs_at_risk():
    """Every gnome-shell, and what has libmanette loaded, except our parent."""
    found = []
    for pid in filter(str.isdigit, os.listdir('/proc')):
        if int(pid) == os.getppid():
            continue
        try:
            with open(f'/proc/{pid}/comm') as file:
                name = file.read().strip()
            try:
                with open(f'/proc/{pid}/maps') as file:
                    loaded = 'libmanette' in file.read()
            except PermissionError:
                loaded = False      # somebody else's
        except (FileNotFoundError, ProcessLookupError):
            continue    # it ended while we looked
        # Any user's, the login screen too. Some systems start it as a wrapper
        # with a longer name.
        if loaded or 'gnome-shell' in name:
            found.append(f'{name} ({pid})')
    return found


def check():
    if os.environ.get('CD_ALLOW_UINPUT') != '1':
        sys.exit('refusing to make a pad: CD_ALLOW_UINPUT=1 is not set')
    others = programs_at_risk()
    if others:
        sys.exit('refusing to make a pad, it could hang: ' + ', '.join(others))
    if not os.access('/dev/uinput', os.W_OK):
        sys.exit('/dev/uinput is not writable')


def run(mode):
    bus, vendor, product, version, keys, axes = PADS[mode]
    if (vendor, product) in FORBIDDEN:
        sys.exit(f'refusing to imitate {vendor:04x}:{product:04x}')

    check()
    # Leave through the clean-up below, not at once.
    for number in (signal.SIGALRM, signal.SIGTERM, signal.SIGINT):
        signal.signal(number, lambda *_: sys.exit('stopped'))
    signal.alarm(MAX_SECONDS)
    fd = os.open('/dev/uinput', os.O_WRONLY)
    fcntl.ioctl(fd, UI_SET_EVBIT, EV_KEY)
    for code in keys:
        fcntl.ioctl(fd, UI_SET_KEYBIT, code)
    fcntl.ioctl(fd, UI_SET_EVBIT, EV_ABS)
    for code, (low, high, fuzz, flat) in axes.items():
        fcntl.ioctl(fd, UI_ABS_SETUP, struct.pack(
            '@Hxxiiiiii', code, rest(axes[code], code), low, high, fuzz, flat, 0))
    fcntl.ioctl(fd, UI_DEV_SETUP, struct.pack(
        '@HHHH80sI', bus, vendor, product, version, f'virtual test pad {mode}'.encode(), 0))
    fcntl.ioctl(fd, UI_DEV_CREATE)
    try:
        print('ready', flush=True)
        for line in sys.stdin:
            kind, code, value = line.split()
            emit(fd, EV_KEY if kind == 'key' else EV_ABS, int(code, 0), int(value, 0))
    finally:
        for code in keys:
            emit(fd, EV_KEY, code, 0)
        for code, spec in axes.items():
            emit(fd, EV_ABS, code, rest(spec, code))
        time.sleep(DRAIN_SECONDS)
        fcntl.ioctl(fd, UI_DEV_DESTROY)
        os.close(fd)


if len(sys.argv) != 2 or sys.argv[1] not in [*PADS, 'list', 'check']:
    sys.exit(__doc__)
if sys.argv[1] == 'list':
    for name, pad in PADS.items():
        print(f'{name}: {pad[1]:04x}:{pad[2]:04x} version {pad[3]:04x}')
elif sys.argv[1] == 'check':
    check()
else:
    run(sys.argv[1])
