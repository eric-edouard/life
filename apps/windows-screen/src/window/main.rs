//! Native Windows host window for Life's shared computer overview (`/overview`).
//! Launched by the Windows supervisor (`host/windows/supervise.ts`) with the loopback URL on stdin so the local key
//! never appears in process command lines. Embeds WebView2 inside a resizable Win32 window with Life's taskbar icon,
//! focuses an existing window on re-open, and exits when closed so idle memory is zero.

#![cfg_attr(windows, windows_subsystem = "windows")]

mod rules;
#[cfg(windows)]
mod webview;

fn main() {
    #[cfg(windows)]
    std::process::exit(webview::run());
}
