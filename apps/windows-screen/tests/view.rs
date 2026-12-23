//! The helper as the host runs it, on a real desktop: its frames read from stdout, its lines written to stdin, and what
//! lands on a window of the test's own. Hosted runners have no graphics card, so all but the first run with
//! `--features h264-for-tests`: the same path on Windows' own renderer and H.264 encoder.
#![cfg(windows)]
#![cfg_attr(not(feature = "h264-for-tests"), allow(dead_code))]

use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{Receiver, channel};
use std::sync::{Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};

use windows::Win32::Foundation::{COLORREF, HWND, LPARAM, LRESULT, RECT, WPARAM};
use windows::Win32::Graphics::Gdi::{BeginPaint, CreateSolidBrush, DeleteObject, EndPaint, FillRect, PAINTSTRUCT};
use windows::Win32::UI::HiDpi::{DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2, SetProcessDpiAwarenessContext};
use windows::Win32::UI::Input::KeyboardAndMouse::{GetAsyncKeyState, GetKeyState, VK_CONTROL, VK_LBUTTON, VK_SHIFT};
use windows::Win32::UI::WindowsAndMessaging::*;
use windows::core::w;

/// One desktop, one view on it at a time.
static DESKTOP: Mutex<()> = Mutex::new(());
static LANDED: Mutex<Vec<String>> = Mutex::new(vec![]);
static MOVES: AtomicBool = AtomicBool::new(false);

fn desktop() -> MutexGuard<'static, ()> {
    let desktop = DESKTOP.lock().unwrap_or_else(PoisonError::into_inner);
    _ = unsafe { SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2) };
    landed().clear();
    MOVES.store(false, Ordering::Relaxed);
    desktop
}

fn landed() -> MutexGuard<'static, Vec<String>> {
    LANDED.lock().unwrap_or_else(PoisonError::into_inner)
}

fn eventually(what: &str, is_so: impl Fn() -> bool) {
    let start = Instant::now();
    while !is_so() {
        assert!(start.elapsed() < Duration::from_secs(5), "never: {what}; landed: {:?}", landed());
        std::thread::sleep(Duration::from_millis(20));
    }
}

// MARK: The view

struct View {
    child: Child,
    input: Option<ChildStdin>,
    frames: Receiver<(u8, Vec<u8>)>,
    display: u64,
    seq: u32,
}

fn helper() -> PathBuf {
    env!("CARGO_BIN_EXE_life-screen").into()
}

impl View {
    fn open(helper: &Path) -> Self {
        let mut child =
            Command::new(helper).arg("stream").stdin(Stdio::piped()).stdout(Stdio::piped()).spawn().expect("a helper");
        let mut output = child.stdout.take().expect("its frames");
        let (tell, frames) = channel();
        std::thread::spawn(move || {
            let mut head = [0; 5];
            while output.read_exact(&mut head).is_ok() {
                let length = u32::from_be_bytes([head[0], head[1], head[2], head[3]]) as usize;
                let mut content = vec![0; length - 1];
                if output.read_exact(&mut content).is_err() || tell.send((head[4], content)).is_err() {
                    break;
                }
            }
        });
        let input = child.stdin.take();
        Self { child, input, frames, display: 0, seq: 0 }
    }

    /// A view with its first picture taken.
    fn watching(helper: &Path) -> Self {
        let mut view = Self::open(helper);
        view.first_picture();
        view
    }

    /// The screen, its format and a whole picture, in that order.
    fn first_picture(&mut self) {
        // As long as the host waits (`START_MS`): Windows loads its capture and encoder for the first one.
        let (_, screen) = self.next_within(15, &[1]);
        let screen: serde_json::Value = serde_json::from_slice(&screen).expect("json");
        assert_eq!((screen["system"].as_str(), screen["canControl"].as_bool()), (Some("windows"), Some(true)));
        self.display = screen["display"].as_u64().expect("a display");
        assert!(screen["displays"].as_array().is_some_and(|d| d.iter().any(|d| d["id"] == screen["display"])));
        assert!(self.json(2)["sets"].as_array().is_some_and(|sets| sets.len() >= 2));
        let (_, picture) = self.next(&[3, 4]);
        self.take(&picture);
    }

    fn take(&mut self, picture: &[u8]) {
        self.seq = u32::from_be_bytes([picture[0], picture[1], picture[2], picture[3]]);
        self.say(&format!(r#"{{"ack":{}}}"#, self.seq));
    }

    /// The next frame of these kinds; pictures passed over are taken.
    fn next(&mut self, kinds: &[u8]) -> (u8, Vec<u8>) {
        self.next_within(8, kinds)
    }

    fn next_within(&mut self, seconds: u64, kinds: &[u8]) -> (u8, Vec<u8>) {
        let start = Instant::now();
        loop {
            let left = Duration::from_secs(seconds).saturating_sub(start.elapsed());
            let (kind, content) = self.frames.recv_timeout(left).unwrap_or_else(|_| panic!("no frame of {kinds:?}"));
            if kinds.contains(&kind) {
                return (kind, content);
            }
            assert_ne!(kind, 5, "ended: {}", String::from_utf8_lossy(&content));
            if kind == 3 || kind == 4 {
                self.take(&content);
            }
        }
    }

    fn json(&mut self, kind: u8) -> serde_json::Value {
        serde_json::from_slice(&self.next(&[kind]).1).expect("json")
    }

    fn say(&mut self, line: &str) {
        // One that left takes no more.
        if let Some(input) = &mut self.input {
            _ = writeln!(input, "{line}");
        }
    }

    fn act(&mut self, inputs: &str) {
        let display = self.display;
        self.say(&format!(r#"{{"display":{display},"inputs":[{inputs}]}}"#));
    }

    /// Its last frame says why, and it left by itself.
    fn ends(mut self, why: &str) {
        assert_eq!(self.json(5)["why"], why);
        assert_eq!(self.child.wait().expect("an exit").code(), Some(0));
    }
}

impl Drop for View {
    fn drop(&mut self) {
        _ = self.child.kill();
    }
}

fn button(name: &str, is_down: bool, (x, y): (f64, f64), more: &str) -> String {
    format!(r#"{{"kind":"button","button":"{name}","clicks":1,"isDown":{is_down},"x":{x},"y":{y}{more}}}"#)
}

fn is_down() -> bool {
    unsafe { GetAsyncKeyState(i32::from(VK_LBUTTON.0)) < 0 }
}

// MARK: The window

/// Where the window's middle is on the display, as the phone would say it.
fn window() -> (f64, f64) {
    static MIDDLE: Mutex<Option<(f64, f64)>> = Mutex::new(None);
    let mut middle = MIDDLE.lock().unwrap_or_else(PoisonError::into_inner);
    *middle.get_or_insert_with(|| {
        let (tell, made) = channel();
        std::thread::spawn(move || unsafe {
            let class =
                WNDCLASSW { lpfnWndProc: Some(heard), lpszClassName: w!("LifeScreenTest"), ..Default::default() };
            RegisterClassW(&class);
            let window = CreateWindowExW(
                WS_EX_TOPMOST,
                class.lpszClassName,
                w!("Life's test"),
                WS_POPUP | WS_VISIBLE,
                200,
                150,
                400,
                300,
                None,
                None,
                None,
                None,
            )
            .expect("a window");
            SetTimer(Some(window), 1, 15, None);
            _ = SetForegroundWindow(window);
            _ = tell.send(());
            let mut message = MSG::default();
            while GetMessageW(&mut message, None, 0, 0).0 > 0 {
                _ = TranslateMessage(&message);
                DispatchMessageW(&message);
            }
        });
        made.recv().expect("a window");
        let side = |index| f64::from(unsafe { GetSystemMetrics(index) });
        (400.5 / side(SM_CXSCREEN), 300.5 / side(SM_CYSCREEN))
    })
}

unsafe extern "system" fn heard(window: HWND, message: u32, w: WPARAM, l: LPARAM) -> LRESULT {
    let is_held = |key: u16| unsafe { GetKeyState(i32::from(key)) } < 0;
    let place = format!("{},{}", l.0 as i16, (l.0 >> 16) as i16);
    let turned = (w.0 >> 16) as i16;
    let said = match message {
        WM_LBUTTONDOWN if is_held(VK_SHIFT.0) => format!("shift left down {place}"),
        WM_LBUTTONDOWN => format!("left down {place}"),
        WM_LBUTTONUP => format!("left up {place}"),
        WM_LBUTTONDBLCLK => "double".into(),
        WM_RBUTTONDOWN => format!("right down {place}"),
        WM_RBUTTONUP => format!("right up {place}"),
        WM_MOUSEWHEEL => format!("wheel {turned}"),
        WM_MOUSEHWHEEL => format!("sideways {turned}"),
        WM_CHAR => format!("char {:x}", w.0),
        WM_KEYDOWN if is_held(VK_CONTROL.0) => format!("control {:x}", w.0),
        WM_KEYDOWN => format!("key {:x}", w.0),
        WM_TIMER => {
            if MOVES.load(Ordering::Relaxed) {
                _ = unsafe { windows::Win32::Graphics::Gdi::InvalidateRect(Some(window), None, false) };
            }
            return LRESULT(0);
        }
        WM_PAINT => {
            paint(window);
            return LRESULT(0);
        }
        _ => return unsafe { DefWindowProcW(window, message, w, l) },
    };
    landed().push(said);
    LRESULT(0)
}

/// Another pattern each time: something for an encoder to do.
fn paint(window: HWND) {
    static SEED: Mutex<u32> = Mutex::new(1);
    let mut seed = SEED.lock().unwrap_or_else(PoisonError::into_inner);
    let mut paint = PAINTSTRUCT::default();
    unsafe {
        let on = BeginPaint(window, &mut paint);
        for i in 0..48 {
            *seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
            let brush = CreateSolidBrush(COLORREF(*seed >> 8));
            let (left, top) = (i % 8 * 50, i / 8 * 50);
            FillRect(on, &RECT { left, top, right: left + 50, bottom: top + 50 }, brush);
            _ = DeleteObject(brush.into());
        }
        _ = EndPaint(window, &paint);
    }
}

// MARK: What it does

#[test]
fn the_session_is_unlocked() {
    let said = Command::new(helper()).arg("lock").output().expect("an answer");
    assert_eq!(String::from_utf8_lossy(&said.stdout).trim(), "false");
}

/// The shipped helper: a PC without an HEVC encoder says so, any other shows its screen.
#[cfg(not(feature = "h264-for-tests"))]
#[test]
fn a_pc_without_hevc_says_so() {
    let _desktop = desktop();
    let mut view = View::open(&helper());
    let (kind, content) = view.next(&[3, 5]);
    println!("kind {kind}");
    if kind == 5 {
        assert_eq!(content, br#"{"why":"unsupported"}"#);
        assert_eq!(view.child.wait().expect("an exit").code(), Some(0));
    }
}

#[cfg(feature = "h264-for-tests")]
mod watching {
    use super::*;

    #[test]
    fn a_still_screen_keeps_beating_and_a_lost_picture_comes_back_whole() {
        let _desktop = desktop();
        let mut view = View::watching(&helper());
        let start = Instant::now();
        for _ in 0..3 {
            let (_, picture) = view.next(&[3, 4]);
            view.take(&picture);
        }
        assert!(start.elapsed() < Duration::from_secs(5), "{:?}", start.elapsed());
        view.say(r#"{"refresh":true}"#);
        view.next(&[2]);
        let (kind, _) = view.next(&[3, 4]);
        assert_eq!(kind, 3);
        view.input = None;
        view.ends("closed");
    }

    #[test]
    fn a_phone_that_takes_nothing_holds_the_pictures_back_and_loses_nothing() {
        let _desktop = desktop();
        window();
        MOVES.store(true, Ordering::Relaxed);
        let mut view = View::watching(&helper());
        let (mut bytes, start) = (0, Instant::now());
        let mut last = vec![];
        while let Ok((kind, content)) = view.frames.recv_timeout(Duration::from_secs(3)) {
            assert_ne!(kind, 5, "{}", String::from_utf8_lossy(&content));
            assert!(start.elapsed() < Duration::from_secs(12), "never held back: {bytes} bytes");
            bytes += content.len();
            last = content;
        }
        println!("held back after {bytes} bytes");
        assert!(bytes < 500_000, "{bytes}");
        view.take(&last);
        let start = Instant::now();
        for _ in 0..20 {
            let (_, picture) = view.next(&[3, 4]);
            view.take(&picture);
        }
        println!("20 pictures in {:?}", start.elapsed());
        view.input = None;
        view.ends("closed");
    }

    #[test]
    fn touches_and_words_land_where_they_were_made() {
        let _desktop = desktop();
        let at = window();
        let mut view = View::watching(&helper());
        view.act(&[button("left", true, at, ""), button("left", false, at, "")].join(","));
        // The window's own pixels: its middle is 200,150.
        eventually("a click", || landed().ends_with(&["left down 200,150".into(), "left up 200,150".into()]));
        landed().clear();
        let shift = r#","modifiers":["shift"]"#;
        view.act(&[button("left", true, at, shift), button("left", false, at, "")].join(","));
        eventually("a shift click", || landed().iter().any(|l| l == "shift left down 200,150"));
        view.act(&[button("right", true, at, ""), button("right", false, at, "")].join(","));
        eventually("a right click", || landed().iter().any(|l| l == "right up 200,150"));
        landed().clear();
        let (x, y) = at;
        view.act(&format!(r#"{{"kind":"scroll","dx":50,"dy":-100,"x":{x},"y":{y}}}"#));
        eventually("a scroll", || {
            let landed = landed();
            landed.contains(&"wheel -120".into()) && landed.contains(&"sideways -60".into())
        });
        landed().clear();
        view.act(r#"{"kind":"text","text":"né☃"},{"kind":"key","key":"return"},{"kind":"key","key":"left"}"#);
        eventually("words", || {
            let landed = landed();
            ["char 6e", "char e9", "char 2603", "key d", "key 25"].iter().all(|k| landed.iter().any(|l| l == k))
        });
        view.act(r#"{"kind":"key","key":"a","modifiers":["control"]}"#);
        eventually("a shortcut", || landed().iter().any(|l| l == "control 41"));
        landed().clear();
        // Made on a display it does not show.
        view.say(&format!(r#"{{"display":{},"inputs":[{}]}}"#, view.display ^ 1, button("left", true, at, "")));
        view.act(r#"{"kind":"text","text":"z"}"#);
        eventually("the next words", || landed().contains(&"char 7a".into()));
        assert!(!is_down());
        view.input = None;
        view.ends("closed");
    }

    #[test]
    fn an_end_mid_drag_lets_go() {
        let _desktop = desktop();
        let at = window();
        let mut view = View::watching(&helper());
        view.act(&button("left", true, at, ""));
        eventually("a press", is_down);
        view.input = None;
        view.ends("closed");
        assert!(!is_down());
    }

    #[test]
    fn a_killed_view_is_let_go_of_by_release() {
        let _desktop = desktop();
        let at = window();
        let mut view = View::watching(&helper());
        view.act(&button("left", true, at, r#","modifiers":["shift"]"#));
        eventually("a press", is_down);
        view.child.kill().expect("a kill");
        view.child.wait().expect("an exit");
        assert!(is_down());
        assert!(Command::new(helper()).arg("release").status().expect("a release").success());
        eventually("let go", || !is_down() && unsafe { GetAsyncKeyState(i32::from(VK_SHIFT.0)) } >= 0);
    }

    #[test]
    fn stop_on_the_pc_ends_it_and_changed_displays_do_not() {
        let _desktop = desktop();
        let mut view = View::watching(&helper());
        let sign = unsafe { FindWindowW(w!("LifeScreenSign"), None) }.expect("the sign");
        unsafe { PostMessageW(Some(sign), WM_DISPLAYCHANGE, WPARAM(0), LPARAM(0)) }.expect("a change");
        view.first_picture();
        unsafe { PostMessageW(Some(sign), WM_COMMAND, WPARAM(1), LPARAM(0)) }.expect("a Stop");
        view.ends("stopped");
        assert!(unsafe { FindWindowW(w!("LifeScreenSign"), None) }.is_err());
    }

    /// The runner is an administrator, as this window is: a helper marked for ordinary apps (medium integrity) meets it as
    /// Life would meet an app run as administrator.
    #[test]
    fn an_administrators_window_is_out_of_reach() {
        let _desktop = desktop();
        let at = window();
        let ordinary = std::env::temp_dir().join("life-screen-ordinary.exe");
        std::fs::copy(helper(), &ordinary).expect("a copy");
        let marked = Command::new("icacls").arg(&ordinary).args(["/setintegritylevel", "M"]).status();
        assert!(marked.expect("icacls").success());
        // In front by a click of this process' own level.
        let mut own = View::watching(&helper());
        own.act(&[button("left", true, at, ""), button("left", false, at, "")].join(","));
        eventually("a click", || landed().iter().any(|l| l.starts_with("left up")));
        own.input = None;
        own.ends("closed");
        landed().clear();
        let mut view = View::watching(&ordinary);
        assert_eq!(view.json(6)["isOutOfReach"], true);
        view.act(&[button("left", true, at, ""), button("left", false, at, "")].join(","));
        view.act(r#"{"kind":"text","text":"z"}"#);
        std::thread::sleep(Duration::from_millis(500));
        assert_eq!(*landed(), Vec::<String>::new());
        view.input = None;
        assert_eq!(view.json(5)["why"], "closed");
        // Microsoft does not say what `SendInput` answers here; a refusal it does tell ends in 1.
        println!("left with {:?}", view.child.wait().expect("an exit").code());
    }
}
