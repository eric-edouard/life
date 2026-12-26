//! `life-screen words`: the words of the front window, each time it changed and settled, until its input ends. The
//! picture is read in memory by Windows' own text recognition and dropped at once: never on disk, written out or logged.

use std::io::{Write, sink, stdin, stdout};
use std::process::exit;
use std::sync::atomic::{AtomicU32, Ordering};
use std::thread::{sleep, spawn};
use std::time::Duration;

use windows::Media::Ocr::OcrEngine;
use windows::Win32::Foundation::{CloseHandle, HWND, LPARAM, LRESULT, RECT, WPARAM};
use windows::Win32::Graphics::Gdi::*;
use windows::Win32::Storage::EnhancedStorage::PKEY_FileDescription;
use windows::Win32::Storage::Xps::{PRINT_WINDOW_FLAGS, PrintWindow};
use windows::Win32::System::Com::{CLSCTX_INPROC_SERVER, CoCreateInstance, CoTaskMemFree};
use windows::Win32::System::Power::{GetSystemPowerStatus, SYSTEM_POWER_STATUS};
use windows::Win32::System::SystemInformation::GetTickCount;
use windows::Win32::System::Threading::{
    GetCurrentThread, OpenProcess, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION, QueryFullProcessImageNameW,
    SetThreadPriority, THREAD_PRIORITY_BELOW_NORMAL,
};
use windows::Win32::UI::Accessibility::{
    CUIAutomation8, IUIAutomation2, TreeScope_Descendants, UIA_DocumentControlTypeId, UIA_IsPasswordPropertyId,
};
use windows::Win32::UI::HiDpi::GetDpiForWindow;
use windows::Win32::UI::Input::KeyboardAndMouse::{GetLastInputInfo, LASTINPUTINFO};
use windows::Win32::UI::Shell::{IShellItem2, SHCreateItemFromParsingName};
use windows::Win32::UI::WindowsAndMessaging::{
    FindWindowExW, GetForegroundWindow, GetShellWindow, GetSystemMetrics, GetWindowRect, GetWindowTextW,
    GetWindowThreadProcessId, PW_RENDERFULLCONTENT, SM_CXVIRTUALSCREEN, SM_CYVIRTUALSCREEN, SM_XVIRTUALSCREEN,
    SM_YVIRTUALSCREEN, SMTO_ABORTIFHUNG, SendMessageTimeoutW, WM_NULL,
};
use windows::core::{Error, PCWSTR, PWSTR, Result, w};

use crate::pc;
use crate::reader::{Picture, reader, words_in};
use crate::rules::{
    SettledWindows, WordsLine, WordsState, grey, grey_small, is_left_out, is_uniform_black, small_probe_size,
};

const EVERY: Duration = Duration::from_secs(3);
/// No key, click or scroll for this long is a PC nobody is using: no display Windows turned off by itself is read.
const IDLE_AFTER_MS: u32 = 60_000;
/// A look and the wait after it take a few seconds: longer than this, and the look will not end by itself.
const LONGEST_TURN_SECONDS: u32 = 20;
/// How long the window in front has to answer before a look.
const ANSWERS_WITHIN_MS: u32 = 1000;
/// The small picture a change is judged on, in points per pixel.
const SMALL_SCALE: u32 = 6;

pub fn run(left_out: &[String]) {
    // Keep background screen reading below normal priority so OCR never causes UI jank.
    unsafe {
        _ = SetThreadPriority(GetCurrentThread(), THREAD_PRIORITY_BELOW_NORMAL);
    }
    // Its input is its life: Life gone, or remembering turned off, and it leaves mid-reading.
    spawn(|| {
        _ = std::io::copy(&mut stdin().lock(), &mut sink());
        exit(0);
    });
    let engine = match reader() {
        Ok(Some(engine)) => engine,
        Ok(None) => return say(&WordsLine::State { state: WordsState::NoLanguage }),
        Err(error) => fail("text recognition", &error),
    };
    let automation = automation().unwrap_or_else(|error| fail("password fields", &error));
    spawn(leave_when_stuck);
    let mut windows = SettledWindows::default();
    let mut is_watching = false;
    loop {
        TURN_SECONDS.store(0, Ordering::Relaxed);
        let look = look(&engine, &automation, left_out, &mut windows);
        // Said once a look ended, not on starting: it is what clears the trouble of one that never did.
        if !is_watching {
            say(&WordsLine::State { state: WordsState::Watching });
            is_watching = true;
        }
        if let Some(look) = look {
            say(&look);
        }
        sleep(EVERY);
    }
}

/// How long this turn has lasted, in seconds the PC was awake: a clock would count its sleep too.
static TURN_SECONDS: AtomicU32 = AtomicU32::new(0);

/// `PrintWindow` waits for the app without a limit (measured): one that freezes just then would hold the helper for good.
fn leave_when_stuck() {
    loop {
        sleep(Duration::from_secs(1));
        if TURN_SECONDS.fetch_add(1, Ordering::Relaxed) >= LONGEST_TURN_SECONDS {
            say(&WordsLine::State { state: WordsState::Stuck });
            exit(0);
        }
    }
}

fn look(
    engine: &OcrEngine,
    automation: &IUIAutomation2,
    left_out: &[String],
    windows: &mut SettledWindows,
) -> Option<WordsLine> {
    let can_look = || is_in_use() && !pc::is_front_out_of_reach() && !has_password_focus(automation) && answers();
    if !can_look() {
        return None;
    }
    let front = Front::read()?;
    if is_left_out(left_out, &front.app, &front.app_name) {
        return None;
    }
    let max_dim = OcrEngine::MaxImageDimension().ok()? as i32;
    let side = (SMALL_SCALE * unsafe { GetDpiForWindow(front.window) } / 96).max(1);
    // Cheap 1/6-scale pre-diff probe: skip full-resolution `PrintWindow` allocation whenever the window hasn't settled
    // on a real change (mirrors Mac's 1/6-scale pre-capture in `WordsReader.swift`).
    let picture = if let Some(small) = small_probe(front.window, max_dim, side) {
        if !windows.is_due(front.window.0 as isize, small) {
            return None;
        }
        // A password field may have taken the keyboard, or the PC been locked, meanwhile.
        if !can_look() || may_hide_password(automation) {
            windows.forget(front.window.0 as isize);
            return None;
        }
        picture(front.window, max_dim)?
    } else {
        let full = picture(front.window, max_dim)?;
        if !windows.is_due(front.window.0 as isize, grey(&full.pixels, full.width as usize, side as usize)) {
            return None;
        }
        if !can_look() || may_hide_password(automation) {
            windows.forget(front.window.0 as isize);
            return None;
        }
        full
    };
    // Recognition that fails is said by leaving: the job's status shows it, and Life starts it again.
    let lines = words_in(engine, &picture).unwrap_or_else(|error| fail("text recognition", &error));
    Some(WordsLine::Look { app: front.app, app_name: front.app_name, title: front.title, lines })
}

/// Unlocked, not on battery saver, and touched in the last minute.
fn is_in_use() -> bool {
    let mut input = LASTINPUTINFO { cbSize: size_of::<LASTINPUTINFO>() as u32, dwTime: 0 };
    let mut power = SYSTEM_POWER_STATUS::default();
    unsafe {
        pc::is_locked() == Some(false)
            && GetLastInputInfo(&mut input).as_bool()
            && GetTickCount().wrapping_sub(input.dwTime) < IDLE_AFTER_MS
            && GetSystemPowerStatus(&mut power).is_ok()
            && power.SystemStatusFlag == 0
    }
}

// MARK: Password fields

/// Windows has no secure input as macOS does: what has the keyboard is asked of its app, which answers for a page's
/// fields too. An app that hangs is waited for a second.
fn automation() -> Result<IUIAutomation2> {
    unsafe {
        let automation: IUIAutomation2 = CoCreateInstance(&CUIAutomation8, None, CLSCTX_INPROC_SERVER)?;
        automation.SetConnectionTimeout(1000)?;
        automation.SetTransactionTimeout(1000)?;
        Ok(automation)
    }
}

/// Whether the window in front answers now. A frozen app can't say what has the keyboard, and Windows may answer for it.
fn answers() -> bool {
    unsafe {
        let front = GetForegroundWindow();
        let (w, l) = (WPARAM(0), LPARAM(0));
        SendMessageTimeoutW(front, WM_NULL, w, l, SMTO_ABORTIFHUNG, ANSWERS_WITHIN_MS, None) != LRESULT(0)
    }
}

/// Whether a password field has the keyboard; an app that does not answer is taken for one that has.
fn has_password_focus(automation: &IUIAutomation2) -> bool {
    match unsafe { automation.GetFocusedElement() } {
        Ok(focused) => unsafe { focused.CurrentIsPassword() }.map_or(true, |is| is.as_bool()),
        // Null without a failure: nothing has the keyboard.
        Err(none) => none.code().is_err(),
    }
}

/// Firefox answers from when it is first asked: of a field that had the keyboard before, it names the page alone. A page
/// of its own that holds a password field is then not read.
fn may_hide_password(automation: &IUIAutomation2) -> bool {
    let holds_password = || unsafe {
        let focused = automation.GetFocusedElement()?;
        if focused.CurrentControlType()? != UIA_DocumentControlTypeId || focused.CurrentFrameworkId()? != "Gecko" {
            return Ok(false);
        }
        let is_password = automation.CreatePropertyCondition(UIA_IsPasswordPropertyId, &true.into())?;
        focused.FindFirst(TreeScope_Descendants, &is_password).map(|_| true)
    };
    // Null without a failure: none is there.
    holds_password().unwrap_or_else(|none: Error| none.code().is_err())
}

// MARK: The front window

struct Front {
    window: HWND,
    /// Its program, `chrome.exe`: Windows names no app otherwise.
    app: String,
    /// What the program calls itself, `Google Chrome`.
    app_name: String,
    title: String,
}

impl Front {
    /// None for the desktop, and for an app Windows does not name.
    fn read() -> Option<Self> {
        let window = unsafe { GetForegroundWindow() };
        if window.is_invalid() || window == unsafe { GetShellWindow() } {
            return None;
        }
        let mut path = program_of(window)?;
        // A Store app's window belongs to Windows' frame; the app is inside it.
        if file_name(&path).eq_ignore_ascii_case("ApplicationFrameHost.exe") {
            let inside = unsafe { FindWindowExW(Some(window), None, w!("Windows.UI.Core.CoreWindow"), None) };
            path = program_of(inside.ok()?)?;
        }
        let app = file_name(&path).to_string();
        let app_name = description_of(&path).unwrap_or_else(|| app.trim_end_matches(".exe").to_string());
        Some(Self { window, app, app_name, title: title_of(window) })
    }
}

fn file_name(path: &str) -> &str {
    path.rsplit('\\').next().unwrap_or_default()
}

fn title_of(window: HWND) -> String {
    let mut title = [0; 512];
    let length = unsafe { GetWindowTextW(window, &mut title) };
    String::from_utf16_lossy(&title[..length.max(0) as usize])
}

fn program_of(window: HWND) -> Option<String> {
    let (mut process, mut path, mut length) = (0, [0; 1024], 1024);
    unsafe {
        GetWindowThreadProcessId(window, Some(&mut process));
        let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, process).ok()?;
        let read = QueryFullProcessImageNameW(handle, PROCESS_NAME_WIN32, PWSTR(path.as_mut_ptr()), &mut length);
        _ = CloseHandle(handle);
        read.ok()?;
    }
    Some(String::from_utf16_lossy(&path[..length as usize]))
}

fn description_of(path: &str) -> Option<String> {
    let path: Vec<u16> = path.encode_utf16().chain([0]).collect();
    unsafe {
        let program: IShellItem2 = SHCreateItemFromParsingName(PCWSTR(path.as_ptr()), None).ok()?;
        let said = program.GetString(&PKEY_FileDescription).ok()?;
        let description = said.to_string().ok();
        CoTaskMemFree(Some(said.0.cast()));
        description.map(|d| d.trim().to_string()).filter(|d| !d.is_empty())
    }
}

/// Fast 1/6-scale greyscale probe of the foreground window's visible region via `StretchBlt` from the desktop DC,
/// avoiding full-resolution `PrintWindow` allocations on unchanged ticks. Returns `None` when the window is off-screen,
/// too large, or reads uniform black so the caller falls back to full `PrintWindow`.
fn small_probe(window: HWND, largest: i32, side: u32) -> Option<Vec<u8>> {
    let mut place = RECT::default();
    unsafe { GetWindowRect(window, &mut place).ok()? };
    let (vx, vy, vw, vh) = unsafe {
        (
            GetSystemMetrics(SM_XVIRTUALSCREEN),
            GetSystemMetrics(SM_YVIRTUALSCREEN),
            GetSystemMetrics(SM_CXVIRTUALSCREEN),
            GetSystemMetrics(SM_CYVIRTUALSCREEN),
        )
    };
    let left = place.left.max(vx);
    let top = place.top.max(vy);
    let right = place.right.min(vx + vw);
    let bottom = place.bottom.min(vy + vh);
    let (width, height) = (right - left, bottom - top);
    if width < 1 || height < 1 || width.max(height) > largest {
        return None;
    }
    let (small_w, small_h) = small_probe_size(width, height, side)?;
    let mut info = BITMAPINFO::default();
    info.bmiHeader.biSize = size_of::<BITMAPINFOHEADER>() as u32;
    info.bmiHeader.biWidth = small_w;
    info.bmiHeader.biHeight = -small_h;
    info.bmiHeader.biPlanes = 1;
    info.bmiHeader.biBitCount = 32;
    unsafe {
        let screen = GetDC(None);
        if screen.is_invalid() {
            return None;
        }
        let context = CreateCompatibleDC(Some(screen));
        let mut bits = std::ptr::null_mut();
        let mut taken = None;
        if let Ok(bitmap) = CreateDIBSection(Some(context), &info, DIB_RGB_COLORS, &mut bits, None, 0) {
            let before = SelectObject(context, bitmap.into());
            SetStretchBltMode(context, COLORONCOLOR);
            if StretchBlt(context, 0, 0, small_w, small_h, Some(screen), left, top, width, height, SRCCOPY).as_bool()
                && GdiFlush().as_bool()
            {
                let bytes = small_w as usize * small_h as usize * 4;
                let sample = grey_small(std::slice::from_raw_parts(bits.cast::<u8>(), bytes));
                if !is_uniform_black(&sample) {
                    taken = Some(sample);
                }
            }
            SelectObject(context, before);
            _ = DeleteObject(bitmap.into());
        }
        _ = DeleteDC(context);
        ReleaseDC(None, screen);
        taken
    }
}

/// The window alone, without what lies over it. Not Windows.Graphics.Capture, whose border around what it takes would
/// flash here every few seconds. None when the window gives none, or one too large to read.
fn picture(window: HWND, largest: i32) -> Option<Picture> {
    let mut place = RECT::default();
    unsafe { GetWindowRect(window, &mut place).ok()? };
    let (width, height) = (place.right - place.left, place.bottom - place.top);
    if width < 1 || height < 1 || width.max(height) > largest {
        return None;
    }
    let mut info = BITMAPINFO::default();
    info.bmiHeader.biSize = size_of::<BITMAPINFOHEADER>() as u32;
    info.bmiHeader.biWidth = width;
    // Negative: its first row is the top one.
    info.bmiHeader.biHeight = -height;
    info.bmiHeader.biPlanes = 1;
    info.bmiHeader.biBitCount = 32;
    unsafe {
        let context = CreateCompatibleDC(None);
        let mut bits = std::ptr::null_mut();
        let mut taken = None;
        if let Ok(bitmap) = CreateDIBSection(Some(context), &info, DIB_RGB_COLORS, &mut bits, None, 0) {
            let before = SelectObject(context, bitmap.into());
            if PrintWindow(window, context, PRINT_WINDOW_FLAGS(PW_RENDERFULLCONTENT)).as_bool() && GdiFlush().as_bool()
            {
                let bytes = width as usize * height as usize * 4;
                let mut pixels = std::slice::from_raw_parts(bits.cast::<u8>(), bytes).to_vec();
                // Text drawn the old way leaves its pixels see-through.
                pixels.as_chunks_mut::<4>().0.iter_mut().for_each(|pixel| pixel[3] = 255);
                taken = Some(Picture { pixels, width, height });
            }
            SelectObject(context, before);
            _ = DeleteObject(bitmap.into());
        }
        _ = DeleteDC(context);
        taken
    }
}

// MARK: What it says

fn say(line: &WordsLine) {
    let mut line = serde_json::to_vec(line).unwrap_or_default();
    line.push(b'\n');
    let mut out = stdout().lock();
    // The server gone: nothing is left to look for.
    if out.write_all(&line).and_then(|()| out.flush()).is_err() {
        exit(0);
    }
}

fn fail(what: &str, error: &Error) -> ! {
    eprintln!("life-screen words: {what}: {error}");
    exit(1);
}
