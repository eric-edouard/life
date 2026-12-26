//! Win32 + WebView2 host window implementation for `life-window.exe`.
//! Uses only Win32 APIs and COM vtables (zero extra crates) to host the shared `/overview` web page in a native
//! resizable window with Life's taskbar icon, dark title bar, single-instance focus, and loopback-only navigation.

use std::cell::RefCell;
use std::ffi::c_void;
use std::io::{self, BufRead};
use std::path::{Path, PathBuf};
use std::ptr::null_mut;
use std::rc::Rc;
use std::sync::atomic::{AtomicU32, Ordering};

use windows::Win32::Foundation::{COLORREF, HINSTANCE, HMODULE, HWND, LPARAM, LRESULT, POINT, RECT, S_OK, WPARAM};
use windows::Win32::Graphics::Gdi::{CreateSolidBrush, DeleteObject};
use windows::Win32::System::Com::{COINIT_APARTMENTTHREADED, CoInitializeEx, CoTaskMemFree, CoUninitialize};
use windows::Win32::System::LibraryLoader::{GetModuleHandleW, GetProcAddress, LoadLibraryW};
use windows::Win32::UI::HiDpi::{DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2, SetProcessDpiAwarenessContext};
use windows::Win32::UI::Shell::ShellExecuteW;
use windows::Win32::UI::WindowsAndMessaging::{
    CW_USEDEFAULT, CreateWindowExW, DefWindowProcW, DispatchMessageW, FindWindowW, GWLP_USERDATA, GetClientRect,
    GetMessageW, GetWindowLongPtrW, HICON, IDC_ARROW, IDI_APPLICATION, IMAGE_ICON, LR_DEFAULTSIZE, LR_LOADFROMFILE,
    LoadCursorW, LoadIconW, LoadImageW, MINMAXINFO, MSG, PostQuitMessage, RegisterClassW, SPI_GETWORKAREA, SW_RESTORE,
    SW_SHOW, SW_SHOWNORMAL, SendMessageW, SetForegroundWindow, SetWindowLongPtrW, ShowWindow, SystemParametersInfoW,
    TranslateMessage, WM_COPYDATA, WM_DESTROY, WM_GETMINMAXINFO, WM_SIZE, WNDCLASSW, WS_OVERLAPPEDWINDOW,
};
use windows::core::{BOOL, GUID, HRESULT, PCSTR, PCWSTR, PWSTR, w};

use crate::rules::{
    LoopbackUrl, compare_version_dirs, is_external_web_url, is_same_loopback_origin, parse_loopback_url,
};

const WINDOW_CLASS: PCWSTR = w!("LifeOverviewWindowClass");
const WINDOW_TITLE: PCWSTR = w!("Life");
const INITIAL_WIDTH: i32 = 1100;
const INITIAL_HEIGHT: i32 = 818;
const MIN_WIDTH: i32 = 980;
const MIN_HEIGHT: i32 = 740;
const COPYDATA_NAVIGATE: usize = 0x4C49_4645;
const EXIT_NO_WEBVIEW2: i32 = 2;
const DWMWA_USE_IMMERSIVE_DARK_MODE: u32 = 20;

#[repr(C)]
struct CopyDataStruct {
    dw_data: usize,
    cb_data: u32,
    lp_data: *mut c_void,
}

fn to_wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

unsafe fn from_pwstr(ptr: PWSTR) -> String {
    if ptr.0.is_null() {
        return String::new();
    }
    let mut len = 0usize;
    while unsafe { *ptr.0.add(len) } != 0 {
        len += 1;
    }
    let slice = unsafe { std::slice::from_raw_parts(ptr.0, len) };
    String::from_utf16_lossy(slice)
}

// --- Minimal WebView2 COM vtables (exact Microsoft WebView2.h ABI) -----------------------------------------------

const IID_IUNKNOWN: GUID = GUID::from_u128(0x0000_0000_0000_0000_C000_0000_0000_0046);
const IID_ENV_COMPLETED: GUID = GUID::from_u128(0x4E8A_3389_C9D8_4BD2_B6B5_124F_EE6C_C14D);
const IID_CONTROLLER_COMPLETED: GUID = GUID::from_u128(0x6C48_19F3_C9B7_4260_81FE_D9F5_FFDE_1DC8);
const IID_NAV_STARTING: GUID = GUID::from_u128(0x9ADB_E429_F36D_432B_9DDC_F888_1FBD_0B13);
const IID_NEW_WINDOW: GUID = GUID::from_u128(0xD4C1_85FE_C81C_4989_97AF_2D3F_A7AB_5651);
const E_NOINTERFACE: HRESULT = HRESULT(0x8000_4002_u32 as i32);

#[repr(C)]
struct IUnknownVtbl {
    query_interface: unsafe extern "system" fn(*mut c_void, *const GUID, *mut *mut c_void) -> HRESULT,
    add_ref: unsafe extern "system" fn(*mut c_void) -> u32,
    release: unsafe extern "system" fn(*mut c_void) -> u32,
}

#[repr(C)]
struct ICoreWebView2EnvironmentVtbl {
    base: IUnknownVtbl,
    create_controller: unsafe extern "system" fn(*mut c_void, HWND, *mut c_void) -> HRESULT,
}

#[repr(C)]
struct ICoreWebView2ControllerVtbl {
    base: IUnknownVtbl,
    get_is_visible: *const c_void,
    put_is_visible: unsafe extern "system" fn(*mut c_void, BOOL) -> HRESULT,
    get_bounds: *const c_void,
    put_bounds: unsafe extern "system" fn(*mut c_void, RECT) -> HRESULT,
    get_zoom_factor: *const c_void,
    put_zoom_factor: *const c_void,
    add_zoom_factor_changed: *const c_void,
    remove_zoom_factor_changed: *const c_void,
    set_bounds_and_zoom_factor: *const c_void,
    move_focus: *const c_void,
    add_move_focus_requested: *const c_void,
    remove_move_focus_requested: *const c_void,
    add_got_focus: *const c_void,
    remove_got_focus: *const c_void,
    add_lost_focus: *const c_void,
    remove_lost_focus: *const c_void,
    add_accelerator_key_pressed: *const c_void,
    remove_accelerator_key_pressed: *const c_void,
    get_parent_window: *const c_void,
    put_parent_window: *const c_void,
    notify_parent_window_position_changed: *const c_void,
    close: unsafe extern "system" fn(*mut c_void) -> HRESULT,
    get_core_webview2: unsafe extern "system" fn(*mut c_void, *mut *mut c_void) -> HRESULT,
}

/// Exact `ICoreWebView2Vtbl` layout from Microsoft `WebView2.h` (slots 0..=44).
#[repr(C)]
struct ICoreWebView2Vtbl {
    base: IUnknownVtbl,                                                  // 0..=2
    get_settings: *const c_void,                                         // 3
    get_source: *const c_void,                                           // 4
    navigate: unsafe extern "system" fn(*mut c_void, PCWSTR) -> HRESULT, // 5
    navigate_to_string: *const c_void,                                   // 6
    add_navigation_starting: unsafe extern "system" fn(*mut c_void, *mut c_void, *mut i64) -> HRESULT, // 7
    remove_navigation_starting: *const c_void,                           // 8
    add_content_loading: *const c_void,                                  // 9
    remove_content_loading: *const c_void,                               // 10
    add_source_changed: *const c_void,                                   // 11
    remove_source_changed: *const c_void,                                // 12
    add_history_changed: *const c_void,                                  // 13
    remove_history_changed: *const c_void,                               // 14
    add_navigation_completed: *const c_void,                             // 15
    remove_navigation_completed: *const c_void,                          // 16
    add_frame_navigation_starting: *const c_void,                        // 17
    remove_frame_navigation_starting: *const c_void,                     // 18
    add_frame_navigation_completed: *const c_void,                       // 19
    remove_frame_navigation_completed: *const c_void,                    // 20
    add_script_dialog_opening: *const c_void,                            // 21
    remove_script_dialog_opening: *const c_void,                         // 22
    add_permission_requested: *const c_void,                             // 23
    remove_permission_requested: *const c_void,                          // 24
    add_process_failed: *const c_void,                                   // 25
    remove_process_failed: *const c_void,                                // 26
    add_script_to_execute_on_document_created: *const c_void,            // 27
    remove_script_to_execute_on_document_created: *const c_void,         // 28
    execute_script: *const c_void,                                       // 29
    capture_preview: *const c_void,                                      // 30
    reload: *const c_void,                                               // 31
    post_web_message_as_json: *const c_void,                             // 32
    post_web_message_as_string: *const c_void,                           // 33
    add_web_message_received: *const c_void,                             // 34
    remove_web_message_received: *const c_void,                          // 35
    call_dev_tools_protocol_method: *const c_void,                       // 36
    get_browser_process_id: *const c_void,                               // 37
    get_can_go_back: *const c_void,                                      // 38
    get_can_go_forward: *const c_void,                                   // 39
    go_back: *const c_void,                                              // 40
    go_forward: *const c_void,                                           // 41
    get_dev_tools_protocol_event_receiver: *const c_void,                // 42
    stop: *const c_void,                                                 // 43
    add_new_window_requested: unsafe extern "system" fn(*mut c_void, *mut c_void, *mut i64) -> HRESULT, // 44
}

#[repr(C)]
struct ICoreWebView2NavigationStartingEventArgsVtbl {
    base: IUnknownVtbl,
    get_uri: unsafe extern "system" fn(*mut c_void, *mut PWSTR) -> HRESULT,
    get_is_user_initiated: *const c_void,
    get_is_redirected: *const c_void,
    get_request_headers: *const c_void,
    get_cancel: *const c_void,
    put_cancel: unsafe extern "system" fn(*mut c_void, BOOL) -> HRESULT,
}

#[repr(C)]
struct ICoreWebView2NewWindowRequestedEventArgsVtbl {
    base: IUnknownVtbl,
    get_uri: unsafe extern "system" fn(*mut c_void, *mut PWSTR) -> HRESULT,
    put_new_window: *const c_void,
    get_new_window: *const c_void,
    put_handled: unsafe extern "system" fn(*mut c_void, BOOL) -> HRESULT,
}

#[repr(C)]
struct ComObject<T> {
    vtbl: *const T,
    refs: AtomicU32,
}

unsafe fn com_add_ref(obj: *mut c_void) {
    if !obj.is_null() {
        let vtbl = unsafe { *(obj as *const *const IUnknownVtbl) };
        unsafe { ((*vtbl).add_ref)(obj) };
    }
}

unsafe fn com_release(obj: *mut c_void) {
    if !obj.is_null() {
        let vtbl = unsafe { *(obj as *const *const IUnknownVtbl) };
        unsafe { ((*vtbl).release)(obj) };
    }
}

// --- Shared STA WindowState held in Rc<RefCell<WindowState>> (safe against late COM callbacks) -------------------

type SharedState = Rc<RefCell<WindowState>>;

struct WindowState {
    hwnd: HWND,
    port: u16,
    initial_url: String,
    controller: *mut c_void,
    webview: *mut c_void,
    closed: bool,
    failed: bool,
}

unsafe fn close_com_handles(controller: *mut c_void, webview: *mut c_void) {
    if !controller.is_null() {
        let vtbl = unsafe { *(controller as *const *const ICoreWebView2ControllerVtbl) };
        let _ = unsafe { ((*vtbl).close)(controller) };
        unsafe { com_release(controller) };
    }
    if !webview.is_null() {
        unsafe { com_release(webview) };
    }
}

/// Marks state closed and detaches COM handles under a short `borrow_mut`, then closes/releases outside any borrow.
unsafe fn close_window_state(cell: &RefCell<WindowState>) {
    let (controller, webview) = {
        let mut st = cell.borrow_mut();
        st.closed = true;
        let ctrl = st.controller;
        let wv = st.webview;
        st.controller = null_mut();
        st.webview = null_mut();
        (ctrl, wv)
    };
    unsafe { close_com_handles(controller, webview) };
}

unsafe fn resize_controller_handle(hwnd: HWND, controller: *mut c_void) {
    if controller.is_null() {
        return;
    }
    let mut rect = RECT::default();
    if unsafe { GetClientRect(hwnd, &mut rect) }.is_ok() {
        let vtbl = unsafe { *(controller as *const *const ICoreWebView2ControllerVtbl) };
        let _ = unsafe { ((*vtbl).put_bounds)(controller, rect) };
    }
}

unsafe fn resize_window_state(cell: &RefCell<WindowState>) {
    let target = {
        let st = cell.borrow();
        if st.closed || st.controller.is_null() {
            None
        } else {
            unsafe { com_add_ref(st.controller) };
            Some((st.hwnd, st.controller))
        }
    };
    if let Some((hwnd, controller)) = target {
        unsafe {
            resize_controller_handle(hwnd, controller);
            com_release(controller);
        }
    }
}

unsafe fn navigate_webview_handle(webview: *mut c_void, url: &str) {
    if webview.is_null() {
        return;
    }
    let wide = to_wide(url);
    let vtbl = unsafe { *(webview as *const *const ICoreWebView2Vtbl) };
    let _ = unsafe { ((*vtbl).navigate)(webview, PCWSTR(wide.as_ptr())) };
}

unsafe fn navigate_window_state(cell: &RefCell<WindowState>, url: &str) {
    let webview = {
        let st = cell.borrow();
        if st.closed || st.webview.is_null() {
            null_mut()
        } else {
            unsafe { com_add_ref(st.webview) };
            st.webview
        }
    };
    if !webview.is_null() {
        unsafe {
            navigate_webview_handle(webview, url);
            com_release(webview);
        }
    }
}

impl Drop for WindowState {
    fn drop(&mut self) {
        self.closed = true;
        let controller = self.controller;
        let webview = self.webview;
        self.controller = null_mut();
        self.webview = null_mut();
        unsafe { close_com_handles(controller, webview) };
    }
}

// --- COM callback handlers ---------------------------------------------------------------------------------------

#[repr(C)]
struct EnvHandlerVtbl {
    base: IUnknownVtbl,
    invoke: unsafe extern "system" fn(*mut c_void, HRESULT, *mut c_void) -> HRESULT,
}

#[repr(C)]
struct EnvHandler {
    header: ComObject<EnvHandlerVtbl>,
    state: SharedState,
}

unsafe extern "system" fn env_qi(this: *mut c_void, riid: *const GUID, out: *mut *mut c_void) -> HRESULT {
    let iid = unsafe { *riid };
    if iid == IID_IUNKNOWN || iid == IID_ENV_COMPLETED {
        unsafe { *out = this };
        unsafe { env_add_ref(this) };
        S_OK
    } else {
        unsafe { *out = null_mut() };
        E_NOINTERFACE
    }
}

unsafe extern "system" fn env_add_ref(this: *mut c_void) -> u32 {
    let obj = unsafe { &*(this as *const EnvHandler) };
    obj.header.refs.fetch_add(1, Ordering::Relaxed) + 1
}

unsafe extern "system" fn env_release(this: *mut c_void) -> u32 {
    let obj = unsafe { &*(this as *const EnvHandler) };
    let prev = obj.header.refs.fetch_sub(1, Ordering::Release);
    if prev == 1 {
        std::sync::atomic::fence(Ordering::Acquire);
        drop(unsafe { Box::from_raw(this as *mut EnvHandler) });
    }
    prev - 1
}

unsafe extern "system" fn env_invoke(this: *mut c_void, result: HRESULT, env: *mut c_void) -> HRESULT {
    let obj = unsafe { &*(this as *const EnvHandler) };
    let should_quit = {
        let mut st = obj.state.borrow_mut();
        if st.closed {
            return S_OK;
        }
        if result.is_err() || env.is_null() {
            st.failed = true;
            true
        } else {
            false
        }
    };
    if should_quit {
        unsafe { PostQuitMessage(EXIT_NO_WEBVIEW2) };
        return S_OK;
    }
    let hwnd = obj.state.borrow().hwnd;
    let handler = Box::into_raw(Box::new(ControllerHandler {
        header: ComObject { vtbl: &CONTROLLER_HANDLER_VTBL, refs: AtomicU32::new(1) },
        state: Rc::clone(&obj.state),
    }));
    let env_vtbl = unsafe { *(env as *const *const ICoreWebView2EnvironmentVtbl) };
    let hr = unsafe { ((*env_vtbl).create_controller)(env, hwnd, handler as *mut c_void) };
    unsafe { controller_release(handler as *mut c_void) };
    if hr.is_err() {
        let quit_now = {
            let mut st = obj.state.borrow_mut();
            if st.closed {
                false
            } else {
                st.failed = true;
                true
            }
        };
        if quit_now {
            unsafe { PostQuitMessage(EXIT_NO_WEBVIEW2) };
        }
    }
    S_OK
}

static ENV_HANDLER_VTBL: EnvHandlerVtbl = EnvHandlerVtbl {
    base: IUnknownVtbl { query_interface: env_qi, add_ref: env_add_ref, release: env_release },
    invoke: env_invoke,
};

#[repr(C)]
struct ControllerHandlerVtbl {
    base: IUnknownVtbl,
    invoke: unsafe extern "system" fn(*mut c_void, HRESULT, *mut c_void) -> HRESULT,
}

#[repr(C)]
struct ControllerHandler {
    header: ComObject<ControllerHandlerVtbl>,
    state: SharedState,
}

unsafe extern "system" fn controller_qi(this: *mut c_void, riid: *const GUID, out: *mut *mut c_void) -> HRESULT {
    let iid = unsafe { *riid };
    if iid == IID_IUNKNOWN || iid == IID_CONTROLLER_COMPLETED {
        unsafe { *out = this };
        unsafe { controller_add_ref(this) };
        S_OK
    } else {
        unsafe { *out = null_mut() };
        E_NOINTERFACE
    }
}

unsafe extern "system" fn controller_add_ref(this: *mut c_void) -> u32 {
    let obj = unsafe { &*(this as *const ControllerHandler) };
    obj.header.refs.fetch_add(1, Ordering::Relaxed) + 1
}

unsafe extern "system" fn controller_release(this: *mut c_void) -> u32 {
    let obj = unsafe { &*(this as *const ControllerHandler) };
    let prev = obj.header.refs.fetch_sub(1, Ordering::Release);
    if prev == 1 {
        std::sync::atomic::fence(Ordering::Acquire);
        drop(unsafe { Box::from_raw(this as *mut ControllerHandler) });
    }
    prev - 1
}

unsafe extern "system" fn controller_invoke(this: *mut c_void, result: HRESULT, controller: *mut c_void) -> HRESULT {
    let obj = unsafe { &*(this as *const ControllerHandler) };
    let is_closed = obj.state.borrow().closed;
    if is_closed {
        if !controller.is_null() {
            let ctrl_vtbl = unsafe { *(controller as *const *const ICoreWebView2ControllerVtbl) };
            let _ = unsafe { ((*ctrl_vtbl).close)(controller) };
        }
        return S_OK;
    }
    if result.is_err() || controller.is_null() {
        obj.state.borrow_mut().failed = true;
        unsafe { PostQuitMessage(EXIT_NO_WEBVIEW2) };
        return S_OK;
    }

    // Fetch ICoreWebView2 outside any RefCell borrow.
    let ctrl_vtbl = unsafe { *(controller as *const *const ICoreWebView2ControllerVtbl) };
    let mut webview: *mut c_void = null_mut();
    let hr = unsafe { ((*ctrl_vtbl).get_core_webview2)(controller, &mut webview) };
    if hr.is_err() || webview.is_null() {
        let quit_now = {
            let mut st = obj.state.borrow_mut();
            if st.closed {
                false
            } else {
                st.failed = true;
                true
            }
        };
        if quit_now {
            unsafe { PostQuitMessage(EXIT_NO_WEBVIEW2) };
        }
        return S_OK;
    }

    // Store handles in WindowState under a short borrow_mut and AddRef local handles for setup calls.
    let setup = {
        let mut st = obj.state.borrow_mut();
        if st.closed {
            None
        } else {
            unsafe {
                com_add_ref(controller); // owned by WindowState
                com_add_ref(controller); // local handle for setup calls below
                com_add_ref(webview); // local handle for setup calls below (WindowState owns initial ref)
            }
            st.controller = controller;
            st.webview = webview;
            Some((st.hwnd, st.port, st.initial_url.clone()))
        }
    };
    let Some((hwnd, port, initial_url)) = setup else {
        unsafe {
            let _ = ((*ctrl_vtbl).close)(controller);
            com_release(webview);
        }
        return S_OK;
    };

    // Perform all COM setup calls with zero RefCell borrows held.
    unsafe {
        let _ = ((*ctrl_vtbl).put_is_visible)(controller, BOOL(1));
        resize_controller_handle(hwnd, controller);

        let wv_vtbl = *(webview as *const *const ICoreWebView2Vtbl);
        let nav_handler = Box::into_raw(Box::new(NavStartingHandler {
            header: ComObject { vtbl: &NAV_HANDLER_VTBL, refs: AtomicU32::new(1) },
            port,
        }));
        let mut token = 0i64;
        let _ = ((*wv_vtbl).add_navigation_starting)(webview, nav_handler as *mut c_void, &mut token);
        nav_release(nav_handler as *mut c_void);

        let new_win_handler = Box::into_raw(Box::new(NewWindowHandler {
            header: ComObject { vtbl: &NEW_WIN_HANDLER_VTBL, refs: AtomicU32::new(1) },
            port,
        }));
        let _ = ((*wv_vtbl).add_new_window_requested)(webview, new_win_handler as *mut c_void, &mut token);
        new_win_release(new_win_handler as *mut c_void);

        navigate_webview_handle(webview, &initial_url);
        com_release(webview);
        com_release(controller);
    }
    S_OK
}

static CONTROLLER_HANDLER_VTBL: ControllerHandlerVtbl = ControllerHandlerVtbl {
    base: IUnknownVtbl { query_interface: controller_qi, add_ref: controller_add_ref, release: controller_release },
    invoke: controller_invoke,
};

#[repr(C)]
struct NavStartingHandlerVtbl {
    base: IUnknownVtbl,
    invoke: unsafe extern "system" fn(*mut c_void, *mut c_void, *mut c_void) -> HRESULT,
}

#[repr(C)]
struct NavStartingHandler {
    header: ComObject<NavStartingHandlerVtbl>,
    port: u16,
}

unsafe extern "system" fn nav_qi(this: *mut c_void, riid: *const GUID, out: *mut *mut c_void) -> HRESULT {
    let iid = unsafe { *riid };
    if iid == IID_IUNKNOWN || iid == IID_NAV_STARTING {
        unsafe { *out = this };
        unsafe { nav_add_ref(this) };
        S_OK
    } else {
        unsafe { *out = null_mut() };
        E_NOINTERFACE
    }
}

unsafe extern "system" fn nav_add_ref(this: *mut c_void) -> u32 {
    let obj = unsafe { &*(this as *const NavStartingHandler) };
    obj.header.refs.fetch_add(1, Ordering::Relaxed) + 1
}

unsafe extern "system" fn nav_release(this: *mut c_void) -> u32 {
    let obj = unsafe { &*(this as *const NavStartingHandler) };
    let prev = obj.header.refs.fetch_sub(1, Ordering::Release);
    if prev == 1 {
        std::sync::atomic::fence(Ordering::Acquire);
        drop(unsafe { Box::from_raw(this as *mut NavStartingHandler) });
    }
    prev - 1
}

unsafe extern "system" fn nav_invoke(this: *mut c_void, _sender: *mut c_void, args: *mut c_void) -> HRESULT {
    if args.is_null() {
        return S_OK;
    }
    let obj = unsafe { &*(this as *const NavStartingHandler) };
    let vtbl = unsafe { *(args as *const *const ICoreWebView2NavigationStartingEventArgsVtbl) };
    let mut uri_ptr = PWSTR::null();
    if unsafe { ((*vtbl).get_uri)(args, &mut uri_ptr) }.is_ok() {
        let uri = unsafe { from_pwstr(uri_ptr) };
        unsafe { CoTaskMemFree(Some(uri_ptr.0 as *const c_void)) };
        if !is_same_loopback_origin(&uri, obj.port) {
            let _ = unsafe { ((*vtbl).put_cancel)(args, BOOL(1)) };
            if is_external_web_url(&uri) {
                open_external_browser(&uri);
            }
        }
    }
    S_OK
}

static NAV_HANDLER_VTBL: NavStartingHandlerVtbl = NavStartingHandlerVtbl {
    base: IUnknownVtbl { query_interface: nav_qi, add_ref: nav_add_ref, release: nav_release },
    invoke: nav_invoke,
};

#[repr(C)]
struct NewWindowHandlerVtbl {
    base: IUnknownVtbl,
    invoke: unsafe extern "system" fn(*mut c_void, *mut c_void, *mut c_void) -> HRESULT,
}

#[repr(C)]
struct NewWindowHandler {
    header: ComObject<NewWindowHandlerVtbl>,
    port: u16,
}

unsafe extern "system" fn new_win_qi(this: *mut c_void, riid: *const GUID, out: *mut *mut c_void) -> HRESULT {
    let iid = unsafe { *riid };
    if iid == IID_IUNKNOWN || iid == IID_NEW_WINDOW {
        unsafe { *out = this };
        unsafe { new_win_add_ref(this) };
        S_OK
    } else {
        unsafe { *out = null_mut() };
        E_NOINTERFACE
    }
}

unsafe extern "system" fn new_win_add_ref(this: *mut c_void) -> u32 {
    let obj = unsafe { &*(this as *const NewWindowHandler) };
    obj.header.refs.fetch_add(1, Ordering::Relaxed) + 1
}

unsafe extern "system" fn new_win_release(this: *mut c_void) -> u32 {
    let obj = unsafe { &*(this as *const NewWindowHandler) };
    let prev = obj.header.refs.fetch_sub(1, Ordering::Release);
    if prev == 1 {
        std::sync::atomic::fence(Ordering::Acquire);
        drop(unsafe { Box::from_raw(this as *mut NewWindowHandler) });
    }
    prev - 1
}

unsafe extern "system" fn new_win_invoke(this: *mut c_void, _sender: *mut c_void, args: *mut c_void) -> HRESULT {
    if args.is_null() {
        return S_OK;
    }
    let obj = unsafe { &*(this as *const NewWindowHandler) };
    let vtbl = unsafe { *(args as *const *const ICoreWebView2NewWindowRequestedEventArgsVtbl) };
    let mut uri_ptr = PWSTR::null();
    if unsafe { ((*vtbl).get_uri)(args, &mut uri_ptr) }.is_ok() {
        let uri = unsafe { from_pwstr(uri_ptr) };
        unsafe { CoTaskMemFree(Some(uri_ptr.0 as *const c_void)) };
        let _ = unsafe { ((*vtbl).put_handled)(args, BOOL(1)) };
        if !is_same_loopback_origin(&uri, obj.port) && is_external_web_url(&uri) {
            open_external_browser(&uri);
        }
    }
    S_OK
}

static NEW_WIN_HANDLER_VTBL: NewWindowHandlerVtbl = NewWindowHandlerVtbl {
    base: IUnknownVtbl { query_interface: new_win_qi, add_ref: new_win_add_ref, release: new_win_release },
    invoke: new_win_invoke,
};

// --- WebView2 runtime loader (WebView2Loader.dll or Evergreen EmbeddedBrowserWebView.dll) ------------------------

type CreateWithOptionsFn = unsafe extern "system" fn(PCWSTR, PCWSTR, *mut c_void, *mut c_void) -> HRESULT;
type CreateInternalFn = unsafe extern "system" fn(bool, i32, PCWSTR, *mut c_void, *mut c_void) -> HRESULT;
type DwmSetWindowAttributeFn = unsafe extern "system" fn(HWND, u32, *const c_void, u32) -> HRESULT;

fn arch_subdir() -> &'static str {
    if cfg!(target_arch = "aarch64") { "arm64" } else { "x64" }
}

fn find_embedded_webview_dll() -> Option<PathBuf> {
    let mut roots = Vec::new();
    for var in ["ProgramFiles(x86)", "ProgramFiles", "LOCALAPPDATA"] {
        if let Ok(base) = std::env::var(var) {
            roots.push(PathBuf::from(base).join("Microsoft").join("EdgeWebView").join("Application"));
        }
    }
    let arch = arch_subdir();
    for root in roots {
        let Ok(entries) = std::fs::read_dir(&root) else { continue };
        let mut versions: Vec<String> = entries
            .filter_map(|e| e.ok())
            .filter(|e| e.file_type().is_ok_and(|t| t.is_dir()))
            .filter_map(|e| e.file_name().into_string().ok())
            .collect();
        versions.sort_by(|a, b| compare_version_dirs(b, a));
        for ver in versions {
            let candidate = root.join(&ver).join("EBWebView").join(arch).join("EmbeddedBrowserWebView.dll");
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }
    None
}

fn user_data_folder() -> PathBuf {
    if let Ok(local) = std::env::var("LOCALAPPDATA") {
        let dir = PathBuf::from(local).join("Life").join("webview2");
        let _ = std::fs::create_dir_all(&dir);
        return dir;
    }
    std::env::temp_dir().join("life-webview2")
}

unsafe fn start_webview2(state: &SharedState) -> bool {
    let user_data = to_wide(&user_data_folder().to_string_lossy());
    let handler = Box::into_raw(Box::new(EnvHandler {
        header: ComObject { vtbl: &ENV_HANDLER_VTBL, refs: AtomicU32::new(1) },
        state: Rc::clone(state),
    }));

    // 1. Official WebView2Loader.dll beside the executable or on the system search path.
    let loader_candidates: Vec<PathBuf> = std::env::current_exe()
        .ok()
        .and_then(|exe| exe.parent().map(|p| p.join("WebView2Loader.dll")))
        .into_iter()
        .chain(std::iter::once(PathBuf::from("WebView2Loader.dll")))
        .collect();
    for candidate in loader_candidates {
        let wide = to_wide(&candidate.to_string_lossy());
        if let Ok(module) = unsafe { LoadLibraryW(PCWSTR(wide.as_ptr())) }
            && let Some(sym) =
                unsafe { GetProcAddress(module, PCSTR(c"CreateCoreWebView2EnvironmentWithOptions".as_ptr().cast())) }
        {
            let create: CreateWithOptionsFn = unsafe { std::mem::transmute(sym) };
            let hr = unsafe { create(PCWSTR::null(), PCWSTR(user_data.as_ptr()), null_mut(), handler as *mut c_void) };
            unsafe { env_release(handler as *mut c_void) };
            return hr.is_ok();
        }
    }

    // 2. Installed Evergreen Microsoft Edge WebView2 Runtime (pre-installed on Windows 10/11).
    if let Some(dll_path) = find_embedded_webview_dll() {
        let wide = to_wide(&dll_path.to_string_lossy());
        if let Ok(module) = unsafe { LoadLibraryW(PCWSTR(wide.as_ptr())) }
            && let Some(sym) =
                unsafe { GetProcAddress(module, PCSTR(c"CreateWebViewEnvironmentWithOptionsInternal".as_ptr().cast())) }
        {
            let create: CreateInternalFn = unsafe { std::mem::transmute(sym) };
            let hr = unsafe { create(true, 0, PCWSTR(user_data.as_ptr()), null_mut(), handler as *mut c_void) };
            unsafe { env_release(handler as *mut c_void) };
            return hr.is_ok();
        }
    }

    unsafe { env_release(handler as *mut c_void) };
    false
}

fn open_external_browser(url: &str) {
    let wide = to_wide(url);
    unsafe {
        let _ = ShellExecuteW(None, w!("open"), PCWSTR(wide.as_ptr()), PCWSTR::null(), PCWSTR::null(), SW_SHOWNORMAL);
    }
}

fn enable_dark_title_bar(hwnd: HWND) {
    unsafe {
        if let Ok(dwm) = LoadLibraryW(w!("dwmapi.dll"))
            && let Some(sym) = GetProcAddress(dwm, PCSTR(c"DwmSetWindowAttribute".as_ptr().cast()))
        {
            let set_attr: DwmSetWindowAttributeFn = std::mem::transmute(sym);
            let enabled: i32 = 1;
            let _ = set_attr(
                hwnd,
                DWMWA_USE_IMMERSIVE_DARK_MODE,
                (&raw const enabled).cast::<c_void>(),
                std::mem::size_of::<i32>() as u32,
            );
        }
    }
}

fn load_life_icon() -> HICON {
    let icon_path = std::env::current_exe()
        .ok()
        .and_then(|exe| exe.parent().map(|dir| dir.join("tray.ico")))
        .filter(|p| Path::new(p).is_file());
    if let Some(path) = icon_path {
        let wide = to_wide(&path.to_string_lossy());
        if let Ok(handle) =
            unsafe { LoadImageW(None, PCWSTR(wide.as_ptr()), IMAGE_ICON, 0, 0, LR_LOADFROMFILE | LR_DEFAULTSIZE) }
            && !handle.is_invalid()
        {
            return HICON(handle.0);
        }
    }
    unsafe { LoadIconW(None, IDI_APPLICATION).unwrap_or_default() }
}

fn read_url_from_stdin() -> Option<LoopbackUrl> {
    let mut line = String::new();
    let stdin = io::stdin();
    let _ = stdin.lock().read_line(&mut line).ok()?;
    parse_loopback_url(&line)
}

fn focus_existing_window(url: &LoopbackUrl) -> bool {
    let Ok(existing) = (unsafe { FindWindowW(WINDOW_CLASS, PCWSTR::null()) }) else {
        return false;
    };
    if existing.0.is_null() {
        return false;
    }
    let bytes = url.raw.as_bytes();
    let cds = CopyDataStruct {
        dw_data: COPYDATA_NAVIGATE,
        cb_data: bytes.len() as u32,
        lp_data: bytes.as_ptr() as *mut c_void,
    };
    unsafe {
        let _ = ShowWindow(existing, SW_RESTORE);
        let _ = SetForegroundWindow(existing);
        let _ = SendMessageW(existing, WM_COPYDATA, Some(WPARAM(0)), Some(LPARAM(&raw const cds as isize)));
    }
    true
}

unsafe extern "system" fn wnd_proc(hwnd: HWND, msg: u32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    let ptr = unsafe { GetWindowLongPtrW(hwnd, GWLP_USERDATA) } as *const RefCell<WindowState>;
    match msg {
        WM_GETMINMAXINFO => {
            if lparam.0 != 0 {
                let info = unsafe { &mut *(lparam.0 as *mut MINMAXINFO) };
                info.ptMinTrackSize = POINT { x: MIN_WIDTH, y: MIN_HEIGHT };
            }
            LRESULT(0)
        }
        WM_SIZE => {
            if !ptr.is_null() {
                unsafe { resize_window_state(&*ptr) };
            }
            LRESULT(0)
        }
        WM_COPYDATA => {
            if !ptr.is_null() && lparam.0 != 0 {
                let cds = unsafe { &*(lparam.0 as *const CopyDataStruct) };
                if cds.dw_data == COPYDATA_NAVIGATE && !cds.lp_data.is_null() && cds.cb_data > 0 && cds.cb_data < 8192 {
                    let bytes = unsafe { std::slice::from_raw_parts(cds.lp_data as *const u8, cds.cb_data as usize) };
                    if let Ok(text) = std::str::from_utf8(bytes)
                        && let Some(parsed) = parse_loopback_url(text)
                    {
                        let port = unsafe { (*ptr).borrow().port };
                        if parsed.port == port {
                            unsafe { navigate_window_state(&*ptr, &parsed.raw) };
                        }
                    }
                }
            }
            LRESULT(1)
        }
        WM_DESTROY => {
            if !ptr.is_null() {
                unsafe { close_window_state(&*ptr) };
            }
            unsafe { PostQuitMessage(0) };
            LRESULT(0)
        }
        _ => unsafe { DefWindowProcW(hwnd, msg, wparam, lparam) },
    }
}

pub fn run() -> i32 {
    let Some(url) = read_url_from_stdin() else {
        return 1;
    };
    if focus_existing_window(&url) {
        return 0;
    }

    unsafe {
        let _ = SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
        if CoInitializeEx(None, COINIT_APARTMENTTHREADED).is_err() {
            return EXIT_NO_WEBVIEW2;
        }
    }

    let instance: HINSTANCE = unsafe { GetModuleHandleW(None).unwrap_or(HMODULE::default()).into() };
    let brush = unsafe { CreateSolidBrush(COLORREF(0x0011_1111)) };
    let wc = WNDCLASSW {
        lpfnWndProc: Some(wnd_proc),
        hInstance: instance,
        hIcon: load_life_icon(),
        hCursor: unsafe { LoadCursorW(None, IDC_ARROW).unwrap_or_default() },
        hbrBackground: brush,
        lpszClassName: WINDOW_CLASS,
        ..Default::default()
    };
    unsafe { RegisterClassW(&wc) };

    let mut work_area = RECT::default();
    let (x, y) = if unsafe {
        SystemParametersInfoW(SPI_GETWORKAREA, 0, Some((&raw mut work_area).cast::<c_void>()), Default::default())
    }
    .is_ok()
    {
        let cx = work_area.left + ((work_area.right - work_area.left) - INITIAL_WIDTH) / 2;
        let cy = work_area.top + ((work_area.bottom - work_area.top) - INITIAL_HEIGHT) / 2;
        (cx.max(work_area.left), cy.max(work_area.top))
    } else {
        (CW_USEDEFAULT, CW_USEDEFAULT)
    };

    let Ok(hwnd) = (unsafe {
        CreateWindowExW(
            Default::default(),
            WINDOW_CLASS,
            WINDOW_TITLE,
            WS_OVERLAPPEDWINDOW,
            x,
            y,
            INITIAL_WIDTH,
            INITIAL_HEIGHT,
            None,
            None,
            Some(instance),
            None,
        )
    }) else {
        unsafe {
            let _ = DeleteObject(brush.into());
            CoUninitialize();
        }
        return EXIT_NO_WEBVIEW2;
    };

    enable_dark_title_bar(hwnd);

    let state: SharedState = Rc::new(RefCell::new(WindowState {
        hwnd,
        port: url.port,
        initial_url: url.raw,
        controller: null_mut(),
        webview: null_mut(),
        closed: false,
        failed: false,
    }));
    let hwnd_state_ptr = Rc::into_raw(Rc::clone(&state));
    unsafe { SetWindowLongPtrW(hwnd, GWLP_USERDATA, hwnd_state_ptr as isize) };

    if !unsafe { start_webview2(&state) } {
        unsafe {
            SetWindowLongPtrW(hwnd, GWLP_USERDATA, 0);
            drop(Rc::from_raw(hwnd_state_ptr));
            let _ = DeleteObject(brush.into());
            CoUninitialize();
        }
        return EXIT_NO_WEBVIEW2;
    }

    unsafe {
        let _ = ShowWindow(hwnd, SW_SHOW);
        let mut msg = MSG::default();
        while GetMessageW(&mut msg, None, 0, 0).0 > 0 {
            let _ = TranslateMessage(&msg);
            DispatchMessageW(&msg);
        }
        let failed = state.borrow().failed;
        close_window_state(&state);
        SetWindowLongPtrW(hwnd, GWLP_USERDATA, 0);
        drop(Rc::from_raw(hwnd_state_ptr));
        let _ = DeleteObject(brush.into());
        CoUninitialize();
        if failed { EXIT_NO_WEBVIEW2 } else { 0 }
    }
}
