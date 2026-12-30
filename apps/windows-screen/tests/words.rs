//! `life-screen words` as the host runs it, on a real desktop: a window of the test's own and pages in the browsers
//! this PC has, all made up.
// Once is enough: the feature changes nothing here.
#![cfg(all(windows, not(feature = "h264-for-tests")))]

use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::mpsc::{Receiver, channel};
use std::sync::{Mutex, PoisonError};
use std::time::{Duration, Instant};

use serde_json::Value;
use windows::Win32::Foundation::{HWND, LPARAM, LRESULT, RECT, WPARAM};
use windows::Win32::Graphics::Gdi::*;
use windows::Win32::UI::Input::KeyboardAndMouse::*;
use windows::Win32::UI::WindowsAndMessaging::*;
use windows::core::{BOOL, HSTRING, PCWSTR, w};

/// One desktop, one front window at a time.
static DESKTOP: Mutex<()> = Mutex::new(());
static LINES: Mutex<Vec<&str>> = Mutex::new(vec![]);

struct Words {
    child: Child,
    said: Receiver<Value>,
}

impl Words {
    fn start(left_out: &[&str]) -> Self {
        Self::run(env!("CARGO_BIN_EXE_life-screen").as_ref(), left_out)
    }

    fn run(helper: &Path, left_out: &[&str]) -> Self {
        let mut child = Command::new(helper)
            .arg("words")
            .args(left_out)
            .env_clear()
            // All the host gives it.
            .env("SystemRoot", std::env::var("SystemRoot").expect("Windows"))
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .expect("a helper");
        let output = BufReader::new(child.stdout.take().expect("its lines"));
        let (tell, said) = channel();
        std::thread::spawn(move || {
            for line in output.lines().map_while(Result::ok) {
                _ = tell.send(serde_json::from_str(&line).expect("json"));
            }
        });
        let words = Self { child, said };
        // `words::run` runs its first `look()` before emitting `"watching"` and allows up to
        // `LONGEST_TURN_SECONDS` (20s) before declaring `"stuck"`; wait past that so a slow
        // cold-start browser under `THREAD_PRIORITY_BELOW_NORMAL` finishes or reports `"stuck"`.
        assert_eq!(words.next(25).expect("a first line")["state"], "watching");
        words
    }

    /// What it says within so many seconds.
    fn next(&self, seconds: u64) -> Option<Value> {
        let line = self.said.recv_timeout(Duration::from_secs(seconds)).ok();
        println!("{line:?}");
        line
    }

    fn leaves(mut self) {
        drop(self.child.stdin.take());
        let start = Instant::now();
        assert_eq!(self.child.wait().expect("an exit").code(), Some(0));
        assert!(start.elapsed() < Duration::from_secs(1), "{:?}", start.elapsed());
    }
}

impl Drop for Words {
    fn drop(&mut self) {
        _ = self.child.kill();
    }
}

fn lines(look: &Value) -> Vec<&str> {
    look["lines"].as_array().expect("lines").iter().filter_map(Value::as_str).collect()
}

fn press(key: VIRTUAL_KEY) {
    for flags in [KEYBD_EVENT_FLAGS(0), KEYEVENTF_KEYUP] {
        let key = KEYBDINPUT { wVk: key, dwFlags: flags, ..Default::default() };
        let input = INPUT { r#type: INPUT_KEYBOARD, Anonymous: INPUT_0 { ki: key } };
        assert_eq!(unsafe { SendInput(&[input], size_of::<INPUT>() as i32) }, 1);
    }
}

/// Brings `window` to the front, by a key of this process' own: Windows lets the last one typed in do it.
fn front(window: HWND) {
    press(VK_F24);
    for _ in 0..100 {
        if unsafe { GetForegroundWindow() } == window {
            return;
        }
        _ = unsafe { SetForegroundWindow(window) };
        std::thread::sleep(Duration::from_millis(50));
    }
    let mut other = [0; 256];
    let length = unsafe { GetClassNameW(GetForegroundWindow(), &mut other) };
    panic!("never in front: {:?} is", String::from_utf16_lossy(&other[..length as usize]));
}

// MARK: The test's own window

const PASSWORD: u32 = WM_APP;
const PLAIN: u32 = WM_APP + 1;
/// The app does nothing more for as many milliseconds as its `WPARAM`.
const FREEZE: u32 = WM_APP + 2;
/// Set, the window never finishes giving its picture.
static HOLDS_ITS_PICTURE: AtomicBool = AtomicBool::new(false);

fn show(window: HWND, lines: &[&'static str]) {
    *LINES.lock().unwrap_or_else(PoisonError::into_inner) = lines.to_vec();
    _ = unsafe { InvalidateRect(Some(window), None, true) };
}

/// Its window, with a password field that takes the keyboard on `PASSWORD` and gives it back on `PLAIN`.
fn window() -> HWND {
    let (tell, made) = channel();
    std::thread::spawn(move || unsafe {
        let class = WNDCLASSW {
            lpfnWndProc: Some(heard),
            lpszClassName: w!("LifeWordsTest"),
            hbrBackground: HBRUSH(GetStockObject(WHITE_BRUSH).0),
            ..Default::default()
        };
        RegisterClassW(&class);
        let make = |class: PCWSTR, title: PCWSTR, style: WINDOW_STYLE, at: RECT, parent| {
            CreateWindowExW(
                WINDOW_EX_STYLE(0),
                class,
                title,
                style | WS_VISIBLE,
                at.left,
                at.top,
                at.right,
                at.bottom,
                parent,
                None,
                None,
                None,
            )
            .expect("a window")
        };
        let at = RECT { left: 80, top: 80, right: 800, bottom: 400 };
        let window = make(class.lpszClassName, w!("Harbour lease"), WS_OVERLAPPEDWINDOW, at, None);
        let field = RECT { left: 20, top: 300, right: 300, bottom: 30 };
        make(w!("EDIT"), w!("heron"), WS_CHILD | WINDOW_STYLE(ES_PASSWORD as u32), field, Some(window));
        _ = tell.send(window.0 as isize);
        let mut message = MSG::default();
        while GetMessageW(&mut message, None, 0, 0).0 > 0 {
            _ = TranslateMessage(&message);
            DispatchMessageW(&message);
        }
    });
    HWND(made.recv().expect("a window") as *mut _)
}

unsafe extern "system" fn heard(window: HWND, message: u32, w: WPARAM, l: LPARAM) -> LRESULT {
    unsafe {
        match message {
            // How Windows asks an app for its picture.
            WM_PAINT if HOLDS_ITS_PICTURE.load(Ordering::Relaxed) => std::thread::sleep(Duration::from_secs(30)),
            FREEZE => std::thread::sleep(Duration::from_millis(w.0 as u64)),
            WM_PAINT => {
                let mut paint = PAINTSTRUCT::default();
                let on = BeginPaint(window, &mut paint);
                let font = CreateFontW(
                    -18,
                    0,
                    0,
                    0,
                    400,
                    0,
                    0,
                    0,
                    DEFAULT_CHARSET,
                    OUT_DEFAULT_PRECIS,
                    CLIP_DEFAULT_PRECIS,
                    CLEARTYPE_QUALITY,
                    0,
                    w!("Segoe UI"),
                );
                let before = SelectObject(on, font.into());
                for (row, line) in LINES.lock().unwrap_or_else(PoisonError::into_inner).iter().enumerate() {
                    let text: Vec<u16> = line.encode_utf16().collect();
                    _ = TextOutW(on, 20, 20 + row as i32 * 40, &text);
                }
                SelectObject(on, before);
                _ = DeleteObject(font.into());
                _ = EndPaint(window, &paint);
            }
            PASSWORD => _ = SetFocus(GetWindow(window, GW_CHILD).ok()),
            PLAIN => _ = SetFocus(Some(window)),
            WM_CLOSE => _ = DestroyWindow(window),
            _ => return DefWindowProcW(window, message, w, l),
        }
    }
    LRESULT(0)
}

fn tell(window: HWND, message: u32) {
    unsafe { SendMessageW(window, message, None, None) };
}

// MARK: Browsers

const CHROMIUM: &[&str] =
    &["--no-first-run", "--no-default-browser-check", "--disable-sync", "--new-window", "--user-data-dir"];
/// Where each is under `Program Files`, what it calls itself and how it opens a page with a profile of its own.
const BROWSERS: [(&str, &str, &[&str]); 3] = [
    (r" (x86)\Microsoft\Edge\Application\msedge.exe", "Microsoft Edge", CHROMIUM),
    (r"\Google\Chrome\Application\chrome.exe", "Google Chrome", CHROMIUM),
    (r"\Mozilla Firefox\firefox.exe", "Firefox", &["-no-remote", "-profile"]),
];

struct Browser {
    child: Child,
    folder: PathBuf,
    window: HWND,
}

static PROFILE_COUNTER: AtomicUsize = AtomicUsize::new(0);

fn kill_tree(pid: u32) {
    _ = Command::new("taskkill")
        .args(["/F", "/T", "/PID", &pid.to_string()])
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status();
}

impl Browser {
    /// A page of the test's own, in front, found by its title.
    fn open(program: &str, options: &[&str], title: &str, body: &str) -> Self {
        let id = PROFILE_COUNTER.fetch_add(1, Ordering::Relaxed);
        let folder = std::env::temp_dir().join(format!("life-words-{}-{id}", std::process::id()));
        let profile = folder.join("profile");
        std::fs::create_dir_all(&profile).expect("a folder");
        // Firefox alone reads it: its welcome would take the keyboard from the page.
        let quiet = ["browser.preonboarding.enabled\", false", "browser.aboutwelcome.enabled\", false"]
            .into_iter()
            .chain(["termsofuse.bypassNotification\", true", "datareporting.policy.dataSubmissionEnabled\", false"])
            .map(|preference| format!("user_pref(\"{preference});\n"));
        std::fs::write(profile.join("user.js"), quiet.collect::<String>()).expect("preferences");
        let page = folder.join("page.html");
        let head = "<!doctype html><meta charset=utf-8>";
        let head = if body.contains("onfocus") { head.into() } else { format!("{head}<title>{title}</title>") };
        std::fs::write(&page, format!("{head}<body style='font:20px Arial'>{body}")).expect("a page");
        let mut command = Command::new(program);
        let (last, others) = options.split_last().expect("a profile's option");
        command.args(others);
        if last.starts_with("--") {
            command.arg(format!("{last}={}", profile.display()));
        } else {
            command.arg(last).arg(&profile);
        }
        let child = command.arg(&page).stderr(Stdio::null()).spawn().expect("a browser");
        let start = Instant::now();
        let window = loop {
            if let Some(window) = titled(title) {
                break window;
            }
            assert!(start.elapsed() < Duration::from_secs(40), "{program} never opened {title}");
            std::thread::sleep(Duration::from_millis(200));
        };
        front(window);
        Self { child, folder, window }
    }
}

impl Drop for Browser {
    fn drop(&mut self) {
        let mut window_pid = 0;
        unsafe {
            _ = PostMessageW(Some(self.window), WM_CLOSE, WPARAM(0), LPARAM(0));
            GetWindowThreadProcessId(self.window, Some(&mut window_pid));
        }
        let deadline = Instant::now() + Duration::from_secs(2);
        while Instant::now() < deadline {
            if matches!(self.child.try_wait(), Ok(Some(_))) {
                break;
            }
            std::thread::sleep(Duration::from_millis(100));
        }
        let child_pid = self.child.id();
        kill_tree(child_pid);
        if window_pid != 0 && window_pid != child_pid {
            kill_tree(window_pid);
        }
        _ = self.child.kill();
        _ = self.child.wait();
        _ = std::fs::remove_dir_all(&self.folder);
    }
}

/// The window on screen whose title starts with `title`.
fn titled(title: &str) -> Option<HWND> {
    struct Search {
        title: Vec<u16>,
        found: Option<HWND>,
    }
    unsafe extern "system" fn see(window: HWND, search: LPARAM) -> BOOL {
        let search = unsafe { &mut *(search.0 as *mut Search) };
        let mut text = [0; 256];
        unsafe { GetWindowTextW(window, &mut text) };
        if text.starts_with(&search.title) && unsafe { IsWindowVisible(window) }.as_bool() {
            search.found = Some(window);
        }
        search.found.is_none().into()
    }
    let mut search = Search { title: HSTRING::from(title).to_vec(), found: None };
    _ = unsafe { EnumWindows(Some(see), LPARAM(&raw mut search as isize)) };
    search.found
}

// MARK: What it does

#[test]
fn the_front_windows_words_are_read_when_they_change_and_a_password_field_stops_it() {
    let _desktop = DESKTOP.lock().unwrap_or_else(PoisonError::into_inner);
    let window = window();
    show(window, &["Rent is due on Monday", "Ferry at dawn"]);
    front(window);

    let words = Words::start(&["Diary"]);
    let look = words.next(15).expect("the window's words");
    assert_eq!(look["title"], "Harbour lease");
    assert!(look["app"].as_str().is_some_and(|app| app.starts_with("words-") && app.ends_with(".exe")), "{look}");
    assert!(["Rent is due on Monday", "Ferry at dawn"].iter().all(|line| lines(&look).contains(line)), "{look}");
    assert_eq!(words.next(8), None, "a still window is read once");

    tell(window, PASSWORD);
    show(window, &["Heron behind a password"]);
    assert_eq!(words.next(12), None, "a password field has the keyboard");
    tell(window, PLAIN);
    let look = words.next(12).expect("the new words");
    assert!(lines(&look).contains(&"Heron behind a password"), "{look}");
    words.leaves();

    let own = std::env::current_exe().expect("this test");
    let words = Words::start(&["Diary", own.file_stem().and_then(|name| name.to_str()).expect("its name")]);
    show(window, &["Left out"]);
    assert_eq!(words.next(12), None, "an app left out");
    words.leaves();
    tell(window, WM_CLOSE);
}

#[test]
fn a_browsers_page_is_read_and_its_password_field_stops_it() {
    let _desktop = DESKTOP.lock().unwrap_or_else(PoisonError::into_inner);
    let drive = std::env::var("SystemDrive").expect("a drive");
    for (path, name, options) in BROWSERS {
        let program = format!(r"{drive}\Program Files{path}");
        if !std::fs::exists(&program).unwrap_or_default() {
            println!("no {name} here");
            continue;
        }
        println!("{name}");
        {
            // The page's title says which field has the keyboard, and it has before the helper first asks.
            let field = "autofocus value=heron onfocus='document.title=`Field`'";
            let body = format!("<h1>Rent is due on Monday</h1><input type=password {field}><p><input>");
            let _page = Browser::open(&program, options, "Field", &body);
            let words = Words::start(&[]);
            assert_eq!(words.next(15), None, "{name}: a page's password field has the keyboard");
            // On to the plain field: the same page is read.
            press(VK_TAB);
            let look = words.next(15).expect("the page's words");
            assert_eq!(look["appName"], name);
            assert!(look["title"].as_str().is_some_and(|title| title.starts_with("Field")), "{look}");
            assert!(lines(&look).iter().any(|line| line.contains("Rent is due on Monday")), "{look}");
            words.leaves();
        }
        let _page = Browser::open(&program, options, "Harbour", "<h1>Ferry at dawn</h1>");
        let words = Words::start(&[]);
        let look = words.next(15).expect("the words of a page without a field");
        assert!(lines(&look).iter().any(|line| line.contains("Ferry at dawn")), "{look}");
        words.leaves();
    }
}

#[test]
fn a_frozen_app_and_an_administrators_are_not_read() {
    let _desktop = DESKTOP.lock().unwrap_or_else(PoisonError::into_inner);
    let window = window();
    front(window);
    tell(window, PASSWORD);
    show(window, &["Heron behind a password"]);
    std::thread::sleep(Duration::from_millis(500));
    let words = Words::start(&[]);
    // It can't say any more that a password field has the keyboard.
    unsafe { PostMessageW(Some(window), FREEZE, WPARAM(20_000), LPARAM(0)) }.expect("a message");
    assert_eq!(words.next(17), None, "a frozen app");
    tell(window, PLAIN);
    assert!(lines(&words.next(15).expect("its words")).contains(&"Heron behind a password"));
    words.leaves();

    // The runner is an administrator, as this window is: a helper marked for ordinary apps (medium integrity) meets it as
    // Life would meet an app run as administrator.
    let ordinary = std::env::temp_dir().join("life-words-ordinary.exe");
    std::fs::copy(env!("CARGO_BIN_EXE_life-screen"), &ordinary).expect("a copy");
    let marked = Command::new("icacls").arg(&ordinary).args(["/setintegritylevel", "M"]).status();
    assert!(marked.expect("icacls").success());
    let words = Words::run(&ordinary, &[]);
    assert_eq!(words.next(12), None, "an administrator's app");
    words.leaves();
    tell(window, WM_CLOSE);
}

#[test]
fn a_look_that_never_ends_is_said_and_left() {
    let _desktop = DESKTOP.lock().unwrap_or_else(PoisonError::into_inner);
    let window = window();
    front(window);
    let mut words = Words::start(&[]);
    HOLDS_ITS_PICTURE.store(true, Ordering::Relaxed);
    let said = words.next(35);
    HOLDS_ITS_PICTURE.store(false, Ordering::Relaxed);
    assert_eq!(said.expect("a state")["state"], "stuck");
    assert_eq!(words.child.wait().expect("an exit").code(), Some(0));
    tell(window, WM_CLOSE);
}
