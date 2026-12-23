//! Puts the phone's touches on the PC, as its own mouse and keyboard would. Each `SendInput` is one unbroken run: a
//! shortcut's keys all go down and up in it, so none is ever left down.

use windows::Win32::UI::Input::KeyboardAndMouse::*;
use windows::Win32::UI::WindowsAndMessaging::{
    GetForegroundWindow, GetSystemMetrics, GetWindowThreadProcessId, SM_CXVIRTUALSCREEN, SM_CYVIRTUALSCREEN,
    SM_SWAPBUTTON, SM_XVIRTUALSCREEN, SM_YVIRTUALSCREEN,
};

use crate::rules::{Act, Button, Modifier, Point};

/// Whether Windows took it. It does not say so of what it keeps from an app run as administrator.
pub fn perform(act: &Act) -> bool {
    match act {
        Act::Moved(place) => send(&[moved(*place)]),
        Act::Held(modifiers, is_down) => {
            send(&modifiers.iter().map(|m| key(virtual_key(*m), *is_down)).collect::<Vec<_>>())
        }
        Act::Button(button, is_down) => send(&[pressed(*button, *is_down)]),
        Act::Scrolled { dx, dy } => {
            // A page moves about 100 points for one notch (120); a finger moving right turns the wheel left.
            let turned = |points: i32, flags| mouse(0, 0, (points * 6 / 5) as u32, flags);
            send(&[turned(*dy, MOUSEEVENTF_WHEEL), turned(-*dx, MOUSEEVENTF_HWHEEL)])
        }
        Act::Typed(text) => type_text(text),
        Act::Pressed(name, modifiers) => press(name, modifiers),
    }
}

/// `life-screen release`: what a killed view may have left down. False when Windows refused it.
pub fn let_go_of_all() -> bool {
    let is_down = |key: VIRTUAL_KEY| unsafe { GetAsyncKeyState(i32::from(key.0)) } < 0;
    let mut inputs = vec![];
    // Windows names the buttons here as they are on the mouse, whichever hand it is set for.
    if is_down(VK_LBUTTON) {
        inputs.push(mouse(0, 0, 0, MOUSEEVENTF_LEFTUP));
    }
    if is_down(VK_RBUTTON) {
        inputs.push(mouse(0, 0, 0, MOUSEEVENTF_RIGHTUP));
    }
    for each in [VK_LCONTROL, VK_LSHIFT, VK_LMENU, VK_LWIN] {
        if is_down(each) {
            inputs.push(key(each, false));
        }
    }
    send(&inputs)
}

/// Wakes a display that sleeps: Windows does it for input alone.
pub fn stir() {
    send(&[mouse(1, 0, 0, MOUSEEVENTF_MOVE), mouse(-1, 0, 0, MOUSEEVENTF_MOVE)]);
}

fn send(inputs: &[INPUT]) -> bool {
    inputs.is_empty() || unsafe { SendInput(inputs, size_of::<INPUT>() as i32) } as usize == inputs.len()
}

fn mouse(dx: i32, dy: i32, data: u32, flags: MOUSE_EVENT_FLAGS) -> INPUT {
    INPUT {
        r#type: INPUT_MOUSE,
        Anonymous: INPUT_0 { mi: MOUSEINPUT { dx, dy, mouseData: data, dwFlags: flags, ..Default::default() } },
    }
}

/// `place` in the 65,536 steps Windows cuts the whole desktop in, at the middle of its pixel.
fn moved((x, y): Point) -> INPUT {
    let metric = |index| unsafe { GetSystemMetrics(index) };
    let step = |at: i32, from, size| {
        let size = i64::from(metric(size).max(1));
        ((i64::from(at - metric(from)) * 65_536 + 32_768) / size) as i32
    };
    mouse(
        step(x, SM_XVIRTUALSCREEN, SM_CXVIRTUALSCREEN),
        step(y, SM_YVIRTUALSCREEN, SM_CYVIRTUALSCREEN),
        0,
        MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK,
    )
}

fn pressed(button: Button, is_down: bool) -> INPUT {
    // Set for the left hand, Windows swaps the buttons it is sent too.
    let is_swapped = unsafe { GetSystemMetrics(SM_SWAPBUTTON) } != 0;
    let flags = match ((button == Button::Left) != is_swapped, is_down) {
        (true, true) => MOUSEEVENTF_LEFTDOWN,
        (true, false) => MOUSEEVENTF_LEFTUP,
        (false, true) => MOUSEEVENTF_RIGHTDOWN,
        (false, false) => MOUSEEVENTF_RIGHTUP,
    };
    mouse(0, 0, 0, flags)
}

fn keyboard(vk: VIRTUAL_KEY, scan: u16, flags: KEYBD_EVENT_FLAGS, is_down: bool) -> INPUT {
    let flags = if is_down { flags } else { flags | KEYEVENTF_KEYUP };
    INPUT {
        r#type: INPUT_KEYBOARD,
        Anonymous: INPUT_0 { ki: KEYBDINPUT { wVk: vk, wScan: scan, dwFlags: flags, ..Default::default() } },
    }
}

fn key(vk: VIRTUAL_KEY, is_down: bool) -> INPUT {
    let flags = match vk {
        // The keys beside the number pad, not those on it.
        VK_LEFT | VK_RIGHT | VK_UP | VK_DOWN | VK_HOME | VK_END | VK_PRIOR | VK_NEXT | VK_LWIN => KEYEVENTF_EXTENDEDKEY,
        _ => KEYBD_EVENT_FLAGS(0),
    };
    // Some apps read the key's place rather than its name.
    keyboard(vk, unsafe { MapVirtualKeyW(u32::from(vk.0), MAPVK_VK_TO_VSC) } as u16, flags, is_down)
}

fn virtual_key(modifier: Modifier) -> VIRTUAL_KEY {
    match modifier {
        Modifier::Command => VK_LWIN,
        Modifier::Control => VK_LCONTROL,
        Modifier::Option => VK_LMENU,
        Modifier::Shift => VK_LSHIFT,
    }
}

/// Words as they are, whatever the keyboard's layout.
fn type_text(text: &str) -> bool {
    let mut inputs = vec![];
    for unit in text.encode_utf16() {
        for is_down in [true, false] {
            inputs.push(match unit {
                // Return and Tab are keys, not characters, to most fields.
                0x0A => key(VK_RETURN, is_down),
                0x09 => key(VK_TAB, is_down),
                _ => keyboard(VIRTUAL_KEY(0), unit, KEYEVENTF_UNICODE, is_down),
            });
        }
    }
    send(&inputs)
}

fn press(name: &str, modifiers: &[Modifier]) -> bool {
    let named = match name {
        "delete" => VK_BACK,
        "down" => VK_DOWN,
        "end" => VK_END,
        "escape" => VK_ESCAPE,
        "home" => VK_HOME,
        "left" => VK_LEFT,
        "pageDown" => VK_NEXT,
        "pageUp" => VK_PRIOR,
        "return" => VK_RETURN,
        "right" => VK_RIGHT,
        "space" => VK_SPACE,
        "tab" => VK_TAB,
        "up" => VK_UP,
        _ => VIRTUAL_KEY(0),
    };
    let mut held: Vec<_> = modifiers.iter().map(|m| virtual_key(*m)).collect();
    let named = if named.0 == 0 {
        let Some((vk, needs_shift)) = key_writing(name) else {
            return type_text(name);
        };
        if needs_shift && !held.contains(&VK_LSHIFT) {
            held.push(VK_LSHIFT);
        }
        vk
    } else {
        named
    };
    let mut inputs: Vec<_> = held.iter().map(|k| key(*k, true)).collect();
    inputs.extend([key(named, true), key(named, false)]);
    inputs.extend(held.iter().rev().map(|k| key(*k, false)));
    send(&inputs)
}

/// The key that writes this character on the layout of the app in front, so a shortcut is the one it names (Ctrl+Z on
/// AZERTY), and whether it takes Shift. None for one that takes more, or that the layout has not.
fn key_writing(character: &str) -> Option<(VIRTUAL_KEY, bool)> {
    let unit = character.to_lowercase().encode_utf16().next()?;
    let found = unsafe { VkKeyScanExW(unit, GetKeyboardLayout(GetWindowThreadProcessId(GetForegroundWindow(), None))) };
    let [vk, shift] = found.to_le_bytes();
    (shift <= 1).then_some((VIRTUAL_KEY(u16::from(vk)), shift == 1))
}
