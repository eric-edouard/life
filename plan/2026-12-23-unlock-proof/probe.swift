// Throwaway proof for plan/2026-12-23-unlock-options.md, VM only. It never runs on a real Mac: it refuses outside a VM.
// `probe unlock ax|keys [seconds before filling] [seconds between fill and submit]` is the planned order: check, wait
// (Face ID), check, clear, fill, check, submit once. The password comes on stdin. `ax` writes it into the field; `keys`
// sends it as key events to loginwindow's process alone. One of the two ships. `type` only plays the person there.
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

enum Screen { case locked, open, otherUser }

/// What the console shows: this user's session, locked or open, or somebody else's (the login window included).
func screen() -> Screen {
    let root = IORegistryGetRootEntry(kIOMainPortDefault)
    defer { IOObjectRelease(root) }
    let users =
        IORegistryEntryCreateCFProperty(root, "IOConsoleUsers" as CFString, kCFAllocatorDefault, 0)?
        .takeRetainedValue() as? [[String: Any]] ?? []
    guard
        let mine = users.first(where: {
            ($0["kCGSSessionUserIDKey"] as? Int) == Int(getuid()) && ($0["kCGSSessionOnConsoleKey"] as? Bool) == true
        })
    else { return .otherUser }
    return mine["CGSSessionScreenIsLocked"] as? Bool == true ? .locked : .open
}

func isLocked() -> Bool { screen() == .locked }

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

func isPasswordField(_ element: AXUIElement) -> Bool {
    value(kAXSubroleAttribute, of: element) as? String == "AXSecureTextField"
}

func isDisabled(_ element: AXUIElement) -> Bool { value(kAXEnabledAttribute, of: element) as? Bool == false }

/// The lock screen's password field, when it has the focus and takes words. Its contents can't be read.
func lockField() -> AXUIElement? {
    guard let field = focused(), pathOf(field) == lockApp, isPasswordField(field), !isDisabled(field) else {
        return nil
    }
    return field
}

/// The same field for half a second: macOS empties it once more just after it appears.
func settledField() -> AXUIElement? {
    guard let first = lockField() else { return nil }
    usleep(500_000)
    guard let now = lockField(), CFEqual(first, now) else { return nil }
    return now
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

/// The field, shown by activity alone or, if that isn't enough, by Shift alone. Says which.
func reveal() -> String? {
    for step in 0..<20 {
        declareActivity()
        if settledField() != nil { return step < 6 ? "activity" : "shift" }
        if step == 5 || step == 12 { key(56) }
        usleep(250_000)
    }
    return nil
}

func refuse(_ why: String, _ more: [(String, Any)] = []) -> Never {
    say([("outcome", "refused"), ("why", why), ("screen", screen())] + more)
    exit(3)
}

/// Why nothing can be filled now, in the words the phone shows a screen for.
func refuseWithoutField() -> Never {
    switch screen() {
    case .otherUser: refuse("other-user")
    case .open: refuse("not-locked")
    case .locked:
        refuse(lockWindowElements().contains { isPasswordField($0) && isDisabled($0) } ? "field-disabled" : "no-field")
    }
}

/// macOS' own count of failed tries for this user. Read afresh each time; needs no root.
func failedTries() -> Int? {
    guard let node = try? ODNode(session: ODSession.default(), type: ODNodeType(kODNodeTypeLocalNodes)),
        let me = try? node.record(withRecordType: kODRecordTypeUsers, name: NSUserName(), attributes: nil),
        let data = (try? me.values(forAttribute: "dsAttrTypeNative:accountPolicyData"))?.first as? Data,
        let policy = try? PropertyListSerialization.propertyList(from: data, format: nil) as? [String: Any]
    else { return nil }
    return policy["failedLoginCount"] as? Int ?? 0
}

/// Set by SIGTERM, SIGINT and SIGHUP. Nothing stops in the middle: every step looks at it and clears the field first.
var isEnded: sig_atomic_t = 0

func post(_ code: CGKeyCode, _ units: [UniChar] = [], flags: CGEventFlags = [], to pid: pid_t) -> Bool {
    for isDown in [true, false] {
        guard let event = CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: isDown) else { return false }
        if !units.isEmpty { event.keyboardSetUnicodeString(stringLength: units.count, unicodeString: units) }
        event.flags = flags
        event.postToPid(pid)
        usleep(15_000)
    }
    return true
}

func write(_ text: String, to field: AXUIElement) -> AXError {
    AXUIElementSetAttributeValue(field, kAXValueAttribute as CFString, text as CFString)
}

func unlock(byKeys: Bool, hold: UInt32, holdFilled: UInt32) {
    for ending in [SIGTERM, SIGINT, SIGHUP] { signal(ending) { _ in isEnded = 1 } }
    signal(SIGPIPE, SIG_IGN)
    guard var password = readLine(strippingNewline: true), !password.isEmpty else { refuse("no-password") }
    guard AXIsProcessTrusted() else { refuse("no-accessibility") }
    guard screen() == .locked, let how = reveal() else { refuseWithoutField() }
    // Face ID happens here.
    for _ in 0..<hold where isEnded == 0 {
        sleep(1)
        declareActivity()
    }
    guard isEnded == 0 else { refuse("ended") }
    guard screen() == .locked, let field = settledField() else { refuseWithoutField() }
    var pid: pid_t = 0
    AXUIElementGetPid(field, &pid)
    let before = failedTries()

    func clear() -> Bool {
        let isWritten = write("", to: field) == .success
        // Command and Delete: the only other way to empty it, when macOS takes keys but no written value.
        return byKeys ? post(51, flags: .maskCommand, to: pid) || isWritten : isWritten
    }
    func stop(_ why: String) -> Never { refuse(screen() == .open ? "not-locked" : why, [("cleared", clear())]) }
    func isStillThere() -> Bool { isLocked() && lockField().map { CFEqual($0, field) } == true }

    guard clear() else { refuse("fill-refused") }
    if byKeys {
        for character in password {
            guard isEnded == 0 else { stop("ended") }
            guard isStillThere() else { stop("field-changed") }
            guard post(0, Array(String(character).utf16), to: pid) else { stop("fill-refused") }
        }
    } else {
        guard write(password, to: field) == .success else { stop("fill-refused") }
    }
    password = ""
    if holdFilled > 0 {
        print("filled")
        fflush(stdout)
        for _ in 0..<(holdFilled * 10) where isEnded == 0 { usleep(100_000) }
    }
    guard isEnded == 0 else { stop("ended") }
    guard isStillThere() else { stop("field-changed") }

    let began = Date()
    let sent: Any = byKeys ? post(36, to: pid) : AXUIElementPerformAction(field, kAXConfirmAction as CFString).rawValue
    // Submitted: nothing ends it now but the answer. A count that rose says the password was wrong.
    var isWrong = false
    while isLocked(), !isWrong, Date().timeIntervalSince(began) < 10 {
        declareActivity()
        usleep(200_000)
        if let before, let now = failedTries() { isWrong = now > before }
    }
    let seconds = String(format: "%.1f", Date().timeIntervalSince(began))
    let isOpen = !isLocked()
    say([
        ("outcome", isOpen ? "unlocked" : isWrong ? "wrong" : "unknown"), ("revealedBy", how), ("submit", sent),
        ("seconds", seconds), ("cleared", isOpen ? "not-needed" : String(clear())),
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
case "unlock":
    guard words.count > 1, ["ax", "keys"].contains(words[1]) else { exit(1) }
    unlock(
        byKeys: words[1] == "keys", hold: words.count > 2 ? UInt32(words[2]) ?? 0 : 0,
        holdFilled: words.count > 3 ? UInt32(words[3]) ?? 0 : 0)
case "state":
    let field = focused()
    say([
        ("locked", isLocked()), ("screen", screen()), ("trusted", AXIsProcessTrusted()),
        ("focusIn", field.map(pathOf) ?? "nothing"),
        ("role", field.flatMap { value(kAXRoleAttribute, of: $0) as? String } ?? "none"),
        ("subrole", field.flatMap { value(kAXSubroleAttribute, of: $0) as? String } ?? "none"),
        ("length", field.flatMap { (value(kAXValueAttribute, of: $0) as? String)?.count } ?? -1),
        ("help", helpButton() != nil),
        ("disabled", lockWindowElements().contains { isPasswordField($0) && isDisabled($0) }),
    ])
case "lock", "login-window":
    typealias Lock = @convention(c) () -> Int32
    let login = dlopen("/System/Library/PrivateFrameworks/login.framework/Versions/Current/login", RTLD_NOW)
    guard let lock = dlsym(login, words[0] == "lock" ? "SACLockScreenImmediate" : "SACSwitchToLoginWindow") else {
        exit(1)
    }
    _ = unsafeBitCast(lock, to: Lock.self)()
case "help": print(helpButton().map { AXUIElementPerformAction($0, kAXPressAction as CFString).rawValue } ?? -1)
case "type": for character in words.dropFirst().joined(separator: " ") { key(7, String(character)) }
case "key": key(CGKeyCode(words.count > 1 ? UInt16(words[1]) ?? 56 : 56))
case "caps": print(setCapsLock(words.last == "on"))
case "layout": print(useLayout(words.last ?? ""))
case "verify": verify()
default:
    print(
        "probe unlock ax|keys [hold] [hold filled]|state|lock|login-window|help|type <text>|key <code>|caps on|off|layout <id>|verify"
    )
}
