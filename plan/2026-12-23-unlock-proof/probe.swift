// Throwaway proof for plan/2026-12-23-unlock-options.md, VM only. It never runs on a real Mac: it refuses outside a VM.
// `probe unlock [hold seconds]` is the planned order: check, wait (Face ID), check, fill, check, submit once. The
// password comes on stdin. No key ever carries a password here; `type` exists only to play the person at the keyboard.
import AppKit
import ApplicationServices
import Carbon
import IOKit
import IOKit.hidsystem
import IOKit.pwr_mgt
import OpenDirectory

func say(_ pairs: [(String, Any)]) {
    print(pairs.map { "\($0.0)=\($0.1)" }.joined(separator: " "))
}

var isVM: Bool {
    var (value, size) = (Int32(0), MemoryLayout<Int32>.size)
    return sysctlbyname("kern.hv_vmm_present", &value, &size, nil, 0) == 0 && value == 1
}

/// Locked, in this user's own session on the console.
func isLocked() -> Bool {
    let root = IORegistryGetRootEntry(kIOMainPortDefault)
    defer { IOObjectRelease(root) }
    let users =
        IORegistryEntryCreateCFProperty(root, "IOConsoleUsers" as CFString, kCFAllocatorDefault, 0)?
        .takeRetainedValue() as? [[String: Any]] ?? []
    return users.contains {
        ($0["kCGSSessionUserIDKey"] as? Int) == Int(getuid()) && ($0["kCGSSessionOnConsoleKey"] as? Bool) == true
            && ($0["CGSSessionScreenIsLocked"] as? Bool) == true
    }
}

func value(_ name: String, of element: AXUIElement) -> CFTypeRef? {
    var out: CFTypeRef?
    return AXUIElementCopyAttributeValue(element, name as CFString, &out) == .success ? out : nil
}

func pathOf(_ element: AXUIElement) -> String {
    var pid: pid_t = 0
    var path = [UInt8](repeating: 0, count: Int(MAXPATHLEN) * 4)
    guard AXUIElementGetPid(element, &pid) == .success else { return "" }
    let length = Int(proc_pidpath(pid, &path, UInt32(path.count)))
    return length > 0 ? String(bytes: path.prefix(length), encoding: .utf8) ?? "" : ""
}

func focused() -> AXUIElement? {
    let everything = AXUIElementCreateSystemWide()
    AXUIElementSetMessagingTimeout(everything, 1)
    guard let found = value(kAXFocusedUIElementAttribute, of: everything), CFGetTypeID(found) == AXUIElementGetTypeID()
    else { return nil }
    return unsafeDowncast(found, to: AXUIElement.self)
}

let lockApp = "/System/Library/CoreServices/loginwindow.app/Contents/MacOS/loginwindow"

/// How many characters the lock screen's focused password field holds; nil when that isn't what has the focus.
func lengthInField(_ field: AXUIElement) -> Int? {
    guard pathOf(field) == lockApp, value(kAXSubroleAttribute, of: field) as? String == "AXSecureTextField" else {
        return nil
    }
    return (value(kAXValueAttribute, of: field) as? String)?.count
}

func declareActivity() {
    var id = IOPMAssertionID(0)
    _ = IOPMAssertionDeclareUserActivity("unlock proof" as CFString, kIOPMUserActiveLocal, &id)
}

func key(_ code: CGKeyCode, _ text: String? = nil) {
    for isDown in [true, false] {
        let event = CGEvent(
            keyboardEventSource: CGEventSource(stateID: .hidSystemState), virtualKey: code, keyDown: isDown)
        if let text {
            let units = Array(text.utf16)
            event?.keyboardSetUnicodeString(stringLength: units.count, unicodeString: units)
        }
        event?.post(tap: .cghidEventTap)
        usleep(40_000)
    }
}

/// The empty field, shown by activity alone or, if that isn't enough, by Shift alone. Says which.
func reveal() -> (AXUIElement, by: String)? {
    for step in 0..<20 {
        declareActivity()
        if let field = focused(), lengthInField(field) == 0 { return (field, step < 8 ? "activity" : "shift") }
        if step == 8 || step == 14 { key(56) }
        usleep(250_000)
    }
    return nil
}

func refuse(_ why: String) -> Never {
    say([("outcome", "refused"), ("why", why.replacingOccurrences(of: " ", with: "-")), ("locked", isLocked())])
    exit(3)
}

func unlock(hold: UInt32) {
    guard var password = readLine(strippingNewline: true), !password.isEmpty else { refuse("no password") }
    let length = password.count
    guard AXIsProcessTrusted() else { refuse("no Accessibility") }
    guard isLocked() else { refuse("not locked") }
    guard let (_, how) = reveal() else { refuse("no empty password field") }
    // Face ID happens here.
    for _ in 0..<hold {
        sleep(1)
        declareActivity()
    }
    guard isLocked() else { refuse("not locked") }
    guard let field = focused(), lengthInField(field) == 0 else { refuse("no empty password field") }
    var isSettable = DarwinBoolean(false)
    let asked = AXUIElementIsAttributeSettable(field, kAXValueAttribute as CFString, &isSettable)
    let filled = AXUIElementSetAttributeValue(field, kAXValueAttribute as CFString, password as CFString)
    password = ""
    guard filled == .success else {
        refuse("fill failed \(filled.rawValue) settable \(asked == .success && isSettable.boolValue)")
    }
    guard isLocked(), let now = focused(), CFEqual(now, field), lengthInField(now) == length else {
        let read = lengthInField(field).map(String.init) ?? "nothing"
        AXUIElementSetAttributeValue(field, kAXValueAttribute as CFString, "" as CFString)
        refuse("read back \(read) of \(length)")
    }
    let began = Date()
    let sent = AXUIElementPerformAction(field, kAXConfirmAction as CFString)
    while isLocked(), Date().timeIntervalSince(began) < 10 {
        declareActivity()
        usleep(200_000)
    }
    say([
        ("outcome", isLocked() ? "still-locked" : "unlocked"), ("revealedBy", how), ("confirm", sent.rawValue),
        ("seconds", String(format: "%.1f", Date().timeIntervalSince(began))),
    ])
}

func lockWindowElements() -> [AXUIElement] {
    guard let app = NSRunningApplication.runningApplications(withBundleIdentifier: "com.apple.loginwindow").first else {
        return []
    }
    var (found, next) = ([AXUIElement](), [AXUIElementCreateApplication(app.processIdentifier)])
    while let element = next.popLast(), found.count < 300 {
        found.append(element)
        next += value(kAXChildrenAttribute, of: element) as? [AXUIElement] ?? []
    }
    return found
}

func helpButton() -> AXUIElement? {
    lockWindowElements().first { element in
        let words = [kAXSubroleAttribute, kAXTitleAttribute, kAXDescriptionAttribute, kAXHelpAttribute]
            .compactMap { value($0, of: element) as? String }
        return value(kAXRoleAttribute, of: element) as? String == kAXButtonRole
            && words.contains { $0 == "AXHelpButton" || $0 == "?" || $0.localizedCaseInsensitiveContains("help") }
    }
}

func setCapsLock(_ isOn: Bool) -> kern_return_t {
    let service = IOServiceGetMatchingService(kIOMainPortDefault, IOServiceMatching(kIOHIDSystemClass))
    var connection = io_connect_t()
    let opened = IOServiceOpen(service, mach_task_self_, UInt32(kIOHIDParamConnectType), &connection)
    guard opened == KERN_SUCCESS else { return opened }
    return IOHIDSetModifierLockState(connection, Int32(kIOHIDCapsLockState), isOn)
}

func useLayout(_ id: String) -> OSStatus {
    let wanted = [kTISPropertyInputSourceID as String: id] as CFDictionary
    guard let source = (TISCreateInputSourceList(wanted, true)?.takeRetainedValue() as? [TISInputSource])?.first else {
        return -1
    }
    TISEnableInputSource(source)
    return TISSelectInputSource(source)
}

/// Whether macOS says the password on stdin is this user's, without the lock screen.
func verify() {
    let password = readLine(strippingNewline: true) ?? ""
    do {
        let node = try ODNode(session: ODSession.default(), type: ODNodeType(kODNodeTypeLocalNodes))
        let me = try node.record(withRecordType: kODRecordTypeUsers, name: NSUserName(), attributes: nil)
        try me.verifyPassword(password)
        say([("password", "right")])
    } catch {
        say([("password", "refused"), ("code", (error as NSError).code)])
    }
}

guard isVM else {
    print("a VM only")
    exit(2)
}
let words = Array(CommandLine.arguments.dropFirst())
switch words.first {
case "unlock": unlock(hold: words.count > 1 ? UInt32(words[1]) ?? 0 : 0)
case "state":
    let field = focused()
    say([
        ("locked", isLocked()), ("trusted", AXIsProcessTrusted()), ("focusIn", field.map(pathOf) ?? "nothing"),
        ("role", field.flatMap { value(kAXRoleAttribute, of: $0) as? String } ?? "none"),
        ("subrole", field.flatMap { value(kAXSubroleAttribute, of: $0) as? String } ?? "none"),
        ("length", field.flatMap { (value(kAXValueAttribute, of: $0) as? String)?.count } ?? -1),
        ("help", helpButton() != nil),
    ])
case "lock":
    typealias Lock = @convention(c) () -> Int32
    let login = dlopen("/System/Library/PrivateFrameworks/login.framework/Versions/Current/login", RTLD_NOW)
    guard let lock = dlsym(login, "SACLockScreenImmediate") else { exit(1) }
    _ = unsafeBitCast(lock, to: Lock.self)()
case "help": print(helpButton().map { AXUIElementPerformAction($0, kAXPressAction as CFString).rawValue } ?? -1)
case "type": for character in words.dropFirst().joined(separator: " ") { key(7, String(character)) }
case "key": key(CGKeyCode(words.count > 1 ? UInt16(words[1]) ?? 56 : 56))
case "caps": print(setCapsLock(words.last == "on"))
case "layout": print(useLayout(words.last ?? ""))
case "verify": verify()
default: print("probe unlock [hold]|state|lock|help|type <text>|key <code>|caps on|off|layout <id>|verify")
}
