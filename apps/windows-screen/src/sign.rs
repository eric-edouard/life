//! The sign on the PC: an iPhone in the notification area exactly while the phone watches, with Stop. Windows draws its own
//! capture border around the display besides. On its own thread, so its open menu holds nothing up.

use std::cell::RefCell;

use windows::Win32::Foundation::{HWND, LPARAM, LRESULT, POINT, WPARAM};
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::UI::Shell::{
    NIF_ICON, NIF_INFO, NIF_MESSAGE, NIF_TIP, NIIF_INFO, NIM_ADD, NIM_DELETE, NOTIFYICONDATAW, Shell_NotifyIconW,
};
use windows::Win32::UI::WindowsAndMessaging::*;
use windows::core::{PCWSTR, w};

const WORDS: &str = "Your iPhone is watching this computer";
const STOP: usize = 1;
const CLICKED: u32 = WM_APP;

pub enum Said {
    DisplaysChanged,
    Stop,
}

type Say = Box<dyn Fn(Said)>;

thread_local! {
    static SAY: RefCell<Option<Say>> = const { RefCell::new(None) };
    static ICON: RefCell<Option<NOTIFYICONDATAW>> = const { RefCell::new(None) };
    static TASKBAR_CREATED: u32 = unsafe { RegisterWindowMessageW(w!("TaskbarCreated")) };
}

/// The sign, and the view's ear for changed displays (a window's to hear). Its end is `remove`.
pub struct Sign(HWND);

impl Sign {
    pub fn show(say: impl Fn(Said) + Send + 'static) -> Option<Self> {
        let (made, is_made) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            SAY.set(Some(Box::new(say)));
            let window = window();
            _ = made.send(window.as_ref().map(|w| w.0 as usize));
            let Some(window) = window else { return };
            add_icon(window, true);
            let mut message = MSG::default();
            while unsafe { GetMessageW(&mut message, None, 0, 0) }.0 > 0 {
                unsafe { DispatchMessageW(&message) };
            }
        });
        is_made.recv().ok().flatten().map(|window| Self(HWND(window as _)))
    }

    /// Windows keeps an ended program's icon until the pointer passes over it.
    pub fn remove(&self) {
        unsafe { SendMessageTimeoutW(self.0, WM_CLOSE, WPARAM(0), LPARAM(0), SMTO_ABORTIFHUNG, 300, None) };
    }
}

fn window() -> Option<HWND> {
    unsafe {
        let instance = GetModuleHandleW(None).ok()?.into();
        let class = WNDCLASSW {
            hInstance: instance,
            lpfnWndProc: Some(heard),
            lpszClassName: w!("LifeScreenSign"),
            ..Default::default()
        };
        RegisterClassW(&class);
        // Never shown, and not a message-only one: those hear no change of displays.
        CreateWindowExW(
            WS_EX_TOOLWINDOW,
            class.lpszClassName,
            w!("Life"),
            WS_POPUP,
            0,
            0,
            0,
            0,
            None,
            None,
            Some(instance),
            None,
        )
        .ok()
    }
}

fn add_icon(window: HWND, tells: bool) {
    let mut icon = NOTIFYICONDATAW {
        cbSize: size_of::<NOTIFYICONDATAW>() as u32,
        hWnd: window,
        uCallbackMessage: CLICKED,
        uFlags: NIF_ICON | NIF_MESSAGE | NIF_TIP,
        hIcon: phone_icon(),
        dwInfoFlags: NIIF_INFO,
        ..Default::default()
    };
    write(&mut icon.szTip, WORDS);
    if tells {
        // Windows may keep a new icon out of sight: this says it once, where it is seen.
        icon.uFlags |= NIF_INFO;
        write(&mut icon.szInfoTitle, "Life");
        write(&mut icon.szInfo, &format!("{WORDS}. To end it, choose Stop on Life's phone icon by the clock."));
    }
    _ = unsafe { Shell_NotifyIconW(NIM_ADD, &icon) };
    ICON.set(Some(icon));
}

/// An iPhone, drawn: a white rounded frame with a dark edge, clear on a light or a dark taskbar.
fn phone_icon() -> HICON {
    const SIDE: usize = 32;
    let is_in = |x: usize, y: usize, inset: usize| {
        let (left, right, top, bottom) = (7 + inset, 24 - inset, 1 + inset, 30 - inset);
        let corner = (x == left || x == right) && (y == top || y == bottom);
        (left..=right).contains(&x) && (top..=bottom).contains(&y) && !corner
    };
    let mut pixels = vec![0u8; SIDE * SIDE * 4];
    for (i, pixel) in pixels.as_chunks_mut::<4>().0.iter_mut().enumerate() {
        let (x, y) = (i % SIDE, i / SIDE);
        let is_white = is_in(x, y, 1) && (!is_in(x, y, 4) || (y == 7 && (14..18).contains(&x)));
        if is_in(x, y, 0) {
            *pixel = if is_white { [255, 255, 255, 255] } else { [32, 32, 32, 255] };
        }
    }
    let mask = [0u8; SIDE * SIDE / 8];
    unsafe { CreateIcon(None, SIDE as i32, SIDE as i32, 1, 32, mask.as_ptr(), pixels.as_ptr()) }.unwrap_or_default()
}

fn write<const N: usize>(field: &mut [u16; N], words: &str) {
    for (slot, unit) in field[..N - 1].iter_mut().zip(words.encode_utf16()) {
        *slot = unit;
    }
}

fn say(said: Said) {
    SAY.with_borrow(|say| {
        if let Some(say) = say {
            say(said);
        }
    });
}

unsafe extern "system" fn heard(window: HWND, message: u32, w: WPARAM, l: LPARAM) -> LRESULT {
    match message {
        CLICKED if matches!(l.0 as u32, WM_LBUTTONUP | WM_RBUTTONUP) => open_menu(window),
        WM_COMMAND if w.0 & 0xFFFF == STOP => say(Said::Stop),
        WM_DISPLAYCHANGE => say(Said::DisplaysChanged),
        WM_CLOSE => {
            if let Some(icon) = ICON.take() {
                _ = unsafe { Shell_NotifyIconW(NIM_DELETE, &icon) };
            }
        }
        // Explorer started again, without it.
        _ if message == TASKBAR_CREATED.with(|m| *m) => add_icon(window, false),
        _ => return unsafe { DefWindowProcW(window, message, w, l) },
    }
    LRESULT(0)
}

fn open_menu(window: HWND) {
    unsafe {
        let Ok(menu) = CreatePopupMenu() else { return };
        let words: Vec<u16> = WORDS.encode_utf16().chain([0]).collect();
        _ = AppendMenuW(menu, MF_STRING | MF_GRAYED, 0, PCWSTR(words.as_ptr()));
        _ = AppendMenuW(menu, MF_STRING, STOP, w!("Stop"));
        let mut at = POINT::default();
        _ = GetCursorPos(&mut at);
        // Else the menu stays open when he clicks elsewhere.
        _ = SetForegroundWindow(window);
        _ = TrackPopupMenu(menu, TPM_BOTTOMALIGN | TPM_RIGHTBUTTON, at.x, at.y, None, window, None);
        _ = DestroyMenu(menu);
    }
}
