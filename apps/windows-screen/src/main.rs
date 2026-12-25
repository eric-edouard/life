//! life-screen on Windows: the PC's screen on its owner's paired phone, their hands on it, and its front window's words
//! (plan/2026-12-22-computer-reaches-you.md, C3 and C5). While the phone watches, Life's server runs `stream`: it writes the
//! Mac helper's frames to stdout and reads its lines from stdin until either ends; `release` lets go of what a killed one
//! left down; `lock` says whether the session is locked (true, false, or null when Windows does not say). `words`
//! writes the front window's words, only while the owner has Life remember their screen. No picture is ever kept.

#[cfg_attr(not(windows), allow(dead_code))]
mod rules;

#[cfg(windows)]
mod capture;
#[cfg(windows)]
mod encoder;
#[cfg(all(windows, not(feature = "h264-for-tests")))]
mod fitter;
#[cfg(all(windows, feature = "h264-for-tests"))]
mod fitter_for_tests;
#[cfg(windows)]
mod hands;
#[cfg(windows)]
mod pc;
#[cfg(windows)]
mod reader;
#[cfg(windows)]
mod sign;
#[cfg(windows)]
mod view;
#[cfg(windows)]
mod words;

#[cfg(windows)]
fn main() {
    use windows::Win32::System::Com::{COINIT_MULTITHREADED, CoInitializeEx};
    use windows::Win32::UI::HiDpi::{DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2, SetProcessDpiAwarenessContext};

    unsafe {
        // Real pixels everywhere, or a touch lands beside its place on a scaled display.
        _ = SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
        _ = CoInitializeEx(None, COINIT_MULTITHREADED);
    }
    match std::env::args().nth(1).as_deref() {
        Some("stream") => view::run(),
        Some("release") => std::process::exit(i32::from(!hands::let_go_of_all())),
        Some("lock") => println!("{}", pc::is_locked().map_or("null".into(), |l| l.to_string())),
        Some("ocr-status") => println!("{}", reader::ocr_status_json()),
        Some("words") => words::run(&std::env::args().skip(2).collect::<Vec<_>>()),
        _ => {
            eprintln!("usage: life-screen stream|release|lock|ocr-status|words <apps left out>");
            std::process::exit(1);
        }
    }
}

#[cfg(not(windows))]
fn main() {}
