//! The PC as it is now: locked or not, its displays, and whether Windows lets the phone's input reach what is in front.

use std::ffi::c_void;

use windows::Win32::Foundation::{CloseHandle, HANDLE, LPARAM, RECT};
use windows::Win32::Graphics::Gdi::{
    EnumDisplayMonitors, GetMonitorInfoW, HDC, HMONITOR, MONITOR_DEFAULTTOPRIMARY, MONITORINFO, MONITORINFOEXW,
    MonitorFromWindow,
};
use windows::Win32::Security::{
    GetSidSubAuthority, GetSidSubAuthorityCount, GetTokenInformation, TOKEN_MANDATORY_LABEL, TOKEN_QUERY,
    TokenIntegrityLevel,
};
use windows::Win32::System::RemoteDesktop::{
    WTS_CURRENT_SESSION, WTS_SESSIONSTATE_LOCK, WTS_SESSIONSTATE_UNLOCK, WTSActive, WTSFreeMemory, WTSINFOEXW,
    WTSQuerySessionInformationW, WTSSessionInfoEx,
};
use windows::Win32::System::StationsAndDesktops::{
    CloseDesktop, DESKTOP_CONTROL_FLAGS, DESKTOP_READOBJECTS, GetUserObjectInformationW, OpenInputDesktop, UOI_NAME,
};
use windows::Win32::System::Threading::{
    GetCurrentProcess, OpenProcess, OpenProcessToken, PROCESS_QUERY_LIMITED_INFORMATION,
};
use windows::Win32::UI::WindowsAndMessaging::{GetForegroundWindow, GetWindowThreadProcessId};
use windows::core::{BOOL, PWSTR};

use crate::rules::{Bounds, Display};

/// Whether this session is locked, or away from its display; None when Windows gives no answer.
pub fn is_locked() -> Option<bool> {
    let mut answer = PWSTR::null();
    let mut bytes = 0;
    unsafe {
        WTSQuerySessionInformationW(None, WTS_CURRENT_SESSION, WTSSessionInfoEx, &mut answer, &mut bytes).ok()?;
        let locked = if bytes as usize >= size_of::<WTSINFOEXW>() {
            let info = answer.0.cast::<WTSINFOEXW>().read_unaligned();
            let session = info.Data.WTSInfoExLevel1;
            match session.SessionFlags as u32 {
                _ if info.Level != 1 => None,
                WTS_SESSIONSTATE_LOCK => Some(true),
                WTS_SESSIONSTATE_UNLOCK => Some(session.SessionState != WTSActive),
                _ => None,
            }
        } else {
            None
        };
        WTSFreeMemory(answer.0.cast());
        locked
    }
}

/// Windows takes input only for apps running at Life's own level or below it, and none for its secure screen (an
/// administrator's prompt); `SendInput` says nothing of either, so what is in front is asked.
pub fn is_front_out_of_reach() -> bool {
    if !is_ordinary_desktop() {
        return true;
    }
    let mut process = 0;
    unsafe { GetWindowThreadProcessId(GetForegroundWindow(), Some(&mut process)) };
    if process == 0 {
        return false;
    }
    let own = level_of(unsafe { GetCurrentProcess() });
    let front = unsafe {
        OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, process).ok().and_then(|p| {
            let level = level_of(p);
            _ = CloseHandle(p);
            level
        })
    };
    // Windows keeps an administrator's token from an ordinary app: no answer is that answer.
    own.is_some_and(|own| front.is_none_or(|front| front > own))
}

fn is_ordinary_desktop() -> bool {
    unsafe {
        let Ok(desktop) = OpenInputDesktop(DESKTOP_CONTROL_FLAGS(0), false, DESKTOP_READOBJECTS) else { return false };
        let mut name = [0u16; 64];
        let read = GetUserObjectInformationW(
            HANDLE(desktop.0),
            UOI_NAME,
            Some(name.as_mut_ptr().cast()),
            size_of_val(&name) as u32,
            None,
        );
        _ = CloseDesktop(desktop);
        read.is_ok() && text(&name).eq_ignore_ascii_case("default")
    }
}

/// A process's integrity level.
fn level_of(process: HANDLE) -> Option<u32> {
    unsafe {
        let mut token = HANDLE::default();
        OpenProcessToken(process, TOKEN_QUERY, &mut token).ok()?;
        // Aligned for the pointer the label starts with; the level's SID follows it.
        let mut label = [0u64; 16];
        let mut bytes = 0;
        let read = GetTokenInformation(
            token,
            TokenIntegrityLevel,
            Some(label.as_mut_ptr().cast::<c_void>()),
            size_of_val(&label) as u32,
            &mut bytes,
        );
        _ = CloseHandle(token);
        read.ok()?;
        let sid = (*label.as_ptr().cast::<TOKEN_MANDATORY_LABEL>()).Label.Sid;
        let count = *GetSidSubAuthorityCount(sid);
        Some(*GetSidSubAuthority(sid, u32::from(count.checked_sub(1)?)))
    }
}

// MARK: Displays

/// A display is named by its handle: 32 bits of it say it all, on 64-bit Windows too.
fn id_of(monitor: HMONITOR) -> u32 {
    monitor.0 as usize as u32
}

pub struct Monitor {
    pub handle: HMONITOR,
    pub bounds: Bounds,
    pub display: Display,
}

pub fn monitors() -> Vec<Monitor> {
    unsafe extern "system" fn add(monitor: HMONITOR, _: HDC, _: *mut RECT, list: LPARAM) -> BOOL {
        unsafe { (*(list.0 as *mut Vec<HMONITOR>)).push(monitor) };
        true.into()
    }
    let mut handles: Vec<HMONITOR> = vec![];
    _ = unsafe { EnumDisplayMonitors(None, None, Some(add), LPARAM(&raw mut handles as isize)) };
    handles.into_iter().filter_map(monitor).collect()
}

fn monitor(handle: HMONITOR) -> Option<Monitor> {
    let mut info = MONITORINFOEXW::default();
    info.monitorInfo.cbSize = size_of::<MONITORINFOEXW>() as u32;
    if !unsafe { GetMonitorInfoW(handle, (&raw mut info).cast::<MONITORINFO>()) }.as_bool() {
        return None;
    }
    let RECT { left, top, right, bottom } = info.monitorInfo.rcMonitor;
    // "\\.\DISPLAY2" is Windows' own number for it.
    let name = text(&info.szDevice).replace(r"\\.\DISPLAY", "Display ");
    Some(Monitor {
        handle,
        bounds: Bounds { x: left, y: top, width: right - left, height: bottom - top },
        display: Display { id: id_of(handle), name },
    })
}

/// The display with the window in front, else the main one.
pub fn front_display() -> u32 {
    id_of(unsafe { MonitorFromWindow(GetForegroundWindow(), MONITOR_DEFAULTTOPRIMARY) })
}

fn text(units: &[u16]) -> String {
    String::from_utf16_lossy(units.split(|u| *u == 0).next().unwrap_or_default())
}
