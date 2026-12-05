// SPDX-License-Identifier: GPL-2.0-or-later
//
// The words of the settings window: what each button is called on the
// connected controller, and what each action is called.
//
// Everything is a function, because _() does not work before the settings
// window's extension object exists.

import {gettext as _} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

const DUALSENSE = ['0ce6', '0df2'];
const PS3 = ['0268'];
// Xbox 360 pads say Back and Start; later ones have the View and Menu icons.
const XBOX_360 = ['028e', '028f', '0291', '0719', '02a1'];

// Copies of Xbox controllers come from many makers, but have the name in them.
// The Steam Deck has the Xbox letters, and View and Menu buttons.
function family(pad) {
    return pad.family === 'unknown' && /x-?box|steam deck/i.test(pad.name) ? 'xbox' : pad.family;
}

/**
 * Button names for the controllers in use. With two different kinds, or a kind
 * we do not know, buttons are named by where they sit.
 *
 * @param {object[]} list - PadClient.list
 * @returns {{byPlace: boolean, long: object, short: object}} names by button;
 *   `short` are for the small buttons of the test view
 */
export function buttonNames(list) {
    const used = list.filter(pad => pad.usable);
    const families = new Set(used.map(family));
    const kind = families.size === 1 ? [...families][0] : 'unknown';
    // More than one product of the same kind: the newest words are fine.
    const product = used.length === 1 ? used[0].product : '';

    const long = {
        south: _('Bottom button'), east: _('Right button'),
        west: _('Left button'), north: _('Top button'),
        select: _('Select'), start: _('Start'), guide: _('Home'),
        lb: _('Left shoulder button'), rb: _('Right shoulder button'),
        lt: _('Left trigger'), rt: _('Right trigger'),
        ls: _('Left stick, pressed in'), rs: _('Right stick, pressed in'),
        up: _('D-pad up'), down: _('D-pad down'),
        left: _('D-pad left'), right: _('D-pad right'),
    };
    const short = {
        south: '', east: '', west: '', north: '',
        select: long.select, start: long.start, guide: long.guide,
        lb: _('Left shoulder'), rb: _('Right shoulder'),
        lt: long.lt, rt: long.rt,
    };

    // Letters and the names the makers use are the same in every language.
    const same = names => {
        Object.assign(long, names);
        Object.assign(short, names);
    };
    if (kind === 'xbox') {
        same({south: 'A', east: 'B', west: 'X', north: 'Y',
            lb: 'LB', rb: 'RB', lt: 'LT', rt: 'RT', guide: 'Xbox'});
        if (XBOX_360.includes(product))
            same({select: 'Back', start: 'Start'});
        else
            same({select: 'View', start: 'Menu'});
    } else if (kind === 'playstation') {
        same({lb: 'L1', rb: 'R1', lt: 'L2', rt: 'R2', guide: 'PS'});
        Object.assign(long, {south: _('Cross'), east: _('Circle'),
            west: _('Square'), north: _('Triangle')});
        Object.assign(short, {south: '×', east: '○', west: '□', north: '△'});
        if (PS3.includes(product))
            same({select: 'Select', start: 'Start'});
        else
            same({select: DUALSENSE.includes(product) ? 'Create' : 'Share', start: 'Options'});
    } else if (kind === 'nintendo') {
        same({south: 'B', east: 'A', west: 'Y', north: 'X',
            lb: 'L', rb: 'R', lt: 'ZL', rt: 'ZR'});
        same({select: _('Minus'), start: _('Plus')});
    }
    return {byPlace: kind === 'unknown', long, short};
}

/**
 * The actions in the order the window lists them. Which of them work on the
 * login and lock screens is not repeated here: see ACTIONS in actions.js.
 *
 * @returns {{title: string, actions: object}[]} groups of id -> [title, explanation]
 */
export function actionGroups() {
    return [{
        title: '',
        actions: {
            'none': [_('Nothing'), _('The button is not used')],
        },
    }, {
        title: _('Mouse'),
        actions: {
            'click': [_('Left click'), _('Hold and move the stick to drag')],
            'right-click': [_('Right click'), _('Opens the menu of most things')],
            'middle-click': [_('Middle click'), ''],
            'slow-pointer': [_('Slow pointer'), _('The pointer moves at a third of its speed while you hold the button')],
        },
    }, {
        title: _('Keys'),
        actions: {
            'enter': [_('Enter'), _('On the login and lock screens it does nothing while the password box is empty')],
            'escape': [_('Escape'), _('Cancel or close')],
            'tab': [_('Tab'), _('Go to the next item')],
            'shift-tab': [_('Shift+Tab'), _('Go to the previous item')],
            'space': [_('Space'), ''],
            'backspace': [_('Backspace'), _('Deletes text. Repeats while you hold the button')],
            'up': [_('Arrow up'), _('Repeats while you hold the button')],
            'down': [_('Arrow down'), _('Repeats while you hold the button')],
            'left': [_('Arrow left'), _('Repeats while you hold the button')],
            'right': [_('Arrow right'), _('Repeats while you hold the button')],
            'keyboard': [_('On-screen keyboard'), _('Shows or hides it')],
        },
    }, {
        title: _('Desktop'),
        actions: {
            'overview': [_('Overview'), _('Shows all open windows')],
            'app-grid': [_('All apps'), _('Shows the list of apps')],
            'workspace-left': [_('Workspace to the left'), ''],
            'workspace-right': [_('Workspace to the right'), ''],
            'close-window': [_('Close window'), _('Closes the window you are using')],
        },
    }, {
        title: _('Sound'),
        actions: {
            'volume-up': [_('Volume up'), ''],
            'volume-down': [_('Volume down'), ''],
            'mute': [_('Mute'), _('Turns the sound off or on')],
            'play-pause': [_('Play or pause'), _('For music and videos')],
        },
    }];
}

/**
 * @param {string} action - a name from ACTIONS
 * @returns {string} what the window calls it
 */
export function actionTitle(action) {
    for (const {actions} of actionGroups()) {
        if (Object.hasOwn(actions, action))
            return actions[action][0];
    }
    return action;
}
